const { WebContentsView, app, ipcMain, session, shell } = require('electron');
const { createHash, randomUUID } = require('node:crypto');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

function siteAddress(raw, enginePort) {
  if (typeof raw !== 'string' || raw.length > 4096) return '';
  try {
    const url = new URL(raw);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password
      && url.port !== enginePort ? url.href : '';
  } catch { return ''; }
}

// Serialized into a dedicated isolated world. Its element references never leave the page.
function pageAction(operation, token, ref) {
  const compact = (value, limit) => String(value || '').slice(0, limit * 2).replace(/[\s\u0000-\u001F\u007F]+/g, ' ').trim().slice(0, limit);
  const visible = element => element instanceof HTMLElement && element.getClientRects().length
    && getComputedStyle(element).visibility === 'visible' && !element.closest('[inert],[aria-hidden="true"]');
  const label = element => compact(element.getAttribute('aria-label') || element.innerText || element.title, 64);
  const actionable = element => visible(element) && !element.matches(':disabled,[aria-disabled="true"],[download]')
    && (!(element instanceof HTMLAnchorElement) || /^https?:\/\//.test(element.href)) && Boolean(label(element));
  if (operation === 'browser.click') {
    const snapshot = globalThis.hexigridBrowserSnapshot;
    const target = snapshot?.elements[ref - 1];
    if (!snapshot || snapshot.token !== token || snapshot.url !== location.href || !target?.element.isConnected
      || !actionable(target.element) || label(target.element) !== target.label
      || (target.element instanceof HTMLAnchorElement && target.element.href !== target.href)) {
      return { error: 'That control changed. Read the page again before clicking.' };
    }
    delete globalThis.hexigridBrowserSnapshot;
    if (target.element instanceof HTMLAnchorElement && target.element.target && target.element.target !== '_self') {
      const previous = target.element.target;
      target.element.target = '_self';
      try { target.element.click(); } finally { target.element.target = previous; }
    } else target.element.click();
    return { clicked: target.label };
  }
  const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  const elements = [];
  const parts = [];
  let length = 0;
  let scanned = 0;
  const textLimit = 1700;
  for (let node; scanned < 2500 && (node = walker.nextNode()); scanned++) {
    if (node.nodeType === Node.TEXT_NODE && length < textLimit && node.parentElement
      && !node.parentElement.closest('script,style,noscript,textarea,[contenteditable]')) {
      const text = compact(node.nodeValue, textLimit - length);
      if (text && visible(node.parentElement)) { parts.push(text); length += text.length + 1; }
    } else if (elements.length < 14 && node instanceof HTMLElement
      && node.matches('a[href],button,[role="button"]') && actionable(node)) {
      elements.push({ element: node, label: label(node), href: node instanceof HTMLAnchorElement ? node.href : '' });
    }
    if (length >= textLimit && elements.length >= 14) break;
  }
  globalThis.hexigridBrowserSnapshot = { token, url: location.href, elements };
  return { title: compact(document.title, 160), url: location.href.slice(0, 480), text: parts.join(' '), snapshot: token,
    truncated: length >= textLimit || elements.length >= 14 || scanned >= 2500,
    controls: elements.map(({ label, href }, index) => ({ ref: index + 1, label, ...(href && href.length <= 120 ? { href } : {}) })) };
}

function createBrowserSurface({ directory, origin, createView, releaseView, persistent = true, offscreen = false }) {
  const file = path.join(directory, 'browser.html');
  const chromeUrl = pathToFileURL(file).href;
  const enginePort = new URL(origin).port;
  const agentPrefix = `hexigrid-browser-${randomUUID()}-`;
  const humanPartition = persistent ? 'persist:hexos-hexigrid' : `${agentPrefix}human`;
  const guests = new Map();
  const downloads = new Map();
  const partitions = new Set();
  const pending = new Map();
  const address = raw => siteAddress(raw, enginePort);
  let view;
  let ready;
  let visible = false;
  let ownerSession;
  let finishStartup;
  let focusedGuest;
  let activeGuest;
  const inputReady = new WeakMap();

  const send = (channel, value) => {
    if (view && !view.webContents.isDestroyed()) view.webContents.send(channel, value);
  };
  function trustedChrome(event) {
    const contents = view?.webContents;
    return contents && event.sender === contents && event.senderFrame === contents.mainFrame
      && event.senderFrame?.url.split(/[?#]/, 1)[0] === chromeUrl;
  }
  function handle(contents, channel, action) {
    contents.ipc.handle(channel, (event, ...args) => {
      if (!trustedChrome(event)) throw new Error('Open HexOS Browser in HexiGrid.');
      return action(...args);
    });
  }
  function partitionSession(partition) {
    const isolated = session.fromPartition(partition);
    if (partitions.has(partition)) return isolated;
    partitions.add(partition);
    isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    isolated.setPermissionCheckHandler(() => false);
    isolated.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*', 'file://*/*'] }, (details, callback) => {
      const url = new URL(details.url);
      callback({ cancel: url.protocol === 'file:' || url.port === enginePort });
    });
    isolated.on('will-download', (event, item) => {
      if (partition !== humanPartition || !visible || offscreen) { event.preventDefault(); return; }
      item.setSaveDialogOptions({ defaultPath: path.join(app.getPath('downloads'), path.basename(item.getFilename())) });
      const record = { id: randomUUID(), filename: item.getFilename(), received: 0, total: item.getTotalBytes(), state: 'progressing' };
      const publish = state => {
        Object.assign(record, { state, received: item.getReceivedBytes() });
        if (state === 'completed') record.path = item.getSavePath();
        downloads.set(record.id, { ...record });
        if (downloads.size > 200) downloads.delete(downloads.keys().next().value);
        send('download-update', record);
      };
      item.on('updated', (_event, state) => publish(state));
      item.once('done', (_event, state) => publish(state));
      publish('progressing');
    });
    return isolated;
  }
  function attachGuest(contents) {
    guests.set(contents.id, contents);
    contents.once('destroyed', () => guests.delete(contents.id));
    for (const name of ['will-navigate', 'will-frame-navigate', 'will-redirect']) {
      contents.on(name, (event, legacyUrl) => { if (!address(event.url || legacyUrl)) event.preventDefault(); });
    }
    contents.setWindowOpenHandler(({ url }) => {
      const target = address(url);
      if (visible && target && contents.session === partitionSession(humanPartition)) send('open-url', target);
      return { action: 'deny' };
    });
    contents.on('before-input-event', (event, input) => {
      const key = input.key.toLowerCase();
      if (!visible || input.type !== 'keyDown' || !(input.control || input.meta) || input.alt
        || !['l', 't', 'w', 'r', 'd', 'f', 'tab', '+', '=', '-', '0'].includes(key)) return;
      event.preventDefault();
      send('guest-shortcut', { key, ctrlKey: input.control, metaKey: input.meta, shiftKey: input.shift, altKey: input.alt });
    });
  }
  function destroy() {
    visible = false;
    focusedGuest = activeGuest = undefined;
    const closing = view;
    view = undefined;
    ready = undefined;
    finishStartup?.('HexOS Browser was closed.');
    if (closing) {
      releaseView(closing);
    }
    for (const finish of pending.values()) finish({ error: 'HexOS Browser was closed.' });
  }
  function clearAgentStorage() {
    for (const partition of partitions) {
      if (partition !== humanPartition || !persistent) void session.fromPartition(partition).clearStorageData().catch(() => {});
    }
  }
  function ensure(sessionId) {
    if (ownerSession && ownerSession !== sessionId) {
      destroy();
      clearAgentStorage();
    }
    ownerSession = sessionId;
    if (ready) return ready;
    partitionSession(humanPartition);
    view = createView({
      partition: persistent ? 'persist:hexigrid-browser-chrome' : `${agentPrefix}chrome`, preload: path.join(directory, 'preload.cjs'),
      contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, webviewTag: true,
      backgroundThrottling: false, offscreen
    });
    const contents = view.webContents;
    const profile = { id: 'hexigrid', name: persistent ? 'HexiGrid' : 'Chat', color: 'Aurora', systemBar: 'top', showPicker: false, offscreen };
    handle(contents, 'profile:current', () => profile);
    handle(contents, 'profile:list', () => [profile]);
    handle(contents, 'downloads:list', () => [...downloads.values()]);
    handle(contents, 'downloads:open', () => { if (!offscreen) return shell.openPath(app.getPath('downloads')); });
    handle(contents, 'embedded:page-action', inspectPage);
    contents.ipc.on('embedded:ready', (event, error) => {
      if (trustedChrome(event)) finishStartup?.(typeof error === 'string' ? error.slice(0, 200) : undefined);
    });
    contents.ipc.on('agent:reply', (event, id, result) => {
      if (trustedChrome(event)) pending.get(id)?.(result);
    });
    contents.ipc.on('embedded:guest', (event, id, bounds) => {
      if (!trustedChrome(event)) return;
      const guest = guests.get(id);
      if (!guest || guest.isDestroyed() || !bounds) { focusedGuest = activeGuest = undefined; return; }
      if (activeGuest?.guest !== guest) focusedGuest = undefined;
      activeGuest = { guest, bounds };
    });
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', event => event.preventDefault());
    contents.on('will-attach-webview', (event, preferences, params) => {
      if (!address(params.src) || !partitions.has(params.partition)) { event.preventDefault(); return; }
      delete preferences.preload;
      Object.assign(preferences, { nodeIntegration: false, nodeIntegrationInSubFrames: false, contextIsolation: true,
        sandbox: true, webSecurity: true, webviewTag: false, allowRunningInsecureContent: false });
    });
    contents.on('did-attach-webview', (_event, guest) => attachGuest(guest));
    contents.on('render-process-gone', () => { if (view?.webContents === contents) destroy(); });
    const started = new Promise((resolve, reject) => {
      finishStartup = error => {
        clearTimeout(timer);
        finishStartup = undefined;
        if (error) reject(new Error(error)); else resolve();
      };
      const timer = setTimeout(() => finishStartup?.('HexOS Browser startup timed out.'), 2500);
    });
    ready = Promise.all([started, contents.loadFile(file, { query: { embedded: '1', profile: 'hexigrid', partition: humanPartition } })]).catch(error => {
      if (view?.webContents === contents) destroy();
      throw error;
    });
    return ready;
  }

  async function inspectPage(guestId, partition, operation, snapshot, ref) {
    const guest = guests.get(guestId);
    if (!guest || guest.isDestroyed() || !partitions.has(partition) || !partition.startsWith(agentPrefix)
      || guest.session !== session.fromPartition(partition) || !address(guest.getURL())
      || !['browser.read', 'browser.click'].includes(operation)) throw new Error('That agent page is unavailable.');
    const token = operation === 'browser.read' ? randomUUID() : snapshot;
    return guest.executeJavaScriptInIsolatedWorld(1011, [{ code:
      `(${pageAction.toString()})(${JSON.stringify(operation)}, ${JSON.stringify(token)}, ${JSON.stringify(ref ?? null)})`
    }]);
  }
  function agentAction(tool, input) {
    if (!['browser.tabs', 'browser.open', 'browser.read', 'browser.click', 'browser.close', 'browser.present', 'browser.finish'].includes(tool)
      || typeof input?.actor !== 'string' || !input.actor || input.actor.length > 160) throw new Error('Unsupported browser action.');
    if (tool === 'browser.open' && !address(input.url)) throw new Error('Use an HTTP or HTTPS site outside the HexiGrid workspace.');
    const partition = agentPrefix + createHash('sha256').update(ownerSession + ':' + input.actor).digest('hex').slice(0, 24);
    if (tool === 'browser.open') partitionSession(partition);
    const id = randomUUID();
    return new Promise(resolve => {
      const finish = result => {
        clearTimeout(timer);
        pending.delete(id);
        if (tool === 'browser.finish' && !result?.error && partitions.has(partition)) {
          void session.fromPartition(partition).clearStorageData().then(() => resolve(result), () => resolve(result));
        } else resolve(result);
      };
      const timer = setTimeout(() => finish({ error: 'HexOS Browser did not confirm the action. Inspect your tabs before retrying.' }), 4000);
      pending.set(id, finish);
      send('agent:request', { id, operation: tool, input: { ...input, partition } });
    });
  }
  async function humanInput(input) {
    const chrome = view?.webContents;
    if (!visible || !chrome) return;
    let target = focusedGuest && !focusedGuest.isDestroyed() ? focusedGuest : chrome;
    if (Object.hasOwn(input, 'x')) {
      target = chrome;
      if (activeGuest && !activeGuest.guest.isDestroyed()) {
        const { bounds, guest } = activeGuest;
        if (input.x >= bounds.left && input.x < bounds.right && input.y >= bounds.top && input.y < bounds.bottom) {
          target = guest;
          input = { ...input, x: Math.round(input.x - bounds.left), y: Math.round(input.y - bounds.top) };
        }
      }
      if (input.type === 'mouseDown') {
        focusedGuest = target === chrome ? undefined : target;
        target.focus();
      }
    }
    const offscreenEnter = offscreen && target === chrome && input.keyCode === 'Enter'
      && (input.type === 'keyDown' || input.type === 'keyUp');
    if (target !== chrome || offscreenEnter) {
      const { type, x, y, button, clickCount, deltaX, deltaY, keyCode, key, code, virtualKey, modifiers = [] } = input;
      if (!target.debugger.isAttached()) {
        target.debugger.attach('1.3');
        inputReady.set(target, target.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {}));
      }
      await inputReady.get(target);
      if (type === 'text' || type === 'char') {
        const text = JSON.stringify(input.text ?? keyCode);
        return target.executeJavaScriptInIsolatedWorld(1011, [{ code: `document.execCommand('insertText', false, ${text})` }]);
      }
      const flags = Number(modifiers.includes('alt')) | (Number(modifiers.includes('control')) << 1)
        | (Number(modifiers.includes('meta')) << 2) | (Number(modifiers.includes('shift')) << 3);
      if (!Object.hasOwn(input, 'x')) {
        if (offscreenEnter) {
          return target.debugger.sendCommand('Input.dispatchKeyEvent', {
            type: type === 'keyDown' ? 'keyDown' : 'keyUp', key: 'Enter', code: code || 'Enter',
            modifiers: flags, windowsVirtualKeyCode: 13,
            ...(type === 'keyDown' ? { text: '\r', unmodifiedText: '\r' } : {})
          });
        }
        return target.debugger.sendCommand('Input.dispatchKeyEvent', { type: type === 'keyDown' ? 'rawKeyDown' : type,
          key: key || keyCode, code, modifiers: flags, windowsVirtualKeyCode: virtualKey });
      }
      const eventType = { mouseMove: 'mouseMoved', mouseDown: 'mousePressed', mouseUp: 'mouseReleased', mouseWheel: 'mouseWheel' }[type];
      return target.debugger.sendCommand('Input.dispatchMouseEvent', { type: eventType, x, y, modifiers: flags,
        ...(type === 'mouseWheel' ? { deltaX: -deltaX, deltaY: -deltaY } : { button, clickCount }) });
    }
    if (input.type === 'text') return chrome.insertText(input.text);
    const { key, code, virtualKey, ...electronInput } = input;
    target.sendInputEvent(electronInput);
  }
  return { ensure, agentAction, humanInput, destroy, clearAgentStorage, get view() { return view; },
    get ownerSession() { return ownerSession; }, set ownerSession(value) { ownerSession = value; },
    get visible() { return visible; }, set visible(value) { visible = value; } };
}

function installEmbeddedBrowser({ window, root, origin, isTrusted, authorize }) {
  const surface = createBrowserSurface({ origin,
    directory: app.isPackaged ? path.join(process.resourcesPath, 'hexos-browser') : path.join(root, 'integrations', 'hexos', 'browser'),
    createView(webPreferences) {
      const created = new WebContentsView({ webPreferences });
      const [width, height] = window.getContentSize();
      created.setVisible(false);
      created.setBounds({ x: 0, y: 0, width, height });
      created.setBackgroundColor('#081525');
      window.contentView.addChildView(created);
      return created;
    },
    releaseView(view) {
      if (!window.isDestroyed()) window.contentView.removeChildView(view);
      if (!view.webContents.isDestroyed()) view.webContents.close();
    }
  });
  let placement = 0;
  let authRevision = 0;
  ipcMain.handle('hexigrid:browser-bounds', async (event, bounds) => {
    if (!isTrusted(event)) return { error: 'Open the local HexiGrid window.' };
    const revision = ++placement;
    if (bounds?.locked === true) {
      authRevision++;
      surface.destroy();
      surface.clearAgentStorage();
      surface.ownerSession = undefined;
      return {};
    }
    if (!bounds) {
      if (surface.view?.webContents.isFocused()) window.webContents.focus();
      surface.view?.setVisible(false);
      surface.visible = false;
      return {};
    }
    try {
      let sessionId = surface.ownerSession;
      if (!surface.visible || !surface.view) sessionId = (await authorize(event, 'use HexOS Browser')).sessionId;
      if (revision !== placement) return {};
      await surface.ensure(sessionId);
      const { view } = surface;
      if (revision !== placement || !view || !isTrusted(event)) return {};
      const [width, height] = window.getContentSize();
      const clip = (value, max) => Number.isFinite(value) ? Math.max(0, Math.min(max, Math.round(value))) : 0;
      const scale = window.webContents.getZoomFactor();
      const x = clip(bounds.left * scale, width), y = clip(bounds.top * scale, height);
      const w = Math.max(0, clip(bounds.right * scale, width) - x), h = Math.max(0, clip(bounds.bottom * scale, height) - y);
      surface.visible = w > 0 && h > 0;
      view.setBounds({ x, y, width: w, height: h });
      view.setVisible(surface.visible);
      return {};
    } catch (error) { return { error: error.message }; }
  });
  ipcMain.handle('hexigrid:browser-action', async (event, tool, input) => {
    try {
      const revision = authRevision;
      const owner = await authorize(event, 'use agent browser controls');
      if (revision !== authRevision) throw new Error('The workspace locked while the browser action was starting.');
      await surface.ensure(owner.sessionId);
      if (revision !== authRevision || !isTrusted(event) || !surface.view) throw new Error('The desktop browser is unavailable.');
      return await surface.agentAction(tool, input);
    } catch (error) { return { error: error.message }; }
  });
  window.webContents.on('did-start-navigation', (event, _url, inPlace, mainFrame) => {
    if (!(event.isSameDocument ?? inPlace) && (event.isMainFrame ?? mainFrame)) { placement++; surface.visible = false; surface.view?.setVisible(false); }
  });
  window.once('closed', surface.destroy);
}

module.exports = { installEmbeddedBrowser, createBrowserSurface, pageAction, siteAddress };
