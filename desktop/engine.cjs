const fs = require('node:fs/promises');
const path = require('node:path');
const net = require('node:net');
const { randomUUID } = require('node:crypto');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { pathToFileURL } = require('node:url');
const { validIdentity } = require('./policy.cjs');
const ENGINE_STARTUP_TIMEOUT_MS = 90_000;

async function identity(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/system/identity`, { signal: AbortSignal.timeout(1500), redirect: 'error' });
    const data = await response.json();
    return response.ok && validIdentity(data, port) ? data : null;
  } catch { return null; }
}

const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(() => resolve(port)); });
});

const canBindPort = port => new Promise(resolve => {
  const server = net.createServer();
  server.once('error', () => resolve(false));
  server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
});

async function stopOwnedChild(child, timeoutMs = 5000) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  let timer;
  let onExit;
  const exited = new Promise(resolve => { onExit = () => resolve(true); child.once('exit', onExit); });
  try {
    // Windows terminates the process immediately on kill(), skipping workspace cleanup.
    if (child.connected) child.disconnect();
    else child.kill();
    const stopped = await Promise.race([exited, new Promise(resolve => { timer = setTimeout(() => resolve(false), timeoutMs); })]);
    if (!stopped && child.exitCode === null && child.signalCode === null) throw new Error('The owned HexiGrid engine did not exit after shutdown was requested.');
  } finally { clearTimeout(timer); child.removeListener('exit', onExit); }
}

async function verifiedExisting(port, referenceRoot = path.resolve(__dirname, '..')) {
  const data = await identity(port);
  if (!data || process.platform !== 'win32') return null;
  try {
    const script = `Get-CimInstance Win32_Process -Filter "ProcessId = ${data.pid}" | Select-Object Name,CommandLine | ConvertTo-Json -Compress`;
    const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 8000 });
    const processInfo = JSON.parse(stdout);
    if (processInfo.Name !== 'node.exe') return null;
    const match = processInfo.CommandLine.match(/(?:^|\s)(?:"([^"]*server\.mjs)"|(\S*server\.mjs))(?=\s|$)/i);
    if (!match) return null;
    const root = path.dirname(match[1] || match[2]);
    const { runtimeSourceDigest } = await import(pathToFileURL(path.join(referenceRoot, 'lib/runtime-source.mjs')).href);
    if (await runtimeSourceDigest(root) !== data.sourceDigest) return null;
    return { ...data, root };
  } catch { return null; }
}

async function startEngine({ root, node, dataDir, browserElectron, googleDesktopClientId, googleNativeClientValue,
  port = 4318, rememberPort = false, reuse = true, attachOnly = false, onFailure = () => {} }) {
  // Attach only to a verified local engine. Never stop or copy an existing workspace.
  if (reuse || attachOnly) {
    const existing = await verifiedExisting(port, root);
    if (existing) return { origin: `http://127.0.0.1:${port}`, attached: true, stop: async () => {} };
  }
  if (attachOnly) throw new Error('The existing HexiGrid server could not be verified.');
  const portFile = path.join(dataDir, 'desktop-engine-port');
  let remembered = 0;
  let saved = null;
  if (rememberPort) {
    saved = await fs.readFile(portFile, 'utf8').catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (saved && /^\d{1,5}$/.test(saved.trim())) {
      const parsed = Number(saved.trim());
      if (parsed >= 1024 && parsed <= 65535) remembered = parsed;
    }
  }
  if (remembered) {
    if (!(await canBindPort(remembered))) throw Object.assign(new Error('HexiGrid’s saved local port is in use. The private link was left unchanged.'), { code: 'SAVED_PORT_BUSY', port: remembered });
    port = remembered;
  } else if (!port || !(await canBindPort(port))) port = await freePort();
  const relayPort = await freePort();
  await fs.mkdir(dataDir, { recursive: true });
  const { runtimeSourceDigest } = await import(pathToFileURL(path.join(root, 'lib/runtime-source.mjs')).href);
  const digest = await runtimeSourceDigest(root);
  let child; let stopping = false; let failures = 0; let restartTimer; let stopPromise;
  const env = { ...process.env, HEXIGRID_HOST: '127.0.0.1', HEXIGRID_PORT: String(port),
    HEXIGRID_AGENT_RELAY_PORT: String(relayPort), HEXIGRID_DATA_DIR: dataDir,
    HEXIGRID_AGENT_LINK_WORKSPACE_ROOT: path.join(dataDir, 'workspace'),
    PATH: `${path.dirname(node)}${path.delimiter}${process.env.PATH || ''}` };
  for (const key of ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'NODE_PATH', 'HEXIGRID_AGENT_RELAY_PUBLIC_ORIGIN', 'HEXIGRID_RELEASE_MANAGER_ROOT']) delete env[key];
  env.HEXIGRID_MANAGED_DESKTOP = rememberPort ? '1' : '0';
  // The private parent channel also closes if the desktop shell crashes.
  const parentIPC = rememberPort || process.platform === 'win32';
  env.HEXIGRID_DESKTOP_PARENT_IPC = parentIPC ? '1' : '0';
  if (browserElectron) env.HEXIGRID_BROWSER_ELECTRON = browserElectron;
  if (googleDesktopClientId) env.HEXIGRID_GOOGLE_DESKTOP_CLIENT_ID = googleDesktopClientId;
  if (googleNativeClientValue) env.HEXIGRID_GOOGLE_DESKTOP_CLIENT_SECRET = googleNativeClientValue;
  const launch = async () => {
    child = spawn(node, [path.join(root, 'server.mjs')], { cwd: root, env, windowsHide: true,
      stdio: parentIPC ? ['ignore', 'ignore', 'ignore', 'ipc'] : 'ignore' });
    child.once('error', () => onFailure('The local engine could not start. Reopen HexiGrid to retry.'));
    child.once('exit', () => {
      if (!stopping && failures++ < 3) restartTimer = setTimeout(() => launch().catch(() => onFailure('The local engine could not restart. Reopen HexiGrid to retry.')), 1500);
      else if (!stopping) onFailure('The local engine stopped repeatedly. Your saved data is preserved. Reopen HexiGrid to retry.');
    });
    const deadline = Date.now() + ENGINE_STARTUP_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (child.exitCode !== null || child.signalCode !== null) break;
      const data = await identity(port);
      if (data?.pid === child.pid && data.sourceDigest === digest) return;
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    throw new Error('HexiGrid could not start its local workspace. The port may be in use; no other application was stopped.');
  };
  try {
    await launch();
    if (rememberPort && !remembered) {
      // Publish only after a verified start. A power loss must not leave an empty port file.
      const pending = portFile + '.' + randomUUID() + '.tmp';
      try {
        await fs.writeFile(pending, String(port), { flag: 'wx', flush: true });
        if (saved === null) await fs.link(pending, portFile);
        else {
          if (await fs.readFile(portFile, 'utf8') !== saved) throw new Error('The saved port changed during startup.');
          await fs.rename(pending, portFile);
        }
      } finally { await fs.unlink(pending).catch(() => {}); }
    }
  }
  catch (error) { stopping = true; clearTimeout(restartTimer); await stopOwnedChild(child); throw error; }
  return {
    origin: `http://127.0.0.1:${port}`, attached: false,
    async stop() {
      stopping = true; clearTimeout(restartTimer);
      if (!stopPromise) stopPromise = stopOwnedChild(child).finally(() => { stopPromise = null; });
      return stopPromise;
    }
  };
}

module.exports = { startEngine, identity, verifiedExisting, stopOwnedChild };
