(() => {
  const pathPattern = '[a-z0-9][a-z0-9_-]{0,79}(?:/[a-z0-9][a-z0-9_-]{0,79}){0,11}';
  const reference = new RegExp(`^\\[\\[dimension:(${pathPattern})\\]\\]\\r?$`, 'gm');
  const draftBlock = new RegExp('^```dimension (' + pathPattern + ')\\r?\\n([\\s\\S]+?)\\r?\\n```[ \\t]*$', 'gm');
  const codeFile = /\.(html?|css|m?js|json|txt|md|glsl)$/i;
  const name = path => path.split('/').at(-1).replace(/[-_]+/g, ' ');
  const roomLayout = document.querySelector('#view-room .room-layout');
  const liveView = () => document.querySelector('#view-live');
  const library = document.querySelector('#view-dimensions');
  const tree = library.querySelector('.dimension-tree');
  const panel = document.createElement('section');
  panel.className = 'panel dimension-viewer';
  panel.hidden = true;
  panel.setAttribute('aria-label', 'Dimension viewer');
  panel.innerHTML = `<header class="dimension-toolbar">
    <div class="dimension-caption"><small data-dimension-path></small><strong data-dimension-title></strong></div>
    <div class="dimension-actions">
      <button type="button" data-dimension-action="preview" class="ghost-button" title="Preview" aria-label="Preview"><span aria-hidden="true" data-icon="eye"></span></button>
      <button type="button" data-dimension-action="code" class="ghost-button" title="Code" aria-label="Code"><span aria-hidden="true">&lt;/&gt;</span></button>
      <button type="button" data-dimension-action="refresh" class="ghost-button" title="Reload Dimension" aria-label="Reload Dimension"><span aria-hidden="true" data-icon="refresh"></span></button>
      <button type="button" data-dimension-action="library" class="ghost-button" title="Open in Dimensions" aria-label="Open in Dimensions"><span aria-hidden="true" data-icon="layers"></span></button>
      <button type="button" data-dimension-action="copy-for-chat" class="ghost-button" hidden>Copy for chat</button>
      <button type="button" data-dimension-action="close" class="ghost-button" title="Close Dimension" aria-label="Close Dimension"><span aria-hidden="true" data-icon="close"></span></button>
    </div>
  </header>
  <p class="form-feedback" data-dimension-status role="status" hidden></p>
  <div class="dimension-output"></div>`;
  const output = panel.querySelector('.dimension-output');
  const status = panel.querySelector('[data-dimension-status]');
  let selected = '';
  let mode = 'preview';
  let sourceFile = '';
  let librarySelection;
  let frame = null;
  let frameStorageKey = '';
  let storagePort = null;
  let generation = 0;
  let restoreTrigger = null;
  let displayedRoom = '';
  const request = (operation, project, file) => api(`/api/dimensions/${operation}?${new URLSearchParams({
    project, ...(file ? { file } : {})
  })}`, operation === 'preview' ? { method: 'POST', body: '{}' } : undefined);

  function message(text = '') {
    status.textContent = text;
    status.hidden = !text;
  }

  function resetPreview() {
    storagePort?.close();
    storagePort = null;
    frameStorageKey = '';
    frame?.remove();
    frame = null;
  }

  function close(restoreFocus = false) {
    const inLibrary = panel.parentElement === library;
    if (restoreFocus && inLibrary) librarySelection = undefined;
    generation += 1;
    resetPreview();
    output.replaceChildren();
    panel.hidden = true;
    panel.remove();
    roomLayout.classList.remove('dimension-open');
    liveView()?.classList.remove('dimension-open');
    library.classList.remove('dimension-open');
    if (inLibrary) syncLibrarySelection();
    if (restoreFocus) restoreTrigger?.()?.focus();
    restoreTrigger = null;
  }

  async function render() {
    const run = ++generation;
    const project = selected;
    for (const button of panel.querySelectorAll('[data-dimension-action="preview"], [data-dimension-action="code"]')) {
      button.setAttribute('aria-pressed', String(button.dataset.dimensionAction === mode));
    }
    const existingCode = output.querySelector('.dimension-source');
    if (existingCode) existingCode.hidden = true;
    if (frame) frame.hidden = mode !== 'preview';
    message(mode === 'preview' ? 'Opening preview…' : 'Loading source…');
    try {
      if (mode === 'preview') {
        if (!frame) {
          const { url, storageKey } = await request('preview', project);
          if (run !== generation) return;
          frame = document.createElement('iframe');
          frame.title = `Preview of ${name(project)}`;
          frame.setAttribute('sandbox', 'allow-scripts');
          frame.referrerPolicy = 'no-referrer';
          frameStorageKey = storageKey || '';
          frame.src = url;
        }
        for (const child of output.children) child.hidden = child !== frame;
        if (!frame.isConnected) output.append(frame);
        frame.hidden = false;
      } else {
        const { entries } = await request('list', project);
        if (run !== generation) return;
        const previousFile = existingCode?.querySelector('select')?.value || sourceFile;
        existingCode?.remove();
        const files = document.createElement('select');
        files.setAttribute('aria-label', 'Source file');
        const source = document.createElement('pre');
        const code = document.createElement('code');
        source.append(code);
        const sourcePanel = document.createElement('div');
        sourcePanel.className = 'dimension-source';
        sourcePanel.append(files, source);
        output.append(sourcePanel);
        function options(items, base = '') {
          for (const item of items) {
            const file = base + item.name;
            if (item.type === 'directory') files.add(new Option(`${file}/`, `${file}/`));
            else if (codeFile.test(file)) files.add(new Option(file, file));
          }
        }
        options(entries);
        files.value = entries.some(item => item.name === 'index.html') ? 'index.html' : files.options[0]?.value || '';
        if (previousFile?.includes('/') && !previousFile.endsWith('/')) files.add(new Option(previousFile, previousFile));
        if ([...files.options].some(option => option.value === previousFile)) files.value = previousFile;
        let read = 0;
        async function load() {
          const nonce = ++read;
          const file = files.value;
          code.textContent = '';
          if (!file) { message('No source files here.'); return; }
          try {
            if (file.endsWith('/')) {
              const { entries: nested } = await request('list', `${project}/${file.slice(0, -1)}`);
              if (run !== generation || read !== nonce) return;
              for (const option of [...files.options]) if (option.value.startsWith(file) && option.value !== file) option.remove();
              options(nested, file);
              const first = [...files.options].find(option => option.value.startsWith(file) && !option.value.endsWith('/'));
              if (first) { files.value = first.value; await load(); }
              else message(nested.some(item => item.type === 'directory') ? 'Choose a subfolder to see its source files.' : 'No readable source files in this folder.');
              return;
            }
            const result = await request('source', project, file);
            if (run === generation && read === nonce) { sourceFile = file; code.textContent = result.text; message(); }
          } catch (error) { if (run === generation && read === nonce) message(error.message); }
        }
        files.addEventListener('change', () => void load());
        await load();
      }
      if (run === generation && mode === 'preview') message();
    } catch (error) {
      if (run === generation) message(error.status === 404 ? 'This Dimension is unavailable on this HexiGrid host.' : error.message);
    }
  }

  const currentSelection = () => ({ project: selected, mode, file: sourceFile });
  const isLibraryBranch = project => librarySelection?.project === project || librarySelection?.project.startsWith(`${project}/`);

  function syncLibrarySelection() {
    for (const branch of tree.querySelectorAll('[data-dimension-folder]')) {
      if (isLibraryBranch(branch.dataset.dimensionFolder)) branch.open = true;
    }
    for (const button of tree.querySelectorAll('[data-dimension-library-project]')) {
      if (panel.parentElement === library && selected === button.dataset.dimensionLibraryProject) button.setAttribute('aria-current', 'true');
      else button.removeAttribute('aria-current');
    }
  }

  function open(project, host, button, replacement, selection) {
    if (!host) return;
    close();
    selected = project;
    mode = selection?.mode || 'preview';
    sourceFile = selection?.file || '';
    restoreTrigger = () => button?.isConnected ? button : replacement?.() || (host === library
      ? tree.querySelector(`[data-dimension-library-project="${CSS.escape(project)}"]`) || library.querySelector('h2') : null);
    displayedRoom = host === roomLayout ? document.querySelector('#messageList').dataset.roomId : '';
    panel.querySelector('[data-dimension-action="library"]').hidden = host === library;
    panel.querySelector('[data-dimension-action="copy-for-chat"]').hidden = !project.startsWith('linked-agent-projects/');
    const branch = value => tree.querySelector(`[data-dimension-folder="${CSS.escape(value)}"] > summary`)?.textContent || name(value);
    const parts = project.split('/');
    panel.querySelector('[data-dimension-title]').textContent = branch(project);
    panel.querySelector('[data-dimension-path]').textContent = parts.slice(0, -1).map((_, index) => branch(parts.slice(0, index + 1).join('/'))).join(' / ');
    host.classList.add('dimension-open');
    if (host === roomLayout) window.HexiGridEmbeddedBrowser?.showArtifact();
    if (host.id === 'view-live') {
      host.querySelector('.page-intro').after(panel);
      panel.scrollIntoView({ block: 'nearest' });
    } else host.append(panel);
    if (host === library) {
      librarySelection = currentSelection();
      syncLibrarySelection();
    }
    panel.hidden = false;
    panel.querySelector(`[data-dimension-action="${mode}"]`).focus({ preventScroll: true });
    void render();
  }

  async function populate(container, project = '', expanded = new Set()) {
    if (container === tree) expanded = new Set([...tree.querySelectorAll('details[open][data-dimension-folder]')]
      .map(branch => branch.dataset.dimensionFolder));
    container.replaceChildren();
    const feedback = document.createElement('p');
    feedback.className = 'microcopy';
    feedback.textContent = 'Loading Dimensions…';
    container.append(feedback);
    try {
      const { entries, project: synced } = await request('list', project);
      if (feedback.parentNode !== container) return;
      const hasPreview = project && entries.some(item => item.name === 'index.html' && item.type !== 'directory');
      if (hasPreview) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'dimension-launch';
        button.dataset.dimensionLibraryProject = project;
        button.textContent = 'Open preview';
        button.setAttribute('aria-label', 'Open preview of ' + (synced?.title || name(project)));
        if (panel.parentElement === library && selected === project) button.setAttribute('aria-current', 'true');
        button.addEventListener('click', () => open(project, library, button));
        container.append(button);
      }
      if (synced) {
        if (synced.title && panel.parentElement === library && selected === project) {
          panel.querySelector('[data-dimension-title]').textContent = synced.title;
          panel.querySelector('[data-dimension-path]').textContent = synced.agent || '';
        }
        const links = document.createElement('div');
        links.className = 'dimension-project-links';
        if (synced.url && /^https:\/\//i.test(synced.url)) {
          const source = document.createElement('a');
          source.href = synced.url;
          source.target = '_blank';
          source.rel = 'noopener noreferrer';
          source.textContent = 'Open source';
          links.append(source);
        }
        for (const entry of entries.filter(item => item.attachment)) {
          const file = document.createElement('a');
          file.href = '/api/workspace/file?' + new URLSearchParams({ path: entry.attachment, download: '1' });
          file.textContent = entry.name;
          file.setAttribute('aria-label', `Download ${entry.name}`);
          file.className = 'dimension-file-download';
          links.append(file);
        }
        if (links.childElementCount) container.append(links);
        else if (!hasPreview) feedback.textContent = 'No files or source link were included.';
      }
      const folders = entries.filter(item => item.type === 'directory');
      for (const folder of folders) {
        const details = document.createElement('details');
        const heading = document.createElement('summary');
        const children = document.createElement('div');
        const childProject = [project, folder.name].filter(Boolean).join('/');
        details.dataset.dimensionFolder = childProject;
        heading.textContent = folder.title || name(childProject);
        details.append(heading, children);
        details.addEventListener('toggle', () => {
          if (details.open && !children.hasChildNodes()) void populate(children, childProject, expanded);
        });
        container.append(details);
        if (expanded.has(childProject) || isLibraryBranch(childProject) ||
          (folders.length === 1 && !hasPreview && (!project || !project.includes('/')))) details.open = true;
      }
      if (container.children.length > 1) feedback.remove();
      else if (!synced) feedback.textContent = project ? 'No preview or subfolders here.' : 'Ask a connected agent to build a Dimension, then open it here.';
    } catch (error) { feedback.textContent = error.message; }
  }

  function readMessage(content) {
    const text = String(content ?? '');
    const drafts = [...text.matchAll(draftBlock)];
    const outsideDrafts = text.replace(draftBlock, '');
    const cards = [...new Set(Array.from(outsideDrafts.matchAll(reference), match => match[1]))];
    return { drafts, cards, text: outsideDrafts.replace(reference, '').trim() };
  }

  function renderMessage(content, role) {
    if (role !== 'agent') return escapeHtml(content);
    const { drafts, cards, text } = readMessage(content);
    return escapeHtml(text) + cards.map(project =>
      `<button type="button" class="secondary-button dimension-card" data-dimension-project="${escapeHtml(project)}"><strong>${escapeHtml(name(project))}</strong><small>Open Dimension</small></button>`
    ).join('') + drafts.map(([, project, html]) =>
      `<div class="dimension-draft"><template>${escapeHtml(html)}</template><button type="button" class="secondary-button dimension-card" data-dimension-draft="${escapeHtml(project)}"><strong>${escapeHtml(name(project))}</strong><small>Save and open Dimension</small></button></div>`
    ).join('');
  }

  function replacementCard(button, project) {
    const messageId = button.closest('[data-message-id]')?.dataset.messageId;
    const attribute = button.hasAttribute('data-dimension-draft') ? 'data-dimension-draft' : 'data-dimension-project';
    return () => messageId ? roomLayout.querySelector(
      `[data-message-id="${CSS.escape(messageId)}"] [${attribute}="${CSS.escape(project)}"]`
    ) : null;
  }

  async function saveDraft(button) {
    const project = button.dataset.dimensionDraft;
    const content = button.previousElementSibling.content.textContent;
    const path = `dimensions/${project}/index.html`;
    const host = button.closest('#view-live') || roomLayout;
    const room = document.querySelector('#messageList').dataset.roomId;
    const replacement = replacementCard(button, project);
    const stillHere = () => host.id === 'view-live' ? state.activeView === 'live' && button.isConnected
      : state.activeView === 'room' && room === document.querySelector('#messageList').dataset.roomId;
    const currentSource = async () => {
      try { return await api(`/api/workspace/file?path=${encodeURIComponent(path)}`); }
      catch (error) { if (error.status === 404) return null; throw error; }
    };
    button.disabled = true;
    try {
      const current = await currentSource();
      if (!stillHere()) return;
      const draft = { path, content, createOnly: true };
      if (current) {
        if (current.content !== content) {
          if (!await userConfirm('Save this revision?', `Replace the entry page of ${name(project)} with the version in this message?`, 'Save revision')) return;
          if (!stillHere()) return;
          draft.createOnly = false;
          draft.expectedSha256 = current.sha256;
        } else {
          open(project, host, button, replacement);
          return;
        }
      }
      try { await requestWorkspaceSave(false, draft); }
      catch (error) {
        if (!error.body?.approvalRequired) throw error;
        if (!stillHere()) return;
        if (!await userConfirm('Approve Dimension save?', error.message, 'Approve once')) return;
        if (!stillHere()) return;
        await requestWorkspaceSave(true, draft);
      }
      if (stillHere()) open(project, host, button, replacement);
      else notify('Dimension saved.');
    } catch (error) { notify(error.message, true); }
    finally { button.disabled = false; }
  }

  panel.addEventListener('click', event => {
    const action = event.target.closest('[data-dimension-action]')?.dataset.dimensionAction;
    if (action === 'copy-for-chat' && selected) {
      void copyPlainText(`[[dimension:${selected}]]`).then(copied => {
        message(copied ? 'Paste on its own line in a message to the agent that made this project.' : 'Could not copy the project reference.');
      });
    }
    if (action === 'close') close(true);
    if (action === 'refresh') {
      if (mode === 'preview') resetPreview();
      void render();
    }
    if (action === 'library') {
      librarySelection = currentSelection();
      showView('dimensions');
      panel.querySelector(`[data-dimension-action="${mode}"]`).focus({ preventScroll: true });
    }
    if ((action === 'preview' || action === 'code') && mode !== action) { mode = action; void render(); }
  });
  panel.addEventListener('keydown', event => {
    if (event.key === 'Escape') close(true);
  });
  document.addEventListener('click', event => {
    const button = event.target.closest('[data-dimension-project]');
    if (button) open(button.dataset.dimensionProject, button.closest('#view-live') || roomLayout, button, replacementCard(button, button.dataset.dimensionProject));
    const draft = event.target.closest('[data-dimension-draft]');
    if (draft) void saveDraft(draft);
  });
  const workspaceLocked = () => document.querySelector('#authGate')?.classList.contains('hidden') === false;
  window.addEventListener('message', ({ source, origin, data, ports }) => {
    if (data?.type !== 'hexigrid:dimension-storage-connect') return;
    const port = ports?.[0];
    if (!port) return;
    if (!frame?.isConnected || source !== frame.contentWindow || origin !== 'null' ||
        !frameStorageKey || data.key !== frameStorageKey || workspaceLocked()) {
      port.close();
      return;
    }
    storagePort?.close();
    storagePort = port;
    const project = selected;
    const preview = frame;
    port.onmessage = ({ data }) => {
      if (storagePort !== port || frame !== preview || !preview.isConnected || workspaceLocked() ||
          !Number.isSafeInteger(data?.id) || !['load', 'save'].includes(data.operation)) return;
      const key = `hexigrid:dimension-data:${project}`;
      const result = { type: 'hexigrid:dimension-storage-result', id: data.id };
      try {
        const storage = window.HexiGridStandalone?.workspaceStorage?.() ?? localStorage;
        if (data.operation === 'save') {
          const value = JSON.stringify(data.value);
          if (!value || value.length > 256 * 1024) throw new Error('Dimension data exceeds the 256 KiB local limit.');
          storage.setItem(key, value);
        } else result.value = JSON.parse(storage.getItem(key) ?? 'null');
      } catch (error) { result.error = error.message; }
      port.postMessage(result);
    };
  });
  window.addEventListener('hexigrid:temporary-workspace-closed', () => { librarySelection = undefined; close(); });
  window.addEventListener('hexigrid:workspace-unlocked', () => { librarySelection = undefined; close(); });
  let syncRefresh;
  window.addEventListener('hexigrid:memory-changed', () => {
    if (state.activeView !== 'dimensions') return;
    clearTimeout(syncRefresh);
    syncRefresh = setTimeout(() => {
      if (state.activeView === 'dimensions') void populate(tree);
    }, 250);
  });
  window.addEventListener('hexigrid:view-change', ({ detail }) => {
    const host = { room: roomLayout, live: liveView(), dimensions: library }[detail.view];
    if (host !== library && panel.parentElement === library) librarySelection = currentSelection();
    if (panel.parentElement !== host) close();
    if (detail.view === 'dimensions') void populate(tree);
    if (host === library && librarySelection && !panel.isConnected) open(librarySelection.project, host, null, null, librarySelection);
  });
  window.HexiGridDimensions = Object.freeze({
    refreshLibrary: () => populate(tree),
    renderMessage,
    readMessage,
    spokenText(content) {
      const { drafts, cards, text } = readMessage(content);
      return text || (drafts.length || cards.length ? 'I shared a Dimension in the transcript.' : '');
    },
    openSharedProject(project) {
      if (!new RegExp(`^${pathPattern}$`).test(project)) return;
      librarySelection = { project };
      if (state.activeView !== 'dimensions') showView('dimensions');
      else open(project, library);
      window.focus();
    },
    roomChanged(roomId) { if (panel.parentElement === roomLayout && displayedRoom !== roomId) close(); }
  });
})();
