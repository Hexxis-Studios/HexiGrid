// Linux user service. The regular engine owns authentication, encryption and locking.
import { execFileSync, fork } from 'node:child_process';
import { once } from 'node:events';
import { constants } from 'node:fs';
import { access, lstat, mkdir, readFile, readdir, realpath, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { TailnetLink } from '../lib/tailnet-link.mjs';

const engine = path.resolve(import.meta.dirname, '../server.mjs');
const signature = '# Managed by HexiGrid workspace-host v1';
const usage = 'Use workspace-host.mjs setup [directory], enable [directory], status, restart or uninstall.';
const optional = error => { if (error.code !== 'ENOENT') throw error; };
function quoted(value, command = false) {
  if (!path.isAbsolute(value) || /[\x00-\x1f\x7f]/.test(value)) throw new Error('Invalid host path');
  const escaped = value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%');
  return '"' + (command ? escaped.replaceAll('$', '$$$$') : escaped) + '"';
}

export function serviceUnit({ executable, engine, data, port }) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid saved desktop port');
  return [
    signature, '[Unit]', 'Description=HexiGrid private workspace host',
    'StartLimitIntervalSec=600', 'StartLimitBurst=4',
    '', '[Service]', 'Type=exec', 'UMask=0077',
    'Environment=HEXIGRID_REQUIRE_OWNER=1 HEXIGRID_HOST=127.0.0.1 HEXIGRID_PORT=' + port,
    'Environment="HEXIGRID_DATA_DIR=' + quoted(data).slice(1),
    'Environment="HEXIGRID_AGENT_LINK_WORKSPACE_ROOT=' + quoted(path.join(data, 'workspace')).slice(1),
    'WorkingDirectory=' + path.dirname(engine).replaceAll('%', '%%'),
    'ExecStart=' + quoted(executable, true) + ' ' + quoted(engine, true),
    'Restart=on-failure', 'RestartSec=20', 'TimeoutStopSec=30',
    '', '[Install]', 'WantedBy=default.target', ''
  ].join('\n');
}

export function savedHost(unit) {
  const dataLine = unit.match(/^Environment="HEXIGRID_DATA_DIR=(.*")$/m);
  const port = Number(unit.match(/^Environment=HEXIGRID_REQUIRE_OWNER=1 HEXIGRID_HOST=127\.0\.0\.1 HEXIGRID_PORT=(\d+)$/m)?.[1]);
  if (!unit.startsWith(signature + '\n') || !dataLine) throw new Error('A different service already uses this name.');
  const data = JSON.parse('"' + dataLine[1]).replaceAll('%%', '%');
  serviceUnit({ executable: process.execPath, engine, data, port });
  return { data, port };
}

export async function availablePort(port = 0) {
  const listener = createServer();
  listener.listen({ host: '127.0.0.1', port, exclusive: true });
  try { await once(listener, 'listening'); }
  catch { throw new Error('Loopback port ' + port + ' is unavailable. Quit the other instance and retry. No port was changed.'); }
  const selected = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  return selected;
}

// No shell, command-line passcode, credentials in the environment, or temporary web server.
export async function initializeOwner(data, password) {
  if (password.length < 10) throw new Error('Choose a passcode with at least 10 characters.');
  if ((await readdir(data)).length) throw new Error('Owner setup requires an empty workspace directory.');
  const child = fork(engine, ['--initialize-host-owner'], {
    execArgv: [], stdio: ['pipe', 'ignore', 'inherit', 'ipc'],
    env: { ...process.env, HEXIGRID_DATA_DIR: data, HEXIGRID_HOST: '127.0.0.1', HEXIGRID_REQUIRE_OWNER: '0' }
  });
  console.log('Initializing the encrypted workspace locally, process ' + child.pid + '.');
  let code;
  child.once('message', message => { code = message?.recoveryCode; });
  child.stdin.on('error', () => {}); // A refused setup may exit before consuming stdin.
  child.stdin.end(password);
  const [status] = await once(child, 'close');
  if (status !== 0 || !code) throw new Error('Owner setup failed. Check directory ownership and keyring access before retrying.');
  return code;
}

async function keyringStatus() {
  // Inspect only the default collection, never enumerate or read any stored credentials.
  const bus = (...args) => execFileSync('busctl', ['--user', ...args], {
    encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore']
  }).trim();
  try {
    await Promise.any(process.env.PATH.split(':').filter(path.isAbsolute)
      .map(directory => access(path.join(directory, 'secret-tool'), constants.X_OK)));
    const service = 'org.freedesktop.secrets';
    const collection = bus('call', service, '/org/freedesktop/secrets', service + '.Service', 'ReadAlias', 's', 'default')
      .match(/^o "(\/org\/freedesktop\/secrets\/collection\/[\w/]+)"$/)?.[1];
    if (collection && bus('get-property', service, collection, service + '.Collection', 'Locked') === 'b false')
      return 'Default keyring unlocked in this session.';
  } catch { /* explain the local-only limitation below */ }
  return 'Keyring unavailable or locked. Install libsecret-tools and unlock a Secret Service keyring for provider credentials.';
}

async function wizard(data, fresh, port) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Run setup in a private interactive terminal.');
  let hidden = false;
  const output = new Writable({ write(chunk, encoding, done) { if (!hidden) process.stdout.write(chunk); done(); } });
  const rl = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 });
  const controller = new AbortController();
  rl.on('SIGINT', () => controller.abort());
  rl.on('close', () => controller.abort());
  const ask = question => rl.question(question, { signal: controller.signal });
  const secret = async label => {
    process.stdout.write(label);
    hidden = true;
    try { return await ask(''); }
    finally { hidden = false; console.log(); }
  };
  try {
    console.log((fresh ? 'Create a private workspace at ' : 'Use the existing workspace at ') + data);
    console.log('Local access at http://127.0.0.1:' + port + '/. Private routes stay unchanged.');
    console.log(await keyringStatus());
    if (fresh) {
      console.log('Without a keyring the engine may store the local encryption key beside the workspace with owner-only permissions.');
      if (!/^y(es)?$/i.test((await ask('Create the local owner here? [y/N] ')).trim())) return false;
      const password = await secret('New owner passcode (10+ characters, hidden) > ');
      if (password !== await secret('Repeat passcode > ')) throw new Error('Passcodes differed. Nothing was created.');
      await mkdir(data, { recursive: true, mode: 0o700 });
      const code = await initializeOwner(data, password);
      console.log('Save this one-time recovery code offline. It will only be shown here.\n' + code);
    }
    return /^y(es)?$/i.test((await ask('Start the host now and at sign-in? [y/N] ')).trim());
  } finally { rl.close(); }
}

async function verifyHost(data, port, pid) {
  const origin = 'http://127.0.0.1:' + port;
  const get = route => fetch(origin + route, { redirect: 'error', signal: AbortSignal.timeout(2000) });
  const record = await readFile(path.join(data, '.runtime.json'), 'utf8').then(JSON.parse).catch(() => null);
  if (!record || record.pid !== pid || record.port !== port) return false;
  const identity = await get('/api/system/identity').then(r => r.json()).catch(() => null);
  if (!identity || identity.product !== 'hexigrid' || identity.pid !== pid || identity.port !== port ||
      !record.instanceId || identity.instanceId !== record.instanceId || identity.scheme !== 'http' || identity.developmentFreshStart)
    return false;
  const auth = await get('/api/auth/status').then(r => r.json());
  const denied = await get('/api/agent-links');
  await denied.body?.cancel();
  const health = await get('/agent-link/v1/health').then(r => r.json());
  if (auth.configured !== true || auth.authenticated !== false || denied.status !== 401 ||
      health.ok !== true || health.service !== 'hexigrid-link') throw new Error('Owner protection or Link health check failed.');
  console.log('HexiGrid ' + identity.version + ' running at ' + origin + '/ (PID ' + pid + '). Owner sign-in required. Link healthy.');
  return true;
}

export async function runHost(action, folder, runtimeName) {
  if (process.platform !== 'linux' || process.getuid() === 0) throw new Error('Run as your normal Linux user.');
  if (!['setup','enable','restart','status','disable','uninstall'].includes(action) || (folder && !['setup','enable'].includes(action)))
    throw new Error(usage);
  const config = process.env.XDG_CONFIG_HOME || path.join(homedir(), '.config');
  if (runtimeName && !/^hexigrid-qa-host-[a-zA-Z0-9]{6}\.service$/.test(runtimeName)) throw new Error('Invalid runtime test unit.');
  const name = runtimeName || 'hexigrid-host.service';
  const file = path.join(runtimeName ? process.env.XDG_RUNTIME_DIR : config, 'systemd/user', name);
  const ctl = (...args) => execFileSync('systemctl', ['--user', '--no-pager', ...args], {
    encoding: 'utf8', timeout: 60000, stdio: ['ignore','pipe','pipe']
  }).trim();
  const property = key => ctl('show', name, '--property=' + key, '--value');
  const currentPid = () => Number(property('MainPID'));
  try { ctl('show', '--property=Version'); }
  catch { throw new Error('Cannot reach the systemd user manager. Sign in as the host user and check systemctl --user status.'); }
  const info = await lstat(file).catch(optional);
  if (info && (!info.isFile() || info.uid !== process.getuid())) throw new Error('Another user or service owns this unit.');
  const existing = info && await readFile(file, 'utf8');
  const saved = info && savedHost(existing);
  function checkUnit() {
    const source = property('FragmentPath');
    if ((source && source !== file) || property('DropInPaths')) throw new Error('Another service or override uses this name.');
  }
  checkUnit();
  async function remove(unit) {
    if (await readFile(file, 'utf8') !== unit) throw new Error('Service file changed. Check it before uninstalling.');
    checkUnit();
    if (runtimeName) ctl('stop', name);
    else ctl('disable', '--now', name);
    if (currentPid()) throw new Error('The workspace is still running. Check systemctl --user status ' + name);
    await unlink(file);
    ctl('daemon-reload');
  }
  if (['disable','uninstall'].includes(action)) {
    if (existing) await remove(existing);
    console.log('Host service absent. Workspace files and private network settings preserved.');
    return;
  }
  if (!existing && ['restart','status'].includes(action)) throw new Error('Host not installed. Run workspace-host.mjs setup.');
  const directory = path.resolve(folder || saved?.data || path.join(config, 'HexiGrid/workspace'));
  const data = await realpath(directory).catch(optional) || directory;
  const entries = await readdir(data).catch(optional) || [];
  const fresh = !entries.includes('control-room.json');
  if (fresh && (entries.length || action !== 'setup' || existing))
    throw new Error('No saved workspace found. Use setup with an empty directory or locate your original workspace.');
  const portFile = path.join(data, 'desktop-engine-port');
  const savedPort = await readFile(portFile, 'utf8').catch(optional);
  if (!savedPort && action !== 'setup') throw new Error('Missing saved desktop port. Check the workspace or run setup.');
  const port = savedPort === undefined ? await availablePort() : Number(savedPort.trim());
  const unit = serviceUnit({ executable: process.execPath, engine, data, port });
  if (existing && existing !== unit) throw new Error('Run this command from the original installation or uninstall the previous host before moving it.');
  await access(engine);
  const live = existing && currentPid();
  if (action === 'status' && !live) throw new Error('Host stopped. Check your keyring and port, quit the desktop app, then run workspace-host.mjs restart.');
  if (!live) await availablePort(port);
  if (action === 'setup' && !await wizard(data, fresh, port)) {
    console.log('Startup unchanged. Run setup again to continue.');
    return;
  }
  if (savedPort === undefined) await writeFile(portFile, String(port), { flag: 'wx', mode: 0o600 });
  if (!existing) {
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await writeFile(file, unit, { flag: 'wx', mode: 0o600 });
  }
  try {
    if (action !== 'status') {
      ctl('daemon-reload');
      checkUnit();
      if (action === 'restart' && property('ActiveState') === 'failed') ctl('reset-failed', name);
      ctl(action === 'restart' ? 'restart' : 'start', name);
    }
    const until = Date.now() + (action === 'status' ? 10000 : 45000);
    while (true) {
      const pid = currentPid();
      if (pid > 1 && await verifyHost(data, port, pid) && currentPid() === pid) break;
      if (!pid || Date.now() >= until) throw new Error('Could not verify the host. Check the keyring, saved port and desktop app, then retry.');
      await delay(350);
    }
    if (!runtimeName && ['setup','enable'].includes(action)) ctl('enable', name);
  } catch (error) {
    if (!existing) {
      try { await remove(unit); }
      catch { throw new Error(error.message + ' Run workspace-host.mjs uninstall to finish cleanup.'); }
    }
    throw error;
  }
  console.log('Startup at sign-in ' + (property('UnitFileState') === 'enabled' ? 'enabled.' : 'disabled.'));
  console.log(await keyringStatus());
  if (entries.includes('control-room.json.state-key') || await lstat(path.join(data,'control-room.json.state-key')).catch(optional))
    console.log('A local state key exists beside the encrypted workspace. Protect this directory and its backups.');
  const link = await new TailnetLink({ port }).inspect();
  console.log(link.running ? 'Private Tailscale route configured at ' + link.url + '. Test sign-in from a second device.'
    : 'Private link unverified. ' + (link.error || 'Use Connections to configure a private route.'));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [action, folder, ...extra] = process.argv.slice(2);
  if (extra.length || action === '--help') { console.log(usage); process.exitCode = extra.length ? 1 : 0; }
  else runHost(action || 'setup', folder).catch(error => {
    console.error(error.name === 'AbortError' ? 'Setup cancelled.' : error.message);
    process.exitCode = 1;
  });
}
