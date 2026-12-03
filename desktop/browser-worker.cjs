const { app, BrowserWindow } = require('electron');
const { createBrowserSurface } = require('./embedded-browser.cjs');
const { isAbsolute } = require('node:path');
const { createConnection } = require('node:net');
const { createInterface } = require('node:readline');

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

module.exports = { runBrowserWorker };
