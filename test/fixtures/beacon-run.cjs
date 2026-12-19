const assert = require('node:assert/strict');
const path = require('node:path');
const { app, BrowserWindow, nativeImage } = require('electron');

const profile = process.env.HEXIGRID_BROWSER_TEST_PROFILE;
const url = process.env.HEXIGRID_GAME_PREVIEW;
const revised = process.env.HEXIGRID_GAME_REVISED === '1';
assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/dimensions-preview\/[\w-]{43}\/index\.html$/);
app.setPath('userData', profile);
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('force-device-scale-factor', '1');

async function play() {
  await app.whenReady();
  // Inspect the signed screenshot before loading the interactive preview.
  const image = nativeImage.createFromPath(path.join(profile, 'frame.jpg'));
  assert.deepEqual(image.getSize(), { width: 640, height: 480 });
  function pixel(i, expected) {
    const x = 128 + 96 * (i % 5), y = 144 + 96 * Math.floor(i / 5);
    const [b, g, r] = image.crop({ x, y, width: 1, height: 1 }).toBitmap();
    assert.ok([r, g, b].every((v, j) => Math.abs(v - expected[j]) < 12), 'Unexpected tile ' + i + ' RGB ' + [r,g,b]);
  }
  pixel(5, [40, 165, 255]);
  pixel(9, [255, 200, 30]);
  pixel(revised ? 2 : 12, [255, 65, 70]);
  pixel(revised ? 12 : 2, [51, 65, 85]);

  const win = new BrowserWindow({ show: false, width: 640, height: 480, useContentSize: true,
    webPreferences: { offscreen: true, sandbox: true, nodeIntegration: false, contextIsolation: true, backgroundThrottling: false } });
  await win.loadURL(url);
  const contents = win.webContents;
  const js = source => contents.executeJavaScript(source);
  assert.equal(await js('window.origin'), 'null');
  // Match desktop/embedded-browser.cjs for a window without desktop focus.
  contents.debugger.attach('1.3');
  await contents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
  async function click(selector) {
    const { x, y } = await js('document.querySelector(' + JSON.stringify(selector) + ').getBoundingClientRect().toJSON()');
    for (const type of ['mousePressed', 'mouseReleased']) {
      await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type, button: 'left', x: x + 20, y: y + 20, clickCount: 1 });
    }
  }
  async function expectStatus(value) {
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      if (await js('document.querySelector("output").value') === value) return;
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    assert.equal(await js('document.querySelector("output").value'), value);
  }
  const above = [0, 1, 2, 3, 4, 9], below = [10, 11, 12, 13, 14, 9];
  const tile = i => click('main button:nth-child(' + (i + 1) + ')');
  await expectStatus('6 steps left');
  // The module sets its initial text before Chromium paints the clickable board.
  await js('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))');
  for (const i of (revised ? above : below).slice(0, 3)) await tile(i);
  await expectStatus('Stranded!');
  await click('footer button');
  await expectStatus('6 steps left');
  for (const i of revised ? below : above) await tile(i);
  await expectStatus('Beacon reached!');
}

play().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
