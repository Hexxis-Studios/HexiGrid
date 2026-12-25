/**
 * Server adapter for the shared workboard and HTTPS webhooks.
 *
 * Device workspaces have their own runner.
 */
import { configureConversation, cancelConversationChecks } from './room-initiative.mjs';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

import { workspaceGoalId } from './workspace-preferences.mjs';
import { taskRecord, taskRevisionInput, handleWorkboardRequest } from '../public/task-workboard.mjs';
export { parseTaskNextCheck, parseTaskReview, taskReviewSource, taskReviewDecision, publicTaskRun, scheduledOnce } from '../public/task-workboard.mjs';
export { evaluateTaskOutput, normalizeTaskVerificationChecks } from '../public/task-output-checks.mjs';
export { recoverInterruptedTasks } from './task-recovery.mjs';

const WEBHOOK_MAX_BYTES = 16 * 1024;
const WEBHOOK_MAX_PENDING = 10;
const WEBHOOK_REPLAY_WINDOW_MS = 10 * 60 * 1000;
const WEBHOOK_TIMESTAMP_SKEW_MS = 5 * 60 * 1000;
const WEBHOOK_RATE_LIMIT = 60;
const WEBHOOK_RATE_WINDOW_MS = 60 * 1000;
const webhookRateLimits = new WeakMap();

const webhookDigest = value => createHash('sha256').update(String(value)).digest('hex');
function webhookDigestMatches(left, right) {
  if (!/^[a-f0-9]{64}$/.test(String(left || '')) || !/^[a-f0-9]{64}$/.test(String(right || ''))) return false;
  const a = Buffer.from(left, 'hex'); const b = Buffer.from(right, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

function webhookTimestamp(value) {
  if (typeof value !== 'string' || value.length > 80) return null;
  if (/^\d{10,13}$/.test(value)) {
    const numeric = Number(value);
    return Number.isSafeInteger(numeric) ? (value.length === 10 ? numeric * 1000 : numeric) : null;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function boundedWebhookJson(value, maxDepth = 8, maxNodes = 1000) {
  let nodes = 0;
  const visit = (item, depth) => {
    nodes += 1;
    if (nodes > maxNodes || depth > maxDepth) return false;
    if (item === null || typeof item === 'string' || typeof item === 'boolean') return true;
    if (typeof item === 'number') return Number.isFinite(item);
    if (Array.isArray(item)) return item.every(child => visit(child, depth + 1));
    if (typeof item !== 'object' || Object.getPrototypeOf(item) !== Object.prototype) return false;
    return Object.entries(item).every(([key, child]) => key.length <= 200 && key !== '__proto__' && visit(child, depth + 1));
  };
  return value && typeof value === 'object' && !Array.isArray(value) && visit(value, 0);
}

function webhookRateLimit(state, req, taskId, timestamp) {
  let limits = webhookRateLimits.get(state);
  if (!limits) { limits = new Map(); webhookRateLimits.set(state, limits); }
  const key = `${taskId}\0${String(req.socket?.remoteAddress || 'unknown')}`;
  let bucket = limits.get(key);
  if (!bucket || timestamp - bucket.startedAt >= WEBHOOK_RATE_WINDOW_MS || timestamp < bucket.startedAt) {
    bucket = { startedAt: timestamp, count: 0 };
    limits.set(key, bucket);
  }
  if (limits.size > 2048) {
    for (const [candidate, value] of limits) if (timestamp - value.startedAt >= WEBHOOK_RATE_WINDOW_MS) limits.delete(candidate);
    while (limits.size > 2048) limits.delete(limits.keys().next().value);
  }
  if (bucket.count >= WEBHOOK_RATE_LIMIT) {
    return { blocked: true, retryAfter: Math.max(1, Math.ceil((bucket.startedAt + WEBHOOK_RATE_WINDOW_MS - timestamp) / 1000)) };
  }
  bucket.count += 1;
  return { blocked: false, retryAfter: 0 };
}

function taskRevision(task, definitionOnly = false) {
  return createHash('sha256').update(taskRevisionInput(task, definitionOnly)).digest('hex');
}

export function publicTaskRecord(task) {
  return taskRecord(task, taskRevision);
}

/** Accept a signed-by-secret, replay-bounded JSON event into the existing task queue. */
export async function handlePublicTaskWebhookRequest(req, res, ctx) {
  const match = String(ctx.pathname || '').match(/^\/hooks\/tasks\/([a-z0-9-]+)$/);
  if (!match) return false;
  const { state, method, json, saveState, addReceipt, addActivity, taskPolicy, now, id, readBody } = ctx;
  const taskId = match[1];
  if (method !== 'POST') { json(res, 405, { error: 'Webhook deliveries use POST.' }, { allow: 'POST' }); return true; }
  if (ctx.isSecureRequest?.(req) !== true) { json(res, 426, { error: 'Task webhooks require HTTPS, a trusted HexiGrid tunnel, or local loopback.' }); return true; }

  const rate = webhookRateLimit(state, req, taskId, Date.now());
  if (rate.blocked) { json(res, 429, { error: 'Too many webhook requests for this task. Try again shortly.', retryAfter: rate.retryAfter }, { 'retry-after': String(rate.retryAfter) }); return true; }
  const task = state.tasks.find(item => item.id === taskId);
  if (!task || task.kind !== 'automation' || task.triggerMode !== 'webhook' || task.webhook?.enabled !== true ||
      !/^[a-f0-9]{64}$/.test(String(task.webhook.secretHash || ''))) {
    json(res, 404, { error: 'Webhook not found or disabled.' }); return true;
  }
  const authorization = String(req.headers.authorization || '');
  const token = /^Bearer (hxt_[A-Za-z0-9_-]{43})$/.exec(authorization)?.[1] || '';
  if (!token || !webhookDigestMatches(webhookDigest(token), task.webhook.secretHash)) {
    json(res, 401, { error: 'Webhook authorization failed.' }); return true;
  }
  const contentType = String(req.headers['content-type'] || '');
  if (!/^application\/json(?:\s*;|$)/i.test(contentType)) { json(res, 415, { error: 'Send a JSON object with Content-Type: application/json.' }); return true; }
  const timestampHeader = String(req.headers['x-hexigrid-timestamp'] || '');
  const timestamp = webhookTimestamp(timestampHeader);
  if (timestamp === null || Math.abs(Date.now() - timestamp) > WEBHOOK_TIMESTAMP_SKEW_MS) {
    json(res, 400, { error: 'Use a current ISO timestamp or Unix timestamp in X-HexiGrid-Timestamp.' }); return true;
  }
  const idempotencyKey = String(req.headers['idempotency-key'] || '');
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
    json(res, 400, { error: 'Provide an Idempotency-Key of 8 to 128 letters, numbers, dots, underscores, colons or hyphens.' }); return true;
  }
  let payload;
  try { payload = await readBody(req, WEBHOOK_MAX_BYTES, { strictJson: true }); }
  catch (error) { json(res, error.status || 400, { error: error.message || 'Webhook body must be valid JSON.' }); return true; }
  if (!boundedWebhookJson(payload)) { json(res, 400, { error: 'Webhook body must be a bounded JSON object with at most 8 levels and 1000 values.' }); return true; }
  const encodedPayload = JSON.stringify(payload);
  if (Buffer.byteLength(encodedPayload, 'utf8') > WEBHOOK_MAX_BYTES) { json(res, 413, { error: 'Webhook JSON must be 16 KB or smaller.' }); return true; }

  if (task.intervalSeconds !== 0 || task.maxRuns !== 0 || task.status === 'paused' || ['completed', 'cancelled', 'failed', 'blocked'].includes(task.status)) {
    json(res, 409, { error: 'This event-driven task is paused or no longer eligible. Resume it from Tasks before sending another event.' }); return true;
  }
  const currentTime = Date.now();
  const pendingEvents = Array.isArray(task.webhook.pendingEvents) ? task.webhook.pendingEvents : [];
  if (pendingEvents.length >= WEBHOOK_MAX_PENDING) { json(res, 429, { error: 'This task already has 10 webhook events waiting. Let its agent catch up before sending more.' }); return true; }
  const seenKeys = (Array.isArray(task.webhook.seenKeys) ? task.webhook.seenKeys : [])
    .filter(entry => Number.isFinite(Date.parse(entry?.expiresAt || '')) && Date.parse(entry.expiresAt) > currentTime);
  const keyHash = webhookDigest(idempotencyKey);
  if (seenKeys.some(entry => webhookDigestMatches(entry.keyHash, keyHash))) {
    json(res, 409, { error: 'This webhook event was already accepted.' }); return true;
  }

  const policy = taskPolicy(task);
  if (policy.decision === 'deny') {
    addReceipt({ agentId: task.agentId, action: `task:${task.id}:webhook`, capability: 'schedule', risk: 'medium', status: 'blocked', detail: 'A webhook event was rejected by the current task policy.', source: 'task-webhook' });
    await saveState();
    json(res, 403, { error: policy.reason || 'Current task policy does not allow this event.' }); return true;
  }
  const taskSecretHash = task.webhook.secretHash;
  let accepted = null;
  let receipt = null;
  let activity = null;
  try {
    await saveState({
      prepareSnapshot(snapshot) {
        const currentTask = snapshot.tasks?.find(item => item.id === taskId);
        if (!currentTask || currentTask.kind !== 'automation' || currentTask.triggerMode !== 'webhook' ||
            currentTask.webhook?.enabled !== true || currentTask.webhook.secretHash !== taskSecretHash ||
            !webhookDigestMatches(webhookDigest(token), currentTask.webhook.secretHash)) {
          throw Object.assign(new Error('This task webhook changed before the event could be saved. Check the task and try again.'), { status: 409 });
        }
        if (currentTask.intervalSeconds !== 0 || currentTask.maxRuns !== 0 || currentTask.status === 'paused' || ['completed', 'cancelled', 'failed', 'blocked'].includes(currentTask.status)) {
          throw Object.assign(new Error('This event-driven task is paused or no longer eligible. Resume it from Tasks before sending another event.'), { status: 409 });
        }
        const currentPending = Array.isArray(currentTask.webhook.pendingEvents) ? currentTask.webhook.pendingEvents : [];
        if (currentPending.length >= WEBHOOK_MAX_PENDING) {
          throw Object.assign(new Error('This task already has 10 webhook events waiting. Let its agent catch up before sending more.'), { status: 429 });
        }
        const saveTime = Date.now();
        const currentKeys = (Array.isArray(currentTask.webhook.seenKeys) ? currentTask.webhook.seenKeys : [])
          .filter(entry => Number.isFinite(Date.parse(entry?.expiresAt || '')) && Date.parse(entry.expiresAt) > saveTime);
        if (currentKeys.some(entry => webhookDigestMatches(entry.keyHash, keyHash))) {
          throw Object.assign(new Error('This webhook event was already accepted.'), { status: 409 });
        }
        const currentPolicy = taskPolicy(currentTask);
        if (currentPolicy.decision === 'deny') {
          throw Object.assign(new Error(currentPolicy.reason || 'Current task policy does not allow this event.'), { status: 403 });
        }

        const originalStatus = currentTask.status;
        const originalUpdatedAt = currentTask.updatedAt;
        const eventId = id('webhook-event');
        const receivedAt = now();
        const event = { id: eventId, receivedAt, retryCount: 0, payload: structuredClone(payload), payloadHash: webhookDigest(encodedPayload) };
        const awaitingApproval = currentTask.status === 'waiting_approval' || currentPolicy.decision === 'ask';
        const seenKey = { keyHash, expiresAt: new Date(saveTime + WEBHOOK_REPLAY_WINDOW_MS).toISOString() };
        currentTask.webhook.seenKeys = [...currentKeys, seenKey].slice(-100);
        currentTask.webhook.pendingEvents = [...currentPending, event];
        currentTask.webhook.lastReceivedAt = receivedAt;
        if (awaitingApproval) {
          currentTask.status = 'waiting_approval';
          currentTask.approvalRequestedAt ||= receivedAt;
          currentTask.approvalExpiresAt ||= new Date(saveTime + Number(ctx.taskApprovalTtlMs || 15 * 60 * 1000)).toISOString();
        }
        currentTask.updatedAt = receivedAt;
        receipt = addReceipt({ agentId: currentTask.agentId, action: `task:${currentTask.id}:webhook:${eventId}`, capability: 'schedule', risk: 'medium', status: awaitingApproval ? 'waiting_approval' : 'queued', detail: awaitingApproval
          ? 'A bounded webhook event was saved and is waiting for owner approval before agent execution.'
          : 'A bounded webhook event was saved for the existing Tasks runner.', source: 'task-webhook' }, snapshot);
        activity = addActivity('task', awaitingApproval ? `${currentTask.name} received a webhook event waiting for approval.` : `${currentTask.name} received a webhook event.`, snapshot);
        accepted = { event, eventId, receivedAt, awaitingApproval, originalStatus, originalUpdatedAt, seenKey,
          nextStatus: currentTask.status, nextApprovalRequestedAt: currentTask.approvalRequestedAt, nextApprovalExpiresAt: currentTask.approvalExpiresAt };
        return snapshot;
      },
      commit() {
        if (!accepted) return;
        const liveTask = state.tasks.find(item => item.id === taskId);
        if (liveTask?.webhook?.enabled === true && liveTask.webhook.secretHash === taskSecretHash) {
          liveTask.webhook.pendingEvents ||= [];
          if (!liveTask.webhook.pendingEvents.some(item => item.id === accepted.event.id)) liveTask.webhook.pendingEvents.push(accepted.event);
          const liveKeys = (Array.isArray(liveTask.webhook.seenKeys) ? liveTask.webhook.seenKeys : [])
            .filter(entry => Number.isFinite(Date.parse(entry?.expiresAt || '')) && Date.parse(entry.expiresAt) > Date.now());
          if (!liveKeys.some(entry => webhookDigestMatches(entry.keyHash, keyHash))) {
            liveTask.webhook.seenKeys = [...liveKeys, accepted.seenKey].slice(-100);
          } else {
            liveTask.webhook.seenKeys = liveKeys;
          }
          liveTask.webhook.lastReceivedAt = accepted.receivedAt;
          if (liveTask.status === accepted.originalStatus && liveTask.updatedAt === accepted.originalUpdatedAt) {
            liveTask.status = accepted.nextStatus;
            if (accepted.awaitingApproval) {
              liveTask.approvalRequestedAt = accepted.nextApprovalRequestedAt;
              liveTask.approvalExpiresAt = accepted.nextApprovalExpiresAt;
            }
            liveTask.updatedAt = accepted.receivedAt;
          }
        }
        if (receipt) {
          state.receipts ||= [];
          if (!state.receipts.some(item => item.id === receipt.id)) state.receipts.unshift(receipt);
          state.receipts = state.receipts.slice(0, 10000);
        }
        if (activity) {
          state.activity ||= [];
          if (!state.activity.some(item => item.id === activity.id)) state.activity.unshift(activity);
          state.activity = state.activity.slice(0, 80);
        }
      }
    });
  } catch (error) {
    const expectedStatus = [403, 409, 429].includes(error.status) ? error.status : 503;
    json(res, expectedStatus, { error: expectedStatus === 503 ? 'The webhook event could not be saved, so it was not queued.' : error.message });
    return true;
  }
  json(res, 202, { accepted: true, eventId: accepted.eventId, status: accepted.awaitingApproval ? 'waiting_approval' : 'queued', receiptId: receipt?.id || null });
  return true;
}

export const BACKGROUND_TASK_CONNECTION_MESSAGE = 'This agent uses a browser-only model. Background tasks need a model service or CLI connection on this computer. Choose AI connection, connect a no-cost local model app, then assign its model to this agent. Browser models remain available for chat.';

export function backgroundTaskConnectionRequirement(route) {
  if (!route) return 'The selected local AI connection is unavailable or the model is disabled by the current model policy. Choose an available model in Connections.';
  return route?.browser === true ? BACKGROUND_TASK_CONNECTION_MESSAGE : null;
}

async function handleOwnerWebhook(req, res, ctx, task, publicTask) {
  const { method, json, now, addReceipt, saveState } = ctx;
  if (method === 'POST') {
    if (task.kind !== 'automation' || task.triggerMode !== 'webhook' || task.intervalSeconds !== 0 || task.maxRuns !== 0) {
      json(res, 409, { error: 'Create an event-driven automation with no schedule or run limit before setting up its webhook.' }); return true;
    }
    if (task.status === 'cancelled') { json(res, 409, { error: 'This task was cancelled. Create a new event-driven automation to enable a webhook.' }); return true; }
    const secret = `hxt_${randomBytes(32).toString('base64url')}`;
    task.webhook ||= { enabled: false, secretHash: '', configuredAt: '', revokedAt: '', pendingEvents: [], seenKeys: [] };
    const wasEnabled = task.webhook.enabled === true;
    task.webhook.enabled = true;
    task.webhook.secretHash = webhookDigest(secret);
    task.webhook.configuredAt = now();
    task.webhook.revokedAt = '';
    task.webhook.pendingEvents = Array.isArray(task.webhook.pendingEvents) ? task.webhook.pendingEvents : [];
    task.webhook.seenKeys = Array.isArray(task.webhook.seenKeys) ? task.webhook.seenKeys : [];
    if (!wasEnabled) { task.status = 'running'; task.nextRunAt = null; task.lastError = ''; }
    task.updatedAt = now();
    addReceipt({ agentId: task.agentId, action: `task:${task.id}:webhook-enable`, capability: 'schedule', risk: 'high', status: 'completed', detail: `${task.name} received a new one-time webhook key.`, source: 'task-webhook' });
    await saveState();
    json(res, 201, { task: publicTask(task), secret, endpointPath: `/hooks/tasks/${task.id}`,
      headers: { authorization: 'Authorization: Bearer <one-time-secret>', timestamp: 'X-HexiGrid-Timestamp', idempotency: 'Idempotency-Key' },
      bodyLimitBytes: WEBHOOK_MAX_BYTES, pendingEventLimit: WEBHOOK_MAX_PENDING,
      timestampWindowSeconds: WEBHOOK_TIMESTAMP_SKEW_MS / 1000 });
    return true;
  }
  if (method === 'DELETE') {
    if (!task.webhook) { json(res, 200, { task: publicTask(task), revoked: false }); return true; }
    task.webhook.enabled = false; task.webhook.secretHash = ''; task.webhook.revokedAt = now();
    task.webhook.pendingEvents = []; task.webhook.seenKeys = [];
    task.status = 'paused'; task.nextRunAt = null; task.approvalRequestedAt = null; task.approvalExpiresAt = null; task.updatedAt = now();
    addReceipt({ agentId: task.agentId, action: `task:${task.id}:webhook-revoke`, capability: 'schedule', risk: 'high', status: 'revoked', detail: `${task.name}'s webhook key was revoked and queued events were cleared. An already running task is allowed to finish.`, source: 'task-webhook' });
    await saveState();
    json(res, 200, { task: publicTask(task), revoked: true });
    return true;
  }
  return false;
}

export function handleTaskRequest(req, res, ctx) {
  return handleWorkboardRequest(req, res, { ...ctx, taskRevision, workspaceGoalId, configureConversation, cancelConversationChecks, handleOwnerWebhook });
}
