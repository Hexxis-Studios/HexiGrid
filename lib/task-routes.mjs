/**
 * Owner task and approval routes.
 *
 * Task execution remains in server.mjs because it owns the worker and model
 * orchestration. This module keeps the HTTP boundary, redaction, approval
 * lifecycle, and cancellation wiring auditable as one domain.
 */
import { configureConversation, cancelConversationChecks } from './room-initiative.mjs';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { evaluateTaskOutput, normalizeTaskVerificationChecks } from '../public/task-output-checks.mjs';
import { normalizeTaskTokenBudget, taskUsageEntry } from './task-token-budget.mjs';
import { workspaceGoalId } from './workspace-preferences.mjs';
import { validDailyTime, nextDailyTime } from './task-daily-schedule.mjs';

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

// Bind the form and its actions to the work that was displayed. updatedAt
// alone can collide on quick edits, and a running review changes in place.
function taskRevision(task, definitionOnly = false) {
  return createHash('sha256').update(JSON.stringify([
    task.id, task.kind, task.name, task.prompt, task.goalId, task.originRoomId, task.originProjectId,
    task.agentId, task.assignmentMode, task.requiredSpecialty, task.acceptedAt, task.acceptedByLinkId, task.sourceLinkId, task.createdByAgentId, task.reviewerAgentId,
    task.acceptanceCriteria, task.verificationChecks, task.lastRunId, task.lastOutput, task.review,
    task.intervalSeconds, task.maxRuns, task.maxRetries, task.maxTokensPerRun, task.triggerMode, task.dailyTime,
    task.runAt, task.agentMayDelay, task.initiativeMode, task.startConversations, task.deliveryRoomId,
    task.runCount, task.retryCount, task.nextRunAt, task.conversationMembers, task.conversationProject,
    ...(definitionOnly ? [] : [task.status, task.updatedAt, task.approvalRequestedAt, task.approvalExpiresAt])
  ])).digest('hex');
}

/** Public task responses never expose webhook verifiers, pending event bodies, or replay keys. */
export function publicTaskRecord(task) {
  if (!task || typeof task !== 'object' || Array.isArray(task)) return null;
  const result = structuredClone(task);
  delete result.linkRequest;
  result.editRevision = taskRevision(task);
  if (result.webhook !== undefined) {
    const hook = result.webhook && typeof result.webhook === 'object' && !Array.isArray(result.webhook) ? result.webhook : {};
    result.webhook = {
      enabled: hook.enabled === true,
      configuredAt: typeof hook.configuredAt === 'string' ? hook.configuredAt : '',
      revokedAt: typeof hook.revokedAt === 'string' ? hook.revokedAt : '',
      pendingCount: Array.isArray(hook.pendingEvents) ? hook.pendingEvents.length : 0,
      lastReceivedAt: typeof hook.lastReceivedAt === 'string' ? hook.lastReceivedAt : ''
    };
  }
  return result;
}

// Model output can only lengthen one interval within the owner's opted-in schedule.
export function parseTaskNextCheck(text, intervalSeconds, initiative = false) {
  const match = /\r?\nNEXT_CHECK_SECONDS: ([1-9]\d{0,5})$/.exec(text.trimEnd());
  if (!match) return null;
  const output = text.slice(0, match.index).trimEnd();
  const seconds = Number(match[1]);
  if (!output.trim() || /^\s*NEXT_CHECK_SECONDS:/im.test(output)
    || (initiative ? seconds < 60 || seconds > 86400 : seconds <= intervalSeconds || seconds > 4 * intervalSeconds)) return null;
  return { output, seconds };
}

export function parseTaskReview(output) {
  const lines = String(output || '').trim().split(/\r?\n/);
  const verdictPattern = /^VERDICT:\s*(VERIFIED|NEEDS_CHANGES)$/i;
  const verdictLine = line => verdictPattern.exec(line.trim().replace(/^\*\*(.+)\*\*$/, '$1').trim());
  const first = verdictLine(lines[0]);
  const verdict = first && !lines.slice(1).some(line => verdictLine(line)) ? first[1].toLowerCase() : 'inconclusive';
  const note = (verdict === 'inconclusive' ? lines : lines.slice(1)).join('\n').trimStart().replace(/^REVIEW:\s*/i, '').trim().slice(0, 5000);
  return { verdict: note ? verdict : 'inconclusive', note };
}

/** A review belongs to one submitted work run, never a previous review or a later revision. */
export function taskReviewSource(task, runs, sourceRunId) {
  if (task?.kind !== 'assignment' || task.status !== 'awaiting_review' ||
      typeof sourceRunId !== 'string' || !sourceRunId.trim() || sourceRunId !== task.lastRunId) return null;
  return runs.find(run => run.id === sourceRunId && run.taskId === task.id && run.kind !== 'review' &&
    (!run.agentId || run.agentId === task.agentId) && run.status === 'completed' &&
    (!task.lastOutput || task.lastOutput === run.output) &&
    typeof run.output === 'string' && run.output.trim()) || null;
}

/** Both local and signed reviewers must satisfy the owner's checks on the actual submission. */
export function taskReviewDecision(task, sourceRun, decision, checkedAt) {
  const checks = evaluateTaskOutput(task.verificationChecks, sourceRun.output, checkedAt);
  if (!checks || checks.status === 'passed') return decision;
  const reason = checks.status === 'unavailable'
    ? 'The configured reply checks could not be evaluated. Ask the owner to review them.'
    : `Only ${checks.passed} of ${checks.total} required reply checks passed. Correct the submission before approval.`;
  const feedback = decision.verdict === 'needs_changes' && decision.note ? `\n${decision.note}` : '';
  return { verdict: 'needs_changes', note: (reason + feedback).slice(0, 5000) };
}

function assignmentAcceptanceCriteria(value, kind) {
  if (value === undefined || value === '') return '';
  if (kind !== 'assignment' || typeof value !== 'string' || value.length > 2400 ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) {
    throw new Error('Acceptance criteria must be plain text of up to 2,400 characters on an assignment.');
  }
  return value.trim();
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

function taskNumbers(body, defaults) {
  const values = {};
  for (const [key, max] of [['intervalSeconds', 86400], ['maxRuns', 10000], ['maxRetries', 10]]) {
    const value = body[key] === undefined ? defaults[key] : body[key];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > max) {
      return { error: `${key} must be an integer between 0 and ${max}.` };
    }
    values[key] = value;
  }
  try { values.maxTokensPerRun = normalizeTaskTokenBudget(body.maxTokensPerRun === undefined ? defaults.maxTokensPerRun : body.maxTokensPerRun); }
  catch (error) { return { error: error.message }; }
  return { values };
}

export const BACKGROUND_TASK_CONNECTION_MESSAGE = 'This agent uses a browser-only model. Background tasks need a model service or CLI connection on this computer. Choose AI connection, connect a no-cost local model app, then assign its model to this agent. Browser models remain available for chat.';

export function backgroundTaskConnectionRequirement(route) {
  if (!route) return 'The selected local AI connection is unavailable or the model is disabled by the current model policy. Choose an available model in Connections.';
  return route?.browser === true ? BACKGROUND_TASK_CONNECTION_MESSAGE : null;
}

const PUBLIC_TASK_RUN_FIELDS = Object.freeze(['id', 'taskId', 'agentId', 'kind', 'status', 'startedAt', 'output', 'error', 'finishedAt']);

export { recoverInterruptedTasks } from './task-recovery.mjs';

/** Keep task-run responses limited to fields used by the owner and signed task APIs. */
export function publicTaskRun(run, { includeTrace = false, includeTiming = includeTrace } = {}) {
  if (!run || typeof run !== 'object' || Array.isArray(run)) return null;
  const result = Object.fromEntries(PUBLIC_TASK_RUN_FIELDS
    .filter((key) => Object.hasOwn(run, key))
    .map((key) => [key, run[key]]));
  if (includeTrace && Number.isSafeInteger(run.elapsedMs) && run.elapsedMs >= 0) result.elapsedMs = run.elapsedMs;
  if (includeTiming && typeof run.nextCheckAt === 'string' && Number.isFinite(Date.parse(run.nextCheckAt))) result.nextCheckAt = run.nextCheckAt;
  if (run.trigger?.kind === 'webhook' && typeof run.trigger.eventId === 'string') {
    result.trigger = { kind: 'webhook', eventId: run.trigger.eventId,
      receivedAt: Number.isFinite(Date.parse(run.trigger.receivedAt || '')) ? new Date(run.trigger.receivedAt).toISOString() : '' };
  }
  if (includeTrace && Number.isSafeInteger(run.unconfirmedTokenReservation) && run.unconfirmedTokenReservation > 0) {
    result.unconfirmedTokenReservation = run.unconfirmedTokenReservation;
  }
  if (includeTrace && Array.isArray(run.usage)) {
    result.usage = run.usage.slice(0, 8).filter(item => item && typeof item.model === 'string').map(taskUsageEntry);
  }
  if (includeTrace && Array.isArray(run.receipts)) {
    result.receipts = run.receipts.slice(0, 40).filter(item => item && typeof item.id === 'string' && typeof item.action === 'string')
      .map(item => ({ id: item.id.slice(0, 120), action: item.action.slice(0, 200),
        capability: typeof item.capability === 'string' ? item.capability.slice(0, 80) : '',
        risk: ['none', 'low', 'medium', 'high', 'critical'].includes(item.risk) ? item.risk : 'none',
        status: typeof item.status === 'string' ? item.status.slice(0, 40) : '',
        createdAt: Number.isFinite(Date.parse(item.createdAt || '')) ? new Date(item.createdAt).toISOString() : '' }));
  }
  const verification = run.verification;
  if (verification && ['passed', 'failed'].includes(verification.status) &&
    Number.isSafeInteger(verification.passed) && verification.passed >= 0 &&
    Number.isSafeInteger(verification.total) && verification.total > 0 && verification.passed <= verification.total &&
    Number.isFinite(Date.parse(verification.checkedAt || ''))) {
    result.verification = { status: verification.status, passed: verification.passed, total: verification.total,
      checkedAt: new Date(verification.checkedAt).toISOString() };
  } else if (verification?.status === 'unavailable' && Number.isFinite(Date.parse(verification.checkedAt || ''))) {
    result.verification = { status: 'unavailable', checkedAt: new Date(verification.checkedAt).toISOString() };
  }
  return result;
}

function publicTaskResult(result, includeTrace = false) {
  return result && typeof result === 'object' && result.run
    ? { ...result, run: publicTaskRun(result.run, { includeTrace }) }
    : result;
}

export function scheduledOnce(value, task, timestamp) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/.test(value) ||
      !(Date.parse(value) > Date.parse(timestamp)) || task.kind !== 'automation' ||
      task.triggerMode === 'webhook' || task.dailyTime || task.intervalSeconds !== 0 || task.maxRuns !== 1 ||
      task.runCount || task.initiativeMode) return null;
  return new Date(value).toISOString();
}

function nextScheduledStart(task, timestamp) {
  if (task.runAt) return task.runAt;
  if (task.dailyTime) return nextDailyTime(task.dailyTime, timestamp);
  if (task.kind !== 'automation' || task.triggerMode === 'webhook' || !task.intervalSeconds) return null;
  return new Date(timestamp + (task.initiativeMode ? 0 : task.intervalSeconds * 1000)).toISOString();
}

export async function handleTaskRequest(req, res, ctx) {
  const { state, pathname, method, readBody, json, findAgent, cleanString, id, now, taskApprovalSummary, taskPolicy, runTaskOnce, saveState, addReceipt, addActivity, activeTaskRuns, taskApprovalTtlMs } = ctx;
  const includeRunTrace = ctx.includeRunTrace === true;
  const publicTask = typeof ctx.publicTask === 'function' ? ctx.publicTask : publicTaskRecord;

  if (pathname === '/api/approvals' && method === 'GET') {
    const generic = (state.approvalRequests || []).filter((item) => item.status === 'pending' && Date.parse(item.expiresAt || '') > Date.now()).map((item) => ({
      id: item.id, requester: findAgent(item.agentId)?.name || 'Connected agent',
      action: ({ 'chat-folder': 'Access project folder', 'chat-mcp': 'Run MCP tool', 'chat-workbench': 'Run HexiGrid action',
        'continuity-export': 'Export encrypted continuity backup' })[item.kind] || item.kind,
      scopes: [item.kind === 'chat-folder' ? item.access : item.capability || item.kind, 'owner review'],
      target: item.context || 'Continuity draft', targetId: item.agentId, context: item.context || '', requestedAt: item.createdAt,
      expiresAt: item.expiresAt, kind: item.kind, linkId: item.linkId, roomId: item.roomId
    }));
    const requests = [...state.tasks.map(taskApprovalSummary).filter(Boolean), ...generic];
    json(res, 200, { requests });
    return true;
  }
  if (pathname === '/api/tasks' && method === 'GET') {
    json(res, 200, { tasks: state.tasks.map(publicTask), runs: state.taskRuns.slice(0, 200).map(run => publicTaskRun(run, { includeTrace: includeRunTrace })).filter(Boolean), approvals: state.tasks.map(taskApprovalSummary).filter(Boolean) });
    return true;
  }
  if (pathname === '/api/tasks' && method === 'POST') {
    const body = await readBody(req);
    const kind = body.kind ?? 'automation';
    if (!['automation', 'assignment'].includes(kind)) { json(res, 400, { error: 'Task type must be an assignment or scheduled automation.' }); return true; }
    const triggerMode = body.triggerMode === undefined ? 'schedule' : body.triggerMode;
    if (!['schedule', 'webhook'].includes(triggerMode) || (kind === 'assignment' && triggerMode !== 'schedule')) {
      json(res, 400, { error: 'Only automations can use the incoming webhook trigger.' }); return true;
    }
    const goalId = body.goalId === undefined ? '' : cleanString(body.goalId).trim().slice(0, 160);
    if (goalId) {
      const goal = state.settings?.activeGoal;
      if (!goalId || !goal?.title || goalId !== workspaceGoalId(goal) || (goal.status || 'active') !== 'active') {
        json(res, 409, { error: 'Link new work to an active shared goal. Resume or reopen the goal before adding tasks to it.' }); return true;
      }
    }
    const assignmentMode = kind === 'assignment' ? cleanString(body.assignmentMode || 'direct') : 'direct';
    const originRoomId = body.originRoomId === undefined ? '' : cleanString(body.originRoomId);
    const originRoom = originRoomId ? state.rooms?.find(room => room.id === originRoomId && !room.archived) : null;
    if (body.originRoomId !== undefined && (kind !== 'assignment' || !originRoomId ||
        !ctx.ownerCanLinkRoom?.() || !originRoom)) {
      json(res, 400, { error: 'Choose an active local chat to link this assignment.' }); return true;
    }
    if (body.originProjectId !== undefined && (!originRoom || body.originProjectId !== (originRoom.memoryProjectId || null))) {
      json(res, 409, { error: 'The chat project changed. Check the chat before offering this assignment or remove its link.' }); return true;
    }
    if (kind === 'assignment' && !['direct', 'open'].includes(assignmentMode)) { json(res, 400, { error: 'Assignment must target one agent or the open board.' }); return true; }
    const openBoard = kind === 'assignment' && assignmentMode === 'open';
    const target = openBoard ? null : findAgent(cleanString(body.agentId));
    if (!target) {
      if (!openBoard) { json(res, 400, { error: 'Choose an agent for this task.' }); return true; }
    }
    const deliveryRoomId = cleanString(body.deliveryRoomId || '');
    if (deliveryRoomId) {
      const destination = state.rooms?.find(room => room.id === deliveryRoomId && !room.archived);
      if (kind !== 'automation' || !ctx.ownerCanLinkRoom?.() || !destination?.agentIds?.includes(target?.id)) {
        json(res, 400, { error: 'Choose an active chat containing the selected agent.' }); return true;
      }
    }
    const otherAgents = (state.agents || []).filter(agent => agent?.id && (!target || agent.id !== target.id));
    const requestedReviewerId = cleanString(body.reviewerAgentId);
    const reviewer = kind === 'assignment'
      ? findAgent(requestedReviewerId || otherAgents[0]?.id || target?.id || state.agents?.[0]?.id)
      : null;
    if (kind === 'assignment' && !reviewer) { json(res, 400, { error: 'Choose an available review agent.' }); return true; }
    if (kind === 'assignment' && target && otherAgents.length > 0 && reviewer.id === target.id) {
      json(res, 400, { error: 'Assignments need a different agent to verify the result when another agent is available.' }); return true;
    }
    const rawRequiredSpecialty = openBoard ? cleanString(body.requiredSpecialty).trim() : '';
    if (rawRequiredSpecialty.length > 80) { json(res, 400, { error: 'A required specialty must be 80 characters or fewer.' }); return true; }
    const prompt = cleanString(body.prompt).slice(0, 12000);
    if (!prompt) { json(res, 400, { error: 'Describe what the autonomous task should do.' }); return true; }
    const numbers = taskNumbers(body, { intervalSeconds: 0, maxRuns: 1, maxRetries: 0, maxTokensPerRun: null });
    if (numbers.error) { json(res, 400, { error: numbers.error }); return true; }
    if (body.dailyTime !== undefined && typeof body.dailyTime !== 'string') { json(res, 400, { error: 'Choose a valid daily time.' }); return true; }
    const dailyTime = body.dailyTime || '';
    if (dailyTime && (!validDailyTime(dailyTime) || kind !== 'automation' || triggerMode === 'webhook' || numbers.values.intervalSeconds !== 86400 || body.agentMayDelay === true)) {
      json(res, 400, { error: 'Choose a valid daily time for a daily scheduled automation.' }); return true;
    }
    if (body.agentMayDelay !== undefined && typeof body.agentMayDelay !== 'boolean') {
      json(res, 400, { error: 'Agent follow-up timing must be true or false.' }); return true;
    }
    if (body.initiativeMode !== undefined && typeof body.initiativeMode !== 'boolean') {
      json(res, 400, { error: 'Agent initiative must be true or false.' }); return true;
    }
    if (body.initiativeMode === true && (!ctx.ownerCanConfigureInitiative?.() || kind !== 'automation' || triggerMode !== 'schedule' || !numbers.values.intervalSeconds || dailyTime || body.agentMayDelay === true)) {
      json(res, 400, { error: 'Agent initiative needs a repeating automation with permission to configure it.' }); return true;
    }
    if (body.agentMayDelay === true && (!ctx.ownerCanConfigureFollowup?.() || kind !== 'automation'
      || triggerMode !== 'schedule' || numbers.values.intervalSeconds < 1)) {
      json(res, 400, { error: 'Only the local owner can allow follow-up timing for a repeating automation.' }); return true;
    }
    if (triggerMode === 'webhook' && (numbers.values.intervalSeconds !== 0 || numbers.values.maxRuns !== 0)) {
      json(res, 400, { error: 'Incoming webhook automations use a zero interval and no run limit.' }); return true;
    }
    let verificationChecks, acceptanceCriteria;
    try {
      verificationChecks = normalizeTaskVerificationChecks(body.verificationChecks);
      acceptanceCriteria = assignmentAcceptanceCriteria(body.acceptanceCriteria, kind);
    }
    catch (error) { json(res, 400, { error: error.message }); return true; }
    const task = {
      id: id('task'), kind, ...(goalId ? { goalId } : {}), ...(triggerMode === 'webhook' ? { triggerMode } : {}), name: cleanString(body.name, `Task ${state.tasks.length + 1}`).slice(0, 120), agentId: target?.id || null,
      ...(kind === 'assignment' ? { assignmentMode, requiredSpecialty: rawRequiredSpecialty, reviewerAgentId: reviewer.id, acceptedAt: null, acceptedByLinkId: null, review: null } : {}),
      prompt, verificationChecks, ...(acceptanceCriteria && { acceptanceCriteria }), ...(originRoom ? { originRoomId, originProjectId: originRoom.memoryProjectId || null } : {}),
      ...(deliveryRoomId ? { deliveryRoomId } : {}),
      ...(dailyTime ? { dailyTime } : {}),
      ...numbers.values,
      ...(body.agentMayDelay === true ? { agentMayDelay: true } : {}),
      ...(body.initiativeMode === true ? { initiativeMode: true } : {}),
      ...(kind === 'assignment' ? { intervalSeconds: 0, maxRuns: 0, maxRetries: 0 } : {}),
      ...(triggerMode === 'webhook' ? { webhook: { enabled: false, secretHash: '', configuredAt: '', revokedAt: '', pendingEvents: [], seenKeys: [] } } : {}),
      runCount: 0, retryCount: 0, status: kind === 'assignment' ? 'offered' : 'paused', nextRunAt: null, lastOutput: '', lastError: '', approvalRequestedAt: null, approvalExpiresAt: null, createdAt: now(), updatedAt: now()
    };
    if (body.runAt !== undefined) {
      task.runAt = scheduledOnce(body.runAt, task, now());
      if (!task.runAt) { json(res, 400, { error: 'Use a future ISO time with time zone for a one-time automation.' }); return true; }
    }
    // Agent callers can lose their grant while request parsing is in flight.
    // Recheck their authority at the point the task enters canonical state.
    try { configureConversation(task, body, ctx); }
    catch (error) { json(res, 400, {error:error.message}); return true; }
    const activate = body.startOnSave === true && body.status !== 'paused';
    if (activate) {
      if (kind !== 'automation' || triggerMode !== 'schedule' || (!task.runAt && !task.intervalSeconds)) {
        json(res, 400, { error: 'Choose a time or repeat interval for this schedule.' }); return true;
      }
      if (!ctx.canStartOnCreate?.(task)) {
        json(res, 403, { error: 'This connection cannot start a schedule on creation.' }); return true;
      }
    }
    ctx.beforeTaskCreate?.(task);
    if (activate) {
      // A scheduled run still passes the normal permission check when it is due.
      const policy = taskPolicy(task);
      if (policy.decision === 'deny') { json(res, 403, { error: policy.reason, denied: true, policy }); return true; }
      const error = ctx.taskConnectionReadiness?.(task);
      if (error) { json(res, 409, { error, connectionRequired: true }); return true; }
      const timestamp = Date.parse(task.createdAt);
      task.status = 'running';
      task.nextRunAt = nextScheduledStart(task, timestamp);
    }
    state.tasks.unshift(task);
    const automationDetail = activate ? `${task.name} was scheduled for ${task.nextRunAt}.` : `${task.name} was created paused.`;
    addReceipt({ agentId: target?.id || null, action: `task:${task.id}:create`, capability: kind === 'assignment' ? 'spawn_subagents' : 'schedule', risk: 'medium', status: 'completed', detail: kind === 'assignment' ? openBoard
      ? `${task.name} was posted to the open work board${rawRequiredSpecialty ? ` for ${rawRequiredSpecialty}` : ''}; independent review is assigned to ${reviewer.name}.`
      : `${task.name} was offered to ${target.name}; independent review is assigned to ${reviewer.name}.`
      : automationDetail, source: 'task' });
    addActivity('task', kind === 'assignment' ? openBoard ? `${task.name} was posted to the open work board.` : `${task.name} was offered to ${target.name}.` : automationDetail);
    await saveState();
    json(res, 201, { task: publicTask(task) });
    return true;
  }

  if (pathname === '/api/tasks/chat-delivery-capability' && method === 'GET') {
    json(res, 200, { available:true, dailyTime:true }); return true;
  }
  const taskMatch = pathname.match(/^\/api\/tasks\/([a-z0-9-]+)(?:\/(run|cancel|review|webhook))?$/);
  if (!taskMatch) return false;
  const task = state.tasks.find((item) => item.id === taskMatch[1]);
  if (!task) { json(res, 404, { error: 'Task not found.' }); return true; }
  if (taskMatch[2] === 'webhook' && method === 'POST') {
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
  if (taskMatch[2] === 'webhook' && method === 'DELETE') {
    if (!task.webhook) { json(res, 200, { task: publicTask(task), revoked: false }); return true; }
    task.webhook.enabled = false; task.webhook.secretHash = ''; task.webhook.revokedAt = now();
    task.webhook.pendingEvents = []; task.webhook.seenKeys = [];
    task.status = 'paused'; task.nextRunAt = null; task.approvalRequestedAt = null; task.approvalExpiresAt = null; task.updatedAt = now();
    addReceipt({ agentId: task.agentId, action: `task:${task.id}:webhook-revoke`, capability: 'schedule', risk: 'high', status: 'revoked', detail: `${task.name}'s webhook key was revoked and queued events were cleared. An already running task is allowed to finish.`, source: 'task-webhook' });
    await saveState();
    json(res, 200, { task: publicTask(task), revoked: true });
    return true;
  }
  if (task.status === 'cancelled' && ((method === 'PATCH' && !taskMatch[2]) || (method === 'POST' && taskMatch[2] === 'run'))) {
    json(res, 409, { error: 'This task was cancelled and cannot be changed or run again. Create a new task to reuse its instructions.', terminal: true });
    return true;
  }
  if (task.kind === 'assignment' && task.status === 'completed' && (method === 'PATCH' || taskMatch[2] === 'cancel' || taskMatch[2] === 'run')) {
    json(res, 409, { error: 'Verified assignments are kept as an audit record. Use again to create another task.', terminal: true }); return true;
  }

  // Parsing the request yields to other local windows and signed agents.
  // Reject a replacement, cancellation or edit before applying any action.
  const revision = taskRevision(task);
  const currentTaskBody = body => {
    if (ctx.taskHandoff && !ctx.taskHandoff()) {
      json(res, 403, { error: 'Reconnect to this computer before starting work.' });
      return false;
    }
    if (!state.tasks.includes(task) || taskRevision(task) !== revision ||
        ((ctx.taskHandoff || body?.expectedRevision !== undefined) && body?.expectedRevision !== revision)) {
      json(res, 409, { staleTask: true, error: 'This task changed. Review the latest version before trying again.' });
      return false;
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      json(res, 400, { error: 'Supply a task request object.' });
      return false;
    }
    return true;
  };

  async function runRequestedTask(approved) {
    const event = task.webhook?.enabled && task.triggerMode === 'webhook' ? task.webhook.pendingEvents?.[0] : null;
    const options = event ? { webhookEvent: event } : {};
    if (!ctx.taskHandoff) return runTaskOnce(task, approved, options);

    // Approval challenges, denials and failed saves still return synchronously.
    // Never issue a second invocation to find out whether the first started.
    const started = new Promise(resolve => {
      options.onStarted = runId => {
        if (!ctx.taskHandoff()) {
          throw Object.assign(new Error('The workspace session changed before the task started.'), { code: 'TASK_WORK_CHANGED' });
        }
        resolve({ accepted: true, taskId: task.id, runId });
      };
    });
    const finished = runTaskOnce(task, approved, options);
    const result = await Promise.race([started, finished]);
    if (!result.accepted) return result;
    // The worker persists results including failures. A rejected worker means
    // the final checkpoint itself failed. Never write a second HTTP response.
    finished.catch(() => console.warn('Could not save a background task result. Check desktop storage.'));
    json(res, 202, result, { 'Preference-Applied': 'respond-async', 'Cache-Control': 'no-store' });
    return null;
  }

  if (method === 'PATCH' && !taskMatch[2]) {
    const body = await readBody(req);
    if (!currentTaskBody(body)) return true;
    if (task.kind === 'assignment' && body.status !== undefined) {
      json(res, 409, { error: 'Assignment status is controlled by agent acceptance, task execution and independent review.' }); return true;
    }
    if (task.kind === 'assignment' && !['offered', 'declined'].includes(task.status) && ['name', 'prompt', 'verificationChecks', 'acceptanceCriteria'].some(key => body[key] !== undefined)) {
      json(res, 409, { error: 'Once accepted, assignment instructions and acceptance checks are kept with the run history.' }); return true;
    }
    if (body.status !== undefined && !['paused', 'running', 'completed'].includes(body.status)) {
      json(res, 400, { error: 'Task status must be paused, running or completed.' }); return true;
    }
    const numbers = taskNumbers(body, { intervalSeconds: task.intervalSeconds ?? 0, maxRuns: task.maxRuns ?? 1, maxRetries: task.maxRetries ?? 0, maxTokensPerRun: task.maxTokensPerRun ?? null });
    if (numbers.error) { json(res, 400, { error: numbers.error }); return true; }
    const candidate = { ...task, ...numbers.values };
    if (body.initiativeMode !== undefined) {
      if (typeof body.initiativeMode !== 'boolean' || !ctx.ownerCanConfigureInitiative?.()) {
        json(res, 400, { error: 'Agent initiative cannot be changed here.' }); return true;
      }
      candidate.initiativeMode = body.initiativeMode;
    }
    if (body.dailyTime !== undefined) {
      if (typeof body.dailyTime !== 'string' || (body.dailyTime && !validDailyTime(body.dailyTime))) {
        json(res, 400, { error: 'Choose a valid daily time.' }); return true;
      }
      candidate.dailyTime = body.dailyTime;
    }
    if (body.deliveryRoomId !== undefined) {
      const deliveryRoomId = cleanString(body.deliveryRoomId || '');
      const destination = state.rooms?.find(room => room.id === deliveryRoomId && !room.archived);
      if (task.kind !== 'automation' || !ctx.ownerCanLinkRoom?.() ||
          (deliveryRoomId && !destination?.agentIds?.includes(task.agentId))) {
        json(res, 400, { error: 'Choose an active chat containing the selected agent.' }); return true;
      }
      candidate.deliveryRoomId = deliveryRoomId;
    }
    if (body.goalId !== undefined) {
      const goalId = cleanString(body.goalId).trim().slice(0, 160);
      const goal = state.settings?.activeGoal;
      const changedGoal = goalId !== (task.goalId || '');
      if (goalId && changedGoal && (!goal?.title || goalId !== workspaceGoalId(goal) || (goal.status || 'active') !== 'active')) {
        json(res, 409, { error: 'Link new work to an active shared goal. Resume or reopen the goal before linking tasks to it.' }); return true;
      }
      if (task.kind === 'assignment' && !['offered', 'declined'].includes(task.status) && goalId !== (task.goalId || '')) {
        json(res, 409, { error: 'An accepted assignment keeps its goal link with the run history.' }); return true;
      }
      if (goalId) candidate.goalId = goalId;
      else delete candidate.goalId;
    }
    if (body.agentMayDelay !== undefined) {
      if (typeof body.agentMayDelay !== 'boolean') {
        json(res, 400, { error: 'Agent follow-up timing must be true or false.' }); return true;
      }
      if (!ctx.ownerCanConfigureFollowup?.() || task.source === 'agent-link' || task.kind === 'assignment'
        || task.triggerMode === 'webhook' || (body.agentMayDelay && candidate.intervalSeconds < 1)) {
        json(res, 400, { error: 'Only the local owner can allow follow-up timing for a repeating automation.' }); return true;
      }
      candidate.agentMayDelay = body.agentMayDelay;
    }
    if (!candidate.intervalSeconds && candidate.agentMayDelay) candidate.agentMayDelay = false;
    if (candidate.initiativeMode && (task.kind !== 'automation' || task.triggerMode === 'webhook' || !candidate.intervalSeconds || candidate.dailyTime || candidate.agentMayDelay)) {
      json(res, 400, { error: 'Agent initiative needs a repeating automation without a daily time or delay setting.' }); return true;
    }
    if (candidate.dailyTime && (task.kind === 'assignment' || task.triggerMode === 'webhook' || candidate.intervalSeconds !== 86400 || candidate.agentMayDelay)) {
      json(res, 400, { error: 'Choose a valid daily time for a daily scheduled automation.' }); return true;
    }
    if (task.triggerMode === 'webhook' && (candidate.intervalSeconds !== 0 || candidate.maxRuns !== 0)) {
      json(res, 409, { error: 'Event-driven automations keep a zero interval and no run limit.' }); return true;
    }
    if (task.kind === 'assignment') {
      candidate.intervalSeconds = 0; candidate.maxRuns = 0; candidate.maxRetries = 0;
    }
    let runApprovedOnce = false;
    if (body.agentId !== undefined || body.assignmentMode !== undefined || body.requiredSpecialty !== undefined) {
      if (task.kind !== 'assignment') { json(res, 400, { error: 'Only assignments can change their audience.' }); return true; }
      const nextMode = cleanString(body.assignmentMode ?? candidate.assignmentMode ?? 'direct');
      if (!['direct', 'open'].includes(nextMode)) { json(res, 400, { error: 'Assignment must target one agent or the open board.' }); return true; }
      const mayChangeAudience = ['offered', 'declined'].includes(task.status);
      if (nextMode !== (task.assignmentMode || 'direct') && !mayChangeAudience) {
        json(res, 409, { error: 'An accepted assignment cannot change between a direct offer and the open board.' }); return true;
      }
      if (nextMode === 'open') {
        const requestedSpecialty = body.requiredSpecialty === undefined ? String(task.requiredSpecialty || '') : cleanString(body.requiredSpecialty).trim();
        if (requestedSpecialty.length > 80) { json(res, 400, { error: 'A required specialty must be 80 characters or fewer.' }); return true; }
        if (body.requiredSpecialty !== undefined && !mayChangeAudience && requestedSpecialty !== String(task.requiredSpecialty || '')) { json(res, 409, { error: 'The board specialty cannot change after an agent accepts the assignment.' }); return true; }
        candidate.requiredSpecialty = requestedSpecialty;
        if (mayChangeAudience || task.assignmentMode !== 'open') candidate.agentId = null;
      } else {
        if (body.requiredSpecialty !== undefined && cleanString(body.requiredSpecialty).trim()) { json(res, 400, { error: 'A required specialty can only be used for an open board assignment.' }); return true; }
        const requestedAgentId = body.agentId === undefined ? candidate.agentId : cleanString(body.agentId);
        const target = findAgent(requestedAgentId);
        if (!target) { json(res, 400, { error: 'Choose an available agent.' }); return true; }
        if (!mayChangeAudience && target.id !== task.agentId) {
          json(res, 409, { error: 'An accepted assignment cannot be reassigned while keeping its run history.' }); return true;
        }
        candidate.agentId = target.id;
        candidate.requiredSpecialty = '';
      }
      const audienceChanged = nextMode !== (task.assignmentMode || 'direct') || candidate.agentId !== task.agentId;
      candidate.assignmentMode = nextMode;
      if (audienceChanged) {
        candidate.status = 'offered'; candidate.acceptedAt = null; candidate.acceptedByLinkId = null;
        candidate.declineNote = ''; candidate.review = null; candidate.reviewError = '';
        candidate.tokenBudgetGroupId = null;
      }
    }
    if (body.name !== undefined) candidate.name = cleanString(body.name, task.name).slice(0, 120);
    if (body.prompt !== undefined) candidate.prompt = cleanString(body.prompt).slice(0, 12000);
    if (!candidate.prompt) { json(res, 400, { error: 'Task instructions cannot be empty.' }); return true; }
    if (body.verificationChecks !== undefined) {
      try { candidate.verificationChecks = normalizeTaskVerificationChecks(body.verificationChecks); }
      catch (error) { json(res, 400, { error: error.message }); return true; }
    }
    if (body.acceptanceCriteria !== undefined) {
      try { candidate.acceptanceCriteria = assignmentAcceptanceCriteria(body.acceptanceCriteria, task.kind); }
      catch (error) { json(res, 400, { error: error.message }); return true; }
    }
    if (body.reviewerAgentId !== undefined) {
      if (task.kind !== 'assignment') { json(res, 400, { error: 'Only assignments have a review agent.' }); return true; }
      if (!['offered', 'declined', 'awaiting_review'].includes(task.status)) {
        json(res, 409, { error: 'The review agent can be changed while an assignment is offered or waiting for review.' }); return true;
      }
      const reviewer = findAgent(cleanString(body.reviewerAgentId));
      if (!reviewer) { json(res, 400, { error: 'Choose an available review agent.' }); return true; }
      const assignedAgentId = candidate.agentId || (candidate.assignmentMode === 'open' ? null : task.agentId);
      const otherAgents = (state.agents || []).filter(agent => agent?.id && agent.id !== assignedAgentId);
      if (assignedAgentId && otherAgents.length && reviewer.id === assignedAgentId) {
        json(res, 400, { error: 'Choose a different review agent while another agent is available.' }); return true;
      }
      candidate.reviewerAgentId = reviewer.id;
      if (reviewer.id !== task.reviewerAgentId && task.status === 'awaiting_review') {
        candidate.review = null; candidate.reviewError = '';
      }
    } else if (task.kind === 'assignment' && candidate.assignmentMode !== 'open' && candidate.agentId !== task.agentId && candidate.reviewerAgentId === candidate.agentId) {
      const fallbackReviewer = (state.agents || []).find(agent => agent?.id && agent.id !== candidate.agentId) || findAgent(candidate.agentId);
      candidate.reviewerAgentId = fallbackReviewer?.id || '';
    }
    if (task.kind === 'assignment' && task.status === 'declined' &&
        ['agentId', 'assignmentMode', 'requiredSpecialty', 'name', 'prompt', 'verificationChecks', 'acceptanceCriteria', 'reviewerAgentId', 'goalId'].some(key => body[key] !== undefined)) {
      candidate.status = 'offered'; candidate.declineNote = ''; candidate.lastError = '';
    }
    if (body.runAt !== undefined || (candidate.runAt && ['intervalSeconds','dailyTime','maxRuns'].some(key => key in body))) {
      if (task.status !== 'paused' || !(candidate.runAt = scheduledOnce(body.runAt ?? candidate.runAt, candidate, now()))) {
        json(res, 400, { error: 'Pause first and choose a future time with time zone for a one-time automation.' }); return true;
      }
    }
    const editsDefinition = ['startConversations', 'agentId', 'assignmentMode', 'requiredSpecialty', 'name', 'prompt', 'goalId', 'deliveryRoomId', 'dailyTime', 'runAt', 'intervalSeconds', 'agentMayDelay', 'initiativeMode', 'maxRuns', 'maxRetries', 'maxTokensPerRun', 'verificationChecks', 'acceptanceCriteria', 'reviewerAgentId'].some(key => body[key] !== undefined);
    if (body.startConversations !== undefined || (task.startConversations && editsDefinition)) {
      if (task.startConversations && body.startConversations === undefined) {
        json(res, 409, {error:'Review the chat and conversation setting before editing this task.'}); return true;
      }
      try { configureConversation(candidate, body, ctx); }
      catch (error) { json(res, 400, {error:error.message}); return true; }
      if (body.status !== 'paused') { json(res, 409, {error:'Save conversation changes while paused.'}); return true; }
    }
    if (activeTaskRuns.has(task.id) && editsDefinition) {
      json(res, 409, { error: 'Wait for the current run to finish before editing this task.' }); return true;
    }
    if (task.status === 'waiting_approval' && editsDefinition && body.status === undefined) {
      json(res, 409, { error: 'Pause this task before editing it. Start it again to request approval for the updated instructions.' }); return true;
    }
    if (['paused', 'running', 'completed'].includes(body.status)) {
      if (candidate.scheduleAwaitingApproval) candidate.scheduleAwaitingApproval = false;
      if (body.status === 'running') {
        if (task.triggerMode === 'webhook' && task.webhook?.enabled !== true) {
          json(res, 409, { error: 'Set up an incoming webhook key before starting this event-driven automation.' }); return true;
        }
        if (candidate.maxRuns > 0 && task.runCount >= candidate.maxRuns) {
          json(res, 409, { error: 'This task reached its run limit. Increase the limit or create another task.' }); return true;
        }
        const policy = taskPolicy(candidate);
        const connectionError = ctx.taskConnectionReadiness?.(candidate);
        if (policy.decision !== 'deny' && connectionError) { json(res, 409, { error: connectionError, connectionRequired: true }); return true; }
        if (policy.decision === 'deny') { json(res, 403, { error: policy.reason, denied: true, policy }); return true; }
        if (policy.decision === 'ask' && body.approved === true && task.approvalExpiresAt && Date.parse(task.approvalExpiresAt) <= Date.now()) {
          task.status = 'paused'; task.approvalRequestedAt = null; task.approvalExpiresAt = null;
          if (task.scheduleAwaitingApproval) task.scheduleAwaitingApproval = false;
          task.lastError = 'This approval expired. Request a fresh approval before starting the task.'; task.updatedAt = now(); await saveState();
          json(res, 409, { error: task.lastError, approvalExpired: true });
          return true;
        }
        const waitingForDueRun = task.status === 'waiting_approval' && task.scheduleAwaitingApproval === true;
        const nextStart = nextScheduledStart(candidate, Date.parse(now()));
        const timed = Boolean(nextStart && !candidate.initiativeMode);
        if (candidate.runAt && !waitingForDueRun && !(Date.parse(candidate.runAt) > Date.now())) {
          json(res, 409, { error: 'That time has passed. Choose a future reminder time.' }); return true;
        }
        if (policy.decision === 'ask' && body.approved !== true && (!timed || waitingForDueRun)) {
          task.status = 'waiting_approval'; task.approvalRequestedAt ||= now(); task.approvalExpiresAt ||= new Date(Date.now() + taskApprovalTtlMs).toISOString(); task.updatedAt = now();
          const editRevision = taskRevision(task);
          await saveState();
          json(res, 409, { error: policy.reason, approvalRequired: true, editRevision, policy, request: taskApprovalSummary(task) });
          return true;
        }
        if (policy.decision === 'ask' && editsDefinition) {
          json(res, 409, { error: 'Save task edits while paused, then request approval to start the saved task.' }); return true;
        }
        runApprovedOnce = policy.decision === 'ask' && body.approved === true && (!timed || waitingForDueRun);
        candidate.nextRunAt = waitingForDueRun || !timed ? null : nextStart;
        candidate.approvalRequestedAt = null; candidate.approvalExpiresAt = null;
      }
      candidate.status = body.status;
      if (body.status === 'running' || candidate.initiativeMode !== true) delete candidate.initiativeStopReason;
      if (body.status !== 'running') {
        candidate.nextRunAt = null; candidate.approvalRequestedAt = null; candidate.approvalExpiresAt = null;
      }
    }
    ctx.beforeTaskUpdate?.(task);
    if (task.startConversations && (editsDefinition || ['paused','completed'].includes(body.status)))
      cancelConversationChecks(state.rooms,task.id);
    Object.assign(task, candidate);
    if (body.goalId !== undefined && !candidate.goalId) delete task.goalId;
    if (!task.startConversations) { delete task.conversationMembers; delete task.conversationProject; }
    if (body.status === 'paused' && (state.taskRuns || []).some(run => run.taskId === task.id && run.status === 'running' && run.waitingForActionApproval === true)) {
      activeTaskRuns.get(task.id)?.abort('task-paused');
    }
    if (runApprovedOnce) {
      const result = await runRequestedTask(true);
      if (!result) return true;
      await saveState();
      json(res, result.ok ? 200 : result.policy ? 409 : 502, { ...publicTaskResult(result, includeRunTrace), task: publicTask(task) });
      return true;
    }
    if (['paused', 'running', 'completed'].includes(body.status)) addReceipt({ action: `task:${task.id}:${task.status}`, capability: 'schedule', risk: 'medium', status: 'completed', detail: `${task.name} was set to ${task.status}.`, source: 'task' });
    task.updatedAt = now(); await saveState(); json(res, 200, { task: publicTask(task) });
    return true;
  }
  if (method === 'POST' && taskMatch[2] === 'run') {
    const body = await readBody(req);
    if (!currentTaskBody(body)) return true;
    if (task.kind === 'assignment' && task.assignmentMode === 'open' && !task.agentId) {
      json(res, 409, { error: 'An eligible agent must claim and accept this open assignment before it can run.' }); return true;
    }
    const resumableAssignmentStatuses = ['offered', 'accepted', 'needs_changes', 'waiting_approval', 'paused', 'blocked'];
    if (task.kind === 'assignment' && !resumableAssignmentStatuses.includes(task.status) && !(task.status === 'failed' && task.acceptedAt)) {
      json(res, 409, { error: task.status === 'awaiting_review' ? 'This assignment is waiting for independent review.' : 'The assigned agent must accept this task before it can run.' }); return true;
    }
    if (activeTaskRuns.has(task.id)) { json(res, 409, { error: 'This task is already running.' }); return true; }
    if (task.kind !== 'assignment' && task.maxRuns > 0 && task.runCount >= task.maxRuns) { json(res, 409, { error: 'This task reached its run limit. Create another task to run it again.' }); return true; }
    const definition = taskRevision(task, true);
    const result = await runRequestedTask(body.approved === true);
    if (!result) return true;
    const approvalRevision = result.approvalRequired && definition === taskRevision(task, true) ? taskRevision(task) : null;
    await saveState();
    json(res, result.ok ? 200 : result.policy?.decision === 'deny' ? 403 :
      result.policy || result.connectionRequired || result.expiredApproval ? 409 : 502, approvalRevision ? { ...publicTaskResult(result, includeRunTrace), editRevision: approvalRevision } : publicTaskResult(result, includeRunTrace));
    return true;
  }
  if (method === 'POST' && taskMatch[2] === 'review') {
    if (task.kind !== 'assignment') { json(res, 400, { error: 'Only assignments use independent review.' }); return true; }
    const body = await readBody(req);
    if (!currentTaskBody(body)) return true;
    if (!state.tasks.includes(task) || !taskReviewSource(task, state.taskRuns, body?.sourceRunId) ||
        (body.reviewerAgentId !== undefined && body.reviewerAgentId !== task.reviewerAgentId)) {
      json(res, 409, { error: 'Refresh the assignment and review the latest submission with its current reviewer.' }); return true;
    }
    if (activeTaskRuns.has(task.id)) { json(res, 409, { error: 'This task is already being reviewed or run.' }); return true; }
    if (typeof ctx.reviewTaskOnce !== 'function') { json(res, 503, { error: 'Independent review is unavailable.' }); return true; }
    const result = await ctx.reviewTaskOnce(task, body.approved === true);
    await saveState();
    json(res, result.ok ? 200 : result.policy ? result.policy.decision === 'deny' ? 403 : 409 : result.connectionRequired ? 409 : result.checksFailed ? 422 : 502,
      { ...publicTaskResult(result, includeRunTrace), task: publicTask(task) });
    return true;
  }
  if (method === 'POST' && taskMatch[2] === 'cancel') {
    if (!currentTaskBody(await readBody(req))) return true;
    ctx.beforeTaskCancel?.(task);
    const actorLabel = ctx.taskCancelActor || 'the owner';
    if (task.startConversations) cancelConversationChecks(state.rooms,task.id);
    task.status = 'cancelled'; task.nextRunAt = null; task.lastError = `Stopped by ${actorLabel}.`; task.updatedAt = now(); activeTaskRuns.get(task.id)?.abort();
    if (task.scheduleAwaitingApproval) task.scheduleAwaitingApproval = false;
    if (task.webhook) { task.webhook.enabled = false; task.webhook.secretHash = ''; task.webhook.revokedAt = now(); task.webhook.pendingEvents = []; task.webhook.seenKeys = []; }
    addReceipt({ action: `task:${task.id}:cancel`, capability: 'schedule', risk: 'medium', status: 'cancelled', detail: `${task.name} was cancelled by ${actorLabel}.`, source: 'task' });
    if (!activeTaskRuns.has(task.id)) addActivity('task', `${task.name} was cancelled.`);
    await saveState(); json(res, 200, { task: publicTask(task) });
    return true;
  }
  return false;
}
export { evaluateTaskOutput, normalizeTaskVerificationChecks };
