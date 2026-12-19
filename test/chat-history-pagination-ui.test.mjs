import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

test('long room history renders the latest page and loads earlier messages without losing the scroll anchor', async () => {
  const nodes = new Map();
  const listeners = new Map();
  let anchorFocused = false;
  const $ = (selector) => {
    if (!nodes.has(selector)) {
      const node = {
        value: '', textContent: '', disabled: false, hidden: false, options: [{}], dataset: {},
        scrollTop: 0, clientHeight: 400,
        focus() {}, addEventListener() {}, setAttribute() {},
        classList: { toggle() {}, add() {}, remove() {} },
        querySelector(query) {
          if (selector !== '#messageList' || !['article[data-message-id]', '[data-message-id="message-151"]'].includes(query)) return null;
          if (query === 'article[data-message-id]' && node.scrollHeight !== 2000) return null;
          return {
            dataset: { messageId: 'message-151' },
            getBoundingClientRect: () => ({ top: node.scrollHeight === 2000 ? 100 : 2140 }),
            focus: options => { anchorFocused = options.preventScroll; }
          };
        }, querySelectorAll() { return []; }
      };
      let html = '';
      Object.defineProperty(node, 'innerHTML', { get: () => html, set: (value) => { html = String(value); } });
      Object.defineProperty(node, 'scrollHeight', { get: () => (html.match(/<article class="message /g) || []).length * 20 });
      nodes.set(selector, node);
    }
    return nodes.get(selector);
  };
  const room = {
    id: 'long-room', name: 'Long discussion', agentIds: [],
    messages: Array.from({ length: 250 }, (_, index) => ({
      id: `message-${index + 1}`, role: 'system', author: 'System', content: `Saved history ${index + 1}`,
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString()
    }))
  };
  const state = { data: { rooms: [room], agents: [], tasks: [], settings: {} }, activeRoomId: room.id, chatTurn: null };
  const context = vm.createContext({
    state, $, $$: () => [], window: {}, renderChatPolicyControls() {}, isHostBrowser: () => true,
    document: {
      querySelector: $,
      querySelectorAll: () => [],
      addEventListener: (type, listener) => listeners.set(type, listener)
    },
    activeRoom: () => room, escapeHtml: String, avatarMarkup: () => '<span></span>', agent: () => null, agentListLabel: (item) => item.name, CSS: { escape: String },
    initials: () => 'S', timeAgo: () => 'now', colorTile: () => '', safeAgentColor: () => '', notify() {}
  });
  vm.runInContext(await readFile(new URL('../public/chat-ui.js', import.meta.url), 'utf8'), context);
  context.renderRoomList = () => {};
  context.renderRooms();

  const list = $('#messageList');
  assert.match(list.innerHTML, /Load 100 older messages · 150 earlier/);
  assert.doesNotMatch(list.innerHTML, /data-message-id="message-1"/);
  assert.match(list.innerHTML, /data-message-id="message-250"/);

  list.scrollTop = 0;
  const button = { dataset: { roomId: room.id } };
  context.document.activeElement = button;
  listeners.get('click')({ target: { closest: (selector) => selector.includes('load-older-messages') ? button : null } });

  assert.match(list.innerHTML, /Load 50 older messages · 50 earlier/);
  assert.doesNotMatch(list.innerHTML, /data-message-id="message-1"/);
  assert.match(list.innerHTML, /data-message-id="message-51"/);
  assert.match(list.innerHTML, /data-message-id="message-250"/);
  assert.equal(list.scrollTop, 2040, 'restore the visual anchor even when its offset differs from the total height change');
  assert.equal(anchorFocused, true, 'keyboard focus follows the same message without another scroll');

  list.scrollTop = 0;
  listeners.get('click')({ target: { closest: (selector) => selector.includes('load-older-messages') ? button : null } });
  assert.doesNotMatch(list.innerHTML, /data-action="load-older-messages"/);
  assert.match(list.innerHTML, /data-message-id="message-1"/);
  assert.match(list.innerHTML, /data-message-id="message-250"/);

  const reply = {
    id: 'message-251', role: 'agent', author: 'QA agent', content: 'Private reply text',
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 250)).toISOString()
  };
  const announcement = $('#chatReplyAnnouncement');
  assert.equal(announcement.textContent, '', 'opening and paging through history are silent');
  room.messages.push(reply);
  context.renderRooms();
  assert.equal(announcement.textContent, 'Reply 1 is available from QA agent.');
  context.agent = id => id === 'responder' ? { id, name: 'Renamed responder' } : null;
  room.messages.push({ id: 'message-252', role: 'system', agentId: 'responder', author: 'QA agent', delivery: 'failed',
    content: 'Quota unavailable', createdAt: reply.createdAt });
  context.renderRooms();
  const failure = list.innerHTML.match(/<article[^>]+data-message-id="message-252"[^>]*>.*?<\/article>/)?.[0];
  assert.match(failure, /Reply failed · Renamed responder/);
  assert.match(failure, /Quota unavailable/);
  assert.doesNotMatch(failure, /message-avatar-action|call-agent-from-message|data-message-select/);
  assert.match($('#roomActivity').innerHTML, /Reply failed · Renamed responder/);
  assert.equal(announcement.textContent, 'Reply failed · Renamed responder.');
  let writes = 0;
  Object.defineProperty(announcement, 'textContent', {
    get: () => 'Reply failed · Renamed responder.',
    set: () => { writes++; }
  });
  context.renderRooms();
  assert.equal(writes, 0, 'redrawing the room does not repeat the announcement');

  let historyReads = 0;
  const history = [{ role: 'agent', createdAt: '2026-10-20' }, { role: 'agent', delivery: 'completed-link', createdAt: '2026-12-20' }];
  state.data.rooms.push(
    { id: 'earlier', name: 'Earlier', get messages() { historyReads++; return history; } },
    { id: 'later', name: 'Later', messages: [{ role: 'user', createdAt: '2026-11-20' }] }
  );
  context.updateMessageSelectionToolbar();
  assert.equal(historyReads, 0, 'a hidden move picker must not scan other histories');
  vm.runInContext('messageSelectionMode = true', context);
  context.updateMessageSelectionToolbar();
  const destination = $('#messageMoveDestination');
  assert.match(destination.innerHTML, /Later.*Earlier.*1 message</);
  assert.doesNotMatch(destination.innerHTML, /Long discussion/);
  $('#messageMoveSearch').value = 'earlier';
  context.updateMessageSelectionToolbar();
  assert.match(destination.innerHTML, /Earlier/);
  assert.doesNotMatch(destination.innerHTML, /Later/);
});
