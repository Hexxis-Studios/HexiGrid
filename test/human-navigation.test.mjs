import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

function refreshFixture(source, overrides) {
  const start = source.indexOf('function refresh(');
  const end = source.indexOf('\ndocument.addEventListener("click"', start);
  assert.ok(start >= 0 && end > start);
  const context = vm.createContext({
    workspaceRefreshInFlight: null, state: { data: null }, memoryLearningResumePending: false, memoryLearningResumeMessage: '',
    document: { body: { classList: { toggle() {} } }, querySelector: () => null },
    isStandaloneBrowser: () => false, activeRoom: () => true, renderAll() {}, loadNetwork: async () => {},
    googleSetupInProgress: false, applyWorkspaceTheme() {}, maybeShowOnboarding() {},
    startRoomEvents() {}, startIncomingVoiceCallMonitor() {}, connectDesktopWorkbench() {},
    viewFromHash: hash => hash === '#usage' ? 'usage' : 'room', showView() {}, notify() {}, ...overrides
  });
  vm.runInContext(source.slice(start, end), context);
  return context;
}

test('human destinations accept known hashes and reject arbitrary selectors', async () => {
  const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = source.indexOf('function viewFromHash(');
  const end = source.indexOf('\nfunction showView(', start);
  const context = vm.createContext({ document: { getElementById: id => ['view-room','view-overview','view-agents','view-memory','view-tasks'].includes(id) ? {} : null } });
  vm.runInContext(source.slice(start, end), context);
  for (const name of ['agents','memory','tasks']) assert.equal(context.viewFromHash(`#${name}`), name);
  assert.equal(context.viewFromHash(''), 'room', 'Chat is the default page');
  for (const hash of ['#missing', '#agents?delete=true', '#../settings', '#<script>']) assert.equal(context.viewFromHash(hash), 'room');
  const boundary = source.indexOf('    window.history.pushState(null', source.indexOf('function showView('));
  assert.match(source.slice(boundary, boundary + 100), /history\.pushState\(null, '', `#\$\{navigationView\}`\)/);
  assert.match(source, /addEventListener\('hashchange', \(\) => \{\s+if \(state\.data\) showView\(viewFromHash\(window\.location\.hash\), \{ updateHistory: false \}\)/);
});

test('delayed authentication restores the requested destination once without moving an active view', async () => {
  const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  let authChecks = 0, bootstrapReads = 0, destination = 'room';
  const history = [];
  let release;
  const restored = new Promise(resolve => { release = resolve; });
  const context = refreshFixture(source, {
    window: { location: { hash: '#usage' }, checkWorkspaceAuth: () => { authChecks++; return restored; } },
    api: async route => { assert.equal(route, '/api/bootstrap'); bootstrapReads++; return { settings: {} }; },
    showView: (view, options) => { destination = view; history.push(options.updateHistory); }
  });
  const opening = context.refresh();
  assert.equal(context.refresh(), opening);
  assert.equal(authChecks, 1);
  assert.equal(bootstrapReads, 0);
  assert.equal(destination, 'room');
  release(true);
  assert.equal(await opening, true);
  assert.equal(bootstrapReads, 1);
  assert.equal(destination, 'usage');
  assert.deepEqual(history, [false]);
  destination = 'memory';
  assert.equal(await context.refresh(), true); assert.equal(destination, 'memory'); assert.deepEqual(history, [false]);
});

test('changes committed while network status loads get one fresh snapshot after the earlier read', async () => {
  const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  let release, reads = 0;
  const loading = new Promise(resolve => { release = resolve; });
  const context = refreshFixture(source, {
    window: { checkWorkspaceAuth: async () => true },
    state: { data: { settings: {} } },
    api: async () => ({ settings: {}, backupRecovery: { localRollbackAvailable: ++reads === 1 } }),
    loadNetwork: () => loading
  });
  const before = context.refresh();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(context.state.data.backupRecovery.localRollbackAvailable, true);
  const undo = context.refresh({ afterWrite: true });
  const sync = context.refresh({ afterWrite: true });
  assert.equal(context.refresh(), before);
  release();
  assert.deepEqual(await Promise.all([before, undo, sync]), [true, true, true]);
  assert.equal(reads, 2);
  assert.equal(context.state.data.backupRecovery.localRollbackAvailable, false);
});

test('a healthy host stays online without opening the workspace when sign-in controls fail to load', async () => {
  const [source, html] = await Promise.all(['app.js', 'index.html'].map(file => readFile(new URL(`../public/${file}`, import.meta.url), 'utf8')));
  const authScript = html.indexOf('src="/auth-ui.js"');
  assert.ok(authScript >= 0 && authScript < html.indexOf('src="/app.js"'));
  const connectivity = [];
  const requests = [], notices = [];
  let reachable = true, renders = 0;
  const context = refreshFixture(source, {
    window: {
      location: { hash: '' },
      HexiGridConnectivity: { markVerifying: () => connectivity.push('verifying'), markOnline: () => connectivity.push('online'), markOffline: () => connectivity.push('offline') }
    },
    api: async route => {
      requests.push(route);
      if (!reachable) throw new Error('Host unavailable');
      return route === '/api/auth/status' ? { authenticated: false } : { settings: {} };
    },
    renderAll() { renders++; },
    notify: message => notices.push(message)
  });
  assert.equal(await context.refresh(), false);
  assert.deepEqual(connectivity, ['verifying', 'online']);
  assert.deepEqual(requests, ['/api/auth/status']);
  assert.equal(context.state.data, null);
  assert.equal(renders, 0);
  assert.match(notices[0], /Reload HexiGrid/);
  reachable = false;
  assert.equal(await context.refresh(), false);
  assert.equal(connectivity.at(-1), 'offline');
  reachable = true;
  context.window.checkWorkspaceAuth = async () => true;
  assert.equal(await context.refresh(), true);
  assert.equal(requests.at(-1), '/api/bootstrap');
  assert.equal(renders, 1);
  assert.equal(connectivity.at(-1), 'online');
});
