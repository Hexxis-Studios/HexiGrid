(() => {
  const selector = '[data-reaction-picker]';
  const pending = new Set();
  const categories = [
    [0, 'Smileys & emotion'], [1, 'People & body'], [3, 'Animals & nature'], [4, 'Food & drink'],
    [5, 'Travel & places'], [6, 'Activities'], [7, 'Objects'], [8, 'Symbols'], [9, 'Flags'], [2, 'Components']
  ];
  const tones = ['Default skin tone', 'Light', 'Medium-light', 'Medium', 'Medium-dark', 'Dark', 'All skin tones'];
  const tonePattern = /\p{Emoji_Modifier}/gu;

  function reactionButton(emoji, label, selected, count = 0, tooltip = label) {
    return `<button type="button" class="chat-reaction-chip" data-react-emoji="${escapeHtml(emoji)}" aria-pressed="${selected}" aria-label="${escapeHtml(label)}" title="${escapeHtml(tooltip)}">${escapeHtml(emoji)}${count ? ` <span>${count}</span>` : ''}</button>`;
  }

  function markup(message, room) {
    const tools = window.HexiGridChatReactions;
    if (!tools || !message.id || !['user', 'agent'].includes(message.role)) return '';
    const groups = new Map();
    for (const row of message.reactions || []) {
      if (!tools.validChatReaction(row.emoji)) continue;
      const rows = groups.get(row.emoji) || [];
      rows.push(row.actor);
      groups.set(row.emoji, rows);
    }
    const button = (emoji, label, actors = []) => {
      const selected = actors.includes('owner');
      const names = actors.map(actor => actor === 'owner' ? 'You' : state.data.agents.find(agent => `agent:${agent.id}` === actor)?.name || 'Agent');
      return reactionButton(emoji, label, selected, actors.length, names.join(', ') || label);
    };
    const chips = [...groups].map(([emoji, actors]) => button(emoji, `React ${emoji}, ${actors.length} reaction${actors.length === 1 ? '' : 's'}`, actors)).join('');
    if (room.archived) return chips ? `<div class="chat-reactions">${chips.replaceAll('<button ', '<button disabled ')}</div>` : '';
    const ownerReaction = [...groups].reverse().find(([, actors]) => actors.includes('owner'))?.[0];
    const invite = ownerReaction && message.role === 'agent' && room.agentIds.includes(message.agentId) ? ownerReaction : '';
    return `<div class="chat-reactions">${chips}<details data-reaction-picker data-invite="${escapeHtml(invite)}"><summary title="Add reaction" aria-label="Add reaction">☺<span aria-hidden="true">+</span></summary><div class="chat-reaction-picker" popover="manual"></div></details></div>`;
  }

  function showResults(picker) {
    const { emojiCatalog, chatEmotes } = window.HexiGridChatReactions;
    const query = picker.querySelector('[data-reaction-search]').value.trim().toLowerCase();
    const category = Number(picker.querySelector('[data-reaction-category]').value);
    const tone = Number(picker.querySelector('[data-reaction-tone]').value);
    const isEmotes = picker.dataset.tab === 'emotes';
    const selected = new Set([...picker.parentElement.querySelectorAll(':scope > [aria-pressed=true]')].map(button => button.dataset.reactEmoji));
    const matches = (value, label, tags = '') => `${value} ${label} ${tags}`.toLowerCase().includes(query) ||
      query.split(/\s+/).every(term => `${label} ${tags}`.toLowerCase().includes(term));
    const groups = isEmotes ? [['', chatEmotes.filter(([value, label]) => matches(value, label))]]
      : categories.filter(([id]) => query || id === category).map(([id, title]) => [title, emojiCatalog.flatMap(([group, value, label, tags, variants]) => {
        if (group !== id) return [];
        const preferred = tone > 0 && tone < 6 && variants.find(([variant]) => {
          const modifiers = variant.match(tonePattern);
          return modifiers?.every(modifier => modifier === String.fromCodePoint(0x1f3fa + tone));
        });
        const choices = tone === 6 || query ? [[value, label], ...variants] : [preferred || [value, label]];
        return choices.filter(([emoji, name]) => matches(emoji, name, tags));
      })]);
    const results = picker.querySelector('[data-reaction-results]');
    results.classList.toggle('emotes', isEmotes);
    const count = groups.reduce((total, [, rows]) => total + rows.length, 0);
    results.innerHTML = groups.filter(([, rows]) => rows.length).map(([title, rows]) =>
      `${title && query ? `<h4>${escapeHtml(title)}</h4>` : ''}<div class="chat-reaction-grid">${rows.map(([value, label]) => reactionButton(value, label, selected.has(value))).join('')}</div>`
    ).join('') || '<p>No matching reactions.</p>';
    picker.querySelector('[data-reaction-count]').textContent = `${count} reactions`;
    results.scrollTop = 0;
    if (picker.querySelector(':popover-open')) positionPicker(picker);
  }

  function openPicker(picker) {
    if (picker.dataset.tab) return;
    const tools = window.HexiGridChatReactions;
    const selected = new Set([...picker.parentElement.querySelectorAll(':scope > [aria-pressed=true]')].map(button => button.dataset.reactEmoji));
    picker.dataset.tab = 'emoji';
    picker.querySelector('.chat-reaction-picker').innerHTML = `
      <div class="chat-reaction-quick" aria-label="Quick reactions">${tools.quickChatReactions.map(([emoji, label]) => reactionButton(emoji, label, selected.has(emoji))).join('')}</div>
      <div class="chat-reaction-tabs" aria-label="Reaction type">
        <button type="button" data-reaction-tab="emoji" aria-pressed="true">Emoji</button>
        <button type="button" data-reaction-tab="emotes" aria-pressed="false">Emotes</button>
      </div>
      <input type="search" data-reaction-search maxlength="80" aria-label="Search reactions" placeholder="Search emoji" autocomplete="off">
      <div class="chat-reaction-filters">
        <select data-reaction-category aria-label="Emoji category">${categories.map(([id, label]) => `<option value="${id}">${label}</option>`).join('')}</select>
        <select data-reaction-tone aria-label="Skin tone">${tones.map((label, index) => `<option value="${index}">${label}</option>`).join('')}</select>
      </div>
      <div data-reaction-count class="sr-only" role="status"></div>
      <div data-reaction-results class="chat-reaction-results" role="region" aria-label="Reactions" tabindex="0"></div>
      ${picker.dataset.invite ? `<button type="button" class="text-button" data-reaction-invite="${escapeHtml(picker.dataset.invite)}">Invite a reply</button>` : ''}`;
    showResults(picker);
  }

  function positionPicker(picker) {
    const panel = picker.querySelector('.chat-reaction-picker');
    const anchor = picker.querySelector('summary').getBoundingClientRect();
    const { width, height } = panel.getBoundingClientRect();
    const x = Math.max(8, Math.min(anchor.left, innerWidth - width - 8));
    const top = anchor.bottom + 6;
    const y = top + height <= innerHeight - 8 ? top : Math.max(8, anchor.top - height - 6);
    panel.style.left = `${x}px`;
    panel.style.top = `${y}px`;
  }

  async function update(control, emoji) {
    const room = activeRoom();
    const messageId = control.closest('[data-message-id]')?.dataset.messageId;
    const message = room?.messages.find(item => item.id === messageId);
    if (!message || room.archived || pending.has(messageId)) return;
    if (!window.HexiGridChatReactions.validChatReaction(emoji)) return notify('Choose one emoji or emote.', true);
    const selected = !(message.reactions || []).some(row => row.actor === 'owner' && row.emoji === emoji);
    pending.add(messageId);
    try {
      const result = await api(`/api/rooms/${encodeURIComponent(room.id)}/messages/${encodeURIComponent(messageId)}/reactions`,
        { method: 'PUT', body: JSON.stringify({ emoji, selected }) });
      const saved = state.data.rooms.find(item => item.id === room.id)?.messages.find(item => item.id === messageId);
      if (saved) saved.reactions = result.reactions;
      if (activeRoom()?.id === room.id) {
        renderRooms();
        document.querySelector(`#messageList [data-message-id="${CSS.escape(messageId)}"] [data-reaction-picker] summary`)?.focus({ preventScroll: true });
      }
    } catch (error) { notify(error.message, true); }
    finally { pending.delete(messageId); }
  }
  document.addEventListener('click', event => {
    const control = event.target.closest('[data-react-emoji], [data-reaction-invite], [data-reaction-tab]');
    for (const picker of document.querySelectorAll(`${selector}[open]`)) if (!picker.contains(event.target)) picker.open = false;
    if (!control) return;
    if (control.dataset.reactEmoji) {
      const picker = control.closest('[data-reaction-compose]');
      if (picker) {
        const input = document.getElementById('chatInput');
        if (!input.disabled && !input.readOnly) {
          input.setRangeText(control.dataset.reactEmoji, input.selectionStart, input.selectionEnd, 'end');
          input.dispatchEvent(new Event('input', { bubbles: true }));
          picker.open = false;
          input.focus();
        }
      } else void update(control, control.dataset.reactEmoji);
      return;
    }
    if (control.dataset.reactionTab) {
      const picker = control.closest(selector);
      picker.dataset.tab = control.dataset.reactionTab;
      for (const tab of picker.querySelectorAll('[data-reaction-tab]')) tab.setAttribute('aria-pressed', String(tab === control));
      picker.querySelector('.chat-reaction-filters').hidden = picker.dataset.tab === 'emotes';
      picker.querySelector('[data-reaction-search]').placeholder = picker.dataset.tab === 'emotes' ? 'Search emotes' : 'Search emoji';
      showResults(picker);
      return;
    }
    const room = activeRoom();
    const message = room?.messages.find(item => item.id === control.closest('[data-message-id]')?.dataset.messageId);
    if (!message || !room.agentIds.includes(message.agentId)) return;
    if (state.chatTurn) return notify('Wait for the current reply before inviting another.', true);
    control.closest(selector).open = false;
    const excerpt = message.content.slice(0, 600);
    void sendChat(event, {
      content: `I reacted ${control.dataset.reactionInvite} to your message:\n> ${excerpt.replaceAll('\n', '\n> ')}\n\nReply only if you have something to add.`,
      recipientId: message.agentId
    });
  });
  document.addEventListener('toggle', event => {
    const picker = event.target;
    if (!picker.matches?.(selector)) return;
    const panel = picker.querySelector('.chat-reaction-picker');
    if (picker.open) {
      openPicker(picker);
      if (!panel.matches(':popover-open')) panel.showPopover();
      positionPicker(picker);
    } else if (panel.matches(':popover-open')) panel.hidePopover();
  }, true);
  window.addEventListener('resize', () => {
    for (const picker of document.querySelectorAll(`${selector}[open]`)) positionPicker(picker);
  });
  document.addEventListener('input', event => {
    if (event.target.matches('[data-reaction-search]')) showResults(event.target.closest(selector));
  });
  document.addEventListener('change', event => {
    if (!event.target.matches('[data-reaction-category], [data-reaction-tone]')) return;
    const picker = event.target.closest(selector);
    if (event.target.matches('[data-reaction-category]')) picker.querySelector('[data-reaction-search]').value = '';
    showResults(picker);
  });
  document.addEventListener('keydown', event => {
    const picker = event.target.closest?.(selector+'[open]');
    if (!picker) return;
    if (event.key === 'Enter' && event.target.matches('[data-reaction-search]')) event.preventDefault();
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    picker.open = false;
    picker.querySelector('summary').focus();
  }, true);
  document.addEventListener('focusin', event => {
    for (const picker of document.querySelectorAll(`${selector}[open]`)) if (!picker.contains(event.target)) picker.open = false;
  });
  window.HexiGridChatReactionUI = Object.freeze({ markup });
})();
