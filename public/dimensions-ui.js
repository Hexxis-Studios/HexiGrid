(() => {
  const pathPattern = '[a-z0-9][a-z0-9_-]{0,79}(?:/[a-z0-9][a-z0-9_-]{0,79}){0,11}';
  const reference = new RegExp(`^\\[\\[dimension:(${pathPattern})\\]\\]\\r?$`, 'gm');
  const draftBlock = new RegExp('^```dimension (' + pathPattern + ')\\r?\\n([\\s\\S]+?)\\r?\\n```[ \\t]*$', 'gm');
  const codeFile = /\.(html?|css|[cm]?js|jsx|tsx?|json|txt|mdx?|glsl|c|cc|cpp|cs|h|hh|hpp|go|java|py|rst|rs|sh|sql|svg|toml|xml|ya?ml|csv|docx|pdf|pptx|xlsx)$/i;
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
  const previewButton = panel.querySelector('[data-dimension-action="preview"]');
  let selected = '';
  let mode = 'preview';
  let sourceFile = '';
  let positions = new Map();
  let searchText = '';
  let librarySelection;
  let folderRequests = new WeakMap();
  let refreshWhenVisible = false;
  let frame = null;
  let frameStorageKey = '';
  let storagePort = null;
  let generation = 0;
  let restoreTrigger = null;
  let displayedRoom = '';
  const request = (operation, project, file, after) => api(`/api/dimensions/${operation}?${new URLSearchParams({
    project, ...(file ? { file } : {}), ...(after ? { after } : {})
  })}`, operation === 'preview' ? { method: 'POST', body: '{}' } : undefined);
  function loadPreview(node, { srcdoc, url }) {
    if (window.HexiGridStandalone?.isActive?.()) {
      if (typeof srcdoc !== 'string' || node.getAttribute('sandbox') !== 'allow-scripts') throw new Error('Dimension preview unavailable.');
      node.setAttribute('credentialless', '');
      node.srcdoc = srcdoc;
    } else node.src = url;
  }
  const shelf = window.HexiGridDimensionShelf(library.querySelector('.dimension-shelf'), {
    loadPreview,
    open(item, button) {
      open(item.project, library, button, null, { mode: item.landing ? 'preview' : 'code' });
      panel.querySelector('[data-dimension-title]').textContent = item.title;
      if (item.agent) panel.querySelector('[data-dimension-path]').textContent = item.agent;
    }
  });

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

  function close(restoreFocus = false, replacingViewer = false) {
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
    if (inLibrary && !replacingViewer) {
      folderRequests = new WeakMap();
      shelf.visible(state.activeView === 'dimensions');
    }
    if (restoreFocus) restoreTrigger?.()?.focus();
    restoreTrigger = null;
  }

  async function sourcePaths(project, entries, list, active) {
    const paths = [];
    const folders = [];
    const collect = (items, prefix) => {
      for (const item of items) {
        const path = prefix + item.name;
        if (item.type === 'directory') folders.push(path);
        else if (codeFile.test(path)) paths.push(path);
      }
    };
    collect(entries, '');
    let incomplete = false;
    for (let start = 0; start < folders.length;) {
      if (!active()) return null;
      const batch = folders.slice(start, start + 4);
      start += batch.length;
      const listings = await Promise.allSettled(batch.map(folder => listFolder(project + '/' + folder, active, list)));
      if (!active()) return null;
      listings.forEach((listing, i) => {
        if (listing.status === 'fulfilled') collect(listing.value.entries, batch[i] + '/');
        else incomplete = true;
      });
    }
    return { paths: paths.sort(), incomplete };
  }

  async function listFolder(project, active, list = request) {
    const listing = await list('list', project);
    let after = listing.nextAfter;
    if (!after) return listing;
    const names = new Set(listing.entries.map(item => item.name));
    while (after && active()) {
      const page = await list('list', project, undefined, after);
      if (page.nextAfter === after) throw new Error('Could not load the next files. Refresh Dimensions to retry.');
      for (const entry of page.entries) {
        if (names.has(entry.name)) continue;
        names.add(entry.name);
        listing.entries.push(entry);
      }
      after = page.nextAfter;
    }
    return { entries: listing.entries, project: listing.project };
  }

  function matchingPaths(paths, query) {
    const terms = query.trim().toLowerCase().replaceAll('\\', '/').split(/\s+/);
    return paths.filter(path => terms.every(term => path.toLowerCase().includes(term)));
  }

  function firstSource(entries) {
    const files = entries.filter(item => item.type !== 'directory' && codeFile.test(item.name));
    return (files.find(item => item.name === 'index.html') ||
      files.find(item => /^readme\./i.test(item.name)) || files[0])?.name || '';
  }

  function hasFilesWithoutPreview({ entries, project }) {
    return Boolean(entries.length || project) && firstSource(entries) !== 'index.html';
  }

  function previewAvailable(available) {
    previewButton.disabled = !available;
    previewButton.title = available ? 'Preview' : 'Add index.html to enable a preview';
    previewButton.setAttribute('aria-label', previewButton.title);
  }

  async function render() {
    const run = ++generation;
    const project = selected;
    for (const button of panel.querySelectorAll('[data-dimension-action="preview"], [data-dimension-action="code"]')) {
      button.setAttribute('aria-pressed', String(button.dataset.dimensionAction === mode));
    }
    const existingCode = output.querySelector('.dimension-source');
    if (existingCode) existingCode.hidden = true;
    // The sandbox only exposes saved data. Detaching it would also discard
    // unsaved edits and restart the entire project when returning to Preview.
    if (frame) frame.hidden = mode !== 'preview';
    message(mode === 'preview' ? 'Opening preview…' : 'Loading source…');
    try {
      let listing;
      if (mode === 'preview' && !frame) {
        try {
          const preview = await request('preview', project);
          if (run !== generation) return;
          frame = document.createElement('iframe');
          frame.title = `Preview of ${name(project)}`;
          frame.setAttribute('sandbox', 'allow-scripts');
          frame.referrerPolicy = 'no-referrer';
          frameStorageKey = preview.storageKey || '';
          loadPreview(frame, preview);
        } catch (error) {
          if (run !== generation || error.status !== 404) throw error;
          // Chat references and shared links may point to a project without an entry page.
          listing = await listFolder(project, () => run === generation);
          if (run !== generation) return;
          if (!hasFilesWithoutPreview(listing)) throw error;
          mode = 'code';
          const codeButton = panel.querySelector('[data-dimension-action="code"]');
          previewButton.setAttribute('aria-pressed', 'false');
          codeButton.setAttribute('aria-pressed', 'true');
          if (document.activeElement === previewButton) codeButton.focus({ preventScroll: true });
        }
      }
      if (mode === 'preview') {
        for (const child of output.children) child.hidden = child !== frame;
        if (!frame.isConnected) output.append(frame);
        frame.hidden = false;
      } else {
        const { entries, project: synced } = listing || await listFolder(project, () => run === generation);
        if (run !== generation) return;
        const initialFile = firstSource(entries);
        previewAvailable(!!frame || initialFile === 'index.html');
        const previousFile = sourceFile;
        existingCode?.remove();
        const files = document.createElement('select');
        files.setAttribute('aria-label', 'Source file');
        const source = document.createElement('pre');
        const code = document.createElement('code');
        source.append(code);
        const sourcePanel = document.createElement('div');
        sourcePanel.className = 'dimension-source';
        const controls = document.createElement('div');
        controls.className = 'dimension-source-controls';
        const search = document.createElement('input');
        search.type = 'search';
        search.placeholder = 'Find a file in this project';
        search.setAttribute('aria-label', search.placeholder);
        search.autocomplete = 'off';
        search.value = searchText;
        const results = document.createElement('div');
        results.className = 'dimension-file-results';
        results.hidden = true;
        controls.append(files, search, results);
        sourcePanel.append(controls, source);
        output.append(sourcePanel);
        function options(items, base = '') {
          for (const item of items) {
            const file = base + item.name;
            if (item.type === 'directory') files.add(new Option(`${file}/`, `${file}/`));
            else if (codeFile.test(file)) files.add(new Option(file, file));
          }
        }
        options(entries);
        files.value = initialFile || files.options[0]?.value || '';
        if (previousFile?.includes('/') && !previousFile.endsWith('/')) files.add(new Option(previousFile, previousFile));
        if ([...files.options].some(option => option.value === previousFile)) files.value = previousFile;
        let read = 0;
        let displayed = '';
        source.addEventListener('scroll', () => {
          if (displayed && run === generation) positions.set(displayed, [source.scrollLeft, source.scrollTop]);
        });
        async function load() {
          const nonce = ++read;
          const file = files.value;
          displayed = '';
          code.textContent = '';
          if (!file) {
            controls.hidden = true;
            const downloads = entries.some(item => item.attachment);
            const sourceLink = /^https:\/\//i.test(synced?.url || '');
            if (downloads || sourceLink) {
              const links = projectLinks(synced, entries);
              source.replaceWith(links);
              message(downloads ? 'Download a file to open it on this device.' : 'This project links to an external source.');
            } else {
              code.textContent = entries.map(entry => entry.name).join('\n');
              message(entries.length ? 'These files have no text preview.' : 'This project has no files yet.');
            }
            return;
          }
          try {
            if (file.endsWith('/')) {
              const { entries: nested } = await listFolder(`${project}/${file.slice(0, -1)}`, () => run === generation && read === nonce);
              if (run !== generation || read !== nonce) return;
              for (const option of [...files.options]) if (option.value.startsWith(file) && option.value !== file) option.remove();
              options(nested, file);
              const first = firstSource(nested);
              if (first) { files.value = file + first; await load(); }
              else message(nested.some(item => item.type === 'directory') ? 'Choose a subfolder to see its source files.' : 'No readable source files in this folder.');
              return;
            }
            const result = await request('source', project, file);
            if (run === generation && read === nonce) {
              displayed = sourceFile = file;
              code.textContent = result.text;
              message(/\.(pdf|docx|pptx|xlsx)$/i.test(file) ? 'Extracted text may omit formatting or parts of the document.' : '');
              source.scrollTo(...(positions.get(file) || [0, 0]));
            }
          } catch (error) { if (run === generation && read === nonce) message(error.message); }
        }
        files.addEventListener('change', () => void load());
        let index;
        let pending;
        const active = () => run === generation && !!searchText.trim();
        function find() {
          searchText = search.value;
          results.hidden = !active();
          results.replaceChildren();
          if (results.hidden) return;
          if (!index) {
            results.textContent = 'Searching folders…';
            pending ||= sourcePaths(project, entries, request, active).then(value => {
              pending = null;
              index = value;
              if (active()) find();
            });
            return;
          }
          const matches = matchingPaths(index.paths, searchText);
          const summary = document.createElement('small');
          summary.setAttribute('role', 'status');
          summary.textContent = (matches.length ? matches.length + ' matching file' + (matches.length === 1 ? '' : 's') : 'No matching files')
            + (index.incomplete ? ' · Some folders could not be searched' : '');
          results.append(summary);
          function matchButton(path) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'ghost-button';
            button.textContent = path;
            button.addEventListener('click', () => {
              if (![...files.options].some(option => option.value === path)) files.add(new Option(path, path));
              files.value = path;
              search.value = '';
              find();
              files.focus();
              void load();
            });
            return button;
          }
          function showBatch(start) {
            const batch = matches.slice(start, start + 50).map(matchButton);
            results.append(...batch);
            if (start) batch[0].focus();
            const next = start + batch.length;
            if (next >= matches.length) return;
            const more = document.createElement('button');
            more.type = 'button';
            more.className = 'ghost-button dimension-more-files';
            more.textContent = `Show ${Math.min(50, matches.length - next)} more`;
            more.onclick = () => { more.remove(); showBatch(next); };
            results.append(more);
          }
          showBatch(0);
        }
        search.addEventListener('input', find);
        controls.addEventListener('keydown', event => {
          if (event.isComposing || results.hidden) return;
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            search.value = '';
            find();
            search.focus();
          } else if (event.target === search && event.key === 'Enter') {
            event.preventDefault();
            results.querySelector('button')?.click();
          }
        });
        find();
        await load();
      }
      if (run === generation && mode === 'preview') message();
    } catch (error) {
      if (run === generation) message(error.status === 404 ? 'This Dimension is unavailable on this HexiGrid host.' : error.message);
    }
  }

  const currentSelection = () => ({ project: selected, mode, file: sourceFile, positions, searchText });
  const isLibraryBranch = project => librarySelection?.project === project || librarySelection?.project.startsWith(`${project}/`);

  function syncLibrarySelection() {
    const parts = selected.split('/');
    for (let depth = 1; depth <= parts.length; depth++) {
      const path = parts.slice(0, depth).join('/');
      const branch = tree.querySelector(`[data-dimension-folder="${CSS.escape(path)}"]`);
      if (!branch) break;
      if (!branch.open) branch.open = true;
    }
    tree.querySelector('[data-dimension-library-project][aria-current]')?.removeAttribute('aria-current');
    tree.querySelector(`[data-dimension-library-project="${CSS.escape(selected)}"]`)?.setAttribute('aria-current', 'true');
  }

  function open(project, host, button, replacement, selection) {
    if (!host) return;
    if (host === library && panel.parentElement === library && selected === project) {
      // Opening a project again is navigation. Only Reload restarts its sandbox.
      const next = selection?.mode || mode;
      if (mode !== next) {
        mode = next;
        if (mode === 'preview') previewAvailable(true);
        void render();
      }
      panel.querySelector(`[data-dimension-action="${mode}"]`).focus({ preventScroll: true });
      return;
    }
    const enteringLibrary = host === library && panel.parentElement !== library;
    close(false, host === library);
    previewAvailable(true);
    selected = project;
    window.HexiGridCreations?.dimension(panel, project);
    mode = selection?.mode || 'preview';
    sourceFile = selection?.file || '';
    positions = selection?.positions || new Map();
    searchText = selection?.searchText || '';
    restoreTrigger = () => host === library
      ? library.querySelector('.dimension-shelf [aria-current=true]') || library.querySelector('[data-shelf-search]')
      : button?.isConnected ? button : replacement?.();
    displayedRoom = host === roomLayout ? document.querySelector('#messageList').dataset.roomId : '';
    panel.querySelector('[data-dimension-action="library"]').hidden = host === library;
    panel.querySelector('[data-dimension-action="copy-for-chat"]').hidden =
      !project.startsWith('linked-agent-projects/') || !!window.HexiGridStandalone?.isActive?.();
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
      shelf.visible(false);
      librarySelection = currentSelection();
      syncLibrarySelection();
      if (enteringLibrary) void populate(tree);
    }
    panel.hidden = false;
    panel.querySelector(`[data-dimension-action="${mode}"]`).focus({ preventScroll: true });
    void render();
  }

  function projectLinks(synced, entries) {
    const links = document.createElement('div');
    links.className = 'dimension-project-links';
    if (/^https:\/\//i.test(synced?.url || '')) {
      const source = document.createElement('a');
      source.href = synced.url;
      source.target = '_blank';
      source.rel = 'noopener noreferrer';
      source.textContent = 'Open source';
      links.append(source);
    }
    for (const entry of entries.filter(item => item.attachment)) {
      const url = window.HexiGridStandalone?.isActive?.()
        ? window.HexiGridStandalone.attachmentUrl(entry.attachment, entry.agentId)
        : '/api/workspace/file?' + new URLSearchParams({ path: entry.attachment, download: '1' });
      if (!url) {
        links.append(Object.assign(document.createElement('span'), { textContent: entry.name + ' unavailable on this device.' }));
        continue;
      }
      const file = document.createElement('a');
      file.href = url;
      file.download = entry.name;
      file.textContent = entry.name;
      file.setAttribute('aria-label', `Download ${entry.name}`);
      file.className = 'dimension-file-download';
      links.append(file);
    }
    return links;
  }

  function* folderControls(parent) {
    for (let child = parent.firstChild; child; child = child.nextSibling) {
      if (child.localName === 'summary' || child.localName === 'button' || child.localName === 'a') yield child;
      else if (child.localName === 'details' || child.localName === 'div') {
        if (parent.localName !== 'details' || parent.hasAttribute('open')) yield* folderControls(child);
      }
    }
  }

  function folderNavigation(root, target, key) {
    const folder = target.localName === 'summary' ? target.parentNode : null;
    if (key === 'ArrowRight') {
      if (!folder) return target;
      if (!folder.hasAttribute('open')) folder.setAttribute('open', '');
      else for (const control of folderControls(folder)) if (control !== target) return control;
      return target;
    }
    if (key === 'ArrowLeft') {
      if (folder?.hasAttribute('open')) {
        folder.removeAttribute('open');
        return target;
      }
      for (let parent = (folder || target).parentNode; parent && parent !== root; parent = parent.parentNode) {
        if (parent.localName === 'details') return folderControls(parent).next().value;
      }
      return target;
    }
    let previous;
    for (const control of folderControls(root)) {
      if (key === 'Home' || (key === 'ArrowDown' && previous === target)) return control;
      if (key === 'ArrowUp' && control === target) return previous || target;
      previous = control;
    }
    return key === 'End' ? previous : target;
  }

  tree.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey ||
        !['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
    const target = event.target.closest('summary, button, a');
    if (!target) return;
    event.preventDefault();
    folderNavigation(tree, target, event.key)?.focus();
  });

  function reconcileFolder(container, items, focused) {
    // Move siblings around the focused branch. Moving the branch itself with
    // insertBefore would blur its control, even if we restore focus afterwards.
    let pinned = focused;
    while (pinned && pinned.parentNode !== container) pinned = pinned.parentNode;
    const keep = new Set(items);
    for (const child of Array.from(container.childNodes)) if (!keep.has(child)) container.removeChild(child);
    let next = null;
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i];
      if (item !== pinned && (item.parentNode !== container || item.nextSibling !== next)) container.insertBefore(item, next);
      next = item;
    }
  }

  function updateFolder(container, items) {
    const children = Array.from(container.childNodes);
    if (children.length === items.length && children.every((child, index) => child === items[index])) return;
    const focused = tree.contains(document.activeElement) ? document.activeElement : null;
    const bounds = focused?.getBoundingClientRect();
    const viewport = focused && tree.parentElement.getBoundingClientRect();
    const index = focused ? children.findIndex(child => child.contains(focused)) : -1;
    reconcileFolder(container, items, focused);
    if (!focused) return;
    if (focused.isConnected) {
      // Follow the control only if the user hasn't scrolled away from it.
      if (bounds.bottom > viewport.top && bounds.top < viewport.bottom) {
        const delta = focused.getBoundingClientRect().top - bounds.top;
        if (delta) tree.parentElement.scrollTop += delta;
      }
      return;
    }
    const link = focused.href && [...container.querySelectorAll(':scope > .dimension-project-links a')].find(node => node.href === focused.href);
    const neighbor = items[Math.min(index, items.length - 1)];
    const control = neighbor?.matches('button') ? neighbor : neighbor?.querySelector('summary, a');
    const fallback = container === tree ? library.querySelector('.dimension-library h2') : container.previousElementSibling;
    (link || control || fallback)?.focus({ preventScroll: true });
  }

  function folderFeedback(container, text) {
    const feedback = container.querySelector(':scope > .microcopy') || document.createElement('p');
    if (!feedback.isConnected) feedback.className = 'microcopy';
    if (feedback.textContent !== text) feedback.textContent = text;
    return feedback;
  }

  async function populate(container, project = '') {
    const visible = () => state.activeView === 'dimensions' && panel.parentElement === library &&
      container.isConnected && !container.closest('details:not([open])') && !workspaceLocked();
    if (!visible()) return;
    if (document.hidden) { refreshWhenVisible = true; return; }
    const requests = folderRequests;
    if (requests.has(container)) {
      // Changes arriving during a slow listing need one more read, not a
      // competing render that can overwrite a newer response.
      requests.set(container, true);
      return;
    }
    requests.set(container, false);
    if (!container.hasChildNodes()) container.append(folderFeedback(container, 'Loading Dimensions…'));
    try {
      const { entries, project: synced } = await listFolder(project, () =>
        requests === folderRequests && !requests.get(container) && visible() && !document.hidden);
      if (requests !== folderRequests || requests.get(container) || !visible()) return;
      if (document.hidden) { refreshWhenVisible = true; return; }
      const items = [];
      const initialFile = project && firstSource(entries);
      const hasPreview = initialFile === 'index.html';
      if (initialFile) {
        let button = container.querySelector(':scope > .dimension-launch');
        if (!button) {
          button = document.createElement('button');
          button.type = 'button';
          button.className = 'dimension-launch';
          button.dataset.dimensionLibraryProject = project;
          if (selected === project) button.setAttribute('aria-current', 'true');
        }
        const label = hasPreview ? 'Open preview' : 'Open files';
        if (button.textContent !== label) {
          button.textContent = label;
          button.onclick = () => open(project, library, button, null, { mode: hasPreview ? 'preview' : 'code' });
        }
        const accessibleName = label + ' of ' + (synced?.title || name(project));
        if (button.getAttribute('aria-label') !== accessibleName) button.setAttribute('aria-label', accessibleName);
        items.push(button);
      }
      if (synced) {
        if (synced.title && selected === project) {
          const title = panel.querySelector('[data-dimension-title]');
          const path = panel.querySelector('[data-dimension-path]');
          if (title.textContent !== synced.title) title.textContent = synced.title;
          if (path.textContent !== (synced.agent || '')) path.textContent = synced.agent || '';
        }
        const links = projectLinks(synced, entries);
        const previous = container.querySelector(':scope > .dimension-project-links');
        if (links.childElementCount) items.push(previous?.isEqualNode(links) ? previous : links);
      }
      const folders = entries.filter(item => item.type === 'directory');
      const branches = new Map([...container.querySelectorAll(':scope > details')].map(branch => [branch.dataset.dimensionFolder, branch]));
      for (const folder of folders) {
        const childProject = [project, folder.name].filter(Boolean).join('/');
        let details = branches.get(childProject);
        if (!details) {
          details = document.createElement('details');
          details.dataset.dimensionFolder = childProject;
          const children = document.createElement('div');
          details.append(document.createElement('summary'), children);
          details.addEventListener('toggle', () => {
            if (details.open) void populate(children, childProject);
          });
          if (isLibraryBranch(childProject) ||
            (folders.length === 1 && !hasPreview && (!project || !project.includes('/')))) details.open = true;
        } else if (details.open) void populate(details.lastElementChild, childProject);
        const title = folder.title || name(childProject);
        if (details.firstElementChild.textContent !== title) details.firstElementChild.textContent = title;
        items.push(details);
      }
      if (!items.length) {
        items.push(folderFeedback(container, synced ? 'No files or source link were included.'
          : project ? 'No preview or subfolders here.' : 'Ask a connected agent to build a Dimension, then open it here.'));
      }
      updateFolder(container, items);
    } catch (error) {
      if (requests !== folderRequests || requests.get(container) || !visible()) return;
      if (document.hidden) { refreshWhenVisible = true; return; }
      const feedback = folderFeedback(container, error.message);
      if (!feedback.isConnected) updateFolder(container, [feedback, ...container.childNodes]);
    } finally {
      const again = requests.get(container);
      requests.delete(container);
      if (again && requests === folderRequests) void populate(container, project);
    }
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
  window.addEventListener('hexigrid:temporary-workspace-closed', resetLibrary);
  window.addEventListener('hexigrid:workspace-unlocked', resetLibrary);
  let syncRefresh;
  function resetLibrary(event) {
    clearTimeout(syncRefresh);
    refreshWhenVisible = false;
    folderRequests = new WeakMap();
    librarySelection = undefined;
    positions = new Map();
    selected = displayedRoom = searchText = sourceFile = '';
    // Clear the previous workspace before showing the shelf or requesting new previews.
    close(false, true);
    tree.replaceChildren();
    shelf.visible(false);
    shelf.reset();
    if (event.type === 'hexigrid:workspace-unlocked' && state.activeView === 'dimensions' && !workspaceLocked()) {
      shelf.visible(true);
    }
  }
  function refreshLibrary(force = false) {
    if (document.hidden && !force) { refreshWhenVisible = true; return; }
    return panel.parentElement === library ? populate(tree) : shelf.refresh(force);
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !refreshWhenVisible) return;
    refreshWhenVisible = false;
    if (state.activeView === 'dimensions' && !workspaceLocked()) void refreshLibrary();
  });
  window.addEventListener('hexigrid:memory-changed', () => {
    if (state.activeView !== 'dimensions') return;
    clearTimeout(syncRefresh);
    syncRefresh = setTimeout(() => {
      if (state.activeView === 'dimensions') void refreshLibrary();
    }, 250);
  });
  window.addEventListener('hexigrid:view-change', ({ detail }) => {
    const host = { room: roomLayout, live: liveView(), dimensions: library }[detail.view];
    if (host !== library && panel.parentElement === library) librarySelection = currentSelection();
    if (panel.parentElement !== host) close();
    if (host === library && panel.parentElement === library) void populate(tree);
    if (host === library && librarySelection && !panel.isConnected) open(librarySelection.project, host, null, null, librarySelection);
    shelf.visible(host === library && !library.classList.contains('dimension-open'));
  });
  window.HexiGridDimensions = Object.freeze({
    searchLibrary(query) {
      librarySelection = undefined;
      if (panel.parentElement === library) close();
      if (state.activeView !== 'dimensions') showView('dimensions');
      const search = library.querySelector('[data-shelf-search]');
      search.value = query;
      search.dispatchEvent(new Event('input'));
      search.focus();
    },
    refreshLibrary: () => refreshLibrary(true),
    renderMessage,
    readMessage,
    spokenText(content) {
      const { drafts, cards, text } = readMessage(content);
      return text || (drafts.length || cards.length ? 'I shared a Dimension in the transcript.' : '');
    },
    currentRoomProject(roomId) { return panel.parentElement === roomLayout && displayedRoom === roomId && roomLayout.classList.contains('dimension-open') ? selected : ''; },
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
