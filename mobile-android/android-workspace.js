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

  // A WebView blob cannot be passed to an external download manager. Recheck
  // vault access after the picker returns and between bounded bridge writes.
  document.addEventListener('click', async event => {
    const link = event.target.closest('a[download][href^="blob:"]');
    const runtime = window.HexiGridStandalone;
    if (!link || !runtime?.isActive?.()) return;
    const url = link.href;
    if (!event.isTrusted || picking) { event.preventDefault(); return; }
    picking = true;
    let downloadId;
    try {
      const info = runtime.downloadChunk(url);
      if (!info) return;
      event.preventDefault();
      ({ downloadId } = await plugin().createDownload(info));
      if (!downloadId) return;
      let offset = 0;
      while (offset < info.size) {
        const data = runtime.downloadChunk(url, offset);
        if (!data) throw new Error('The workspace or file changed. The downloaded copy may be incomplete.');
        const { written } = await plugin().writeDownload({ downloadId, offset, data });
        if (!Number.isSafeInteger(written) || written <= offset || written > info.size) throw new Error('Android could not confirm the download.');
        offset = written;
      }
      notify('File saved.');
    } catch (error) {
      event.preventDefault();
      if (downloadId) await plugin().writeDownload({ downloadId, cancel: true }).catch(() => {});
      notify(error.message || 'Android could not save this file.', true);
    } finally { picking = false; }
  });

  window.HexiGridAndroidWorkspace = {
    async request(url, options = {}) {
      const method = String(options.method || 'GET').toUpperCase();
      const file = selected;
      if (url.pathname === '/api/workspace/tree' && method === 'GET') {
        return { path: '/', entries: file ? [{ name: file.name, path: file.path, type: 'file' }] : [] };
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
        return view(file, await plugin().read({ selectionId: file.id }));
      }
      if (method === 'PUT') {
        if (picking) fail('Finish the Android file picker before saving.');
        const body = JSON.parse(options.body || '{}');
        if (body.path !== file.path || body.createOnly || !String(body.expectedSha256 || '').startsWith(`${file.id}:`)) fail('Open a selected file before saving.');
        try {
          const result = await plugin().save({ selectionId: file.id, content: body.content, expectedSha256: body.expectedSha256.slice(file.id.length + 1) });
          return { path: file.path, sha256: `${file.id}:${result.sha256}` };
        } catch (error) { fail(error.message, error.code); }
      }
      return null;
    }
  };

  document.addEventListener('DOMContentLoaded', () => {
    const toolbar = document.querySelector('#view-workspace .editor-toolbar');
    if (!toolbar) return;
    const description = document.querySelector('#view-workspace .page-intro p');
    if (description) description.textContent = 'Open workspace documents or choose a text file on this phone.';
    for (const selector of ['#workspaceSearchForm', '.terminal-panel', '#workspaceMobileTabs [data-workspace-pane="terminal"]']) {
      document.querySelector(selector)?.classList.add('hidden');
    }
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
    const create = makeButton('New workspace file', async () => {
      if (workspaceDraftChanged() && !await userConfirm('Discard unsaved edits?', 'Cancel to keep the current draft.', 'New file')) return;
      displayWorkspaceFile({ path: '', content: '', sha256: '' });
      workspaceFileOpened = false;
      if (pathField) {
        pathField.readOnly = false;
        pathField.placeholder = 'Notes.md';
        pathField.focus();
      }
    });
    const copy = makeButton('Save a copy', async () => {
      if (!workspaceSaveConflict) return;
      const content = document.querySelector('#workspaceEditor').value;
      if (selected && pathField?.value === selected.path) {
        const result = await approvedRequest('/api/workspace/file-copy', { method: 'POST', body: JSON.stringify({ path: selected.path, content }) }, 'Save a copy of this draft to the location you choose?');
        if (result.saved) notify('Draft copy saved. You can now reload the original file.');
      } else {
        const path = pathField.value.replace(/(\.[^/.]+)$/, ` (copy ${Date.now()})$1`);
        const result = await approvedRequest('/api/workspace/file', { method: 'PUT', body: JSON.stringify({ path, content, createOnly: true }) }, 'Save this draft as a separate workspace file?');
        if (result?.path) {
          notify('Draft copy saved. You can now reload the original file.');
          await loadWorkspace(state.workspaceFolder);
        }
      }
    });
    copy.id = 'androidWorkspaceSaveCopy';
    toolbar.append(create, choose, copy);
    workspaceReadOnly = true;
    workspacePreviewNote = 'Choose a text file to start.';
    renderWorkspaceDraftStatus();
  });
})();
