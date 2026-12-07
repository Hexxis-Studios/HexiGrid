import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createAndroidLinkVault, openAndroidAgentLinkHost, STATE_LIMIT_BYTES } from '../android-link-vault.js';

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
