const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const scratch = process.env.HEXIGRID_MOBILE_EDITOR_FIXTURE;
if (!scratch) throw new Error('A disposable browser profile is required.');
app.setPath('userData', path.join(scratch, 'profile'));
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');

const source = name => readFileSync(path.join(__dirname, '../../public', name), 'utf8');
const html = source('index.html')
  .replace(/<script\b[\s\S]*?<\/script>/gi, '')
  .replace(/<link rel="stylesheet" href="\/([^"]+)"\s*\/>/g, (_tag, file) => `<style>${source(file)}</style>`);
const appSource = source('app.js');
const viewportHooks = appSource.slice(appSource.indexOf('let mobileEditorFrame = 0;'), appSource.indexOf('$("#assistantForm").addEventListener'));
let stage = 'loading the editor';
const timeout = setTimeout(() => { console.error('Mobile editor fixture timed out at ' + stage); app.exit(2); }, 12_000);

app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false, useContentSize: true, width: 360, height: 780,
    minWidth: 1, minHeight: 1, webPreferences: { backgroundThrottling: false } });
  window.webContents.session.webRequest.onBeforeRequest((details, callback) => callback({ cancel: /^https?:/.test(details.url) }));
  await window.loadURL(`data:text/html;base64,${Buffer.from(html).toString('base64')}`);
  const run = script => {
    stage = script.trim().slice(0, 76);
    return window.webContents.executeJavaScript(script);
  };
  await run(`
    const $ = selector => document.querySelector(selector);
    const steady = document.createElement('style');
    steady.textContent = '*{animation:none!important;transition:none!important}';
    document.head.append(steady);
    const fixtureViewport = Object.assign(new EventTarget(), { height: innerHeight, offsetTop: 0, scale: 1 });
    Object.defineProperty(window, 'visualViewport', { value: fixtureViewport });
    function fixtureKeyboard(height, offsetTop, scale = 1) {
      Object.assign(fixtureViewport, { height, offsetTop, scale });
      fixtureViewport.dispatchEvent(new Event('resize'));
      return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))));
    }
    function bounds(selector) {
      const { top, right, bottom, left, height } = $(selector).getBoundingClientRect();
      return { top, right, bottom, left, height };
    }
    function usable(selector) {
      const rect = bounds(selector);
      const hit = document.elementFromPoint((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2);
      return $(selector).contains(hit);
    }
    ${viewportHooks}
    document.body.classList.remove('booting');
    $('#bootLoader').classList.add('hidden');
    $('.room-layout').classList.add('mobile-show-list');
  `);
  const mobile = await run(`(() => {
    const view = id => {
      $('.view.active-view').classList.remove('active-view');
      $('#view-' + id).classList.add('active-view');
    };
    const rooms = getComputedStyle($('#roomList')).flexDirection;
    const listHeight = bounds('#roomList').height;
    view('neural');
    const map = bounds('#neuralMapFrame');
    const header = bounds('.mobile-header');
    const nav = bounds('.mobile-bottom-nav');
    const info = bounds('.neural-map-info');
    view('workspace');
    const tabs = bounds('#workspaceMobileTabs');
    const main = bounds('.main-content');
    view('room');
    return { rooms, listHeight, map, header, nav, info, tabs, main };
  })()`);
  assert.equal(mobile.rooms, 'column', 'Chats form a vertical list');
  assert.ok(mobile.listHeight > 380, 'The chat list gets the remaining space');
  assert.ok(mobile.map.height >= 500 && mobile.map.top >= mobile.header.bottom, 'Map fills the phone below the header');
  assert.ok(mobile.info.bottom <= mobile.nav.top + 1, 'Map status stays above navigation');
  assert.ok(mobile.tabs.top >= mobile.header.bottom && mobile.main.bottom <= mobile.nav.top + 1, 'Workspace stays within the app bars');
  await run(`
    $('.room-layout').classList.replace('mobile-show-list','mobile-show-chat');
    $('#chatInput').focus();
  `);
  await run('fixtureKeyboard(360, 24)');
  const chat = await run(`({ send: bounds('#chatForm [type="submit"]'), composer: bounds('#chatInput'),
    focused: document.activeElement.id, nav: getComputedStyle($('.mobile-bottom-nav')).display, hit: usable('#chatForm [type="submit"]'), rootWidth: document.documentElement.scrollWidth, width: innerWidth })`);
  await run('fixtureKeyboard(360, 24, 1.5)');
  assert.equal(await run(`document.body.classList.contains('mobile-editor-keyboard')`), false, 'Pinch zoom stays separate from keyboard resizing');
  await run('fixtureKeyboard(780, 0)');
  const restored = await run(`getComputedStyle($('.mobile-bottom-nav')).display`);
  await run("$('#chatInput').blur()");
  for (const menu of ['chatActions', 'chatApprovals']) {
    const popover = await run(`(() => {
      const menu = $('#${menu}');
      menu.open = true;
      const rect = bounds('#${menu} .composer-menu-items');
      const bar = bounds('.composer-foot');
      menu.open = false;
      return { rect, bar };
    })()`);
    assert.ok(popover.rect.left >= popover.bar.left - 1 && popover.rect.right <= popover.bar.right + 1,
      `${menu} fits the composer even when its trigger is off-center`);
    assert.ok(popover.rect.height > 0 && popover.rect.top >= 0 && popover.rect.bottom <= popover.bar.top,
      `${menu} opens above the controls`);
  }
  window.setContentSize(568, 285);
  await run('fixtureKeyboard(innerHeight, 0)');
  const landscape = await run(`({ list: bounds('#messageList'), send: bounds('#chatForm [type="submit"]'),
    nav: bounds('.mobile-bottom-nav'), hit: usable('#chatForm [type="submit"]') })`);
  assert.ok(landscape.list.height >= 44 && landscape.hit && landscape.send.bottom <= landscape.nav.top + 1,
    'A short landscape chat keeps a line of history and a reachable composer above navigation');
  // The browser is an inline card on phones. The real card, full-page controls
  // and send path are exercised by hexos-browser-panel.cjs against the server.
  for (const [width, height] of [[568, 285], [320, 560]]) {
    window.setContentSize(width, height);
    await run('fixtureKeyboard(innerHeight, 0)');
    const actions = await run(`(() => {
      const menu = $('#chatActions');
      menu.open = true;
      const first = menu.querySelector('.composer-menu-items > button');
      const attach = first.id === 'chatAttachFiles' && usable('#chatAttachFiles');
      menu.open = false;
      return { attach, history: bounds('#messageList'), send: usable('#chatForm [type="submit"]') };
    })()`);
    assert.ok(actions.attach && actions.send && actions.history.height >= 44,
      'Attach, history and Send stay usable at ' + width + ' ' + JSON.stringify(actions));
  }
  await run("$('#chatInput').focus()");
  window.setContentSize(736, 97);
  await run('fixtureKeyboard(innerHeight, 0)');
  const shortChat = await run(`({ height: innerHeight, layoutHeight: document.documentElement.clientHeight,
    input: bounds('#chatInput'), send: bounds('#chatForm [type="submit"]'), focused: document.activeElement.id,
    inputHit: usable('#chatInput'), sendHit: usable('#chatForm [type="submit"]'),
    nav: getComputedStyle($('.mobile-bottom-nav')).display, overflow: document.documentElement.scrollWidth > innerWidth })`);
  assert.equal(shortChat.height, 97);
  assert.equal(shortChat.layoutHeight, shortChat.height, 'The Android keyboard shrinks the layout viewport too');
  assert.equal(shortChat.focused, 'chatInput');
  assert.equal(shortChat.nav, 'none');
  assert.equal(shortChat.overflow, false);
  for (const control of [shortChat.input, shortChat.send]) assert.ok(control.top >= 0 && control.bottom <= shortChat.height && control.height >= 44);
  assert.ok(shortChat.inputHit && shortChat.sendHit, 'Compose and Send stay tappable in landscape');
  window.setContentSize(360, 780);
  await run(`
    $('#view-room').classList.remove('active-view');
    $('#view-agents').classList.add('active-view');
    $('#agentModal').classList.remove('hidden');
    document.body.classList.add('overlay-open');
    $('#agentName').focus();
  `);
  await run('fixtureKeyboard(325, 15)');
  const agent = await run(`({ footer: bounds('#agentForm .modal-foot'), focused: document.activeElement.id,
    body: bounds('.agent-profile-body'), hit: usable('#agentForm [type="submit"]') })`);
  await run(`$('#agentInstructionsDisclosure').open = true; $('#rules').focus({ preventScroll: true }); fixtureKeyboard(325, 15)`);
  const rules = await run(`({ field: bounds('#rules'), pane: bounds('.agent-profile-body'), focus: document.activeElement.id })`);
  console.log(JSON.stringify({ chat, restored, shortChat, agent }));
  assert.ok(chat.send.top >= 24 && chat.send.bottom <= 384, 'Chat send fits above the keyboard');
  assert.ok(chat.send.height >= 44, 'Chat send keeps its mobile touch height');
  assert.ok(chat.composer.top >= 24 && chat.composer.bottom <= 384 && chat.hit, 'Chat editor and action remain usable');
  assert.equal(chat.focused, 'chatInput');
  assert.equal(chat.nav, 'none');
  assert.equal(chat.rootWidth, chat.width);
  assert.notEqual(restored, 'none');
  assert.ok(agent.footer.bottom <= 340 && agent.footer.height >= 44 && agent.hit, 'Agent actions fit above the keyboard');
  assert.ok(agent.body.height > 0, 'Agent fields retain a scrollable area');
  assert.equal(agent.focused, 'agentName');
  assert.equal(rules.focus, 'rules');
  assert.ok(rules.field.top >= rules.pane.top && rules.field.bottom <= rules.pane.bottom, 'The focused rules field scrolls into the agent editor');
  clearTimeout(timeout);
  app.exit(0);
}).catch(error => { console.error(error); clearTimeout(timeout); app.exit(1); });
