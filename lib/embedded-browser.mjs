import { resourceCoordinator } from './resource-coordinator.mjs';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';

const mouseTypes = ['mouseMove', 'mouseDown', 'mouseUp', 'mouseWheel'];
export function browserViewerInput(body) {
  const integer = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
  if (body?.type === 'hide') return { type: 'hide' };
  if (body?.type === 'resize' && integer(body.width, 340, 1680) && integer(body.height, 320, 1080)) {
    const result = { type: 'resize', width: body.width, height: body.height };
    if (typeof body.theme === 'string' && /^[a-z]{1,20}-(dark|light)$/.test(body.theme)) result.theme = body.theme;
    return result;
  }
  const modifiers = Array.isArray(body?.modifiers) ? body.modifiers.filter(value =>
    ['alt', 'control', 'meta', 'shift', 'leftButtonDown', 'rightButtonDown', 'middleButtonDown'].includes(value)).slice(0, 7) : [];
  if (mouseTypes.includes(body?.type) && integer(body.x, 0, 1680) && integer(body.y, 0, 1080)) {
    const result = { type: body.type, x: body.x, y: body.y, modifiers };
    if (body.type === 'mouseWheel') return { ...result, deltaX: integer(body.deltaX, -600, 600) ? body.deltaX : 0,
      deltaY: integer(body.deltaY, -600, 600) ? body.deltaY : 0 };
    return { ...result, button: ['right', 'middle'].includes(body.button) ? body.button : 'left',
      clickCount: body.clickCount === 2 ? 2 : 1 };
  }
  if (['keyDown', 'keyUp', 'char'].includes(body?.type) && typeof body.keyCode === 'string' && body.keyCode.length > 0
    && body.keyCode.length <= 24 && !/[\x00-\x1f]/.test(body.keyCode)) return { type: body.type, keyCode: body.keyCode, modifiers,
    ...(typeof body.key === 'string' && body.key.length <= 24 ? { key: body.key } : {}),
    ...(typeof body.code === 'string' && /^\w{1,24}$/.test(body.code) ? { code: body.code } : {}),
    ...(integer(body.virtualKey, 0, 255) ? { virtualKey: body.virtualKey } : {}) };
  if (body?.type === 'text' && typeof body.text === 'string' && body.text.length <= 4096) return { type: body.type, text: body.text };
  return null;
}

export function createEmbeddedBrowser({ root, dataDir, origin, idleMs = 90000, env = process.env }) {
  const binary = env.HEXIGRID_BROWSER_ELECTRON || path.join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
  const packaged = Boolean(env.HEXIGRID_BROWSER_ELECTRON);
  const args = packaged ? ['--browser-worker'] : [path.join(root, 'desktop', 'entry.cjs'), '--browser-worker'];
  const chrome = packaged ? path.join(path.dirname(binary), 'resources', 'hexos-browser') : path.join(root, 'integrations', 'hexos', 'browser');
  const browserData = path.join(dataDir, 'embedded-browser');
  const available = () => existsSync(binary) && existsSync(path.join(chrome, 'browser.html'));
  const device = randomUUID();
  const rooms = new Map();
  const pending = new Map();
  let worker, connection, startup, stopped = false, retiring;
  let sequence = 0;

  function notify(state, message) {
    for (const viewer of state.viewers) if (viewer.socket.readyState === 1 && viewer.authorized()) viewer.socket.send(JSON.stringify(message));
  }
  function launch() {
    if (stopped || !available()) throw new Error('The HexOS Browser runtime is unavailable on this host.');
    if (retiring) return retiring.then(launch);
    if (startup) return startup;
    const launching = (async () => {
      await mkdir(browserData, { recursive: true });
      if (stopped) throw new Error('The HexOS Browser is stopping.');
      const pipeId = 'hexigrid-browser-' + randomUUID();
      const pipe = process.platform === 'win32' ? '\\\\.\\pipe\\' + pipeId : path.join(tmpdir(), pipeId + '.sock');
      const token = randomUUID();
      const childEnv = { ...env, HEXIGRID_BROWSER_DATA: browserData, HEXIGRID_BROWSER_CHROME: chrome, HEXIGRID_BROWSER_ORIGIN: origin,
        HEXIGRID_BROWSER_PIPE: pipe, HEXIGRID_BROWSER_TOKEN: token };
      for (const key of ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'NODE_PATH']) delete childEnv[key];
      const listener = createServer({ pauseOnConnect: true });
      await new Promise((resolve, reject) => {
        listener.once('error', reject);
        listener.listen(pipe, resolve);
      });
      if (stopped) { listener.close(); throw new Error('The HexOS Browser is stopping.'); }
      const child = worker = spawn(binary, args, { windowsHide: true, env: childEnv, stdio: 'ignore' });
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => { reject(new Error('HexOS Browser did not start.')); child.kill(); }, 5000);
        const receive = (socket, message) => {
          if (worker !== child) return;
          if (connection !== socket) {
            if (connection || message.ready !== true || message.token !== token) { socket.destroy(); return; }
            connection = socket;
            clearTimeout(timeout);
            socket.setTimeout(0);
            listener.close();
            resolve(child);
            return;
          }
          if (message.id) pending.get(message.id)?.(message);
          if (typeof message.frame !== 'string' || message.frame.length < 8 || message.frame.length > 1500000) return;
          const current = rooms.get(message.scope);
          if (!current?.viewers.size) return;
          const frame = Buffer.allocUnsafe(4 + Buffer.byteLength(message.frame, 'base64'));
          frame.writeUInt16BE(message.width, 0);
          frame.writeUInt16BE(message.height, 2);
          frame.write(message.frame, 4, 'base64');
          for (const viewer of current.viewers) {
            if (!viewer.authorized()) viewer.socket.close(1008, 'Workspace locked');
            else if (viewer.visible && viewer.socket.readyState === 1 && viewer.socket.bufferedAmount < 512 * 1024) viewer.socket.send(frame);
          }
        };
        listener.on('connection', socket => {
          let buffer = '';
          socket.setEncoding('utf8');
          socket.setTimeout(2000, () => socket.destroy());
          socket.on('data', chunk => {
            buffer += chunk;
            if (buffer.length > 1700000) { socket.destroy(); return; }
            for (let end; (end = buffer.indexOf('\n')) >= 0;) {
              const line = buffer.slice(0, end);
              buffer = buffer.slice(end + 1);
              try { receive(socket, JSON.parse(line)); } catch { socket.destroy(); return; }
            }
          });
          socket.on('error', () => socket.destroy());
          socket.once('close', () => {
            if (connection === socket && worker === child) child.kill();
          });
          socket.resume();
        });
        const ended = () => {
          clearTimeout(timeout);
          if (worker !== child) return;
          listener.close();
          worker = undefined;
          connection?.destroy();
          connection = undefined;
          startup = undefined;
          for (const finish of pending.values()) finish({ error: 'HexOS Browser stopped.' });
          for (const room of rooms.values()) for (const viewer of room.viewers) viewer.socket.close(1012, 'HexOS Browser stopped');
          reject(new Error('HexOS Browser could not start.'));
        };
        child.once('error', ended);
        child.once('exit', ended);
      });
    })();
    startup = launching;
    void launching.catch(() => { if (!worker && startup === launching) startup = undefined; });
    return launching;
  }
  const exclusive = resourceCoordinator();
  async function call(scope, operation, input = {}, authorize = () => {}) {
    const child = await launch();
    authorize();
    if (child !== worker || !connection?.writable) throw new Error('HexOS Browser just stopped.');
    if (pending.size >= 48) throw new Error('HexOS Browser is busy.');
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const finish = ({ error, result }) => {
        clearTimeout(timeout);
        pending.delete(id);
        if (error || result?.error) reject(new Error(error || result.error)); else resolve(result);
      };
      const timeout = setTimeout(() => finish({ error: 'HexOS Browser did not confirm the operation.' }), 5500);
      pending.set(id, finish);
      connection.write(JSON.stringify({ id, scope, operation, input, sessionId: 'workspace-owner' }) + '\n',
        error => { if (error) finish({ error: error.message }); });
    });
  }
  function signal(scope, operation, input = {}) {
    if (connection?.writable) connection.write(JSON.stringify({ scope, operation, input, sessionId: 'workspace-owner' }) + '\n', () => {});
  }
  function room(scope) {
    if (!rooms.has(scope)) rooms.set(scope, { viewers: new Set(), active: 0, presentation: null });
    return rooms.get(scope);
  }
  function expire(scope, current, delay = idleMs) {
    clearTimeout(current.timer);
    if (current.viewers.size || current.active) return;
    current.timer = setTimeout(async () => {
      if (rooms.get(scope) !== current || current.viewers.size || current.active) return;
      rooms.delete(scope);
      signal(scope, 'surface.close');
      if (!rooms.size && worker && !retiring) {
        const child = worker;
        retiring = new Promise(resolve => {
          const timeout = setTimeout(() => child.kill(), 2000);
          child.once('exit', () => { clearTimeout(timeout); retiring = undefined; resolve(); });
          signal(scope, 'worker.stop');
        });
      }
    }, delay);
    current.timer.unref();
  }
  function view(scope, socket, authorized) {
    const current = room(scope);
    const viewer = { socket, authorized, visible: false };
    current.viewers.add(viewer);
    expire(scope, current);
    let credits = 180;
    const heartbeat = setInterval(() => {
      credits = 180;
      if (!authorized()) socket.close(1008, 'Workspace locked');
    }, 1000);
    heartbeat.unref();
    socket.on('message', (raw, binary) => {
      if (!authorized()) { socket.close(1008, 'Workspace locked'); return; }
      if (binary || --credits < 0) return;
      let input;
      try { input = browserViewerInput(JSON.parse(raw)); } catch { /* discard malformed input */ }
      if (!input) return;
      if (input.type === 'resize') {
        viewer.visible = true;
        void call(scope, 'viewer.show', input, () => {
          if (!authorized() || !viewer.visible || !current.viewers.has(viewer)) throw new Error('Browser panel closed.');
        }).catch(error => { if (viewer.visible && socket.readyState === 1) socket.send(JSON.stringify({ error: error.message })); });
      } else if (input.type === 'hide') {
        viewer.visible = false;
        if (![...current.viewers].some(item => item.visible)) signal(scope, 'viewer.hide');
      } else if (viewer.visible) signal(scope, 'viewer.input', input);
    });
    socket.once('close', () => {
      clearInterval(heartbeat);
      current.viewers.delete(viewer);
      if (![...current.viewers].some(item => item.visible)) signal(scope, 'viewer.hide');
      expire(scope, current);
    });
    socket.on('error', () => socket.terminate());
  }
  return {
    available, view, presentation: scope => rooms.get(scope)?.presentation ?? null,
    origin,
    async captureDimension(input, authorize) {
      authorize();
      // A non-viewable scope keeps the shared worker alive only while rendering.
      const scope = ':dimension';
      const current = room(scope);
      if (current.active) throw Object.assign(new Error('A Dimension is rendering. Retry shortly.'), { status: 429 });
      current.active++;
      expire(scope, current);
      try {
        return await call(scope, 'dimensions.screenshot', input, authorize);
      } finally {
        current.active--;
        expire(scope, current, 5000);
      }
    },
    async run(tool, { scope, device: requestedDevice, ...input }, authorize, onPresent) {
      authorize();
      if (tool === 'browser.sessions') return available() ? [{ id: device }] : [];
      if (device !== requestedDevice) throw new Error('Read browser.sessions again for the current workspace browser.');
      if (!rooms.has(scope) && !['browser.open'].includes(tool)) {
        if (tool === 'browser.tabs') return { tabs: [] };
        if (tool === 'browser.finish') return { closed: 0 };
        throw new Error('That browser tab is closed.');
      }
      const current = room(scope);
      current.active++;
      expire(scope, current);
      try {
        const result = await exclusive(JSON.stringify([scope,input.actor]), () => {
          authorize();
          return call(scope, tool, input, authorize);
        });
        authorize();
        if (tool === 'browser.present') {
          current.presenter = input.actor;
          current.presentation = randomUUID();
          notify(current, { presented: true });
          onPresent?.();
        }
        if (tool === 'browser.finish' && current.presenter === input.actor) current.presentation = null;
        return result;
      } finally {
        current.active--;
        expire(scope, current);
      }
    },
    stop() {
      stopped = true;
      for (const current of rooms.values()) {
        clearTimeout(current.timer);
        for (const viewer of current.viewers) viewer.socket.terminate();
        clearTimeout(current.timer);
      }
      rooms.clear();
      signal('', 'worker.stop');
    }
  };
}
