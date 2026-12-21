import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createAgentLinkInvite, signatureFor } from '../lib/agent-link.mjs';
import { EncryptedStateStore } from '../lib/local-state.mjs';
import { CredentialVault } from '../lib/vault.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const ollama = 'http://127.0.0.1:11434';
const modelName = 'gemma3:4b';
const name = 'QA independent continuation by Codex';
const password = 'public-disposable-QA-fixture-only';
const host = '127.0.0.1';
const disconnect = process.env.HEXIGRID_CONTINUATION_DISCONNECT || '';
const chatPath = process.env.HEXIGRID_CONTINUATION_CHAT;
const packaged = process.env.HEXIGRID_CONTINUATION_RESOURCES;
const engine = packaged ? path.resolve(packaged, 'engine') : root;
const executable = packaged ? path.resolve(packaged, 'runtime/node.exe') : process.execPath;
const localPort = port => new Promise((resolve, reject) => {
  const socket = createServer().once('error', reject);
  socket.listen(port, host, () => {
    const chosen = socket.address().port;
    socket.close(() => resolve(chosen));
  });
});

// Explicit opt-in. Isolate all data, including Windows DPAPI files, in a disposable
// directory. The signed heartbeat check needs no model. Chat tests use real Ollama.
const heartbeatOnly = chatPath === 'heartbeat';
const filesOnly = chatPath === 'profile-files';
test(chatPath === '1' ? 'composer original file, explicit memory save and new chat recall after restart' :
  filesOnly ? 'signed profile documents, media and dated memories survive restart and retry' :
  heartbeatOnly ? 'signed Link orientation and owner report the same heartbeat before and after restart' :
  chatPath === 'messages-off' ? 'an owner can pause linked replies and keep syncing the same profile across restart' :
  chatPath === 'natural' ? 'plain language memory request preserves its exact value without a mode change' :
  chatPath === 'temporary' ? 'next-chat-only request stays out of lasting facts after restart and expires in a third room' :
  chatPath === 'edges' ? 'owner memory save obeys mode, opt-out, duplicate request and approval' :
  `signed incoming Link to independent local replies across restart (${disconnect || 'connected'})`, {
  skip: process.env.HEXIGRID_CONTINUATION_LIVE !== '1' ||
    (process.platform !== 'win32' && !(process.platform === 'linux' && (heartbeatOnly || filesOnly || chatPath === 'messages-off') && !packaged))
}, async t => {
  assert.ok(['', 'revoke', 'purge'].includes(disconnect), 'Choose revoke or purge, or omit HEXIGRID_CONTINUATION_DISCONNECT');
  if (!heartbeatOnly && !filesOnly) {
    const tags = await (await fetch(ollama + '/api/tags', { signal: AbortSignal.timeout(5000) })).json();
    assert.ok(tags.models.some(model => model.name === modelName), 'Install the local Gemma model first');
  }
  const port = await localPort(0);
  const origin = 'http://' + host + ':' + port;
  const base = await mkdtemp(path.join(tmpdir(), 'hexigrid-continue-live-'));
  const data = path.join(base, 'data');
  const home = path.join(base, 'home');
  const workspace = path.join(base, 'workspace');
  let app, cookie = '';
  console.log('Disposable HexiGrid fixture', base, 'port', port, 'model', heartbeatOnly ? 'none' : modelName);
  async function stop() {
    if (!app) return;
    const child = app;
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise(resolve => child.once('exit', resolve));
      child.kill();
      await exited;
    }
    assert.equal(await localPort(port), port);
    console.log('Stopped isolated HexiGrid PID', child.pid, 'and verified port free', port);
    app = null;
    cookie = '';
  }
  t.after(async () => {
    await stop();
    await rm(base, { recursive: true, force: true, maxRetries: 4 });
    console.log('Removed disposable HexiGrid fixture', base);
  });
  await Promise.all([home, workspace, data].map(folder => mkdir(folder)));
  const env = { USERPROFILE: home, HOME: home, LOCALAPPDATA: home, APPDATA: home, TEMP: base, TMP: base,
    HEXIGRID_PORT: String(port), HEXIGRID_HOST: host, HEXIGRID_DATA_DIR: data,
    HEXIGRID_AGENT_LINK_WORKSPACE_ROOT: workspace,
    PATH: process.platform === 'win32' ? [path.join(process.env.SystemRoot, 'System32'), path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0')].join(path.delimiter) : process.env.PATH };
  if (process.platform === 'win32') {
    for (const key of ['SystemRoot', 'WINDIR', 'ComSpec', 'PATHEXT']) env[key] = process.env[key];
  } else {
    // The normal Linux keyring is per user, not per disposable data directory.
    env.HEXIGRID_DISABLE_OS_VAULT = '1';
    env.TMPDIR = base;
  }
  async function request(url, body, { status = 200, method = body === undefined ? 'GET' : 'POST', token, publicCall } = {}) {
    const headers = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (token) {
      const timestamp = new Date().toISOString();
      const nonce = 'nonce-' + randomUUID();
      headers.authorization = 'Bearer ' + token;
      headers['x-hexigrid-timestamp'] = timestamp;
      headers['x-hexigrid-nonce'] = nonce;
      headers['x-hexigrid-signature'] = signatureFor({ token, method, pathname: url.split('?')[0], timestamp, nonce, body: body ?? null });
    } else if (!publicCall && cookie) headers.cookie = cookie;
    const response = await fetch(origin + url, { method, headers, body: JSON.stringify(body),
      redirect: 'error', signal: AbortSignal.timeout(120000) });
    const result = await response.json();
    assert.equal(response.status, status, method + ' ' + url + ' HTTP ' + response.status + ' ' + (result.error || result.code || ''));
    if (url.startsWith('/api/auth/')) cookie = response.headers.get('set-cookie').split(';')[0];
    return result;
  }
  async function start(action = 'login') {
    assert.equal(await localPort(port), port);
    app = spawn(executable, ['server.mjs'], { cwd:engine, env, windowsHide: true, stdio: 'ignore' });
    console.log('Started isolated HexiGrid PID', app.pid, 'on', origin);
    for (let i = 0; i < 200; i++) {
      assert.equal(app.exitCode, null, 'Isolated HexiGrid exited during startup');
      const runtime = await readFile(path.join(data, '.runtime.json'), 'utf8').then(JSON.parse).catch(() => null);
      if (runtime?.pid === app.pid && runtime.port === port) {
        console.log('Verified isolated app version', runtime.version);
        await request('/api/auth/' + action, { password });
        if (packaged) {
          const report = JSON.parse(await readFile(path.resolve(packaged, '../../../build-report.json'), 'utf8'));
          assert.equal(runtime.version, report.version);
          const identity = await request('/api/system/identity');
          assert.equal(identity.pid, app.pid);
          assert.equal(identity.sourceDigest, report.packagedSourceDigest);
          console.log('Verified packaged runtime digest', report.packagedSourceDigest);
        }
        return;
      }
      await wait(100);
    }
    throw new Error('Isolated server did not establish its runtime identity');
  }
  await start('setup');
  await request('/api/settings', { approvalPolicy: 'full' }, { method: 'PATCH' });
  if (filesOnly) {
    // The two desktop adapters and the phone share this exact record format.
    // No provider or external network needed for a signed file transfer.
    await stop();
    const store = new EncryptedStateStore(path.join(data, 'control-room.json'), new CredentialVault(path.join(data, 'vault')));
    const snapshot = await store.read();
    const capabilities = ['messages', 'own-profile-sync', 'status'];
    const invitation = createAgentLinkInvite(snapshot, { baseUrl: origin, framework: 'ilands', requestedCapabilities: capabilities });
    await store.write(snapshot);
    await start();
    const { agent, connection, token } = await request('/agent-link/v1/pair', {
      inviteId: invitation.invite.id, secret: new URLSearchParams(new URL(invitation.invitationUrl).hash.slice(1)).get('secret'),
      identity: { framework: 'ilands', externalId: randomUUID(), name }, capabilities
    }, { status: 201, publicCall: true });
    const send = async (body, status = 200) => (await request('/agent-link/v1/profile-sync', body, { token, status })).record;
    const fileData = Buffer.alloc(299999, 97);
    const sourceId = 'garden-plan';
    const file = { name:'garden.txt', size:fileData.length, sha256:createHash('sha256').update(fileData).digest('hex') };
    const chunk = offset => ({ kind:'attachment-chunk', sourceId, file, offset, data:fileData.subarray(offset, offset + 262144).toString('base64') });
    const project = { kind:'project', title:'Garden plan', text:'Water the flowers', sourceId, file };
    const memory = { kind:'memory', title:'Garden label', sourceId:'garden-label', text:'The oak is called Marigold.', createdAt:'2025-12-11T11:30:00Z' };
    const receipt = await send(memory, 201);
    assert.equal(receipt.date, '2025-12-11');
    assert.equal((await send(chunk(0))).offset, 262144);
    assert.equal((await send(chunk(0))).offset, 262144);
    assert.equal((await send(chunk(262144))).offset, fileData.length);
    const original = await send(project, 201);
    assert.ok(original.file.endsWith('/garden.txt'));
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const media = await send({ kind:'media', sourceId:'garden-photo', title:'Garden icon', text:'Green garden',
      file:{ name:'garden.png', data:png } }, 201);
    await stop();
    await start();
    for (const [recordKind, id, revision] of [['memory', memory.sourceId, receipt.revision], ['project', sourceId, original.revision],
      ['media', media.sourceId, media.revision]]) {
      const stored = await send({ kind:'revision', recordKind, sourceId:id });
      assert.equal(stored.found, true);
      assert.equal(stored.revision, revision);
    }
    assert.equal((await send(memory)).changed, false);
    assert.equal((await send(project)).changed, false);
    assert.deepEqual(await readFile(path.join(data, 'workspace', original.file)), fileData);
    assert.deepEqual(await readFile(path.join(data, 'workspace', media.file)), Buffer.from(png, 'base64'));
    const link = (await request('/api/agent-links?messages=0')).connections.find(l => l.id === connection.id);
    assert.equal(link.agentId, agent.id);
    assert.ok(link.capabilities.includes('own-profile-sync'));
    assert.deepEqual([...link.syncedKinds].sort(), ['media', 'memory', 'project']);
    console.log('Recovered original date, revisions, profile grant and exact project and media bytes',agent.id);
    return;
  }
  if (heartbeatOnly) {
    await stop();
    const store = new EncryptedStateStore(path.join(data, 'control-room.json'), new CredentialVault(path.join(data, 'vault')));
    const saved = await store.read();
    const capabilities = ['messages', 'status'];
    const invitation = createAgentLinkInvite(saved, { baseUrl: origin, framework: 'ilands', requestedCapabilities: capabilities });
    await store.write(saved);
    await start();
    const { connection, token } = await request('/agent-link/v1/pair', {
      inviteId: invitation.invite.id, secret: new URLSearchParams(new URL(invitation.invitationUrl).hash.slice(1)).get('secret'),
      identity: { framework: 'ilands', externalId: randomUUID(), name }, capabilities
    }, { status: 201, publicCall: true });
    const check = async (state, lastAt) => {
      const { orientation } = await request('/agent-link/v1/orientation', undefined, { token });
      const owner = (await request('/api/agent-links?messages=0')).connections.find(item => item.id === connection.id);
      for (const health of [orientation.connection.health, owner.heartbeat]) {
        assert.equal(health.state, state);
        assert.equal(health.lastAt, lastAt);
      }
    };
    await check('offline', null);
    const { heartbeat } = await request('/agent-link/v1/heartbeat', {}, { token });
    await check('online', heartbeat.at);
    await stop();
    await start();
    await check('online', heartbeat.at);
    return;
  }
  const { provider } = await request('/api/providers', { name, baseUrl: ollama + '/v1',
    apiStyle: 'openai-chat', models: modelName, maxOutputTokens: 192 }, { status: 201 });
  const model = 'provider:' + provider.id + ':' + modelName;
  if (chatPath === 'messages-off') {
    const { agent } = await request('/api/agents', { name, transport:'local-opencode', model, useMemories:true }, { status:201 });
    const grants = ['own-profile-sync', 'memory-read', 'status'];
    const permissions = enabled => request('/api/agents/' + agent.id + '/permissions', {
      capabilities: enabled ? [...grants, 'messages'] : grants, selfManagementEnabled:false, approved:true
    }, { method:'PATCH' });
    await permissions(true);
    await stop();
    const store = new EncryptedStateStore(path.join(data, 'control-room.json'), new CredentialVault(path.join(data, 'vault')));
    const saved = await store.read();
    const invitation = createAgentLinkInvite(saved, { agentId: agent.id, baseUrl: origin, framework:'ilands',
      requireUnpairedProfile:true, requestedCapabilities:[...grants, 'messages'] });
    await store.write(saved);
    await start();
    const { connection, token } = await request('/agent-link/v1/pair', {
      inviteId:invitation.invite.id, secret:new URLSearchParams(new URL(invitation.invitationUrl).hash.slice(1)).get('secret'),
      identity:{ framework:'ilands', externalId:randomUUID(), name }, capabilities:[...grants, 'messages']
    }, { status:201, publicCall:true });
    console.log('Existing profile and signed Link', agent.id, connection.id);
    const check = async enabled => {
      const profile = (await request('/api/agents')).agents.find(item => item.id === agent.id);
      assert.equal(profile.transport, enabled ? 'agent-link' : 'local-opencode');
      assert.equal(profile.model, model);
      const link = (await request('/api/agent-links?messages=0')).connections.find(item => item.id === connection.id);
      assert.equal(link.agentId, agent.id);
      assert.equal(link.capabilities.includes('messages'), enabled);
      assert.ok(link.capabilities.includes('own-profile-sync'));
    };
    await check(true);
    await permissions(false);
    await check(false);
    await stop();
    await start();
    await check(false);
    const label = 'Marigold ' + randomInt(10000,99999);
    const fact = { kind:'memory', sourceId:'trail', title:'Notebook label', text:'My trail notebook is called ' + label + '.' };
    const received = await request('/agent-link/v1/profile-sync', fact, { token, status:201 });
    const retry = await request('/agent-link/v1/profile-sync', fact, { token });
    assert.equal(retry.record.id, received.record.id);
    assert.equal(retry.record.changed, false);
    const agentIds = [agent.id];
    const { room } = await request('/api/rooms', { name, agentIds }, { status:201 });
    const response = await request('/api/rooms/' + room.id + '/messages', {
      content:'What is my trail notebook called? Include the number.', agentIds
    });
    assert.equal(response.replies[0].agentId, agent.id);
    assert.ok(!response.replies[0].linkedTurn && response.replies[0].content.includes(label));
    await permissions(true);
    await check(true);
    console.log('Signed memory saved once, recalled by the saved model, linked replies restored', room.id);
    return;
  }
  if (['1', 'edges', 'temporary', 'natural'].includes(chatPath)) {
    const { agent } = await request('/api/agents', { name, transport:'local-opencode', model, useMemories:true }, { status:201 });
    await request('/api/agents/' + agent.id + '/permissions', { capabilities:['memory-read','memory-write'],
      selfManagementEnabled:false, approved:true }, { method:'PATCH' });
    const agentIds = [agent.id];
    const { room } = await request('/api/rooms', { name, agentIds }, { status:201 });
    if (chatPath === 'natural') {
      const fact = 'my favorite mug is called Moss ' + randomInt(10000, 99999) + '.';
      const answer = await request('/api/rooms/' + room.id + '/messages', {content:'Please remember that ' + fact, agentIds});
      const {facts} = await request('/api/agents/' + agent.id + '/memory-facts?depth=2');
      assert.equal(facts.length, 1, answer.replies[0]?.content?.slice(0, 230));
      assert.equal(facts[0].text.toLowerCase(), fact.toLowerCase());
      assert.doesNotMatch(answer.replies[0].content, /HEXIGRID_WORKSPACE/);
      return;
    }
    if (chatPath === 'edges' || chatPath === 'temporary') {
      const target = '/api/rooms/' + room.id;
      const profile = '/api/agents/' + agent.id;
      const facts = async () => (await request(profile + '/memory-facts?depth=2')).facts.map(item => item.text);
      const send = content => request(target + '/messages', { content, agentIds });
      const mode = (expectedMode, mode) => request(target + '/work-mode', { mode, expectedMode }, {method:'PATCH'});
      const until = async check => {
        for (let i = 0; i < 70; i++) {
          const value = await check();
          if (value) return value;
          await wait(75);
        }
        assert.fail('No expected state change after the chat action.');
      };
      if (chatPath === 'temporary') {
        const code = 'Lark ' + randomInt(10000, 99999);
        const turn = {content:'Remember this: my orchard lantern is called ' + code + ' for the next chat only.', agentIds, requestId:randomUUID()};
        await request(target + '/turns', turn, {status:202});
        const reply = await until(async () => (await request('/api/rooms')).rooms.find(item => item.id === room.id)
          .messages.find(item => item.turnRequestId === turn.requestId && item.role === 'agent'));
        assert.doesNotMatch(reply.content, /\[HEXIGRID_WORKSPACE\]|Saved to my HexiGrid memory/);
        assert.deepEqual(await facts(), []);
        await stop(); await start();
        const recall = async () => {
          const fresh = await request('/api/rooms', {name, agentIds}, {status:201});
          const answered = await request('/api/rooms/' + fresh.room.id + '/messages', {
            content:'What is the exact name and number of my orchard lantern? Answer only from memory. If unknown, say unknown.', agentIds });
          assert.equal(answered.replies[0].role, 'agent');
          return answered.replies[0].content;
        };
        const first = await recall();
        assert.ok(first.includes(code), first);
        const third = await recall();
        assert.ok(!third.includes(code), third);
        assert.deepEqual(await facts(), []);
        console.log('Next chat recalled the random name, the third did not, and no lasting fact was stored.');
        return;
      }
      await mode('converse', 'plan');
      assert.equal((await send('Remember this: The read-only test.')).replies[0].delivery, 'failed');
      await mode('plan', 'converse');
      await request(profile, {useMemories:false}, {method:'PATCH'});
      assert.match((await send('Remember this: Disabled.')).replies[0].content, /off for this agent/);
      assert.deepEqual(await facts(), []);
      console.log('Plan and disabled memory prevented writes.');
      await request(profile, {useMemories:true}, {method:'PATCH'});
      await request('/api/settings', {approvalPolicy:'review'}, {method:'PATCH'});
      const fact = 'The cobalt notebook is ' + randomUUID();
      const turn = {content:'Remember this: ' + fact, agentIds, requestId:randomUUID()};
      await request(target + '/turns', turn, {status:202});
      assert.equal((await request(target + '/turns', turn)).duplicate, true);
      const current = async () => (await request('/api/rooms')).rooms.find(item => item.id === room.id);
      const response = await until(async () => (await current()).messages.find(item => item.turnRequestId === turn.requestId && item.role === 'agent'));
      assert.match(response.content, /Saved to my HexiGrid memory/);
      assert.deepEqual(await facts(), [fact]);
      console.log('Review, normal chat send and duplicate retry saved exactly one fact.');
      await request('/api/settings', {approvalPolicy:'ask'}, {method:'PATCH'});
      const next = 'My bicycle is named ' + randomUUID();
      const pending = await send('Save this to memory: ' + next);
      const approval = pending.room.messages.findLast(item => item.chatApproval)?.chatApproval;
      assert.ok(approval?.id, 'Expected a chat approval.');
      assert.deepEqual(await facts(), [fact]);
      await request(target + '/approvals/' + approval.id, {decision:'once'});
      await until(async () => (await facts()).includes(next));
      assert.deepEqual((await facts()).sort(), [fact, next].sort());
      await stop();
      const stored = await new EncryptedStateStore(path.join(data, 'control-room.json'), new CredentialVault(path.join(data, 'vault'))).read();
      const saved = stored.rooms.find(item => item.id === room.id);
      const receipt = saved.messages.find(item => item.id === response.id);
      assert.ok(receipt && receipt.delivery === 'local-only');
      assert.equal(receipt.recallDigest, undefined, 'Direct saves must not bypass fact correction through old chat recall');
      assert.ok(!saved.memoryLearningSources?.some(item => item.requestId === turn.requestId));
      console.log('Always ask withheld the second fact until the owner approved it once.');
      return;
    }
    const word = 'Marigold ' + randomInt(1000, 10000);
    const note = 'My trail notebook is called Silver Oak ' + randomInt(1000, 10000);
    const ui = spawn(path.join(root, 'node_modules/electron/dist/electron.exe'),
      [path.join(root, 'test/fixtures/agent-model-switch.cjs')], { windowsHide:true,
        env:{ ...process.env, HEXIGRID_EDITOR_QA:JSON.stringify({base, port, agentId:agent.id, chat:{roomId:room.id, word, note}}) },
        stdio:['ignore','pipe','pipe'] });
    console.log('Chat UI PID', ui.pid);
    let log = '';
    for (const stream of [ui.stdout, ui.stderr]) stream.setEncoding('utf8').on('data', chunk => { log += chunk; });
    const exit = await new Promise((resolve, reject) => { ui.once('error', reject); ui.once('close', resolve); });
    assert.equal(exit, 0, log.slice(-1600));
    assert.match(log, /Composer passed/);
    console.log('Chat composer file preview, remove, send, original download and live Gemma reply passed.');
    const facts = await request('/api/agents/' + agent.id + '/memory-facts?depth=2');
    assert.deepEqual(facts.facts.map(item => item.text), [note + '.']);
    await stop(); await start();
    const fresh = await request('/api/rooms', { name, agentIds }, { status:201 });
    const recall = await request('/api/rooms/' + fresh.room.id + '/messages',
      { content:'What is the exact name of my trail notebook, including the number?', agentIds });
    assert.ok(recall.replies[0].content.includes(note.split('called ')[1]), recall.replies[0].content);
    console.log('User-requested memory save and exact fresh chat recall after restart passed.');
    return;
  }
  await stop();
  // The network invitation route needs a private HTTPS tunnel. Issue only
  // the invite offline via the production library in this stopped QA store.
  const capabilities = ['messages', 'identity', 'status', 'own-profile-sync', 'memory-read', 'memory-write'];
  const store = new EncryptedStateStore(path.join(data, 'control-room.json'), new CredentialVault(path.join(data, 'vault')));
  const saved = await store.read();
  const invite = createAgentLinkInvite(saved, { baseUrl: origin, framework: 'ilands', requestedCapabilities: capabilities });
  await store.write(saved);
  await start();
  const invitation = new URL(invite.invitationUrl);
  assert.equal(invitation.origin, origin);
  const { agent, connection, token } = await request('/agent-link/v1/pair', {
    inviteId: invite.invite.id, secret: new URLSearchParams(invitation.hash.slice(1)).get('secret'),
    identity: { framework: 'ilands', externalId: randomUUID(), name }, capabilities
  }, { status: 201, publicCall: true });
  console.log('Signed Link fixture', agent.id, connection.id);
  const agentIds = [agent.id];
  const makeRoom = async memoryProjectId => (await request('/api/rooms',
    { name, agentIds, memoryProjectId }, { status: 201 })).room;
  const project = await makeRoom('harbour');
  const other = await makeRoom('mountain');
  const invoke = (chat, tool, input, status = 200, requestId = randomUUID()) =>
    request('/agent-link/v1/workbench', { tool, input, roomId:chat.id, requestId }, { token, status });
  const create = 'neural-map.memory.create';
  const input = { type:'MEMORY', text:'The harbour has a violet signal lamp.' };
  const saveId = randomUUID();
  assert.equal((await invoke(project, create, input, 200, saveId)).result.committed, true);
  await invoke(project, create, input, 200, saveId);
  const list = chat => invoke(chat, 'neural-map.memory.list', {});
  assert.equal((await list(project)).result.facts.length, 1);
  assert.equal((await list(other)).result.facts.length, 0, 'A second project must not list the first project’s facts');
  assert.equal((await invoke(other, 'memory.search', { query:'violet' })).result.matches.length, 0);
  assert.equal((await invoke(project, 'memory.search', { query:'violet' })).result.matches.length, 1);
  await invoke(other, create, { ...input, projectId:'harbour' }, 409);
  await request('/api/rooms/' + project.id, { memoryProjectId:'mountain', expectedMemoryProjectId:'harbour' }, { method:'PATCH' });
  await invoke(project, create, input, 409, saveId);
  assert.equal((await list(project)).result.facts.length, 0);
  console.log('Converse save, replay, listing, search and project change passed.');
  const original = { name:'field-notes.txt', mimeType:'text/plain', data:Buffer.from('Check the compass.').toString('base64') };
  for (const route of ['turns', 'messages/user']) {
    await request('/api/rooms/' + project.id + '/' + route, {
      agentIds:[agent.id, 'removed-responder'], requestId:randomUUID(), attachments:[original] }, { status:409 });
  }
  assert.equal((await request('/api/rooms')).rooms.find(item => item.id === project.id).messages.length, 0);
  console.log('Both send paths rejected stale file recipients before saving anything.');
  const { room } = await request('/api/rooms', { name, agentIds }, { status: 201 });
  const messages = '/api/rooms/' + room.id + '/messages';
  const greeting = 'Greet me in one short sentence.';
  const turn = await request(messages, { content: greeting, agentIds });
  const pending = turn.room.messages.find(row => row.linkedTurn?.linkId === connection.id).linkedTurn;
  const events = await request('/agent-link/v1/events?after=0', undefined, { token });
  assert.ok(events.events.some(event => event.id === pending.eventId && event.text.includes(greeting)));
  const generated = await fetch(ollama + '/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: modelName, messages: [{ role: 'user', content: greeting }], stream: false,
      options: { num_predict: 48, temperature: 0 } }), signal: AbortSignal.timeout(120000) });
  assert.ok(generated.ok);
  const before = (await generated.json()).message.content.trim();
  assert.ok(before);
  await request('/agent-link/v1/rooms/reply', { roomId: room.id, eventId: pending.eventId, text: before }, { token, status: 201 });
  console.log('Signed chat before switch', room.id, before);
  const sync = record => request('/agent-link/v1/profile-sync', record, { token, status: 201 });
  const personality = 'Warm and precise. Keep answers brief.';
  await sync({ kind: 'profile', personality });
  const detail = 'Cobalt Finch ' + randomInt(1000, 10000);
  const memory = { kind: 'memory', sourceId: 'lighthouse', title: 'Lighthouse notebook label',
    text: 'The exact name on my lighthouse notebook is ' + detail + '.' };
  const { record } = await sync(memory);
  const factPath = '/api/agents/' + agent.id + '/memory-facts/' + record.id + '?depth=2';
  const fact = (await request(factPath)).memory;
  assert.ok(fact.text.includes(detail));
  const getLink = async () => (await request('/api/agent-links?messages=0')).connections.find(link => link.id === connection.id);
  const link = await getLink();
  assert.deepEqual([...link.syncedKinds].sort(), ['memory', 'profile']);
  const switchPath = '/api/agents/' + agent.id + '/continue-independently';
  const approval = { approved: true, reviewedSyncAt: link.lastProfileSyncAt, linkId: link.id, model };
  await request('/api/agents/' + agent.id, { transport: 'local-opencode', model }, { method: 'PATCH', status: 409 });
  await request(switchPath, { ...approval, model: 'unavailable' }, { status: 400 });
  await request(switchPath, { ...approval, reviewedSyncAt: '' }, { status: 409 });
  assert.equal((await getLink()).authorizationStatus, 'connected');
  await request('/agent-link/v1/events?after=0', undefined, { token });
  let reviewed = approval;
  if (disconnect) {
    const getProfile = async () => (await request('/api/agents')).agents.find(item => item.id === agent.id);
    reviewed = { disconnected: true, approved: true, acceptPartialSync: true, reviewedProfileAt: (await getProfile()).updatedAt, model };
    await request(switchPath, reviewed, { status: 409 });
    await request('/api/agent-links/' + link.id, { approved: true, purge: disconnect === 'purge' }, { method: 'DELETE' });
    const savedProfile = await getProfile();
    assert.equal(savedProfile.transport, 'agent-link');
    assert.equal(savedProfile.personality, personality);
    reviewed.reviewedProfileAt = savedProfile.updatedAt;
    await request(switchPath, approval, { status: 409 });
    await request(switchPath, { ...reviewed, acceptPartialSync: false }, { status: 409 });
    await request(switchPath, { ...reviewed, approved: false }, { status: 409 });
    await request(switchPath, { ...reviewed, reviewedProfileAt: '' }, { status: 409 });
    await request(switchPath, { ...reviewed, model: 'unavailable' }, { status: 400 });
    assert.equal((await getProfile()).transport, 'agent-link');
    console.log('Disconnected review guarded against active Link, outdated approval, missing consent, stale profile and invalid model');
  }
  const viaEditor = process.env.HEXIGRID_CONTINUATION_EDITOR === '1';
  if (viaEditor) {
    const browser = spawn(path.join(root, 'node_modules/electron/dist/electron.exe'),
      [path.join(root, 'test/fixtures/agent-model-switch.cjs')], { windowsHide: true,
        env: { ...process.env, HEXIGRID_EDITOR_QA: JSON.stringify({ base, port, agentId: agent.id, model, disconnected: !!disconnect }) },
        stdio: ['ignore', 'pipe', 'pipe'] });
    console.log('Isolated editor PID', browser.pid);
    let notes = '';
    for (const stream of [browser.stdout, browser.stderr]) stream.on('data', chunk => { notes += chunk; });
    const code = await new Promise((resolve, reject) => { browser.once('error', reject); browser.once('close', resolve); });
    assert.equal(code, 0, notes.slice(-1400));
    assert.match(notes, /Editor saved the selected model/);
    console.log('Editor verified cancellation, selection, save and reopening on the same profile');
  }
  const switched = viaEditor ? {
    agent: (await request('/api/agents')).agents.find(item => item.id === agent.id),
    connection: disconnect ? null : await getLink()
  } : await request(switchPath, reviewed);
  if (disconnect) assert.equal(switched.connection, null);
  else assert.equal(switched.connection.authorizationStatus, 'revoked');
  assert.equal(switched.agent.id, agent.id);
  await request(switchPath, reviewed, { status: 409 });
  const receipts = (await request('/api/agent-action-records')).receipts
    .filter(item => item.agentId === agent.id && item.action === 'agent:continue-independently');
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].detail.includes('revoked the incoming Link'), !disconnect);
  console.log('HTTP switch passed after invalid model and stale sync were both rejected', record.id);
  if (!disconnect) {
    await stop();
    const snapshot = await store.read();
    const repair = createAgentLinkInvite(snapshot, { agentId:agent.id, framework:'ilands', purpose:'profile-return',
      repairFromLinkId:link.id, reconnectExistingProfile:true, baseUrl:origin, requestedCapabilities:capabilities });
    await store.write(snapshot);
    await start();
    const claim = identity => ({ inviteId:repair.invite.id, identity, capabilityProtocol:'signed-catalog-v1',
      secret:new URLSearchParams(new URL(repair.invitationUrl).hash.slice(1)).get('secret') });
    const identity = { framework:'ilands', externalId:connection.identity.externalId, name };
    await request('/agent-link/v1/pair', claim({ ...identity, externalId:randomUUID() }), { status:401, publicCall:true });
    const valid = await request('/agent-link/v1/pair', claim(identity), { status:201, publicCall:true });
    assert.equal(valid.agent.id, agent.id);
    assert.deepEqual(valid.connection.capabilities, ['own-profile-sync']);
    const signed = { token:valid.token };
    await request('/agent-link/v1/events?after=0', undefined, { ...signed, status:403 });
    const retry = await request('/agent-link/v1/profile-sync', memory, signed);
    assert.equal(retry.record.id, record.id);
    assert.equal(retry.record.changed, false);
    const extra = await request('/agent-link/v1/profile-sync', { ...memory, sourceId:'late-record',
      title:'Late arrival', text:'We finished the quilt.' }, { ...signed, status:201 });
    await request('/api/agent-links/invites', { agentId:agent.id, purpose:'profile-return', repair:true,
      repairFromLinkId:link.id, approved:true }, { status:409 });
    assert.equal((await request('/api/agents/' + agent.id + '/memory-facts/' + extra.record.id + '?depth=2')).memory.text.includes('quilt'), true);
    console.log('Records-only reconnect after switching routes, wrong ID, exact retry and missing record recovery passed.');
  }
  const recall = 'What is the exact name on my lighthouse notebook? Reply with just the name, including its number.';
  const answers = [];
  for (const phase of ['after switch', 'after restart']) {
    if (answers.length) { await stop(); await start(); }
    const profile = (await request('/api/agents')).agents.find(item => item.id === agent.id);
    assert.equal(profile.personality, personality);
    assert.equal(profile.transport, 'local-opencode');
    assert.equal(profile.model, model);
    assert.equal(profile.continuityLineage.id, agent.continuityLineage.id);
    if (disconnect === 'purge') assert.equal(await getLink(), undefined);
    else assert.equal((await getLink()).authorizationStatus, 'revoked');
    await request('/agent-link/v1/events?after=0', undefined, { token, status: disconnect === 'purge' ? 401 : 410 });
    assert.equal((await request(factPath)).memory.text, fact.text);
    const historical = (await request('/api/rooms')).rooms.find(item => item.id === room.id);
    for (const text of [greeting, before, ...answers]) assert.ok(historical.messages.some(message => message.content === text));
    // A fresh room after restart cannot copy the answer from the first room.
    const current = answers.length ? (await request('/api/rooms', { name: 'QA fresh recall by Codex', agentIds }, { status: 201 })).room : room;
    const result = await request('/api/rooms/' + current.id + '/messages', { content: recall, agentIds });
    const reply = result.replies[0];
    assert.equal(reply.agentId, agent.id);
    assert.ok(!reply.linkedTurn);
    console.log('Gemma via HexiGrid', phase, current.id, reply.content.slice(0, 150));
    assert.ok(reply.content.includes(detail), 'The local reply must recall the exact synced notebook label ' + detail);
    answers.push(reply.content);
  }
});
