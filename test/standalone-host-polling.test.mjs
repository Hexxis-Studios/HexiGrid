import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';

const source = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const app = source('public/app.js');
const integrations = source('public/integrations.js');
const providers = source('public/providers.js');

function section(text, first, next) {
  const start = text.indexOf(first);
  const end = text.indexOf(next, start + first.length);
  assert.ok(start >= 0 && end > start, first);
  return text.slice(start, end);
}

test('a local URL identifies a computer host only when a server owns this workspace', () => {
  const window = new EventTarget();
  const context = createContext({ window, location: { hostname: 'localhost' } });
  runInContext(source('public/standalone-runtime.js'), context);
  runInContext(section(app, 'const isHostBrowser =', 'function protectHostOnlyControls'), context);
  const host = () => runInContext('isHostBrowser()', context);
  assert.equal(host(), true);
  context.location.hostname = 'workspace.example';
  assert.equal(host(), false);
  context.location.hostname = '127.0.0.1';
  assert.equal(host(), true);
  window.HexiGridStandalone.activate();
  assert.equal(host(), false);
  context.location.hostname = 'localhost';
  assert.equal(host(), false);
});

test('standalone phone skips desktop polling on workspace refresh, return and synchronized pool profiles', async () => {
  const requests = [];
  const window = new EventTarget();
  const document = new EventTarget();
  const context = createContext({
    window, document, clearTimeout,
    state: { data: { agents: [{ codexPoolAccountId: 'account-on-pc' }] } },
    api(path) { requests.push(path); throw Error('Unexpected host request'); }
  });
  runInContext(source('mobile-android/android-provider-http.js'), context);
  runInContext(source('public/standalone-runtime.js'), context);
  window.HexiGridStandalone.activate();
  runInContext([
    section(app, 'const isStandaloneBrowser =', 'function protectHostOnlyControls'),
    section(app, 'let incomingVoiceCallPollTimer', 'const codexDeliveryReview'),
    section(app, 'async function refreshIncomingVoiceCall()', 'async function userConfirm'),
    section(integrations, 'const standaloneAndroidIntegrations =', 'if (standaloneAndroidIntegrations)'),
    section(integrations, 'let sessionRecords =', 'function renderSessionSecurity'),
    section(integrations, 'function renderDesktopBridge()', 'async function renderHexiSpaceLinks'),
    'let poolStatusTimer, poolRefreshTimer;',
    section(providers, 'async function refreshSharedPoolStatuses()', 'let poolAgentLabelsPending'),
    section(providers, 'async function refreshModelPool(', 'async function refreshCodexWorkspaces(')
  ].join('\n'), context);
  context.startIncomingVoiceCallMonitor();
  window.dispatchEvent(new Event('pageshow'));
  document.dispatchEvent(new Event('visibilitychange'));
  context.renderDesktopBridge();
  await Promise.all([context.loadSessions(), context.refreshSharedPoolStatuses(), context.refreshModelPool()]);
  assert.equal(runInContext('incomingVoiceCallPollTimer', context), 0);
  assert.deepEqual(requests, []);
});
