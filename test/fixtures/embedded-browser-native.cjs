const assert = require('node:assert/strict');
const path = require('node:path');
const { readFileSync } = require('node:fs');
const { app, BrowserWindow, session, webContents } = require('electron');
const { createBrowserSurface, installEmbeddedBrowser } = require('../../desktop/embedded-browser.cjs');

const root = path.resolve(__dirname, '../..');
const profile = process.env.HEXIGRID_BROWSER_TEST_PROFILE;
if (!profile) throw new Error('A disposable test profile is required.');
app.setPath('userData', profile);
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');

let owner = 'test-owner';
app.on('session-created', current => {
  current.protocol.handle('http', request => {
    const url = new URL(request.url);
    if (!['owner.test', 'browser.test'].includes(url.hostname)) return new Response('', { status: 404 });
    const content = url.hostname === 'owner.test' ? '<title>Owner fixture</title>' : `
      <title>Fixture</title><main><h1>Browser check</h1>
      <button onclick="this.textContent='Done'">Fixture action</button>
      <a href="/next" target="_blank">Continue</a><input type="password" value="fixture-secret">
      <div style="display:none">invisible data</div></main>`;
    return new Response('<!doctype html>' + content, { headers: { 'content-type': 'text/html' } });
  });
});

async function until(check) {
  for (let attempt = 0; attempt < 75; attempt++) {
    const result = await check();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  throw new Error('Timed out waiting for browser state.');
}

// A chat browser paints to an offscreen window, including on narrow hosts.
// Use the worker's actual surface so Chromium processes resize and media events.
async function checkChatWidths() {
  const surface = createBrowserSurface({
    directory: path.join(root, 'integrations/hexos/browser'), origin: 'http://127.0.0.1:4318',
    persistent: false, offscreen: true,
    createView: webPreferences => new BrowserWindow({ width: 960, height: 540, show: false, webPreferences }),
    releaseView: window => window.destroy()
  });
  try {
    await surface.ensure(owner);
    const view = surface.view;
    for (const width of [360, 908]) {
      view.setContentSize(width, 652);
      view.webContents.startPainting();
      view.webContents.invalidate();
      const narrow = width < 560;
      await until(() => view.webContents.executeJavaScript(`innerWidth === ${width}
        && (document.querySelector('#urlbar').placeholder === 'Search or URL') === ${narrow}`));
      const layout = await view.webContents.executeJavaScript(`(() => {
        const bar = document.querySelector('#bookmarkBar');
        return [!!document.querySelector('#newTabSearch kbd').offsetWidth,
          document.querySelector('#newTabQuery').clientWidth >= 192, bar.scrollHeight <= bar.clientHeight];
      })()`);
      assert.deepEqual(layout, [!narrow, true, true], 'HexOS search and bookmarks at ' + width);
    }
  } finally { surface.destroy(); }
}

async function main() {
  await app.whenReady();
  const win = new BrowserWindow({ show: false, width: 1180, height: 850, webPreferences: {
    preload: path.join(root, 'desktop/preload.cjs'), sandbox: true, contextIsolation: true,
  } });
  const isTrusted = event => event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame
    && event.senderFrame.url === 'http://owner.test/';
  installEmbeddedBrowser({ window: win, root, origin: 'http://127.0.0.1:4318', isTrusted,
    async authorize(event) {
      if (!isTrusted(event) || !owner) throw new Error('Auth needed');
      return { sessionId: owner };
    } });
  await win.loadURL('http://owner.test/');
  const desktop = (method, ...args) => win.webContents.executeJavaScript(`window.hexigridDesktop.${method}(...${JSON.stringify(args)})`);
  const action = (actor, operation, fields = {}) => desktop('browserAction', 'browser.' + operation, { actor, ...fields });
  const [opened, other] = await Promise.all([
    action('a', 'open', { url: 'http://browser.test/agent' }),
    action('b', 'open', { url: 'http://browser.test/other' }),
  ]);
  assert.ok(opened.id, JSON.stringify(opened));
  assert.ok(other.id, JSON.stringify(other));
  const tabId = opened.id;
  const view = win.contentView.children.find(item => item.webContents?.getURL().includes('browser.html'));
  assert.ok(view && !view.getVisible(), 'Agent opens while Browser is hidden');
  assert.deepEqual((await action('b', 'tabs')).tabs.map(tab => tab.id), [other.id]);
  assert.match((await action('b', 'read', { tabId })).error, /belongs to another/);
  await until(async () => (await action('a', 'tabs')).tabs?.[0]?.status === 'ready');
  const read = await action('a', 'read', { tabId });
  assert.match(read.text, /Browser check/, JSON.stringify(read));
  assert.doesNotMatch(read.text, /fixture-secret|invisible data/);
  assert.equal(read.controls.length, 2);
  assert.ok(JSON.stringify(read).length < 700);
  assert.equal((await action('a', 'click', { tabId, snapshot: read.snapshot, ref: 1 })).clicked, 'Fixture action');
  assert.match((await action('a', 'click', { tabId, snapshot: read.snapshot, ref: 1 })).error, /changed/);
  const next = await action('a', 'read', { tabId });
  assert.match(next.text, /Done/);
  assert.equal((await action('a', 'click', { tabId, snapshot: next.snapshot, ref: 2 })).clicked, 'Continue');
  await until(async () => (await action('a', 'tabs')).tabs?.[0]?.url === 'http://browser.test/next');
  assert.match((await action('a', 'open', { url: 'http://127.0.0.1:4318/' })).error, /HTTP or HTTPS/);
  assert.deepEqual(await desktop('browserBounds', { left: 252, top: 70, right: 1160, bottom: 810 }), {});
  assert.equal(view.getVisible(), true);
  assert.equal(view.getBounds().x, 252);
  const chrome = view.webContents;
  assert.equal(await chrome.executeJavaScript('document.querySelector("[data-agent-tab]").getAttribute("aria-selected")'), 'false');
  assert.equal(await chrome.executeJavaScript("document.querySelector('.ntp.on .ntp-wm')?.textContent"), 'HEXOS');
  assert.equal(await chrome.executeJavaScript("document.querySelector('#newTabQuery').getBoundingClientRect().width > 0"), true);
  assert.equal(await chrome.executeJavaScript("document.querySelector('#addShortcut').textContent"), '+ Add shortcut');
  assert.deepEqual(await chrome.executeJavaScript(`(async () => {
    document.querySelector('#addShortcut').click();
    const form = document.querySelector('.browser-edit');
    const url = form.elements.namedItem('url');
    const title = form.elements.namedItem('title');
    title.value = 'QA shortcut';
    url.value = 'bad url';
    form.requestSubmit();
    const retained = [form.isConnected, title.value, url.value, document.activeElement === url, !!form.querySelector('[role="alert"]').textContent];
    title.value = '';
    url.value = 'example.org';
    url.dispatchEvent(new Event('input'));
    form.requestSubmit();
    await new Promise(resolve => setTimeout(resolve, 0));
    const tile = document.querySelector('#shortcuts [aria-label="Remove shortcut: example.org"]');
    tile?.click();
    return [...retained, !!tile, !form.isConnected];
  })()`), [true, 'QA shortcut', 'bad url', true, true, true, true]);
  await checkChatWidths();
  await chrome.executeJavaScript('document.querySelector("#urlbar").value="http://browser.test/human";document.querySelector("#addressForm").requestSubmit()');
  const human = await until(() => webContents.getAllWebContents().find(item => item.getURL() === 'http://browser.test/human'));
  const agent = webContents.getAllWebContents().find(item => item.getURL() === 'http://browser.test/next');
  const otherAgent = await until(() => webContents.getAllWebContents().find(item => item.getURL() === 'http://browser.test/other'));
  assert.notEqual(human.session, agent.session);
  assert.notEqual(otherAgent.session, agent.session);
  assert.equal(human.session, session.fromPartition('persist:hexos-hexigrid'));
  assert.equal((await action('a', 'tabs')).tabs.length, 1);
  assert.equal((await action('a', 'close', { tabId })).closed, tabId);
  await until(() => !webContents.getAllWebContents().some(item => item.getURL() === 'http://browser.test/next'));
  assert.deepEqual(await desktop('browserBounds', null), {});
  assert.equal(view.getVisible(), false);
  assert.deepEqual(await desktop('browserBounds', { left: 252, top: 70, right: 1160, bottom: 810 }), {});
  assert.equal(view.getVisible(), true);
  assert.equal(human.getURL(), 'http://browser.test/human');
  // Compare the real Appearance controls and rendered chrome with the workspace's shipped theme CSS.
  const index = readFileSync(path.join(root, 'public/index.html'), 'utf8');
  const themes = [...index.matchAll(/data-theme-choice="([^"]+)"\s+aria-label="Use ([^"]+) theme"/g)]
    .map(([, id, name]) => ({ id, name }));
  assert.ok(themes.length >= 8);
  const themeCss = readFileSync(path.join(root, 'public/themes.css'), 'utf8');
  await chrome.executeJavaScript(`document.querySelector('[data-page="settings"]').click();
    document.querySelector('[data-settings="appearance"]').click()`);
  for (const { id, name } of themes) {
    const result = await chrome.executeJavaScript(`(() => {
      const picker = document.querySelector('select.browser-theme');
      picker.value = ${JSON.stringify(id)};
      picker.dispatchEvent(new Event('change'));
      const choice = picker.selectedOptions[0];
      const reference = document.createElement('iframe');
      reference.hidden = true;
      document.body.append(reference);
      const doc = reference.contentDocument;
      const style = doc.createElement('style');
      style.textContent = ${JSON.stringify(themeCss)};
      doc.head.append(style);
      doc.documentElement.dataset.theme = choice.value;
      const canonical = reference.contentWindow.getComputedStyle(doc.documentElement);
      const actual = getComputedStyle(document.documentElement);
      const palette = [['bg-e','bg'],['bg-m','sidebar'],['bg-c','surface'],['tx','text'],['ms','muted'],['acc','violet'],['btn','mint']];
      const matches = palette.every(([browser, app]) => {
        const hex = canonical.getPropertyValue('--' + app).trim();
        const triplet = hex.slice(1).match(/../g).map(pair => parseInt(pair, 16)).join(' ');
        return actual.getPropertyValue('--' + browser).trim() === triplet;
      });
      reference.remove();
      return [choice.textContent, choice.selected, matches];
    })()`);
    assert.deepEqual(result, [name, true, true], id);
  }
  const choose = value => chrome.executeJavaScript(`(() => {
    const picker = document.querySelector('select.browser-theme');
    picker.value = ${JSON.stringify(value)};
    picker.dispatchEvent(new Event('change'));
  })()`);
  const currentTheme = () => chrome.executeJavaScript('document.documentElement.dataset.theme');
  await choose('Follow HexOS');
  chrome.send('system-appearance', { workspaceTheme: 'aurora-light' });
  await until(async () => await currentTheme() === 'aurora-light');
  await choose('moss-light');
  chrome.send('system-appearance', { workspaceTheme: 'ember-dark' });
  assert.equal(await currentTheme(), 'moss-light');
  // Use the rendered menu and form, including cancellation, before the session ends.
  await chrome.executeJavaScript(`document.querySelector('[data-page="history"]').click();
    document.querySelector('#clearHistory').click()`);
  await until(() => chrome.executeJavaScript('!!document.querySelector(".browser-dialog[open]")'));
  await chrome.executeJavaScript('document.querySelector(".browser-edit-actions button").click()');
  assert.equal(await chrome.executeJavaScript('!!document.querySelector(".browser-dialog")'), false);
  assert.equal(await chrome.executeJavaScript('document.querySelector("#historyList .histi") !== null'), true);
  await chrome.executeJavaScript('document.querySelector("#clearHistory").click(); document.querySelector("dialog[open] [type=submit]").click()');
  await until(() => chrome.executeJavaScript('document.querySelector("#clearHistory").disabled'));
  await desktop('browserBounds', { locked: true });
  await desktop('browserBounds', { left: 252, top: 70, right: 1160, bottom: 810 });
  const reopened = win.contentView.children.find(item => item.webContents?.getURL().includes('browser.html')).webContents;
  assert.equal(await reopened.executeJavaScript('document.documentElement.dataset.theme'), 'moss-light');
  owner = '';
  assert.match((await action('a', 'tabs')).error, /Auth needed/);
  assert.deepEqual(await desktop('browserBounds', { locked: true }), {});
  await until(() => reopened.isDestroyed());
  win.destroy();
}

const timeout = setTimeout(() => { console.error('Native browser smoke timed out.'); app.exit(2); }, 25000);
main().then(() => {
  clearTimeout(timeout);
  console.log('Native Chromium verified hidden startup, isolation, text, click, stale refs, navigation, bounds, human tab, cleanup, and authentication.');
  app.exit(0);
}).catch(error => { console.error(error.stack); app.exit(1); });
