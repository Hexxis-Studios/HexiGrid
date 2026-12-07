import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../public/live-call.js', import.meta.url), 'utf8');
const rendererSource = await readFile(new URL('../public/view-renderers.js', import.meta.url), 'utf8');
const appSource = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
const profileLabelSource = appSource.slice(appSource.indexOf('function agentListLabel('), appSource.indexOf('function providerCanAnswer('));
const linkPresenceSource = rendererSource.slice(rendererSource.indexOf('  function linkPresence('), rendererSource.indexOf('  function orderAgents('));
const linkPresence = vm.runInNewContext(`(() => { ${linkPresenceSource}; return linkPresence; })()`);

test('Calls starts online paired agents and keeps heartbeat and access restrictions', async () => {
  const calls = [];
  const callRequests = [];
  const notifications = [];
  let ignoreContactSave = false;
  const list = { innerHTML: '' };
  const status = { textContent: '', classList: { toggle() {} } };
  const listeners = {};
  const bridge = { enabled: true, linkId: 'link-serenity', mediaGrants: { microphone: true, speaker: true } };
  const state = { data: {
    settings: { desktopBridge: bridge },
    agents: [{ id: 'agent-serenity', name: 'Serenity', accountLabel: 'Muse' }, { id: 'agent-other', name: 'Another agent' }],
    agentLinks: [
      { id: 'link-serenity', agentId: 'agent-serenity', status: 'online', authorizationStatus: 'connected', identity: { name: 'Serenity', provider: 'Muse' }, capabilities: ['messages'], grantedCapabilities: ['microphone-listen', 'speaker-output', 'camera-view'] },
      { id: 'link-other', agentId: 'agent-other', status: 'connected', identity: { name: 'Another agent', provider: 'Local' }, capabilities: ['messages'] }
    ]
  } };
  const document = {
    querySelector(selector) { return selector === '#callDirectoryList' ? list : selector === '#liveStatus' ? status : null; },
    addEventListener(type, callback) { listeners[type] = callback; }
  };
  const media = {
    state: () => ({ microphone: true, speaker: true }),
    prepareCallAudioFromGesture: () => { calls.push('browser-media-prompt'); return Promise.resolve(); },
    setKind: async (kind, enabled) => { calls.push(`media:${kind}:${enabled}`); },
    setMicrophoneMuted() {}, setVoicePlaybackMuted() {}, stop: async () => {}
  };
  const window = {
    HexiGridViewRenderers: { linkPresence },
    HexiGridDesktopMedia: media,
    HexiGridIncomingVoiceCall: { hasLiveCall: () => false, openFloatingCallFromGesture: () => calls.push('open-floating-call'), update: (input) => calls.push(`call-ui:${input.voiceCall.status}`), requestCameraOnAnswer: callId => calls.push(`camera-on-answer:${callId}`) },
    addEventListener() {}
  };
  const api = async (pathname, options = {}) => {
    calls.push(`api:${pathname}`);
    if (pathname === '/api/settings') {
      const patch = JSON.parse(options.body);
      if (!ignoreContactSave) state.data.settings = { ...state.data.settings, ...patch };
      return { settings: state.data.settings };
    }
    if (pathname === '/api/desktop-bridge') return { bridge };
    if (pathname === '/api/desktop-bridge/voice-call/start') {
      callRequests.push(JSON.parse(options.body));
      return { voiceCall: { id: 'call-1', linkId: 'link-serenity', direction: 'owner-to-agent', status: 'offered' } };
    }
    throw new Error(`Unexpected call: ${pathname}`);
  };
  vm.runInNewContext(profileLabelSource + source, { document, window, state, api, modelInfo: id => id === 'ready-model' ? { id } : null, linkedAgentName: link => link?.identity?.name || 'Agent', notify: (...args) => notifications.push(args), location: { search: '' }, URLSearchParams, setTimeout() {}, clearTimeout, Date, String, Number, Boolean, Math, Promise, console });
  window.HexiGridLiveCall.renderCallDirectory();
  assert.match(list.innerHTML, /Serenity/);
  assert.match(list.innerHTML, /data-call-start="link-serenity"/);
  assert.match(list.innerHTML, /data-call-video="true"[^>]*aria-label="Video call Serenity"/);
  assert.doesNotMatch(list.innerHTML, /data-call-start="link-serenity" disabled/);
  assert.match(list.innerHTML, /Ready to call/);
  assert.doesNotMatch(list.innerHTML, /Reconnect this agent to call/);
  assert.match(list.innerHTML, /data-call-start="link-other" disabled/);

  const target = { dataset: { callStart: 'link-serenity' } };
  listeners.click({ target: { closest: selector => selector === '[data-call-start]' ? target : null } });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls.slice(0, 5), [
    'browser-media-prompt', 'open-floating-call', 'api:/api/desktop-bridge',
    'api:/api/desktop-bridge/voice-call/start', 'call-ui:offered'
  ]);
  assert.ok(calls.includes('call-ui:offered'));
  assert.ok(!calls.some(call => call.startsWith('camera-on-answer:')));
  assert.equal(callRequests.at(-1).video, false);
  target.dataset.callVideo = 'true';
  listeners.click({ target: { closest: selector => selector === '[data-call-start]' ? target : null } });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(calls.includes('camera-on-answer:call-1'));
  assert.equal(callRequests.at(-1).video, true);

  const pairedLink = state.data.agentLinks[0];
  for (const heartbeat of ['degraded', 'offline']) {
    pairedLink.status = heartbeat;
    window.HexiGridLiveCall.renderCallDirectory();
    assert.match(list.innerHTML, /data-call-start="link-serenity" disabled/);
  }
  pairedLink.status = 'online';
  const permissions = pairedLink.grantedCapabilities;
  pairedLink.grantedCapabilities = ['microphone-listen'];
  window.HexiGridLiveCall.renderCallDirectory();
  assert.match(list.innerHTML, /data-call-start="link-serenity" disabled/);
  pairedLink.grantedCapabilities = permissions;
  bridge.enabled = false;
  window.HexiGridLiveCall.renderCallDirectory();
  assert.match(list.innerHTML, /data-call-start="link-serenity" disabled/);
  bridge.enabled = true;
  pairedLink.authorizationStatus = 'stale';
  window.HexiGridLiveCall.renderCallDirectory();
  assert.match(list.innerHTML, /data-call-start="link-serenity" disabled/);
  const attemptsBefore = calls.length;
  listeners.click({ target: { closest: selector => selector === '[data-call-start]' ? target : null } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, attemptsBefore, 'an invalid Link never starts capture or calls the API');
  pairedLink.authorizationStatus = 'revoked';
  window.HexiGridLiveCall.renderCallDirectory();
  assert.doesNotMatch(list.innerHTML, /data-call-start="link-serenity"/);
  listeners.click({ target: { closest: selector => selector === '[data-call-start]' ? target : null } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, attemptsBefore, 'a revoked Link cannot start capture or calls');
  pairedLink.authorizationStatus = 'connected';
  state.data.agents[0].name = state.data.agents[1].name;
  window.HexiGridLiveCall.renderCallDirectory();
  assert.match(list.innerHTML, /data-call-start="link-serenity"\s+aria-label="Call Another agent · renity"/);
  assert.match(list.innerHTML, /Open Another agent · -other profile/);

  const linkSnapshot = JSON.stringify(state.data.agentLinks);
  await window.HexiGridLiveCall.setContactVisibility('link-other', false);
  assert.deepEqual([...state.data.settings.hiddenCallContacts], ['agent-other']);
  assert.doesNotMatch(list.innerHTML, /data-call-start="link-other"/);
  assert.match(list.innerHTML, /data-call-start="link-serenity"/);
  window.HexiGridLiveCall.renderCallDirectory();
  assert.doesNotMatch(list.innerHTML, /data-call-start="link-other"/, 'refresh respects the saved workspace preference');
  await window.HexiGridLiveCall.setContactVisibility('link-other', true);
  assert.match(list.innerHTML, /data-call-start="link-other"/);
  assert.equal(JSON.stringify(state.data.agentLinks), linkSnapshot, 'removing/restoring a contact cannot change its Link or capabilities');
  state.data.settings.hiddenCallContacts = ['link-other'];
  window.HexiGridLiveCall.renderCallDirectory();
  assert.doesNotMatch(list.innerHTML, /data-call-start="link-other"/, 'legacy Link preferences hide the profile');
  await window.HexiGridLiveCall.setContactVisibility('agent-other', false);
  const otherLink = state.data.agentLinks[1];
  otherLink.id = 'link-replacement';
  window.HexiGridLiveCall.renderCallDirectory();
  assert.doesNotMatch(list.innerHTML, /data-call-start="link-replacement"/, 'a replacement Link does not restore a hidden profile');
  otherLink.purpose = 'profile-return';
  Object.assign(state.data.agents[1], { transport: 'local-opencode', model: 'ready-model', voiceProfile: { callingEnabled: true } });
  await window.HexiGridLiveCall.setContactVisibility('agent-other', true);
  assert.doesNotMatch(list.innerHTML, /data-call-start="link-replacement"/, 'a profile return Link cannot become a call route');
  assert.match(list.innerHTML, /data-direct-call="agent-other"/, 'a profile return Link leaves a configured local call available');
  assert.match(list.innerHTML, /data-call-hide="agent-other"/, 'the unpaired profile can still be removed from the phonebook');
  delete otherLink.purpose;
  otherLink.id = 'link-other';
  window.HexiGridLiveCall.renderCallDirectory();
  ignoreContactSave = true;
  await window.HexiGridLiveCall.setContactVisibility('link-other', false);
  assert.match(list.innerHTML, /data-call-start="link-other"/);
  assert.match(notifications.at(-1)[0], /was not saved/, 'a server that ignores the preference cannot report success');
});
