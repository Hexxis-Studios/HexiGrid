const { app, BrowserWindow, session } = require('electron');
const { randomUUID } = require('node:crypto');
const { createBrowserSurface } = require('./embedded-browser.cjs');
const { isAbsolute } = require('node:path');
const { createConnection } = require('node:net');
const { createInterface } = require('node:readline');

// Render only a host-issued, project-scoped Dimension ticket. Never attach the
// browser chrome, owner session, device capture or a preload to authored scripts.
async function captureDimension(origin, { url, width, height, waitMs }) {
  if (!/^https?:\/\/127\.0\.0\.1:\d+$/.test(origin) || !/^\/dimensions-preview\/[\w-]{43}\/index\.html$/.test(url)) {
    throw new Error('Invalid Dimension preview.');
  }
  const entry = origin + url;
  const base = new URL('.', entry).href;
  const isolated = session.fromPartition('dimension-' + randomUUID(), { cache: false });
  isolated.setPermissionCheckHandler(() => false);
  isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  isolated.on('will-download', event => event.preventDefault());
  isolated.webRequest.onBeforeRequest((details, done) => {
    const allowed = details.resourceType === 'mainFrame' ? details.url === entry :
      details.url.startsWith(base) || /^(data|blob):/.test(details.url);
    done({ cancel: details.method !== 'GET' || !allowed });
  });
  const win = new BrowserWindow({
    show: false, width, height, useContentSize: true, frame: false,
    webPreferences: { session: isolated, sandbox: true, nodeIntegration: false, contextIsolation: true,
      webSecurity: true, webviewTag: false, disableDialogs: true, devTools: false, offscreen: true,
      backgroundThrottling: false }
  });
  let timeout;
  try {
    const contents = win.webContents;
    contents.setAudioMuted(true);
    contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    for (const event of ['will-navigate', 'will-frame-navigate', 'will-redirect']) {
      contents.on(event, navigation => navigation.preventDefault());
    }
    let status;
    contents.on('did-navigate', (_event, target, code) => { if (target === entry) status = code; });
    async function render() {
      await contents.loadURL(entry);
      if (status !== 200) throw new Error();
      await new Promise(resolve => setTimeout(resolve, waitMs));
      const image = await contents.capturePage();
      const size = image.getSize();
      if (image.isEmpty() || size.width !== width || size.height !== height) throw new Error();
      // Preserve the viewport and fit the signed approval result cache (256 KiB as JSON).
      for (const quality of [88, 70, 50, 30, 15, 5]) {
        const bytes = image.toJPEG(quality);
        if (bytes.length && bytes.length <= 190 * 1024) return { data: bytes.toString('base64') };
      }
      throw new Error();
    }
    return await Promise.race([render(), new Promise((_, reject) => { timeout = setTimeout(reject, 4800); })]);
  } catch {
    throw new Error('The Dimension could not be captured. Check index.html and retry with a smaller viewport or shorter wait.');
  } finally {
    clearTimeout(timeout);
    if (!win.isDestroyed()) win.destroy();
    isolated.webRequest.onBeforeRequest(null);
  }
}

function runBrowserWorker() {
  const { HEXIGRID_BROWSER_DATA, HEXIGRID_BROWSER_CHROME, HEXIGRID_BROWSER_ORIGIN, HEXIGRID_BROWSER_PIPE, HEXIGRID_BROWSER_TOKEN } = process.env;
  delete process.env.HEXIGRID_BROWSER_TOKEN;
  if (!HEXIGRID_BROWSER_PIPE || !HEXIGRID_BROWSER_TOKEN || !isAbsolute(HEXIGRID_BROWSER_DATA || '') || !isAbsolute(HEXIGRID_BROWSER_CHROME || '')
    || !/^https?:\/\/127\.0\.0\.1:\d+$/.test(HEXIGRID_BROWSER_ORIGIN || '')) {
    app.exit(1);
    return;
  }
  app.setPath('userData', HEXIGRID_BROWSER_DATA);
  app.commandLine.appendSwitch('disable-component-update');
  app.commandLine.appendSwitch('disable-background-networking');
  app.commandLine.appendSwitch('force-device-scale-factor', '1');
  const surfaces = new Map();
  app.on('window-all-closed', () => {});
  function stop() {
    for (const surface of surfaces.values()) surface.destroy();
    app.quit();
  }
  let connection;
  const send = (message, callback) => {
    if (connection?.writable) connection.write(JSON.stringify(message) + '\n', callback);
    else callback?.();
  };
  function newSurface(scope) {
    let willPaint = false;
    let framePending = false;
    let viewerRevision = 0;
    let viewerSize;
    const surface = createBrowserSurface({
      directory: HEXIGRID_BROWSER_CHROME, origin: HEXIGRID_BROWSER_ORIGIN, persistent: scope === 'owner', offscreen: true,
      createView(webPreferences) {
        const win = new BrowserWindow({ width: 1000, height: 720, show: false, webPreferences });
        const contents = win.webContents;
        contents.setFrameRate(12);
        contents.on('paint', (_event, _dirty, image) => {
          if (!willPaint || framePending || !connection?.writable || image.isEmpty()) return;
          const { width, height } = image.getSize();
          if (width !== viewerSize?.width || height !== viewerSize.height) return;
          framePending = true;
          send({ frame: image.toJPEG(79).toString('base64'), scope, width, height }, () => { framePending = false; });
        });
        if (!willPaint) contents.stopPainting();
        return win;
      },
      releaseView(win) { if (!win.isDestroyed()) win.destroy(); }
    });
    return {
      ...surface,
      async run(operation, input, sessionId) {
        if (operation === 'viewer.hide') {
          viewerRevision++;
          willPaint = surface.visible = false;
          surface.view?.webContents.stopPainting();
          return {};
        }
        if (operation === 'viewer.input') {
          if (willPaint) await surface.humanInput(input);
          return {};
        }
        const revision = operation === 'viewer.show' ? ++viewerRevision : 0;
        await surface.ensure(sessionId);
        if (operation === 'viewer.show') {
          if (revision !== viewerRevision) return {};
          const window = surface.view;
          if (input.theme && input.theme !== viewerSize?.theme) {
            window.webContents.send('system-appearance', { workspaceTheme: input.theme });
          }
          viewerSize = input;
          window.setContentSize(input.width, input.height);
          willPaint = surface.visible = true;
          window.webContents.startPainting();
          window.webContents.invalidate();
          return {};
        }
        return surface.agentAction(operation, input);
      }
    };
  }
  app.whenReady().then(() => {
    connection = createConnection(HEXIGRID_BROWSER_PIPE);
    connection.once('error', stop);
    connection.once('close', stop);
    const messages = createInterface({ input: connection, crlfDelay: Infinity });
    messages.on('line', async line => {
      let id;
      try {
        const { id: request, scope, sessionId, operation, input } = JSON.parse(line);
        id = request;
        if (operation === 'worker.stop') { stop(); return; }
        if (operation === 'dimensions.screenshot') {
          send({ id, result: await captureDimension(HEXIGRID_BROWSER_ORIGIN, input) });
          return;
        }
        if (operation === 'surface.close') {
          const previous = surfaces.get(scope);
          surfaces.delete(scope);
          previous?.destroy();
          previous?.clearAgentStorage();
          send({ id, result: {} });
          return;
        }
        if (!surfaces.has(scope) && ['viewer.hide', 'viewer.input'].includes(operation)) return;
        if (!surfaces.has(scope)) surfaces.set(scope, newSurface(scope));
        const result = await surfaces.get(scope).run(operation, input, sessionId);
        send({ id, result });
      } catch (error) { send({ id, error: error.message }); }
    });
    connection.once('connect', () => send({ ready: true, token: HEXIGRID_BROWSER_TOKEN }));
  }).catch(() => app.exit(1));
}

module.exports = { runBrowserWorker, captureDimension };
