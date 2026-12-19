import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

test('explicit Google sign-in opens the account chooser and reports a rejected account', async () => {
  const elements = new Map();
  const handlers = new Map();
  const element = selector => {
    if (!elements.has(selector)) elements.set(selector, {
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } }, setAttribute() {},
      addEventListener(type, handler) { handlers.set(`${selector}:${type}`, handler); }
    });
    return elements.get(selector);
  };
  let connectOptions;
  const context = vm.createContext({
    document: { querySelector: element, body: element('body') },
    isStandaloneBrowser: () => false,
    api: async () => ({ configured: true, googleLinked: true, authenticated: true }),
    refresh: async () => {}, notify: message => { throw new Error(message); },
    window: {
      HexiGridGoogle: {},
      connectHexiGridGoogle: async options => {
        connectOptions = options;
        throw new Error('That Google account is not the owner linked to this workspace.');
      }
    }
  });
  vm.runInContext(await readFile(new URL('../public/auth-ui.js', import.meta.url), 'utf8'), context);
  await context.window.checkWorkspaceAuth();
  await handlers.get('#authGoogle:click')();
  assert.equal(connectOptions.unlock, true);
  assert.equal(connectOptions.force, true, 'manual sign-in must not silently reuse a rejected cached account');
  assert.match(element('#authFeedback').textContent, /not the owner/);
  assert.equal(element('#authGoogle').disabled, false);
});

test('first Google sign-in checks for an existing synced workspace after account selection', async () => {
  const element = () => ({
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, setAttribute() {}, addEventListener() {}
  });
  const account = { uid: 'workspace-owner' };
  const steps = [];
  const context = vm.createContext({
    document: { querySelector: element, body: element() },
    isStandaloneBrowser: () => false,
    api: async () => ({ configured: false, authenticated: false, canOpenGoogleWorkspace: false }),
    refresh: async () => {
      steps.push('reload signed-in state');
      context.api = async () => ({ configured: true, authenticated: true, googleLinked: true });
      return context.window.checkWorkspaceAuth();
    },
    applyWorkspaceTheme() {},
    window: {
      HexiGridGoogle: { current: () => account },
      restoreHexiGridGoogle: () => assert.fail('First bootstrap must keep the verified sign-in session'),
      connectHexiGridGoogle: async options => {
        assert.equal(options.openWorkspace, true);
        steps.push('sign in');
        return account;
      },
      finishHexiGridGoogleSetup: async (actual, options) => {
        assert.equal(actual, account);
        assert.equal(options.workspaceSignIn, true);
        steps.push('open encrypted workspace');
        return true;
      }
    }
  });
  vm.runInContext(await readFile(new URL('../public/auth-ui.js', import.meta.url), 'utf8'), context);
  await context.window.checkWorkspaceAuth();
  await context.submitGoogleAuth(element());
  assert.deepEqual(steps, ['sign in', 'reload signed-in state', 'open encrypted workspace']);
  steps.length = 0;
  context.refresh = async () => { steps.push('reload signed-in state'); return true; };
  delete context.window.restoreHexiGridGoogle;
  context.api = async () => ({ configured: true, authenticated: false, googleLinked: true, canOpenGoogleWorkspace: false });
  context.window.connectHexiGridGoogle = async () => { steps.push('returning owner'); return account; };
  await context.window.checkWorkspaceAuth();
  await context.submitGoogleAuth(element());
  assert.deepEqual(steps, ['returning owner', 'reload signed-in state', 'open encrypted workspace']);
});

test('the unlock screen offers recovery only when the hosting workspace supports it', async () => {
  const elements = new Map();
  const element = selector => {
    if (!elements.has(selector)) elements.set(selector, {
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } }, addEventListener() {}
    });
    return elements.get(selector);
  };
  let standalone = false;
  let status = { configured: true, authenticated: false, recoveryAvailable: false };
  const context = vm.createContext({
    document: { querySelector: element, body: element('body') }, window: {},
    isStandaloneBrowser: () => standalone, api: async () => status
  });
  vm.runInContext(await readFile(new URL('../public/auth-ui.js', import.meta.url), 'utf8'), context);
  const button = element('#authRecover');
  await context.window.checkWorkspaceAuth();
  assert.equal(button.hidden, true);
  status = { ...status, recoveryAvailable: true };
  await context.window.checkWorkspaceAuth();
  assert.equal(button.hidden, false);
  context.window.showAuthGate(true);
  assert.equal(button.hidden, true);
  standalone = true;
  await context.window.checkWorkspaceAuth();
  assert.equal(button.hidden, true);
});

test('Android sign-out still offers a local workspace before any local vault exists', async () => {
  const controls = new Map(), listeners = new Map();
  const element = selector => {
    if (!controls.has(selector)) {
      const classes = new Set();
      controls.set(selector, { value: '', classList: {
        add: value => classes.add(value), remove: value => classes.delete(value), contains: value => classes.has(value),
        toggle(value, enabled) { if (enabled) classes.add(value); else classes.delete(value); },
      }, addEventListener(type, listener) { listeners.set(`${selector}:${type}`, listener); } });
    }
    return controls.get(selector);
  };
  let requests = [];
  let localWorkspaceAvailable = false;
  const context = vm.createContext({
    document: { querySelector: element, body: element('body') }, isStandaloneBrowser: () => true,
    window: { HexiGridGoogle: { native: true, available: () => true }, HexiGridPreferences: { getItem: () => 'yes' } },
    api: async (path, options) => {
      requests.push([path, options]);
      if (path === '/api/auth/status') return { googleWorkspace: true, configured: true, authenticated: false, localWorkspaceAvailable };
      assert.equal(path, '/api/auth/workspace');
      assert.equal(options.method, 'POST');
      assert.deepEqual(JSON.parse(options.body), { local: true });
      return { googleWorkspace: false, configured: false, authenticated: false };
    },
  });
  vm.runInContext(await readFile(new URL('../public/auth-ui.js', import.meta.url), 'utf8'), context);
  await context.window.checkWorkspaceAuth();
  const switchMode = element('#authSwitch');
  assert.equal(switchMode.classList.contains('hidden'), false);
  assert.equal(switchMode.textContent, 'Create a local workspace');
  await listeners.get('#authSwitch:click')();
  assert.equal(element('#authForm').classList.contains('hidden'), false);
  assert.equal(element('#authTitle').textContent, 'Create your local passcode');
  assert.deepEqual(requests.map(([path]) => path), ['/api/auth/status', '/api/auth/workspace']);

  localWorkspaceAvailable = true;
  requests = [];
  await context.window.checkWorkspaceAuth();
  assert.equal(switchMode.textContent, 'Open local workspace');
  assert.equal(requests.length, 1);
});

test('Google-only sign-in feedback remains outside the hidden passcode form', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const formStart = html.indexOf('<form id="authForm">');
  const formEnd = html.indexOf('</form>', formStart);
  const feedback = html.indexOf('id="authFeedback"', formStart);
  const nextNavigation = html.indexOf('<nav ', formEnd);
  assert.ok(formStart >= 0 && formEnd > formStart);
  assert.ok(feedback > formEnd && feedback < nextNavigation, 'errors must stay visible when Google-only mode hides the form');
});

test('workspace boot and reconnect wait for Google restoration before prompting for a passcode', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const auth = await readFile(new URL('../public/auth-ui.js', import.meta.url), 'utf8');
  const elements = new Map();
  const element = selector => {
    if (!elements.has(selector)) {
      const classes = new Set(['hidden']);
      elements.set(selector, { classList: {
        add: value => classes.add(value), remove: value => classes.delete(value), contains: value => classes.has(value),
        toggle(value, force) { if (force) classes.add(value); else classes.delete(value); }
      }, addEventListener() {} });
    }
    return elements.get(selector);
  };
  let online = false, authenticated = false, bootstrapReads = 0, rendered = 0;
  let startedRestoring, completeRestoration;
  const restoring = new Promise(resolve => { startedRestoring = resolve; });
  const restoration = new Promise(resolve => { completeRestoration = resolve; });
  const state = { data: null };
  const root = { dataset: { theme: 'aurora-dark' } };
  const connectivity = {
    status: 'online',
    markOnline() { this.status = 'online'; },
    markOffline() { this.status = 'offline'; },
    markVerifying() { this.status = 'verifying'; }
  };
  const context = vm.createContext({
    state, document: { querySelector: element, body: element('body'), documentElement: root }, $: element,
    $$: () => [], syncNeuralMapTheme() {},
    memoryLearningResumePending: true, isStandaloneBrowser: () => false,
    api: async path => {
      if (!online) throw new Error('Host unavailable');
      if (path === '/api/auth/status') return { configured: true, googleLinked: true, localPasscode: false, authenticated };
      bootstrapReads++;
      if (!authenticated) throw Object.assign(new Error('Sign in'), { status: 401, body: { authRequired: true } });
      return { rooms: [], settings: { setupAcknowledged: true, auth: { googleLinked: true }, workspaceTheme: 'parchment' } };
    },
    activeRoom: () => true, renderAll() { rendered++; }, viewFromHash() {}, showView() {}, notify() {},
    startIncomingVoiceCallMonitor() {}, loadNetwork() {}, startRoomEvents() {}, connectDesktopWorkbench() {},
    window: { location: {}, HexiGridConnectivity: connectivity, HexiGridGoogle: {}, HexiGridPreferences: {
      getItem: () => 'cached-device-theme', resolveTheme: value => value || 'aurora-dark',
      setItem: () => assert.fail('Google workspace theme must stay account scoped'),
    }, restoreHexiGridGoogle() {
      startedRestoring();
      return restoration;
    } }
  });
  const theme = app.slice(app.indexOf('function workspaceUsesGoogleAccount()'), app.indexOf('async function chooseWorkspaceTheme('));
  context.getComputedStyle = () => ({ getPropertyValue: () => '' });
  context.document.querySelector = selector => selector.startsWith('meta') ? null : element(selector);
  vm.runInContext(auth + '\n' + theme + '\n' + app.slice(app.indexOf('async function refreshWorkspace()'), app.indexOf('document.addEventListener("click", async')), context);
  assert.equal(await context.refreshWorkspace(), false);
  assert.equal(connectivity.status, 'offline');

  online = true;
  const reconnect = context.refreshWorkspace();
  await restoring;
  assert.equal(connectivity.status, 'verifying');
  assert.equal(element('#authGate').classList.contains('hidden'), true);
  assert.equal(bootstrapReads, 0);
  assert.equal(root.dataset.theme, 'aurora-dark');
  authenticated = true;
  completeRestoration({ email: 'owner@example.test' });
  assert.equal(await reconnect, true);
  assert.equal(connectivity.status, 'online');
  assert.equal(rendered, 1);
  assert.equal(root.dataset.theme, 'parchment');

  authenticated = false;
  context.window.restoreHexiGridGoogle = async () => null;
  assert.equal(await context.refreshWorkspace(), false);
  assert.equal(connectivity.status, 'online');
  assert.equal(element('#authGate').classList.contains('hidden'), false);
  assert.equal(element('#authForm').classList.contains('hidden'), true);
  assert.equal(rendered, 1);
  assert.equal(root.dataset.theme, 'aurora-dark');
});

test('auth gate owns focus and composes an inert scope until it is dismissed', async () => {
  const elements = new Map();
  const calls = [];
  const bootCalls = [];
  let focused = '';
  let tabHandler;
  let reveal;
  const bootReady = new Promise(resolve => { reveal = resolve; });
  const visibleControls = ['#authPassword', '#authSubmit', '#authSwitch'].map(selector => ({
    selector,
    disabled: false,
    getClientRects: () => [{}],
    focus() { focused = selector; document.activeElement = this; }
  }));
  const element = selector => {
    if (!elements.has(selector)) {
      const classes = new Set();
      const target = {
        classList: {
          add: value => classes.add(value), remove: value => classes.delete(value),
          contains: value => classes.has(value),
          toggle(value, force) { if (force) classes.add(value); else classes.delete(value); }
        },
        attributes: new Map(),
        setAttribute(name, value) { this.attributes.set(name, value); },
        addEventListener(type, handler) { if (selector === '#authGate' && type === 'keydown') tabHandler = handler; },
        focus() { focused = selector; document.activeElement = this; },
        querySelectorAll() { return selector === '#authGate' ? visibleControls : []; },
        contains(active) { return visibleControls.includes(active); }
      };
      elements.set(selector, target);
    }
    return elements.get(selector);
  };
  const body = element('body');
  const document = { querySelector: element, getElementById: element, body, activeElement: null };
  const context = vm.createContext({
    document,
    isStandaloneBrowser: () => true,
    window: {
      HexiGridInertScopes: { set: (...args) => calls.push(args) },
      hexigridBoot: { dismissForAuth: () => { bootCalls.push('dismiss'); return bootReady; } }
    }
  });
  vm.runInContext(await readFile(new URL('../public/auth-ui.js', import.meta.url), 'utf8').then(source => source.slice(0, source.indexOf('async function initAuth()'))), context);

  context.window.showAuthGate(true);
  assert.equal(focused, '', 'focus cannot land while the boot layer hides the gate');
  assert.equal(element('#authGate').attributes.get('aria-hidden'), 'false');
  assert.deepEqual(calls.at(-1).slice(0, 2), ['auth', true]);
  assert.deepEqual(bootCalls, ['dismiss'], 'the auth gate dismisses the now-inert boot control');
  reveal();
  await bootReady;
  assert.equal(focused, '#authPassword');
  let prevented = false;
  tabHandler({ key: 'Tab', shiftKey: true, preventDefault() { prevented = true; } });
  assert.equal(prevented, true, 'Shift+Tab from the first control wraps inside the dialog');
  assert.equal(focused, '#authSwitch');
  tabHandler({ key: 'Tab', shiftKey: false, preventDefault() { prevented = true; } });
  assert.equal(focused, '#authPassword', 'Tab from the last control wraps to the first');
  context.window.hideAuthGate();
  assert.equal(element('#authGate').classList.contains('hidden'), true);
  assert.equal(element('#authGate').attributes.get('aria-hidden'), 'true');
  assert.deepEqual(calls.at(-1), ['auth', false]);
});
