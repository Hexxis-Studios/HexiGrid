import test from 'node:test';
import assert from 'node:assert/strict';
import { handlePublicTaskWebhookRequest, handleTaskRequest, publicTaskRecord, publicTaskRun } from '../lib/task-routes.mjs';
import { createStateSaveQueue } from '../lib/local-state.mjs';

function fixture(decision = 'allow') {
  let sequence = 0;
  const task = { id: 'task-hook', kind: 'automation', triggerMode: 'webhook', agentId: 'agent-a', name: 'Event task', prompt: 'Summarize the event.',
    intervalSeconds: 0, maxRuns: 0, maxRetries: 1, runCount: 0, retryCount: 0, status: 'paused', updatedAt: '2026-01-01',
    webhook: { enabled: false, secretHash: '', configuredAt: '', revokedAt: '', pendingEvents: [], seenKeys: [] } };
  const state = { tasks: [task], taskRuns: [], receipts: [], activity: [] };
  const effects = { saves: 0, receipts: state.receipts, activities: [], runs: [], failNextSave: false, persistedState: null };
  const saveQueue = createStateSaveQueue({
    getState: () => state,
    store: { write: async snapshot => {
      if (effects.failNextSave) { effects.failNextSave = false; throw new Error('simulated save failure'); }
      effects.persistedState = snapshot;
    } }
  });
  const ctx = {
    state, pathname: '', method: '', taskApprovalTtlMs: 15 * 60 * 1000,
    findAgent: id => id === 'agent-a' ? { id, name: 'Agent' } : null,
    cleanString: (value, fallback = '') => typeof value === 'string' && value.trim() ? value.trim() : fallback,
    id: prefix => `${prefix}-${++sequence}`, now: () => new Date().toISOString(),
    taskPolicy: () => ({ decision, reason: 'Owner approval required.' }), taskApprovalSummary: value => ({ id: value.id }),
    saveState: options => {
      effects.saves += 1;
      return saveQueue(options);
    },
    addReceipt: (receipt, targetState = state) => {
      const saved = { id: `receipt-${targetState.receipts?.length + 1 || effects.saves + 1}`, ...receipt };
      targetState.receipts ||= [];
      targetState.receipts.unshift(saved);
      targetState.receipts = targetState.receipts.slice(0, 10000);
      return saved;
    },
    addActivity: (kind, text, targetState = state) => {
      const activity = { id: `activity-${targetState.activity?.length + 1 || 1}`, kind, text, createdAt: new Date().toISOString() };
      targetState.activity ||= [];
      targetState.activity.unshift(activity);
      targetState.activity = targetState.activity.slice(0, 80);
      return activity;
    }, activeTaskRuns: new Map(),
    runTaskOnce: async (value, approved, options = {}) => { effects.runs.push({ task: value.id, approved, event: options.webhookEvent || null }); return { ok: true, run: { id: 'run-test', taskId: value.id, status: 'completed' } }; },
    readBody: async (_req, maxBytes, options) => { assert.equal(maxBytes, 16 * 1024); assert.equal(options.strictJson, true); return { title: 'A new issue' }; },
    json: (_res, status, body, headers) => { ctx.response = { status, body, headers }; },
    isSecureRequest: () => true
  };
  const ownerRequest = async (method, pathname, body = {}) => {
    ctx.method = method; ctx.pathname = pathname; ctx.response = null;
    assert.equal(await handleTaskRequest({ headers: {} }, {}, { ...ctx, readBody: async () => body, json: (_res, status, result, headers) => { ctx.response = { status, body: result, headers }; } }), true);
    return ctx.response;
  };
  const deliver = async ({ secret, key = 'event-key-0001', timestamp = new Date().toISOString(), payload = { title: 'A new issue' }, headers = {}, readBody = ctx.readBody } = {}) => {
    const request = { headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json', 'x-hexigrid-timestamp': timestamp, 'idempotency-key': key, ...headers }, socket: { remoteAddress: '127.0.0.1' } };
    ctx.pathname = `/hooks/tasks/${task.id}`; ctx.method = 'POST'; ctx.response = null;
    const handled = await handlePublicTaskWebhookRequest(request, {}, { ...ctx, readBody: async (_req, maxBytes, options) => {
      assert.equal(maxBytes, 16 * 1024); assert.equal(options.strictJson, true); return readBody === ctx.readBody ? payload : readBody(_req, maxBytes, options);
    }, json: (_res, status, body, responseHeaders) => { ctx.response = { status, body, headers: responseHeaders }; } });
    assert.equal(handled, true);
    return ctx.response;
  };
  return { task, state, effects, ctx, ownerRequest, deliver };
}

async function enableWebhook(qa) {
  const result = await qa.ownerRequest('POST', `/api/tasks/${qa.task.id}/webhook`);
  assert.equal(result.status, 201);
  assert.match(result.body.secret, /^hxt_[A-Za-z0-9_-]{43}$/);
  return result;
}

test('webhook setup returns a one-time secret and public task reads omit its verifier', async () => {
  const qa = fixture();
  const setup = await enableWebhook(qa);
  assert.equal(qa.task.status, 'running');
  assert.equal(qa.task.webhook.enabled, true);
  assert.notEqual(qa.task.webhook.secretHash, setup.body.secret);
  assert.equal(setup.body.endpointPath, '/hooks/tasks/task-hook');
  const tasks = await qa.ownerRequest('GET', '/api/tasks');
  const serialized = JSON.stringify(tasks.body);
  assert.equal(serialized.includes(qa.task.webhook.secretHash), false);
  assert.equal(serialized.includes(setup.body.secret), false);
  assert.equal(tasks.body.tasks[0].webhook.enabled, true);
  assert.equal(tasks.body.tasks[0].webhook.secretHash, undefined);
});

test('authenticated webhook events are bounded, queued, receipted, and reject replays', async () => {
  const qa = fixture();
  const setup = await enableWebhook(qa);
  const payload = { title: 'A new issue' };
  const received = await qa.deliver({ secret: setup.body.secret, payload });
  assert.equal(received.status, 202);
  assert.equal(received.body.status, 'queued');
  assert.equal(qa.task.webhook.pendingEvents[0].payload.title, 'A new issue');
  assert.equal(qa.state.receipts[0].status, 'queued');
  assert.equal(JSON.stringify(publicTaskRecord(qa.task)).includes('A new issue'), false);
  const replay = await qa.deliver({ secret: setup.body.secret, payload });
  assert.equal(replay.status, 409);
  assert.equal(qa.task.webhook.pendingEvents.length, 1);
  assert.equal(publicTaskRun({ id: 'run-webhook', taskId: qa.task.id, status: 'completed', trigger: { kind: 'webhook', eventId: 'webhook-event-a', receivedAt: new Date().toISOString(), payloadHash: 'a'.repeat(64) } }).trigger.kind, 'webhook');
});

test('failed webhook persistence leaves no event, replay key, receipt, or activity queued', async () => {
  const qa = fixture();
  const setup = await enableWebhook(qa);
  const receiptCount = qa.state.receipts.length;
  const activityCount = qa.state.activity.length;
  qa.effects.failNextSave = true;

  const failed = await qa.deliver({ secret: setup.body.secret, key: 'event-save-failure' });
  assert.equal(failed.status, 503);
  assert.match(failed.body.error, /could not be saved/);
  assert.equal(qa.task.webhook.pendingEvents.length, 0);
  assert.equal(qa.task.webhook.seenKeys.length, 0);
  assert.equal(qa.state.receipts.length, receiptCount);
  assert.equal(qa.state.activity.length, activityCount);
  assert.equal(qa.effects.runs.length, 0);

  const retry = await qa.deliver({ secret: setup.body.secret, key: 'event-save-failure' });
  assert.equal(retry.status, 202);
  assert.equal(qa.task.webhook.pendingEvents.length, 1);
  assert.equal(qa.task.webhook.seenKeys.length, 1);
  assert.equal(qa.effects.persistedState.tasks[0].webhook.pendingEvents.length, 1);
});

test('pausing an event task blocks delivery and resuming it accepts new events', async () => {
  const qa = fixture();
  const setup = await enableWebhook(qa);
  const paused = await qa.ownerRequest('PATCH', `/api/tasks/${qa.task.id}`, { status: 'paused' });
  assert.equal(paused.status, 200);
  assert.equal(qa.task.webhook.enabled, true);
  assert.equal((await qa.deliver({ secret: setup.body.secret, key: 'event-paused-01' })).status, 409);

  const resumed = await qa.ownerRequest('PATCH', `/api/tasks/${qa.task.id}`, { status: 'running' });
  assert.equal(resumed.status, 200);
  assert.equal((await qa.deliver({ secret: setup.body.secret, key: 'event-resumed-01' })).status, 202);
  assert.equal(qa.task.webhook.pendingEvents.length, 1);
});

test('webhook rejects bad credentials, expired timestamps, non-JSON requests, and oversized objects', async () => {
  const qa = fixture();
  const setup = await enableWebhook(qa);
  assert.equal((await qa.deliver({ secret: 'hxt_' + 'x'.repeat(43) })).status, 401);
  assert.equal((await qa.deliver({ secret: setup.body.secret, key: 'event-key-old', timestamp: new Date(Date.now() - 10 * 60_000).toISOString() })).status, 400);
  assert.equal((await qa.deliver({ secret: setup.body.secret, key: 'event-key-type', headers: { 'content-type': 'text/plain' } })).status, 415);
  assert.equal((await qa.deliver({ secret: setup.body.secret, key: 'event-key-large', payload: { data: 'x'.repeat(17 * 1024) } })).status, 413);
  assert.equal((await qa.deliver({ secret: setup.body.secret, key: 'event-key-short', headers: { 'idempotency-key': 'short' } })).status, 400);
  const unsecured = await handlePublicTaskWebhookRequest({ headers: {}, socket: { remoteAddress: '192.0.2.2' } }, {}, {
    ...qa.ctx, pathname: `/hooks/tasks/${qa.task.id}`, method: 'POST', isSecureRequest: () => false,
    json: (_res, status, body) => { qa.ctx.response = { status, body }; }
  });
  assert.equal(unsecured, true);
  assert.equal(qa.ctx.response.status, 426);
});

test('ask policy queues the event for owner approval and owner run consumes the event context', async () => {
  const qa = fixture('ask');
  const setup = await enableWebhook(qa);
  const accepted = await qa.deliver({ secret: setup.body.secret, key: 'event-key-approve' });
  assert.equal(accepted.status, 202);
  assert.equal(accepted.body.status, 'waiting_approval');
  assert.equal(qa.task.status, 'waiting_approval');
  assert.equal(qa.effects.runs.length, 0);
  const approved = await qa.ownerRequest('POST', `/api/tasks/${qa.task.id}/run`, { approved: true });
  assert.equal(approved.status, 200);
  assert.equal(qa.effects.runs.length, 1);
  assert.equal(qa.effects.runs[0].approved, true);
  assert.equal(qa.effects.runs[0].event.id, accepted.body.eventId);
});

test('webhook revocation invalidates its key and clears queued events', async () => {
  const qa = fixture();
  const setup = await enableWebhook(qa);
  assert.equal((await qa.deliver({ secret: setup.body.secret, key: 'event-key-revoke' })).status, 202);
  const revoked = await qa.ownerRequest('DELETE', `/api/tasks/${qa.task.id}/webhook`);
  assert.equal(revoked.status, 200);
  assert.equal(revoked.body.revoked, true);
  assert.equal(qa.task.status, 'paused');
  assert.equal(qa.task.webhook.pendingEvents.length, 0);
  assert.equal(qa.task.webhook.secretHash, '');
  assert.equal((await qa.deliver({ secret: setup.body.secret, key: 'event-key-after-revoke' })).status, 404);
});

test('webhook request attempts are rate-limited per task and source', async () => {
  const qa = fixture();
  const setup = await enableWebhook(qa);
  for (let index = 0; index < 60; index += 1) {
    const result = await qa.deliver({ secret: setup.body.secret, key: `event-${String(index).padStart(8, '0')}` });
    assert.equal(result.status, 202);
    qa.task.webhook.pendingEvents.length = 0;
  }
  const limited = await qa.deliver({ secret: setup.body.secret, key: 'event-rate-limit' });
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers['retry-after']) > 0);
});
