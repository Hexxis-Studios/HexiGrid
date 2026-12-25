(() => {
  const bridge = () => window.HexiGridAndroidShare;
  const $ = selector => document.querySelector(selector);
  let pendingId = null;
  let dialog = null;
  let checking = false;

  function available() { return Boolean(bridge()); }

  function install() {
    if ($('[data-android-share="draft"]')) return;
    if (!available()) return;
    const foot = $('.composer-foot');
    if (!foot) return;
    foot.classList.add('android-share-composer');
    const hint = $('#composerHint');
    const emptyDraft = 'Write a message first, then choose an app.';
    let previousHint = '';
    $('#chatInput')?.addEventListener('input', () => {
      if (hint?.textContent === emptyDraft) hint.textContent = previousHint;
    });
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ghost-button';
    button.dataset.androidShare = 'draft';
    button.textContent = 'Share';
    button.setAttribute('aria-label', 'Share this draft with another app');
    button.addEventListener('click', async () => {
      const text = $('#chatInput')?.value || '';
      if (!text.trim()) {
        if (hint && hint.textContent !== emptyDraft) {
          previousHint = hint.textContent;
          hint.textContent = emptyDraft;
        }
        return;
      }
      try { await bridge().share({ text }); }
      catch (error) { if (hint) hint.textContent = error.message || 'Could not open app sharing.'; }
    });
    const actions = $('#chatActions');
    if (actions?.parentElement === foot) actions.after(button);
    else foot.append(button);
  }

  function authorized() {
    return !$('#authGate') || $('#authGate').classList.contains('hidden');
  }

  async function showPending() {
    if (!available() || !authorized() || checking || pendingId) return;
    checking = true;
    try {
      const share = await bridge().pending();
      if (!share || !authorized()) return;
      pendingId = share.id;
      const dialogNode = document.createElement('dialog');
      dialogNode.className = 'android-share-review';
      const title = document.createElement('h2');
      title.textContent = 'Review shared text';
      const note = document.createElement('p');
      note.textContent = 'This text came from another app. Review it before adding it to a chat.';
      const content = document.createElement('textarea');
      content.readOnly = true;
      content.setAttribute('aria-label', 'Untrusted text shared from another app');
      content.value = share.text;
      const actions = document.createElement('div');
      actions.className = 'android-share-actions';
      const cancel = document.createElement('button');
      cancel.type = 'button'; cancel.className = 'ghost-button'; cancel.textContent = 'Later';
      const add = document.createElement('button');
      add.type = 'button'; add.className = 'primary-button'; add.textContent = 'Add to a chat draft';
      cancel.addEventListener('click', () => { dialogNode.close(); dialogNode.remove(); dialog = null; pendingId = null; });
      add.addEventListener('click', async () => {
        add.disabled = true;
        try {
          const result = await api('/api/rooms', { method: 'POST', body: JSON.stringify({ name: 'Shared draft' }) });
          const room = result.room;
          state.data.rooms.push(room);
          state.activeRoomId = room.id;
          roomComposerId = null;
          renderRooms();
          $('#chatInput').value = share.text;
          showView('room');
          await bridge().consume(share.id);
          dialogNode.close(); dialogNode.remove(); dialog = null; pendingId = null;
          $('#chatInput').focus();
          window.HexiGridNotice?.push?.('Text added as a draft. Review it before sending.');
        } catch (error) {
          add.disabled = false;
          note.textContent = error.message || 'Could not add the draft. The shared text remains available.';
        }
      });
      actions.append(cancel, add);
      dialogNode.append(title, note, content, actions);
      document.body.append(dialogNode);
      dialog = dialogNode;
      dialogNode.addEventListener('close', () => {
        if (dialog === dialogNode) { dialog = null; pendingId = null; }
        dialogNode.remove();
      }, { once: true });
      dialogNode.showModal();
    } catch { /* Share remains in the native in-memory inbox for retry. */ }
    finally { checking = false; }
  }

  document.addEventListener('DOMContentLoaded', install, { once: true });
  window.addEventListener('hexigrid:rendered', install);
  window.addEventListener('hexigrid:android-share-ready', () => void showPending());
  window.addEventListener('hexigrid:auth-ready', () => void showPending());
  const auth = $('#authGate');
  if (auth && typeof MutationObserver === 'function') {
    new MutationObserver(() => { if (authorized()) { install(); void showPending(); } else if (dialog?.open) dialog.close(); })
      .observe(auth, { attributes: true, attributeFilter: ['class'] });
  }
})();
