import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { normalizeEntry } from '../public/dated-memory-history.mjs';
import { DatedMemoryStore } from '../lib/dated-memory.mjs';
import { LocalMemoryRag } from '../lib/local-memory-rag.mjs';
import { buildMemoryTurnContext } from '../lib/memory-turn-context.mjs';

// Set HEXIGRID_QA_RAG_SCALE=1 to run the pinned offline model. Optionally
// compare an installed engine against the same synthetic logs and vectors.
const baseline = process.env.HEXIGRID_QA_RAG_BASELINE;
const lineageId = 'lineage-11111111-1111-4111-8111-111111111111';
const agentId = 'qa-recall';
const scope = { projectId: 'atelier' };
const date = '2026-12-01';
const at = date + 'T09:00:00.000Z';
const examples = [
  ['mosaic handoff', 'Mosaic handoff is Friday at noon.'],
  ['cobalt glaze', 'Cobalt glaze needs a second firing.'],
  ['lantern festival', 'Lantern festival uses a heron emblem.'],
  ['trail lunch', 'Trail lunch includes dried apricots.'],
  ['gallery keys', 'Gallery keys are in the green cabinet.'],
  ['concert rehearsal', 'Concert rehearsal starts at seven.'],
  ['delivery van', 'The delivery van needs a tire change on Monday.', 'When should the wheels on the truck be replaced?'],
  ['orchids', 'Orchids need a weekly soak.', 'How often do I water the flowers?'],
  ['dentist appointment', 'The dentist appointment is next Thursday.', 'When is my dental checkup?'],
  ['train tickets', 'Train tickets for Paris are in the blue folder.', 'Where did we put the railway passes?']
];

function history() {
  let sequence = 0;
  const fact = (text, options) => normalizeEntry({
    id: `memory-22222222-2222-4222-8222-${String(++sequence).padStart(12, '0')}`,
    agentId, contextScope: scope, text, importance: 0.5, ...options
  }, { lineageId, date, now: at });
  const facts = examples.map(([, text], i) => fact(text, i ? {} : { importance: 0.49 }));
  const competition = Array.from({ length: 2048 }, (_, i) =>
    fact(`Handoff checklist for mosaic panel ${i}.`));
  const hidden = fact('Mosaic handoff is cancelled.', { contextScope: { projectId: 'private' }, importance: 1 });
  const queries = examples.map(([query], i) => ({ query, expected: facts[i].id, kind: 'literal' }));
  for (const [i, [, , query]] of examples.entries()) {
    if (query) queries.push({ query, expected: facts[i].id, kind: 'paraphrase' });
  }
  queries.push({ query: 'Describe planetary orbits.', expected: undefined, kind: 'unrelated' });
  return { entries: [...competition, ...facts, hidden], queries, hidden };
}

async function measure(t, engine, root, queries, hidden, mode) {
  const store = new engine.Store({ root: path.join(root, 'logs') });
  const rag = new engine.Rag({ store, root: path.join(root, mode) });
  const times = [], misses = [];
  const hits = { literal: 0, paraphrase: 0, unrelated: 0 };
  try {
    for (const { query, expected, kind } of queries) {
      const start = performance.now();
      const result = await engine.turn({ store, rag, lineageId, agentId, scope, latestMessage: query,
        now: Date.parse(at), maxFacts: 1 });
      times.push(performance.now() - start);
      assert.ok(['ready', 'empty'].includes(result.status), result.reason);
      assert.ok(!result.selectedFactIds?.includes(hidden.id));
      if (result.selectedFactIds?.[0] === expected) hits[kind]++;
      else misses.push(query);
    }
    const coldMs = times.shift().toFixed(1);
    times.sort((a, b) => a - b);
    const percentile = p => times[Math.ceil(p * times.length) - 1].toFixed(1);
    t.diagnostic(JSON.stringify({ engine: engine.label, mode, hits, misses, coldMs,
      warmTurns: times.length, p50Ms: percentile(0.5), p95Ms: percentile(0.95) }));
    return hits;
  } finally { await rag.close(); }
}

test('large scope retrieves ordered phrases and paraphrases using offline local memory', {
  skip: process.env.HEXIGRID_QA_RAG_SCALE !== '1'
}, async t => {
  const engines = [];
  if (baseline) {
    assert.ok(path.isAbsolute(baseline));
    const load = name => import(pathToFileURL(path.join(baseline, 'lib', name)).href);
    engines.push({ label: JSON.parse(await readFile(path.join(baseline, 'package.json'), 'utf8')).version,
      Store: (await load('dated-memory.mjs')).DatedMemoryStore,
      Rag: (await load('local-memory-rag.mjs')).LocalMemoryRag,
      turn: (await load('memory-turn-context.mjs')).buildMemoryTurnContext });
  }
  engines.push({ label: 'source', Store: DatedMemoryStore, Rag: LocalMemoryRag, turn: buildMemoryTurnContext });
  const root = await mkdtemp(path.join(tmpdir(), 'hexigrid-retrieval-scale-'));
  t.diagnostic(root);
  const { entries, queries, hidden } = history();
  let networkAttempts = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    networkAttempts++;
    throw new Error('Network disabled in local retrieval benchmark');
  };
  try {
    const store = new DatedMemoryStore({ root: path.join(root, 'logs') });
    await store.applySyncHistory({ lineageId, before: [], history: entries, assertAuthorized() {} });
    const indexer = new LocalMemoryRag({ store, root: path.join(root, 'hybrid') });
    try {
      const start = performance.now();
      const { indexed } = await indexer.indexRange({ lineageId, from: date, to: date });
      assert.equal(indexed, entries.length);
      t.diagnostic(`${indexed} indexed in ${(performance.now() - start).toFixed(1)} ms`);
    } finally { await indexer.close(); }
    for (const mode of ['lexical', 'hybrid']) {
      for (const engine of engines) {
        const hits = await measure(t, engine, root, queries, hidden, mode);
        if (engine.label === 'source') {
          assert.equal(hits.literal, examples.length);
          assert.equal(hits.unrelated, 1);
          assert.equal(hits.paraphrase, mode === 'hybrid' ? examples.filter(([, , query]) => query).length : 0);
        }
      }
    }
    assert.equal(networkAttempts, 0);
  } finally {
    globalThis.fetch = originalFetch;
    await rm(root, { recursive: true, force: true });
  }
});
