import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { handleTaskRequest } from '../lib/task-routes.mjs';

const source = await fs.readFile(new URL('../public/task-ui.js', import.meta.url), 'utf8');
const rendererSource = await fs.readFile(new URL('../public/view-renderers.js', import.meta.url), 'utf8');
const rosterSource = await fs.readFile(new URL('../public/agent-ui.js', import.meta.url), 'utf8');
const shellSource = await fs.readFile(new URL('../public/app.js', import.meta.url), 'utf8');
const rosterLabels = shellSource.match(/^const status(?:Label|Class) = .*;$/gm);
assert.equal(rosterLabels?.length, 2);
function ui() {
  const elements = new Map(), clicks = [], calls = [];
  function element(id) {
    if (!elements.has(id)) elements.set(id, { id: id.slice(1), value: '', type: ['#taskWebhookMode', '#taskAgentMayDelay'].includes(id) ? 'checkbox' : 'text', checked: false, textContent: '', listeners: {}, classList: { toggle() {} }, addEventListener(type, cb) { this.listeners[type] = cb; }, querySelector(selector) { return element(selector); }, querySelectorAll() { return []; }, focus() {}, scrollIntoView() {} });
    return elements.get(id);
  }
  element('#taskSchedule').value = '0'; element('#taskInterval').value = '60'; element('#taskIntervalUnit').value = '60';
  element('#taskMaxRuns').value = '10'; element('#taskMaxRetries').value = '0'; element('#taskMaxTokensPerRun').value = '';
  const root = element('#taskList');
  element('#taskStatusFilter').value = 'all';
  element('#taskStatusFilter').insertAdjacentHTML = (_, html) => { element('#taskStatusFilter').optionsHtml = html; };
  element('#taskFilterResult').append = button => { element('#taskFilterResult').button = button; };
  element('#taskList .task-closed-assignments').dataset = {};
  element('.task-automation-history').dataset = {};
  const lanes = ['waiting', 'active', 'review', 'verified', 'attention'];
  let boardHtml = '';
  const mounted = new Map();
  const mount = selector => ({ append(card) {
    if (!mounted.has(selector)) mounted.set(selector, []);
    mounted.get(selector).push(card);
  } });
  Object.defineProperty(root, 'innerHTML', {
    set(value) { boardHtml = value; mounted.clear(); },
    get() { return boardHtml + [...mounted.values()].flat().map(card => card.html).join(''); }
  });
  root.querySelectorAll = selector => selector === '.task-lane'
    ? lanes.map(lane => ({ dataset: { taskLane: lane }, querySelector: () => mount(lane) }))
    : mounted.get(selector.split(' ')[0]) || [];
  root.querySelector = selector => selector.endsWith('-list') ? mount(selector) : element(selector);
  const automation = element('.task-automation-group');
  automation.querySelector = root.querySelector;
  element('.task-automation-history').querySelector = root.querySelector;
  const createElement = tag => tag === 'button' ? element('button') : ({ innerHTML: '', querySelectorAll(selector) {
    return [...this.innerHTML.matchAll(/<article class="task-item ([^"]+)" data-task-id="[^"]+" data-status="([^"]+)">[\s\S]*?<\/article>/g)]
      .filter(match => match[1].split(' ').includes(selector.slice(1)))
      .map(match => ({ html: match[0], dataset: { status: match[2] } }));
  } });
  const context = { document: { querySelector: element, querySelectorAll: () => [], createElement, getElementById: id => element('#' + id), addEventListener: (type, cb) => { if (type === 'click') clicks.push(cb); } },
    state: { data: { agents: [{ id: 'agent-a', name: 'A' }, { id: 'agent-b', name: 'B' }], tasks: [] } },
    api: async (path, options) => { calls.push({ path, method: options.method, body: JSON.parse(options.body) }); }, refresh: async () => {}, notify: () => {}, window: { addEventListener() {} },
    escapeHtml: (value) => String(value).replaceAll('<', '&lt;'), agentListLabel: (agent) => agent.name, $: element,
    modelInfo: () => null };
  vm.runInNewContext(rendererSource, context);
  vm.runInNewContext(rosterLabels.join('\n'), context);
  vm.runInNewContext(rosterSource, context);
  vm.runInNewContext(source, context);
  return { context, element, calls, clicks };
}

test('chat instructions draft a direct assignment without sending or saving', () => {
  const qa = ui();
  const views = [];
  qa.context.showView = view => views.push(view);
  qa.context.renderTasks = () => {};
  const room = { id: 'room-a', name: 'Project Chat' };
  qa.context.state.data.rooms = [room];
  qa.context.activeRoom = () => room;
  qa.element('#chatInput').value = 'Created by Sol 6.2 (QA). Review the notes.';
  qa.element('#taskWebhookMode').checked = true;
  qa.context.draftTaskFromChat();
  assert.deepEqual(views, ['tasks']);
  assert.equal(qa.element('#taskPrompt').value, qa.element('#chatInput').value);
  assert.equal(qa.element('#taskKind').value, 'assignment');
  assert.equal(qa.element('#taskWebhookMode').checked, false);
  assert.equal(qa.element('#taskChatOrigin').hidden, false);
  assert.equal(qa.element('#taskChatOriginText').textContent, 'Linked chat: Project Chat');
  qa.element('#chatInput').value = 'Do not replace the existing draft.';
  qa.context.draftTaskFromChat();
  assert.match(qa.element('#taskPrompt').value, /Review the notes/);
  qa.element('#taskChatOriginRemove').listeners.click();
  assert.equal(qa.element('#taskChatOrigin').hidden, true);
  assert.match(qa.element('#taskPrompt').value, /Review the notes/);
  assert.equal(qa.calls.length, 0);
});

test('changing the reviewer sends only the reviewer and leaves accepted criteria intact', async () => {
  const qa = ui();
  qa.context.state.data.tasks = [{ id: 'task-a', kind: 'assignment', status: 'awaiting_review',
    name: 'QA assignment', prompt: 'Write a checklist.', acceptanceCriteria: 'Include the file path.',
    agentId: 'agent-a', reviewerAgentId: 'agent-b' }];
  vm.runInNewContext("editingTaskId = 'task-a'", qa.context);
  qa.element('#taskKind').value = 'assignment';
  qa.element('#taskReviewer').value = 'agent-b';
  qa.element('#taskAcceptanceCriteria').value = 'Include the file path.';
  await qa.element('#taskForm').listeners.submit({ preventDefault() {} });
  assert.deepEqual(qa.calls, [{ path: '/api/tasks/task-a', method: 'PATCH', body: { reviewerAgentId: 'agent-b' } }]);
});

test('attention and multi-word search narrow the board together and clear in one action', () => {
  const { context, element } = ui();
  const status = element('#taskStatusFilter');
  assert.match(status.optionsHtml, /value="attention"/);
  const cards = ['blocked', 'failed', 'completed'].map((status, index) => ({
    dataset: { status, taskId: 'report-' + index },
    closest: selector => selector === '[data-task-lane="attention"]' && index < 2,
    querySelectorAll: () => [{ textContent: 'Budget' }, { textContent: index === 1 ? 'Morgan' : 'Sol' }],
  }));
  const lane = element('verified');
  lane.querySelectorAll = () => [cards[2]];
  context.document.querySelectorAll = selector => selector === '#taskList .task-item' ? cards : [lane];
  status.value = 'attention';
  status.listeners.change();
  assert.deepEqual(cards.map(card => card.hidden), [false, false, true]);
  assert.equal(lane.hidden, true);
  element('#taskSearch').value = '  SOL  budget report- ';
  element('#taskSearch').listeners.input();
  assert.deepEqual(cards.map(card => card.hidden), [false, true, true]);
  assert.match(element('#taskFilterResult').textContent, /1 of 3/);
  element('#taskFilterResult').button.listeners.click();
  assert.deepEqual(cards.map(card => card.hidden), [false, false, false]);
  assert.equal(lane.hidden, false);
  assert.equal(element('#taskFilterResult').textContent, '');
});

test('search reveals past work and restores sections that started collapsed', () => {
  const { context, element } = ui();
  const closed = element('#taskList .task-closed-assignments');
  const group = element('#taskList .task-automation-group');
  const history = element('.task-automation-history');
  history.open = true;
  closed.querySelectorAll = group.querySelectorAll = () => [{ hidden: false }];
  element('#taskStatusFilter').value = 'cancelled';
  context.filterTaskList();
  assert.equal(closed.open, true);
  assert.equal(history.open, true);
  context.clearTaskFilters();
  assert.equal(closed.open, false);
  assert.equal(history.open, true);
});

test('opening a task reveals and focuses its exact card despite active filters', () => {
  const qa = ui();
  const actions = [], disclosure = { open: false };
  qa.context.state.data.tasks = [{ id: 'task-a' }];
  qa.context.showView = view => actions.push(view);
  qa.context.filterTaskList = () => actions.push('filter');
  qa.context.requestAnimationFrame = callback => callback();
  qa.context.CSS = { escape: value => value };
  qa.element('#taskSearch').value = 'other work';
  qa.element('#taskStatusFilter').value = 'offered';
  const card = qa.element('#taskList [data-task-id="task-a"]');
  card.closest = () => disclosure;
  card.focus = () => actions.push('focus');
  card.scrollIntoView = () => actions.push('scroll');
  qa.context.openTaskCard('task-a');
  assert.deepEqual(actions, ['tasks', 'filter', 'focus', 'scroll']);
  assert.equal(qa.element('#taskSearch').value, '');
  assert.equal(qa.element('#taskStatusFilter').value, 'all');
  assert.equal(disclosure.open, true);
});

test('task card links only to its active originating chat', () => {
  const qa = ui();
  const room = { id: 'room-a', name: '<Project>' };
  qa.context.state.data.rooms = [room, { id: 'room-b', name: 'Unrelated' }];
  qa.context.state.data.tasks = [{ id: 'task-a', kind: 'assignment', originRoomId: room.id, status: 'completed' }];
  qa.context.renderTasks();
  assert.match(qa.element('#taskList').innerHTML, /data-room-id="room-a">Back to &lt;Project>/);
  assert.doesNotMatch(qa.element('#taskList').innerHTML, /room-b|Unrelated/);
  room.archived = true;
  qa.context.renderTasks();
  assert.doesNotMatch(qa.element('#taskList').innerHTML, /open-assignment-chat/);
});

test('one-time form sends a bounded single run and recurring presets use real seconds', async () => {
  const qa = ui(); qa.element('#taskAgent').value = 'agent-b'; qa.element('#taskPrompt').value = 'Check local notes';
  await qa.element('#taskForm').listeners.submit({ preventDefault() {} });
  assert.equal(qa.calls[0].body.intervalSeconds, 0); assert.equal(qa.calls[0].body.maxRuns, 1);
  assert.equal(qa.element('#taskRepeatOptions').hidden, true);
  assert.equal(qa.element('#taskAgentMayDelay').disabled, true);
  qa.element('#taskSchedule').value = '3600'; qa.context.updateTaskSchedule();
  assert.equal(qa.element('#taskRepeatOptions').hidden, false); assert.equal(qa.element('#taskInterval').disabled, true);
  qa.element('#taskAgentMayDelay').checked = true;
  await qa.element('#taskForm').listeners.submit({ preventDefault() {} });
  assert.equal(qa.calls[1].body.intervalSeconds, 3600); assert.equal(qa.calls[1].body.maxRuns, 10);
  assert.equal(qa.calls[1].body.agentMayDelay, true);
  qa.element('#taskSchedule').value = 'initiative';
  qa.element('#taskSchedule').listeners.change({ target: qa.element('#taskSchedule') });
  assert.equal(qa.element('#taskMaxRuns').value, '0');
  await qa.element('#taskForm').listeners.submit({ preventDefault() {} });
  assert.equal(qa.calls[2].body.initiativeMode, true);
  assert.equal(qa.calls[2].body.maxRuns, 0);
  assert.equal(qa.calls[2].body.agentMayDelay, undefined);
  qa.element('#taskSchedule').value = 'custom'; qa.element('#taskInterval').value = '2'; qa.element('#taskIntervalUnit').value = '3600';
  qa.context.updateTaskSchedule(); assert.equal(qa.context.taskScheduleSeconds(), 7200); assert.equal(qa.element('#taskInterval').max, '24');
});

test('headless task action approvals appear with once and task-scoped choices', () => {
  const qa = ui();
  qa.context.state.data.tasks = [{ id: 'task-a', kind: 'automation', agentId: 'agent-a', name: 'Autonomous work', prompt: 'Inspect a project', status: 'running',
    actionApprovals: [{ id: 'approval-a', kind: 'chat-mcp', status: 'pending', agentId: 'agent-a', context: 'Project tools · read file', expiresAt: new Date(Date.now() + 60_000).toISOString() }] }];
  qa.context.renderTasks();
  const html = qa.element('#taskList').innerHTML;
  assert.match(html, /needs permission/);
  assert.match(html, /Review arguments/);
  assert.match(html, /Approve once/);
  assert.match(html, /Allow for this task/);
  assert.match(html, /Decline/);
});

test('save schedule turns it on in one request and shows the next check and off control', async () => {
  const qa = ui();
  qa.element('#taskKind').value = 'automation';
  qa.element('#taskAgent').value = 'agent-b';
  qa.element('#taskSchedule').value = 'daily-time';
  qa.element('#taskDailyTime').value = '07:30';
  qa.element('#taskPrompt').value = 'Send my morning summary.';
  qa.context.updateTaskSchedule();
  assert.equal(qa.element('#taskSubmit').textContent, 'Save schedule');
  qa.context.api = async (path, options) => {
    const body = JSON.parse(options.body);
    qa.calls.push({ path, body });
    const task = {...body, id:'morning',status:'running',nextRunAt:'2030-01-01T07:30:00Z'};
    qa.context.state.data.tasks = [task];
    return {task};
  };
  await qa.element('#taskForm').listeners.submit({preventDefault(){}});
  assert.equal(qa.calls.length, 1);
  assert.equal(qa.calls[0].body.startOnSave, true);
  assert.equal(qa.calls[0].body.dailyTime, '07:30');
  assert.match(qa.element('#taskFeedback').textContent, /On. Next check/);
  qa.context.renderTasks();
  assert.match(qa.element('#taskList').innerHTML, /data-task-status="paused">Turn off/);
});

test('event-driven automation creates an unlimited webhook task and provisions its one-time key', async () => {
  const qa = ui();
  qa.element('#taskAgent').value = 'agent-b'; qa.element('#taskPrompt').value = 'Summarize each incoming issue.';
  qa.element('#taskWebhookMode').checked = true;
  qa.context.api = async (path, options) => {
    const call = { path, method: options.method, body: options.body ? JSON.parse(options.body) : {} };
    qa.calls.push(call);
    if (path === '/api/tasks') return { task: { id: 'task-webhook' } };
    return { task: { id: 'task-webhook', webhook: { enabled: true } }, secret: 'hxt_' + 'a'.repeat(43), endpointPath: '/hooks/tasks/task-webhook' };
  };
  await qa.element('#taskForm').listeners.submit({ preventDefault() {} });
  assert.equal(qa.calls[0].path, '/api/tasks');
  assert.equal(qa.calls[0].body.triggerMode, 'webhook');
  assert.equal(qa.calls[0].body.intervalSeconds, 0);
  assert.equal(qa.calls[0].body.maxRuns, 0);
  assert.equal(qa.calls[1].path, '/api/tasks/task-webhook/webhook');
  assert.equal(qa.calls[1].method, 'POST');
  assert.match(qa.element('#taskFeedback').textContent, /one-time key/);
});

test('a shared-goal draft retains the token ceiling and submits it only on Save', async () => {
  const qa = ui();
  qa.element('#taskAgent').value = 'agent-a';
  qa.element('#taskPrompt').value = 'Check the current source';
  qa.element('#taskMaxTokensPerRun').value = '2400';
  await qa.element('#taskForm').listeners.submit({ preventDefault() {} });
  assert.equal(qa.calls[0].body.maxTokensPerRun, 2400);
  qa.context.state.data.settings = { activeGoal: { title: 'Review a new goal' } };
  qa.element('#taskPrompt').value = '';
  qa.element('#taskMaxTokensPerRun').value = '1800';
  qa.context.draftTaskFromGoal();
  qa.context.renderTasks();
  assert.equal(qa.element('#taskMaxTokensPerRun').value, '1800');
  assert.equal(qa.element('#taskGoalId').value, 'active-goal');
  assert.equal(qa.calls.length, 1);
  await qa.element('#taskForm').listeners.submit({ preventDefault() {} });
  assert.equal(qa.calls[1].body.maxTokensPerRun, 1800);
  assert.equal(qa.calls[1].body.goalId, 'active-goal');
  assert.equal(qa.calls[1].body.agentId, 'agent-a');
});

test('empty task list points to the task form or agent setup as appropriate', () => {
  const qa = ui();
  qa.context.renderTasks();
  let html = qa.element('#taskList').innerHTML;
  assert.match(html, /Offer a task to one agent/);
  assert.match(html, /No work yet/);
  assert.doesNotMatch(html, /data-view-target="agents"/);

  qa.context.state.data.agents = [];
  qa.context.renderTasks();
  html = qa.element('#taskList').innerHTML;
  assert.match(html, /Create or connect an agent first/);
  assert.match(html, /data-view-target="agents"/);
  assert.match(html, /No work yet/);
});

test('owner and agent readers retain completed results alongside errors and exact bounded run history', () => {
  const qa = ui();
  const task = { id: 'qa', agentId: 'agent-a', name: 'QA', prompt: 'Instructions', status: 'failed', maxRuns: 3,
    lastError: 'Latest attempt failed', lastOutput: '<completed>Earlier result</completed>' };
  const runs = [
    { id: 'latest', taskId: task.id, status: 'failed', error: '<error>Failure</error>', output: 'Retained partial result', startedAt: '2026-10-03' },
    { id: 'interrupted', taskId: task.id, status: 'interrupted', error: 'Restarted', output: '' },
    { id: 'active', taskId: task.id, status: 'running', output: '' },
    ...Array.from({ length: 10 }, (_, index) => ({ id: `older-${index}`, taskId: task.id, status: 'completed', output: `Previous result ${index}` })),
    { id: 'foreign', taskId: 'foreign-task', status: 'completed', output: 'Foreign output must not appear' }
  ];
  qa.context.state.data.tasks = [task]; qa.context.state.data.taskRuns = runs;
  qa.context.renderTasks();
  const owner = qa.element('#taskList').innerHTML;
  const agent = qa.context.window.HexiGridViewRenderers.agentWorkRecords(qa.context.state.data).tasks;
  for (const html of [owner, agent]) {
    assert.match(html, /Latest attempt failed/);
    assert.match(html, /Last completed result/);
    assert.match(html, /&lt;completed&gt;Earlier result/);
    assert.match(html, /Recent runs \(10\)/);
    assert.match(html, /&lt;error&gt;Failure/);
    assert.match(html, /Retained partial result/);
    assert.match(html, /Execution is in progress; no completed result yet/);
    assert.match(html, /interrupted/);
    assert.doesNotMatch(html, /<completed>|<error>|Foreign output|older-9/);
  }
  assert.equal(qa.calls.length, 0, 'reading retained results never executes a task');
  task.lastError = ''; task.lastOutput = 'Long result '.repeat(100);
  qa.context.renderTasks();
  const bounded = qa.element('#taskList').innerHTML;
  const preview = bounded.match(/<article class="task-item[\s\S]*?<p>(.*?)<\/p>/s)[1];
  assert.equal(preview.length, 241);
  assert.ok(preview.endsWith('…'));
  assert.ok(bounded.includes(`<pre>${task.lastOutput}</pre>`), 'the full completed result remains available on expansion');
});

test('task picker prioritizes paired/local profiles while preserving exact selection and exposing idle/unlinked standing', () => {
  const qa=ui();
  qa.context.state.data.agents=[{id:'old',name:'Aster old',transport:'agent-link',status:'connected'}, {id:'local',name:'Codex',status:'local_ready'}, {id:'paired',name:'Aster current',transport:'local-opencode'}];
  qa.context.state.data.agentLinks=[{agentId:'old',authorizationStatus:'revoked',heartbeat:{state:'online'}},{agentId:'paired',authorizationStatus:'connected',heartbeat:{state:'offline'}}];
  qa.element('#taskAgent').value='local'; qa.context.renderTasks();
  const html=qa.element('#taskAgent').innerHTML;
  assert.ok(html.indexOf('value="paired"')<html.indexOf('value="local"'));
  assert.ok(html.indexOf('value="local"')<html.indexOf('value="old"'));
  assert.match(html,/Aster current · Paired · heartbeat idle/);
  assert.match(html,/Aster old · No active link/);
  assert.match(html,/Codex · Local ready/);
  assert.equal(qa.element('#taskAgent').value,'local');
  assert.equal(qa.calls.length,0);
  qa.element('#taskAgent').value=''; qa.context.renderTasks();
  assert.equal(qa.element('#taskAgent').value,'old','sorting does not silently change the original default agent');
});

test('refresh preserves the selected agent and completed tasks offer a copy without changing history', async () => {
  const qa = ui(); qa.element('#taskAgent').value = 'agent-b';
  const task = { id: 'task-a', agentId: 'agent-b', name: 'Notes', prompt: '<private instructions>', intervalSeconds: 5, maxRuns: 2, maxRetries: 1, status: 'completed', runCount: 2 };
  qa.context.state.data.tasks = [task]; qa.context.renderTasks();
  assert.equal(qa.element('#taskAgent').value, 'agent-b');
  assert.match(qa.element('#taskList').innerHTML, /data-task-copy="task-a"/); assert.doesNotMatch(qa.element('#taskList').innerHTML, /data-task-toggle/);
  assert.match(qa.element('#taskList').innerHTML, /&lt;private instructions>/);
  await qa.clicks[0]({ target: { closest: () => ({ dataset: { taskCopy: 'task-a' } }) } });
  assert.equal(qa.element('#taskPrompt').value, task.prompt); assert.equal(qa.context.taskScheduleSeconds(), 5);
  assert.equal(qa.calls.length, 0); assert.equal(task.status, 'completed'); assert.equal(task.runCount, 2);
});

test('denied task run refreshes authoritative standing and retains the original error', async () => {
  const qa = ui(), messages = [];
  const task = { id: 'qa', agentId: 'agent-a', name: 'QA', prompt: 'Reply only', status: 'paused', maxRuns: 1 };
  qa.context.state.data.tasks = [task];
  qa.context.api = async () => { throw new Error('Connect mode blocks task execution.'); };
  qa.context.refresh = async () => { task.status = 'blocked'; task.lastError = 'Connect mode blocks task execution.'; qa.context.renderTasks(); };
  qa.context.notify = message => messages.push(message);
  await qa.context.taskRequest('qa', 'run');
  assert.match(qa.element('#taskList').innerHTML, /blocked/);
  assert.deepEqual(messages, ['Connect mode blocks task execution.']);
  qa.context.refresh = async () => { throw new Error('Refresh unavailable'); };
  await qa.context.taskRequest('qa', 'run');
  assert.equal(messages[1], messages[0], 'refresh failure must not replace the actual execution error');
  assert.equal(qa.context.taskErrorMessage('Connect mode does not permit spawn_subagents.'), 'Connect mode does not permit autonomous tasks.');
});

test('model-unavailable tasks expose setup without confusing policy failures with connection failures', () => {
  const qa = ui();
  const task = { id: 'qa', agentId: 'agent-a', name: 'QA', prompt: 'Keep these instructions', status: 'failed', maxRuns: 1,
    lastError: 'The selected local AI connection is unavailable: The selected local harness is not connected. Choose a model in Connections.' };
  qa.context.state.data.tasks = [task]; qa.context.renderTasks();
  assert.match(qa.element('#taskList').innerHTML, /data-view-target="providers">Choose AI connection/);
  assert.match(qa.element('#taskList').innerHTML, /Keep these instructions/);
  task.lastError = 'Provider returned no text. Check that this model supports text chat.'; qa.context.renderTasks();
  assert.match(qa.element('#taskList').innerHTML, /data-view-target="providers">Review AI connection/);
  task.lastError = 'Connect mode blocks task execution.'; qa.context.renderTasks();
  assert.doesNotMatch(qa.element('#taskList').innerHTML, /(?:Choose|Review) AI connection/);
  assert.equal(qa.calls.length, 0);
});

test('an expired schedule approval offers renewal while preserving the pause action', () => {
  const qa = ui();
  qa.context.state.data.tasks = [{ id: 'qa', agentId: 'agent-a', name: 'QA', prompt: 'QA',
    status: 'waiting_approval', scheduleAwaitingApproval: true, approvalExpiresAt: '2000-01-01T00:00:00Z' }];
  qa.context.renderTasks();
  const html = qa.element('#taskList').innerHTML;
  assert.match(html, /previous approval expired/i);
  assert.match(html, /Request fresh approval/);
  assert.match(html, /data-task-status="paused">Turn off/);
  assert.doesNotMatch(html, /<span>approval expires/);
  assert.equal(qa.calls.length, 0);
});

test('pending execution exposes progress, suppresses duplicate runs and permits cancellation', async () => {
  const qa = ui();
  qa.context.state.data.tasks = [{ id: 'qa', agentId: 'agent-a', name: 'QA', prompt: 'Reply only', status: 'paused', maxRuns: 1 }];
  let finish;
  qa.context.api = async (path) => {
    qa.calls.push(path);
    if (path.endsWith('/run')) await new Promise(resolve => { finish = resolve; });
  };
  const first = qa.context.taskRequest('qa', 'run');
  await Promise.resolve();
  assert.match(qa.element('#taskList').innerHTML, /Work is running/);
  assert.match(qa.element('#taskList').innerHTML, /disabled>Running…/);
  assert.match(qa.element('#taskList').innerHTML, /data-task-cancel="qa">Stop<\/button>/);
  await qa.context.taskRequest('qa', 'run');
  await qa.context.taskRequest('qa', 'cancel');
  assert.deepEqual(qa.calls, ['/api/tasks/qa/run', '/api/tasks/qa/cancel']);
  finish(); await first;
  assert.doesNotMatch(qa.element('#taskList').innerHTML, /Work is running/);
});

test('a remote task run requests one desktop handoff and keeps host-only grants on the PC', async () => {
  const qa = ui(), notices = [];
  qa.context.isHostBrowser = () => false;
  qa.context.isStandaloneBrowser = () => false;
  qa.context.notify = message => notices.push(message);
  qa.context.state.data.tasks = [{ id: 'qa', name: 'QA', agentId: 'agent-a', status: 'paused', editRevision: 'current' }];
  qa.context.api = async (path, options) => {
    qa.calls.push(path);
    assert.equal(options.headers.Prefer, 'respond-async');
    assert.equal(JSON.parse(options.body).expectedRevision, 'current');
    throw Object.assign(new Error('Disconnected'), { body: {code:'HOST_UNAVAILABLE'} });
  };
  await qa.context.taskRequest('qa', 'run');
  assert.deepEqual(qa.calls, ['/api/tasks/qa/run']);
  assert.match(notices[0], /Check Tasks on reconnect/);
  Object.assign(qa.context.state.data.tasks[0], { status:'running', actionApprovals:[{id:'pending',status:'pending',kind:'chat-folder'}] });
  qa.context.state.data.taskRuns = [{ id:'run', taskId:'qa', status:'running' }];
  qa.context.renderTasks();
  const card = qa.element('#taskList').innerHTML;
  assert.match(card, /Manage this permission in Tasks on the computer/);
  assert.doesNotMatch(card, /data-task-action-approval/);
  assert.match(card, /disabled>Running…/);
  assert.match(card, /data-task-cancel="qa">Stop/);
});

test('deliberate cancellation does not report a broken model connection', async () => {
  const qa = ui(), notices = [];
  qa.context.state.data.tasks = [{ id: 'qa', agentId: 'agent-a', status: 'running', prompt: 'Reply only' }];
  qa.context.api = async () => { throw new Error('The selected local AI connection is unavailable: The agent run was stopped.'); };
  qa.context.refresh = async () => { qa.context.state.data.tasks[0].status = 'cancelled'; };
  qa.context.notify = message => notices.push(message);
  await qa.context.taskRequest('qa', 'run');
  assert.deepEqual(notices, []);
  assert.match(qa.element('#taskList').innerHTML, /cancelled/);
});

test('Use again preserves unlimited and bounded schedule limits and reveals instructions after an error',async()=>{
  for (const maxRuns of [0,1,37]) {
    const qa=ui();
    const task={id:'task-qa',agentId:'agent-b',name:'QA',prompt:'<original instructions>',intervalSeconds:3600,maxRuns,maxRetries:0,status:'cancelled',runCount:0,lastError:'A previous error'};
    qa.context.state.data.tasks=[task];qa.context.renderTasks();
    assert.match(qa.element('#taskList').innerHTML,/<summary>Instructions<\/summary><p>&lt;original instructions>/);
    if(maxRuns===0)assert.match(qa.element('#taskList').innerHTML,/no run limit/);
    await qa.clicks[0]({target:{closest:()=>({dataset:{taskCopy:task.id}})}});
    assert.equal(Number(qa.element('#taskMaxRuns').value),maxRuns);
    assert.equal(qa.element('#taskPrompt').value,task.prompt);
    assert.equal(qa.context.taskScheduleSeconds(),3600);
    assert.equal(qa.calls.length,0,'loading a copy does not mutate or execute');
    await qa.element('#taskForm').listeners.submit({preventDefault(){}});
    assert.equal(qa.calls[0].body.maxRuns,maxRuns);assert.equal(task.status,'cancelled');
  }
});


test('shared goal becomes a bounded draft without dispatch or schedule carryover', () => {
  const qa = ui(); const views = [];
  qa.context.showView = view => views.push(view);
  qa.context.renderTasks = () => {};
  qa.context.state.data.settings = { activeGoal: { id: 'goal-qa', title: 'Inspect synthetic notes', status: 'active' } };
  qa.element('#taskSchedule').value = '3600'; qa.element('#taskMaxRetries').value = '3';
  qa.element('#taskWebhookMode').checked = true;
  qa.element('#taskAgentMayDelay').checked = true;
  qa.element('#taskDeliveryRoom').value = 'unrelated-chat';
  qa.context.draftTaskFromGoal();
  assert.deepEqual(views, ['tasks']);
  assert.equal(qa.element('#taskName').value, 'Inspect synthetic notes');
  assert.match(qa.element('#taskPrompt').value, /Inspect synthetic notes/);
  assert.equal(qa.context.taskScheduleSeconds(), 0);
  assert.equal(qa.element('#taskMaxRetries').value, '0');
  assert.equal(qa.element('#taskWebhookMode').checked, false);
  assert.equal(qa.element('#taskAgentMayDelay').checked, false);
  assert.equal(qa.element('#taskDeliveryRoom').value, '');
  assert.equal(qa.element('#taskGoalId').value, 'goal-qa');
  assert.match(qa.element('#taskFeedback').textContent, /one-time draft/);
  assert.equal(qa.calls.length, 0);
});

test('goal draft preserves existing instructions, name and selected agent', () => {
  const qa = ui(); qa.context.state.data.settings = { activeGoal: { title: 'New outcome' } };
  qa.element('#taskName').value = 'My draft'; qa.element('#taskAgent').value = 'agent-b';
  qa.element('#taskPrompt').value = 'Keep my instructions'; qa.element('#taskSchedule').value = '3600';
  qa.element('#taskMaxTokensPerRun').value = '1200';
  qa.context.draftTaskFromGoal();
  assert.equal(qa.element('#taskPrompt').value, 'Keep my instructions');
  assert.equal(qa.element('#taskName').value, 'My draft');
  assert.equal(qa.element('#taskAgent').value, 'agent-b');
  assert.equal(qa.element('#taskMaxTokensPerRun').value, '1200');
  assert.equal(qa.context.taskScheduleSeconds(), 3600);
  assert.match(qa.element('#taskFeedback').textContent, /existing draft is kept/);
  assert.equal(qa.calls.length, 0);
});

test('missing shared goal opens Goals with its setup message', () => {
  const qa = ui(); const views = [], messages = [];
  qa.context.showView = view => views.push(view);
  qa.context.renderTasks = () => {}; qa.context.notify = message => messages.push(message);
  qa.context.draftTaskFromGoal();
  assert.deepEqual(views, ['goals']); assert.match(messages[0], /Save a shared goal first/);
  assert.equal(qa.element('#taskPrompt').value, ''); assert.equal(qa.calls.length, 0);
});

test('a redraw keeps an unavailable goal and agent visible instead of silently retargeting the draft', () => {
  const qa = ui();
  qa.context.state.data.settings = { activeGoal: { id: 'goal-qa', title: 'Original goal', status: 'active' } };
  qa.element('#taskAgent').value = 'agent-b';
  qa.element('#taskMaxTokensPerRun').value = '1000';
  qa.context.draftTaskFromGoal();
  qa.context.state.data.settings.activeGoal = { id: 'goal-new', title: 'New goal', status: 'active' };
  qa.context.state.data.agents = [{ id: 'agent-a', name: 'A' }];
  qa.context.renderTasks();
  assert.equal(qa.element('#taskGoalId').value, 'goal-qa');
  assert.match(qa.element('#taskGoalId').innerHTML, /Unavailable goal/);
  assert.equal(qa.element('#taskAgent').value, 'agent-b');
  assert.match(qa.element('#taskAgent').innerHTML, /Selected agent unavailable/);
  assert.equal(qa.element('#taskMaxTokensPerRun').value, '1000');
  assert.equal(qa.calls.length, 0);
});

test('a goal drafted after an open assignment saves as one paused manual automation', async () => {
  const qa = ui();
  const state = qa.context.state.data;
  const original = { id: 'goal-qa', title: 'Review the notes', status: 'active' };
  state.settings = { activeGoal: original };
  state.taskRuns = [];
  const posts = [], receipts = [];
  let dispatches = 0;
  qa.context.api = async (pathname, request) => {
    const input = JSON.parse(request.body);
    posts.push(pathname);
    let response;
    await handleTaskRequest({}, {}, {
      state, pathname, method: request.method, readBody: async () => input,
      json: (_response, status, body) => { response = { status, body }; },
      findAgent: id => state.agents.find(agent => agent.id === id),
      cleanString: (value, fallback = '') => typeof value === 'string' && value.trim() ? value.trim() : fallback,
      id: () => 'task-goal-qa', now: () => '2026-12-01T12:00:00.000Z', activeTaskRuns: new Map(),
      addReceipt: receipt => receipts.push(receipt), addActivity() {}, saveState: async () => {},
      runTaskOnce: async () => { dispatches++; }
    });
    if (response.status >= 400) throw new Error(response.body.error);
    return response.body;
  };
  qa.element('#taskKind').value = 'assignment';
  qa.element('#taskAssignmentMode').value = 'open';
  qa.element('#taskAgent').value = 'agent-b';
  qa.element('#taskMaxTokensPerRun').value = '900';
  qa.element('#taskWebhookMode').checked = true;
  qa.context.draftTaskFromGoal();
  assert.equal(qa.element('#taskKind').value, 'automation');
  assert.equal(qa.element('#taskAssignmentMode').value, 'direct');
  assert.equal(qa.element('#taskSubmit').textContent, 'Save task');
  assert.deepEqual(posts, []);

  state.settings.activeGoal = { ...original, status: 'paused' };
  qa.context.renderTasks();
  await qa.element('#taskForm').listeners.submit({ preventDefault() {} });
  assert.match(qa.element('#taskFeedback').textContent, /active shared goal/);
  assert.equal(state.tasks.length, 0);
  assert.equal(qa.element('#taskGoalId').value, original.id);
  assert.equal(qa.element('#taskMaxTokensPerRun').value, '900');

  state.settings.activeGoal = original;
  qa.context.renderTasks();
  await qa.element('#taskForm').listeners.submit({ preventDefault() {} });
  assert.equal(state.tasks.length, 1);
  const task = state.tasks[0];
  assert.equal(task.goalId, original.id);
  assert.equal(task.kind, 'automation');
  assert.equal(task.agentId, 'agent-b');
  assert.equal(task.maxTokensPerRun, 900);
  assert.equal(task.status, 'paused');
  assert.equal(task.intervalSeconds, 0);
  assert.equal(task.maxRuns, 1);
  assert.equal(task.nextRunAt, null);
  assert.equal(task.webhook, undefined);
  assert.deepEqual(posts, ['/api/tasks', '/api/tasks']);
  assert.equal(dispatches, 0);
  assert.equal(receipts.length, 1);
});


test('browser-only background failure offers the existing AI connection setup', () => {
  const qa = ui(); qa.context.state.data.tasks = [{ id: 'qa', name: 'Goal step', agentId: 'agent-a', status: 'blocked', prompt: 'Retained step', lastError: 'This agent uses a browser-only model. Background tasks need a model service or CLI connection on this computer.' }];
  qa.context.renderTasks();
  assert.match(qa.element('#taskList').innerHTML, /data-task-local-model>Choose local AI connection/);
  assert.match(qa.element('#taskList').innerHTML, /Retained step/);
  assert.equal(qa.calls.length, 0);
});


test('background setup opens the no-cost local provider path without calling inference', async () => {
  const qa = ui(); const kinds = [], views = [];
  qa.context.setConnectionKind = kind => kinds.push(kind); qa.context.showView = view => views.push(view);
  await qa.clicks[0]({ target: { closest: () => ({ dataset: { taskLocalModel: '' } }) } });
  assert.deepEqual(kinds, ['local']); assert.deepEqual(views, ['providers']); assert.equal(qa.calls.length, 0);
});


test('paused task editing saves the exact task paused and restores the preexisting draft', async () => {
  const qa=ui(); const task={id:'edit-a',editRevision:'opened',agentId:'agent-b',name:'Paused',prompt:'Original',status:'paused',intervalSeconds:60,maxRuns:3,maxRetries:0};
  qa.context.state.data.tasks=[task]; qa.element('#taskName').value='Unsaved new task';qa.element('#taskPrompt').value='Keep my draft';
  await qa.clicks[0]({target:{closest:()=>({dataset:{taskEdit:task.id}})}});
  assert.equal(qa.element('#taskAgent').disabled,true);assert.equal(qa.element('#taskSubmit').textContent,'Save task changes');
  task.editRevision = 'refreshed';
  qa.element('#taskPrompt').value='Changed harmless instructions';
  await qa.element('#taskForm').listeners.submit({preventDefault(){}});
  assert.equal(qa.calls[0].body.expectedRevision, 'opened');
  assert.equal(qa.calls[0].method,'PATCH');assert.equal(qa.calls[0].path,'/api/tasks/edit-a');assert.equal(qa.calls[0].body.status,'paused');assert.equal(qa.calls[0].body.prompt,'Changed harmless instructions');
  assert.equal(qa.calls.length,1);assert.equal(qa.element('#taskPrompt').value,'Keep my draft');assert.equal(task.prompt,'Original','UI does not mutate snapshot or history before refresh');
  assert.equal(qa.element('#taskAgent').disabled,false);
});

test('Keep in tasks only survives a redraw and clears the saved chat on submit', async () => {
  const qa = ui();
  const state = qa.context.state.data;
  const room = { id: 'room-a', name: 'Project Chat', agentIds: ['agent-b'] };
  const task = { id: 'edit-a', kind: 'automation', agentId: 'agent-b', name: 'Paused', prompt: 'Review notes',
    status: 'paused', intervalSeconds: 3600, maxRuns: 3, deliveryRoomId: room.id };
  state.rooms = [room];
  state.tasks = [task];
  qa.context.AbortSignal = AbortSignal;
  qa.context.api = async (pathname, request) => {
    let response;
    await handleTaskRequest({}, {}, {
      state, pathname, method: request.method || 'GET', readBody: async () => JSON.parse(request.body),
      json: (_response, status, body) => { response = { status, body }; },
      cleanString: value => String(value || '').trim(), ownerCanLinkRoom: () => true,
      now: () => new Date().toISOString(), activeTaskRuns: new Map(), addReceipt() {}, saveState: async () => {}
    });
    if (response.status >= 400) throw new Error(response.body.error);
    return response.body;
  };
  await qa.context.checkTaskScheduleCapabilities();
  await qa.clicks[0]({ target: { closest: () => ({ dataset: { taskEdit: task.id } }) } });
  const delivery = qa.element('#taskDeliveryRoom');
  assert.equal(delivery.disabled, false);
  assert.equal(delivery.value, room.id);
  delivery.value = '';
  delivery.listeners.change();
  qa.context.renderTasks();
  assert.equal(delivery.value, '');
  assert.equal(task.deliveryRoomId, room.id);
  await qa.element('#taskForm').listeners.submit({ preventDefault() {} });
  assert.equal(task.deliveryRoomId, '', qa.element('#taskFeedback').textContent);
  assert.equal(task.status, 'paused');
});

test('failed save retains edit draft; cancellation restores new-task draft without dispatch', async () => {
  const qa=ui();const task={id:'edit-a',agentId:'agent-a',name:'Paused',prompt:'Original',status:'paused'};qa.context.state.data.tasks=[task];qa.element('#taskPrompt').value='Previous draft';
  await qa.clicks[0]({target:{closest:()=>({dataset:{taskEdit:task.id}})}});qa.element('#taskPrompt').value='Unsaved edit';
  qa.context.api=async()=>{throw Error('Task is already running.');};await qa.element('#taskForm').listeners.submit({preventDefault(){}});
  assert.equal(qa.element('#taskPrompt').value,'Unsaved edit');assert.equal(qa.element('#taskFeedback').textContent,'Task is already running.');
  qa.context.cancelTaskEdit();assert.equal(qa.element('#taskPrompt').value,'Previous draft');assert.equal(qa.calls.length,0);assert.equal(task.prompt,'Original');
});

test('running and terminal tasks cannot enter editing or change the active draft',async()=>{
 for(const status of ['running','completed','cancelled']){const qa=ui();qa.context.state.data.tasks=[{id:'x',status}];qa.element('#taskPrompt').value='Keep';await qa.clicks[0]({target:{closest:()=>({dataset:{taskEdit:'x'}})}});assert.equal(qa.element('#taskPrompt').value,'Keep');assert.equal(qa.calls.length,0);}
});


test('pending task save is single-flight and cannot discard its edit draft',async()=>{
 const qa=ui();qa.context.state.data.tasks=[{id:'x',agentId:'agent-a',status:'paused',name:'X',prompt:'Original'}];
 await qa.clicks[0]({target:{closest:()=>({dataset:{taskEdit:'x'}})}});qa.element('#taskPrompt').value='Save this';
 let release,dispatches=0;qa.context.api=async()=>{dispatches++;await new Promise(r=>release=r);};
 const pending=qa.element('#taskForm').listeners.submit({preventDefault(){}});await qa.element('#taskForm').listeners.submit({preventDefault(){}});
 qa.context.cancelTaskEdit();assert.equal(qa.element('#taskPrompt').value,'Save this');assert.equal(qa.element('#taskSubmit').disabled,true);assert.equal(dispatches,1);
 release();await pending;assert.equal(qa.element('#taskSubmit').disabled,false);assert.equal(dispatches,1);
});

test('review uses the rendered submission, reviewer and edit revision', async () => {
  const qa = ui();
  qa.context.state.data.tasks = [{ id: 'task-a', kind: 'assignment', name: 'Work', prompt: 'Check', agentId: 'agent-a',
    status: 'awaiting_review', lastRunId: 'run-a', reviewerAgentId: 'agent-b', editRevision: 'first' }];
  qa.context.renderTasks();
  const button = qa.element('#taskList').innerHTML.match(/<button [^>]*data-task-review="task-a"[^>]*>/)[0];
  const dataset = Object.fromEntries([...button.matchAll(/data-([a-z-]+)="([^"]*)"/g)].map(([, key, value]) =>
    [key.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase()), value]));
  await qa.clicks[0]({ target: { closest: () => ({ dataset }) } });
  assert.deepEqual(qa.calls[0].body, { sourceRunId: 'run-a', reviewerAgentId: 'agent-b', expectedRevision: 'first' });
});
