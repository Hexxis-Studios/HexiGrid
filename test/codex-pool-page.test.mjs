import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

test('Codex default keeps its stable per-model ID for existing agent profiles', async () => {
  const source = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
  const code = source.slice(source.indexOf('async function refreshModelCatalog()'), source.indexOf('\nfunction allowedModel('));
  const model = { id: 'gpt-6-luna', label: 'Luna', supportedReasoningEfforts: [{ reasoningEffort: 'low' }] };
  const context = vm.createContext({
    state: { harnessConnections: [{ id: 'codex' }], settings: { model: 'harness:codex:model:gpt-6-luna' } },
    detectedHarnesses: [{ id: 'codex', installed: true, authenticated: true }],
    harnessCanConnect: () => true, discoverCodexModels: async () => [model],
    lowestCostCodexModel: () => model, selectCodexDefaultModel: () => model,
    defaultHarnessModel: () => ({ id: 'harness:codex:default', remoteModel: model.id }),
    allowedModel: () => true, firstAllowedModelId: () => '', modelCatalog: [], modelCatalogError: ''
  });
  vm.runInContext(code, context);
  await context.refreshModelCatalog();
  const ids = Array.from(context.modelCatalog, item => item.id);
  assert.ok(ids.includes('harness:codex:default'));
  assert.ok(ids.includes('harness:codex:model:gpt-6-luna'));
  assert.equal(context.state.settings.model, 'harness:codex:model:gpt-6-luna');
});

test('previewing another provider does not clear the draft Codex account', async () => {
  const source = await readFile(new URL('../public/agent-ui.js', import.meta.url), 'utf8');
  const code = source.slice(source.indexOf('function syncCodexPoolField()'), source.indexOf('\nlet codexPoolAccountsRequest'));
  const fields = { '#transport': { value: 'local-opencode' }, '#agentModel': { value: 'codex' },
    '#agentCodexPoolField': { hidden: false }, '#agentCodexPoolAccount': { value: 'account-a' } };
  const page = vm.createContext({ $: key => fields[key], modelInfo: id => ({ harnessId: id }) });
  vm.runInContext(code, page);
  fields['#agentModel'].value = 'other'; page.syncCodexPoolField();
  assert.equal(fields['#agentCodexPoolField'].hidden, true);
  fields['#agentModel'].value = 'codex'; page.syncCodexPoolField();
  assert.equal(fields['#agentCodexPoolField'].hidden, false);
  assert.equal(fields['#agentCodexPoolAccount'].value, 'account-a');
});

test('failed Codex discovery neither invents a model nor overwrites the saved choice', async () => {
  const source = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
  const code = source.slice(source.indexOf('async function refreshModelCatalog()'), source.indexOf('\nfunction allowedModel('));
  const context = vm.createContext({
    state: { harnessConnections: [{ id: 'codex' }], settings: { model: 'harness:codex:model:gpt-6-luna' } },
    detectedHarnesses: [{ id: 'codex', installed: true, authenticated: true }],
    harnessCanConnect: () => true, discoverCodexModels: async () => { throw new Error('catalog unavailable'); },
    defaultHarnessModel: () => ({ id: 'harness:codex:default', remoteModel: 'unverified' }),
    cleanString: (value, fallback) => value || fallback,
    allowedModel: () => null, firstAllowedModelId: () => 'other', modelCatalog: [], modelCatalogError: ''
  });
  vm.runInContext(code, context);
  await context.refreshModelCatalog();
  assert.equal(context.modelCatalog.length, 0);
  assert.equal(context.modelCatalogError, 'catalog unavailable');
  assert.equal(context.state.settings.model, 'harness:codex:model:gpt-6-luna');
});

test('Codex testing default does not guess prices from model-name suffixes', async () => {
  const source = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
  const code = source.slice(source.indexOf('function lowestCostCodexModel'), source.indexOf('async function refreshHarnessDetection'));
  const page = vm.createContext({});
  vm.runInContext(code, page);
  assert.equal(page.lowestCostCodexModel([{ id: 'another-luna' }, { id: 'model-nano' }]), null);
  assert.equal(page.lowestCostCodexModel([{ id: 'gpt-6-luna' }]).id, 'gpt-6-luna');
});
import { createModelPool, publicPoolAccounts } from '../lib/model-pool.mjs';
import { createStateSaveQueue, EncryptedStateStore } from '../lib/local-state.mjs';
import { setAutonomy } from '../lib/agent-autonomy.mjs';

test('account details refresh after focus leaves, without interrupting controls inside the panel', async () => {
  const source = await readFile(new URL('../public/providers.js', import.meta.url), 'utf8');
  const start = source.indexOf("codexRoot.querySelector('#codexAccountDetails').addEventListener('focusout'");
  const end = source.indexOf('\n});', start) + 4;
  assert.ok(start >= 0 && end > start);
  let onFocusOut, pending, renders = 0;
  const panel = { addEventListener(_event, callback) { onFocusOut = callback; }, contains(element) { return element === 'inside'; } };
  const context = vm.createContext({ codexRoot: { querySelector: () => panel }, document: { activeElement: 'inside' },
    setTimeout(callback) { pending = callback; }, renderCodexAccounts() { renders++; } });
  vm.runInContext(source.slice(start, end), context);
  onFocusOut(); pending(); assert.equal(renders, 0);
  context.document.activeElement = 'outside'; onFocusOut(); pending(); assert.equal(renders, 1);
});

test('shared pool status is cached, refreshed, and cleared on failure', async () => {
  const source = await readFile(new URL('../public/providers.js', import.meta.url), 'utf8');
  const code = source.match(/^const codexRefreshMs = .*;$/m)[0] + source.slice(source.indexOf('let modelPoolVersion'), source.indexOf('async function refreshModelPool'));
  let calls = 0, fail = false;
  const page = vm.createContext({ state: { data: { agents: [{ codexPoolAccountId: 'pool-1' }] }, activeView: 'agents' }, document: { hidden: false, addEventListener() {} },
    codexRoot: { getClientRects: () => [] }, window: { addEventListener() {}, dispatchEvent() {} }, CustomEvent: class {}, clearTimeout() {}, setTimeout() { return 1; },
    api: async () => { calls++; if (fail) throw Error('offline'); return { pool: { accounts: [{ id: 'pool-1', status: 'reauth_required' }] } }; } });
  vm.runInContext(code, page);
  await page.refreshSharedPoolStatuses();
  assert.equal(page.window.HexiGridPoolStatus('pool-1'), 'reauth_required');
  await page.refreshSharedPoolStatuses(); assert.equal(calls, 1);
  vm.runInContext('poolStatusCheckedAt = 0', page); fail = true;
  await page.refreshSharedPoolStatuses(); assert.equal(page.window.HexiGridPoolStatus('pool-1'), '');
});

test('a failed manual pool refresh clears shared standing and marks workspace data stale', async () => {
  const source = await readFile(new URL('../public/providers.js', import.meta.url), 'utf8');
  const code = source.match(/^const codexRefreshMs = .*;$/m)[0] + source.slice(source.indexOf('let modelPoolVersion'), source.indexOf("codexRoot.addEventListener('click'"));
  const nodes = new Map();
  let renders = 0;
  const page = vm.createContext({ state:{ data:{ agents:[] } }, document:{ hidden:false, addEventListener() {}, querySelector(selector) {
    if (!nodes.has(selector)) nodes.set(selector, { classList:{ add() {}, remove() {} } }); return nodes.get(selector);
  } }, window:{ addEventListener() {}, dispatchEvent() {} }, CustomEvent:class {}, codexRoot:{ getClientRects:() => [{}] },
  api:async () => { throw Error('offline'); }, renderCodexAccounts() { renders++; }, clearTimeout() {}, setTimeout() { return 1; } });
  vm.runInContext(code, page);
  vm.runInContext(`codexPoolAccounts = [{ id:'pool-1', plan:'plus', workspaceInfo:{ status:'checked', checkedAt:'2026-11-30T00:00:00.000Z', workspaces:[{ plan:'business', selected:true, usage:{ secondary:{ remaining:14, minutes:10080 } } }] } }]`, page);
  page.publishPoolStatuses([{ id:'pool-1', status:'active' }]);
  assert.equal(page.window.HexiGridPoolStatus('pool-1'), 'active');
  await page.refreshModelPool();
  assert.equal(page.window.HexiGridPoolStatus('pool-1'), '');
  const accounts = vm.runInContext('codexPoolAccounts', page);
  assert.equal(accounts[0].workspaceInfo.status, 'unavailable');
  vm.runInContext(source.slice(source.indexOf('function codexPlanGroup'), source.indexOf('function codexPlanName')), page);
  assert.equal(page.codexPlanGroup(accounts[0]), 'other', 'a failed refresh must not leave an old plan sorted as current');
  assert.equal(renders, 1, 'render a stale/unavailable state instead of leaving the last success presented as live');
});

test('removing a pooled profile releases its account for another profile and preserves chat history', async t => {
  const [providerSource, agentSource, callSource, serverSource] = await Promise.all([
    readFile(new URL('../public/providers.js', import.meta.url), 'utf8'),
    readFile(new URL('../public/agent-ui.js', import.meta.url), 'utf8'),
    readFile(new URL('../public/live-call.js', import.meta.url), 'utf8'),
    readFile(new URL('../server.mjs', import.meta.url), 'utf8'),
  ]);
  const pool = { accounts: [{ accountId: 'qa-pool', status: 'active', planType: 'plus' }] };
  const [account] = publicPoolAccounts(pool);
  const removed = { id: 'qa-removed', name: 'QA pooled profile by Codex', codexPoolAccountId: account.id };
  const replacement = { id: 'qa-replacement', name: 'QA replacement profile by Codex', transport: 'local-opencode', model: 'codex', harness: 'codex', modelReasoningEffort: 'low' };
  const messages = [{ agentId: removed.id, content: 'Existing QA chat history' }];
  const room = { agentIds: [removed.id, replacement.id], messages, workMode: 'research' };
  const serverState = { agents: [removed, replacement], rooms: [room], agentLinks: [], memories: [], tasks: [], settings: {} };
  const state = { data: structuredClone(serverState) };
  const model = { id: 'codex', harnessId: 'codex', remoteModel: 'qa-model', supportedReasoningEfforts: [{ reasoningEffort: 'low' }] };
  const allowedModel = id => id === model.id ? model : id === 'claude' ? { id: 'claude', harnessId: 'claude-code' } : undefined;
  const poolRequests = [];
  const modelPool = createModelPool({ fetcher: async (url, options) => {
    assert.ok(!options.method || options.method === 'GET', 'pool remains read-only');
    const route = new URL(url).pathname;
    poolRequests.push(route);
    if (route === '/api/accounts') return Response.json(pool);
    assert.equal(route, '/backend-api/codex/models');
    return Response.json({ data: [{ id: model.remoteModel, metadata: { supported_reasoning_levels: [{ effort: 'low' }] } }] });
  } });
  const folder = await mkdtemp(path.join(os.tmpdir(), 'hexigrid-pool-profile-qa-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const stateFile = path.join(folder, 'state.json');
  const fixtureKey = Buffer.alloc(32, 7).toString('base64url');
  const vault = { async get() { return fixtureKey; } };
  const store = new EncryptedStateStore(stateFile, vault);
  const server = vm.createContext({
    state: serverState, modelPool, allowedModel, setAutonomy, removingCodexPoolAccounts: new Set(), codexPoolRemovalEpoch: new Map(),
    readBody: async request => request.body,
    isHostRequest: () => true, authenticatedMemoryOwner: () => 'qa-owner',
    findAgent: id => serverState.agents.find(item => item.id === id),
    cleanString: value => String(value || '').trim(),
    resolveAgentReasoningEffort: (id, effort) => id === 'claude' ? '' : effort === 'low' ? effort : null,
    json: (_res, status, body) => ({ status, body }),
    connectorPolicy: (_capability, _risk, approved) => approved ? null : { approvalRequired: true },
    ownerPolicy: (_capability, _risk, approved) => approved ? null : { approvalRequired: true },
    now: () => '2026-11-25T00:00:00Z', publicAgent: structuredClone,
    addActivity() {}, addReceipt() {}, revokeInactiveRoomApprovals() {},
    saveState: createStateSaveQueue({ getState: () => serverState, store }),
  });
  const validation = serverSource.slice(serverSource.indexOf('async function validateCodexPoolAgentSelection'), serverSource.indexOf('async function modelPoolRequest'));
  const reasoning = serverSource.slice(serverSource.indexOf('const CODEX_REASONING_EFFORT_ORDER'), serverSource.indexOf('function resolveAgentReasoningEffort'));
  assert.doesNotMatch(serverSource, /assertPoolAccountAvailable/);
  const routeStart = serverSource.indexOf('  const agentMatch = pathname.match(');
  const routeEnd = serverSource.indexOf("  if (pathname === '/api/rooms' ||", routeStart);
  assert.ok(routeStart >= 0 && routeEnd > routeStart);
  const routes = serverSource.slice(routeStart, routeEnd);
  vm.runInContext(reasoning + validation + '\nasync function runAgentRoute(pathname, method, req, res) {\n' + routes + '\n}', server);
  const requests = [];
  const options = [];
  const select = { value: '', setAttribute() {}, add(option) { options.push(option); }, focus() {}, replaceWith() {} };
  const directory = { innerHTML: '' };
  let onClick, opened;
  const page = vm.createContext({
    state,
    agent: id => state.data.agents.find(item => item.id === id),
    agentListLabel: item => item.name,
    userConfirm: async () => true,
    api: async (route, options) => {
      requests.push([route, options]);
      const result = await server.runAgentRoute(route, options.method, { body: JSON.parse(options.body) });
      assert.equal(result.status, 200);
      return result.body;
    },
    closeAgentModal() {}, renderAll() { page.renderCallDirectory(); }, notify() {}, escapeHtml: String,
    modelInfo: allowedModel, window: {}, directCall: null,
    phoneBookName: item => item.name, callAvatar: () => '', callProfileName: (_item, name) => name,
    codexRoot: { addEventListener(type, handler) { assert.equal(type, 'click'); onClick = handler; }, querySelector() {} },
    document: { querySelector: selector => selector === '#callDirectoryList' ? directory : null,
      createElement: tag => { assert.equal(tag, 'select'); return select; } },
    Option: class { constructor(label, value) { this.label = label; this.value = value; } },
    openAgentModal: (profileId, settings) => { opened = [profileId, settings.codexPoolAccountId]; },
  });
  vm.runInContext(providerSource.slice(providerSource.indexOf('function codexAssignedAgents'), providerSource.indexOf('function codexAccountRow')), page);
  const assignmentStart = providerSource.indexOf('function codexAssignment');
  const signInStart = providerSource.indexOf('  button.disabled = true;', assignmentStart);
  vm.runInContext(providerSource.slice(assignmentStart, signInStart) + '\n});', page);
  vm.runInContext(agentSource.slice(agentSource.indexOf('async function removeAgentById'), agentSource.indexOf('async function deleteAgent')), page);
  vm.runInContext(callSource.slice(callSource.indexOf('  function callLinks('), callSource.indexOf('  function nameForLink(')), page);
  vm.runInContext(callSource.slice(callSource.indexOf('  function usesDirectModel('), callSource.indexOf('  async function startDirectCall(')), page);

  assert.match(page.codexAssignment(account), /QA pooled profile by Codex/);
  page.renderCallDirectory();
  assert.match(directory.innerHTML, /QA pooled profile by Codex/);
  await page.removeAgentById(removed.id);
  assert.deepEqual(requests.map(([route, options]) => [route, options.method]), [['/api/agents/qa-removed', 'DELETE']]);
  assert.equal(state.data.agents.some(item => item.id === removed.id), false);
  assert.deepEqual(Array.from(state.data.rooms[0].agentIds), [replacement.id]);
  assert.deepEqual(state.data.rooms[0].messages, messages);
  assert.doesNotMatch(directory.innerHTML, /QA pooled profile by Codex/);
  assert.match(directory.innerHTML, /QA replacement profile by Codex/);
  assert.deepEqual(poolRequests, []);
  assert.deepEqual((await store.read()).rooms[0], { agentIds: [replacement.id], messages, workMode: 'research' });
  assert.equal(Array.from(page.codexAssignedAgents(account)).length, 0);
  assert.match(page.codexAssignment(account), /Assign agent/);

  const button = { dataset: { codexAssign: account.id }, replaceWith: element => assert.strictEqual(element, select) };
  await onClick({ target: { closest: () => button } });
  assert.deepEqual(options.map(option => option.value), ['', replacement.id, 'new']);
  select.value = replacement.id;
  select.onchange();
  assert.deepEqual(opened, [replacement.id, account.id]);
  const [profileId, accountId] = opened;
  const saved = await server.runAgentRoute('/api/agents/' + profileId, 'PATCH', { body: { codexPoolAccountId: accountId } });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.agent.codexPoolAccountId, account.id);
  assert.deepEqual(poolRequests.sort(), ['/api/accounts', '/backend-api/codex/models']);
  state.data = await new EncryptedStateStore(stateFile, vault).read();
  page.renderCallDirectory();
  assert.deepEqual(state.data.agents.map(item => item.id), [replacement.id]);
  assert.deepEqual(state.data.rooms[0], { agentIds: [replacement.id], messages, workMode: 'research' });
  assert.match(page.codexAssignment(publicPoolAccounts(pool)[0]), /QA replacement profile by Codex/);
  assert.doesNotMatch(directory.innerHTML, /QA pooled profile by Codex/);
  const sharedProfile = { ...replacement, id: 'qa-shared', name: 'QA shared profile by Codex', codexPoolAccountId: '' };
  serverState.agents.push(sharedProfile);
  state.data.agents.push(sharedProfile);
  const shared = await server.runAgentRoute('/api/agents/' + sharedProfile.id, 'PATCH', { body: { codexPoolAccountId: account.id } });
  assert.equal(shared.status, 200, 'one pool account can be pinned to more than one profile');
  assert.equal(shared.body.agent.codexPoolAccountId, account.id);
  state.data.agents.find(item => item.id === sharedProfile.id).codexPoolAccountId = account.id;
  assert.equal(Array.from(page.codexAssignedAgents(account)).length, 2);
  assert.match(page.codexAssignment(account), /QA replacement profile by Codex/);
  assert.match(page.codexAssignment(account), /QA shared profile by Codex/);
  assert.match(page.codexAssignment(account), /Assign another profile/);
  const switched = await server.runAgentRoute('/api/agents/' + profileId, 'PATCH', { body: { model: 'claude' } });
  assert.equal(switched.status, 200);
  assert.equal(switched.body.agent.model, 'claude');
  assert.equal(switched.body.agent.codexPoolAccountId, '');
  assert.equal(pool.accounts.length, 1);
});

test('agent account selector distinguishes same-name workspace slots', async () => {
  const source = await readFile(new URL('../public/agent-ui.js', import.meta.url), 'utf8');
  const selector = { options: [], append(option) { this.options.push(option); }, innerHTML: '', value: '' };
  const workspaceSelector = { options: [{ value: '', textContent: '' }], append(option) { this.options.push(option); }, set innerHTML(value) { this._html = value; this.options = [{ value: '', textContent: '' }]; }, get innerHTML() { return this._html || ''; }, value: '' };
  const workspaceField = {};
  const help = {};
  let routingSupported = true;
  const page = vm.createContext({ $: key => key === '#agentCodexPoolAccount' ? selector : key === '#agentCodexPoolWorkspace' ? workspaceSelector : key === '#agentCodexPoolWorkspaceField' ? workspaceField : help,
    document: { createElement: () => ({}) }, codexStatusLabel: value => value,
    api: async route => route === '/api/model-pool' ? ({ pool: { accounts: [
      { id: 'personal-12345678', label: 'same account', workspaceLabel: 'Personal', status: 'active', assignable: true },
      { id: 'business-87654321', label: 'same account', workspaceLabel: 'Business', status: 'active', assignable: true }
    ] } }) : ({ workspaceInfo: { status: 'checked', routingSupported, workspaces: [
      { reference: 'b'.repeat(64), name: 'Personal', plan: 'plus', selected: true, available: true },
      { reference: 'c'.repeat(64), name: 'Business', plan: 'business', selected: false, available: true }
    ] } }) });
  const code = source.slice(source.indexOf('let codexPoolAccountsRequest'), source.indexOf('function updateAgentConnectionSummary'));
  vm.runInContext(code, page);
  await page.refreshCodexPoolAccounts('business-87654321');
  await new Promise(setImmediate);
  assert.match(selector.options[0].textContent, /Personal.*12345678/);
  assert.match(selector.options[1].textContent, /Business.*87654321/);
  assert.equal(selector.value, 'business-87654321');
  assert.equal(workspaceField.hidden, false);
  assert.deepEqual(workspaceSelector.options.map(option => option.value), ['', 'b'.repeat(64), 'c'.repeat(64)]);
  routingSupported = false;
  await page.refreshCodexPoolWorkspaces('business-87654321', 'c'.repeat(64));
  assert.equal(workspaceSelector.value, 'c'.repeat(64));
  assert.equal(workspaceSelector.options[1].disabled, true, 'a previously saved route stays selected when only usage can be read');
});

test('account selector identifies loading instead of claiming direct CLI', async () => {
  const source = await readFile(new URL('../public/agent-ui.js', import.meta.url), 'utf8');
  const selector = { append() {}, innerHTML: '', value: '' }, help = {};
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const page = vm.createContext({ $: key => key === '#agentCodexPoolAccount' ? selector : help,
    document: { createElement: () => ({}) }, codexStatusLabel: value => value, api: () => pending });
  vm.runInContext(source.slice(source.indexOf('let codexPoolAccountsRequest'), source.indexOf('function updateAgentConnectionSummary')), page);
  const refresh = page.refreshCodexPoolAccounts();
  assert.match(selector.innerHTML, /Loading accounts/);
  assert.equal(selector.disabled, true);
  finish({ pool: { accounts: [] } });
  await refresh;
  assert.match(selector.innerHTML, /Direct Codex CLI/);
  assert.equal(selector.disabled, false);
});

test('the profile thinking selector uses reported choices and clears a cloud override', async () => {
  const source = await readFile(new URL('../public/agent-ui.js', import.meta.url), 'utf8');
  const nodes = { '#agentModelReasoningField': {}, '#agentModelReasoningEffort': { dataset: {} },
    '#agentModel': { value: 'codex' }, '#agentModelReasoningHelp': {} };
  const page = vm.createContext({ $: key => nodes[key], escapeHtml: String,
    modelInfo: id => id === 'connected-cloud' ? { id, providerId: 'account', supportedReasoningEfforts: ['low', 'high'] } : ({ id, harnessId: 'codex', supportedReasoningEfforts: [
      { reasoningEffort: 'future' }, { reasoningEffort: 'high' }, { reasoningEffort: 'low' }
    ] }) });
  const order = source.match(/^const CODEX_REASONING_EFFORT_ORDER = .*;$/m)[0];
  const selector = source.slice(source.indexOf('function updateAgentModelReasoning'), source.indexOf('function syncCodexPoolField'));
  vm.runInContext(`${order}\nconst agentReasoningDrafts = new Map();\n${selector}`, page);
  page.updateAgentModelReasoning();
  assert.equal(nodes['#agentModelReasoningEffort'].value, 'low');
  assert.doesNotMatch(nodes['#agentModelReasoningEffort'].innerHTML, /future/);
  assert.match(nodes['#agentModelReasoningEffort'].innerHTML, /high/);
  vm.runInContext("agentReasoningDrafts.set('codex', 'high')", page);
  nodes['#agentModel'].value = 'other';
  page.updateAgentModelReasoning(null, { preserveCurrent: true });
  nodes['#agentModel'].value = 'codex';
  page.updateAgentModelReasoning(null, { preserveCurrent: true });
  assert.equal(nodes['#agentModelReasoningEffort'].value, 'high');
  nodes['#agentModel'].value = 'connected-cloud';
  const profile = { model: 'connected-cloud', modelReasoningEffort: 'high' };
  page.updateAgentModelReasoning(profile);
  assert.equal(nodes['#agentModelReasoningEffort'].value, 'high');
  assert.match(nodes['#agentModelReasoningEffort'].innerHTML, /Provider default/);
  assert.doesNotMatch(nodes['#agentModelReasoningEffort'].innerHTML, /medium/);
  vm.runInContext("agentReasoningDrafts.set('connected-cloud', '')", page);
  page.updateAgentModelReasoning(profile, { preserveCurrent: true });
  assert.equal(nodes['#agentModelReasoningEffort'].value, '');
});

test('plan allowance rows and automatic ranking use actual quota and credits', async () => {
  const source = await readFile(new URL('../public/providers.js', import.meta.url), 'utf8');
  const page = vm.createContext({
    window: { addEventListener() {} },
    codexRoot: { querySelector: () => ({ addEventListener() {} }) },
    codexWindows: { primary: 'Primary', secondary: 'Secondary', monthly: 'Monthly' },
    codexPlans: { pro: 'Pro', business: 'Business', enterprise: 'Enterprise', education: 'Education', go: 'Go', plus: 'Plus', free: 'Free', free_workspace: 'Free workspace', guest: 'Guest', other: 'Other plans' },
    state: { data: { agents: [] } },
    codexSelectedAccountId: '',
    codexSelectedWorkspaceRef: '',
    escapeHtml: String,
  });
  const code = source.slice(source.indexOf('function codexPlanGroup'), source.indexOf("codexRoot.addEventListener('click', async event => {\n  const button = event.target.closest('[data-codex-signin]"));
  vm.runInContext(code, page);
  const cases = [
    [{ planType: 'prolite', windowMinutesSecondary: 10080, usage: { secondaryRemainingPercent: 0 } }, ['Weekly'], ['5-hour', 'Monthly']],
    [{ planType: 'pro', windowMinutesSecondary: 7200, usage: { secondaryRemainingPercent: 45 } }, ['5-day'], ['5-hour', 'Weekly']],
    [{ planType: 'plus', windowMinutesPrimary: 300, windowMinutesSecondary: 10080, usage: { primaryRemainingPercent: 60, secondaryRemainingPercent: 25 } }, ['5-hour', 'Weekly'], ['Monthly']],
    [{ planType: 'business', seatType: 'member', windowMinutesSecondary: 10080, usage: { secondaryRemainingPercent: 45 }, additionalQuotas: [{ displayLabel: 'gpt-reserve', primaryWindow: { usedPercent: 0, windowMinutes: 10080, resetAt: Math.floor(Date.now() / 1000) - 86400 } }] }, ['Business', 'Weekly'], ['5-hour', 'gpt-reserve']],
    [{ planType: 'go', windowMinutesMonthly: 43200, usage: { monthlyRemainingPercent: 0 } }, ['Monthly'], ['5-hour', 'Weekly']],
    [{ planType: 'free', windowMinutesMonthly: 43200, usage: {} }, ['Monthly', 'Unreported'], ['5-hour', 'Weekly']],
  ];
  for (const [input, present, absent] of cases) {
    const [account] = publicPoolAccounts({ accounts: [{ accountId: 'qa', status: 'quota_exceeded', ...input }] });
    const html = page.codexAccountCard(account);
    assert.equal(page.codexPlanGroup(account.plan), input.planType === 'prolite' ? 'pro' : input.planType);
    assert.match(html, /Assign agent/);
    assert.match(html, /data-codex-remove="qa"/, 'each saved pool account can be removed without deleting a HexiGrid profile');
    for (const label of present) assert.ok(html.includes(label));
    for (const label of absent) assert.ok(!html.includes(label));
  }
  const [multi] = publicPoolAccounts({ accounts: [{ accountId: 'multi', status: 'active', planType: 'plus', usage: { secondaryRemainingPercent: 14 }, windowMinutesSecondary: 10080 }] });
  multi.workspaceInfo = { status: 'checked', routingSupported: true, workspaces: [
    { name: 'Personal', reference: 'a'.repeat(64), plan: 'plus', selected: true, available: true, usage: { plan: 'plus', secondary: { remaining: 14, minutes: 10080 }, credits: {} } },
    { name: 'Team', reference: 'b'.repeat(64), plan: 'team', selected: false, available: true, usage: { plan: 'team', secondary: { remaining: 100, minutes: 10080 }, credits: {} } },
  ] };
  page.state.data.agents = [
    { name: 'Default workspace agent', codexPoolAccountId: 'multi' },
    { name: 'Business workspace agent', codexPoolAccountId: 'multi', codexPoolWorkspaceRef: 'b'.repeat(64) },
    { name: 'Different account agent', codexPoolAccountId: 'other', codexPoolWorkspaceRef: 'b'.repeat(64) },
  ];
  assert.equal(page.codexPlanGroup(multi), 'plus', 'group by the workspace used for this pool slot, not an unrelated membership');
  multi.workspaceInfo.workspaces[0].selected = false;
  multi.workspaceInfo.workspaces[1].selected = true;
  assert.equal(page.codexPlanGroup(multi), 'business', 'a Business-selected slot belongs in Business');
  multi.workspaceInfo.workspaces[1].usage.plan = 'plus';
  assert.equal(page.codexPlanGroup(multi), 'business', 'a Plus-level allowance does not turn a Business membership into Plus');
  assert.match(page.codexAccountRow(multi), /Team · Pool default[\s\S]*Weekly.*100%/, 'the membership label and live allowance are both preserved');
  assert.match(page.codexAccountCard(multi), /Business/);
  multi.workspaceInfo.workspaces[0].selected = true;
  multi.workspaceInfo.workspaces[1].selected = false;
  multi.workspaceLabel = 'Personal';
  assert.match(page.codexAccountRow(multi), /Pool account · multi · Personal/);
  assert.match(page.codexAccountRow(multi, true), /Pool account · multi · Personal · multi/);
  assert.equal(page.codexPlanDisplay(multi), 'Plus');
  const [personal, business] = multi.workspaceInfo.workspaces;
  const plans = Array.from(page.codexPlanRows([multi]), ({ plan }) => plan);
  assert.deepEqual(plans, ['business', 'plus']);
  assert.match(page.codexAccountRow(multi), /Personal · Pool default[\s\S]*Weekly.*14%/);
  assert.doesNotMatch(page.codexAccountRow(multi), /100%|Business workspace agent/);
  assert.match(page.codexAccountRow(multi, false, business), /Team[\s\S]*Weekly.*100%[\s\S]*Business workspace agent/);
  assert.doesNotMatch(page.codexAccountRow(multi, false, business), /Pool default|14%|Default workspace agent/);
  assert.match(page.codexAccountCard(multi, false, business), /data-codex-workspace="b{64}">Assign agent to Team</);
  assert.match(page.codexAccountCard(multi), /Pool default/);
  assert.match(page.codexAccountCard(multi), /Selectable for agents/);
  assert.match(page.codexAccountCard(multi, false, business), /<header>.*<span>Business<\/span><\/header>/);
  personal.usage.secondary.remaining = 0;
  personal.usage.credits = { balance: 100 };
  assert.equal(page.codexAccountCapacity(multi, business).quota, 100);
  assert.equal(page.codexAccountCapacity(multi, business).credits, -1, 'readiness only uses capacity from the same workspace');
  personal.usage.credits = {};
  multi.workspaceInfo.routingSupported = false;
  assert.equal(page.codexPlanRows([multi]).length, 1, 'an allowance-only workspace has no separate assignable row');
  multi.workspaceInfo.routingSupported = true;
  multi.status = 'quota_exceeded';
  assert.equal(page.codexAccountCapacity(multi, business).ready, false, 'a workspace allowance cannot override a pool-level denial');
  multi.status = 'active';
  const workspaceDetails = page.codexWorkspaceDetails(multi);
  assert.match(workspaceDetails, /<strong>Personal<\/strong>/);
  assert.match(workspaceDetails, /<strong>Team<\/strong>/);
  assert.match(workspaceDetails, /Assigned agents: Default workspace agent/);
  assert.match(workspaceDetails, /Assigned agents: Business workspace agent/);
  assert.doesNotMatch(workspaceDetails, /Different account agent|b{64}/, 'the UI shows profile assignments without exposing workspace references');
  multi.workspaceInfo.workspaces[1].usage = null;
  assert.match(page.codexAccountRow(multi, false, business), /Team[\s\S]*Unreported/);
  multi.workspaceInfo.workspaces[0].usage = null;
  assert.equal(page.codexQuotaEntries(multi).length, 0, 'an unavailable live workspace must not display an old saved allowance as fresh');
  const [expired] = publicPoolAccounts({ accounts: [{ accountId: 'expired', status: 'reauth_required', planType: 'free',
    usage: { monthlyRemainingPercent: 99 }, windowMinutesMonthly: 43200, creditsBalance: 500 }] });
  expired.workspaceInfo = { status: 'checking', workspaces: [] };
  assert.equal(page.codexPlanGroup(expired), 'other', 'a pending live check must not group by a stale plan');
  assert.match(page.codexAccountRow(expired), /Checking…/);
  assert.doesNotMatch(page.codexAccountRow(expired), /99%|500/, 'saved values must not flash while the first live check is pending');
  expired.workspaceInfo = { status: 'unavailable', workspaces: [] };
  assert.equal(page.codexPlanGroup(expired), 'other', 'an unavailable live check must not group by a stale plan');
  assert.doesNotMatch(page.codexAccountRow(expired), /99%|500/, 'failed live checks must not present saved usage as current');
  assert.match(page.codexAccountRow(expired), /Sign-in needed/);
  assert.match(page.codexAccountCard(expired), /Last known: Free/);
  assert.match(page.codexAccountCard(expired), /Current allowance unavailable/);
  expired.workspaceInfo = { status: 'checked', workspaces: [{ name: 'Team', plan: 'team', selected: false, available: true, usage: null }] };
  assert.doesNotMatch(page.codexAccountRow(expired), /99%|500/, 'unknown selected workspace must not inherit old pool values');
  assert.equal(page.codexPlanGroup(expired), 'other', 'an unreported selected workspace must not use the old saved plan');
  assert.match(page.codexAccountCard(expired), /Plan unreported/);
  const [changed] = publicPoolAccounts({ accounts: [{ accountId: 'changed', status: 'active', planType: 'go', usage: { monthlyRemainingPercent: 12 }, windowMinutesMonthly: 43200 }] });
  changed.workspaceInfo = { status: 'unavailable', workspaces: [] };
  assert.match(page.codexAccountRow(changed), /Last reported.*Monthly.*12%[\s\S]*Refresh needed/);
  assert.match(page.codexAccountCard(changed), /Last reported pool allowance[\s\S]*12% left/);
  assert.equal(page.codexAccountCapacity(changed).ready, false);
  changed.resets.monthly = new Date(Date.now() - 1000).toISOString();
  assert.doesNotMatch(page.codexAccountRow(changed), /12%|Ready/);
  changed.workspaceInfo = { status: 'sign_in_needed', workspaces: [] };
  assert.match(page.codexAccountRow(changed), /Sign-in needed/);
  assert.match(page.codexAccountRow(changed), /Sign in to see quota/);
  assert.doesNotMatch(page.codexAccountRow(changed), /Unreported|12%/);
  assert.match(page.codexAccountCard(changed), /data-codex-signin="changed">Reauthorize/);
  const expiredWindow = page.codexWorkspaceQuotaEntries({ primary: { remaining: 14, minutes: 300, resetAt: new Date(Date.now() - 1000).toISOString() } });
  assert.equal(expiredWindow[0].remaining, null, 'a cached window that has reset must not display its previous allowance');
  assert.equal(expiredWindow[0].resetAt, null);
  changed.workspaceInfo = { status: 'checked', workspaces: [{ name: 'Personal', plan: 'plus', selected: true, available: true,
    usage: { plan: 'plus', secondary: { remaining: 80, minutes: 10080 }, credits: {} } }] };
  assert.equal(page.codexPlanGroup(changed), 'plus', 'a provider-reported plan change replaces the old pool label');
  assert.match(page.codexAccountRow(changed), /Weekly.*80%/);
  assert.doesNotMatch(page.codexAccountRow(changed), /Monthly|12%/);
  changed.workspaceInfo.status = 'unavailable';
  assert.match(page.codexAccountRow(changed), /Last reported.*Weekly.*80%/);
  assert.doesNotMatch(page.codexAccountCard(changed), /Ready|12%/);
  assert.equal(page.codexPlanName('business_basic'), 'Business Basic');
  assert.equal(page.codexPlanName('chatgpt_business_premium'), 'Business Premium');
  const inputs = [
    { accountId: 'dry', status: 'active', usage: { primaryRemainingPercent: 100, secondaryRemainingPercent: 0 }, creditsBalance: 0 },
    { accountId: 'unknown', status: 'active', creditsHas: true },
    { accountId: 'blocked', status: 'quota_exceeded', usage: { secondaryRemainingPercent: 100 }, creditsBalance: 500 },
    { accountId: 'smaller-window', status: 'active', usage: { primaryRemainingPercent: 98, secondaryRemainingPercent: 20 }, creditsBalance: 100 },
    { accountId: 'higher-quota', status: 'active', usage: { primaryRemainingPercent: 75, secondaryRemainingPercent: 60 } },
    { accountId: 'funded', status: 'active', usage: { monthlyRemainingPercent: 0 }, creditsBalance: 100 },
    { accountId: 'unlimited', status: 'active', creditsUnlimited: true, creditsBalance: 0 },
    { accountId: 'larger-balance', status: 'active', usage: { monthlyRemainingPercent: 0 }, creditsBalance: 200 },
  ];
  const accounts = publicPoolAccounts({ accounts: inputs });
  const ordered = Array.from(page.codexPlanRows(accounts), row => row.account.id);
  assert.deepEqual(ordered, ['higher-quota', 'smaller-window', 'unlimited', 'larger-balance', 'funded', 'dry', 'unknown', 'blocked']);
  assert.ok(accounts.every((account, index) => account.id === inputs[index].accountId));
  assert.match(page.codexAccountRow(accounts[5]), /Ready/);
  assert.match(page.codexAccountRow(accounts[2]), /Usage limit reached/);
  assert.match(page.codexAccountRow(accounts[0]), /Usage limit reached/, 'zero reported quota and credits have a visible reason');
  const [featureOnly] = publicPoolAccounts({ accounts: [{ accountId: 'feature-only', status: 'active',
    additionalQuotas: [{ displayLabel: 'Specific model', primaryWindow: { usedPercent: 0, resetAt: Math.floor(Date.now() / 1000) + 3600 } }] }] });
  assert.equal(page.codexAccountCapacity(featureOnly).ready, false, 'a model-specific allowance alone cannot establish general readiness');
  assert.doesNotMatch(page.codexAccountRow(featureOnly), /Ready/);
  const partial = { ...accounts[0], workspaceInfo: { status: 'checked', workspaces: [{ selected: true,
    usage: { primary: { remaining: 100, minutes: 300 }, secondary: { remaining: null, minutes: 10080 }, credits: {} } }] } };
  assert.equal(page.codexAccountCapacity(partial).ready, false, 'an unreported window cannot establish readiness');
  assert.doesNotMatch(page.codexAccountRow(partial), /Ready/);
});

test('the Codex page refreshes after five minutes and defers while hidden', async () => {
  const source = await readFile(new URL('../public/providers.js', import.meta.url), 'utf8');
  const timerConstant = source.match(/^const codexRefreshMs = .*;$/m)[0];
  const refreshSource = source.slice(source.indexOf('let modelPoolVersion'), source.indexOf("codexRoot.addEventListener('click'"));
  const nodes = new Map();
  const requests = [];
  let scheduled;
  const page = vm.createContext({
    window: { addEventListener() {}, dispatchEvent() {} }, CustomEvent: class {},
    document: {
      hidden: false,
      addEventListener() {},
      querySelector(selector) {
        if (!nodes.has(selector)) nodes.set(selector, { classList: { add() {}, remove() {} } });
        return nodes.get(selector);
      },
    },
    codexRoot: { getClientRects: () => [{}] },
    api: async route => {
      requests.push(route);
      return { pool: { accounts: [], usage: { lastSyncAt: '2026-11-30T04:49:14.968243Z' }, settings: { version: 1 } } };
    },
    renderCodexAccounts() {},
    clearTimeout() {},
    setTimeout(run, delay) { scheduled = { run, delay }; return 1; },
  });
  vm.runInContext(timerConstant + refreshSource, page);
  await page.refreshModelPool();
  assert.deepEqual(requests, ['/api/model-pool']);
  assert.equal(scheduled.delay, 300_000);
  page.document.hidden = true;
  scheduled.run();
  assert.equal(requests.length, 1);
  assert.equal(scheduled.delay, 300_000);
  page.document.hidden = false;
  scheduled.run();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests, ['/api/model-pool', '/api/model-pool']);
  assert.equal(scheduled.delay, 300_000);
  assert.match(nodes.get('#modelPoolStatus').textContent, /Pool checked.*Checks every 5 minutes/i);
});

test('manual pool refresh reloads saved Codex LB records without calling an unsupported refresh route', async () => {
  const source = await readFile(new URL('../public/providers.js', import.meta.url), 'utf8');
  const timerConstant = source.match(/^const codexRefreshMs = .*;$/m)[0];
  const refreshSource = source.slice(source.indexOf('let modelPoolVersion'), source.indexOf("codexRoot.addEventListener('click', async event => {"));
  const clickStart = source.indexOf("codexRoot.addEventListener('click', async event => {");
  const clickEnd = source.indexOf("providerRoot.querySelector('#providerImages')", clickStart);
  const clickSource = source.slice(clickStart, clickEnd);
  const nodes = new Map();
  const requests = [];
  let clickHandler;
  const page = vm.createContext({
    window: { addEventListener() {}, dispatchEvent() {} }, CustomEvent: class {},
    document: {
      hidden: false,
      addEventListener() {},
      querySelector(selector) {
        if (!nodes.has(selector)) nodes.set(selector, { textContent: '', hidden: false, value: '', checked: false, classList: { add() {}, remove() {} } });
        return nodes.get(selector);
      },
    },
    codexRoot: { getClientRects: () => [{}], addEventListener(_event, handler) { clickHandler = handler; } },
    api: async route => {
      requests.push(route);
      return { pool: { accounts: [], notice: '', usage: { requests: 0, tokens: 0, cachedInputTokens: 0, errors: 0 }, settings: { version: 1, routingStrategy: 'round_robin', stickyThreadsEnabled: false }, inferenceBaseUrl: 'http://127.0.0.1:2455' } };
    },
    renderCodexAccounts() {},
    clearTimeout() {},
    setTimeout() { return 1; },
    notify() {},
  });
  vm.runInContext(timerConstant + refreshSource + clickSource, page);
  const button = { disabled: false, hasAttribute: name => name === 'data-pool-refresh' };
  await clickHandler({ target: { closest: () => button } });
  assert.deepEqual(requests, ['/api/model-pool']);
  assert.match(nodes.get('#modelPoolStatus').textContent, /Pool checked.*Checks every 5 minutes/i);
  assert.equal(button.disabled, false);
});

test('pool refresh reads each workspace separately and reports missing data', async () => {
  const source = await readFile(new URL('../public/providers.js', import.meta.url), 'utf8');
  const timerConstant = source.match(/^const codexRefreshMs = .*;$/m)[0];
  const refreshSource = source.slice(source.indexOf('let modelPoolVersion'), source.indexOf("codexRoot.addEventListener('click'"));
  const nodes = new Map();
  const calls = [];
  let renders = 0;
  const page = vm.createContext({
    window: { addEventListener() {}, dispatchEvent() {} }, CustomEvent: class {},
    document: { hidden: false, addEventListener() {}, querySelector(selector) {
      if (!nodes.has(selector)) nodes.set(selector, { textContent: '', classList: { add() {}, remove() {} } });
      return nodes.get(selector);
    } },
    codexRoot: { getClientRects: () => [{}] },
    api: async route => {
      calls.push(route);
      if (route === '/api/model-pool') return { pool: { accounts: [{ id: 'one' }, { id: 'two' }], usage: {}, settings: { version: 1 } } };
      if (route.includes('/one/')) return { workspaceInfo: { supported: true, status: 'checked', workspaces: [{ plan: 'team', selected: false, available: true }] } };
      return { workspaceInfo: { supported: true, status: 'unavailable', workspaces: [] } };
    },
    renderCodexAccounts() { renders++; }, clearTimeout() {}, setTimeout() { return 1; },
  });
  vm.runInContext(timerConstant + refreshSource, page);
  await page.refreshModelPool();
  assert.deepEqual(calls, ['/api/model-pool', '/api/model-pool/accounts/one/workspaces', '/api/model-pool/accounts/two/workspaces']);
  assert.equal(renders, 4, 'render pool status, each account result, and the final status');
  assert.match(nodes.get('#codexWorkspaceStatus').textContent, /unavailable for 1 account/);
  const accounts = vm.runInContext('codexPoolAccounts', page);
  assert.equal(accounts[0].workspaceInfo.workspaces[0].plan, 'team');
  assert.equal(accounts[1].workspaceInfo.status, 'unavailable');
});

test('workspace results are visible while another account is still checking', async () => {
  const source = await readFile(new URL('../public/providers.js', import.meta.url), 'utf8');
  const code = source.match(/^const codexRefreshMs = .*;$/m)[0] + source.slice(source.indexOf('let modelPoolVersion'), source.indexOf("codexRoot.addEventListener('click'"));
  const nodes = new Map(); let release;
  const delayed = new Promise(resolve => { release = resolve; });
  const page = vm.createContext({
    document: {hidden:false,addEventListener(){},querySelector(key){if(!nodes.has(key))nodes.set(key,{textContent:'',classList:{add(){},remove(){}}});return nodes.get(key);}},
    window:{addEventListener(){},dispatchEvent(){}},CustomEvent:class {},codexRoot:{getClientRects:()=>[{}]},clearTimeout(){},setTimeout(){return 1;},renderCodexAccounts(){},
    api:async route => route === '/api/model-pool' ? {pool:{accounts:[{id:'one'},{id:'two'}],usage:{},settings:{version:1}}}
      : route.includes('/one/') ? {workspaceInfo:{supported:true,status:'checked',workspaces:[{plan:'plus'}]}} : await delayed
  });
  vm.runInContext(code,page);
  const refresh=page.refreshModelPool();
  try {
    await new Promise(resolve => setImmediate(resolve));
    const accounts=vm.runInContext('codexPoolAccounts',page);
    assert.equal(accounts[0].workspaceInfo.status,'checked');
    assert.equal(accounts[1].workspaceInfo.status,'checking');
  } finally { release({workspaceInfo:{supported:true,status:'checked',workspaces:[]}}); await refresh; }
});

test('returning to a hidden pool page resumes an interrupted workspace refresh', async () => {
  const source = await readFile(new URL('../public/providers.js', import.meta.url), 'utf8');
  const code = source.match(/^const codexRefreshMs = .*;$/m)[0] + source.slice(source.indexOf('let modelPoolVersion'), source.indexOf("codexRoot.addEventListener('click'"));
  const nodes = new Map();
  const requests = [];
  let onVisibility;
  const document = { hidden: false, addEventListener(_name, handler) { onVisibility = handler; }, querySelector(key) {
    if (!nodes.has(key)) nodes.set(key, { textContent: '', classList: { add() {}, remove() {} } });
    return nodes.get(key);
  } };
  const page = vm.createContext({ document, state: { data: { agents: [] } }, window: { addEventListener() {}, dispatchEvent() {} }, CustomEvent: class {}, codexRoot: { getClientRects: () => [{}] },
    api: async route => {
      requests.push(route);
      if (route === '/api/model-pool') return { pool: { accounts: [{ id: 'one' }, { id: 'two' }], usage: {}, settings: { version: 1 } } };
      if (requests.length === 2) document.hidden = true;
      return { workspaceInfo: { supported: true, status: 'checked', workspaces: [] } };
    }, renderCodexAccounts() {}, clearTimeout() {}, setTimeout() { return 1; } });
  vm.runInContext(code, page);
  await page.refreshModelPool();
  assert.equal(requests.filter(route => route.includes('/workspaces')).length, 1);
  document.hidden = false;
  onVisibility();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.filter(route => route.includes('/workspaces')).length, 3);
  assert.match(nodes.get('#codexWorkspaceStatus').textContent, /Workspace plans checked/);

  // Switching connection methods does not fire a document visibility event.
  let visible = false;
  page.codexRoot.getClientRects = () => visible ? [{}] : [];
  await page.refreshModelPool();
  assert.equal(requests.filter(route => route.includes('/workspaces')).length, 3);
  visible = true;
  page.resumeVisibleCodexPool();
  onVisibility();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.filter(route => route.includes('/workspaces')).length, 5);
  assert.equal(requests.filter(route => route === '/api/model-pool').length, 4);
  assert.match(nodes.get('#codexWorkspaceStatus').textContent, /Workspace plans checked/);
});

test('an unsupported workspace lookup does not erase another account’s successful result', async () => {
  const source = await readFile(new URL('../public/providers.js', import.meta.url), 'utf8');
  const code = source.match(/^const codexRefreshMs = .*;$/m)[0] + source.slice(source.indexOf('let modelPoolVersion'), source.indexOf("codexRoot.addEventListener('click'"));
  const nodes = new Map();
  const page = vm.createContext({
    document: { hidden: false, addEventListener() {}, querySelector(key) {
      if (!nodes.has(key)) nodes.set(key, { textContent: '', classList: { add() {}, remove() {} } });
      return nodes.get(key);
    } },
    window: { addEventListener() {}, dispatchEvent() {} }, CustomEvent: class {},
    codexRoot: { getClientRects: () => [{}] }, clearTimeout() {}, setTimeout() { return 1; }, renderCodexAccounts() {},
    api: async route => route === '/api/model-pool'
      ? { pool: { accounts: [{ id: 'one' }, { id: 'two' }], usage: {}, settings: { version: 1 } } }
      : { workspaceInfo: route.includes('/one/') ? { supported: true, status: 'checked', workspaces: [{ plan: 'business' }] } : { supported: false, status: 'unavailable', workspaces: [] } }
  });
  vm.runInContext(code, page);
  await page.refreshModelPool();
  const accounts = vm.runInContext('codexPoolAccounts', page);
  assert.equal(accounts[0].workspaceInfo.workspaces[0].plan, 'business');
  assert.equal(accounts[1].workspaceInfo.supported, false);
});
