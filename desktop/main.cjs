const { app, BrowserWindow, Menu, Tray, dialog, ipcMain, session, shell, desktopCapturer, powerSaveBlocker } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { startEngine } = require('./engine.cjs');
const { isAppUrl, externalUrl, gmailAuthorizationUrl, mediaKeys } = require('./policy.cjs');
const { linuxAutostartEnabled, setLinuxAutostart } = require('./autostart.cjs');
const { createDesktopHost } = require('./host.cjs');
const { createGameLibrary } = require('./entertainment-games.cjs');
const { installEmbeddedBrowser } = require('./embedded-browser.cjs');
const { createGuestWorkspace } = require('./guest-workspace.cjs');
const { createAppUpdate, launchWindowsUpdate } = require('./app-update.cjs');

function resolveUserDataPath(explicit, environment = process.env) {
  const requested = explicit || environment.HEXIGRID_ELECTRON_USER_DATA_DIR;
  return requested ? path.resolve(requested) : null;
}

function resolveEngineReuse(options = {}, packaged = app.isPackaged) {
  return options.reuse === true || (options.reuse !== false && !packaged);
}

function applyLoginItemSetting(item, update, showError) {
  const requested = item.checked;
  const fail = () => { item.checked = !requested; showError(); };
  try { return Promise.resolve(update()).catch(fail); }
  catch { fail(); return Promise.resolve(); }
}

function windowsStartupEnabled(app, executable) {
  const { openAtLogin, executableWillLaunchAtLogin } = app.getLoginItemSettings({ path: executable, args: ['--background'] });
  return openAtLogin === true && executableWillLaunchAtLogin !== false;
}

function updateWindowsStartup(app, executable, enabled) {
  app.setLoginItemSettings({ openAtLogin: enabled, path: executable, args: ['--background'] });
  if (windowsStartupEnabled(app, executable) !== enabled) throw new Error('Windows did not apply the sign-in setting.');
}

function buildTrayMenu({ Menu, name, platform, show, agentWorkspace, loginEnabled, hostEnabled, updateLogin, showError, openHelp, quit }) {
  return Menu.buildFromTemplate([
    { label: `Open ${name}`, click: show },
    { label: 'Agent workspace', click: () => Promise.resolve(agentWorkspace()).catch(() => {}) },
    { type: 'separator' },
    ...(hostEnabled ? [{ label: 'Desktop host on', enabled: false }] : []),
    { label: platform === 'win32' ? 'Start with Windows' : 'Start at login', type: 'checkbox', checked: loginEnabled, enabled: !hostEnabled,
      click: item => applyLoginItemSetting(item, () => updateLogin(item.checked), showError) },
    { label: 'Help', click: openHelp },
    { type: 'separator' },
    { label: `Quit ${name}`, click: quit }
  ]);
}

async function chooseBackupDirectory(dialog, event, window, isAppUrl, origin) {
  return chooseLocalPath(dialog, event, window, isAppUrl, origin, {
    title: 'Choose encrypted backup folder', properties: ['openDirectory']
  }, 'directory');
}

async function chooseLocalPath(dialog, event, window, isAppUrl, origin, options, resultKey) {
  const frame = event?.senderFrame;
  if (!event || !window || window.isDestroyed() || event.sender !== window.webContents
    || !frame || frame !== window.webContents.mainFrame || !isAppUrl(frame.url, origin)) return { canceled: true };
  const result = await dialog.showOpenDialog(window, options);
  const directory = result?.filePaths?.[0];
  return result?.canceled || typeof directory !== 'string' || !directory
    || window.isDestroyed() || event.senderFrame !== frame || window.webContents.mainFrame !== frame
    || !isAppUrl(frame.url, origin)
    ? { canceled: true }
    : { canceled: false, [resultKey]: path.resolve(directory) };
}

async function startDesktop(options = {}) {
  const root = options.root || (app.isPackaged ? path.join(process.resourcesPath, 'engine') : path.resolve(__dirname, '..'));
  const { BRAND } = await import(pathToFileURL(path.join(root, 'lib/brand.mjs')).href);
  app.setName(BRAND.name);
  if (process.platform === 'win32') {
    app.setAppUserModelId('Hexxis.Studios.HexiGrid');
    app.setToastActivatorCLSID('eb1fdd5b-8f70-4b5a-b230-998a2dc19303');
  }
  const userDataPath = resolveUserDataPath(options.userData);
  const canUpdate = app.isPackaged && process.platform === 'win32' && process.arch === 'x64';
  if (userDataPath) app.setPath('userData', userDataPath);
  if (!app.requestSingleInstanceLock()) { app.quit(); return null; }
  await app.whenReady();
  let quitting = false; let stopped = false; let window; let tray; let host;
  const windows = new Set();
  const engine = await startEngine({ root,
    browserElectron: app.isPackaged ? process.execPath : undefined,
    googleDesktopClientId: app.isPackaged ? require('./package.json').hexigridAgentDriveClientId : undefined,
    googleNativeClientValue: app.isPackaged ? require('./package.json').hexigridGoogleNativeClientValue : undefined,
    node: options.node || (app.isPackaged
      ? path.join(process.resourcesPath, 'runtime', ...(process.platform === 'win32' ? ['node.exe'] : ['bin', 'node']))
      : require('node:child_process').execFileSync(process.platform === 'win32' ? 'where.exe' : 'which', [process.platform === 'win32' ? 'node.exe' : 'node'], { encoding: 'utf8', windowsHide: true }).trim().split(/\r?\n/)[0]),
    dataDir: path.join(app.getPath('userData'), 'workspace'),
    port: options.port ?? (app.isPackaged && !options.attachOnly ? 4320 : 4318),
    rememberPort: app.isPackaged && !options.attachOnly && options.port === undefined,
    reuse: resolveEngineReuse(options), attachOnly: options.attachOnly === true,
    onFailure: message => { if (!quitting) dialog.showErrorBox(BRAND.name, message); }
  });
  // Startup errors in the window or tray also quit through this handler.
  app.on('before-quit', event => {
    if (stopped) return;
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    let stopResult;
    try { stopResult = engine.stop(); } catch (error) { stopResult = Promise.reject(error); }
    Promise.all([
      Promise.resolve(stopResult).catch(() => console.error('HexiGrid engine shutdown failed.')),
      host?.close().catch(() => console.error('Desktop host shutdown failed.'))
    ]).finally(() => { stopped = true; app.quit(); });
  });
  const partition = `persist:hexigrid`;
  const ses = session.fromPartition(partition);
  const permissionFile = path.join(app.getPath('userData'), 'device-permissions.json');
  let grants = {};
  try { grants = JSON.parse(await fs.readFile(permissionFile, 'utf8')) ?? {}; } catch { /* first launch */ }
  const currentWindow = contents => [...windows].find(item => !item.isDestroyed() && item.webContents === contents);
  const trusted = (contents, url, details) => details?.isMainFrame === true
    && Boolean(currentWindow(contents)) && isAppUrl(url, engine.origin) && isAppUrl(contents.getURL(), engine.origin);
  ses.setPermissionCheckHandler((contents, permission, origin, details) => {
    if (!trusted(contents, origin, details)) return false;
    if (permission === 'clipboard-sanitized-write') return true;
    const keys = mediaKeys(permission, details);
    return keys.length > 0 && keys.every(key => grants[key] === true);
  });
  ses.setPermissionRequestHandler(async (contents, permission, callback, details) => {
    const url = details?.requestingUrl;
    if (!trusted(contents, url, details)) return callback(false);
    if (permission === 'clipboard-sanitized-write') return callback(true);
    const keys = mediaKeys(permission, details);
    if (!keys.length) return callback(false);
    if (keys.every(key => grants[key] === true)) return callback(true);
    const frame = contents.mainFrame;
    const stillTrusted = () => trusted(contents, url, details) && contents.mainFrame === frame && !frame.detached;
    let response;
    try {
      ({ response } = await dialog.showMessageBox(currentWindow(contents), { type: 'question', title: BRAND.name,
        message: `Allow ${BRAND.name} to use ${keys.join(' and ')}?`,
        detail: 'Your agent can use these devices only within the access you grant in HexiGrid. Manage agent access in HexiGrid’s Permissions.',
        buttons: ['Allow', 'Not now'], defaultId: 1, cancelId: 1 }));
    } catch { return callback(false); }
    if (response !== 0 || !stillTrusted()) return callback(false);
    for (const key of keys) grants[key] = true;
    try { await fs.writeFile(permissionFile, JSON.stringify(grants)); } catch { /* session-only consent */ }
    callback(stillTrusted());
  });
  ses.setDisplayMediaRequestHandler(async (request, callback) => {
    const frame = request.frame;
    const owner = frame && [...windows].find(item => !item.isDestroyed() && frame === item.webContents.mainFrame);
    const stillTrusted = () => owner && !owner.isDestroyed() && request.frame === frame
      && owner.webContents.mainFrame === frame && !frame.detached && isAppUrl(frame.url, engine.origin);
    let selection = null;
    try {
      if (stillTrusted() && isAppUrl(request.securityOrigin, engine.origin) && request.videoRequested && request.userGesture) {
        const sources = await desktopCapturer.getSources({ types: ['screen', 'window'] });
        if (sources.length && stillTrusted()) {
          const { response } = await dialog.showMessageBox(owner, { title: 'Share your screen',
            message: 'Choose what to share with your agent.', buttons: [...sources.map(source => source.name), 'Cancel'],
            defaultId: sources.length, cancelId: sources.length });
          if (sources[response] && stillTrusted()) selection = { video: sources[response] };
        }
      }
    } catch { /* deny if enumeration or the picker failed */ }
    try { callback(selection); } catch { /* the requesting frame may already be gone */ }
  });
  const canHost = app.isPackaged && !engine.attached && !userDataPath;
  window = new BrowserWindow({ title: BRAND.name, width: 1320, height: 900, minWidth: 780, minHeight: 560,
    show: false, backgroundColor: '#101618', icon: path.join(root, 'public/icon-512.png'),
    webPreferences: { partition, preload: path.join(__dirname, 'preload.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true,
      additionalArguments: [...(canUpdate ? ['--hexigrid-app-update'] : []), ...(canHost ? ['--hexigrid-host'] : [])],
      webSecurity: true, backgroundThrottling: true, autoplayPolicy: 'no-user-gesture-required' } });
  if (process.platform === 'linux') {
    // Some Linux desktops, including Chromebook containers, have no visible tray.
    window.setMenu(Menu.buildFromTemplate([
      { label: BRAND.name, submenu: [{ label: `Quit ${BRAND.name}`, accelerator: 'Ctrl+Q', click: () => app.quit() }] },
      { role: 'editMenu' }, { role: 'viewMenu' }
    ]));
  }
  window.setMenuBarVisibility(process.platform === 'linux');
  const show = () => { window.show(); if (window.isMinimized()) window.restore(); window.focus(); };
  const agentWorkspace = async () => {
    const child = new BrowserWindow({ title: `${BRAND.name} · Agent workspace`, width: 1160, height: 850,
      webPreferences: { partition, nodeIntegration: false, contextIsolation: true, sandbox: true } });
    protectNavigation(child);
    await child.loadURL(`${engine.origin}/agent-interface.html`);
  };
  function protectNavigation(target) {
    windows.add(target);
    target.once('closed', () => windows.delete(target));
    target.webContents.on('will-navigate', (event, url) => {
      if (isAppUrl(url, engine.origin)) return;
      event.preventDefault();
      const safe = externalUrl(url); if (safe) void shell.openExternal(safe);
    });
    target.webContents.setWindowOpenHandler(({ url }) => {
      try {
        if (new URL(url).origin === 'https://hexigrid.firebaseapp.com') return { action: 'allow', overrideBrowserWindowOptions: {
          autoHideMenuBar: true, webPreferences: { partition, nodeIntegration: false, contextIsolation: true, sandbox: true } } };
      } catch { /* malformed popup URL */ }
      if (url === 'about:blank') return { action: 'allow', overrideBrowserWindowOptions: {
        autoHideMenuBar: true, webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true } } };
      const safe = externalUrl(url); if (safe) void shell.openExternal(safe);
      return { action: 'deny' };
    });
  }
  protectNavigation(window);
  ipcMain.handle('hexigrid:choose-vm-image', event => chooseLocalPath(dialog, event, window, isAppUrl, engine.origin, {
    title: 'Choose a virtual machine image', properties: ['openFile'],
    filters: [{ name: 'Virtual machine images', extensions: ['iso', 'qcow2'] }]
  }, 'imagePath'));
  ipcMain.handle('hexigrid:choose-backup-directory', event => chooseBackupDirectory(dialog, event, window, isAppUrl, engine.origin));
  ipcMain.handle('hexigrid:choose-project-directory', event => chooseLocalPath(dialog, event, currentWindow(event.sender), isAppUrl, engine.origin,
    { title: 'Choose a project folder to share', properties: ['openDirectory'] }, 'directory'));
  const isTrusted = (event, frame = event.senderFrame) => frame && !window.isDestroyed() && event.sender === window.webContents
    && frame === event.senderFrame && frame === window.webContents.mainFrame && isAppUrl(frame.url, engine.origin);
  ipcMain.handle('hexigrid:open-gmail-authorization', async (event, url) => {
    if (!isTrusted(event)) throw new Error('Open the local HexiGrid window to connect Gmail.');
    const target = gmailAuthorizationUrl(url, engine.origin);
    if (!target) throw new Error('HexiGrid did not receive a valid Google sign-in link.');
    try { await shell.openExternal(target); }
    catch { throw new Error('Windows could not open your default browser for Gmail.'); }
  });
  const { isGuestShellAsset } = await import(pathToFileURL(path.join(root, 'lib/static-assets.mjs')).href);
  const guestWorkspace = createGuestWorkspace({ BrowserWindow, session, origin: engine.origin, isShellAsset: isGuestShellAsset,
    preload: path.join(__dirname, 'guest-preload.cjs'), isQuitting: () => quitting });
  ipcMain.handle('hexigrid:open-guest-workspace', event => {
    if (!isTrusted(event)) throw new Error('Open the local HexiGrid window.');
    return guestWorkspace.open();
  });
  ipcMain.handle('hexigrid:close-guest-workspace', event => guestWorkspace.close(event));
  async function authorize(event, purpose) {
    const frame = event.senderFrame;
    if (!isTrusted(event, frame)) throw new Error('Open the local HexiGrid window.');
    const response = await ses.fetch(new URL('/api/auth/status', engine.origin).href, {
      credentials: 'include', redirect: 'error', signal: AbortSignal.timeout(3000),
    });
    const owner = response.ok ? await response.json() : null;
    if (!isTrusted(event, frame) || !owner?.authenticated || owner.paired) throw new Error(`Sign in as the workspace owner to ${purpose}.`);
    return owner;
  }
  installEmbeddedBrowser({ window, root, origin: engine.origin, isTrusted, authorize });
  if (canUpdate) {
    const updateDirectory = path.join(app.getPath('userData'), 'app-update');
    const update = createAppUpdate({ currentVersion: app.getVersion(), directory: updateDirectory,
      launch: async (installer, sha256) => {
        try {
          await launchWindowsUpdate({ installer, sha256, executable: process.execPath, parentPid: process.pid });
        } catch {
          throw new Error('Windows could not start the updater. Try again or run the latest Windows Setup over this installation.');
        }
        setImmediate(() => app.quit());
      }
    });
    if (process.argv.includes('--updated')) {
      void fs.rm(path.join(updateDirectory, 'HexiGrid-Update.exe'), { force: true }).catch(() => {});
    }
    ipcMain.handle('hexigrid:app-update', async (event, action) => {
      try {
        const owner = await authorize(event, 'update HexiGrid');
        return await update(action, async () => {
          const current = await authorize(event, 'update HexiGrid');
          // The updater may finish long after the original app window closed or locked.
          if (current.sessionId && current.sessionId !== owner.sessionId) throw new Error('Check for updates again from the current session.');
        });
      } catch (error) { return { error: error.message }; }
    });
  }
  const gameLibrary = createGameLibrary({
    dataDirectory: app.getPath('userData'),
    chooseFile: async (event, options) => (await chooseLocalPath(dialog, event, window, isAppUrl, engine.origin, options, 'filePath')).filePath,
    authorize: event => authorize(event, 'manage games'),
  });
  ipcMain.handle('hexigrid:games', async (event, action, input) => {
    try { return await gameLibrary(event, action, input); }
    catch (error) { return { error: error.message }; }
  });
  window.on('close', event => { if (!quitting) { event.preventDefault(); window.hide(); } });
  app.on('second-instance', show);
  app.on('activate', show);
  const loginAppData = app.getPath('appData');
  const loginExecutable = process.env.APPIMAGE || process.execPath;
  const readLogin = () => process.platform === 'linux'
    ? linuxAutostartEnabled(loginAppData)
    : process.platform === 'win32' ? windowsStartupEnabled(app, process.execPath) : app.getLoginItemSettings().openAtLogin;
  const writeLogin = enabled => process.platform === 'linux'
    ? setLinuxAutostart({ appData: loginAppData, executable: loginExecutable, enabled })
    : process.platform === 'win32' ? updateWindowsStartup(app, process.execPath, enabled) : app.setLoginItemSettings({ openAtLogin: enabled });
  if (canHost) {
    host = await createDesktopHost({ directory: app.getPath('userData'), powerSaveBlocker, readLogin, writeLogin });
    ipcMain.handle('hexigrid:host', async (event, action, enabled) => {
      try {
        await authorize(event, 'manage desktop hosting');
        if (quitting || (action !== 'status' && (action !== 'setEnabled' || typeof enabled !== 'boolean'))) {
          return { error: 'Desktop host request unavailable.' };
        }
        const state = await (action === 'status' ? host.status() : host.setEnabled(enabled));
        if (!quitting && action === 'setEnabled') refreshTray(state);
        return state;
      } catch { return { error: 'Open the local desktop and sign in as the workspace owner to manage hosting.' }; }
    });
  }
  function refreshTray({ loginEnabled, enabled }) {
    tray.setContextMenu(buildTrayMenu({
      Menu, name: BRAND.name, platform: process.platform, show,
      agentWorkspace, loginEnabled, hostEnabled: enabled,
      updateLogin: host ? host.updateLogin : writeLogin,
      showError: () => dialog.showErrorBox(BRAND.name, 'HexiGrid could not update its sign-in setting.'),
      openHelp: () => { show(); void window.loadURL(`${engine.origin}/#guide`); },
      quit: () => app.quit()
    }));
  }
  tray = new Tray(path.join(root, 'public/icon-192.png'));
  tray.setToolTip(`${BRAND.name} · ${engine.attached ? 'Existing workspace' : 'Local workspace'}`);
  tray.on('click', show);
  tray.on('double-click', show);
  const initial = host ? await host.status() : { loginEnabled: await readLogin() };
  if (quitting) return null;
  refreshTray(initial);
  try {
    await window.loadURL(`${engine.origin}/${options.openBrowser ? '#browser' : ''}`);
  } catch (error) {
    // Quit tears down the engine and can cancel the very first navigation.
    if (quitting) return null;
    throw error;
  }
  if (quitting) return null;
  const backgroundLogin = initial.enabled && process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAtLogin;
  if (!process.argv.includes('--background') && !backgroundLogin) show();
  return { window, engine, tray, session: ses, root };
}

module.exports = { startDesktop, resolveUserDataPath, resolveEngineReuse, applyLoginItemSetting, buildTrayMenu, chooseBackupDirectory, windowsStartupEnabled, updateWindowsStartup };
