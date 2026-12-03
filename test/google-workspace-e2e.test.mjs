import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

test('the same Google identity opens its encrypted workspace on a fresh device', { timeout: 30_000 }, async t => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'hexigrid-google-workspace-fixture' };
  const intercept = `const original = globalThis.fetch;
    globalThis.fetch = (url, init) => String(url) === 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'
      ? Promise.resolve(Response.json({ keys: [${JSON.stringify(jwk)}] })) : original(url, init);`;
  const preload = `data:text/javascript;base64,${Buffer.from(intercept).toString('base64')}`;
  const root = await mkdtemp(path.join(os.tmpdir(), 'hexigrid-google-workspace-'));
  const backupPassword = 'synthetic cross-device backup password';
  const localPasscode = 'public-disposable-QA-fixture-only';
  let child;
  t.after(async () => {
    await stop();
    await rm(root, { force: true, recursive: true });
  });

  function token(subject) {
    const now = Math.floor(Date.now() / 1000);
    const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
    const signed = `${encode({ alg: 'RS256', kid: jwk.kid })}.${encode({
      aud: 'hexigrid', iss: 'https://securetoken.google.com/hexigrid', sub: subject,
      email: 'owner@example.test', email_verified: true, iat: now, exp: now + 300
    })}`;
    return `${signed}.${crypto.sign('RSA-SHA256', Buffer.from(signed), privateKey).toString('base64url')}`;
  }
  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const closed = once(child, 'close');
    child.kill();
    await closed;
  }
  async function launch(name, { google = true } = {}) {
    await stop();
    const port = await freePort();
    const relayPort = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const dataDir = path.join(root, name);
    const offline = `globalThis.fetch = async () => { throw new Error('Network disabled in fixture'); };`;
    child = spawn(process.execPath, ['--import', google ? preload : `data:text/javascript,${encodeURIComponent(offline)}`, 'server.mjs'], {
      windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, HEXIGRID_PORT: String(port),
        HEXIGRID_AGENT_RELAY_PORT: String(relayPort), HEXIGRID_HOST: '127.0.0.1', HEXIGRID_DATA_DIR: dataDir,
        HEXIGRID_DISABLE_OS_VAULT: '1', OPENCODE_CLI: 'missing-google-workspace-fixture' }
    });
    t.diagnostic(`Disposable ${name} engine PID ${child.pid}, app port ${port}, relay port ${relayPort}; data ${dataDir}`);
    let stderr = '';
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
    const cookies = new Map();
    const request = async (route, method = 'GET', body) => {
      const response = await fetch(origin + route, { method, headers: {
        cookie: [...cookies.values()].join('; '), ...(body === undefined ? {} : { 'content-type': 'application/json' })
      }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(2000) });
      for (const setCookie of response.headers.getSetCookie()) {
        const pair = setCookie.split(';')[0];
        cookies.set(pair.split('=')[0], pair);
      }
      return { status: response.status, body: await response.json() };
    };
    for (let attempt = 0; attempt < 80; attempt++) {
      if (child.exitCode !== null) assert.fail(`Fixture engine exited: ${stderr}`);
      if (await request('/api/system/identity').then(reply => reply.body.pid === child.pid).catch(() => false)) return request;
      await delay(50);
    }
    assert.fail(`Fixture engine did not start: ${stderr}`);
  }

  const first = await launch('first');
  assert.equal((await first('/api/auth/google/firebase', 'POST', { idToken: token('fixture-owner') })).status, 200);
  assert.equal((await first('/api/auth/setup', 'POST', { password: localPasscode })).status, 200);
  assert.equal((await first('/api/settings', 'PATCH', { workMode: 'build', approvalPolicy: 'full' })).status, 200);
  const agent = await first('/api/agents', 'POST', { name: 'QA Google workspace agent by Codex' });
  assert.equal(agent.status, 201, JSON.stringify(agent.body));
  const chat = await first('/api/rooms', 'POST', { name: 'QA Google workspace chat by Codex', agentIds: [agent.body.agent.id] });
  assert.equal(chat.status, 201, JSON.stringify(chat.body));
  const file = await first('/api/workspace/file', 'PUT', { path: '/google-workspace-test.txt', content: 'QA original workspace file' });
  assert.equal(file.status, 200);
  const backup = await first('/api/backup/export', 'POST', { passphrase: backupPassword });
  assert.equal(backup.status, 200);
  const { envelope } = backup.body;
  assert.doesNotMatch(JSON.stringify(envelope), /QA Google workspace|QA original workspace/);

  const second = await launch('second');
  assert.equal((await second('/api/auth/google/firebase', 'POST', { idToken: token('fixture-owner') })).status, 200);
  assert.deepEqual((await second('/api/bootstrap')).body.agents, []);
  const cloudRequest = { envelope, passphrase: backupPassword, googleWorkspace: true };
  const wrongPassword = await second('/api/backup/import', 'POST', { ...cloudRequest, passphrase: 'incorrect backup password' });
  assert.equal(wrongPassword.body.code, 'GOOGLE_WORKSPACE_PASSWORD');
  const existingFile = path.join(root, 'second', 'workspace', 'existing-file.txt');
  await writeFile(existingFile, 'Local file to keep');
  assert.equal((await second('/api/backup/import', 'POST', cloudRequest)).status, 409);
  assert.equal(await readFile(existingFile, 'utf8'), 'Local file to keep');
  await unlink(existingFile);
  assert.equal((await second('/api/auth/logout', 'POST')).status, 200);

  const browserSource = await readFile(new URL('../public/google-backup.js', import.meta.url), 'utf8');
  const authSource = await readFile(new URL('../public/auth-ui.js', import.meta.url), 'utf8');
  const action = browserSource.slice(browserSource.indexOf('async function openGoogleWorkspace('), browserSource.indexOf('async function backupToGoogle()'));
  const browserEvents = [];
  const account = { uid: 'fixture-owner' };
  const elements = new Map();
  const handlers = new Map();
  const element = selector => {
    if (!elements.has(selector)) elements.set(selector, {
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } }, setAttribute() {},
      addEventListener(type, handler) { handlers.set(`${selector}:${type}`, handler); }
    });
    return elements.get(selector);
  };
  const window = {
    HexiGridGoogle: { current: () => account, listBackups: async () => { browserEvents.push('find'); return [{ id: 'latest' }]; },
      downloadBackup: async id => { assert.equal(id, 'latest'); browserEvents.push('download'); return envelope; } },
    hexigridModal: async ({ title }) => { assert.equal(title, 'Open your workspace'); browserEvents.push('unlock'); return [backupPassword]; },
    connectHexiGridGoogle: async options => {
      assert.equal(options.openWorkspace, true);
      const reply = await second('/api/auth/google/firebase', 'POST', { idToken: token('fixture-owner') });
      assert.equal(reply.status, 200);
      browserEvents.push('sign-in');
      return account;
    }
  };
  const api = async (route, options) => {
    const response = await second(route, options?.method, options?.body && JSON.parse(options.body));
    assert.equal(response.status, 200, JSON.stringify(response.body));
    if (route === '/api/backup/import') browserEvents.push('open');
    return response.body;
  };
  runInNewContext(`${action}\n${authSource}`, { window, api,
    document: { querySelector: element, body: element('body') }, isStandaloneBrowser: () => false,
    notify: message => assert.fail(message), refresh: async () => { browserEvents.push('workspace'); } });
  assert.equal(await window.checkWorkspaceAuth(), false);
  await handlers.get('#authGoogle:click')();
  assert.deepEqual(browserEvents, ['sign-in', 'find', 'unlock', 'download', 'open', 'workspace']);
  const restored = (await second('/api/bootstrap')).body;
  assert.equal(restored.agents[0].id, agent.body.agent.id);
  assert.equal(restored.rooms[0].id, chat.body.room.id);
  assert.equal(restored.settings.workMode, 'converse');
  assert.equal((await second('/api/auth/status')).body.localPasscode, false);
  assert.equal(await readFile(path.join(root, 'second', 'workspace', 'google-workspace-test.txt'), 'utf8'), 'QA original workspace file');
  assert.equal((await second('/api/backup/import', 'POST', cloudRequest)).status, 409);
  assert.equal((await second('/api/auth/setup', 'POST', { password: localPasscode })).status, 200);

  const offline = await launch('second', { google: false });
  assert.equal((await offline('/api/auth/login', 'POST', { password: localPasscode })).status, 200);
  assert.equal((await offline('/api/bootstrap')).body.agents[0].id, agent.body.agent.id);

  const different = await launch('different');
  assert.equal((await different('/api/auth/google/firebase', 'POST', { idToken: token('fixture-other-owner') })).status, 200);
  assert.equal((await different('/api/backup/import', 'POST', cloudRequest)).status, 403);
  assert.deepEqual((await different('/api/bootstrap')).body.agents, []);
});
