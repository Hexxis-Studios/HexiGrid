import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

for (const android of [true, false]) test(`${android ? 'Android model' : 'Desktop CLI'} call records a conversation, pauses listening for the reply, and ends cleanly`, async () => {
  const source = await readFile(new URL('../public/live-call.js', import.meta.url), 'utf8');
  const listeners = {}, recognizers = [], spoken = [];
  const elements = new Map();
  const node = selector => {
    if (!elements.has(selector)) elements.set(selector, { value: '', textContent: '', innerHTML: '', hidden: false, checked: false, classList: { toggle() {} }, removeAttribute() {} });
    return elements.get(selector);
  };
  const state = { data: { settings: {}, agents: [{ id: 'agent-a', name: 'Agent', model: 'provider:a:model',
    ...(android ? {} : { transport: 'local-opencode', voiceProfile: { callingEnabled: true } }) },
    { id: 'agent-off', name: 'Unconfigured', transport: 'local-opencode', model: 'provider:a:model', voiceProfile: { callingEnabled: false } }], rooms: [], agentLinks: [], memories: [] } };
  class Recognition {
    constructor() { this.processLocally = true; recognizers.push(this); }
    start() { this.onstart?.(); }
    abort() { this.aborted = true; }
  }
  let savedRoom, roomCreates = 0;
  const api = async (path, options = {}) => {
    if (path === '/api/rooms') {
      savedRoom = { id: `room-${++roomCreates}`, ...JSON.parse(options.body), messages: [] };
      if (!android) state.data.rooms.push({ ...savedRoom }); // The room event wins the race with the POST.
      return { room: { ...savedRoom } };
    }
    if (path.endsWith('/messages/user')) { savedRoom.messages.push({ id: 'owner-one', role: 'user', content: JSON.parse(options.body).content }); return { room: { ...savedRoom }, ownerMessageId: 'owner-one' }; }
    if (path.endsWith('/messages')) {
      const body = JSON.parse(options.body);
      assert.equal(body.parentMessageId, 'owner-one');
      assert.ok(body.requestId);
      savedRoom.messages.push({ id: 'reply-one', role: 'agent', agentId: 'agent-a', content: 'Hello back' });
      return { room: { ...savedRoom } };
    }
    throw Error(`Unexpected path ${path}`);
  };
  const document = { visibilityState: 'visible', hidden: false, querySelector: node, addEventListener: (name, fn) => { listeners[name] = fn; } };
  const window = { SpeechRecognition: Recognition, ...(android ? { HexiGridAndroidProviderHttp: {} } : {}), HexiGridLiveVoice: { speak: (text, agent, options) => { spoken.push({ text, options }); return true; }, stop() {} }, addEventListener() {} };
  const context = { window, document, state, api, crypto, modelInfo: () => ({ browser: false }), notify() {}, navigator: { language: 'en-US' },
    location: { search: '' }, URLSearchParams, AbortController, setTimeout() {}, clearTimeout, Date, String, Number, Boolean, Math, Promise };
  vm.runInNewContext(source, context);
  window.HexiGridLiveCall.renderCallDirectory();
  assert.match(node('#callDirectoryList').innerHTML, /data-direct-call="agent-a"/);
  assert.match(node('#callDirectoryList').innerHTML, /data-call-setup="agent-off"/);
  assert.equal(window.HexiGridLiveCall.callingEnabled(state.data.agents[0]), true);
  assert.equal(window.HexiGridLiveCall.callingEnabled(state.data.agents[1]), false);
  assert.equal(window.HexiGridLiveCall.callingEnabled(null), false, 'new profiles keep the opt-in');
  assert.equal(window.HexiGridLiveCall.callingEnabled({}), android, 'existing phone profiles keep their original availability');
  if (!android) {
    state.data.agents.push({ id: 'new-profile', name: 'New QA profile', transport: 'agent-link', avatarImage: 'qa-avatar' });
    state.data.agentLinks.push(
      { id: 'old-link', agentId: 'new-profile', status: 'stale' },
      { id: 'new-link', agentId: 'new-profile', status: 'connected', grantedCapabilities: ['microphone-listen', 'speaker-output'] },
      { id: 'orphan-link', agentId: 'missing-profile', status: 'connected' }
    );
    state.data.settings.desktopBridge = { enabled: true };
    context.linkedAgentName = link => state.data.agents.find(agent => agent.id === link?.agentId)?.name || 'Orphan';
    window.HexiGridViewRenderers = { linkPresence: link => ({ state: link.status === 'connected' ? 'online' : 'offline' }) };
    window.HexiGridAvatarMarkup = agent => `<span>${agent.avatarImage || ''}</span>`;
    window.HexiGridLiveCall.renderCallDirectory();
    assert.match(node('#callDirectoryList').innerHTML, /Open New QA profile profile/);
    assert.match(node('#callDirectoryList').innerHTML, /qa-avatar/);
    assert.match(node('#callDirectoryList').innerHTML, /data-call-start="new-link"/);
    assert.doesNotMatch(node('#callDirectoryList').innerHTML, /old-link|orphan-link/);
    Object.assign(state.data.agents.at(-1), { name: 'Renamed QA profile', avatarImage: 'updated-avatar' });
    window.HexiGridLiveCall.renderCallDirectory();
    assert.match(node('#callDirectoryList').innerHTML, /Open Renamed QA profile profile/);
    assert.match(node('#callDirectoryList').innerHTML, /updated-avatar/);
  }
  const button = { dataset: { directCall: 'agent-a' }, hasAttribute: () => false };
  const click = target => listeners.click({ target: { closest: selector => selector.startsWith('[data-direct-call]') ? target : null } });
  click(button);
  click(button);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(recognizers.length, 1);
  assert.equal(roomCreates, 0, 'starting a call without speaking must not create an empty chat');
  assert.equal(node('#liveRoomSelect').value, '');
  const final = [{ transcript: 'Hello' }]; final.isFinal = true;
  recognizers[0].onresult({ resultIndex: 0, results: [final] });
  if (!android) {
    node('#liveMessageInput').value = 'Hello';
    listeners.submit({ target: { id: 'liveMessageForm' }, preventDefault() {} });
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(roomCreates, 1);
  assert.equal(state.data.rooms.length, 1);
  assert.equal(node('#liveRoomSelect').value, 'room-1');
  assert.match(savedRoom.name, /^Call · Agent · \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC$/);
  assert.equal(recognizers[0].aborted, true);
  assert.equal(spoken[0].text, 'Hello back');
  assert.deepEqual(savedRoom.messages.map(message => message.content), ['Hello', 'Hello back']);
  assert.equal(recognizers.length, 1);
  spoken[0].options.onDone();
  assert.equal(recognizers.length, 2);
  spoken[0].options.onDone();
  assert.equal(recognizers.length, 2, 'duplicate audio completion must not toggle listening back off');
  const mute = { hasAttribute: name => name === 'data-direct-mute', dataset: {} };
  listeners.click({ target: { closest: selector => selector.startsWith('[data-direct-call]') ? mute : null } });
  assert.equal(recognizers[1].aborted, true);
  listeners.click({ target: { closest: selector => selector.startsWith('[data-direct-call]') ? mute : null } });
  assert.equal(recognizers.length, 3);
  const end = { hasAttribute: name => name === 'data-direct-end', dataset: {} };
  click(end);
  assert.equal(recognizers[2].aborted, true);
  assert.match(node('#liveStatus').textContent, /Call ended/);
  click(button);
  assert.equal(node('#liveRoomSelect').value, '', 'the previous chat is not the new call destination');
  click(end);
  assert.equal(roomCreates, 1);
  assert.equal(node('#liveStatus').textContent, 'Call ended.');
  context.showView = () => {};
  await window.HexiGridLiveCall.requestCallFromChat({ agentId: 'agent-a', roomId: 'room-1' });
  assert.equal(node('#liveRoomSelect').value, 'room-1');
  click(end);
  assert.equal(roomCreates, 1);
  await window.HexiGridLiveCall.requestCallFromChat({ agentId: 'agent-a', roomId: 'room-1', transcriptDestination: 'new-chat' });
  assert.doesNotMatch(node('#liveTranscript').innerHTML, /Hello/, 'a new call starts with a clean transcript');
  assert.equal(node('#liveSaveTranscript').disabled, true);
  node('#liveMessageInput').value = 'Second call';
  listeners.submit({ target: { id: 'liveMessageForm' }, preventDefault() {} });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(roomCreates, 2);
  assert.equal(node('#liveRoomSelect').value, 'room-2');
  assert.equal(state.data.rooms.length, 2);
  assert.notEqual(state.data.rooms[0].name, state.data.rooms[1].name);
  assert.equal(state.data.rooms[0].messages[0].content, 'Hello');
  assert.equal(state.data.rooms[1].messages[0].content, 'Second call');
  assert.match(node('#liveTranscript').innerHTML, /Second call/);
  assert.doesNotMatch(node('#liveTranscript').innerHTML, />Hello</);
  click(end);
});
