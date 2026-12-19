(function installAndroidComputerWorkspaces(window, document) {
  'use strict';

  const storageKey = 'hexigrid.android.computers.v1';
  const labelLimit = 60;
  let computers = [];
  let workspaceComputers = [];
  let storageError = '';

  function normalizeComputerAddress(value) {
    // URL parsing alone silently collapses paths such as /pair/.. and strips tabs.
    if (typeof value !== 'string' || value.length > 2048 || !/^https:\/\/[^\s\\/?#@]+\/?$/i.test(value.trim())) {
      throw new Error('Enter the root HTTPS address without credentials, pairing codes or paths.');
    }
    let url;
    try { url = new URL(value.trim()); } catch { throw new Error('Enter a valid computer HTTPS address.'); }
    const host = url.hostname.toLowerCase().replace(/^\[|\]$|\.+$/g, '');
    const loopback = host === 'localhost' || host.endsWith('.localhost') || host === '::1'
      || host === '::' || host === '0.0.0.0' || /^127(?:\.\d{1,3}){3}$/.test(host)
      || /^::ffff:(?:7f[0-9a-f]{2}:[0-9a-f]{1,4}|0:0)$/.test(host);
    if (url.protocol !== 'https:' || !host || url.username || url.password || url.search || url.hash
      || !['', '/'].includes(url.pathname) || loopback || (url.port && (Number(url.port) < 1 || Number(url.port) > 65535))) {
      throw new Error('Use the computer’s root HTTPS address without a pairing code, query, or extra path.');
    }
    return `${url.origin}/`;
  }

  function cleanRecord(value) {
    const name = typeof value?.name === 'string' ? value.name.trim() : '';
    if (!name || name.length > labelLimit || /[\u0000-\u001f\u007f]/.test(name)) throw new Error('A saved computer name is invalid.');
    return { name, url: normalizeComputerAddress(value?.url) };
  }

  function readComputers() {
    let raw;
    try { raw = window.localStorage.getItem(storageKey); }
    catch { throw new Error('This phone cannot read its saved computer list.'); }
    if (!raw) return [];
    let entries;
    try { entries = JSON.parse(raw); } catch { throw new Error('The saved computer list is unreadable. No changes were made.'); }
    if (!Array.isArray(entries)) throw new Error('The saved computer list is unreadable. No changes were made.');
    try { return entries.map(cleanRecord); }
    catch { throw new Error('The saved computer list contains an invalid entry. No changes were made.'); }
  }

  try { computers = readComputers(); }
  catch (error) { storageError = error.message; }

  function persist(next) {
    if (storageError) throw new Error(storageError);
    try { window.localStorage.setItem(storageKey, JSON.stringify(next.map(({ name, url }) => ({ name, url })))); }
    catch { throw new Error('This phone could not save the computer list. Check available storage and try again.'); }
    computers = next;
  }

  // An encrypted directory entry is a shortcut. It never grants a browser session
  // or becomes a persistent bookmark on this phone.
  function updateWorkspaceComputers(entries) {
    const unique = new Map();
    for (const entry of Array.isArray(entries) ? entries : []) {
      if (typeof entry?.id !== 'string' || !entry.id.trim()) continue;
      try {
        const computer = cleanRecord(entry);
        if (entry.host === true) computer.host = true;
        unique.set(computer.url, computer);
      } catch { /* One unusable address must not hide the rest of the directory. */ }
    }
    workspaceComputers = [...unique.values()];
  }

  function list() {
    const local = new Set(computers.map(item => item.url));
    const hosts = new Set(workspaceComputers.filter(item => item.host).map(item => item.url));
    return [...computers, ...workspaceComputers.filter(item => !local.has(item.url))]
      .map(({ name, url }) => hosts.has(url) ? { name, url, host: true } : { name, url });
  }

  window.addEventListener?.('hexigrid:workspace-computers', event => updateWorkspaceComputers(event.detail?.computers));

  function add(nameValue, addressValue) {
    const name = typeof nameValue === 'string' ? nameValue.trim() : '';
    if (!name || name.length > labelLimit || /[\u0000-\u001f\u007f]/.test(name)) throw new Error(`Enter a computer name of 1–${labelLimit} characters.`);
    const url = normalizeComputerAddress(addressValue);
    if (computers.some((item) => item.url === url)) throw new Error('That computer address is already saved.');
    const next = [...computers, { name, url }];
    persist(next);
    return { name, url };
  }

  function remove(addressValue) {
    if (storageError) throw new Error(storageError);
    const url = normalizeComputerAddress(addressValue);
    const next = computers.filter((item) => item.url !== url);
    if (next.length === computers.length) return false;
    persist(next);
    return true;
  }

  async function open(addressValue, options = {}) {
    const url = normalizeComputerAddress(addressValue);
    const computer = list().find((item) => item.url === url);
    if (!computer) throw new Error('This address is not in your workspace or saved on this phone.');
    const plugin = window.Capacitor?.Plugins?.HexiGridComputersOpenUrl;
    if (typeof plugin?.open !== 'function') throw new Error('Android system browser opening is unavailable in this app version.');
    await plugin.open(options.virtualMachines === true
      ? { url: computer.url, virtualMachines: true }
      : { url: computer.url });
    return { name: computer.name, url: computer.url };
  }

  window.HexiGridAndroidComputers = Object.freeze({ list, add, remove, open, normalizeAddress: normalizeComputerAddress });

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  }

  function mount() {
    if (!document?.querySelector || document.querySelector('#androidComputerWorkspaces')) return;
    const card = document.querySelector('.network-card');
    const details = document.querySelector('#networkDetails');
    if (!card || !details) return;
    if (window.HexiGridWorkspaceComputers?.list) updateWorkspaceComputers(window.HexiGridWorkspaceComputers.list());

    const panel = document.createElement('section');
    panel.id = 'androidComputerWorkspaces';
    panel.className = 'android-computers';
    panel.setAttribute('aria-labelledby', 'androidComputersTitle');
    panel.innerHTML = `
      <h4 id="androidComputersTitle" tabindex="-1">Open a computer workspace</h4>
      <p class="panel-copy">Check the address before opening it in your browser. For Tailscale, join the same network as the computer. Sign in or enter the computer’s pairing code if asked.</p>
      <p class="panel-copy">If Android shows a certificate warning, stop and fix trust on the device.</p>
      <p class="android-computers-feedback" role="status" aria-live="polite"></p>
      <div class="android-computers-list network-details" aria-label="Available HexiGrid computers"></div>
      <form class="android-computers-form stack-form" novalidate>
        <label>Computer name<input name="computerName" maxlength="${labelLimit}" autocomplete="off" required></label>
        <label>Computer HTTPS address<input name="computerAddress" type="url" inputmode="url" autocomplete="url" placeholder="https://pc.tailnet.ts.net/" required></label>
        <button class="secondary-button" type="submit">Save on this phone</button>
      </form>
      <small class="android-computers-privacy">Saved names and addresses stay on this phone after sign-out. Pairing codes and session credentials are never saved in this list.</small>`;
    details.after(panel);
    document.querySelector('#vmAndroidRemote [data-view="setup"]')?.addEventListener('click', () => {
      window.requestAnimationFrame(() => {
        panel.querySelector('h4').focus({ preventScroll: true });
        panel.scrollIntoView({ block: 'start' });
      });
    });

    const form = panel.querySelector('.android-computers-form');
    const nameField = form.elements.namedItem('computerName');
    const addressField = form.elements.namedItem('computerAddress');
    const feedback = panel.querySelector('.android-computers-feedback');
    const listNode = panel.querySelector('.android-computers-list');
    const setFeedback = (message, isError = false) => {
      feedback.textContent = message;
      feedback.classList.toggle('error', isError);
    };

    function renderList() {
      const items = list();
      if (storageError) setFeedback(storageError, true);
      listNode.innerHTML = items.length ? items.map((item, index) => `
        <article class="android-computer-row network-url">
          <div><strong><bdi>${escapeHtml(item.name)}</bdi></strong> · ${item.host ? 'Always-on host' : index < computers.length ? 'On this phone' : 'Synced workspace'}</div>
          <div><code>${escapeHtml(item.url)}</code></div>
          <div class="android-computer-actions row-actions">
            <button class="secondary-button" type="button" data-computer-action="open" data-computer-url="${escapeHtml(item.url)}">Open in browser</button>
            ${index < computers.length ? `<button class="text-button" type="button" data-computer-action="remove" data-computer-url="${escapeHtml(item.url)}" aria-label="Remove ${escapeHtml(item.name)}">Remove</button>` : ''}
          </div>
        </article>`).join('') : '<p class="android-computers-empty">No computers available. Add a computer by HTTPS address below.</p>';
    }

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      try {
        const saved = add(nameField.value, addressField.value);
        nameField.value = '';
        addressField.value = '';
        renderList();
        setFeedback(`${saved.name} saved on this phone.`);
      } catch (error) { setFeedback(error.message, true); }
    });

    listNode.addEventListener('click', async (event) => {
      const button = event.target.closest?.('button[data-computer-action]');
      if (!button || !listNode.contains(button)) return;
      const computer = list().find(item => item.url === button.dataset.computerUrl);
      if (!computer) return;
      if (button.dataset.computerAction === 'remove') {
        try { remove(computer.url); renderList(); setFeedback(`${computer.name} removed from this phone.`); }
        catch (error) { setFeedback(error.message, true); }
        return;
      }
      if (button.dataset.computerAction === 'open') {
        button.disabled = true;
        try {
          await open(computer.url);
          setFeedback('Opening in Android’s system browser.');
        } catch (error) { setFeedback(error.message, true); }
        finally { button.disabled = false; }
      }
    });

    window.addEventListener('hexigrid:workspace-computers', () => {
      setFeedback('');
      renderList();
    });
    renderList();
  }

  if (document?.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount, { once: true });
  else mount();
  window.addEventListener?.('hexigrid:rendered', mount);
})(window, document);
