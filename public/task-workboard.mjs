// The server and the encrypted device workspace use the same workboard rules.
import { evaluateTaskOutput, normalizeTaskVerificationChecks } from './task-output-checks.mjs';

export function validDailyTime(value) {
  return typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
}

// Host-local calendar time follows the host's time zone and daylight saving.
// On a skipped DST time, Date advances to the first corresponding valid time.
export function nextDailyTime(value, after = Date.now()) {
  if (!validDailyTime(value) || !Number.isFinite(after)) throw new Error('Choose a valid daily time.');
  const [hours, minutes] = value.split(':').map(Number);
  const date = new Date(after);
  date.setHours(hours, minutes, 0, 0);
  if (date.getTime() <= after) {
    date.setDate(date.getDate() + 1);
    date.setHours(hours, minutes, 0, 0);
  }
  return date.toISOString();
}

export const MAX_TASK_TOKEN_BUDGET = 1_000_000;
export function normalizeTaskTokenBudget(value) {
  if (value === undefined || value === null) return null;
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_TASK_TOKEN_BUDGET) {
    throw new Error(`Per-run token ceiling must be empty or an integer from 1 to ${MAX_TASK_TOKEN_BUDGET}.`);
  }
  return value;
}

// Normal completion and restart recovery expose the same count-only trace.
export function taskUsageEntry(item) {
  const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  return {
    model: typeof item.model === 'string' ? item.model.slice(0, 320) : '',
    inputTokens: count(item.inputTokens), outputTokens: count(item.outputTokens),
    estimated: typeof item.estimated === 'boolean' ? item.estimated : null,
    ...(['failed', 'rejected'].includes(item.attemptStatus) && { attemptStatus: item.attemptStatus }),
    ...(item.unconfirmed === true && { unconfirmed: true })
  };
}

// Deliver only to a still-active room containing the agent. The run ID is a
// stable key so a repeated delivery attempt cannot create a second message.
export function deliverTaskOutput({ task, run, agent, rooms, now, allowed = true }) {
  if (!task?.deliveryRoomId || task.kind !== 'automation') return null;
  if (!allowed) return { status:'unavailable', reason:'The agent cannot currently send messages to this chat.' };
  if (!String(run?.output || '').trim()) return { status:'unavailable', reason:'The run returned no message to send.' };
  if (!run.id || run.kind === 'review' || (run.taskId && run.taskId !== task.id) ||
      (task.lastRunId && task.lastRunId !== run.id) || (task.agentId && task.agentId !== agent?.id) ||
      (run.agentId && run.agentId !== agent?.id)) {
    return { status:'unavailable', reason:'The result does not belong to this task and agent.' };
  }
  const room = (rooms || []).find(item => item.id === task.deliveryRoomId && !item.archived);
  if (!room || !Array.isArray(room.agentIds) || !room.agentIds.includes(agent?.id)) {
    return { status:'unavailable', reason:'The selected chat is unavailable or no longer includes this agent.' };
  }
  const deliveredAt = now();
  const checks = evaluateTaskOutput(task.verificationChecks, run.output, deliveredAt);
  if ((checks && checks.status !== 'passed') || (run.verification && run.verification.status !== 'passed')) {
    return { status:'unavailable', reason:'Held for review because the result did not pass the configured reply checks.' };
  }
  if (run.status && run.status !== 'completed') {
    return { status:'unavailable', reason:'The run did not complete successfully.' };
  }
  if (!Array.isArray(room.messages)) room.messages = [];
  const messageId = `task-result-${run.id}`;
  const inserted = !room.messages.some(message => message.id === messageId);
  if (inserted) {
    room.messages.push({ id:messageId, role:'agent', agentId:agent.id, author:agent.name,
      content:run.output, createdAt:deliveredAt, taskRunId:run.id });
  }
  return { status:'delivered', roomId:room.id, messageId, inserted };
}

// Bind the form and its actions to the work that was displayed. updatedAt
// alone can collide on quick edits, and a running review changes in place.
export function taskRevisionInput(task, definitionOnly = false) {
  return JSON.stringify([
    task.id, task.kind, task.name, task.prompt, task.goalId, task.originRoomId, task.originProjectId,
    task.agentId, task.assignmentMode, task.requiredSpecialty, task.acceptedAt, task.acceptedByLinkId, task.sourceLinkId, task.createdByAgentId, task.reviewerAgentId,
    task.acceptanceCriteria, task.verificationChecks, task.lastRunId, task.lastOutput, task.review,
    task.intervalSeconds, task.maxRuns, task.maxRetries, task.maxTokensPerRun, task.triggerMode, task.dailyTime,
    task.runAt, task.agentMayDelay, task.initiativeMode, task.startConversations, task.deliveryRoomId,
    task.runCount, task.retryCount, task.nextRunAt, task.conversationMembers, task.conversationProject,
    ...(definitionOnly ? [] : [task.status, task.updatedAt, task.approvalRequestedAt, task.approvalExpiresAt])
  ]);
}

/** Public task responses never expose webhook verifiers, pending event bodies, or replay keys. */
export function taskRecord(task, taskRevision) {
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

const PUBLIC_TASK_RUN_FIELDS = Object.freeze(['id', 'taskId', 'agentId', 'kind', 'status', 'startedAt', 'output', 'error', 'finishedAt']);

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

export async function handleWorkboardRequest(req, res, ctx) {
  const { state, pathname, method, readBody, json, findAgent, cleanString, id, now, taskApprovalSummary, taskPolicy, runTaskOnce, saveState, addReceipt, addActivity, activeTaskRuns, taskApprovalTtlMs } = ctx;
  const { taskRevision, workspaceGoalId, configureConversation, cancelConversationChecks } = ctx;
  const includeRunTrace = ctx.includeRunTrace === true;
  const publicTask = typeof ctx.publicTask === 'function' ? ctx.publicTask : task => taskRecord(task, taskRevision);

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

  if (taskMatch[2] === 'webhook') {
    if (ctx.handleOwnerWebhook) return ctx.handleOwnerWebhook(req, res, ctx, task, publicTask);
    json(res, 409, { error: 'Incoming webhooks need a running HTTPS listener. Choose a schedule or Run now on this device.' }); return true;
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

export function quietHours(value) {
  if (value === null) return null;
  if (!validDailyTime(value?.start) || !validDailyTime(value?.end) || value.start === value.end)
    throw new Error('Choose different start and end times for quiet hours.');
  return { start: value.start, end: value.end };
}

export function inQuietHours(hours, timestamp) {
  if (!hours) return false;
  const date = new Date(timestamp);
  const time = [date.getHours(), date.getMinutes()].map(v => String(v).padStart(2, '0')).join(':');
  return hours.start < hours.end ? time >= hours.start && time < hours.end
    : time >= hours.start || time < hours.end;
}

// Select only. Never consume an event, authorize work or move a due time here.
export function dueBackgroundTasks(tasks, active, settings, timestamp) {
  const slots = Math.max(1, Number(settings.maxConcurrent || 1)) - active.size;
  if (slots <= 0 || inQuietHours(settings.quietHours, timestamp)) return [];
  const due = [];
  for (const task of tasks) {
    if (task.status !== 'running' || active.has(task.id)) continue;
    if (task.triggerMode === 'webhook' && (task.webhook?.enabled !== true ||
        !Array.isArray(task.webhook.pendingEvents) || !task.webhook.pendingEvents.length)) continue;
    const dueAt = Date.parse(task.nextRunAt || task.updatedAt || task.createdAt);
    if (task.nextRunAt && !(dueAt <= timestamp)) continue;
    due.push({ task, time: Number.isFinite(dueAt) ? dueAt : 0 });
  }
  return due.sort((a,b) => a.time - b.time).slice(0, slots).map(entry => entry.task);
}

// Check the saved submission and its independent review without a new provider call.
export async function evaluateSavedTask(body, { state, id, now, publicRun, retainEvaluationRuns, addReceipt, addActivity, saveState }) {
  const findAgent = key => state.agents.find(agent => agent.id === key);
  const respond = (status, value) => ({ status, value });
  const safeCaseId = value => /^evaluation-case-[a-f0-9-]{8,64}$/i.test(String(value || ''));
  const safeTaskId = value => /^task-[a-z0-9-]{8,128}$/i.test(String(value || ''));
  if (Object.keys(body).some(key => !['agentId', 'caseId', 'taskId', 'approved'].includes(key)) ||
      !safeCaseId(body.caseId) || !safeTaskId(body.taskId) || typeof body.agentId !== 'string' || !body.agentId) {
    return respond(400, { error: 'Choose one saved evaluation case, its agent, and one existing Tasks assignment.' });
  }
  const item = state.evaluationCases.find(entry => entry.id === body.caseId);
  const agent = findAgent(body.agentId);
  const task = (state.tasks || []).find(entry => entry.id === body.taskId);
  if (!item || !agent) return respond(404, { error: 'The saved evaluation case or agent no longer exists.' });
  if (!task || task.kind !== 'assignment' || task.agentId !== agent.id || task.prompt !== item.input) {
    return respond(409, { error: 'Choose an assignment for this agent whose task instructions exactly match the saved evaluation prompt.' });
  }
  if (task.status !== 'completed' || task.review?.verdict !== 'verified' || !task.lastRunId || !task.review.runId) {
    return respond(409, { error: 'This task must finish through the Tasks runner and receive independent VERIFIED review first.' });
  }
  const reviewer = findAgent(String(task.review.reviewerAgentId || ''));
  if (!reviewer) return respond(409, { error: 'The task’s review agent is no longer available, so its review cannot be confirmed.' });
  const otherAgents = (state.agents || []).filter(candidate => candidate?.id && candidate.id !== task.agentId);
  if (otherAgents.length && task.review.reviewerAgentId === task.agentId) {
    return respond(409, { error: 'This task was not reviewed by a different agent.' });
  }
  const taskRun = (state.taskRuns || []).find(run => run.id === task.lastRunId && run.taskId === task.id && run.status === 'completed' && run.kind !== 'review');
  const reviewRun = (state.taskRuns || []).find(run => run.id === task.review.runId && run.taskId === task.id && run.status === 'completed' && run.kind === 'review');
  if (!taskRun?.output || taskRun.agentId && taskRun.agentId !== task.agentId ||
      taskRun.verification && taskRun.verification.status !== 'passed' ||
      task.review.sourceRunId && task.review.sourceRunId !== taskRun.id ||
      !reviewRun || reviewRun.agentId && reviewRun.agentId !== task.review.reviewerAgentId ||
      !/^VERDICT:\s*VERIFIED\s*$/i.test(String(reviewRun.output || '').split(/\r?\n/, 1)[0].trim())) {
    return respond(409, { error: 'The task output or independent review record is missing.' });
  }
  let taskChecks;
  try { taskChecks = normalizeTaskVerificationChecks(task.verificationChecks); }
  catch { return respond(409, { error: 'The saved task checks are invalid; the evaluation cannot be matched safely.' }); }
  if (JSON.stringify(taskChecks) !== JSON.stringify(item.verificationChecks)) {
    return respond(409, { error: 'The task’s reply checks differ from this evaluation case. Create an assignment with the same checks.' });
  }
  const previous = state.evaluationRuns.find(run => run.taskCompletion === true && run.agentId === agent.id &&
    (run.results || []).some(result => result.caseId === item.id && result.taskRunId === taskRun.id && result.reviewRunId === reviewRun.id));
  if (previous) return respond(200, { run: publicRun(previous), reused: true });
  const verification = evaluateTaskOutput(item.verificationChecks, taskRun.output, now(), { includeFailedChecks: true });
  const passed = task.review.verdict === 'verified' && verification?.status === 'passed';
  const run = {
    id: id('evaluation-run'), taskCompletion: true, agentId: agent.id, model: 'Tasks runner', models: [],
    status: passed ? 'passed' : 'review', startedAt: now(), finishedAt: now(),
    results: [{ model: 'Tasks runner', variant: 'task', caseId: item.id, caseName: item.name, status: 'completed',
      output: String(taskRun.output).slice(0, 12000), verification,
      taskId: task.id, taskRunId: taskRun.id, reviewRunId: reviewRun.id, reviewerAgentId: task.review.reviewerAgentId }]
  };
  state.evaluationRuns.unshift(run);
  state.evaluationRuns = retainEvaluationRuns(state.evaluationRuns);
  addReceipt({ agentId: agent.id, action: `evaluation:task-result:${run.id}`, capability: 'read_local', risk: 'low', status: passed ? 'completed' : 'review', detail: `Read Tasks run ${taskRun.id} and its independent review from ${task.review.reviewerAgentId}; ${passed ? 'saved checks passed' : 'saved checks need review'}.`, source: 'evaluation' });
  addActivity('evaluation', `${agent.name}’s verified Tasks result was checked against “${item.name}” (${run.status}).`);
  await saveState();
  return respond(200, { run: publicRun(run) });
}
