import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatedMemoryStore } from '../lib/dated-memory.mjs';
import { commitMemoryCorrection } from '../lib/memory-correction-service.mjs';
import { buildMemoryTurnContext } from '../lib/memory-turn-context.mjs';
import { LocalMemoryRag } from '../lib/local-memory-rag.mjs';

const lineageId = 'lineage-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const agentId = 'agent-correction-qa';
const scope = { projectId: 'correction-qa' };
const authority = { agentId, lineageId, author: { kind: 'owner', id: 'owner-qa' } };
const at = '2026-10-02T12:00:00.000Z';
const later = '2026-10-03T12:01:00.000Z';

async function fixture(t, beforeCleanup = async () => {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'hexigrid-correction-atomic-'));
  t.after(async () => { await beforeCleanup(); await rm(root, { recursive: true, force: true }); });
  const store = new DatedMemoryStore({ root });
  const saved = await store.append({ lineageId, agentId, createdAt: at,
    text: 'Old greenhouse entrance: ' + '東門 '.repeat(900), contextScope: scope });
  const request = { lineageId, id: saved.entry.id, expectedRevision: 0, createdAt: later,
    changes: { text: 'Correct greenhouse entrance: ' + '西門 '.repeat(900) },
    source: { kind: 'owner-feedback', text: 'The retained owner inspection states the entrance changed.' },
    by: 'owner:owner-qa', why: 'The owner corrected the entrance.',
    expectedNextBehavior: 'Check the current entrance before answering.' };
  return { root, store, request };
}

test('canonical correction and bounded mistake commit together and preserve the full original', async t => {
  const { root, store, request } = await fixture(t);
  const receipt = await commitMemoryCorrection({ store, request, authority, assertAuthorized() {} });
  assert.match(receipt.mistakeId, /^mistake-/);
  assert.equal(receipt.committedDate, '2026-10-03', 'indexing uses the actual correction log date');
  const restored = new DatedMemoryStore({ root });
  const current = await restored.getById({ lineageId, id: request.id, depth: 2 });
  const mistakes = await restored.listMemoryMistakes({ lineageId, agentId, contextScope: scope });
  assert.equal(current.revision, 1);
  assert.equal(current.text, request.changes.text);
  assert.ok(current.revisions[0].previous.text.length > 2048);
  assert.equal(mistakes.length, 1);
  assert.equal(mistakes[0].status, 'historical');
  assert.equal(mistakes[0].importance, 1);
  const record = mistakes[0].metadata.memoryMistake.record;
  assert.ok(Buffer.byteLength(record.whatWentWrong, 'utf8') <= 2048);
  assert.ok(Buffer.byteLength(record.correction, 'utf8') <= 2048);
  assert.match(record.whatWentWrong, /excerpt limited/);
  assert.doesNotMatch(record.whatWentWrong, /\uFFFD/);
  const retried = await commitMemoryCorrection({ store: restored, request: { ...request, createdAt: '2026-10-04T12:00:00.000Z' },
    authority: { ...authority, author: { kind: 'owner', id: 'owner-new-session' } }, assertAuthorized() {} });
  assert.equal(retried.duplicate, true);
  assert.equal(retried.revisionId, receipt.revisionId);
  assert.equal(retried.mistakeId, receipt.mistakeId);
  assert.equal((await restored.listMemoryMistakes({ lineageId, agentId, contextScope: scope })).length, 1);
  for (const depth of [0, 1]) {
    const shallow = await restored.getById({ lineageId, id: mistakes[0].id, depth });
    assert.equal(shallow.metadata.memoryMistake.record.evidence.excerpt, undefined,
      'nested canonical metadata cannot bypass the requested source-evidence depth');
  }
});

test('authority revoked after preparation withholds both correction and mistake at the atomic write', async t => {
  const { store, request } = await fixture(t);
  let allowed = true;
  const append = store.appendCorrection.bind(store);
  store.appendCorrection = async options => {
    allowed = false;
    return append(options);
  };
  await assert.rejects(commitMemoryCorrection({ store, request, authority,
    assertAuthorized() { if (!allowed) throw new Error('Authority revoked before durable rename.'); } }), /Authority revoked/);
  const current = await store.getById({ lineageId, id: request.id, depth: 2 });
  assert.equal(current.revision, 0);
  assert.equal(current.revisions.length, 0);
  assert.equal((await store.listMemoryMistakes({ lineageId, agentId, contextScope: scope })).length, 0);
});

test('queued source mutations invalidate a read dependency before the atomic correction write', async t => {
  const { store, request } = await fixture(t);
  const sourceLineage = 'lineage-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const source = await store.append({ lineageId: sourceLineage, agentId: 'source-agent', createdAt: at,
    text: 'Synthetic prior source.', contextScope: scope });
  const pinned = store.getMutationState({ lineageId: sourceLineage });
  assert.deepEqual(pinned, { version: 1, pending: 0 });
  const append = store.appendCorrection.bind(store);
  let sourceMutation;
  store.appendCorrection = async options => {
    sourceMutation = store.appendRevision({ lineageId: sourceLineage, id: source.entry.id,
      expectedRevision: 0, createdAt: later, by: 'owner:owner-qa', why: 'Source was rejected during target preparation.',
      changes: { status: 'rejected' } });
    assert.equal(store.getMutationState({ lineageId: sourceLineage }).pending, 1,
      'dependency changes are visible immediately when queued, before async execution');
    return append(options);
  };
  await assert.rejects(commitMemoryCorrection({ store, request, authority, assertAuthorized() {
    const state = store.getMutationState({ lineageId: sourceLineage });
    if (state.version !== pinned.version || state.pending) throw new Error('Source dependency changed.');
  } }), /Source dependency changed/);
  await sourceMutation;
  assert.deepEqual(store.getMutationState({ lineageId: sourceLineage }), { version: 2, pending: 0 });
  assert.equal((await store.getById({ lineageId, id: request.id, depth: 2 })).revision, 0);
  assert.equal((await store.listMemoryMistakes({ lineageId, agentId, contextScope: scope })).length, 0);
});

test('replay cannot omit an optional validity change from the original correction', async t => {
  const { store, request } = await fixture(t);
  const original = { ...request, changes: { ...request.changes, valid_while: 'The entrance remains open.' } };
  const receipt = await commitMemoryCorrection({ store, request: original, authority, assertAuthorized() {} });
  await assert.rejects(commitMemoryCorrection({ store, request, authority, assertAuthorized() {} }), /revision conflict/);
  const retry = await commitMemoryCorrection({ store, request: original, authority, assertAuthorized() {} });
  assert.equal(retry.revisionId, receipt.revisionId);
  assert.equal(retry.duplicate, true);
});

test('concurrent same-revision corrections cannot duplicate either canonical record', async t => {
  const { store, request } = await fixture(t);
  const results = await Promise.allSettled([0, 1].map(() => commitMemoryCorrection({
    store, request, authority, assertAuthorized() {} })));
  assert.equal(results.filter(row => row.status === 'fulfilled').length, 1);
  assert.equal(results.filter(row => row.status === 'rejected').length, 1);
  assert.equal((await store.getById({ lineageId, id: request.id, depth: 2 })).revision, 1);
  assert.equal((await store.listMemoryMistakes({ lineageId, agentId, contextScope: scope })).length, 1);
});

test('a legacy correction without a canonical mistake receipt cannot acquire one by retry', async t => {
  const { store, request } = await fixture(t);
  await store.appendCorrection(request);
  await assert.rejects(commitMemoryCorrection({ store, request, authority, assertAuthorized() {} }), /no matching canonical mistake receipt/);
  assert.equal((await store.getById({ lineageId, id: request.id, depth: 2 })).revision, 1);
  assert.equal((await store.listMemoryMistakes({ lineageId, agentId, contextScope: scope })).length, 0);
});

test('future warnings share one relevance query, include project-wide context and omit unrelated or rejected records', async t => {
  let rag;
  const { root, store, request } = await fixture(t, () => rag?.close());
  await commitMemoryCorrection({ store, request, authority, assertAuthorized() {} });
  rag = new LocalMemoryRag({ root: path.join(root, 'index'), store });
  let queries = 0;
  const score = rag.scoreCandidates.bind(rag);
  rag.scoreCandidates = async options => { queries++; return score(options); };
  const options = { store, rag, lineageId, scope: { projectId: scope.projectId, topicId: 'entrances' },
    latestMessage: 'Which greenhouse entrance is current?' };
  const context = await buildMemoryTurnContext(options);
  assert.equal(queries, 1, 'facts and warnings do not independently embed the same query');
  assert.equal(context.mistakeCount, 1);
  assert.match(context.text, /Old greenhouse entrance/);
  assert.match(context.text, /contentExcerpt/);
  assert.doesNotMatch(context.text, /retained owner inspection/);
  const warningSection = context.text.slice(context.text.indexOf('[RELEVANT PAST MISTAKES'), context.text.indexOf('[[END HEXIGRID MEMORY DATA]]'));
  assert.ok(Buffer.byteLength(warningSection.trim(), 'utf8') <= 4096);
  const unrelated = await buildMemoryTurnContext({ ...options, latestMessage: 'Unrelated quartz spacecraft' });
  assert.doesNotMatch(unrelated.text, /Old greenhouse entrance/);
  const mistake = (await store.listMemoryMistakes({ lineageId, agentId, contextScope: scope }))[0];
  await store.appendRevision({ lineageId, id: mistake.id, expectedRevision: 0, createdAt: '2026-10-04T12:00:00.000Z',
    by: 'owner:owner-qa', why: 'Owner rejected the retained warning.', changes: { status: 'rejected' } });
  const rejected = await buildMemoryTurnContext(options);
  assert.doesNotMatch(rejected.text, /Old greenhouse entrance/);
});

test('reopened turns use only the current correction within its validity window, preserving the ledger', async t => {
  let rag;
  const { root, store, request } = await fixture(t, () => rag?.close());
  const first = await commitMemoryCorrection({ store, request, authority, assertAuthorized() {} });
  const condition = 'Only while the service tunnel is open.';
  const valid_from = '2026-10-05T00:00:00.000Z';
  const valid_until = '2026-10-07T00:00:00.000Z';
  const second = await commitMemoryCorrection({ store, authority, assertAuthorized() {}, request: {
    ...request, expectedRevision: 1, createdAt: '2026-10-04T00:00:00.000Z',
    changes: { text: 'The greenhouse entrance is now the south gate.', status: 'conditional',
      valid_while: condition, valid_from, valid_until, verify_by: '2026-10-05' },
    expectedNextBehavior: 'Check the service tunnel before using the south gate.'
  } });
  const restored = new DatedMemoryStore({ root });
  rag = new LocalMemoryRag({ root: path.join(root, 'index'), store: restored });
  const turn = now => buildMemoryTurnContext({ store: restored, rag, lineageId, agentId, scope,
    latestMessage: 'Which greenhouse entrance is current?', now: Date.parse(now) });
  const before = await turn('2026-10-04T23:59:59.999Z');
  assert.equal(before.status, 'empty', 'a future correction must not revive its predecessor');
  const current = await turn(valid_from);
  assert.equal(current.mistakeCount, 1);
  assert.ok(current.text.includes(second.mistakeId));
  assert.ok(!current.text.includes(first.mistakeId));
  assert.ok(current.text.slice(current.text.indexOf('[RELEVANT PAST MISTAKES')).includes(condition));
  const stale = await turn('2026-10-06T00:00:00.000Z');
  assert.equal(stale.mistakeCount, 0);
  assert.match(stale.text, /STALE/);
  assert.equal((await turn(valid_until)).status, 'empty');
  const audit = await restored.listMemoryMistakes({ lineageId, agentId, contextScope: scope });
  assert.deepEqual(audit.map(row => row.metadata.memoryMistake.record.id), [second.mistakeId, first.mistakeId]);
});

test('a fact retired while scoring cannot return through its separate warning', async t => {
  let rag;
  const { root, store, request } = await fixture(t, () => rag?.close());
  await commitMemoryCorrection({ store, request, authority, assertAuthorized() {} });
  rag = new LocalMemoryRag({ root: path.join(root, 'index'), store });
  const score = rag.scoreCandidates.bind(rag);
  rag.scoreCandidates = async input => {
    const result = await score(input);
    await store.appendRevision({ lineageId, id: request.id, expectedRevision: 1,
      by: request.by, why: 'Owner retired this entrance.', changes: { status: 'historical' },
      createdAt: '2026-10-04T12:00:00.000Z' });
    return result;
  };
  const context = await buildMemoryTurnContext({ store, rag, lineageId, agentId, scope,
    latestMessage: 'Which greenhouse entrance is current?' });
  assert.equal(context.status, 'empty');
  assert.equal((await store.getById({ lineageId, id: request.id })).status, 'historical');
});

test('erasing a correction removes all its paired receipts and preserves a different correction using the same evidence', async t => {
  let rag;
  const { store, root, request } = await fixture(t, () => rag?.close());
  const source = { ...request.source, id: 'feedback-shared-inspection-001' };
  const correct = (id, expectedRevision, text) => commitMemoryCorrection({ store, authority, assertAuthorized() {},
    request: { ...request, source, id, expectedRevision, changes: { text } } });
  await correct(request.id, 0, 'Greenhouse entrance moved to Hawthorn.');
  await correct(request.id, 1, 'Greenhouse entrance moved to Magnolia.');
  const other = await store.append({ lineageId, agentId, text: 'The cycle rack was near the lane.', createdAt: later, contextScope: scope });
  const retained = await correct(other.entry.id, 0, 'The cycle rack is near the fountain.');
  assert.equal(await store.hardDelete({ lineageId, id: request.id }), true);
  const reopened = new DatedMemoryStore({ root });
  const audit = await reopened.listMemoryMistakes({ lineageId, agentId, contextScope: scope });
  assert.deepEqual(audit.map(entry => entry.metadata.memoryMistake.record.id), [retained.mistakeId]);
  for (const date of ['2026-10-02', '2026-10-03']) {
    const bytes = await readFile(path.join(root, lineageId, date + '.json'), 'utf8');
    assert.doesNotMatch(bytes, /greenhouse|magnolia|hawthorn/i);
  }
  rag = new LocalMemoryRag({ root: path.join(root, 'index'), store: reopened });
  const context = await buildMemoryTurnContext({ store: reopened, rag, lineageId, agentId, scope,
    latestMessage: 'Which greenhouse entrance is current?' });
  assert.doesNotMatch(context.text, /greenhouse|magnolia|hawthorn/i);
});

test('a live contradiction or an expiry during ranking cannot reassert a correction through its warning', async t => {
  let rag;
  const { store, root, request } = await fixture(t, () => rag?.close());
  const valid_until = '2026-10-05T00:00:00.000Z';
  const setup = { ...request, changes: { text: 'The current greenhouse entrance is east.', valid_until } };
  await commitMemoryCorrection({ store, request: setup, authority, assertAuthorized() {} });
  const alternative = await store.append({ agentId, lineageId, contextScope: scope, createdAt: later,
    text: 'The current greenhouse entrance is west.', valid_until });
  const reopened = new DatedMemoryStore({ root });
  rag = new LocalMemoryRag({ root: path.join(root, 'index'), store: reopened });
  const rank = rag.scoreCandidates.bind(rag);
  let clock = Date.parse(later);
  const turn = () => buildMemoryTurnContext({ store: reopened, rag, lineageId, agentId, scope,
    latestMessage: 'Which greenhouse entrance is current?', now: () => clock });
  assert.equal((await turn()).mistakeCount, 1);
  rag.scoreCandidates = async options => {
    const scores = await rank(options);
    clock = Date.parse(valid_until);
    return scores;
  };
  assert.equal((await turn()).text, '');
  clock = Date.parse(later);
  rag.scoreCandidates = async options => {
    const scores = await rank(options);
    await store.appendConflictLink({ lineageId, fromId: request.id, toId: alternative.entry.id,
      relation: 'contradicts', expectedFromRevision: 1, expectedToRevision: 0, by: request.by,
      evidence: request.source, why: 'The two entrances conflict.', createdAt: later });
    return scores;
  };
  const conflicting = await turn();
  assert.equal(conflicting.mistakeCount, 0);
  assert.match(conflicting.text, /CONFLICT/);
  const filter = { lineageId, agentId, contextScope: { ...scope, topicId: 'entrances' }, nowMs: clock, currentOnly: true };
  assert.deepEqual(await reopened.listMemoryMistakes({ ...filter, includeProjectWide: true }), []);
  assert.equal((await reopened.listMemoryMistakes({ ...filter, includeProjectWide: true, currentOnly: false })).length, 1);
  assert.deepEqual(await reopened.listMemoryMistakes({ ...filter, currentOnly: false }), []);
});

test('moving a corrected fact cannot carry private examples into a new scope or expose a media profile', async t => {
  let rag;
  const { store, root, request } = await fixture(t, () => rag?.close());
  await commitMemoryCorrection({ store, request, authority, assertAuthorized() {} });
  const moved = { projectId: 'private-project' };
  const revise = (expectedRevision, changes) => store.appendRevision({ lineageId, id: request.id,
    expectedRevision, changes, by: request.by, why: 'Owner changed where this information belongs.', createdAt: later });
  await revise(1, { contextScope: moved });
  const reopened = new DatedMemoryStore({ root });
  rag = new LocalMemoryRag({ root: path.join(root, 'index'), store: reopened });
  const turn = scope => buildMemoryTurnContext({ store: reopened, rag, lineageId, agentId, scope,
    latestMessage: 'Which greenhouse entrance is current?' });
  assert.equal((await turn(scope)).text, '');
  const current = await turn(moved);
  assert.equal(current.mistakeCount, 0);
  assert.match(current.text, /Correct greenhouse entrance/);
  assert.doesNotMatch(current.text, /Old greenhouse entrance/);
  await revise(2, { contextScope: scope, metadata: { linkedProfile: { kind: 'media' } } });
  assert.equal((await turn(scope)).text, '');
  assert.equal((await reopened.listMemoryMistakes({ lineageId, agentId, contextScope: scope })).length, 1);
});

test('reopened scoped turns rank corrections once and recheck facts and warnings in one fresh read', async t => {
  let rag;
  const { store, root, request } = await fixture(t, () => rag?.close());
  const topics = [
    ['preferences', 'jasmine tea', 'I prefer jasmine tea hot.', 'I prefer jasmine tea iced.'],
    ['art', 'lighthouse mural', 'The lighthouse mural uses ochre.', 'The lighthouse mural uses indigo.'],
    ['build', 'cobalt compiler', 'Run the cobalt compiler in debug mode.', 'Run the cobalt compiler in release mode.']
  ];
  const checks = [];
  for (const [topicId, query, previous, text] of topics) {
    const contextScope = { ...scope, topicId };
    const { entry } = await store.append({ lineageId, agentId, contextScope, createdAt: at, text: previous });
    const correction = await commitMemoryCorrection({ store, authority, assertAuthorized() {}, request: {
      ...request, id: entry.id, changes: { text }, expectedNextBehavior: text
    } });
    checks.push({ contextScope, query, text, id: correction.mistakeId });
  }
  const reopened = new DatedMemoryStore({ root });
  rag = new LocalMemoryRag({ root: path.join(root, 'index'), store: reopened });
  let reads = 0;
  for (const method of ['listTurnContext', 'listContext', 'listMemoryMistakes', 'getByIds']) {
    if (!reopened[method]) continue;
    const read = reopened[method].bind(reopened);
    reopened[method] = (...args) => { reads++; return read(...args); };
  }
  const elapsed = [];
  const rounds = process.env.HEXIGRID_MEMORY_MEASURE ? 11 : 1;
  let bytes = 0;
  for (let i = 0; i < rounds; i++) {
    bytes = 0;
    for (const check of checks) {
      const start = performance.now();
      const context = await buildMemoryTurnContext({ store: reopened, rag, lineageId, agentId,
        ownerNoteAgentId: agentId, scope: check.contextScope, latestMessage: check.query, now: Date.parse(later) });
      if (i) elapsed.push(performance.now() - start);
      assert.equal(context.mistakeCount, 1);
      assert.ok(context.text.includes(check.id) && context.text.includes(check.text));
      assert.ok(checks.every(other => other === check || !context.text.includes(other.id)));
      bytes += Buffer.byteLength(context.text);
    }
  }
  if (elapsed.length) t.diagnostic(JSON.stringify({ turns: elapsed.length,
    medianMs: elapsed.sort((a,b) => a - b)[Math.floor(elapsed.length / 2)], readsPerTurn: reads / rounds / checks.length,
    promptBytesPerThreeTurns: bytes }));
  assert.equal(reads, rounds * checks.length * 2);
});
