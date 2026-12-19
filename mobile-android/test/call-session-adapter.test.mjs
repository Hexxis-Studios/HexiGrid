import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../android-call-session.js', import.meta.url), 'utf8');

test('Android call session exposes an active background state and native mute/end actions', async () => {
  let nativeListener;
  const events = [];
  const plugin = {
    addListener: async (_, listener) => { nativeListener = listener; return { remove() {} }; },
    start: async ({ agentName, sessionId }) => ({ active: agentName === 'Fixture Agent', muted: false, sessionId }),
    update: async ({ muted }) => ({ active: true, muted }),
    status: async () => ({ active: true, muted: false, sessionId: 'fixture-call-a' }),
    stop: async () => ({ active: false, muted: true })
  };
  class CustomEvent { constructor(type, init) { this.type = type; this.detail = init.detail; } }
  const context = {
    CustomEvent,
    window: {
      Capacitor: { Plugins: { HexiCallSession: plugin } },
      addEventListener() {},
      dispatchEvent(event) { events.push(event); }
    }
  };
  vm.runInNewContext(source, context);
  await new Promise(resolve => setImmediate(resolve));
  const call = context.window.HexiGridAndroidCall;
  assert.deepEqual(JSON.parse(JSON.stringify(await call.start({ sessionId: 'fixture-call-a', agentName: 'Fixture Agent' }))), { active: true, muted: false, sessionId: 'fixture-call-a' });
  assert.equal(call.isActive(), true);
  nativeListener({ action: 'end', muted: true, sessionId: 'old-call' });
  assert.equal(call.isActive(), true);
  nativeListener({ action: 'mute', muted: true, sessionId: 'fixture-call-a' });
  assert.equal(call.isMuted(), true);
  assert.deepEqual(JSON.parse(JSON.stringify(events.at(-1).detail)), { action: 'mute', muted: true, sessionId: 'fixture-call-a' });
  nativeListener({ action: 'end', muted: true, sessionId: 'fixture-call-a' });
  assert.equal(call.isActive(), false);
  assert.equal(call.isMuted(), true);
});

test('Android call page explains when switching apps is supported', async () => {
  const source = await readFile(new URL('../../public/live-call.js', import.meta.url), 'utf8');
  assert.match(source, /On Android 11 and newer, you can switch apps during a call/);
  assert.match(source, /Older Android versions need HexiGrid open/);
});

test('ending an Android call during startup cannot resurrect it with a late native acknowledgement', async () => {
  let acknowledge;
  const stopped = [];
  const window = { Capacitor: { Plugins: { HexiCallSession: {
    addListener() {}, start: () => new Promise(resolve => { acknowledge = resolve; }), stop: async ({ sessionId }) => stopped.push(sessionId),
  } } } };
  vm.runInNewContext(source, { window });
  const call = window.HexiGridAndroidCall;
  const startup = call.start({ sessionId: 'fixture-call-a' });
  assert.equal(call.start({ sessionId: 'fixture-call-a' }), startup);
  await call.stop({ sessionId: 'fixture-call-a' });
  acknowledge({ active: true, muted: false, sessionId: 'fixture-call-a' });
  assert.equal((await startup).active, false);
  assert.deepEqual(stopped, ['fixture-call-a']);
});

test('Android recovers only the matching native call and honors mute, reload, and system end', async () => {
  const liveSource = await readFile(new URL('../../public/live-call.js', import.meta.url), 'utf8');
  const sessionId = 'fixture-session-a';
  const key = 'hexigrid-android-call-session-v1';
  function harness(id = sessionId, roomId = 'room-a') {
    const snapshot = { sessionId: id, agentId: 'agent-a', roomId };
    const localStorage = new Map([[key, JSON.stringify(snapshot)]]);
    const state = { data: { settings: {}, agents: [{ id: 'agent-a', name: 'Fixture Agent' }], rooms: [{ id: 'room-a', name: 'Call', agentIds: ['agent-a'] }], agentLinks: [] } };
    const native = { active: true, sessionId, muted: true };
    const dom = new Map(), listeners = new Map(), windowEvents = new Map(), stops = [], recognizers = [];
    const node = selector => {
      if (!dom.has(selector)) dom.set(selector, { value: '', textContent: '', innerHTML: '', classList: { toggle() {} }, removeAttribute() {} });
      return dom.get(selector);
    };
    class Recognition { constructor() { this.processLocally = true; recognizers.push(this); } start() { this.onstart?.(); } abort() { this.aborted = true; } }
    const window = { addEventListener: (name, fn) => windowEvents.set(name, fn), SpeechRecognition: Recognition,
      HexiGridAndroidCall: { status: async () => ({ ...native }), isActive: candidate => candidate === sessionId, stop: async ({ sessionId }) => stops.push(sessionId) },
    };
    const document = { hidden: false, visibilityState: 'visible', querySelector: node, querySelectorAll: () => [], addEventListener: (name, fn) => listeners.set(name, fn) };
    vm.runInNewContext(liveSource.replace(/  bind\(\);\r?\n/, '  window.restoreCallForFixture = restoreAndroidCallAfterReload;\n  bind();\n'), {
      state, window, document, navigator: { language: 'en-US' }, location: { search: '' }, URLSearchParams, setTimeout() {}, clearTimeout,
      localStorage: { getItem: name => localStorage.get(name), setItem: (name, value) => localStorage.set(name, value), removeItem: name => localStorage.delete(name) },
    });
    return { window, document, native, localStorage, node, stops, recognizers, listeners, windowEvents };
  }
  const matching = harness();
  await matching.window.restoreCallForFixture();
  assert.match(matching.node('#liveStatus').textContent, /microphone muted/);
  assert.equal(matching.recognizers.length, 0);
  matching.windowEvents.get('hexigrid:android-call-action')({ detail: { action: 'mute', muted: false, sessionId } });
  assert.equal(matching.recognizers.length, 1);
  matching.windowEvents.get('beforeunload')();
  assert.equal(matching.recognizers[0].aborted, true);
  assert.equal(matching.localStorage.has(key), true);
  assert.deepEqual(matching.stops, []);
  matching.document.hidden = true;
  await matching.listeners.get('visibilitychange')();
  matching.native.active = false;
  matching.document.hidden = false;
  await matching.listeners.get('visibilitychange')();
  assert.match(matching.node('#liveStatus').textContent, /Call ended/);
  assert.equal(matching.localStorage.has(key), false);
  const stale = harness('other-session');
  await stale.window.restoreCallForFixture();
  assert.deepEqual(stale.stops, [sessionId]);
  assert.equal(stale.localStorage.has(key), false);
  assert.equal(stale.recognizers.length, 0);
  const newCall = harness(sessionId, '');
  await newCall.window.restoreCallForFixture();
  assert.equal(newCall.window.HexiGridLiveCall.activeCall(), true);
  assert.equal(newCall.node('#liveRoomSelect').value, '');
  assert.equal(JSON.parse(newCall.localStorage.get(key)).roomId, '');
  assert.deepEqual(newCall.stops, []);
  const removed = harness(sessionId, 'missing-room');
  await removed.window.restoreCallForFixture();
  assert.deepEqual(removed.stops, [sessionId]);
});

test('Android declares a private microphone and playback foreground service', async () => {
  const manifest = await readFile(new URL('../android/app/src/main/AndroidManifest.xml', import.meta.url), 'utf8');
  assert.match(manifest, /android:name="\.CallSessionService"[\s\S]*?android:exported="false"[\s\S]*?android:foregroundServiceType="microphone\|mediaPlayback"/);
  assert.match(manifest, /android\.permission\.FOREGROUND_SERVICE_MICROPHONE/);
  assert.match(manifest, /android\.permission\.FOREGROUND_SERVICE_MEDIA_PLAYBACK/);
  assert.match(manifest, /android\.permission\.POST_NOTIFICATIONS/);
});

test('a missing native call service is not reported as background-ready', () => {
  const context = { window: { Capacitor: { Plugins: {} } } };
  vm.runInNewContext(source, context);
  assert.equal(context.window.HexiGridAndroidCall, undefined);
});
