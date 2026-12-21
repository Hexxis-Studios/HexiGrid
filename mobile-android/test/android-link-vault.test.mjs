import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { createAndroidLinkVault, openAndroidAgentLinkHost, STATE_LIMIT_BYTES } from '../android-link-vault.js';
import { agentLinkDigest, phoneProfileBinding, retireRoomEvents } from '../android-link-core.js';
import { encryptRelayEnvelope, decryptRelayEnvelope } from '../../lib/agent-relay-crypto.mjs';
import { signatureFor } from '../../lib/companion-client.mjs';

async function runtimeSource() {
  const input = new URL('../android-agent-link-runtime.mjs', import.meta.url);
  return (await readFile(input, 'utf8'))
    .replace(/^import .* from '(\.\/[^']+)';$/gm, (line, specifier) => line.replace(specifier,
      new URL(specifier === './linked-room-chat-core.mjs' ? '../lib/linked-room-chat-core.mjs' : specifier, input).href));
}

function fixturePlugin() {
  let state = null;
  return {
    async load() { return { state: state ? structuredClone(state) : {} }; },
    async save(input) { state = structuredClone(input.state); },
    async clear() { state = null; }
  };
}

test('phone Link vault composes with the protocol host and restores state after reopening', async () => {
  const plugin = fixturePlugin();
  const vault = createAndroidLinkVault(plugin);
  const first = await openAndroidAgentLinkHost({ vault, randomUUID: () => '00000000-0000-4000-8000-000000000001' });
  const { invite } = await first.host.createInvite({
    baseUrl: 'https://relay.example.test',
    deviceId: 'device-00000000-0000-4000-8000-000000000001',
    requestedCapabilities: ['messages']
  });
  assert.equal(first.state.agentLinkInvites[0].id, invite.id);
  const reopened = await openAndroidAgentLinkHost({ vault });
  assert.equal(reopened.state.agentLinkInvites[0].id, invite.id);
  assert.equal(reopened.state.agentLinks.length, 0);
  await reopened.vault.clear();
  const cleared = await openAndroidAgentLinkHost({ vault });
  assert.deepEqual(cleared.state.agentLinkInvites, []);
  assert.deepEqual(cleared.state.agentLinks, []);
});

test('phone Link vault rejects malformed, oversized or unavailable persistence', async () => {
  assert.throws(() => createAndroidLinkVault({}), /unavailable/);
  const vault = createAndroidLinkVault(fixturePlugin());
  await assert.rejects(vault.save({ agentLinks: 'not-an-array' }), /must be an array/);
  await assert.rejects(vault.save({ large: 'x'.repeat(STATE_LIMIT_BYTES) }), /512 KiB/);
});


test('Android restores relay registrations on cold status and native reconnect, and retries a queued revocation', async () => {
  const source = await runtimeSource();
  const stored = {
    agentLinkInvites: [{ id: 'fresh-invite', expiresAt: new Date(Date.now() + 60000).toISOString() },
      { id: 'used-invite', usedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60000).toISOString() }],
    agentLinks: [{ id: 'live-link', inviteId: 'used-invite', status: 'connected', tokenHash: 'synthetic-hash' },
      { id: 'revoked-link', inviteId: 'old-invite', status: 'revoked', relayRevocationPending: true }],
  };
  const listeners = new Map();
  const calls = [], events = [];
  let connected = { status: 'connected', connected: true };
  let failRevocation = true;
  const vault = fixturePlugin();
  await vault.save({ state: stored });
  const plugin = {
    async status() { return connected; },
    async addListener(name, listener) { listeners.set(name, listener); },
    async registerInvite({ invite }) { calls.push(invite.id); },
    async registerConnection({ connection }) {
      calls.push(connection.id);
      if (connection.status === 'revoked' && failRevocation) throw Error('Temporary relay issue');
    },
  };
  globalThis.window = { Capacitor: { Plugins: { HexiAgentLinkRelay: plugin, HexiAgentLinkVault: vault } },
    dispatchEvent(event) { events.push(event.type); } };
  const drain = () => new Promise(resolve => setImmediate(resolve));
  try {
    const { default: runtime } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
    await runtime.status();
    await drain();
    assert.deepEqual(calls, ['fresh-invite', 'live-link', 'revoked-link']);
    assert.ok(events.includes('hexigrid:agent-link-error'));
    assert.equal((await vault.load()).state.agentLinks[1].relayRevocationPending, true);
    failRevocation = false;
    await Promise.all([runtime.status(), runtime.status()]);
    await drain();
    assert.deepEqual(calls.slice(3), ['fresh-invite', 'live-link', 'revoked-link']);
    assert.equal((await vault.load()).state.agentLinks[1].relayRevocationPending, false);
    const emit = (status, extra = {}) => listeners.get('relayEvent')({ kind: 'status', status, ...extra });
    emit('reconnecting');
    emit('connected');
    emit('connected');
    await drain();
    assert.deepEqual(calls.slice(6), ['fresh-invite', 'live-link']);
    connected = { status: 'connected', connected: true, mode: 'local' };
    emit('connected', { mode: 'local' });
    await runtime.status();
    await drain();
    assert.equal(calls.length, 8);
  } finally { delete globalThis.window; }
});

test('an idle signed phone poll lets another Link heartbeat finish and still delivers the queued event', async () => {
  const source = await runtimeSource();
  const vault = fixturePlugin();
  const peers = await Promise.all(['idle', 'active'].map(async id => {
    const token = crypto.randomUUID();
    const link = { id, agentId: id, inviteId: 'invite-' + id, identity: { name: id }, status: 'connected',
      capabilities: ['messages', 'status'], tokenHash: await agentLinkDigest(token), nonces: [], events: [], nextSequence: 1 };
    return { token, link };
  }));
  peers[0].link.lastHeartbeatAt = new Date(Date.now() - 180000).toISOString();
  await vault.save({ state: { agentLinks: peers.map(peer => peer.link) } });
  const listeners = new Map(), responses = new Map();
  const relay = {
    async addListener(name, listener) { listeners.set(name, listener); },
    async send({ message }) { responses.get(message.payload.requestId)(message.payload.envelope); }
  };
  const send = ({ token, link }, pathname, body) => {
    const method = 'POST', timestamp = new Date().toISOString(), nonce = crypto.randomUUID();
    const headers = { authorization: 'Bearer ' + token, 'x-hexigrid-timestamp': timestamp, 'x-hexigrid-nonce': nonce,
      'x-hexigrid-signature': signatureFor({ token, method, pathname, timestamp, nonce, body }) };
    const envelope = encryptRelayEnvelope(link.tokenHash, { method, pathname, headers, body });
    const response = new Promise(resolve => responses.set(nonce, resolve));
    listeners.get('relayEvent')({ kind: 'relay', message: { type: 'relay', peerId: link.id, inviteId: link.inviteId,
      payload: { phase: 'link', requestId: nonce, inviteId: link.inviteId, connectionId: link.id, envelope } } });
    return response.then(value => decryptRelayEnvelope(link.tokenHash, value));
  };
  globalThis.window = { Capacitor: { Plugins: { HexiAgentLinkRelay: relay, HexiAgentLinkVault: vault } }, dispatchEvent() {} };
  try {
    const { default: runtime } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64') + '#relay-poll');
    await runtime.connections();
    const pending = send(peers[0], '/agent-link/v1/events/poll', { after: 0, waitMs: 2000 });
    const heartbeat = await send(peers[1], '/agent-link/v1/heartbeat', {});
    assert.equal(heartbeat.status, 200);
    assert.deepEqual((await runtime.connections()).map(link => link.heartbeat.state), ['offline', 'online']);
    const { event } = await runtime.request('/api/agent-links/idle/messages', 'POST',
      { body: JSON.stringify({ approved: true, text: 'Wake the waiting Link' }) }, { settings: {} });
    const polled = await pending;
    assert.equal(polled.body.timedOut, false);
    assert.equal(polled.body.events[0].id, event.id);
    assert.deepEqual((await vault.load()).state.agentLinks.map(link => link.nonces.length), [1, 1]);
  } finally { delete globalThis.window; }
});

test('a Gmail sender change cannot cross a phone lock and reopen with the same restore revision', async () => {
  const source = await runtimeSource();
  const vault = fixturePlugin();
  const sender = { uid: 'fixture', email: 'fixture@example.org' };
  await vault.save({ state: { mailSender: sender } });
  const opened = Promise.withResolvers(), resume = Promise.withResolvers();
  const load = vault.load;
  vault.load = async () => { opened.resolve(); await resume.promise; return load(); };
  let unlocked = true;
  globalThis.window = {
    Capacitor: { Plugins: { HexiAgentLinkRelay: { async addListener() {} }, HexiAgentLinkVault: vault } },
    HexiGridAndroidProviderHttp: {},
    HexiGridBrowserVault: {
      read() { assert.ok(unlocked); return { settings: {}, agents: [] }; },
      lock() { unlocked = false; },
      status() { return { pinProtected: false }; },
      unlock() { unlocked = true; }
    }
  };
  try {
    await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64') + '#mail-session');
    runInNewContext(await readFile(new URL('../../public/standalone-runtime.js', import.meta.url), 'utf8'),
      { window, URL, location: { origin: 'https://example.test' } });
    const post = (path, body) => window.HexiGridStandalone.request(path, { method: 'POST', body: JSON.stringify(body) });
    const disconnect = () => post('/api/chat-email', { action: 'disconnect' });
    const old = disconnect();
    await opened.promise;
    await post('/api/auth/lock');
    await post('/api/auth/login', { password: 'public-disposable-QA-fixture-only' });
    resume.resolve();
    await assert.rejects(old, { status: 409 });
    assert.deepEqual((await load()).state.mailSender, sender);
    await disconnect();
    assert.equal((await load()).state.mailSender, null);
  } finally { delete globalThis.window; }
});

test('a sender write runs its permission check inside the phone Link transaction', async () => {
  const plugin = fixturePlugin();
  const { host } = await openAndroidAgentLinkHost({ vault: createAndroidLinkVault(plugin) });
  const sender = { uid: 'fixture', email: 'fixture@example.org' };
  const first = host.setMailSender(sender);
  let current = true;
  const second = host.setMailSender(null, () => { if (!current) throw Error('Workspace changed'); });
  current = false;
  await first;
  await assert.rejects(second, /Workspace changed/);
  assert.deepEqual(host.state.mailSender, sender);
  assert.deepEqual((await plugin.load()).state.mailSender, sender);
});

test('Android sends the one-time replacement reply even if relay revocation needs retry and keeps repair scoped', async () => {
  const source = await runtimeSource();
  const vault = fixturePlugin();
  const agent = { id: 'phone-profile' };
  const original = { id: 'old-link', inviteId: 'old-invite', agentId: agent.id, status: 'connected',
    capabilities: ['messages'], identity: { name: 'Original', framework: 'ilands', externalId: '123456789012345678' } };
  const revoked = { id: 'revoked-link', inviteId: 'revoked-invite', agentId: 'muse-profile', status: 'revoked',
    capabilities: ['status'], identity: { name: 'Saved', framework: 'Muse' } };
  await vault.save({ state: { agentLinks: [original, revoked] } });
  const listeners = new Map(), registrations = [];
  const relay = { connected: true, status: 'connected', relayUrl: 'https://relay.example.test', deviceId: `device-${crypto.randomUUID()}` };
  let rejectInvite = true, rejectRevoke = true, receive;
  const plugin = {
    async status() { return relay; },
    async addListener(name, listener) { listeners.set(name, listener); },
    async registerInvite() { if (rejectInvite) throw new Error('Relay unavailable'); },
    async registerConnection({ connection }) {
      registrations.push([connection.id, connection.status]);
      if (connection.status === 'revoked' && rejectRevoke) throw new Error('Offline');
    },
    async send({ message }) { receive(message); }
  };
  globalThis.window = { Capacitor: { Plugins: { HexiAgentLinkRelay: plugin, HexiAgentLinkVault: vault } }, dispatchEvent() {} };
  try {
    const { default: runtime } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64') + '#replacement');
    const workspace = { agents: [agent, { id: revoked.agentId }], settings: {} };
    const invite = options => runtime.request('/api/agent-links/invites', 'POST',
      { body: JSON.stringify({ agentId: agent.id, approved: true, ...options }) }, workspace);
    await assert.rejects(invite({ replaceFromLinkId: original.id }), /Relay unavailable/);
    assert.equal((await vault.load()).state.agentLinkInvites.length, 0);
    rejectInvite = false;
    for (const options of [{ purpose: 'profile-return' }, { capabilities: ['own-profile-sync'] }]) {
      await assert.rejects(invite({ agentId: revoked.agentId, repair: true, repairFromLinkId: revoked.id, ...options }),
        /personal workspace/);
    }
    assert.equal((await vault.load()).state.agentLinkInvites.length, 0);
    const repair = await invite({ agentId: revoked.agentId, repair: true, repairFromLinkId: revoked.id });
    assert.match(repair.agentPrompt, /Profile sync was not granted/);
    assert.deepEqual(repair.invite.requestedCapabilities, ['status']);
    assert.ok(repair.agentPrompt.includes('Muse'));
    assert.ok(repair.agentPrompt.includes('storage-check --framework muse') && repair.agentPrompt.includes('pair --invite-stdin --framework muse'));
    assert.ok(repair.agentPrompt.includes('signed heartbeat') && !repair.agentPrompt.includes('room-reply'));
    assert.equal(repair.revokeOnPair, undefined);
    const replacement = await invite({ replaceFromLinkId: original.id });
    assert.equal(replacement.revokeOnPair, true);
    assert.deepEqual(replacement.invite.requestedCapabilities, ['messages']);
    assert.ok(replacement.agentPrompt.includes('iLands'));
    assert.ok(replacement.agentPrompt.startsWith(replacement.invitationUrl + '\n'));
    assert.ok(replacement.agentPrompt.includes('storage-check --framework ilands --ephemeral'));
    assert.ok(replacement.agentPrompt.includes('pair --invite-stdin --framework ilands --ephemeral') && replacement.agentPrompt.includes('--external-id'));
    assert.ok(/own inbox.*Gmail sender.*wake list.*IDs only.*room-reply.*signed Link/.test(replacement.agentPrompt));
    assert.ok(!replacement.agentPrompt.includes('signed heartbeat'));
    assert.equal((await runtime.connections())[0].status, 'connected');
    const inviteId = replacement.invite.id;
    const { secretHash } = (await vault.load()).state.agentLinkInvites.find(item => item.id === inviteId);
    const secret = new URLSearchParams(new URL(replacement.invitationUrl).hash.slice(1)).get('secret');
    const pair = async (identity = original.identity) => {
      const envelope = encryptRelayEnvelope(secretHash, { method: 'POST', pathname: '/agent-link/v1/pair',
        body: { inviteId, secret, identity, capabilities: ['messages', 'status'] } });
      const response = new Promise(resolve => { receive = resolve; });
      listeners.get('relayEvent')({ kind: 'relay', message: { type: 'relay', peerId: 'peer', inviteId,
        payload: { phase: 'pair', requestId: 'pair', inviteId, envelope } } });
      return decryptRelayEnvelope(secretHash, (await response).payload.envelope);
    };
    for (const change of [{ externalId: '123456789012345679' }, { externalId: '' }, { framework: 'Muse' }]) {
      const rejected = await pair({ ...original.identity, ...change });
      assert.equal(rejected.body.code, 'ilands_identity_mismatch');
      assert.equal((await runtime.connections())[0].status, 'connected');
      assert.deepEqual(registrations, []);
    }
    const paired = await pair();
    assert.equal(paired.status, 201);
    assert.deepEqual(paired.body.connection.capabilities, ['messages']);
    assert.deepEqual(registrations, [[original.id, 'revoked'], [paired.body.connection.id, 'connected']]);
    assert.equal((await vault.load()).state.agentLinks[0].relayRevocationPending, true);
    assert.equal((await pair()).status, 401);
    assert.equal(registrations.length, 2);
    await runtime.status();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(registrations.slice(2), [[original.id, 'revoked'], [paired.body.connection.id, 'connected']]);
    rejectRevoke = false;
    await runtime.status();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal((await vault.load()).state.agentLinks[0].relayRevocationPending, false);
  } finally { delete globalThis.window; }
});

test('a phone-local replacement wakes an open poll and denies the previous peer without a relay service', async () => {
  const source = await runtimeSource();
  const vault = fixturePlugin();
  const deviceId = `device-${crypto.randomUUID()}`;
  const old = { id: 'previous', inviteId: 'previous-invite', agentId: 'profile', status: 'connected',
    tokenHash: crypto.randomUUID(), capabilities: ['messages', 'status'], identity: { framework: 'Muse' } };
  await vault.save({ state: { agentLinks: [old] } });
  const listeners = new Map(), pending = new Map();
  const plugin = {
    async status() { return { connected: true, mode: 'local', relayUrl: 'https://qa.example.ts.net', deviceId }; },
    async addListener(name, listener) { listeners.set(name, listener); },
    async registerInvite() {},
    async localResponse({ id, response }) { pending.get(id)(response); pending.delete(id); }
  };
  globalThis.window = { Capacitor: { Plugins: { HexiAgentLinkRelay: plugin, HexiAgentLinkVault: vault } }, dispatchEvent() {} };
  try {
    const { default: runtime } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64') + '#local-replacement');
    const replacement = await runtime.request('/api/agent-links/invites', 'POST',
      { body: JSON.stringify({ agentId: old.agentId, replaceFromLinkId: old.id, approved: true }) },
      { agents: [{ id: old.agentId }], settings: {} });
    const request = (route, body, token) => new Promise(resolve => {
      const id = crypto.randomUUID();
      pending.set(id, resolve);
      listeners.get('localRequest')({ id, deviceId, method: body ? 'POST' : 'GET', path: '/relay/v1/companion/' + route,
        authorization: 'Bearer ' + token, body: JSON.stringify(body) });
    });
    const resume = () => request('open', { deviceId, inviteId: old.inviteId, connectionId: old.id, linkTokenHash: old.tokenHash });
    const invalid = await new Promise(resolve => {
      const id = crypto.randomUUID();
      pending.set(id, resolve);
      listeners.get('localRequest')({ id, deviceId, method:'POST', path:'/relay/v1/companion/open', body:'[' });
    });
    assert.equal(invalid.status, 400);
    const previous = await resume();
    assert.equal(previous.status, 201);
    const waiting = request('poll?peer=' + previous.body.peerId, null, previous.body.token);
    const inviteId = replacement.invite.id;
    const { body: peer } = await request('open', { deviceId, inviteId });
    const { secretHash } = (await vault.load()).state.agentLinkInvites[0];
    const secret = new URLSearchParams(new URL(replacement.invitationUrl).hash.slice(1)).get('secret');
    const envelope = encryptRelayEnvelope(secretHash, { method: 'POST', pathname: '/agent-link/v1/pair',
      body: { inviteId, secret, capabilities: ['messages'] } });
    const sent = await request('send', { peerId: peer.peerId,
      message: { type: 'relay', payload: { phase: 'pair', requestId: 'pair', inviteId, envelope } } }, peer.token);
    assert.equal(sent.status, 202);
    assert.equal((await waiting).status, 401);
    assert.equal((await resume()).status, 403);
    const response = await request('poll?peer=' + peer.peerId, null, peer.token);
    const paired = decryptRelayEnvelope(secretHash, response.body.messages[0].payload.envelope);
    assert.equal(paired.status, 201);
    assert.deepEqual(paired.body.connection.capabilities, ['messages']);
  } finally { delete globalThis.window; }
});

test('the Android continuation guard follows the native Link through a saved revocation', async () => {
  const source = await runtimeSource();
  const vault = fixturePlugin();
  const agentId = 'agent-linked';
  await vault.save({ state: { agentLinks: [{ id: 'native-link', agentId, status: 'connected', capabilities: ['messages'],
    identity: { name: 'QA native agent', framework: 'ilands' } },
    { id: 'return', agentId, status: 'connected', purpose: 'profile-return' }] } });
  globalThis.window = { Capacitor: { Plugins: { HexiAgentLinkRelay: { addListener: async () => {}, status: async () => ({ mode: 'local' }) },
    HexiAgentLinkVault: vault } } };
  try {
    const { default: runtime } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64') + '#guard');
    const guard = await runtime.detachedProfileGuard(agentId);
    assert.throws(guard, { status: 409 });
    assert.doesNotThrow(await runtime.detachedProfileGuard('another-agent'));
    await runtime.request('/api/agent-links/native-link', 'DELETE', { body: '{"approved":true}' }, { settings: {} });
    assert.doesNotThrow(guard);
    assert.deepEqual((await vault.load()).state.agentLinks.map(item => item.status), ['revoked', 'connected']);
  } finally { delete globalThis.window; }
});

test('Android Link queues one reply to a saved mixed-room message and rejects a stale parent', async () => {
  const source = await runtimeSource();
  const agent = { id: 'agent-signed', name: 'Signed agent', transport: 'agent-link' };
  const room = { id: 'mixed-fixture', name: 'Mixed room', agentIds: [agent.id, 'agent-local'], messages: [
    { id: 'current-prompt', role: 'user', author: 'You', content: 'A synthetic prompt' },
  ] };
  const state = { agents: [agent, { id: 'agent-local' }], rooms: [room], settings: {} };
  const vault = fixturePlugin();
  await vault.save({ state: { agentLinkInvites: [], agentLinks: [
    { id: 'signed-fixture', agentId: agent.id, status: 'connected', capabilities: ['messages'], events: [], nextSequence: 1 },
  ] } });
  globalThis.window = { Capacitor: { Plugins: { HexiAgentLinkRelay: { addListener: async () => {}, status: async () => ({ mode: 'local' }) },
    HexiAgentLinkVault: vault } } };
  try {
    const { default: runtime } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64') + '#saved-mixed-room');
    const body = { agentIds: [agent.id], requestId: 'request-fixture', parentMessageId: 'current-prompt', includeUserMessage: false };
    const submit = overrides => runtime.request('/api/rooms/mixed-fixture/turns', 'POST', { body: JSON.stringify({ ...body, ...overrides }) }, state);
    await assert.rejects(submit({ parentMessageId: 'old-prompt' }), { status: 409 });
    const attachments = [{ name: 'note.txt', mimeType: 'text/plain', data: 'aGk=' }];
    await assert.rejects(submit({ attachments, includeUserMessage: true, content: 'Shared a file' }), /original message/);
    room.messages[0].attachments = attachments;
    await assert.rejects(submit({}), /recipient changed/);
    delete room.messages[0].attachments;
    assert.equal((await vault.load()).state.agentLinks[0].events.length, 0);
    const accepted = await submit();
    const replay = await submit();
    assert.equal(replay.replies[0].id, accepted.replies[0].id);
    assert.equal(room.messages.filter(message => message.role === 'user').length, 1);
    const [link] = (await vault.load()).state.agentLinks;
    assert.equal(link.events.length, 1);
    assert.equal(link.events[0].metadata.ownerMessageId, 'current-prompt');
    assert.equal(link.events[0].metadata.roomParticipation, 'group');
  } finally { delete globalThis.window; }
});

test('the phone Link queue drops only finished room delivery copies, keeping cursors and pending messages', () => {
  const link = { events: [
    { id: 'done', type: 'room-message', sequence: 51, text: 'x'.repeat(48000), metadata: { roomId: 'room' } },
    { id: 'queued', type: 'room-message', sequence: 52, text: 'unanswered', acknowledgedAt: new Date().toISOString() },
    { id: 'direct', type: 'message', sequence: 53, text: 'from inbox' }
  ] };
  retireRoomEvents(link, new Set(['done', 'direct']));
  assert.deepEqual(link.events[0], { id: 'done', type: 'room-message-inactive', sequence: 51, text: '', metadata: {} });
  assert.equal(link.events[1].text, 'unanswered');
  assert.equal(link.events[2].text, 'from inbox');
});

test('only the original phone workspace sees or controls a saved profile Link, even if the other workspace has the same agent ID', async () => {
  const source = await runtimeSource();
  const agentId = 'original', state = { agents: [{ id: agentId, continuityLineage: { id:'one', activityState:'active', activeAgentId:agentId } }], settings: {} };
  const vault = fixturePlugin();
  const profileBinding = phoneProfileBinding(state, agentId, 'local');
  const common = { agentId, status: 'connected', capabilities: ['messages'], messages: [{text:'private'}] };
  await vault.save({ state:{ agentLinks:[{...common, id:'profile', profileBinding}, {...common, id:'chat', workspaceScope:'local'}] } });
  let scope = 'another';
  globalThis.window = {
    HexiGridBrowserVault: { phoneProfileScope: () => scope, readView: () => state },
    Capacitor: { Plugins: { HexiAgentLinkRelay: { addListener: async () => {} }, HexiAgentLinkVault: vault } }
  };
  try {
    const { default: runtime } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64') + '#scoped');
    const request = (path, method, body = {}) => runtime.request('/api/agent-links' + path, method, { body: JSON.stringify({ approved:true, ...body }) }, state);
    assert.deepEqual(await runtime.connectionSummaries(state), []);
    assert.deepEqual(await runtime.connections(), []);
    assert.deepEqual((await request('', 'GET')).connections, []);
    await assert.rejects(request('/chat/messages', 'POST', {text:'invalid'}), {status:403});
    await assert.rejects(request('/profile/permissions', 'PATCH', {agentId, capabilities:[], expectedCapabilities:['messages']}), {status:403});
    await assert.rejects(request('/profile', 'DELETE'), /not found/);
    scope = 'local';
    globalThis.window.HexiGridStandalone = { isTemporarySession: () => true };
    for (const action of [runtime.status, runtime.start, runtime.stop]) {
      await assert.rejects(action(), /Personal session/);
    }
    delete globalThis.window.HexiGridStandalone;
    const summaries = await runtime.connectionSummaries(state);
    assert.deepEqual(summaries.map(link => link.id), ['profile','chat']);
    assert.ok(summaries.every(link => !('messages' in link) && !('profileBinding' in link)));
    assert.deepEqual((await runtime.connections()).map(link => link.id), ['profile','chat']);
    assert.equal((await request('', 'GET')).connections[0].messages[0].text, 'private');
    scope = null;
    assert.deepEqual(await runtime.connectionSummaries(state), []);
    assert.deepEqual(await runtime.connections(), []);
  } finally { delete globalThis.window; }
});
