(() => {
  const ownerOutlet = document.getElementById('embeddedBrowserOutlet');
  const chatOutlet = document.getElementById('chatBrowserOutlet');
  const panel = document.getElementById('chatBrowserPanel');
  const toggle = document.getElementById('chatBrowserToggle');
  const artifact = document.getElementById('chatBrowserArtifact');
  if (!ownerOutlet || !chatOutlet || !panel || !toggle || !artifact) return;
  const layout = panel.parentElement;
  const gate = document.getElementById('authGate');
  const ownerView = document.getElementById('view-browser');
  const restoreOwner = document.getElementById('ownerBrowserRestore');
  const ownerFullscreen = document.getElementById('ownerBrowserFullscreen');
  const chatFullscreen = document.getElementById('chatBrowserFullscreen');
  const owner = screen(ownerOutlet);
  const chat = screen(chatOutlet);
  new MutationObserver(() => { owner.resize(); chat.resize(); })
    .observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  let currentRoom = '';
  let requested = false;
  let ownerMinimized = false;
  let chatMinimized = false;
  let previousOwnerView = 'overview';
  let selectionRevision = 0;
  const shown = new Map();
  const standalonePhone = () => window.HexiGridAndroidProviderHttp && window.HexiGridStandalone?.isActive();
  const small = window.matchMedia('(max-width: 900px)');
  const inline = () => small.matches || standalonePhone();
  const webOnly = () => window.HexiGridStandalone?.isActive() && !standalonePhone();
  const browser = () => window.Capacitor?.Plugins?.HexiBrowser;
  let card, nativeOwner, fullCard = false, listeners;
  const cardMarkup = `<article class="chat-browser-card" aria-label="Browser">
    <div class="browser-card-heading"><span class="browser-card-icon" aria-hidden="true">↗</span>
      <div><strong>Browser</strong><span role="status">Opening…</span></div>
      <button type="button" aria-label="Dismiss browser card" data-dismiss-browser>×</button>
    </div>
    <button type="button" class="browser-card-open"><span class="browser-card-preview"></span><span>Open browser</span></button>
  </article>`;

  function mountCard(list = document.getElementById('messageList')) {
    const row = list?.querySelector('.chat-browser-card');
    if (!row || !card || card.room !== currentRoom) return;
    const ready = card.ready && !card.error;
    row.classList.toggle('is-ready', Boolean(ready));
    const newTab = webOnly();
    row.querySelector('.browser-card-icon').textContent = card.error ? '!' : ready && !newTab ? '✓' : '↗';
    row.querySelector('[role=status]').textContent = card.error || (newTab ? 'Your chat stays open here.' : ready ? card.site || 'Ready' : 'Opening…');
    const preview = row.querySelector('.browser-card-preview');
    const open = row.querySelector('.browser-card-open');
    open.lastElementChild.textContent = card.error ? 'Retry' : newTab ? 'Open new tab' : 'Open browser';
    preview.hidden = Boolean(card.error || newTab);
    if (card.image && !preview.hidden) {
      if (preview.firstChild !== card.image) preview.replaceChildren(card.image);
    }
    open.onclick = () => {
      if (!card || card.room !== currentRoom || !unlocked()) return;
      if (card.error) { startCard(card.after, true); return; }
      if (standalonePhone()) void openPhone(card, true);
      else if (webOnly()) openWebTab();
      else { fullCard = true; requested = true; render(); }
    };
    row.querySelector('[data-dismiss-browser]').onclick = dismissCard;
  }

  function unlocked() {
    return typeof state !== 'undefined' && state.data && (!gate || gate.classList.contains('hidden'));
  }
  function receivePreview(page) {
    if (!card || page.ticket !== card.ticket || !unlocked()) return;
    if (page.error) { card.error = page.error; mountCard(); return; }
    card.site = page.failed ? 'Page unavailable' : 'Ready · ' + (page.site || 'New tab');
    card.ready = true;
    if (page.image) {
      const image = new Image();
      image.alt = '';
      image.src = 'data:image/jpeg;base64,' + page.image;
      card.image = image;
    } else card.image = null;
    mountCard();
  }

  async function openPhone(target, expand) {
    const plugin = browser();
    try {
      if (!plugin) throw new Error('This Android build needs the HexiGrid browser update.');
      listeners ||= Promise.all([
        plugin.addListener('preview', receivePreview),
        plugin.addListener('returned', page => {
          if (nativeOwner?.ticket === page.ticket) {
            ownerMinimized = true;
            if (state.activeView === 'browser') showView(previousOwnerView);
          } else receivePreview(page);
        })
      ]);
      await listeners;
      if (!unlocked() || (target !== card && target !== nativeOwner)) return;
      const room = target.room ? Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
        new TextEncoder().encode(target.room))), byte => byte.toString(16).padStart(2, '0')).join('') : '';
      if (!unlocked() || (target !== card && target !== nativeOwner)) return;
      await plugin.prepare({ ticket: target.ticket, personal: target === nativeOwner, room, expand, theme: document.documentElement.dataset.theme,
        workspace: window.HexiGridBrowserVault?.phoneProfileScope?.() || 'temporary' });
      if (target === card) { card.ready = true; mountCard(); }
    } catch (e) {
      if (target === card) { card.error = e.message; mountCard(); }
      if (target === nativeOwner) {
        ownerOutlet.querySelector('[role=status]').textContent = e.message;
        ownerOutlet.querySelector('[role=status]').hidden = false;
      }
    }
  }

  function startCard(after, restart = false) {
    if (!unlocked() || !currentRoom || state.activeView !== 'room') return;
    if (restart) { chat.close(); releasePage(card); card = null; }
    card ||= { room: currentRoom, ticket: crypto.randomUUID(), html: cardMarkup, ready: webOnly() };
    card.after = after || '';
    requested = false;
    chatMinimized = false;
    fullCard = false;
    ++selectionRevision;
    render();
    renderRooms();
    const list = document.getElementById('messageList');
    list.scrollTop = list.scrollHeight;
    if (standalonePhone()) return openPhone(card, false);
  }
  function releasePage(target) {
    if (target && standalonePhone()) void browser()?.close({ ticket: target.ticket }).catch(() => {});
  }
  function dismissCard() {
    releasePage(card);
    card = null;
    fullCard = false;
    showArtifact();
    if (unlocked() && state.activeView === 'room') renderRooms();
  }
  function endSession() {
    // A dismissed page can still have cookies in the temporary Android profile.
    if (standalonePhone()) void browser()?.close({ endSession: true }).catch(() => {});
    card = nativeOwner = null;
    shown.clear();
    fullCard = requested = chatMinimized = ownerMinimized = false;
    ++selectionRevision;
    document.querySelector('.chat-browser-card')?.remove();
    chat.close();
    owner.close();
  }
  function ownerRequest(room, text, ownerId) {
    if (!inline() || room.id !== currentRoom || !unlocked()) return;
    const message = room.messages?.findLast(m => m.role === 'user');
    if (!message || (ownerId && message.id !== ownerId) || message.content?.trim() !== text.trim()) return;
    // This is the owner's shortcut to the same local UI as the browser button.
    // It opens no external address, runs no agent action and never parses model output.
    if (!/^(?:(?:can|could|will|would) you )?(?:please )?(?:open|show|bring up|launch)(?: me)? (?:up )?(?:(?:your|my|the|our|a) )?(?:(?:in[- ]app|hexos|chat|web) )?browser(?: in (?:the |this )?chat)?(?:,? please)?[?!.]*$/i.test(text.trim().replace(/\s+/g, ' '))) return;
    return startCard(message.id);
  }

  function openWebTab() {
    // A standalone web app cannot embed arbitrary cross-origin pages.
    window.open('https://www.google.com/', '_blank', 'noopener,noreferrer');
  }

  function screen(outlet) {
    const inChat = outlet === chatOutlet;
    const canvas = document.createElement('canvas');
    canvas.tabIndex = 0;
    canvas.setAttribute('aria-label', 'HexOS Browser display');
    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    outlet.append(canvas, status);
    const context = canvas.getContext('2d', { alpha: false });
    let socket, scope, dimensions, pending, drawing = false, viewWidth = 0, viewHeight = 0, revision = 0;
    let paused = false;

    const send = data => { if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(data)); };
    function resize() {
      const preview = inChat && card && !fullCard && inline();
      if (paused || socket?.readyState !== WebSocket.OPEN || (!preview && (!outlet.clientWidth || !outlet.clientHeight))) return;
      const width = preview ? 960 : Math.min(1680, Math.max(340, outlet.clientWidth));
      const height = preview ? 540 : Math.min(1080, Math.max(320, outlet.clientHeight));
      const theme = document.documentElement.dataset.theme;
      const key = `${width}x${height}/${theme}`;
      if (dimensions === key) return;
      dimensions = key;
      send({ type: 'resize', width, height, theme });
    }
    const size = new ResizeObserver(resize);
    async function draw(connection) {
      if (drawing || !pending) return;
      drawing = true;
      try {
        while (pending && socket === connection) {
          const frame = pending;
          pending = undefined;
          const header = new DataView(frame);
          const bitmap = await createImageBitmap(new Blob([frame.slice(4)], { type: 'image/jpeg' }));
          if (socket === connection) {
            viewWidth = header.getUint16(0);
            viewHeight = header.getUint16(2);
            if (canvas.width !== bitmap.width) canvas.width = bitmap.width;
            if (canvas.height !== bitmap.height) canvas.height = bitmap.height;
            context.drawImage(bitmap, 0, 0);
            status.hidden = true;
            if (inChat && card && !fullCard && inline()) {
              card.image ||= document.createElement('canvas');
              card.image.width = 560;
              card.image.height = 315;
              card.image.getContext('2d').drawImage(canvas, 0, 0, 560, 315);
              card.ready = true;
              card.error = '';
              mountCard();
              paused = true;
              send({ type: 'hide' });
            }
          }
          bitmap.close();
        }
      } catch { /* the next valid frame replaces the failed frame */ }
      finally {
        drawing = false;
        if (pending && socket) void draw(socket);
      }
    }
    function close() {
      revision++;
      const previous = socket;
      socket = scope = pending = dimensions = undefined;
      size.disconnect();
      if (previous) previous.close();
      viewWidth = viewHeight = 0;
      context.clearRect(0, 0, canvas.width, canvas.height);
      status.hidden = true;
    }
    function showError(message) {
      if (inChat && card && !fullCard) {
        card.error = message;
        mountCard();
        return;
      }
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'secondary-button';
      retry.textContent = 'Retry';
      retry.addEventListener('click', () => {
        const current = scope;
        close();
        void open(current);
      });
      status.replaceChildren(message + ' ', retry);
      status.hidden = false;
    }
    async function open(next, suspended = false) {
      if (scope === next) {
        if (paused === suspended) return;
        paused = suspended;
        dimensions = undefined;
        if (paused) send({ type: 'hide' });
        else resize();
        return;
      }
      close();
      if (!next) return;
      const run = revision;
      scope = next;
      paused = suspended;
      if (standalonePhone() || webOnly()) {
        if (standalonePhone()) {
          if (inChat) return;
          nativeOwner ||= { ticket: crypto.randomUUID() };
          status.textContent = 'Opening browser…';
          status.hidden = false;
          void openPhone(nativeOwner, true);
          return;
        }
        const open = document.createElement('button');
        open.className = 'primary-button';
        open.type = 'button';
        open.textContent = 'Open new tab';
        open.onclick = openWebTab;
        status.replaceChildren('Open a website in a new tab. Your workspace stays open here.', open);
        status.hidden = false;
        return;
      }
      const endpoint = '/api/embedded-browser/' + encodeURIComponent(next);
      status.textContent = 'Opening HexOS Browser…';
      status.hidden = false;
      let available;
      try { ({ available } = await api(endpoint)); }
      catch (error) {
        if (run === revision) showError(error.status === 404 ? 'The HexiGrid host needs the current browser update.' : error.message);
        return;
      }
      if (run !== revision) return;
      if (!available) { showError('HexOS Browser runtime is unavailable on this host.'); return; }
      const url = new URL(endpoint + '/screen', location.href);
      url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const connection = socket = new WebSocket(url);
      connection.binaryType = 'arraybuffer';
      connection.addEventListener('open', () => {
        if (connection !== socket) return;
        dimensions = undefined;
        size.observe(outlet);
        resize();
      });
      connection.addEventListener('message', event => {
        if (connection !== socket) return;
        if (typeof event.data === 'string') {
          const { error } = JSON.parse(event.data);
          if (error) showError(error);
        } else if (!paused && event.data.byteLength > 4) {
          pending = event.data;
          void draw(connection);
        }
      });
      connection.addEventListener('close', () => {
        if (connection !== socket) return;
        showError('Browser disconnected.');
      });
    }
    const modifiers = event => [
      ...(event.ctrlKey ? ['control'] : []), ...(event.shiftKey ? ['shift'] : []),
      ...(event.altKey ? ['alt'] : []), ...(event.metaKey ? ['meta'] : [])
    ];
    function pointer(event, type) {
      if (!viewWidth || !viewHeight) return;
      const rect = canvas.getBoundingClientRect();
      const clamp = (value, max) => Math.max(0, Math.min(max - 1, Math.round(value)));
      send({ type, x: clamp((event.clientX - rect.left) / rect.width * viewWidth, viewWidth),
        y: clamp((event.clientY - rect.top) / rect.height * viewHeight, viewHeight),
        button: ['left', 'middle', 'right'][event.button], clickCount: event.detail,
        modifiers: [...modifiers(event), ...(event.buttons & 1 ? ['leftButtonDown'] : []),
          ...(event.buttons & 2 ? ['rightButtonDown'] : []), ...(event.buttons & 4 ? ['middleButtonDown'] : [])],
        ...(type === 'mouseWheel' ? { deltaX: Math.round(-event.deltaX), deltaY: Math.round(-event.deltaY) } : {}) });
    }
    canvas.addEventListener('mousedown', event => { canvas.focus(); pointer(event, 'mouseDown'); event.preventDefault(); });
    canvas.addEventListener('mouseup', event => pointer(event, 'mouseUp'));
    let move;
    let moving = false;
    canvas.addEventListener('mousemove', event => {
      move = event;
      if (moving) return;
      moving = true;
      requestAnimationFrame(() => { moving = false; pointer(move, 'mouseMove'); });
    });
    canvas.addEventListener('wheel', event => { event.preventDefault(); pointer(event, 'mouseWheel'); }, { passive: false });
    canvas.addEventListener('contextmenu', event => event.preventDefault());
    const aliases = { ' ': 'Space', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right' };
    for (const type of ['keydown', 'keyup']) canvas.addEventListener(type, event => {
      if (event.key === 'Escape' && !event.ctrlKey) { canvas.blur(); return; }
      if (event.key === 'Tab' && event.altKey) return;
      if (event.key.toLowerCase() === 'v' && (event.ctrlKey || event.metaKey)) return;
      const keyCode = aliases[event.key] || event.key;
      event.preventDefault();
      const eventKeys = { key: event.key, code: event.code, virtualKey: event.keyCode, modifiers: modifiers(event) };
      send({ type: type === 'keydown' ? 'keyDown' : 'keyUp', keyCode, ...eventKeys });
      if (type === 'keydown' && event.key.length === 1 && !event.ctrlKey && !event.altKey && !event.metaKey) {
        send({ type: 'char', keyCode: event.key, ...eventKeys });
      }
    });
    canvas.addEventListener('paste', event => {
      const value = event.clipboardData?.getData('text/plain');
      if (!value) return;
      event.preventDefault();
      send({ type: 'text', text: value.slice(0, 4096) });
    });
    return { open, close, resize };
  }

  function render() {
    const view = typeof state === 'undefined' ? '' : state.activeView;
    const active = unlocked();
    if (!active && (card || nativeOwner || requested || chatMinimized || ownerMinimized)) endSession();
    const presenting = Boolean(active && view === 'room' && requested && currentRoom);
    const ownerOpen = Boolean(active && view === 'browser');
    if (ownerOpen) ownerMinimized = false;
    restoreOwner.hidden = !active || !ownerMinimized || Boolean(standalonePhone());
    ownerFullscreen.hidden = Boolean(standalonePhone() || webOnly());
    document.getElementById('ownerBrowserMinimize').hidden = ownerFullscreen.hidden;
    for (const outlet of [ownerOutlet, chatOutlet]) outlet.classList.toggle('web-tab-launcher', Boolean(webOnly()));
    if (standalonePhone() && !ownerOpen && !ownerMinimized && nativeOwner) {
      releasePage(nativeOwner);
      nativeOwner = null;
    }
    toggle.disabled = !currentRoom;
    toggle.setAttribute('aria-expanded', String(Boolean(presenting || card)));
    toggle.setAttribute('aria-controls', inline() ? 'messageList' : 'chatBrowserPanel');
    panel.hidden = !presenting;
    artifact.hidden = !layout.querySelector('.dimension-viewer');
    layout.classList.toggle('chat-browser-open', presenting && !fullCard);
    panel.classList.toggle('browser-card-expanded', fullCard && presenting);
    if (presenting && fullCard && !panel.classList.contains('browser-fullscreen')) setFullscreen(panel, chatFullscreen, true);
    if (!presenting) setFullscreen(panel, chatFullscreen, false);
    if (!ownerOpen) setFullscreen(ownerView, ownerFullscreen, false);
    const preview = card && !standalonePhone() && !webOnly() && view === 'room' && !fullCard && inline();
    const retainChat = active && Boolean(currentRoom) && (presenting || chatMinimized || preview);
    void chat.open(retainChat ? currentRoom : undefined, (!presenting && (!preview || card.ready)) || document.hidden);
    void owner.open(ownerOpen || (active && ownerMinimized && !standalonePhone()) ? 'owner' : undefined, !ownerOpen || document.hidden);
  }
  function showArtifact() { fullCard = requested = chatMinimized = false; ++selectionRevision; render(); }
  function setFullscreen(view, button, active) {
    if (active === view.classList.contains('browser-fullscreen')) return;
    view.classList.toggle('browser-fullscreen', active);
    if (active) {
      view.setAttribute('popover', 'manual');
      view.showPopover();
    } else {
      view.hidePopover();
      view.removeAttribute('popover');
    }
    button.setAttribute('aria-pressed', String(active));
    button.title = active ? 'Exit full screen' : 'Full screen';
    button.setAttribute('aria-label', button.title);
  }
  for (const [view, button] of [[ownerView, ownerFullscreen], [panel, chatFullscreen]]) {
    button.addEventListener('click', () => setFullscreen(view, button, !view.classList.contains('browser-fullscreen')));
  }
  window.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    const view = document.querySelector('.browser-fullscreen');
    if (!view) return;
    if (view === panel && fullCard) { event.preventDefault(); minimizeChat(); return; }
    const button = view === ownerView ? ownerFullscreen : chatFullscreen;
    setFullscreen(view, button, false);
    button.focus();
  });
  async function checkPresentation() {
    if (standalonePhone() || webOnly() || !currentRoom || !unlocked() || state.activeView !== 'room') return;
    const room = currentRoom, revision = selectionRevision;
    try {
      const { presentation } = await api('/api/embedded-browser/' + encodeURIComponent(room));
      if (presentation && shown.get(room) !== presentation && room === currentRoom && revision === selectionRevision) {
        shown.set(room, presentation);
        if (inline()) { startCard(activeRoom()?.messages?.at(-1)?.id, true); return; }
        chatMinimized = false;
        requested = true;
        render();
      }
    } catch { /* the browser can still be opened explicitly */ }
  }
  function minimizeChat() {
    if (fullCard && card) {
      fullCard = requested = false;
      card.ready = false;
      ++selectionRevision;
      render();
      chat.resize();
      document.querySelector('.browser-card-open')?.focus({ preventScroll: true });
      return;
    }
    chatMinimized = true;
    requested = false;
    ++selectionRevision;
    render();
    toggle.focus();
  }
  toggle.addEventListener('click', () => {
    if (inline()) { startCard(activeRoom()?.messages?.at(-1)?.id); return; }
    if (requested) { minimizeChat(); return; }
    ++selectionRevision;
    chatMinimized = false;
    requested = true;
    render();
  });
  artifact.addEventListener('click', () => { showArtifact(); layout.querySelector('.dimension-viewer button')?.focus(); });
  document.getElementById('chatBrowserMinimize').addEventListener('click', minimizeChat);
  document.getElementById('chatBrowserClose').addEventListener('click', () => {
    if (fullCard) { minimizeChat(); return; }
    showArtifact(); toggle.focus();
  });
  document.getElementById('ownerBrowserMinimize').addEventListener('click', () => {
    ownerMinimized = true;
    showView(previousOwnerView);
    render();
    restoreOwner.focus();
  });
  document.getElementById('ownerBrowserClose').addEventListener('click', () => {
    ownerMinimized = false;
    showView(previousOwnerView);
    render();
  });
  restoreOwner.addEventListener('click', () => showView('browser'));
  window.addEventListener('hexigrid:view-change', ({ detail }) => {
    if (detail.view === 'browser' && detail.previousView && detail.previousView !== 'browser') previousOwnerView = detail.previousView;
    requestAnimationFrame(render);
  });
  window.addEventListener('hexigrid:rendered', render);
  document.addEventListener('visibilitychange', render);
  window.addEventListener('pagehide', endSession);
  window.addEventListener('hexigrid:temporary-workspace-closed', endSession);
  small.addEventListener('change', () => {
    if (!unlocked() || state.activeView !== 'room' || standalonePhone()) return;
    if (inline() && requested) startCard(activeRoom()?.messages?.at(-1)?.id);
    else if (!inline() && card) { card = null; fullCard = false; requested = true; setFullscreen(panel, chatFullscreen, false); render(); renderRooms(); }
  });
  window.addEventListener('pageshow', render);
  if (gate) new MutationObserver(render).observe(gate, { attributes: true, attributeFilter: ['class'] });
  window.HexiGridEmbeddedBrowser = Object.freeze({ showArtifact, checkPresentation, ownerRequest, endSession, mountCard,
    cardFor: room => card && card.room === room ? { after: card.after, html: card.html } : null,
    openedFor: (room, id) => Boolean(card?.ready && !card.error && !webOnly() && card.room === room && id && card.after === id),
    roomChanged(room) {
      if (room === currentRoom) return;
      releasePage(card);
      card = null;
      currentRoom = room;
      showArtifact();
      if (room) void checkPresentation();
    }
  });
})();
