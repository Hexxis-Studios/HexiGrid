import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';

const source = await fs.readFile(new URL('../public/agent-ui.js', import.meta.url), 'utf8');
const rendererSource = await fs.readFile(new URL('../public/view-renderers.js', import.meta.url), 'utf8');
test('profile offers plan access only for a blocked plan and preserves the draft model', async () => {
  const state = { data: { settings: { modelPolicy: 'free-only' } } };
  const elements = new Map();
  const $ = id => {
    if (!elements.has(id)) elements.set(id, { focus() {}, hidden: true });
    return elements.get(id);
  };
  let click;
  const models = [{ free: false, planAccess: true }, { free: false }];
  const context = vm.createContext({ state, $, availableModels: () => models,
    document: { querySelector: () => ({ addEventListener: (_, fn) => { click = fn; } }) },
    updateSettings: async patch => { Object.assign(state.data.settings, patch); return true; },
    modelOptions: value => value });
  context.window = context;
  for (const file of ['model-cost-policy.js', 'model-selection.js']) {
    const content = await fs.readFile(new URL('../public/' + file, import.meta.url), 'utf8');
    vm.runInContext(file === 'model-selection.js' ? content.match(/function modelAllowedByPreference.*$/m)[0] : content, context);
  }
  vm.runInContext(source.slice(source.indexOf('function renderAgentModelPolicy'), source.indexOf('function updateAgentConnectionSummary')), context);
  const button = $('#allowConnectedPlans');
  context.renderAgentModelPolicy(true);
  assert.equal(button.hidden, true);
  context.renderAgentModelPolicy(false);
  assert.equal(button.hidden, false);
  $('#agentModel').value = 'draft';
  await click({ currentTarget: button });
  assert.equal(state.data.settings.modelPolicy, 'free-and-plans');
  assert.equal($('#agentModel').value, 'draft');
  assert.equal(button.hidden, true);
  assert.equal($('#agentModelPolicyHint').hidden, false);
});
const helpers = source.slice(source.indexOf('function usesPairedAgentModel('), source.indexOf('function renderAgentCard(')) + source.slice(source.indexOf('function agentRosterAccountLabel('), source.indexOf('function renderAgents()'));

test('a saved Codex model missing from the current catalog has a readable unavailable label', () => {
  const context = vm.createContext({});
  vm.runInContext(helpers + '\nthis.savedModelLabel = agentSavedModelLabel;', context);
  assert.equal(context.savedModelLabel('harness:codex:model:gpt-6-luna'), 'Codex · gpt-6-luna · not in current model list');
  assert.equal(context.savedModelLabel('provider:removed:model'), 'Disconnected model');
  assert.equal(context.savedModelLabel(''), 'Default');
});

const agentInterface = await fs.readFile(new URL('../public/agent-interface.js', import.meta.url), 'utf8');
const rosterMonitor = agentInterface.match(/^  const phoneDialog = .*$/m)[0] + '\n' +
  agentInterface.slice(agentInterface.indexOf('  let rosterStream;'), agentInterface.indexOf('  async function start()'));

test('agent interface retries a failed roster refresh without a request loop', async () => {
  const handlers = {}; let retry; let calls = 0; let renders = 0;
  const context = vm.createContext({ latestState: { agents: [], agentLinks: [] }, latestManifest: {},
    document: { hidden: false, activeElement: null, addEventListener() {} },
    window: { addEventListener() {} }, clearTimeout(){}, setTimeout(fn, delay){retry={fn,delay};return 1;}, refreshWorkbenchPool() {}, EventSource: class { addEventListener(name, handler) { handlers[name] = handler; } },
    request: async () => { if (++calls === 1) throw new Error('temporary failure'); return { agents: [{ id: 'new' }], agentLinks: [] }; },
    render() { renders++; } });
  vm.runInContext(rosterMonitor, context);
  context.monitorRoster(); handlers['agent-profiles-changed']();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1);
  assert.equal(retry.delay,5000); retry.fn(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 2); assert.equal(context.latestState.agents[0].id, 'new'); assert.equal(renders, 1);
});

test('agent interface preserves its roster and retries an incomplete response', async () => {
  const handlers={}; let retry; let calls=0;
  const context=vm.createContext({latestState:{agents:[{id:'saved'}],agentLinks:[]},latestManifest:{},
    document:{hidden:false,activeElement:null,addEventListener(){}},window:{addEventListener(){}},clearTimeout(){},setTimeout(fn,delay){retry={fn,delay};return 1;},
    refreshWorkbenchPool(){},EventSource:class{addEventListener(name,fn){handlers[name]=fn;}},
    request:async()=>++calls===1?{agents:[{id:'partial'}]}:{agents:[{id:'current'}],agentLinks:[]},render(){}});
  vm.runInContext(rosterMonitor,context); context.monitorRoster(); handlers['agent-profiles-changed']();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(context.latestState.agents[0].id,'saved'); assert.equal(retry.delay,5000);
  retry.fn(); await new Promise(resolve=>setImmediate(resolve));
  assert.equal(context.latestState.agents[0].id,'current');
});

test('agent interface defers skill updates until an active editor loses focus', async () => {
  const handlers = {}; const documentHandlers = {}; let refreshes = 0; let selectedStore = 'skills';
  const context = vm.createContext({ latestState: {}, latestManifest: {}, memoryRecall: { refresh() { refreshes++; } },
    document: { hidden: false, activeElement: { closest: () => true, matches: () => true },
      querySelector: () => ({ value: selectedStore }), addEventListener(name, handler) { documentHandlers[name] = handler; } },
    window: { addEventListener() {} }, clearTimeout(){}, setTimeout(fn) { fn(); }, EventSource: class { addEventListener(name, handler) { handlers[name] = handler; } },
    request: async () => ({agents:[],agentLinks:[]}), render() {} });
  vm.runInContext(rosterMonitor, context); context.monitorRoster(); handlers['agent-skills-changed']();
  assert.equal(refreshes, 0);
  context.document.activeElement = null; documentHandlers.focusout(); assert.equal(refreshes, 1);
  // The memory view refresh is asynchronous; let its in-flight request settle
  // before checking that a second invalidation can start another refresh.
  await new Promise(resolve => setImmediate(resolve));
  selectedStore = 'facts'; context.document.activeElement = { closest: () => true, matches: () => true };
  handlers['agent-memory-changed'](); assert.equal(refreshes, 1);
  context.document.activeElement = null; documentHandlers.focusout(); assert.equal(refreshes, 2);
  await new Promise(resolve => setImmediate(resolve));
  handlers.open(); handlers.open(); assert.equal(refreshes, 3);
});

test('agent interface restores its event stream after a cached-page return', async () => {
  const handlers = {}, documentHandlers = {}; let streams = 0, closes = 0, poolChecks = 0;
  const context = vm.createContext({ latestState:{ agents:[], agentLinks:[] }, latestManifest:{}, memoryRecall:null, poolStatusStopped:false, poolStatusTimer:0,
    document:{ hidden:false, activeElement:null, querySelector:() => null, addEventListener(name, fn) { documentHandlers[name] = fn; } },
    window:{ addEventListener(name, fn) { handlers[name] = fn; } }, setTimeout, clearTimeout,
    EventSource:class { constructor() { streams++; } addEventListener() {} close() { closes++; } },
    refreshWorkbenchPool() { poolChecks++; }, request:async () => ({ agents:[], agentLinks:[] }), render() {} });
  vm.runInContext(rosterMonitor, context); context.monitorRoster();
  handlers.pagehide(); assert.equal(closes, 1);
  handlers.pageshow({ persisted:true }); assert.equal(streams, 2); assert.equal(poolChecks, 1);
});

test('paired choices exclude removed profiles and revoked links while keeping same-name agents separate', () => {
  const context = { window: {} };
  vm.runInNewContext(rendererSource, context);
  const result = context.window.HexiGridViewRenderers.currentAgentLinks({
    agents: [{ id: 'muse' }, { id: 'ilands' }, { id: 'codex-local' }],
    agentLinks: [
      { id: 'muse-link', agentId: 'muse', authorizationStatus: 'connected', status: 'offline', identity: { name: 'Same name' } },
      { id: 'ilands-link', agentId: 'ilands', authorizationStatus: 'connected', status: 'offline', identity: { name: 'Same name' } },
      { id: 'deleted-test', agentId: 'removed', authorizationStatus: 'connected', status: 'online' },
      { id: 'revoked', agentId: 'muse', authorizationStatus: 'revoked', status: 'revoked' }
    ]
  });
  assert.deepEqual(Array.from(result, link => link.id), ['muse-link', 'ilands-link']);
});

test('startup retires orphan credentials once without altering retained agents or their grants', async () => {
  const server = await fs.readFile(new URL('../server.mjs', import.meta.url), 'utf8');
  const migration = server.slice(server.indexOf('  let revokedOrphanLinks = false;'), server.indexOf('  if (needsLegacyMediaGrantMigration)'));
  const keep = { id: 'keep', agentId: 'present', status: 'connected', capabilities: ['camera-view'], tokenHash: 'unchanged' };
  const orphan = { id: 'orphan', agentId: 'removed', status: 'connected', capabilities: ['desktop-control'] };
  const receipts = [];
  const context = { state: { agents: [{ id: 'present' }], agentLinks: [keep, orphan], settings: { desktopBridge: { linkId: 'orphan', enabled: true } } },
    revokeAgentLink: link => { link.status = 'revoked'; }, stopDesktopBridge: () => ({ enabled: false }), addReceipt: item => receipts.push(item) };
  vm.runInNewContext(`${migration}\nthis.changed = revokedOrphanLinks;`, context);
  assert.equal(context.changed, true);
  assert.equal(orphan.status, 'revoked');
  assert.deepEqual(keep, { id: 'keep', agentId: 'present', status: 'connected', capabilities: ['camera-view'], tokenHash: 'unchanged' });
  assert.equal(context.state.settings.desktopBridge.enabled, false);
  assert.equal(receipts.length, 1);
  vm.runInNewContext(`{${migration}\nthis.changed = revokedOrphanLinks;}`, context);
  assert.equal(context.changed, false);
  assert.equal(receipts.length, 1);
});

test('agent interface roster uses live Link standing rather than stale profile connected status', async () => {
  const script = await fs.readFile(new URL('../public/agent-interface.js', import.meta.url), 'utf8');
  const helper = script.slice(script.indexOf('  function rosterStanding('), script.indexOf('  const interfaceRoot'));
  const context = { window: {}, Intl, Date, connectedLinks: state => state.agentLinks.filter(link => link.authorizationStatus === 'connected') };
  vm.runInNewContext(rendererSource, context);
  vm.runInNewContext(`${helper}\nthis.standing = rosterStanding; this.model = rosterModel;`, context);
  const item = { id: 'qa', transport: 'ilands-link', status: 'connected' };
  const state = { agentLinks: [{ agentId: 'qa', authorizationStatus: 'revoked', heartbeat: { state: 'online' } }] };
  assert.equal(context.standing(item, state), 'No active link');
  state.agentLinks.push({ agentId: 'qa', authorizationStatus: 'connected', heartbeat: { state: 'offline' } });
  assert.equal(context.standing(item, state), 'Paired · heartbeat idle');
  state.agentLinks[1].heartbeat.state = 'online';
  assert.equal(context.standing(item, state), 'Online');
  assert.equal(context.standing({ transport: 'local-opencode', status: 'local_ready' }, state), 'Local ready');
  context.window.HexiGridPoolStatus = () => 'reauth_required';
  assert.equal(context.standing({ id:'pooled', transport:'local-opencode', status:'local_ready', codexPoolAccountId:'pool' }, state), 'Pool · sign-in needed');
  assert.equal(context.standing({ ...item, transport: 'agent-link' }, state), 'Online');
  assert.equal(context.standing({ ...item, transport: 'local-opencode' }, state), 'Online');
  assert.equal(context.model({ ...item, model: 'harness:codex:default' }, state), 'Managed in agent’s app');
  assert.equal(context.model({ ...item, transport: 'local-opencode' }, state), 'Managed in agent’s app');
  const unlinked = { agentLinks: [] };
  assert.equal(context.standing({ ...item, transport: 'agent-link' }, unlinked), 'No active link');
  assert.equal(context.model({ ...item, transport: 'agent-link' }, unlinked), 'No active link');
  assert.equal(context.model({ id: 'local', transport: 'local-opencode', model: 'local-model' }, state), 'local-model');
  assert.equal(context.model({ id: 'local', transport: 'local-opencode' }, state), 'not-configured');
});

function roster(links) {
  const context = { state: { data: { agentLinks: links } }, window: {}, Intl, Date };
  vm.runInNewContext(rendererSource, context);
  vm.runInNewContext(`${helpers}\nthis.findLink = agentRosterLink; this.presence = agentRosterPresence; this.accountLabel = agentRosterAccountLabel;`, context);
  return context;
}

function rosterView(agents, host = true) {
  const nodes = new Map();
  const $ = selector => {
    if (!nodes.has(selector)) nodes.set(selector, { value: selector === '#agentSearch' ? '' : 'all', innerHTML: '', textContent: '', setAttribute() {}, addEventListener() {}, closest: () => ({ setAttribute() {} }), classList: { toggle() {} } });
    return nodes.get(selector);
  };
  const context = {
    state: { data: { agents, agentLinks: [] } },
    window: { HexiGridAndroidProviderHttp: {}, HexiGridViewRenderers: { orderAgents: agents => agents } },
    $, document: { querySelector: $ }, isHostBrowser: () => host, modelInfo: () => undefined, avatarMarkup: () => '',
    agentListLabel: item => item.name, escapeHtml: String, statusLabel: () => 'Local ready', statusClass: () => ''
  };
  const render = source.slice(source.indexOf('function renderAgents()'), source.indexOf('function updateAgentModelConnection()'));
  vm.runInNewContext(`${helpers}\n${render}\nrenderAgents();`, context);
  return { nodes, $, render: context.renderAgents, context };
}

test('standalone roster leaves unchanged rows in place and updates portraits by agent ID', async () => {
  const agents = ['alpha','beta'].map(id => ({ id, name:'Scout', transport:'browser', avatarImage:'data:image/png;base64,'+id }));
  const { $, context, render } = rosterView(agents, false);
  context.state.data.bridge = { standaloneBrowser:true };
  context.initials = () => 'S';
  context.colorTile = () => '';
  context.safeAgentColor = () => '#fff';
  const app = await fs.readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  vm.runInNewContext(app.slice(app.indexOf('function avatarMarkup('), app.indexOf("document.addEventListener('error'", app.indexOf('function avatarMarkup('))), context);
  const list = $('#agentsList');
  const photos = agents.slice().reverse().map(({ id }) => ({
    closest: () => ({ dataset: { agentId:id } }), getAttribute() { return this.src; },
    parentElement: { classList: { add() {} } }
  }));
  list.querySelectorAll = () => photos;
  let writes = 0;
  Object.defineProperty(list, 'innerHTML', { set(value) {
    writes++;
    assert.doesNotMatch(value, /base64/);
    assert.match(value, /decoding="async"/);
    this.firstElementChild = {};
  } });
  render();
  assert.equal(photos[1].src, agents[0].avatarImage);
  agents[0].avatarImage = 'data:image/png;base64,new';
  render();
  assert.equal(photos[1].src, agents[0].avatarImage);
  assert.equal(photos[0].src, agents[1].avatarImage);
  assert.equal(writes, 1);
  agents[1].name = 'Updated';
  render();
  assert.equal(writes, 2);
});

test('host roster shows the next autonomy action with the agent name and explicit target setting', () => {
  const agents = [
    { id: 'a', name: 'Nia', transport: 'browser', autonomy: { enabled: true } },
    { id: 'b', name: 'Sol', transport: 'agent-link', autonomy: { enabled: false } },
    { id: 'c', name: 'Kai', transport: 'agent-link' }
  ];
  const { $ } = rosterView(agents);
  const html = $('#agentsList').innerHTML;
  assert.match(html, /data-action="set-agent-autonomy" data-agent-id="a" data-enabled="false" aria-label="Pause autonomy for Nia">Pause autonomy/);
  assert.match(html, /data-agent-id="b" data-enabled="true" aria-label="Resume autonomy for Sol">Resume autonomy/);
  assert.match(html, /data-agent-id="c" data-enabled="true" aria-label="Enable autonomy for Kai">Enable autonomy/);
  assert.doesNotMatch(rosterView(agents, false).$('#agentsList').innerHTML, /set-agent-autonomy/);
});

test('native wake email is a separate opt-in and a stale profile does not undo a pause', () => {
  const { $ } = rosterView([]);
  const item = { id: 'a', transport: 'agent-link' };
  const link = { agentId: 'a', authorizationStatus: 'connected', identity: { framework: 'iLands' } };
  const context = vm.createContext({ $, state: { data: { agentLinks: [link] } } });
  vm.runInContext(helpers + source.slice(source.indexOf('function hasNativeIlandsLink('), source.indexOf('function openIlandsEmailSetup(')), context);
  const patch = () => ({ ...context.agentAutonomyPatch(item) });
  const wake = $('#agentAutonomyWakeEmail');
  context.loadAgentAutonomy(item);
  assert.equal($('#agentAutonomyWakeRow').hidden, false);
  assert.equal(wake.disabled, true);
  $('#agentAutonomy').checked = true;
  $('#agentAutonomy').onchange();
  assert.equal(wake.disabled, true, 'chat delivery must be confirmed separately');
  $('#ilandsChatEmailEnabled').checked = true;
  $('#ilandsChatEmailEnabled').onchange();
  assert.equal(wake.disabled, false);
  assert.equal(wake.checked, false);
  assert.deepEqual(patch(), { autonomyEnabled: true });
  wake.checked = true;
  assert.deepEqual(patch(), { autonomyEnabled: true, autonomyWakeEmail: true });
  $('#ilandsChatEmailEnabled').checked = false;
  $('#ilandsChatEmailEnabled').onchange();
  assert.equal(wake.checked, false);
  assert.deepEqual(patch(), { autonomyEnabled: true });
  $('#ilandsChatEmailEnabled').checked = true;
  item.autonomy = { enabled: true, allowWakeEmail: true };
  context.loadAgentAutonomy(item);
  assert.equal(wake.checked, true);
  wake.checked = false;
  assert.deepEqual(patch(), { autonomyWakeEmail: false });
  wake.checked = true;
  item.autonomy = { enabled: false, allowWakeEmail: false };
  assert.deepEqual(patch(), {});
  link.purpose = 'profile-return';
  context.loadAgentAutonomy(item);
  assert.equal($('#agentAutonomyWakeRow').hidden, true);
  assert.equal(wake.checked, false);
  wake.checked = true;
  assert.deepEqual(patch(), {});
});

test('first agent choices use the existing pairing, profile and model setup routes', () => {
  const { $ } = rosterView([]);
  assert.equal($('#view-agents .filter-row').hidden, true);
  assert.match($('#agentsList').innerHTML, /data-action="open-agent-link-invite"/);
  assert.match($('#agentsList').innerHTML, /data-action="choose-agent-source" data-source="local"/);
  assert.match($('#agentsList').innerHTML, /data-view-target="providers"/);
});

test('roster search combines words across fields and clears filters without resetting sort', () => {
  const { $, render } = rosterView([
    { id: 'a', name: 'Nia', transport: 'browser', specialties: ['Editing'] },
    { id: 'b', name: 'Sol', transport: 'agent-link', model: 'old-model' }
  ]);
  $('#agentSort').value = 'name';
  $('#agentSearch').value = 'EDITING   nia choose';
  render();
  assert.match($('#agentsList').innerHTML, /Edit Nia/);
  assert.doesNotMatch($('#agentsList').innerHTML, /Edit Sol/);
  $('#agentSearch').value = 'old-model';
  render();
  assert.match($('#agentsList').innerHTML, /No matching agents/);
  $('#agentSourceFilter').value = 'local';
  $('#agentStatusFilter').value = 'ready';
  let focused = false;
  $('#agentSearch').focus = () => { focused = true; };
  $('#agentClearFilters').onclick();
  assert.equal($('#agentRosterCount').textContent, '2 agents');
  assert.equal($('#agentClearFilters').hidden, true);
  assert.equal($('#agentSort').value, 'name');
  assert.equal(focused, true);
});

test('a phone-created agent without a model is not labeled as iLands or ready', () => {
  const { nodes } = rosterView([{ id: 'a', name: 'Test', transport: 'browser', accountLabel: 'Standalone browser', status: 'local_ready', model: '' }]);
  assert.match(nodes.get('#agentsList').innerHTML, /On this device/);
  assert.match(nodes.get('#agentsList').innerHTML, /Choose a model/);
  assert.doesNotMatch(nodes.get('#agentsList').innerHTML, /iLands|Claude Code|Local ready/);
});

test('a local agent with a disconnected provider needs attention', () => {
  const context = { state: { data: { agentLinks: [] } }, window: {},
    modelInfo: () => undefined, statusLabel: () => 'Local ready', statusClass: () => '' };
  vm.runInNewContext(`${helpers}\nthis.connection = agentRosterConnectionState;`, context);
  const result = context.connection({ id: 'a', transport: 'local-opencode', status: 'local_ready', model: 'provider:removed:model' });
  assert.equal(result.label, 'Model unavailable');
  assert.equal(result.health, 'attention');
});

test('a pooled agent is shown as assigned rather than verified ready in the shared status', () => {
  const context = { state: { data: { agentLinks: [] } }, window: {}, modelInfo: () => ({}),
    statusLabel: () => 'Local ready', statusClass: () => '' };
  vm.runInNewContext(`${helpers}\nthis.connection = agentRosterConnectionState;`, context);
  vm.runInNewContext(rendererSource, context);
  const profile = { id: 'pool-agent', transport: 'local-opencode', status: 'local_ready', codexPoolAccountId: 'pool-id' };
  assert.equal(context.connection(profile).label, 'Pool account assigned');
  assert.equal(context.connection(profile).health, 'waiting');
  context.window.HexiGridPoolStatus = () => 'reauth_required';
  assert.equal(context.connection(profile).label, 'Pool · sign-in needed');
  assert.equal(context.connection(profile).health, 'attention');
  context.window.HexiGridPoolStatus = () => 'active';
  assert.equal(context.connection(profile).label, 'Pool · active');
  assert.equal(context.connection(profile).health, 'ready');
});

test('agent roster identifies the newest authorized link without treating a revoked link as live', () => {
  const links = [
    { id: 'old-revoked', agentId: 'aster', authorizationStatus: 'revoked', connectedAt: '2026-09-23T10:00:00Z', status: 'revoked' },
    { id: 'live-earlier', agentId: 'aster', authorizationStatus: 'connected', connectedAt: '2026-09-23T11:00:00Z', heartbeat: { state: 'offline' } },
    { id: 'live-later', agentId: 'aster', authorizationStatus: 'connected', connectedAt: '2026-09-23T12:00:00Z', heartbeat: { state: 'online' } },
    { id: 'different-agent', agentId: 'other', authorizationStatus: 'connected', connectedAt: '2026-09-23T13:00:00Z' }
  ];
  const ui = roster(links);
  assert.equal(ui.findLink({ id: 'aster', transport: 'ilands-link' })?.id, 'live-later');
  assert.equal(ui.presence(ui.findLink({ id: 'aster', transport: 'ilands-link' })).label, 'Online');
  assert.equal(ui.findLink({ id: 'local', transport: 'local-opencode' }), null);
  assert.equal(roster([links[0]]).findLink({ id: 'aster', transport: 'ilands-link' }), null);
});

test('authorized but heartbeat-idle links preserve pairing in the roster', () => {
  const ui = roster([{ id: 'link', agentId: 'aster', authorizationStatus: 'connected', heartbeat: { state: 'offline' } }]);
  assert.equal(ui.presence(ui.findLink({ id: 'aster', transport: 'ilands-link' })).label, 'Paired · heartbeat idle');
});

test('legacy link labels do not misidentify a provider-neutral agent as iLands', () => {
  const ui = roster([]);
  assert.equal(ui.accountLabel({ transport: 'ilands-link', accountLabel: 'Existing iLands account' }), 'Agent profile');
  assert.equal(ui.accountLabel({ transport: 'ilands-runner', accountLabel: 'Existing iLands account' }), 'Existing iLands account');
  assert.equal(ui.accountLabel({ transport: 'ilands-link', accountLabel: 'Owner-chosen label' }), 'Owner-chosen label');
});

test('blank roster labels reflect saved connections', () => {
  const ui = roster([
    { agentId: 'paired', authorizationStatus: 'connected' },
    { agentId: 'revoked', authorizationStatus: 'revoked' }
  ]);
  assert.equal(ui.accountLabel({ transport: 'local-opencode', model: 'harness:opencode:openai/shared' }), 'Uses the installed OpenCode connection');
  const codex = { transport: 'local-opencode', codexPoolAccountId: 'pool-account', accountLabel: ' ' };
  assert.equal(ui.accountLabel(codex), 'Codex pool account assigned');
  assert.equal(ui.accountLabel({ ...codex, accountLabel: 'Studio profile' }), 'Studio profile');
  assert.equal(ui.accountLabel({ ...codex, codexPoolAccountId: '' }), 'No account linked');
  assert.equal(ui.accountLabel({ id: 'paired', transport: 'agent-link' }), 'Agent Link paired');
  assert.equal(ui.accountLabel({ id: 'revoked', transport: 'agent-link' }), 'No account linked');
  assert.equal(ui.accountLabel({ transport: 'ilands-runner', runnerProfileId: 'runner', ilandsAgentId: 'remote-agent' }), 'iLands Runner linked');
});

test('overview connected metric counts live companion heartbeats, not stale authorizations', async () => {
  const script = await fs.readFile(new URL('../public/view-renderers.js', import.meta.url), 'utf8');
  const nodes = new Map();
  const context = { window: {} };
  vm.runInNewContext(script, context);
  const state = {
    data: {
      agents: [], rooms: [], activity: [],
      tasks: [...Array.from({length:6},(_,i)=>({id:String(i),name:'running task'})),
        {id:'r',name:'check this result',kind:'assignment',status:'awaiting_review'}],
      taskRuns:Array.from({length:6},(_,i)=>({taskId:String(i),status:'running'})),
      settings: { sync: { enabled: false }, subagents: { enabled: false } },
      runnerProfiles: [{ agentId: 'runner-agent', runtime: { running: true } }],
      agentLinks: [
        { id: 'live-link', agentId: 'link-agent', authorizationStatus: 'connected', heartbeat: { state: 'online' } },
        { id: 'idle-link', agentId: 'idle-agent', authorizationStatus: 'connected', heartbeat: { state: 'offline' } },
        { id: 'revoked-link', agentId: 'revoked-agent', authorizationStatus: 'revoked', heartbeat: { state: 'online' } }
      ]
    }
  };
  context.window.HexiGridViewRenderers.renderOverview({
    state, $: (selector) => { if (!nodes.has(selector)) nodes.set(selector, { closest: () => ({ setAttribute() {} }), classList: { toggle() {} } }); return nodes.get(selector); },
    escapeHtml: String, timeAgo: () => '', workMode: () => null, approvalProfile: () => null,
    renderAgentCard: () => ''
  });
  assert.equal(nodes.get('#metricConnected').textContent, '2');
  const list = nodes.get('#overviewLiveWork').innerHTML;
  assert.ok(list.includes('check this result') && list.indexOf('check this result') < list.indexOf('running task'));
  assert.match(nodes.get('#overviewTaskMeta').textContent,/1 awaiting review/);
});

test('overview excludes pooled profiles with expired or unreported account status', async () => {
  const nodes = new Map();
  const agents = ['active', 'expired', 'unknown'].map(id => ({ id, status:'local_ready', transport:'local-opencode', codexPoolAccountId:id }));
  const state = { data: { agents, rooms:[], activity:[], agentLinks:[], runnerProfiles:[], settings:{ sync:{enabled:false}, subagents:{enabled:false} } } };
  const context = { state, window: { HexiGridPoolStatus: id => ({ active:'active', expired:'reauth_required' })[id] || '' } };
  vm.runInNewContext(rendererSource, context);
  const standings = vm.runInNewContext(`${helpers}\nagentRosterConnectionState`, context);
  context.window.HexiGridViewRenderers.renderOverview({ state,
    $: selector => { if (!nodes.has(selector)) nodes.set(selector, { closest: () => ({ setAttribute() {} }), classList: { toggle() {} } }); return nodes.get(selector); },
    escapeHtml:String, timeAgo:() => '', workMode:() => null, approvalProfile:() => null, renderAgentCard:() => '', agentRosterConnectionState: standings });
  assert.equal(nodes.get('#metricConnected').textContent, '1');
});

test('the shared status distinguishes a synced account, model policy, and a host-only agent', async () => {
  const modelId = 'provider:grok-account:org/model:revision';
  const provider = { id: 'grok-account', apiStyle: 'grok-oauth', hasKey: false };
  const state = { data: { providers: [provider], agentLinks: [], bridge: { standaloneBrowser: true } } };
  let allowed = true;
  const context = { state, window: {}, modelInfo: () => provider.hasKey ? { id: modelId } : undefined,
    modelAllowedByPreference: () => allowed, URL };
  const app = await fs.readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  vm.runInNewContext(await fs.readFile(new URL('../public/connection-diagnostics.js', import.meta.url), 'utf8') +
    app.slice(app.indexOf('function providerUsesAccountSignIn('), app.indexOf('function activeRoom(')), context);
  const status = vm.runInNewContext(`${helpers}\nagentRosterConnectionState`, context);
  const agent = { id: 'qa', transport: 'browser', status: 'local_ready', model: modelId };
  assert.equal(status(agent).label, 'Sign-in needed');
  Object.assign(provider, { apiStyle: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com', requiresLocalApproval: true });
  assert.equal(status(agent).label, 'Key needed');
  provider.baseUrl = 'https://example.org';
  assert.equal(status(agent).label, 'Confirm on device');
  Object.assign(provider, { apiStyle: 'grok-oauth', requiresLocalApproval: false });
  provider.hasKey = true;
  assert.equal(status(agent).health, 'ready');
  allowed = false;
  assert.equal(status(agent).label, 'Unavailable under model policy');
  assert.equal(status({ ...agent, transport: 'local-opencode', model: 'harness:codex:model:gpt-6-luna' }).label, 'Needs desktop');
  const openCodeAgent = { ...agent, transport: 'local-opencode', model: 'harness:opencode:provider/model' };
  assert.equal(status(openCodeAgent).label, 'Needs desktop');
  state.data.bridge.standaloneBrowser = false;
  provider.hasKey = false;
  assert.equal(status(openCodeAgent).label, 'OpenCode model unavailable');
  provider.hasKey = true;
  assert.equal(status(openCodeAgent).label, 'Unavailable under model policy');
});

test('paired idle agents stay discoverable ahead of unlinked profiles without rewriting roster order', () => {
  const ui = roster([{ agentId: 'paired', authorizationStatus: 'connected', heartbeat: { state: 'offline' } }, { agentId: 'revoked', authorizationStatus: 'revoked' }]);
  const agents = [{ id: 'old' }, { id: 'revoked' }, { id: 'local', status: 'local_ready' }, { id: 'paired' }, { id: 'other' }];
  const result = ui.window.HexiGridViewRenderers.orderAgents(agents, ui.state.data.agentLinks);
  assert.deepEqual(Array.from(result, item => item.id), ['paired', 'local', 'old', 'revoked', 'other']);
  assert.deepEqual(agents.map(item => item.id), ['old', 'revoked', 'local', 'paired', 'other']);
});
