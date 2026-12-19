import test from 'node:test';
import assert from 'node:assert/strict';
import { handleLinkedTasks, linkedTaskAccess } from '../lib/agent-link-tasks.mjs';
import { randomUUID } from 'node:crypto';
import { acceptAgentLinkInvite, createAgentLinkInvite, signatureFor, authenticateAgentLink, requireAgentLinkCapability, linkPayloadDigest } from '../lib/agent-link.mjs';
import { publicTaskRecord } from '../lib/task-routes.mjs';
import { assertAgentActivity } from '../lib/continuity-lineage.mjs';
import { practiceKey, recordPractice } from '../lib/agent-skill-practice.mjs';
import { evaluateTaskOutput } from '../public/task-output-checks.mjs';
import { runWorkbench } from '../lib/agent-workbench.mjs';

test('a signed task read and its workbench agree on the contrast and suppress it after a Link change', async () => {
  const agent = { id:'worker', name:'Worker', transport:'agent-link', learnFromConversations:true,
    continuityLineage:{ id:'current', activeAgentId:'worker', activityState:'active' } };
  const state = { agents:[agent], tasks:[], taskRuns:[], receipts:[], activity:[], settings:{ workMode:'build' } };
  const invite = createAgentLinkInvite(state, { agentId:agent.id, baseUrl:'http://localhost:4318', requestedCapabilities:['tasks'] });
  const { token } = acceptAgentLinkInvite(state, { inviteId:invite.invite.id, secret:new URL(invite.invitationUrl).hash.slice(8), capabilities:['tasks'] });
  const link = state.agentLinks[0];
  const task = { id:'checked', source:'agent-link', sourceLinkId:link.id, kind:'automation', status:'failed',
    agentId:agent.id, verificationChecks:{ mustInclude:['alpha','bravo','hidden check'] } };
  state.tasks.push(task);
  for (const output of ['alpha','bravo']) {
    const run = { id:randomUUID(), taskId:task.id, agentId:agent.id, output, status:'failed',
      verification:evaluateTaskOutput(task.verificationChecks, output, Date.now()) };
    recordPractice(run, state.taskRuns[0], practiceKey(task, agent, link, state));
    state.taskRuns.unshift(run);
    Object.assign(task, {lastRunId:run.id, lastOutput:output});
  }
  const body = { operation:'get', taskId:task.id };
  const request = { method:'POST', pathname:'/agent-link/v1/tasks', timestamp:new Date().toISOString(), nonce:randomUUID(), body };
  const signed = authenticateAgentLink(state, 'Bearer ' + token, { ...request, signature:signatureFor({ ...request, token }) });
  requireAgentLinkCapability(signed, 'tasks');
  let response;
  await handleLinkedTasks({}, {}, { state, json:(_res, status, data) => { response = {status, data}; },
    findAgent:() => agent, assertAgentActivity, connectorPolicy:() => null }, signed, body);
  assert.equal(response.status, 200);
  assert.match(response.data.comparison, /1 fixed, 1 newly failing, 1 still failing/);
  assert.doesNotMatch(JSON.stringify(response.data), /practice|hidden check|failedChecks|tokenHash/);
  const read = () => runWorkbench(state, agent, { tool:'tasks.read', input:{ taskId:task.id } }, 'agent-link:' + link.id);
  assert.equal(read().outcome.comparison, response.data.comparison);
  link.tokenHash = 'rotated';
  assert.equal(read().outcome.comparison, undefined);
});

test('signed create survives a lost acknowledgement and rejects conflicting reuse', async () => {
  const agent = { id: 'worker', name: 'Worker' };
  let state = { agents: [agent], settings: { workMode: 'build' }, tasks: [], taskRuns: [], receipts: [], activity: [] };
  const invite = createAgentLinkInvite(state, { agentId: agent.id, baseUrl: 'http://localhost:4318', requestedCapabilities: ['tasks'] });
  const { token } = acceptAgentLinkInvite(state, { inviteId: invite.invite.id, secret: new URL(invite.invitationUrl).hash.slice(8), capabilities: ['tasks'] });
  const call = async body => {
    const request = { method: 'POST', pathname: '/agent-link/v1/tasks', timestamp: new Date().toISOString(), nonce: randomUUID(), body };
    const link = authenticateAgentLink(state, 'Bearer ' + token, { ...request, signature: signatureFor({ ...request, token }) });
    requireAgentLinkCapability(link, 'tasks');
    let result;
    await handleLinkedTasks({}, {}, {
      state, json: (_, status, data) => { result = { status, data }; },
      findAgent: id => state.agents.find(item => item.id === id), assertAgentActivity,
      connectorPolicy: () => null, id: () => randomUUID(), now: () => new Date().toISOString(),
      cleanString: (value, fallback = '') => value?.trim() || fallback,
      addReceipt: receipt => state.receipts.push(receipt), addActivity: (_, text) => state.activity.push(text),
      saveState: async () => { await Promise.resolve(); }
    }, link, body);
    return result;
  };
  const body = { operation: 'create', prompt: 'Check the report', requestId: randomUUID(), maxRuns: 2 };
  const both = await Promise.all([call(body), call(body)]);
  assert.deepEqual(both.map(item => item.status).sort(), [201, 409]);
  state = structuredClone(state);
  const replay = await call(Object.fromEntries(Object.entries(body).reverse()));
  assert.equal(replay.data.replayed, true);
  assert.equal(replay.data.task.id, state.tasks[0].id);
  assert.equal(replay.data.task.linkRequest, undefined);
  assert.equal(publicTaskRecord(state.tasks[0]).linkRequest, undefined);
  assert.equal((await call({ ...body, prompt: 'Different' })).status, 409);
  assert.equal(state.receipts.length, 1);
  assert.equal(state.tasks.length, 1);
  const step = { operation: 'run', taskId: state.tasks[0].id, requestId: randomUUID() };
  const key = linkPayloadDigest([state.agentLinks[0].id, agent.id, step.operation, step.requestId]);
  const prior = { id: 'prior', agentId: agent.id, taskId: step.taskId, status: 'interrupted',
    linkRequest: { key, digest: linkPayloadDigest(step) } };
  state.taskRuns.push(prior);
  assert.equal((await call(step)).status, 409);
  prior.status = 'completed';
  const previous = await call(step);
  assert.equal(previous.data.replayed, true);
  assert.equal(previous.data.run.id, prior.id);
  assert.equal(previous.data.run.linkRequest, undefined);
  assert.equal(state.taskRuns.length, 1);
  const assignment = { id: 'revision', kind: 'assignment', status: 'awaiting_review', agentId: 'author',
    reviewerAgentId: agent.id, lastRunId: 'new' };
  state.tasks.push(assignment);
  state.taskRuns.push({ id: 'new', taskId: assignment.id, status: 'completed', output: 'Revised submission' });
  const review = { operation: 'review', taskId: assignment.id, decision: 'verified', note: 'Checked' };
  assert.equal((await call(review)).status, 409);
  assert.equal((await call({ ...review, sourceRunId: 'old' })).status, 409);
  assert.equal(assignment.status, 'awaiting_review');
  assignment.verificationChecks = { mustInclude: ['Final version'] };
  assert.equal((await call({ ...review, sourceRunId: 'new' })).status, 200);
  assert.equal(assignment.review.sourceRunId, 'new');
  assert.equal(assignment.review.verdict, 'needs_changes');
  assert.equal(assignment.status, 'needs_changes');
  assert.equal(state.taskRuns.find(r => r.id === 'new').memoryLearningEnqueuePending, undefined);
  Object.assign(assignment, { status: 'awaiting_review', lastRunId: 'corrected' });
  state.taskRuns.unshift({ id: 'corrected', taskId: assignment.id, status: 'completed', output: 'Final version' });
  assert.equal((await call({ ...review, sourceRunId: 'new' })).status, 409);
  assert.equal((await call({ ...review, sourceRunId: 'corrected' })).status, 200);
  assert.equal(assignment.review.verdict, 'verified');
  assert.match(state.taskRuns[0].output, /^VERDICT: VERIFIED\nREVIEW: Checked/);
  state.agentLinks[0].status = 'revoked';
  await assert.rejects(call(body), { status: 410 });
});

test('each later task run must retain its exact connected Link, agent identity and tasks grant', () => {
  const task = { source: 'agent-link', sourceLinkId: 'link-a', agentId: 'agent-a' };
  const state = { agentLinks: [{ id: 'link-a', agentId: 'agent-a', status: 'connected', capabilities: ['tasks'] }] };
  assert.equal(linkedTaskAccess(state, task), null);
  for (const change of [{ status: 'revoked' }, { capabilities: [] }, { agentId: 'agent-b' }, { id: 'link-b' }]) {
    assert.equal(linkedTaskAccess({ agentLinks: [{ ...state.agentLinks[0], ...change }] }, task).decision, 'deny');
  }
  assert.equal(linkedTaskAccess({ agentLinks: [] }, task).decision, 'deny');
  assert.equal(linkedTaskAccess(state, { source: 'owner' }), null);
});

test('signed task operations keep a cancelled task terminal and allow a fresh copy', async () => {
  const cancelled = {
    id: 'task-old', source: 'agent-link', sourceLinkId: 'link-a', agentId: 'agent-a',
    name: 'Old task', prompt: 'Review approved local notes', status: 'cancelled',
    intervalSeconds: 60, maxRuns: 3, maxRetries: 0, runCount: 0, retryCount: 0, nextRunAt: null
  };
  const state = {
    settings: { workMode: 'build' },
    agentLinks: [{ id: 'link-a', agentId: 'agent-a', status: 'connected', capabilities: ['tasks'] }],
    tasks: [cancelled], taskRuns: []
  };
  const effects = { inferences: [], saves: 0 };
  let response;
  const ctx = {
    state,
    json: (_res, status, body) => { response = { status, body }; },
    connectorPolicy: () => null,
    findAgent: (id) => id === 'agent-a' ? { id, name: 'Agent' } : null,
    assertAgentActivity: async () => {},
    cleanString: (value, fallback = '') => typeof value === 'string' && value.trim() ? value.trim() : fallback,
    id: () => 'task-new', now: () => new Date().toISOString(), taskApprovalTtlMs: 60000,
    taskApprovalSummary: () => null, taskPolicy: () => ({ decision: 'allow' }),
    runTaskOnce: async (task) => { effects.inferences.push(task.id); return { ok: true }; },
    saveState: async () => { effects.saves++; }, addReceipt: () => {}, addActivity: () => {},
    activeTaskRuns: new Map()
  };
  const connection = { id: 'link-a', agentId: 'agent-a' };
  const request = async (body) => {
    response = undefined;
    await handleLinkedTasks({}, {}, ctx, connection, body);
    return response;
  };

  const run = await request({ operation: 'run', taskId: cancelled.id });
  const resume = await request({ operation: 'update', taskId: cancelled.id, status: 'paused' });
  const edit = await request({ operation: 'update', taskId: cancelled.id, name: 'Changed' });
  assert.equal(run.status, 409); assert.match(run.body.error, /create a new task/i);
  assert.equal(resume.status, 409); assert.equal(edit.status, 409);
  assert.equal(cancelled.status, 'cancelled'); assert.equal(cancelled.name, 'Old task');
  assert.deepEqual(effects.inferences, []); assert.equal(effects.saves, 0);

  const created = await request({ operation: 'create', name: 'Fresh copy', prompt: cancelled.prompt, intervalSeconds: 60, maxRuns: 3, maxRetries: 0 });
  assert.equal(created.status, 201); assert.equal(created.body.task.status, 'paused');
  assert.equal(created.body.task.source, 'agent-link'); assert.equal(created.body.task.sourceLinkId, undefined);
  assert.equal(state.tasks.find(task => task.id === created.body.task.id)?.sourceLinkId, connection.id);
  const freshRun = await request({ operation: 'run', taskId: created.body.task.id });
  assert.equal(freshRun.status, 200); assert.deepEqual(effects.inferences, [created.body.task.id]);
});

test('signed task run reads and results omit internal memory-learning source metadata', async () => {
  const task = { id: 'task-a', source: 'agent-link', sourceLinkId: 'link-a', agentId: 'agent-a',
    name: 'Exact task', prompt: 'Use only the selected project.', status: 'paused', intervalSeconds: 0,
    maxRuns: 2, maxRetries: 0, runCount: 0, retryCount: 0 };
  const internalRun = { id: 'run-private', taskId: task.id, status: 'completed', startedAt: '2026-01-02T00:00:00.000Z',
    output: 'Synthetic signed result.', error: '', finishedAt: '2026-01-02T00:00:01.000Z',
    memoryLearningSourceVersion: { linkId: 'link-a', linkTokenHash: 'credential-hash-private', scope: { projectId: 'project-a' } },
    memoryLearningSourceDigest: 'source-digest-private', memoryLearningEnqueueStatus: 'queued' };
  const state = { settings: { workMode: 'build' }, agentLinks: [{ id: 'link-a', agentId: 'agent-a', status: 'connected', capabilities: ['tasks'] }],
    tasks: [task], taskRuns: [internalRun] };
  let response;
  const ctx = { state, json: (_res, status, body) => { response = { status, body }; }, connectorPolicy: () => null,
    findAgent: (id) => id === 'agent-a' ? { id, name: 'Agent' } : null, assertAgentActivity: async () => {},
    cleanString: (value, fallback = '') => typeof value === 'string' && value.trim() ? value.trim() : fallback,
    id: () => 'task-new', now: () => new Date().toISOString(), taskApprovalTtlMs: 60000,
    taskApprovalSummary: () => null, taskPolicy: () => ({ decision: 'allow' }),
    runTaskOnce: async () => ({ ok: true, run: internalRun }), saveState: async () => {}, addReceipt: () => {}, addActivity: () => {},
    activeTaskRuns: new Map() };
  const connection = { id: 'link-a', agentId: 'agent-a' };
  const request = async (body) => { response = undefined; await handleLinkedTasks({}, {}, ctx, connection, body); return response; };

  const fetched = await request({ operation: 'get', taskId: task.id });
  assert.equal(fetched.status, 200);
  assert.equal(fetched.body.runs[0].output, 'Synthetic signed result.');
  assert.equal(JSON.stringify(fetched.body).includes('credential-hash-private'), false);
  assert.equal(JSON.stringify(fetched.body).includes('source-digest-private'), false);
  const run = await request({ operation: 'run', taskId: task.id });
  assert.equal(run.status, 200);
  assert.equal(run.body.run.output, 'Synthetic signed result.');
  assert.equal(JSON.stringify(run.body).includes('credential-hash-private'), false);
});

test('only the posting Link edits an unclaimed offer and the other teammate can claim it', async () => {
  const agents = ['poster', 'worker'].map(id => ({ id, name: id }));
  const agentLinks = agents.map(({ id }) => ({ id: 'link-' + id, agentId: id, status: 'connected', capabilities: ['tasks'] }));
  const state = { agents, agentLinks, tasks: [], taskRuns: [] };
  const call = async (link, body) => {
    let result;
    await handleLinkedTasks({}, {}, {
      state, json: (_, status, data) => { result = { status, data }; }, activeTaskRuns: new Map(),
      findAgent: id => agents.find(agent => agent.id === id), assertAgentActivity, connectorPolicy: () => null,
      id: () => randomUUID(), now: () => new Date().toISOString(), cleanString: (s, fallback = '') => s?.trim() || fallback,
      addReceipt() {}, addActivity() {}, saveState: async () => {}
    }, link, body);
    return result;
  };
  const [poster, worker] = agentLinks;
  const offer = await call(poster, { operation: 'create', kind: 'assignment', assignmentMode: 'open', prompt: 'Check the report' });
  assert.equal(offer.status, 201);
  assert.equal(offer.data.task.reviewerAgentId, poster.agentId);
  const taskId = offer.data.task.id;
  const update = { operation: 'update', taskId, prompt: 'Check the revised report' };
  assert.equal((await call(worker, update)).status, 403);
  assert.equal((await call(poster, update)).status, 200);
  assert.equal((await call(worker, { operation: 'accept', taskId })).status, 200);
  assert.equal((await call(poster, update)).status, 403);
  assert.equal((await call(poster, { operation: 'cancel', taskId })).status, 403);
  assert.equal(state.tasks[0].acceptedByLinkId, worker.id);
});
