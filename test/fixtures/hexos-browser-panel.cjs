const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');

const { HEXIGRID_BROWSER_TEST_ORIGIN: origin, HEXIGRID_BROWSER_TEST_ROOM: room, HEXIGRID_BROWSER_TEST_COOKIE: cookie,
  HEXIGRID_BROWSER_TEST_PROFILE: profile, HEXIGRID_BROWSER_TEST_ADDRESS: address } = process.env;
app.setPath('userData', profile);
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('disable-background-networking');
const timeout = setTimeout(() => { console.error('Browser panel fixture timed out.'); app.exit(2); }, 18000);

async function main() {
  await app.whenReady();
  const window = new BrowserWindow({ show: false, width: 1590, height: 900, webPreferences: {
    sandbox: true, contextIsolation: true, backgroundThrottling: false
  } });
  for (const [name, value] of JSON.parse(cookie)) await window.webContents.session.cookies.set({ url: origin, name, value });
  const js = source => window.webContents.executeJavaScript(source);
  async function until(source) {
    const deadline = Date.now() + 5500;
    while (Date.now() < deadline) {
      const result = await js(source);
      if (result) return result;
      await new Promise(resolve => setTimeout(resolve, 60));
    }
    const state = await js(`({
      view:document.querySelector('.active-view')?.id,
      browserHidden:document.querySelector('#chatBrowserPanel')?.hidden,
      outlet:document.querySelector('#chatBrowserOutlet')?.getBoundingClientRect().toJSON(),
      status:document.querySelector('#chatBrowserOutlet [role=status]')?.textContent,
      pageHidden:document.hidden,
      controller:!!window.HexiGridEmbeddedBrowser
    })`);
    throw Error('Timed out checking ' + source + ' ' + JSON.stringify(state));
  }
  await window.loadURL(origin + '/#room');
  await until(`document.querySelector('#messageList')?.dataset.roomId === ${JSON.stringify(room)} && document.querySelector('#authGate').classList.contains('hidden')`);
  assert.equal(await js('Boolean(window.hexigridDesktop)'), false);
  await js('if (document.querySelector("#chatBrowserPanel").hidden) document.querySelector("#chatBrowserToggle").click()');
  const chatFrame = 'document.querySelector("#chatBrowserOutlet [role=status]").hidden && document.querySelector("#chatBrowserOutlet canvas").width > 340';
  await until(chatFrame);
  await js('document.querySelector("#chatBrowserFullscreen").click()');
  await until('document.querySelector("#chatBrowserPanel").getBoundingClientRect().width === innerWidth');
  await js('window.dispatchEvent(new KeyboardEvent("keydown", { key:"Escape" }))');
  await until('!document.querySelector("#chatBrowserPanel").classList.contains("browser-fullscreen")');
  await js('document.querySelector("#chatBrowserMinimize").click()');
  await until('document.querySelector("#chatBrowserPanel").hidden');
  await js('document.querySelector("#chatBrowserToggle").click()');
  await until(chatFrame);
  assert.equal(await js('document.querySelector("#roomActions").nextElementSibling.id'), 'chatBrowserToggle');
  assert.equal(await js(`document.querySelector('#chatBrowserPanel').getBoundingClientRect().left >= document.querySelector('.chat-panel').getBoundingClientRect().right - 1`), true);
  const withinPage = await until(`(() => {
    const canvas = document.querySelector('#chatBrowserOutlet canvas');
    const { width, height } = canvas;
    const bytes = canvas.getContext('2d').getImageData(0,0,width,height).data;
    for (let y=60;y<height;y++) for(let x=0;x<width;x++) {
      const index = 4*(x+y*width);
      if (x + 24 >= width || y + 12 >= height) continue;
      const corner = index + 4*(24+12*width);
      if (bytes[index] > 225 && bytes[index+1] < 20 && bytes[index+2] > 60 && bytes[index+2] < 95
        && bytes[corner] > 225 && bytes[corner+1] < 20 && bytes[corner+2] > 60 && bytes[corner+2] < 95) return [x + 12, y + 6];
    }
    return false;
  })()`);
  await js(`(() => {
    const canvas = document.querySelector('#chatBrowserOutlet canvas'), rect = canvas.getBoundingClientRect();
    const [x, y] = ${JSON.stringify(withinPage)};
    for (const type of ['mousedown','mouseup']) canvas.dispatchEvent(new MouseEvent(type,{clientX:rect.left+x*rect.width/canvas.width,clientY:rect.top+y*rect.height/canvas.height,button:0,buttons:type==='mousedown'?1:0,detail:1,bubbles:true}));
  })()`);
  await new Promise(resolve => setTimeout(resolve, 120));
  await js(`(() => {
    const canvas = document.querySelector('#chatBrowserOutlet canvas');
    for (const type of ['keydown','keyup']) canvas.dispatchEvent(new KeyboardEvent(type,{key:'k',code:'KeyK',keyCode:75,bubbles:true}));
  })()`);
  await new Promise(resolve => setTimeout(resolve, 120));
  await js(`(() => {
    const button = document.createElement('button');
    button.dataset.dimensionProject = 'qa-browser-artifact';
    document.querySelector('#messageList').append(button);
    button.click();
  })()`);
  await until(`document.querySelector('#view-room .dimension-viewer iframe')?.isConnected`);
  assert.equal(await js('document.querySelector("#chatBrowserPanel").hidden'), true);
  await js('window.qaDimensionFrame = document.querySelector("#view-room .dimension-viewer iframe"); document.querySelector("#chatBrowserToggle").click()');
  await until(chatFrame);
  await js('document.querySelector("#chatBrowserArtifact").click()');
  assert.equal(await js('window.qaDimensionFrame === document.querySelector("#view-room .dimension-viewer iframe")'), true);
  await js('showView("browser")');
  await until('document.querySelector("#embeddedBrowserOutlet [role=status]").hidden && document.querySelector("#embeddedBrowserOutlet canvas").width > 340');
  const lightToolbar = `(() => {
    const canvas = document.querySelector('#embeddedBrowserOutlet canvas');
    const pixel = canvas.getContext('2d').getImageData(canvas.width / 2, 8, 1, 1).data;
    return pixel[0] > 210 && pixel[1] > 210 && pixel[2] > 210;
  })()`;
  await js("applyTheme('aurora-light')");
  await until(lightToolbar);
  await js("applyTheme('ember-dark')");
  await until('!' + lightToolbar);
  await js(`(() => {
    const canvas = document.querySelector('#embeddedBrowserOutlet canvas'), rect = canvas.getBoundingClientRect();
    for (const type of ['mousedown', 'mouseup']) canvas.dispatchEvent(new MouseEvent(type, {
      clientX: rect.left + 220, clientY: rect.top + 66, detail: 1, bubbles: true
    }));
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', ${JSON.stringify(address)});
    canvas.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true }));
  })()`);
  await new Promise(resolve => setTimeout(resolve, 120));
  await js(`(() => {
    const canvas = document.querySelector('#embeddedBrowserOutlet canvas');
    for (const type of ['keydown', 'keyup']) canvas.dispatchEvent(new KeyboardEvent(type, {
      key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true
    }));
  })()`);
  const navigated = `(() => {
    const canvas = document.querySelector('#embeddedBrowserOutlet canvas');
    const [r, g, b] = canvas.getContext('2d').getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data;
    return r < 40 && g > 200 && b < 65;
  })()`;
  await until(navigated);
  const fillsView = `(() => {
    const outlet = document.querySelector('#embeddedBrowserOutlet');
    const frame = document.querySelector('.app-shell').getBoundingClientRect();
    return Math.abs(outlet.getBoundingClientRect().bottom - frame.bottom) <= 1
      && document.scrollingElement.scrollHeight <= innerHeight + 1;
  })()`;
  await until(fillsView);
  window.setSize(820, 720);
  await until('innerWidth < 900');
  await until(fillsView);
  await js('document.querySelector("#ownerBrowserFullscreen").click()');
  await until('document.querySelector("#view-browser").getBoundingClientRect().width === innerWidth');
  await js('document.querySelector("#ownerBrowserMinimize").click()');
  await until('!document.querySelector("#ownerBrowserRestore").hidden && document.querySelector("#view-room.active-view")');
  await js('document.querySelector("#ownerBrowserRestore").click()');
  await until('document.querySelector("#view-browser.active-view") && !document.querySelector(".browser-fullscreen")');
  await until(navigated);
  await js('document.querySelector("#ownerBrowserClose").click()');
  await until('document.querySelector("#view-room.active-view") && document.querySelector("#ownerBrowserRestore").hidden');
  window.setContentSize(360, 713);
  await until('innerWidth === 360');
  await js(`document.querySelector('.mobile-bottom-nav [data-action="toggle-mobile-nav"]').click()`);
  await until("document.body.classList.contains('nav-open')");
  for (const selector of ['[data-nav-category="connections"]', '[data-connection-group="providers"]']) {
    assert.equal(await js(`(async () => {
      const nav = document.querySelector('.primary-nav');
      const section = nav.querySelector('${selector}');
      section.open = false;
      const summary = section.querySelector('summary');
      summary.scrollIntoView({block:'end', behavior:'instant'});
      summary.click();
      await new Promise(requestAnimationFrame);
      const viewport = nav.getBoundingClientRect();
      const first = section.querySelector('[data-view]').getBoundingClientRect();
      return section.open && summary.getBoundingClientRect().top >= viewport.top - 1 &&
        first.height > 0 && first.bottom <= viewport.bottom + 1;
    })()`), true, selector + ' opens above the drawer footer');
  }
  await js("document.querySelector('.sidebar-close').click()");
  await until("!document.body.classList.contains('nav-open')");
  await js(`setMobileRoomView('chat'); document.querySelector('#chatInput').value = 'Keep this draft';
    document.querySelector('#chatBrowserToggle').click()`);
  await until('document.querySelector("#messageList .chat-browser-card.is-ready canvas")?.width === 560');
  assert.equal(await js(`document.querySelector('#chatBrowserPanel').hidden &&
    document.querySelector('.browser-card-open').getBoundingClientRect().bottom <= document.querySelector('#chatForm').getBoundingClientRect().top + 1`), true);
  await js('document.querySelector(".browser-card-open").click()');
  await until('document.querySelector("#chatBrowserPanel:popover-open")?.getBoundingClientRect().width === innerWidth');
  await js('document.querySelector("#chatBrowserClose").click()');
  await until('document.querySelector("#chatBrowserPanel").hidden && document.querySelector(".chat-browser-card.is-ready")');
  await js('renderRooms()');
  assert.equal(await js('document.querySelectorAll(".chat-browser-card").length'), 1);
  assert.equal(await js('document.querySelector("#chatInput").value'), 'Keep this draft');
  await js('document.querySelector("[data-dismiss-browser]").click()');
  assert.equal(await js('document.querySelector(".chat-browser-card")'), null);
  // Use the real send path to the disposable signed agent. A request must work
  // without the owner tapping the browser icon or leaving the conversation.
  await js(`{
    const input = document.querySelector('#chatInput');
    input.value = 'Will you open your browser?';
    input.dispatchEvent(new Event('input', {bubbles:true}));
    document.querySelector('#chatForm').requestSubmit();
  }`);
  await until('document.querySelector("#messageList .chat-browser-card.is-ready canvas")?.width === 560');
  assert.equal(await js(`(() => {
    const row = document.querySelector('#messageList .chat-browser-card');
    const message = activeRoom().messages.findLast(m => m.role === 'user');
    return message.content === 'Will you open your browser?' &&
      row.previousElementSibling.dataset.messageId === message.id &&
      document.querySelector('#chatBrowserPanel').hidden &&
      document.querySelector('#chatForm').getBoundingClientRect().height > 0;
  })()`), true);
  await js('document.querySelector("[data-dismiss-browser]").click()');
  assert.equal(BrowserWindow.getAllWindows().length, 1);
  window.destroy();
}

main().then(() => {
  clearTimeout(timeout);
  console.log('Verified embedded owner and Chat controls, full-height layout, theme following, address-bar Enter, and artifact switching.');
  app.exit(0);
}).catch(error => { console.error(error.stack); app.exit(1); });
