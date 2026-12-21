import { test } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { AndroidAgentLinkHost, agentLinkDigest, stableAgentLinkJson } from '../android-link-core.js';

const encoder = new TextEncoder();
const context = 'hexigrid-agent-relay-v1';

function toBase64url(bytes) {
  return Buffer.from(bytes).toString('base64url');
}

async function keyFor(secretHash) {
  const digest = await webcrypto.subtle.digest('SHA-256', encoder.encode(`${context}\n${secretHash}`));
  return webcrypto.subtle.importKey('raw', digest, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

async function encrypt(secretHash, value) {
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await webcrypto.subtle.encrypt({ name: 'AES-GCM', iv, tagLength: 128 }, await keyFor(secretHash), encoder.encode(JSON.stringify(value))));
  return { v: 1, iv: toBase64url(iv), data: toBase64url(sealed.slice(0, -16)), tag: toBase64url(sealed.slice(-16)) };
}

async function decrypt(secretHash, envelope) {
  const iv = Buffer.from(envelope.iv, 'base64url');
  const data = Buffer.from(envelope.data, 'base64url');
  const tag = Buffer.from(envelope.tag, 'base64url');
  const sealed = Buffer.concat([data, tag]);
  const plaintext = await webcrypto.subtle.decrypt({ name: 'AES-GCM', iv, tagLength: 128 }, await keyFor(secretHash), sealed);
  return JSON.parse(new TextDecoder().decode(plaintext));
}

async function signature(token, method, pathname, timestamp, nonce, body) {
  const bodyHash = await agentLinkDigest(stableAgentLinkJson(body));
  const key = await webcrypto.subtle.importKey('raw', encoder.encode(token), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toBase64url(await webcrypto.subtle.sign('HMAC', key, encoder.encode(`${method}\n${pathname}\n${timestamp}\n${nonce}\n${bodyHash}`)));
}

test('phone owner accepts one encrypted pair, signed heartbeat and revokes that exact Link', async t => {
  const originalWindow = globalThis.window;
  t.after(() => { if (originalWindow === undefined) delete globalThis.window; else globalThis.window = originalWindow; });
  const { default: { version } } = await import('../../package.json', {with:{type:'json'}});
  globalThis.window = { HexiGridAppVersion: version };
  const state = { agentLinkInvites: [], agentLinks: [] };
  let saves = 0;
  const host = new AndroidAgentLinkHost({
    state,
    saveState: async () => { saves += 1; },
    now: () => Date.parse('2026-11-13T12:00:00.000Z'),
    randomUUID: (() => { let value = 0; return () => `00000000-0000-4000-8000-${String(++value).padStart(12, '0')}`; })()
  });
  const { invite, invitationUrl } = await host.createInvite({
    baseUrl: 'https://relay.example.test',
    deviceId: 'device-00000000-0000-4000-8000-000000000001',
    agentId: 'qa-agent',
    ttlMs: 60_000,
    requestedCapabilities: ['messages', 'status']
  });
  const invitation = new URL(invitationUrl);
  const secret = new URLSearchParams(invitation.hash.slice(1)).get('secret');
  const peerId = 'qa-peer-1';
  const pairRequest = {
    method: 'POST', pathname: '/agent-link/v1/pair', headers: { 'content-type': 'application/json' },
    body: { inviteId: invite.id, secret, clientDeviceId: 'qa-device', identity: { name: 'QA agent', framework: 'test' }, capabilities: ['messages', 'status'] }
  };
  const pairEnvelope = await encrypt(state.agentLinkInvites[0].secretHash, pairRequest);
  const [paired, duplicatePair] = await Promise.all([host.processRelayMessage({ peerId, channel: 'companion', payload: {
    requestId: 'pair-1', phase: 'pair', inviteId: invite.id, envelope: pairEnvelope
  } }), host.processRelayMessage({ peerId: 'second-peer', channel: 'companion', payload: {
    requestId: 'pair-2', phase: 'pair', inviteId: invite.id, envelope: pairEnvelope
  } })]);
  assert.equal(paired.kind, 'reply');
  const pairResponse = await decrypt(state.agentLinkInvites[0].secretHash, paired.message.payload.envelope);
  assert.equal(pairResponse.status, 201);
  assert.equal(pairResponse.body.orientation.appVersion, version);
  assert.equal(pairResponse.body.orientation.connection.health.state, 'offline');
  assert.deepEqual(pairResponse.body.orientation.available.map(item => item.capability), ['messages', 'status']);
  assert.match(pairResponse.body.orientation.profileSyncHelp, /Profile sync is off/);
  assert.equal((await decrypt(state.agentLinkInvites[0].secretHash, duplicatePair.message.payload.envelope)).status, 401);
  assert.equal(state.agentLinks.length, 1, 'a simultaneous invitation reuse cannot create another Link');
  assert.deepEqual(pairResponse.body.connection.capabilities, ['messages', 'status']);
  assert.equal(typeof pairResponse.body.token, 'string');
  assert.equal('secretHash' in pairResponse.body.connection, false);
  assert.equal(state.agentLinkInvites[0].usedAt, '2026-11-13T12:00:00.000Z');

  const connection = state.agentLinks[0];
  const body = { transport: 'outbound-https', clientDeviceId: 'qa-device', afterAudioSequence: 0, afterSpeakerSequence: 0 };
  const timestamp = '2026-11-13T12:00:00.000Z';
  const heartbeatRequest = {
    method: 'POST', pathname: '/agent-link/v1/heartbeat', body,
    headers: {
      authorization: `Bearer ${pairResponse.body.token}`,
      'x-hexigrid-timestamp': timestamp,
      'x-hexigrid-nonce': 'qa-heartbeat-1',
      'x-hexigrid-signature': await signature(pairResponse.body.token, 'POST', '/agent-link/v1/heartbeat', timestamp, 'qa-heartbeat-1', body)
    }
  };
  const heartbeatEnvelope = await encrypt(connection.tokenHash, heartbeatRequest);
  const [heartbeat, replayedByAnotherPeer] = await Promise.all([host.processRelayMessage({ peerId, channel: 'companion', payload: {
    requestId: 'heartbeat-1', phase: 'link', inviteId: invite.id, connectionId: connection.id,
    envelope: heartbeatEnvelope
  } }), host.processRelayMessage({ peerId: 'untrusted-replay-peer', channel: 'companion', payload: {
    requestId: 'heartbeat-replay-1', phase: 'link', inviteId: invite.id, connectionId: connection.id,
    envelope: heartbeatEnvelope
  } })]);
  const heartbeatResponse = await decrypt(connection.tokenHash, heartbeat.message.payload.envelope);
  assert.equal(heartbeatResponse.status, 200);
  assert.equal(heartbeatResponse.body.connection.heartbeat.state, 'online');
  assert.equal(heartbeatResponse.body.connection.heartbeat.lastAt, timestamp);
  assert.equal(heartbeatResponse.body.ok, true);
  assert.equal(connection.transport, 'https');
  const queued = await host.queueMessage(connection.id, 'Hello from the owner');
  const pollBody = { after: 0, waitMs: 0 };
  const pollRequest = { method: 'POST', pathname: '/agent-link/v1/events/poll', body: pollBody, headers: {
    authorization: `Bearer ${pairResponse.body.token}`, 'x-hexigrid-timestamp': timestamp, 'x-hexigrid-nonce': 'qa-poll-1',
    'x-hexigrid-signature': await signature(pairResponse.body.token, 'POST', '/agent-link/v1/events/poll', timestamp, 'qa-poll-1', pollBody)
  } };
  const polled = await host.processRelayMessage({ peerId, channel: 'companion', payload: { requestId: 'poll-1', phase: 'link', inviteId: invite.id, connectionId: connection.id, envelope: await encrypt(connection.tokenHash, pollRequest) } });
  const page = await decrypt(connection.tokenHash, polled.message.payload.envelope);
  assert.equal(page.status, 200);
  assert.equal(page.body.events[0].id, queued.id);
  assert.equal(page.body.events[0].text, 'Hello from the owner');
  const waitBody = { after: queued.sequence, waitMs: 1000 };
  const waitRequest = { ...pollRequest, body: waitBody, headers: { ...pollRequest.headers, 'x-hexigrid-nonce': 'qa-poll-2', 'x-hexigrid-signature': await signature(pairResponse.body.token, 'POST', '/agent-link/v1/events/poll', timestamp, 'qa-poll-2', waitBody) } };
  const waiting = host.processRelayMessage({ peerId, channel: 'companion', payload: { requestId: 'poll-2', phase: 'link', inviteId: invite.id, connectionId: connection.id, envelope: await encrypt(connection.tokenHash, waitRequest) } });
  await new Promise(resolve => setTimeout(resolve, 20));
  const next = await host.queueMessage(connection.id, 'Second message');
  const awakened = await decrypt(connection.tokenHash, (await waiting).message.payload.envelope);
  assert.equal(awakened.body.events[0].id, next.id);
  assert.equal(awakened.body.timedOut, false);
  const timeoutBody = { after: next.sequence, waitMs: 25 };
  const timeoutRequest = { ...pollRequest, body: timeoutBody, headers: { ...pollRequest.headers, 'x-hexigrid-nonce': 'qa-poll-3', 'x-hexigrid-signature': await signature(pairResponse.body.token, 'POST', '/agent-link/v1/events/poll', timestamp, 'qa-poll-3', timeoutBody) } };
  const timeoutResponse = await host.processRelayMessage({ peerId, channel: 'companion', payload: { requestId: 'poll-3', phase: 'link', inviteId: invite.id, connectionId: connection.id, envelope: await encrypt(connection.tokenHash, timeoutRequest) } });
  assert.equal((await decrypt(connection.tokenHash, timeoutResponse.message.payload.envelope)).body.timedOut, true);
  const replyBody = { clientMessageId: 'qa-reply-123', text: 'Hello from the agent' };
  const sendReply = async (body, nonce, pathname = '/agent-link/v1/messages') => {
    const request = { method: 'POST', pathname, body, headers: { authorization: `Bearer ${pairResponse.body.token}`, 'x-hexigrid-timestamp': timestamp, 'x-hexigrid-nonce': nonce, 'x-hexigrid-signature': await signature(pairResponse.body.token, 'POST', pathname, timestamp, nonce, body) } };
    const result = await host.processRelayMessage({ peerId, channel: 'companion', payload: { requestId: nonce, phase: 'link', inviteId: invite.id, connectionId: connection.id, envelope: await encrypt(connection.tokenHash, request) } });
    return decrypt(connection.tokenHash, result.message.payload.envelope);
  };
  const unsupported = await sendReply({ kind: 'memory' }, 'qa-profile-sync', '/agent-link/v1/profile-sync');
  assert.equal(unsupported.status, 403);
  assert.equal(unsupported.body.error, pairResponse.body.orientation.profileSyncHelp);
  assert.equal(connection.messages.length, 0);
  assert.equal((await sendReply(replyBody, 'qa-send-1')).status, 201);
  assert.equal((await sendReply(replyBody, 'qa-send-2')).body.duplicate, true);
  assert.equal((await sendReply({ ...replyBody, text: 'Different' }, 'qa-send-3')).status, 409);
  assert.equal(connection.messages.length, 1);
  assert.equal(connection.messages[0].text, replyBody.text);
  const replayResponse = await decrypt(connection.tokenHash, replayedByAnotherPeer.message.payload.envelope);
  assert.equal(replayResponse.status, 401, 'the signed heartbeat nonce is single use');
  assert.equal(host.peersByConnection.get(connection.id).has('untrusted-replay-peer'), false, 'unauthenticated peers cannot subscribe to later revoke notices');

  const waitAfter = connection.events.at(-1)?.sequence || 0;
  const pendingBody = { after: waitAfter, waitMs: 5000 };
  const pendingNonce = 'qa-before-permission-revocation';
  const pendingRequest = { ...pollRequest, body: pendingBody, headers: { ...pollRequest.headers,
    'x-hexigrid-nonce': pendingNonce,
    'x-hexigrid-signature': await signature(pairResponse.body.token, 'POST', '/agent-link/v1/events/poll', timestamp, pendingNonce, pendingBody) } };
  const inFlight = host.processRelayMessage({ peerId, channel: 'companion', payload: { requestId: pendingNonce, phase: 'link', inviteId: invite.id, connectionId: connection.id, envelope: await encrypt(connection.tokenHash, pendingRequest) } });
  while (!host.eventWaiters.get(connection.id)?.size) await new Promise(resolve => setImmediate(resolve));
  const permissions = await host.setPermissions(connection.id, { agentId: 'qa-agent', capabilities: ['status'], expectedCapabilities: ['messages', 'status'] });
  assert.deepEqual(permissions.capabilities, ['status']);
  assert.equal((await decrypt(connection.tokenHash, (await inFlight).message.payload.envelope)).status, 403);
  assert.equal((await sendReply({ clientMessageId: 'qa-denied-write', text: 'Do not save this' }, 'qa-send-denied')).status, 403);
  await assert.rejects(host.queueMessage(connection.id, 'Do not queue this'), { status: 403 });
  await assert.rejects(host.setPermissions(connection.id, { agentId: 'qa-agent', capabilities: ['messages'], expectedCapabilities: ['messages', 'status'] }), { status: 409 });

  const reopened = new AndroidAgentLinkHost({ state, saveState: async () => { saves += 1; }, now: () => Date.parse(timestamp) });
  const resumedRequest = { ...heartbeatRequest, headers: { ...heartbeatRequest.headers,
    'x-hexigrid-nonce': 'qa-heartbeat-2',
    'x-hexigrid-signature': await signature(pairResponse.body.token, 'POST', '/agent-link/v1/heartbeat', timestamp, 'qa-heartbeat-2', body) } };
  const resumed = await reopened.processRelayMessage({ peerId, channel: 'companion', payload: {
    requestId: 'resumed', phase: 'link', inviteId: invite.id, connectionId: connection.id,
    envelope: await encrypt(connection.tokenHash, resumedRequest)
  } });
  assert.equal((await decrypt(connection.tokenHash, resumed.message.payload.envelope)).status, 200);
  assert.deepEqual((await decrypt(connection.tokenHash, resumed.message.payload.envelope)).body.connection.capabilities, ['status']);
  const revoked = await reopened.revoke(connection.id);
  assert.equal(revoked.connection.status, 'revoked');
  assert.deepEqual(revoked.notifications, [{ peerId, message: { type: 'revoked', connectionId: connection.id } }]);
  assert.equal(saves, 15); // Includes the nonce of the signed unsupported profile request.
});

test('phone permission edits are scoped to the exact agent and roll back a failed protected save', async () => {
  const link = { id: 'link-one', agentId: 'agent-one', status: 'connected', capabilities: ['messages', 'status'] };
  const host = new AndroidAgentLinkHost({ state: { agentLinks: [link] }, saveState: async () => { throw Error('storage unavailable'); } });
  const change = { agentId: 'agent-one', capabilities: ['status'], expectedCapabilities: ['messages', 'status'] };
  await assert.rejects(host.setPermissions(link.id, { ...change, agentId: 'agent-two' }), { status: 404 });
  await assert.rejects(host.setPermissions(link.id, { ...change, capabilities: ['desktop-view'] }), { status: 400 });
  await assert.rejects(host.setPermissions(link.id, change), /storage unavailable/);
  assert.deepEqual(link.capabilities, ['messages', 'status']);
  assert.equal(link.permissionReceipt, undefined);
});

test('phone replacement swaps only the selected credential after saving and respects current grants', async () => {
  const original = { id: 'old', agentId: 'saved', clientDeviceId: 'same-device', status: 'connected',
    capabilities: ['messages', 'status'], events: [], messages: [{ text: 'prior conversation' }] };
  const other = { id: 'other', agentId: 'another', clientDeviceId: 'other-device', status: 'connected', capabilities: ['messages'] };
  const state = { agentLinks: [original, other] };
  const options = { baseUrl: 'https://relay.example.test', deviceId: `device-${crypto.randomUUID()}`, agentId: original.agentId };
  const replaced = [];
  let failWrite = true;
  const host = new AndroidAgentLinkHost({ state, onReplaced: link => replaced.push(link.id), saveState: async next => {
    if (next.agentLinks.length !== 3) return;
    assert.equal(original.status, 'connected');
    assert.deepEqual(next.agentLinks.map(link => link.status), ['revoked', 'connected', 'connected']);
    if (failWrite) throw new Error('write failed');
  } });
  await assert.rejects(host.createInvite(options), { code: 'profile_already_paired' });
  await assert.rejects(host.createInvite({ ...options, replaceFromLinkId: other.id }), { code: 'connection_changed' });
  await assert.rejects(host.createInvite({ ...options, repairFromLinkId: original.id }), { code: 'connection_changed' });
  const create = () => host.createInvite({ ...options, replaceFromLinkId: original.id });
  const first = await create(), second = await create();
  const pair = async ({ invite, invitationUrl }, clientDeviceId, authority = host) => {
    const secret = new URLSearchParams(new URL(invitationUrl).hash.slice(1)).get('secret');
    const key = await agentLinkDigest(secret);
    const envelope = await encrypt(key, { method: 'POST', pathname: '/agent-link/v1/pair',
      body: { inviteId: invite.id, secret, clientDeviceId, capabilities: ['messages', 'status', 'camera-view'] } });
    const result = await authority.processRelayMessage({ peerId: 'peer', channel: 'companion',
      payload: { requestId: 'pair', phase: 'pair', inviteId: invite.id, envelope } });
    return decrypt(key, result.message.payload.envelope);
  };
  await host.setPermissions(original.id, { agentId: original.agentId, expectedCapabilities: ['messages', 'status'], capabilities: ['status'] });
  assert.equal((await pair(first, other.clientDeviceId)).status, 409);
  assert.equal((await pair(first, original.clientDeviceId)).status, 503);
  assert.deepEqual(replaced, []);
  assert.equal(original.status, 'connected');
  assert.equal(state.agentLinkInvites.some(invite => invite.usedAt || invite.revokedAt), false);
  failWrite = false;
  const paired = await pair(first, original.clientDeviceId);
  assert.equal(paired.status, 201);
  assert.deepEqual(paired.body.connection.capabilities, ['status']);
  assert.equal(paired.body.connection.agentId, original.agentId);
  assert.deepEqual(replaced, [original.id]);
  assert.equal(original.relayRevocationPending, true);
  assert.equal(original.messages[0].text, 'prior conversation');
  assert.equal((await pair(second, original.clientDeviceId)).status, 401);
  assert.equal(other.status, 'connected');

  const reopened = new AndroidAgentLinkHost({ state });
  const currentId = paired.body.connection.id;
  const stale = await reopened.createInvite({ ...options, replaceFromLinkId: currentId });
  await reopened.revoke(currentId);
  assert.equal((await pair(stale, original.clientDeviceId, reopened)).status, 409);
  const repair = await reopened.createInvite({ ...options, repairFromLinkId: currentId });
  const restored = await pair(repair, original.clientDeviceId, reopened);
  assert.equal(restored.status, 201);
  assert.deepEqual(restored.body.connection.capabilities, ['status']);
  assert.equal(state.agentLinks.find(link => link.id === currentId).status, 'revoked');
});

test('phone owner rejects invalid relay origins and ignores encrypted traffic after revocation', async () => {
  const state = { agentLinkInvites: [], agentLinks: [] };
  const host = new AndroidAgentLinkHost({ state });
  await assert.rejects(() => host.createInvite({ baseUrl: 'http://relay.example.test', deviceId: 'device-00000000-0000-4000-8000-000000000001' }), /HTTPS/);
  await assert.rejects(() => host.createInvite({ baseUrl: 'https://relay.example.test/other', deviceId: 'device-00000000-0000-4000-8000-000000000001' }), /HTTPS/);
  assert.deepEqual(await host.processRelayMessage({ peerId: 'p', channel: 'browser', payload: { requestId: 'x' } }), { kind: 'ignored' });
});

test('failed phone storage does not consume the invitation or leave a phantom Link', async () => {
  const state = { agentLinkInvites: [], agentLinks: [] };
  let failSave = false;
  const host = new AndroidAgentLinkHost({ state, saveState: async () => { if (failSave) throw new Error('storage failure'); } });
  const { invite, invitationUrl } = await host.createInvite({ baseUrl: 'https://relay.example.test', deviceId: 'device-00000000-0000-4000-8000-000000000001' });
  const secret = new URLSearchParams(new URL(invitationUrl).hash.slice(1)).get('secret');
  const envelope = await encrypt(state.agentLinkInvites[0].secretHash, { method: 'POST', pathname: '/agent-link/v1/pair', body: { inviteId: invite.id, secret } });
  const message = { peerId: 'peer', channel: 'companion', payload: { requestId: 'pair', phase: 'pair', inviteId: invite.id, envelope } };
  failSave = true;
  const failed = await host.processRelayMessage(message);
  assert.equal((await decrypt(state.agentLinkInvites[0].secretHash, failed.message.payload.envelope)).status, 503);
  assert.equal(state.agentLinkInvites[0].usedAt, null);
  assert.equal(state.agentLinks.length, 0);
  failSave = false;
  const retried = await host.processRelayMessage(message);
  assert.equal((await decrypt(state.agentLinkInvites[0].secretHash, retried.message.payload.envelope)).status, 201);
  assert.equal(state.agentLinks.length, 1);
});

test('failed protected storage leaves invitation and revocation retryable', async () => {
  const priorInvite = { id: 'previous', expiresAt: new Date(Date.now() + 60000).toISOString() };
  const connection = { id: 'link-existing', status: 'connected', revokedAt: null, nonces: ['used'], events: [], nextSequence: 1, identity: { voice: {} }, capabilities: ['messages'] };
  const state = { agentLinkInvites: [priorInvite], agentLinks: [connection] };
  let fail = true;
  const host = new AndroidAgentLinkHost({ state, saveState: async () => { if (fail) throw new Error('storage unavailable'); } });
  const options = { baseUrl: 'https://relay.example.test', deviceId: 'device-00000000-0000-4000-8000-000000000001' };
  await assert.rejects(host.createInvite(options), /storage unavailable/);
  assert.deepEqual(state.agentLinkInvites, [priorInvite]);
  await assert.rejects(host.revoke(connection.id), /storage unavailable/);
  assert.equal(connection.status, 'connected');
  assert.equal(connection.revokedAt, null);
  assert.deepEqual(connection.nonces, ['used']);
  assert.deepEqual(connection.events, []);
  assert.equal(connection.nextSequence, 1);
  fail = false;
  await host.createInvite(options);
  assert.equal(state.agentLinkInvites.length, 2);
  assert.equal((await host.revoke(connection.id)).connection.status, 'revoked');
});
