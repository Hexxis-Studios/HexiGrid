import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { createLocalEmbeddingRuntime } from './local-embeddings.mjs';
import { openLocalRagIndex } from './local-rag-index.mjs';
import { compareMemoryRanked, rankMemoryRecord } from './memory-staleness.mjs';
import { memoryQueryTerms, memoryRecordWords, memoryWords } from './memory-query-terms.mjs';

const LINEAGE_ID = /^lineage-[0-9a-f-]{36}$/i;

function lineageDatabase(root, lineageId) {
  const selected = String(lineageId || '').toLowerCase();
  if (!LINEAGE_ID.test(selected)) throw new Error('Memory retrieval requires a valid continuity lineage.');
  const base = path.resolve(root);
  const target = path.resolve(base, `${selected}.sqlite`);
  if (!target.startsWith(`${base}${path.sep}`)) throw new Error('Memory index path escaped its private root.');
  return target;
}

const BM25_K1 = 1.2;
const BM25_B = 0.75;
const BM25_K3 = 8;
// With the pinned Arctic Embed S runtime even unrelated notes commonly have
// positive cosine similarity. Use this threshold for vector-only automatic
// recall and for incomplete results alongside an explicit phrase match.
const SEMANTIC_FLOOR = 0.60;
const RRF_K = 60;

// Each list contributes at most half the normalized reciprocal rank fusion
// score. Equal scores share a rank regardless of ledger or SQLite read order.
function addReciprocalRanks(fused, hits) {
  hits.sort((a, b) => b[1] - a[1]);
  let rank = 0;
  for (let i = 0; i < hits.length; i++) {
    const [id, score] = hits[i];
    if (!i || hits[i - 1][1] !== score) rank = i + 1;
    fused.set(id, (fused.get(id) || 0) + (RRF_K + 1) / (2 * (RRF_K + rank)));
  }
}

function fuseRanks(lexical, semantic, forTurn) {
  const fused = new Map();
  if (!semantic.size) return fused;
  const literalHits = [];
  for (const [id, match] of lexical) if (match.rawScore > 0) literalHits.push([id, match.rawScore]);
  addReciprocalRanks(fused, literalHits);
  const vectorHits = [];
  for (const [id, similarity] of semantic) {
    if (similarity > 0 && (!forTurn || similarity >= SEMANTIC_FLOOR)) vectorHits.push([id, similarity]);
  }
  addReciprocalRanks(fused, vectorHits);
  return fused;
}

function termFrequencies(words) {
  const frequencies = new Map();
  for (const word of words) frequencies.set(word, (frequencies.get(word) || 0) + 1);
  return frequencies;
}

/** Rank only the canonical, already-authorized candidate corpus supplied by the caller. */
function lexicalBm25(queryWords, records, forTurn) {
  const queryFrequencies = termFrequencies(queryWords);
  const ranked = new Map();
  if (!queryFrequencies.size || !records.length) return ranked;

  const queryTerms = new Set(queryFrequencies.keys());
  const phrase = queryWords.length > 1 ? ` ${queryWords.join(' ')} ` : '';
  const documentFrequency = new Map([...queryTerms].map((word) => [word, 0]));
  const documents = records.map((record) => {
    const words = memoryRecordWords(record, forTurn);
    const frequencies = new Map();
    for (const word of words) if (queryTerms.has(word)) {
      frequencies.set(word, (frequencies.get(word) || 0) + 1);
    }
    for (const word of frequencies.keys()) documentFrequency.set(word, documentFrequency.get(word) + 1);
    const ordered = Boolean(phrase && frequencies.size === queryTerms.size && ` ${words.join(' ')} `.includes(phrase));
    return { record, frequencies, length: words.length, ordered };
  });
  const averageLength = documents.reduce((sum, document) => sum + document.length, 0) / documents.length;
  const inverseDocumentFrequency = new Map();
  for (const [word, queryFrequency] of queryFrequencies) {
    const frequency = documentFrequency.get(word) || 0;
    const idf = Math.log1p((documents.length - frequency + 0.5) / (frequency + 0.5));
    const queryWeight = ((BM25_K3 + 1) * queryFrequency) / (BM25_K3 + queryFrequency);
    inverseDocumentFrequency.set(word, { idf, queryWeight });
  }

  const rawScores = [];
  let highestRawScore = 0;
  for (const document of documents) {
    let rawScore = 0;
    for (const [word, frequency] of document.frequencies) {
      const term = inverseDocumentFrequency.get(word);
      if (!term) continue;
      const { idf, queryWeight } = term;
      const lengthNorm = averageLength > 0 ? 1 - BM25_B + BM25_B * document.length / averageLength : 1;
      const termFrequencyWeight = (frequency * (BM25_K1 + 1)) / (frequency + BM25_K1 * lengthNorm);
      rawScore += idf * termFrequencyWeight * queryWeight;
    }
    rawScores.push({ document, rawScore });
    highestRawScore = Math.max(highestRawScore, rawScore);
  }
  if (!(highestRawScore > 0)) return ranked;
  // Normalize against the strongest result in this bounded candidate corpus.
  // This keeps the best candidate at 1 (including one-document cold starts)
  // while BM25's TF, DF, query-frequency and length terms set the ranking.
  for (const { document, rawScore } of rawScores) ranked.set(document.record.id, {
    score: Math.max(0, Math.min(1, rawScore / highestRawScore)),
    rawScore,
    ordered: document.ordered,
    // Both maps already have one entry per distinct term. Re-tokenizing the
    // full query and text for every document would give the same coverage.
    coverage: document.frequencies.size / queryFrequencies.size
  });
  return ranked;
}

function isCurrentValidRecord(record, nowMs = Date.now()) {
  if (!record || !['active', 'conditional'].includes(record.status)) return false;
  if (typeof record.valid_from === 'string' && (!Number.isFinite(Date.parse(record.valid_from)) || Date.parse(record.valid_from) > nowMs)) return false;
  if (typeof record.valid_until === 'string' && (!Number.isFinite(Date.parse(record.valid_until)) || Date.parse(record.valid_until) <= nowMs)) return false;
  return true;
}

export class LocalMemoryRag {
  #root;
  #store;
  #getRetrievalMetrics;
  #runtimeFactory;
  #runtimePromise = null;
  #indexes = new Map();

  constructor({ root, store, runtimeFactory = createLocalEmbeddingRuntime, getRetrievalMetrics }) {
    if (!path.isAbsolute(String(root || '')) || !store?.readRange) throw new Error('Local memory retrieval requires private index storage and a dated-memory store.');
    this.#root = path.resolve(root);
    this.#store = store;
    this.#getRetrievalMetrics = getRetrievalMetrics;
    this.#runtimeFactory = runtimeFactory;
  }

  async #runtime() {
    this.#runtimePromise ||= Promise.resolve().then(() => this.#runtimeFactory()).catch((error) => {
      this.#runtimePromise = null;
      throw error;
    });
    return this.#runtimePromise;
  }

  async #index(lineageId) {
    const databasePath = lineageDatabase(this.#root, lineageId);
    if (!this.#indexes.has(databasePath)) {
      await mkdir(this.#root, { recursive: true, mode: 0o700 });
      this.#indexes.set(databasePath, await openLocalRagIndex(databasePath));
    }
    return this.#indexes.get(databasePath);
  }

  async indexRange({ lineageId, from, to }) {
    const entries = await this.#store.recall({ lineageId, from, to });
    if (!entries.length) return { indexed: 0, total: (await this.#index(lineageId)).count() };
    const runtime = await this.#runtime();
    const index = await this.#index(lineageId);
    const batchSize = 32;
    for (let offset = 0; offset < entries.length; offset += batchSize) {
      const batch = entries.slice(offset, offset + batchSize);
      const embeddings = await runtime.embedDocuments(batch.map((entry) => entry.text));
      index.insertMany(batch.map((entry, position) => ({
        id: entry.chunkId,
        sourceFile: entry.sourceFile,
        sourceDate: entry.date,
        chunkIndex: entry.chunkIndex,
        text: entry.text,
        embedding: embeddings[position]
      })));
    }
    index.checkpoint();
    return { indexed: entries.length, total: index.count() };
  }

  async hardDelete({ lineageId, id }) {
    const index = await this.#index(lineageId);
    index.remove(id);
    index.checkpoint();
  }

  async semanticSearch({ lineageId, query, limit = 5, depth = 0, chatProjectId }) {
    const cleanQuery = String(query ?? '').trim();
    if (!cleanQuery || Buffer.byteLength(cleanQuery, 'utf8') > 16 * 1024) throw new Error('Memory search requires a bounded non-empty query.');
    if (![0, 1, 2].includes(depth)) throw new Error('Memory recall depth must be 0, 1, or 2.');
    const boundedLimit = Math.max(1, Math.min(25, Number(limit) || 5));
    // Canonical records are authoritative even when the derived index is old.
    // Only canonical, currently eligible records reach the shared local ranker.
    // ponytail: lineage-wide canonical scan; add a revision-aware candidate index
    // when measured store size makes this cost material, preserving fresh facts.
    const records = await this.#store.readRange({ lineageId, from: '0001-01-01', to: '9999-12-31', depth });
    const nowMs = Date.now();
    const current = records.filter(record => (chatProjectId === undefined ||
      (record.contextScope?.projectId ?? null) === chatProjectId) && isCurrentValidRecord(record, nowMs));
    const scores = await this.scoreCandidates({ lineageId, query: cleanQuery, records: current });
    // Ranking is relative. A top-ranked vector can still be unrelated, and
    // "is the" in a question should not qualify every note containing "the".
    const subjects = new Set(memoryQueryTerms(cleanQuery));
    // Short keyword queries can score lower than complete questions. Allow
    // just one weaker paraphrase when it clearly leads the entire scope.
    let best = 0, next = 0;
    for (const { similarity } of scores.values()) {
      if (similarity > best) { next = best; best = similarity; }
      else if (similarity > next) next = similarity;
    }
    const distinctLead = memoryWords(cleanQuery).length <= 2 && best >= 0.54 && best - next >= 0.05;
    const ranked = [];
    for (const record of current) {
      const match = scores.get(record.id);
      if (!(match.score > 0) || match.phrase === 'weak') continue;
      if (!match.phrase && match.confidence < 1 &&
          !(match.similarity >= SEMANTIC_FLOOR || (distinctLead && match.similarity === best))) {
        if (!match.bm25Score || (subjects.size && !memoryWords(record.text, true).some(word => subjects.has(word)))) continue;
      }
      const row = rankMemoryRecord(record, match.score, nowMs);
      // Keep rankScore monotonic. Within each group the existing freshness,
      // importance and relevance ordering still applies.
      if (match.phrase) row.priority = (row.priority + Number(match.phrase === 'ordered')) / 2;
      ranked.push({ ...row, match });
    }
    return ranked
      .sort(compareMemoryRanked)
      .slice(0, boundedLimit)
      .map(({ record, match, priority }) => ({ ...record, score: match.confidence,
        rankScore: priority,
        bm25Score: match.bm25Score, matchMethod: match.method }));
  }

  async turnWeights({ agentId, lineageId, records, nowMs }) {
    if (!this.#getRetrievalMetrics || !agentId || !records.length) return new Map();
    try {
      const metrics = await this.#getRetrievalMetrics(agentId, lineageId);
      return await metrics.turnWeights({ scope: { agentId, lineageId }, records, nowMs });
    } catch {
      // Missing or damaged optional telemetry must never suppress retrieval.
      return new Map();
    }
  }

  async scoreCandidates({ lineageId, query, records, turnTerms }) {
    const cleanQuery = String(query ?? '').trim();
    if (!cleanQuery || Buffer.byteLength(cleanQuery, 'utf8') > 16 * 1024) throw new Error('Memory search requires a bounded non-empty query.');
    if (!Array.isArray(records)) throw new Error('Memory context records are invalid.');
    if (!records.length) return new Map();
    // The canonical scope has already been filtered before this ranking step.
    // Reuse current local vectors; missing or stale vectors take a cheap lexical
    // path so a large scope is never re-embedded for every signed message.
    const semanticScores = new Map();
    const forTurn = turnTerms !== undefined;
    const lexicalScores = lexicalBm25(turnTerms ?? memoryWords(cleanQuery), records, forTurn);
    try {
      const index = await this.#index(lineageId);
      // A purely lexical request over an empty index needs no embedding runtime.
      if (index.count() > 0) {
        const runtime = await this.#runtime();
        const [queryVector] = await runtime.embedQueries(cleanQuery);
        for (const [id, score] of index.scoresForRecords(queryVector, records)) {
          if (Number.isFinite(score)) semanticScores.set(id, Math.max(0, Math.min(1, score)));
        }
      }
    } catch {
      // A missing local model or derived index must not suppress authorized
      // current facts. No remote service is contacted.
    }
    const fused = fuseRanks(lexicalScores, semanticScores, forTurn);
    const hasPhrase = [...lexicalScores.values()].some(match => match.ordered);
    const scores = new Map();
    for (const record of records) {
      const lexical = lexicalScores.get(record.id);
      const bm25Score = lexical?.score || 0;
      const coverage = lexical?.coverage || 0;
      const semantic = semanticScores.get(record.id);
      // Rerank with local evidence. Rank alone cannot tell a near-zero cosine
      // from a strong match, or repeated keywords from complete query coverage.
      // A missing or stale vector must never count as evidence against a fact.
      let score = bm25Score;
      if (semantic !== undefined) {
        const rank = fused.get(record.id) || 0;
        score = rank > 0 ? 0.30 * rank + 0.35 * semantic + 0.25 * bm25Score + 0.10 * coverage : 0;
      }
      // Only use order when an entire multi-token phrase occurs in this scope.
      if (hasPhrase) score = 0.85 * score + (lexical?.ordered ? 0.15 : 0);
      // With a phrase present, keep reordered terms and strong paraphrases.
      let phrase;
      if (hasPhrase && !forTurn) {
        if (lexical?.ordered) phrase = 'ordered';
        else phrase = coverage === 1 || semantic >= SEMANTIC_FLOOR ? 'related' : 'weak';
      }
      scores.set(record.id, { score, method: semantic === undefined ? 'lexical-fallback' : 'hybrid', bm25Score, phrase,
        // Rank normalization is corpus-relative. Confidence describes the
        // strongest relevance signal, never truth.
        confidence: Math.max(semantic ?? 0, coverage), similarity: semantic });
    }
    return scores;
  }

  async checkpoint() {
    for (const index of this.#indexes.values()) index.checkpoint();
  }

  async close() {
    for (const index of this.#indexes.values()) index.close();
    this.#indexes.clear();
    if (this.#runtimePromise) await (await this.#runtimePromise.catch(() => null))?.dispose();
    this.#runtimePromise = null;
  }
}
