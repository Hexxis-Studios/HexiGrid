import test from 'node:test';
import assert from 'node:assert/strict';
import { runWorkbench, workbenchTarget } from '../lib/agent-workbench.mjs';
import { createAgentSkill, listAgentSkills, reviseAgentSkill } from '../lib/agent-skills.mjs';
import { startVoiceCall, answerVoiceCall, endVoiceCall, selectVoiceCall } from '../lib/voice-call.mjs';
import { recordCallChatTurn } from '../lib/call-chat.mjs';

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

test('tasks.create requests activation only for a self schedule in the requesting chat', async () => {
  const { state, actor, workspace, room } = fixture();
  const create = async (task, roomId = room.id) => {
    const input = { task: { prompt: 'Report the time', ...task } };
    let submitted;
    workspace.createTask = draft => { submitted = draft; return draft; };
    await runWorkbench(state, actor, { tool: 'tasks.create', roomId, input }, 'room-agent:' + actor.id,
      undefined, undefined, undefined, () => {}, undefined, workspace);
    return submitted;
  };
  const runAt = '2099-01-01T04:30:00Z';
  const once = await create({ runAt, approved: true });
  assert.deepEqual(once, { prompt: 'Report the time', agentId: actor.id, deliveryRoomId: room.id, runAt, startOnSave: true });
  const daily = await create({ dailyTime: '08:30' });
  assert.equal(daily.intervalSeconds, 86400);
  assert.equal(daily.maxRuns, 0);
  assert.equal(daily.startOnSave, true);
  const bounded = await create({ intervalSeconds: 120, maxRuns: 2 });
  assert.equal(bounded.maxRuns, 2);
  assert.equal(bounded.startOnSave, true);
  for (const task of [{}, { runAt, startOnSave: false }, { runAt, status: 'paused' },
    { runAt, agentId: 'agent-b' }, { runAt, kind: 'assignment' }, { intervalSeconds: 30, triggerMode: 'webhook' }]) {
    assert.notEqual((await create({ startOnSave: true, ...task })).startOnSave, true);
  }
  assert.notEqual((await create({ runAt, startOnSave: true, agentId: actor.id }, null)).startOnSave, true);
  await assert.rejects(create({ runAt, deliveryRoomId: 'other' }), /originating chat/);
});

test('skills.list defaults only to the active caller and keeps explicit teammate selection', () => {
  const { state, actor, run } = fixture();
  const teammate = state.agents[1];
  const lineageId = 'lineage-11111111-1111-4111-8111-111111111111';
  teammate.continuityLineage.id = lineageId;
  state.agentSkills.push(createAgentSkill({name:'Team review', whenToUse:'Before release', procedure:'Check the changes.', successCheck:'Checks passed.'},
    {agentId:teammate.id, lineageId, by:'owner:test', why:'Review', at:new Date().toISOString()}));
  assert.equal(run('skills.list', {agentId:teammate.id}).items.length, 1);
  assert.deepEqual(run('skills.list', {}), {items:[], nextOffset:null});
  assert.deepEqual(run('skills.list'), run('skills.list', {agentId:actor.id}));
  assert.throws(() => run('skills.list', {agentId:'unknown'}), /agentId/);
  assert.throws(() => run('skills.revise', {}), /agentId, skillId, expectedRevision, changes, why/);
});

test('a private workbench improvement preserves working guidance until the owner accepts the precise revision', () => {
  const { actor, state, run } = fixture();
  const lineageId = 'lineage-11111111-1111-4111-8111-111111111111';
  actor.continuityLineage = { id:lineageId, activeAgentId:actor.id, activityState:'active' };
  const scope = { agentId:actor.id, lineageId };
  const original = createAgentSkill({ name:'Prepare art proofs', whenToUse:'Before handing off artwork',
    procedure:'Export the print proof.', successCheck:'Open the proof.' },
    { ...scope, by:'owner:review', why:'Initial process', at:'2026-01-01T00:00:00.000Z' });
  state.agentSkills.push(original);
  const target = {agentId:actor.id, skillId:original.id};
  const patch = { ...target, expectedRevision:run('skills.read', target).revision,
    changes:{procedure:'Export the print proof and compare the trim marks.', successCheck:'Open the proof and check the dimensions.'},
    why:'A missing trim check caused a reprint.' };
  const guidance = () => listAgentSkills(state.agentSkills, {...scope, forGuidance:true});
  assert.equal(run('skills.revise',patch).revision, 2);
  assert.throws(() => run('skills.revise',patch), /revision|changed/i);
  assert.equal(run('skills.read',target).procedure, patch.changes.procedure);
  assert.equal(guidance()[0].procedure, 'Export the print proof.');
  assert.equal(state.agentSkills.length, 1);
  const {name, whenToUse, procedure, successCheck} = run('skills.read',target);
  state.agentSkills[0] = reviseAgentSkill(state.agentSkills[0], {name, whenToUse, procedure, successCheck}, {...scope, expectedRevision:2,
    by:'owner:review', why:'Verified trim marks in the proof', at:new Date().toISOString()});
  assert.equal(guidance()[0].procedure, patch.changes.procedure);
  assert.equal(guidance()[0].revision, 3);
});

test('personal task reads surface failure direction without private checks, outputs or other work', () => {
  const { state, actor, run } = fixture();
  const task = { id:'task-x', agentId:actor.id, status:'failed', lastRunId:'attempt-2',
    verificationChecks:{ mustInclude:['private target'], mustAvoid:['private term'] } };
  state.tasks = [task];
  const result = { id:task.lastRunId, agentId:actor.id, taskId:task.id, status:'failed',
    verification:{ status:'failed', total:2, passed:0 }, output:'private term' };
  state.taskRuns = [result];
  const read = () => run('tasks.read', { taskId:task.id });
  assert.match(read().outcome.feedback, /Missing required items: 1\. Unwanted items present: 1\./);
  assert.doesNotMatch(JSON.stringify(read()), /private target|private term|verificationChecks/);
  result.agentId = 'other';
  assert.equal(read().outcome, undefined);
  task.agentId = 'other';
  assert.throws(read, /unavailable/);
});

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

test('Link distinguishes ten legacy direct call rooms while retaining their exact titles and IDs', () => {
  const { state, run } = fixture();
  const rooms = Array.from({ length: 10 }, (_, index) => ({
    id: `direct-${index}`, name: 'Call · Aster', description: 'Call transcript', agentIds: ['agent-a'],
    createdAt: new Date(Date.UTC(2026, 11, 17, 10, index)).toISOString(), messages: []
  }));
  state.rooms.push(...rooms);
  const { items } = run('rooms.list', { query: 'call aster' });
  assert.deepEqual(items.map(item => item.id), rooms.map(room => room.id));
  assert.ok(items.every(item => item.name === 'Call · Aster' && item.sameNameCount === 10));
  assert.equal(new Set(items.map(item => item.displayName)).size, 10);
  assert.equal(run('rooms.read', { roomId: rooms[3].id }).displayName, items[3].displayName);
  assert.ok(rooms.every(room => room.name === 'Call · Aster' && !Object.hasOwn(room, 'displayName')));
});

test('same-name transcript search separates ended, active, held and private rooms without exposing transcripts', async t => {
  const { state, run, room, changes } = fixture();
  const connection = { id: 'link-a', agentId: 'agent-a', identity: { name: 'Aster' }, status: 'connected' };
  const grants = { microphoneGranted: true, speakerGranted: true };
  function transcript(text) {
    startVoiceCall({ linkId: connection.id, ...grants });
    const call = answerVoiceCall(connection.id);
    return recordCallChatTurn(state, { connection, call, role: 'user', text });
  }
  t.after(() => endVoiceCall(''));
  const old = transcript('Earlier transcript');
  endVoiceCall('');
  const live = transcript('Current transcript');
  // Preserve the duplicate titles of existing paired call rooms.
  old.name = live.name = 'Call · Aster · 2026-11-12';
  old.createdAt = '2026-11-12T12:07:02.000Z';
  live.createdAt = '2026-11-12T13:07:02.000Z';
  state.rooms.push({ ...old, id: 'private', agentIds: ['agent-b'] });
  const list = run('rooms.list', { query: 'call aster' });
  assert.deepEqual(list.items.map(item => [item.id, item.callStatus, item.sameNameCount, item.archiveBlockedBy]),
    [[old.id, 'ended', 2, null], [live.id, 'active', 2, 'live call']]);
  assert.equal(list.items[1].messageCount, 1);
  assert.equal(list.items[1].lastActivityAt, live.messages[0].createdAt);
  assert.equal(list.items[1].createdAt, live.createdAt);
  assert.equal(list.items[0].name, old.name);
  assert.deepEqual(list.items.map(item => item.displayName), [`Call · Aster · ${old.createdAt}`, `Call · Aster · ${live.createdAt}`]);
  assert.doesNotMatch(JSON.stringify(list), /transcript|link-a|private|voice-call-/);
  assert.equal(run('rooms.workspace-list', { query: 'aster' }).items[0].sameNameCount, 3);
  assert.throws(() => run('rooms.read', { roomId: 'private' }), { status: 404 });
  const read = id => run('rooms.read', { roomId: id });
  const archive = id => run('rooms.delete', { roomId: id, revision: read(id).revision });
  assert.throws(() => archive(live.id), /live call/);
  startVoiceCall({ linkId: 'link-b', allowAdd: true, transcriptRoomId: room.id, ...grants });
  assert.equal(read(room.id).callStatus, 'offered');
  assert.throws(() => archive(room.id), /live call/);
  answerVoiceCall('link-b');
  assert.equal(read(room.id).callStatus, 'held');
  selectVoiceCall('link-b');
  assert.equal(read(live.id).callStatus, 'held');
  assert.throws(() => archive(live.id), /live call/);
  assert.equal(changes.length, 0);
  const archived = await archive(old.id);
  assert.equal(archived.archived, true);
  assert.equal(live.archived, undefined);
  const restored = await run('rooms.restore', { roomId: old.id, revision: archived.revision });
  assert.equal(restored.archived, false);
  assert.equal(read(old.id).items[0].content, 'Earlier transcript');
});

test('archive and restore require fresh activity and never archive the invoking chat', async () => {
  const { run, room, actor, state, workspace, changes } = fixture();
  const roomId = room.id;
  const target = () => ({ roomId, revision: run('rooms.read', { roomId }).revision });
  const before = target();
  room.messages.push({ id: 'more', role: 'agent', content: 'A new answer' });
  assert.throws(() => run('rooms.delete', before), { status: 409 });
  const newer = target();
  room.messages[0].content = 'Edited';
  assert.throws(() => run('rooms.delete', newer), { status: 409 });
  const fromChat = (tool, input) => runWorkbench(state, actor, { tool, roomId, input }, 'room-agent:agent-a',
    undefined, undefined, undefined, () => {}, undefined, workspace);
  assert.equal(fromChat('rooms.list', {}).items[0].currentRoom, true);
  assert.throws(() => fromChat('rooms.delete', target()), /current chat/);
  room.messages.push({ id: 'queued', role: 'system', linkedTurn: { status: 'queued' } });
  assert.throws(() => run('rooms.delete', target()), /active reply/);
  assert.equal(room.messages.at(-1).linkedTurn.status, 'queued');
  room.messages.at(-1).linkedTurn.status = 'cancelled';
  assert.equal(changes.length, 0);
  const archived = await run('rooms.delete', target());
  room.messages[1].content = 'Updated';
  assert.throws(() => run('rooms.restore', { roomId, revision: archived.revision }), { status: 409 });
  assert.equal(room.archived, true);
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

test('goal changes preserve the existing workspace history and reject stale edits', () => {
  const {run,state}=fixture();
  const idle=run('goal.inspect',{});
  const goal=run('goal.update',{revision:idle.revision,changes:{title:'Finish the studio'}});
  assert.equal(goal.status,'active');
  assert.throws(()=>run('goal.update',{revision:idle.revision,changes:{status:'paused'}}),/changed/);
  const paused=run('goal.update',{revision:goal.revision,changes:{status:'paused'}});
  assert.equal(paused.id,goal.id);
  assert.equal(state.settings.activeGoal.status,'paused');
  assert.throws(()=>run('goal.update',{revision:paused.revision,changes:{approvalPolicy:'full'}}),/Editable/);
  run('goal.update',{revision:paused.revision,changes:{title:'Open the studio'}});
  assert.equal(state.settings.goalHistory[0].id,goal.id);
  assert.equal(workbenchTarget({tool:'goal.update',input:{revision:'x',changes:{}}}).risk,'high');
});
