(() => {
  const ID = /^[a-z0-9][a-z0-9_-]{0,47}$/;
  let currentRequest = 0;

  function oldLibrary(kind) {
    const rows = JSON.parse(localStorage.getItem(`hexos.library.${kind}.v1`) || '[]');
    if (!Array.isArray(rows)) throw new Error('The saved guest library cannot be read.');
    return rows.filter(row => row && typeof row.id === 'string');
  }

  function exportLibrary() {
    const fileName = value => String(value || '').split(/[\\/]/).pop().slice(0, 255);
    const games = oldLibrary('games').map(row => ({
      id: row.id, title: row.title || '', target: row.target, fileName: fileName(row.path),
    }));
    const media = oldLibrary('media').map(row => ({
      id: row.id, title: row.title || '', artist: row.artist || '', album: row.album || '',
      summary: row.summary || '', fileName: fileName(row.path),
      seriesTitle: row.seriesTitle || '', year: row.year || '', metadataSource: row.metadataSource || '',
      metadataProvider: row.metadataProvider || '', artworkUrl: row.cover || '',
      seasons: Array.isArray(row.seasons) ? row.seasons : [],
      episodes: Array.isArray(row.episodes) ? row.episodes : [],
      sourceUrl: row.type === 'embed' ? String(row.url || '').replace('https://open.spotify.com/embed/', 'https://open.spotify.com/') : '',
    }));
    if (!games.length && !media.length) throw new Error('There are no saved Games or Media entries to export.');
    if (games.length + media.length > 2000) throw new Error('This library is too large for a single export.');
    window.HexOSBridge.saveEntertainmentLibrary({ format: 'hexigrid-entertainment-v1', games, media });
  }

  function mount(root) {
    if (!root || !window.HexOSBridge) return;
    root.innerHTML = `
      <details>
        <summary>Agent sandbox permissions</summary>
        <p>Give a guest agent access to its own sandbox terminal or to this account’s browser tabs. The guest terminal for you is in Start.</p>
        <form id="guestAgentAccess">
          <label>Agent identifier <input name="agent" aria-label="Agent identifier" autocomplete="off" maxlength="48" placeholder="e.g. studio-agent" required></label>
          <button class="btn" type="submit">Check access</button>
          <p class="guest-agent-status" role="status">Use the identifier your agent uses with HexOS.</p>
          <div class="guest-agent-grants" hidden>
            <div><button class="btn" type="button" data-capability="terminal"></button></div>
            <div><button class="btn" type="button" data-capability="browser"></button></div>
          </div>
        </form>
      </details>
      <details>
        <summary>Entertainment library</summary>
        <p>Games and Media are in HexiGrid’s Entertainment section. Export a copy of your old HexOS library to import there. Original files stay in this virtual machine.</p>
        <button class="btn" type="button" data-export-library>Export HexOS library</button>
        <p class="guest-library-status" role="status"></p>
      </details>`;
    const form = root.querySelector('form');
    const agent = form.elements.agent;
    const grants = form.querySelector('.guest-agent-grants');
    const status = form.querySelector('.guest-agent-status');
    const check = form.querySelector('[type=submit]');
    const send = (operation, capability) => {
      const value = agent.value.trim();
      if (!ID.test(value)) { status.textContent = 'Enter a lowercase identifier using letters, numbers, hyphens, or underscores.'; return; }
      form.dataset.request = String(++currentRequest);
      form.dataset.agent = value;
      check.disabled = true;
      grants.hidden = true;
      status.textContent = 'Checking guest permissions…';
      window.HexOSBridge.guestAgentAccess(operation, value, capability, form.dataset.request);
    };
    form.addEventListener('submit', event => { event.preventDefault(); send('status'); });
    agent.addEventListener('input', () => {
      form.dataset.request = '';
      status.textContent = 'Press Check access to load permissions for this agent.';
      check.disabled = false;
      grants.hidden = true;
    });
    grants.addEventListener('click', event => {
      const button = event.target.closest('[data-capability]');
      if (button) send(button.dataset.granted === 'true' ? 'revoke' : 'allow', button.dataset.capability);
    });
    root.querySelector('[data-export-library]').addEventListener('click', () => {
      const feedback = root.querySelector('.guest-library-status');
      feedback.textContent = '';
      try { exportLibrary(); }
      catch (error) { feedback.textContent = error.message; }
    });
  }

  window.addEventListener('hexos:guest-agent-access', ({ detail }) => {
    const form = document.getElementById('guestAgentAccess');
    if (!form || form.dataset.request !== detail.requestId) return;
    form.querySelector('[type=submit]').disabled = false;
    const status = form.querySelector('.guest-agent-status');
    if (detail.error) { status.textContent = detail.error; return; }
    const terminal = detail.grants?.terminal === true;
    const browser = typeof detail.grants?.browser === 'string' ? detail.grants.browser : '';
    const grants = form.querySelector('.guest-agent-grants');
    const [terminalButton, browserButton] = grants.querySelectorAll('[data-capability]');
    terminalButton.dataset.granted = String(terminal);
    terminalButton.textContent = terminal ? 'Revoke sandbox terminal' : 'Allow sandbox terminal';
    browserButton.dataset.granted = String(Boolean(browser));
    browserButton.textContent = browser ? 'Revoke browser tabs' : 'Allow browser tabs';
    grants.hidden = false;
    status.textContent = `${form.dataset.agent} · Sandbox terminal ${terminal ? 'allowed' : 'off'} · Browser tabs ${browser ? `allowed for ${browser}` : 'off'}`;
  });

  window.HexOSGuestTools = Object.freeze({ mount });
})();
