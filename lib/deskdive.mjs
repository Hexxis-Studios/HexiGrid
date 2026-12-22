// The desktop request coordinator serializes calls. Only validated frame and
// input operations reach this child, never an MCP command or an agent-supplied
// executable. A frame belongs to the exact child that observed the desktop.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const binary = fileURLToPath(new URL('../integrations/deskdive/bin/' + process.platform + '-' + process.arch +
  '/hexigrid-desktop' + (process.platform === 'win32' ? '.exe' : ''), import.meta.url));
const installed = existsSync(binary);
const maxBytes = 12 * 1024 * 1024;
const maxHeader = 16 * 1024;
const failure = (message, code = 'DESKTOP_HELPER_FAILED', status = 502) => Object.assign(new Error(message), { code, status });
let worker;

export function hasDeskDive(platform = process.platform) {
  return installed && platform === process.platform && (platform !== 'linux' || Boolean(process.env.DISPLAY));
}

export function stopDeskDive() {
  worker?.close();
}

function start() {
  const child = spawn(binary, [], { windowsHide: true, stdio: ['pipe','pipe','ignore'] });
  let idle, pending, terminate, closed = false;
  const handle = {
    close(error = failure('The desktop session ended. Capture a new frame.')) {
      if (closed) return;
      closed = true;
      if (worker === handle) worker = undefined;
      clearTimeout(idle);
      pending?.finish(error);
      child.stdin.end();
      // Closing stdin cancels any active native input and releases held keys.
      // Only force termination if the OS driver is unresponsive.
      if (child.pid && child.exitCode == null && child.signalCode == null) {
        terminate = setTimeout(() => child.kill(), 750);
        terminate.unref();
      }
    },
    request(body, authorize) {
      if (closed || pending) throw failure('Desktop observation is no longer available.');
      clearTimeout(idle);
      return new Promise((resolve,reject) => {
        const timer = setTimeout(() => handle.close(failure('Desktop operation timed out.', 'DESKTOP_HELPER_TIMEOUT', 504)), 10000);
        const guard = authorize && setInterval(() => {
          try { authorize(); } catch (error) { handle.close(error); }
        }, 50);
        pending = {
          finish(error, response) {
            clearTimeout(timer);
            clearInterval(guard);
            pending = undefined;
            if (error) reject(error);
            else {
              idle = setTimeout(() => handle.close(), 35000);
              idle.unref();
              resolve(response);
            }
          }
        };
        try {
          authorize?.();
          child.stdin.write(JSON.stringify(body) + '\n');
        } catch (error) { handle.close(error); }
      });
    }
  };

  const disconnected = () => handle.close(failure('Desktop helper stopped. Check desktop access on this device.'));
  child.once('error', disconnected);
  child.once('exit', () => { clearTimeout(terminate); disconnected(); });
  child.stdin.on('error', disconnected);
  child.stdout.on('error', disconnected);
  let header = '', meta, data, offset = 0;
  child.stdout.on('data', chunk => {
    if (closed) return;
    if (!pending) return handle.close();
    if (!meta) {
      const end = chunk.indexOf(10);
      header += chunk.subarray(0, end < 0 ? chunk.length : end).toString('utf8');
      if (header.length > maxHeader) return handle.close();
      if (end < 0) return;
      try { meta = JSON.parse(header); } catch { return handle.close(); }
      if (!Number.isSafeInteger(meta?.size) || meta.size < 0 || meta.size > maxBytes) return handle.close();
      data = Buffer.allocUnsafe(meta.size);
      chunk = chunk.subarray(end + 1);
    }
    if (offset + chunk.length > data.length) return handle.close();
    offset += chunk.copy(data, offset);
    if (offset === data.length) {
      pending.finish(null, { meta, data, handle });
      header = ''; meta = data = undefined; offset = 0;
    }
  });
  return handle;
}

export async function deskDiveFrame(authorize, control) {
  const current = worker ??= start();
  const response = await current.request({ kind: 'frame', control }, authorize);
  const { meta } = response;
  if (meta.ok !== true || !Number.isSafeInteger(meta.id) || meta.id <= 0) {
    current.close();
    if (meta.reason === 'too_large') throw failure('This desktop image exceeds the 12 MB frame limit.');
    throw failure(process.platform === 'darwin'
      ? 'Allow HexiGrid Screen Recording in System Settings, then reopen HexiGrid.'
      : process.platform === 'linux' ? 'Computer access needs an active X11 display on this computer.'
      : 'Windows could not capture this desktop. Make sure the desktop is unlocked.');
  }
  return response;
}

export async function deskDiveInput(input, target, authorize) {
  const { handle, ...observation } = target;
  if (!worker || worker !== handle) return { code: 'DESKTOP_FOCUS_CHANGED', reason: 'session_changed' };
  const { meta } = await handle.request({ ...input, target: observation }, authorize);
  if (meta.ok === false && meta.reason !== 'unconfirmed') return { code: 'DESKTOP_FOCUS_CHANGED', reason: meta.reason };
  return meta;
}
