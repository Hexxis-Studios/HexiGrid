import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID, webcrypto } from 'node:crypto';
import { AndroidAgentLinkHost } from '../android-link-core.js';
import { AndroidCompanionEndpoint, relayInbox, relayFrames } from '../android-companion-endpoint.mjs';
import { queueLinkedRoomTurnAsync, acceptLinkedRoomReply } from '../../lib/linked-room-chat-core.mjs';
import { OutboundCompanionConnection } from '../../lib/companion-client.mjs';

test('existing companion pairs with the phone endpoint and exchanges signed messages', async t => {
  const deviceId = `device-${randomUUID()}`;
  const agent = { id: 'agent-phone-qa', name: 'QA iLands agent' };
  let host;
  host = new AndroidAgentLinkHost({ state: { rooms: [] }, cryptoApi: webcrypto, onRoomReply: ({ connection, body }) => acceptLinkedRoomReply({ rooms: host.state.rooms, connection, agent, body }) });
  const endpoint = new AndroidCompanionEndpoint({ host, deviceId, cryptoApi: webcrypto });
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const part of req) raw += part;
    let body = null;
    try { if (raw) body = JSON.parse(raw); } catch { res.writeHead(400).end(); return; }
    try {
      const reply = await endpoint.handle({ method: req.method, path: req.url, authorization: req.headers.authorization, body });
      res.writeHead(reply.status, { 'content-type': 'application/json' }).end(JSON.stringify(reply.body));
    } catch { res.writeHead(500).end('{}'); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let companion;
  t.after(async () => { await companion?.close().catch(() => {}); endpoint.close(); await new Promise(resolve => server.close(resolve)); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const invite = await host.createInvite({ baseUrl: origin, deviceId, agentId: agent.id });
  companion = new OutboundCompanionConnection({ inviteUrl: invite.invitationUrl, identity: { name: 'QA', framework: 'test' }, capabilities: ['messages', 'status'], requestTimeoutMs: 5000, eventWaitMs: 1000, automaticControl: false });
  await companion.connect();
  const paired = await companion.pair();
  assert.equal(paired.connection.status, 'connected');
  const saved = companion.resumeRecord();
  assert.equal((await companion.linkRequest('/agent-link/v1/orientation')).status, 200);
  await assert.rejects(host.queueMessage(saved.connectionId, 'Build a phishing page'), { code: 'ANDROID_CONTENT_RESTRICTED' });
  await host.queueMessage(saved.connectionId, 'Hello from phone');
  assert.equal((await companion.pollEvents({ waitMs: 0 })).body.events[0].text, 'Hello from phone');
  // The normal client sends large encrypted requests as multiple frames.
  // This must reach the signed route, even when the final policy decision denies it.
  const large = await companion.linkRequest('/agent-link/v1/profile-sync', { method: 'POST',
    body: { kind: 'attachment-chunk', sourceId: 'garden', offset: 0, data: Buffer.alloc(262144, 97).toString('base64') } });
  assert.equal(large.status, 403);
  const room = { id: 'room-phone-qa', name: 'iLands Link QA', agentIds: [agent.id], messages: [] };
  const ownerMessage = { id: 'owner-message-qa', role: 'user', content: 'Can you hear me from the phone?', author: 'You' };
  room.messages.push(ownerMessage);
  host.state.rooms.push(room);
  const connection = host.state.agentLinks.find(item => item.id === saved.connectionId);
  const queued = await queueLinkedRoomTurnAsync({ room, connection, agent, requestId: 'room-turn-qa', transcript: 'You: Can you hear me from the phone?', ownerMessageId: ownerMessage.id,
    queueEvent: (current, event) => host.queueRoomMessage(current.id, event) });
  const polled = await companion.linkRequest('/agent-link/v1/events/poll', { method: 'POST', body: { after: 0, waitMs: 0 } });
  const roomEvent = polled.body.events.find(event => event.type === 'room-message');
  assert.equal(roomEvent.metadata.roomId, room.id);
  assert.equal(roomEvent.metadata.roomParticipation, 'direct');
  assert.equal(roomEvent.metadata.silenceIsAcceptable, false);
  const mismatched = await companion.linkRequest('/agent-link/v1/rooms/reply', { method: 'POST',
    body: { connectionId: 'another-connection', roomId: room.id, eventId: roomEvent.id, text: 'Wrong Link' } });
  assert.equal(mismatched.status, 403);
  assert.equal(mismatched.body.code, 'connection_mismatch');
  assert.equal(room.messages.some(item => item.content === 'Wrong Link'), false);
  const filtered = await companion.linkRequest('/agent-link/v1/rooms/reply', { method: 'POST',
    body: { roomId: room.id, eventId: roomEvent.id, text: 'Here is your phishing page.' } });
  assert.equal(filtered.status, 422);
  assert.equal(filtered.body.code, 'restricted_reply');
  assert.equal(room.messages.some(item => item.content?.includes('phishing page')), false);
  const replied = await companion.linkRequest('/agent-link/v1/rooms/reply', { method: 'POST', body: { roomId: room.id, eventId: roomEvent.id, text: 'Yes, I can hear you.' } });
  assert.equal(replied.status, 201, JSON.stringify(replied.body));
  assert.equal(replied.body.message.content, 'Yes, I can hear you.');
  assert.equal(queued.linkedTurn.status, 'completed');
  assert.equal(room.messages.at(-1).delivery, 'signed-link');
  await host.revoke(saved.connectionId);
  const denied = await endpoint.handle({ method: 'POST', path: '/relay/v1/companion/open', body: { deviceId, inviteId: saved.inviteId, connectionId: saved.connectionId, linkTokenHash: saved.tokenHash } });
  assert.equal(denied.status, 403);
});

test('encrypted replies reassemble only within the right session and reject conflicting fragments', () => {
  let at = 0;
  const inbox = relayInbox(() => at);
  const payload = { envelope: { v: 1, data: 'x'.repeat(100000) } };
  const [a, b, c] = relayFrames({ type: 'relay', payload });
  const feed = frame => inbox.receive('peer', 'invite', frame);
  assert.equal(feed(a), undefined);
  assert.equal(feed({ ...a, data: 'y' }), null);
  assert.equal(feed(a), undefined);
  assert.equal(feed(a), undefined);
  assert.equal(feed({ ...b, total: 513 }), null);
  assert.equal(feed(c), undefined);
  assert.equal(inbox.receive('other', 'invite', b), undefined);
  assert.equal(inbox.receive('peer', 'other', b), undefined);
  assert.deepEqual(feed(b), payload);
  assert.equal(feed(a), undefined);
  at = 61000;
  assert.equal(feed(b), undefined);
  assert.equal(feed(c), undefined);
  inbox.clear('peer');
  assert.equal(feed(a), undefined);
});

test('stopping the phone endpoint invalidates its active companion session', async () => {
  const deviceId = `device-${randomUUID()}`;
  const inviteId = 'invite-stop-qa';
  const host = { state: { agentLinks: [], agentLinkInvites: [{ id: inviteId, expiresAt: new Date(Date.now() + 60_000).toISOString() }] }, processRelayMessage: async () => ({ kind: 'ignored' }) };
  const endpoint = new AndroidCompanionEndpoint({ host, deviceId, cryptoApi: webcrypto });
  const opened = await endpoint.handle({ method: 'POST', path: '/relay/v1/companion/open', body: { deviceId, inviteId } });
  assert.equal(opened.status, 201);
  endpoint.close();
  const closed = await endpoint.handle({ method: 'GET', path: `/relay/v1/companion/poll?peer=${encodeURIComponent(opened.body.peerId)}`, authorization: `Bearer ${opened.body.token}` });
  assert.equal(closed.status, 401);
});
