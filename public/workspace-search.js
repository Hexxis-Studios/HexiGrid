let workspaceFinderTimer = 0;
let workspaceFinderGeneration = 0;
let pendingSearchKeys = null;

function workspaceDestinations(query) {
  const phrase = guideText(query);
  const matches = [];
  if (phrase) {
    // Use the installed navigation so device-specific and hidden tools stay out.
    const words = phrase.split(/\s+/);
    const views = [];
    for (const button of document.querySelectorAll('.primary-nav button[data-view]')) {
      const id = button.dataset.view;
      if (!id || button.disabled || button.closest('[hidden]')) continue;
      const title = button.getAttribute('aria-label') || button.title;
      if (!title) continue;
      const section = button.closest('[data-nav-category]')?.querySelector('summary')?.textContent?.trim() || '';
      const name = guideText(title);
      const context = guideText(section + ' ' + title);
      if (!words.every(word => context.includes(word))) continue;
      views.push({kind:'view', id, title, subtitle:section, rank:name === phrase ? 0 : name.startsWith(phrase) ? 1 : name.includes(phrase) ? 2 : 3});
    }
    matches.push(...views.sort((a,b) => a.rank - b.rank).slice(0,5));
    for (const button of document.querySelectorAll('.settings-section-nav [data-settings-section]:not([hidden])')) {
      const title = button.textContent.trim();
      if (guideText(title).includes(phrase)) matches.push({
        kind:'setting', id:button.dataset.settingsSection, title, subtitle:'Open settings'
      });
    }
    for (const { key, topic, answer } of matchingGuides(guideTopics, query).slice(0, 3)) {
      matches.push({ kind:'guide', id:key, title:answer?.label || topic.title, subtitle:answer?.answer || topic.summary });
    }
  }
  // Defer directory walks and full-text file reads until the user chooses a scope.
  if (!isStandaloneBrowser() && window.HexiGridDimensions?.searchLibrary)
    matches.push({ kind:'dimension', id:'dimensions', title:'Find “' + query + '” in Dimensions', subtitle:'Project titles, folders and agents' });
  if (!isStandaloneBrowser() && $('#workspaceSearchQuery') && typeof searchWorkspace === 'function')
    matches.push({ kind:'file', id:'workspace', title:'Search files for “' + query + '”', subtitle:'Search readable files in Workspace' });
  return matches;
}

function workspaceSearchKeys(event) {
  if (event.isComposing || !['Enter','ArrowDown','ArrowUp'].includes(event.key)) return;
  const input = $('#globalSearchInput');
  const options = [...document.querySelectorAll('#globalSearchResults [data-action="open-workspace-search-result"]')];
  if (!options.length && event.target === input && pendingSearchKeys) {
    event.preventDefault();
    if (event.key === 'Enter') pendingSearchKeys.open = true;
    else if (!pendingSearchKeys.open) pendingSearchKeys.offset += event.key === 'ArrowDown' ? 1 : -1;
    return;
  }
  if (!options.length || event.target !== input && !options.includes(event.target)) return;
  event.preventDefault();
  if (event.key === 'Enter') { (event.target === input ? options[0] : event.target).click(); return; }
  const index = options.indexOf(event.target) + (event.key === 'ArrowDown' ? 1 : -1);
  (index < 0 && event.target === input ? options.at(-1) : options[index] || input).focus();
}

function openWorkspaceSearch() {
  const dialog = $('#globalSearchDialog');
  if (!dialog) return;
  if (!dialog.open) dialog.showModal();
  const input = $('#globalSearchInput');
  if (input.dataset.searchBound !== 'true') {
    input.addEventListener('input', event => scheduleWorkspaceSearch(event.target.value));
    dialog.addEventListener('keydown', workspaceSearchKeys);
    dialog.addEventListener('close', resetWorkspaceSearch);
    input.dataset.searchBound = 'true';
  }
  resetWorkspaceSearch();
  input.value = '';
  $('#globalSearchStatus').textContent = 'Search stays on this device. Enter at least 2 characters.';
  $('#globalSearchResults').innerHTML = '';
  requestAnimationFrame(() => input.focus());
}

function closeWorkspaceSearch() {
  const dialog = $('#globalSearchDialog');
  if (dialog?.open) dialog.close();
}

function scheduleWorkspaceSearch(query) {
  clearTimeout(workspaceFinderTimer);
  ++workspaceFinderGeneration;
  const trimmed = query.trim();
  const results = $('#globalSearchResults');
  const status = $('#globalSearchStatus');
  pendingSearchKeys = null;
  results.replaceChildren();
  if (trimmed.length < 2) {
    status.textContent = 'Search stays on this device. Enter at least 2 characters.';
    return;
  }
  pendingSearchKeys = { offset:0, open:false };
  status.textContent = 'Searching this workspace…';
  workspaceFinderTimer = window.setTimeout(() => void runWorkspaceSearch(trimmed), 220);
}

async function runWorkspaceSearch(query) {
  const generation = ++workspaceFinderGeneration;
  const results = $('#globalSearchResults');
  const status = $('#globalSearchStatus');
  try {
    const response = await api(`/api/search?q=${encodeURIComponent(query)}`);
    if (generation !== workspaceFinderGeneration || !$('#globalSearchDialog')?.open || $('#globalSearchInput').value.trim() !== query) return;
    const items = [...(response.results || [])];
    const destinations = workspaceDestinations(query);
    // Exact Help or Settings titles should not be buried by incidental chat mentions.
    const title = guideText(query);
    const exact = destinations.filter(item => ['view','guide','setting'].includes(item.kind) && guideText(item.title) === title);
    items.splice(Math.min(items.length, 5), 0, ...destinations.filter(item => !exact.includes(item)));
    items.unshift(...exact);
    const labels = { view:'Open', setting:'Settings', guide:'Help', file:'Files', dimension:'Dimensions', chat: 'Chat', agent: 'Agent', task: 'Task', 'memory-note': 'Memory', 'memory-fact': 'Memory fact', 'memory-skill': 'Skill' };
    const icons = { setting:'settings', guide:'guide', file:'file', dimension:'folder', chat: 'chat', agent: 'agents', task: 'tasks', 'memory-note': 'memory', 'memory-fact': 'memory', 'memory-skill': 'skill' };
    results.innerHTML = items.length ? items.map(item => `<button type="button" class="workspace-search-result workspace-search-${['chat', 'agent', 'task', 'memory-note', 'memory-fact', 'memory-skill'].includes(item.kind) ? item.kind : 'other'}" role="option" data-action="open-workspace-search-result" data-result-kind="${escapeHtml(item.kind)}" data-result-id="${escapeHtml(item.id)}" data-result-agent="${escapeHtml(item.agentId || '')}" data-result-store="${escapeHtml(item.store || '')}" data-result-message="${escapeHtml(item.messageId || '')}" data-result-query="${escapeHtml(query)}"><span class="workspace-search-kind" data-icon="${icons[item.kind] || 'activity'}" aria-hidden="true"></span><span class="workspace-search-copy"><strong>${escapeHtml(item.title || 'Untitled')}</strong><small>${escapeHtml(item.subtitle || '')}</small>${item.excerpt ? `<em>${escapeHtml(item.excerpt)}</em>` : ''}</span><span class="workspace-search-type">${labels[item.kind] || 'Result'}</span></button>`).join('') : '<div class="workspace-search-empty"><strong>No matches found</strong><span>Try an agent name, chat phrase, task, or saved memory.</span></div>';
    status.textContent = items.length ? '↑ ↓ to select · Enter to open' : 'No matches found.';
    const keys = pendingSearchKeys;
    pendingSearchKeys = null;
    if (keys && items.length && document.activeElement === $('#globalSearchInput') && (keys.offset || keys.open)) {
      const index = ((keys.offset % (items.length + 1)) + items.length + 1) % (items.length + 1);
      const option = results.querySelectorAll('[data-action="open-workspace-search-result"]')[Math.max(0, index - 1)];
      if (keys.open) option?.click();
      else if (index) option?.focus();
    }
  } catch (error) {
    if (generation !== workspaceFinderGeneration) return;
    pendingSearchKeys = null;
    results.innerHTML = '<div class="workspace-search-empty"><strong>Search is unavailable</strong><span>Check that HexiGrid is connected, then try again.</span></div>';
    status.textContent = `Search failed: ${error.message || 'local search request failed.'}`;
  }
}

async function openWorkspaceSearchResult(target) {
  const { resultKind: kind, resultId: id, resultAgent: agentId, resultStore: store, resultMessage: messageId, resultQuery: query } = target.dataset;
  closeWorkspaceSearch();
  if (kind === 'view') {
    const button = [...document.querySelectorAll('.primary-nav button[data-view]')].find(item =>
      item.dataset.view === id && !item.disabled && !item.closest('[hidden]'));
    button?.click();
  } else if (kind === 'guide') {
    openGuideTopic(id, query);
    const heading = $('#guideDrawerTitle');
    heading.tabIndex = -1;
    heading.focus({ preventScroll:true });
  } else if (kind === 'setting') {
    showView('settings');
    document.querySelector(`.settings-section-nav [data-settings-section="${CSS.escape(id)}"]:not([hidden])`)?.click();
  } else if (kind === 'dimension') {
    window.HexiGridDimensions.searchLibrary(query);
  } else if (kind === 'file') {
    showView('workspace');
    setWorkspacePane('files');
    $('#workspaceSearchQuery').value = query;
    await searchWorkspace();
    if (state.activeView === 'workspace') $('#workspaceSearchQuery').focus();
  } else if (kind === 'chat') {
    if (!openChatMessage(id, messageId) && !openChatMessage(id)) notify('That chat is no longer available.', true);
  } else if (kind === 'agent') {
    showView('agents');
    const search = $('#agentSearch');
    search.value = target.querySelector('strong')?.textContent || '';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    requestAnimationFrame(() => document.querySelector(`[data-agent-id="${CSS.escape(id)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
  } else if (kind === 'task') {
    openTaskCard(id);
  } else if (kind.startsWith('memory-')) {
    const resultStore = store || (kind === 'memory-fact' ? 'facts' : kind === 'memory-skill' ? 'skills' : 'notes');
    showView(resultStore === 'skills' ? 'skills' : 'memory');
    if (id && agentId && await state.memoryRecall?.focusRecord({ agentId, store: resultStore, id })) return;
    const agentPicker = $('#memoryRecallAgent');
    const storePicker = $('#memoryRecallStore');
    const queryInput = $('#memoryRecallQuery');
    if (agentPicker && agentId) agentPicker.value = agentId;
    if (storePicker) storePicker.value = resultStore;
    if (queryInput) queryInput.value = query || '';
    if (state.memoryRecall) await state.memoryRecall.refresh();
  }
}

function resetWorkspaceSearch() {
  pendingSearchKeys = null;
  clearTimeout(workspaceFinderTimer);
  ++workspaceFinderGeneration;
}
