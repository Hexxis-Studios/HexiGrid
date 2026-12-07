const { randomUUID } = require('node:crypto');
const { isAppUrl } = require('./policy.cjs');

const firebaseOrigin = 'https://hexigrid.firebaseapp.com';

function guestCanRequest({ url, method }, origin, isShellAsset) {
  try {
    const target = new URL(url);
    const app = new URL(origin);
    if (target.username || target.password) return false;
    if (target.origin === origin) return method === 'GET' && isShellAsset(target.pathname);
    if (target.host === app.host || /^(?:localhost\.?|127\.|\[::1\])/i.test(target.hostname)) return false;
    return target.protocol === 'https:' || target.protocol === 'blob:' || target.protocol === 'data:';
  } catch { return false; }
}

function createGuestWorkspace({ BrowserWindow, session, origin, isShellAsset, preload, isQuitting }) {
  let guest;
  const isGuest = event => guest && !guest.isDestroyed() && event.sender === guest.webContents &&
    event.senderFrame === guest.webContents.mainFrame && isAppUrl(event.senderFrame?.url, origin);
  return {
    async open() {
      if (guest && !guest.isDestroyed()) { guest.focus(); return; }
      const partition = `hexigrid-guest-${randomUUID()}`;
      const isolated = session.fromPartition(partition, { cache: false });
      isolated.setPermissionCheckHandler(() => false);
      isolated.setPermissionRequestHandler((_, __, respond) => respond(false));
      isolated.webRequest.onBeforeRequest((request, respond) => respond({ cancel: !guestCanRequest(request, origin, isShellAsset) }));
      const workspace = new BrowserWindow({ title: 'HexiGrid · Guest workspace', width: 1180, height: 820, show: false,
        webPreferences: { partition, preload, nodeIntegration: false, contextIsolation: true, sandbox: true } });
      guest = workspace;
      workspace.webContents.on('will-navigate', event => event.preventDefault());
      workspace.webContents.setWindowOpenHandler(({ url }) => {
        if (url === 'about:blank' || URL.canParse(url) && new URL(url).origin === firebaseOrigin) {
          return { action: 'allow', overrideBrowserWindowOptions: {
            webPreferences: { partition, nodeIntegration: false, contextIsolation: true, sandbox: true },
          } };
        }
        return { action: 'deny' };
      });
      workspace.on('close', event => {
        if (isQuitting() || workspace.webContents.isCrashed()) return;
        event.preventDefault();
        workspace.webContents.send('hexigrid:guest-close-requested');
      });
      workspace.once('closed', () => {
        if (guest === workspace) guest = null;
        void isolated.clearStorageData().catch(() => {});
      });
      try { await workspace.loadURL(`${origin}/`); workspace.show(); }
      catch (error) { workspace.destroy(); throw error; }
    },
    close(event) { if (isGuest(event)) guest.destroy(); },
  };
}

module.exports = { createGuestWorkspace, guestCanRequest };
