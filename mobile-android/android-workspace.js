(() => {
  const plugin = () => window.Capacitor?.Plugins?.HexiWorkspaceFile;
  let selectedPath = '';
  let selectionId = '';
  let selectedName = '';
  const fail = (message, code) => { const error = new Error(message); error.body = { code }; throw error; };

  window.HexiGridAndroidWorkspace = {
    async request(url, options = {}) {
      const method = String(options.method || 'GET').toUpperCase();
      if (url.pathname === '/api/workspace/tree' && method === 'GET') {
        return { path: '/', entries: selectedName ? [{ name: selectedName, path: selectedPath, type: 'file' }] : [] };
      }
      if (url.pathname !== '/api/workspace/file') return null;
      if (!selectedName) fail('Choose a file first.');
      if (method === 'GET') {
        if (url.searchParams.get('path') !== selectedPath) fail('Choose a file using the Android picker.');
        const result = await plugin().read({ selectionId });
        return { path: selectedPath, content: result.content, sha256: `${selectionId}:${result.sha256}` };
      }
      if (method === 'PUT') {
        const body = JSON.parse(options.body || '{}');
        if (body.path !== selectedPath || body.createOnly || !String(body.expectedSha256 || '').startsWith(`${selectionId}:`)) fail('Open a selected file before saving.');
        try {
          const result = await plugin().save({ selectionId, content: body.content, expectedSha256: body.expectedSha256.slice(selectionId.length + 1) });
          return { path: selectedPath, sha256: `${selectionId}:${result.sha256}` };
        } catch (error) { fail(error.message, error.code); }
      }
      return null;
    }
  };

  document.addEventListener('DOMContentLoaded', () => {
    const header = document.querySelector('.file-panel-head');
    if (!header) return;
    const description = document.querySelector('#view-workspace .page-intro p');
    if (description) description.textContent = 'Choose a text file on this phone to open and edit it.';
    const terminal = document.querySelector('.terminal-panel');
    if (terminal) terminal.hidden = true;
    const button = document.createElement('button');
    button.className = 'secondary-button';
    button.type = 'button';
    button.textContent = 'Choose a file';
    button.addEventListener('click', async () => {
      if (workspaceDraftChanged() && !await userConfirm('Discard unsaved edits?', 'Choose another file only if you no longer need the current draft.', 'Discard edits')) return;
      try {
        const result = await plugin().choose();
        if (!result.selected) return;
        selectedName = '';
        selectionId = result.selectionId;
        selectedPath = `/${result.name}`;
        await plugin().read({ selectionId });
        selectedName = result.name;
        workspaceSavedDraft = { path: document.querySelector('#workspacePathInput').value, content: document.querySelector('#workspaceEditor').value };
        await loadWorkspace('/');
        await openWorkspaceFile(selectedPath);
      } catch (error) { notify(error.message || 'Could not open this file.', true); }
    });
    header.append(button);
  });
})();
