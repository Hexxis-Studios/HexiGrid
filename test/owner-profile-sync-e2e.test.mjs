import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp, readFile, realpath, rm} from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import * as chatProfile from '../public/chat-profile.mjs';

const freePort=()=>new Promise((resolve,reject)=>{const socket=net.createServer();socket.on('error',reject);socket.listen(0,'127.0.0.1',()=>{const port=socket.address().port;socket.close(()=>resolve(port));});});

test('owner profile edits invalidate another owner view and stay private', {timeout:30000}, async t=>{
  const scratch=await realpath(os.tmpdir());
  const data=await mkdtemp(path.join(scratch,'hexigrid-owner-sync-'));
  const port=await freePort(), relay=await freePort(), origin=`http://127.0.0.1:${port}`;
  const child=spawn(process.execPath,['server.mjs'],{cwd:path.resolve(import.meta.dirname,'..'),windowsHide:true,stdio:'ignore',env:{...process.env,HEXIGRID_HOST:'127.0.0.1',HEXIGRID_PORT:String(port),HEXIGRID_AGENT_RELAY_PORT:String(relay),HEXIGRID_DATA_DIR:data,HEXIGRID_DISABLE_OS_VAULT:'1'}});
  t.diagnostic(`Disposable owner-sync server PID ${child.pid}, port ${port}, relay ${relay}; data ${data}`);
  const abort=new AbortController();
  t.after(async()=>{
    abort.abort();
    if(child.exitCode===null && child.signalCode===null){const exited=new Promise(resolve=>child.once('exit',resolve));child.kill();await exited;}
    const actual=await realpath(data); if(path.dirname(actual)!==scratch || !path.basename(actual).startsWith('hexigrid-owner-sync-'))throw Error('Unexpected QA path');
    await rm(actual,{recursive:true,force:true}); t.diagnostic(`Owner-sync server PID ${child.pid} exited and its data was removed.`);
  });
  let ready=false;
  for(let i=0;i<150;i++){if(child.exitCode!==null)throw Error('QA server exited');try{if((await fetch(origin)).ok){ready=true;break;}}catch{} await new Promise(resolve=>setTimeout(resolve,75));}
  assert.ok(ready);
  const setup=await fetch(origin+'/api/auth/setup',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({password:'public-disposable-QA-fixture-only'})});
  assert.equal(setup.status,200);
  const cookies=setup.headers.getSetCookie().map(row=>row.split(';',1)[0]);
  const csrf=cookies.find(row=>row.startsWith('hexigrid_csrf='))?.split('=').slice(1).join('=');
  const headers={cookie:cookies.join('; '),'content-type':'application/json',...(csrf?{'x-hexigrid-csrf':decodeURIComponent(csrf)}:{})};
  assert.equal((await fetch(origin+'/api/agents?includeLinks=1')).status,401);
  const stream=await fetch(origin+'/api/rooms/events',{headers,signal:abort.signal});
  assert.equal(stream.status,200);
  const reader=stream.body.getReader();
  const changed=await fetch(origin+'/api/settings',{method:'PATCH',headers,body:JSON.stringify({owner:{displayName:'QA Owner'}})});
  assert.equal(changed.status,200);
  let text=''; while(!text.includes('event: agent-profiles-changed')) { const result=await reader.read(); assert.equal(result.done,false);text+=new TextDecoder().decode(result.value); }
  assert.doesNotMatch(text,/QA Owner/);
  const request = async (route, method = 'GET', body) => {
    const result = await fetch(origin + route, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    assert.ok(result.ok, `${method} ${route} should succeed, got ${result.status}`);
    return result.json();
  };
  assert.equal((await request('/api/agents?includeLinks=1')).owner.displayName,'QA Owner');
  abort.abort();

  const { agent } = await request('/api/agents', 'POST', { name: 'QA original teammate by Codex' });
  const editedName = 'QA renamed teammate by Codex';
  const { agent: other } = await request('/api/agents', 'POST', { name: editedName });
  const { room } = await request('/api/rooms', 'POST', { name: 'QA profile propagation by Codex', agentIds: [agent.id, other.id] });
  await request(`/api/agents/${agent.id}/permissions`, 'PATCH', { capabilities: [], selfManagementEnabled: false, approved: true });
  const before = await request('/api/agents?includeLinks=1');
  const [app, calls, chat, records, view] = await Promise.all(
    ['app.js', 'live-call.js', 'chat-ui.js', 'agent-link.js', 'view-renderers.js']
      .map(file => readFile(new URL(`../public/${file}`, import.meta.url), 'utf8'))
  );
  const section = (source, start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
  const elements = new Map();
  const element = selector => {
    if (!elements.has(selector)) elements.set(selector, { value: '', innerHTML: '', setAttribute() {} });
    return elements.get(selector);
  };
  const state = { data: { ...before, rooms: [room], settings: {} } };
  const context = vm.createContext({
    state, document: { querySelector: element, addEventListener() {} }, $: element,
    window: { HexiGridViewRenderers: {}, addEventListener() {} },
    location: { search: '' }, URLSearchParams, setTimeout() {},
    escapeHtml: String, initials: name => name[0], timeAgo: () => 'Now', modelInfo: () => null,
    activeRoom: () => room, agent: id => state.data.agents.find(agent => agent.id === id),
    actionRecords: (await request('/api/agent-action-records')).receipts, actionVisible: 50
  });
  vm.runInContext(section(app, 'function agentListLabel(', 'function providerCanAnswer(') +
    section(app, 'function safeAgentColor(', 'window.HexiGridAgentProfileAvatar =') +
    section(view, '  function linkPresence(', '  function orderAgents(') +
    'window.HexiGridViewRenderers.linkPresence = linkPresence;\n' + calls +
    section(chat, 'const roomDateTime =', 'function replyEmoji(') +
    section(chat, 'function chatAgentNameCounts(', 'function messageAgent(') +
    section(chat, 'function isCallTranscriptRoom(', "if (typeof document !== 'undefined')") +
    'let actionRecordsRequest = null, actionRecordsFailed = false;\n' +
    section(records, '  function renderActionRecords()', '  const selectedLiveAgent'), context);
  const renderViews = () => vm.runInContext('window.HexiGridLiveCall.renderCallDirectory(); renderRoomList(); renderActionRecords();', context);
  element('#agentActionFilter').value = agent.id;
  renderViews();
  assert.ok(['#callDirectoryList', '#roomList', '#agentActionList'].every(id => element(id).innerHTML.includes(agent.name)));

  const profileEvents = new AbortController();
  t.after(() => profileEvents.abort());
  const response = await fetch(origin + '/api/rooms/events', { headers, signal: profileEvents.signal });
  assert.equal(response.status, 200);
  const events = response.body.pipeThrough(new TextDecoderStream()).getReader();
  await events.read();
  const avatarImage = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3X0AAAAASUVORK5CYII=';
  await request(`/api/agents/${agent.id}`, 'PATCH', { name: editedName, avatarImage });
  let invalidation = '';
  try {
    while (!invalidation.includes('event: agent-profiles-changed')) {
      const part = await events.read();
      assert.equal(part.done, false);
      invalidation += part.value || '';
    }
  } finally { profileEvents.abort(); }
  assert.ok(!invalidation.includes(editedName) && !invalidation.includes(avatarImage));
  Object.assign(state.data, await request('/api/agents?includeLinks=1'));
  renderViews();
  const label = `${editedName} · ${agent.id.slice(-6)}`;
  assert.ok(element('#callDirectoryList').innerHTML.includes(`Open ${label} profile`));
  assert.ok(element('#callDirectoryList').innerHTML.includes(`src="${avatarImage}"`));
  assert.ok(element('#roomList').innerHTML.includes(label));
  assert.ok(element('#agentActionList').innerHTML.includes(`<strong>${label}</strong>`));
  assert.equal(element('#agentActionFilter').value, agent.id, 'the selected record filter is the stable profile ID');
  assert.ok(element('#agentActionFilter').innerHTML.includes(`value="${other.id}">${editedName} · ${other.id.slice(-6)}`));

  const model = 'Phi-3.5-mini-instruct-q4f16_1-MLC';
  const { provider } = await request('/api/on-device/providers', 'POST', {
    name: 'QA profile proposal model by Codex', deviceId: 'owner-profile-review-fixture', models: [{ id: model, label: 'Phi mini', lowResource: true }],
  });
  const agentRoute = `/api/agents/${agent.id}`;
  const { agent: currentAgent } = await request(agentRoute, 'PATCH', { model: `provider:${provider.id}:${model}` });
  await request(`/api/rooms/${room.id}/messages/user`, 'POST', { content: 'Can you make your standing instructions warmer?', agentIds: [agent.id] });
  const { room: updatedRoom, message: proposal } = await request(`/api/rooms/${room.id}/messages/browser`, 'POST', {
    agentId: agent.id, content: 'Here is a suggestion.\n[[profile:edit {"instructions":"Use a warm tone"}]]',
  });
  const reviewRoute = `${agentRoute}/profile-draft`;
  const approval = { roomId: room.id, messageId: proposal.id, revision: currentAgent.updatedAt, changes: { instructions: 'Be warm and direct' }, approved: true };
  const status = (route, body, requestHeaders = headers) => fetch(origin + route, {
    method: 'PATCH', headers: requestHeaders, body: JSON.stringify(body),
  }).then(result => result.status);
  assert.equal(await status(reviewRoute, approval, { 'content-type': 'application/json' }), 401);
  assert.equal(await status(reviewRoute, { ...approval, approved: false }), 409);
  assert.equal(await status(`/api/agents/${other.id}/profile-draft`, approval), 409);
  assert.equal(await status(reviewRoute, { ...approval, changes: { rules: 'Changed a different field' } }), 400);
  // A legacy global agent mode must not block this authenticated owner's edit.
  await request('/api/settings', 'PATCH', { workMode: 'plan' });

  const reviewContext = vm.createContext({
    state: { data: { agents: [currentAgent] } }, escapeHtml: String, activeRoom: () => updatedRoom,
    api: (route, options) => request(route, options.method, JSON.parse(options.body)),
    refresh: async () => {}, notify: (message, error) => assert.ok(!error, message),
    window: { HexiGridChatProfile: chatProfile, hexigridModal: async options => {
      assert.equal(options.fields[0].label, 'Standing instructions');
      assert.equal(options.fields[0].value, 'Use a warm tone');
      return [approval.changes.instructions];
    } },
  });
  vm.runInContext(chat.slice(chat.indexOf('function chatProfileAction('), chat.indexOf('function setChatListCollapsed(')), reviewContext);
  assert.match(reviewContext.chatProfileAction(proposal, currentAgent, updatedRoom).button, /agent-profile-draft-from-chat/);
  await reviewContext.reviewChatProfileDraft(agent.id, proposal.id);
  const saved = (await request('/api/agents')).agents.find(item => item.id === agent.id);
  assert.equal(saved.instructions, approval.changes.instructions);
  assert.equal(saved.name, editedName);
  assert.equal(await status(reviewRoute, approval), 409);
  const receipts = (await request('/api/agent-action-records')).receipts.filter(item => item.agentId === agent.id && item.action === 'agent:profile-draft');
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].roomId, room.id);
  if (process.platform !== 'win32') {
    // Electron can exit with both a subscribed room and an idle Chromium preconnect.
    const events = await fetch(origin + '/api/rooms/events', { headers, signal: t.signal });
    assert.equal(events.status, 200);
    const idle = net.createConnection({ host: '127.0.0.1', port });
    try {
      await new Promise((resolve, reject) => idle.once('connect', resolve).once('error', reject));
      const exited = new Promise(resolve => child.once('exit', resolve));
      child.kill('SIGTERM');
      assert.equal(await exited, 0, 'shutdown should finish without forcing the engine to exit');
      await events.text();
    } finally { idle.destroy(); }
  }
});
