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
    start: async ({ agentName }) => ({ active: agentName === 'Serenity', muted: false }),
    update: async ({ muted }) => ({ active: true, muted }),
    status: async () => ({ active: true, muted: false }),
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
  assert.deepEqual(JSON.parse(JSON.stringify(await call.start({ agentName: 'Serenity' }))), { active: true, muted: false });
  assert.equal(call.isActive(), true);
  nativeListener({ action: 'mute', muted: true });
  assert.equal(call.isMuted(), true);
  assert.deepEqual(JSON.parse(JSON.stringify(events.at(-1).detail)), { action: 'mute', muted: true });
  nativeListener({ action: 'end', muted: true });
  assert.equal(call.isActive(), false);
  assert.equal(call.isMuted(), true);
});

test('Android call page explains when switching apps is supported', async () => {
  const source = await readFile(new URL('../../public/live-call.js', import.meta.url), 'utf8');
  assert.match(source, /On Android 11 and newer, you can switch apps during a call/);
  assert.match(source, /Older Android versions need HexiGrid open/);
});

test('Android direct calls persist their room and restore or safely end after a WebView reload', async () => {
  const source = await readFile(new URL('../../public/live-call.js', import.meta.url), 'utf8');
  assert.match(source, /hexigrid-android-call-session-v1/);
  assert.match(source, /async function restoreAndroidCallAfterReload\(\)/);
  assert.match(source, /nativeState = await window\.HexiGridAndroidCall\.status\(\)/);
  assert.match(source, /if \(!agent \|\| !room\)[\s\S]*?window\.HexiGridAndroidCall\.stop\(\)/);
  assert.match(source, /showView\('live'\)/);
  assert.match(source, /window\.addEventListener\('hexigrid:rendered',[\s\S]*?restoreAndroidCallAfterReload/);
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
