import { validDailyTime, nextDailyTime } from './task-daily-schedule.mjs';
import { createHash } from 'node:crypto';
import { stableContinuityJson } from './continuity-security.mjs';
import { taskUsageEntry } from './task-token-budget.mjs';

const digest = value => createHash('sha256').update(stableContinuityJson(value)).digest('hex');
const stepKeyPattern = /^[a-f0-9]{64}$/;
const stepStatuses = new Set(['completed', 'accepted', 'uncertain']);
const retryStatuses = new Set(['failed', 'interrupted', 'cancelled']);

// Keep the 0.1.9 field order for matching old receipts. The old digest
// did not bind a reviewer or a decision and cannot authorize a revision.
function legacyWorkFields(task, agent, run) {
  return [task.id, task.kind, task.name, task.prompt, task.verificationChecks,
    task.acceptanceCriteria, task.goalId, task.originRoomId, task.originProjectId, task.deliveryRoomId, task.sourceLinkId,
    task.acceptedByLinkId, agent.id, agent.continuityLineage?.id, agent.projectReadFolder,
    run.tokenBudgetGroupId, run.trigger?.eventId, run.trigger?.payloadHash];
}

// Pin the brief, its owner and the actual review decision before the first
// save. A provider or model change alone must not invalidate this attempt.
export function taskWorkKey(task, agent, run) {
  return digest([...legacyWorkFields(task, agent, run), task.source, task.agentId, task.acceptedAt,
    task.assignmentMode, task.requiredSpecialty, task.reviewerAgentId,
    task.kind === 'assignment' ? task.lastRunId : null, task.review,
    task.startConversations, task.conversationProject, task.conversationMembers,
    task.triggerMode, task.initiativeMode, task.tokenBudgetGroupId]);
}

function checkpointSteps(run) {
  const steps = Array.isArray(run.actionSteps) ? run.actionSteps.filter(step =>
    stepKeyPattern.test(step?.key) && stepStatuses.has(step.status)) : [];
  if (run.actionPending && stepKeyPattern.test(run.pendingKey)) {
    steps.push({ key: run.pendingKey, kind: run.pendingKind, status: 'uncertain', runId: run.id });
  }
  return steps;
}

function archiveStep(run, key, { status, runId, receiptId, fileHash }) {
  (run.earlierActions ||= {})[key] = { status, runId, receiptId, fileHash };
}

// Keep a short ordered trace for the prompt. Its display limit must never
// expire an exact replay guard, even over many interrupted attempts.
function rememberStep(run, step) {
  const recent = run.actionSteps ||= [];
  recent.push(step);
  if (recent.length > 32) {
    const earlier = recent.shift();
    archiveStep(run, earlier.key, earlier);
  }
}

// An old installation may still have the first receipt on a preceding run
// even when that action has rolled off the newest run's 32-step trace.
function restoreLegacySteps(run, previous, history) {
  const start = history?.indexOf(previous) ?? -1;
  if (start < 0) return;
  const recent = new Set(run.actionSteps?.map(step => step.key));
  for (let i = start + 1; i < history.length; i++) {
    const prior = history[i];
    if (prior.taskId !== previous.taskId) continue;
    if (prior.kind === 'review' || prior.agentId !== previous.agentId ||
        prior.workKey !== previous.workKey || !retryStatuses.has(prior.status)) break;
    for (const step of checkpointSteps(prior).reverse()) {
      if (!recent.has(step.key) && !run.earlierActions?.[step.key]) archiveStep(run, step.key, step);
    }
  }
}

// Resume just this attempt sequence. New scheduled occurrences, changed briefs,
// different projects and other agents never inherit an action checkpoint.
export function prepareTaskRecovery(task, agent, run, previous, history) {
  run.workKey = taskWorkKey(task, agent, run);
  if (!previous) return '';
  delete run.actionSteps;
  delete run.earlierActions;
  // Emergency Stop cancels the run while leaving its task paused. Keep the
  // replay guard if the owner starts that same attempt again.
  if (['cancelled', 'completed', 'declined', 'awaiting_review'].includes(task.status) ||
      (task.agentId && task.agentId !== agent.id) || (run.agentId && run.agentId !== agent.id) ||
      (run.taskId && run.taskId !== task.id) || previous.taskId !== task.id || previous.agentId !== agent.id ||
      (task.tokenBudgetGroupId && task.tokenBudgetGroupId !== run.tokenBudgetGroupId) ||
      !retryStatuses.has(previous.status)) return '';
  const legacy = previous.workKey !== run.workKey;
  if (legacy && previous.workKey !== digest(legacyWorkFields(task, agent, run))) return '';
  for (const [key, step] of Object.entries(previous.earlierActions || {})) {
    if (stepKeyPattern.test(key) && stepStatuses.has(step?.status)) archiveStep(run, key, step);
  }
  for (const step of checkpointSteps(previous)) rememberStep(run, step);
  if (legacy) restoreLegacySteps(run, previous, history);
  const steps = [...Object.values(run.earlierActions || {}), ...(run.actionSteps || [])];
  if (!steps.length) return '';
  const completed = steps.filter(step => step.status === 'completed').length;
  const accepted = steps.filter(step => step.status === 'accepted').length;
  const uncertain = steps.length - completed - accepted;
  const recent = steps.slice(-6).map(step =>
    (['write','replace','hexigrid','mcp'].includes(step.kind) ? step.kind : 'action') + ' ' + step.status);
  return '\nSaved task progress — ' + completed + ' completed actions, ' + accepted +
    ' accepted background requests, ' + uncertain + ' unconfirmed actions. Recent steps in order: ' + recent.join(', ') +
    (legacy && task.kind === 'assignment' ? '. These earlier records do not establish the current review decision' : '') +
    '. Inspect current results and continue from the first missing step. Never resubmit a recorded action.';
}

export function taskStepKey(action, folder, target) {
  // Only HexiGrid's own read classification is authoritative. External tools
  // can have effects even when their description says they are read-only.
  if (action.action === 'hexigrid' && target.capability === 'read_local') return '';
  if (action.action === 'mcp') return digest([action.action, target.server.id, target.server.serverIdentity,
    target.tool.digest, action.tool, action.input]);
  if (action.action === 'hexigrid') return digest([action.action, action.tool, action.input]);
  return ['write','replace'].includes(action.action) ? digest({ ...action, folder }) : '';
}

export function recoveredTaskAction(run, key) {
  if (!key) return;
  const step = run?.actionSteps?.findLast(step => step.runId !== run.id && step.key === key) || run?.earlierActions?.[key];
  if (step && step.runId !== run.id) return step;
}

export function finishTaskAction(run, status, receiptId, fileHash) {
  if (run.pendingKey) {
    const step = { key: run.pendingKey, status, receiptId, runId: run.id };
    if (run.pendingKind) step.kind = run.pendingKind;
    if (['write','replace'].includes(step.kind) && stepKeyPattern.test(fileHash)) step.fileHash = fileHash;
    rememberStep(run, step);
    delete run.pendingKind;
    delete run.pendingKey;
  }
  delete run.actionPending;
}

export async function beginTaskAction(state, runId, saveState, assertGrant, key, kind) {
  const run = state.taskRuns.find(item => item.id === runId && item.status === 'running');
  if (!run || run.actionPending) throw new Error('The task cannot start another action. Check its activity.');
  assertGrant();
  if (recoveredTaskAction(run, key)) throw new Error('This action was already recorded. Check its outcome before continuing.');
  if (key) {
    run.pendingKey = key;
    if (['write','replace','mcp','hexigrid'].includes(kind)) run.pendingKind = kind;
  }
  run.actionPending = true;
  try {
    await saveState();
    assertGrant();
    if (run.status !== 'running' || !state.taskRuns.includes(run)) throw new Error('The task run is no longer active.');
    return run;
  } catch (error) {
    delete run.actionPending;
    delete run.pendingKey;
    delete run.pendingKind;
    throw error;
  }
}

function actionNotice(state, run) {
  if (!run) return '';
  const steps = [...Object.values(run.earlierActions || {}), ...(run.actionSteps || [])];
  if (run.actionPending || steps.some(step => step.status === 'uncertain')) return 'HexiGrid could not confirm whether an action finished. Check activity and the destination before resuming.';
  if (steps.some(step => step.status === 'accepted')) return 'A background request was accepted. Check its progress before resuming.';
  if (run.partialModelTurn === true) return partialModelNotice;
  if (!run.id) return '';
  const recorded = steps.length || (state.receipts || []).some(item => {
    if (item.taskRunId !== run.id || !['completed','accepted'].includes(item.status)) return false;
    if (item.capability !== 'read_local') return true;
    return !['workspace:read','workspace:list'].includes(item.action) && !item.action?.startsWith('workbench:');
  });
  return recorded ? recordedActionNotice : '';
}

const recordedActionNotice = 'An action completed before the run stopped. Check activity before resuming to avoid repeating it.';
const partialModelNotice = 'The model may have done partial work. Check activity before resuming to avoid repeating it.';

export function settleTaskFailure({ state, task, run, controller, error, scheduleEnabled, startSaved, webhookEvent, timestamp = Date.now() }) {
  const emergencyStopped = controller.signal.reason === 'emergency-stop';
  const pausedByOwner = controller.signal.reason === 'task-paused';
  const cancelled = !emergencyStopped && !pausedByOwner && (controller.signal.aborted || task.status === 'cancelled');
  // An obsolete attempt cannot overwrite a newer decision, consume its
  // event, or schedule a retry under a different owner's instructions.
  if (error.code === 'TASK_WORK_CHANGED' ||
      (run.status === 'running' && ['completed', 'cancelled', 'declined', 'awaiting_review', 'needs_changes',
        'blocked', 'waiting_approval'].includes(task.status))) {
    const preservedDecision = task.status !== 'running';
    if (!preservedDecision) {
      task.status = 'paused';
      task.nextRunAt = null;
      task.lastError = error.message;
    }
    return { emergencyStopped, cancelled, retryScheduled: false, failure: error.message, preservedDecision };
  }
  const retryLimit = Math.min(10, Math.max(0, Number(task.maxRetries) || 0));
  const retryCount = Math.max(0, Number(webhookEvent?.retryCount ?? task.retryCount) || 0);
  // A CLI or stream can report partial work before any host receipt exists.
  const recordedAction = actionNotice(state, run) || (error.noModelFallback === true ? partialModelNotice : '');
  const paused = pausedByOwner || task.status === 'paused' || !startSaved || recordedAction;
  if (task.initiativeMode && recordedAction && !cancelled && !emergencyStopped && !pausedByOwner) task.initiativeStopReason = 'action-recorded';
  const assignmentNotAccepted = task.kind === 'assignment' && !task.acceptedAt;
  const failure = startSaved ? error.message : 'The task start could not be saved. No provider was called.';
  const webhookRetryEligible = Boolean(webhookEvent && task.triggerMode === 'webhook' && task.webhook?.enabled === true);
  const retryScheduled = (scheduleEnabled || webhookRetryEligible) && !paused && !emergencyStopped && !cancelled && retryCount < retryLimit;
  const quotaWait = Number.isFinite(error.retryAfterMs) ? Math.ceil(error.retryAfterMs / 1000) : 0;
  const retryDelay = Math.max(quotaWait, Math.min(300, 5 * (2 ** retryCount)));
  task.retryCount = retryScheduled ? retryCount + 1 : retryCount;
  if (retryScheduled && webhookEvent) {
    webhookEvent.retryCount = retryCount + 1;
    task.webhook.pendingEvents ||= [];
    if (!task.webhook.pendingEvents.some(item => item?.id === webhookEvent.id)) task.webhook.pendingEvents.unshift(webhookEvent);
  } else if (webhookEvent) {
    task.tokenBudgetGroupId = null;
    if (startSaved) removeProcessedEvent(task, webhookEvent.id);
  }
  task.status = emergencyStopped ? 'paused' : cancelled ? 'cancelled' : paused ? 'paused' : assignmentNotAccepted ? 'offered'
    : retryScheduled ? 'running' : webhookRetryEligible ? 'running' : webhookEvent ? 'paused' : 'failed';
  task.nextRunAt = retryScheduled ? new Date(timestamp + retryDelay * 1000).toISOString() : null;
  task.lastError = emergencyStopped ? 'Emergency stop engaged by the owner.'
    : pausedByOwner ? 'Paused by the owner while waiting for action approval.'
    : cancelled ? 'Stopped by the owner.'
    : recordedAction ? `${recordedAction} ${failure}`
    : retryScheduled ? `${failure} Retrying attempt ${task.retryCount} of ${retryLimit} in ${retryDelay} seconds.` : failure;
  return { emergencyStopped, cancelled, retryScheduled, failure };
}

export function removeProcessedEvent(task, eventId) {
  const events = task.webhook?.pendingEvents;
  if (!eventId || !Array.isArray(events)) return;
  const index = events.findIndex(event => event?.id === eventId);
  if (index >= 0) events.splice(index, 1);
}

function changedSinceDispatch(task, run, agents) {
  if (!run) return false;
  if (task.agentId && run.agentId && task.agentId !== run.agentId) return true;
  if (!run.workKey || !Array.isArray(agents)) return false;
  const agent = agents.find(item => item.id === run.agentId);
  if (!agent || (task.tokenBudgetGroupId && task.tokenBudgetGroupId !== run.tokenBudgetGroupId)) return true;
  if (taskWorkKey(task, agent, run) === run.workKey) return false;
  // A pre-upgrade assignment has no decision binding. Require explicit
  // resume, even when the previous run stopped before its first action.
  return task.kind === 'assignment' || digest(legacyWorkFields(task, agent, run)) !== run.workKey;
}

/** Recover saved run intent without turning Run now into an enabled schedule. */
export function recoverInterruptedTasks(state, timestamp) {
  const interrupted = new Map();
  const restoredRuns = new Map();
  let changed = false;
  for (const record of state.approvalRequests || []) {
    if (!record.taskRunId || record.status !== 'pending') continue;
    record.status = record.taskId && !record.roomId ? 'cancelled' : 'interrupted';
    const card = state.rooms?.find(room => room.id === (record.roomId || record.deliveryRoomId))?.messages?.find(message => message.chatApproval?.id === record.id)?.chatApproval;
    if (card) card.status = record.status;
    changed = true;
  }
  for (const run of state.taskRuns || []) {
    if (run.status !== 'running') continue;
    if (!interrupted.has(run.taskId)) interrupted.set(run.taskId, run);
    run.status = 'interrupted';
    run.error = 'HexiGrid stopped before this run finished.';
    run.finishedAt = timestamp;
    if (run.id) restoredRuns.set(run.id, { run, usage: [], receipts: [] });
    changed = true;
  }
  // Normal completion copies the saved trace onto the run. A crash can
  // precede that step. Restore only recorded events, never the private detail.
  if (restoredRuns.size) {
    for (const item of state.usage || []) {
      const trace = restoredRuns.get(item?.taskRunId);
      if (!trace || (item.agentId && item.agentId !== trace.run.agentId)) continue;
      // Older runs have no explicit replay guard. Only provider-reported
      // output for this exact failed turn is evidence, never a reservation.
      if (item.agentId && item.agentId === trace.run.agentId && item.attemptStatus === 'failed' &&
          item.estimated === false && !item.unconfirmed && Number.isSafeInteger(item.outputTokens) &&
          item.outputTokens > 0) trace.run.partialModelTurn = true;
      trace.usage.push(taskUsageEntry(item));
    }
    for (const item of state.receipts || []) {
      const trace = restoredRuns.get(item?.taskRunId);
      if (!trace || (item.agentId && item.agentId !== trace.run.agentId)) continue;
      const { id, action, capability, risk, status, createdAt } = item;
      trace.receipts.push({ id, action, capability, risk, status, createdAt });
    }
    for (const { run, usage, receipts } of restoredRuns.values()) {
      if (usage.length) run.usage = usage;
      if (receipts.length) run.receipts = receipts;
    }
  }
  for (const task of state.tasks || []) {
    const run = interrupted.get(task.id);
    if (run?.kind === 'review' && task.review?.runId === run.id && task.review.verdict === 'running') {
      task.review.verdict = 'inconclusive';
      task.review.checkedAt = timestamp;
      task.reviewError = 'Review interrupted. Review the saved submission again without repeating the assignment.';
      task.updatedAt = timestamp;
      changed = true;
    }
    if (task.status !== 'running') continue;
    const notice = actionNotice(state, run);
    if (changedSinceDispatch(task, run, state.agents)) {
      task.status = 'paused';
      task.nextRunAt = null;
      task.lastError = notice || 'The task or agent changed before recovery. Review the current work and activity before resuming.';
      task.updatedAt = timestamp;
      changed = true;
      continue;
    }
    if (notice) {
      if (run.trigger?.kind === 'webhook') removeProcessedEvent(task, run.trigger.eventId);
      task.status = 'paused';
      if (task.initiativeMode) task.initiativeStopReason = 'action-recorded';
      task.lastError = notice;
      task.nextRunAt = null;
      task.updatedAt = timestamp;
      changed = true;
      continue;
    }
    if (run && task.initiativeMode && run.scheduleEnabled && !run.waitingForActionApproval) {
      task.nextRunAt = new Date(Date.parse(timestamp) + Math.max(60, Number(task.intervalSeconds) || 60) * 1000).toISOString();
      task.lastError = 'Interrupted. The next step will check progress before continuing.';
      task.updatedAt = timestamp;
      changed = true;
      continue;
    }
    const interruptedWebhookEvent = run?.trigger?.kind === 'webhook' && task.triggerMode === 'webhook' && task.webhook?.enabled === true
      ? (Array.isArray(task.webhook.pendingEvents) ? task.webhook.pendingEvents.find(event => event?.id === run.trigger.eventId) : null)
      : null;
    if (interruptedWebhookEvent && run.waitingForActionApproval !== true) {
      const retryLimit = Math.min(10, Math.max(0, Number(task.maxRetries) || 0));
      const retryCount = Math.max(0, Number(interruptedWebhookEvent.retryCount) || 0);
      task.retryCount = retryCount;
      if (retryCount < retryLimit) {
        const retryDelay = Math.min(300, 5 * (2 ** retryCount));
        const recoveryTime = Number.isFinite(Date.parse(timestamp)) ? Date.parse(timestamp) : Date.now();
        interruptedWebhookEvent.retryCount = retryCount + 1;
        task.retryCount = interruptedWebhookEvent.retryCount;
        task.nextRunAt = new Date(recoveryTime + retryDelay * 1000).toISOString();
        task.lastError = `The previous webhook run was interrupted. Retrying attempt ${task.retryCount} of ${retryLimit} in ${retryDelay} seconds.`;
      } else {
        task.webhook.pendingEvents = task.webhook.pendingEvents.filter(event => event?.id !== interruptedWebhookEvent.id);
        task.nextRunAt = task.webhook.pendingEvents.length ? timestamp : null;
        task.lastError = 'The previous webhook run was interrupted after its retry limit. That event was stopped; new events can still arrive.';
      }
      changed = true;
      continue;
    }
    if (run && (run.scheduleEnabled !== true || run.waitingForActionApproval === true)) {
      task.status = 'paused';
      task.nextRunAt = null;
      task.lastError = run.waitingForActionApproval === true
        ? 'The previous run was interrupted while waiting for action approval. Review and run it again when ready.'
        : 'The previous manual run was interrupted. Run it again when ready.';
      for (const approval of state.approvalRequests || []) {
        if (approval.taskId === task.id && approval.status === 'pending') approval.status = 'cancelled';
      }
      changed = true;
    } else {
      const recoveryTime = Number.isFinite(Date.parse(timestamp)) ? Date.parse(timestamp) : Date.now();
      if (run && validDailyTime(task.dailyTime)) { task.nextRunAt = nextDailyTime(task.dailyTime, recoveryTime); changed = true; }
      if (!Number.isFinite(Date.parse(task.nextRunAt))) { task.nextRunAt = task.runAt || (validDailyTime(task.dailyTime) ? nextDailyTime(task.dailyTime, recoveryTime) : timestamp); changed = true; }
      if (run) { task.lastError = 'The previous run was interrupted. The enabled schedule will continue.'; changed = true; }
    }
  }
  return changed;
}
