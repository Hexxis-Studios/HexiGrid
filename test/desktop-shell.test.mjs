import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import { createServer } from 'node:http';
import { createConnection } from 'node:net';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import { decryptBackup } from '../lib/backup.mjs';
import { verifyWholeAppManifest } from '../lib/whole-app-backup.mjs';
const require = createRequire(import.meta.url);
const { isAppUrl, externalUrl, gmailAuthorizationUrl, mediaKeys, validIdentity } = require('../desktop/policy.cjs');
const { createGoogleChatMail } = await import('../lib/google-agent-drive.mjs');
const { startEngine, identity, stopOwnedChild } = require('../desktop/engine.cjs');

test('engine shutdown reports an owned child that does not exit and removes its listener', async () => {
  const child = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, kill() { return true; } });
  await assert.rejects(stopOwnedChild(child, 5), /did not exit/);
  assert.equal(child.listenerCount('exit'), 0);
  child.kill = () => { child.signalCode = 'SIGTERM'; child.emit('exit'); return true; };
  await stopOwnedChild(child, 50);
  assert.equal(child.listenerCount('exit'), 0);
});
const { resolveUserDataPath, resolveEngineReuse, applyLoginItemSetting, buildTrayMenu, chooseBackupDirectory, windowsStartupEnabled, updateWindowsStartup } = require('../desktop/main.cjs');
const { linuxAutostartEnabled, setLinuxAutostart } = require('../desktop/autostart.cjs');
const root = fileURLToPath(new URL('..', import.meta.url));

test('desktop Gmail launch accepts the provider URL from the real grant builder only for this workspace callback', () => {
  const origin = 'http://127.0.0.1:4318';
  const mail = createGoogleChatMail({ clientId: 'fixture.apps.googleusercontent.com',
    redirectUri: origin + '/oauth/google/agent-sync', vault: { isAvailable: () => true } });
  const { authorizationUrl } = mail.begin({ subject: 'owner', googleId: 'chat-mail', email: 'different@example.test', authorize() {} });
  assert.equal(gmailAuthorizationUrl(authorizationUrl, origin), authorizationUrl);
  assert.equal(gmailAuthorizationUrl(authorizationUrl, 'http://127.0.0.1:4319'), null);
  assert.equal(gmailAuthorizationUrl(authorizationUrl.replace('accounts.google.com', 'accounts.google.com.example.test'), origin), null);
  assert.equal(gmailAuthorizationUrl(authorizationUrl.replace('/o/oauth2/v2/auth', '/signin'), origin), null);
  assert.equal(gmailAuthorizationUrl(authorizationUrl + '&redirect_uri=https://example.test', origin), null);
  assert.equal(gmailAuthorizationUrl(authorizationUrl.replace('state=mail-', 'state='), origin), null);
});

test('desktop native boundary rejects other origins, credentials and executable URLs', () => {
  const origin = 'http://127.0.0.1:4318';
  assert.equal(isAppUrl(origin + '/#memory', origin), true);
  for (const value of ['http://127.0.0.1:4319', 'http://localhost:4318', 'http://127.0.0.1:4318.evil.test', 'http://owner:secret@127.0.0.1:4318', 'file:///tmp/private', 'javascript:alert(1)']) assert.equal(isAppUrl(value, origin), false);
  for (const value of ['file:///tmp/private', 'powershell:command', 'javascript:alert(1)', 'https://owner:secret@example.com']) assert.equal(externalUrl(value), null);
  assert.equal(externalUrl('https://example.com/help'), 'https://example.com/help');
  assert.deepEqual(mediaKeys('media', { mediaTypes: ['audio', 'video'] }), ['microphone', 'camera']);
  assert.deepEqual(mediaKeys('media', { mediaType: 'audio' }), ['microphone']);
  assert.deepEqual(mediaKeys('geolocation'), []);
  assert.deepEqual(mediaKeys('media', { mediaTypes: [] }), []);
  assert.equal(validIdentity({ product: 'hexigrid', port: 4318, pid: 123, instanceId: 'a'.repeat(36), sourceDigest: 'a'.repeat(64) }, 4318), true);
  assert.equal(validIdentity({ product: 'other', port: 4318 }, 4318), false);
});

test('desktop user-data override is absolute and takes precedence over the test environment', () => {
  const environmentPath = path.join(os.tmpdir(), 'hexigrid-test-profile');
  const explicitPath = path.join(os.tmpdir(), 'hexigrid-explicit-profile');
  assert.equal(resolveUserDataPath(undefined, { HEXIGRID_ELECTRON_USER_DATA_DIR: environmentPath }), path.resolve(environmentPath));
  assert.equal(resolveUserDataPath(explicitPath, { HEXIGRID_ELECTRON_USER_DATA_DIR: environmentPath }), path.resolve(explicitPath));
  assert.equal(resolveUserDataPath(undefined, {}), null);
});

test('packaged desktop apps do not attach to an unrelated same-source local workspace', () => {
  assert.equal(resolveEngineReuse({}, true), false);
  assert.equal(resolveEngineReuse({}, false), true);
  assert.equal(resolveEngineReuse({ reuse: false }, false), false);
  assert.equal(resolveEngineReuse({ reuse: true }, true), true);
});

test('desktop sign-in checkbox reverts and reports sync or async OS-setting failures', async () => {
  for (const update of [() => { throw new Error('sync failure'); }, () => Promise.reject(new Error('async failure'))]) {
    const item = { checked: true };
    let errors = 0;
    await applyLoginItemSetting(item, update, () => { errors += 1; });
    assert.equal(item.checked, false);
    assert.equal(errors, 1);
  }
  const item = { checked: true };
  let errors = 0;
  await applyLoginItemSetting(item, () => undefined, () => { errors += 1; });
  assert.equal(item.checked, true);
  assert.equal(errors, 0);
});

test('Windows startup readback uses the background launch entry and detects a rejected write', () => {
  const executable = 'C:/QA HexiGrid/HexiGrid.exe';
  const options = { path: executable, args: ['--background'] };
  let effective = false;
  let ignoreWrite = true;
  const app = {
    getLoginItemSettings(request) {
      assert.deepEqual(request, options);
      return { openAtLogin: true, executableWillLaunchAtLogin: effective };
    },
    setLoginItemSettings(request) {
      assert.deepEqual(request, { ...options, openAtLogin: true });
      if (!ignoreWrite) effective = true;
    }
  };
  assert.equal(windowsStartupEnabled(app, executable), false);
  assert.throws(() => updateWindowsStartup(app, executable, true), /did not apply/);
  ignoreWrite = false;
  updateWindowsStartup(app, executable, true);
  assert.equal(windowsStartupEnabled(app, executable), true);
});

test('Windows tray menu dispatches open, agent workspace, startup, help, and quit actions', async () => {
  const actions = [], login = []; let errors = 0;
  const menu = buildTrayMenu({
    Menu: { buildFromTemplate: items => items }, name: 'HexiGrid', platform: 'win32',
    show: () => actions.push('open'),
    agentWorkspace: async () => { actions.push('agent'); },
    loginEnabled: false,
    updateLogin: async enabled => { login.push(enabled); },
    showError: () => { errors += 1; },
    openHelp: () => actions.push('help'),
    quit: () => actions.push('quit')
  });
  const action = label => menu.find(item => item.label === label);
  assert.deepEqual(menu.map(item => item.label), ['Open HexiGrid', 'Agent workspace', undefined, 'Start with Windows', 'Help', undefined, 'Quit HexiGrid']);
  assert.equal(action('Start with Windows').checked, false);
  action('Open HexiGrid').click();
  await action('Agent workspace').click();
  await action('Start with Windows').click({ checked: true });
  action('Help').click();
  action('Quit HexiGrid').click();
  assert.deepEqual(actions, ['open', 'agent', 'help', 'quit']);
  assert.deepEqual(login, [true]);
  assert.equal(errors, 0);
});

test('tray startup action reverts its checkbox when Windows rejects the setting', async () => {
  let errors = 0;
  const menu = buildTrayMenu({
    Menu: { buildFromTemplate: items => items }, name: 'HexiGrid', platform: 'win32',
    show() {}, agentWorkspace: async () => {}, loginEnabled: false,
    updateLogin: async () => { throw new Error('synthetic OS setting failure'); },
    showError: () => { errors += 1; }, openHelp() {}, quit() {}
  });
  const item = { checked: true };
  await menu.find(entry => entry.label === 'Start with Windows').click(item);
  assert.equal(item.checked, false);
  assert.equal(errors, 1);
});

test('native backup-folder picker is restricted to the trusted owner main frame', async () => {
  const origin = 'http://127.0.0.1:4318';
  const frame = { url: `${origin}/#settings` };
  const contents = { mainFrame: frame };
  const window = { webContents: contents, isDestroyed: () => false };
  const selected = path.join(os.tmpdir(), 'hexigrid-selected-backups');
  const calls = [];
  const dialog = { async showOpenDialog(parent, options) { calls.push({ parent, options }); return { canceled: false, filePaths: [selected] }; } };
  const result = await chooseBackupDirectory(dialog, { sender: contents, senderFrame: frame }, window, isAppUrl, origin);
  assert.deepEqual(result, { canceled: false, directory: path.resolve(selected) });
  assert.equal(calls[0].parent, window);
  assert.deepEqual(calls[0].options.properties, ['openDirectory']);

  const before = calls.length;
  assert.deepEqual(await chooseBackupDirectory(dialog, undefined, window, isAppUrl, origin), { canceled: true });
  const otherWindow = { webContents: { mainFrame: frame }, isDestroyed: () => false };
  assert.deepEqual(await chooseBackupDirectory(dialog, { sender: otherWindow.webContents, senderFrame: frame }, window, isAppUrl, origin), { canceled: true });
  assert.deepEqual(await chooseBackupDirectory(dialog, { sender: contents, senderFrame: { url: `${origin}/embedded` } }, window, isAppUrl, origin), { canceled: true });
  assert.deepEqual(await chooseBackupDirectory(dialog, { sender: contents, senderFrame: { url: 'https://example.com/' } }, window, isAppUrl, origin), { canceled: true });
  assert.equal(calls.length, before, 'untrusted senders never open a native dialog');

  const cancelDialog = { async showOpenDialog() { return { canceled: true, filePaths: [] }; } };
  assert.deepEqual(await chooseBackupDirectory(cancelDialog, { sender: contents, senderFrame: frame }, window, isAppUrl, origin), { canceled: true });
});

test('desktop preload exposes reviewed channels and enables updates only in the packaged Windows app', async () => {
  const preload = await fs.readFile(path.join(root, 'desktop/preload.cjs'), 'utf8');
  const main = await fs.readFile(path.join(root, 'desktop/main.cjs'), 'utf8');
  const build = await fs.readFile(path.join(root, 'scripts/build-desktop.mjs'), 'utf8');
  const invoked = []; let exposed;
  let update;
  const context = { process: { argv: [] }, require(name) {
    assert.equal(name, 'electron');
    return {
      contextBridge: { exposeInMainWorld(name, api) {
        if (name === 'hexigridAppUpdate') update = api;
        else { assert.equal(name, 'hexigridDesktop'); exposed = api; }
      } },
      ipcRenderer: { invoke: (...args) => { invoked.push(args); return Promise.resolve({ canceled: true }); } }
    };
  } };
  vm.runInNewContext(preload, context);
  assert.equal(update, undefined);
  assert.deepEqual(Object.keys(exposed).sort(), ['browserAction', 'browserBounds', 'chooseBackupDirectory', 'chooseProjectDirectory', 'chooseVmImage', 'games', 'openGmailAuthorization', 'openGuestWorkspace']);
  assert.deepEqual(await exposed.chooseBackupDirectory(), { canceled: true });
  assert.deepEqual(await exposed.chooseProjectDirectory(), { canceled: true });
  assert.deepEqual(await exposed.chooseVmImage(), { canceled: true });
  const options = { id: 'qa-game' };
  await exposed.games('play', options);
  await exposed.browserBounds(null);
  await exposed.browserAction('browser.tabs', {});
  await exposed.openGuestWorkspace();
  await exposed.openGmailAuthorization('https://accounts.google.com/o/oauth2/v2/auth');
  assert.deepEqual(invoked, [['hexigrid:choose-backup-directory'], ['hexigrid:choose-project-directory'], ['hexigrid:choose-vm-image'],
    ['hexigrid:games', 'play', options], ['hexigrid:browser-bounds', null], ['hexigrid:browser-action', 'browser.tabs', {}], ['hexigrid:open-guest-workspace'],
    ['hexigrid:open-gmail-authorization', 'https://accounts.google.com/o/oauth2/v2/auth']]);
  vm.runInNewContext(preload, { ...context, process: { argv: ['--hexigrid-app-update'] } });
  await update('check');
  assert.deepEqual(invoked.at(-1), ['hexigrid:app-update', 'check']);
  assert.match(main, /preload: path\.join\(__dirname, 'preload\.cjs'\)/);
  assert.match(main, /ipcMain\.handle\('hexigrid:choose-backup-directory'/);
  assert.match(main, /ipcMain\.handle\('hexigrid:choose-project-directory'/);
  assert.match(main, /ipcMain\.handle\('hexigrid:games'/);
  assert.match(build, /const shellFiles = \[[^\]]*'main\.cjs', 'preload\.cjs'/);
  assert.match(build, /for \(const file of shellFiles\)/);
  assert.match(build, /'main\.cjs', 'preload\.cjs', 'engine\.cjs'/);
  assert.match(build, /const shellFiles = \[[^\]]*'entertainment-games\.cjs'/);
  assert.match(build, /const shellFiles = \[[^\]]*'embedded-browser\.cjs'/);
  assert.match(build, /const browserFiles = \['browser\.html', 'browser\.js', 'browser\.css', 'preload\.cjs'\]/);
  assert.match(build, /from: browserStage, to: 'hexos-browser', filter: browserFiles/);
  assert.match(build, /fs\.readFile\(path\.join\(unpackedDir, 'resources', 'hexos-browser', path\.basename\(file\)\)\)/);
});

test('Windows installer registers the toast activator on its packaged Start Menu shortcut', async () => {
  const build = await fs.readFile(path.join(root, 'scripts/build-desktop.mjs'), 'utf8');
  const installer = await fs.readFile(path.join(root, 'scripts/nsis/installer.nsh'), 'utf8');
  const helper = await fs.readFile(path.join(root, 'scripts/Set-HexiGridToastShortcut.ps1'), 'utf8');
  const sourceLauncher = await fs.readFile(path.join(root, 'scripts/Install-HexiGrid-Launcher.ps1'), 'utf8');
  const desktopMain = await fs.readFile(path.join(root, 'desktop/main.cjs'), 'utf8');
  assert.match(build, /notification\/Set-HexiGridToastShortcut\.ps1/);
  assert.match(build, /include: nsisInput/);
  assert.match(build, /await fs\.writeFile\(nsisInput,[\s\S]*?shellInputs\.get\(windowsInputs\[1\]\)/);
  assert.match(installer, /\$newStartMenuLink/);
  assert.match(installer, /-AppUserModelId "Hexxis\.Studios\.HexiGrid"/);
  assert.match(installer, /-ToastActivatorClsid "eb1fdd5b-8f70-4b5a-b230-998a2dc19303"/);
  assert.match(desktopMain, /app\.setToastActivatorCLSID\('eb1fdd5b-8f70-4b5a-b230-998a2dc19303'\)/);
  assert.ok(desktopMain.indexOf("app.setToastActivatorCLSID('eb1fdd5b-8f70-4b5a-b230-998a2dc19303')") < desktopMain.indexOf('await app.whenReady()'));
  assert.match(installer, /Set-HexiGridToastShortcut\.ps1/);
  assert.match(installer, /DetailPrint "Windows call alerts could not be registered; calls remain available in HexiGrid\."/);
  const toastStart = installer.indexOf('${if} ${FileExists} "$newStartMenuLink"');
  const updateStart = installer.indexOf('${if} ${isUpdated}', toastStart);
  assert.ok(toastStart >= 0 && updateStart > toastStart);
  const toastSetup = installer.slice(toastStart, updateStart);
  assert.doesNotMatch(toastSetup, /\bAbort\b|\bQuit\b/);
  assert.match(helper, /\[switch\]\$VerifyOnly/);
  assert.match(helper, /\[HexiGridToastShortcut\]::VerifyOnly/);
  assert.match(sourceLauncher, /& \$powerShell -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File \$toastShortcutSetup/);
  assert.match(sourceLauncher, /\$LASTEXITCODE -ne 0/);
});

test('Linux sign-in preference is a per-user removable autostart entry', async t => {
  const appData = await fs.mkdtemp(path.join(os.tmpdir(), 'hexigrid-autostart-test-'));
  t.after(() => fs.rm(appData, { recursive: true, force: true }));
  const executable = path.join(appData, 'Hexi Grid % Alpha.AppImage');
  assert.equal(await linuxAutostartEnabled(appData), false);
  await setLinuxAutostart({ appData, executable, enabled: true });
  const entry = await fs.readFile(path.join(appData, 'autostart/hexigrid.desktop'), 'utf8');
  assert.match(entry, /Exec=".*Hexi Grid %% Alpha\.AppImage" --background/);
  assert.equal(await linuxAutostartEnabled(appData), true);
  await setLinuxAutostart({ appData, executable, enabled: false });
  assert.equal(await linuxAutostartEnabled(appData), false);
});

test('desktop engine keeps the same local port across restart and stops only its own child', { timeout: 35000 }, async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hexigrid-desktop-test-'));
  const start = () => startEngine({ root, node: process.execPath, dataDir, port: 0, rememberPort: true, reuse: false });
  let engine;
  t.after(async () => { await engine?.stop(); await fs.rm(dataDir, { recursive: true, force: true }); });
  engine = await start();
  const port = Number(new URL(engine.origin).port);
  assert.equal(engine.attached, false);
  const engineIdentity = await identity(port);
  t.diagnostic(`isolated desktop engine port ${port}; PID ${engineIdentity.pid}`);
  assert.equal(engineIdentity.product, 'hexigrid');
  const auth = await (await fetch(`${engine.origin}/api/auth/status`)).json();
  assert.equal(typeof auth, 'object');
  assert.ok((await fs.stat(path.join(dataDir, 'control-room.json'))).isFile());
  const setup = await fetch(engine.origin + '/api/auth/setup', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'public-disposable-QA-fixture-only' }) });
  assert.equal(setup.status, 200);
  const cookie = setup.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  const stream = await fetch(engine.origin + '/api/rooms/events', { headers: { cookie }, signal: t.signal });
  assert.equal(stream.status, 200);
  const idle = createConnection({ host: '127.0.0.1', port });
  const late = createConnection({ host: '127.0.0.1', port });
  try {
    const connected = socket => new Promise((resolve, reject) => socket.once('connect', resolve).once('error', reject));
    await Promise.all([connected(idle), connected(late)]);
    let response = '';
    late.setEncoding('utf8');
    late.on('data', data => { response += data; });
    const closed = new Promise((resolve, reject) => late.once('end', resolve).once('error', reject));
    // A Chromium request can finish arriving after quit on a busy socket.
    late.write('GET /api/auth/status HTTP/1.1\r\nHost: 127.0.0.1:' + port + '\r\n');
    await fetch(engine.origin + '/api/auth/status', { signal:t.signal }).then(result => result.json());
    const stopped = engine.stop();
    await stream.text();
    late.write('Connection: keep-alive\r\n\r\n');
    await Promise.all([stopped, closed]);
    assert.match(response, /^HTTP\/1\.1 503 /);
    assert.match(response, /connection: close/i);
    for (const file of ['.instance.lock', '.runtime.json']) {
      await assert.rejects(fs.stat(path.join(dataDir, file)), { code: 'ENOENT' }, file);
    }
  } finally { idle.destroy(); late.destroy(); }
  assert.equal(await identity(port), null);
  const started = Date.now();
  await engine.stop();
  assert.ok(Date.now() - started < 1000, 'stopping an already exited engine returns promptly');
  engine = await start();
  assert.equal(Number(new URL(engine.origin).port), port);
  const restarted = await identity(port);
  t.diagnostic(`restarted desktop engine port ${port}; PID ${restarted.pid}`);
  assert.notEqual(restarted.instanceId, engineIdentity.instanceId);
});

test('desktop engine repairs an interrupted port write and reopens the same workspace', { timeout: 35000 }, async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hexigrid-port-test-'));
  const file = path.join(dataDir, 'desktop-engine-port');
  const start = () => startEngine({ root, node: process.execPath, dataDir, port: 0, rememberPort: true, reuse: false });
  let engine;
  t.after(async () => { await engine?.stop(); await fs.rm(dataDir, { recursive: true, force: true }); });
  await fs.writeFile(file, '');
  engine = await start();
  const port = Number(new URL(engine.origin).port);
  assert.equal(await fs.readFile(file, 'utf8'), String(port));
  const first = await identity(port);
  t.diagnostic(`isolated ${dataDir}, port ${port}, PID ${first.pid}`);
  await engine.stop();
  engine = await start();
  assert.equal(Number(new URL(engine.origin).port), port);
  const second = await identity(port);
  t.diagnostic(`reopened PID ${second.pid}`);
  assert.notEqual(second.instanceId, first.instanceId);
});

test('desktop engine chooses another local port when the requested port belongs to another app', { timeout: 35000 }, async t => {
  const existing = await identity(4318);
  const unrelated = createServer((_, response) => response.end('unrelated app'));
  await new Promise(resolve => unrelated.listen(0, '127.0.0.1', resolve));
  const occupiedPort = unrelated.address().port;
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hexigrid-desktop-port-test-'));
  let engine;
  t.after(async () => {
    await engine?.stop();
    await new Promise(resolve => unrelated.close(resolve));
    await removeEngineFixture(dataDir, 'hexigrid-desktop-port-test-');
  });

  engine = await startEngine({ root, node: process.execPath, dataDir, port: occupiedPort, reuse: false });
  const enginePort = Number(new URL(engine.origin).port);
  assert.notEqual(enginePort, occupiedPort);
  assert.notEqual(enginePort, 4318);
  const started = await identity(enginePort);
  t.diagnostic(`Fixture PID ${started?.pid}, engine port ${enginePort}, occupied port ${occupiedPort}, data ${dataDir}`);
  assert.equal(started?.product, 'hexigrid');
  await engine.stop();
  assert.equal(await identity(enginePort), null);
  assert.equal(await (await fetch(`http://127.0.0.1:${occupiedPort}`)).text(), 'unrelated app');
  if (existing) assert.equal((await identity(4318))?.instanceId, existing.instanceId);
});

async function removeEngineFixture(dataDir, prefix) {
  const target = await fs.realpath(dataDir);
  assert.equal(path.dirname(target), await fs.realpath(os.tmpdir()));
  assert.ok(path.basename(target).startsWith(prefix));
  await fs.rm(target, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 });
}

test('Windows owner can move an enabled backup schedule without re-entering its vault passphrase', { skip: process.platform !== 'win32', timeout: 55000 }, async t => {
  const existing = await identity(4318);
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hexigrid-backup-folder-api-'));
  let engine;
  t.after(async () => { await engine?.stop(); await removeEngineFixture(dataDir, 'hexigrid-backup-folder-api-'); });
  const cookies = new Map();
  const request = async (route, method, body) => {
    const csrf = cookies.get('hexigrid_csrf');
    const response = await fetch(engine.origin + route, {
      method, headers: { 'content-type': 'application/json',
        cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; '),
        ...(csrf ? { 'x-hexigrid-csrf': decodeURIComponent(csrf) } : {}) },
      body: JSON.stringify(body)
    });
    for (const setCookie of response.headers.getSetCookie()) {
      const pair = setCookie.split(';', 1)[0];
      const sep = pair.indexOf('=');
      if (sep > 0) cookies.set(pair.slice(0, sep), pair.slice(sep + 1));
    }
    return { status: response.status, body: await response.json() };
  };
  const start = async () => {
    engine = await startEngine({ root, node: process.execPath, dataDir, port: 0, reuse: false });
    const port = Number(new URL(engine.origin).port);
    const started = await identity(port);
    assert.equal(started?.product, 'hexigrid');
    assert.notEqual(port, 4318);
    t.diagnostic(`Backup fixture PID ${started.pid}, port ${port}, data ${dataDir}`);
    return port;
  };
  const firstPort = await start();
  const password = 'public-disposable-QA-fixture-only';
  assert.equal((await request('/api/auth/setup', 'POST', { password })).status, 200);
  const patch = body => request('/api/backup/schedule', 'PATCH', body);
  const backupPassphrase = 'synthetic isolated backup passphrase';
  const firstDirectory = path.join(dataDir, 'first-backups');
  const initial = await patch({ enabled: true, directory: firstDirectory, passphrase: backupPassphrase, intervalHours: 168, confirmed: true });
  assert.equal(initial.status, 200, initial.body.error);
  assert.equal(initial.body.schedule.directory, path.resolve(firstDirectory));
  const nextRunAt = initial.body.schedule.nextRunAt;
  const protectedPath = path.join(dataDir, 'vault', 'whole-app-backup-passphrase.protected');
  const protectedPassphrase = await fs.readFile(protectedPath);
  assert.ok(protectedPassphrase.length > 0 && !protectedPassphrase.includes(backupPassphrase));
  await engine.stop();
  assert.equal(await identity(firstPort), null);
  cookies.clear();
  await start();
  assert.equal((await request('/api/auth/login', 'POST', { password })).status, 200);

  const chosenDirectory = path.join(dataDir, 'owner-chosen-backups');
  const changed = await patch({ enabled: true, directory: chosenDirectory, confirmed: true });
  assert.equal(changed.status, 200, changed.body.error);
  assert.equal(changed.body.schedule.directory, path.resolve(chosenDirectory));
  assert.equal(changed.body.schedule.intervalHours, 168);
  assert.equal(changed.body.schedule.nextRunAt, nextRunAt);

  const rejected = await patch({ enabled: true, directory: 'relative-folder', confirmed: true });
  assert.equal(rejected.status, 400);
  const retry = await patch({ enabled: true, directory: chosenDirectory, confirmed: true });
  assert.equal(retry.status, 200, retry.body.error);
  assert.equal(retry.body.schedule.directory, path.resolve(chosenDirectory));
  assert.equal(retry.body.schedule.nextRunAt, nextRunAt);
  assert.deepEqual(await fs.readFile(protectedPath), protectedPassphrase);
  const configured = await request('/api/settings', 'PATCH', { workMode: 'build', approvalPolicy: 'full' });
  assert.equal(configured.status, 200);
  const snapshot = await request('/api/backup/snapshot', 'POST', { approved: true });
  assert.equal(snapshot.status, 200, snapshot.body.error);
  assert.ok(snapshot.body.schedule.lastRunAt);
  const snapshots = await fs.readdir(chosenDirectory);
  assert.equal(snapshots.length, 1);
  const envelope = JSON.parse(await fs.readFile(path.join(chosenDirectory, snapshots[0]), 'utf8'));
  const backup = decryptBackup(envelope, backupPassphrase);
  verifyWholeAppManifest(backup);
  assert.equal(backup.settings.backupSchedule.directory, chosenDirectory);
  await assert.rejects(fs.stat(firstDirectory), { code: 'ENOENT' });
  const disabled = await patch({ enabled: false, confirmed: true });
  assert.equal(disabled.status, 200);
  assert.equal(disabled.body.schedule.enabled, false);
  await assert.rejects(fs.stat(protectedPath), { code: 'ENOENT' });
  if (existing) assert.equal((await identity(4318))?.instanceId, existing.instanceId);
});

test('browser-call preparation uses packaged helper and keeps config in the selected user-data folder', async t => {
  const fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'hexigrid-desktop-host-'));
  t.after(() => fs.rm(fixture, { recursive: true, force: true }));
  for (const dir of ['scripts', 'integrations/call-browser/extension', 'integrations/call-browser/native-host']) await fs.mkdir(path.join(fixture, dir), { recursive: true });
  for (const file of ['scripts/prepare-call-browser.mjs', 'integrations/call-browser/extension/manifest.json']) await fs.copyFile(path.join(root, file), path.join(fixture, file));
  const binary = Buffer.from('Synthetic helper; never executed.');
  const hostFile = process.platform === 'win32' ? 'HexiGridCallChatHost.exe' : 'HexiGridCallChatHost';
  await fs.writeFile(path.join(fixture, 'integrations/call-browser/native-host', hostFile), binary);
  const dataDir = path.join(fixture, 'private-workspace');
  const environment = { ...process.env, HEXIGRID_DATA_DIR: dataDir, HEXIGRID_PORT: '55555' };
  execFileSync(process.execPath, [path.join(fixture, 'scripts/prepare-call-browser.mjs')], { env: environment, windowsHide: true, stdio: 'pipe' });
  const config = JSON.parse(await fs.readFile(path.join(dataDir, 'call-browser/host-config.json'), 'utf8'));
  assert.equal(config.dataDir, dataDir);
  assert.equal(config.port, 55555);
  assert.equal(config.node, process.execPath);
  assert.deepEqual(await fs.readFile(path.join(dataDir, 'call-browser', hostFile)), binary);
  await fs.writeFile(path.join(dataDir, '.runtime.json'), JSON.stringify({ product: 'hexigrid', port: 55556 }));
  const runtimeEnvironment = { ...process.env, HEXIGRID_DATA_DIR: dataDir };
  delete runtimeEnvironment.HEXIGRID_PORT;
  execFileSync(process.execPath, [path.join(fixture, 'scripts/prepare-call-browser.mjs')], { env: runtimeEnvironment, windowsHide: true, stdio: 'pipe' });
  const runtimeConfig = JSON.parse(await fs.readFile(path.join(dataDir, 'call-browser/host-config.json'), 'utf8'));
  assert.equal(runtimeConfig.port, 55556, 'the desktop host follows its workspace runtime when no port override is supplied');
  if (process.platform === 'linux') {
    const fakeBin = path.join(fixture, 'fake-bin');
    const home = path.join(fixture, 'home');
    await fs.mkdir(fakeBin);
    await fs.writeFile(path.join(fakeBin, 'google-chrome'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    execFileSync(process.execPath, [path.join(fixture, 'scripts/prepare-call-browser.mjs'), '--register'], {
      env: { ...environment, HOME: home, PATH: `${fakeBin}${path.delimiter}${process.env.PATH}` }, windowsHide: true, stdio: 'pipe' });
    const registration = path.join(home, '.config/google-chrome/NativeMessagingHosts/com.hexigrid.call_chat.json');
    const registeredHost = JSON.parse(await fs.readFile(registration, 'utf8'));
    assert.equal(registeredHost.name, 'com.hexigrid.call_chat');
    assert.equal(registeredHost.path, path.join(dataDir, 'call-browser', hostFile));
  }
  await assert.rejects(fs.stat(path.join(fixture, 'data')));
});
