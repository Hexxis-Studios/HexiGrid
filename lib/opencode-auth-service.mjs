import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';

// A short-lived private service: never attach to an unrelated OpenCode server.
export function createOpenCodeAuthService({ command, prefixArgs = [], cwd = process.cwd() }) {
  let child, opening, origin, authorization;
  async function start() {
    if (opening) return opening;
    opening = new Promise((resolve, reject) => {
      const password = randomBytes(32).toString('base64url');
      authorization = `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`;
      const allowed = ['PATH', 'Path', 'PATHEXT', 'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'LANG', 'LC_ALL'];
      const env = Object.fromEntries(allowed.filter(key => process.env[key]).map(key => [key, process.env[key]]));
      child = spawn(command, [...prefixArgs, 'serve', '--hostname', '127.0.0.1', '--port', '0', '--pure'], {
        cwd, windowsHide: true, env: { ...env, OPENCODE_SERVER_PASSWORD: password, OPENCODE_DISABLE_AUTOUPDATE: 'true' },
        stdio: ['ignore', 'pipe', 'pipe']
      });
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
      child.on('close', () => { if (!settled) finish(new Error('OpenCode sign-in service stopped.')); origin = null; opening = null; authorization = null; child = null; });
    });
    return opening;
  }
  async function request(path, body) {
    await start();
    if (!origin || !authorization) throw new Error('OpenCode sign-in service is unavailable.');
    const response = await fetch(origin + path, { method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
      headers: { authorization, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (!response.ok) throw new Error('OpenCode could not complete provider sign-in.');
    return response.json();
  }
  async function stop() {
    if (!child) return;
    const process = child;
    const closed = new Promise(resolve => process.once('close', resolve));
    process.kill();
    await closed;
  }
  return { request, stop, get pid() { return child?.pid || null; } };
}
