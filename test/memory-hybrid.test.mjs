import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatedMemoryStore } from '../lib/dated-memory.mjs';
import { verifyLocalEmbeddingInstall } from '../lib/local-embeddings.mjs';
import { LocalMemoryRag } from '../lib/local-memory-rag.mjs';
import { buildMemoryTurnContext } from '../lib/memory-turn-context.mjs';

const lineageId = 'lineage-77777777-7777-4777-8777-777777777777';
const id = digit => `memory-${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${digit.repeat(12)}`;

test('ordered terms break BM25 ties before indexing without changing literal confidence or scope', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'hexigrid-rag-phrase-'));
  const store = new DatedMemoryStore({ root: path.join(root, 'logs') });
  const rag = new LocalMemoryRag({ root: path.join(root, 'index'), store });
  t.after(async () => { await rag.close(); await rm(root, { recursive: true, force: true }); });
  const scope = { projectId: 'atelier' };
  const add = (digit, text, contextScope = scope) => store.append({ lineageId, agentId: 'studio',
    createdAt: '2026-12-01T12:00:00.000Z', id: id(digit), text, contextScope });
  await add('1', 'Handoff for mosaic on Tuesday.');
  await add('2', 'Mosaic handoff is on Friday.');
  const query = 'mosaic handoff';
  const matches = await rag.semanticSearch({ lineageId, query });
  assert.deepEqual(matches.map(row => row.id), [id('2'), id('1')]);
  assert.ok(matches.every(row => row.bm25Score === 1 && row.score === 1 && row.matchMethod === 'lexical-fallback'));
  await add('3', 'Mosaic handoff', { projectId: 'private' });
  const context = await buildMemoryTurnContext({ store, rag, lineageId, scope, latestMessage: 'When is mosaic handoff?', maxFacts: 1 });
  assert.deepEqual(context.selectedFactIds, [id('2')]);
});

test('explicit phrase search leads with the current phrase and drops weak tails without losing paraphrases', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'hexigrid-rag-phrase-'));
  const store = new DatedMemoryStore({ root: path.join(root, 'logs') });
  const rag = new LocalMemoryRag({ root: path.join(root, 'index'), store });
  t.after(async () => { await rag.close(); await rm(root, { recursive: true, force: true }); });
  const day = '2026-12-01';
  const add = (digit, text, projectId = 'travel') => store.append({ lineageId, agentId: 'studio',
    createdAt: day + 'T12:00:00.000Z', id: id(digit), text, contextScope: { projectId } });
  await add('1', 'Tickets for the train.');
  await add('2', 'Train tickets for the December trip to Paris are in a blue folder in the cabinet near the front door.');
  await add('3', 'Train a new barista on Thursday.');
  await add('4', 'Paris railway passes are in the green cabinet.');
  await add('5', 'The concert starts at six.');
  await add('6', 'Train tickets', 'private');
  const search = () => rag.semanticSearch({ lineageId, query: 'train tickets', chatProjectId: 'travel', limit: 25 });
  const lexical = await search();
  await t.test('before indexing', () => {
    assert.deepEqual(lexical.map(row => row.id), [id('2'), id('1')]);
    assert.ok(lexical[0].rankScore > lexical[1].rankScore);
  });
  await t.test('with the pinned local model', async t => {
    if (!(await verifyLocalEmbeddingInstall()).ok) return t.skip('Pinned Snowflake model unavailable');
    await add('7', 'Train tickets were collected yesterday.');
    await add('8', 'The test garden has three apple trees.', 'garden');
    await add('9', 'Fruit orchard', 'private');
    await rag.indexRange({ lineageId, from: day, to: day });
    await store.appendRevision({ lineageId, id: id('7'), expectedRevision: 0, by: 'owner:test',
      why: 'Corrected the subject', changes: { text: 'Train a new driver on Friday.' } });
    const matches = await search();
    assert.deepEqual(matches.map(row => row.id), [id('2'), id('1'), id('4')]);
    assert.equal(matches[2].matchMethod, 'hybrid');
    assert.equal(matches[2].bm25Score, 0);
    // A literal match outside the selected project must not narrow this query.
    const [fruit] = await rag.semanticSearch({ lineageId, query: 'fruit orchard', chatProjectId: 'garden' });
    assert.equal(fruit?.id, id('8'));
    assert.equal(fruit.bm25Score, 0);
  });
});

test('local vector ranks share ties, retain similarity and ignore input ordering', async t => {
  if (!(await verifyLocalEmbeddingInstall()).ok) return t.skip('Pinned Snowflake model unavailable');
  const root = await mkdtemp(path.join(tmpdir(), 'hexigrid-rag-fusion-'));
  const store = new DatedMemoryStore({ root: path.join(root, 'logs') });
  const rag = new LocalMemoryRag({ root: path.join(root, 'index'), store });
  t.after(async () => { await rag.close(); await rm(root, { recursive: true, force: true }); });
  const day = '2026-12-01';
  const query = 'truck wheels';
  const note = 'The delivery van needs a tire change on Monday.';
  for (const [digit, text] of [['1', note], ['2', note], ['3', 'The garage parking spot is C14.']]) {
    await store.append({ id: id(digit), agentId: 'studio', lineageId, text, createdAt: day + 'T12:00:00.000Z' });
  }
  await rag.indexRange({ lineageId, from: day, to: day });
  const records = await store.readRange({ lineageId, from: day, to: day });
  const scores = await rag.scoreCandidates({ lineageId, query, records });
  assert.deepEqual(scores, await rag.scoreCandidates({ lineageId, query, records: records.toReversed() }));
  const first = scores.get(id('1')), third = scores.get(id('3'));
  assert.deepEqual(first, scores.get(id('2')));
  assert.ok(first.confidence > third.confidence && third.confidence > 0);
  for (const [row, rank] of [[first, 1], [third, 3]]) {
    assert.equal(row.method, 'hybrid');
    assert.equal(row.bm25Score, 0);
    assert.ok(Math.abs(row.score - (0.15 * 61 / (60 + rank) + 0.35 * row.confidence)) < 1e-9);
  }
  const both = await rag.scoreCandidates({ lineageId, query: 'van wheels', records });
  const overlap = both.get(id('1'));
  assert.equal(overlap.bm25Score, 1);
  assert.ok(overlap.confidence > 0.5 && overlap.confidence > both.get(id('3')).confidence);
  // Both first-place ranks contribute, with one of two query terms covered.
  assert.ok(Math.abs(overlap.score - (0.30 + 0.35 * overlap.confidence + 0.25 + 0.05)) < 1e-9);
});

test('hybrid recall combines keywords and meaning, finds fresh long-query facts and respects current scope', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'hexigrid-hybrid-'));
  const store = new DatedMemoryStore({ root: path.join(root, 'logs') });
  let queryCalls = 0;
  const rag = new LocalMemoryRag({ root: path.join(root, 'index'), store, runtimeFactory: async () => ({
    embedDocuments: async texts => texts.map(text => text.includes('semantic') ? Float32Array.of(1, 0) : Float32Array.of(0, 1)),
    embedQueries: async () => { queryCalls++; return [Float32Array.of(1, 0)]; }, dispose() {}
  }) });
  const append = (digit, text, projectId = 'alpha') => store.append({ id: id(digit), lineageId,
    agentId: 'hybrid-agent', text, contextScope: { projectId } });
  try {
    await append('1', 'semantic equivalent of opening the crossing');
    await append('2', 'bridge recovery uses the keyword route');
    await append('3', 'unrelated indexed information');
    await append('4', 'bridge recovery semantic reference belongs elsewhere', 'private');
    const today = new Date().toISOString().slice(0, 10);
    await rag.indexRange({ lineageId, from: today, to: today });
    const records = await store.listContext({ lineageId, projectId: 'alpha' });
    const scores = await rag.scoreCandidates({ lineageId, query: 'bridge recovery', records });
    assert.equal(queryCalls, 1, 'one local query embedding, no re-embedding the corpus');
    assert.equal(scores.size, 3);
    assert.equal(scores.has(id('4')), false);
    assert.ok(scores.get(id('1')).score > scores.get(id('3')).score, 'meaning-only match survives');
    assert.ok(scores.get(id('2')).score > scores.get(id('3')).score, 'keyword-only match survives');
    assert.equal(scores.get(id('1')).method, 'hybrid');
    await append('5', 'bridge recovery after reconnect requires checking the current tunnel route');
    const matches = await rag.semanticSearch({ lineageId,
      query: 'bridge recovery after reconnect requires checking the current tunnel route', limit: 1 });
    assert.equal(matches[0].id, id('5'), 'fresh unindexed fact survives a query longer than four tokens');
    assert.equal(matches[0].matchMethod, 'lexical-fallback');
    await store.appendRevision({ lineageId, id: id('5'), expectedRevision: 0, by: 'owner:test',
      why: 'Retired disposable test fact', changes: { status: 'rejected' } });
    const after = await rag.semanticSearch({ lineageId, query: 'bridge recovery after reconnect', limit: 25 });
    assert.equal(after.some(record => record.id === id('5')), false);
    assert.ok(after.every(record => Number.isFinite(record.score) && record.score >= 0 && record.score <= 1));
  } finally { await rag.close(); await rm(root, { recursive: true, force: true }); }
});
