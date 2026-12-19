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

  function screen(outlet) {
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
      if (paused || socket?.readyState !== WebSocket.OPEN || !outlet.clientWidth || !outlet.clientHeight) return;
      const width = Math.min(1680, Math.max(340, outlet.clientWidth));
      const height = Math.min(1080, Math.max(320, outlet.clientHeight));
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
      if (standalonePhone()) {
        const inChat = outlet === chatOutlet;
        const controls = inChat ? 'chatBrowser' : 'ownerBrowser';
        document.getElementById(controls + 'Minimize').classList.add('hidden');
        document.getElementById(controls + 'Fullscreen').classList.add('hidden');
        outlet.innerHTML = `<div class="phone-host-note">
          <h3>Browse on your PC</h3>
          <p>Sign in as the workspace owner on your PC, then open Work → HexOS Browser.</p>
          <button type="button" class="secondary-button">${inChat ? 'Back to chat' : 'Go back'}</button>
        </div>`;
        outlet.querySelector('button').addEventListener('click', () => document.getElementById(controls + 'Close').click());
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
    const unlocked = typeof state !== 'undefined' && state.data && (!gate || gate.classList.contains('hidden'));
    const presenting = Boolean(unlocked && view === 'room' && requested && currentRoom);
    const ownerOpen = Boolean(unlocked && view === 'browser');
    if (ownerOpen) ownerMinimized = false;
    restoreOwner.hidden = !unlocked || !ownerMinimized;
    toggle.disabled = !currentRoom;
    toggle.setAttribute('aria-expanded', String(presenting));
    panel.hidden = !presenting;
    artifact.hidden = !layout.querySelector('.dimension-viewer');
    layout.classList.toggle('chat-browser-open', presenting);
    if (!presenting) setFullscreen(panel, chatFullscreen, false);
    if (!ownerOpen) setFullscreen(ownerView, ownerFullscreen, false);
    const retainChat = unlocked && Boolean(currentRoom) && (presenting || chatMinimized);
    void chat.open(retainChat ? currentRoom : undefined, !presenting || document.hidden);
    void owner.open(ownerOpen || (unlocked && ownerMinimized) ? 'owner' : undefined, !ownerOpen || document.hidden);
  }
  function showArtifact() { requested = chatMinimized = false; ++selectionRevision; render(); }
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
    const button = view === ownerView ? ownerFullscreen : chatFullscreen;
    setFullscreen(view, button, false);
    button.focus();
  });
  async function checkPresentation() {
    if (standalonePhone() || !currentRoom || typeof state === 'undefined' || state.activeView !== 'room') return;
    const room = currentRoom, revision = selectionRevision;
    try {
      const { presentation } = await api('/api/embedded-browser/' + encodeURIComponent(room));
      if (presentation && shown.get(room) !== presentation && room === currentRoom && revision === selectionRevision) {
        shown.set(room, presentation);
        chatMinimized = false;
        requested = true;
        render();
      }
    } catch { /* the browser can still be opened explicitly */ }
  }
  function minimizeChat() {
    chatMinimized = true;
    requested = false;
    ++selectionRevision;
    render();
    toggle.focus();
  }
  toggle.addEventListener('click', () => {
    if (requested) { minimizeChat(); return; }
    ++selectionRevision;
    chatMinimized = false;
    requested = true;
    render();
  });
  artifact.addEventListener('click', () => { showArtifact(); layout.querySelector('.dimension-viewer button')?.focus(); });
  document.getElementById('chatBrowserMinimize').addEventListener('click', minimizeChat);
  document.getElementById('chatBrowserClose').addEventListener('click', () => { showArtifact(); toggle.focus(); });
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
  window.addEventListener('pagehide', () => { chat.close(); owner.close(); });
  window.addEventListener('pageshow', render);
  if (gate) new MutationObserver(render).observe(gate, { attributes: true, attributeFilter: ['class'] });
  window.HexiGridEmbeddedBrowser = Object.freeze({ showArtifact, checkPresentation,
    roomChanged(room) { currentRoom = room; showArtifact(); if (room) void checkPresentation(); }
  });
})();
