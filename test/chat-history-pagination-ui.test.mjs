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
    state, $, $$: () => [], window: {},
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
});
