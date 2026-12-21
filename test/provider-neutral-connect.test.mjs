import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const providerSource = await readFile(new URL('../public/providers.js', import.meta.url), 'utf8');

function signInFixture(overrides) {
  const code = providerSource.slice(providerSource.indexOf('const accountSignIns ='), providerSource.indexOf('function updateProviderSubmitState'));
  const panel = { hidden: true, scrollIntoView() {} };
  const status = { parentElement: panel, textContent: '' };
  const element = () => ({ classList: { toggle() {} }, focus() {}, removeAttribute(key) { delete this[key]; }, click() {} });
  const elements = new Map();
  const document = { hidden: true, querySelector(selector) {
    if (selector === '#chatGPTConnectionStatus') return status;
    if (!elements.has(selector)) elements.set(selector, element());
    return elements.get(selector);
  }, querySelectorAll() { return []; } };
  const context = vm.createContext({ document, URL, window: {}, notify() {},
    accountServices: {
      grok: { name: 'Grok', view: 'connect-grok', origin: 'https://accounts.x.ai', device: true },
      chatgpt: { name: 'ChatGPT', view: 'connect-openai', origin: 'https://auth.openai.com', path: '/api/accounts/authorize' }
    }, activeConnectionPage: { view: 'connect-grok' }, activeProviderKind: 'account', ...overrides });
  vm.runInContext(code, context);
  return { context, document, panel, status };
}

test('Android device sign-in polls after returning from the browser and retains a terminal error', async () => {
  const polls = [];
  const copied = [];
  let waits = 0;
  const button = {};
  const { context, document, panel, status } = signInFixture({ isStandaloneBrowser: () => true,
    async copyPlainText(value) { copied.push(value); return true; },
    setTimeout(fn) { document.hidden = ++waits === 1; fn(); },
    async api(_url, options) {
      const { action } = JSON.parse(options.body);
      if (action === 'start') return { id: 'fixture-attempt', url: 'https://accounts.x.ai/activate', code: 'FIXTURE-123' };
      if (action === 'cancel') return { cancelled: true };
      polls.push(waits);
      if (polls.length === 1) {
        assert.equal(document.querySelector('#providerSignInCode').hidden, false);
        assert.match(status.textContent, /Authorize your Grok account in the browser/);
        await document.querySelector('[data-copy-provider-sign-in-code]').onclick();
        throw Object.assign(new Error('Network interrupted'), { code: 'PROVIDER_NETWORK_INTERRUPTED' });
      }
      throw new Error('Grok declined this authorization.');
    }
  });
  await context.startAccountConnection(button, 'grok');
  assert.deepEqual(polls, [2, 3]);
  assert.deepEqual(copied, ['FIXTURE-123']);
  assert.equal(document.querySelector('#providerSignInCode').hidden, true);
  assert.equal(document.querySelector('#providerSignInCodeValue').value, '');
  assert.equal(document.querySelector('[data-copy-provider-sign-in-code]').onclick, null);
  assert.equal(panel.hidden, false);
  assert.equal(status.textContent, 'Grok declined this authorization.');
  assert.equal(button.disabled, false);
});

test('switching account pages isolates each consent link and cancels the selected attempt only', async () => {
  const starts = new Map();
  const calls = [];
  const waiting = [];
  const { context, document, panel, status } = signInFixture({ isStandaloneBrowser: () => false,
    setTimeout(fn) { waiting.push(fn); },
    api(url, options) {
      const { action, id, providerId } = JSON.parse(options.body);
      calls.push({ url, action, id, providerId });
      if (action === 'start') return new Promise(resolve => starts.set(url, resolve));
      return Promise.resolve({});
    }
  });
  const link = document.querySelector('#chatGPTConsentLink');
  const code = document.querySelector('#providerSignInCodeValue');
  const select = (view, kind = 'account') => {
    context.activeConnectionPage = { view };
    context.activeProviderKind = kind;
    context.renderAccountSignIn();
  };
  const grokPath = '/api/providers/grok-signin';
  const chatGPTPath = '/api/providers/chatgpt-signin';
  const grok = context.startAccountConnection({}, 'grok', 'saved-grok-profile-route');
  starts.get(grokPath)({ id: 'grok-attempt', url: 'https://accounts.x.ai/activate', code: 'FIXTURE-123' });
  await new Promise(setImmediate);
  assert.equal(link.href, 'https://accounts.x.ai/activate');
  assert.equal(code.value, 'FIXTURE-123');
  select('connect-openai');
  assert.equal(panel.hidden, true);
  assert.equal(link.href, undefined);
  assert.equal(code.value, '');
  const chatgpt = context.startAccountConnection({}, 'chatgpt', 'saved-chatgpt-profile-route');
  await context.startAccountConnection({}, 'chatgpt');
  assert.equal(calls.filter(({ url }) => url === chatGPTPath).length, 1);
  assert.match(status.textContent, /Preparing ChatGPT/);
  context.cancelVisibleAccountSignIn();
  starts.get(chatGPTPath)({ id: 'chatgpt-attempt', url: 'https://auth.openai.com/api/accounts/authorize' });
  await chatgpt;
  assert.equal(panel.hidden, true);
  assert.equal(link.href, undefined);
  assert.deepEqual(calls.filter(({ action }) => action === 'cancel').map(({ url, id }) => [url, id]), [[chatGPTPath, 'chatgpt-attempt']]);
  select('connect-grok', 'api');
  assert.equal(panel.hidden, true);
  select('connect-grok');
  assert.equal(code.value, 'FIXTURE-123');
  assert.equal(link.href, 'https://accounts.x.ai/activate');
  context.cancelVisibleAccountSignIn();
  assert.equal(code.value, '');
  for (const resolve of waiting) resolve();
  await grok;
  assert.deepEqual(calls.filter(({ action }) => action === 'cancel').map(({ url, id }) => [url, id]), [[chatGPTPath, 'chatgpt-attempt'], [grokPath, 'grok-attempt']]);
  assert.deepEqual(calls.filter(({ action }) => action === 'start').map(({ providerId }) => providerId), ['saved-grok-profile-route', 'saved-chatgpt-profile-route']);
});

test('new agent form defaults to a provider-neutral local profile', async () => {
  const elements = new Map();
  const element = () => ({ value: '', textContent: '', innerHTML: '', checked: false, hidden: false, disabled: false, open: false, title: '', dataset: {},
    classList: { add() {}, remove() {}, toggle() {} }, contains() { return false; }, focus() {}, scrollIntoView() {}, insertAdjacentHTML() {} });
  const $ = selector => { if (!elements.has(selector)) elements.set(selector, element()); return elements.get(selector); };
  const source = await readFile(new URL('../public/agent-ui.js', import.meta.url), 'utf8');
  const context = vm.createContext({ $, state: { data: { agentLinks: [], providers: [], settings: { model: 'default' } } },
    document: { addEventListener() {}, body: { classList: { add() {}, remove() {} } } },
    window: { HexiGridViewRenderers: {} }, URL: { revokeObjectURL() {} },
    agent: () => null, agentListLabel: item => item.name, modelOptions: () => '', modelInfo: () => null, availableModels: () => [], isHostBrowser: () => true,
    renderAgentPhoto() {}, escapeHtml: value => String(value),
  });
  vm.runInContext(source, context);
  vm.runInContext('renderAgentPhoto = () => {}', context);
  context.openAgentModal();
  assert.equal($('#transport').value, 'local-opencode');
  assert.equal($('#agentConnectionSummary').textContent, 'Agent created in HexiGrid');
  assert.equal($('#agentLearnFromConversations').checked, true);
});

test('AI connection choices do not recommend one vendor over local routes', async () => {
  const source = await readFile(new URL('../public/providers.js', import.meta.url), 'utf8');
  new vm.Script(source);
  assert.doesNotMatch(source, /OpenCode Zen · recommended|Recommended first cloud option/i);
  assert.match(source, /<strong>AI account on this computer<\/strong>/);
  assert.match(source, /<strong>API key<\/strong>/);
  assert.match(source, /<select id="providerPreset"><option value="" selected disabled>Choose an API provider<\/option>/);
  assert.match(source, /Choose a local model app/);
  assert.match(source, /Choose an API provider/);
  assert.match(source, /Zen API requests can cost money.*free OpenCode chat, choose OpenCode CLI/);
  assert.match(source, /Connecting a key will not select a paid model/);
  assert.match(source, /<strong>Local model app<\/strong>/);
  assert.match(source, /<strong>This device<\/strong>/);
  const shell = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(shell, /<button class="connection-pill"[^>]*data-view="providers"[^>]*aria-label="Open AI connections to choose a model"/);
  assert.doesNotMatch(source, /phone-app|phoneAppPanel|HexiGridAndroidAgentApps/);
  assert.match(source, /querySelectorAll\('\[data-connection-kind\]:not\(\.hidden\)'\)/);
});

test('a retired connection offers Link pairing and disconnection without model actions', () => {
  const start = providerSource.indexOf('  const providers = saved.map((p) => {');
  const end = providerSource.indexOf('  const rows = new Map(saved.map', start);
  const [html] = vm.runInNewContext(providerSource.slice(start, end) + '\nproviders', {
    saved: [{ id: 'old', name: 'Old connection', retired: true }], escapeHtml: String
  });
  assert.match(html, /data-provider-pair="muse"/);
  assert.match(html, /data-provider-pair="ilands"/);
  assert.match(html, /data-provider-remove="old"/);
  assert.doesNotMatch(html, /data-provider-(assign|test|key)/);
});

test('Android offers Muse and iLands through Link without a model or app setup route', async () => {
  const previous = globalThis.window;
  globalThis.window = { HexiGridAndroidProviderHttp: {} };
  try {
    const { agentPairingOptions, connectionProviderGroups } = await import('../public/workspace-navigation.mjs?android');
    const views = connectionProviderGroups.flatMap(group => group.views);
    const section = providerSource.slice(providerSource.indexOf('    const nativeIlands = item.privatePairing'),
      providerSource.indexOf("  } else if (item.view === 'connect-gemini')"));
    for (const [view, platform, chat] of [['connect-muse', 'muse', 'Muse'], ['connect-ilanders', 'ilands', 'iLands']]) {
      const item = views.find(option => option.view === view);
      assert.equal(item.privatePairing, platform);
      assert.ok(agentPairingOptions.includes(item));
      assert.equal(item.kind || item.preset || item.harness, undefined);
      const extra = {};
      vm.runInNewContext(section, { extra, item, window, isStandaloneBrowser: () => true });
      assert.ok(extra.innerHTML.includes(`data-provider-pair="${platform}">Pair Link`));
      assert.ok(extra.innerHTML.includes(`private ${chat} chat`));
      assert.match(extra.innerHTML, /Allow profile sync to receive memories and files.*Source coverage/);
    }
    assert.ok(!views.some(item => item.kind === 'phone-app'));
  } finally {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  }
});

test('the model picker ignores retired app records and keeps working models on mixed connections', async () => {
  const device = { name: 'This device', enabled: true, kind: 'browser-webllm', local: true };
  const data = { settings: { modelPolicy: 'all-models' }, providers: [
    { ...device, id: 'old', retired: true, modelIds: ['stale'] },
    { ...device, id: 'mixed', modelIds: ['meta-ai-app', 'alias', 'flagged', 'tiny'],
      modelMeta: [{ model_id: 'alias', kind: 'android-app' }, { id: 'flagged', androidApp: true }, { id: 'tiny', label: 'Tiny' }] },
    { id: 'api', name: 'API', enabled: true, hasKey: true, kind: 'browser-cloud', modelIds: ['meta-ai-app'] }
  ], modelCatalog: [{ id: 'saved-app', androidApp: true }, { id: 'provider:old:meta-ai-app', browser: true }] };
  const context = vm.createContext({ state: { data }, escapeHtml: String });
  context.window = context;
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  vm.runInContext(app.slice(app.indexOf('function providerUsesAccountSignIn('), app.indexOf('function activeRoom(')), context);
  for (const file of ['model-cost-policy.js', 'model-selection.js']) {
    vm.runInContext(await readFile(new URL(`../public/${file}`, import.meta.url), 'utf8'), context);
  }
  assert.deepEqual(Array.from(context.availableModels(), item => item.id), ['provider:mixed:tiny', 'provider:api:meta-ai-app']);
  assert.equal(context.modelInfo('provider:mixed:meta-ai-app'), undefined);
  assert.equal(context.modelInfo('provider:mixed:tiny').label, 'This device / Tiny');
  assert.doesNotMatch(context.fallbackModelOptions(), /provider:mixed:|saved-app/);
});

test('provider connect stays disabled until required fields and API key are present', async () => {
  const source = await readFile(new URL('../public/providers.js', import.meta.url), 'utf8');
  const start = source.indexOf('function updateProviderSubmitState() {');
  const end = source.indexOf('\nfunction renderProviders()', start);
  assert.ok(start >= 0 && end > start, 'provider form state helpers exist');
  const elements = new Map();
  let formIsValid = true;
  const element = () => ({ value: '', textContent: '', innerHTML: '', disabled: false, open: false, firstChild: { textContent: '' } });
  const form = { checkValidity: () => formIsValid };
  elements.set('#providerForm', form);
  const context = vm.createContext({
    URL,
    document: { querySelector(selector) { if (!elements.has(selector)) elements.set(selector, element()); return elements.get(selector); } },
    providerPresets: {
      openai: { name: 'OpenAI', address: 'https://api.openai.com/v1', style: 'openai-responses', key: 'Paste key', hint: 'Choose OpenAI', guide: 'openai' },
      ollama: { name: 'Ollama', address: 'http://127.0.0.1:11434/v1', style: 'openai-chat', key: 'Usually blank', hint: 'Start Ollama', guide: 'ollama' },
      custom: { name: 'Compatible API', address: '', style: 'openai-chat', key: 'If required', hint: 'Set details', guide: 'compatibleApi' }
    },
    providerKeyRequired: address => String(address).includes('api.openai.com')
  });
  vm.runInContext(source.slice(start, end), context);
  const get = selector => { if (!elements.has(selector)) elements.set(selector, element()); return elements.get(selector); };
  get('#providerPreset').value = 'openai';
  get('#providerAddress').value = 'https://api.openai.com/v1';
  context.updateProviderSubmitState();
  assert.equal(get('#providerForm button[type="submit"]').disabled, true, 'a key-required provider cannot be submitted with a blank key');
  get('#providerKey').value = 'test-placeholder';
  context.updateProviderSubmitState();
  assert.equal(get('#providerForm button[type="submit"]').disabled, false, 'a valid key enables the connection action');
  get('#providerKey').value = '   ';
  context.updateProviderSubmitState();
  assert.equal(get('#providerForm button[type="submit"]').disabled, true, 'whitespace does not count as a key');

  get('#providerPreset').value = 'ollama';
  get('#providerAddress').value = 'http://127.0.0.1:11434/v1';
  get('#providerKey').value = '';
  context.updateProviderSubmitState();
  assert.equal(get('#providerForm button[type="submit"]').disabled, false, 'a local model app does not require a cloud key');

  get('#providerPreset').value = 'custom';
  formIsValid = false;
  context.updateProviderSubmitState();
  assert.equal(get('#providerForm button[type="submit"]').disabled, true, 'custom providers wait for their required name and address');
});

test('on-device readiness reports WebGPU separately from model memory fit', async () => {
  const source = await readFile(new URL('../public/providers.js', import.meta.url), 'utf8');
  assert.match(source, /WebGPU is available\. Start with a lower-resource chat model; device memory and speed still vary\./);
  assert.doesNotMatch(source, /models can run in this browser/i);
});

test('on-device model picker starts small, sorts by memory, and searches chat models only', async () => {
  const source = await readFile(new URL('../public/providers.js', import.meta.url), 'utf8');
  const start = source.indexOf('function onDeviceChatModels(');
  const end = source.indexOf('\nasync function refreshOnDeviceCache(', start);
  assert.ok(start >= 0 && end > start, 'the on-device model picker functions exist');
  const elements = new Map();
  const element = () => ({ value: '', className: '', textContent: '', innerHTML: '', disabled: false });
  const models = Array.from({ length: 12 }, (_, index) => ({
    id: `chat-${index}`, label: `Chat model ${index}`, vramRequiredMB: 100 + index * 10, lowResource: index < 10
  }));
  models.push({ id: 'snowflake-embed', label: 'Snowflake embedding model', vramRequiredMB: 20, lowResource: true });
  models.push({ id: 'SmolLM2-360M-Instruct-q4f16_1-MLC', label: 'SmolLM2 360M Instruct q4f16_1', vramRequiredMB: 376.06, lowResource: true });
  const context = vm.createContext({
    document: { querySelector(selector) { if (!elements.has(selector)) elements.set(selector, element()); return elements.get(selector); } },
    onDeviceCatalog: { capabilities: { supported: true }, models, selected: '', cache: { modelId: '', status: 'unknown' } },
    onDeviceSetupPending: false,
    useNativeModelSetup: () => false,
    escapeHtml: value => String(value)
  });
  vm.runInContext(source.slice(start, end), context);
  context.renderOnDeviceCatalog();
  const select = elements.get('#onDeviceModel');
  assert.equal((select.innerHTML.match(/<option/g) || []).length, 8, 'the initial phone picker stays short');
  assert.match(select.value, /^chat-/);
  assert.doesNotMatch(select.innerHTML, /embedding/i);

  elements.get('#onDeviceModelSearch').value = '360M';
  context.renderOnDeviceCatalog();
  assert.equal((select.innerHTML.match(/<option/g) || []).length, 1);
  assert.equal(select.value, '');
  assert.match(elements.get('#onDeviceModelChoices').textContent, /1 matching chat model/);
});

test('on-device connection actions stack cleanly on phone widths', async () => {
  const providers = await readFile(new URL('../public/providers.js', import.meta.url), 'utf8');
  const styles = await readFile(new URL('../public/identity.css', import.meta.url), 'utf8');
  assert.match(providers, /id="onDeviceModelSearch" type="search"/);
  assert.match(providers, /Smaller models use less storage and memory, but may follow complex instructions less reliably/);
  assert.match(styles, /@media\(max-width:650px\)\s*\{\s*#onDevicePanel \.form-actions \{ display:grid; grid-template-columns:minmax\(0,1fr\)/);
  assert.match(styles, /#onDevicePanel \.form-actions button \{ width:100%; min-height:48px/);
});

test('provider choices use a compact two-column phone layout', async () => {
  const styles = await readFile(new URL('../public/identity.css', import.meta.url), 'utf8');
  assert.match(styles, /@media\(max-width:760px\)\{\.connection-kind\{flex-basis:calc\(50% - 5px\)/);
  assert.match(styles, /\.connection-kind\{[^}]*grid-template-columns:32px minmax\(0,1fr\);min-height:112px/);
});

test('Remove download stays disabled until the selected model is cached', async () => {
  const source = await readFile(new URL('../public/providers.js', import.meta.url), 'utf8');
  const start = source.indexOf('function onDeviceChatModels(');
  const end = source.indexOf('\nasync function refreshOnDeviceCache(', start);
  assert.ok(start >= 0 && end > start, 'the on-device catalog renderer exists');
  const elements = new Map();
  const element = () => ({ value: '', className: '', textContent: '', innerHTML: '', disabled: false });
  const context = vm.createContext({
    document: { querySelector(selector) { if (!elements.has(selector)) elements.set(selector, element()); return elements.get(selector); } },
    onDeviceCatalog: { capabilities: { supported: true }, models: [{ id: 'tiny-model', label: 'Tiny model', vramRequiredMB: 256, lowResource: true }, { id: 'another-model', label: 'Another model', vramRequiredMB: 512, lowResource: true }], selected: 'tiny-model', cache: { modelId: 'tiny-model', status: 'empty' } },
    onDeviceSetupPending: false,
    useNativeModelSetup: () => false,
    escapeHtml: value => String(value)
  });
  vm.runInContext(source.slice(start, end), context);
  context.renderOnDeviceCatalog();
  assert.equal(elements.get('[data-on-device-clear]').disabled, true);
  assert.match(elements.get('#onDeviceModelInfo').innerHTML, /No downloaded files yet/);

  context.onDeviceCatalog.cache.status = 'cached';
  context.renderOnDeviceCatalog();
  assert.equal(elements.get('[data-on-device-clear]').disabled, false);
  assert.match(elements.get('#onDeviceModelInfo').innerHTML, /already saved on this device/);

  context.onDeviceCatalog.selected = 'another-model';
  context.renderOnDeviceCatalog();
  assert.equal(elements.get('[data-on-device-clear]').disabled, true);
});

test('Pair an existing agent opens and focuses the existing invitation form', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /data-action="open-agent-link-invite"[\s\S]*?<strong>Pair an existing agent<\/strong>/);
  const setup = html.slice(html.indexOf('<section id="view-setup"'), html.indexOf('</section>', html.indexOf('<section id="view-setup"')) + 10);
  assert.match(setup, /Connect your agents, models, and devices[\s\S]*?Pair an existing agent/);
  assert.match(setup, /data-action="open-agent-link-invite">Pair an existing agent<\/button>/);
  assert.doesNotMatch(setup, /connection-card featured/);
  const integrations = await readFile(new URL('../public/integrations.js', import.meta.url), 'utf8');
  assert.match(integrations, /<form id="desktopBridgeForm"/);
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /Open Manage AI connections to sign in to a provider, add an API key or set up a local model/);
  const start = app.indexOf('function openAgentLinkInvite() {');
  const end = app.indexOf('\n}', start);
  assert.ok(start >= 0 && end > start, 'the pair action has a dedicated navigation helper');
  const events = [];
  const context = vm.createContext({
    continueConnectAction: () => events.push('close'),
    closeConnectModal: () => events.push('close'),
    showView: view => events.push(`view:${view}`),
    setTimeout: (callback, delay) => { assert.equal(delay, 0); callback(); },
    window: { HexiGridOpenAgentInvitation() { events.push('scroll:start'); } }
  });
  vm.runInContext(app.slice(start, end + 2), context);
  context.openAgentLinkInvite();
  assert.deepEqual(events, ['close', 'view:integrations', 'scroll:start']);
  events.length = 0;
  context.window.HexiGridAndroidProviderHttp = {};
  context.window.HexiGridOpenAgentInvitation = () => events.push('scroll:start');
  context.openAgentLinkInvite();
  assert.deepEqual(events, ['close', 'view:integrations', 'scroll:start'], 'the existing Companion invitation action remains available on mobile');
});
