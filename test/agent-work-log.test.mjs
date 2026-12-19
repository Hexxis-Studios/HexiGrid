import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { publicTaskRun } from '../lib/task-routes.mjs';

const source = readFileSync(new URL('../public/agent-link.js', import.meta.url), 'utf8');
const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const renderer = 'var actionRecordsFailed = false, actionRecordsRequest = null;\n' +
  app.slice(app.indexOf('function agentListLabel('), app.indexOf('function providerCanAnswer(')) +
  source.slice(source.indexOf('  function renderActionRecords()'), source.indexOf('  const selectedLiveAgent'));

test('work log links only a unique reply from the same room, agent and turn', () => {
  const elements = Object.fromEntries(['agentActionFilter', 'agentActionList', 'agentActionSearch', 'agentActionCount', 'agentActionMore'].map(id => [id, { value: '', innerHTML: '', textContent: '', hidden: false }]));
  const room = { id: 'room-1', messages: [
    { id: 'owner-1', role: 'user', content: 'Build the page' },
    { role: 'agent', agentId: 'a', turnRequestId: 'turn-1', content: 'Created the page.' },
    { role: 'agent', agentId: 'b', turnRequestId: 'turn-1', content: 'Wrong agent reply.' }
  ] };
  const context = { document: { querySelector: selector => elements[selector.slice(1)] },
    state: { data: { agents: [{ id: 'a', name: 'Agent A' }], tasks: [], taskRuns: [], rooms: [room] } },
    actionRecords: [{ id: 'receipt', agentId: 'a', action: 'room:reply', replyContext: 'Project chat · skills 2', detail: 'Completed.', roomId: 'room-1', turnRequestId: 'turn-1', parentMessageId: 'owner-1' }], actionVisible: 50,
    escapeHtml: value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;') };
  vm.runInNewContext(`${renderer}\nrenderActionRecords();`, context);
  assert.match(elements.agentActionList.innerHTML, /Build the page/);
  assert.match(elements.agentActionList.innerHTML, /Context prepared.*Project chat · skills 2/);
  assert.match(elements.agentActionList.innerHTML, /data-action="open-agent-record-message" data-room-id="room-1" data-message-id="owner-1"/);
  assert.match(elements.agentActionList.innerHTML, /Agent reply<\/strong> Created the page\./);
  assert.doesNotMatch(elements.agentActionList.innerHTML, /Wrong agent reply|No separate output recorded/);
  room.messages.push({ role: 'agent', agentId: 'a', turnRequestId: 'turn-1', content: 'Another response.' });
  vm.runInNewContext(`${renderer}\nrenderActionRecords();`, context);
  assert.doesNotMatch(elements.agentActionList.innerHTML, /Agent reply<\/strong>/);
  assert.match(elements.agentActionList.innerHTML, /No separate output recorded/);
  room.archived = true;
  vm.runInNewContext(`${renderer}\nrenderActionRecords();`, context);
  assert.match(elements.agentActionList.innerHTML, /Build the page/);
  assert.doesNotMatch(elements.agentActionList.innerHTML, /Open in Chat/);
});

test('support previews exclude raw error messages, actors, paths and identifiers', () => {
  const context = {escapeHtml:String};
  vm.runInNewContext(renderer, context);
  const record = {source:'task', appVersion:'0.1.8', status:'failed', failureKind:'model limit', recovery:'retry scheduled',
    elapsedMs:876, action:'private title', detail:'private path', agentId:'private ID'};
  const preview = context.failurePreview(record);
  assert.match(preview,/HexiGrid 0.1.8 · Task · Failed · model limit · 876 ms · retry scheduled/);
  assert.doesNotMatch(preview,/private/);
  assert.doesNotMatch(context.failurePreview({...record, recovery:'private', appVersion:'private',source:'private',elapsedMs:'private'}),/private/);
});

test('an old record request cannot refill the log after reopening a workspace', async () => {
  const requests = [];
  const button = { disabled: false };
  const context = vm.createContext({ state: { data: {}, activeView: 'agent-records' }, AbortController, AbortSignal,
    document: { querySelector: selector => selector === '#agentActionRefresh' ? button : { replaceChildren() {} } },
    api: (_, options) => new Promise(resolve => requests.push({ resolve, signal: options.signal })), renderActionRecords() {} });
  vm.runInContext(source.slice(source.indexOf('  let actionRecords ='), source.indexOf('  function renderActionRecords()')), context);
  const previous = context.loadActionRecords();
  context.clearActionRecords();
  assert.equal(requests[0].signal.aborted, true);
  const fresh = context.loadActionRecords();
  requests[0].resolve({ receipts: [{ id: 'old' }] });
  await previous;
  assert.equal(button.disabled, true);
  assert.equal(vm.runInContext('actionRecords', context), null);
  const records = [{ id: 'current' }];
  requests[1].resolve({ receipts: records });
  await fresh;
  assert.equal(vm.runInContext('actionRecords', context), records);
  assert.equal(button.disabled, false);
});

test('a record deep link opens and focuses an older visible message in Chat', () => {
  const chat = readFileSync(new URL('../public/chat-ui.js', import.meta.url), 'utf8');
  const section = chat.slice(chat.indexOf('const ROOM_MESSAGE_PAGE_SIZE'), chat.indexOf('function chatProfileAction'));
  const messages = Array.from({ length: 351 }, (_, index) => ({ id: `msg-${index}` }));
  messages.splice(20, 0, { id: 'hidden', delivery: 'completed-link' });
  const calls = [];
  const context = vm.createContext({ state: { data: { rooms: [{ id: 'active', messages }, { id: 'archived', archived: true, messages }] } },
    setMobileRoomView: view => calls.push(view), renderRooms: () => calls.push('render'),
    showView(view) { context.state.activeView = view; }, requestAnimationFrame: callback => callback(), CSS: { escape: String },
    document: { querySelector: selector => {
      assert.equal(selector, '#messageList [data-message-id="msg-24"]');
      return { classList: { add: name => calls.push(name) }, focus: () => calls.push('focus'), scrollIntoView: () => calls.push('scroll') };
    } } });
  vm.runInContext(section, context);
  assert.equal(context.openChatMessage('archived', 'msg-24'), false);
  assert.equal(context.openChatMessage('active', 'hidden'), false);
  assert.equal(context.openChatMessage('active', 'msg-24'), true);
  assert.equal(vm.runInContext("roomMessageVisibleCounts.get('active')", context), 327);
  assert.deepEqual(calls, ['chat', 'render', 'search-match', 'focus', 'scroll']);
});

test('task runs retain their performer across reassignment and reviews', () => {
  const elements = Object.fromEntries(['agentActionFilter', 'agentActionList', 'agentActionSearch', 'agentActionCount', 'agentActionMore'].map(id => [id, { value: '', innerHTML: '', textContent: '', hidden: false }]));
  const context = { document: { querySelector: selector => elements[selector.slice(1)] },
    state: { data: { agents: [{ id: 'worker', name: 'Worker' }, { id: 'reviewer', name: 'Reviewer' }, { id: 'new', name: 'New assignee' }],
      tasks: [{ id: 'task', agentId: 'new', name: 'Build' }], rooms: [], taskRuns: [
        { id: 'work', taskId: 'task', agentId: 'worker', status: 'completed' },
        { id: 'review', taskId: 'task', kind: 'review', agentId: 'reviewer', status: 'completed' },
        { id: 'legacy', taskId: 'task', status: 'completed' }, { id: 'unknown', taskId: 'task', status: 'completed' }
      ] } }, actionRecords: [{ id: 'old-receipt', taskRunId: 'legacy', source: 'task', agentId: 'worker' }], actionVisible: 50,
    escapeHtml: value => String(value) };
  vm.runInNewContext(`${renderer}\nrenderActionRecords();`, context);
  const html = elements.agentActionList.innerHTML;
  assert.match(html, /<strong>Worker<\/strong><span>Build/);
  assert.match(html, /<strong>Reviewer<\/strong><span>Build/);
  assert.match(html, /<strong>Unassigned<\/strong><span>Build/);
  assert.doesNotMatch(html, /<strong>New assignee<\/strong><span>Build/);
});

test('task run projection retains the performer and review kind', () => {
  const result = publicTaskRun({ id: 'run', taskId: 'task', agentId: 'reviewer', kind: 'review', status: 'completed', secretInternal: 'hidden' });
  assert.equal(result.agentId, 'reviewer');
  assert.equal(result.kind, 'review');
  assert.equal(result.secretInternal, undefined);
});

test('saved Link identities use the current profile and unmatched IDs remain searchable in history', () => {
  const elements = Object.fromEntries(['agentActionFilter', 'agentActionList', 'agentActionSearch', 'agentActionCount', 'agentActionMore'].map(id => [id, { value: '', innerHTML: '', textContent: '', hidden: false }]));
  const context = { document: { querySelector: selector => elements[selector.slice(1)] },
    state: { data: { agents: [{ id: 'current', name: 'Current Agent' }], agentLinks: [{ id: 'link-current', agentId: 'current' }], tasks: [], taskRuns: [], rooms: [] } },
    actionRecords: [
      { id: 'old-receipt', agentId: 'legacy-agent-42', action: 'fs/read', detail: 'Read a project file', status: 'completed', createdAt: '2026-11-28T12:00:00Z' },
      { id: 'linked-receipt', agentId: 'link-current', action: 'room:reply', detail: 'Sent an answer' },
      { id: 'owner-receipt', action: 'config:updated', detail: 'Saved a setting' }
    ], actionVisible: 50,
    escapeHtml: value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;') };
  vm.runInNewContext(`${renderer}\nrenderActionRecords();`, context);
  assert.doesNotMatch(elements.agentActionFilter.innerHTML, /legacy-agent-42|link-current/);
  assert.match(elements.agentActionFilter.innerHTML, /value="__historical__">Historical profiles<\/option>/);
  assert.match(elements.agentActionList.innerHTML, /<strong>Historical profile<\/strong>/);
  assert.match(elements.agentActionList.innerHTML, /Recorded actor ID<\/strong> legacy-agent-42/);

  elements.agentActionFilter.value = '__historical__';
  vm.runInNewContext(`${renderer}\nrenderActionRecords();`, context);
  assert.match(elements.agentActionList.innerHTML, /Read a project file/);
  assert.doesNotMatch(elements.agentActionList.innerHTML, /Sent an answer|Saved a setting/);
  elements.agentActionFilter.value = 'current';
  context.state.data.agents[0].name = 'Renamed Agent';
  vm.runInNewContext(`${renderer}\nrenderActionRecords();`, context);
  assert.match(elements.agentActionList.innerHTML, /<strong>Renamed Agent<\/strong><span>Sent an answer/);
  assert.doesNotMatch(elements.agentActionList.innerHTML, /Read a project file|Saved a setting/);
  context.state.data.agents.push({ id: 'agent-another', name: 'Renamed Agent' });
  vm.runInNewContext(`${renderer}\nrenderActionRecords();`, context);
  assert.equal(elements.agentActionFilter.value, 'current');
  assert.match(elements.agentActionFilter.innerHTML, /value="current">Renamed Agent · urrent/);
  assert.match(elements.agentActionList.innerHTML, /<strong>Renamed Agent · urrent<\/strong>/);
  elements.agentActionFilter.value = '__unassigned__';
  vm.runInNewContext(`${renderer}\nrenderActionRecords();`, context);
  assert.match(elements.agentActionList.innerHTML, /<strong>Unassigned<\/strong><span>Saved a setting/);
  elements.agentActionFilter.value = '';
  elements.agentActionSearch.value = 'legacy-agent-42';
  vm.runInNewContext(`${renderer}\nrenderActionRecords();`, context);
  assert.match(elements.agentActionList.innerHTML, /Read a project file/);
});

test('the existing Link status watch catches missed transfer notifications, ignoring heartbeat-only changes', async () => {
  const block = source.slice(source.indexOf('  async function refreshLinks('), source.indexOf('  async function copyContinuityPrompt('));
  const link = { id: 'linked', agentId: 'profile', authorizationStatus: 'connected' };
  const state = { data: { agentLinks: [link] } };
  const current = { ...link, lastHeartbeatAt: '2026-12-16T01:00:00Z' };
  const events = [];
  const context = vm.createContext({ state, linkRefreshGeneration: 0, AbortSignal,
    api: async () => ({ connections: [{...current}] }), render() {}, isStandaloneBrowser: () => false,
    refreshAgentProfiles: () => events.push('roster'), applyRoomEvents: () => events.push('rooms'),
    window: { dispatchEvent: event => events.push(event.type) }, CustomEvent: class { constructor(type) { this.type = type; } } });
  vm.runInContext(block, context);
  await context.refreshLinks(false);
  assert.deepEqual(events, []);
  current.lastProfileSyncAt = '2026-12-16T01:00:02Z';
  await context.refreshLinks(false);
  assert.deepEqual(events, ['roster', 'hexigrid:memory-changed', 'hexigrid:skills-changed']);
  events.length = 0;
  current.lastSignedReplyAt = '2026-12-16T01:00:04Z';
  await context.refreshLinks(false);
  await context.refreshLinks(false);
  assert.deepEqual(events, ['roster', 'rooms']);
});

test('a late Link refresh cannot restore a binding replaced by the roster or a newer request', async () => {
  const block = source.slice(source.indexOf('  async function refreshLinks('), source.indexOf('  async function copyContinuityPrompt('));
  const link = { id: 'linked', agentId: 'profile' };
  const state = { data: { agentLinks: [link] }, activeView: 'agent-records' };
  const responses = [];
  let renders = 0;
  const context = vm.createContext({
    state, linkRefreshGeneration: 0, AbortSignal, api: () => new Promise(resolve => responses.push(resolve)),
    render() {}, renderActionRecords() { renders++; }
  });
  vm.runInContext(block, context);
  const stale = context.refreshLinks(false);
  state.data.agentLinks = [];
  responses.shift()({ connections: [link] });
  await stale;
  assert.deepEqual(state.data.agentLinks, [], 'the shared roster has already removed the binding');
  const first = context.refreshLinks(false);
  const second = context.refreshLinks(false);
  const [older, newer] = responses.splice(0);
  newer({ connections: [{ ...link, agentId: 'replacement' }] });
  await second;
  older({ connections: [link] });
  await first;
  assert.equal(state.data.agentLinks[0].agentId, 'replacement');
  assert.equal(renders, 1, 'the visible work log rerenders once for the current binding');
});
