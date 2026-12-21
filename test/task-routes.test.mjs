import test from 'node:test';
import assert from 'node:assert/strict';
import { handleTaskRequest, backgroundTaskConnectionRequirement, parseTaskReview } from '../lib/task-routes.mjs';
import { dueBackgroundTasks } from '../lib/background-schedule.mjs';

test('assignment review accepts a leading explicit verdict and rejects ambiguous replies', () => {
  assert.deepEqual(parseTaskReview('\n\n**VERDICT: VERIFIED**\nREVIEW: The equation is correct.'), { verdict: 'verified', note: 'The equation is correct.' });
  assert.equal(parseTaskReview('VERDICT: NEEDS_CHANGES\nREVIEW: Show the equation.').verdict, 'needs_changes');
  assert.equal(parseTaskReview('REVIEW: The equation is correct.').verdict, 'inconclusive');
  assert.equal(parseTaskReview('VERDICT: VERIFIED\nVERDICT: NEEDS_CHANGES').verdict, 'inconclusive');
  assert.equal(parseTaskReview('The result looks right.\nVERDICT: VERIFIED').verdict, 'inconclusive');
  assert.equal(parseTaskReview('VERDICT: VERIFIED\nREVIEW:').verdict, 'inconclusive');
});

function fixture(decision = 'allow') {
  const task = { id: 'task-a', agentId: 'agent-a', name: 'Original', prompt: 'Original instructions', status: 'paused', intervalSeconds: 60, maxRuns: 3, maxRetries: 0, runCount: 0, updatedAt: '2026-01-01' };
  const state = { tasks: [task], taskRuns: [] };
  const activeTaskRuns = new Map();
  const effects = { saves: 0, receipts: [], runs: [] };
  const ctx = {
    state, activeTaskRuns, findAgent: (id) => id === 'agent-a' ? { id, name: 'Agent' } : null,
    cleanString: (value, fallback = '') => typeof value === 'string' && value.trim() ? value.trim() : fallback,
    id: () => 'task-new', now: () => new Date().toISOString(), taskApprovalTtlMs: 60000,
    taskPolicy: () => ({ decision, reason: 'Current policy' }), taskApprovalSummary: (task) => ({ id: task.id, target: task.name }),
    saveState: async () => { effects.saves++; }, addReceipt: (receipt) => effects.receipts.push(receipt), addActivity: () => {},
    runTaskOnce: async (task, approved) => { effects.runs.push({ task: structuredClone(task), approved }); return { ok: true }; }
  };
  const request = async (body, method = 'PATCH', pathname = '/api/tasks/task-a') => {
    let response;
    assert.equal(await handleTaskRequest({}, {}, { ...ctx, method, pathname, readBody: async () => body, json: (_, status, body) => { response = { status, body }; } }), true);
    return response;
  };
  return { task, state, effects, activeTaskRuns, request, ctx };
}

test('save a schedule once, wait for the due time and turn it off even during approval', async () => {
  for (const schedule of [
    { intervalSeconds: 86400, dailyTime: '08:30', maxRuns: 0 },
    { intervalSeconds: 3600, maxRuns: 3 },
    { runAt: new Date(Date.now() + 600000).toISOString() }
  ]) {
    const qa = fixture('ask');
    qa.ctx.canStartOnCreate = () => true;
    const created = await qa.request({ ...schedule, agentId:'agent-a', prompt:'Summarize messages', startOnSave:true }, 'POST', '/api/tasks');
    assert.equal(created.status, 201);
    const task = created.body.task;
    assert.equal(task.status, 'running');
    assert.equal(qa.effects.saves, 1);
    assert.equal(qa.effects.runs.length, 0);
    const due = Date.parse(task.nextRunAt);
    assert.ok(due > Date.parse(task.createdAt));
    if (schedule.runAt) assert.equal(task.nextRunAt, schedule.runAt);
    if (schedule.dailyTime) assert.equal(new Date(due).getHours(), 8);
    if (schedule.intervalSeconds === 3600) assert.equal(due - Date.parse(task.createdAt), 3600000);
    const eligible = time => dueBackgroundTasks(qa.state.tasks, qa.activeTaskRuns, {}, time).map(t => t.id);
    assert.deepEqual(eligible(due - 1), []);
    assert.deepEqual(eligible(due), [task.id]);
    const saved = qa.state.tasks[0];
    if (schedule.dailyTime) Object.assign(saved, {status:'waiting_approval', scheduleAwaitingApproval:true});
    const off = await qa.request({status:'paused'}, 'PATCH', '/api/tasks/' + task.id);
    assert.equal(off.status, 200);
    assert.equal(saved.nextRunAt, null);
    assert.ok(!saved.scheduleAwaitingApproval);
    assert.deepEqual(eligible(due + 3600000), []);
    const resumedAt = Date.now();
    const resumed = await qa.request({status:'running'}, 'PATCH', '/api/tasks/' + task.id);
    assert.equal(resumed.status, 200);
    assert.equal(qa.effects.runs.length, 0);
    const next = Date.parse(resumed.body.task.nextRunAt);
    assert.ok(next > resumedAt);
    if (schedule.intervalSeconds === 3600) assert.ok(next >= resumedAt + 3600000);
    assert.deepEqual(eligible(next - 1), []);
    assert.deepEqual(eligible(next), [task.id]);
  }
});

test('automatic activation respects a denied policy, route authority, connection readiness and drafts', async () => {
  const body = { agentId:'agent-a', intervalSeconds:900, prompt:'Check updates', startOnSave:true, approved:true };
  for (const failure of ['permission', 'deny', 'connection']) {
    const qa = fixture(failure === 'deny' ? 'deny' : 'allow');
    qa.ctx.canStartOnCreate = () => failure !== 'permission';
    if (failure === 'connection') qa.ctx.taskConnectionReadiness = () => 'Unavailable model';
    const result = await qa.request(body, 'POST', '/api/tasks');
    assert.equal(result.status, failure === 'connection' ? 409 : 403);
    assert.equal(qa.state.tasks.length, 1);
    assert.equal(qa.effects.saves, 0);
  }
  const qa = fixture();
  const draft = await qa.request({...body, status:'paused'}, 'POST', '/api/tasks');
  assert.equal(draft.body.task.status, 'paused');
  assert.equal(draft.body.task.nextRunAt, null);
});

test('task creation rechecks agent authority before changing canonical state', async () => {
  const qa = fixture();
  qa.ctx.beforeTaskCreate = () => { throw Object.assign(new Error('Task grant revoked.'), { status: 403 }); };
  await assert.rejects(qa.request({ agentId: 'agent-a', prompt: 'Synthetic task.' }, 'POST', '/api/tasks'), /Task grant revoked/);
  assert.equal(qa.state.tasks.length, 1);
  assert.equal(qa.effects.saves, 0);
  assert.equal(qa.effects.receipts.length, 0);
});

test('acceptance criteria follow the assignment and lock once work is accepted', async () => {
  const qa = fixture();
  const body = { kind: 'assignment', agentId: 'agent-a', reviewerAgentId: 'agent-a',
    prompt: 'Write a checklist.', acceptanceCriteria: 'Include three steps and the file path.' };
  assert.equal((await qa.request({ ...body, kind: 'automation' }, 'POST', '/api/tasks')).status, 400);
  const created = await qa.request(body, 'POST', '/api/tasks');
  assert.equal(created.status, 201);
  assert.equal(created.body.task.acceptanceCriteria, body.acceptanceCriteria);
  const path = '/api/tasks/' + created.body.task.id;
  assert.equal((await qa.request({ acceptanceCriteria: 'Include a fourth step.' }, 'PATCH', path)).status, 200);
  const saved = qa.state.tasks.find(task => task.id === created.body.task.id);
  saved.status = 'awaiting_review';
  assert.equal((await qa.request({ acceptanceCriteria: 'Change the finish line.' }, 'PATCH', path)).status, 409);
  assert.equal((await qa.request({ reviewerAgentId: 'agent-a' }, 'PATCH', path)).status, 200);
  assert.equal(saved.acceptanceCriteria, 'Include a fourth step.');
});

test('only the owner can configure an automation destination containing its agent', async () => {
  const qa=fixture();
  assert.equal((await qa.request({},'GET','/api/tasks/chat-delivery-capability')).body.available,true);
  qa.task.kind='automation';
  qa.state.rooms=[{id:'room',agentIds:['agent-a']},{id:'other',agentIds:['another']},{id:'archived',agentIds:['agent-a'],archived:true}];
  const body={kind:'automation',agentId:'agent-a',prompt:'Say hello.',deliveryRoomId:'room'};
  assert.equal((await qa.request(body,'POST','/api/tasks')).status,400);
  qa.ctx.ownerCanLinkRoom=()=>true;
  assert.equal((await qa.request({...body,deliveryRoomId:'other'},'POST','/api/tasks')).status,400);
  assert.equal((await qa.request({...body,deliveryRoomId:'archived'},'POST','/api/tasks')).status,400);
  assert.equal((await qa.request(body,'POST','/api/tasks')).body.task.deliveryRoomId,'room');
  assert.equal((await qa.request({deliveryRoomId:'room'})).body.task.deliveryRoomId,'room');
  assert.equal((await qa.request({deliveryRoomId:''})).body.task.deliveryRoomId,'');
  qa.activeTaskRuns.set(qa.task.id,{});
  assert.equal((await qa.request({deliveryRoomId:'room'})).status,409);
});

test('daily automation starts at the next chosen local time instead of running immediately', async () => {
  const qa=fixture('ask');
  qa.task.kind='automation';
  const configured=await qa.request({intervalSeconds:86400,dailyTime:'09:00'});
  assert.equal(configured.status,200);
  const started=await qa.request({status:'running'});
  assert.equal(started.status,200);
  assert.equal(started.body.task.status,'running');
  assert.ok(Date.parse(started.body.task.nextRunAt)>Date.now());
  assert.equal(qa.effects.runs.length,0);
  assert.equal((await qa.request({dailyTime:'25:00'})).status,400);
  qa.task.status='waiting_approval'; qa.task.scheduleAwaitingApproval=true;
  const approved=await qa.request({status:'running',approved:true});
  assert.equal(approved.status,200);
  assert.equal(qa.effects.runs.length,1,'approving a due run executes that run');
});

test('a due interval approval runs once and initiative automation retains its immediate start', async () => {
  for (const mode of ['due', 'initiative']) {
    const qa = fixture('ask');
    Object.assign(qa.task, { kind: 'automation', intervalSeconds: 3600,
      ...(mode === 'due' ? { status:'waiting_approval', scheduleAwaitingApproval:true } : { initiativeMode:true }) });
    const approved = await qa.request({ status:'running', approved:true });
    assert.equal(approved.status, 200);
    assert.equal(qa.effects.runs.length, 1);
    assert.equal(qa.effects.runs[0].approved, true);
  }
});

test('only a local owner can link an assignment to an active chat', async () => {
  const qa = fixture();
  qa.state.rooms = [{ id: 'room-active', memoryProjectId: 'project-real' }, { id: 'room-archived', archived: true }];
  const body = { kind: 'assignment', agentId: 'agent-a', prompt: 'Created by Sol 6.2 (QA)', originRoomId: 'room-active', originProjectId: 'forged-project' };
  assert.equal((await qa.request(body, 'POST', '/api/tasks')).status, 400);
  qa.ctx.ownerCanLinkRoom = () => true;
  assert.equal((await qa.request({ ...body, originRoomId: 'room-archived' }, 'POST', '/api/tasks')).status, 400);
  assert.equal((await qa.request({ ...body, kind: 'automation' }, 'POST', '/api/tasks')).status, 400);
  assert.equal(qa.effects.saves, 0);
  assert.equal((await qa.request(body, 'POST', '/api/tasks')).status, 409);
  assert.equal(qa.effects.saves, 0);
  const created = await qa.request({ ...body, originProjectId: 'project-real' }, 'POST', '/api/tasks');
  assert.equal(created.status, 201);
  assert.equal(created.body.task.originRoomId, 'room-active');
  assert.equal(created.body.task.originProjectId, 'project-real');
  assert.equal(created.body.task.status, 'offered');
  assert.equal(qa.effects.runs.length, 0);
});

test('agent timing is an explicit owner setting restricted to scheduled automations', async () => {
  const qa = fixture();
  const body = { name: 'QA Follow-up by Codex', agentId: 'agent-a', prompt: 'Check a local report.', intervalSeconds: 60, agentMayDelay: true };
  assert.equal((await qa.request(body, 'POST', '/api/tasks')).status, 400);
  qa.ctx.ownerCanConfigureFollowup = () => true;
  assert.equal((await qa.request({ ...body, intervalSeconds: 0 }, 'POST', '/api/tasks')).status, 400);
  assert.equal((await qa.request({ ...body, triggerMode: 'webhook', intervalSeconds: 0 }, 'POST', '/api/tasks')).status, 400);
  assert.equal((await qa.request({ agentMayDelay: 'true' })).status, 400);
  assert.equal(qa.effects.saves, 0);
  qa.activeTaskRuns.set(qa.task.id, {});
  assert.equal((await qa.request({ agentMayDelay: true })).status, 409);
  qa.activeTaskRuns.clear();
  assert.equal((await qa.request(body, 'POST', '/api/tasks')).body.task.agentMayDelay, true);
  assert.equal((await qa.request({ agentMayDelay: true })).body.task.agentMayDelay, true);
  assert.equal((await qa.request({ intervalSeconds: 0 })).body.task.agentMayDelay, false);
  assert.equal(qa.effects.runs.length, 0);
});

test('Stop reports current cancellation while retaining the prior failed run', async () => {
  const qa = fixture();
  qa.task.status = 'failed'; qa.task.lastError = 'Provider unavailable.';
  qa.state.taskRuns.push({ id: 'failed-run', taskId: qa.task.id, status: 'failed', error: 'Provider unavailable.' });
  const previous = structuredClone(qa.state.taskRuns);
  const result = await qa.request({}, 'POST', '/api/tasks/task-a/cancel');
  assert.equal(result.status, 200);
  assert.equal(result.body.task.status, 'cancelled');
  assert.equal(result.body.task.lastError, 'Stopped by the owner.');
  assert.equal(result.body.task.nextRunAt, null);
  assert.deepEqual(qa.state.taskRuns, previous);
});

test('owner task run reads and results omit internal memory-learning source metadata', async () => {
  const qa = fixture();
  const internalRun = {
    id: 'run-private', taskId: qa.task.id, status: 'completed', startedAt: '2026-01-02T00:00:00.000Z',
    output: 'Synthetic task result.', error: '', finishedAt: '2026-01-02T00:00:01.000Z',
    memoryLearningSourceVersion: { linkId: 'link-private', linkTokenHash: 'credential-hash-private', scope: { projectId: 'project-a' } },
    memoryLearningSourceDigest: 'source-digest-private', memoryLearningEnqueueStatus: 'queued'
  };
  qa.state.taskRuns.push(internalRun);
  const fetched = await qa.request({}, 'GET', '/api/tasks');
  assert.deepEqual(fetched.body.runs, [{ id: internalRun.id, taskId: internalRun.taskId, status: internalRun.status,
    startedAt: internalRun.startedAt, output: internalRun.output, error: internalRun.error, finishedAt: internalRun.finishedAt }]);
  assert.equal(JSON.stringify(fetched.body).includes('credential-hash-private'), false);
  assert.equal(JSON.stringify(fetched.body).includes('source-digest-private'), false);

  qa.ctx.runTaskOnce = async () => ({ ok: true, run: internalRun });
  const result = await qa.request({}, 'POST', `/api/tasks/${qa.task.id}/run`);
  assert.equal(result.body.run.output, 'Synthetic task result.');
  assert.equal(JSON.stringify(result.body).includes('credential-hash-private'), false);
});

test('policy-denied combined edits/start leave the saved task and receipts untouched', async () => {
  const qa = fixture('deny'); const before = structuredClone(qa.task);
  const result = await qa.request({ name: 'Changed', prompt: 'Changed instructions', maxRuns: 5, status: 'running' });
  assert.equal(result.status, 403); assert.deepEqual(qa.task, before);
  assert.equal(qa.effects.saves, 0); assert.deepEqual(qa.effects.receipts, []);
});

test('pending and expired approvals do not silently commit accompanying edits', async () => {
  const qa = fixture('ask');
  const pending = await qa.request({ name: 'Changed', prompt: 'Changed', status: 'running' });
  assert.equal(pending.status, 409); assert.equal(pending.body.approvalRequired, true);
  assert.equal(qa.task.name, 'Original'); assert.equal(qa.task.prompt, 'Original instructions');
  qa.task.approvalExpiresAt = '2000-01-01T00:00:00.000Z';
  assert.equal((await qa.request({ prompt: 'Changed', status: 'running', approved: true })).status, 409);
  assert.equal(qa.task.prompt, 'Original instructions'); assert.equal(qa.task.status, 'paused');
  assert.deepEqual(qa.effects.runs, []);
});

test('approving a start consumes the approval on one immediate run', async () => {
  const qa = fixture('ask');
  assert.equal((await qa.request({ status: 'running', approved: true })).status, 200);
  assert.equal(qa.effects.runs.length, 1); assert.equal(qa.effects.runs[0].approved, true);
  assert.equal(qa.task.approvalExpiresAt, null);
});

test('a pending start cannot approve a modified task definition', async () => {
  const qa = fixture('ask');
  assert.equal((await qa.request({ status: 'running' })).status, 409);
  assert.equal((await qa.request({ prompt: 'Changed' })).status, 409);
  assert.equal((await qa.request({ status: 'running', approved: true, prompt: 'Changed' })).status, 409);
  assert.equal(qa.task.prompt, 'Original instructions');
  assert.equal(qa.effects.runs.length, 0);
  assert.equal((await qa.request({ status: 'paused', prompt: 'Changed' })).status, 200);
  assert.equal(qa.task.prompt, 'Changed');
  assert.equal(qa.task.approvalExpiresAt, null);
  assert.equal((await qa.request({ status: 'running' })).body.approvalRequired, true);
});

test('invalid schedule and empty instructions are rejected atomically', async () => {
  for (const body of [{ intervalSeconds: -1 }, { intervalSeconds: 86401 }, { maxRuns: 1.5 }, { maxRuns: '3' }, { maxRetries: null }, { maxRetries: 11 }, { prompt: ' ' }, { status: 'not-a-status' }]) {
    const qa = fixture(); const before = structuredClone(qa.task);
    assert.equal((await qa.request({ name: 'Changed', ...body })).status, 400);
    assert.deepEqual(qa.task, before); assert.equal(qa.effects.saves, 0);
  }
});

test('zero run limit survives task creation; invalid creation adds no task', async () => {
  const qa = fixture();
  const created = await qa.request({ agentId: 'agent-a', prompt: 'Check local notes', maxRuns: 0, intervalSeconds: 3600 }, 'POST', '/api/tasks');
  assert.equal(created.status, 201); assert.equal(created.body.task.maxRuns, 0);
  assert.equal(created.body.task.status, 'paused');
  assert.equal((await qa.request({ agentId: 'agent-a', prompt: 'Check notes', intervalSeconds: 0.5 }, 'POST', '/api/tasks')).status, 400);
  assert.equal(qa.state.tasks.length, 2);
});

test('optional per-run token ceiling persists on creation and edits and rejects malformed limits atomically', async () => {
  const qa = fixture();
  const created = await qa.request({ agentId: 'agent-a', prompt: 'Read the notes', maxTokensPerRun: 12000 }, 'POST', '/api/tasks');
  assert.equal(created.status, 201);
  assert.equal(created.body.task.maxTokensPerRun, 12000);

  assert.equal((await qa.request({ maxTokensPerRun: null })).status, 200);
  assert.equal(qa.task.maxTokensPerRun, null);
  assert.equal((await qa.request({ maxTokensPerRun: 4000 })).status, 200);
  assert.equal(qa.task.maxTokensPerRun, 4000);

  for (const invalid of [0, -1, 1.5, '4000', 1000001]) {
    const before = structuredClone(qa.task);
    assert.equal((await qa.request({ maxTokensPerRun: invalid })).status, 400);
    assert.deepEqual(qa.task, before);
  }
});

test('duplicate execution and edits during a run cannot change the active task', async () => {
  const qa = fixture(); qa.activeTaskRuns.set(qa.task.id, new AbortController());
  const before = structuredClone(qa.task);
  assert.equal((await qa.request({}, 'POST', '/api/tasks/task-a/run')).status, 409);
  assert.equal((await qa.request({ prompt: 'Changed' })).status, 409);
  assert.deepEqual(qa.task, before); assert.deepEqual(qa.effects.runs, []);
  assert.equal((await qa.request({ status: 'paused' })).status, 200);
  assert.equal(qa.task.status, 'paused');
});

test('completed run limits cannot be exceeded; an explicit larger limit can resume', async () => {
  const qa = fixture(); qa.task.runCount = 3;
  assert.equal((await qa.request({}, 'POST', '/api/tasks/task-a/run')).status, 409);
  assert.equal((await qa.request({ status: 'running' })).status, 409);
  assert.equal((await qa.request({ maxRuns: 4, status: 'running' })).status, 200);
  assert.equal(qa.task.maxRuns, 4); assert.equal(qa.task.status, 'running');
});

test('cancelled tasks cannot be changed or run again; a fresh copy can run', async () => {
  const qa = fixture(); qa.task.status = 'cancelled'; qa.task.lastError = 'Stopped by the owner.';
  const cancelled = structuredClone(qa.task);

  const run = await qa.request({}, 'POST', '/api/tasks/task-a/run');
  assert.equal(run.status, 409); assert.match(run.body.error, /create a new task/i);
  assert.deepEqual(qa.task, cancelled); assert.deepEqual(qa.state.taskRuns, []);
  assert.deepEqual(qa.effects.runs, []); assert.equal(qa.effects.saves, 0);

  const resume = await qa.request({ status: 'paused' });
  const edit = await qa.request({ name: 'Changed after cancellation' });
  assert.equal(resume.status, 409); assert.equal(edit.status, 409);
  assert.deepEqual(qa.task, cancelled); assert.deepEqual(qa.effects.runs, []);
  assert.equal(qa.effects.saves, 0);

  const created = await qa.request({ agentId: 'agent-a', name: 'Fresh copy', prompt: cancelled.prompt, intervalSeconds: 60, maxRuns: 3 }, 'POST', '/api/tasks');
  assert.equal(created.status, 201); assert.notEqual(created.body.task.id, cancelled.id);
  assert.equal(created.body.task.status, 'paused');
  const freshRun = await qa.request({}, 'POST', `/api/tasks/${created.body.task.id}/run`);
  assert.equal(freshRun.status, 200); assert.equal(qa.effects.runs.length, 1);
  assert.equal(qa.effects.runs[0].task.id, created.body.task.id);
});

test('paused, blocked, and approval-waiting assignments re-enter the runner while declined and review states stay gated', async () => {
  const qa = fixture();
  Object.assign(qa.task, { kind: 'assignment', assignmentMode: 'direct', acceptedAt: '2026-01-02T00:00:00.000Z' });
  for (const status of ['offered', 'accepted', 'needs_changes', 'waiting_approval', 'paused', 'blocked', 'failed']) {
    qa.task.status = status;
    const result = await qa.request({ approved: status === 'waiting_approval' }, 'POST', '/api/tasks/task-a/run');
    assert.equal(result.status, 200, `${status} assignments should be eligible to re-enter runTaskOnce`);
  }
  assert.equal(qa.effects.runs.length, 7);
  assert.equal(qa.effects.runs[3].approved, true, 'the approval flag is forwarded to the existing policy-aware runner');

  const runCount = qa.effects.runs.length;
  for (const status of ['declined', 'awaiting_review', 'failed']) {
    qa.task.status = status;
    if (status === 'failed') qa.task.acceptedAt = null;
    const result = await qa.request({}, 'POST', '/api/tasks/task-a/run');
    assert.equal(result.status, 409, `${status} assignments should stay gated`);
  }
  assert.equal(qa.effects.runs.length, runCount, 'gated states never reach the task runner');
});

test('pause clears pending approval and cancelling aborts only the exact task', async () => {
  const qa = fixture('ask'); await qa.request({ status: 'running' });
  await qa.request({ status: 'paused' }); assert.equal(qa.task.approvalExpiresAt, null);
  const controller = new AbortController(), other = new AbortController();
  qa.activeTaskRuns.set('task-a', controller); qa.activeTaskRuns.set('task-b', other);
  assert.equal((await qa.request({}, 'POST', '/api/tasks/task-a/cancel')).status, 200);
  assert.equal(controller.signal.aborted, true); assert.equal(other.signal.aborted, false);
  assert.equal(qa.task.status, 'cancelled'); assert.equal(qa.task.nextRunAt, null);
});


test('background model requirement preserves combined edits and current policy denial', async () => {
  assert.equal(backgroundTaskConnectionRequirement({ browser: true }).includes('no-cost local'), true);
  assert.match(backgroundTaskConnectionRequirement(null), /available model in Connections/);
  assert.equal(backgroundTaskConnectionRequirement({ browser: false }), null);
  const qa = fixture(); const before = structuredClone(qa.task);
  qa.ctx.taskConnectionReadiness = () => 'Choose a background model connection.';
  const response = await qa.request({ status: 'running', name: 'Must not commit' });
  assert.equal(response.status, 409); assert.equal(response.body.connectionRequired, true);
  assert.deepEqual(qa.task, before); assert.equal(qa.effects.saves, 0);
  const denied = fixture('deny'); denied.ctx.taskConnectionReadiness = qa.ctx.taskConnectionReadiness;
  assert.equal((await denied.request({ status: 'running' })).status, 403);
  qa.ctx.runTaskOnce = async () => ({ ok: false, connectionRequired: true, error: 'Choose connection.' });
  assert.equal((await qa.request({}, 'POST', '/api/tasks/task-a/run')).status, 409);
});

test('a one-time reminder waits for its exact due time under both approval profiles', async () => {
  const {dueBackgroundTasks}=await import('../lib/background-schedule.mjs');
  for (const policy of ['allow','ask']) {
    const {request,state,effects}=fixture(policy);
    const due=Date.now()+86400000;
    const runAt=new Date(due).toISOString();
    const draft={agentId:'agent-a',prompt:'Remind me to check the studio',runAt};
    for(const invalid of [{runAt:'tomorrow'},{runAt:'2020-01-01T00:00:00Z'},{intervalSeconds:60},{maxRuns:0}])
      assert.equal((await request({...draft,...invalid},'POST','/api/tasks')).status,400);
    assert.equal((await request(draft,'POST','/api/tasks')).status,201);
    const task=state.tasks[0];
    assert.equal(task.status,'paused');
    assert.equal((await request({status:'running'},'PATCH','/api/tasks/'+task.id)).status,200);
    assert.equal(task.nextRunAt,runAt);
    assert.equal(effects.runs.length,0);
    assert.deepEqual(dueBackgroundTasks([task],new Map(),{},due-1),[]);
    assert.deepEqual(dueBackgroundTasks([task],new Map(),{},due),[task]);
  }
});

test('group initiative is owner-only and pausing withdraws queued check-ins', async () => {
  const qa=fixture();
  qa.state.rooms=[{id:'r',agentIds:['agent-a','agent-b'],messages:[]}];
  qa.ctx.ownerCanConfigureInitiative=qa.ctx.ownerCanLinkRoom=()=>true;
  const body={kind:'automation',agentId:'agent-a',prompt:'Ask about the garden.',intervalSeconds:3600,
    initiativeMode:true,deliveryRoomId:'r',startConversations:true,maxRuns:1};
  assert.equal((await qa.request(body,'POST','/api/tasks')).status,400);
  qa.ctx.canSetConversation=()=>true;
  const result=await qa.request(body,'POST','/api/tasks');
  assert.equal(result.status,201,JSON.stringify(result.body));
  const task=qa.state.tasks[0];
  assert.equal(task.startConversations,true);
  assert.deepEqual(task.conversationMembers,['agent-a','agent-b']);
  const turn={initiativeTaskId:task.id,status:'queued'};
  qa.state.rooms[0].messages.push({linkedTurn:turn});
  assert.equal((await qa.request({status:'paused'},'PATCH','/api/tasks/'+task.id)).status,200);
  assert.equal(turn.status,'cancelled');
});

test('stale task edits and actions cannot overwrite another window, even at the same timestamp', async () => {
  const qa = fixture();
  qa.ctx.now = () => '2026-01-01';
  const { editRevision: expectedRevision } = (await qa.request({ name: 'First' })).body.task;
  const pending = qa.request({ name: 'Lost edit' });
  qa.task.prompt = 'Concurrent edit';
  assert.equal((await pending).status, 409);
  assert.equal((await qa.request({ name: 'Lost edit', expectedRevision })).status, 409);
  for (const action of ['run', 'cancel']) {
    assert.equal((await qa.request({ expectedRevision }, 'POST', '/api/tasks/task-a/' + action)).status, 409);
  }
  assert.equal(qa.task.name, 'First');
  assert.equal(qa.effects.saves, 1);
  assert.equal(qa.effects.runs.length, 0);
});
