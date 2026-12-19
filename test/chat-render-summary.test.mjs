import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { DOMParser } from '@xmldom/xmldom';

const ui = await readFile(new URL('../public/chat-ui.js', import.meta.url), 'utf8');
const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
const { roomListPreview } = vm.runInNewContext(ui.slice(ui.indexOf('function roomListPreview('),
  ui.indexOf('function renderRoomList(')) + '\n({ roomListPreview })');

test('call labels distinguish legacy calls without renaming saved chats', () => {
  const { callRoomDisplayName, chatTimestamp } = vm.runInNewContext(
    ui.slice(ui.indexOf('const roomDateTime ='), ui.indexOf('function replyEmoji(')) +
    ui.slice(ui.indexOf('function isCallTranscriptRoom('), ui.indexOf('function findRoomMatches(')) +
    '\n({ callRoomDisplayName, chatTimestamp })');
  const room = Object.freeze({ name: 'Call · Aster', description: 'Call transcript', createdAt: '2026-12-10T11:50:00Z' });
  const first = callRoomDisplayName(room);
  assert.equal(first, `${room.name} · ${chatTimestamp(room.createdAt)}`);
  assert.notEqual(first, callRoomDisplayName({ ...room, createdAt: '2026-12-10T11:51:00Z' }));
  assert.equal(first, callRoomDisplayName({ ...room, name: 'Call · Aster · 2026-12-10', callId: 'a' }));
  assert.equal(first, callRoomDisplayName({ ...room, name: 'Call · Aster · 2026-12-10 11:50:00 UTC' }));
  assert.equal(callRoomDisplayName({ ...room, name: 'Custom chat' }), 'Custom chat');
  assert.equal(callRoomDisplayName({ ...room, description: '' }), room.name);
});

test('chat previews preserve whitespace folding, Unicode boundaries and ellipses on large messages', () => {
  for (const content of ['  \n ', '👋'.repeat(77), '👋'.repeat(155), '👋'.repeat(163), 'A'.repeat(156), 'A'.repeat(157),
    ' \n'.repeat(1000) + ' a\t \n b ', ('v🎧  \t').repeat(500), 'x'.repeat(1024 * 1024)]) {
    const normalized = content.replace(/\s+/g, ' ').trim();
    const expected = normalized ? 'You: ' + normalized : 'Empty';
    const chars = Array.from(expected);
    assert.equal(roomListPreview(content, 'You', 'Empty'), chars.length > 160 ? chars.slice(0, 157).join('') + '…' : expected);
  }
});

test('a phone chat shares compact portrait markup across a page and updates existing images after sync', async () => {
  const portrait = async file => 'data:image/png;base64,' + await readFile(new URL('../public/' + file, import.meta.url), 'base64');
  const first = await portrait('icon-512.png'), second = await portrait('icon-192.png');
  const owner = { displayName: 'Owner', avatarImage: first };
  const agent = { id: 'agent-23', name: '🌱 & Co', avatarImage: second };
  const profiles = new Map([[agent.id, agent]]);
  const context = vm.createContext({ window: {}, state: { data: { settings: { owner } } } });
  vm.runInContext(app.slice(app.indexOf('const escapeHtml ='), app.indexOf('const isHostBrowser =')) +
    app.slice(app.indexOf('const initials ='), app.indexOf('const timeAgo =')) +
    app.slice(app.indexOf('function safeAgentColor('), app.indexOf('window.HexiGridAgentProfileAvatar =')) +
    ui.slice(ui.indexOf('const chatPortraitSources ='), ui.indexOf('function startRoomEvents(')), context);
  const rows = () => Array.from({ length: 100 }, (_, i) => i % 2
    ? context.window.HexiGridAvatarMarkup(agent, 'message-avatar agent-avatar', false)
    : context.chatOwnerAvatar('message-avatar agent-avatar', 'message-avatar-action', false));
  const before = rows();
  assert.doesNotMatch(before.join(''), /base64/);
  assert.ok(context.chatOwnerAvatar('message-avatar', 'button').includes(first), 'desktop photos stay inline');
  const root = new DOMParser().parseFromString('<main>' + before.join('') + '</main>', 'application/xml');
  const images = Array.from(root.getElementsByTagName('img')).filter(image => image.hasAttribute('data-avatar-agent'));
  assert.equal(images.length, 100);
  context.updateChatPortraits(images, profiles, owner);
  const original = images.map(image => image.getAttributeNode('src'));
  assert.ok(original.every((attr, i) => attr.value === (i % 2 ? second : first)));
  agent.avatarImage = first;
  assert.deepEqual(rows(), before);
  context.updateChatPortraits(images, profiles, owner);
  assert.ok(images.every(image => image.getAttribute('src') === first));
  assert.ok(images.every((image, i) => Boolean(i % 2) || image.getAttributeNode('src') === original[i]));
  owner.avatarImage = '';
  assert.doesNotMatch(rows()[0], /avatar-photo/);
});

const { messageRowEdits, sameMessageNodes } = vm.runInNewContext(
  ui.slice(ui.indexOf('function messageRowEdits('), ui.indexOf('function updateMessageRows(')) +
  '\n({ messageRowEdits, sameMessageNodes })');

function changedRows(before, after) {
  const edits = messageRowEdits(before, after);
  const rendered = before.slice();
  for (const { start, end, insert } of [...edits].reverse()) rendered.splice(start, end - start, ...insert);
  assert.deepEqual(rendered, after);
  return Array.from(edits, ({ start, end, insert }) => [start, end, ...insert]);
}

test('rolling 100-message page keeps the 99 overlapping rows, including an existing day divider', () => {
  const messages = Array.from({ length: 101 }, (_, id) => `<article data-message-id="${id}">row ${id}</article>`);
  const day = '<div class="message-day-divider">Tuesday</div>';
  const page = (start, count) => [`load ${count} earlier`, 'Monday', ...messages.slice(start, 60), day, ...messages.slice(60, start + 100)];
  const before = page(0, 10);
  const after = page(1, 11);
  assert.deepEqual(changedRows(before, after), [[0, 1, 'load 11 earlier'], [2, 3], [103, 103, messages[100]]]);
});

test('changed grouping, a changed reaction and a new date replace only the affected fragments', () => {
  const before = ['earlier', 'Sunday', 'A', 'B continued', 'C', 'D', 'E', 'F'];
  const after = ['more', 'Sunday', 'B', 'C', 'D reacted', 'E', 'F', 'Monday', 'G'];
  assert.deepEqual(changedRows(before, after), [
    [0, 1, 'more'], [2, 4, 'B'], [5, 6, 'D reacted'], [8, 8, 'Monday', 'G']
  ]);
  assert.deepEqual(changedRows(before, before.slice()), []);
  assert.deepEqual(changedRows(['A', 'B'], ['A', 'B', 'C']), [[2, 2, 'C']]);
  assert.deepEqual(changedRows(['A', 'B', 'C'], ['A', 'C']), [[1, 2]]);
  changedRows(['A', 'same', 'B', 'same'], ['same', 'B', 'same', 'C']);
  changedRows(['A', 'B', 'C'], ['C', 'B', 'A']);
  changedRows([], after);
  changedRows(before, []);
});

test('the cached row shape rejects replaced, reordered or extra top-level nodes but allows live child state', () => {
  const doc = new DOMParser().parseFromString('<main><article><audio/></article><article/></main>', 'application/xml');
  const list = doc.documentElement;
  const nodes = Array.from(list.childNodes);
  nodes[0].firstChild.setAttribute('controls', '');
  assert.equal(sameMessageNodes(list, nodes), true);
  list.appendChild(doc.createTextNode('unexpected text'));
  assert.equal(sameMessageNodes(list, nodes), false);
  list.removeChild(list.lastChild);
  list.insertBefore(nodes[1], nodes[0]);
  assert.equal(sameMessageNodes(list, nodes), false);
  list.insertBefore(nodes[0], nodes[1]);
  assert.equal(sameMessageNodes(list, nodes), true);
  list.replaceChild(nodes[0].cloneNode(true), nodes[0]);
  assert.equal(sameMessageNodes(list, nodes), false);
});

function chat(agents = []) {
  const context = vm.createContext({ state: { data: { agents } } });
  vm.runInContext(app.slice(app.indexOf('function agent('), app.indexOf('function providerUsesAccountSignIn(')) +
    ui.slice(ui.indexOf('function isLinkedRoomAgent('), ui.indexOf('function chatReplyFailureLabel(')), context);
  return context;
}

test('one history pass retains visible and selectable order across old, hidden and unsaved messages', () => {
  const { roomMessageSummary } = chat();
  const messages = Array.from({ length: 351 }, (_, i) => Object.freeze({
    id: i % 19 ? String(i) : '', role: ['user', 'agent', 'system'][i % 3],
    delivery: i % 7 ? 'local-only' : 'completed-link'
  }));
  const visible = messages.filter(message => message.delivery !== 'completed-link');
  const saved = visible.filter(message => message.id && ['user', 'agent'].includes(message.role));
  const result = roomMessageSummary(Object.freeze(messages));
  assert.deepEqual([...result.roomMessages], visible);
  assert.deepEqual([...result.savedConversationMessages], saved);
  assert.equal(result.savedConversationMessages[0], saved[0]);
  assert.equal(roomMessageSummary([]).savedConversationMessages.length, 0);
});

test('pending approvals and linked replies follow each agent and expire on the next render', () => {
  const { roomMessageSummary } = chat();
  const now = Date.UTC(2026, 11, 15);
  const at = delta => new Date(now + delta).toISOString();
  const messages = [
    { agentId: 'a', chatApproval: { status: 'pending', expiresAt: at(1000) } },
    { agentId: 'b', chatApproval: { status: 'pending', expiresAt: at(0) } },
    { agentId: 'c', chatApproval: { status: 'approved', expiresAt: at(1000) } },
    { agentId: 'd', chatApproval: { status: 'pending', expiresAt: 'invalid' } },
    { agentId: 'a', linkedTurn: { status: 'queued', expiresAt: at(1000) } },
    { agentId: 'b', linkedTurn: { status: 'queued', offeredAt: at(-1), expiresAt: at(1000) } },
    { agentId: 'c', linkedTurn: { status: 'queued', acknowledgedAt: at(-2), expiresAt: at(1000) } },
    { agentId: 'd', linkedTurn: { status: 'queued', expiresAt: at(0) } }
  ];
  const current = roomMessageSummary(messages, now);
  assert.deepEqual([...current.pendingApprovals], ['a']);
  assert.deepEqual(Object.fromEntries(current.pendingLinks), { a: 'queued', b: 'offered', c: 'acknowledged' });
  const later = roomMessageSummary(messages, now + 1000);
  assert.equal(later.pendingApprovals.size, 0);
  assert.equal(later.pendingLinks.size, 0);
});

test('per-render name counts preserve sender identity and update after a rename or removal', () => {
  const profiles = [{ id: 'agent-abc123', name: 'Mark' }, { id: 'agent-def456', name: 'mark' }];
  const { chatAgentNameCounts, messageAgent, agentListLabel } = chat(profiles);
  const counts = chatAgentNameCounts(profiles);
  assert.equal(agentListLabel(profiles[0], counts), 'Mark · abc123');
  assert.equal(messageAgent({ author: 'MARK' }, counts), null);
  assert.equal(messageAgent({ author: 'Mark · abc123' }, counts), profiles[0]);
  profiles[1].name = 'Casey';
  const renamed = chatAgentNameCounts(profiles);
  assert.equal(agentListLabel(profiles[0], renamed), 'Mark');
  assert.equal(messageAgent({ author: 'MARK' }, renamed), profiles[0]);
  profiles.shift();
  assert.equal(messageAgent({ agentId: 'agent-abc123', author: 'Casey' }, chatAgentNameCounts(profiles)), null);
});
