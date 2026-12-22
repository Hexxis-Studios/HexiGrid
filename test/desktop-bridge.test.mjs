import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import vm from 'node:vm';
import { evaluatePolicy } from '../public/policy.mjs';
import { hasDeskDive } from '../lib/deskdive.mjs';
import {
  captureDesktopFrame,
  coordinateDesktopRequest,
  actDesktopUia,
  clearDesktopUiaTargets,
  defaultDesktopBridge,
  desktopBridgeAuthorized,
  dispatchDesktopInput,
  enforceDesktopRateLimit,
  inspectDesktopUia,
  legacyDesktopMediaGrants,
  normalizeDesktopBridge,
  normalizeDesktopInput,
  publicDesktopBridge,
  resumeDesktopControl,
  startDesktopBridge,
  stopDesktopBridge,
  takeDesktopControl
} from '../lib/desktop-bridge.mjs';
import { desktopBridgeFramePayload, handleDesktopBridgeRequest } from '../lib/desktop-bridge-routes.mjs';
import { publishBrowserDesktopFrame, resetBrowserDesktopFrameForTests } from '../lib/desktop-screen.mjs';
import { callMediaBridge } from '../lib/call-media-authority.mjs';
import { resetDesktopMediaForTests } from '../lib/desktop-media.mjs';
import { resetVoiceCallForTests } from '../lib/voice-call.mjs';

test.beforeEach(() => resetBrowserDesktopFrameForTests());
test.beforeEach(() => clearDesktopUiaTargets());
test.beforeEach(() => { resetDesktopMediaForTests(); resetVoiceCallForTests(); });
test.afterEach(() => { resetDesktopMediaForTests(); resetVoiceCallForTests(); });

test('signed desktop observation and control check their own grants and policy', async () => {
  const source = await readFile(new URL('../lib/agent-link-routes.mjs', import.meta.url), 'utf8');
  const start = source.indexOf('function currentDesktopLinkAuthority(');
  const end = source.indexOf('\nfunction desktopAuthorityGuard(', start);
  const authorize = vm.runInNewContext(`(${source.slice(start, end).trim()})`, { desktopBridgeAuthorized });
  const connection = { id: 'link', tokenHash: 'fixture', agentId: 'agent', status: 'connected', capabilities: ['desktop-view', 'desktop-control'] };
  const state = { agentLinks: [connection], settings: { desktopBridge: startDesktopBridge(null,
    { linkId: connection.id, viewGranted: true, controlGranted: true }) } };
  const ctx = { state, connectorPolicy(capability, risk) {
    const policy = evaluatePolicy({ workMode: 'research', approvalPolicy: 'full', capability, risk });
    return policy.decision === 'deny' ? { denied: true } : null;
  } };
  assert.equal(authorize(ctx, connection).viewGranted, true);
  assert.throws(() => authorize(ctx, connection, { control: true }), { status: 403 });
  connection.capabilities = ['desktop-control'];
  assert.throws(() => authorize(ctx, connection), { status: 403 });
  ctx.connectorPolicy = () => null;
  assert.throws(() => authorize(ctx, connection, { control: true }), { status: 403 });
});

test('owner desktop bridge start honors the effective policy and start/stop produce receipts', async () => {
  const connection = {
    id: 'link-desktop-route-qa', agentId: 'agent-desktop-route-qa', status: 'connected',
    identity: { name: 'Synthetic desktop agent' }, capabilities: ['desktop-view', 'desktop-control'],
    events: [], nextSequence: 1
  };
  const state = { settings: { desktopBridge: defaultDesktopBridge() }, agentLinks: [connection] };
  const receipts = [];
  const activity = [];
  let saves = 0;
  const invoke = async (pathname, body, connectorPolicy = () => null) => {
    let response;
    await handleDesktopBridgeRequest({}, {}, {
      state, pathname, method: 'POST', readBody: async () => body,
      json: (_res, status, value) => { response = { status, value }; },
      connectorPolicy,
      addReceipt: receipt => { receipts.push(receipt); return receipt; },
      addActivity: (...args) => activity.push(args),
      saveState: async () => { saves += 1; }
    });
    return response;
  };

  const denied = await invoke('/api/desktop-bridge/start', {
    linkId: connection.id, viewGranted: true, controlGranted: true, approved: true
  }, (capability, risk, approved) => {
    assert.deepEqual([capability, risk, approved], ['run_tools', 'critical', true]);
    return { denied: true, error: 'Planning mode blocks computer access.' };
  });
  assert.equal(denied.status, 403);
  assert.equal(state.settings.desktopBridge.enabled, false);
  assert.equal(receipts.length, 0);
  assert.equal(saves, 0);

  const started = await invoke('/api/desktop-bridge/start', {
    linkId: connection.id, viewGranted: true, controlGranted: true, approved: true
  });
  assert.equal(started.status, 200);
  assert.equal(started.value.bridge.enabled, true);
  assert.deepEqual(started.value.receipt, receipts[0]);
  assert.deepEqual({ action: receipts[0].action, capability: receipts[0].capability, risk: receipts[0].risk, status: receipts[0].status, source: receipts[0].source }, {
    action: 'desktop-bridge:start', capability: 'run_tools', risk: 'critical', status: 'completed', source: 'desktop-bridge'
  });
  assert.equal(connection.events[0].type, 'desktop.session.started');

  const stopped = await invoke('/api/desktop-bridge/stop', { approved: true });
  assert.equal(stopped.status, 200);
  assert.equal(stopped.value.bridge.enabled, false);
  assert.deepEqual({ action: receipts[1].action, capability: receipts[1].capability, risk: receipts[1].risk, status: receipts[1].status, source: receipts[1].source }, {
    action: 'desktop-bridge:stop', capability: 'emergency_stop', risk: 'critical', status: 'completed', source: 'desktop-bridge'
  });
  assert.ok(activity.length >= 2);
  assert.equal(saves, 2);
});

test('desktop bridge starts with no computer permission', () => {
  const initial = defaultDesktopBridge();
  assert.equal(initial.enabled, false);
  assert.equal(initial.controlGranted, false);
  for (const platform of ['linux', 'darwin', 'win32', 'android']) {
    assert.equal(publicDesktopBridge(initial, { platform }).supported, platform === 'win32' || hasDeskDive(platform));
  }
});

test('camera-only access survives normalization without granting screen view or control', () => {
  const bridge = startDesktopBridge(null, { linkId: 'camera-only', viewGranted: false, cameraGranted: true });
  const restored = normalizeDesktopBridge(JSON.parse(JSON.stringify(bridge)));
  assert.equal(restored.enabled, true);
  assert.equal(restored.viewGranted, false);
  assert.equal(restored.controlGranted, false);
  assert.equal(callMediaBridge({ settings: { desktopBridge: restored } }, 'camera-only').mediaGrants.camera, true);
  assert.throws(() => desktopBridgeAuthorized(restored, { linkId: 'camera-only', capability: 'desktop-view' }), /not granted screen/);
  assert.throws(() => desktopBridgeAuthorized(restored, { linkId: 'camera-only', capability: 'desktop-control' }), /not granted computer/);
  assert.throws(() => startDesktopBridge(null, { linkId: 'camera-only', viewGranted: false, cameraGranted: true, controlGranted: true }), /without screen view/);
  assert.throws(() => startDesktopBridge(null, { linkId: 'camera-only', viewGranted: false }), /Choose screen view or a media permission/);
});

test('saved media grants survive normalization but stop and owner-pause remain explicit', () => {
  const bridge = startDesktopBridge(defaultDesktopBridge(), {
    linkId: 'link-media-save', viewGranted: true,
    cameraGranted: true, microphoneGranted: true, speakerGranted: true
  });
  const restored = normalizeDesktopBridge(JSON.parse(JSON.stringify({
    ...bridge,
    mediaPausedByOwner: { camera: false, microphone: true, speaker: false }
  })));
  assert.deepEqual(restored.mediaGrants, { camera: true, microphone: true, speaker: true });
  assert.deepEqual(restored.mediaPausedByOwner, { camera: false, microphone: true, speaker: false });
  assert.deepEqual(stopDesktopBridge(restored).mediaGrants, { camera: false, microphone: false, speaker: false });
});

test('legacy media grants migrate only from the same connected owner-approved Link policy', () => {
  const bridge = { enabled: true, ownerApproved: true, viewGranted: true, linkId: 'serenity-link' };
  const link = {
    id: 'serenity-link', status: 'connected', trustLevel: 'owner',
    capabilities: ['desktop-view', 'camera-view', 'microphone-listen', 'speaker-output'],
    ownerGrantedCapabilities: ['desktop-view', 'camera-view', 'microphone-listen', 'speaker-output']
  };
  assert.deepEqual(legacyDesktopMediaGrants(bridge, link), { camera: true, microphone: true, speaker: true });
  assert.deepEqual(legacyDesktopMediaGrants(bridge, { ...link, capabilities: ['desktop-view', 'microphone-listen'] }), { camera: false, microphone: true, speaker: false });
  assert.equal(legacyDesktopMediaGrants(bridge, { ...link, id: 'another-link' }), null);
  assert.equal(legacyDesktopMediaGrants({ ...bridge, ownerApproved: false }, link), null);
  assert.equal(legacyDesktopMediaGrants({ ...bridge, mediaGrants: {} }, link), null);
});

test('desktop bridge lifecycle makes owner takeover and stop authoritative', () => {
  let bridge = startDesktopBridge(defaultDesktopBridge(), { linkId: 'link-1', viewGranted: true, controlGranted: true, textGranted: true });
  assert.equal(bridge.agentControlActive, true);
  assert.equal(bridge.textGranted, true);
  assert.equal(desktopBridgeAuthorized(bridge, { linkId: 'link-1', capability: 'desktop-type' }).textGranted, true);
  assert.equal(desktopBridgeAuthorized(bridge, { linkId: 'link-1', capability: 'desktop-view' }).enabled, true);
  bridge = takeDesktopControl(bridge);
  assert.equal(bridge.agentControlActive, false);
  assert.throws(() => desktopBridgeAuthorized(bridge, { linkId: 'link-1', capability: 'desktop-control', action: 'input' }), /owner took over/);
  bridge = resumeDesktopControl(bridge);
  assert.equal(bridge.agentControlActive, true);
  bridge = stopDesktopBridge(bridge);
  assert.equal(bridge.enabled, false);
  assert.throws(() => desktopBridgeAuthorized(bridge, { linkId: 'link-1', capability: 'desktop-view' }), /not active/);
});

test('desktop bridge requires the exact granted link and validates input kinds', () => {
  const bridge = startDesktopBridge(defaultDesktopBridge(), { linkId: 'link-1', viewGranted: true, controlGranted: false });
  assert.throws(() => desktopBridgeAuthorized(bridge, { linkId: 'link-2', capability: 'desktop-view' }), /not active/);
  assert.throws(() => desktopBridgeAuthorized(bridge, { linkId: 'link-1', capability: 'desktop-control' }), /not granted/);
  assert.deepEqual(normalizeDesktopInput({ kind: 'mouse.move', x: 2, y: 4 }), { kind: 'mouse.move', x: 2, y: 4 });
  assert.deepEqual(normalizeDesktopInput({ kind: 'key.press', key: 'Enter' }), { kind: 'key.press', key: 'Enter', keyCode: 13 });
  assert.deepEqual(normalizeDesktopInput({ kind: 'key.press', key: 'Win' }), { kind: 'key.press', key: 'Win', keyCode: 91 });
  assert.deepEqual(normalizeDesktopInput({ kind: 'mouse.scroll', steps: -3 }), { kind: 'mouse.scroll', steps: -3 });
  assert.deepEqual(normalizeDesktopInput({ kind: 'text.type', text: 'Hello 🌿' }), { kind: 'text.type', text: 'Hello 🌿' });
  assert.throws(() => normalizeDesktopInput({ kind: ' text.type', text: 'Hi' }), /Only mouse/);
  assert.throws(() => normalizeDesktopInput({ kind: 'key.press', key: ' Win' }), /not allowed/);
  assert.throws(() => normalizeDesktopInput({ kind: 'mouse.move', coordinateSpace: 'screen', x: 1, y: 1 }), /frame or desktop/);
  assert.throws(() => normalizeDesktopInput({ kind: 'text.type', text: `x${'a'.repeat(1000)}` }), /1 to 1000 printable/);
  assert.throws(() => normalizeDesktopInput({ kind: 'text.type', text: 'safe\u0007unsafe' }), /printable/);
  assert.throws(() => normalizeDesktopInput({ kind: 'mouse.scroll', steps: 11 }), /-10 to 10/);
  assert.throws(() => normalizeDesktopInput({ kind: 'shell', command: 'whoami' }), /Only mouse/);
  assert.throws(() => normalizeDesktopInput({ kind: 'mouse.click', button: 'double' }), /left, right, or middle/);
});

test('desktop native helpers expose honest platform boundaries', async () => {
  for (const platform of ['android', 'linux', 'darwin'].filter(p => !hasDeskDive(p))) {
    await assert.rejects(() => captureDesktopFrame({ platform }), (error) => error.code === 'DESKTOP_PLATFORM_UNAVAILABLE');
    await assert.rejects(() => dispatchDesktopInput({ kind: 'mouse.move', x: 0, y: 0 }, { platform }), (error) => error.code === 'DESKTOP_PLATFORM_UNAVAILABLE');
  }
  const malformed = normalizeDesktopBridge({ enabled: true, linkId: 'link-1', viewGranted: true, controlGranted: true, agentControlActive: true });
  assert.equal(malformed.enabled, true);
  assert.equal(malformed.linkId, 'link-1');
});

const nativeSession = { linkId: 'focus-guard', authorize: () => ({ startedAt: 'focus-session', controlLeaseId: 'lease-a' }) };
const nativeBounds = { x: -1920, y: -100, width: 3840, height: 1180 };
const observationFor = handle => ({ window: `1:2:${handle}:4`, keyboard: '1:2', inputTick: 0xffffffff });
function observeNative(overrides = {}, session = nativeSession) {
  return coordinateDesktopRequest({ ...session, observe: true }, () => captureDesktopFrame({
    platform: 'win32', spawnFn(command, args) {
      assert.equal(args.at(-2), '-OutputPath');
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      writeFile(args.at(-1), Buffer.from('89504e470d0a1a0a', 'hex')).then(() => {
        child.stdout.emit('data', JSON.stringify({ ...observationFor(3), cursor: { x: -20, y: 30 }, bounds: nativeBounds, ...overrides }));
        child.emit('close', 0);
      }, error => child.emit('error', error));
      return child;
    }
  }));
}
function sendNative(input, spawnFn, session = nativeSession) {
  return coordinateDesktopRequest(session, authorize => dispatchDesktopInput(input, { platform: 'win32', spawnFn, authorize }));
}

test('desktop input requires a verified native receipt and returns cursor telemetry', async () => {
  const spawnFn = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    queueMicrotask(() => {
      child.stdout.emit('data', Buffer.from(JSON.stringify({ ok: true, kind: 'mouse.move', eventsSent: 0, inputTick: 0, cursorBefore: { x: 20, y: 30 }, cursorAfter: { x: 40, y: 50 } })));
      child.emit('close', 0);
    });
    return child;
  };
  const frame = await observeNative();
  assert.deepEqual(desktopBridgeFramePayload(frame).bounds, nativeBounds);
  assert.deepEqual(Object.keys(frame).sort(), ['bounds', 'capturedAt', 'data', 'mimeType']);
  const result = await sendNative({ kind: 'mouse.move', x: 40, y: 50 }, spawnFn);
  assert.equal(result.ok, true);
  assert.deepEqual(result.cursorAfter, { x: 40, y: 50 });
  assert.equal('inputTick' in result, false);
  const requests = [];
  await sendNative({ kind: 'mouse.click', button: 'left', target: { window: 'forged' } },
    uiaSpawn({ ok: true, kind: 'mouse.click', eventsSent: 2 }, requests));
  assert.equal(requests[0].target.window, '1:2:3:4');
  assert.equal(requests[0].target.inputTick, 0);
  assert.deepEqual(requests[0].target.cursor, { x: 40, y: 50 });
  await assert.rejects(sendNative({ kind: 'key.press', key: 'Enter' }, assert.fail), { code: 'DESKTOP_FOCUS_CHANGED' });
});

test('matching read-only inspection preserves only the original verified move and its deadline', async () => {
  const inspect = observation => coordinateDesktopRequest({ ...nativeSession, observe: true }, () =>
    inspectDesktopUia({ linkId: nativeSession.linkId, bridgeStartedAt: 'focus-session', platform: 'win32', spawnFn: uiaSpawn({
      ok: true, operation: 'inspect', windowHandle: 3, observation, controls: [
        { runtimeId: [1], bounds: { x: 0, y: 0, width: 10, height: 10 } }
      ]
    }) }));
  const move = { kind: 'mouse.move', x: 40, y: 50 };
  const click = { kind: 'mouse.click', button: 'left' };
  const moved = { ok: true, kind: move.kind, eventsSent: 0, inputTick: 0, cursorAfter: { x: 40, y: 50 } };
  const focus = { ...observationFor(3), inputTick: 0 };
  const frame = await observeNative();
  const receipt = await sendNative(move, uiaSpawn(moved));
  assert.equal(receipt.inputGuard.ready, true);
  assert.deepEqual(receipt.inputGuard, desktopBridgeFramePayload(frame).inputGuard);
  await inspect(focus);
  const requests = [];
  await sendNative(click, uiaSpawn({ ok: true, kind: click.kind, eventsSent: 2 }, requests));
  const { target } = requests[0];
  assert.equal(target.expiresAt, Date.parse(receipt.inputGuard.expiresAt));
  assert.equal(target.inputTick, 0);
  assert.deepEqual(target.cursor, moved.cursorAfter);
  for (const patch of [{}, { inputTick: 1 }, { keyboard: null }, { window: '1:2:3:9' }]) {
    if (Object.keys(patch).length) {
      await observeNative();
      await sendNative(move, uiaSpawn(moved));
    }
    await inspect({ ...focus, ...patch });
    await assert.rejects(sendNative(click, assert.fail), { reason: 'frame_required' });
  }
});

test('unstable frames and moves expose bounded guard failures and never authorize a click', async () => {
  const click = { kind: 'mouse.click', button: 'left' };
  const frame = await observeNative({ guardFailure: 'window_changed' });
  const { inputGuard } = desktopBridgeFramePayload(frame);
  assert.equal(inputGuard.ready, false);
  assert.equal(inputGuard.reason, 'window_changed');
  await assert.rejects(sendNative(click, assert.fail), { reason: 'window_changed' });
  await observeNative();
  const moved = await sendNative({ kind: 'mouse.move', x: 1, y: 2 }, uiaSpawn({
    ok: true, kind: 'mouse.move', eventsSent: 0, inputTick: 123, cursorAfter: { x: 1, y: 2 }, guardFailure: 'input_changed'
  }));
  assert.equal(moved.inputGuard.ready, false);
  assert.equal(moved.inputGuard.reason, 'input_changed');
  await assert.rejects(sendNative(click, assert.fail), { reason: 'input_changed' });
  for (const reason of ['cursor_changed', 'keyboard_changed', 'expired', 'displays_changed', 'private label', '__proto__']) {
    await observeNative();
    const expected = ['private label', '__proto__'].includes(reason) ? 'frame_required' : reason;
    await assert.rejects(sendNative(click, uiaSpawn({ ok: false, code: 'DESKTOP_FOCUS_CHANGED', reason })),
      { code: 'DESKTOP_FOCUS_CHANGED', reason: expected, status: 409 });
    await assert.rejects(sendNative(click, assert.fail), { reason: 'consumed' });
  }
});

test('frame pixels map to a negative desktop origin, and out-of-frame moves fail closed', async () => {
  await observeNative();
  const requests = [];
  const input = { kind: 'mouse.move', coordinateSpace: 'frame', x: 32, y: 40 };
  await sendNative(input, uiaSpawn({ ok: true, kind: input.kind, eventsSent: 0, cursorAfter: { x: -1888, y: -60 } }, requests));
  assert.deepEqual([requests[0].x, requests[0].y], [-1888, -60]);
  assert.equal(input.x, 32);
  for (const patch of [{ x: -1 }, { y: -1 }, { x: nativeBounds.width }, { y: nativeBounds.height }]) {
    await observeNative();
    await assert.rejects(sendNative({ ...input, ...patch }, assert.fail), { code: 'DESKTOP_FOCUS_CHANGED' });
  }
});

test('native frames expose monitor rectangles and reject moves into gaps in either coordinate space', async () => {
  const monitors = [
    { x: -1920, y: -100, width: 1920, height: 1080, primary: false },
    { x: 0, y: 0, width: 1920, height: 1080, primary: true }
  ];
  for (const point of [{ x: 0, y: -1 }, { coordinateSpace: 'frame', x: 1920, y: 99 }]) {
    const frame = await observeNative({ bounds: { ...nativeBounds, monitors } });
    assert.deepEqual(desktopBridgeFramePayload(frame).bounds.monitors, monitors);
    await assert.rejects(sendNative({ kind: 'mouse.move', ...point }, assert.fail), { code: 'DESKTOP_FOCUS_CHANGED' });
  }
});

test('only the verified clicked edit can receive one immediate text action, without exposing native identifiers', async () => {
  const clickedEdit = { window: '1:2:3:8', keyboard: '1:9', inputTick: 12345 };
  const click = async (edit = clickedEdit, button = 'left') => {
    await observeNative();
    return sendNative({ kind: 'mouse.click', button, clickedEdit },
      uiaSpawn({ ok: true, kind: 'mouse.click', eventsSent: 2, clickedEdit: edit }));
  };
  const text = { kind: 'text.type', text: 'Hi' };
  const stale = { code: 'DESKTOP_FOCUS_CHANGED' };
  const result = await click();
  assert.equal(result.typingReady, true);
  assert.doesNotMatch(JSON.stringify(result), /1:2:3:8|1:9|inputTick/);
  const requests = [];
  await sendNative(text, uiaSpawn({ ok: true, kind: text.kind, eventsSent: 4 }, requests));
  assert.equal(requests[0].target.keyboard, clickedEdit.keyboard);
  assert.equal(requests[0].target.window, clickedEdit.window);
  assert.equal(requests[0].target.inputTick, clickedEdit.inputTick);
  await assert.rejects(sendNative(text, assert.fail), stale);
  await click();
  await assert.rejects(sendNative({ kind: 'key.press', key: 'Enter' }, assert.fail), stale);
  await click();
  await assert.rejects(sendNative(text, uiaSpawn({ ok: false, code: 'DESKTOP_FOCUS_CHANGED' })), stale);
  for (const edit of [null, { ...clickedEdit, window: '1:2:5:8' }, { ...clickedEdit, keyboard: null }, { ...clickedEdit, inputTick: -1 }]) {
    assert.equal((await click(edit)).typingReady, false);
    await assert.rejects(sendNative(text, assert.fail), stale);
  }
  assert.equal((await click(clickedEdit, 'right')).typingReady, false);
  await assert.rejects(sendNative(text, assert.fail), stale);
});

test('raw input rejects missing, password, changed and expired-session targets before dispatch', async () => {
  const input = { kind: 'text.type', text: 'Hi' };
  const stale = { code: 'DESKTOP_FOCUS_CHANGED', status: 409 };
  await observeNative({ window: null });
  await assert.rejects(sendNative(input, assert.fail), { ...stale, reason: 'window_unavailable' });
  await observeNative({ keyboard: null });
  await assert.rejects(sendNative(input, assert.fail), { ...stale, reason: 'keyboard_unavailable' });
  for (const inputTick of [null, -1, 0x100000000]) {
    await observeNative({ inputTick });
    await assert.rejects(sendNative(input, assert.fail), stale);
  }
  await observeNative();
  await assert.rejects(sendNative({kind:'mouse.move', x:1920, y:0}, assert.fail), { ...stale, reason: 'outside_display' });
  await observeNative();
  await assert.rejects(sendNative(input, assert.fail, { ...nativeSession,
    authorize: () => ({ startedAt: 'focus-session', controlLeaseId: 'lease-b' }) }), { ...stale, reason: 'session_changed' });
  await observeNative();
  await assert.rejects(sendNative(input, uiaSpawn({ ok: false, code: 'DESKTOP_FOCUS_CHANGED' })), stale);
  await assert.rejects(sendNative(input, assert.fail), stale);
  await observeNative();
  await coordinateDesktopRequest({ ...nativeSession, observe: true }, () => ({ source: 'owner-browser', capturedAt: new Date().toISOString() }));
  await assert.rejects(sendNative(input, assert.fail), stale);
});

test('desktop text and scroll dispatch require a complete native event receipt', async () => {
  const receipts = [];
  const spawnFn = (command, args) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => {};
    const jsonPath = args.at(-1);
    import('node:fs/promises').then(async ({ readFile }) => {
      const input = JSON.parse(await readFile(jsonPath, 'utf8'));
      const eventsSent = input.kind === 'text.type' ? input.text.length * 2 : 1;
      receipts.push(input.kind);
      child.stdout.emit('data', Buffer.from(JSON.stringify({ ok: true, kind: input.kind, eventsSent, cursorBefore: { x: 0, y: 0 }, cursorAfter: { x: 0, y: 0 } })));
      child.emit('close', 0);
    }).catch((error) => child.emit('error', error));
    return child;
  };
  await observeNative();
  assert.equal((await sendNative({ kind: 'text.type', text: 'Hi' }, spawnFn)).eventsSent, 4);
  await observeNative();
  assert.equal((await sendNative({ kind: 'mouse.scroll', steps: 2 }, spawnFn)).eventsSent, 1);
  assert.deepEqual(receipts, ['text.type', 'mouse.scroll']);
  for (const failed of [
    uiaSpawn({ ok: true, kind: 'text.type', eventsSent: 3 }),
    uiaSpawn(null, [], { raw: 'private-native-diagnostic' }),
    uiaSpawn(null, [], { exitCode: 1, stderr: 'private-native-diagnostic' })
  ]) {
    await observeNative();
    const input = { kind: 'text.type', text: 'Hi' };
    await assert.rejects(sendNative(input, failed), { code: 'DESKTOP_HELPER_UNVERIFIED', mayHaveApplied: true });
    await assert.rejects(sendNative(input, assert.fail), { code: 'DESKTOP_FOCUS_CHANGED' });
  }
});

function uiaSpawn(response, captured = [], { raw, exitCode = 0, stderr = '' } = {}) {
  return (command, args) => {
    assert.equal(command, 'powershell.exe');
    assert.equal(args.at(-2), '-InputPath');
    const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => {};
    import('node:fs/promises').then(async ({ readFile }) => {
      captured.push(JSON.parse(await readFile(args.at(-1), 'utf8')));
      child.stdout.emit('data', Buffer.from(raw ?? JSON.stringify(response)));
      child.stderr.emit('data', Buffer.from(stderr));
      child.emit('close', exitCode);
    }).catch((error) => child.emit('error', error));
    return child;
  };
}

test('UI Automation exposes bounded opaque active-window targets and verifies semantic actions', async () => {
  const requestLog = [];
  const targets = await inspectDesktopUia({ linkId: 'link-uia-owner', bridgeStartedAt: 'session-1', platform: 'win32', spawnFn: uiaSpawn({
    ok: true, operation: 'inspect', windowHandle: 44, observation: observationFor(44), windowName: 'Synthetic window', processId: 123,
    controls: [{ runtimeId: [1, 2, 3], name: 'Remember me', automationId: 'remember', controlType: 'CheckBox', bounds: { x: 1, y: 2, width: 20, height: 20 }, enabled: true, supports: { toggle: true } }], truncated: false
  }, requestLog) });
  assert.equal(targets.window.name, 'Synthetic window');
  assert.equal(targets.controls.length, 1);
  assert.equal(targets.controls[0].name, 'Remember me');
  assert.equal(Object.hasOwn(targets.controls[0], 'runtimeId'), false);
  assert.doesNotMatch(JSON.stringify(targets), /observation|inputTick|keyboard/);
  const result = await actDesktopUia({ kind: 'toggle', targetKey: targets.controls[0].targetKey, expected: true }, {
    linkId: 'link-uia-owner', bridgeStartedAt: 'session-1', platform: 'win32',
    spawnFn: uiaSpawn({ ok: true, operation: 'toggle', verified: true, changed: true }, requestLog)
  });
  assert.equal(result.ok, true);
  assert.equal(result.action, 'toggle');
  assert.equal(result.verified, true);
  assert.equal(result.changed, true);
  const expiresAt = requestLog[1].expiresAt;
  assert.ok(Number.isSafeInteger(expiresAt) && expiresAt > Date.now());
  assert.deepEqual(requestLog, [
    { operation: 'inspect' },
    { operation: 'toggle', windowHandle: 44, observation: observationFor(44), expiresAt, runtimeId: [1, 2, 3], fingerprint: { name: 'Remember me', automationId: 'remember', controlType: 'CheckBox', bounds: { x: 1, y: 2, width: 20, height: 20 } }, expected: true }
  ]);
  assert.equal(Number.isFinite(Date.parse(result.actedAt)), true);
});

test('UI Automation text values require a previously advertised target and never echo the value', async () => {
  const targets = await inspectDesktopUia({ linkId: 'link-uia-text', bridgeStartedAt: 'session-text', platform: 'win32', spawnFn: uiaSpawn({
    ok: true, operation: 'inspect', windowHandle: 47, observation: observationFor(47), controls: [{ runtimeId: [8], name: 'Search', controlType: 'Edit', bounds: { x: 2, y: 4, width: 50, height: 20 }, enabled: true, supports: { setValue: true } }]
  }) });
  const captured = [];
  const result = await actDesktopUia({ kind: 'set-value', targetKey: targets.controls[0].targetKey, value: 'synthetic query' }, {
    linkId: 'link-uia-text', bridgeStartedAt: 'session-text', platform: 'win32',
    spawnFn: uiaSpawn({ ok: true, operation: 'set-value', verified: true, changed: true }, captured)
  });
  assert.equal(result.verified, true);
  assert.equal(Object.hasOwn(result, 'value'), false);
  assert.equal(captured[0].value, 'synthetic query');
  assert.deepEqual(captured[0].observation, observationFor(47));
  assert.ok(captured[0].expiresAt > Date.now());
});

test('UI Automation inspection is capped by both control count and serialized bytes', async () => {
  const controls = Array.from({ length: 128 }, (_, index) => ({ runtimeId: [index + 1], name: 'N'.repeat(160), automationId: 'A'.repeat(100), controlType: 'ControlType.Custom', enabled: true, bounds: { x: 1, y: 2, width: 30, height: 40 }, supports: { toggle: false, setValue: false } }));
  const result = await inspectDesktopUia({ linkId: 'link-uia-bounds', bridgeStartedAt: 'session-bounds', platform: 'win32', spawnFn: uiaSpawn({ ok: true, operation: 'inspect', windowHandle: 48, observation: observationFor(48), windowName: 'W'.repeat(500), controls, truncated: true }) });
  assert.ok(result.controls.length <= 128);
  assert.ok(Buffer.byteLength(JSON.stringify(result), 'utf8') <= 16 * 1024);
  assert.equal(result.truncated, true);
});

test('UI Automation rejects unsupported actions and invalid text without dispatch', async () => {
  const targets = await inspectDesktopUia({ linkId: 'link-uia-validation', bridgeStartedAt: 'session-2', platform: 'win32', spawnFn: uiaSpawn({
    ok: true, operation: 'inspect', windowHandle: 45, observation: observationFor(45), controls: [{ runtimeId: [9], name: '', automationId: '', controlType: 'Edit', bounds: { x: 2, y: 4, width: 50, height: 20 }, enabled: true, supports: { setValue: true } }]
  }) });
  await assert.rejects(() => actDesktopUia({ kind: 'invoke', targetKey: targets.controls[0].targetKey }, { linkId: 'link-uia-validation', bridgeStartedAt: 'session-2', platform: 'win32', spawnFn: () => { throw new Error('must not dispatch'); } }), /not an invokable button/);
  await assert.rejects(() => actDesktopUia({ kind: 'set-value', targetKey: targets.controls[0].targetKey, value: 'bad\u0007text' }, { linkId: 'link-uia-validation', bridgeStartedAt: 'session-2', platform: 'win32', spawnFn: () => { throw new Error('must not dispatch'); } }), /printable characters/);
  await assert.rejects(() => actDesktopUia({ kind: 'toggle', targetKey: targets.controls[0].targetKey, expected: true }, { linkId: 'link-uia-validation', bridgeStartedAt: 'session-2', platform: 'win32', spawnFn: () => { throw new Error('unadvertised action must not dispatch'); } }), /does not support a toggle/);
});

test('UI Automation targets expire across Link, session, and takeover lifecycle', async () => {
  const targets = await inspectDesktopUia({ linkId: 'link-uia-bound', bridgeStartedAt: 'session-a', platform: 'win32', spawnFn: uiaSpawn({
    ok: true, operation: 'inspect', windowHandle: 46, observation: observationFor(46), controls: [{ runtimeId: [7], name: 'Switch', controlType: 'Button', bounds: { x: 2, y: 4, width: 50, height: 20 }, enabled: true, supports: { toggle: true } }]
  }) });
  const stale = await actDesktopUia({ kind: 'toggle', targetKey: targets.controls[0].targetKey, expected: true }, { linkId: 'link-uia-other', bridgeStartedAt: 'session-a', platform: 'win32', spawnFn: () => { throw new Error('stale target must not dispatch'); } });
  assert.equal(stale.verified, false);
  const staleSession = await actDesktopUia({ kind: 'toggle', targetKey: targets.controls[0].targetKey, expected: true }, { linkId: 'link-uia-bound', bridgeStartedAt: 'session-b', platform: 'win32', spawnFn: () => { throw new Error('stale session must not dispatch'); } });
  assert.equal(staleSession.verified, false);
  const bridge = startDesktopBridge(defaultDesktopBridge(), { linkId: 'link-uia-bound', viewGranted: true, controlGranted: true });
  const cleared = await actDesktopUia({ kind: 'toggle', targetKey: targets.controls[0].targetKey, expected: true }, { linkId: 'link-uia-bound', bridgeStartedAt: bridge.startedAt, platform: 'win32', spawnFn: () => { throw new Error('lifecycle change must clear targets'); } });
  assert.equal(cleared.verified, false);
  const afterResumeInspection = await inspectDesktopUia({ linkId: 'link-uia-bound', bridgeStartedAt: bridge.startedAt, platform: 'win32', spawnFn: uiaSpawn({
    ok: true, operation: 'inspect', windowHandle: 46, observation: observationFor(46), controls: [{ runtimeId: [7], name: 'Switch', controlType: 'Button', bounds: { x: 2, y: 4, width: 50, height: 20 }, enabled: true, supports: { toggle: true } }]
  }) });
  const taken = takeDesktopControl(bridge);
  const afterTakeover = await actDesktopUia({ kind: 'toggle', targetKey: afterResumeInspection.controls[0].targetKey, expected: true }, { linkId: 'link-uia-bound', bridgeStartedAt: bridge.startedAt, platform: 'win32', spawnFn: () => { throw new Error('owner takeover must clear targets'); } });
  assert.equal(afterTakeover.verified, false);
  const resumed = resumeDesktopControl(taken);
  const afterResume = await inspectDesktopUia({ linkId: 'link-uia-bound', bridgeStartedAt: resumed.startedAt, platform: 'win32', spawnFn: uiaSpawn({
    ok: true, operation: 'inspect', windowHandle: 46, observation: observationFor(46), controls: [{ runtimeId: [7], name: 'Switch', controlType: 'Button', bounds: { x: 2, y: 4, width: 50, height: 20 }, enabled: true, supports: { toggle: true } }]
  }) });
  stopDesktopBridge(resumed);
  const afterStop = await actDesktopUia({ kind: 'toggle', targetKey: afterResume.controls[0].targetKey, expected: true }, { linkId: 'link-uia-bound', bridgeStartedAt: resumed.startedAt, platform: 'win32', spawnFn: () => { throw new Error('stop must clear targets'); } });
  assert.equal(afterStop.verified, false);
});

test('UI Automation inspection returns the existing screenshot fallback when no accessible tree is usable', async () => {
  const result = await inspectDesktopUia({ linkId: 'link-uia-fallback', bridgeStartedAt: 'session-fallback', platform: 'win32', spawnFn: uiaSpawn({ ok: false, fallback: 'screenshot-coordinate', reason: 'Synthetic inaccessible window.' }) });
  assert.deepEqual(result, { ok: true, fallback: 'screenshot-coordinate', reason: 'Synthetic inaccessible window.' });
  const target = await inspectDesktopUia({ linkId: 'link-uia-fallback', bridgeStartedAt: 'session-fallback', platform: 'win32', spawnFn: uiaSpawn({ ok: true, operation: 'inspect', windowHandle: 49, observation: observationFor(49), controls: [{ runtimeId: [11], name: 'Check', controlType: 'CheckBox', bounds: { x: 1, y: 2, width: 20, height: 20 }, enabled: true, supports: { toggle: true } }] }) });
  const uncertain = await actDesktopUia({ kind: 'toggle', targetKey: target.controls[0].targetKey, expected: true }, { linkId: 'link-uia-fallback', bridgeStartedAt: 'session-fallback', platform: 'win32', spawnFn: uiaSpawn({ ok: false, fallback: 'screenshot-coordinate', reason: 'Synthetic postcondition unavailable.', mayHaveApplied: true }) });
  assert.equal(uncertain.verified, false);
  assert.equal(uncertain.mayHaveApplied, true);
});

test('UI Automation helper failures return bounded guidance without native diagnostics', async () => {
  for (const spawnFn of [
    uiaSpawn(null, [], { raw: 'private-native-diagnostic' }),
    uiaSpawn(null, [], { raw: '', exitCode: 1, stderr: 'private-native-diagnostic' }),
    uiaSpawn({ ok: true, operation: 'toggle', controls: [] }),
    uiaSpawn({ ok: true, operation: 'inspect', windowHandle: 44, observation: observationFor(44), controls: [null, false, []] })
  ]) {
    const result = await inspectDesktopUia({ linkId: 'failure-test', bridgeStartedAt: 'session', platform: 'win32', spawnFn });
    assert.equal(result.fallback, 'screenshot-coordinate');
    assert.equal(JSON.stringify(result).includes('private-native-diagnostic'), false);
    assert.ok(Buffer.byteLength(JSON.stringify(result)) < 512);
  }
});

test('unverified dispatched UIA actions invalidate their targets and prohibit blind retries', async () => {
  for (const failedSpawn of [
    uiaSpawn(null, [], { raw: 'private-native-diagnostic' }),
    uiaSpawn(null, [], { raw: '', exitCode: 1, stderr: 'private-native-diagnostic' }),
    uiaSpawn({ ok: true, operation: 'set-value', verified: true, changed: true }),
    uiaSpawn({ ok: true, operation: 'toggle', verified: false, changed: false }),
    uiaSpawn({ ok: false, fallback: 'screenshot-coordinate', mayHaveApplied: true })
  ]) {
    const options = { linkId: 'failure-test', bridgeStartedAt: 'session', platform: 'win32' };
    const tree = await inspectDesktopUia({ ...options, spawnFn: uiaSpawn({ ok: true, operation: 'inspect', windowHandle: 44, observation: observationFor(44), controls: [{ runtimeId: [1], bounds: { x: 1, y: 2, width: 20, height: 20 }, supports: { toggle: true } }] }) });
    const action = { kind: 'toggle', targetKey: tree.controls[0].targetKey, expected: true };
    const result = await actDesktopUia(action, { ...options, spawnFn: failedSpawn });
    assert.equal(result.verified, false);
    assert.equal(result.mayHaveApplied, true);
    assert.equal(JSON.stringify(result).includes('private-native-diagnostic'), false);
    const retry = await actDesktopUia(action, { ...options, spawnFn: () => { throw new Error('retry must not dispatch'); } });
    assert.equal(retry.verified, false);
    assert.equal(retry.mayHaveApplied, undefined);
  }
});

test('desktop bridge rate limits frames and input bursts', () => {
  enforceDesktopRateLimit('link-rate-test', 'frame');
  assert.throws(() => enforceDesktopRateLimit('link-rate-test', 'frame'), /rate-limited/);
  enforceDesktopRateLimit('link-rate-test', 'input');
  assert.throws(() => enforceDesktopRateLimit('link-rate-test', 'input'), /rate-limited/);
  enforceDesktopRateLimit('link-rate-test', 'uia-inspect');
  assert.throws(() => enforceDesktopRateLimit('link-rate-test', 'uia-inspect'), /rate-limited/);
});

test('native input waits once for the next safe slot and rejects a burst', {skip: !hasDeskDive()}, async () => {
  const next = () => enforceDesktopRateLimit('native-input-pace', 'input', {pace: true});
  next();
  const pending = next();
  assert.ok(pending instanceof Promise);
  assert.throws(next, {code: 'DESKTOP_RATE_LIMIT'});
  await pending;
  assert.throws(() => enforceDesktopRateLimit('native-input-pace','input'), {code:'DESKTOP_RATE_LIMIT'});
});

test('desktop view falls back to the owner browser when Windows native capture is unavailable', async () => {
  publishBrowserDesktopFrame({ mimeType: 'image/jpeg', data: Buffer.from('owner-screen').toString('base64'), capturedAt: new Date().toISOString() });
  const spawnFn = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    queueMicrotask(() => child.emit('close', 1));
    return child;
  };
  const frame = await captureDesktopFrame({ platform: 'win32', spawnFn });
  assert.equal(frame.source, 'owner-browser');
  assert.equal(frame.data.toString(), 'owner-screen');
  assert.equal(desktopBridgeFramePayload(frame).source, 'owner-browser');
});


test('parallel sharing preserves approved control for both Links and honors global takeover', async () => {
  const {desktopBridgeSession, publicDesktopBridge} = await import('../lib/desktop-bridge.mjs');
  let bridge = startDesktopBridge({}, {linkId: 'first', viewGranted: true, controlGranted: true, textGranted: true});
  bridge = startDesktopBridge(bridge, {linkId: 'second', viewGranted: true, controlGranted: true, textGranted: true, cameraGranted: true});
  assert.equal(desktopBridgeAuthorized(bridge, {linkId: 'first', capability: 'desktop-control'}).enabled, true);
  assert.equal(desktopBridgeAuthorized(bridge, {linkId: 'second', capability: 'desktop-control'}).enabled, true);
  assert.equal(desktopBridgeSession(bridge, 'second').mediaGrants.camera, true);
  assert.equal(publicDesktopBridge(bridge, {includeSessions: false}).sessions, undefined, 'signed snapshots can exclude other Links');
  bridge = takeDesktopControl(bridge);
  assert.throws(() => desktopBridgeAuthorized(bridge, {linkId: 'first', capability: 'desktop-control'}), /paused/);
  assert.throws(() => desktopBridgeAuthorized(bridge, {linkId: 'second', capability: 'desktop-control'}), /paused/);
  const resumed = resumeDesktopControl(bridge);
  for (const linkId of ['first', 'second']) assert.equal(desktopBridgeAuthorized(resumed, {linkId, capability: 'desktop-control'}).agentControlActive, true);
  bridge = stopDesktopBridge(bridge, 'agent-stop', 'second');
  assert.equal(bridge.linkId, 'first');
  assert.equal(desktopBridgeSession(bridge, 'second').enabled, false);
  bridge = stopDesktopBridge(bridge, 'owner-stop');
  assert.deepEqual(bridge.sessions, {});
});

test('camera-only startup cannot undo global owner takeover, including legacy saved sessions', () => {
  let bridge = takeDesktopControl(startDesktopBridge({}, { linkId: 'paused-owner', viewGranted: true, controlGranted: true }));
  delete bridge.ownerControlPaused;
  bridge = normalizeDesktopBridge(bridge);
  assert.equal(bridge.ownerControlPaused, true);
  bridge = startDesktopBridge(bridge, { linkId: 'camera-new', viewGranted: false, cameraGranted: true });
  assert.equal(bridge.ownerControlPaused, true);
  assert.throws(() => desktopBridgeAuthorized(bridge, { linkId: 'paused-owner', capability: 'desktop-control' }), /owner took over/);
});

test('desktop requests coordinate across agents, reject stale views and recover after failures', async () => {
  const order = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const options = linkId => ({ linkId, authorize: () => ({ startedAt: 'coordination-session' }) });
  const observe = linkId => coordinateDesktopRequest({ ...options(linkId), observe: true }, async () => { order.push(`${linkId}:view`); });
  await observe('coord-a');
  const first = coordinateDesktopRequest(options('coord-a'), async () => { order.push('a:start'); await gate; order.push('a:end'); });
  const secondView = observe('coord-b');
  const second = coordinateDesktopRequest(options('coord-b'), async () => { order.push('b:action'); });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(order, ['coord-a:view', 'a:start']);
  release(); await Promise.all([first, secondView, second]);
  assert.deepEqual(order, ['coord-a:view', 'a:start', 'a:end', 'coord-b:view', 'b:action']);
  await assert.rejects(coordinateDesktopRequest(options('coord-a'), () => assert.fail('stale action must not dispatch')), { code: 'DESKTOP_VIEW_STALE' });
  await observe('coord-a');
  await assert.rejects(coordinateDesktopRequest(options('coord-a'), async () => { throw Error('synthetic helper failure'); }), /synthetic helper failure/);
  await observe('coord-b');
  await coordinateDesktopRequest(options('coord-b'), async () => { order.push('b:recovered'); });
  assert.equal(order.at(-1), 'b:recovered');
});

test('queued desktop actions recheck owner takeover or revoked authority before dispatch', async () => {
  let allowed = true, release;
  const gate = new Promise(resolve => { release = resolve; });
  const options = { linkId: 'queued-revoke', authorize: () => { if (!allowed) throw Object.assign(Error('owner took over'), { status: 403 }); return { startedAt: 'revoke-session' }; } };
  await coordinateDesktopRequest({ ...options, observe: true }, async () => {});
  const pending = coordinateDesktopRequest(options, async () => { await gate; });
  const denied = coordinateDesktopRequest(options, () => assert.fail('queued revoked action must not dispatch'));
  const pendingCheck = assert.rejects(pending, error => error.status === 403 && error.mayHaveApplied === true);
  const deniedCheck = assert.rejects(denied, error => error.status === 403 && !error.mayHaveApplied);
  await new Promise(resolve => setImmediate(resolve));
  allowed = false; release();
  await Promise.all([pendingCheck, deniedCheck]);
});

test('native input revalidates authority after writing its private request but before dispatch', async () => {
  await observeNative();
  let checks = 0;
  await assert.rejects(sendNative({ kind: 'text.type', text: 'synthetic' }, assert.fail, {
    ...nativeSession, authorize() { if (++checks === 3) throw Error('revoked before spawn'); return nativeSession.authorize(); }
  }), /revoked before spawn/);
});

test('owner takeover and resume require a new observation rather than replaying old input', async () => {
  let bridge = startDesktopBridge({}, { linkId: 'takeover-observation', viewGranted: true, controlGranted: true });
  const options = { linkId: 'takeover-observation', authorize: () => desktopBridgeAuthorized(bridge, { linkId: 'takeover-observation', capability: 'desktop-control' }) };
  await coordinateDesktopRequest({ ...options, observe: true }, async () => {});
  await coordinateDesktopRequest(options, async () => {});
  bridge = resumeDesktopControl(takeDesktopControl(bridge));
  await assert.rejects(coordinateDesktopRequest(options, () => assert.fail('old view cannot authorize a resumed action')), { code: 'DESKTOP_VIEW_STALE' });
  await coordinateDesktopRequest({ ...options, observe: true }, async () => {});
  await coordinateDesktopRequest(options, async () => {});
});
