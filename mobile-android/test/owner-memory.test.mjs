import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { normalizeOwnerMemory } from '../../lib/owner-memory.mjs';

const source = await readFile(new URL('../android-owner-memory.js', import.meta.url), 'utf8');

function fixture({ failSave = false } = {}) {
  const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  const window = { HexiGridSkillSchema: import('../../public/agent-skills.mjs').then(schema => Object.fromEntries(
    Object.entries(schema).filter(([, value]) => typeof value === 'function').map(([name, value]) => [name, (...args) => value(...args.map(clone))])
  )) };
  let domReady = () => {};
  const dispatchedEvents = [];
  const options = new Map(['facts', 'notes', 'skills'].map(value => [value, { disabled: false, textContent: value, value }]));
  const store = { value: 'facts', querySelector: selector => options.get(selector.match(/"(.*?)"/)[1]),
    dispatchEvent: event => { dispatchedEvents.push(event.type); return true; } };
  const help = { textContent: '' };
  const quarantineReview = { hidden: false };
  const heading = { textContent: 'Saved context for each agent' };
  const description = { textContent: 'Browse notes, dated facts and versioned skills.' };
  const section = { querySelector: selector => selector === '.memory-review-heading h3' ? heading : selector === '.memory-review-heading p' ? description : null };
  store.closest = () => section;
  const document = { addEventListener: (name, handler) => { if (name === 'DOMContentLoaded') domReady = handler; },
    querySelector: selector => selector === '#memoryRecallStore' ? store : selector === '#memoryRecallStoreHelp' ? help : selector === '#skillQuarantineReview' ? quarantineReview : null };
  vm.runInNewContext(source, { window, document, crypto: webcrypto, TextEncoder, Event, Date, JSON, String, Number, Object, Array, Set, RegExp, Error, Promise });
  const state = { settings: { workMode: 'converse', approvalPolicy: 'review' }, agents: [{ id: 'agent-a', name: 'Agent A' }], memories: [], agentSkills: [], activity: [], receipts: [] };
  let writes = 0;
  const request = (path, method = 'GET', body = {}) => window.HexiGridAndroidOwnerMemory.request({
    url: new URL(path, 'https://hexigrid.test'), method, options: { body: JSON.stringify(body) }, state,
    save: async () => { writes += 1; if (failSave) throw new Error('vault write failed'); },
    addActivity: (kind, detail) => state.activity.unshift({ kind, detail }),
    addReceipt: receipt => state.receipts.unshift(receipt)
  });
  return { state, request, writes: () => writes, domReady, options, store, help, quarantineReview, dispatchedEvents };
}

test('Android owner notes use the shared hash-linked memory format and enforce revision conflicts', async () => {
  const f = fixture();
  const created = await f.request('/api/agents/agent-a/memories', 'POST', {
    category: 'Projects', content: 'HexiGrid stays local while offline', importance: 5,
    status: 'conditional', valid_while: 'While the phone has no network', evidence_excerpt: 'Observed in airplane mode.'
  });
  assert.match(created.memory.id, /^memory-[0-9a-f-]{36}$/);
  assert.equal(created.memory.audit.version, 2);
  assert.equal(normalizeOwnerMemory(created.memory).content, 'HexiGrid stays local while offline');
  assert.equal(f.writes(), 1);

  const current = await f.request('/api/agents/agent-a/memories?depth=0');
  assert.equal(current.memories.length, 1);
  assert.equal(current.memories[0].revisions, undefined);
  assert.equal(current.memories[0].evidence_excerpt, undefined);
  assert.equal(current.memories[0].valid_while, 'While the phone has no network');

  const revised = await f.request(`/api/memories/${created.memory.id}`, 'PATCH', {
    expectedRevision: 0, content: 'HexiGrid stores this locally while offline',
    status: 'conditional', valid_while: 'While this device remains offline',
    evidence_excerpt: 'A second airplane-mode check confirmed it.', reason: 'Clarified the condition'
  });
  assert.equal(revised.memory.id, created.memory.id);
  assert.equal(revised.memory.revisions.length, 1);
  assert.equal(revised.memory.revisions[0].audit.sequence, 1);
  assert.equal(normalizeOwnerMemory(revised.memory).content, 'HexiGrid stores this locally while offline');
  await assert.rejects(() => f.request(`/api/memories/${created.memory.id}`, 'PATCH', {
    expectedRevision: 0, content: 'Stale write', reason: 'Should conflict'
  }), { status: 409 });

  const history = await f.request(`/api/agents/agent-a/memories?depth=1`);
  assert.equal(history.memories[0].revision_count, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(history.memories[0].revisions[0].changes.evidence_excerpt)), { changed: true });
  const evidence = await f.request('/api/agents/agent-a/memories?depth=2');
  assert.equal(evidence.memories[0].evidence_excerpt, 'A second airplane-mode check confirmed it.');
  assert.equal(normalizeOwnerMemory(evidence.memories[0]).content, 'HexiGrid stores this locally while offline');

  await f.request(`/api/memories/${created.memory.id}`, 'DELETE', { expectedRevision: 1 });
  assert.equal(f.state.memories[0].status, 'historical');
  assert.equal((await f.request('/api/agents/agent-a/memories?standing=inactive')).memories[0].content, undefined);
  assert.equal(normalizeOwnerMemory(f.state.memories[0]).status, 'historical');
});

test('Android owner confirmation, overdue recheck, plan-mode denial, and failed-save rollback are explicit', async () => {
  const f = fixture();
  const created = await f.request('/api/agents/agent-a/memories', 'POST', { content: 'Check this source', verify_by: '2020-01-01' });
  const confirmed = await f.request(`/api/memories/${created.memory.id}/confirm`, 'POST', { expectedRevision: 0, why: 'Checked against the source', approved: true });
  assert.equal(normalizeOwnerMemory(confirmed.memory).verification, 'owner-confirmed');
  const rechecked = await f.request(`/api/memories/${created.memory.id}/confirm`, 'POST', {
    expectedRevision: 1, nextVerifyBy: '2099-01-01', why: 'Rechecked the current source', approved: true
  });
  assert.equal(rechecked.memory.verify_by, '2099-01-01');
  assert.equal(rechecked.memory.revisions.length, 3);
  assert.equal(normalizeOwnerMemory(rechecked.memory).verification, 'owner-confirmed');
  assert.equal(f.writes(), 3);

  f.state.settings.workMode = 'plan';
  await assert.rejects(() => f.request('/api/agents/agent-a/memories', 'POST', { content: 'Must not write' }), { status: 403 });
  assert.equal(f.state.memories.length, 1);
  f.state.settings.workMode = 'converse';
  const rollback = fixture({ failSave: true });
  const before = { memories: rollback.state.memories, activity: rollback.state.activity, receipts: rollback.state.receipts };
  await assert.rejects(() => rollback.request('/api/agents/agent-a/memories', 'POST', { content: 'Must roll back' }), /vault write failed/);
  assert.equal(rollback.state.memories, before.memories);
  assert.equal(rollback.state.activity, before.activity);
  assert.equal(rollback.state.receipts, before.receipts);
});

test('Android recall rejects forged confirmation and reports capped revision history accurately', async () => {
  const f = fixture();
  f.state.memories = [{ id: 'memory-untrusted', agentId: 'agent-a', category: 'Temporary', content: 'External claim', importance: 3,
    source: 'agent', status: 'active', verification: 'owner-confirmed', createdAt: '2020-01-01T00:00:00.000Z',
    updatedAt: '2020-01-01T00:00:00.000Z', revisions: [{ at: '2020-01-01T00:00:00.000Z', by: 'agent', why: 'Claimed confirmation',
      changes: { verification: { from: 'unverified', to: 'owner-confirmed' } } }] }];
  const recalled = await f.request('/api/agents/agent-a/memories?depth=1');
  assert.equal(recalled.memories[0].verification, 'unverified');
  assert.equal(recalled.memories[0].stale, true);
  assert.equal(recalled.memories[0].revision_count, 1);
  assert.equal(recalled.memories[0].revisions_truncated, false);

  f.state.memories[0].verification = 'unverified';
  f.state.memories[0].revisions = Array.from({ length: 101 }, (_, index) => ({ at: '2020-01-01T00:00:00.000Z', by: 'owner',
    why: `Revision ${index + 1}`, changes: {} }));
  const capped = await f.request('/api/agents/agent-a/memories?depth=1');
  assert.equal(capped.memories[0].revision_count, 101);
  assert.equal(capped.memories[0].revisions.length, 100);
  assert.equal(capped.memories[0].revisions_truncated, true);
});

test('Android Memory opens on private notes and exposes locally available skills while labeling host-only stores', () => {
  const f = fixture();
  f.domReady();
  assert.equal(f.store.value, 'notes');
  assert.deepEqual(f.dispatchedEvents, ['change'], 'the renderer must be notified so its filters match the phone vault');
  assert.equal(f.options.get('facts').disabled, true);
  assert.equal(f.options.get('skills').disabled, false);
  assert.match(f.help.textContent, /direct model context/);
  assert.equal(f.options.get('facts').textContent, 'facts · computer host required');
  assert.equal(f.options.get('skills').textContent, 'skills');
  assert.equal(f.store.closest().querySelector('.memory-review-heading h3').textContent, 'Saved context for each agent');
  assert.match(f.store.closest().querySelector('.memory-review-heading p').textContent, /versioned skills.*encrypted vault/);
  assert.equal(f.quarantineReview.hidden, true);
});

test('Android skill vault uses the shared versioned schema, continuity scope and owner-reviewed write policy', async () => {
  const f = fixture();
  f.state.settings.workMode = 'build';
  const draft = { name: 'Use local project notes', whenToUse: 'When the owner asks about the current project context',
    procedure: 'Search the project notes and cite the matching source.', successCheck: 'The answer names the correct source.', why: 'Save a reusable checked procedure.' };
  await assert.rejects(() => f.request('/api/agents/agent-a/skills', 'POST', draft), { status: 409 });
  assert.equal(f.state.agentSkills.length, 0);
  const created = await f.request('/api/agents/agent-a/skills', 'POST', { ...draft, approved: true });
  assert.match(created.skill.id, /^agent-skill-[0-9a-f-]{36}$/);
  assert.equal(created.skill.revision, 1);
  assert.equal(created.skill.verification, 'owner-confirmed');
  assert.match(f.state.agents[0].continuityLineage.id, /^lineage-[0-9a-f-]{36}$/);
  assert.equal(f.state.agentSkills[0].revisions[0].why, draft.why);
  assert.equal(JSON.stringify(f.state.receipts).includes(draft.procedure), false);

  const listed = await f.request('/api/agents/agent-a/skills?limit=5');
  assert.deepEqual(JSON.parse(JSON.stringify(listed.skills.map(skill => skill.id))), [created.skill.id]);
  const revised = await f.request(`/api/agents/agent-a/skills/${created.skill.id}/revise`, 'POST', {
    changes: { procedure: 'Search the project notes and cite the exact matching source.' }, expectedRevision: 1,
    why: 'Make source attribution explicit.', approved: true
  });
  assert.equal(revised.skill.revision, 2);
  const history = await f.request(`/api/agents/agent-a/skills/${created.skill.id}?depth=1`);
  assert.equal(history.revisions.length, 2);
  assert.equal(history.revisions[0].verification, 'owner-confirmed');
  await assert.rejects(() => f.request(`/api/agents/agent-a/skills/${created.skill.id}/revise`, 'POST', {
    changes: { procedure: 'Stale update.' }, expectedRevision: 1, why: 'Conflict.', approved: true
  }), { status: 409 });
  f.state.settings.workMode = 'plan';
  await assert.rejects(() => f.request(`/api/agents/agent-a/skills/${created.skill.id}/revise`, 'POST', {
    changes: { procedure: 'Plan-mode update.' }, expectedRevision: 2, why: 'Must be denied.', approved: true
  }), { status: 403 });
});

test('Android skill create rejects risky content and rolls back a failed encrypted-vault save', async () => {
  const draft = { name: 'Credential use', whenToUse: 'When the owner asks about a service connection',
    procedure: `Use this api_key: ${'sk-' + 'abcdefghijklmnopqrstuvwxyz'}`, successCheck: 'The connection works.', why: 'Must be quarantined.', approved: true };
  const risky = fixture(); risky.state.settings.workMode = 'build';
  await assert.rejects(() => risky.request('/api/agents/agent-a/skills', 'POST', draft));
  assert.equal(risky.state.agentSkills.length, 0);
  assert.equal(risky.state.agents[0].continuityLineage, undefined);

  const rollback = fixture({ failSave: true }); rollback.state.settings.workMode = 'build';
  await assert.rejects(() => rollback.request('/api/agents/agent-a/skills', 'POST', { ...draft, procedure: 'A safe procedure.', approved: true }), /vault write failed/);
  assert.equal(rollback.state.agentSkills.length, 0);
  assert.equal(rollback.state.agents[0].continuityLineage, undefined);
  assert.equal(rollback.state.activity.length, 0);
  assert.equal(rollback.state.receipts.length, 0);
});
