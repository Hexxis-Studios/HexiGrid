import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { workbenchGrants } from '../lib/agent-workbench.mjs';

const source = await readFile(new URL('../public/integrations.js', import.meta.url), 'utf8');
const permissionCss = await readFile(new URL('../public/identity.css', import.meta.url), 'utf8');

test('Manage access opens the selected profile even for records only and never falls through to a different device', () => {
  const links = [{ id:'a', agentId:'one', status:'connected' }, { id:'b', agentId:'two', status:'connected', purpose:'profile-return' }];
  const calls = [];
  const context = vm.createContext({
    window: {}, state: {data:{agentLinks:links, agents:links.map(link => ({id:link.agentId}))}},
    openAgentModal: (id, options) => calls.push([id, options.section]), feedback: () => calls.push(['gone']),
    showView: view => calls.push([view]), renderDesktopBridge() {}, document:{querySelector: () => null}
  });
  vm.runInContext(source.slice(source.indexOf('window.HexiGridManageAgentAccess =')), context);
  const open = context.window.HexiGridManageAgentAccess;
  open('b', { permissions: true });
  open('a', { permissions: true });
  open('a');
  links[1].status = 'revoked';
  open('b', { permissions: true });
  assert.deepEqual(calls, [['two','permissions'], ['one','permissions'], ['device-sharing'], ['gone']]);
});

test('active call controls stay available when another agent owns the desktop session', () => {
  const nodes = new Map();
  const node = selector => { if (!nodes.has(selector)) nodes.set(selector, {}); return nodes.get(selector); };
  const context = vm.createContext({ document: { querySelector: node },
    state: { data: { settings: { desktopBridge: { linkId: 'desktop-agent', enabled: true } } } },
    window: { HexiGridDesktopMedia: { state: () => ({}) }, HexiGridViewRenderers: { currentAgentLinks: () => [] } },
    desktopVoiceCall: { linkId: 'calling-agent', status: 'active', ownerMuted: false } });
  const start = source.indexOf('function renderDesktopVoiceCall()');
  const end = source.indexOf('async function refreshDesktopVoiceCall()', start);
  vm.runInContext(source.slice(start, end) + '\nrenderDesktopVoiceCall();', context);
  assert.equal(node('#desktopVoiceCallEnd').disabled, false);
  assert.equal(node('#desktopVoiceCallMute').disabled, false);
});

function renderProfilePermissions(agentId, profile, links) {
  const sourceStart = source.indexOf('const integrationPages = document.createElement');
  const start = source.indexOf('function renderProfileLinkPermissions(agentId)');
  const end = source.indexOf('function syncProfilePermissionGroups(root)', start);
  const panel = { hidden: true, open: true };
  const root = { innerHTML: '', dataset: {}, querySelectorAll: () => [] };
  const document = { querySelector(selector) {
    if (selector === '#agentPermissionsDisclosure') return panel;
    if (selector === '#agentProfilePermissions') return root;
    throw new Error('Unexpected selector: ' + selector);
  } };
  const context = vm.createContext({ document, state: { data: { agents: [profile], agentLinks: links } },
    desktopAdminStatus: { tasks: [] }, escapeHtml: String, syncProfilePermissionGroups() {} });
  assert.ok(sourceStart > 0 && start > sourceStart && end > start);
  vm.runInContext(source.slice(0, sourceStart) + source.slice(start, end) +
    '\nrenderProfileLinkPermissions(' + JSON.stringify(agentId) + ');', context);
  return { html: root.innerHTML, panel, root };
}

test('local and linked agents use the same profile permission editor', () => {
  const local = renderProfilePermissions('local-agent', {
    id: 'local-agent', grantedCapabilities: ['workbench-read', 'workbench-rooms']
  }, []);
  const linked = renderProfilePermissions('linked-agent', {
    id: 'linked-agent', grantedCapabilities: ['workbench-read']
  }, [
    { id: 'link-one', agentId: 'linked-agent', status: 'offline', authorizationStatus: 'connected', capabilities: ['messages'] },
    { id: 'link-two', agentId: 'linked-agent', status: 'offline', authorizationStatus: 'connected', capabilities: ['messages'] },
    { id: 'revoked-link', agentId: 'linked-agent', status: 'offline', authorizationStatus: 'revoked', capabilities: ['messages'] }
  ]);

  const grantIds = html => [...html.matchAll(/data-profile-grant="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(grantIds(local.html), grantIds(linked.html));
  assert.match(local.html, /data-profile-grant="workbench-rooms"[^>]*checked/);
  assert.match(linked.html, /data-profile-grant="workbench-read"[^>]*checked/);
  assert.match(local.html, /Save permissions/);
  assert.match(linked.html, /Save permissions/);
  assert.equal(local.panel.hidden, false);
  assert.deepEqual(JSON.parse(linked.root.dataset.expectedPermissions).linkGrants, {
    'link-one': ['messages'], 'link-two': ['messages']
  });
  assert.match(linked.html, /Missing from one or more paired Links — Read team profiles and skills/);
});

test('profile help distinguishes a missing Link grant from a pause or a return-only Link', () => {
  const profile = { id: 'a', grantedCapabilities: ['messages', 'own-profile-sync'] };
  const link = { id: 'link', agentId: 'a', authorizationStatus: 'connected', capabilities: ['messages'] };
  const missing = renderProfilePermissions('a', profile, [link]);
  assert.match(missing.html, /Missing from one or more paired Links — Keep its own profile, knowledge and files current/);
  assert.match(missing.html, /Choose Save permissions to apply the checked permissions to paired Links/);
  const paused = renderProfilePermissions('a', profile, [
    { ...link, grantedCapabilities: profile.grantedCapabilities },
    { ...link, id: 'return', purpose: 'profile-return', capabilities: ['own-profile-sync'] }
  ]);
  assert.doesNotMatch(paused.html, /Missing from one or more paired Links/);
  assert.match(paused.html, /Paused access stays paused/);
});

test('every headless workbench grant is available in the shared agent profile editor', () => {
  const { html } = renderProfilePermissions('shared-agent', { id: 'shared-agent', grantedCapabilities: [] }, []);
  const profileGrants = new Set([...html.matchAll(/data-profile-grant="([^"]+)"/g)].map(match => match[1]));
  for (const grant of workbenchGrants) assert.ok(profileGrants.has(grant), `missing profile toggle for ${grant}`);
});

test('Android profile permissions show the supported capabilities on each active Link', () => {
  const start = source.indexOf('function renderPhoneLinkPermissions(');
  const end = source.indexOf('function syncProfilePermissionGroups(', start);
  const root = { innerHTML: '' };
  const fixtures = [
    { id: 'phone-link', agentId: 'phone-agent', identity: { name: 'Phone example' }, authorizationStatus: 'connected', capabilities: ['status'] },
    { id: 'retired', agentId: 'phone-agent', authorizationStatus: 'revoked', capabilities: ['messages'] },
    { id: 'other-link', agentId: 'other-agent', authorizationStatus: 'connected', capabilities: ['messages'] },
  ];
  const context = vm.createContext({ root, fixtures, escapeHtml: String });
  vm.runInContext(source.slice(start, end) + "\nrenderPhoneLinkPermissions(root, 'phone-agent', fixtures);", context);
  assert.match(root.innerHTML, /Phone example/);
  assert.match(root.innerHTML, /value="status" checked/);
  assert.doesNotMatch(root.innerHTML, /value="messages" checked|desktop-view|data-phone-link-permissions="(?:retired|other-link)"/);
});

test('phone Link permission lookup distinguishes failures, stale grants and a profile that changed', async () => {
  const marker = { textContent: '', focusCalled: false, focus() { this.focusCalled = true; } };
  const root = { dataset: { agentId: 'phone-agent' }, innerHTML: '', contains: () => false, querySelector: () => marker };
  const state = { editingAgentId: 'phone-agent', data: { agentLinks: [] } };
  const connections = [{ id: 'link-one', agentId: 'phone-agent', authorizationStatus: 'connected', capabilities: ['status'] }];
  let fetchLinks = async () => { throw new Error('Phone Link storage is unavailable.'); };
  const start = source.indexOf('let phonePermissionsRequest = 0;');
  const end = source.indexOf('function syncProfilePermissionGroups(', start);
  assert.ok(start >= 0 && end > start);
  const context = vm.createContext({ root, state, escapeHtml: String, api: () => fetchLinks(), document: { activeElement: null } });
  const load = vm.runInContext(source.slice(start, end) + '\nloadPhoneLinkPermissions', context);
  await load(root, 'phone-agent');
  assert.match(root.innerHTML, /Phone Link storage is unavailable/);
  assert.match(root.innerHTML, /Retry loading permissions/);
  assert.doesNotMatch(root.innerHTML, /Pair an Agent Link/);
  fetchLinks = async () => ({ connections });
  await load(root, 'phone-agent', { stale: true });
  assert.match(root.innerHTML, /value="status" checked/);
  assert.equal(state.data.agentLinks[0].id, 'link-one');
  assert.match(marker.textContent, /Review the current grants/);
  assert.equal(marker.focusCalled, true);
  let finish;
  fetchLinks = () => new Promise(resolve => { finish = resolve; });
  const waiting = load(root, 'phone-agent');
  root.dataset.agentId = 'other-agent';
  state.editingAgentId = 'other-agent';
  delete root.dataset.phonePermissionsLoading;
  fetchLinks = async () => ({ connections: [] });
  await load(root, 'other-agent');
  finish({ connections });
  await waiting;
  assert.match(root.innerHTML, /Pair an Agent Link/);
  assert.doesNotMatch(root.innerHTML, /link-one/);
});

test('a stale phone Link save reloads the same panel after the click event finishes', async () => {
  let click, reloaded;
  const status = { textContent: '' };
  const form = {
    dataset: { current: '["messages","status"]', phoneLinkPermissions: 'link-fixture' },
    disabled: false,
    querySelector: key => key === 'legend' ? { textContent: 'Link fixture' } : status,
    querySelectorAll: () => [{ value: 'status' }],
  };
  const root = { dataset: { agentId: 'phone-agent' }, addEventListener: (_, listener) => { click = listener; } };
  const state = { editingAgentId: 'phone-agent' };
  const event = { currentTarget: root,
    target: { closest: key => key === '[data-save-phone-link-permissions]' ? { closest: () => form } : null } };
  const start = source.indexOf("document.querySelector('#agentProfilePermissions').addEventListener('click'");
  const end = source.indexOf('\n});', start) + 4;
  assert.ok(start >= 0 && end > start);
  const context = vm.createContext({
    state, document: { querySelector: () => root },
    approvedRequest: async () => {
      await Promise.resolve();
      throw Object.assign(new Error('The saved permissions changed.'), { status: 409 });
    },
    loadPhoneLinkPermissions: async (panel, id, options) => { reloaded = [panel, id, options.stale]; },
  });
  vm.runInContext(source.slice(start, end), context);
  const done = click(event);
  event.currentTarget = null;
  await done;
  assert.deepEqual(reloaded, [root, 'phone-agent', true]);
  assert.equal(state.savingAgentPermissions, false);
  assert.equal(form.disabled, false);
});

async function checkProfileEdits(controls) {
  const room = { checked: false, defaultChecked: false, dataset: { profileGrant: 'workbench-rooms' } };
  const self = { checked: false, defaultChecked: false, dataset: {} };
  const status = {};
  const opened = { id: 'paired', grantedCapabilities: ['messages', ...controls] };
  const connection = { id: 'link-one', agentId: opened.id, authorizationStatus: 'connected', capabilities: opened.grantedCapabilities };
  const root = {
    dataset: renderProfilePermissions(opened.id, opened, [connection]).root.dataset,
    querySelector: selector => selector === '[data-profile-self-manage]' ? self : status,
    querySelectorAll: selector => selector === '[data-profile-grant]' ? [room] : [room, self],
  };
  // A background refresh must never replace the baseline of an open form.
  const profile = { ...opened, grantedCapabilities: [...opened.grantedCapabilities, 'own-profile-sync'] };
  const state = { editingAgentId: profile.id, data: { agents: [profile], agentLinks: [connection] } };
  const patches = [];
  const context = vm.createContext({
    document: { querySelector: () => root },
    state, desktopLinkPermissionFields: [['WorkbenchRooms', 'workbenchRooms', 'workbench-rooms']],
    agentListLabel: () => 'Paired agent', renderAll() {},
    approvedRequest: async (url, options) => {
      assert.equal(url, '/api/agents/paired/permissions');
      const patch = JSON.parse(options.body);
      patches.push(patch);
      return {
        agent: { ...profile, grantedCapabilities: patch.capabilities },
        connections: [{ ...connection, capabilities: patch.capabilities }],
      };
    },
  });
  const start = source.indexOf('async function saveProfilePermissionSelections(');
  const end = source.indexOf('function syncMcpTransportFields()', start);
  assert.ok(start >= 0 && end > start);
  const capture = source.slice(source.indexOf('function captureProfilePermissions('), source.indexOf('let phonePermissionsRequest'));
  const save = vm.runInContext(capture + source.slice(start, end) + '\nsaveProfilePermissionSelections', context);
  await save(profile, { onlyIfChanged: true });
  assert.equal(patches.length, 0);
  room.checked = true;
  await save(profile, { onlyIfChanged: true });
  assert.deepEqual(patches[0].expectedPermissions.grants, opened.grantedCapabilities);
  assert.deepEqual(state.data.agentLinks[0].capabilities, [...opened.grantedCapabilities, 'workbench-rooms']);
  assert.deepEqual(JSON.parse(root.dataset.expectedPermissions).grants, patches[0].capabilities);
  assert.equal(room.defaultChecked, true);
  assert.equal(status.textContent, 'Permissions saved.');
  await save(state.data.agents[0], { onlyIfChanged: true });
  assert.equal(patches.length, 1);
  if (controls.includes('desktop-control')) {
    const control = { checked: false, defaultChecked: true, dataset: { profileGrant: 'desktop-control' } };
    root.querySelectorAll = () => [room, control];
    await save(state.data.agents[0]);
    assert.deepEqual(patches[1].capabilities, ['messages', 'desktop-view', 'workbench-rooms']);
    control.checked = true;
    await save(state.data.agents[0]);
    assert.deepEqual(patches[2].capabilities, [...patches[1].capabilities, 'desktop-control', 'desktop-type']);
  }
}

for (const controls of [[], ['desktop-view', 'desktop-control'], ['desktop-type']]) {
  test(`saving a profile commits edits without changing ${controls.join(', ') || 'unrelated grants'}`, () => checkProfileEdits(controls));
}

test('Agent connections keeps only pairing and temporary device sharing controls', () => {
  const start = source.indexOf('<section id="view-integrations"');
  const end = source.indexOf('const integrationSection =', start);
  const view = source.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(view, /id="desktopBridgeSessionScopes"/);
  assert.match(view, /id="desktopBridgeCamera"/);
  assert.doesNotMatch(view, /data-profile-grant/);
  assert.doesNotMatch(view, /desktopBridgeSavePermissions/);
  assert.match(source, /Permissions stay on the profile; start or stop device sharing here\./);
  assert.match(source, /openAgentModal\(link\.agentId, \{ section: 'permissions' \}\)/);
  assert.match(source, /\/api\/agents\/\$\{encodeURIComponent\(profile\.id\)\}\/permissions/);
  assert.match(source, /state\.data\.agentLinks = state\.data\.agentLinks\.map\(item => result\.connections\.find/);
});

test('Agent connections opens a profile even when its saved Link is offline', () => {
  const button = { listeners: {}, addEventListener(name, listener) { this.listeners[name] = listener; } };
  const select = { value: 'offline-link' };
  const opened = [];
  const start = source.indexOf("document.querySelector('#desktopBridgeEditProfile').addEventListener");
  const end = source.indexOf("document.querySelector('#desktopBridgeForm')", start);
  assert.ok(start >= 0 && end > start);
  const context = vm.createContext({
    document: { querySelector(selector) {
      if (selector === '#desktopBridgeEditProfile') return button;
      if (selector === '#desktopBridgeLink') return select;
      throw new Error(`Unexpected selector: ${selector}`);
    } },
    state: { data: { agentLinks: [{ id: 'offline-link', agentId: 'agent-one', status: 'offline' }] } },
    openAgentModal: (...args) => opened.push(args)
  });
  vm.runInContext(source.slice(start, end), context);
  button.listeners.click();
  assert.equal(opened.length, 1);
  assert.equal(opened[0][0], 'agent-one');
  assert.equal(opened[0][1].section, 'permissions');
});

test('profile permission toggles keep their labels beside fixed-size checkboxes', () => {
  assert.match(permissionCss, /#agentProfilePermissions>label\.checkbox-control,[\s\S]*?display:flex/);
  assert.match(permissionCss, /#agentProfilePermissions input\[type="checkbox"\]\s*\{[^}]*width:18px;[^}]*height:18px;[^}]*padding:0/);
});

test('device-sharing choices survive redraws, remain per agent and obey revoked grants', () => {
  const ids = ['desktopBridgeView', 'desktopBridgeControl', 'desktopBridgeCamera', 'desktopBridgeMicrophone', 'desktopBridgeSpeaker'];
  const elements = Object.fromEntries(ids.map(id => [id, { id, checked: false }]));
  elements.desktopBridgeLink = { value: 'first' };
  const form = { addEventListener(_name, handler) { this.change = handler; } };
  const context = vm.createContext({
    document: { querySelector(selector) { return selector === '#desktopBridgeForm' ? form : elements[selector.slice(1)]; } },
    desktopBridgeDraftLinkId: '', desktopBridgeDraft: null, desktopTranscriptionDraft: null,
    select: elements.desktopBridgeLink, selectedCapabilities: ['desktop-view', 'camera-view'],
    activeSessionSelected: false, bridge: {}, desktopBridgeActionBusy: false
  });
  const begin = source.indexOf('  if (desktopBridgeDraftLinkId !== select.value)');
  const scopes = source.indexOf('  const sessionScopes = [', begin);
  const end = source.indexOf('  const transcription =', scopes);
  const changeStart = source.indexOf("document.querySelector('#desktopBridgeForm').addEventListener('change'");
  const changeEnd = source.indexOf('function rememberDesktopTranscriptionDraft(event)', changeStart);
  assert.ok(begin >= 0 && scopes > begin && end > scopes && changeStart >= 0 && changeEnd > changeStart);
  vm.runInContext('function renderScopes() {\n' + source.slice(begin, begin + source.slice(begin).indexOf('\n')) + '\n' + source.slice(scopes, end) + '\n}\n' + source.slice(changeStart, changeEnd), context);
  context.renderScopes();
  assert.equal(elements.desktopBridgeView.checked, true);
  elements.desktopBridgeView.checked = false;
  form.change({ target: elements.desktopBridgeView });
  context.renderScopes();
  assert.equal(elements.desktopBridgeView.checked, false);
  assert.equal(elements.desktopBridgeCamera.checked, true);
  context.selectedCapabilities = ['desktop-view'];
  context.renderScopes();
  assert.equal(elements.desktopBridgeCamera.checked, false);
  elements.desktopBridgeLink.value = 'second';
  context.renderScopes();
  assert.equal(elements.desktopBridgeView.checked, true);
});

test('speech settings keep unsaved typing until saved or the selected Link changes', () => {
  const fields = {
    desktopTranscriptionEnabled: { checked: true }, desktopTranscriptionMemoryOnly: { checked: false },
    desktopTranscriptionModel: { value: 'base' }, desktopTranscriptionLanguage: { value: '' }
  };
  const context = vm.createContext({ document: { querySelector: selector => fields[selector.slice(1)] }, desktopTranscriptionDraft: null });
  const start = source.indexOf('function rememberDesktopTranscriptionDraft(event)');
  const end = source.indexOf("document.querySelector('#desktopBridgeForm').addEventListener('input'", start);
  assert.ok(start >= 0 && end > start);
  vm.runInContext(source.slice(start, end), context);
  context.rememberDesktopTranscriptionDraft({ target: { id: 'desktopTranscriptionLanguage' } });
  assert.equal(context.desktopTranscriptionDraft.model, 'base');
  assert.equal(context.desktopTranscriptionDraft.language, '');
  assert.match(source, /desktopBridgeDraftLinkId !== select\.value[^\n]*desktopTranscriptionDraft = null/);
  assert.match(source, /const transcription = desktopTranscriptionDraft \|\| selectedConnection\?\.transcription/);
  assert.match(source, /const language = transcription\.language \?\? 'en'; if \(transcriptionLanguage\.value !== language\)/);
});

test('call refresh uses the call-specific bridge when another agent owns desktop sharing', async () => {
  const updates = [];
  const rootBridge = { enabled: true, linkId: 'desktop-agent' };
  const callBridge = { enabled: true, linkId: 'calling-agent' };
  const context = vm.createContext({
    state: { data: { settings: { desktopBridge: rootBridge } } }, desktopVoiceCall: null,
    api: async () => ({ bridge: rootBridge, callBridge, voiceCall: { status: 'active', linkId: 'calling-agent' } }),
    window: { HexiGridIncomingVoiceCall: { update: value => updates.push(value) } }, renderDesktopVoiceCall() {}
  });
  const start = source.indexOf('async function refreshDesktopVoiceCall()');
  const end = source.indexOf('async function refreshDesktopBridgeFrame()', start);
  assert.ok(start >= 0 && end > start);
  vm.runInContext(source.slice(start, end), context);
  await context.refreshDesktopVoiceCall();
  assert.equal(updates.length, 1);
  assert.equal(updates[0].bridge.linkId, 'calling-agent');
  assert.equal(updates[0].voiceCall.linkId, 'calling-agent');
});

test('screen preview polling runs only while its page is visible', () => {
  const start = source.indexOf("  const previewVisible = state.activeView === 'device-sharing'");
  const end = source.indexOf('  if (desktopVoiceTimer)', start);
  assert.ok(start >= 0 && end > start);
  let started = 0, stopped = 0, captured = 0;
  const context = vm.createContext({
    state: { activeView: 'device-sharing' }, document: { hidden: false }, bridgeLive: true, bridge: { viewGranted: true }, desktopBridgeTimer: 0,
    setInterval: () => ++started, clearInterval: () => { stopped++; }, refreshDesktopBridgeFrame: () => { captured++; }
  });
  vm.runInContext('function syncPreview() {\n' + source.slice(start, end) + '\n}', context);
  context.syncPreview(); context.syncPreview();
  assert.equal(started, 1); assert.equal(captured, 1);
  context.state.activeView = 'room'; context.syncPreview();
  assert.equal(stopped, 1); assert.equal(context.desktopBridgeTimer, 0);
  context.state.activeView = 'device-sharing'; context.document.hidden = true; context.syncPreview();
  assert.equal(started, 1);
  context.document.hidden = false; context.syncPreview();
  assert.equal(started, 2); assert.equal(captured, 2);
  context.bridgeLive = false; context.syncPreview();
  assert.equal(stopped, 2);
  assert.match(source, /detail\.previousView === 'device-sharing' && detail\.view !== 'device-sharing'/);
  assert.match(source, /document\.addEventListener\('visibilitychange', \(\) => \{ if \(state\.data\) renderDesktopBridge\(\); \}\)/);
});
