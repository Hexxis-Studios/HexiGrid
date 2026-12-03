const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { app, BrowserWindow, session } = require('electron');

const profile = process.env.HEXIGRID_CODEX_DEVICE_TEST_PROFILE;
if (!profile) throw new Error('A disposable browser profile is required.');
app.setPath('userData', profile);
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');

async function until(check, label) {
  const deadline = Date.now() + 7500;
  do {
    const result = await check();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 45));
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${label}.`);
}

async function main() {
  await app.whenReady();
  const { createModelPool } = await import('../../lib/model-pool.mjs');
  const origin = 'http://127.0.0.1';
  const status = new Map();
  const started = [], watching = [];
  let nextLifetime = 4;
  const pool = createModelPool({ fetcher: async (url, options) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname === '/api/oauth/start') {
      assert.equal(JSON.parse(options.body).forceMethod, 'device');
      const flowId = `fixture-${status.size + 1}`;
      status.set(flowId, 'pending');
      return Response.json({ flowId, deviceAuthId: 'fixture', userCode: `CODE-${flowId}`,
        verificationUrl: 'https://auth.openai.com/codex/device', expiresInSeconds: nextLifetime });
    }
    if (pathname === '/api/oauth/complete') {
      started.push(JSON.parse(options.body).flowId);
      return Response.json({ status: 'pending' });
    }
    assert.equal(pathname, '/api/oauth/status');
    return Response.json({ status: status.get(searchParams.get('flowId')) || 'error' });
  } });
  const providerScript = readFileSync(require.resolve('../../public/providers.js'), 'utf8');
  const shell = `<!doctype html><button data-view="settings">Settings</button><main class="main-content"></main>
    <output id="fixtureNotice"></output><script>
    const state = { data: { agents: [] }, activeView: 'codex-cli' };
    const isHostBrowser = () => true;
    const isStandaloneBrowser = () => false;
    const userConfirm = async () => true;
    const notify = message => { document.querySelector('#fixtureNotice').textContent = message; };
    async function api(path, options) {
      const response = await fetch(path, options);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      return data;
    }
    </script><script src="/providers.js"></script>`;
  await session.defaultSession.protocol.handle('http', async request => {
    const url = new URL(request.url);
    if (url.origin !== origin) return new Response(null, { status: 403 });
    if (url.pathname === '/') return new Response(shell, { headers: { 'content-type': 'text/html' } });
    if (url.pathname === '/providers.js') return new Response(providerScript, { headers: { 'content-type': 'text/javascript' } });
    if (url.pathname === '/api/model-pool') {
      return Response.json({ pool: { accounts: [], usage: {}, settings: {}, notice: '', inferenceBaseUrl: origin } });
    }
    try {
      assert.equal(request.method, 'POST');
      const body = await request.json();
      assert.equal(body.approved, true);
      if (url.pathname === '/api/model-pool/signin') return Response.json(await pool.startSignIn(body.accountId, body.method));
      assert.equal(url.pathname, '/api/model-pool/signin-status');
      watching.push(body.flowId);
      return Response.json(await pool.signInStatus(body.flowId));
    } catch (error) { return Response.json({ error: error.message }, { status: error.status || 500 }); }
  });

  const windows = Array.from({ length: 2 }, () => new BrowserWindow({ show: false, webPreferences: {
    sandbox: true, contextIsolation: true, backgroundThrottling: false,
  } }));
  for (const window of windows) {
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('console-message', details => {
      if (details.level === 'error') console.error(details.message);
    });
  }
  const [first, second] = windows.map(window => script => window.webContents.executeJavaScript(script));
  const add = "document.querySelector('[data-codex-signin]:not([data-signin-method])').click()";
  const currentCode = "document.querySelector('.codex-auth-dialog[open] [data-auth-code]')?.value || ''";
  const action = label => `Array.from(document.querySelectorAll('.codex-auth-dialog[open] button')).find(button => button.textContent === ${JSON.stringify(label)}).click()`;
  const readBothCodes = async () => Promise.all([first(currentCode), second(currentCode)]);
  try {
    await Promise.all(windows.map(window => window.loadURL(origin)));
    await first(add);
    const originalCode = await until(async () => {
      const notice = await first("document.querySelector('#fixtureNotice').textContent");
      assert.equal(notice, '', notice);
      return first(currentCode);
    }, 'first device code');
    await first(action('Close'));
    assert.equal(await first(currentCode), '');
    await second(add);
    assert.equal(await until(() => second(currentCode), 'resumed device code'), originalCode);
    await first("document.querySelector('#codexSignIn button').click()");
    assert.deepEqual(await readBothCodes(), [originalCode, originalCode]);
    assert.deepEqual(started, ['fixture-1']);
    const expired = "!document.querySelector('.codex-auth-dialog') && /sign-in expired/i.test(document.querySelector('#codexSignIn').textContent)";
    await Promise.all([until(() => first(expired), 'first expiry'), until(() => second(expired), 'second expiry')]);

    nextLifetime = 30;
    await Promise.all([first(add), second(add)]);
    await until(async () => (await readBothCodes()).every(Boolean), 'both renewed dialogs');
    assert.deepEqual(await readBothCodes(), ['CODE-fixture-2', 'CODE-fixture-2']);
    assert.deepEqual(started, ['fixture-1', 'fixture-2']);
    status.set('fixture-2', 'success');
    await first(action('Check sign-in'));
    const connected = "!document.querySelector('.codex-auth-dialog') && document.querySelector('#codexSignIn > div:last-child').textContent === 'Account connected.'";
    await Promise.all([until(() => first(connected), 'checked completion'), until(() => second(connected), 'polled completion')]);
    assert.ok(watching.filter(id => id === 'fixture-1').length >= 2);
    assert.ok(watching.filter(id => id === 'fixture-2').length >= 2);
    console.log('Two Chromium windows shared each synthetic flow, cleared expired codes, renewed once, and both observed completion.');
  } finally {
    console.log('Chromium fixture PIDs:', app.getAppMetrics().map(process => process.pid).join(', '));
    windows.forEach(window => window.destroy());
  }
}

const timeout = setTimeout(() => { console.error('Device window fixture timed out.'); app.exit(2); }, 22000);
main().then(() => { clearTimeout(timeout); app.exit(0); }, error => { console.error(error); app.exit(1); });
