function taskErrorMessage(message) {
  return String(message || 'Task action failed.').replace(/\bspawn_subagents\b/g, 'autonomous tasks');
}

let editingTaskId = null;
let editingTaskRevision;
let taskDraftBeforeEdit = null;
let taskFormSaving = false;
let draftTaskOriginRoomId = '';
let draftTaskOriginProjectId = null;
let taskChatDeliveryAvailable = null;
let taskDailyScheduleAvailable = false;
let taskChatDeliveryCheck = null;
let taskScheduleCheckFailed = false;
const taskWebhookSetups = new Map();
const taskApprovalFolders = new Map();
const taskApprovalInputs = new Map();

function taskScheduleLabel(seconds) {
  if (!seconds) return 'Once';
  if (seconds % 86400 === 0) return `Every ${seconds / 86400} day${seconds === 86400 ? '' : 's'}`;
  if (seconds % 3600 === 0) return `Every ${seconds / 3600} hour${seconds === 3600 ? '' : 's'}`;
  if (seconds % 60 === 0) return `Every ${seconds / 60} minute${seconds === 60 ? '' : 's'}`;
  return `Every ${seconds} seconds`;
}

function taskRunLimit(task) {
  return task.maxRuns === 0 ? `${task.runCount || 0} runs · no run limit` : `${task.runCount || 0} / ${task.maxRuns ?? 1} runs`;
}

function taskTokenLimit(task) {
  return Number.isSafeInteger(task.maxTokensPerRun) && task.maxTokensPerRun > 0
    ? `${task.maxTokensPerRun.toLocaleString()} token ceiling per run` : 'No per-task token ceiling';
}

const remoteTaskSession = () => typeof isHostBrowser === 'function' && !isHostBrowser() && !isStandaloneBrowser();
const desktopRunOptions = () => remoteTaskSession() ? { headers: { Prefer: 'respond-async' } } : {};
function showTaskHandoff(result) {
  if (result?.accepted && result.runId) notify('Your computer saved this run. You can leave and check Tasks later.');
}

function renderTaskActionApprovals(task) {
  return (task.actionApprovals || []).map(request => {
    const isMcp = request.kind === 'chat-mcp';
    const folder = taskApprovalFolders.get(request.id) || request.folder || '';
    const input = taskApprovalInputs.get(request.id);
    const expired = request.status === 'pending' && Date.parse(request.expiresAt || '') <= Date.now();
    const status = expired ? 'Expired' : request.status === 'allowed-for-task' ? 'Allowed for this task' : '';
    const ready = isMcp ? input !== undefined : Boolean(folder);
    const actionButton = (decision, label, disabled = false) => `<button type="button" class="secondary-button" data-task-action-approval="${decision}" data-task-id="${escapeHtml(task.id)}" data-task-approval-id="${escapeHtml(request.id)}"${disabled ? ' disabled' : ''}>${label}</button>`;
    const controls = remoteTaskSession() && !expired
      ? '<p>Manage this permission in Tasks on the computer running HexiGrid.</p>'
      : request.status === 'pending' && !expired
      ? `${isMcp ? actionButton('review', 'Review arguments') : actionButton('choose-folder', folder ? 'Choose another folder' : 'Choose folder')}${actionButton('once', 'Approve once', !ready)}${actionButton('task', 'Allow for this task', !ready)}${actionButton('deny', 'Decline')}`
      : request.status === 'allowed-for-task' ? actionButton('revoke', 'Revoke task access') : '';
    const details = isMcp ? `<p>${escapeHtml(request.context || 'A connected tool action')}</p>${input === undefined ? '' : `<pre>${escapeHtml(JSON.stringify(input, null, 2))}</pre>`}`
      : `<p>${escapeHtml(request.access === 'write' ? 'Edit' : 'Read')} access to a selected project folder${request.path ? ` · ${escapeHtml(request.path)}` : ''}</p>${folder ? `<code>${escapeHtml(folder)}</code>` : ''}`;
    return `<section class="task-action-approval" aria-label="Task action permission"><strong>${escapeHtml(taskAgentName(request.agentId))} needs permission</strong>${details}${status ? `<p role="status">${status}</p>` : ''}<div class="provider-actions">${controls}</div></section>`;
  }).join('');
}

function taskAgentName(agentId) {
  return (state.data?.agents || []).find(agent => agent.id === agentId)?.name || 'Agent';
}

function taskScheduleSeconds() {
  if (document.querySelector('#taskKind')?.value === 'assignment') return 0;
  if (document.querySelector('#taskWebhookMode')?.checked) return 0;
  const schedule = document.querySelector('#taskSchedule').value;
  return schedule === 'initiative' ? 3600 : schedule === 'daily-time' ? 86400 : schedule === 'custom' ? Number(document.querySelector('#taskInterval').value) * Number(document.querySelector('#taskIntervalUnit').value) : Number(schedule);
}

function updateTaskSchedule() {
  const assignment = document.querySelector('#taskKind')?.value === 'assignment';
  const openBoard = assignment && document.querySelector('#taskAssignmentMode')?.value === 'open';
  const schedule = document.querySelector('#taskSchedule').value;
  const dailyOption = document.querySelector('#taskSchedule option[value="daily-time"]');
  if (dailyOption) dailyOption.disabled = !taskDailyScheduleAvailable;
  const webhookMode = document.querySelector('#taskWebhookMode')?.checked === true;
  const scheduleField = document.querySelector('#taskScheduleField');
  const assigneeField = document.querySelector('#taskAgentField');
  const assignmentModeField = document.querySelector('#taskAssignmentModeField');
  const specialtyField = document.querySelector('#taskBoardSpecialtyField');
  const repeatOptions = document.querySelector('#taskRepeatOptions');
  const customInterval = document.querySelector('#taskCustomInterval');
  const interval = document.querySelector('#taskInterval');
  const intervalUnit = document.querySelector('#taskIntervalUnit');
  const maxRuns = document.querySelector('#taskMaxRuns');
  const maxRunsHelp = document.querySelector('#taskMaxRunsHelp');
  const followupField = document.querySelector('#taskAgentMayDelayField');
  const deliveryField = document.querySelector('#taskDeliveryRoomField');
  if (deliveryField) deliveryField.hidden = assignment;
  const deliveryControl = document.querySelector('#taskDeliveryRoom');
  if (deliveryControl) deliveryControl.disabled = taskFormSaving || taskChatDeliveryAvailable !== true;
  const conversation = document.querySelector('#taskConversationField');
  const destination = state.data?.rooms?.find(room => room.id === deliveryControl?.value);
  if (conversation) conversation.hidden = standaloneTaskView() || assignment || webhookMode || schedule !== 'initiative' || !(destination?.agentIds?.length > 1);
  const starting = conversation && !conversation.hidden && document.querySelector('#taskConversation')?.checked;
  const deliveryHelp = deliveryField?.querySelector('small');
  if (deliveryHelp) deliveryHelp.textContent = taskChatDeliveryAvailable === true
    ? starting ? 'Only messages the agent chooses to share appear here.' : 'Each completed run is posted to the selected chat.'
    : taskChatDeliveryAvailable === false ? 'Chat delivery needs the updated HexiGrid server.'
      : taskScheduleCheckFailed ? 'Couldn’t check chat delivery. Refresh Tasks to try again.'
        : 'Checking chat delivery…';
  const followupControl = document.querySelector('#taskAgentMayDelay');
  const dailyField = document.querySelector('#taskDailyTimeField');
  const dailyControl = document.querySelector('#taskDailyTime');
  if (dailyField) dailyField.hidden = assignment || webhookMode || schedule !== 'daily-time';
  if (dailyControl) { dailyControl.disabled = assignment || webhookMode || schedule !== 'daily-time'; dailyControl.required = !dailyControl.disabled; }
  const followupAvailable = !assignment && !webhookMode && schedule !== '0' && schedule !== 'daily-time' && schedule !== 'initiative';
  const reviewerField = document.querySelector('#taskReviewerField');
  const reviewer = document.querySelector('#taskReviewer');
  const assignee = document.querySelector('#taskAgent');
  const webhookModeField = document.querySelector('#taskWebhookModeField');
  if (webhookModeField) webhookModeField.hidden = standaloneTaskView() || assignment || Boolean(editingTaskId);
  if (scheduleField) scheduleField.hidden = assignment || webhookMode;
  if (assigneeField) assigneeField.hidden = openBoard;
  if (assignee) assignee.required = !openBoard;
  if (assignmentModeField) assignmentModeField.hidden = standaloneTaskView() || !assignment;
  if (specialtyField) specialtyField.hidden = !openBoard;
  if (reviewerField) reviewerField.hidden = !assignment;
  const acceptanceField = document.querySelector('#taskAcceptanceField');
  if (acceptanceField) acceptanceField.hidden = !assignment;
  if (reviewer) reviewer.required = assignment;
  if (repeatOptions) repeatOptions.hidden = assignment || webhookMode || schedule === '0';
  if (customInterval) customInterval.hidden = schedule !== 'custom';
  if (interval) interval.disabled = assignment || webhookMode || schedule !== 'custom';
  if (intervalUnit) intervalUnit.disabled = assignment || webhookMode || schedule !== 'custom';
  if (interval && intervalUnit) interval.max = String(86400 / Number(intervalUnit.value));
  if (maxRuns) maxRuns.disabled = assignment || webhookMode || schedule === '0';
  if (maxRunsHelp) maxRunsHelp.textContent = starting ? '0 allows unlimited checks. Peer replies can use additional credits.' : schedule === 'initiative'
    ? '0 means no run limit. The agent pauses itself when no useful work remains; you can pause it at any time.'
    : '0 means no run limit; the schedule continues until paused or stopped.';
  followupField?.classList.toggle('hidden', !followupAvailable);
  if (followupControl) followupControl.disabled = !followupAvailable;
  const guidance = document.querySelector('#taskExecutionGuidance');
  const submit = document.querySelector('#taskSubmit');
  if (guidance && !editingTaskId) guidance.textContent = assignment
    ? openBoard
      ? 'Eligible linked agents can claim the task from their HexiGrid connection. Their result stays open until the review agent verifies it.'
      : 'The agent must accept an assignment before it can run. Results remain open until the selected review agent verifies them.'
    : webhookMode
      ? 'Connect another app using the key shown after saving. Turn off this task to pause incoming requests.'
      : schedule === '0' ? 'Save this task, then choose Run now when you’re ready.'
      : schedule === 'initiative' ? 'The agent starts now and decides when to check again. Choose Turn off to pause checks.'
      : 'Saving turns on the schedule. Choose Turn off on the task to pause it.';
  if (submit && !editingTaskId && !taskFormSaving) submit.textContent = assignment ? openBoard ? 'Post to open board' : 'Offer assignment'
    : webhookMode ? 'Turn on and show key' : schedule === '0' ? 'Save task' : schedule === 'initiative' ? 'Start automation' : 'Save schedule';
  updateTaskBoardAvailability();
}

function updateTaskBoardAvailability() {
  const help = document.querySelector('#taskBoardSpecialtyHelp');
  if (!help) return;
  const links = state.data?.agentLinks || [];
  const profiles = state.data?.agents || [];
  const taskLinkedIds = new Set(links.filter(link => link.authorizationStatus === 'connected' && link.capabilities?.includes('tasks')).map(link => link.agentId));
  const configured = profiles.filter(agent => taskLinkedIds.has(agent.id));
  if (!configured.length) {
    help.textContent = 'No agent profile has a connected Tasks link yet. You can post now and connect an eligible agent later.';
    return;
  }
  const specialty = document.querySelector('#taskBoardSpecialty')?.value.trim().toLocaleLowerCase() || '';
  const matching = configured.filter(agent => !specialty || (Array.isArray(agent.specialties) && agent.specialties.some(value => typeof value === 'string' && value.trim().toLocaleLowerCase() === specialty)));
  const reviewerId = document.querySelector('#taskReviewer')?.value || '';
  const eligible = profiles.length > 1 ? matching.filter(agent => agent.id !== reviewerId) : matching;
  if (!matching.length) help.textContent = `No connected agent profile matches “${document.querySelector('#taskBoardSpecialty')?.value || ''}”. Update an agent’s specialties or choose another requirement.`;
  else if (!eligible.length) help.textContent = 'The only matching linked agent is the reviewer. Choose a different reviewer or change the specialty so another agent can claim it.';
  else help.textContent = `${eligible.length} linked agent profile${eligible.length === 1 ? '' : 's'} can claim this task.`;
}

let previousTaskScheduleValue = document.querySelector('#taskSchedule').value;
document.querySelector('#taskSchedule').addEventListener('change', event => {
  const maxRuns = document.querySelector('#taskMaxRuns');
  if (!editingTaskId && maxRuns && !maxRuns.dataset?.edited && event.target.value === 'initiative' && previousTaskScheduleValue !== 'initiative') maxRuns.value = '0';
  else if (!editingTaskId && maxRuns && !maxRuns.dataset?.edited && previousTaskScheduleValue === 'initiative' && event.target.value !== 'initiative') maxRuns.value = '10';
  previousTaskScheduleValue = event.target.value;
  updateTaskSchedule();
});
document.querySelector('#taskMaxRuns').addEventListener('input', event => { if (event.currentTarget.dataset) event.currentTarget.dataset.edited = 'true'; });
document.querySelector('#taskWebhookMode')?.addEventListener('change', updateTaskSchedule);
document.querySelector('#taskIntervalUnit').addEventListener('change', updateTaskSchedule);
document.querySelector('#taskKind')?.addEventListener('change', () => { updateTaskSchedule(); renderTasks(); taskEditStanding(); });
document.querySelector('#taskAssignmentMode')?.addEventListener('change', () => { updateTaskSchedule(); renderTasks(); taskEditStanding(); });
document.querySelector('#taskBoardSpecialty')?.addEventListener('change', updateTaskSchedule);
document.querySelector('#taskReviewer')?.addEventListener('change', updateTaskBoardAvailability);
document.querySelector('#taskConversation')?.addEventListener('change', event => {
  const limit = document.querySelector('#taskMaxRuns');
  if (event.target.checked && !editingTaskId && !limit.dataset?.edited && limit.value === '0') limit.value = '1';
  updateTaskSchedule();
});
document.querySelector('#taskDeliveryRoom')?.addEventListener('change', () => {
  document.querySelector('#taskConversation').checked = false;
  updateTaskSchedule();
});
document.querySelector('#taskAgent').addEventListener('change', () => { document.querySelector('#taskConversation').checked = false; renderTasks(); taskEditStanding(); });
updateTaskSchedule();

const pendingTaskRuns = new Set();
function openTaskCard(taskId) {
  if (!state.data?.tasks?.some(task => task.id === taskId)) return;
  showView('tasks');
  clearTaskFilters();
  requestAnimationFrame(() => {
    const card = document.querySelector(`#taskList [data-task-id="${CSS.escape(taskId)}"]`);
    if (!card) return;
    const disclosure = card.closest('details');
    if (disclosure) disclosure.open = true;
    card.tabIndex = -1;
    card.focus({ preventScroll: true });
    card.scrollIntoView({ block: 'center' });
  });
}

function clearTaskFilters() {
  document.querySelector('#taskSearch').value = '';
  document.querySelector('#taskStatusFilter').value = 'all';
  filterTaskList();
}

function revealTaskHistory(section, filtering) {
  if (filtering && !section.hidden && !section.open) {
    section.open = true;
    section.dataset.openedByFilter = 'true';
  } else if (!filtering && section.dataset.openedByFilter) {
    section.open = false;
    delete section.dataset.openedByFilter;
  }
}

function filterTaskList() {
  const query = document.querySelector('#taskSearch').value.trim().toLowerCase();
  const terms = query.split(/\s+/);
  const status = document.querySelector('#taskStatusFilter').value;
  const filtering = Boolean(query || status !== 'all');
  const items = [...document.querySelectorAll('#taskList .task-item')];
  let shown = 0;
  for (const item of items) {
    let matches = status === 'attention' ? Boolean(item.closest('[data-task-lane="attention"]'))
      : status === 'all' || item.dataset.status === status;
    if (matches && query) {
      // Skip action labels and one-time webhook credentials.
      const fields = [...item.querySelectorAll(':scope > :not(.provider-actions, .task-webhook-setup)')];
      const text = [item.dataset.taskId, item.dataset.status, ...fields.map(field => field.textContent)].join(' ').toLowerCase();
      matches = terms.every(term => text.includes(term));
    }
    item.hidden = !matches;
    if (matches) shown += 1;
  }
  for (const lane of document.querySelectorAll('#taskList .task-lane')) {
    const laneItems = [...lane.querySelectorAll('.task-item')];
    const visibleCount = laneItems.filter(item => !item.hidden).length;
    lane.hidden = filtering && !visibleCount;
    const count = lane.querySelector('.task-lane-count');
    const empty = lane.querySelector('.task-lane-empty');
    if (count) count.textContent = String(visibleCount);
    if (empty) {
      empty.hidden = visibleCount > 0;
      empty.textContent = laneItems.length ? 'No tasks match these filters.' : lane.dataset.emptyMessage || 'No work in this stage yet.';
    }
  }
  const closedSection = document.querySelector('#taskList .task-closed-assignments');
  if (closedSection) {
    const closedItems = [...closedSection.querySelectorAll('.task-item')];
    const visibleCount = closedItems.filter(item => !item.hidden).length;
    closedSection.hidden = visibleCount === 0;
    revealTaskHistory(closedSection, filtering);
    closedSection.querySelector('.task-closed-count').textContent = String(visibleCount);
  }
  const automationGroup = document.querySelector('#taskList .task-automation-group');
  if (automationGroup) {
    const activeItems = [...automationGroup.querySelectorAll('.task-automation-list .task-item')];
    const pastItems = [...automationGroup.querySelectorAll('.task-automation-closed-list .task-item')];
    const visibleActive = activeItems.filter(item => !item.hidden).length;
    const visiblePast = pastItems.filter(item => !item.hidden).length;
    automationGroup.hidden = visibleActive + visiblePast === 0;
    automationGroup.querySelector('.task-automation-count').textContent = String(visibleActive);
    const history = automationGroup.querySelector('.task-automation-history');
    history.hidden = visiblePast === 0;
    revealTaskHistory(history, filtering);
    history.querySelector('.task-automation-closed-count').textContent = String(visiblePast);
  }
  const result = document.querySelector('#taskFilterResult');
  result.textContent = filtering ? `${shown} of ${items.length} tasks shown${shown ? '' : ' · No tasks match these filters'} ` : '';
  if (filtering) {
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'text-button';
    clear.textContent = 'Clear filters';
    clear.addEventListener('click', () => {
      clearTaskFilters();
      document.querySelector('#taskSearch').focus();
    });
    result.append(clear);
  }
}
document.querySelector('#taskStatusFilter').insertAdjacentHTML('beforeend', '<option value="attention">Assignments needing attention</option>');
document.querySelector('#taskSearch').addEventListener('input', filterTaskList);
document.querySelector('#taskStatusFilter').addEventListener('change', filterTaskList);
const taskDraftFields = ['taskName', 'taskGoalId', 'taskPrompt', 'taskAcceptanceCriteria', 'taskMustInclude', 'taskMustAvoid', 'taskAgent', 'taskKind', 'taskAssignmentMode', 'taskBoardSpecialty', 'taskReviewer', 'taskSchedule', 'taskInterval', 'taskIntervalUnit', 'taskMaxRuns', 'taskMaxRetries', 'taskWebhookMode'];
taskDraftFields.push('taskMaxTokensPerRun', 'taskAgentMayDelay', 'taskDeliveryRoom', 'taskConversation', 'taskDailyTime');
const taskFormFieldElements = () => taskDraftFields.map(key => document.getElementById(key)).filter(Boolean);
function taskWebhookSetupText(setup) {
  const endpoint = `${window.location.origin}${setup.endpointPath}`;
  return [`POST ${endpoint}`, `Authorization: Bearer ${setup.secret}`, 'Content-Type: application/json',
    'X-HexiGrid-Timestamp: <current ISO-8601 or Unix timestamp>', 'Idempotency-Key: <unique 8-128 character value per event>',
    'Body: JSON object, maximum 16 KB. HexiGrid queues up to 10 events per task.'].join('\n');
}
function taskCheckLines(id) {
  return document.querySelector('#' + id).value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}
function taskEditStanding() {
  const task = editingTaskId ? state.data?.tasks?.find(item => item.id === editingTaskId) : null;
  const editingAssignment = task?.kind === 'assignment';
  const mayChangeAssignee = editingAssignment && ['offered', 'declined'].includes(task.status);
  document.querySelector('#taskAgent').disabled = taskFormSaving || Boolean(editingTaskId && !mayChangeAssignee);
  const assignment = document.querySelector('#taskKind')?.value === 'assignment';
  if (document.querySelector('#taskAssignmentMode')) document.querySelector('#taskAssignmentMode').disabled = taskFormSaving || Boolean(editingTaskId && !mayChangeAssignee);
  if (document.querySelector('#taskBoardSpecialty')) document.querySelector('#taskBoardSpecialty').disabled = taskFormSaving || Boolean(editingTaskId && !mayChangeAssignee);
  if (document.querySelector('#taskKind')) document.querySelector('#taskKind').disabled = Boolean(editingTaskId) || taskFormSaving;
  if (document.querySelector('#taskReviewer')) document.querySelector('#taskReviewer').disabled = taskFormSaving || Boolean(editingTaskId && !['offered', 'declined', 'awaiting_review'].includes(task?.status));
  for (const id of ['taskName', 'taskGoalId', 'taskPrompt', 'taskAcceptanceCriteria', 'taskMustInclude', 'taskMustAvoid']) {
    const field = document.getElementById(id);
    if (field) field.disabled = taskFormSaving || Boolean(editingTaskId && editingAssignment && !['offered', 'declined'].includes(task.status));
  }
  if (editingTaskId) document.querySelector('#taskSubmit').textContent = 'Save task changes';
  document.querySelector('#jumpToTaskForm').textContent = editingTaskId ? 'Return to edit' : 'New task';
  document.querySelector('#taskFormStanding').textContent = editingTaskId ? 'EDIT TASK' : assignment ? 'NEW ASSIGNMENT' : 'NEW AUTOMATION';
  if (document.querySelector('#taskExecutionGuidance') && editingTaskId) document.querySelector('#taskExecutionGuidance').textContent = task?.status === 'awaiting_review'
    ? 'Reassign the reviewer if needed. Assignment instructions and the submitted result stay unchanged.'
    : 'Changes are saved without running the task.';
  document.querySelector('#taskEditCancel').hidden = !editingTaskId;
  const origin = document.querySelector('#taskChatOrigin');
  if (origin) {
    origin.hidden = Boolean(editingTaskId || !assignment || !draftTaskOriginRoomId);
    const room = (state.data?.rooms || []).find(item => item.id === draftTaskOriginRoomId && !item.archived);
    document.querySelector('#taskChatOriginText').textContent = room
      ? `Linked chat: ${room.name}` : 'The originating chat is no longer active. Remove its link to save this assignment.';
    document.querySelector('#taskChatOriginRemove').disabled = taskFormSaving;
  }
}

document.querySelector('#taskChatOriginRemove')?.addEventListener('click', () => {
  if (taskFormSaving || editingTaskId) return;
  draftTaskOriginRoomId = '';
  taskEditStanding();
  document.querySelector('#taskPrompt').focus();
});
function cancelTaskEdit({ saved = false } = {}) {
  if (taskFormSaving && !saved) return;
  if (taskDraftBeforeEdit) for (const [key, value] of Object.entries(taskDraftBeforeEdit)) {
    const field = document.getElementById(key);
    if (field) { if (field.type === 'checkbox') field.checked = value === true; else field.value = value; }
  }
  editingTaskId = null; editingTaskRevision = undefined; taskDraftBeforeEdit = null; taskEditStanding(); updateTaskSchedule();
  document.querySelector('#taskFeedback').textContent = 'Editing cancelled. The saved task is unchanged; your previous draft is restored.';
}


function standaloneTaskView() {
  return typeof isStandaloneBrowser === 'function' && isStandaloneBrowser();
}

function draftTaskFromGoal() {
  if (taskFormSaving) return;
  if (editingTaskId) { document.querySelector('#taskFeedback').textContent = 'Save or cancel editing before drafting another task.'; return; }
  const goal = state.data?.settings?.activeGoal;
  const title = String(goal?.title || '').trim();
  const status = goal?.status || 'active';
  if (!title || status !== 'active') {
    if (typeof showView === 'function') showView('goals');
    notify(!title ? 'Save a shared goal first, then create a task from it.'
      : status === 'complete' ? 'This goal is complete. Reopen it before creating another linked task.'
        : 'This goal is paused. Resume it before creating another linked task.');
    return;
  }
  if (typeof showView === 'function') showView('tasks');
  const prompt = document.querySelector('#taskPrompt');
  const feedback = document.querySelector('#taskFeedback');
  if (prompt.value.trim()) {
    feedback.textContent = 'Your existing draft is kept. Clear its instructions to use the shared goal, or create this task first.';
    prompt.focus();
    return;
  }
  const name = document.querySelector('#taskName');
  if (!name.value.trim()) name.value = title.slice(0, 120);
  draftTaskOriginRoomId = '';
  document.querySelector('#taskGoalId').value = goal.id || 'active-goal';
  prompt.value = `Work toward this outcome: ${title}\nComplete one bounded step. Report what changed, the evidence and what remains.`;
  // A goal draft is one manual step. Keep the chosen agent and budget.
  document.querySelector('#taskKind').value = 'automation';
  document.querySelector('#taskAssignmentMode').value = 'direct';
  document.querySelector('#taskSchedule').value = '0';
  document.querySelector('#taskMaxRuns').value = '1';
  document.querySelector('#taskMaxRetries').value = '0';
  document.querySelector('#taskWebhookMode').checked = false;
  document.querySelector('#taskAgentMayDelay').checked = false;
  document.querySelector('#taskDeliveryRoom').value = '';
  updateTaskSchedule();
  feedback.textContent = 'Goal copied into a one-time draft. Review the agent, instructions and token ceiling before creating it.';
  taskEditStanding();
  prompt.focus();
  document.querySelector('#taskForm').scrollIntoView({ block: 'start', behavior: 'smooth' });
}

function draftTaskFromChat() {
  const text = document.querySelector('#chatInput').value.trim();
  if (!text) { notify('Write the task instructions in the chat box first.'); return; }
  if (text.length > 12000) { notify('Shorten the task instructions to 12,000 characters or fewer.'); return; }
  const room = typeof activeRoom === 'function' ? activeRoom() : null;
  showView('tasks');
  const feedback = document.querySelector('#taskFeedback');
  const prompt = document.querySelector('#taskPrompt');
  if (editingTaskId || taskFormSaving || prompt.value.trim() || document.querySelector('#taskName').value.trim()) {
    feedback.textContent = 'Finish or clear the current task draft first. Your chat text was kept.';
    return;
  }
  document.querySelector('#taskKind').value = 'assignment';
  document.querySelector('#taskAssignmentMode').value = 'direct';
  document.querySelector('#taskWebhookMode').checked = false;
  document.querySelector('#taskSchedule').value = '0';
  draftTaskOriginRoomId = room && !room.archived ? room.id : '';
  draftTaskOriginProjectId = room?.memoryProjectId || null;
  document.querySelector('#taskGoalId').value = '';
  prompt.value = text;
  renderTasks();
  taskEditStanding();
  document.querySelector('#taskName').focus();
  feedback.textContent = draftTaskOriginRoomId
    ? 'Chat text copied. This assignment will appear in the chat’s Activity panel. Name it and choose an agent before offering it.'
    : 'Chat text copied. Name the task, select an agent, and review the instructions before offering it.';
}

let pendingTaskViewRefresh = false;
function refreshTaskViewAfterSync() {
  if (!pendingTaskViewRefresh || document.hidden || state.activeView !== 'tasks') return;
  if (document.activeElement?.closest('#taskForm') || document.activeElement?.closest('#taskList')) return;
  pendingTaskViewRefresh = false;
  renderTasks();
}
window.addEventListener('hexigrid:tasks-synced', () => { pendingTaskViewRefresh = true; refreshTaskViewAfterSync(); });
window.addEventListener('hexigrid:view-change', refreshTaskViewAfterSync);
document.addEventListener('focusout', () => { if (pendingTaskViewRefresh) setTimeout(refreshTaskViewAfterSync, 0); });
document.addEventListener('visibilitychange', refreshTaskViewAfterSync);

function checkTaskScheduleCapabilities(force = false) {
  if (taskChatDeliveryCheck) return taskChatDeliveryCheck;
  if (force || taskChatDeliveryAvailable === null) {
    taskScheduleCheckFailed = false;
    taskChatDeliveryCheck = api('/api/tasks/chat-delivery-capability', { reportConnectivity: false, signal: AbortSignal.timeout(10000) }).then(result => {
      if (typeof result?.available !== 'boolean') throw new Error('Schedule options unavailable.');
      taskChatDeliveryAvailable = result?.available === true;
      taskDailyScheduleAvailable = result?.dailyTime === true;
    }).catch(error => {
      if (error?.status === 404 || error?.status === 405) {
        taskChatDeliveryAvailable = false;
        taskDailyScheduleAvailable = false;
      } else {
        taskScheduleCheckFailed = true;
      }
    }).finally(() => { taskChatDeliveryCheck = null; updateTaskSchedule(); });
    updateTaskSchedule();
  }
  return taskChatDeliveryCheck;
}

function savedTaskPhrases(value) {
  return Array.isArray(value) ? value.filter(phrase => typeof phrase === 'string') : [];
}

function renderTasks() {
  const workbench = document.querySelector('#view-tasks .task-workbench');
  if (workbench) {
    const standalone = standaloneTaskView();
    const intro = document.querySelector('#view-tasks .page-intro');
    intro.querySelector('.status-badge').textContent = standalone ? 'THIS DEVICE' : 'TASK WORKBOARD';
    if (standalone) {
      const pause = intro.querySelector('[data-control-action="emergency-stop"]');
      pause.textContent = 'Pause all tasks';
      pause.title = 'Pause all tasks on this device';
      pause.hidden = !state.data?.tasks?.some(task => ['running', 'waiting_approval'].includes(task.status) || task.active);
    }
  }
  const quiet = document.querySelector('#taskQuietHours');
  if (quiet?.dataset && state.data?.settings) {
    const hours = state.data.settings.subagents?.quietHours;
    quiet.querySelector('#quietHoursStatus').textContent = hours ? hours.start + ' – ' + hours.end + ' (local)' : 'Off';
    if (!quiet.open || !quiet.dataset.loaded) {
      quiet.querySelector('#quietEnabled').checked = Boolean(hours);
      quiet.querySelector('#quietStart').value = hours?.start || '22:00';
      quiet.querySelector('#quietEnd').value = hours?.end || '07:00';
      quiet.dataset.loaded = 'true';
    }
  }
  const backgroundPolicy = document.querySelector('#taskBackgroundPolicy');
  if (backgroundPolicy && state.data?.settings) {
    const settings = state.data.settings;
    const approvals = state.data.policyCatalog?.approvalProfiles.find(item => item.id === settings.approvalPolicy);
    if (approvals) backgroundPolicy.textContent = `Tasks use each agent’s access. The workspace default is ${approvals.label}.` +
      (standaloneTaskView() ? ' Schedules run here while HexiGrid is open and unlocked. Missed runs resume once when you return.' : '');
  }
  const activeGoal = state.data?.settings?.activeGoal;
  const goal = String(activeGoal?.title || '').trim();
  const activeGoalStatus = activeGoal?.status || 'active';
  const tasks = state.data?.tasks || [];
  const goalContext = document.querySelector('#taskGoalContext');
  if (goalContext) goalContext.textContent = goal
    ? activeGoalStatus === 'complete' ? `Completed goal: ${goal}. Reopen it before creating more linked tasks.`
      : activeGoalStatus === 'paused' ? `Paused goal: ${goal}. Resume it before creating linked tasks.`
        : `Shared goal: ${goal}. New tasks drafted from it stay linked to the goal.`
    : 'Save a shared goal in Goals, or write task instructions below.';
  document.querySelectorAll('[data-task-from-goal]').forEach(button => { button.disabled = !goal || activeGoalStatus !== 'active'; });
  const goalSelect = document.querySelector('#taskGoalId');
  if (goalSelect) {
    const selectedGoal = goalSelect.value;
    const editingGoalId = tasks.find(task => task.id === editingTaskId)?.goalId || '';
    const retainedGoalId = selectedGoal || editingGoalId;
    const activeGoalId = goal ? activeGoal.id || 'active-goal' : '';
    const options = new Map([['', 'No linked goal']]);
    if (activeGoalId && (activeGoalStatus === 'active' || retainedGoalId === activeGoalId)) {
      options.set(activeGoalId, `${goal} · ${activeGoalStatus}`);
    }
    if (retainedGoalId && !options.has(retainedGoalId)) {
      const previous = (state.data?.settings?.goalHistory || []).find(item => item.id === retainedGoalId);
      options.set(retainedGoalId, previous ? `${previous.title} · ${previous.status === 'complete' ? 'completed' : 'archived'}` : 'Unavailable goal');
    }
    goalSelect.innerHTML = [...options].map(([id, label]) => `<option value="${escapeHtml(id)}">${escapeHtml(label)}</option>`).join('');
    goalSelect.value = selectedGoal;
  }
  const links = state.data?.agentLinks || [];
  const agents = window.HexiGridViewRenderers.orderAgents(state.data?.agents || [], links);
  const taskAgentOption = agent => `<option value="${escapeHtml(agent.id)}">${escapeHtml(agentListLabel(agent))} · ${escapeHtml(agentRosterConnectionState(agent).label)}</option>`;
  const specialtySelect = document.querySelector('#taskBoardSpecialty');
  if (specialtySelect) {
    const current = specialtySelect.value || tasks.find(task => task.id === editingTaskId)?.requiredSpecialty || '';
    const specialties = [...new Set((state.data?.agents || []).flatMap(agent => Array.isArray(agent.specialties) ? agent.specialties : []).filter(value => typeof value === 'string' && value.trim()))]
      .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
    if (current && !specialties.some(value => value.toLocaleLowerCase() === current.toLocaleLowerCase())) specialties.unshift(current);
    specialtySelect.innerHTML = `<option value="">Any specialty</option>${specialties.map(value => `<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`).join('')}`;
    specialtySelect.value = current;
  }
  const select = document.querySelector('#taskAgent');
  if (select) {
    const selected = select.value || state.data?.agents?.[0]?.id || '';
    const available = agents.map(taskAgentOption);
    if (selected && !agents.some(agent => agent.id === selected)) available.unshift(`<option value="${escapeHtml(selected)}">Selected agent unavailable</option>`);
    select.innerHTML = available.join('') || '<option value="">Add an agent first</option>';
    select.value = selected;
  }
  const deliverySelect = document.querySelector('#taskDeliveryRoom');
  if (deliverySelect && select) {
    // Opening an edit seeds the saved room. An empty selection means keep results in tasks.
    const previous = deliverySelect.value;
    const rooms = (state.data?.rooms || []).filter(room => !room.archived && room.agentIds?.includes(select.value));
    deliverySelect.innerHTML = '<option value="">Keep in tasks only</option>' + rooms.map(room => `<option value="${escapeHtml(room.id)}">${escapeHtml(room.name || room.title || 'Chat')}</option>`).join('');
    deliverySelect.value = rooms.some(room => room.id === previous) ? previous : '';
  }
  const reviewerSelect = document.querySelector('#taskReviewer');
  const reviewerField = document.querySelector('#taskReviewerField');
  if (reviewerSelect && select) {
    const previous = reviewerSelect.value || tasks.find(task => task.id === editingTaskId)?.reviewerAgentId || '';
    const editingTask = tasks.find(task => task.id === editingTaskId);
    const openBoard = document.querySelector('#taskKind')?.value === 'assignment' && document.querySelector('#taskAssignmentMode')?.value === 'open';
    const performerId = openBoard ? editingTask?.assignmentMode === 'open' ? editingTask.agentId || '' : '' : select.value;
    const alternatives = agents.filter(agent => agent.id !== performerId);
    const reviewers = alternatives.length ? alternatives : agents;
    reviewerSelect.innerHTML = reviewers.map(taskAgentOption).join('') || '<option value="">Add an agent first</option>';
    reviewerSelect.value = reviewers.some(agent => agent.id === previous) ? previous : reviewers[0]?.id || '';
    const help = reviewerField?.querySelector('small');
    const hasIndependentReviewer = openBoard ? agents.length > 1 : alternatives.length > 0;
    if (help) help.textContent = hasIndependentReviewer
      ? 'A different agent checks the submitted result before it can be marked complete.'
      : 'Only one agent is configured. This agent will provide the disclosed fallback review.';
  }
  updateTaskSchedule();
  taskEditStanding();
  const root = document.querySelector('#taskList');
  if (!root) return;
  const previousReviews = [...root.querySelectorAll('[data-task-review-details]')];
  const seenAssignmentReviews = new Set(previousReviews.map(details => details.closest('[data-task-id]')?.dataset.taskId));
  const openAssignmentReviews = new Set(previousReviews.filter(details => details.open).map(details => details.closest('[data-task-id]')?.dataset.taskId));
  const results = new Map((state.data?.taskRuns || []).filter(run => run.id && run.kind !== 'review').map(run => [run.id, run]));
  const activeRuns = new Set([...results.values()].filter(run => run.status === 'running').map(run => run.taskId));
  const resultFor = task => {
    const run = results.get(task.lastRunId);
    return run?.taskId === task.id ? run : null;
  };
  // Older runs could be recorded as completed even when their checks failed.
  const displayStatus = task => {
    const checks = resultFor(task)?.verification;
    return task.status === 'completed' && checks && checks.status !== 'passed' ? 'failed' : task.status;
  };
  const summary = document.querySelector('#taskSummary');
  if (summary) {
    const assignments = tasks.filter(task => task.kind === 'assignment' && task.status !== 'cancelled');
    const activeAssignmentStatuses = ['accepted', 'running', 'needs_changes'];
    const attentionStatuses = ['declined', 'failed', 'paused', 'blocked', 'waiting_approval'];
    const waiting = assignments.filter(task => task.status === 'offered').length;
    const running = assignments.filter(task => activeAssignmentStatuses.includes(task.status)).length;
    const review = assignments.filter(task => task.status === 'awaiting_review').length;
    const complete = assignments.filter(task => displayStatus(task) === 'completed').length;
    const attention = assignments.filter(task => attentionStatuses.includes(displayStatus(task))
      || (!['offered', ...activeAssignmentStatuses, 'awaiting_review', 'completed'].includes(task.status) && task.status !== 'cancelled')).length;
    summary.innerHTML = `<div class="task-stat task-stat-all"><strong>${assignments.length}</strong><span>Assignments</span></div><div class="task-stat task-stat-waiting"><strong>${waiting}</strong><span>Available</span></div><div class="task-stat task-stat-running"><strong>${running}</strong><span>In progress</span></div><div class="task-stat task-stat-review"><strong>${review}</strong><span>Needs review</span></div><div class="task-stat task-stat-completed"><strong>${complete}</strong><span>Verified</span></div><div class="task-stat task-stat-attention"><strong>${attention}</strong><span>Needs attention</span></div>`;
  }
  const cardsRoot = document.createElement('div');
  cardsRoot.innerHTML = tasks.map((task) => {
    const target = agents.find((agent) => agent.id === task.agentId);
    const reviewer = agents.find((agent) => agent.id === task.reviewerAgentId);
    const assignment = task.kind === 'assignment';
    const pendingRequest = pendingTaskRuns.has(task.id);
    const pendingRun = pendingRequest || (task.status === 'running' && activeRuns.has(task.id));
    const resultRun = resultFor(task);
    const cardStatus = displayStatus(task);
    const failedChecks = resultRun?.verification && resultRun.verification.status !== 'passed';
    const limitReached = !assignment && task.maxRuns > 0 && task.runCount >= task.maxRuns;
    const status = pendingRun ? (task.review?.verdict === 'running' ? 'review in progress' : 'work in progress')
      : task.triggerMode === 'webhook' && task.status === 'running' ? 'listening for events'
      : task.status === 'offered' && task.assignmentMode === 'open' && !task.agentId ? 'awaiting claim'
        : ({ offered: 'awaiting acceptance', awaiting_review: 'awaiting review', needs_changes: 'changes requested', waiting_approval: 'awaiting approval' }[cardStatus] || String(cardStatus || 'paused').replace('_', ' '));
    const waiting = task.status === 'waiting_approval';
    const scheduledApproval = waiting && task.scheduleAwaitingApproval === true;
    const scheduleActive = task.status === 'running' || scheduledApproval;
    const finished = ['completed', 'cancelled'].includes(task.status) || (limitReached && task.status === 'failed');
    const latestText = task.lastError ? taskErrorMessage(task.lastError) : task.lastOutput || task.prompt || '';
    const preview = latestText.length > 240 ? `${latestText.slice(0, 240)}…` : latestText;
    let detail = pendingRun ? 'Work is running. Stop cancels the current run; the result will appear when it finishes.' : waiting ? `Approval requested for ${escapeHtml(target?.name || 'this agent')}. Review the bounded request and approve one run.` : escapeHtml(preview);
    if (!assignment && task.initiativeMode && task.status === 'paused' && task.initiativeStopReason === 'no-useful-work') detail = `${escapeHtml(target?.name || 'The agent')} paused itself because it found no useful next step. You can resume it when there is more work.`;
    else if (!assignment && task.initiativeMode && task.status === 'paused' && task.initiativeStopReason === 'agent-finished-step') detail = `${escapeHtml(target?.name || 'The agent')} finished this step without requesting another run. Review the result or resume when ready.`;
    else if (!assignment && task.initiativeMode && task.status === 'paused' && task.initiativeStopReason === 'verification-failed') detail = 'The last step did not pass its configured reply checks, so the agent paused. Review the result before resuming.';
    else if (!assignment && task.initiativeMode && task.status === 'paused' && task.initiativeStopReason === 'repeated') detail = 'The agent repeated its last result without a new action. It paused to avoid duplicate work.';
    else if (!assignment && task.initiativeMode && task.status === 'paused' && task.initiativeStopReason === 'action-recorded') detail = escapeHtml(task.lastError || 'Check activity before resuming to avoid repeating work.');
    if (assignment && task.status === 'offered' && task.assignmentMode === 'open' && !task.agentId) detail = `${task.source === 'agent-link-board' ? `Proposed by ${escapeHtml(agents.find(agent => agent.id === task.createdByAgentId)?.name || 'a connected agent')}. ` : ''}Posted to the open board${task.requiredSpecialty ? ` for agents focused on ${escapeHtml(task.requiredSpecialty)}` : ' for any specialty'}. A matching linked agent can claim and accept it.`;
    else if (assignment && task.status === 'offered') detail = `Offered to ${escapeHtml(target?.name || 'the assigned agent')}. It can accept from its signed Link, or you can ask it to accept and start from here.${task.lastError ? ` Last attempt: ${escapeHtml(taskErrorMessage(task.lastError))}` : ''}`;
    if (assignment && task.status === 'accepted') detail = `${escapeHtml(target?.name || 'The agent')} accepted this assignment. Runs follow the agent’s access and permissions.`;
    if (assignment && task.status === 'paused') detail = task.lastError === 'Emergency stop engaged by the owner.'
      ? 'Paused by emergency stop. Review the task, then resume only when you are ready.'
      : `This assignment is paused. Review the saved instructions and last result before resuming.${task.lastError ? ` ${escapeHtml(taskErrorMessage(task.lastError))}` : ''}`;
    if (assignment && task.status === 'blocked') detail = `This assignment is blocked. Resolve the issue, then try it again.${task.lastError ? ` ${escapeHtml(taskErrorMessage(task.lastError))}` : ''}`;
    if (assignment && task.status === 'awaiting_review') detail = task.review?.verdict === 'running'
      ? `The submitted result is being checked by ${escapeHtml(reviewer?.name || 'the review agent')}.`
      : `The result is submitted. ${escapeHtml(reviewer?.name || 'The review agent')} must verify it before it can be completed.`;
    if (assignment && task.status === 'needs_changes') detail = 'The next attempt uses the reviewer’s requested changes.';
    if (assignment && task.status === 'declined') detail = task.declineNote
      ? `The agent declined: ${escapeHtml(task.declineNote)}`
      : 'The agent declined this assignment. Reassign it or edit the instructions.';
    if (assignment && task.status === 'failed') detail = `The latest run failed. Review the error or result before retrying.${task.lastError ? ` ${escapeHtml(taskErrorMessage(task.lastError))}` : ''}`;
    if (assignment && task.status === 'waiting_approval') detail = `This run needs your approval. Review the request and approve one run when ready.${task.lastError ? ` ${escapeHtml(taskErrorMessage(task.lastError))}` : ''}`;
    if (assignment && task.status === 'completed') detail = task.review?.reviewerAgentId === task.agentId
      ? 'Reviewed by the assigned agent.' : 'The result passed independent review.';
    if (failedChecks && !pendingRun && ['completed', 'failed', 'awaiting_review'].includes(task.status)) {
      detail = resultRun.verification.status === 'unavailable'
        ? 'The required reply checks could not be evaluated.'
        : `The result failed its reply checks. ${escapeHtml(resultRun.verification.passed)} of ${escapeHtml(resultRun.verification.total)} passed.`;
      if (finished) detail += ' Use again to start a new task with these instructions.';
      else if (task.status === 'awaiting_review') detail += ' Review will request changes.';
    }
    if (assignment && task.reviewError) detail += ` ${escapeHtml(task.reviewError)}`;
    const connectionHelp = /browser-only model/i.test(task.lastError || '')
      ? '<button type="button" class="secondary-button" data-task-local-model>Choose local AI connection</button>'
      : /provider returned no text/i.test(task.lastError || '')
        ? '<button type="button" class="secondary-button" data-view-target="providers">Review AI connection</button>'
      : task.lastError && /selected local AI connection is unavailable|selected local harness is not connected|choose a model in Connections/i.test(task.lastError)
        ? '<button type="button" class="secondary-button" data-view-target="providers">Choose AI connection</button>' : '';
    const expiresAt = Date.parse(task.approvalExpiresAt);
    const approvalExpired = waiting && Number.isFinite(expiresAt) && expiresAt <= Date.now();
    if (approvalExpired) detail = 'The previous approval expired. Request fresh approval to review and run this task.';
    const expiry = waiting && Number.isFinite(expiresAt) && !approvalExpired
      ? `<span>approval expires ${escapeHtml(new Date(expiresAt).toLocaleString())}</span>` : '';
    const mustInclude = savedTaskPhrases(task.verificationChecks?.mustInclude);
    const mustAvoid = savedTaskPhrases(task.verificationChecks?.mustAvoid);
    const checkCount = mustInclude.length + mustAvoid.length;
    const checkDetails = checkCount ? `<details class="task-instructions"><summary>Reply checks (${checkCount})</summary><p class="panel-copy">${assignment ? 'The submission must pass these literal phrase checks and independent review.' : 'Results must pass these literal phrase checks before chat delivery.'}</p>${mustInclude.length ? `<p>Must include: ${mustInclude.map(escapeHtml).join(' · ')}</p>` : ''}${mustAvoid.length ? `<p>Must avoid: ${mustAvoid.map(escapeHtml).join(' · ')}</p>` : ''}</details>` : '';
    const reviewApplies = task.review?.sourceRunId && task.review.sourceRunId === task.lastRunId;
    const assignmentReview = assignment ? `<details class="task-instructions task-assignment-review" data-task-review-details${openAssignmentReviews.has(task.id) || task.status === 'needs_changes' && !seenAssignmentReviews.has(task.id) ? ' open' : ''}>
      <summary>Outcome &amp; review</summary>
      <dl><div><dt>What counts as done</dt><dd>${escapeHtml(task.acceptanceCriteria || task.prompt)}</dd></div>
      ${task.lastOutput ? `<div><dt>Submitted result</dt><dd>${escapeHtml(task.lastOutput)}</dd></div>` : ''}
      ${resultRun?.verification?.total ? `<div><dt>Reply checks</dt><dd>${escapeHtml(resultRun.verification.passed)} of ${escapeHtml(resultRun.verification.total)} passed</dd></div>` : ''}
      ${reviewApplies && task.review.note ? `<div><dt>${task.review.verdict === 'needs_changes' ? 'Changes requested' : 'Reviewer’s note'}</dt><dd>${escapeHtml(task.review.note)}</dd></div>` : ''}
      </dl></details>` : '';
    const eligibleRun = assignment ? !(task.assignmentMode === 'open' && !task.agentId && task.status === 'offered') && (['offered', 'accepted', 'needs_changes', 'waiting_approval', 'paused', 'blocked'].includes(task.status) || (task.status === 'failed' && Boolean(task.acceptedAt))) : !limitReached && !['running', 'completed', 'cancelled'].includes(task.status);
    const canEdit = assignment ? ['offered', 'declined', 'awaiting_review'].includes(task.status) : !finished && task.webhook?.enabled !== true;
    const assignmentRunLabel = task.status === 'offered' ? 'Ask agent to accept & start'
      : task.status === 'paused' ? task.acceptedAt ? 'Resume accepted task' : 'Resume assignment'
        : task.status === 'blocked' ? 'Retry after fixing the issue'
          : task.status === 'waiting_approval' ? approvalExpired ? 'Request fresh approval' : 'Review & run once'
            : task.status === 'needs_changes' || task.status === 'failed' ? 'Run another attempt' : 'Run accepted task';
    const assignmentActions = assignment
      ? `${task.status === 'awaiting_review' ? `<button class="primary-button" data-task-review="${escapeHtml(task.id)}" data-task-source-run-id="${escapeHtml(task.lastRunId || '')}" data-task-reviewer-id="${escapeHtml(task.reviewerAgentId || '')}" ${pendingRun ? 'disabled' : ''}>${task.review?.verdict === 'running' ? 'Reviewing…' : 'Run independent review'}</button>` : ''}${eligibleRun ? `<button class="secondary-button" data-task-run="${escapeHtml(task.id)}" ${pendingRun ? 'disabled' : ''}>${pendingRun ? 'Running…' : assignmentRunLabel}</button>` : ''}${canEdit ? `<button class="secondary-button" data-task-edit="${escapeHtml(task.id)}" ${pendingRun ? 'disabled' : ''}>${task.status === 'awaiting_review' ? 'Change reviewer' : task.status === 'declined' ? 'Reassign or edit' : 'Edit'}</button>` : ''}${finished ? `<button class="secondary-button" data-task-copy="${escapeHtml(task.id)}">Use again</button>` : !['declined'].includes(task.status) ? `<button class="ghost-button" data-task-cancel="${escapeHtml(task.id)}">Stop</button>` : ''}`
      : `<button class="secondary-button" data-task-run="${escapeHtml(task.id)}" ${pendingRun || !eligibleRun ? 'disabled' : ''}>${pendingRun ? 'Running…' : approvalExpired ? 'Request fresh approval' : scheduledApproval ? 'Review scheduled run' : task.status === 'failed' ? 'Retry run' : 'Run now'}</button>${canEdit ? `<button class="secondary-button" data-task-edit="${escapeHtml(task.id)}" ${pendingRun || task.status === 'running' ? 'disabled' : ''}>Edit</button>` : ''}${finished ? `<button class="secondary-button" data-task-copy="${escapeHtml(task.id)}">Use again</button>` : `${task.triggerMode === 'webhook' ? task.webhook?.enabled ? `<button class="secondary-button" data-task-toggle="${escapeHtml(task.id)}" ${pendingRequest ? 'disabled' : ''} data-task-status="${task.status === 'running' ? 'paused' : 'running'}">${task.status === 'running' ? 'Turn off' : 'Turn on'}</button>` : '' : `<button class="secondary-button" data-task-toggle="${escapeHtml(task.id)}" ${pendingRequest ? 'disabled' : ''} data-task-status="${scheduleActive ? 'paused' : 'running'}">${scheduleActive ? 'Turn off' : 'Turn on'}</button>`}<button class="ghost-button" data-task-cancel="${escapeHtml(task.id)}">Stop</button>`}`;
    const kindLabel = assignment ? task.source === 'agent-link-board' ? 'Agent-proposed · open board' : task.source === 'agent-link' ? 'Agent-proposed assignment' : task.assignmentMode === 'open' ? 'Open board assignment' : 'Agent assignment' : task.triggerMode === 'webhook' ? 'Incoming webhook automation' : 'Scheduled automation';
    const proposer = task.createdByAgentId && (task.source === 'agent-link-board' || task.createdByAgentId !== task.agentId)
      ? agents.find(agent => agent.id === task.createdByAgentId) : null;
    const proposerMeta = proposer ? `<span>Proposed by ${escapeHtml(agentListLabel(proposer))}</span>` : '';
    const nextCheck = task.runAt && task.status === 'paused' ? '<span>Scheduled for ' + escapeHtml(new Date(task.runAt).toLocaleString()) + ' · paused</span>' : !assignment && task.triggerMode !== 'webhook' && task.status === 'running'
      && Number.isFinite(Date.parse(task.nextRunAt)) ? `<span>Next check ${escapeHtml(new Date(task.nextRunAt).toLocaleString())}</span>` : '';
    const followup = task.agentMayDelay ? '<span>Agent can delay a check</span>' : '';
    const linkedGoal = task.goalId ? [state.data?.settings?.activeGoal, ...(state.data?.settings?.goalHistory || [])]
      .find(goal => goal?.title && (goal.id || 'active-goal') === task.goalId) : null;
    const goalMeta = linkedGoal ? `<span class="task-goal-tag">Goal · ${escapeHtml(linkedGoal.title)} · ${escapeHtml(linkedGoal.status || 'active')}</span>` : '';
    const metadata = assignment
      ? `${goalMeta}${task.assignmentMode === 'open' ? task.agentId ? `<span>Claimed by ${escapeHtml(target?.name || 'Agent')}</span>` : '<span>Open board</span>' : `<span>Assigned to ${escapeHtml(target?.name || 'Missing agent')}</span>`}${task.assignmentMode === 'open' ? `<span>${task.requiredSpecialty ? `Specialty: ${escapeHtml(task.requiredSpecialty)}` : 'Any specialty'}</span>` : ''}${proposerMeta}<span>Review by ${escapeHtml(reviewer?.name || 'Unassigned')}</span><span>${escapeHtml(taskTokenLimit(task))}</span>${task.acceptedAt ? `<span>Accepted ${escapeHtml(new Date(task.acceptedAt).toLocaleString())}</span>` : ''}`
      : task.triggerMode === 'webhook'
        ? `${goalMeta}<span>${escapeHtml(taskRunLimit(task))}</span><span>Event-driven</span><span>${task.webhook?.pendingCount || 0} waiting</span><span>${escapeHtml(taskTokenLimit(task))}</span>`
        : `${goalMeta}<span>${escapeHtml(taskRunLimit(task))}</span><span>${escapeHtml(task.initiativeMode ? 'Agent chooses the next check' : task.dailyTime ? `Daily at ${task.dailyTime} (local)` : taskScheduleLabel(task.intervalSeconds))}</span>${nextCheck}${followup}<span>${task.retryCount || 0} / ${task.maxRetries || 0} retries</span><span>${escapeHtml(taskTokenLimit(task))}</span>`;
    const webhookSetup = taskWebhookSetups.get(task.id);
    const webhookDetails = !assignment && task.triggerMode === 'webhook' && webhookSetup
      ? `<details class="task-instructions task-webhook-setup" open><summary>One-time webhook key · save it now</summary><p>Endpoint: <code>${escapeHtml(`${window.location.origin}${webhookSetup.endpointPath}`)}</code></p><p>Authorization: <code>Bearer ${escapeHtml(webhookSetup.secret)}</code></p><p>Send a fresh timestamp and unique idempotency key with each JSON object. The event body is private local task input.</p><div class="provider-actions"><button class="secondary-button" data-task-webhook-copy="${escapeHtml(task.id)}">Copy setup</button><button class="ghost-button" data-task-webhook-hide="${escapeHtml(task.id)}">Hide key</button></div></details>` : '';
    const webhookActions = !assignment && !finished && task.triggerMode === 'webhook'
      ? `<button class="secondary-button" data-task-webhook="${escapeHtml(task.id)}">${task.webhook?.enabled ? 'Rotate key and show' : 'Turn on and show key'}</button>${task.webhook?.enabled ? `<button class="ghost-button" data-task-webhook-revoke="${escapeHtml(task.id)}">Revoke webhook</button>` : ''}` : '';
    const origin = (state.data.rooms || []).find(room => room.id === task.originRoomId && !room.archived);
    const chatLink = origin ? `<button type="button" class="text-button" data-action="open-assignment-chat" data-room-id="${escapeHtml(origin.id)}">Back to ${escapeHtml(origin.name)}</button>` : '';
    const deliveryStatus = (task.startConversations ? '<p>Can start group conversations</p>' : '') + (task.lastDelivery?.status === 'unavailable' ? `<p class="work-outcome">Chat delivery: ${escapeHtml(task.lastDelivery.reason)}</p>` : '');
    return `<article class="task-item ${assignment ? 'task-item-assignment' : 'task-item-automation'} ${task.assignmentMode === 'open' ? 'task-item-open-board' : ''}" data-task-id="${escapeHtml(task.id)}" data-status="${escapeHtml(task.status || 'paused')}"><div class="task-item-heading"><strong>${escapeHtml(task.name)}</strong><small>${kindLabel} · ${escapeHtml(status)}</small></div><p>${detail}</p><div class="task-meta">${metadata}${expiry}</div>${deliveryStatus}${renderTaskActionApprovals(task)}${assignmentReview}${!assignment || task.acceptanceCriteria ? `<details class="task-instructions"><summary>Instructions</summary><p>${escapeHtml(task.prompt)}</p></details>` : ''}${webhookDetails}${checkDetails}${window.HexiGridViewRenderers.taskHistoryHtml(task, state.data?.taskRuns, { includeLatest: !assignment })}<div class="provider-actions">${connectionHelp}${assignmentActions}${webhookActions}${chatLink}</div></article>`;
  }).join('') || (agents.length
    ? '<div class="empty-state"><strong>No work yet</strong><p>Offer a task to one agent, post it to the open board, or set up a recurring automation.</p></div>'
    : '<div class="empty-state"><strong>No work yet</strong><p>Create or connect an agent first. Then offer a focused assignment or schedule an automation.</p><button type="button" class="secondary-button" data-view-target="agents">Create or connect an agent</button></div>');
  const assignmentCards = [...cardsRoot.querySelectorAll('.task-item-assignment')];
  const automationCards = [...cardsRoot.querySelectorAll('.task-item-automation')];
  if (!tasks.length) {
    root.innerHTML = cardsRoot.innerHTML;
  } else {
    root.innerHTML = `<section class="task-board" aria-label="Agent assignment board. Scroll horizontally on narrow screens to view each stage." tabindex="0">
      <div class="task-lane" data-task-lane="waiting" data-empty-message="Offer an assignment or post one to the open board to make work available."><header><h4>Available</h4><span class="task-lane-count">0</span></header><p class="task-lane-empty">Offer an assignment or post one to the open board to make work available.</p><div class="task-lane-items"></div></div>
      <div class="task-lane" data-task-lane="active" data-empty-message="Accepted assignments appear here while an agent works on them."><header><h4>In progress</h4><span class="task-lane-count">0</span></header><p class="task-lane-empty">Accepted assignments appear here while an agent works on them.</p><div class="task-lane-items"></div></div>
      <div class="task-lane" data-task-lane="review" data-empty-message="Submitted results wait here for independent review."><header><h4>Needs review</h4><span class="task-lane-count">0</span></header><p class="task-lane-empty">Submitted results wait here for independent review.</p><div class="task-lane-items"></div></div>
      <div class="task-lane" data-task-lane="verified" data-empty-message="Verified assignments appear here after review is complete."><header><h4>Verified</h4><span class="task-lane-count">0</span></header><p class="task-lane-empty">Verified assignments appear here after review is complete.</p><div class="task-lane-items"></div></div>
      <div class="task-lane" data-task-lane="attention" data-empty-message="Paused, blocked, failed, declined, and approval-waiting assignments appear here."><header><h4>Needs attention</h4><span class="task-lane-count">0</span></header><p class="task-lane-empty">Paused, blocked, failed, declined, and approval-waiting assignments appear here.</p><div class="task-lane-items"></div></div>
      <details class="task-closed-assignments" hidden><summary>Closed assignments <span class="task-closed-count">0</span></summary><div class="task-closed-list"></div></details>
    </section><section class="task-automation-group" hidden><div class="task-automation-heading"><div><h4>Scheduled automations</h4><p>Recurring work stays separate from agent assignments.</p></div><span class="task-automation-count">0</span></div><div class="task-automation-list"></div><details class="task-automation-history" hidden><summary>Past automations <span class="task-automation-closed-count">0</span></summary><div class="task-automation-closed-list"></div></details></section>`;
    const laneTargets = Object.fromEntries([...root.querySelectorAll('.task-lane')].map(lane => [lane.dataset.taskLane, lane.querySelector('.task-lane-items')]));
    for (const card of assignmentCards) {
      const status = card.dataset.status;
      if (status === 'cancelled') root.querySelector('.task-closed-list').append(card);
      else if (['accepted', 'running', 'needs_changes'].includes(status)) laneTargets.active.append(card);
      else if (status === 'awaiting_review') laneTargets.review.append(card);
      else if (status === 'completed') laneTargets.verified.append(card);
      else if (status === 'offered') laneTargets.waiting.append(card);
      else laneTargets.attention.append(card);
    }
    const closedSection = root.querySelector('.task-closed-assignments');
    const closedCount = root.querySelectorAll('.task-closed-list .task-item').length;
    closedSection.hidden = closedCount === 0;
    closedSection.querySelector('.task-closed-count').textContent = String(closedCount);
    const automationGroup = root.querySelector('.task-automation-group');
    const activeAutomations = automationCards.filter(card => !['completed', 'cancelled'].includes(card.dataset.status));
    const pastAutomations = automationCards.filter(card => ['completed', 'cancelled'].includes(card.dataset.status));
    automationGroup.hidden = automationCards.length === 0;
    automationGroup.querySelector('.task-automation-count').textContent = String(activeAutomations.length);
    for (const card of activeAutomations) automationGroup.querySelector('.task-automation-list').append(card);
    const automationHistory = automationGroup.querySelector('.task-automation-history');
    automationHistory.hidden = pastAutomations.length === 0;
    automationHistory.querySelector('.task-automation-closed-count').textContent = String(pastAutomations.length);
    for (const card of pastAutomations) automationHistory.querySelector('.task-automation-closed-list').append(card);
  }
  filterTaskList();
  window.HexiGridHarnessJobUi?.render();
  window.HexiGridEvaluationsUi?.render();
}

async function taskRequest(id, action, extra) {
  const activeAction = ['run', 'review'].includes(action);
  if (activeAction && pendingTaskRuns.has(id)) return;
  if (activeAction) { pendingTaskRuns.add(id); renderTasks(); }
  let approval = false;
  let expectedRevision = extra?.expectedRevision ?? state.data?.tasks?.find(task => task.id === id)?.editRevision;
  try {
    const request = api(`/api/tasks/${id}/${action}`, { method: 'POST', ...(action === 'run' ? desktopRunOptions() : {}), body: JSON.stringify({ ...extra, expectedRevision }) });
    // Observe the server while the invocation is pending; this is state only,
    // never a second model request. A failed refresh cannot discard the run.
    request.catch(() => {});
    if (activeAction) await refresh().catch(() => {});
    showTaskHandoff(await request);
    await refresh();
  } catch (error) {
    await refresh().catch(() => {});
    // A cancelled invocation is an expected result, not a broken connection.
    if (activeAction && state.data?.tasks?.find(task => task.id === id)?.status === 'cancelled') return;
    expectedRevision = error.body?.editRevision ?? expectedRevision;
    approval = !extra?.approved && error.body?.approvalRequired && window.hexigridModal
      && await window.hexigridModal({ title: 'Approve task action?', message: error.message, accept: 'Approve once', danger: true });
    if (!approval) notify(action === 'run' && remoteTaskSession() && error.body?.code === 'HOST_UNAVAILABLE'
      ? 'Connection lost. Check Tasks on reconnect before starting another run.' : taskErrorMessage(error.message), true);
  } finally {
    if (activeAction) { pendingTaskRuns.delete(id); renderTasks(); }
  }
  if (approval) return taskRequest(id, action, { ...extra, expectedRevision, approved: true });
}

async function taskActionApprovalRequest(button) {
  const taskId = button.dataset.taskId;
  const approvalId = button.dataset.taskApprovalId;
  const decision = button.dataset.taskActionApproval;
  const task = state.data?.tasks?.find(item => item.id === taskId);
  const request = task?.actionApprovals?.find(item => item.id === approvalId);
  if (!task || !request || button.disabled) return;
  const endpoint = `/api/tasks/${encodeURIComponent(taskId)}/action-approvals/${encodeURIComponent(approvalId)}`;
  button.disabled = true;
  try {
    if (decision === 'review') {
      const result = await api(endpoint);
      taskApprovalInputs.set(approvalId, result.input);
      if (button.closest('#messageList')) return renderRooms();
      renderTasks();
      return;
    }
    if (decision === 'choose-folder') {
      const picker = window.hexigridDesktop?.chooseProjectDirectory;
      const folder = picker
        ? (await picker())?.directory
        : typeof userInput === 'function'
          ? await userInput('Choose a project folder', 'Folder path on this computer', taskApprovalFolders.get(approvalId) || request.folder || '')
          : null;
      if (typeof folder === 'string' && folder.trim()) {
        taskApprovalFolders.set(approvalId, folder.trim());
        if (button.closest('#messageList')) return renderRooms();
        renderTasks();
      }
      return;
    }
    await api(endpoint, { method: 'POST', body: JSON.stringify({ decision, folder: taskApprovalFolders.get(approvalId) || request.folder || '' }) });
    taskApprovalFolders.delete(approvalId);
    taskApprovalInputs.delete(approvalId);
    await refresh();
    if (decision === 'deny') notify('Action declined. The agent stopped that step.', true);
    else notify(decision === 'once' ? 'Action approved once.' : decision === 'task' ? 'Action approved for this task.' : 'Task permission revoked.');
  } catch (error) { notify(error.message, true); }
  finally { button.disabled = false; }
}

async function taskWebhookRequest(id, revoke = false) {
  if (revoke) {
    const accepted = window.hexigridModal && await window.hexigridModal({ title: 'Revoke this webhook?',
      message: 'Future deliveries will stop and queued events will be cleared. A task run that already started is allowed to finish.', accept: 'Revoke webhook', danger: true });
    if (!accepted) return;
  }
  try {
    const result = await api(`/api/tasks/${id}/webhook`, { method: revoke ? 'DELETE' : 'POST', ...(revoke ? {} : { body: JSON.stringify({}) }) });
    if (revoke) taskWebhookSetups.delete(id);
    else taskWebhookSetups.set(id, result);
    await refresh();
    if (!revoke) notify('The one-time key is shown on the task card. Save it now or rotate it to create another key.');
    else notify('Webhook revoked.');
    return true;
  } catch (error) {
    notify(error.message, true);
    await refresh().catch(() => {});
    return false;
  }
}

document.querySelector('#taskForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (taskFormSaving) return;
  taskFormSaving = true;
  for (const field of taskFormFieldElements()) field.disabled = true;
  document.querySelector('#taskSubmit').disabled = true;
  document.querySelector('#taskEditCancel').disabled = true;
  try {
    const editId = editingTaskId;
    const kind = document.querySelector('#taskKind')?.value || 'automation';
    const assignment = kind === 'assignment';
    const assignmentMode = assignment ? document.querySelector('#taskAssignmentMode').value : 'direct';
    const openBoard = assignment && assignmentMode === 'open';
    const existingTask = editId ? state.data?.tasks?.find(task => task.id === editId) : null;
    const webhookMode = !assignment && (editId ? existingTask?.triggerMode === 'webhook' : document.querySelector('#taskWebhookMode')?.checked === true);
    const reviewerOnlyEdit = assignment && existingTask?.status === 'awaiting_review';
    const intervalSeconds = assignment || webhookMode ? 0 : taskScheduleSeconds();
    const assignmentFields = assignment
      ? { assignmentMode, agentId: openBoard ? null : document.querySelector('#taskAgent').value, requiredSpecialty: openBoard ? document.querySelector('#taskBoardSpecialty').value : '' }
      : { agentId: document.querySelector('#taskAgent').value };
    const maxTokensPerRunValue = document.querySelector('#taskMaxTokensPerRun').value.trim();
    const initiativeMode = !assignment && !webhookMode && document.querySelector('#taskSchedule').value === 'initiative';
    const agentMayDelay = intervalSeconds > 0 && !initiativeMode && document.querySelector('#taskSchedule').value !== 'daily-time' && document.querySelector('#taskAgentMayDelay')?.checked === true;
    const body = reviewerOnlyEdit ? { reviewerAgentId: document.querySelector('#taskReviewer').value } : {
      ...(editId ? (existingTask?.kind === 'assignment' ? assignmentFields : { status: 'paused' }) : { ...assignmentFields, kind }),
      ...(!assignment && taskChatDeliveryAvailable === true ? { deliveryRoomId: document.querySelector('#taskDeliveryRoom')?.value || '' } : {}),
      ...(!assignment && !webhookMode ? { dailyTime: document.querySelector('#taskSchedule').value === 'daily-time' ? document.querySelector('#taskDailyTime').value : '' } : {}),
      ...(editId ? { goalId: document.querySelector('#taskGoalId').value } : document.querySelector('#taskGoalId').value ? { goalId: document.querySelector('#taskGoalId').value } : {}),
      ...(!editId && webhookMode ? { triggerMode: 'webhook' } : {}),
      ...(!editId && intervalSeconds > 0 ? { startOnSave: true } : {}),
      ...(!editId && assignment && draftTaskOriginRoomId ? { originRoomId: draftTaskOriginRoomId, originProjectId: draftTaskOriginProjectId } : {}),
      ...(assignment ? { reviewerAgentId: document.querySelector('#taskReviewer').value } : {}),
      name: document.querySelector('#taskName').value,
      prompt: document.querySelector('#taskPrompt').value,
      verificationChecks: { mustInclude: taskCheckLines('taskMustInclude'), mustAvoid: taskCheckLines('taskMustAvoid') },
      ...(assignment ? { acceptanceCriteria: document.querySelector('#taskAcceptanceCriteria')?.value || '' } : {}),
      intervalSeconds, maxRuns: assignment ? 1 : webhookMode ? 0 : intervalSeconds === 0 ? 1 : Number(document.querySelector('#taskMaxRuns').value),
      ...(agentMayDelay || existingTask?.agentMayDelay ? { agentMayDelay } : {}),
      ...((initiativeMode && document.querySelector('#taskConversation')?.checked && !document.querySelector('#taskConversationField')?.hidden)
        ? { startConversations:true } : existingTask?.startConversations ? { startConversations:false } : {}),
      ...(initiativeMode || existingTask?.initiativeMode ? { initiativeMode } : {}),
      maxRetries: assignment ? 0 : Number(document.querySelector('#taskMaxRetries').value),
      maxTokensPerRun: maxTokensPerRunValue ? Number(maxTokensPerRunValue) : null
    };
    if (editId) body.expectedRevision = editingTaskRevision;
    const result = await api(editId ? `/api/tasks/${editId}` : '/api/tasks', { method: editId ? 'PATCH' : 'POST', body: JSON.stringify(body) });
    if (!editId) draftTaskOriginRoomId = '';
    if (!editId && webhookMode) {
      const enabled = await taskWebhookRequest(result.task.id);
      document.querySelector('#taskFeedback').textContent = enabled
        ? 'On. Copy the one-time key from this task to the app that sends requests.'
        : 'Task saved. Check the task before trying again. Use its key button if setup is incomplete.';
      return;
    }
    if (editId) { cancelTaskEdit({ saved: true }); document.querySelector('#taskFeedback').textContent = existingTask?.kind === 'assignment' ? 'Assignment updated. Its previous run history is retained.' : 'Changes saved. The task stays off until you turn it on.'; }
    else document.querySelector('#taskFeedback').textContent = assignment ? openBoard
      ? 'Posted to the open board. Matching linked agents can claim it; the result still needs independent review.'
      : 'Offered to the agent. It stays idle until accepted, and its result needs independent review.'
      : !body.startOnSave ? 'Saved. Choose Run now when you’re ready.'
      : result?.task?.status !== 'running' ? 'Saved but off. Choose Turn on on the task.'
      : result.task.nextRunAt ? `On. Next check ${new Date(result.task.nextRunAt).toLocaleString()}.` : 'On. Choose Turn off to pause.';
    await refresh();
  } catch (error) {
    if (error.body?.staleTask) await refresh().catch(() => {});
    document.querySelector('#taskFeedback').textContent = error.body?.staleTask
      ? 'This task changed. Copy any unsaved text, cancel this edit and reopen the latest version.' : error.message;
  }
  finally {
    taskFormSaving = false;
    for (const field of taskFormFieldElements()) field.disabled = false;
    document.querySelector('#taskSubmit').disabled = false;
    document.querySelector('#taskEditCancel').disabled = false;
    updateTaskSchedule();
    taskEditStanding();
  }
});

document.addEventListener('click', async (event) => {
  const target = event.target.closest('[data-task-action-approval],[data-task-edit],[data-task-edit-cancel],[data-task-local-model],[data-task-from-goal],[data-task-from-chat],[data-control-action="refresh-tasks"],[data-task-run],[data-task-review],[data-task-toggle],[data-task-cancel],[data-task-copy],[data-task-webhook],[data-task-webhook-revoke],[data-task-webhook-copy],[data-task-webhook-hide]');
  if (!target) return;
  if (target.dataset.taskActionApproval) return taskActionApprovalRequest(target);
  if (target.dataset.taskEditCancel !== undefined) return cancelTaskEdit();
  if (target.dataset.taskLocalModel !== undefined) {
    if (typeof setConnectionKind === 'function') setConnectionKind('local');
    if (typeof showView === 'function') showView('providers');
    return;
  }
  if (target.dataset.taskFromGoal !== undefined) return draftTaskFromGoal();
  if (target.dataset.taskFromChat !== undefined) return draftTaskFromChat();
  if (target.dataset.controlAction === 'refresh-tasks') return Promise.all([refresh(), checkTaskScheduleCapabilities(true)]);
  if (target.dataset.taskWebhook) return taskWebhookRequest(target.dataset.taskWebhook);
  if (target.dataset.taskWebhookRevoke) return taskWebhookRequest(target.dataset.taskWebhookRevoke, true);
  if (target.dataset.taskWebhookCopy) {
    const setup = taskWebhookSetups.get(target.dataset.taskWebhookCopy);
    if (!setup) return notify('The one-time key is no longer in this app session. Rotate it to create a new key.', true);
    try { await navigator.clipboard.writeText(taskWebhookSetupText(setup)); notify('Webhook setup copied.'); }
    catch { notify('Clipboard access failed. The one-time key is still visible on the task card.', true); }
    return;
  }
  if (target.dataset.taskWebhookHide) {
    taskWebhookSetups.delete(target.dataset.taskWebhookHide);
    renderTasks();
    return;
  }
  if (target.dataset.taskRun) return taskRequest(target.dataset.taskRun, 'run');
  if (target.dataset.taskReview) return taskRequest(target.dataset.taskReview, 'review', {
    sourceRunId: target.dataset.taskSourceRunId, reviewerAgentId: target.dataset.taskReviewerId
  });
  if (target.dataset.taskCancel) return taskRequest(target.dataset.taskCancel, 'cancel');
  if (target.dataset.taskCopy || target.dataset.taskEdit) {
    if (taskFormSaving) return;
    if (editingTaskId) { document.querySelector('#taskFeedback').textContent = 'Save or cancel editing before opening another task.'; return; }
    const task = state.data?.tasks?.find((item) => item.id === (target.dataset.taskEdit || target.dataset.taskCopy));
    if (!task) return;
    if (target.dataset.taskEdit) {
      if (pendingTaskRuns.has(task.id) || ['running', 'completed', 'cancelled'].includes(task.status)) return;
      taskDraftBeforeEdit = Object.fromEntries(taskFormFieldElements().map(field => [field.id, field.type === 'checkbox' ? field.checked : field.value]));
      editingTaskId = task.id;
      editingTaskRevision = task.editRevision;
    } else { draftTaskOriginRoomId = ''; document.querySelector('#taskGoalId').value = ''; }
    if (document.querySelector('#taskKind')) document.querySelector('#taskKind').value = task.kind === 'assignment' ? 'assignment' : 'automation';
    if (document.querySelector('#taskWebhookMode')) document.querySelector('#taskWebhookMode').checked = task.triggerMode === 'webhook';
    if (document.querySelector('#taskAssignmentMode')) document.querySelector('#taskAssignmentMode').value = task.assignmentMode === 'open' ? 'open' : 'direct';
    document.querySelector('#taskAgent').value = task.agentId || '';
    renderTasks();
    if (document.querySelector('#taskDeliveryRoom')) document.querySelector('#taskDeliveryRoom').value = task.deliveryRoomId || '';
    renderTasks();
    const currentGoal = state.data?.settings?.activeGoal;
    const currentGoalId = currentGoal?.id || 'active-goal';
    document.querySelector('#taskGoalId').value = target.dataset.taskEdit ? task.goalId || ''
      : task.goalId && currentGoal?.title && task.goalId === currentGoalId && (currentGoal.status || 'active') === 'active' ? task.goalId : '';
    taskEditStanding();
    document.querySelector('#taskName').value = task.name;
    document.querySelector('#taskPrompt').value = task.prompt;
    const acceptanceField = document.querySelector('#taskAcceptanceCriteria');
    if (acceptanceField) acceptanceField.value = task.acceptanceCriteria || '';
    document.querySelector('#taskMustInclude').value = savedTaskPhrases(task.verificationChecks?.mustInclude).join('\n');
    document.querySelector('#taskMustAvoid').value = savedTaskPhrases(task.verificationChecks?.mustAvoid).join('\n');
    if (document.querySelector('#taskBoardSpecialty')) document.querySelector('#taskBoardSpecialty').value = task.requiredSpecialty || '';
    if (document.querySelector('#taskReviewer')) document.querySelector('#taskReviewer').value = task.reviewerAgentId || '';
    document.querySelector('#taskConversation').checked = task.startConversations === true;
    const seconds = task.intervalSeconds || 0;
    document.querySelector('#taskSchedule').value = task.initiativeMode ? 'initiative' : task.dailyTime ? 'daily-time' : [0, 900, 3600, 86400].includes(seconds) ? String(seconds) : 'custom';
    if (document.querySelector('#taskDailyTime')) document.querySelector('#taskDailyTime').value = task.dailyTime || '09:00';
    document.querySelector('#taskInterval').value = seconds ? seconds % 60 === 0 ? seconds / 60 : seconds : 60;
    document.querySelector('#taskIntervalUnit').value = seconds && seconds % 60 !== 0 ? '1' : '60';
    document.querySelector('#taskMaxRuns').value = task.maxRuns ?? 10;
    document.querySelector('#taskMaxRetries').value = task.maxRetries || 0;
    document.querySelector('#taskMaxTokensPerRun').value = task.maxTokensPerRun ?? '';
    if (document.querySelector('#taskAgentMayDelay')) document.querySelector('#taskAgentMayDelay').checked = task.agentMayDelay === true;
    updateTaskSchedule();
    updateTaskSchedule(); taskEditStanding();
    document.querySelector('#taskFeedback').textContent = editingTaskId ? task.kind === 'assignment' ? 'Update the offer audience or reviewer. Its run history stays with this task.' : 'Editing keeps this task off. You can turn it on after saving.' : task.kind === 'assignment' ? task.assignmentMode === 'open' ? 'Loaded an open-board assignment draft. Review its specialty and independent reviewer before posting.' : 'Loaded a new assignment draft. Choose the assigned and review agents before offering it.' : 'Review the copy before saving. The original task and its history stay unchanged.';
    document.querySelector('#taskName').focus({ preventScroll: true });
    document.querySelector('#taskForm').scrollIntoView({ block: 'start', behavior: 'smooth' });
    return;
  }
  if (!target.dataset.taskToggle) return;
  const expectedRevision = state.data?.tasks?.find(task => task.id === target.dataset.taskToggle)?.editRevision;
  const startOptions = target.dataset.taskStatus === 'running' ? desktopRunOptions() : {};
  try {
    showTaskHandoff(await api(`/api/tasks/${target.dataset.taskToggle}`, { method: 'PATCH', ...startOptions, body: JSON.stringify({ status: target.dataset.taskStatus, expectedRevision }) }));
    await refresh();
  } catch (error) {
    if (error.body?.approvalRequired && window.hexigridModal && await window.hexigridModal({ title: 'Approve starting this task?', message: error.message, accept: 'Approve once', danger: true })) {
      try {
        showTaskHandoff(await api(`/api/tasks/${target.dataset.taskToggle}`, { method: 'PATCH', ...startOptions, body: JSON.stringify({ status: target.dataset.taskStatus, expectedRevision: error.body.editRevision ?? expectedRevision, approved: true }) }));
        await refresh();
      } catch (approvedError) { notify(approvedError.message, true); }
    } else notify(error.message, true);
  }
});

document.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-control-action="emergency-stop"]');
  if (!button) return;
  event.stopImmediatePropagation();
  if (standaloneTaskView() && button.closest('#view-tasks')) {
    const accepted = await window.hexigridModal?.({ title: 'Pause all tasks?', message: 'Stop current task runs and pause schedules on this device. You can resume them individually.', accept: 'Pause all tasks' });
    if (accepted) try {
      const { pausedTasks } = await api('/api/tasks/pause-all', { method:'POST', body:'{}' });
      await refresh();
      notify(pausedTasks ? `Paused ${pausedTasks} task${pausedTasks === 1 ? '' : 's'}.` : 'No active tasks.');
    } catch (error) { notify(error.message, true); }
    return;
  }
  const accepted = window.hexigridModal && await window.hexigridModal({ title: 'Stop all autonomous work?', message: 'This pauses tasks and automatic memory learning, cancels active replies and tool jobs, stops managed Runners, and ends computer access and live calls. Nothing is deleted. Resume only the work and access you want afterward.', accept: 'Stop everything', danger: true });
  if (!accepted) return;
  try {
    const result = await api('/api/emergency/stop', { method: 'POST', body: JSON.stringify({}) });
    notify(`Work stopped: ${result.pausedTasks} task(s) paused. Computer access and calls ended; automatic memory learning paused.`);
    await refresh();
  } catch (error) { notify(error.message, true); }
}, true);
