import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

test('Codex account dialog copies the same URL it opens and keeps the device code separate', async () => {
  const provider = await readFile(new URL('../public/providers.js', import.meta.url), 'utf8');
  const integrations = await readFile(new URL('../public/integrations.js', import.meta.url), 'utf8');
  const copied = [];
  const fields = new Map();
  const actions = [];
  let selected;
  let listener;
  const status = { append() {} };
  const dialog = {
    append(field) { assert.notEqual(field, status); },
    showModal() {},
    setAttribute() {},
    querySelector(selector) {
      if (selector === '.codex-auth-actions') return { append: (...items) => actions.push(...items) };
      const field = { focus() {}, select() { selected = this.value; } };
      fields.set(selector, field);
      return field;
    },
  };
  const url = 'https://auth.openai.com/codex/device';
  const code = 'TEST-FIXTURE';
  const context = {
    codexRoot: {
      querySelector: () => status,
      addEventListener(_type, run) { listener = run; },
    },
    api: async () => ({ url, code, flowId: 'device-test' }),
    userConfirm: async () => true,
    notify: () => {},
    setTimeout: () => 0,
    window: { isSecureContext: true },
    navigator: { clipboard: { async writeText(value) { copied.push(value); } } },
    document: {
      createElement(kind) {
        if (kind === 'dialog') return dialog;
        return { append() {}, remove() {}, select() { selected = this.value; } };
      },
      execCommand(command) {
        assert.equal(command, 'copy');
        copied.push(selected);
        return true;
      },
    },
  };
  const clipboardHelper = integrations.match(/^async function copyPlainText\([^\n]+\) \{[\s\S]*?^\}/m)?.[0];
  assert.ok(clipboardHelper, 'expected the actual clipboard helper');
  vm.runInNewContext(clipboardHelper + provider.slice(provider.indexOf('let activeCodexDeviceSignIn')), context);
  await listener({ target: { closest: () => ({ dataset: { codexSignin: '' } }) } });
  const copyCode = actions.find(action => action.textContent === 'Copy code');
  const copyLink = actions.find(action => action.textContent === 'Copy link');
  assert.equal(actions.find(action => action.textContent === 'Open in browser').href, url);
  assert.equal(fields.get('[data-auth-url]').value, url);
  assert.equal(fields.get('[data-auth-code]').value, code);
  await copyCode.onclick();
  await copyLink.onclick();
  context.navigator.clipboard.writeText = async () => { throw new Error('Clipboard permission denied'); };
  await copyLink.onclick();
  assert.deepEqual(copied, [code, url, url]);
  context.document.execCommand = () => false;
  await copyCode.onclick();
  assert.equal(selected, code);
});

test('account sign-ins cannot silently supersede an active device flow', async () => {
  const provider = await readFile(new URL('../public/providers.js', import.meta.url), 'utf8');
  const flows = [], timers = [], checked = [], status = { children: [], append(node) { this.children.push(node); } };
  let listener, refreshed = 0, now = 1000, statusUnavailable = false;
  const notices = [], dialogs = [], actions = [];
  const context = {
    codexRoot: { querySelector: () => status, addEventListener(_type, run) { listener = run; } },
    Date: { now: () => now },
    api: async (route, options) => {
      if (route.endsWith('/signin')) {
        const id = `flow-${flows.length + 1}`; flows.push(id);
        return { url: 'https://auth.openai.com/codex/device', code: 'fixture', flowId: id, expiresAt: now + 5000 };
      }
      checked.push(JSON.parse(options.body).flowId);
      if (statusUnavailable) throw new Error('Connection unavailable');
      return { status: 'success' };
    },
    userConfirm: async () => true, notify(message) { notices.push(message); }, refreshModelPool: async () => { refreshed++; },
    setTimeout(fn) { timers.push(fn); return timers.length; }, clearTimeout() {},
    document: { createElement(kind) {
      if (kind === 'dialog') {
        const dialog = { isConnected: true, showModal() { this.open = true; }, close() { this.open = false; }, setAttribute() {},
          querySelector(selector) { return selector === '.codex-auth-actions' ? { append: (...items) => actions.push(...items) } : {}; } };
        dialogs.push(dialog);
        return dialog;
      }
      return { append(...items) { this.children = items; } };
    } },
  };
  vm.runInNewContext(provider.slice(provider.indexOf('let activeCodexDeviceSignIn')), context);
  const click = () => listener({ target: { closest: () => ({ dataset: { codexSignin: '' } }) } });
  await click(); await click();
  assert.equal(status.children.length, 1);
  assert.equal(flows.length, 1, 'the pool accepts only one pending device flow');
  assert.match(notices[0], /Finish the current account sign-in/);
  actions.find(action => action.textContent === 'Close').onclick();
  assert.equal(dialogs[0].open, false);
  status.children[0].children[0].onclick();
  assert.equal(dialogs[0].open, true);
  assert.equal(flows.length, 1, 'closing and reopening the instructions keeps the same authorization');
  await timers.shift()();
  await click();
  assert.equal(status.children.length, 2, 'a new flow can start after the first completes');
  await timers.shift()();
  assert.deepEqual(checked.sort(), flows.sort());
  assert.equal(refreshed, 2);
  await click();
  statusUnavailable = true;
  now += 6000;
  await timers.shift()();
  assert.match(status.children[2].textContent, /sign-in expired/i);
  assert.equal(dialogs[2].open, false);
  await click();
  assert.equal(flows.length, 4, 'a failed final check does not prevent requesting a renewed code');
});

test('manual callback and simultaneous polling finalize a browser sign-in only once', async () => {
  const provider = await readFile(new URL('../public/providers.js', import.meta.url), 'utf8');
  let listener, finishCallback, refreshed = 0, closed = 0;
  const timers = [], fields = new Map();
  const context = {
    codexRoot: { querySelector: () => ({ append() {} }), addEventListener(_type, run) { listener = run; } },
    api: async route => {
      if (route.endsWith('/signin')) return { url: 'https://auth.openai.com/authorize', code: '', flowId: 'browser-1', method: 'browser' };
      if (route.endsWith('/signin-callback')) return await new Promise(resolve => { finishCallback = resolve; });
      if (route.endsWith('/signin-status')) return { status: 'success' };
      throw new Error('unexpected route');
    },
    userConfirm: async () => true, notify() {}, refreshModelPool: async () => { refreshed++; },
    setTimeout(fn) { timers.push(fn); return timers.length; }, clearTimeout() {},
    document: { createElement(kind) {
      if (kind === 'dialog') return { isConnected: true, showModal() {}, close() { closed++; }, setAttribute() {},
        querySelector(selector) {
          if (selector === '.codex-auth-actions') return { append() {} };
          if (selector === '[data-auth-code]') return null;
          if (!fields.has(selector)) fields.set(selector, { value: '' });
          return fields.get(selector);
        } };
      return { append() {} };
    } },
  };
  vm.runInNewContext(provider.slice(provider.indexOf('let activeCodexDeviceSignIn')), context);
  await listener({ target: { closest: () => ({ dataset: { codexSignin: '', signinMethod: 'browser' } }) } });
  fields.set('[data-auth-callback]', { value: 'http://localhost:1455/auth/callback?code=fixture&state=fixture' });
  const submitting = fields.get('[data-submit-callback]').onclick();
  await timers.shift()();
  finishCallback({ status: 'success' });
  await submitting;
  assert.equal(refreshed, 1);
  assert.equal(closed, 1);
  assert.equal(fields.get('[data-auth-callback]').value, '');
});

test('two Chromium windows resume, expire, and complete a shared Codex device sign-in', {
  skip: process.env.HEXIGRID_NATIVE_BROWSER_TEST !== '1',
}, async t => {
  const temp = await realpath(tmpdir());
  const profile = await mkdtemp(path.join(temp, 'hexigrid-codex-device-'));
  const electron = fileURLToPath(new URL(process.platform === 'win32'
    ? '../node_modules/electron/dist/electron.exe' : '../node_modules/electron/dist/electron', import.meta.url));
  try {
    const fixture = fileURLToPath(new URL('./fixtures/codex-device-windows.cjs', import.meta.url));
    const child = spawn(electron, [fixture], { windowsHide: true,
      env: { ...process.env, HEXIGRID_CODEX_DEVICE_TEST_PROFILE: profile } });
    t.diagnostic(`Electron PID ${child.pid}, disposable profile ${profile}`);
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
    const result = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) => resolve({ code, signal }));
    });
    assert.deepEqual(result, { code: 0, signal: null }, output);
    t.diagnostic(output.trim());
  } finally {
    if (path.dirname(await realpath(profile)) === temp) await rm(profile, { recursive: true, maxRetries: 5, retryDelay: 150 });
  }
});
