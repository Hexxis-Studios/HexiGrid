(() => {
  const root = document.querySelector('[data-hexikeys-app]');
  if (!root) return;

  const base = '/api/addons/hexikeys';
  const standalone = () => window.HexiGridStandalone?.isActive?.() === true;
  let deviceVault, viewEpoch = 0, choosingFile = false;
  function clearPrivateView() {
    viewEpoch++;
    choosingFile = false;
    state.items = []; state.references = []; state.captures = [];
    state.selected = null; state.captureId = null; state.screen = 'vault'; state.search = '';
    state.revealed.clear();
    state.status = null;
    say('');
    root.replaceChildren();
  }
  function endDeviceVault() {
    if (!deviceVault && !standalone()) return;
    const active = deviceVault;
    deviceVault = null;
    vaultStatusPending = null;
    if (active) active.lock();
    else clearPrivateView();
  }
  const categories = ['Password', 'API key', 'Token', 'Recovery phrase', 'Backup codes', 'License key', 'Secure note', 'Screenshot OCR', 'Other'];
  const state = { status: null, items: [], references: [], captures: [], selected: null, screen: 'vault', search: '', revealed: new Set(), captureId: null, message: '', error: false };
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  const csrfToken = () => {
    const raw = document.cookie.split(';').map(value => value.trim()).find(value => value.startsWith('hexigrid_csrf='))?.slice(14) || '';
    try { return decodeURIComponent(raw); } catch { return ''; }
  };
  async function api(route = '', { method = 'GET', body, raw = false } = {}) {
    if (standalone()) {
      const epoch = viewEpoch;
      const { createDeviceHexiKeys } = await import('/device-hexikeys.mjs');
      if (epoch !== viewEpoch || !root.closest('#view-hexikeys.active-view')) throw new Error('Reopen HexiKeys first.');
      deviceVault ??= createDeviceHexiKeys(window.HexiGridStandalone.keysStorage(), window.HexiGridBrowserCrypto, () => {
        const configured = state.status?.vault?.configured;
        const temporary = state.status?.vault?.temporary;
        clearPrivateView();
        if (deviceVault && configured && root.closest('#view-hexikeys.active-view')) {
          state.status = { vault: { configured:true, unlocked:false, temporary } };
          render();
        }
      });
      const value = await deviceVault.request(route, { method, body });
      if (viewEpoch !== epoch && route !== 'lock') throw new Error('Reopen HexiKeys first.');
      return value;
    }
    const response = await fetch(`${base}${route ? `/${route}` : ''}`, {
      method, credentials: 'same-origin', cache: 'no-store',
      headers: { accept: raw ? '*/*' : 'application/json', ...(body !== undefined ? { 'content-type': 'application/json', 'x-hexigrid-csrf': csrfToken() } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (raw) {
      if (!response.ok) {
        let detail = {};
        try { detail = await response.json(); } catch {}
        throw new Error(detail.error || 'The encrypted backup could not be downloaded.');
      }
      return response.blob();
    }
    let result = {};
    try { result = await response.json(); } catch { throw new Error('HexiKeys returned an unreadable response.'); }
    if (!response.ok) {
      const error = new Error(result.error || 'HexiKeys could not complete that action.');
      error.approvalRequired = result.approvalRequired === true;
      throw error;
    }
    return result;
  }
  function say(message, error = false) { state.message = message; state.error = error; }
  function button(action, label, kind = 'secondary-button', extra = '') {
    return `<button type="button" class="${kind}" data-hk="${action}" ${extra}>${label}</button>`;
  }
  function renderGate() {
    const configured = state.status?.vault?.configured === true;
    root.innerHTML = `<div class="hexikeys-top"><div><div class="eyebrow">PRIVATE VAULT</div><h2>HexiKeys</h2></div><span class="hexikeys-device">Encrypted on this device</span></div>
      <div class="hexikeys-gate"><div class="hexikeys-gate-mark" aria-hidden="true">◇</div>
      <h3>${configured ? 'Unlock your vault' : 'Create your vault'}</h3>
      ${state.status.vault.temporary ? '<p>Shared device. This vault disappears when you leave the workspace. Save an encrypted backup before signing out.</p>' : ''}
      <p>${configured ? 'Enter the master password for the existing HexiKeys vault on this device.' : 'Create a master password. HexiGrid cannot recover it.'}</p>
      <form data-hk-form="${configured ? 'unlock' : 'setup'}" class="hexikeys-gate-form">
        <label>Master password<input name="password" type="password" autocomplete="${configured ? 'current-password' : 'new-password'}" required minlength="${configured ? '1' : '12'}" maxlength="4096"></label>
        ${configured ? '' : '<label>Confirm master password<input name="confirmation" type="password" autocomplete="new-password" required minlength="12" maxlength="4096"></label>'}
        <button class="primary-button" type="submit">${configured ? 'Unlock' : 'Create encrypted vault'}</button>
      </form><p class="hexikeys-feedback ${state.error ? 'is-error' : ''}" role="status" aria-live="polite">${escape(state.message)}</p></div>`;
  }
  function renderList() {
    const query = state.search.trim().toLocaleLowerCase();
    const items = state.items.filter(item => `${item.title} ${item.category} ${item.purpose}`.toLocaleLowerCase().includes(query));
    return `<aside class="hexikeys-list" aria-label="Vault items"><div class="hexikeys-list-head"><strong>Items <span class="hexikeys-count">${state.items.length}</span></strong>${button('new', '+', 'ghost-button hexikeys-add', 'aria-label="New vault item" title="New vault item"')}</div>
      <div class="hexikeys-item-list">${items.length ? items.map(item => `<button type="button" class="hexikeys-item ${state.selected?.id === item.id && state.screen === 'vault' ? 'is-selected' : ''}" data-hk-open="${escape(item.id)}"><strong>${escape(item.title)}</strong><span>${escape(item.category)}</span></button>`).join('') : `<div class="hexikeys-list-empty">${query ? 'No matching items.' : 'No saved items yet.'}</div>`}</div></aside>`;
  }
  function renderFields(item) {
    if (!item.fields?.length) return '<p class="hexikeys-empty-note">This item has no fields yet.</p>';
    return item.fields.map((field, index) => {
      const revealed = state.revealed.has(index);
      const content = field.secret ? (revealed ? escape(field.value) : '••••••••••••') : escape(field.value || '—');
      return `<div class="hexikeys-value-row"><div><span class="hexikeys-field-label">${escape(field.label)}</span><div class="hexikeys-value ${field.secret && revealed ? 'is-revealed' : ''}">${content}</div></div>
        <div class="hexikeys-value-actions">${field.secret ? button(`reveal:${index}`, revealed ? 'Hide' : 'Reveal', 'ghost-button') : ''}${button(`copy:${index}`, 'Copy', 'ghost-button')}</div></div>`;
    }).join('');
  }
  function renderDetail() {
    if (state.screen === 'editor') return renderEditor();
    if (state.screen === 'share') return renderShare();
    if (state.screen === 'password') return renderPasswordForm();
    const item = state.selected;
    if (!item) return `<div class="hexikeys-detail hexikeys-empty"><div class="hexikeys-empty-mark" aria-hidden="true">◇</div><h3>Your vault</h3><p>Select an item or create one.</p>${button('new', 'New item', 'primary-button')}</div>`;
    return `<div class="hexikeys-detail"><div class="hexikeys-detail-head"><div><span class="eyebrow">${escape(item.category)}</span><h3>${escape(item.title)}</h3>${item.purpose ? `<p>${escape(item.purpose)}</p>` : ''}</div><div class="hexikeys-actions">${button('edit', 'Edit')}${standalone() ? '' : button('share', 'Share a field')}${button('delete', 'Delete', 'ghost-button')}</div></div>
      <div class="hexikeys-values">${renderFields(item)}</div><div class="hexikeys-updated">${item.updated ? `Updated ${escape(item.updated.replace('T', ' '))}` : ''}</div></div>`;
  }
  function renderEditor() {
    const item = state.selected || { title: '', category: 'Password', purpose: '', fields: [{ label: 'Password', value: '', secret: true }] };
    return `<div class="hexikeys-detail"><form data-hk-form="save" class="hexikeys-editor">
      <div class="hexikeys-detail-head"><div><span class="eyebrow">${item.id ? 'EDIT ITEM' : 'NEW ITEM'}</span><h3>${item.id ? 'Edit item' : 'New item'}</h3></div>${button('cancel-edit', 'Cancel', 'ghost-button')}</div>
      <input type="hidden" name="id" value="${escape(item.id || '')}">
      <label>Item name<input name="title" required maxlength="120" value="${escape(item.title)}" autocomplete="off"></label>
      <label>Category<select name="category">${categories.map(category => `<option ${item.category === category ? 'selected' : ''}>${escape(category)}</option>`).join('')}</select></label>
      <label>Notes<textarea name="purpose" maxlength="2000" rows="3">${escape(item.purpose || '')}</textarea></label>
      <div class="hexikeys-field-head"><strong>Fields</strong>${button('add-field', 'Add field', 'ghost-button')}</div>
      <div class="hexikeys-edit-fields">${(item.fields || []).map(field => fieldEditor(field)).join('')}</div>
      <div class="hexikeys-editor-actions"><button class="primary-button" type="submit">Save to encrypted vault</button></div>
      <p class="hexikeys-feedback ${state.error ? 'is-error' : ''}" role="status">${escape(state.message)}</p>
    </form></div>`;
  }
  function fieldEditor(field = {}) {
    const privateField = field.secret !== false;
    return `<div class="hexikeys-edit-field" data-hk-field-row><input type="hidden" data-field-id value="${escape(field.id || '')}">
      <label>Label<input data-field-label maxlength="128" value="${escape(field.label || '')}" placeholder="Password or username"></label>
      <label>Value<div class="hexikeys-secret-input"><input data-field-value type="${privateField ? 'password' : 'text'}" value="${escape(field.value || '')}" autocomplete="off" spellcheck="false"><label class="hexikeys-private"><input data-field-private type="checkbox" ${privateField ? 'checked' : ''}> Private</label></div></label>
      <div class="hexikeys-field-actions">${button('generate', 'Generate', 'ghost-button')}${button('remove-field', 'Remove field', 'ghost-button')}</div></div>`;
  }
  function renderShare() {
    const item = state.selected;
    const fields = item?.fields || [];
    return `<div class="hexikeys-detail"><form data-hk-form="share" class="hexikeys-share-form"><div class="hexikeys-detail-head"><div><span class="eyebrow">SCOPED ACCESS</span><h3>Share one field</h3><p>The vault keeps the value. HexiGrid gives the connector a limited reference.</p></div>${button('cancel-share', 'Cancel', 'ghost-button')}</div>
      <label>Field<select name="fieldIndex" required>${fields.map((field, index) => `<option value="${index}">${escape(field.label)}</option>`).join('')}</select></label>
      <label>Scope recipe<textarea name="recipe" rows="8" required spellcheck="false" placeholder="Paste the scope recipe from the plugin's HexiKeys action."></textarea></label>
      <div class="hexikeys-share-limits"><label>Maximum uses<input name="maxUses" type="number" min="1" max="1000" value="1" required></label><label>Expires in hours<input name="expiresHours" type="number" min="1" max="720" value="24" required></label></div>
      <p class="hexikeys-feedback ${state.error ? 'is-error' : ''}" role="status">${escape(state.message)}</p><button class="primary-button" type="submit">Review and create reference</button>
      <p class="hexikeys-hint">The recipe limits the destination, path, methods, and header. Never paste a credential value here.</p></form>${renderReferences()}</div>`;
  }
  function renderReferences() {
    if (!state.references.length) return '<section class="hexikeys-references"><h4>Active references</h4><p>No field references have been created.</p></section>';
    return `<section class="hexikeys-references"><h4>Field references</h4>${state.references.map(ref => `<div class="hexikeys-reference"><div><strong>${escape(ref.itemName)} · ${escape(ref.fieldLabel)}</strong><span>${escape(ref.connectorId)} / ${escape(ref.capabilityId)} · ${escape(ref.origin)}${escape(ref.pathPrefix)}</span><small>${ref.uses}/${ref.maxUses} uses · ${ref.revoked ? 'Revoked' : ref.expiresAt * 1000 <= Date.now() ? 'Expired' : `Expires ${new Date(ref.expiresAt * 1000).toLocaleString()}`}</small></div>${ref.revoked ? '' : button(`revoke:${ref.id}`, 'Revoke', 'ghost-button')}</div>`).join('')}</section>`;
  }
  function renderPasswordForm() {
    return `<div class="hexikeys-detail"><form data-hk-form="password" class="hexikeys-editor"><div class="hexikeys-detail-head"><div><span class="eyebrow">VAULT SECURITY</span><h3>Change master password</h3></div>${button('cancel-password', 'Cancel', 'ghost-button')}</div>
      <label>Current password<input name="currentPassword" type="password" autocomplete="current-password" required></label><label>New password<input name="newPassword" type="password" autocomplete="new-password" minlength="12" required></label><label>Confirm new password<input name="confirmation" type="password" autocomplete="new-password" minlength="12" required></label><p class="hexikeys-feedback ${state.error ? 'is-error' : ''}" role="status">${escape(state.message)}</p><button class="primary-button" type="submit">Change password</button></form></div>`;
  }
  function renderCaptureRequests() {
    if (!state.captures.length) return '';
    return `<section class="hexikeys-capture-queue"><div class="hexikeys-section-title"><h3>Requests from agents</h3><span>${state.captures.length}</span></div>${state.captures.map(request => `<article class="hexikeys-capture"><div><strong>${escape(request.title)}</strong><span>${escape(request.category)} · ${escape(request.fieldLabel)} · ${escape(request.requestedBy)}</span><small>Expires ${new Date(request.expiresAt * 1000).toLocaleTimeString()}</small></div>${button(`capture:${request.requestId}`, 'Create item')}${button(`dismiss:${request.requestId}`, 'Dismiss', 'ghost-button')}</article>`).join('')}</section>`;
  }
  function renderVault() {
    root.innerHTML = `<div class="hexikeys-top"><div><div class="eyebrow">PRIVATE VAULT</div><h2>HexiKeys</h2></div><div class="hexikeys-top-actions"><span class="hexikeys-device"><i></i> Unlocked on this device</span>${button('lock', 'Lock vault', 'ghost-button')}</div></div>
      <div class="hexikeys-toolbar"><label class="hexikeys-search"><span class="sr-only">Search vault items</span><input type="search" data-hk-search placeholder="Search items" value="${escape(state.search)}"></label>
        ${button('new', 'New item', 'primary-button')}${button('backup', 'Encrypted backup')}${button('restore', 'Restore backup')}${button('password', 'Change password', 'ghost-button')}</div>
      ${state.message ? `<p class="hexikeys-feedback ${state.error ? 'is-error' : ''}" role="status" aria-live="polite">${escape(state.message)}</p>` : ''}
      <div class="hexikeys-workspace">${renderList()}${renderDetail()}</div>${renderCaptureRequests()}`;
  }
  function ensureRestoreInput() {
    if (!root.querySelector('[data-hk-restore-file]')) root.insertAdjacentHTML('beforeend', '<input data-hk-restore-file type="file" accept=".hexikeys,.dat,.bak,application/json" hidden>');
  }
  function showDetail() {
    if (window.matchMedia?.('(max-width: 760px)').matches)
      root.querySelector('.hexikeys-detail')?.scrollIntoView({ block:'nearest' });
  }
  function render() {
    if (!state.status) {
      root.innerHTML = state.error
        ? `<div class="hexikeys-loading"><p role="status">${escape(state.message)}</p>${button('retry-status', 'Retry vault status')}</div>`
        : '<div class="hexikeys-loading" role="status">Checking vault status…</div>';
      ensureRestoreInput();
      return;
    }
    if (!state.status.vault?.unlocked) renderGate();
    else renderVault();
    ensureRestoreInput();
  }
  async function refresh({ keepSelection = true } = {}) {
    const oldId = keepSelection ? state.selected?.id : null;
    const status = await api();
    if (typeof status.vault?.configured !== 'boolean' || typeof status.vault?.unlocked !== 'boolean') {
      throw new Error('Vault status is unavailable.');
    }
    state.status = status;
    state.message = '';
    state.error = false;
    if (status.vault?.unlocked) {
      const [items, references = {}, captures = {}] = await Promise.all(standalone()
        ? [api('items')] : [api('items'), api('references'), api('capture-requests')]);
      state.items = items.items || [];
      state.references = references.references || [];
      state.captures = captures.requests || [];
      if (oldId && state.items.some(item => item.id === oldId)) state.selected = (await api(`items/${encodeURIComponent(oldId)}`)).item;
      else if (state.selected && !state.items.some(item => item.id === state.selected.id)) state.selected = null;
    } else {
      state.items = []; state.references = []; state.captures = []; state.selected = null; state.revealed.clear(); state.screen = 'vault';
    }
    render();
  }
  let vaultStatusPending = null;
  function checkVaultStatus() {
    if (vaultStatusPending) return vaultStatusPending;
    if (state.status?.vault?.unlocked) return;
    say('');
    if (!state.status) render();
    const epoch = viewEpoch;
    const pending = refresh({ keepSelection: false }).catch(() => {
      if (epoch !== viewEpoch) return;
      state.status = null;
      say('Couldn’t check vault status. Try again.', true);
      render();
    }).finally(() => { if (pending === vaultStatusPending) vaultStatusPending = null; });
    vaultStatusPending = pending;
    return vaultStatusPending;
  }
  function readForm(form) { return Object.fromEntries(new FormData(form).entries()); }
  async function confirmAction(options) {
    if (typeof window.hexigridModal === 'function') return Boolean(await window.hexigridModal(options));
    return window.confirm(`${options.title}\n\n${options.message}`);
  }
  function itemFromEditor(form) {
    const fields = [...form.querySelectorAll('[data-hk-field-row]')].map(row => ({
      id: row.querySelector('[data-field-id]')?.value || undefined,
      label: row.querySelector('[data-field-label]')?.value || '',
      value: row.querySelector('[data-field-value]')?.value || '',
      secret: row.querySelector('[data-field-private]')?.checked === true,
    }));
    return { id: form.elements.id.value || undefined, title: form.elements.title.value.trim(), category: form.elements.category.value,
      purpose: form.elements.purpose.value, fields };
  }
  function addFieldRow() {
    root.querySelector('.hexikeys-edit-fields')?.insertAdjacentHTML('beforeend', fieldEditor({ label: '', value: '', secret: true }));
  }
  async function submitForm(form) {
    const action = form.dataset.hkForm;
    try {
      if (action === 'setup' || action === 'unlock') {
        const values = readForm(form);
        const result = await api(action, { method: 'POST', body: values });
        state.status = { ...(state.status || {}), vault: result.vault };
        say(action === 'setup' ? 'Encrypted vault created.' : result.vault?.migrated ? 'Vault unlocked and safely upgraded. The original encrypted file is preserved.' : 'Vault unlocked.');
        state.error = false;
        await refresh({ keepSelection: false });
        return;
      }
      if (action === 'save') {
        const item = itemFromEditor(form);
        if (!item.title || !item.fields.some(field => field.label.trim() || field.value)) throw new Error('Add an item name and at least one field.');
        const saved = await api('items', { method: 'POST', body: item });
        const loaded = await api(`items/${encodeURIComponent(saved.id)}`);
        state.selected = loaded.item; state.screen = 'vault'; state.revealed.clear(); state.captureId = null;
        if (form.dataset.captureId) await api(`capture-requests/${form.dataset.captureId}/dismiss`, { method: 'POST', body: {} });
        say('Saved in the encrypted vault.'); await refresh(); return;
      }
      if (action === 'share') {
        const values = readForm(form);
        let recipe;
        try { recipe = JSON.parse(values.recipe); } catch { throw new Error('Paste the JSON scope recipe from the plugin action.'); }
        const expected = ['capabilityId', 'connectorId', 'header', 'methods', 'origin', 'pathPrefix', 'prefix', 'taskId'];
        if (!recipe || typeof recipe !== 'object' || expected.some(key => !Object.hasOwn(recipe, key))) throw new Error('The scope recipe is missing required destination details.');
        const fieldIndex = Number(values.fieldIndex), maxUses = Number(values.maxUses), expiresHours = Number(values.expiresHours);
        const field = state.selected?.fields?.[fieldIndex];
        if (!field?.value) throw new Error('Choose a field that has a saved value.');
        const scope = { entryId: state.selected.id, fieldIndex, connectorId: recipe.connectorId, capabilityId: recipe.capabilityId,
          taskId: recipe.taskId, origin: recipe.origin, pathPrefix: recipe.pathPrefix, methods: recipe.methods,
          header: recipe.header, prefix: recipe.prefix, maxUses, expiresAt: Math.floor(Date.now() / 1000) + expiresHours * 3600 };
        const accepted = await confirmAction({ title: 'Create this field reference?', message: `${field.label} from “${state.selected.title}”\n\n${scope.connectorId} · ${scope.capabilityId}\n${scope.origin}${scope.pathPrefix}\nMethods: ${scope.methods.join(', ')} · Uses: ${maxUses} · Expires in ${expiresHours} hours\n\nThe value stays in the encrypted vault. The reference authorizes only this scope.`, accept: 'Create reference', danger: true });
        if (!accepted) return;
        const result = await api('references', { method: 'POST', body: { ...scope, approved: true } });
        state.screen = 'vault'; say(`Reference created: ${result.grantId}. Copy this ID into the plugin connection.`);
        await refresh(); return;
      }
      if (action === 'password') {
        const values = readForm(form);
        await api('password', { method: 'POST', body: values });
        state.screen = 'vault'; say('Master password changed.'); await refresh(); return;
      }
    } catch (error) {
      say(error.message, true);
      const feedback = root.querySelector('.hexikeys-feedback');
      if (form.isConnected && feedback) {
        feedback.textContent = state.message;
        feedback.classList.add('is-error');
      } else render();
    }
  }
  async function downloadBackup() {
    const blob = await api('backup', { method: 'POST', body: {}, raw: true });
    if (standalone() && window.HexiGridAndroidWorkspace?.saveEncryptedBackup) {
      const epoch = viewEpoch;
      choosingFile = true;
      try {
        const saved = await window.HexiGridAndroidWorkspace.saveEncryptedBackup(blob, () => epoch === viewEpoch && state.status?.vault?.unlocked);
        if (saved) say('Encrypted backup saved. It still requires your master password.');
      } finally { choosingFile = false; }
      return;
    }
    const url = URL.createObjectURL(blob), anchor = document.createElement('a');
    anchor.href = url; anchor.download = 'hexikeys-backup.hexikeys'; anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    say('Encrypted backup downloaded. It still requires your master password.');
  }
  async function restoreBackup() {
    const fileInput = root.querySelector('[data-hk-restore-file]');
    if (!fileInput) return;
    choosingFile = true;
    fileInput.addEventListener('cancel', () => { choosingFile = false; }, { once:true });
    fileInput.click();
  }
  async function processRestore(file) {
    if (!file.size || file.size > 91 * 1024 * 1024) throw new Error('Choose a valid encrypted HexiKeys backup.');
    const password = await window.hexigridModal?.({ title: 'Restore encrypted vault', message: `Replace the current vault with “${file.name}”? The backup stays encrypted and must be unlocked with its own master password.`, accept: 'Restore vault', danger: true, fields: [{ label: 'Backup master password', type: 'password', required: true }] });
    if (!password) return;
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (standalone()) {
      await api('restore', { method:'POST', body:{ backup:bytes, password:password[0] } });
      state.selected = null; state.screen = 'vault'; state.revealed.clear();
      await refresh({ keepSelection:false });
      say('Encrypted backup restored.'); render(); return;
    }
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    const backup = btoa(binary);
    await api('restore', { method: 'POST', body: { backup, password: password[0] } });
    state.selected = null; state.screen = 'vault'; say('Encrypted backup restored.'); await refresh({ keepSelection: false });
  }

  root.addEventListener('submit', event => {
    const form = event.target.closest('[data-hk-form]');
    if (!form) return;
    event.preventDefault();
    if (form.dataset.saving) return;
    form.dataset.saving = 'true';
    const submit = form.querySelector('[type="submit"]');
    if (submit) submit.disabled = true;
    submitForm(form).finally(() => { delete form.dataset.saving; if (submit) submit.disabled = false; });
  });
  root.addEventListener('input', event => {
    if (event.target.matches('[data-hk-search]')) { state.search = event.target.value; render(); const input = root.querySelector('[data-hk-search]'); input?.focus(); input?.setSelectionRange(state.search.length, state.search.length); }
  });
  root.addEventListener('change', event => {
    if (event.target.matches('[data-hk-restore-file]')) choosingFile = false;
    const input = event.target.closest('[data-field-private]');
    if (input) { const value = input.closest('[data-hk-field-row]')?.querySelector('[data-field-value]'); if (value) value.type = input.checked ? 'password' : 'text'; }
    const file = event.target.closest('[data-hk-restore-file]')?.files?.[0];
    if (file) processRestore(file).catch(error => { say(error.message, true); render(); });
  });
  root.addEventListener('click', async event => {
    const openButton = event.target.closest('[data-hk-open]');
    if (openButton) {
      try { state.selected = (await api(`items/${encodeURIComponent(openButton.dataset.hkOpen)}`)).item; state.screen = 'vault'; state.revealed.clear(); say(''); render(); showDetail(); }
      catch (error) { say(error.message, true); render(); }
      return;
    }
    const buttonElement = event.target.closest('[data-hk]');
    if (!buttonElement) return;
    const action = buttonElement.dataset.hk;
    try {
      if (action === 'retry-status') return await checkVaultStatus();
      if (action === 'new' || action === 'edit') {
        if (action === 'new') state.selected = null;
        state.revealed.clear(); state.screen = 'editor'; say(''); render(); showDetail(); return;
      }
      if (action === 'cancel-edit' || action === 'cancel-share' || action === 'cancel-password') { state.screen = 'vault'; say(''); render(); return; }
      if (action === 'add-field') { addFieldRow(); return; }
      if (action === 'remove-field') { buttonElement.closest('[data-hk-field-row]')?.remove(); return; }
      if (action === 'generate') {
        const field = buttonElement.closest('[data-hk-field-row]')?.querySelector('[data-field-value]');
        const result = await api('generate', { method: 'POST', body: { length: 24, symbols: true } });
        if (field) { field.value = result.password; field.type = 'password'; field.dispatchEvent(new Event('input', { bubbles: true })); }
        return;
      }
      if (action === 'delete' && state.selected) {
        if (!await confirmAction({ title: 'Delete this vault item?', message: `Delete “${state.selected.title}” from the encrypted vault? Any HexiGrid references to its fields will stop working.`, accept: 'Delete item', danger: true })) return;
        await api(`items/${encodeURIComponent(state.selected.id)}`, { method: 'DELETE', body: { approved: true } });
        state.selected = null; state.screen = 'vault'; say('Item deleted and its field references revoked.'); await refresh({ keepSelection: false }); return;
      }
      if (action === 'share') { state.screen = 'share'; say(''); render(); return; }
      if (action.startsWith('reveal:')) { const index = Number(action.split(':')[1]); state.revealed.has(index) ? state.revealed.delete(index) : state.revealed.add(index); render(); return; }
      if (action.startsWith('copy:')) {
        const field = state.selected?.fields?.[Number(action.split(':')[1])];
        if (!field) throw new Error('That field is no longer available.');
        await navigator.clipboard.writeText(field.value);
        say('Copied. HexiGrid will try to clear this clipboard value after 30 seconds.'); render();
        const copied = field.value;
        setTimeout(async () => { try { if (await navigator.clipboard.readText() === copied) await navigator.clipboard.writeText(''); } catch {} }, 30_000);
        return;
      }
      if (action === 'lock') { await api('lock', { method: 'POST', body: {} }); state.selected = null; say('Vault locked.'); await refresh({ keepSelection: false }); return; }
      if (action === 'password') { state.screen = 'password'; say(''); render(); showDetail(); return; }
      if (action === 'backup') { await downloadBackup(); render(); return; }
      if (action === 'restore') { await restoreBackup(); return; }
      if (action.startsWith('capture:')) {
        const request = state.captures.find(item => item.requestId === action.slice(8));
        if (!request) throw new Error('That agent request has expired. Refresh the page.');
        state.selected = { title: request.title, category: request.category, purpose: `Requested by ${request.requestedBy}`, fields: [{ label: request.fieldLabel, value: '', secret: true }] };
        state.captureId = request.requestId; state.screen = 'editor'; say('Enter the value here. The agent requested metadata only.'); render();
        root.querySelector('[data-hk-form="save"]')?.setAttribute('data-capture-id', request.requestId); return;
      }
      if (action.startsWith('dismiss:')) {
        const id = action.slice(8);
        if (await confirmAction({ title: 'Dismiss this request?', message: 'The agent will need to submit another request if it still needs this item.', accept: 'Dismiss' })) {
          await api(`capture-requests/${encodeURIComponent(id)}/dismiss`, { method: 'POST', body: {} });
          say('Request dismissed.'); await refresh();
        }
        return;
      }
      if (action.startsWith('revoke:')) {
        const id = action.slice(7);
        if (!await confirmAction({ title: 'Revoke this reference?', message: 'The connector will no longer be able to use this field reference.', accept: 'Revoke reference', danger: true })) return;
        await api(`references/${encodeURIComponent(id)}/revoke`, { method: 'POST', body: { approved: true } });
        say('Field reference revoked.'); await refresh(); return;
      }
    } catch (error) { say(error.message, true); render(); }
  });
  window.addEventListener('hexigrid:view-change', event => {
    if (event.detail?.view === 'hexikeys') void checkVaultStatus();
    else if (event.detail?.previousView === 'hexikeys' || deviceVault) endDeviceVault();
  });
  window.addEventListener('hexigrid:keys-lock', endDeviceVault);
  window.addEventListener('pagehide', endDeviceVault);
  document.addEventListener?.('visibilitychange', () => {
    if (!standalone() || !root.closest('#view-hexikeys.active-view') || choosingFile) return;
    if (document.hidden) endDeviceVault();
    else void checkVaultStatus();
  });
  if (root.closest('#view-hexikeys.active-view')) void checkVaultStatus();
})();
