import { handleTaskRequest, publicTaskRun, taskReviewDecision, taskReviewSource } from './task-routes.mjs';
import { withLinkedTaskRequest } from './linked-task-request.mjs';
import { taskPracticeFeedback } from './agent-skill-practice.mjs';

export function linkedTaskAccess(state, task) {
  if (task.source !== 'agent-link') return null;
  const link = state.agentLinks?.find((item) => item.id === task.sourceLinkId);
  if (!link || link.status !== 'connected' || link.agentId !== task.agentId || !link.capabilities?.includes('tasks')) {
    return { decision: 'deny', reason: 'The task’s exact Link is disconnected, revoked or no longer granted tasks.' };
  }
  return null;
}

function publicLinkedTask(task) {
  return Object.fromEntries(Object.entries(task).filter(([key]) => !['linkRequest', 'verificationChecks', 'sourceLinkId', 'acceptedByLinkId', 'createdByAgentId', 'tokenBudgetGroupId', 'originRoomId', 'originProjectId'].includes(key)));
}

function eligibleForOpenAssignment(state, agent, task) {
  const required = String(task.requiredSpecialty || '').trim().toLocaleLowerCase();
  const specialties = Array.isArray(agent?.specialties) ? agent.specialties : [];
  if (required && !specialties.some(value => typeof value === 'string' && value.trim().toLocaleLowerCase() === required)) return false;
  const alternatives = (state.agents || []).filter(item => item?.id && item.id !== agent.id);
  return !alternatives.length || task.reviewerAgentId !== agent.id;
}

/** Signed Links reuse owner task execution but cannot select another identity or approve themselves. */
export async function handleLinkedTasks(req, res, ctx, connection, body) {
  const { state, json, connectorPolicy } = ctx;
  const operation = body?.operation;
  const fields = {
    list: ['operation', 'after', 'limit'], get: ['operation', 'taskId'], create: ['operation', 'requestId', 'kind', 'assignmentMode', 'requiredSpecialty', 'name', 'prompt', 'acceptanceCriteria', 'verificationChecks', 'intervalSeconds', 'maxRuns', 'maxRetries', 'maxTokensPerRun'],
    update: ['operation', 'taskId', 'name', 'prompt', 'acceptanceCriteria', 'intervalSeconds', 'maxRuns', 'maxRetries', 'maxTokensPerRun', 'status'],
    run: ['operation', 'taskId', 'requestId'], cancel: ['operation', 'taskId'], accept: ['operation', 'taskId'],
    review: ['operation', 'taskId', 'decision', 'note', 'sourceRunId']
  };
  if (typeof operation !== 'string' || !Object.hasOwn(fields, operation) || Object.keys(body).some((key) => !fields[operation].includes(key))) {
    json(res, 400, { error: 'Unsupported task operation or fields. A Link cannot choose another agent or approve its own request.' }); return;
  }
  if (operation === 'create') {
    const kind = body.kind ?? 'automation';
    const assignmentMode = body.assignmentMode ?? 'direct';
    if (!['automation', 'assignment'].includes(kind) || (kind === 'assignment' && !['direct', 'open'].includes(assignmentMode))) {
      json(res, 400, { error: 'Create an automation or an assignment for one agent or the private open board.' }); return;
    }
    if (kind === 'assignment' && assignmentMode !== 'open') {
      json(res, 400, { error: 'Agent-created assignments must be posted to the private open board so an eligible Link can accept them.' }); return;
    }
    if (kind !== 'assignment' && (body.assignmentMode !== undefined || body.requiredSpecialty !== undefined)) {
      json(res, 400, { error: 'Assignment audience and specialty fields require kind:"assignment".' }); return;
    }
    if (body.requiredSpecialty !== undefined && typeof body.requiredSpecialty !== 'string') {
      json(res, 400, { error: 'requiredSpecialty must be a text value.' }); return;
    }
    if (assignmentMode !== 'open' && typeof body.requiredSpecialty === 'string' && body.requiredSpecialty.trim()) {
      json(res, 400, { error: 'requiredSpecialty is only available for an open-board assignment.' }); return;
    }
  }
  const reading = ['list', 'get'].includes(operation);
  const capability = reading ? 'read_local' : 'spawn_subagents';
  const policy = connectorPolicy(capability, reading ? 'low' : 'medium', false, { external: true });
  if (policy) { json(res, policy.denied ? 403 : 409, policy); return; }
  const agent = ctx.findAgent(connection.agentId);
  if (!agent) { json(res, 409, { error: 'The linked agent is unavailable.' }); return; }
  await ctx.assertAgentActivity(agent);
  const currentLink = state.agentLinks?.find(item => item.id === connection.id);
  if (!currentLink || currentLink.agentId !== agent.id || currentLink.status !== 'connected' || !currentLink.capabilities?.includes('tasks')) {
    json(res, 403, { error: 'The task grant is no longer active.' }); return;
  }
  const owned = state.tasks.filter((task) => task.source === 'agent-link' && task.sourceLinkId === connection.id && task.agentId === connection.agentId);
  const createdOnBoard = state.tasks.filter(task => task.source === 'agent-link-board' && task.sourceLinkId === connection.id && task.createdByAgentId === agent.id && task.assignmentMode === 'open');
  const assigned = state.tasks.filter((task) => task.kind === 'assignment' && task.agentId === connection.agentId &&
    (task.status === 'offered' || task.acceptedByLinkId === connection.id));
  const available = state.tasks.filter(task => task.source !== 'agent-link' && task.kind === 'assignment' &&
    task.assignmentMode === 'open' && !task.agentId && task.status === 'offered' && eligibleForOpenAssignment(state, agent, task));
  const reviewable = state.tasks.filter((task) => task.kind === 'assignment' && task.reviewerAgentId === connection.agentId && task.status === 'awaiting_review');
  const visible = [...new Map([...owned, ...createdOnBoard, ...assigned, ...available, ...reviewable].map((task) => [task.id, task])).values()]
    .sort((a, b) => Date.parse(b.createdAt || '') - Date.parse(a.createdAt || ''));
  if (operation === 'list') {
    const limit = body.limit ?? 20;
    const start = body.after === undefined ? 0 : visible.findIndex((task) => task.id === body.after) + 1;
    if (!Number.isInteger(limit) || limit < 1 || limit > 20 || (body.after !== undefined && start === 0)) {
      json(res, 400, { error: 'Use a page limit of 1 to 20 and a cursor returned for this Link.' }); return;
    }
    const page = visible.slice(start, start + limit);
    const tasks = page.map(({ id, kind, name, agentId, assignmentMode, requiredSpecialty, reviewerAgentId, status, intervalSeconds, maxRuns, maxRetries, maxTokensPerRun, runCount, retryCount, nextRunAt, acceptedAt, createdAt, updatedAt }) => ({ id, kind: kind || 'automation', name, agentId, ...(assignmentMode ? { assignmentMode } : {}), ...(requiredSpecialty ? { requiredSpecialty } : {}), ...(reviewerAgentId ? { reviewerAgentId } : {}), status, intervalSeconds, maxRuns, maxRetries, maxTokensPerRun: maxTokensPerRun ?? null, runCount, retryCount, nextRunAt, ...(acceptedAt ? { acceptedAt } : {}), createdAt, updatedAt }));
    json(res, 200, { tasks, nextCursor: start + limit < visible.length ? page.at(-1).id : null }); return;
  }
  if (!['list', 'create'].includes(operation) && !visible.some((task) => task.id === body.taskId)) {
    json(res, 404, { error: 'Task not found for this Link.' }); return;
  }
  if (operation === 'get') {
    const task = visible.find((item) => item.id === body.taskId);
    const comparison = task.agentId === agent.id && currentLink.tokenHash === connection.tokenHash &&
      taskPracticeFeedback(state, task, agent, currentLink);
    json(res, 200, { task: publicLinkedTask(task), runs: state.taskRuns.filter((run) => run.taskId === task.id).slice(0, 10).map(publicTaskRun).filter(Boolean),
      ...(comparison ? { comparison } : {}) }); return;
  }
  if (operation === 'accept') {
    const task = [...assigned, ...available].find(item => item.id === body.taskId);
    if (!task || task.source === 'agent-link') { json(res, 403, { error: 'Only an owner-offered assignment for this agent can be accepted.' }); return; }
    if (task.status !== 'offered') { json(res, 409, { error: 'This assignment is no longer awaiting acceptance.' }); return; }
    if (task.assignmentMode === 'open') {
      if (task.agentId || !eligibleForOpenAssignment(state, agent, task)) { json(res, 409, { error: 'This open assignment was claimed already or no longer matches this agent.' }); return; }
      task.agentId = agent.id;
    } else if (task.agentId !== agent.id) {
      json(res, 403, { error: 'This direct assignment is offered to a different agent.' }); return;
    }
    task.status = 'accepted'; task.acceptedAt = ctx.now(); task.acceptedByLinkId = connection.id; task.updatedAt = ctx.now();
    ctx.addReceipt({ agentId: agent.id, action: `task:${task.id}:accept`, capability: 'spawn_subagents', risk: 'medium', status: 'completed', detail: `${agent.name} ${task.assignmentMode === 'open' ? 'claimed and accepted' : 'accepted'} ${task.name}.`, source: 'agent-link-task' });
    ctx.addActivity('task', `${agent.name} ${task.assignmentMode === 'open' ? 'claimed' : 'accepted'} ${task.name}.`);
    await ctx.saveState(); json(res, 200, { task: publicLinkedTask(task) }); return;
  }
  if (operation === 'review') {
    const task = reviewable.find(item => item.id === body.taskId);
    if (!task) { json(res, 403, { error: 'This task is not awaiting review by this agent.' }); return; }
    const alternatives = (state.agents || []).filter(item => item?.id && item.id !== task.agentId);
    if (alternatives.length && agent.id === task.agentId) { json(res, 403, { error: 'A different agent must verify this task while another agent is available.' }); return; }
    if (!['verified', 'needs_changes'].includes(body.decision) || typeof body.note !== 'string' || !body.note.trim() || body.note.length > 5000) {
      json(res, 400, { error: 'Submit a verified or needs_changes decision with a review note of 1 to 5000 characters.' }); return;
    }
    if (ctx.activeTaskRuns?.has(task.id) || task.review?.verdict === 'running') {
      json(res, 409, { error: 'This task is already being reviewed or run.' }); return;
    }
    const sourceRun = taskReviewSource(task, state.taskRuns, body.sourceRunId);
    if (!sourceRun) {
      json(res, 409, { error: 'Read the latest submission and include its exact lastRunId as sourceRunId.' }); return;
    }
    const checkedAt = ctx.now();
    const { verdict, note } = taskReviewDecision(task, sourceRun, { verdict: body.decision, note: body.note.trim() }, checkedAt);
    const verified = verdict === 'verified';
    const run = { id: ctx.id('run'), taskId: task.id, agentId: agent.id, status: 'completed', kind: 'review', sourceRunId: sourceRun.id,
      startedAt: checkedAt, finishedAt: checkedAt, output: `VERDICT: ${verdict.toUpperCase()}\nREVIEW: ${note}`, error: '' };
    sourceRun.reviewOutcome = verdict;
    state.taskRuns.unshift(run); state.taskRuns = state.taskRuns.slice(0, 10000);
    task.review = { reviewerAgentId: agent.id, verdict, note, runId: run.id, sourceRunId: sourceRun.id, checkedAt, source: 'agent-link' };
    task.reviewError = '';
    task.status = verified ? 'completed' : 'needs_changes';
    if (verified) task.tokenBudgetGroupId = null;
    task.completedAt = verified ? checkedAt : null;
    task.updatedAt = checkedAt;
    if (verified && sourceRun.memoryLearningSourceVersion && sourceRun.memoryLearningSourceDigest) {
      sourceRun.memoryLearningEnqueuePending = true;
      ctx.memoryLearningWorker?.notifyInteractive?.();
    }
    ctx.addReceipt({ agentId: agent.id, action: `task:${task.id}:review`, capability: 'spawn_subagents', risk: 'medium', status: verified ? 'completed' : 'review', detail: `${agent.name} reviewed ${task.name}: ${verdict}.`, source: 'agent-link-task', taskRunId: run.id });
    ctx.addActivity('task', verified ? `${task.name} was independently verified by ${agent.name}.` : `${task.name} needs changes after review by ${agent.name}.`);
    await ctx.saveState(); json(res, 200, { task: publicLinkedTask(task), run: publicTaskRun(run) }); return;
  }
  if (operation === 'update' && !owned.some(task => task.id === body.taskId) &&
      !createdOnBoard.some(task => task.id === body.taskId && task.status === 'offered' && !task.agentId)) {
    json(res, 403, { error: 'Only the creating Link can edit its automation or unclaimed board offer.' }); return;
  }
  if (['run', 'cancel'].includes(operation)) {
    const task = visible.find(item => item.id === body.taskId);
    if (task?.kind === 'assignment' && task.source !== 'agent-link' && (task.acceptedByLinkId !== connection.id || task.agentId !== agent.id)) {
      json(res, 403, { error: 'This assignment must be accepted by this exact Link before it can be run or cancelled.' }); return;
    }
  }
  const scopedState = { ...state, tasks: visible, taskRuns: state.taskRuns.filter((run) => visible.some((task) => task.id === run.taskId)) };
  const requestBody = { ...body }; delete requestBody.operation; delete requestBody.taskId; delete requestBody.requestId;
  if (operation === 'create') {
    requestBody.agentId = connection.agentId;
    if ((requestBody.kind ?? 'automation') === 'assignment') {
      // The posting agent reviews so its teammates remain eligible to claim the offer.
      requestBody.reviewerAgentId = agent.id;
    }
  }
  const method = operation === 'list' ? 'GET' : operation === 'update' ? 'PATCH' : 'POST';
  const pathname = ['list', 'create'].includes(operation) ? '/api/tasks' : `/api/tasks/${body.taskId}${operation === 'update' ? '' : `/${operation}`}`;
  const dispatch = linkRequest => handleTaskRequest(req, res, {
    ...ctx, state: scopedState, method, pathname, readBody: async () => requestBody,
    beforeTaskCreate(task) {
      ctx.beforeTaskCreate?.(task);
      if (!state.agentLinks.some(link => link.id === connection.id && link.agentId === agent.id &&
          link.status === 'connected' && link.capabilities?.includes('tasks'))) {
        throw Object.assign(new Error('The task grant is no longer active.'), { status: 403 });
      }
      task.source = task.kind === 'assignment' && task.assignmentMode === 'open' ? 'agent-link-board' : 'agent-link';
      task.sourceLinkId = connection.id;
      task.createdByAgentId = connection.agentId;
      if (linkRequest) task.linkRequest = linkRequest;
      state.tasks.unshift(task);
    },
    runTaskOnce: (task, approved, options) => ctx.runTaskOnce(task, approved, linkRequest ? { ...options, linkRequest } : options),
    includeRunTrace: false,
    publicTask: publicLinkedTask,
    addReceipt: (receipt) => ctx.addReceipt({ ...receipt, agentId: connection.agentId, source: 'agent-link-task' }),
    taskPolicy: () => ctx.taskPolicy(visible.find((task) => task.id === body.taskId)),
    saveState: () => ctx.saveState()
  });
  if (Object.hasOwn(body, 'requestId')) {
    await withLinkedTaskRequest(ctx, connection, body, res, dispatch, publicLinkedTask);
  } else await dispatch();
}
