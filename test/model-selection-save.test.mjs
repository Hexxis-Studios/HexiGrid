import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
const views = await readFile(new URL('../public/view-renderers.js', import.meta.url), 'utf8');
function section(start, end) {
  const from = app.indexOf(start), to = app.indexOf(end, from);
  assert.ok(from >= 0 && to > from);
  return app.slice(from, to);
}
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
function fixture(request) {
  const notices = [], renders = [];
  const state = { data: { settings: { model: 'old' }, bridge: { model: 'old' }, agents: [{ id: 'agent-a', name: 'A', model: 'old' }] } };
  const context = vm.createContext({ state, api: request, modelInfo: id => ({ label: id }), notify: (text, error) => notices.push({ text, error }),
    renderModels() { renders.push(context.pending()); }, renderAll() {}, console });
  vm.runInContext(`let modelSelectionPending = null;
    ${section('async function chooseModel(', 'async function refreshModels(')}
    ${section('async function assignAgentModel(', 'async function askAssistant(')}
    this.pending = () => modelSelectionPending;`, context);
  return { context, state, notices, renders };
}

test('model writes serialize across default and agent selectors until the saved response arrives', async () => {
  const pending = deferred(), calls = [];
  const f = fixture((path, options) => { calls.push({ path, body: JSON.parse(options.body) }); return path === '/api/settings' ? pending.promise : Promise.resolve({ agent: { id: 'agent-a', name: 'A', model: 'agent-new' } }); });
  const save = f.context.chooseModel('new');
  assert.equal(f.context.pending().model, 'new');
  await f.context.assignAgentModel('agent-a', 'competing');
  await f.context.chooseModel('competing');
  assert.equal(calls.length, 1);
  assert.equal(f.state.data.settings.model, 'old');
  assert.deepEqual(calls[0].body, { assistantModel: 'new' });
  pending.resolve({ settings: { model: 'old', assistantModel: 'new' } }); await save;
  assert.equal(f.state.data.settings.assistantModel, 'new');
  assert.equal(f.state.data.settings.model, 'old');
  assert.equal(f.context.pending(), null);
  assert.equal(f.notices.length, 1); assert.ok(!f.notices[0].error);
  await f.context.assignAgentModel('agent-a', 'agent-new');
  assert.equal(calls.length, 2);
  assert.equal(f.state.data.agents[0].model, 'agent-new');
  assert.equal(f.context.pending(), null);
});

test('rejected saves and silently ignored server choices never claim success or retain an unsaved selection', async () => {
  for (const agent of [false, true]) {
    const f = fixture(async () => { throw Error('Synthetic host unavailable'); });
    await (agent ? f.context.assignAgentModel('agent-a', 'new') : f.context.chooseModel('new'));
    assert.equal(f.state.data.settings.model, 'old');
    assert.equal(f.state.data.agents[0].model, 'old');
    assert.equal(f.context.pending(), null);
    assert.ok(f.notices[0].error); assert.match(f.notices[0].text, /unavailable/);
    const ignored = fixture(async () => agent ? { agent: { id: 'agent-a', name: 'A', model: 'old' } } : { settings: { model: 'old' } });
    await (agent ? ignored.context.assignAgentModel('agent-a', 'removed-model') : ignored.context.chooseModel('removed-model'));
    assert.ok(ignored.notices[0].error); assert.match(ignored.notices[0].text, /not saved/);
    assert.equal(ignored.context.pending(), null);
    assert.equal(ignored.renders.at(-1), null);
  }
});

test('connection assignment offers only models from the chosen account and reuses the profile save', async () => {
  const source = await readFile(new URL('../public/providers.js', import.meta.url), 'utf8');
  const start = source.indexOf('function availableConnectionModels(');
  const end = source.indexOf('function renderProviders(', start);
  const accounts = [{ id: 'personal', name: 'Personal' }, { id: 'business', name: 'Business' }];
  const profiles = [
    { id: 'agent-a', name: 'A', transport: 'browser' },
    { id: 'agent-b', name: 'B', transport: 'local-opencode' },
    { id: 'agent-linked', name: 'Linked', transport: 'local-opencode', linked: true }
  ];
  const modelId = 'provider:business:model';
  const pricierId = 'provider:business:pricier';
  const models = [{ id: pricierId, remoteModel: 'pricier' }, { id: modelId, remoteModel: 'model', lowestCost: true }, { id: modelId, remoteModel: 'model', lowestCost: true },
    { id: 'provider:business:blocked', blocked: true }, { id: 'provider:personal:model' }];
  let selection = profiles[0].id;
  const writes = [], notices = [], drafts = [];
  const context = vm.createContext({
    state: { data: { providers: accounts, agents: profiles } },
    usesPairedAgentModel: item => item.linked,
    agentListLabel: item => item.name,
    assignAgentModel: (...args) => writes.push(args),
    openAgentModal: (id, options) => drafts.push([id, options.model]),
    notify: message => notices.push(message),
    window: { hexigridModal: async ({ fields }) => {
      assert.deepEqual(Array.from(fields[0].options, option => option.value), ['agent-a', 'agent-b', 'new-profile']);
      assert.deepEqual(Array.from(fields[1].options, option => option.value), [pricierId, modelId]);
      assert.equal(fields[1].value, modelId);
      return [selection, modelId];
    } }
  });
  const modelSelection = await readFile(new URL('../public/model-selection.js', import.meta.url), 'utf8');
  vm.runInContext(modelSelection, context);
  Object.assign(context, { availableModels: () => models, modelAllowedByPreference: model => !model.blocked, providerConnectionLabel: account => account.name });
  vm.runInContext(source.slice(start, end), context);
  await context.assignConnectionModel('business');
  selection = profiles[1].id;
  await context.assignConnectionModel('business');
  assert.deepEqual(writes, [['agent-a', modelId], ['agent-b', modelId]]);
  selection = 'new-profile';
  await context.assignConnectionModel('business');
  assert.deepEqual(drafts, [[null, modelId]]);
  selection = 'agent-linked';
  await context.assignConnectionModel('business');
  assert.equal(writes.length, 2);
  assert.match(notices[0], /agent or model has changed/);
});

test('a fallback plan label uses the authenticated account route and renders its saved response', async () => {
  const source = await readFile(new URL('../public/providers.js', import.meta.url), 'utf8');
  const start = source.indexOf('async function saveChatGPTPlanLabel(');
  const end = source.indexOf('const providerActionsPending', start);
  const provider = { id: 'chatgpt-account', modelIds: ['reported-model'] };
  const select = { dataset: { chatgptPlanLabel: provider.id }, value: 'go', disabled: false };
  const event = { target: { closest: () => select } };
  let renders = 0;
  const context = vm.createContext({
    state: { data: { providers: [provider] } },
    api: async (url, options) => {
      assert.equal(url, '/api/providers/chatgpt-account/plan');
      assert.equal(options.method, 'PATCH');
      assert.deepEqual(JSON.parse(options.body), { plan: select.value });
      assert.equal(select.disabled, true);
      return { provider: { ...provider, chatGPTPlanLabel: select.value } };
    },
    renderAll: () => renders++, notify: message => assert.fail(message)
  });
  vm.runInContext(source.slice(start, end), context);
  await context.saveChatGPTPlanLabel(event);
  assert.equal(provider.chatGPTPlanLabel, 'go');
  select.value = '';
  await context.saveChatGPTPlanLabel(event);
  assert.equal(provider.chatGPTPlanLabel, '');
  assert.deepEqual(provider.modelIds, ['reported-model']);
  assert.equal(select.disabled, false);
  assert.equal(renders, 2);
});

test('a saved account check updates its card and catalog without reloading and ignores a replaced account', async () => {
  const source = await readFile(new URL('../public/providers.js', import.meta.url), 'utf8');
  const start = source.indexOf('async function refreshSavedProvider(');
  const end = source.indexOf("document.addEventListener('click'", start);
  assert.ok(start >= 0 && end > start);
  const original = { id: 'account', lastError: '', modelIds: ['old-model'] };
  const state = { data: { providers: [original] } };
  const provider = { ...original, lastError: 'Account check failed', lastCheckedAt: '2026-12-04T12:00:00.000Z' };
  const failedCheck = Object.assign(new Error('Account check failed'), { body: { provider } });
  let rendered = 0, catalogRenders = 0, rosterRenders = 0;
  const context = vm.createContext({ state, api: async () => { throw failedCheck; }, refresh: () => assert.fail('Saved account responses update the current view'),
    renderProviders: () => rendered++, renderAgents: () => rosterRenders++, renderAll: () => catalogRenders++, notify: () => {} });
  vm.runInContext(source.slice(start, end), context);
  await assert.rejects(context.refreshSavedProvider('account'), /Account check failed/);
  assert.deepEqual(original, provider);
  assert.equal(rendered, 1);
  assert.equal(rosterRenders, 1);
  context.api = async () => ({ provider: { ...original, lastError: '', modelIds: [] }, message: 'No models' });
  await context.refreshSavedProvider('account');
  assert.deepEqual(original.modelIds, []);
  assert.equal(original.lastError, '');
  assert.equal(catalogRenders, 1);
  const newer = { id: 'account', lastError: '' };
  context.api = async () => { state.data.providers = [newer]; throw failedCheck; };
  await assert.rejects(context.refreshSavedProvider('account'), /Account check failed/);
  assert.equal(newer.lastError, '');
  assert.equal(rendered, 1);
});

test('production renderer shows the requested pending value and keeps every model editor locked after rerenders', () => {
  const window = {}; vm.runInNewContext(views, { window, agentListLabel: item => item.name });
  const nodes = new Map(); const $ = selector => { if (!nodes.has(selector)) nodes.set(selector, { value: '', attributes: {}, selectedOptions: [], setAttribute(key, value) { this.attributes[key] = value; } }); return nodes.get(selector); };
  const state = { data: { settings: { model: 'old', modelPolicy: 'free-only' }, agents: [{ id: 'agent-a', name: 'A', model: 'old' }], agentLinks: [] } };
  const options = { state, $, escapeHtml: String, availableModels: () => [{ id: 'old', free: true }, { id: 'new', free: true }, { id: 'paid', free: false }],
    modelOptions: value => `selected:${value}`, modelAllowedByPreference: model => model.free, avatarMarkup: () => '', selectionPending: { model: 'new' } };
  window.HexiGridViewRenderers.renderModels(options);
  assert.equal($('#defaultModelSelect').innerHTML, 'selected:new');
  assert.equal($('#globalModelSelect').disabled, true);
  assert.equal($('#modelPolicySelect').disabled, true);
  assert.match($('#agentModelList').innerHTML, /disabled aria-busy="true"/);
  assert.match($('#modelCatalog').innerHTML, /data-model="new" disabled/);
  assert.match($('#agentModelList').innerHTML, /selected:old/); // Default preview does not preview an agent override.
  window.HexiGridViewRenderers.renderModels({ ...options, selectionPending: null });
  assert.equal($('#defaultModelSelect').disabled, false);
  assert.equal($('#defaultModelSelect').innerHTML, 'selected:old');
  assert.match($('#modelCatalog').innerHTML, /data-model="paid" disabled/);
  assert.doesNotMatch($('#agentModelList').innerHTML, /disabled/);
  $('#modelCatalogFilter').value = 'opencode-free';
  const openCodeModels = [{ id: 'console-free', free: true, provider: 'opencode', harnessId: 'opencode' },
    { id: 'console-paid', free: false, provider: 'opencode', harnessId: 'opencode' },
    { id: 'another-free-provider', free: true, provider: 'other', harnessId: 'opencode' }];
  window.HexiGridViewRenderers.renderModels({ ...options, selectionPending: null, availableModels: () => openCodeModels });
  assert.equal($('#modelCatalogCount').textContent, '(1)');
  assert.match($('#modelCatalog').innerHTML, /data-model="console-free"/);
  assert.doesNotMatch($('#modelCatalog').innerHTML, /console-paid|another-free-provider/);
});
