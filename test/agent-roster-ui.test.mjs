import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';

const source = await fs.readFile(new URL('../public/agent-ui.js', import.meta.url), 'utf8');
const rendererSource = await fs.readFile(new URL('../public/view-renderers.js', import.meta.url), 'utf8');
const helpers = source.slice(source.indexOf('function usesPairedAgentModel('), source.indexOf('function renderAgentCard(')) + source.slice(source.indexOf('function agentRosterAccountLabel('), source.indexOf('function renderAgents()'));

test('a saved Codex model missing from the current catalog has a readable unavailable label', () => {
  const context = vm.createContext({});
  vm.runInContext(helpers + '\nthis.savedModelLabel = agentSavedModelLabel;', context);
  assert.equal(context.savedModelLabel('harness:codex:model:gpt-6-luna'), 'Codex · gpt-6-luna · not in current model list');
  assert.equal(context.savedModelLabel('provider:removed:model'), 'Disconnected model');
  assert.equal(context.savedModelLabel(''), 'Default');
});

test('agent interface retries a failed roster refresh without a request loop', async () => {
  const script = await fs.readFile(new URL('../public/agent-interface.js', import.meta.url), 'utf8');
  const code = script.slice(script.indexOf('  let rosterStream;'), script.indexOf('  async function start()'));
  const handlers = {}; let retry; let calls = 0; let renders = 0;
  const context = vm.createContext({ latestState: { agents: [], agentLinks: [] }, latestManifest: {},
    document: { hidden: false, activeElement: null, addEventListener() {} },
    window: { addEventListener() {} }, clearTimeout(){}, setTimeout(fn, delay){retry={fn,delay};return 1;}, refreshWorkbenchPool() {}, EventSource: class { addEventListener(name, handler) { handlers[name] = handler; } },
    request: async () => { if (++calls === 1) throw new Error('temporary failure'); return { agents: [{ id: 'new' }], agentLinks: [] }; },
    render() { renders++; } });
  vm.runInContext(code, context);
  context.monitorRoster(); handlers['agent-profiles-changed']();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1);
  assert.equal(retry.delay,5000); retry.fn(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 2); assert.equal(context.latestState.agents[0].id, 'new'); assert.equal(renders, 1);
});

test('agent interface preserves its roster and retries an incomplete response', async () => {
  const script=await fs.readFile(new URL('../public/agent-interface.js',import.meta.url),'utf8');
  const code=script.slice(script.indexOf('  let rosterStream;'),script.indexOf('  async function start()'));
  const handlers={}; let retry; let calls=0;
  const context=vm.createContext({latestState:{agents:[{id:'saved'}],agentLinks:[]},latestManifest:{},
    document:{hidden:false,activeElement:null,addEventListener(){}},window:{addEventListener(){}},clearTimeout(){},setTimeout(fn,delay){retry={fn,delay};return 1;},
    refreshWorkbenchPool(){},EventSource:class{addEventListener(name,fn){handlers[name]=fn;}},
    request:async()=>++calls===1?{agents:[{id:'partial'}]}:{agents:[{id:'current'}],agentLinks:[]},render(){}});
  vm.runInContext(code,context); context.monitorRoster(); handlers['agent-profiles-changed']();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(context.latestState.agents[0].id,'saved'); assert.equal(retry.delay,5000);
  retry.fn(); await new Promise(resolve=>setImmediate(resolve));
  assert.equal(context.latestState.agents[0].id,'current');
});

test('agent interface defers skill updates until an active editor loses focus', async () => {
  const script = await fs.readFile(new URL('../public/agent-interface.js', import.meta.url), 'utf8');
  const code = script.slice(script.indexOf('  let rosterStream;'), script.indexOf('  async function start()'));
  const handlers = {}; const documentHandlers = {}; let refreshes = 0; let selectedStore = 'skills';
  const context = vm.createContext({ latestState: {}, latestManifest: {}, memoryRecall: { refresh() { refreshes++; } },
    document: { hidden: false, activeElement: { closest: () => true, matches: () => true },
      querySelector: () => ({ value: selectedStore }), addEventListener(name, handler) { documentHandlers[name] = handler; } },
    window: { addEventListener() {} }, clearTimeout(){}, setTimeout(fn) { fn(); }, EventSource: class { addEventListener(name, handler) { handlers[name] = handler; } },
    request: async () => ({agents:[],agentLinks:[]}), render() {} });
  vm.runInContext(code, context); context.monitorRoster(); handlers['agent-skills-changed']();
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
  const script = await fs.readFile(new URL('../public/agent-interface.js', import.meta.url), 'utf8');
  const code = script.slice(script.indexOf('  let rosterStream;'), script.indexOf('  async function start()'));
  const handlers = {}, documentHandlers = {}; let streams = 0, closes = 0, poolChecks = 0;
  const context = vm.createContext({ latestState:{ agents:[], agentLinks:[] }, latestManifest:{}, memoryRecall:null, poolStatusStopped:false, poolStatusTimer:0,
    document:{ hidden:false, activeElement:null, querySelector:() => null, addEventListener(name, fn) { documentHandlers[name] = fn; } },
    window:{ addEventListener(name, fn) { handlers[name] = fn; } }, setTimeout, clearTimeout,
    EventSource:class { constructor() { streams++; } addEventListener() {} close() { closes++; } },
    refreshWorkbenchPool() { poolChecks++; }, request:async () => ({ agents:[], agentLinks:[] }), render() {} });
  vm.runInContext(code, context); context.monitorRoster();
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
  assert.equal(context.model({ ...item, transport: 'agent-link' }, unlinked), 'Managed in agent’s app');
  assert.equal(context.model({ id: 'local', transport: 'local-opencode', model: 'local-model' }, state), 'local-model');
  assert.equal(context.model({ id: 'local', transport: 'local-opencode' }, state), 'not-configured');
});

function roster(links) {
  const context = { state: { data: { agentLinks: links } }, window: {}, Intl, Date };
  vm.runInNewContext(rendererSource, context);
  vm.runInNewContext(`${helpers}\nthis.findLink = agentRosterLink; this.presence = agentRosterPresence; this.accountLabel = agentRosterAccountLabel;`, context);
  return context;
}

test('a phone-created agent without a model is not labeled as iLands or ready', () => {
  const nodes = new Map();
  const $ = selector => {
    if (!nodes.has(selector)) nodes.set(selector, { value: selector === '#agentSearch' ? '' : 'all', innerHTML: '', textContent: '', setAttribute() {}, addEventListener() {}, closest: () => ({ setAttribute() {} }), classList: { toggle() {} } });
    return nodes.get(selector);
  };
  const context = {
    state: { data: { agents: [{ id: 'a', name: 'Test', transport: 'browser', accountLabel: 'Standalone browser', status: 'local_ready', model: '' }], agentLinks: [] } },
    window: { HexiGridAndroidProviderHttp: {}, HexiGridViewRenderers: { orderAgents: agents => agents } },
    $, document: { querySelector: $ }, modelInfo: () => undefined, avatarMarkup: () => '',
    agentListLabel: item => item.name, escapeHtml: String, statusLabel: () => 'Local ready', statusClass: () => ''
  };
  const render = source.slice(source.indexOf('function renderAgents()'), source.indexOf('function updateAgentModelConnection()'));
  vm.runInNewContext(`${helpers}\n${render}\nrenderAgents();`, context);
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
    { id: 'old-revoked', agentId: 'serenity', authorizationStatus: 'revoked', connectedAt: '2026-09-23T10:00:00Z', status: 'revoked' },
    { id: 'live-earlier', agentId: 'serenity', authorizationStatus: 'connected', connectedAt: '2026-09-23T11:00:00Z', heartbeat: { state: 'offline' } },
    { id: 'live-later', agentId: 'serenity', authorizationStatus: 'connected', connectedAt: '2026-09-23T12:00:00Z', heartbeat: { state: 'online' } },
    { id: 'different-agent', agentId: 'other', authorizationStatus: 'connected', connectedAt: '2026-09-23T13:00:00Z' }
  ];
  const ui = roster(links);
  assert.equal(ui.findLink({ id: 'serenity', transport: 'ilands-link' })?.id, 'live-later');
  assert.equal(ui.presence(ui.findLink({ id: 'serenity', transport: 'ilands-link' })).label, 'Online');
  assert.equal(ui.findLink({ id: 'local', transport: 'local-opencode' }), null);
  assert.equal(roster([links[0]]).findLink({ id: 'serenity', transport: 'ilands-link' }), null);
});

test('authorized but heartbeat-idle links preserve pairing in the roster', () => {
  const ui = roster([{ id: 'link', agentId: 'serenity', authorizationStatus: 'connected', heartbeat: { state: 'offline' } }]);
  assert.equal(ui.presence(ui.findLink({ id: 'serenity', transport: 'ilands-link' })).label, 'Paired · heartbeat idle');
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

test('the shared status distinguishes a synced account, model policy, and a host-only agent', () => {
  const modelId = 'provider:grok-account:org/model:revision';
  const provider = { id: 'grok-account', apiStyle: 'grok-oauth', hasKey: false };
  const state = { data: { providers: [provider], agentLinks: [], bridge: { standaloneBrowser: true } } };
  let allowed = true;
  const context = { state, window: {}, modelInfo: () => provider.hasKey ? { id: modelId } : undefined,
    modelAllowedByPreference: () => allowed, providerUsesAccountSignIn: item => item.apiStyle === 'grok-oauth' };
  const status = vm.runInNewContext(`${helpers}\nagentRosterConnectionState`, context);
  const agent = { id: 'qa', transport: 'browser', status: 'local_ready', model: modelId };
  assert.equal(status(agent).label, 'Sign-in needed');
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
