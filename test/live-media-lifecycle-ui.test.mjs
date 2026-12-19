import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../public/live-call.js', import.meta.url), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));

test('a failed frame reply is surfaced before the attachment is cleared or the call reports Ready', () => {
  const start = source.indexOf('      const replies = response.replies ??');
  const end = source.indexOf('      let speaking = false;', start);
  const select = vm.runInNewContext(`(response, room, agentItem, trace, previousReplies) => {
    ${source.slice(start, end)}
    return reply;
  }`);
  const failure = { id: 'failure', agentId: 'caller', role: 'system', delivery: 'failed', content: 'The selected CLI connection accepts text only here.' };
  const room = { messages: [failure] };
  const agent = { id: 'caller' };
  const trace = { turnRequestId: 'turn' };
  assert.throws(() => select({ replies: [failure] }, room, agent, trace, new Set()), /accepts text only/);
  assert.throws(() => select({}, room, agent, trace, new Set()), /accepts text only/);
  assert.equal(select({}, room, agent, trace, new Set(['failure'])), undefined);
  assert.equal(select({}, room, { id: 'other' }, trace, new Set()), undefined);
  assert.ok(end < source.indexOf('if (pendingFrame === stagedFrame) clearFrame()', end));
});

test('obsolete call replies cannot change the current status or transcript', async () => {
  const agent = { id:'agent', name:'QA caller' };
  const room = { id:'room', messages:[] };
  const entries = [], statuses = [];
  let failLate, finishCurrent;
  let replyCount = 0;
  const context = vm.createContext({
    directCall:null, turnController:null, finishTurnVoice:null, pendingFrame:'', AbortController, crypto,
    selectedAgent:() => agent, ensureRoom:async () => room, modelInfo:() => null, document:{querySelector:() => null},
    window:{}, clearFrame() {}, addEntry:(role,text) => entries.push([role,text]), setStatus:text => statuses.push(text),
    api:async (url, options) => {
      if (url.endsWith('/messages/user')) {
        return { room:{ ...room, messages:[...room.messages, { id:crypto.randomUUID(), role:'user', content:JSON.parse(options.body).content }] } };
      }
      return new Promise((resolve,reject) => {
        if (++replyCount === 1) failLate = reject;
        else finishCurrent = () => resolve({ room:{ ...room, messages:[...room.messages, { id:'reply', role:'agent', agentId:agent.id, content:'Current reply' }] } });
      });
    }
  });
  vm.runInContext(source.slice(source.indexOf('  async function sendToAgent('), source.indexOf('  function stopListening()')), context);
  const first = context.sendToAgent('First');
  await tick();
  const second = context.sendToAgent('Second');
  await tick();
  failLate(new Error('Obsolete transport failure'));
  await first;
  assert.equal(statuses.at(-1),'QA caller is thinking…');
  assert.deepEqual(entries,[['user','First'],['user','Second']]);
  finishCurrent();
  await second;
  assert.deepEqual(entries.at(-1),['agent','Current reply']);
  assert.equal(statuses.at(-1),'Ready');
});

test('Stop voice resumes the current direct call and keeps the written reply', async () => {
  const agent = { id:'agent',name:'QA caller' };
  const room = { id:'room', messages:[] };
  const active = { agentId:agent.id, waiting:false, muted:false };
  const entries = [], statuses = [];
  let listening = 0, stops = 0, done;
  const context = vm.createContext({
    directCall:active, turnController:null, finishTurnVoice:null, pendingFrame:'', AbortController, crypto,
    selectedAgent:() => agent, ensureRoom:async () => room, modelInfo:() => null,
    document:{querySelector:() => null, visibilityState:'visible'},
    window:{HexiGridLiveVoice:{speak:(_text,_agent,{onDone}) => { done=onDone; return true; }, stop:() => { stops++; }}},
    stopListening() {}, renderCallDirectory() {}, startListening:() => { listening++; },
    clearFrame() {}, addEntry:(role,text) => entries.push([role,text]), setStatus:text => statuses.push(text),
    api:async url => ({room:{ ...room, messages:url.endsWith('/messages/user') ? [{id:'owner-one',role:'user',content:'Hello'}]
      : [{ id:'reply', role:'agent', agentId:agent.id, content:'Keep this reply' }] }})
  });
  vm.runInContext(source.slice(source.indexOf('  async function sendToAgent('),source.indexOf('  function stopListening()')) +
    source.slice(source.indexOf('  function stopReply()'),source.indexOf('  async function saveTranscript()')),context);
  await context.sendToAgent('Hello');
  assert.equal(active.waiting,true);
  context.stopReply();
  assert.equal(active.waiting,false);
  assert.equal(listening,1);
  assert.equal(stops,1);
  done();
  assert.equal(listening,1,'a late voice callback cannot resume dictation twice');
  assert.deepEqual(entries,[['user','Hello'],['agent','Keep this reply']]);
  assert.match(statuses.at(-1), /full text stays in the transcript/i);
});

test('one Calls save captures the selected lines and reports a partial save truthfully', async () => {
  const old = { entryId:'old', role:'user', text:'Earlier call' };
  const first = { entryId:'first', role:'user', text:'This call' };
  const agent = { id:'agent', name:'QA caller' };
  const room = { id:'room', name:'QA destination', agentIds:[agent.id] };
  const contextSelection = { sessionId:'call-fixture', agentId:agent.id, roomId:room.id, previousEntries:new Set([old.entryId]) };
  let fileReady;
  let writeFails = true;
  const calls = [], statuses = [];
  const context = vm.createContext({
    transcript:[old,first], transcriptSaving:false, savedTranscript:null, transcriptContext:contextSelection,
    state:{ data:{agents:[agent], rooms:[room], liveTranscripts:[]} }, selectedAgent:() => ({name:'Other'}),
    window:{dispatchEvent(){}}, CustomEvent,
    selectedRoom:() => null, renderTranscript() {}, renderSavedTranscripts() {}, notify() {},
    setStatus:(text,error) => statuses.push([text,error]),
    api:async (url, options) => {
      calls.push([url,JSON.parse(options.body)]);
      if (url.endsWith('/call-transcripts')) return new Promise(resolve => { fileReady = () => resolve({room}); });
      if (writeFails) throw new Error('QA history unavailable');
      return {transcript:{id:'saved'}};
    }
  });
  vm.runInContext(source.slice(source.indexOf('  async function saveTranscript()'),source.indexOf('  async function deleteTranscript(')),context);
  const saving = context.saveTranscript();
  await context.saveTranscript();
  assert.equal(calls.length,1);
  const later = {entryId:'later',role:'agent',text:'Arrived after save'};
  context.transcript = [old,first,later];
  fileReady();
  await saving;
  assert.match(statuses.at(-1)[0], /Saved in Chat.*history could not be saved/i);
  assert.deepEqual(calls[0][1].entries,[first]);
  assert.deepEqual(calls[1][1].entries,[first]);
  writeFails = false;
  const retry = context.saveTranscript();
  assert.equal(calls.at(-1)[1].sessionId,'call-fixture');
  assert.deepEqual(calls.at(-1)[1].entries,[first,later]);
  fileReady();
  await retry;
  assert.match(statuses.at(-1)[0], /saved in Chat and in saved call history/i);
  await context.saveTranscript();
  assert.equal(calls.length,4);
});

function fixture(mediaDevices, { android = false, androidScreen } = {}) {
  const nodes = new Map(), listeners = new Map(), windowEvents = new Map();
  const node = selector => {
    if (selector === '.main-content') return null;
    if (!nodes.has(selector)) nodes.set(selector, { textContent: '', hidden: true, disabled: false, value: '', classList: { toggle() {} }, removeAttribute(name) { delete this[name]; } });
    return nodes.get(selector);
  };
  let stoppedSharing = 0;
  const window = { addEventListener: (name, fn) => windowEvents.set(name, fn),
    ...(android ? { HexiGridAndroidProviderHttp: {}, HexiGridRealtime: { stopVisualSharing() { stoppedSharing++; } } } : {}),
    HexiGridAndroidScreen: androidScreen,
  };
  const document = { querySelector: node, hidden: false, addEventListener: (name, fn) => listeners.set(name, fn),
    createElement: () => ({ getContext: () => ({ drawImage() {} }), toDataURL: () => 'data:image/jpeg;base64,c3ludGhldGlj' }),
  };
  vm.runInNewContext(source, { window, document, AbortController,
    navigator: { mediaDevices }, location: { search: '' }, URLSearchParams, setTimeout() {}, state: { data: {} } });
  const click = action => listeners.get('click')({ target: { closest: selector => selector === '[data-live-action]' ? { dataset: { liveAction: action } } : null } });
  const change = id => listeners.get('change')({ target: { matches: selectors => selectors.split(',').map(s => s.trim()).includes(`#${id}`) } });
  return { node, click, change, window, windowEvents, stoppedSharing: () => stoppedSharing,
    setHidden: hidden => { document.hidden = hidden; return listeners.get('visibilitychange')(); },
  };
}
function stream() {
  const tracks = ['audio', 'video'].map(kind => ({ kind, enabled: true, readyState: 'live', stopped: 0,
    stop() { this.stopped++; this.readyState = 'ended'; },
    addEventListener(name, callback) { if (name === 'ended') this.ended = callback; },
    revoke() { this.readyState = 'ended'; this.ended?.(); },
  }));
  return { tracks, getTracks: () => tracks, getAudioTracks: () => tracks.filter(t => t.kind === 'audio'), getVideoTracks: () => tracks.filter(t => t.kind === 'video') };
}

test('pending camera start is single-flight, stoppable and discards late granted tracks', async () => {
  let grant, calls = 0;
  const ui = fixture({ getUserMedia() { calls++; return new Promise(resolve => { grant = resolve; }); } });
  ui.click('start-media'); ui.click('start-media');
  assert.equal(calls, 1);
  assert.match(ui.node('#liveStatus').textContent, /Requesting camera/);
  assert.equal(ui.node('#liveStartMedia').disabled, true);
  assert.equal(ui.node('#liveStopMedia').disabled, false);
  ui.click('stop-media');
  const late = stream(); grant(late); await tick();
  assert.ok(late.tracks.every(t => t.stopped === 1));
  assert.equal(ui.node('#liveLocalVideo').srcObject, null);
  assert.equal(ui.node('#liveStatus').textContent, 'Ready');
  assert.equal(ui.node('#liveStopMedia').disabled, true);
});

test('Android closes previews and clears visual consent after the system revokes access', async () => {
  const camera = stream();
  const ui = fixture({ getUserMedia: async () => camera }, { android: true });
  ui.click('start-media'); await tick();
  Object.assign(ui.node('#liveLocalVideo'), { readyState: 2, videoWidth: 320, videoHeight: 240 });
  ui.click('capture-frame');
  ui.node('#liveAutoFrame').checked = true;
  ui.window.HexiGridLiveCall.updatePrivacy(true);
  camera.getVideoTracks()[0].revoke();
  assert.ok(camera.tracks.every(track => track.readyState === 'ended'));
  assert.equal(ui.node('#liveLocalVideo').srcObject, null);
  assert.equal(ui.node('#liveFramePreview').src, undefined);
  assert.equal(ui.node('#liveAutoFrame').checked, false);
  assert.equal(ui.stoppedSharing(), 1);
  assert.equal(ui.node('#livePrivacyBadge').textContent, 'PRIVATE PREVIEW');
  assert.equal(ui.node('#liveStartMedia').disabled, false);
  assert.equal(ui.node('#liveShareScreen').hidden, true);
  assert.equal(ui.node('#liveAndroidScreenHelp').hidden, false);
  assert.match(ui.node('#liveStatus').textContent, /access ended/);
});

test('Android releases backgrounded previews and ignores a camera grant that arrives after leaving Calls', async () => {
  const camera = stream();
  let finish;
  let requests = 0;
  const ui = fixture({ getUserMedia: () => ++requests === 1 ? Promise.resolve(camera) : new Promise(resolve => { finish = resolve; }) },
    { android: true });
  ui.click('start-media'); await tick();
  await ui.setHidden(true);
  assert.ok(camera.tracks.every(track => track.stopped === 1));
  assert.match(ui.node('#liveStatus').textContent, /Preview stopped/);
  await ui.setHidden(false);
  assert.equal(requests, 1);
  ui.click('start-media');
  ui.windowEvents.get('hexigrid:view-change')({ detail: { previousView: 'live', view: 'room' } });
  const late = stream();
  finish(late); await tick();
  assert.ok(late.tracks.every(track => track.stopped === 1));
  assert.equal(ui.node('#liveLocalVideo').srcObject, null);
});

test('locking an Android workspace clears an attached frame and shuts down a realtime call', async () => {
  const camera = stream();
  const ui = fixture({ getUserMedia: async () => camera }, { android: true });
  const stopped = [];
  ui.window.HexiGridRealtime.stop = () => stopped.push('realtime');
  ui.window.HexiGridAndroidCall = { stop: async () => stopped.push('native') };
  ui.click('start-media'); await tick();
  Object.assign(ui.node('#liveLocalVideo'), { readyState: 2, videoWidth: 320, videoHeight: 240 });
  ui.click('capture-frame');
  await ui.window.HexiGridLiveCall.closeWorkspaceMedia();
  assert.deepEqual(stopped, ['realtime', 'native']);
  assert.equal(ui.node('#liveFramePreview').src, undefined);
  assert.ok(camera.tracks.every(track => track.stopped === 1));
});

test('old camera rejection cannot overwrite a newer active preview', async () => {
  let rejectOld; const current = stream(); let calls = 0;
  const ui = fixture({ getUserMedia() { return ++calls === 1 ? new Promise((_, reject) => { rejectOld = reject; }) : Promise.resolve(current); } });
  ui.click('start-media'); ui.click('stop-media'); ui.click('start-media'); await tick();
  rejectOld(Object.assign(new Error('Old request denied'), { name: 'NotAllowedError' })); await tick();
  assert.equal(ui.node('#liveLocalVideo').srcObject, current);
  assert.equal(ui.node('#liveStatus').textContent, 'Camera and mic ready');
  ui.click('mute'); assert.equal(current.tracks[0].enabled, false);
  ui.click('camera'); assert.equal(current.tracks[1].enabled, false);
  ui.click('stop-media'); assert.ok(current.tracks.every(t => t.stopped === 1));
});

test('pending screen selection is cancellable and late screen tracks are discarded', async () => {
  let grant, calls = 0;
  const ui = fixture({ getDisplayMedia() { calls++; return new Promise(resolve => { grant = resolve; }); } });
  ui.click('screen'); ui.click('screen');
  assert.equal(calls, 1);
  assert.equal(ui.node('#liveStopMedia').disabled, false);
  ui.click('stop-media');
  const late = stream(); grant(late); await tick();
  assert.ok(late.tracks.every(t => t.stopped === 1));
  assert.equal(ui.node('#liveScreenVideo').srcObject, null);
  assert.equal(ui.node('#liveStatus').textContent, 'Ready');
});

test('Android screen chooser can hide the page, and closing Calls aborts the native session', async () => {
  const screen = stream();
  let grant, request;
  const ui = fixture({}, { android: true, androidScreen: {
    open({ signal }) {
      request = signal;
      signal.addEventListener('abort', () => screen.getTracks().forEach(track => track.stop()));
      return new Promise(resolve => { grant = resolve; });
    },
  } });
  ui.click('screen');
  await ui.setHidden(true);
  assert.equal(request.aborted, false, 'the OS chooser must still be able to return consent');
  await ui.setHidden(false);
  grant(screen);
  await tick();
  assert.equal(ui.node('#liveScreenVideo').srcObject, screen);
  await ui.setHidden(true);
  assert.equal(request.aborted, true);
  assert.equal(ui.node('#liveScreenVideo').srcObject, null);

  await ui.setHidden(false);
  ui.click('screen');
  ui.windowEvents.get('hexigrid:view-change')({ detail: { previousView: 'live', view: 'room' } });
  assert.equal(request.aborted, true, 'leaving Calls also cancels pending consent');
  const late = stream();
  grant(late);
  await tick();
  assert.ok(late.tracks.every(track => track.readyState === 'ended'));
  assert.equal(ui.node('#liveScreenVideo').srcObject, null);
});

test('privacy standing exposes staged frames, automatic sharing and disabled camera boundaries', async () => {
  const current = stream(), next = stream(); let captures = 0;
  const ui = fixture({ getUserMedia: async () => ++captures === 1 ? current : next });
  ui.click('start-media'); await tick();
  Object.assign(ui.node('#liveLocalVideo'), { readyState: 2, videoWidth: 320, videoHeight: 240 });
  assert.equal(ui.node('#livePrivacyBadge').textContent, 'PRIVATE PREVIEW');
  ui.click('capture-frame'); assert.equal(ui.node('#livePrivacyBadge').textContent, 'FRAME ATTACHED');
  ui.click('stop-media'); assert.match(ui.node('#liveSupportHint').textContent, /even if the preview is off/);
  ui.click('clear-frame'); assert.equal(ui.node('#livePrivacyBadge').textContent, 'PRIVATE PREVIEW');
  ui.node('#liveAutoFrame').checked = true; ui.change('liveAutoFrame');
  assert.equal(ui.node('#livePrivacyBadge').textContent, 'FRAMES ON SEND');
  ui.change('liveAgentSelect'); assert.equal(ui.node('#liveAutoFrame').checked, false);
  ui.click('start-media'); await tick(); ui.click('camera');
  assert.equal(next.getVideoTracks()[0].readyState, 'live'); assert.equal(next.getVideoTracks()[0].enabled, false);
  assert.equal(ui.window.HexiGridLiveCall.frameFromPreview(), '');
  ui.click('capture-frame'); assert.equal(ui.node('#liveFramePreview').src, undefined);
});
