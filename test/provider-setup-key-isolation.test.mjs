import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { createServer } from 'node:http';

const source = await readFile(new URL('../public/providers.js', import.meta.url), 'utf8');
const apply = source.slice(source.indexOf('let activeProviderKind'), source.indexOf('\nfunction renderProviders()'));
const change = source.slice(source.indexOf('function providerDestinationChanged()'), source.indexOf("\ndocument.querySelector('#providerAddress').addEventListener"));
const submit = source.slice(source.indexOf('let providerFormSaving = false;'), source.indexOf("\ndocument.addEventListener('click',async(event)=>"));

function fixture(overrides = {}) {
  const fields = new Map();
  const controls = [{ disabled: false }, { disabled: true }];
  let submitForm;
  const field = id => {
    if (!fields.has(id)) fields.set(id, { value: '', checked: false, firstChild: {}, parentElement: {}, open: false,
      classList: { toggle() {} }, closest: () => ({}), removeAttribute(name) { delete this[name]; } });
    return fields.get(id);
  };
  fields.set('#providerForm', { ...field('#providerForm'), checkValidity: () => true, querySelectorAll: () => controls,
    addEventListener(event, handler) { assert.equal(event, 'submit'); submitForm = handler; } });
  const calls = [];
  const context = { document: { querySelector: field, querySelectorAll: () => [] }, URL, window: {},
    providerPresets: { a: { name: 'A', address: 'https://a.example/v1', style: 'openai-chat' }, b: { name: 'B', address: 'https://b.example/v1', style: 'openai-chat' } },
    providerKeyRequired: () => false, isHostBrowser: () => true, isStandaloneBrowser: () => false, refresh: async () => {},
    api: async (route, request) => { calls.push({ route, request }); return { provider: { modelIds: ['qa-model'] } }; }, ...overrides
  };
  vm.runInNewContext(`${apply}\n${change}\n${submit}`, context);
  const choose = preset => { field('#providerPreset').value = preset; context.applyProviderPreset(); };
  const typeKey = (key = 'synthetic-key') => { field('#providerKey').value = key; context.bindProviderKeyDestination(); };
  return { field, context, controls, calls, choose, typeKey, submit: () => submitForm({ preventDefault() {} }) };
}

test('reselecting the same service keeps its custom endpoint and key, and a new service clears the key', () => {
  const f = fixture();
  f.context.setConnectionKind('api');
  f.choose('a');
  f.field('#providerAddress').value = 'https://a.example/custom/v1';
  f.field('#providerName').value = 'My label';
  f.typeKey();
  f.choose('a');
  f.context.setConnectionKind('api');
  assert.equal(f.field('#providerKey').value, 'synthetic-key');
  assert.equal(f.field('#providerAddress').value, 'https://a.example/custom/v1');
  assert.equal(f.field('#providerName').value, 'My label');
  f.choose('b');
  assert.equal(f.field('#providerKey').value, '');
  assert.equal(f.field('#providerAddress').value, 'https://b.example/v1');
});

test('reselecting Gemini preserves edits and changing providers clears the entire draft', async () => {
  const presets = source.slice(source.indexOf('const providerPresets ='), source.indexOf('const onDeviceCatalog ='));
  const providerPresets = vm.runInNewContext(`${presets}\nproviderPresets`);
  const f = fixture({ providerPresets });
  f.choose('google');
  const values = { providerModels: 'gemini-test', providerMaxInputTokens: '4096', providerMaxOutputTokens: '512' };
  const flags = ['providerImages', 'providerSpeech', 'providerRealtime'];
  for (const [id, value] of Object.entries(values)) f.field('#' + id).value = value;
  for (const id of flags) f.field('#' + id).checked = true;
  f.typeKey();
  f.choose('google');
  assert.equal(f.field('#providerKey').value, 'synthetic-key');
  for (const [id, value] of Object.entries(values)) assert.equal(f.field('#' + id).value, value, id);
  for (const id of flags) assert.equal(f.field('#' + id).checked, true, id);

  f.choose('anthropic');
  assert.equal(f.field('#providerKey').value, '');
  for (const id of Object.keys(values)) assert.equal(f.field('#' + id).value, '', id);
  for (const id of flags) assert.equal(f.field('#' + id).checked, false, id);
  f.typeKey('new-key');
  await f.submit();
  const { name, address, style } = providerPresets.anthropic;
  assert.deepEqual(JSON.parse(f.calls[0].request.body), {
    name, baseUrl: address, apiStyle: style, apiKey: 'new-key', models: '', capabilities: ['chat']
  });
});

test('switching presets clears the previous credential even if the edited endpoint matches', () => {
  const f = fixture();
  f.choose('a');
  f.field('#providerAddress').value = 'https://b.example/v1';
  f.typeKey();
  f.choose('b');
  assert.equal(f.field('#providerKey').value, '');
});

test('an unselected service clears prior details and stays inert on submit', async () => {
  const f = fixture();
  f.choose('a');
  f.typeKey();
  f.field('#providerForm .advanced-settings').open = true;
  f.choose('');
  for (const selector of ['#providerKey', '#providerName', '#providerAddress']) assert.equal(f.field(selector).value, '');
  assert.equal(f.field('#providerForm button[type="submit"]').disabled, true);
  assert.match(f.field('#providerHint').textContent, /Choose a service/);
  assert.equal(f.field('#providerForm .advanced-settings').open, false);
  await f.submit();
  assert.equal(f.field('#providerFeedback').textContent, 'Choose a service before connecting.');
  assert.deepEqual(f.calls, []);
});

test('canonical equivalents retain a key while a different path, port or API format clears it', () => {
  const f = fixture();
  f.choose('a');
  const address = f.field('#providerAddress'), style = f.field('#providerStyle');
  for (const update of [() => { address.value = 'https://a.example/v2'; }, () => { address.value = 'https://a.example:8443/v1'; }, () => { style.value = 'anthropic'; }]) {
    address.value = 'https://a.example/v1'; style.value = 'openai-chat'; f.typeKey();
    address.value = 'https://A.example:443/v1/'; f.context.providerDestinationChanged();
    assert.equal(f.field('#providerKey').value, 'synthetic-key');
    update(); f.context.providerDestinationChanged();
    assert.equal(f.field('#providerKey').value, '');
  }
});

test('a destination change during browser vault setup cancels dispatch', async () => {
  const transition = Promise.withResolvers();
  const f = fixture({ isHostBrowser: () => false, switchToStandaloneBrowser: () => transition.promise });
  f.choose('a'); f.typeKey();
  const pending = f.submit();
  f.field('#providerAddress').value = 'https://b.example/v1';
  transition.resolve(true);
  await pending;
  assert.deepEqual(f.calls, []);
  assert.equal(f.field('#providerKey').value, '');
  assert.match(f.field('#providerFeedback').textContent, /draft changed during setup/);
});

test('submit clears an unbound key and refuses a silent address change before the request', async () => {
  const f = fixture();
  f.choose('a'); f.typeKey();
  f.field('#providerAddress').value = 'https://b.example/v1';
  await f.submit();
  assert.deepEqual(f.calls, []);
  assert.equal(f.field('#providerKey').value, '');
  assert.match(f.field('#providerFeedback').textContent, /Paste a key for the current connection/);
});

test('pending discovery locks the draft, rejects duplicate submits and retains a failed key for the same endpoint', async () => {
  const discovery = Promise.withResolvers();
  const requests = [];
  const f = fixture({ api(route, request) { requests.push({ route, request }); return discovery.promise; } });
  f.choose('a'); f.typeKey();
  const pending = f.submit();
  assert.equal(f.controls[0].disabled, true);
  await f.submit();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].request.redirect, 'error');
  assert.equal(JSON.parse(requests[0].request.body).baseUrl, 'https://a.example/v1');
  discovery.reject(new Error('Synthetic unavailable service'));
  await pending;
  assert.equal(f.controls[0].disabled, false);
  assert.equal(f.controls[1].disabled, true);
  assert.equal(f.field('#providerKey').value, 'synthetic-key');
  assert.match(f.field('#providerFeedback').textContent, /unavailable service/);
});

test('a saved connection survives a failed refresh and clears its draft key', async () => {
  const f = fixture({ refresh: async () => false, providerKeyRequired: () => true });
  f.choose('a'); f.typeKey();
  await f.submit();
  assert.equal(f.calls.length, 1);
  const { route, request } = f.calls[0];
  assert.equal(route, '/api/providers');
  assert.equal(JSON.parse(request.body).apiKey, 'synthetic-key');
  assert.equal(f.field('#providerKey').value, '');
  assert.equal(f.field('#providerForm button[type="submit"]').disabled, true);
  assert.match(f.field('#providerFeedback').textContent, /Added to this computer with 1 model.*Reload this page/);
});

test('direct browser discovery rejects query-bearing base URLs before sending a key', async () => {
  const browserSource = await readFile(new URL('../public/browser-providers.js', import.meta.url), 'utf8');
  const context = { window: {}, URL, location: { protocol: 'https:' }, fetch() { assert.fail('No discovery request expected'); } };
  vm.runInNewContext(browserSource, context);
  const f = fixture();
  f.choose('a');
  for (const suffix of ['?tenant=fixture', '?', '#']) {
    const baseUrl = 'https://a.example/v1' + suffix;
    f.field('#providerAddress').value = baseUrl;
    f.context.providerDestinationChanged();
    assert.equal(f.field('#providerForm button[type="submit"]').disabled, true);
    await f.submit();
    assert.deepEqual(f.calls, []);
    await assert.rejects(context.window.HexiGridBrowserProviders.discover({ baseUrl }, 'synthetic-key'), /query parameters/);
  }
});

test('standalone setup refuses a discovery redirect and saves one connection on retry', async t => {
  const requests = [];
  const site = createServer((req, res) => {
    requests.push({ path: req.url, authorized: req.headers.authorization === 'Bearer synthetic-key' });
    if (requests.length === 1) res.writeHead(307, { location: '/redirect-target' }).end();
    else res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'qa-model' }] }));
  });
  await new Promise((resolve, reject) => site.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { site.close(resolve); site.closeAllConnections(); }));
  const origin = 'http://127.0.0.1:' + site.address().port;
  t.diagnostic('Disposable provider port ' + site.address().port + ', test PID ' + process.pid);
  let saved;
  const runtime = vm.createContext({ URL, crypto, fetch, AbortSignal, structuredClone,
    location: { origin, protocol: 'http:' }, navigator: { onLine: true },
    HexiGridBrowserVault: {
      setup: async (_password, state) => { saved = structuredClone(state); },
      read: () => structuredClone(saved), write: async state => { saved = structuredClone(state); }
    }
  });
  runtime.window = runtime;
  for (const file of ['creation-routes.js', 'browser-providers.js', 'standalone-runtime.js']) {
    vm.runInContext(await readFile(new URL('../public/' + file, import.meta.url), 'utf8'), runtime);
  }
  const api = runtime.HexiGridStandalone.request;
  await api('/api/auth/setup', { method: 'POST', body: JSON.stringify({ password: 'public-disposable-QA-fixture-only' }) });
  const f = fixture({ api, isHostBrowser: () => false, isStandaloneBrowser: () => true });
  f.choose('a');
  f.field('#providerAddress').value = origin + '/v1';
  f.typeKey();
  await f.submit();
  assert.equal(saved.providers.length, 0);
  assert.equal(f.field('#providerKey').value, 'synthetic-key');
  await f.submit();
  assert.deepEqual(requests, Array(2).fill({ path: '/v1/models', authorized: true }));
  assert.equal(saved.providers.length, 1, f.field('#providerFeedback').textContent);
  assert.equal(saved.providers[0].baseUrl, origin + '/v1');
  assert.deepEqual(saved.providers[0].modelIds, ['qa-model']);
  assert.equal(f.field('#providerKey').value, '');
  assert.match(f.field('#providerFeedback').textContent, /Added to this browser with 1 model/);
  assert.equal((await api('/api/providers/chatgpt-signin')).available, false);
  await assert.rejects(api('/api/providers/chatgpt-signin', { method: 'POST', body: JSON.stringify({ action: 'start' }) }),
    /Use the HexiGrid Android app/);
  assert.equal(saved.providers.length, 1);
  assert.equal(requests.length, 2);
});
