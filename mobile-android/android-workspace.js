(() => {
  const plugin = () => window.Capacitor?.Plugins?.HexiWorkspaceFile;
  let selected;
  let picking = false;
  const fail = (message, code) => { const error = new Error(message); error.body = { code }; throw error; };
  const view = (file, result) => ({ path: file.path, content: result.content, sha256: `${file.id}:${result.sha256}`,
    readOnly: result.readOnly === true, ...(result.readOnly ? { readOnlyNote: 'Android opened this file as read-only.' } : {}),
  });
  const pathField = document.querySelector('#workspacePathInput');
  if (pathField) { pathField.value = ''; pathField.placeholder = 'No file selected'; pathField.readOnly = true; }

  // The WebView cannot hand a blob URL to Android. Keep the native file picker
  // and bounded writes common to original attachments and encrypted vault backups.
  async function saveDownload(info, chunk) {
    if (picking) throw new Error('Finish choosing a file first.');
    picking = true;
    let downloadId;
    try {
      ({ downloadId } = await plugin().createDownload(info));
      if (!downloadId) return false;
      let offset = 0;
      while (offset < info.size) {
        const data = await chunk(offset);
        if (!data) throw new Error('The workspace or file changed. The downloaded copy may be incomplete.');
        const { written } = await plugin().writeDownload({ downloadId, offset, data });
        if (!Number.isSafeInteger(written) || written <= offset || written > info.size) throw new Error('Android could not confirm the download.');
        offset = written;
      }
      return true;
    } catch (error) {
      if (downloadId) await plugin().writeDownload({ downloadId, cancel: true }).catch(() => {});
      throw error;
    } finally { picking = false; }
  }
  document.addEventListener('click', async event => {
    const link = event.target.closest('a[download][href^="blob:"]');
    const runtime = window.HexiGridStandalone;
    if (!link || !runtime?.isActive?.()) return;
    const url = link.href;
    if (!event.isTrusted || picking) { event.preventDefault(); return; }
    try {
      const info = runtime.downloadChunk(url);
      if (!info) return;
      event.preventDefault();
      if (await saveDownload(info, offset => runtime.downloadChunk(url, offset))) notify('File saved.');
    } catch (error) {
      event.preventDefault();
      notify(error.message || 'Android could not save this file.', true);
    }
  });

  // Keep the handle for Save a copy if the original disappears mid-edit.
  function setUnavailable(file, unavailable) {
    if (selected !== file || Boolean(file.unavailable) === unavailable) return;
    file.unavailable = unavailable;
    if (state.workspaceFolder === '/') void loadWorkspace('/', false, true);
  }
  function fileError(file, error) {
    if (error.code === 'workspace_file_unavailable') setUnavailable(file, true);
    fail(error.message, error.code);
  }

  window.HexiGridAndroidWorkspace = {
    async saveEncryptedBackup(blob, current) {
      if (!current()) throw new Error('Unlock HexiKeys before saving.');
      return saveDownload({ filename:'hexikeys-backup.hexikeys', size:blob.size }, async offset => {
        const bytes = new Uint8Array(await blob.slice(offset, offset + 196608).arrayBuffer());
        return current() ? window.HexiGridBrowserCrypto.bytesToBase64(bytes) : null;
      });
    },
    async request(url, options = {}) {
      const method = String(options.method || 'GET').toUpperCase();
      const file = selected;
      if (url.pathname === '/api/workspace/tree' && method === 'GET') {
        return { path: '/', entries: file && !file.unavailable ? [{ name: file.name, path: file.path, type: 'file' }] : [] };
      }
      if (url.pathname === '/api/workspace/file-copy' && method === 'POST') {
        const body = JSON.parse(options.body || '{}');
        if (!file || body.path !== file.path) fail('Open a selected file before saving a copy.');
        return plugin().saveCopy({ selectionId: file.id, content: body.content });
      }
      if (url.pathname !== '/api/workspace/file') return null;
      if (!file) fail('Choose a file first.');
      if (method === 'GET') {
        if (url.searchParams.get('path') !== file.path) fail('Choose a file using the Android picker.');
        try {
          const result = await plugin().read({ selectionId: file.id });
          setUnavailable(file, false);
          return view(file, result);
        } catch (error) { fileError(file, error); }
      }
      if (method === 'PUT') {
        if (picking) fail('Finish the Android file picker before saving.');
        const body = JSON.parse(options.body || '{}');
        if (body.path !== file.path || body.createOnly || !String(body.expectedSha256 || '').startsWith(`${file.id}:`)) fail('Open a selected file before saving.');
        try {
          const result = await plugin().save({ selectionId: file.id, content: body.content, expectedSha256: body.expectedSha256.slice(file.id.length + 1) });
          return { path: file.path, sha256: `${file.id}:${result.sha256}` };
        } catch (error) { fileError(file, error); }
      }
      return null;
    }
  };

  document.addEventListener('DOMContentLoaded', () => {
    const toolbar = document.querySelector('#view-workspace .editor-toolbar');
    if (!toolbar) return;

    const makeButton = (label, action) => {
      const button = document.createElement('button');
      button.className = 'secondary-button';
      button.type = 'button';
      button.textContent = label;
      button.addEventListener('click', async () => {
        if (picking || workspacePendingSaves.size) return;
        picking = true;
        button.disabled = true;
        document.querySelector('#workspaceEditor').readOnly = true;
        try { await action(); }
        catch (error) { notify(error.message || 'Android could not finish the file action.', true); }
        finally { picking = false; button.disabled = false; renderWorkspaceDraftStatus(); }
      });
      return button;
    };
    const choose = makeButton('Choose a file', async () => {
      if (workspaceDraftChanged() && !await userConfirm('Open another file?', 'Opening a different file replaces the unsaved draft in this editor.', 'Choose a file')) return;
      const result = await plugin().choose();
      if (!result.selected) return;
      selected = { name: result.name, path: `/@phone/${result.name}`, id: result.selectionId };
      if (pathField) pathField.readOnly = true;
      displayWorkspaceFile(view(selected, result));
      await loadWorkspace('/');
    });
    const create = makeButton('New workspace file', newWorkspaceDocument);
    const copy = makeButton('Save a copy', async () => {
      if (!workspaceSaveConflict) return;
      const content = document.querySelector('#workspaceEditor').value;
      if (selected && pathField?.value === selected.path) {
        const result = await approvedRequest('/api/workspace/file-copy', { method: 'POST', body: JSON.stringify({ path: selected.path, content }) }, 'Save a copy of this draft to the location you choose?');
        if (result.saved) notify(selected.unavailable ? 'Draft copy saved. Choose the new file to continue editing it.' : 'Draft copy saved. You can now reload the original file.');
      } else {
        const path = pathField.value.replace(/(\.[^/.]+)$/, ` (copy ${Date.now()})$1`);
        const result = await approvedRequest('/api/workspace/file', { method: 'PUT', body: JSON.stringify({ path, content, createOnly: true }) }, 'Save this draft as a separate workspace file?');
        if (result?.path) {
          displayWorkspaceFile({ ...result, content });
          notify('Draft copy saved. The original file is unchanged.');
          await loadWorkspace(state.workspaceFolder);
        }
      }
    });
    copy.id = 'androidWorkspaceSaveCopy';
    toolbar.append(create, choose, copy);
    workspaceReadOnly = true;
    workspacePreviewNote = 'Open a document, choose a phone file or start a new workspace file.';
    renderWorkspaceDraftStatus();
  });
})();
