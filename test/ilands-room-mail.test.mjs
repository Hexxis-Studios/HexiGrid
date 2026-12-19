import test from 'node:test';
import assert from 'node:assert/strict';
import { queueLinkedRoomTurn, acceptLinkedRoomReply } from '../lib/linked-room-chat.mjs';
import { bindIlandsReply } from '../lib/ilands-room-mail.mjs';
import { createIlandsReplySchedule } from '../lib/ilands-reply-schedule.mjs';

const sender = 'owner@example.invalid';
function pending(i = 0) {
  const agent = { id: 'a' + i, name: 'Agent', ilandsChatEmail: true,
    ilandsChatEmailSender: sender, externalEmail: 'agent@example.invalid' };
  const connection = { id: 'link' + i, agentId: agent.id, status: 'connected',
    identity: { framework: 'iLands' }, capabilities: ['messages'], events: [], nextSequence: 1 };
  const room = { id: 'room' + i, name: 'Chat', agentIds: [agent.id],
    messages: [{ id: 'owner', role: 'user', content: 'Hello' }] };
  const message = queueLinkedRoomTurn({ room, connection, agent, requestId: 'turn' + i,
    transcript: 'You: Hello', ownerMessageId: 'owner' });
  const turn = message.linkedTurn;
  turn.emailReply = { reference: i.toString(16).padStart(32, '0'), sender,
    recipient: agent.externalEmail, sentAt: Date.now() };
  const workspace = { rooms: [room], agentLinks: [connection], agents: [agent] };
  return { workspace, room, message, turn, agent, connection };
}

test('the 17th turn gets checked before the first eight repeat, even with fresh arrivals', () => {
  const schedule = createIlandsReplySchedule();
  const rooms = Array.from({ length: 17 }, (_, i) => pending(i).room);
  const seen = [];
  const start = Date.now();
  for (let i = 0; i < 3; i++) {
    const now = start + i * 4000;
    if (i) rooms.unshift(pending(i + 20).room);
    const batch = schedule.due(rooms, now);
    assert.equal(batch.length, 8);
    for (const { turn, room } of batch) {
      seen.push(room.id);
      schedule.checked(turn, now);
    }
  }
  assert.deepEqual(seen.slice(0, 17), Array.from({ length: 17 }, (_, i) => 'room' + i));
});

test('late email registration, append, history replacement, failure backoff and expiry', () => {
  const { room, turn, message } = pending();
  const schedule = createIlandsReplySchedule();
  const now = Date.now();
  const email = turn.emailReply;
  delete turn.emailReply;
  assert.equal(schedule.due([room], now).length, 0);
  turn.emailReply = email;
  assert.equal(schedule.due([room], now)[0].turn, turn);
  schedule.failed(turn, now);
  assert.equal(schedule.due([room], now + 29999).length, 0);
  assert.equal(schedule.due([room], now + 30000)[0].turn, turn);
  room.messages = room.messages.filter(item => item !== message);
  assert.equal(schedule.due([room], now + 30001).length, 0);
  room.messages.push(message);
  assert.equal(schedule.due([room], now + 30002)[0].turn, turn);
  assert.equal(schedule.due([room], Date.parse(turn.expiresAt)).length, 0);
});

test('a matching email fills the exact queued turn and a later signed duplicate stays a duplicate', () => {
  const item = pending();
  const reply = bindIlandsReply(item.workspace, item, sender);
  const text = 'Received';
  const saved = reply.accept(text);
  assert.equal(saved.message.delivery, 'ilands-email');
  assert.equal(saved.message.inReplyTo, item.message.id);
  const body = { roomId: item.room.id, eventId: item.turn.eventId, text };
  assert.ok(acceptLinkedRoomReply({ ...item, rooms: [item.room], body }).duplicate);
  assert.equal(item.room.messages.filter(m => m.role === 'agent').length, 1);
});

test('a signed Link wins while the original mailbox lookup is outstanding', () => {
  const item = pending();
  const reply = bindIlandsReply(item.workspace, item, sender);
  const body = { roomId: item.room.id, eventId: item.turn.eventId, text: 'First' };
  acceptLinkedRoomReply({ ...item, rooms: [item.room], body });
  assert.throws(() => reply.accept('Late'), /no longer active/);
  assert.equal(item.room.messages.at(-1).content, 'First');
});

test('revoked, removed and retargeted requests cannot authorize or deliver', () => {
  for (const change of [
    x => x.workspace.rooms.splice(0), x => x.room.messages.pop(), x => x.room.archived = true,
    x => x.room.id = 'other', x => x.turn.linkId = x.connection.id = 'other',
    x => x.workspace.agentLinks.splice(0), x => x.agent.ilandsChatEmail = false,
    x => x.agent.ilandsChatEmailSender = 'other@example.invalid', x => x.connection.agentId = 'other',
    x => x.connection.capabilities = [], x => x.turn.emailReply.reference = 'f'.repeat(32),
    x => x.turn.status = 'cancelled', x => x.turn.expiresAt = 'invalid',
    x => x.turn.eventId = 'other', x => x.turn.emailReply = { ...x.turn.emailReply }
  ]) {
    const item = pending();
    const reply = bindIlandsReply(item.workspace, item, sender);
    change(item);
    assert.throws(reply.authorize, /no longer active/);
    assert.throws(() => reply.accept('Late'), /no longer active/);
  }
});
