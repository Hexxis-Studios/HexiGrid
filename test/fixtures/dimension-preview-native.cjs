const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const { app, nativeImage, BrowserWindow } = require('electron');
const { captureDimension } = require('../../desktop/browser-worker.cjs');

const root = process.env.HEXIGRID_BROWSER_TEST_PROFILE;
if (!root) throw new Error('A disposable profile is required.');
app.setPath('userData', root);
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.on('window-all-closed', () => {});

async function main() {
  const { createDimensions } = await import('../../lib/dimensions.mjs');
  const { runWorkbench } = await import('../../lib/agent-workbench.mjs');
  const { createDimensionScreenshot } = await import('../../lib/dimension-screenshot.mjs');
  const dimensions = createDimensions(root);
  const actor = { id: 'qa-renderer' };
  const project = 'qa-canvas';
  const origin = 'http://127.0.0.1:4318';
  const requests = [];
  // Exercise the production preview response and CSP in Chromium without opening a listener.
  async function serve(request) {
    const response = new PassThrough();
    const bytes = [];
    response.on('data', chunk => bytes.push(chunk));
    response.writeHead = (status, headers) => Object.assign(response, { status, headers });
    await dimensions.serve(request, response, new URL(request.url));
    return new Response(Buffer.concat(bytes), { status: response.status, headers: response.headers });
  }
  app.on('session-created', current => current.protocol.handle('http', request => {
    requests.push(request);
    return serve(request);
  }));
  await app.whenReady();
  await dimensions.write(project, 'index.html', { createOnly: true, text:
    '<body style="margin:0;background:red"><canvas width="480" height="320"></canvas><script src="game.js"></script>' });
  await dimensions.write(project, 'game.js', { createOnly: true, text: `
    const ctx = document.querySelector('canvas').getContext('2d');
    if (typeof require === 'undefined' && window.origin === 'null') requestAnimationFrame(() => {
      ctx.fillStyle = 'lime';
      ctx.fillRect(0, 0, innerWidth, innerHeight);
    });
    fetch('/api/bootstrap').then(() => { document.body.innerHTML = ''; }).catch(() => {});
  ` });
  const workspace = { dimensionScreenshot: createDimensionScreenshot(dimensions, {
    origin, captureDimension: input => captureDimension(origin, input)
  }) };
  const run = (name, authorize = () => {}) => runWorkbench({ agents: [actor] }, actor, {
    tool: 'dimensions.screenshot', input: { project: name, width: 480, height: 320 }
  }, 'agent-link:qa', undefined, undefined, dimensions, authorize, undefined, workspace);
  await assert.rejects(run('missing'), { message: 'This Dimension has no accessible index.html to render.' });
  const result = await run(project);
  assert.deepEqual(Object.keys(result).sort(), ['data', 'height', 'mimeType', 'project', 'width']);
  assert.equal(result.mimeType, 'image/jpeg');
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 256 * 1024);
  const image = nativeImage.createFromBuffer(Buffer.from(result.data, 'base64'));
  assert.deepEqual(image.getSize(), { width: 480, height: 320 });
  const [b, g, r] = image.crop({ x: 240, y: 160, width: 1, height: 1 }).toBitmap();
  assert.ok(g > 230 && r < 20 && b < 20, JSON.stringify({ r, g, b }));
  assert.deepEqual(requests.map(request => request.url.split('/').at(-1)), ['index.html', 'game.js']);
  assert.equal((await serve(requests[0])).status, 404);
  await assert.rejects(run(project, () => { if (requests.length > 2) throw Error('Revoked'); }), /Revoked/);
  assert.equal(BrowserWindow.getAllWindows().length, 0);
  console.log('Verified canvas pixels');
}
main().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
