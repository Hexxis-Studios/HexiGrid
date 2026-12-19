import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, Module } from 'node:module';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('..', import.meta.url));
const mainSource = await fs.readFile(path.join(root, 'desktop/main.cjs'), 'utf8');

function makeDesktopHarness({ pickerResult = { canceled: false, filePaths: ['C:/HexiGrid Backups'] }, pickerError,
  showMessageBox = async () => ({ response: 1 }), getSources = async () => [], initialGrants = {},
  ownerStatus = { authenticated: false }, platform = 'win32', trayError } = {}) {
  const calls = { engineStops: 0, quits: 0, picker: 0, tray: null, window: null, ipc: new Map(), savedGrants: [] };
  let finishStop;
  const stopGate = new Promise(resolve => { finishStop = resolve; });
  const engine = {
    origin: 'http://127.0.0.1:4318',
    attached: false,
    stop() { calls.engineStops += 1; return stopGate; }
  };

  const app = new EventEmitter();
  Object.assign(app, {
    isPackaged: false,
    requestSingleInstanceLock: () => true,
    whenReady: async () => {},
    setName() {},
    setAppUserModelId() {},
    setToastActivatorCLSID(id) { calls.toastActivator = id; },
    setToastActivatorCLSID() {},
    setPath() {},
    getPath(name) { return name === 'appData' ? 'C:/Profiles/QA/AppData/Roaming' : 'C:/Profiles/QA/AppData/Local/HexiGrid'; },
    getLoginItemSettings: () => ({ openAtLogin: false }),
    setLoginItemSettings: async () => {},
    quit() {
      calls.quits += 1;
      const event = { prevented: false, preventDefault() { this.prevented = true; } };
      app.emit('before-quit', event);
      return event;
    }
  });

  class FakeWindow extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.minimized = false;
      this.destroyed = false;
      this.actions = [];
      this.webContents = new EventEmitter();
      this.webContents.mainFrame = { url: '' };
      this.webContents.getURL = () => this.webContents.mainFrame.url;
      this.webContents.setWindowOpenHandler = handler => { this.webContents.openHandler = handler; };
      calls.window = this;
    }
    setMenuBarVisibility(value) { this.actions.push(['menu-bar', value]); }
    setMenu(menu) { this.menu = menu; }
    isMinimized() { return this.minimized; }
    restore() { this.minimized = false; this.actions.push(['restore']); }
    show() { this.actions.push(['show']); }
    hide() { this.actions.push(['hide']); }
    focus() { this.actions.push(['focus']); }
    isDestroyed() { return this.destroyed; }
    async loadURL(url) { this.webContents.mainFrame.url = url; this.actions.push(['load', url]); }
  }

  class FakeTray extends EventEmitter {
    constructor(icon) { super(); if (trayError) throw trayError; this.icon = icon; calls.tray = this; }
    setToolTip(value) { this.tooltip = value; }
    setContextMenu(menu) { this.menu = menu; }
  }

  const mediaSession = {
    async fetch() { return Response.json(ownerStatus); },
    setPermissionCheckHandler(handler) { this.permissionCheck = handler; },
    setPermissionRequestHandler(handler) { this.permissionRequest = handler; },
    setDisplayMediaRequestHandler(handler, options) { this.displayMediaRequest = handler; this.displayMediaOptions = options; }
  };
  const electron = {
    app,
    BrowserWindow: FakeWindow,
    Menu: { buildFromTemplate: template => template },
    Tray: FakeTray,
    dialog: {
      async showOpenDialog() {
        calls.picker += 1;
        if (pickerError) throw pickerError;
        return typeof pickerResult === 'function' ? pickerResult() : pickerResult;
      },
      showMessageBox,
      showErrorBox() {}
    },
    ipcMain: { handle(channel, handler) { calls.ipc.set(channel, handler); } },
    session: { fromPartition: () => mediaSession },
    shell: { openExternal() {} },
    desktopCapturer: { getSources }
  };
  const dependencies = {
    electron,
    'node:fs/promises': {
      async readFile() { return JSON.stringify(initialGrants); },
      async writeFile(_file, value) { calls.savedGrants.push(JSON.parse(value)); }
    },
    './engine.cjs': { startEngine: async () => engine },
    './policy.cjs': require('../desktop/policy.cjs'),
    './autostart.cjs': require('../desktop/autostart.cjs'),
    './host.cjs': require('../desktop/host.cjs'),
    './app-update.cjs': require('../desktop/app-update.cjs'),
    './embedded-browser.cjs': { installEmbeddedBrowser() {} },
    './guest-workspace.cjs': require('../desktop/guest-workspace.cjs'),
    './entertainment-games.cjs': require('../desktop/entertainment-games.cjs')
  };
  const mockedRequire = id => Object.hasOwn(dependencies, id) ? dependencies[id] : require(id);
  const filename = path.join(root, 'desktop/main.cjs');
  const module = new Module(filename);
  module.filename = filename;
  module.paths = Module._nodeModulePaths(path.dirname(filename));
  module.require = mockedRequire;
  const simulatedProcess = {
    platform, argv: [], execPath: process.execPath, env: {}
  };
  module._compile(`const process = ${JSON.stringify(simulatedProcess)};\n${mainSource}`, filename);

  return { calls, app, engine, finishStop, mediaSession, desktop: module.exports };
}

test('desktop Games checks the main frame and owner session before opening a file picker', async () => {
  const { calls, desktop } = makeDesktopHarness({ ownerStatus: { authenticated: true, paired: true } });
  await desktop.startDesktop({ root, node: process.execPath, port: 4318 });
  const games = calls.ipc.get('hexigrid:games');
  const contents = calls.window.webContents;
  const item = { system: 'gba', type: 'retroarch' };
  const wrongFrame = await games({ sender: contents, senderFrame: { url: contents.mainFrame.url } }, 'save-engine', item);
  assert.match(wrongFrame.error, /local HexiGrid window/);
  const paired = await games({ sender: contents, senderFrame: contents.mainFrame }, 'save-engine', item);
  assert.match(paired.error, /workspace owner/);
  assert.equal(calls.picker, 0);
});

test('Linux offers Quit without a tray and keeps running when the window is hidden', async () => {
  const { desktop, calls, finishStop } = makeDesktopHarness({ platform: 'linux' });
  const { window } = await desktop.startDesktop({ root, node: process.execPath });
  assert.ok(window.actions.some(([name, visible]) => name === 'menu-bar' && visible));
  window.emit('close', { preventDefault() {} });
  assert.equal(calls.engineStops, 0);
  const quit = window.menu[0].submenu.find(item => item.label === 'Quit HexiGrid');
  assert.equal(quit.accelerator, 'Ctrl+Q');
  quit.click();
  assert.equal(calls.engineStops, 1);
  finishStop();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.quits, 2);
});

test('a Linux tray startup failure still stops the owned engine on quit', async () => {
  const { app, desktop, calls, finishStop } = makeDesktopHarness({ platform: 'linux', trayError: new Error('tray failure') });
  await assert.rejects(desktop.startDesktop({ root, node: process.execPath }), /tray failure/);
  assert.equal(app.quit().prevented, true);
  assert.equal(calls.engineStops, 1);
  finishStop();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.quits, 2);
});

test('desktop quit completes when stopping its engine fails', async () => {
  const { calls, app, engine, desktop } = makeDesktopHarness();
  engine.stop = () => Promise.reject(new Error('synthetic shutdown failure'));
  await desktop.startDesktop({ root, node: process.execPath, port: 4318 });
  const first = app.quit();
  assert.equal(first.prevented, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.quits, 2);
});

test('desktop can open directly to the embedded browser', async () => {
  const { desktop, engine } = makeDesktopHarness();
  const { window } = await desktop.startDesktop({ root, node: process.execPath, openBrowser: true, attachOnly: true });
  assert.equal(window.webContents.mainFrame.url, `${engine.origin}/#browser`);
});

test('desktop startup wires tray restore, close-to-tray, owned-engine quit, and trusted backup picker IPC', async () => {
  const harness = makeDesktopHarness();
  const { calls, app, engine, finishStop, desktop } = harness;
  const started = await desktop.startDesktop({ root, node: process.execPath, port: 4318 });
  assert.equal(started.engine, engine);
  assert.equal(calls.window.options.show, false);
  assert.deepEqual(calls.window.actions.slice(-3), [['load', `${engine.origin}/`], ['show'], ['focus']]);
  assert.equal(calls.window.webContents.mainFrame.url, `${engine.origin}/`);
  assert.ok(calls.tray, 'startDesktop constructs the native tray');
  assert.equal(calls.tray.tooltip, 'HexiGrid · Local workspace');

  assert.equal(calls.window.options.webPreferences.backgroundThrottling, true);
  calls.window.actions.length = 0;
  calls.window.minimized = true;
  calls.tray.emit('click');
  assert.deepEqual(calls.window.actions, [['show'], ['restore'], ['focus']]);
  calls.window.actions.length = 0;
  calls.tray.emit('double-click');
  assert.deepEqual(calls.window.actions, [['show'], ['focus']]);

  const closeEvent = { prevented: false, preventDefault() { this.prevented = true; } };
  calls.window.emit('close', closeEvent);
  assert.equal(closeEvent.prevented, true);
  assert.deepEqual(calls.window.actions.at(-1), ['hide']);
  assert.equal(calls.engineStops, 0, 'closing the window keeps the engine running in the tray');

  const chooseDirectory = calls.ipc.get('hexigrid:choose-backup-directory');
  assert.equal(typeof chooseDirectory, 'function', 'the native folder picker is registered through IPC');
  const frame = calls.window.webContents.mainFrame;
  const trustedEvent = { sender: calls.window.webContents, senderFrame: frame };
  const selected = await chooseDirectory(trustedEvent);
  assert.equal(selected.canceled, false);
  assert.equal(selected.directory, path.resolve('C:/HexiGrid Backups'));
  assert.equal(calls.picker, 1);

  const canceled = makeDesktopHarness({ pickerResult: { canceled: true, filePaths: [] } });
  const canceledStart = await canceled.desktop.startDesktop({ root, node: process.execPath, port: 4319 });
  const canceledChooser = canceled.calls.ipc.get('hexigrid:choose-backup-directory');
  const canceledEvent = { sender: canceled.calls.window.webContents, senderFrame: canceled.calls.window.webContents.mainFrame };
  assert.equal((await canceledChooser(canceledEvent)).canceled, true);
  assert.equal(canceled.calls.picker, 1);
  canceled.finishStop();
  await canceledStart.engine.stop();

  const pickerFailure = new Error('synthetic native picker failure');
  const failed = makeDesktopHarness({ pickerError: pickerFailure });
  const failedStart = await failed.desktop.startDesktop({ root, node: process.execPath, port: 4320 });
  const failedChooser = failed.calls.ipc.get('hexigrid:choose-backup-directory');
  const failedEvent = { sender: failed.calls.window.webContents, senderFrame: failed.calls.window.webContents.mainFrame };
  await assert.rejects(failedChooser(failedEvent), /synthetic native picker failure/);
  assert.equal(failed.calls.picker, 1);
  failed.finishStop();
  await failedStart.engine.stop();

  const unauthorizedDialogCalls = calls.picker;
  const untrustedEvent = { sender: {}, senderFrame: frame };
  assert.equal((await chooseDirectory(untrustedEvent)).canceled, true);
  assert.equal(calls.picker, unauthorizedDialogCalls, 'untrusted IPC cannot open the native folder picker');

  const quitItem = calls.tray.menu.find(item => item.label === 'Quit HexiGrid');
  quitItem.click();
  assert.equal(calls.engineStops, 1, 'Quit stops the engine instance returned to this desktop shell');
  assert.equal(calls.quits, 1, 'the first quit waits for the owned engine to stop');
  finishStop();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.engineStops, 1, 'the recursive final quit does not stop the engine twice');
  assert.equal(calls.quits, 2, 'the app resumes quitting after engine shutdown');
});

test('backup picker cancels when the document is replaced before the selection returns', async () => {
  const harness = makeDesktopHarness({ pickerResult() {
    const contents = harness.calls.window.webContents;
    contents.mainFrame = { url: contents.getURL() };
    return { canceled: false, filePaths: ['C:/HexiGrid Backups'] };
  } });
  const { window } = await harness.desktop.startDesktop({ root, node: process.execPath });
  const choose = harness.calls.ipc.get('hexigrid:choose-backup-directory');
  assert.deepEqual(await choose({ sender: window.webContents, senderFrame: window.webContents.mainFrame }), { canceled: true });
  assert.equal(harness.calls.picker, 1);
});

test('device permission grants stay with trusted main-frame requests and prompt failures deny', async () => {
  let mode = 'failure';
  const harness = makeDesktopHarness({ initialGrants: { camera: true }, async showMessageBox() {
    if (mode === 'failure') throw Error('synthetic device prompt failure');
    if (mode === 'replace') {
      const contents = harness.calls.window.webContents;
      contents.mainFrame = { url: contents.getURL() };
    }
    return { response: 0 };
  } });
  const { window, engine, session } = await harness.desktop.startDesktop({ root, node: process.execPath });
  const contents = window.webContents;
  const check = (isMainFrame) => session.permissionCheck(contents, 'media', engine.origin, { isMainFrame, mediaType: 'video' });
  assert.equal(check(true), true);
  assert.equal(check(false), false);
  const request = async (isMainFrame, mediaType) => {
    const results = [];
    await session.permissionRequest(contents, 'media', result => results.push(result),
      { isMainFrame, mediaTypes: [mediaType], requestingUrl: contents.getURL() });
    assert.equal(results.length, 1);
    return results[0];
  };
  assert.equal(await request(false, 'video'), false);
  assert.equal(await request(true, 'audio'), false);
  mode = 'replace';
  assert.equal(await request(true, 'audio'), false);
  assert.deepEqual(harness.calls.savedGrants, []);
  mode = 'allow';
  assert.equal(await request(true, 'audio'), true);
  assert.deepEqual(harness.calls.savedGrants, [{ camera: true, microphone: true }]);
});

test('screen sharing requires the original document and an explicit valid picker selection', async () => {
  let mode = 'cancel';
  let picks = 0;
  const source = { name: 'QA screen', id: 'screen:1' };
  const harness = makeDesktopHarness({
    async getSources() {
      if (mode === 'enumeration-failure') throw Error('synthetic display enumeration failure');
      if (mode === 'replace-before-picker') replaceFrame();
      return [source];
    },
    async showMessageBox(_owner, options) {
      picks += 1;
      assert.equal(options.defaultId, options.cancelId);
      if (mode === 'replace-during-picker') replaceFrame();
      return { response: mode === 'cancel' ? 1 : mode === 'invalid' ? -1 : 0 };
    }
  });
  function replaceFrame() {
    const contents = harness.calls.window.webContents;
    contents.mainFrame = { url: contents.getURL() };
  }
  const { window, engine, session } = await harness.desktop.startDesktop({ root, node: process.execPath });
  const request = async (overrides = {}) => {
    const results = [];
    await session.displayMediaRequest({ frame: window.webContents.mainFrame, securityOrigin: engine.origin,
      videoRequested: true, userGesture: true, ...overrides }, result => results.push(result));
    assert.equal(results.length, 1);
    return results[0];
  };
  assert.equal(await request({ frame: null }), null);
  assert.equal(await request({ userGesture: false }), null);
  assert.equal(await request({ securityOrigin: 'https://example.invalid' }), null);
  mode = 'enumeration-failure';
  assert.equal(await request(), null);
  mode = 'replace-before-picker';
  assert.equal(await request(), null);
  assert.equal(picks, 0);
  for (const rejection of ['cancel', 'invalid', 'replace-during-picker']) {
    mode = rejection;
    assert.equal(await request(), null);
  }
  mode = 'allow';
  assert.deepEqual(await request(), { video: source });
});
