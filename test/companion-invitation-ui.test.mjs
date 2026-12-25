import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { ilandsInvitation } from '../public/ilands-private-link.mjs';
import { createAgentLinkInvite } from '../lib/agent-link.mjs';

test('iLands copies exactly one whole invitation and rejects instructions missing its private line', async () => {
  const source = await fs.readFile(new URL('../public/integrations.js', import.meta.url), 'utf8');
  const handler = source.slice(source.indexOf('async function createDesktopLinkInvitation'), source.indexOf('async function desktopBridgeOwnerAction'));
  const { invitationUrl } = createAgentLinkInvite({}, { baseUrl: 'https://qa.example.ts.net', framework: 'ilands' });
  const result = { invitationUrl, ...ilandsInvitation({ invitationUrl }) };
  const copies = [], dialogs = [];
  const feedback = {};
  const context = { isHostBrowser: () => true, isStandaloneBrowser: () => false,
    state: { network: { tailnet: { running:true } }, data: { agents:[],agentLinks:[] } },
    desktopBridgeActionBusy:false, renderDesktopBridge() {}, approvedRequest:async()=>result,
    copyPlainText:async text=>{ copies.push(text); return true; }, modalRequest:async dialog=>dialogs.push(dialog) };
  const send = vm.runInNewContext(handler+'\ninviteDesktopAgent', context);
  await send({},feedback,'ilands');
  assert.equal(copies.length,1);
  assert.ok(copies[0] === result.agentPrompt && copies[0].endsWith(invitationUrl));
  assert.equal(dialogs[0].fields[0].copyLabel,'Copy full invitation');
  assert.ok(dialogs[0].fields[0].value === copies[0]);
  assert.equal(dialogs[0].title,'Full iLands invitation copied');
  result.agentPrompt = copies[0].split('#')[0];
  await send({},feedback,'ilands');
  assert.equal(copies.length,1);
  assert.equal(dialogs.length,1);
  assert.match(feedback.textContent,/incomplete.*Pair Link/);
});

test('invitation sharing copies the supplied skill and resume instructions, not a bare single-use URL', async () => {
  const source = await fs.readFile(new URL('../public/integrations.js', import.meta.url), 'utf8');
  const handler = source.slice(source.indexOf("async function createDesktopLinkInvitation"), source.indexOf('async function desktopBridgeOwnerAction'));
  const instructions = 'Fetch the included skill. Pair once and reuse the saved connection on later turns. Synthetic invitation.';
  const nodes = new Map(); let submit, copied, dialog, requested;
  const node = selector => {
    if (!nodes.has(selector)) nodes.set(selector, { checked: selector === '#desktopBridgeCamera', textContent: '', addEventListener: (_, fn) => { submit = fn; } });
    return nodes.get(selector);
  };
  const context = { isHostBrowser: () => true, isStandaloneBrowser: () => false, state: { network: { tailnet: { running: true } } }, desktopBridgeActionBusy: false, renderDesktopBridge() { button.disabled = context.desktopBridgeActionBusy; }, document: { querySelector: node },
    approvedRequest: async (_, request) => { requested = JSON.parse(request.body); return { agentPrompt: instructions, invitationUrl: 'https://qa.example.ts.net/one-use' }; },
    copyPlainText: async value => { copied = value; return true; }, modalRequest: async value => { dialog = value; } };
  vm.runInNewContext(handler + '\nthis.submit = createDesktopLinkInvitation;', context);
  submit = context.submit;
  const button = {};
  await submit({ preventDefault() {}, currentTarget: { querySelector: () => button } });
  assert.equal(copied, instructions);
  assert.equal(dialog.fields[0].value, instructions);
  assert.equal(dialog.fields[0].readonly, true);
  assert.match(dialog.message, /Tailscale sign-in link/);
  assert.match(dialog.message, /reply in the same chat/);
  assert.deepEqual(requested.capabilities, ['messages', 'status', 'receipts', 'identity', 'cognition', 'token-metering', 'own-profile-sync']);
  assert.equal(nodes.has('#desktopBridgeCamera'), false);
  assert.equal(button.disabled, false);
});

test('an invitation requests conversation access and keeps device sharing separate', async () => {
  const source = await fs.readFile(new URL('../public/integrations.js', import.meta.url), 'utf8');
  const handler = source.slice(source.indexOf('async function createDesktopLinkInvitation'), source.indexOf('async function desktopBridgeOwnerAction'));
  for (const checked of [true, false]) {
    const calls = [], dialogs = [];
    const context = { isHostBrowser: () => true, isStandaloneBrowser: () => false, state: { network: { tailnet: { running: true } } }, desktopBridgeActionBusy: false, renderDesktopBridge() {},
      document: { querySelector: () => ({ checked, textContent: '' }) },
      approvedRequest: async (route, request) => { calls.push({ route, body: JSON.parse(request.body) }); return { agentPrompt: 'PUBLIC-QA-INSTRUCTIONS' }; },
      copyPlainText: async () => { if (checked) throw new Error('Clipboard unavailable'); return false; }, modalRequest: async value => { dialogs.push(value); } };
    vm.runInNewContext(handler + '\nthis.submit = createDesktopLinkInvitation;', context);
    await context.submit({ preventDefault() {}, currentTarget: { querySelector: () => ({}) } });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].route, '/api/agent-links/invites');
    assert.deepEqual(calls[0].body.capabilities, ['messages', 'status', 'receipts', 'identity', 'cognition', 'token-metering', 'own-profile-sync']);
    assert.equal(calls[0].body.selfManagementEnabled, undefined);
    assert.equal(calls[0].body.agentId, undefined);
    assert.equal(dialogs[0].fields[0].value, 'PUBLIC-QA-INSTRUCTIONS');
  }
});

test('first pairing offers unpaired profiles and binds the invitation to the selected one', async () => {
  const source = await fs.readFile(new URL('../public/integrations.js', import.meta.url), 'utf8');
  const handler = source.slice(source.indexOf('async function createDesktopLinkInvitation'), source.indexOf('async function desktopBridgeOwnerAction'));
  let options, body;
  const context = {
    isHostBrowser: () => true, isStandaloneBrowser: () => false,
    state: { network: { tailnet: { running: true } }, data: {
      agents: [{ id: 'saved', name: 'Saved' }, { id: 'paired', name: 'Paired' }],
      agentLinks: [{ agentId: 'paired', status: 'connected' }]
    } },
    desktopBridgeActionBusy: false, renderDesktopBridge() {},
    agentListLabel: profile => profile.name,
    modalRequest: async dialog => {
      if (dialog.title !== 'Choose a HexiGrid profile') return;
      options = Array.from(dialog.fields[0].options, option => option.value);
      return ['saved'];
    },
    approvedRequest: async (_, request) => {
      body = JSON.parse(request.body);
      return { agentPrompt: 'PUBLIC-QA-INSTRUCTIONS' };
    },
    copyPlainText: async () => true
  };
  vm.runInNewContext(handler + '\nthis.invite = inviteDesktopAgent;', context);
  await context.invite({ disabled: false }, { textContent: '' }, 'muse');
  assert.deepEqual(options, ['', 'saved']);
  assert.equal(body.agentId, 'saved');
  assert.equal(body.requireUnpairedProfile, true);
  assert.equal(body.provider, 'muse');
});

test('pairing returns to Tailscale setup with the selected platform when cached status is stale', async () => {
  const source = await fs.readFile(new URL('../public/integrations.js', import.meta.url), 'utf8');
  const handler = source.slice(source.indexOf('async function createDesktopLinkInvitation'), source.indexOf('async function desktopBridgeOwnerAction'));
  const feedback = { textContent: '' };
  const button = { disabled: false };
  const error = 'Sign in to Tailscale, then choose Check Tailscale.';
  let platform;
  const context = {
    isHostBrowser: () => true, isStandaloneBrowser: () => false,
    state: { network: { tailnet: { running: true } } },
    desktopBridgeActionBusy: false, renderDesktopBridge() {},
    document: { querySelector: () => feedback },
    window: { HexiGridOpenIlanderSync: value => { platform = value; } },
    approvedRequest: async () => { throw Object.assign(new Error(error), { body: { code: 'AGENT_LINK_TAILNET_NOT_READY' } }); },
    copyPlainText: () => assert.fail('No invitation to copy')
  };
  vm.runInNewContext(handler + '\nthis.invite = inviteDesktopAgent;', context);
  await context.invite(button, { textContent: '' }, 'dot');
  assert.equal(platform, 'dot');
  assert.equal(feedback.textContent, error);
  assert.equal(button.disabled, false);
});

test('reconnect help identifies the exact existing Link and supplies its skill without issuing an invitation', async () => {
  const source = await fs.readFile(new URL('../public/agent-link.js', import.meta.url), 'utf8');
  const helper = source.slice(source.indexOf('  async function copyReconnectInstructions('), source.indexOf('  function renderConnections()'));
  let copied, dialog; const calls = [];
  const context = { state: { data: {} }, window: { HexiGridViewRenderers: { currentAgentLinks: () => [{ id: 'link-exact-qa', capabilities:['own-profile-sync'], identity: { name: 'QA', framework: 'custom' } }] } },
    api: async route => { calls.push(route); return { tailnet: { running: true, url: 'https://qa.example.ts.net/' } }; },
    copyPlainText: async text => { copied = text; return true; }, modalRequest: async value => { dialog = value; } };
  vm.runInNewContext(`${helper}\nthis.copyHelp = copyReconnectInstructions;`, context);
  await context.copyHelp('link-exact-qa');
  assert.deepEqual(calls, ['/api/network']);
  assert.match(copied, /https:\/\/qa.example.ts.net\/agent-link\/skill/);
  assert.match(copied, /status --connection link-exact-qa/);
  assert.match(copied, /profile-sync --follow/);
  assert.doesNotMatch(copied, /#secret=|pair --name/);
  assert.match(copied, /If protected storage is genuinely missing, tell me so I can reconnect this profile/);
  assert.equal(dialog.fields[0].value, copied);
});

test('the native iLander shortcut selects signed Link on Android and keeps desktop Tailscale setup', async () => {
  const source = await fs.readFile(new URL('../public/integrations.js', import.meta.url), 'utf8');
  const entry = source.slice(source.indexOf('window.HexiGridOpenAgentInvitation ='), source.indexOf("document.querySelector('#ilanderRecheckTailscale').addEventListener("));
  const selectProvider = source.slice(source.indexOf('window.HexiGridPairProvider ='), source.indexOf("document.addEventListener('click'", source.indexOf('window.HexiGridPairProvider =')));
  const { agentPairingOptions } = await import('../public/workspace-navigation.mjs');
  const events = [];
  const control = Object.assign(new EventTarget(), { value: '', focus: () => events.push('platform') });
  const focusTarget = key => ({ focus: () => events.push(key) });
  const phoneAgentLinkPanel = { hidden: false, scrollIntoView() {}, querySelector: focusTarget };
  const context = { window: {}, Event, phoneAgentLinkPanel, pairingOptions: Promise.resolve(agentPairingOptions),
    isStandaloneBrowser: () => true, standaloneWithoutLink: false,
    pairingProviderControl: control, showView: view => events.push(view), renderTailnetLink() {},
    document: { querySelector: focusTarget } };
  vm.runInNewContext(entry + selectProvider, context);
  await context.window.HexiGridOpenIlanderSync();
  assert.equal(control.value, 'connect-ilanders');
  assert.deepEqual(events.splice(0), ['integrations', '#phoneAgentLinkStart']);
  context.window.HexiGridOpenAgentInvitation();
  assert.equal(control.value, '');
  assert.deepEqual(events.splice(0), ['platform']);
  phoneAgentLinkPanel.hidden = true;
  context.isStandaloneBrowser = () => false;
  await context.window.HexiGridOpenIlanderSync();
  assert.deepEqual(events, ['tailscale', '#ilanderRecheckTailscale']);
  assert.equal(context.pendingPairingProvider, 'ilands');
});

test('phone invitations require a selected Link platform, use it once and withhold bare links', async () => {
  const source = await fs.readFile(new URL('../public/integrations.js', import.meta.url), 'utf8');
  const handler = source.slice(source.indexOf("document.querySelector('#phoneAgentLinkInvite')?.addEventListener("),
    source.indexOf("window.addEventListener('hexigrid:agent-link-status'"));
  const { agentPairingOptions } = await import('../public/workspace-navigation.mjs');
  const { AndroidAgentLinkHost } = await import('../mobile-android/android-link-core.js');
  const { invitationUrl } = await new AndroidAgentLinkHost({ state: {} }).createInvite({
    baseUrl: 'https://qa.example.ts.net', deviceId: `device-${crypto.randomUUID()}`, agentId: 'qa'
  });
  const calls = [], shared = [], copies = [];
  const control = { value: 'connect-ilanders', dispatchEvent() {}, focus() {} };
  const status = {};
  let invite;
  const button = { addEventListener: (_, fn) => { invite = fn; } };
  const profile = { value: '', selectedOptions: [{textContent: 'Example'}] };
  const context = { phoneInvitationPending: false, phoneAgentLinkPanel: { hidden: false }, phoneLinkConnected: false,
    pairingOptions: Promise.resolve(agentPairingOptions), pairingProviderControl: control,
    document: { querySelector: key => key === '#phoneAgentLinkAgent' ? profile
      : key === '#phoneAgentLinkStatus' ? status : button },
    api: async (_, request) => {
      const {provider} = JSON.parse(request.body);
      calls.push(provider);
      const firstLine = calls.length === 1 ? invitationUrl.split('#')[0] : invitationUrl;
      return { agentPrompt: provider === 'generic' ? '  ' : firstLine + '\n' + provider + ' full instructions', invitationUrl };
    },
    copyPlainText: async text => { copies.push(text); return true; },
    modalRequest: async dialog => { if (dialog.fields) shared.push(dialog.fields[0].value); return true; },
    refreshPhoneAgentLinkStatus: async () => {}, window: {dispatchEvent() {}}, Event, CustomEvent };
  const update = source.slice(source.indexOf('async function updatePhoneInvitationButton('), source.indexOf("document.querySelector('#phoneAgentLinkAgent').addEventListener"));
  vm.runInNewContext(update + handler, context);
  await context.updatePhoneInvitationButton();
  assert.equal(button.disabled, true);
  context.phoneLinkConnected = true;
  await context.updatePhoneInvitationButton(true);
  assert.equal(button.disabled, true, 'a profile must be selected');
  assert.match(status.textContent, /Choose the profile/);
  profile.value = 'qa';
  await context.updatePhoneInvitationButton(true);
  assert.equal(button.disabled, false);
  assert.match(status.textContent, /Keep HexiGrid unlocked/);
  await invite();
  await context.updatePhoneInvitationButton();
  assert.match(status.textContent, /incomplete/);
  assert.equal(copies.length, 0);
  assert.equal(control.value, 'connect-ilanders');
  await invite();
  assert.equal(control.value, '');
  await context.updatePhoneInvitationButton();
  assert.equal(button.disabled, true, 'an invitation consumes the selected platform');
  control.value = 'connect-muse';
  await invite();
  await invite();
  assert.match(status.textContent, /Choose a Link-compatible agent platform/);
  control.value = 'connect-gemini';
  await context.updatePhoneInvitationButton();
  assert.equal(button.disabled, true, 'Gemini opens information only');
  await invite();
  assert.deepEqual(calls, ['ilands', 'ilands', 'muse']);
  control.value = 'other-agent';
  await context.updatePhoneInvitationButton();
  assert.equal(button.disabled, false, 'Other agent is an explicit generic Link');
  await invite();
  assert.deepEqual(calls, ['ilands', 'ilands', 'muse', 'generic']);
  assert.deepEqual(shared.map(text => text.split('\n')[1]), ['ilands full instructions', 'muse full instructions']);
  assert.ok(copies.length === 2 && copies.every((text, index) => text === shared[index] && text.startsWith(invitationUrl)));
  assert.match(status.textContent, /instructions were not returned/);
});

test('phone iLands help describes native wake while desktop keeps sign-in recovery', async () => {
  const source = await fs.readFile(new URL('../public/providers.js', import.meta.url), 'utf8');
  const block = source.slice(source.indexOf("    const nativeIlands = item.privatePairing"), source.indexOf("  } else if (item.view === 'connect-gemini')"));
  for (const standalone of [true, false]) {
    const extra = { querySelector: () => ({before: node => { extra.help = node.innerHTML; }}) };
    vm.runInNewContext(block, { extra, item: { privatePairing: 'ilands' }, window: { HexiGridAndroidProviderHttp: {} },
      isStandaloneBrowser: () => standalone, document: { createElement: () => ({ querySelector: () => ({}) }) } });
    if (standalone) {
      assert.match(extra.innerHTML, /Allow profile sync to receive memories and files.*Source coverage.*checks for messages when it wakes in iLands/);
      assert.match(extra.innerHTML, /confirm its own inbox.*Gmail sender.*wake list.*IDs only.*signed Link/);
      assert.doesNotMatch(extra.innerHTML, /Tailscale/);
      assert.equal(extra.help, undefined);
    } else {
      assert.match(extra.innerHTML, /Gmail/);
      assert.match(extra.help, /sign-in link/);
    }
  }
});

test('iLands reconnect separates unsigned skill download from signed restore for the original route and grants', async () => {
  const source = await fs.readFile(new URL('../public/agent-link.js', import.meta.url), 'utf8');
  const helper = source.slice(source.indexOf('  async function copyReconnectInstructions('), source.indexOf('  async function replaceConnection('));
  const link = { id: 'link-original', agentId: 'agent-qa', identity: { framework: 'iLands', version: 'skill-1' },
    capabilities: ['status', 'messages', 'own-profile-sync'] };
  let copied, dialog, running = true;
  const calls = [];
  const context = { state: { data: {} }, window: { HexiGridViewRenderers: { currentAgentLinks: () => [link] } },
    api: async route => { calls.push(route); return { tailnet: { running, url: 'https://qa.example.ts.net:8443/' } }; },
    copyPlainText: async text => { copied = text; return true; }, modalRequest: async value => { dialog = value; } };
  vm.runInNewContext(`${helper}\nthis.resume = copyReconnectInstructions;`, context);
  await context.resume(link.id);
  assert.equal(dialog.fields[0].value, copied);
  assert.match(copied, /native iLands identity[\s\S]*HEXIGRID_LINK_FRAMEWORK=ilands.*HTTPS_PROXY.*python3 scripts\/link_client.py/);
  assert.ok(copied.includes('\nGET https://qa.example.ts.net:8443/agent-link/skill\nNo key, invitation, Authorization header'));
  assert.match(copied, /sha256[\s\S]*storage-status --connection link-original.*signed status --connection link-original.*heartbeat --connection link-original/);
  assert.match(copied, /profile-sync --follow --connection link-original[\s\S]*events --connection link-original.*room-reply --connection link-original.*idle test/);
  assert.doesNotMatch(copied, /agent-link\/v1\/skill|#secret=|pair --name|companion_client/);
  running = false;
  await context.resume(link.id);
  assert.match(copied, /GET \/agent-link\/skill at your saved HexiGrid origin/);
  running = true;
  link.identity.version = 'companion-1';
  link.capabilities = [];
  await context.resume(link.id);
  assert.match(copied, /node scripts\/companion_client.mjs[\s\S]*GET \/agent-link\/skill at your saved outbound relay origin/);
  assert.doesNotMatch(copied, /qa\.example|HTTPS_PROXY|link_client.py|heartbeat --connection|room-reply|profile-sync/);
  assert.deepEqual(calls, Array(3).fill('/api/network'));
});

test('cloud Dot reconnect reuses its own launcher, watch and cursor without fresh setup', async () => {
  const source = await fs.readFile(new URL('../public/agent-link.js', import.meta.url), 'utf8');
  const helper = source.slice(source.indexOf('  async function copyReconnectInstructions('), source.indexOf('  async function replaceConnection('));
  const link = { id: 'link-dot', agentId: 'agent-dot', identity: {name:'Dot', framework:'dot'} };
  let copied;
  const context = { state: {data:{}}, window: {HexiGridViewRenderers:{currentAgentLinks:()=>[link]}},
    api: async () => null, copyPlainText: async text => { copied = text; return true; }, modalRequest: async () => {} };
  vm.runInNewContext(`${helper}\nthis.resume = copyReconnectInstructions;`, context);
  await context.resume(link.id);
  assert.match(copied, /existing launcher.*status --connection link-dot.*saved cursor.*original rooms.*existing email watch/);
  assert.doesNotMatch(copied, /CONNECT.md|companion_client|#secret=|Codex|pair --name|fetch/i);
  link.thisPC = true;
  await context.resume(link.id);
  assert.match(copied, /connected Windows PC/);
});

test('reconnect recovers from a failed route lookup and withholds instructions for a revoked Link', async () => {
  const source = await fs.readFile(new URL('../public/agent-link.js', import.meta.url), 'utf8');
  const helper = source.slice(source.indexOf('  async function copyReconnectInstructions('), source.indexOf('  async function replaceConnection('));
  const exact = { id: 'link-exact-qa', agentId: 'agent-exact-qa', identity: { name: 'QA', framework: 'test' } };
  let paired = [exact], dialog, revoke = false;
  const context = { state: { data: {} }, window: { HexiGridViewRenderers: { currentAgentLinks: () => paired } },
    api: async () => { if (revoke) paired = []; throw new Error('Private route status unavailable'); },
    copyPlainText: async () => { throw new Error('Clipboard unavailable'); }, modalRequest: async value => { dialog = value; } };
  vm.runInNewContext(`${helper}\nthis.copyHelp = copyReconnectInstructions;`, context);
  await context.copyHelp(exact.id);
  assert.match(dialog.fields[0].value, /at your saved HexiGrid origin/);
  assert.match(dialog.message, /Copy the instructions below/);
  dialog = undefined;
  revoke = true;
  await assert.rejects(context.copyHelp(exact.id), /connection changed/);
  assert.equal(dialog, undefined);
});

async function reconnectSource() {
  const [source, app, views] = await Promise.all(['agent-link.js', 'app.js', 'view-renderers.js']
    .map(file => fs.readFile(new URL('../public/' + file, import.meta.url), 'utf8')));
  return [
    app.slice(app.indexOf('function agent(agentId)'), app.indexOf('function providerUsesAccountSignIn(')),
    views.slice(views.indexOf('  function currentAgentLinks('), views.indexOf('  window.HexiGridViewRenderers = {')),
    source.slice(source.indexOf('  async function copyReconnectInstructions('), source.indexOf('  function renderConnections()')),
    'this.reconnect = reconnectConnection; this.currentAgentLinks = currentAgentLinks;'
  ].join('\n');
}

test('revoked link can create a fresh invitation for the same saved profile without deleting its history', async () => {
  const helper = await reconnectSource();
  const link = { id: 'revoked-link-qa', agentId: 'agent-existing-qa', authorizationStatus: 'revoked',
    identity: { name: 'QA Agent', framework: 'fixture' } };
  const calls = [], dialogs = []; let copied, message;
  const context = { replacingConnection: false, state: { data: { agentLinks: [link], agents: [{ id: link.agentId, name: link.identity.name }] } },
    api: async () => ({ connections: [link] }),
    modalRequest: async value => { dialogs.push(value); return []; },
    approvedRequest: async (route, request) => { calls.push({ route, body: JSON.parse(request.body), method: request.method }); return { agentPrompt: 'RECONNECT-QA-PROMPT' }; },
    copyPlainText: async value => { copied = value; return true; },
    feedback: value => { message = value; }, refreshLinks: async () => {} };
  vm.runInNewContext(helper, context);
  await context.reconnect(link.id);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].route, '/api/agent-links/invites');
  assert.deepEqual(calls[0].body, { agentId: link.agentId, repair: true, repairFromLinkId: link.id, approved: true });
  assert.equal(calls.some(call => call.method === 'DELETE'), false);
  assert.equal(copied, 'RECONNECT-QA-PROMPT');
  assert.match(dialogs[1].message, /old revoked connection and its history remain/);
  assert.match(message, /existing profile and its records were kept/);
  assert.equal(context.replacingConnection, false);
});

test('iLands reconnect defaults to records only and requires an explicit choice to replace model replies', async () => {
  const helper = await reconnectSource();
  const link = { id: 'old', agentId: 'same', authorizationStatus: 'revoked', identity: { name: 'QA', framework: 'iLands' } };
  const profile = { id: link.agentId, name: 'QA', transport: 'local-opencode', grantedCapabilities: ['messages','own-profile-sync'] };
  const agents = [{ id: 'other', name: 'QA' }, profile];
  for (const choice of ['profile-return','chat']) {
    const calls = [];
    const context = { window: {}, replacingConnection: false, state: { data: { agentLinks: [link], agents } },
      api: async () => ({ connections: [link] }),
      modalRequest: async dialog => {
        assert.match(dialog.title, /QA · same/);
        if (dialog.fields[0].readonly) return [];
        assert.equal(dialog.fields[0].value, 'profile-return');
        assert.deepEqual(Array.from(dialog.fields[0].options, item => item.value), ['profile-return','chat']);
        return [choice];
      },
      approvedRequest: async (route, request) => { calls.push(JSON.parse(request.body)); return { agentPrompt: 'QA' }; },
      copyPlainText: async () => true, feedback() {}, refreshLinks: async () => {} };
    vm.runInNewContext(helper, context);
    profile.activeCapabilities = profile.grantedCapabilities;
    await context.reconnect(link.id);
    assert.deepEqual(calls[0], { agentId: 'same', repair: true, repairFromLinkId: 'old', approved: true,
      ...(choice === 'profile-return' && { purpose: choice }) });
    profile.activeCapabilities = [];
    await assert.rejects(context.reconnect(link.id), /Permissions/);
    assert.equal(calls.length, 1);
    context.window.HexiGridAndroidAgentLink = {};
    context.phoneLinkReadyForInvitation = async action => {
      assert.equal(action, 'Reconnect profile');
      return false;
    };
    context.modalRequest = async () => assert.fail('An offline phone cannot create an invitation');
    await context.reconnect(link.id);
    assert.equal(context.replacingConnection, false);
    assert.equal(calls.length, 1);
    context.phoneLinkReadyForInvitation = async () => true;
    for (const enabled of [true, false]) {
      link.capabilities = enabled ? ['messages'] : ['status'];
      context.modalRequest = async dialog => {
        assert.equal(dialog.fields.length, 0);
        assert.match(dialog.message, /To receive records after pairing/);
        assert.match(dialog.message, enabled ? /switches replies/ : /will not switch replies/);
        return null;
      };
      await context.reconnect(link.id);
    }
    assert.equal(calls.length, 1);
    profile.transport = 'browser';
    link.capabilities = ['messages', 'status', 'own-profile-sync'];
    context.modalRequest = async dialog => {
      if (dialog.fields[0].readonly) return [];
      assert.equal(dialog.fields[0].value, 'profile-return');
      return ['profile-return'];
    };
    await context.reconnect(link.id);
    assert.equal(calls[1].purpose, 'profile-return');
    profile.transport = 'local-opencode';
  }
});

test('iLands reconnect resumes the selected profile’s records-only Link without a second invitation', async () => {
  const identity = { name: 'QA', framework: 'iLands' };
  const agents = ['other','selected'].map(id => ({ id, name: 'QA', transport: 'local-opencode', grantedCapabilities: ['own-profile-sync'] }));
  const old = { id: 'old', agentId: 'selected', authorizationStatus: 'revoked', identity };
  const links = [old, ...agents.map(({ id }) => ({ id: 'records-' + id, agentId: id, identity, status: 'connected',
    purpose: 'profile-return', capabilities: ['own-profile-sync'] }))];
  let current = links, copied;
  const context = { window: {}, replacingConnection: false, state: { data: { agents, agentLinks: links } },
    api: async route => route === '/api/agent-links' ? { connections: current } : {},
    modalRequest: async dialog => dialog.fields[0].readonly ? [] : ['profile-return'],
    copyPlainText: async text => { copied = text; return true; } };
  vm.runInNewContext(await reconnectSource(), context);
  context.window.HexiGridViewRenderers = { currentAgentLinks: context.currentAgentLinks };
  await context.reconnect(old.id);
  assert.match(copied, /Link records-selected[\s\S]*Records only[\s\S]*revisionLookup[\s\S]*Send only missing records/);
  assert.doesNotMatch(copied, /profile-sync --follow/);
  assert.doesNotMatch(copied, /records-other|room-reply|heartbeat --connection|#secret=/);
  copied = undefined;
  current = [old];
  await assert.rejects(context.reconnect(old.id), /changed/);
  assert.equal(copied, undefined);
});

test('replacement preserves profile and scopes, retains old history and never revokes before an invitation exists', async () => {
  const source=await fs.readFile(new URL('../public/agent-link.js',import.meta.url),'utf8');
  const helper=source.slice(source.indexOf('  async function replaceConnection('),source.indexOf('  function renderConnections()'));
  for(const scenario of ['success','phone','cancel','create-failed','revoke-failed','grants-changed','keep-old','clipboard-failed','refresh-failed']){
    const calls=[],dialogs=[];let copied, feedback;
    const link={id:'link-exact-qa',agentId:'agent-existing-qa',authorizationStatus:'connected',selfManagementEnabled:true,capabilities:['messages','camera-view','microphone-listen','speaker-output'],identity:{name:'QA'}};
    const context={replacingConnection:false,state:{data:{agentLinks:[link,{id:'link-other',agentId:'agent-other',capabilities:['workspace-write']}] }},
      api:async()=>({connections:[scenario==='grants-changed'?{...link,capabilities:['messages','camera-view'],selfManagementEnabled:false}:link]}),
      modalRequest:async value=>{dialogs.push(value);return scenario==='cancel'||(scenario==='keep-old'&&dialogs.length===2)?null:[];},
      approvedRequest:async(route,request)=>{calls.push({route,body:JSON.parse(request.body),method:request.method});if(route==='/api/agent-links/invites'){if(scenario==='create-failed')throw Error('Create failed');return{agentPrompt:'PUBLIC-DISPOSABLE-QA-INSTRUCTIONS',revokeOnPair:scenario==='phone'};}assert.equal(dialogs[1]?.fields[0].value,'PUBLIC-DISPOSABLE-QA-INSTRUCTIONS');if(scenario==='revoke-failed')throw Error('Revoke failed');return{};},
      copyPlainText:async text=>{if(scenario==='clipboard-failed')throw Error('Clipboard unavailable');copied=text;return true;},
      feedback(message){feedback=message;},refreshLinks:async()=>{if(scenario==='refresh-failed')throw Error('Refresh failed');}
    };
    vm.runInNewContext(helper+'\nthis.replace=replaceConnection;',context);
    if(scenario==='create-failed')await assert.rejects(context.replace(link.id),/Create failed/);else await context.replace(link.id);
    assert.equal(context.replacingConnection,false);
    if(scenario==='cancel'){assert.equal(calls.length,0);continue;}
    assert.deepEqual(calls[0].body,{agentId:link.agentId,replaceFromLinkId:link.id,approved:true});
    if(scenario==='create-failed'){assert.equal(calls.length,1);assert.equal(copied,undefined);continue;}
    assert.equal(dialogs[1].fields[0].value,'PUBLIC-DISPOSABLE-QA-INSTRUCTIONS');
    if(scenario==='phone'){
      assert.equal(calls.length,1);
      assert.equal(dialogs[1].accept,'Done');
      assert.match(dialogs[1].message,/automatically when the new one pairs/);
      continue;
    }
    if(scenario==='keep-old'){assert.equal(calls.length,1);assert.match(feedback,/still active/);continue;}
    assert.equal(calls[1].route,'/api/agent-links/link-exact-qa');assert.equal(calls[1].method,'DELETE');assert.equal(calls[1].body.purge,false);
    if(scenario==='clipboard-failed')assert.match(dialogs[1].message,/Copy the instructions below/);
    else assert.equal(copied,'PUBLIC-DISPOSABLE-QA-INSTRUCTIONS');
    if(scenario==='revoke-failed')assert.match(feedback,/could not be revoked/);
    if(scenario==='refresh-failed')assert.match(feedback,/Refresh the list/);
    assert.equal(calls.some(call=>call.route.includes('link-other')),false);
  }
});
