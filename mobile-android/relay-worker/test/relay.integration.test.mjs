import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { randomBytes, randomUUID, webcrypto } from 'node:crypto';
import { OutboundCompanionConnection } from '../../../lib/companion-client.mjs';
import { AndroidAgentLinkHost } from '../../android-link-core.js';

const origin = process.env.HEXIGRID_PHONE_RELAY_TEST_ORIGIN || 'http://127.0.0.1:8799';
const uuid = () => randomUUID();
const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const relayPayload = (requestId) => ({
  requestId, phase: 'pair', inviteId: `link-invite-${uuid()}`, connectionId: null,
  envelope: { v: 1, iv: 'a'.repeat(16), data: 'e30', tag: 'b'.repeat(22) },
  proof: { keyId: 'c'.repeat(16), envelope: 'd'.repeat(16) }
});

async function request(path, { method = 'GET', body, token } = {}) {
  const response = await fetch(`${origin}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(token ? { authorization: `Bearer ${token}` } : {})
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  return { response, body: await response.json() };
}

test('phone relay carries the existing companion HTTP contract over an authenticated phone socket', async (t) => {
  const deviceId = `device-${uuid()}`;
  const deviceKey = randomBytes(32).toString('base64url');
  const inviteId = `link-invite-${uuid()}`;
  const connectionId = `link-${uuid()}`;
  const linkTokenHash = randomBytes(32).toString('base64url');
  const peerInbox = [];
  let socket;
  t.after(() => { if (socket?.readyState === WebSocket.OPEN) socket.close(); else socket?.terminate(); });

  const registered = await request('/relay/v1/phone/register', { method: 'POST', body: { deviceId, deviceKey } });
  assert.equal(registered.response.status, 200);
  const keyConflict = await request('/relay/v1/phone/register', { method: 'POST', body: { deviceId, deviceKey: randomBytes(32).toString('base64url') } });
  assert.equal(keyConflict.response.status, 409);
  const ticketResult = await request('/relay/v1/phone/socket-ticket', { method: 'POST', token: deviceKey, body: { deviceId } });
  assert.equal(ticketResult.response.status, 200);
  socket = new WebSocket(`${origin.replace(/^http/, 'ws')}/relay/v1/socket?role=device&device=${encodeURIComponent(deviceId)}&ticket=${encodeURIComponent(ticketResult.body.ticket)}`);
  const socketResult = new Promise((resolve, reject) => {
    socket.once('open', () => resolve({ status: 101 }));
    socket.once('unexpected-response', (_request, response) => {
      let raw = '';
      response.on('data', (chunk) => { raw += chunk.toString(); });
      response.on('end', () => resolve({ status: response.statusCode, body: raw }));
    });
    socket.once('error', reject);
  });
  const deviceReady = once(socket, 'message');
  const socketOpened = await socketResult;
  assert.equal(socketOpened.status, 101, socketOpened.body);
  assert.equal(JSON.parse((await deviceReady)[0].toString()).type, 'device-ready');

  const ticketReplay = new WebSocket(`${origin.replace(/^http/, 'ws')}/relay/v1/socket?role=device&device=${encodeURIComponent(deviceId)}&ticket=${encodeURIComponent(ticketResult.body.ticket)}`);
  const replayResult = new Promise((resolve, reject) => {
    ticketReplay.once('unexpected-response', (_request, response) => {
      let raw = '';
      response.on('data', (chunk) => { raw += chunk.toString(); });
      response.on('end', () => resolve({ status: response.statusCode, body: raw }));
    });
    ticketReplay.once('open', () => reject(new Error('A used phone relay ticket was accepted twice.')));
    ticketReplay.on('error', () => {});
  });
  t.after(() => ticketReplay.terminate());
  const replay = await replayResult;
  assert.equal(replay.status, 403);
  assert.equal(JSON.parse(replay.body).code, 'device_ticket_expired');

  const unauthorized = await request('/relay/v1/phone/invites', { method: 'POST', body: { deviceId, invite: { id: inviteId, expiresAt: new Date(Date.now() + 60_000).toISOString() } }, token: `wrong-${uuid()}` });
  assert.equal(unauthorized.response.status, 401);

  const invite = await request('/relay/v1/phone/invites', { method: 'POST', body: { deviceId, invite: { id: inviteId, expiresAt: new Date(Date.now() + 60_000).toISOString() } }, token: deviceKey });
  assert.equal(invite.response.status, 200);
  const link = await request('/relay/v1/phone/connections', { method: 'POST', body: { deviceId, connection: { id: connectionId, inviteId, status: 'connected', tokenHash: linkTokenHash } }, token: deviceKey });
  assert.equal(link.response.status, 200);

  const joinedMessage = once(socket, 'message');
  const opened = await request('/relay/v1/companion/open', { method: 'POST', body: { deviceId, inviteId, connectionId, linkTokenHash, clientDeviceId: 'qa-client' } });
  assert.equal(opened.response.status, 201);
  const joined = JSON.parse((await joinedMessage)[0].toString());
  assert.equal(joined.type, 'companion-joined');
  assert.equal(joined.peerId, opened.body.peerId);

  socket.on('message', (raw) => {
    const message = JSON.parse(raw.toString());
    if (message.type === 'relay' && message.peerId === opened.body.peerId) peerInbox.push(message);
  });
  const plaintext = await request('/relay/v1/companion/send', { method: 'POST', token: opened.body.token, body: { peerId: opened.body.peerId, message: { type: 'relay', payload: { requestId: 'qa-plaintext' } } } });
  assert.equal(plaintext.response.status, 400);
  assert.equal(plaintext.body.code, 'encrypted_payload_required');
  const phoneRequestMessage = once(socket, 'message');
  const sent = await request('/relay/v1/companion/send', { method: 'POST', token: opened.body.token, body: { peerId: opened.body.peerId, message: { type: 'relay', payload: relayPayload('qa-request') } } });
  assert.equal(sent.response.status, 202);
  await phoneRequestMessage;
  assert.equal(peerInbox.length, 1);
  assert.equal(peerInbox[0].payload.requestId, 'qa-request');

  const incomingMessage = { type: 'relay', peerId: opened.body.peerId, inviteId, payload: relayPayload('qa-reply') };
  socket.send(JSON.stringify(incomingMessage));
  const poll = await request(`/relay/v1/companion/poll?peer=${encodeURIComponent(opened.body.peerId)}`, { token: opened.body.token });
  assert.equal(poll.response.status, 200);
  assert.equal(poll.body.messages.length, 1);
  assert.deepEqual(poll.body.messages[0], incomingMessage);

  const badPeerToken = await request(`/relay/v1/companion/poll?peer=${encodeURIComponent(opened.body.peerId)}`, { token: `wrong-${uuid()}` });
  assert.equal(badPeerToken.response.status, 401);

  const longPoll = request(`/relay/v1/companion/poll?peer=${encodeURIComponent(opened.body.peerId)}`, { token: opened.body.token });
  await wait(30);
  socket.send(JSON.stringify({ type: 'relay', peerId: opened.body.peerId, inviteId, payload: relayPayload('qa-long-poll') }));
  const wokenPoll = await longPoll;
  assert.equal(wokenPoll.response.status, 200);
  assert.equal(wokenPoll.body.messages[0]?.payload?.requestId, 'qa-long-poll');

  const closed = await request('/relay/v1/companion/close', { method: 'POST', token: opened.body.token, body: { peerId: opened.body.peerId } });
  assert.equal(closed.response.status, 200);
  const closedPoll = await request(`/relay/v1/companion/poll?peer=${encodeURIComponent(opened.body.peerId)}`, { token: opened.body.token });
  assert.equal(closedPoll.response.status, 401);

  const revoked = await request('/relay/v1/phone/connections', { method: 'POST', token: deviceKey, body: { deviceId, connection: { id: connectionId, inviteId, status: 'revoked' } } });
  assert.equal(revoked.response.status, 200);
  const reopened = await request('/relay/v1/companion/open', { method: 'POST', body: { deviceId, inviteId, connectionId, linkTokenHash } });
  assert.equal(reopened.response.status, 403);
  assert.equal(reopened.body.code, 'connection_unauthorized');
});

test('Android Link and existing companion client pair, exchange a message, and close on revocation through the relay', async (t) => {
  const deviceId = `device-${uuid()}`;
  const deviceKey = randomBytes(32).toString('base64url');
  const registered = await request('/relay/v1/phone/register', { method: 'POST', body: { deviceId, deviceKey } });
  assert.equal(registered.response.status, 200);

  const phoneState = { agentLinkInvites: [], agentLinks: [] };
  const host = new AndroidAgentLinkHost({ state: phoneState, cryptoApi: webcrypto });
  const issued = await host.createInvite({ baseUrl: origin, deviceId, requestedCapabilities: ['messages', 'status'] });
  const inviteRegistered = await request('/relay/v1/phone/invites', {
    method: 'POST', token: deviceKey,
    body: { deviceId, invite: { id: issued.invite.id, expiresAt: issued.invite.expiresAt } }
  });
  assert.equal(inviteRegistered.response.status, 200);

  const ticket = await request('/relay/v1/phone/socket-ticket', { method: 'POST', token: deviceKey, body: { deviceId } });
  assert.equal(ticket.response.status, 200);
  const socket = new WebSocket(`${origin.replace(/^http/, 'ws')}/relay/v1/socket?role=device&device=${encodeURIComponent(deviceId)}&ticket=${encodeURIComponent(ticket.body.ticket)}`);
  let companion;
  t.after(async () => {
    await companion?.close().catch(() => {});
    socket.terminate();
  });
  const deviceReady = once(socket, 'message');
  await once(socket, 'open');
  const readyMessage = await deviceReady;
  assert.equal(JSON.parse(readyMessage[0].toString()).type, 'device-ready');

  socket.on('message', (raw) => {
    let message;
    try { message = JSON.parse(raw.toString()); } catch { return; }
    if (message.type !== 'relay') return;
    void host.processRelayMessage({ peerId: message.peerId, channel: 'companion', payload: message.payload }).then((result) => {
      if (result.kind === 'reply' && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ ...result.message, peerId: message.peerId, inviteId: message.inviteId }));
      }
    });
  });

  companion = new OutboundCompanionConnection({
    inviteUrl: issued.invitationUrl,
    identity: { name: 'Disposable QA agent', framework: 'integration-test' },
    capabilities: ['messages', 'status'],
    requestTimeoutMs: 5_000,
    eventWaitMs: 1_000,
    automaticControl: false
  });
  await companion.connect();
  const paired = await companion.pair();
  assert.equal(paired.connection.status, 'connected');
  assert.deepEqual(paired.connection.capabilities, ['messages', 'status']);

  const saved = companion.resumeRecord();
  const linkRegistered = await request('/relay/v1/phone/connections', {
    method: 'POST', token: deviceKey,
    body: { deviceId, connection: { id: saved.connectionId, inviteId: saved.inviteId, status: 'connected', tokenHash: saved.tokenHash } }
  });
  assert.equal(linkRegistered.response.status, 200);
  const orientation = await companion.linkRequest('/agent-link/v1/orientation');
  assert.equal(orientation.status, 200);
  assert.equal(orientation.body.orientation.connection.id, saved.connectionId);

  await host.queueMessage(saved.connectionId, 'Phone-only Link message');
  const events = await companion.pollEvents({ waitMs: 0 });
  assert.equal(events.body.events[0]?.text, 'Phone-only Link message');

  // The installed Android runtime removes a consumed invite at pairing time.
  const retireInvite = await request('/relay/v1/phone/invites', {
    method: 'POST', token: deviceKey,
    body: { deviceId, invite: { id: saved.inviteId, expiresAt: issued.invite.expiresAt, usedAt: new Date().toISOString() } },
  });
  assert.equal(retireInvite.response.status, 200);
  const reused = await request('/relay/v1/companion/open', {
    method: 'POST', body: { deviceId, inviteId: saved.inviteId },
  });
  assert.equal(reused.response.status, 401);
  const unrelatedInvite = await request('/relay/v1/companion/open', {
    method: 'POST', body: { deviceId, inviteId: `link-invite-${uuid()}`, connectionId: saved.connectionId, linkTokenHash: saved.tokenHash },
  });
  assert.equal(unrelatedInvite.response.status, 403);
  await companion.close();
  companion = new OutboundCompanionConnection({ resume: saved, automaticControl: false, requestTimeoutMs: 5_000 });
  await companion.connect();
  assert.equal((await companion.heartbeat()).status, 200);

  const closed = once(companion, 'closed');
  await host.revoke(saved.connectionId);
  const revoked = await request('/relay/v1/phone/connections', {
    method: 'POST', token: deviceKey,
    body: { deviceId, connection: { id: saved.connectionId, inviteId: saved.inviteId, status: 'revoked' } }
  });
  assert.equal(revoked.response.status, 200);
  assert.match((await closed)[0].detail.reason, /revoked/i);
  const reopened = await request('/relay/v1/companion/open', {
    method: 'POST',
    body: { deviceId, inviteId: saved.inviteId, connectionId: saved.connectionId, linkTokenHash: saved.tokenHash }
  });
  assert.equal(reopened.response.status, 403);
  assert.equal(reopened.body.code, 'connection_unauthorized');
});
