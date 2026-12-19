import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createAgentLinkInvite, acceptAgentLinkInvite, queueAgentLinkEvent, readAgentLinkEventPage } from '../lib/agent-link.mjs';
import { currentLinkedRoomEventPage } from '../lib/linked-room-chat-core.mjs';

test('Dot inbox advances past retired turns only, including across page boundaries', () => {
  const state = {};
  const invite = createAgentLinkInvite(state, { baseUrl: 'http://localhost:4318', requestedCapabilities: ['messages'] });
  acceptAgentLinkInvite(state, { inviteId: invite.invite.id, secret: decodeURIComponent(new URL(invite.invitationUrl).hash.slice(8)),
    client: { name: 'Dot', framework: 'dot' }, capabilities: ['messages'] });
  const link = state.agentLinks[0];
  const room = { id: 'room-dot', agentIds: [link.agentId], messages: [] };
  const page = after => currentLinkedRoomEventPage(readAgentLinkEventPage(link, after), link, [room]);
  for (let i = 0; i < 53; i++) {
    const event = queueAgentLinkEvent(link, { type: 'room-message', text: String(i), metadata: {roomId: room.id} });
    room.messages.push({linkedTurn: {eventId: event.id, linkId: link.id, status: i < 51 ? 'completed' : 'queued'}});
  }
  const first = page(0);
  assert.equal(first.events.filter(e => e.type === 'room-message').length, 2);
  room.messages[52].linkedTurn.status = 'completed';
  const outOfOrder = page(0);
  room.messages[51].linkedTurn.status = 'completed';
  const retired = page(0);
  const end = page(retired.nextAfter);
  const result = spawnSync(process.env.PYTHON || 'python', ['-B', '-c', [
    'from link_client import dot_resume_after',
    'import json,sys',
    'print(json.dumps([dot_resume_after(p,a) for p,a in json.load(sys.stdin)]))'
  ].join('\n')], {cwd: fileURLToPath(new URL('../integrations/hexigrid-link/scripts/', import.meta.url)),
    windowsHide: true, encoding: 'utf8', input: JSON.stringify([[first,0],[outOfOrder,0],[retired,0],[end,retired.nextAfter]])});
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  const [a,b,c,d] = JSON.parse(result.stdout);
  assert.ok(a < link.events.at(-2).sequence && b < link.events.at(-2).sequence);
  assert.equal(c, retired.nextAfter);
  assert.equal(d, link.events.at(-1).sequence);
});
