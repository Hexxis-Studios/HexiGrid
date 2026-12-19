import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

async function loadChatUi(context) {
  // Work-mode controls are rendered by the app shell and tested separately.
  context.renderChatPolicyControls = () => {};
  context.agentRosterConnectionState ??= () => ({ label: 'Local ready', health: 'ready' });
  context.isStandaloneBrowser ??= () => true;
  context.isHostBrowser ??= () => false;
  vm.runInContext(await readFile(new URL('../public/chat-ui.js', import.meta.url), 'utf8'), context);
}

test('an empty workspace renders chat without a stop control', async () => {
  const nodes = new Map();
  const $ = id => nodes.get(id) || (nodes.set(id, { value:'', textContent:'', innerHTML:'', disabled:false, hidden:false,
    options:[{}], focus(){}, addEventListener(){}, setAttribute(){}, dataset:{}, classList:{toggle(){},add(){},remove(){}},
    querySelector(){return null;}, querySelectorAll(){return [];} }),nodes.get(id));
  const context = vm.createContext({state:{data:{rooms:[],agents:[]},chatTurn:null}, $, $$:()=>[], window:{},
    document:{querySelector:$,querySelectorAll:()=>[],addEventListener(){}}, activeRoom:()=>null, escapeHtml:String,
    timeAgo:()=>'', agent:()=>null, notify(){}});
  await loadChatUi(context);
  context.renderRooms();
  assert.equal($('#roomTitle').textContent,'No chat yet');
  assert.equal($('#chatStop').hidden,true);
});

test('a failed reply leaves a visible recovery hint after the message is saved', async () => {
  const nodes = new Map();
  const $ = (id) => {
    if (!nodes.has(id)) nodes.set(id, { value: '', textContent: '', innerHTML: '', disabled: false, hidden: false, options: [{}], focus() {}, addEventListener() {}, setAttribute() {}, dataset: {}, classList: { toggle() {}, add() {}, remove() {} }, querySelector() { return null; }, querySelectorAll() { return []; } });
    return nodes.get(id);
  };
  const room = { id: 'room', name: 'QA', agentIds: ['agent'], messages: [] };
  const person = { id: 'agent', name: 'QA responder' };
  const state = { data: { rooms: [room], agents: [person], settings: { tokenBudget7d: 1000 } }, activeRoomId: room.id, chatTurn: null };
  const context = vm.createContext({ state, avatarMarkup: () => '', safeAgentColor: () => '', $, $$: () => [], window: {}, document: { querySelector: $, querySelectorAll: () => [], addEventListener() {} }, AbortController,
    crypto: { randomUUID }, activeRoom: () => room, agent: () => person, escapeHtml: String,
    colorTile: () => '', agentListLabel: (item) => item.name, initials: () => 'Q', timeAgo: () => 'now',
    modelInfo: () => null, notify() {}, api: async (url) => {
      if (url.endsWith('/messages/user')) return { room };
      if (url.endsWith('/messages')) throw new Error('Connection unavailable');
      if (url === '/api/rooms') return { rooms: [room] };
      throw new Error('Unexpected API');
    } });
  context.renderAll = () => context.renderRooms();
  await loadChatUi(context);
  $('#chatInput').value = 'Hello';
  await context.sendChat({ preventDefault() {} });
  assert.match($('#composerHint').textContent, /reply could not be completed/i);
  context.renderRooms();
  assert.match($('#composerHint').textContent, /message is saved/i);
});

test('a failed agent does not stop the other agents in a room from replying', async () => {
  const nodes = new Map();
  const $ = id => nodes.get(id) || (nodes.set(id, { value: '', textContent: '', innerHTML: '', disabled: false, hidden: false, options: [{}], focus() {}, addEventListener() {}, setAttribute() {}, dataset: {}, classList: { toggle() {}, add() {}, remove() {} }, querySelector() { return null; }, querySelectorAll() { return []; } }), nodes.get(id));
  const room = { id: 'room', name: 'QA', agentIds: ['offline', 'ready'], messages: [] };
  const agents = [{ id: 'offline', name: 'Offline agent' }, { id: 'ready', name: 'Ready agent' }];
  const state = { data: { rooms: [room], agents, settings: { tokenBudget7d: 1000 } }, activeRoomId: room.id, chatTurn: null };
  const attempted = [], notices = [];
  const context = vm.createContext({ state, avatarMarkup: () => '', safeAgentColor: () => '', $, $$: () => [], window: {}, document: { querySelector: $, querySelectorAll: () => [], addEventListener() {} }, AbortController,
    crypto: { randomUUID }, activeRoom: () => room, agent: id => agents.find(item => item.id === id), escapeHtml: String,
    colorTile: () => '', agentListLabel: item => item.name, initials: () => 'Q', timeAgo: () => 'now',
    modelInfo: () => null, notify: message => notices.push(message), api: async (url, options = {}) => {
      const body = JSON.parse(options.body);
      if (url.endsWith('/messages/user')) { room.messages.push({ role: 'user', content: body.content }); return { room }; }
      attempted.push(body.agentIds[0]);
      if (body.agentIds[0] === 'offline') throw new Error('Connection unavailable');
      room.messages.push({ role: 'agent', agentId: 'ready', author: 'Ready agent', content: 'I can help.' });
      return { room };
    } });
  context.renderAll = () => context.renderRooms();
  await loadChatUi(context);
  $('#chatInput').value = 'Hello';
  await context.sendChat({ preventDefault() {} });
  assert.deepEqual(attempted, ['offline', 'ready']);
  assert.equal(room.messages.at(-1).content, 'I can help.');
  assert.match(notices[0], /Offline agent: Connection unavailable/);
  assert.match($('#composerHint').textContent, /reply could not be completed/i);
});

test('standalone direct-model group submits one combined turn', async () => {
  const nodes = new Map();
  const $ = id => nodes.get(id) || (nodes.set(id, { value: '', textContent: '', innerHTML: '', disabled: false, hidden: false, options: [{}], focus() {}, addEventListener() {}, setAttribute() {}, dataset: {}, classList: { toggle() {}, add() {}, remove() {} }, querySelector() { return null; }, querySelectorAll() { return []; } }), nodes.get(id));
  const agents = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }];
  const room = { id: 'room', name: 'QA', agentIds: agents.map(item => item.id), messages: [] };
  const state = { data: { rooms: [room], agents, settings: {} }, activeRoomId: room.id, chatTurn: null };
  const sent = [];
  const context = vm.createContext({ state, avatarMarkup: () => '', safeAgentColor: () => '', $, $$: () => [], window: {}, document: { querySelector: $, querySelectorAll: () => [], addEventListener() {} }, AbortController, crypto: { randomUUID },
    activeRoom: () => room, agent: id => agents.find(item => item.id === id), escapeHtml: String, colorTile: () => '', agentListLabel: item => item.name, initials: () => 'Q', timeAgo: () => 'now',
    modelInfo: () => null, isStandaloneBrowser: () => true, notify() {}, api: async (url, options) => { const body = JSON.parse(options.body); sent.push({ url, body }); return { room }; } });
  context.renderAll = () => context.renderRooms();
  await loadChatUi(context);
  $('#chatInput').value = 'Hello';
  await context.sendChat({ preventDefault() {} });
  assert.equal(sent.length, 2);
  assert.equal(sent[1].url, '/api/rooms/room/messages');
  assert.deepEqual(sent[1].body.agentIds, ['a', 'b']);
});

test('Android chat finds a phone-paired responder on first use before dispatching a mixed room', async () => {
  const nodes = new Map();
  const $ = id => nodes.get(id) || (nodes.set(id, { value: '', textContent: '', innerHTML: '', disabled: false, hidden: false, options: [{}], dataset: {},
    focus() {}, addEventListener() {}, setAttribute() {}, classList: { toggle() {}, add() {}, remove() {} }, querySelector() { return null; }, querySelectorAll() { return []; } }), nodes.get(id));
  const agents = [{ id: 'linked', name: 'Linked agent' }, { id: 'direct', name: 'API agent' }];
  const room = { id: 'mixed', name: 'Mixed fixture', agentIds: agents.map(item => item.id), messages: [] };
  const state = { data: { rooms: [room], agents, settings: {} }, chatTurn: null };
  const sent = [];
  const context = vm.createContext({ state, $, $$: () => [], window: { HexiGridAndroidProviderHttp: {} },
    document: { querySelector: $, querySelectorAll: () => [], addEventListener() {} }, AbortController, crypto: { randomUUID },
    activeRoom: () => room, agent: id => agents.find(item => item.id === id), modelInfo: () => null, isStandaloneBrowser: () => true,
    avatarMarkup: () => '', safeAgentColor: () => '', escapeHtml: String, colorTile: () => '', agentListLabel: item => item.name,
    initials: () => 'Q', timeAgo: () => 'now', notify: message => assert.fail(message),
    api: async (url, options) => {
      if (url === '/api/agent-links') {
        sent.push({ url });
        return { connections: [{ agentId: 'linked', status: 'connected', capabilities: ['messages'] }] };
      }
      const body = JSON.parse(options.body);
      sent.push({ url, body });
      if (url.endsWith('/messages/user')) {
        room.messages.push({ id: 'saved-owner-message', role: 'user', content: body.content });
        return { room, ownerMessageId: 'saved-owner-message' };
      }
      return { room };
    } });
  context.renderAll = () => context.renderRooms();
  await loadChatUi(context);
  $('#chatInput').value = 'Hello both';
  await context.sendChat({ preventDefault() {} });
  assert.deepEqual(sent.map(({ url }) => url), ['/api/agent-links', '/api/rooms/mixed/messages/user', '/api/rooms/mixed/turns', '/api/rooms/mixed/messages']);
  assert.deepEqual(sent[2].body.agentIds, ['linked']);
  assert.deepEqual(sent[3].body.agentIds, ['direct']);
  assert.equal(sent[2].body.includeUserMessage, false);
  assert.equal(sent[2].body.parentMessageId, 'saved-owner-message');
  assert.equal(sent[2].body.requestId, sent[3].body.requestId);
  assert.equal(room.messages.filter(message => message.role === 'user').length, 1);
});

test('room reply stays busy after saving, rejects duplicate send, and Stop retains saved input', async () => {
  const nodes = new Map();
  const $ = (id) => {
    if (!nodes.has(id)) nodes.set(id, { value: '', textContent: '', innerHTML: '', disabled: false, hidden: false, options: [{}], focus() {}, addEventListener() {}, setAttribute() {}, dataset: {}, classList: { toggle() {}, add() {}, remove() {} }, querySelector() { return null; }, querySelectorAll() { return []; } });
    return nodes.get(id);
  };
  const room = { id: 'room', name: 'QA', agentIds: ['agent'], messages: [] };
  const person = { id: 'agent', name: 'QA responder' };
  let started;
  const responding = new Promise((resolve) => { started = resolve; });
  const calls = [];
  const state = { data: { rooms: [room], agents: [person], settings: { tokenBudget7d: 1000 } }, activeRoomId: room.id, chatTurn: null };
  const context = vm.createContext({ state, avatarMarkup: () => '', safeAgentColor: () => '', $, $$: () => [], window: {}, document: { querySelector: $, querySelectorAll: () => [], addEventListener() {} },
    AbortController, crypto: { randomUUID }, activeRoom: () => room, agent: () => person,
    escapeHtml: (value) => String(value), colorTile: () => '', agentListLabel: (item) => item.name,
    initials: () => 'Q', timeAgo: () => 'now', modelInfo: () => null, notify() {},
    api: async (url, options = {}) => {
      calls.push({ url, options });
      if (url.endsWith('/messages/user')) { room.messages.push({ role: 'user', content: JSON.parse(options.body).content }); return { room }; }
      if (url.endsWith('/messages')) return new Promise((_resolve, reject) => { started(); options.signal.addEventListener('abort', () => reject(new DOMException('Stopped', 'AbortError')), { once: true }); });
      if (url.endsWith('/stop')) return { stopped: true };
      if (url === '/api/rooms') return { rooms: [room] };
      throw new Error('Unexpected API');
    }, DOMException });
  context.renderAll = () => context.renderRooms();
  await loadChatUi(context);
  $('#chatInput').value = 'Harmless QA';
  const sending = context.sendChat({ preventDefault() {} });
  await responding;
  assert.equal($('#chatForm button[type=\'submit\']').disabled, true);
  assert.equal($('#chatInput').disabled, false);
  assert.equal($('#chatStop').hidden, false);
  $('#chatInput').value = 'Next draft while the reply runs';
  await context.sendChat({ preventDefault() {} });
  assert.equal(calls.filter((call) => call.url.endsWith('/messages/user')).length, 1);
  const requestId = state.chatTurn.requestId;
  await context.stopChat();
  await sending;
  assert.equal(state.chatTurn, null);
  assert.equal($('#chatStop').hidden, true);
  assert.equal($('#chatInput').value, 'Next draft while the reply runs');
  assert.equal(room.messages.length, 1);
  assert.equal(JSON.parse(calls.find((call) => call.url.endsWith('/stop')).options.body).requestId, requestId);
});

test('an aborted owner request never activates standalone fallback', async () => {
  const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = source.indexOf('async function api(');
  const end = source.indexOf('async function refreshIncomingVoiceCall', start);
  assert.ok(start >= 0 && end > start, 'exercise only the actual request helper');
  let fallback = 0;
  const controller = new AbortController(); controller.abort();
  const context = vm.createContext({ isStandaloneBrowser: () => false, document: { cookie: '' }, navigator: { onLine: true },
    window: { HexiGridStandalone: { activate() { fallback++; }, request() { fallback++; } } },
    fetch: async () => { throw new DOMException('Stopped', 'AbortError'); }, DOMException });
  vm.runInContext(source.slice(start, end), context);
  await assert.rejects(() => context.api('/api/rooms/qa/messages', { signal: controller.signal }), /Stopped/);
  assert.equal(fallback, 0);
});

test('unsent drafts follow their room through switching and background rerenders', async () => {
  const nodes = new Map();
  const $ = (id) => {
    if (!nodes.has(id)) nodes.set(id, { value: '', textContent: '', innerHTML: '', disabled: false, hidden: false, options: [{}], focus() {}, addEventListener() {}, setAttribute() {}, dataset: {}, classList: { toggle() {}, add() {}, remove() {} }, querySelector() { return null; }, querySelectorAll() { return []; } });
    return nodes.get(id);
  };
  const rooms = ['one', 'two'].map((id) => ({ id, name: id, messages: [], agentIds: [] }));
  const state = { data: { rooms, agents: [] }, activeRoomId: 'one', chatTurn: null };
  const context = vm.createContext({ state, avatarMarkup: () => '', safeAgentColor: () => '', $, window: {}, document: { querySelector: $, querySelectorAll: () => [], addEventListener() {} },
    activeRoom: () => rooms.find((room) => room.id === state.activeRoomId), escapeHtml: String,
    agent: () => null, agentListLabel: (item) => item.name, initials: () => '', timeAgo: () => '' });
  await loadChatUi(context);
  context.renderRooms();
  $('#chatInput').value = 'Draft for room one';
  state.activeRoomId = 'two'; context.renderRooms();
  assert.equal($('#chatInput').value, '');
  $('#chatInput').value = 'Draft for room two';
  context.renderRooms();
  assert.equal($('#chatInput').value, 'Draft for room two');
  state.chatTurn = { roomId: 'one', saved: true };
  context.renderRooms();
  assert.equal($('#chatInput').value, 'Draft for room two');
  assert.equal($('#chatInput').disabled, false);
  state.activeRoomId = 'one'; context.renderRooms();
  assert.equal($('#chatInput').value, 'Draft for room one');
  assert.equal($('#chatInput').disabled, false);
  state.chatTurn = null; state.activeRoomId = 'two'; context.renderRooms();
  assert.equal($('#chatInput').value, 'Draft for room two');
});

test('Enter submits from the composer without clicking the Send button', async () => {
  const context = vm.createContext({ window: {}, document: { addEventListener() {}, querySelector() { return null; } } });
  await loadChatUi(context);
  const send = { disabled: false };
  const form = { querySelector: () => send, requestSubmit: button => { assert.equal(button, send); submissions++; } };
  let submissions = 0;
  let prevented = 0;
  const event = { key: 'Enter', currentTarget: { form, value: 'Follow-up' }, preventDefault() { prevented++; } };
  context.handleChatComposerKeydown(event);
  send.disabled = true;
  context.handleChatComposerKeydown(event);
  context.handleChatComposerKeydown({ ...event, shiftKey: true });
  assert.equal(submissions, 1);
  assert.equal(prevented, 2);
});

test('a draft stays unsent until the owner confirms the changed Memory project', async () => {
  const input = { value: 'Continue the original draft', focus() {} };
  const displayed = { id: 'room', agentIds: ['agent'], messages: [], memoryProjectId: 'original' };
  const person = { id: 'agent' };
  const state = { data: { rooms: [displayed] }, chatTurn: null };
  const sent = [];
  let confirmed = false;
  const context = vm.createContext({
    state, $: () => input, window: {}, document: { addEventListener() {}, querySelector() { return null; } },
    activeRoom: () => displayed, agent: () => person, modelInfo: () => null,
    crypto: { randomUUID }, AbortController, isStandaloneBrowser: () => false,
    userConfirm: async (_title, message) => { assert.match(message, /next-project/); return confirmed; },
    api: async (_url, options) => { sent.push(JSON.parse(options.body)); return { room: displayed }; }
  });
  await loadChatUi(context);
  context.renderAll = context.renderRooms = () => {};
  context.rememberChatDraftProject();
  displayed.memoryProjectId = 'next-project';
  await context.sendChat({ preventDefault() {} });
  assert.equal(sent.length, 0);
  assert.equal(input.value, 'Continue the original draft');
  confirmed = true;
  await context.sendChat({ preventDefault() {} });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].expectedMemoryProjectId, 'next-project');
  assert.equal(sent[0].content, 'Continue the original draft');
  assert.equal(input.value, '');
});

test('Chat keeps local preparation details private and confirms Stop after inference settles', async () => {
  const input = { value: 'Say only READY.', focus() {} };
  let hintText = '';
  const hint = Object.defineProperty({}, 'textContent', { get: () => hintText, set: (value) => { hintText = value; } });
  const nodes = new Map([['#chatInput', input], ['#composerHint', hint]]);
  const $ = (selector) => nodes.get(selector) || (nodes.set(selector, { value: '', textContent: '', innerHTML: '', disabled: false, hidden: false, options: [{}], addEventListener() {}, setAttribute() {}, dataset: {}, classList: { toggle() {}, add() {}, remove() {} }, querySelector() { return null; }, querySelectorAll() { return []; } }), nodes.get(selector));
  const room = { id: 'room', name: 'QA', agentIds: ['local'], messages: [] };
  const otherRoom = { id: 'other', name: 'Other', agentIds: ['local'], messages: [] };
  const person = { id: 'local', name: 'Local QA', transport: 'local-opencode', model: 'browser-model' };
  const state = { data: { rooms: [room, otherRoom], agents: [person], settings: {}, memories: [] }, activeRoomId: room.id, chatTurn: null };
  const receivedErrors = [];
  const notices = [];
  let cancelNext = false;
  let finishLocal;
  let localSignal;
  const context = vm.createContext({ state, avatarMarkup: () => '', safeAgentColor: () => '', $, $$: () => [], window: {}, document: { querySelector: $, querySelectorAll: () => [], addEventListener() {} }, AbortController, crypto: { randomUUID },
    activeRoom: () => room, agent: () => person, escapeHtml: String, colorTile: () => '', agentListLabel: (item) => item.name,
    initials: () => 'Q', timeAgo: () => 'now', modelInfo: () => ({ browser: true, remoteModel: 'SmolLM2-135M-Instruct-q0f16-MLC', label: 'This device / SmolLM2-135M-Instruct-q0f16-MLC', modelMeta: { label: 'SmolLM2 135M Instruct q0f16' } }), notify: message => notices.push(message),
    window: { hexigridCheckUsageBudget: async () => {}, HexiGridBrowserChat: { async completeTurn({ onProgress, signal }) {
      if (cancelNext) {
        localSignal = signal;
        return new Promise(resolve => { finishLocal = resolve; });
      }
      onProgress({ generating: true, text: 'partial cached output' });
      assert.match(hintText, /Generating locally with SmolLM2 135M Instruct q0f16/);
      onProgress({ text: 'https://model-host.invalid/private-runtime-detail', progress: 0.426 });
      assert.match(hintText, /Preparing SmolLM2 135M Instruct q0f16 · 43%/);
      onProgress({ generating: true, text: 'partial output' });
      assert.match(hintText, /Generating locally with SmolLM2 135M Instruct q0f16/);
      return { content: 'READY', inputTokens: null, outputTokens: null };
    } } },
    api: async (url, options = {}) => {
      if (url.endsWith('/messages/user')) { room.messages.push({ role: 'user', content: JSON.parse(options.body).content }); return { room }; }
      if (url.endsWith('/messages/browser')) { const body = JSON.parse(options.body); receivedErrors.push(body.error || ''); room.messages.push({ role: 'agent', content: body.content }); return { room, replies: [] }; }
      if (url.endsWith('/stop')) return { stopped: false };
      if (url === '/api/rooms') return { rooms: [room, otherRoom] };
      throw new Error(`Unexpected API route ${url}`);
    }, DOMException });
  await loadChatUi(context);
  context.renderRooms = () => {};
  context.renderAll = () => {};
  await context.sendChat({ preventDefault() {} });
  assert.equal(state.chatTurn, null);
  assert.equal(receivedErrors[0], '');
  assert.equal(room.messages.at(-1).content, 'READY');
  assert.doesNotMatch(hintText, /model-host|private-runtime-detail|partial output/);
  cancelNext = true;
  input.value = 'Keep this owner message';
  const send = context.sendChat({ preventDefault() {} });
  await new Promise(resolve => setImmediate(resolve));
  const stop = context.stopChat();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(localSignal.aborted, true);
  assert.equal(notices.length, 0);
  finishLocal({ content: 'This arrived after Stop' });
  await Promise.all([send, stop]);
  assert.match(notices[0], /Reply stopped/);
  assert.equal(room.messages.at(-1).content, 'Keep this owner message');
  assert.equal(receivedErrors.length, 1);
});

test('failed browser-local inference becomes a visible recovery notice without cloud fallback', async () => {
  const input = { value: 'Say only READY.', focus() {} };
  const nodes = new Map([['#chatInput', input]]);
  const $ = (selector) => nodes.get(selector) || (nodes.set(selector, { value: '', textContent: '', innerHTML: '', disabled: false, hidden: false, options: [{}], addEventListener() {}, setAttribute() {}, dataset: {}, classList: { toggle() {}, add() {}, remove() {} }, querySelector() { return null; }, querySelectorAll() { return []; } }), nodes.get(selector));
  const room = { id: 'room', name: 'QA', agentIds: ['local'], messages: [] };
  const otherRoom = { id: 'other', name: 'Other', agentIds: ['local'], messages: [] };
  const person = { id: 'local', name: 'Local QA', transport: 'local-opencode', model: 'browser-model' };
  const state = { data: { rooms: [room, otherRoom], agents: [person], settings: {}, memories: [] }, activeRoomId: room.id, chatTurn: null };
  const routes = [];
  const notices = [];
  const recovery = 'The browser could not download or prepare the local model. Check your connection and available storage, then retry or choose a smaller model. HexiGrid will not send your prompt to a cloud model automatically.';
  let failure = new Error(recovery);
  const context = vm.createContext({ state, avatarMarkup: () => '', safeAgentColor: () => '', $, $$: () => [], window: {}, document: { querySelector: $, querySelectorAll: () => [], addEventListener() {} }, AbortController, crypto: { randomUUID },
    activeRoom: () => state.data.rooms.find((item) => item.id === state.activeRoomId), agent: () => person, escapeHtml: (value) => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
    colorTile: () => '', agentListLabel: (item) => item.name, initials: () => 'Q', timeAgo: () => 'now',
    modelInfo: () => ({ browser: true, remoteModel: 'SmolLM2-135M-Instruct-q0f16-MLC', label: 'This device / SmolLM2-135M-Instruct-q0f16-MLC', modelMeta: { label: 'SmolLM2 135M Instruct q0f16' } }),
    notify(message) { notices.push(message); },
    window: { hexigridCheckUsageBudget: async () => {}, HexiGridBrowserChat: { async completeTurn() {
      if (!failure.code) state.activeRoomId = otherRoom.id;
      throw failure;
    } } },
    api: async (url, options = {}) => {
      routes.push(url);
      if (url.endsWith('/messages/user')) { room.messages.push({ role: 'user', author: 'You', content: JSON.parse(options.body).content }); return { room }; }
      if (url.endsWith('/messages/browser')) {
        const body = JSON.parse(options.body);
        room.messages.push({ role: 'system', author: person.name, agentId: person.id, content: `On-device model unavailable: ${body.error}`, delivery: 'local-only' });
        return { room, replies: [] };
      }
      throw new Error(`Unexpected fallback route ${url}`);
    }, DOMException });
  await loadChatUi(context);
  context.renderAll = () => context.renderRooms();
  await context.sendChat({ preventDefault() {} });
  assert.equal(input.value, '', 'a failure in the prior room does not replace the selected room draft');
  state.activeRoomId = room.id;
  context.renderRooms();
  const rendered = nodes.get('#messageList').innerHTML;
  assert.deepEqual(routes, ['/api/rooms/room/messages/user', '/api/rooms/room/messages/browser']);
  assert.match(rendered, /On-device model unavailable/);
  assert.match(rendered, /Check your connection and available storage/);
  assert.match(rendered, /will not send your prompt to a cloud model automatically/);
  assert.doesNotMatch(rendered, /huggingface|private-runtime-detail|partial output/i);
  assert.equal(room.messages[0].role, 'user');
  assert.equal(room.messages[0].content, 'Say only READY.');
  assert.equal(room.messages.at(-1).role, 'system');
  assert.equal(room.messages.at(-1).delivery, 'local-only');
  assert.equal(input.value, 'Say only READY.');
  assert.match(nodes.get('#composerHint').textContent, /previous prompt is saved above.*composer keeps a retry draft/i);

  failure = Object.assign(new Error('The chat project changed. Send the message again.'), { code: 'BROWSER_TURN_CHANGED' });
  await context.sendChat({ preventDefault() {} });
  assert.deepEqual(routes.slice(2), ['/api/rooms/room/messages/user']);
  assert.equal(notices.at(-1), failure.message);
  assert.equal(room.messages.at(-1).role, 'user');
  assert.equal(input.value, 'Say only READY.');
});

test('a local reply save failure preserves escaped output and retries saving without inference or a false model error', async () => {
  const nodes = new Map();
  const $ = selector => nodes.get(selector) || (nodes.set(selector, { value: '', textContent: '', innerHTML: '', disabled: false, hidden: false, options: [{}], focus() {}, addEventListener() {}, setAttribute() {}, dataset: {}, classList: { toggle() {}, add() {}, remove() {} }, querySelector() { return null; }, querySelectorAll() { return []; } }), nodes.get(selector));
  const room = { id: 'room', name: 'QA', agentIds: ['local'], messages: [] };
  const other = { id: 'other', name: 'Other', agentIds: [], messages: [] };
  const person = { id: 'local', name: 'Local QA', transport: 'local-opencode', model: 'browser-model' };
  const state = { data: { rooms: [room, other], agents: [person], settings: {}, memories: [] }, activeRoomId: room.id, chatTurn: null };
  let generations = 0;
  let saveFailure = '';
  const staleMessage = 'The chat or Workspace access changed before the reply could be saved. Send your message again.';
  const saves = [], notices = [];
  const context = vm.createContext({ state, avatarMarkup: () => '', safeAgentColor: () => '', $, window: {}, document: { querySelector: $, querySelectorAll: () => [], addEventListener() {} }, AbortController, crypto: { randomUUID },
    activeRoom: () => state.data.rooms.find(item => item.id === state.activeRoomId), agent: () => person,
    escapeHtml: value => String(value).replaceAll('<', '&lt;').replaceAll('>', '&gt;'), colorTile: () => '', agentListLabel: item => item.name, initials: () => 'Q', timeAgo: () => 'now',
    modelInfo: () => ({ browser: true, remoteModel: 'test-local' }), notify: text => notices.push(text),
    window: { hexigridCheckUsageBudget: async () => {}, HexiGridBrowserChat: { async completeTurn() { generations++; return { content: '<script>Harmless QA</script>', inputTokens: 2, outputTokens: 3, workspaceContextTag: 'fixture-workspace-tag' }; } } },
    api: async (url, options) => {
      const body = JSON.parse(options.body);
      if (url.endsWith('/messages/user')) { room.messages.push({ role: 'user', content: body.content }); return { room }; }
      assert.ok(url.endsWith('/messages/browser'), 'no cloud route is used');
      saves.push(body);
      if (saveFailure === 'stale') throw Object.assign(new Error(staleMessage), { body: { code: 'BROWSER_TURN_CHANGED' } });
      if (saveFailure === 'offline' || saves.length <= 2) throw new Error('Local server disconnected');
      return { room: { ...room, messages: [...room.messages, { role: 'agent', content: body.content }] } };
    } });
  await loadChatUi(context);
  context.renderAll = () => context.renderRooms();
  $('#chatInput').value = 'Test';
  await context.sendChat({ preventDefault() {} });
  assert.equal(generations, 1);
  assert.equal(saves.length, 1, 'failed persistence is not submitted as a model failure');
  assert.equal(saves[0].error, undefined);
  assert.match($('#messageList').innerHTML, /save not confirmed.*&lt;script&gt;Harmless QA/s);
  assert.match($('#messageList').innerHTML, /Retry save/);
  assert.doesNotMatch($('#messageList').innerHTML, /<script>/);
  state.activeRoomId = other.id; context.renderRooms();
  assert.doesNotMatch($('#messageList').innerHTML, /Harmless QA/);
  await context.saveLocalReply(saves[0].replyId);
  assert.match(notices.at(-1), /still not confirmed/);
  state.activeRoomId = room.id; context.renderRooms();
  assert.match($('#messageList').innerHTML, /Retry save/);
  await context.saveLocalReply(saves[0].replyId);
  assert.equal(generations, 1);
  assert.equal(new Set(saves.map(body => body.replyId)).size, 1);
  assert.equal(room.messages.at(-1).content, '<script>Harmless QA</script>');
  assert.doesNotMatch($('#messageList').innerHTML, /Retry save|save not confirmed/);
  assert.match(notices.at(-1), /model was not run again/);
  assert.ok(saves.every(body => body.workspaceContextTag === 'fixture-workspace-tag'));

  saveFailure = 'stale';
  $('#chatInput').value = 'Check a revoked file';
  await context.sendChat({ preventDefault() {} });
  assert.equal(notices.at(-1), staleMessage);
  assert.doesNotMatch($('#messageList').innerHTML, /Retry save|save not confirmed/);
  assert.equal(room.messages.at(-1).content, 'Check a revoked file');

  saveFailure = 'offline';
  $('#chatInput').value = 'Check a file before reconnecting';
  await context.sendChat({ preventDefault() {} });
  assert.match($('#messageList').innerHTML, /Retry save/);
  saveFailure = 'stale';
  await context.saveLocalReply(saves.at(-1).replyId);
  assert.equal(generations, 3, 'attempting to save does not run inference again');
  assert.equal(notices.at(-1), staleMessage);
  assert.doesNotMatch($('#messageList').innerHTML, /Retry save|save not confirmed/);
  assert.equal(room.messages.at(-1).content, 'Check a file before reconnecting');
});
