const { app, BrowserWindow, ipcMain, session, shell } = require('electron');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { registerBrowserSync } = require('./sync.cjs');

const BASE = path.join(app.getPath('home'), '.config', 'hexos-browser');
const PROFILE_ROOT = path.join(BASE, 'profiles');
const INDEX_FILE = path.join(BASE, 'profiles.json');
const unsafeId = value => !/^[a-z0-9][a-z0-9_-]{0,47}$/.test(String(value || ''));
const readIndex = () => {
  try { const data = JSON.parse(fs.readFileSync(INDEX_FILE, 'utf8')); return Array.isArray(data.profiles) ? data : { profiles: [] }; }
  catch { return { profiles: [] }; }
};
const writeIndex = data => {
  fs.mkdirSync(BASE, { recursive: true, mode: 0o700 });
  const temp = `${INDEX_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(temp, INDEX_FILE);
};
function ensureProfile(id, name, color) {
  if (unsafeId(id)) throw new Error('Invalid browser profile ID.');
  const data = readIndex();
  let profile = data.profiles.find(item => item.id === id);
  if (!profile) {
    profile = { id, name: String(name || 'HexOS').slice(0, 40), color: color || 'Aurora' };
    data.profiles.push(profile);
    writeIndex(data);
  } else if (name && profile.name.startsWith('HexOS · ')) {
    profile.name = String(name).slice(0, 40);
    writeIndex(data);
  }
  fs.mkdirSync(path.join(PROFILE_ROOT, id), { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(PROFILE_ROOT, id, 'Downloads'), { recursive: true, mode: 0o700 });
  return profile;
}

function arg(name) {
  const prefix = `--${name}=`;
  const found = process.argv.find(value => value.startsWith(prefix));
  return found ? found.slice(prefix.length) : '';
}
function profileSlug(value) {
  const slug = String(value || '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  return slug || 'hexos-user';
}
const envId = profileSlug(process.env.HEXOS_USER_ID || process.env.USER || 'hexos-user');
const profileId = profileSlug(arg('profile') || envId);
const initialProfile = ensureProfile(profileId, process.env.HEXOS_USER_NAME || 'HexOS');
const profileDir = path.join(PROFILE_ROOT, profileId);
const chromePath = path.join(__dirname, 'browser.html');
const chromeUrl = pathToFileURL(chromePath).href;
const webUrl = value => /^https?:\/\//i.test(value || '');
const systemBar = value => value === 'bottom' ? 'bottom' : 'top';
function desktopTheme(serialized) {
  try {
    const values = JSON.parse(serialized);
    return Object.fromEntries(Object.entries(values).filter(([key, value]) =>
      /^[A-Za-z]{1,12}$/.test(key) && typeof value === 'string' && /^\d{1,3} \d{1,3} \d{1,3}$/.test(value)));
  } catch { return {}; }
}
const shortcuts = new Set(['t', 'w', 'l', 'r', 'j', 'h', 'd', 'f', 'tab', '+', '=', '-', '0']);
const shiftedShortcuts = new Set(['t', 'w', 'm', 'tab', '+', '=']);
let bar = systemBar(process.env.HEXOS_BAR_POSITION);
let theme = desktopTheme(process.env.HEXOS_DESKTOP_THEME);
app.setPath('userData', profileDir);
app.setPath('sessionData', path.join(profileDir, 'session'));
const lock = app.requestSingleInstanceLock({ profileId, bar, theme: JSON.stringify(theme) });
let win;
const activeDownloads = new Map();
const agentOps = new Map();
let agentSequence = 0;

function openAgentSocket(window) {
  const runtime = process.env.XDG_RUNTIME_DIR;
  if (process.platform !== 'linux' || !runtime) return;
  // A private runtime directory confines requests to the signed-in guest user.
  const owner = fs.statSync(runtime, { throwIfNoEntry: false });
  if (!owner || owner.uid !== process.getuid() || (owner.mode & 0o077) !== 0) return;
  const address = path.join(runtime, `hexos-browser-${profileId}.sock`);
  const old = fs.lstatSync(address, { throwIfNoEntry: false });
  if (old && (!old.isSocket() || old.uid !== owner.uid)) return;
  if (old) fs.unlinkSync(address);
  const server = net.createServer(connection => {
    let buffer = '', answered = false;
    const reply = value => { if (!answered) { answered = true; connection.end(JSON.stringify(value) + '\n'); } };
    connection.on('error', () => {});
    connection.setTimeout(4500, () => reply({ error: 'The browser did not acknowledge the request.' }));
    connection.on('data', data => {
      buffer += data;
      if (buffer.length > 2048) { reply({ error: 'The browser request is too large.' }); return; }
      if (!buffer.includes('\n') || answered) return;
      connection.pause();
      let message;
      try { message = JSON.parse(buffer.split('\n', 1)[0]); } catch { /* handled below */ }
      const { operation, tabId, agent } = message || {};
      if (!['open', 'tabs', 'new-tab', 'select-tab'].includes(operation)) { reply({ error: 'Unknown browser action.' }); return; }
      if (operation === 'select-tab' && !/^[a-f0-9-]{36}$/.test(String(tabId || ''))) { reply({ error: 'Choose an exact tab ID.' }); return; }
      let approved = false;
      if (typeof agent === 'string' && !unsafeId(agent)) {
        try {
          const grantsPath = path.join(app.getPath('home'), '.local/share/hexos/agents', agent, 'grants.json');
          approved = JSON.parse(fs.readFileSync(grantsPath, 'utf8')).browser === profileId;
        } catch { /* A missing grant never gives access. */ }
      }
      if (!approved) { reply({ error: 'The owner has not granted access to this profile.' }); return; }
      if (operation === 'open') { if (window.isMinimized()) window.restore(); window.show(); window.focus(); }
      const id = ++agentSequence;
      agentOps.set(id, reply);
      connection.once('close', () => agentOps.delete(id));
      window.webContents.send('agent:request', { id, operation, tabId });
    });
  });
  server.maxConnections = 8;
  server.on('error', error => console.warn('HexOS browser agent socket:', error.code));
  server.listen(address, () => fs.chmodSync(address, 0o600));
  window.once('closed', () => server.close());
}

if (!lock) app.quit();
else {
  app.on('second-instance', (_event, argv, _workingDirectory, data) => {
    const requested = data?.url || argv.find(value => value.startsWith('--url='))?.slice(6);
    if (webUrl(requested)) send('open-url', requested);
    if (data?.bar) {
      bar = systemBar(data.bar);
      theme = desktopTheme(data.theme);
      send('system-appearance', { bar, theme });
    }
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });

  function send(channel, payload) { if (win && !win.isDestroyed()) win.webContents.send(channel, payload); }
  function openDownloads() { shell.openPath(path.join(profileDir, 'Downloads')); }
  function attachGuest(contents) {
    contents.setWindowOpenHandler(({ url }) => {
      if (webUrl(url)) send('open-url', url);
      return { action: 'deny' };
    });
    contents.on('will-navigate', event => { if (!webUrl(event.url)) event.preventDefault(); });
    contents.on('will-redirect', event => {
      if (event.isMainFrame && !webUrl(event.url)) event.preventDefault();
    });
    contents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || input.isComposing) return;
      const key = input.key.toLowerCase();
      const accelerator = (input.control || input.meta) && !input.alt &&
        (input.shift ? shiftedShortcuts : shortcuts).has(key);
      const history = input.alt && !input.control && !input.meta && ['arrowleft', 'arrowright'].includes(key);
      if (!accelerator && !history && key !== 'escape') return;
      // A site's Escape behavior should still work when the browser has nothing to dismiss.
      if (key !== 'escape') event.preventDefault();
      send('guest-shortcut', { key, ctrlKey: input.control, metaKey: input.meta, shiftKey: input.shift, altKey: input.alt });
    });
  }

  function createWindow() {
    const partition = `persist:hexos-${profileId}`;
    const browserSession = session.fromPartition(partition, { cache: true });
    browserSession.on('will-download', (_event, item) => {
      const directory = path.join(profileDir, 'Downloads');
      const original = path.basename(item.getFilename() || 'download');
      const ext = path.extname(original), stem = path.basename(original, ext);
      let savePath = path.join(directory, original), suffix = 1;
      while (fs.existsSync(savePath) || [...activeDownloads.values()].some(record => record.path === savePath && record.state === 'progressing')) {
        savePath = path.join(directory, `${stem} (${suffix++})${ext}`);
      }
      item.setSavePath(savePath);
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const record = { id, filename: path.basename(savePath), path: savePath, received: 0, total: item.getTotalBytes(), state: 'progressing' };
      activeDownloads.set(id, record);
      const publish = () => send('download-update', { ...record });
      item.on('updated', (_event, state) => {
        record.received = item.getReceivedBytes(); record.total = item.getTotalBytes();
        if (state === 'interrupted') record.state = 'interrupted';
        publish();
      });
      item.once('done', (_event, state) => {
        record.received = item.getReceivedBytes(); record.total = item.getTotalBytes(); record.state = state;
        publish();
      });
      publish();
    });

    win = new BrowserWindow({
      width: 1280, height: 860, minWidth: 360, minHeight: 420, show: false,
      title: 'HexOS Browser', frame: false, backgroundColor: '#071323', autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: true,
        webSecurity: true, allowRunningInsecureContent: false, spellcheck: true,
      },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', event => {
      if (event.url.split(/[?#]/, 1)[0] !== chromeUrl) event.preventDefault();
    });
    win.webContents.on('will-attach-webview', (event, preferences, params) => {
      if (!webUrl(params.src) || params.partition !== partition) {
        event.preventDefault();
        return;
      }
      delete preferences.preload;
      Object.assign(preferences, {
        nodeIntegration: false, nodeIntegrationInSubFrames: false, contextIsolation: true,
        sandbox: true, webSecurity: true, allowRunningInsecureContent: false,
      });
    });
    win.webContents.on('did-attach-webview', (_event, contents) => attachGuest(contents));
    win.on('maximize', () => send('window-state', { maximized: true }));
    win.on('unmaximize', () => send('window-state', { maximized: false }));
    win.on('closed', () => { win = null; });
    win.loadFile(chromePath, { query: { profile: profileId } });
    win.once('ready-to-show', () => { win.show(); openAgentSocket(win); });
  }

  ipcMain.on('agent:reply', (event, id, result) => {
    if (event.sender !== win?.webContents) return;
    const reply = agentOps.get(id);
    agentOps.delete(id);
    reply?.(result);
  });

  ipcMain.handle('profile:list', () => readIndex().profiles);
  ipcMain.handle('profile:current', () => ({ ...initialProfile, systemBar: bar, systemTheme: theme, showPicker: !arg('profile') && !arg('url') }));
  ipcMain.handle('profile:add', (_event, input) => {
    const id = profileSlug(input && input.name);
    if (readIndex().profiles.some(item => item.id === id)) throw new Error('A profile with this name already exists.');
    const profile = ensureProfile(id, String(input.name || 'New profile').slice(0, 40), String(input.color || 'Aurora'));
    return profile;
  });
  ipcMain.handle('profile:open', (_event, id, url) => {
    const profile = readIndex().profiles.find(item => item.id === id);
    if (!profile || unsafeId(id)) throw new Error('That profile is unavailable.');
    // Run the AppImage itself so the new profile owns its runtime mount.
    const appImage = process.env.APPIMAGE;
    const launcher = appImage || (process.env.FLATPAK_ID ? path.join(__dirname, 'launch') : '');
    const executable = launcher || process.execPath;
    const args = launcher ? [] : ['--password-store=gnome-libsecret', path.join(__dirname, 'main.cjs')];
    args.push(`--profile=${id}`);
    if (webUrl(url)) args.push(`--url=${url}`);
    return new Promise((resolve, reject) => {
      const child = spawn(executable, args, {
        detached: true, stdio: 'ignore', env: { ...process.env, HEXOS_BAR_POSITION: bar, HEXOS_DESKTOP_THEME: JSON.stringify(theme) },
      });
      child.once('error', reject);
      child.once('spawn', () => {
        child.unref();
        resolve(true);
      });
    });
  });
  ipcMain.handle('window:minimize', () => win && win.minimize());
  ipcMain.handle('window:toggle-maximize', () => { if (!win) return; win.isMaximized() ? win.unmaximize() : win.maximize(); });
  ipcMain.handle('window:close', event => {
    if (event.sender !== win?.webContents) return;
    // The chrome has saved its tabs. An embedded site cannot veto this explicit window close.
    win.destroy();
  });
  ipcMain.handle('downloads:open', openDownloads);
  ipcMain.handle('downloads:list', () => [...activeDownloads.values()]);
  registerBrowserSync({ ipcMain, profileDir, profileId });

  app.whenReady().then(() => {
    createWindow();
    const url = arg('url');
    if (url && /^https?:\/\//i.test(url)) app.whenReady().then(() => setTimeout(() => win && win.webContents.send('open-url', url), 500));
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });
  app.on('window-all-closed', () => app.quit());
}
