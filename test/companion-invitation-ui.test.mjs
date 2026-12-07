import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';

test('invitation sharing copies the supplied skill and resume instructions, not a bare single-use URL', async () => {
  const source = await fs.readFile(new URL('../public/integrations.js', import.meta.url), 'utf8');
  const handler = source.slice(source.indexOf("async function createDesktopLinkInvitation"), source.indexOf('async function desktopBridgeOwnerAction'));
  const instructions = 'Fetch the included skill. Pair once and reuse the saved connection on later turns. Synthetic invitation.';
  const nodes = new Map(); let submit, copied, dialog, requested;
  const node = selector => {
    if (!nodes.has(selector)) nodes.set(selector, { checked: selector === '#desktopBridgeCamera', textContent: '', addEventListener: (_, fn) => { submit = fn; } });
    return nodes.get(selector);
  };
  const context = { desktopBridgeActionBusy: false, renderDesktopBridge() { button.disabled = context.desktopBridgeActionBusy; }, document: { querySelector: node },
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
  assert.match(dialog.message, /same invitation/);
  assert.deepEqual(requested.capabilities, ['messages', 'status', 'receipts', 'identity', 'cognition', 'token-metering', 'own-profile-sync']);
  assert.equal(nodes.has('#desktopBridgeCamera'), false);
  assert.equal(button.disabled, false);
});

test('an invitation requests conversation access and keeps device sharing separate', async () => {
  const source = await fs.readFile(new URL('../public/integrations.js', import.meta.url), 'utf8');
  const handler = source.slice(source.indexOf('async function createDesktopLinkInvitation'), source.indexOf('async function desktopBridgeOwnerAction'));
  for (const checked of [true, false]) {
    const calls = [], dialogs = [];
    const context = { desktopBridgeActionBusy: false, renderDesktopBridge() {},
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

test('reconnect help identifies the exact existing Link and supplies its skill without issuing an invitation', async () => {
  const source = await fs.readFile(new URL('../public/agent-link.js', import.meta.url), 'utf8');
  const helper = source.slice(source.indexOf('  async function copyReconnectInstructions('), source.indexOf('  function renderConnections()'));
  let copied, dialog; const calls = [];
  const context = { state: { data: {} }, window: { HexiGridViewRenderers: { currentAgentLinks: () => [{ id: 'link-exact-qa', identity: { name: 'QA', framework: 'custom' } }] } },
    api: async route => { calls.push(route); return { tailnet: { running: true, url: 'https://qa.example.ts.net/' } }; },
    copyPlainText: async text => { copied = text; return true; }, modalRequest: async value => { dialog = value; } };
  vm.runInNewContext(`${helper}\nthis.copyHelp = copyReconnectInstructions;`, context);
  await context.copyHelp('link-exact-qa');
  assert.deepEqual(calls, ['/api/network']);
  assert.match(copied, /https:\/\/qa.example.ts.net\/agent-link\/skill/);
  assert.match(copied, /status --connection link-exact-qa/);
  assert.match(copied, /replacement invitation only if the saved Link is genuinely lost/);
  assert.equal(dialog.fields[0].value, copied);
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

test('replacement preserves profile and scopes, retains old history and never revokes before an invitation exists', async () => {
  const source=await fs.readFile(new URL('../public/agent-link.js',import.meta.url),'utf8');
  const helper=source.slice(source.indexOf('  async function replaceConnection('),source.indexOf('  function renderConnections()'));
  for(const scenario of ['success','cancel','create-failed','revoke-failed','grants-changed','keep-old','clipboard-failed','refresh-failed']){
    const calls=[],dialogs=[];let copied, feedback;
    const link={id:'link-exact-qa',agentId:'agent-existing-qa',authorizationStatus:'connected',selfManagementEnabled:true,capabilities:['messages','camera-view','microphone-listen','speaker-output'],identity:{name:'QA'}};
    const context={replacingConnection:false,state:{data:{agentLinks:[link,{id:'link-other',agentId:'agent-other',capabilities:['workspace-write']}] }},
      api:async()=>({connections:[scenario==='grants-changed'?{...link,capabilities:['messages','camera-view'],selfManagementEnabled:false}:link]}),
      modalRequest:async value=>{dialogs.push(value);return scenario==='cancel'||(scenario==='keep-old'&&dialogs.length===2)?null:[];},
      approvedRequest:async(route,request)=>{calls.push({route,body:JSON.parse(request.body),method:request.method});if(route==='/api/agent-links/invites'){if(scenario==='create-failed')throw Error('Create failed');return{agentPrompt:'PUBLIC-DISPOSABLE-QA-INSTRUCTIONS'};}assert.equal(dialogs[1]?.fields[0].value,'PUBLIC-DISPOSABLE-QA-INSTRUCTIONS');if(scenario==='revoke-failed')throw Error('Revoke failed');return{};},
      copyPlainText:async text=>{if(scenario==='clipboard-failed')throw Error('Clipboard unavailable');copied=text;return true;},
      feedback(message){feedback=message;},refreshLinks:async()=>{if(scenario==='refresh-failed')throw Error('Refresh failed');}
    };
    vm.runInNewContext(helper+'\nthis.replace=replaceConnection;',context);
    if(scenario==='create-failed')await assert.rejects(context.replace(link.id),/Create failed/);else await context.replace(link.id);
    assert.equal(context.replacingConnection,false);
    if(scenario==='cancel'){assert.equal(calls.length,0);continue;}
    assert.deepEqual(calls[0].body,{agentId:link.agentId,approved:true});
    if(scenario==='create-failed'){assert.equal(calls.length,1);assert.equal(copied,undefined);continue;}
    assert.equal(dialogs[1].fields[0].value,'PUBLIC-DISPOSABLE-QA-INSTRUCTIONS');
    if(scenario==='keep-old'){assert.equal(calls.length,1);assert.match(feedback,/still active/);continue;}
    assert.equal(calls[1].route,'/api/agent-links/link-exact-qa');assert.equal(calls[1].method,'DELETE');assert.equal(calls[1].body.purge,false);
    if(scenario==='clipboard-failed')assert.match(dialogs[1].message,/Copy the instructions below/);
    else assert.equal(copied,'PUBLIC-DISPOSABLE-QA-INSTRUCTIONS');
    if(scenario==='revoke-failed')assert.match(feedback,/could not be revoked/);
    if(scenario==='refresh-failed')assert.match(feedback,/Refresh the list/);
    assert.equal(calls.some(call=>call.route.includes('link-other')),false);
  }
});
