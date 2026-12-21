import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

import { isLinkedRoomAgent, queueLinkedRoomTurnAsync, selectLinkedRoomConnection } from '../lib/linked-room-chat-core.mjs';

import { AndroidAgentLinkHost, retireRoomEvents } from '../mobile-android/android-link-core.js';

test('Android wake mail identifies one signed event and never includes conversation text or invites', async () => {
  const src = await readFile(new URL('../mobile-android/android-agent-link-runtime.mjs', import.meta.url),'utf8');
  const {wakeMail,ilandLink} = vm.runInNewContext(src.slice(src.indexOf('const validInbox'),src.indexOf('async function sendWake')).replace('export function','function') + '\n;({wakeMail,ilandLink})',{btoa});
  const raw = Buffer.from(wakeMail('one@example.org','room-12','event-38'),'base64url').toString();
  assert.match(raw,/room room-12, event event-38/);
  assert.doesNotMatch(raw,/secret=|invite=|ownerMessage|transcript/);
  assert.throws(()=>wakeMail('one@example.org\r\nBcc: two@example.org','room-12','event-38'));
  const link = {agentId:'one', status:'connected', capabilities:['messages'],identity:{name:'Same',framework:'iLands'}};
  assert.equal(ilandLink(link,'one'),true);
  assert.equal(ilandLink(link,'two'),false);
  assert.equal(ilandLink({...link,identity:{framework:'Muse'}},'one'),false);
  assert.equal(ilandLink({...link,capabilities:['status']},'one'),false);
  assert.doesNotMatch(src,/sendIlandsMessage|AndroidAgentApps/);
});

test('Android paired replies use the selected chat mode while keeping other members and older messages', async () => {
  const source = await readFile(new URL('../mobile-android/android-agent-link-runtime.mjs', import.meta.url), 'utf8');
  const start = source.indexOf('async function request(');
  const end = source.indexOf('\n  if (roomStopRoute && method', start);
  const first = { id: 'first', transport: 'agent-link', name: 'QA first' };
  const second = { id: 'second', transport: 'agent-link', name: 'QA second' };
  const link = { id: 'link', agentId: first.id, status: 'connected', capabilities: ['messages'], events: [], nextSequence: 1 };
  const host = new AndroidAgentLinkHost({ state: { agentLinks: [link] } });
  const room = { id: 'room', name: 'QA group chat', agentIds: [first.id, second.id], workMode: 'research',
    messages: Array.from({ length: 501 }, (_, id) => ({ id, role: 'user', content: 'Earlier note' })) };
  const request = vm.runInNewContext(`${source.slice(source.indexOf('const profileBinding ='),source.indexOf('const profiles ='))}\n(${source.slice(start, end)}\n})`, {
    window: {}, ready: async () => ({ host }), retireRoomEvents, crypto, HexiGridAndroidContent:globalThis.HexiGridAndroidContent, isLinkedRoomAgent, selectLinkedRoomConnection, queueLinkedRoomTurnAsync
  });
  const result = await request('/api/rooms/room/turns', 'POST', {
    body: JSON.stringify({ agentIds: [first.id], content: 'Review this idea', requestId: 'qa-turn' })
  }, { settings: { workMode: 'plan' }, agents: [first, second], rooms: [room] });
  assert.deepEqual(Array.from(result.room.agentIds), [first.id, second.id]);
  assert.equal(result.room.messages.length, 503);
  assert.equal(result.replies[0].linkedTurn.startedWorkMode, 'research');
});
