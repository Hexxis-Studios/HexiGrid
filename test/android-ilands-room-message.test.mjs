import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

import { ilandsRoomMessage, isIlandsAgent } from '../mobile-android/android-ilands-room.mjs';
import { isLinkedRoomAgent, queueLinkedRoomTurnAsync, selectLinkedRoomConnection } from '../lib/linked-room-chat-core.mjs';

test('native iLands message keeps the owner text and routes the reply to the signed room', () => {
  const message = ilandsRoomMessage({
    room: { name: 'Piper Companion QA' },
    content: 'Please answer NORMAL-WAKE-LINK-OK.',
    requestId: 'turn-123'
  });

  assert.match(message, /^\[HexiGrid room turn turn-123\]\nPlease answer NORMAL-WAKE-LINK-OK\./);
  assert.match(message, /Reply in the HexiGrid room "Piper Companion QA" through your existing signed Companion Link\./);
});

test('native DM delivery is limited to iLands-linked agent profiles', () => {
  assert.equal(isIlandsAgent({}, { identity: { framework: 'iLands' } }), true);
  assert.equal(isIlandsAgent({ transport: 'ilands-link' }, {}), true);
  assert.equal(isIlandsAgent({ accountLabel: 'iLands AI' }, {}), true);
  assert.equal(isIlandsAgent({ transport: 'agent-link', accountLabel: 'OpenAI' }, { identity: { framework: 'external-agent' } }), false);
});

test('Android paired replies use the selected chat mode while keeping other members and older messages', async () => {
  const source = await readFile(new URL('../mobile-android/android-agent-link-runtime.mjs', import.meta.url), 'utf8');
  const start = source.indexOf('async function request(');
  const end = source.indexOf('\n  if (roomStopRoute && method', start);
  const first = { id: 'first', transport: 'agent-link', name: 'QA first' };
  const second = { id: 'second', transport: 'agent-link', name: 'QA second' };
  const link = { id: 'link', agentId: first.id, status: 'connected', capabilities: ['messages'] };
  const host = { state: { agentLinks: [link] }, queueRoomMessage: (_id, event) => ({ ...event, id: 'event' }) };
  const room = { id: 'room', name: 'QA group chat', agentIds: [first.id, second.id], workMode: 'research',
    messages: Array.from({ length: 501 }, (_, id) => ({ id, role: 'user', content: 'Earlier note' })) };
  const request = vm.runInNewContext(`(${source.slice(start, end)}\n})`, {
    ready: async () => ({ host }), crypto, isIlandsAgent, isLinkedRoomAgent, selectLinkedRoomConnection, queueLinkedRoomTurnAsync
  });
  const result = await request('/api/rooms/room/turns', 'POST', {
    body: JSON.stringify({ agentIds: [first.id], content: 'Review this idea', requestId: 'qa-turn' })
  }, { settings: { workMode: 'plan' }, agents: [first, second], rooms: [room] });
  assert.deepEqual(Array.from(result.room.agentIds), [first.id, second.id]);
  assert.equal(result.room.messages.length, 503);
  assert.equal(result.replies[0].linkedTurn.startedWorkMode, 'research');
});
