import test from 'node:test';
import assert from 'node:assert/strict';
import { runWorkbench, workbenchTarget } from '../lib/agent-workbench.mjs';

test('task workbench operations use the existing task permission and risk level', () => {
  assert.equal(workbenchTarget({ tool: 'tasks.create', input: { task: {} } }).grant, 'workbench-tasks');
  assert.equal(workbenchTarget({ tool: 'tasks.create', input: { task: {} } }).risk, 'medium');
  assert.equal(workbenchTarget({ tool: 'tasks.update', input: { taskId: 'task-a', revision: 'r', changes: {} } }).risk, 'medium');
  assert.equal(workbenchTarget({ tool: 'tasks.create', input: { task: {} } }).capability, 'schedule');
  assert.equal(workbenchTarget({ tool: 'tasks.create', input: { task: { kind:'assignment' } } }).capability, 'spawn_subagents');
  const state = { tasks: [{ id:'task-a', kind:'automation' }, { id:'task-b', kind:'assignment' }] };
  assert.equal(workbenchTarget({ tool:'tasks.cancel', input:{ taskId:'task-a', revision:'r' } }, state).capability, 'schedule');
  assert.equal(workbenchTarget({ tool:'tasks.cancel', input:{ taskId:'task-b', revision:'r' } }, state).capability, 'spawn_subagents');
});

function fixture() {
  const actor = { id: 'agent-a', name: 'A', continuityLineage: { id: 'lineage-a', activityState: 'active' } };
  const teammate = { id: 'agent-b', name: 'B', continuityLineage: { id: 'lineage-b', activityState: 'active' } };
  const room = { id: 'room-existing', name: 'Existing', description: '', agentIds: ['agent-a'], messages: [
    { id: 'message-a', role: 'user', content: 'Keep me.' }
  ], createdAt: new Date(0).toISOString() };
  const state = { agents: [actor, teammate], rooms: [room], settings: {}, agentSkills: [] };
  const changes = [];
  const workspace = {
    roomsChanged() {},
    updateRoom(target, patch, assertCurrent) {
      assertCurrent();
      changes.push({ id: target.id, patch: structuredClone(patch) });
      Object.assign(target, patch);
    },
    updateProfileCapabilities(target, requested, assertCurrent) {
      assertCurrent();
      target.activeCapabilities = [...requested];
    }
  };
  const context = { state, actor, changes, workspace, room };
  const run = (tool, input, assertCurrent = () => {}) => runWorkbench(state, actor, { tool, input }, 'room-agent:agent-a',
    undefined, () => ({}), {}, assertCurrent, { run() {} }, workspace);
  return { ...context, run };
}

test('an iLands draft uses the acting profile and the existing profile edit grant', () => {
  const { state, actor } = fixture();
  const action = { tool: 'ilands.passport-draft', input: { role: 'Project guide', voice: 'Friendly', memories: ['The checklist is saved'] } };
  assert.equal(workbenchTarget(action, state).grant, 'workbench-profiles-edit');
  assert.equal(workbenchTarget(action, state).capability, 'write_workspace');
  assert.throws(() => workbenchTarget({ ...action, input: { ...action.input, agentId: 'someone-else' } }, state), /Invalid HexiGrid tool arguments/);
  const authorize = () => {};
  const result = runWorkbench(state, actor, action, 'room-agent:agent-a', undefined, undefined, undefined, authorize, undefined, {
    prepareIlandsPassport(profile, input, recheck) {
      assert.equal(profile, actor);
      assert.equal(input, action.input);
      assert.equal(recheck, authorize);
      return { status: 'awaiting_owner_review' };
    },
  });
  assert.equal(result.status, 'awaiting_owner_review');
});

test('browser controls have separate grants and use the authenticated profile identity', () => {
  const { actor, state } = fixture();
  const device = '01234567-89ab-cdef-0123-456789abcdef';
  const action = { tool: 'browser.open', input: { device, url: 'https://example.com' } };
  assert.equal(workbenchTarget(action).grant, 'browser-control');
  assert.equal(workbenchTarget(action).capability, 'run_tools');
  assert.equal(workbenchTarget({ tool: 'browser.read', input: { device, tabId: device } }).grant, 'browser-read');
  assert.equal(workbenchTarget({ tool: 'browser.click', input: { device, tabId: device, snapshot: device, ref: 1 } }).capability, 'external_write');
  assert.throws(() => workbenchTarget({ ...action, input: { ...action.input, actor: 'other-profile' } }), /Invalid HexiGrid tool arguments/);
  assert.throws(() => workbenchTarget({ ...action, input: { ...action.input, url: 'file:///private' } }), /valid browser action/);
  assert.throws(() => workbenchTarget({ ...action, input: { ...action.input, url: 'https://example:fixture@example.com' } }), /valid browser action/);
  assert.throws(() => runWorkbench(state, actor, action, 'room-agent:agent-a'), /from the chat/);
  const result = runWorkbench(state, actor, { ...action, roomId: 'room-existing' }, 'room-agent:agent-a', undefined, undefined, undefined, () => {},
    {}, { browserAction(profile, roomId, tool, input) { return { profile, roomId, tool, input }; } });
  assert.deepEqual(result, { profile: actor, roomId: 'room-existing', tool: action.tool, input: action.input });
});

test('workbench can create distinct agent profiles with the same display name', () => {
  const qa = fixture();
  const created = runWorkbench(qa.state, qa.actor, { tool: 'agents.create', input: { profile: { name: 'A' } } },
    'room-agent:agent-a', undefined, draft => ({ id: 'agent-new', ...draft }), {}, () => {}, {}, qa.workspace);
  assert.equal(created.id, 'agent-new');
  assert.equal(created.name, 'A');
  assert.equal(qa.state.agents.filter(item => item.name === 'A').length, 2);
});

test('workbench creates chats, replaces participants, and archives/restores without deleting messages', async () => {
  const qa = fixture();
  const created = await qa.run('rooms.create', { name: 'Planning', agentIds: ['agent-a', 'agent-b'] });
  assert.equal(created.name, 'Planning');
  assert.deepEqual(created.agentIds, ['agent-a', 'agent-b']);
  assert.equal(created.ownerIncluded, true);
  assert.equal(created.archived, false);
  assert.ok(created.revision);
  const createdUpdate = await qa.run('rooms.update', { roomId: created.id, revision: created.revision,
    changes: { agentIds: ['agent-a'] } });
  assert.deepEqual(createdUpdate.agentIds, ['agent-a'], 'a newly created chat revision works for an immediate edit');
  assert.equal(createdUpdate.ownerIncluded, true);

  const read = await qa.run('rooms.workspace-read', { roomId: qa.room.id });
  const updated = await qa.run('rooms.update', { roomId: qa.room.id, revision: read.revision,
    changes: { name: 'Team room', agentIds: ['agent-a', 'agent-b'] } });
  assert.equal(updated.name, 'Team room');
  assert.deepEqual(updated.agentIds, ['agent-a', 'agent-b']);
  assert.deepEqual(qa.changes.at(-1).patch.agentIds, ['agent-a', 'agent-b']);

  const archived = await qa.run('rooms.delete', { roomId: qa.room.id, revision: updated.revision });
  assert.equal(archived.archived, true);
  assert.equal(qa.room.messages[0].content, 'Keep me.');
  const restored = await qa.run('rooms.restore', { roomId: qa.room.id, revision: archived.revision });
  assert.equal(restored.archived, false);
  assert.equal(qa.room.messages.length, 1);
  assert.throws(() => qa.run('rooms.delete', { roomId: qa.room.id, revision: archived.revision }), error => error.status === 409);
});

test('workbench room membership only accepts existing unique agent profiles', async () => {
  const qa = fixture();
  const current = await qa.run('rooms.workspace-read', { roomId: qa.room.id });
  assert.throws(() => qa.run('rooms.update', { roomId: qa.room.id, revision: current.revision,
    changes: { agentIds: ['agent-a', 'missing-agent'] } }), error => error.status === 404);
  assert.deepEqual(qa.room.agentIds, ['agent-a']);
  assert.throws(() => qa.run('rooms.create', { name: 'Invalid', agentIds: [] }), /at least one agent/);
});

test('workbench fails closed when room lifecycle hooks are unavailable', () => {
  const qa = fixture();
  delete qa.workspace.updateRoom;
  const current = qa.run('rooms.workspace-read', { roomId: qa.room.id });
  assert.throws(() => qa.run('rooms.update', { roomId: qa.room.id, revision: current.revision, changes: { name: 'Unsafe direct mutation' } }), error => error.status === 503);
  assert.equal(qa.room.name, 'Existing');
});

test('local profile permission self-management stays within the owner ceiling and opt-in', async () => {
  const qa = fixture();
  qa.actor.grantedCapabilities = ['read-project', 'write-project'];
  qa.actor.activeCapabilities = ['read-project'];
  qa.actor.selfManagementEnabled = true;
  const initial = qa.run('permissions.read', {});
  const revised = await qa.run('permissions.update', { revision: initial.revision, capabilities: ['write-project'] });
  assert.deepEqual(revised.activeCapabilities, ['write-project']);
  assert.throws(() => qa.run('permissions.update', { revision: revised.revision, capabilities: ['owner-process'] }), error => error.status === 403);

  qa.actor.selfManagementEnabled = false;
  assert.throws(() => qa.run('permissions.read', {}), error => error.status === 403);
});
