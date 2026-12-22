import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn as defaultSpawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { clearBrowserDesktopFrame, readBrowserDesktopFrame } from './desktop-screen.mjs';
import { deskDiveFrame, deskDiveInput, hasDeskDive, stopDeskDive } from './deskdive.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS = path.join(ROOT, '..', 'scripts');
const MAX_FRAME_BYTES = 12 * 1024 * 1024;
const MAX_INPUT_BYTES = 8 * 1024;
const MAX_COORDINATE = 100000;
const MAX_TYPED_CHARACTERS = 1000;
const MAX_UIA_CONTROLS = 128;
const MAX_UIA_RESPONSE_BYTES = 16 * 1024;
const UIA_TARGET_TTL_MS = 30_000;
const desktopRate = new Map();
const desktopUiaTargets = new Map();
let desktopQueue = Promise.resolve(), desktopRevision = 0, lastDesktopActor = '', desktopChangedAt = 0;
const desktopObservations = new Map();
// Private associations keep native handles out of receipts, API frames and caller input.
const frameTargets = new WeakMap();
const inspectedFocus = new WeakMap();
const actionTargets = new WeakMap();
const validInputTick = value => Number.isInteger(value) && value >= 0 && value <= 0xffffffff;

// Native operations share the desktop. Each Link keeps its own permissions.
export async function coordinateDesktopRequest({ linkId, observe = false, authorize }, operation) {
  const previous = desktopQueue;
  let release;
  desktopQueue = new Promise(resolve => { release = resolve; });
  await previous;
  try {
    const bridge = authorize();
    const observation = desktopObservations.get(linkId);
    if (!observe && lastDesktopActor && lastDesktopActor !== linkId &&
        (!observation || observation.revision !== desktopRevision || observation.startedAt !== bridge.startedAt)) {
      throw Object.assign(new Error('Another agent used the desktop. Capture a fresh screen frame or inspect the active controls before acting again; no owner handoff is needed.'), { status: 409, code: 'DESKTOP_VIEW_STALE' });
    }
    const validate = () => authorize();
    const sameSession = observation && observation.startedAt === bridge.startedAt && observation.lease === bridge.controlLeaseId;
    const current = sameSession && observation.revision === desktopRevision;
    if (!observe && observation) {
      actionTargets.set(validate, current ? observation.target : { blocked: sameSession ? 'consumed' : 'session_changed' });
    }
    let result;
    try { result = await operation(validate); }
    finally {
      actionTargets.delete(validate);
      if (!observe) { desktopRevision++; lastDesktopActor = linkId; desktopChangedAt = Date.now(); }
    }
    try { authorize(); }
    catch (error) { if (!observe) error.mayHaveApplied = true; throw error; }
    let refreshed = frameTargets.get(result);
    // A read-only inspection can confirm an existing target, never create or extend one.
    const inspected = inspectedFocus.get(result);
    if (observe && inspected && current && observation.target?.expiresAt > Date.now()) {
      const target = observation.target;
      if (target.window === inspected.window && target.keyboard === inspected.keyboard && target.inputTick === inspected.inputTick) {
        refreshed = target;
      }
    }
    if ((observe && !(result?.source === 'owner-browser' && Date.parse(result.capturedAt) < desktopChangedAt)) ||
        (!observe && refreshed && (refreshed.textOnly || result.action === 'mouse.move'))) {
      desktopObservations.set(linkId, { revision: desktopRevision, startedAt: bridge.startedAt,
        lease: bridge.controlLeaseId, target: refreshed ?? { blocked: result?.source === 'owner-browser' ? 'browser_frame' : 'frame_required' } });
      if (desktopObservations.size > 1024) desktopObservations.delete(desktopObservations.keys().next().value);
    }
    return result;
  } finally { release(); }
}
const KEY_CODES = Object.freeze({
  Backspace: 8, Tab: 9, Enter: 13, Shift: 16, Control: 17, Alt: 18, Pause: 19, CapsLock: 20,
  Escape: 27, Space: 32, PageUp: 33, PageDown: 34, End: 35, Home: 36, ArrowLeft: 37, ArrowUp: 38,
  ArrowRight: 39, ArrowDown: 40, Insert: 45, Delete: 46, Meta: 91, ContextMenu: 93,
  F1: 112, F2: 113, F3: 114, F4: 115, F5: 116, F6: 117, F7: 118, F8: 119, F9: 120,
  F10: 121, F11: 122, F12: 123, Win: 91
});

export const DESKTOP_CAPABILITIES = Object.freeze(['desktop-view', 'desktop-control', 'desktop-type']);

const timestamp = () => new Date().toISOString();
const cleanId = (value) => typeof value === 'string' ? value.trim().slice(0, 160) : '';

export function defaultDesktopBridge() {
  return {
    version: 1,
    enabled: false,
    linkId: '',
    viewGranted: false,
    controlGranted: false,
    textGranted: false,
    ownerApproved: false,
    ownerControlPaused: false,
    // These are durable authorizations, not active device streams. Runtime
    // capture and playback always start off after a process restart.
    mediaGrants: { camera: false, microphone: false, speaker: false },
    mediaPausedByOwner: { camera: false, microphone: false, speaker: false },
    agentControlActive: false,
    startedAt: null,
    stoppedAt: null,
    takeoverAt: null,
    lastActionAt: null,
    lastFrameAt: null
  };
}

export function normalizeDesktopBridge(value) {
  const defaults = defaultDesktopBridge();
  const source = value && typeof value === 'object' ? value : {};
  const viewGranted = source.viewGranted === true;
  const controlGranted = viewGranted && source.controlGranted === true;
  const textGranted = controlGranted && source.textGranted === true;
  const enabled = source.enabled === true && Boolean(cleanId(source.linkId));
  return {
    ...defaults,
    ...source,
    sessions: Object.fromEntries(Object.entries(source.sessions || {}).filter(([id, item]) => item && cleanId(id) === id && item.linkId === id && item.enabled === true).map(([id, item]) => [id, normalizeDesktopBridge({ ...item, sessions: undefined })])),
    version: 1,
    enabled,
    linkId: enabled ? cleanId(source.linkId) : '',
    viewGranted: enabled && viewGranted,
    controlGranted: enabled && controlGranted,
    textGranted: enabled && textGranted,
    ownerApproved: enabled && source.ownerApproved === true,
    ownerControlPaused: source.ownerControlPaused === true || (!Object.hasOwn(source, 'ownerControlPaused') && Boolean(source.takeoverAt) && source.agentControlActive === false && !Object.values(source.sessions || {}).some(item => item?.agentControlActive === true)),
    mediaGrants: {
      camera: enabled && source.ownerApproved === true && source.mediaGrants?.camera === true,
      microphone: enabled && source.ownerApproved === true && source.mediaGrants?.microphone === true,
      speaker: enabled && source.ownerApproved === true && source.mediaGrants?.speaker === true
    },
    mediaPausedByOwner: {
      camera: enabled && source.ownerApproved === true && source.mediaPausedByOwner?.camera === true,
      microphone: enabled && source.ownerApproved === true && source.mediaPausedByOwner?.microphone === true,
      speaker: enabled && source.ownerApproved === true && source.mediaPausedByOwner?.speaker === true
    },
    agentControlActive: enabled && controlGranted && source.agentControlActive !== false,
    startedAt: typeof source.startedAt === 'string' ? source.startedAt.slice(0, 40) : null,
    stoppedAt: typeof source.stoppedAt === 'string' ? source.stoppedAt.slice(0, 40) : null,
    takeoverAt: typeof source.takeoverAt === 'string' ? source.takeoverAt.slice(0, 40) : null,
    lastActionAt: typeof source.lastActionAt === 'string' ? source.lastActionAt.slice(0, 40) : null,
    lastFrameAt: typeof source.lastFrameAt === 'string' ? source.lastFrameAt.slice(0, 40) : null
  };
}

/**
 * One-time migration for bridge state written before media grants were durable.
 * Treat the saved, owner-approved Link scopes as the authorization source; this
 * restores grants only and never starts capture or playback.
 */
export function legacyDesktopMediaGrants(bridge, link) {
  if (!bridge || typeof bridge !== 'object' || Object.hasOwn(bridge, 'mediaGrants')) return null;
  if (bridge.enabled !== true || bridge.ownerApproved !== true || bridge.viewGranted !== true) return null;
  if (!link || link.id !== bridge.linkId || link.status !== 'connected') return null;
  const effective = new Set(Array.isArray(link.capabilities) ? link.capabilities : []);
  const policy = new Set(Array.isArray(link.ownerGrantedCapabilities)
    ? link.ownerGrantedCapabilities : link.capabilities || []);
  return {
    camera: effective.has('camera-view') && policy.has('camera-view'),
    microphone: effective.has('microphone-listen') && policy.has('microphone-listen'),
    speaker: effective.has('speaker-output') && policy.has('speaker-output')
  };
}

export function publicDesktopBridge(value, { platform = process.platform, includeSessions = true } = {}) {
  const bridge = normalizeDesktopBridge(value);
  delete bridge.ownerStoppedLinks;
  delete bridge.controlLeaseId;
  if (!includeSessions) delete bridge.sessions;
  else for (const session of Object.values(bridge.sessions)) {
    delete session.controlLeaseId;
    delete session.ownerStoppedLinks;
  }
  const supported = platform === 'win32' || hasDeskDive(platform);
  return {
    ...bridge,
    platform,
    supported,
    supports: { view: supported, control: supported, typing: supported, scroll: supported },
    message: supported
      ? (bridge.enabled ? (bridge.agentControlActive ? 'The selected Hexonaut can use the granted computer tools.' : 'The bridge is paused for agent control; you have the computer.') : 'Computer access is off until you grant it to a connected Hexonaut.')
      : (platform === 'linux' ? 'Desktop control needs HexiGrid on an active X11 display.' : 'Native desktop control is unavailable on this device.')
  };
}

export function startDesktopBridge(value, { linkId, viewGranted = true, controlGranted = false, textGranted = false, cameraGranted = false, microphoneGranted = false, speakerGranted = false } = {}) {
  const id = cleanId(linkId);
  if (!id) throw new Error('Choose a connected Hexonaut before starting computer access.');
  if (![viewGranted, cameraGranted, microphoneGranted, speakerGranted].some(granted => granted === true)) throw new Error('Choose screen view or a media permission before starting access.');
  if (controlGranted === true && viewGranted !== true) throw new Error('Computer control cannot be granted without screen view.');
  if (textGranted === true && controlGranted !== true) throw new Error('Text input cannot be granted without computer control.');
  clearDesktopUiaTargets();
  clearBrowserDesktopFrame();
  const now = timestamp();
  const previous = normalizeDesktopBridge(value);
  const ownerControlPaused = previous.ownerControlPaused && !controlGranted;
  const sessions = { ...previous.sessions };
  if (previous.enabled) sessions[previous.linkId] = { ...previous, sessions: undefined, ownerStoppedLinks: undefined };
  delete sessions[id];
  // Starting another approved agent never removes an existing agent's access.
  for (const item of Object.values(sessions)) item.agentControlActive = !ownerControlPaused && item.controlGranted && item.ownerApproved;
  return {
    ...defaultDesktopBridge(),
    version: 1,
    enabled: true,
    recoveryBlocked: false,
    ownerStoppedLinks: (previous.ownerStoppedLinks || []).filter(key => key !== id),
    sessions,
    linkId: id,
    viewGranted: viewGranted === true,
    controlGranted: controlGranted === true,
    textGranted: textGranted === true,
    ownerApproved: true,
    ownerControlPaused,
    mediaGrants: { camera: cameraGranted === true, microphone: microphoneGranted === true, speaker: speakerGranted === true },
    mediaPausedByOwner: { camera: false, microphone: false, speaker: false },
    agentControlActive: controlGranted === true,
    controlLeaseId: randomUUID(),
    startedAt: now,
    lastActionAt: now
  };
}

export function stopDesktopBridge(value, reason = 'owner-stop', linkId = '') {
  const current = normalizeDesktopBridge(value);
  const stopped = new Set(current.ownerStoppedLinks || []);
  if (reason === 'owner-stop' || reason === 'emergency-stop') {
    for (const id of linkId ? [linkId] : [current.linkId, ...Object.keys(current.sessions)]) if (id) stopped.add(id);
  }
  if (['link-revoked', 'agent-profile-removed'].includes(reason)) stopped.delete(linkId);
  const ownerStoppedLinks = [...stopped];
  stopDeskDive();
  clearBrowserDesktopFrame();
  clearDesktopUiaTargets();
  if (linkId && current.linkId !== linkId) { delete current.sessions[linkId]; return { ...current, ownerStoppedLinks }; }
  const remaining = linkId ? Object.values(current.sessions) : [];
  if (remaining.length) {
    const [next, ...others] = remaining;
    return { ...next, ownerStoppedLinks, ownerControlPaused: current.ownerControlPaused, sessions: Object.fromEntries(others.map(item => [item.linkId, item])) };
  }
  return { ...defaultDesktopBridge(), ownerStoppedLinks, ownerControlPaused: current.ownerControlPaused, recoveryBlocked: current.recoveryBlocked || reason === 'emergency-stop', sessions: {}, version: 1, stoppedAt: timestamp(), lastActionAt: timestamp(), stopReason: String(reason).slice(0, 80) };
}

export function desktopStartBlock(bridge, linkId) {
  if (bridge?.recoveryBlocked || bridge?.stopReason === 'emergency-stop') return 'Emergency Stop is active. Resume sharing in Device sharing.';
  if (bridge?.ownerControlPaused) return 'The owner took control. Use Resume in Device sharing to hand control back.';
  if (bridge?.ownerStoppedLinks?.includes(linkId) || (bridge?.stopReason === 'owner-stop' && !bridge.ownerStoppedLinks)) {
    return 'Computer access is not active. The owner stopped sharing and can restart it in Device sharing.';
  }
  return '';
}

export function desktopScopes(link, agent) {
  const has = key => [link.capabilities, link.ownerGrantedCapabilities, agent?.grantedCapabilities, agent?.activeCapabilities]
    .every(list => list == null || list.includes(key));
  const viewGranted = link.capabilities?.includes('desktop-view') && has('desktop-view');
  const controlGranted = viewGranted && has('desktop-control');
  return { viewGranted, controlGranted, textGranted: controlGranted && has('desktop-type') };
}

export function desktopBridgeSession(value, linkId) {
  const bridge = normalizeDesktopBridge(value);
  return bridge.linkId === linkId ? bridge : bridge.sessions[linkId] || normalizeDesktopBridge();
}

export function updateDesktopBridgeSession(value, linkId, patch) {
  const bridge = normalizeDesktopBridge(value);
  if (bridge.linkId === linkId) return { ...bridge, ...patch, sessions: bridge.sessions };
  const session = bridge.sessions[linkId];
  if (session) bridge.sessions[linkId] = { ...session, ...patch, sessions: undefined };
  return bridge;
}

export function takeDesktopControl(value) {
  const current = normalizeDesktopBridge(value);
  if (!current.enabled) throw new Error('Computer access is not running.');
  stopDeskDive();
  clearDesktopUiaTargets();
  const takeoverAt = timestamp();
  const controlLeaseId = randomUUID();
  const paused = { agentControlActive: false, takeoverAt, controlLeaseId };
  return { ...current, ...paused, ownerControlPaused: true,
    sessions: Object.fromEntries(Object.entries(current.sessions).map(([id, item]) => [id, { ...item, ...paused }])),
    lastActionAt: takeoverAt };
}

export function resumeDesktopControl(value) {
  const current = normalizeDesktopBridge(value);
  if (!current.enabled || ![current, ...Object.values(current.sessions)].some(item => item.controlGranted && item.ownerApproved)) throw new Error('Computer control is not granted for this session.');
  clearDesktopUiaTargets();
  return { ...current, ownerControlPaused: false, agentControlActive: current.controlGranted && current.ownerApproved,
    sessions: Object.fromEntries(Object.entries(current.sessions).map(([id, item]) => [id, { ...item, agentControlActive: item.controlGranted && item.ownerApproved }])), lastActionAt: timestamp() };
}

export function clearDesktopUiaTargets() {
  desktopUiaTargets.clear(); desktopObservations.clear();
  desktopRevision++; desktopChangedAt = Date.now(); lastDesktopActor = 'owner';
}

export function desktopBridgeAuthorized(value, { linkId, capability, action = 'use' } = {}) {
  const bridge = desktopBridgeSession(value, cleanId(linkId));
  if (!bridge.enabled || bridge.linkId !== cleanId(linkId)) throw Object.assign(new Error(desktopStartBlock(value, linkId) || 'Computer access is not active. Open Device sharing, choose this agent and select Start sharing.'), {status: 409, code: 'DESKTOP_SESSION_INACTIVE'});
  if (capability === 'desktop-view' && !bridge.viewGranted) throw Object.assign(new Error('This Hexonaut was not granted screen view.'), {status: 403});
  if (capability === 'desktop-control') {
    if (value?.ownerControlPaused === true) throw Object.assign(new Error('Computer control is paused because the owner took over. Only the owner can resume it.'), { status: 403 });
    if (!bridge.controlGranted) throw Object.assign(new Error('This Hexonaut was not granted computer control.'), {status: 403});
    if (!bridge.agentControlActive) throw new Error(`Computer control is paused because the owner took over. ${action} was not sent.`);
  }
  if (capability === 'desktop-type' && (!bridge.controlGranted || !bridge.textGranted)) throw Object.assign(new Error('Text input is not granted for this computer session.'), {status: 403});
  return bridge;
}

export function enforceDesktopRateLimit(linkId, kind = 'frame', { pace = false } = {}) {
  const id = cleanId(linkId); const interval = kind === 'frame' || kind.startsWith('uia-') ? 500 : 100;
  const key = `${id}:${kind}`;
  const now = Date.now(); const previous = desktopRate.get(key) || 0;
  if (now - previous < interval) {
    // A native move can finish before the next click slot opens. Allow one
    // waiting request per Link and operation. Recheck authority at dispatch.
    if (pace && previous <= now && (kind === 'input' || kind === 'frame') && hasDeskDive()) {
      desktopRate.set(key, Infinity);
      return new Promise(resolve => setTimeout(() => {
        desktopRate.set(key, Date.now());
        resolve();
      }, interval - (now - previous)));
    }
    const error = new Error('The computer bridge is rate-limited for safety. Wait a moment and try again.');
    error.code = 'DESKTOP_RATE_LIMIT'; error.status = 429; throw error;
  }
  desktopRate.set(key, now);
}

function platformError() {
  const error = new Error('Native desktop access is not available on this computer platform yet.');
  error.code = 'DESKTOP_PLATFORM_UNAVAILABLE';
  error.status = 409;
  return error;
}

function runProcess(command, args, { spawnFn = defaultSpawn, timeoutMs = 15000, authorize } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawnFn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const stdout = []; const stderr = [];
    // A slow accessibility lookup can outlive its control lease. Stop the helper
    // on revocation and treat any already dispatched action as uncertain.
    let revoked;
    const guard = authorize && setInterval(() => {
      try { authorize(); }
      catch (error) { clearInterval(guard); revoked = error; child.kill(); }
    }, 100);
    const timer = setTimeout(() => { clearInterval(guard); child.kill(); reject(Object.assign(new Error('The native desktop helper timed out.'), { code: 'DESKTOP_HELPER_TIMEOUT', status: 504 })); }, timeoutMs);
    child.stdout?.on('data', (chunk) => stdout.push(Buffer.from(chunk)));
    child.stderr?.on('data', (chunk) => stderr.push(Buffer.from(chunk)));
    child.once('error', (error) => { clearInterval(guard); clearTimeout(timer); reject(error); });
    child.once('close', (code) => {
      clearInterval(guard); clearTimeout(timer);
      if (revoked) { reject(revoked); return; }
      if (code !== 0) { const detail = Buffer.concat(stderr).toString('utf8').trim(); reject(Object.assign(new Error(detail || `The native desktop helper exited with code ${code}.`), { code: 'DESKTOP_HELPER_FAILED', status: 502 })); return; }
      resolve(Buffer.concat(stdout));
    });
  });
}

async function withTempJson(value, operation) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'hexigrid-desktop-'));
  const file = path.join(directory, 'request.json');
  try { await fs.writeFile(file, JSON.stringify(value), { encoding: 'utf8', mode: 0o600 }); return await operation(file); }
  finally { await fs.rm(directory, { recursive: true, force: true }).catch(() => {}); }
}

const containsPixel = (rect, x, y) => x >= rect.x && y >= rect.y && x < rect.x + rect.width && y < rect.y + rect.height;
const validRect = rect => [rect?.x, rect?.y, rect?.width, rect?.height].every(Number.isSafeInteger) &&
  rect.width > 0 && rect.height > 0;

async function windowsFrame(spawnFn) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'hexigrid-frame-'));
  const output = path.join(directory, 'screen.png');
  try {
    const metadata = await runProcess('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(SCRIPTS, 'desktop-capture.ps1'), '-OutputPath', output], { spawnFn });
    const data = await fs.readFile(output);
    return { data, meta: JSON.parse(metadata.toString('utf8')) };
  } finally { await fs.rm(directory, { recursive: true, force: true }).catch(() => {}); }
}

export async function captureDesktopFrame({ platform = process.platform, spawnFn = defaultSpawn, authorize } = {}) {
  const native = spawnFn === defaultSpawn && hasDeskDive(platform);
  if (!native && platform !== 'win32') throw platformError();
  const session = authorize?.();
  const viewOnly = session?.controlGranted === false || session?.agentControlActive === false || session?.ownerControlPaused === true;
  try {
    const { data, meta, handle } = native ? await deskDiveFrame(authorize, !viewOnly) : await windowsFrame(spawnFn);
    if (!data.length || data.length > MAX_FRAME_BYTES || data.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw Object.assign(new Error('The desktop helper did not return a valid PNG frame.'), { status: 502 });
    const { bounds, window, keyboard, cursor, inputTick, guardFailure } = meta;
    if (!validRect(bounds) || (bounds.monitors !== undefined && (!Array.isArray(bounds.monitors) ||
        !bounds.monitors.length || !bounds.monitors.every(m => validRect(m) && typeof m.primary === 'boolean' &&
          containsPixel(bounds, m.x, m.y) && containsPixel(bounds, m.x + m.width - 1, m.y + m.height - 1))))) {
      throw Object.assign(new Error('The native frame has no valid desktop bounds.'), { status: 502 });
    }
    const frame = { mimeType: 'image/png', data, capturedAt: timestamp(), bounds };
    if (viewOnly) frameTargets.set(frame, { blocked: 'view_only' });
    else if (!guardFailure && window && validInputTick(inputTick)) frameTargets.set(frame, { window, keyboard, cursor, inputTick, bounds, expiresAt: Date.now() + UIA_TARGET_TTL_MS,
      ...(handle && { handle, id: meta.id }) });
    else frameTargets.set(frame, { blocked: guardFailure || (window ? 'input_unavailable' : 'window_unavailable') });
    return frame;
  } catch (error) {
    authorize?.();
    const browserFrame = readBrowserDesktopFrame();
    if (browserFrame) return browserFrame;
    throw error;
  }
}

function normalizeInput(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Computer input must be an object.');
  const kind = input.kind;
  if (kind === 'mouse.move') {
    const x = Number(input.x); const y = Number(input.y);
    if (!Number.isInteger(x) || !Number.isInteger(y) || Math.abs(x) > MAX_COORDINATE || Math.abs(y) > MAX_COORDINATE) throw new Error('Mouse coordinates are invalid.');
    if (input.coordinateSpace === 'frame') return { kind, x, y, coordinateSpace: 'frame' };
    if (input.coordinateSpace !== undefined && input.coordinateSpace !== 'desktop') throw new Error('Mouse coordinates must use frame or desktop space.');
    return { kind, x, y };
  }
  if (kind === 'mouse.click') {
    const button = ['left', 'right', 'middle'].includes(input.button) ? input.button : '';
    if (!button) throw new Error('Mouse clicks must name left, right, or middle.');
    return { kind, button };
  }
  if (kind === 'mouse.scroll') {
    const steps = Number(input.steps);
    if (!Number.isInteger(steps) || steps === 0 || Math.abs(steps) > 10) throw new Error('Scroll steps must be a nonzero integer from -10 to 10. Positive steps scroll up, negative steps scroll down.');
    return { kind, steps };
  }
  if (kind === 'key.press') {
    const key = typeof input.key === 'string' ? input.key : '';
    const keyCode = /^[A-Za-z0-9]$/.test(key) ? key.toUpperCase().charCodeAt(0) : KEY_CODES[key];
    if (!Number.isInteger(keyCode)) throw new Error('That keyboard key is not allowed.');
    return { kind, key: key.length === 1 ? key.toUpperCase() : key, keyCode };
  }
  if (kind === 'text.type') {
    const text = typeof input.text === 'string' ? input.text : '';
    if (!text || text.length > MAX_TYPED_CHARACTERS || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(text)) throw new Error(`Text input must contain 1 to ${MAX_TYPED_CHARACTERS} printable characters.`);
    return { kind, text };
  }
  throw new Error('Only mouse.move, mouse.click, mouse.scroll, key.press, and granted text.type are available.');
}

const guardMessages = {
  view_only: 'Screen sharing is view-only while computer control is off or paused.',
  frame_required: 'This Link has no verified native frame for input.',
  browser_frame: 'A browser frame is view-only. Restore native capture first.',
  session_changed: 'The desktop session or control grant changed.',
  consumed: 'A previous action consumed this frame.',
  expired: 'The 30-second input window expired.',
  window_unavailable: 'The active window could not be verified.',
  window_changed: 'The active window or its focused control changed.',
  keyboard_changed: 'The focused accessible control changed.',
  keyboard_unavailable: 'Keyboard input requires an accessible, enabled, non-password target.',
  input_changed: 'Someone used the computer after the last frame. Wait until the desktop is idle.',
  input_unavailable: 'The computer could not verify input. Check permission to control this desktop.',
  cursor_changed: 'The pointer moved away from the verified position.',
  cursor_unavailable: 'The pointer position could not be verified.',
  displays_changed: 'The monitor layout changed.',
  outside_display: 'The requested pixel is outside the displays. Check coordinateSpace and monitor bounds.',
  text_only: 'The previous click verified only one text action.'
};

function staleDesktopTarget(reason) {
  if (typeof reason !== 'string' || !Object.hasOwn(guardMessages, reason)) reason = 'frame_required';
  return Object.assign(new Error(guardMessages[reason] + (reason === 'view_only' ? '' : ' Capture a fresh native frame and reassess before acting.')), {
    status: 409, code: 'DESKTOP_FOCUS_CHANGED', reason
  });
}

export function desktopInputGuard(frame) {
  const target = frameTargets.get(frame);
  if (target?.expiresAt > Date.now()) return { ready: true, expiresAt: new Date(target.expiresAt).toISOString() };
  const error = staleDesktopTarget(frame.source === 'owner-browser' ? 'browser_frame' : target?.blocked || (target ? 'expired' : 'frame_required'));
  return { ready: false, reason: error.reason, message: error.message };
}

function unconfirmedDesktopInput() {
  return Object.assign(new Error('The computer did not confirm the action. Inspect the current screen before retrying.'), { code: 'DESKTOP_HELPER_UNVERIFIED', status: 502, mayHaveApplied: true });
}

export async function dispatchDesktopInput(input, { platform = process.platform, spawnFn = defaultSpawn, authorize = () => {} } = {}) {
  if (platform !== 'win32' && !hasDeskDive(platform)) throw platformError();
  const safeInput = normalizeInput(input);
  const target = actionTargets.get(authorize);
  authorize();
  if (!target || target.blocked) throw staleDesktopTarget(target?.blocked);
  if (target.expiresAt <= Date.now()) throw staleDesktopTarget('expired');
  if (target.textOnly && safeInput.kind !== 'text.type') throw staleDesktopTarget('text_only');
  if (['key.press', 'text.type'].includes(safeInput.kind) && !target.keyboard) throw staleDesktopTarget('keyboard_unavailable');
  if (['mouse.click', 'mouse.scroll'].includes(safeInput.kind) && !target.cursor) throw staleDesktopTarget('cursor_unavailable');
  const {x, y, monitors} = target.bounds;
  if (safeInput.coordinateSpace === 'frame') {
    safeInput.x += x;
    safeInput.y += y;
    delete safeInput.coordinateSpace;
  }
  if (safeInput.kind === 'mouse.move' && !(monitors ?? [target.bounds]).some(rect =>
    containsPixel(rect, safeInput.x, safeInput.y))) throw staleDesktopTarget('outside_display');
  let native;
  if (target.handle) {
    try { native = await deskDiveInput(safeInput, target, authorize); }
    catch { throw unconfirmedDesktopInput(); }
  } else {
    if (platform !== 'win32') throw staleDesktopTarget('session_changed');
    native = await withTempJson({ ...safeInput, target }, async (file) => {
      authorize();
      try {
        const output = await runProcess('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(SCRIPTS, 'desktop-input.ps1'), '-InputPath', file], { spawnFn, authorize, timeoutMs: 10000 });
        if (output.length <= MAX_INPUT_BYTES) return JSON.parse(output.toString('utf8').trim());
      } catch { throw unconfirmedDesktopInput(); }
    });
  }
  return checkedDesktopInput(safeInput, target, native);
}

function checkedDesktopInput(safeInput, target, native) {
    if (native?.code === 'DESKTOP_FOCUS_CHANGED') throw staleDesktopTarget(native.reason);
    const expectedEvents = safeInput.kind === 'mouse.move' ? 0 : safeInput.kind === 'mouse.scroll' ? (target.handle ? Math.abs(safeInput.steps) : 1) :
      safeInput.kind === 'text.type' ? safeInput.text.length * 2 : 2;
    if (native?.ok !== true || native.kind !== safeInput.kind || native.eventsSent !== expectedEvents ||
        (safeInput.kind === 'mouse.move' && (native.cursorAfter?.x !== safeInput.x || native.cursorAfter?.y !== safeInput.y))) {
      throw unconfirmedDesktopInput();
    }
    const result = {
      ok: true,
      action: safeInput.kind,
      actedAt: timestamp(),
      eventsSent: native.eventsSent,
      cursorBefore: native.cursorBefore || null,
      cursorAfter: native.cursorAfter || null
    };
    if (safeInput.kind === 'mouse.move') {
      // Only chain a click to the verified cursor and input tick from this move.
      frameTargets.set(result, !native.guardFailure && validInputTick(native.inputTick)
        ? { ...target, cursor: native.cursorAfter, inputTick: native.inputTick }
        : { blocked: native.guardFailure || 'input_unavailable' });
      result.inputGuard = desktopInputGuard(result);
    }
    if (safeInput.kind === 'mouse.click') {
      const { window, keyboard, inputTick } = native.clickedEdit || {};
      result.typingReady = safeInput.button === 'left' && validInputTick(inputTick) &&
        typeof window === 'string' && window.split(':', 3).join(':') === target.window.split(':', 3).join(':') &&
        typeof keyboard === 'string' && !!keyboard && target.expiresAt > Date.now();
      if (result.typingReady) {
        // A click can change child focus. Pin one text action to that edit, never to an arbitrary new focus.
        frameTargets.set(result, { textOnly: true, window, keyboard, inputTick, bounds: target.bounds, expiresAt: target.expiresAt,
          ...(target.handle && {handle: target.handle, id: target.id}) });
      }
    }
    return result;
}

function boundedUiaText(value, max = 160) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/gu, ' ').trim().slice(0, max) : '';
}

function pruneExpiredUiaTargets(now = Date.now()) {
  for (const [key, record] of desktopUiaTargets) if (record.expiresAt <= now) desktopUiaTargets.delete(key);
  while (desktopUiaTargets.size > 256) desktopUiaTargets.delete(desktopUiaTargets.keys().next().value);
}

function runDesktopUiaHelper(request, { spawnFn = defaultSpawn, authorize = () => {} } = {}) {
  return withTempJson(request, async (file) => {
    authorize();
    const output = await runProcess('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(SCRIPTS, 'desktop-uia.ps1'), '-InputPath', file], { spawnFn, authorize: request.operation === 'inspect' ? undefined : authorize, timeoutMs: 10000 });
    if (!output.length || output.length > 256 * 1024) throw Object.assign(new Error('The UI Automation helper returned an invalid response size.'), { status: 502 });
    let native;
    try { native = JSON.parse(output.toString('utf8').trim()); }
    catch { throw Object.assign(new Error('The UI Automation helper returned an unreadable response.'), { code: 'DESKTOP_UIA_UNVERIFIED', status: 502 }); }
    if (!native || typeof native !== 'object' || native.ok !== true && native.fallback !== 'screenshot-coordinate') {
      throw Object.assign(new Error('The UI Automation helper did not verify its response.'), { code: 'DESKTOP_UIA_UNVERIFIED', status: 502 });
    }
    return native;
  });
}

export async function inspectDesktopUia({ linkId, bridgeStartedAt, platform = process.platform, spawnFn = defaultSpawn } = {}) {
  if (platform !== 'win32') throw platformError();
  const id = cleanId(linkId);
  if (!id || typeof bridgeStartedAt !== 'string' || !bridgeStartedAt) throw new Error('UI Automation needs the active signed desktop session.');
  clearDesktopUiaTargets();
  pruneExpiredUiaTargets();
  let native;
  try { native = await runDesktopUiaHelper({ operation: 'inspect' }, { spawnFn }); }
  catch { return { ok: true, fallback: 'screenshot-coordinate', reason: 'Accessible controls could not be read. Capture a fresh screenshot before using coordinate control.' }; }
  if (native.fallback === 'screenshot-coordinate') return { ok: true, fallback: 'screenshot-coordinate', reason: boundedUiaText(native.reason, 120) || 'No usable accessible controls were found in the active window.' };
  const { window, keyboard, inputTick } = native.observation || {};
  if (native.operation !== 'inspect' || !Array.isArray(native.controls) || !validInputTick(inputTick) ||
      typeof window !== 'string' || window.split(':')[2] !== String(native.windowHandle)) {
    return { ok: true, fallback: 'screenshot-coordinate', reason: 'Accessible controls or focus could not be verified. Inspect the active window again.' };
  }
  const observation = { window, keyboard, inputTick };
  const controls = [];
  for (const item of native.controls.slice(0, MAX_UIA_CONTROLS)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    if (!Array.isArray(item.runtimeId) || item.runtimeId.length < 1 || item.runtimeId.length > 16 || !item.runtimeId.every(Number.isSafeInteger)) continue;
    if (!Number.isSafeInteger(native.windowHandle) || native.windowHandle <= 0) continue;
    if (!item.bounds || !['x', 'y', 'width', 'height'].every((key) => Number.isFinite(item.bounds[key]))) continue;
    const targetKey = randomUUID();
    const supports = { setValue: item.supports?.setValue === true, toggle: item.supports?.toggle === true,
      invoke: item.enabled === true && ['ControlType.Button', 'Button'].includes(item.controlType) && item.supports?.invoke === true };
    const fingerprint = {
      name: boundedUiaText(item.name),
      automationId: boundedUiaText(item.automationId, 100),
      controlType: boundedUiaText(item.controlType, 80),
      bounds: Object.fromEntries(['x', 'y', 'width', 'height'].map((key) => [key, Math.round(item.bounds[key])]))
    };
    const exactName = item.exactName !== false && item.name === fingerprint.name;
    desktopUiaTargets.set(targetKey, { linkId: id, bridgeStartedAt, windowHandle: native.windowHandle, observation, runtimeId: item.runtimeId, supports, fingerprint, exactName, expiresAt: Date.now() + UIA_TARGET_TTL_MS });
    controls.push({
      targetKey,
      ...fingerprint,
      enabled: item.enabled === true,
      supports
    });
  }
  // Preserve usable actions ahead of decorative controls when trimming to the Link response budget.
  const actionable = control => control.supports.invoke || control.supports.toggle || control.supports.setValue;
  controls.sort((a, b) => Number(actionable(b)) - Number(actionable(a)));
  const result = { ok: true, window: { name: boundedUiaText(native.windowName) }, controls, truncated: native.truncated === true };
  while (Buffer.byteLength(JSON.stringify(result), 'utf8') > MAX_UIA_RESPONSE_BYTES && controls.length) {
    const removed = controls.pop(); desktopUiaTargets.delete(removed.targetKey); result.truncated = true;
  }
  if (!controls.length) return { ok: true, fallback: 'screenshot-coordinate', reason: 'The active window did not expose bounded, usable controls.' };
  inspectedFocus.set(result, observation);
  return result;
}

export async function actDesktopUia(input, { linkId, bridgeStartedAt, platform = process.platform, spawnFn = defaultSpawn, authorize = () => {} } = {}) {
  if (platform !== 'win32') throw platformError();
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('UI Automation action must be an object.');
  const id = cleanId(linkId);
  let targetKey = typeof input.targetKey === 'string' ? input.targetKey : '';
  const named = input.kind === 'invoke' && Object.hasOwn(input, 'name');
  if (named) {
    if (Object.hasOwn(input, 'targetKey') || !input.name || input.name !== boundedUiaText(input.name)) {
      throw new Error('Supply one exact inspected button name (1 to 160 characters) or a targetKey.');
    }
    const candidates = [...desktopUiaTargets].filter(([, item]) => item.linkId === id && item.bridgeStartedAt === bridgeStartedAt &&
      item.expiresAt > Date.now() && ['ControlType.Button', 'Button'].includes(item.fingerprint.controlType) && item.fingerprint.name === input.name);
    if (candidates.length !== 1 || !candidates[0][1].exactName) return { ok: true, verified: false, fallback: 'screenshot-coordinate',
      reason: 'The button name is missing or ambiguous. Inspect the active window and choose a unique targetKey.' };
    targetKey = candidates[0][0];
  }
  if (!id || !targetKey) throw new Error('Choose a current inspected UI Automation target.');
  const record = desktopUiaTargets.get(targetKey);
  if (!record || record.expiresAt <= Date.now() || record.linkId !== id || record.bridgeStartedAt !== bridgeStartedAt) {
    if (record?.expiresAt <= Date.now()) desktopUiaTargets.delete(targetKey);
    return { ok: true, verified: false, fallback: 'screenshot-coordinate', reason: 'That control target expired or belongs to a different Link session; inspect the active window again.' };
  }
  const request = { operation: input.kind, windowHandle: record.windowHandle, observation: record.observation,
    runtimeId: record.runtimeId, fingerprint: record.fingerprint, expiresAt: record.expiresAt };
  if (input.kind === 'invoke') {
    if (!record.supports.invoke) throw new Error('That inspected control is not an invokable button.');
    request.requireUniqueName = named;
  } else if (input.kind === 'toggle') {
    if (typeof input.expected !== 'boolean') throw new Error('A toggle action must declare its expected boolean state.');
    if (!record.supports.toggle) throw new Error('That inspected control does not support a toggle action.');
    request.expected = input.expected;
  } else if (input.kind === 'set-value') {
    const value = typeof input.value === 'string' ? input.value : '';
    if (!value || value.length > MAX_TYPED_CHARACTERS || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) throw new Error(`UI Automation text must contain 1 to ${MAX_TYPED_CHARACTERS} printable characters.`);
    if (!record.supports.setValue) throw new Error('That inspected control does not support a text-value action.');
    request.value = value;
  } else throw new Error('UI Automation supports only button invoke, toggle and set-value actions.');
  desktopUiaTargets.delete(targetKey);
  const uncertain = () => ({ ok: true, verified: false, fallback: 'screenshot-coordinate', mayHaveApplied: true, reason: 'The action may have applied but could not be verified. Inspect the active screen before retrying.' });
  let native, authorized = false;
  try {
    native = await runDesktopUiaHelper(request, { spawnFn, authorize: () => { authorize(); authorized = true; } });
  } catch (error) {
    // A lease revoked while writing the private request prevented dispatch altogether.
    if (!authorized) throw error;
    return uncertain();
  }
  if (native.fallback === 'screenshot-coordinate') {
    if (native.mayHaveApplied === true) return uncertain();
    return { ok: true, verified: false, fallback: 'screenshot-coordinate', reason: boundedUiaText(native.reason, 120) || 'The active control could not be revalidated.' };
  }
  if (native.operation !== input.kind || native.verified !== true) return uncertain();
  if (input.kind === 'invoke') return native.dispatched === true
    ? { ok: true, action: input.kind, verified: true, dispatched: true, actedAt: timestamp() } : uncertain();
  if (typeof native.changed !== 'boolean') return uncertain();
  return { ok: true, action: input.kind, verified: true, changed: native.changed, actedAt: timestamp() };
}

export function normalizeDesktopInput(input) { return normalizeInput(input); }
