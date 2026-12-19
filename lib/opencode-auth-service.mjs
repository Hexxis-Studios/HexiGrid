import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import { openCodeDataEnvKeys, openCodeMajorVersion } from './opencode-command.mjs';

const run = promisify(execFile);
const sharedServers = new Map();

// A short-lived private service: never attach to an unrelated OpenCode server.
export function createOpenCodeAuthService({ command, prefixArgs = [], cwd = process.cwd(), version }) {
  let child, opening, origin, authorization, serviceEnv;
  const modern = openCodeMajorVersion(version) === 2;
  async function start() {
    if (opening) return opening;
    opening = new Promise((resolve, reject) => {
      const password = randomBytes(32).toString('base64url');
      authorization = `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`;
      const allowed = ['PATH', 'Path', 'PATHEXT', 'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'LANG', 'LC_ALL'];
      const env = Object.fromEntries([...allowed, ...openCodeDataEnvKeys].filter(key => process.env[key]).map(key => [key, process.env[key]]));
      serviceEnv = { ...env, [modern ? 'OPENCODE_PASSWORD' : 'OPENCODE_SERVER_PASSWORD']: password, OPENCODE_DISABLE_AUTOUPDATE: 'true' };
      child = spawn(command, [...prefixArgs, 'serve', '--hostname', '127.0.0.1', '--port', '0', modern ? '--stdio' : '--pure'], {
        cwd, windowsHide: true, env: serviceEnv,
        stdio: [modern ? 'pipe' : 'ignore', 'pipe', 'pipe']
      });
      child.stdin?.on('error', () => {});
      let output = '', settled = false;
      const timer = setTimeout(() => finish(new Error('OpenCode sign-in service timed out.')), 15000);
      const finish = error => {
        if (settled) return;
        settled = true; clearTimeout(timer);
        if (error) { child.kill(); reject(error); } else resolve();
      };
      child.stdout.on('data', chunk => {
        if (settled) return;
        output = (output + chunk.toString()).slice(-4096);
        const match = output.match(/http:\/\/127\.0\.0\.1:(\d{1,5})\b/);
        if (match && Number(match[1]) > 0 && Number(match[1]) <= 65535) { origin = `http://127.0.0.1:${match[1]}`; finish(); }
      });
      child.stderr.resume();
      child.on('error', () => finish(new Error('OpenCode sign-in service could not start.')));
      child.on('close', () => { if (!settled) finish(new Error('OpenCode sign-in service stopped.')); origin = null; opening = null; authorization = null; serviceEnv = null; child = null; });
    });
    return opening;
  }
  async function open(path, { body, method = body === undefined ? 'GET' : 'POST', signal } = {}) {
    await start();
    if (!origin || !authorization) throw new Error('The local OpenCode service is unavailable.');
    const response = await fetch(origin + path, { method, redirect: 'error', signal: signal ?? AbortSignal.timeout(30000),
      headers: { authorization, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (!response.ok) {
      await response.body?.cancel();
      throw Object.assign(new Error(`The local OpenCode service returned HTTP ${response.status}.`), { status: response.status });
    }
    return response;
  }
  async function request(path, body, options) {
    const response = await open(path, { ...options, body });
    return response.status === 204 ? null : response.json();
  }
  async function stop() {
    if (!child) return;
    const process = child;
    const closed = new Promise(resolve => process.once('close', resolve));
    if (process.stdin) process.stdin.end();
    else process.kill();
    const fallback = setTimeout(() => process.kill(), 1000).unref();
    try { await closed; }
    finally { clearTimeout(fallback); }
  }
  async function modelCatalog() {
    await start();
    // The structured endpoint can return before the providers have loaded.
    // OpenCode's own models command waits for them on the same server.
    const { stdout } = await run(command, [...prefixArgs, '--server', origin, 'models'], {
      cwd, env: serviceEnv, windowsHide: true, timeout: 12000, maxBuffer: 1024 * 1024,
    });
    const ids = new Set(stdout.split(/\r?\n/).map(line => line.trim())
      .filter(line => /^[a-z0-9._-]+\/[a-z0-9._:+/@-]+$/i.test(line)));
    const catalog = await request('/api/model');
    // Use the active CLI's selectable model IDs and the API's pricing metadata.
    return { data: (catalog.data || []).filter(model => ids.has(`${model.providerID}/${model.id}`)) };
  }
  return { request, open, stop, modelCatalog, get pid() { return child?.pid || null; } };
}

export async function withOpenCodeServer(options, action) {
  const key = JSON.stringify([options.command, options.prefixArgs ?? [], options.version, options.cwd]);
  let entry = sharedServers.get(key);
  if (!entry) {
    entry = { service: createOpenCodeAuthService(options), users: 0, timer: null };
    sharedServers.set(key, entry);
  }
  clearTimeout(entry.timer);
  entry.users += 1;
  try {
    await entry.stopping;
    return await action(entry.service);
  }
  finally {
    entry.users -= 1;
    if (entry.users === 0 && sharedServers.get(key) === entry) {
      entry.timer = setTimeout(() => {
        entry.stopping = entry.service.stop().finally(() => {
          if (entry.users === 0 && sharedServers.get(key) === entry) sharedServers.delete(key);
        });
      }, 30000).unref();
    }
  }
}

export async function stopOpenCodeServers() {
  const entries = [...sharedServers.values()];
  sharedServers.clear();
  await Promise.all(entries.map(entry => {
    clearTimeout(entry.timer);
    return entry.service.stop();
  }));
}
