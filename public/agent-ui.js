/* Agent roster, profile editor, pictures, duplication, and removal. */
const CODEX_REASONING_EFFORT_ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
function usesPairedAgentModel(item, transport = profileReplyTransport(item, state.data)) {
  return Boolean(item && (['ilands-link', 'agent-link'].includes(transport) || (state.data.agentLinks || []).some(link =>
    link.agentId === item.id && link.purpose !== 'profile-return' && (link.authorizationStatus || link.status) === 'connected' &&
    (!Array.isArray(link.capabilities) || link.capabilities.includes('messages')))));
}

function profileReplyTransport(item, workspace) {
  // Older profile edits persisted the paired label. Only repair a local model
  // with an explicit phone pairing, never a disconnected desktop Link.
  if (workspace?.bridge?.standaloneBrowser && item?.transport === 'agent-link' &&
      item.status === 'local_ready' && /^provider:[^:]+:.+/.test(item.model) &&
      !item.bindings?.routes?.some(route => route.kind === 'agent-link') &&
      workspace.agentLinks?.some(link => link.agentId === item.id && (link.authorizationStatus || link.status) === 'connected' &&
        (link.purpose === 'profile-return' || (Array.isArray(link.capabilities) && !link.capabilities.includes('messages'))))) {
    return 'browser';
  }
  return item?.transport;
}

function editedAgentTransport(item, source, workspace) {
  const saved = profileReplyTransport(item, workspace);
  if (saved === 'browser' && source === 'local-opencode') return 'browser';
  // Phone Links route messages independently of the profile's saved model.
  if (workspace?.bridge?.standaloneBrowser && source === 'agent-link' && ['browser', 'local-opencode'].includes(saved)) return saved;
  // Save permissions can switch the desktop route while the profile is open.
  // The locked source field still shows the route from when the editor opened.
  if (((saved === 'local-opencode' && source === 'agent-link') || (saved === 'agent-link' && source === 'local-opencode')) &&
      workspace?.agentLinks?.some(link => link.agentId === item.id && link.purpose !== 'profile-return' &&
        (link.authorizationStatus || link.status) === 'connected' && Array.isArray(link.capabilities) &&
        link.capabilities.includes('messages') === (saved === 'agent-link'))) return saved;
  return source;
}

function savedAgentProvider(modelId) {
  const match = /^provider:([^:]+):/.exec(String(modelId || ''));
  return match ? state.data.providers?.find(provider => provider.id === match[1]) : undefined;
}

function agentSavedModelLabel(id, provider) {
  const value = String(id || '');
  const codex = /^harness:codex:model:([A-Za-z0-9._-]+)$/.exec(value);
  if (codex) return `Codex · ${codex[1]} · not in current model list`;
  if (value.startsWith('provider:')) return provider ? modelLabelForSavedProvider(provider, value) : 'Disconnected model';
  return value || 'Default';
}

function renderAgentCard(item) {
  const source = usesPairedAgentModel(item) ? "Agent Link" : ['local-opencode', 'browser'].includes(item.transport) ? "Local" : "iLands";
  const presence = agentRosterConnectionState(item);
  const specialties = Array.isArray(item.specialties) ? item.specialties.filter(value => typeof value === 'string' && value.trim()).slice(0, 3) : [];
  const specialtySummary = specialties.length
    ? `<div class="agent-card-specialties" aria-label="Specialties">${specialties.map(value => `<span>${escapeHtml(value)}</span>`).join('')}${item.specialties.length > specialties.length ? `<span>+${item.specialties.length - specialties.length}</span>` : ''}</div>`
    : '<div class="agent-card-specialties is-empty">Specialties not set</div>';
  const profileAvatar = window.HexiGridAgentProfileAvatar?.(item) || avatarMarkup(item);
  return `<article class="agent-card"><div class="agent-card-head">${profileAvatar}<div><h4>${escapeHtml(agentListLabel(item))}</h4><div class="account">${escapeHtml(agentRosterAccountLabel(item))}</div></div><div class="agent-card-actions"><button class="ghost-button" aria-label="Open ${escapeHtml(agentListLabel(item))} profile" data-action="edit-agent" data-agent-id="${item.id}">Open</button></div></div>${specialtySummary}<div class="agent-presence"><span class="presence-wave"><i></i><i></i><i></i></span><span>${item.personality ? "Personality ready" : "Personality needs detail"}</span></div><div class="agent-card-footer"><div class="status-label ${presence.className}"><span></span>${escapeHtml(presence.label)}</div><span class="tag">${source}</span></div></article>`;
}

function agentRosterAccountLabel(item) {
  if (item.transport === 'browser' && item.accountLabel === 'Standalone browser' && window.HexiGridAndroidProviderHttp) return 'On this device';
  if (item.transport === 'local-opencode' && item.accountLabel === 'Local Codex') return 'Created in HexiGrid';
  if (usesPairedAgentModel(item) && item.accountLabel === "Existing iLands account") return "Agent profile";
  const label = item.accountLabel?.trim();
  if (label) return label;
  if (agentRosterLink(item)) return 'Agent Link paired';
  if (item.transport === 'local-opencode' && item.codexPoolAccountId) return 'Codex pool account assigned';
  if (item.transport === 'local-opencode' && String(item.model || '').startsWith('harness:opencode:')) return 'Uses the installed OpenCode connection';
  if (item.transport === 'ilands-runner' && item.runnerProfileId && item.ilandsAgentId) return 'iLands Runner linked';
  return 'No account linked';
}

function agentRosterLink(item) {
  return (state.data.agentLinks || [])
    .filter((link) => link.agentId === item.id && (link.authorizationStatus || link.status) === "connected" && link.purpose !== 'profile-return')
    .sort((a, b) => Date.parse(b.connectedAt || 0) - Date.parse(a.connectedAt || 0))[0] || null;
}

function agentRosterPresence(link) {
  const presence = window.HexiGridViewRenderers.linkPresence(link);
  return { label: presence.label, className: presence.state === 'online' ? 'linked' : '' };
}

function agentRosterSource(item) {
  if (usesPairedAgentModel(item)) return 'agent-link';
  return ['local-opencode', 'browser'].includes(item.transport) ? 'local' : 'ilands';
}

function agentRosterConnectionState(item) {
  const link = agentRosterLink(item);
  if (link && usesPairedAgentModel(item)) {
    const presence = window.HexiGridViewRenderers.linkPresence(link);
    const health = presence.state === 'online' ? 'ready' : ['Paired · heartbeat idle', 'Paired · idle'].includes(presence.label) ? 'waiting' : 'attention';
    return { label: presence.label, className: presence.state === 'online' ? 'linked' : '', health };
  }
  if (usesPairedAgentModel(item)) return { label: 'No active link', className: '', health: 'attention' };
  const savedModel = String(item.model || '');
  if (['local-opencode', 'browser'].includes(item.transport)) {
    if (savedModel.startsWith('provider:')) {
      const provider = savedAgentProvider(savedModel);
      const model = modelInfo(savedModel);
      if (provider && (provider.lastError || provider.requiresLocalApproval || provider.invalid || provider.enabled === false)) {
        const issue = window.HexiGridConnections.provider(provider, {
          account: providerUsesAccountSignIn(provider), models: model ? [model] : [], allowed: modelAllowedByPreference
        });
        return { label: issue.label, className: '', health: 'attention' };
      }
      if (model && modelAllowedByPreference(model)) return { label: 'Connected', className: 'linked', health: 'ready' };
      const label = model ? 'Unavailable under model policy' : provider && !provider.hasKey && providerUsesAccountSignIn(provider)
        ? 'Sign-in needed' : 'Model unavailable';
      return { label, className: '', health: 'attention' };
    }
    if (state.data.bridge?.standaloneBrowser && savedModel.startsWith('harness:')) {
      return { label: 'Needs desktop', className: '', health: 'attention' };
    }
    if (savedModel.startsWith('harness:')) {
      const model = modelInfo(savedModel);
      const toolId = savedModel.split(':')[1];
      const tool = state.data.harnesses?.find(entry => entry.id === toolId);
      if (tool && !item.codexPoolAccountId) {
        const issue = window.HexiGridConnections.tool(tool, state.data.modelCatalog || [], modelAllowedByPreference);
        if (issue.kind !== 'ready' && issue.kind !== 'restricted') return { label: issue.label, className: '', health: 'attention' };
        if (!tool.connected) return { label: issue.label, className: '', health: 'attention' };
      }
      if (!model) return { label: toolId === 'opencode' ? 'OpenCode model unavailable' : 'Model unavailable', className: '', health: 'attention' };
      if (!modelAllowedByPreference(model)) return { label: 'Unavailable under model policy', className: '', health: 'attention' };
    }
    if (item.transport === 'browser' && !modelInfo(savedModel)) {
      return { label: savedModel ? 'Model unavailable' : 'Choose a model', className: '', health: 'attention' };
    }
  }
  if (item.transport === 'local-opencode' && item.codexPoolAccountId) return { ...window.HexiGridViewRenderers.poolAgentStanding(item), className: '' };
  const ready = ['local-opencode', 'browser'].includes(item.transport) ? item.status === 'local_ready' : item.status === 'connected';
  return { label: statusLabel(item.status), className: statusClass(item.status), health: ready ? 'ready' : 'attention' };
}

function agentLearningPreference(item) {
  return item?.learnFromConversations === true ||
    (item?.learnFromConversations === undefined && ['local-opencode', 'agent-link', 'ilands-link'].includes(item?.transport));
}

function agentLearningPatch(transport, enabled) {
  return ['local-opencode', 'ilands-link', 'agent-link'].includes(transport) ? { learnFromConversations: Boolean(enabled) } : {};
}

function agentLearningModelOptions(selected = '', paired = false) {
  const models = availableModels().filter(model => {
    const provider = state.data.providers?.find(item => item.id === model.providerId);
    if (!provider?.enabled || provider.local !== true || provider.hasKey || model.browser) return false;
    try {
      const url = new URL(provider.baseUrl);
      return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    } catch { return false; }
  });
  const options = models.map(model => `<option value="${escapeHtml(model.id)}" ${model.id === selected ? 'selected' : ''}>${escapeHtml(model.label)}</option>`);
  if (selected && !models.some(model => model.id === selected)) options.unshift(`<option value="${escapeHtml(selected)}" selected>Saved learning model unavailable</option>`);
  return `<option value="" ${selected ? '' : 'selected'}>${paired ? 'Choose a local learning model' : 'Use conversation model when local'}</option>${options.join('')}`;
}

function rosterAutonomyButton(item, label) {
  if (state.data.bridge?.standaloneBrowser || !isHostBrowser()) return '';
  const active = item.autonomy?.enabled === true;
  const action = active ? 'Pause' : item.autonomy ? 'Resume' : 'Enable';
  return `<button type="button" class="ghost-button" data-action="set-agent-autonomy" data-agent-id="${escapeHtml(item.id)}" data-enabled="${!active}" aria-label="${action} autonomy for ${escapeHtml(label)}">${action} autonomy</button>`;
}

async function setRosterAutonomy(button) {
  const { agentId, enabled } = button.dataset;
  const item = agent(agentId);
  const enable = enabled === 'true';
  if (!item || button.disabled || enable === (item.autonomy?.enabled === true)) return;
  const label = agentListLabel(item);
  if (enable && !await userConfirm(`Allow autonomous activity for ${label}?`,
    'This agent can work and start conversations within its saved permissions. Check-ins can use credits even without a reply.' +
    (hasNativeIlandsLink(item) ? ' Autonomous wake emails stay off unless you enable them in Edit profile.' : ''),
    'Allow autonomy')) return;
  button.disabled = true;
  try {
    const response = await api(`/api/agents/${encodeURIComponent(agentId)}`, {
      method: 'PATCH', body: JSON.stringify({ autonomyEnabled: enable })
    });
    if (response.agent?.autonomy?.enabled !== enable) throw new Error('Could not verify the autonomy setting. Refresh the agent list.');
    const index = state.data.agents.findIndex(candidate => candidate.id === agentId);
    if (index < 0) return;
    state.data.agents[index] = response.agent;
    renderAgents();
    document.querySelector(`[data-action="set-agent-autonomy"][data-agent-id="${CSS.escape(agentId)}"]`)?.focus({ preventScroll: true });
    notify(`${label} · Autonomous activity ${enable ? 'enabled' : 'paused'}.`);
  } catch (error) {
    notify(error.message, true);
  } finally {
    button.disabled = false;
  }
}

const phoneRosterRender = new WeakMap();
function renderAgents() {
  const query = $("#agentSearch").value.trim().toLowerCase();
  const terms = query.split(/\s+/);
  const sourceFilter = $('#agentSourceFilter').value;
  const statusFilter = $('#agentStatusFilter').value;
  const sortBy = $('#agentSort').value;
  const allAgents = window.HexiGridViewRenderers.orderAgents(state.data.agents, state.data.agentLinks);
  const nameCounts = typeof chatAgentNameCounts === 'function' ? chatAgentNameCounts(allAgents) : undefined;
  const filters = document.querySelector('#view-agents .filter-row');
  if (filters) filters.hidden = allAgents.length === 0;
  const standings = new Map(allAgents.map(item => [item.id, agentRosterConnectionState(item)]));
  const agents = allAgents.filter((item) => {
    const { health, label } = standings.get(item.id);
    if (statusFilter !== 'all' && statusFilter !== health) return false;
    if (sourceFilter !== 'all' && agentRosterSource(item) !== sourceFilter) return false;
    if (!query) return true;
    const paired = usesPairedAgentModel(item);
    const model = paired ? null : modelInfo(item.model);
    const provider = paired ? null : savedAgentProvider(item.model);
    const searchable = [
      item.name, agentListLabel(item, nameCounts), agentRosterAccountLabel(item), agentRosterLink(item)?.id,
      agentRosterSource(item).replace('-', ' '), label, health,
      Array.isArray(item.specialties) ? item.specialties.join(' ') : '',
      model?.modelMeta?.label, model?.remoteModel, model?.label,
      provider && providerConnectionLabel(provider), paired ? '' : item.model
    ].join(' ').toLowerCase();
    return terms.every(term => searchable.includes(term));
  });
  if (sortBy === 'name') agents.sort((a, b) => agentListLabel(a, nameCounts).localeCompare(agentListLabel(b, nameCounts)));
  else if (sortBy === 'source') agents.sort((a, b) => agentRosterSource(a).localeCompare(agentRosterSource(b)) || agentListLabel(a, nameCounts).localeCompare(agentListLabel(b, nameCounts)));
  else if (sortBy === 'attention') {
    const rank = { attention: 0, waiting: 1, ready: 2 };
    agents.sort((a, b) => rank[standings.get(a.id).health] - rank[standings.get(b.id).health]);
  }
  const count = document.querySelector('#agentRosterCount');
  const filtered = Boolean(query || sourceFilter !== 'all' || statusFilter !== 'all');
  const clear = document.querySelector('#agentClearFilters');
  if (clear) {
    clear.hidden = !filtered;
    clear.onclick = () => {
      $('#agentSearch').value = '';
      $('#agentSourceFilter').value = 'all';
      $('#agentStatusFilter').value = 'all';
      renderAgents();
      $('#agentSearch').focus();
    };
  }
  if (count) count.textContent = filtered ? `${agents.length} of ${state.data.agents.length} agents` : `${agents.length} agent${agents.length === 1 ? '' : 's'}`;
  const list = $("#agentsList");
  const phone = state.data.bridge?.standaloneBrowser && Boolean(window.HexiGridAgentProfileAvatar);
  const markup = agents.length ? agents.map((item) => {
    const link = agentRosterLink(item);
    const pairedModel = usesPairedAgentModel(item);
    const provider = pairedModel ? undefined : savedAgentProvider(item.model);
    const connection = pairedModel ? link ? `Agent Link · ${link.id.slice(-8)}` : "No active link" : provider ? providerConnectionLabel(provider) : item.transport === 'browser' ? 'Local agent' : item.transport === "local-opencode" ? item.codexPoolAccountId ? `Codex LB · ${String(item.codexPoolAccountId).slice(-8)}` : modelInfo(item.model)?.label || "Choose a model" : `iLands · ${item.harness === "codex" ? "Codex" : "Claude Code"}`;
    const presence = standings.get(item.id);
    const selectedModel = pairedModel ? null : modelInfo(item.model);
    const model = pairedModel ? (link ? "Managed in agent’s app" : "Choose a model in Edit profile") : selectedModel?.modelMeta?.label || selectedModel?.remoteModel || selectedModel?.label || agentSavedModelLabel(item.model, provider);
    const focus = (Array.isArray(item.specialties) ? item.specialties : []).filter(value => typeof value === 'string' && value.trim()).slice(0, 3);
    const focusSummary = focus.length
      ? `<small class="agent-row-specialties">Focus · ${focus.map(escapeHtml).join(' · ')}</small>`
      : '<small class="agent-row-specialties is-empty">Specialties not set</small>';
    const hasPersonality = typeof item.personality === 'string' && Boolean(item.personality.trim());
    const usesMemory = item.useMemories !== false;
    const access = item.approvalPolicy && state.data.policyCatalog?.approvalProfiles.find(profile => profile.id === item.approvalPolicy);
    const profileSignals = `<div class="agent-row-profile-state" aria-label="Profile setup"><span class="${hasPersonality ? 'is-ready' : 'is-missing'}">${hasPersonality ? 'Personality ready' : 'Personality needs detail'}</span><span class="${usesMemory ? 'is-on' : 'is-off'}">Memory recall ${usesMemory ? 'on' : 'off'}</span>${access ? `<span>Agent access · ${escapeHtml(access.label)}</span>` : ''}</div>`;
    const profileAvatar = window.HexiGridAgentProfileAvatar?.(item, 'agent-avatar', 'agent-profile-avatar', !phone, nameCounts) || avatarMarkup(item);
    return `<article class="agent-row" data-health="${escapeHtml(presence.health)}" data-agent-id="${escapeHtml(item.id)}"><div class="agent-row-main">${profileAvatar}<div><h4>${escapeHtml(agentListLabel(item, nameCounts))}</h4><p>${escapeHtml(agentRosterAccountLabel(item))}</p>${focusSummary}${profileSignals}<small class="agent-row-mobile-connection">${escapeHtml(connection)} · ${escapeHtml(presence.label)} · ${escapeHtml(model)}</small></div></div><div class="agent-row-detail agent-row-connection"><span>CONNECTION</span><strong>${escapeHtml(connection)}</strong><small class="agent-row-compact-status">${escapeHtml(presence.label)}</small></div><div class="agent-row-detail agent-row-model"><span>MODEL</span><strong>${escapeHtml(model)}</strong></div><div class="row-actions"><button class="secondary-button" aria-label="Edit ${escapeHtml(agentListLabel(item, nameCounts))}" data-action="edit-agent" data-agent-id="${escapeHtml(item.id)}">Edit profile</button>${rosterAutonomyButton(item, agentListLabel(item, nameCounts))}<button class="ghost-button" aria-label="Duplicate ${escapeHtml(agentListLabel(item, nameCounts))}" data-action="duplicate-agent" data-agent-id="${escapeHtml(item.id)}">Duplicate</button><button class="ghost-button agent-remove" aria-label="Remove ${escapeHtml(agentListLabel(item, nameCounts))}" data-action="remove-agent" data-agent-id="${escapeHtml(item.id)}">Remove</button></div></article>`;
  }).join("") : state.data.agents.length ? `<div class="panel empty-state">No matching agents. Try fewer words or clear filters.</div>` : `
    <div class="panel empty-agent-state">
      <div class="empty-core" aria-hidden="true">+</div>
      <div>
        <h3>Add your first agent</h3>
        <p>Pair a compatible agent to keep using its own app and model. Or create a profile here and choose a local or cloud model.</p>
        <div class="agent-start-actions">
          <button type="button" class="primary-button" data-action="open-agent-link-invite">Pair an existing agent</button>
          <button type="button" class="secondary-button" data-action="choose-agent-source" data-source="local">Create a profile</button>
          <button type="button" class="text-button" data-view-target="providers">Set up a model in Connections</button>
        </div>
      </div>
    </div>`;
  if (!phone) { list.innerHTML = markup; return; }
  // Large inline portraits should never be part of the HTML parser's input.
  // Compare the small row markup, then change only the photos that changed.
  if (phoneRosterRender.get(list.firstElementChild) !== markup) {
    list.innerHTML = markup;
    if (list.firstElementChild) phoneRosterRender.set(list.firstElementChild, markup);
  }
  const byId = new Map(agents.map(item => [item.id, item]));
  for (const image of list.querySelectorAll('img.avatar-photo')) {
    const item = byId.get(image.closest('.agent-row')?.dataset.agentId);
    if (item?.avatarImage && image.getAttribute('src') !== item.avatarImage) {
      image.hidden = false;
      image.parentElement.classList.add('has-photo');
      image.src = item.avatarImage;
    }
  }
}

const agentReasoningDrafts = new Map();
function updateAgentModelReasoning(item = null, { preserveCurrent = false } = {}) {
  const field = $('#agentModelReasoningField');
  const selector = $('#agentModelReasoningEffort');
  const model = modelInfo($('#agentModel').value);
  const choices = (model?.providerId || ['codex', 'grok'].includes(model?.harnessId)) && Array.isArray(model.supportedReasoningEfforts)
    ? model.supportedReasoningEfforts.map((choice) => ({
      value: String(choice?.reasoningEffort || choice || '').trim(),
      label: String(choice?.label || choice?.reasoningEffort || choice || '').trim(),
      description: String(choice?.description || '').trim()
    })).filter((choice) => choice.value)
    : [];
  if (model?.harnessId === 'codex') {
    // Match the server's accepted values so an unfamiliar catalog entry cannot
    // appear as the default and then fail when the profile is saved.
    for (let index = choices.length - 1; index >= 0; index--) {
      if (!CODEX_REASONING_EFFORT_ORDER.includes(choices[index].value)) choices.splice(index, 1);
    }
    choices.sort((left, right) => CODEX_REASONING_EFFORT_ORDER.indexOf(left.value) - CODEX_REASONING_EFFORT_ORDER.indexOf(right.value));
  }
  const saved = item?.model === model?.id ? String(item?.modelReasoningEffort || '') : '';
  const cloud = Boolean(model?.providerId && (choices.length || saved));
  if (cloud) choices.unshift({ value: '', label: 'Provider default' });
  if (!choices.length) {
    field.hidden = true;
    selector.innerHTML = '';
    return;
  }
  const values = choices.map((choice) => choice.value);
  selector.innerHTML = choices.map((choice) => `<option value="${escapeHtml(choice.value)}">${escapeHtml(choice.label)}</option>`).join('');
  const current = preserveCurrent ? agentReasoningDrafts.get(model?.id) : undefined;
  const preferred = model?.harnessId === 'grok' ? model.defaultReasoningEffort : '';
  selector.value = [current, saved, preferred, values[0]].find((value) => values.includes(value)) || values[0];
  selector.dataset.selectedEffort = selector.value;
  selector.dataset.modelId = model?.id || '';
  const description = choices.find((choice) => choice.value === selector.value)?.description;
  $('#agentModelReasoningHelp').textContent = description || (saved && !values.includes(saved)
    ? 'The provider no longer lists the saved level. Choose an available level.' : 'Choose a thinking level supported by this model.');
  field.hidden = false;
}

function syncCodexPoolField() {
  const isLocalCodex = $('#transport').value === 'local-opencode' && modelInfo($('#agentModel').value)?.harnessId === 'codex';
  $('#agentCodexPoolField').hidden = !isLocalCodex;
  if (isLocalCodex && codexPoolDraft && !codexPoolDraft.loaded) {
    codexPoolDraft.loaded = true;
    const account = codexPoolDraft.account;
    void refreshCodexPoolAccounts(account, codexPoolDraft.workspaces.get(account));
  }
}

let codexPoolDraft = null;
let codexPoolAccountsRequest = 0;
let codexPoolWorkspaceRequest = 0;
async function refreshCodexPoolWorkspaces(accountId = '', selectedReference = '') {
  const requestId = ++codexPoolWorkspaceRequest;
  const field = $('#agentCodexPoolWorkspaceField');
  const selector = $('#agentCodexPoolWorkspace');
  const help = $('#agentCodexPoolWorkspaceHelp');
  const account = String(accountId || '');
  const selected = String(selectedReference || '');
  if (!account) {
    field.hidden = true;
    selector.disabled = false;
    selector.innerHTML = '<option value="">Use Codex LB selected workspace</option>';
    selector.value = '';
    return;
  }
  field.hidden = false;
  selector.disabled = true;
  selector.innerHTML = '<option value="">Loading workspaces…</option>';
  help.textContent = 'Checking available workspaces…';
  try {
    const { workspaceInfo } = await api(`/api/model-pool/accounts/${encodeURIComponent(account)}/workspaces`);
    if (requestId !== codexPoolWorkspaceRequest || $('#agentCodexPoolAccount').value !== account) return;
    const workspaces = Array.isArray(workspaceInfo?.workspaces) ? workspaceInfo.workspaces : [];
    selector.innerHTML = '<option value="">Use Codex LB selected workspace</option>';
    if (workspaceInfo?.routingSupported === true) {
      const selectedWorkspace = workspaces.find(item => item.selected);
      if (selectedWorkspace) selector.options[0].textContent = `Use pool selected · ${selectedWorkspace.name || 'Workspace'}${selectedWorkspace.plan ? ` · ${selectedWorkspace.plan}` : ''}`;
      for (const workspace of workspaces) {
        if (typeof workspace?.reference !== 'string' || !/^[a-f0-9]{64}$/.test(workspace.reference) || !workspace.available) continue;
        const option = document.createElement('option');
        option.value = workspace.reference;
        option.textContent = `${workspace.name || 'Workspace'}${workspace.plan ? ` · ${workspace.plan}` : ''}${workspace.selected ? ' · pool default' : ''}`;
        selector.append(option);
      }
      help.textContent = 'You can assign a workspace even when its quota is used up.';
    } else {
      help.textContent = selected
        ? 'This pool build cannot verify the saved workspace route. The saved choice is preserved until you select an available route.'
        : 'This pool build reports workspace usage but does not support routing turns to another workspace.';
    }
    if (selected && !Array.from(selector.options).some(option => option.value === selected)) {
      const option = document.createElement('option');
      option.value = selected;
      option.textContent = 'Saved workspace · currently unavailable';
      option.disabled = true;
      selector.append(option);
    }
    selector.value = selected;
    if (selected && selector.value !== selected) selector.value = '';
  } catch {
    if (requestId !== codexPoolWorkspaceRequest || $('#agentCodexPoolAccount').value !== account) return;
    selector.innerHTML = '<option value="">Use Codex LB selected workspace</option>';
    if (selected) {
      const option = document.createElement('option');
      option.value = selected;
      option.textContent = 'Saved workspace · pool unavailable';
      option.disabled = true;
      selector.append(option);
      selector.value = selected;
    }
    help.textContent = 'Codex LB could not verify the available workspaces. A saved workspace assignment remains unchanged.';
  } finally {
    if (requestId === codexPoolWorkspaceRequest) selector.disabled = false;
  }
}

async function refreshCodexPoolAccounts(selectedAccountId = '', selectedWorkspaceRef = '') {
  const requestId = ++codexPoolAccountsRequest;
  const selector = $('#agentCodexPoolAccount');
  const help = $('#agentCodexPoolHelp');
  const selected = String(selectedAccountId || '');
  selector.disabled = true;
  selector.innerHTML = '<option value="">Loading accounts…</option>';
  help.textContent = 'Checking connected accounts…';
  try {
    const { pool } = await api('/api/model-pool');
    if (requestId !== codexPoolAccountsRequest) return;
    selector.innerHTML = '<option value="">Direct Codex CLI</option>';
    const accounts = Array.isArray(pool?.accounts) ? pool.accounts : [];
    const labelCounts = new Map();
    for (const account of accounts) {
      const label = String(account?.label || '').trim().toLowerCase();
      if (label) labelCounts.set(label, (labelCounts.get(label) || 0) + 1);
    }
    for (const account of accounts) {
      if (typeof account?.id !== 'string') continue;
      const option = document.createElement('option');
      option.value = account.id;
      const status = String(account.status || 'unknown');
      const label = account.label || `Pool account · ${account.id.slice(-8)}`;
      const duplicate = (labelCounts.get(String(account.label || '').trim().toLowerCase()) || 0) > 1;
      const workspace = account.workspaceLabel ? ` · ${account.workspaceLabel}` : '';
      option.textContent = `${label}${workspace}${duplicate ? ` · ${account.id.slice(-8)}` : ''} · ${codexStatusLabel(status)}`;
      option.disabled = account.assignable !== true && account.id !== selected;
      selector.append(option);
    }
    if (selected && !accounts.some(account => account?.id === selected)) {
      const option = document.createElement('option');
      option.value = selected;
      option.textContent = `Saved account · ${selected.slice(-8)} · unavailable`;
      option.disabled = true;
      selector.append(option);
    }
    selector.value = selected;
    help.textContent = 'Profiles can share an account. You can assign one even when its quota is used up.';
    void refreshCodexPoolWorkspaces(selected, selectedWorkspaceRef);
  } catch {
    if (requestId !== codexPoolAccountsRequest) return;
    selector.innerHTML = '<option value="">Direct Codex CLI</option>';
    if (selected) {
      const option = document.createElement('option');
      option.value = selected;
      option.textContent = `Saved account · ${selected.slice(-8)} · pool unavailable`;
      selector.append(option);
      selector.value = selected;
    }
    help.textContent = selected ? 'Codex LB is unavailable. The saved account pin is preserved.' : 'Codex LB is unavailable. Direct Codex CLI remains available.';
    void refreshCodexPoolWorkspaces(selected, selectedWorkspaceRef);
  } finally {
    if (requestId === codexPoolAccountsRequest) selector.disabled = false;
  }
}

function updateAgentModelConnection() {
  const button = $('#agentModelConnection');
  const selected = $('#agentModel').value;
  const provider = savedAgentProvider(selected);
  button.hidden = !provider;
  button.dataset.providerId = button.hidden ? '' : provider.id;
  button.textContent = provider && modelInfo(selected) && !provider.lastError ? providerConnectionLabel(provider) : 'Open account connection';
}

document.querySelector?.('#agentModelConnection')?.addEventListener('click', event => {
  const provider = state.data.providers?.find(item => item.id === event.currentTarget.dataset.providerId);
  if (!provider) return;
  closeAgentModal();
  openSavedProviderConnection(provider);
});

function renderAgentModelPolicy(providerManaged) {
  const hint = $('#agentModelPolicyHint');
  if (!hint) return;
  const blocked = providerManaged ? [] : availableModels().filter(model => !modelAllowedByPreference(model));
  hint.hidden = !blocked.length;
  const offerPlans = state.data.settings.modelPolicy === 'free-only' && blocked.some(model => model.planAccess);
  $('#allowConnectedPlans').hidden = $('#connectedPlansNotice').hidden = !offerPlans;
}

function renderAgentFallbackModel(selected = $('#agentFallbackModel').value) {
  const picker = $('#agentFallbackModel');
  const primary = $('#agentModel');
  const local = !primary.disabled && $('#transport').value === 'local-opencode' &&
    state.data.bridge && !state.data.bridge.standaloneBrowser;
  const model = local && modelInfo(primary.value);
  $('#agentFallbackModelField').hidden = picker.disabled = !local || Boolean(model?.browser || model?.androidApp);
  picker.innerHTML = local ? fallbackModelOptions(selected, { primary: primary.value }) : '';
}

document.querySelector?.('#allowConnectedPlans')?.addEventListener('click', async event => {
  if (state.data.settings.modelPolicy !== 'free-only') return;
  const button = event.currentTarget;
  button.disabled = true;
  try {
    if (!await updateSettings({ modelPolicy: 'free-and-plans' }, 'Free models and connected plans allowed.', true)) return;
    const picker = $('#agentModel');
    if (picker.disabled) return;
    const draft = picker.value;
    picker.innerHTML = modelOptions(draft);
    picker.value = draft;
    renderAgentModelPolicy(false);
    renderAgentFallbackModel();
    picker.focus();
  } finally { button.disabled = false; }
});

function phoneLinkChatOff(item, link) {
  return state.data.bridge?.standaloneBrowser && Array.isArray(link?.capabilities) &&
    !link.capabilities.includes('messages') && !usesPairedAgentModel(item, 'local-opencode');
}

function refreshPhoneConnectionLabel(agentId) {
  if (state.editingAgentId !== agentId) return;
  const profile = agent(agentId);
  if (!profile) return;
  const link = agentRosterLink(profile);
  const managed = usesPairedAgentModel(profile);
  const source = $('#transport');
  source.disabled = Boolean(link);
  source.title = link ? 'Manage chat and profile sync in Permissions.' : '';
  if (managed || managed !== $('#agentModel').disabled) {
    if (managed && !$('#agentModel').disabled) source.dataset.draftModel = $('#agentModel').value;
    source.value = managed ? 'agent-link' : 'local-opencode';
    updateAgentConnectionSummary({ draftModel: managed ? '' : source.dataset.draftModel });
  } else refreshAgentConnectionLabel(profile, link, managed);
}

function refreshAgentConnectionLabel(item, link, providerManaged) {
  $('#agentConnectionSummary').textContent = ({ 'agent-link': 'Paired Agent Link', 'local-opencode': 'Agent created in HexiGrid', 'ilands-runner': 'iLands Runner' })[$('#transport').value] || 'Choose a profile source';
  const shortcut = $('#agentAccessShortcut');
  const phone = state.data.bridge?.standaloneBrowser;
  shortcut.hidden = !link;
  shortcut.textContent = phone ? 'Permissions' : 'Device sharing';
  if (phoneLinkChatOff(item, link)) {
    const sync = link.capabilities.includes('own-profile-sync');
    $('#agentConnectionSummary').textContent = 'Paired Agent Link · Chat off · Profile sync ' + (sync ? 'on' : 'off');
    return;
  }
  if (!providerManaged && item && ['browser', 'local-opencode'].includes(profileReplyTransport(item, state.data))) {
    const saved = (state.data.agentLinks || []).filter(entry => entry.agentId === item.id);
    const records = saved.find(entry => entry.purpose === 'profile-return' &&
      (entry.authorizationStatus || entry.status) === 'connected');
    if (records) {
      if (!link) {
        shortcut.hidden = false;
        shortcut.textContent = 'Permissions';
      }
      const source = records.identity?.framework?.trim().toLowerCase() === 'ilands' ? 'iLands' : 'Link';
      const paused = Array.isArray(records.capabilities) && !records.capabilities.includes('own-profile-sync');
      $('#agentConnectionSummary').textContent = 'HexiGrid model · ' + source + (paused ? ' profile sync paused' : ' connected for records only');
    } else if (isHostBrowser() && saved.some(entry => entry.purpose !== 'profile-return' && !entry.pairingSyncPending &&
        (entry.authorizationStatus || entry.status) === 'revoked' && entry.identity?.framework?.trim().toLowerCase() === 'ilands')) {
      $('#agentConnectionSummary').textContent = 'Missing iLands memories? Go to Connections → External agents → Paired agents → Previous connections → Reconnect profile → Keep current model · sync records only.';
    }
  }
}

function updateAgentConnectionSummary({ draftModel = '' } = {}) {
  const item = state.editingAgentId ? agent(state.editingAgentId) : null;
  const link = item && agentRosterLink(item);
  const providerManaged = usesPairedAgentModel(item, $('#transport').value);
  refreshAgentConnectionLabel(item, link, providerManaged);
  if (providerManaged && item) {
    const standalone = Boolean(state.data.bridge?.standaloneBrowser);
    const pending = (state.data.agentLinks || []).some(entry => entry.agentId === item.id &&
      entry.purpose !== 'profile-return' && entry.pairingSyncPending);
    const canSwitch = !pending && (link ? !link.thisPC && !standalone && isHostBrowser() : standalone || isHostBrowser());
    if (!link) $('#agentConnectionSummary').textContent = pending ? 'Restoring Agent Link' : 'No active link';
    const chatOff = phoneLinkChatOff(item, link);
    $('#agentReplySource').textContent = pending ? 'Restoring this connection' :
      chatOff ? 'Link chat is off' : link ? 'Model managed in the agent’s app' : 'Choose how this agent replies';
    $('#agentReplySourceHelp').textContent = pending ? 'Finish restoring the Link before changing models.' :
      chatOff ? 'In Permissions, turn on Chat messages for this Link to receive replies. Profile sync is separate.' :
      !link ? (canSwitch ? 'There’s no active Link here. Choose a model to keep using this profile, its saved memories and chats.' :
        'Open this profile on the workspace computer to choose a response model.') :
      canSwitch ? 'Replies come through Agent Link. You can switch to a HexiGrid model and keep this profile and its saved chats.' :
      standalone ? 'Manage chat and profile sync separately in Permissions. Check Neural Map for records saved on this device.' :
      'Replies come through Agent Link. Manage the model in the original app or review the pairing on the device that hosts it.';
    $('#agentContinueHere').hidden = !canSwitch;
    $('#agentContinueHere').dataset.linkId = link?.id || '';
    $('#agentContinueHere').dataset.reviewedAt = item.updatedAt || item.createdAt || '';
  }
  if (!providerManaged) $('#agentContinueHere').hidden = true;
  const localCalling = !providerManaged && $('#transport').value === 'local-opencode';
  const projectFolder = $('#agentProjectReadFolder');
  const onHost = isHostBrowser();
  const remoteProjectScope = !onHost && Boolean(item?.projectReadFolder);
  $('#savedAgentProjectFolder').hidden = !onHost;
  projectFolder.disabled = !onHost;
  $('#agentWorkspaceFiles').disabled = remoteProjectScope;
  $('#agentShareWorkspaceWithModelProvider').disabled = remoteProjectScope;
  $('#agentWorkspaceFilesHelp').textContent = remoteProjectScope
    ? 'Open HexiGrid on the host to change this agent’s project scope.'
    : 'File context stays inside the project folder. Actions follow the agent’s permissions and the current approval settings.';
  $('#agentCallingToggle').hidden = !localCalling;
  $('#agentCallingHelp').textContent = localCalling
    ? 'Choose this agent’s reply voice in Agents → Calls.'
    : providerManaged && state.data.bridge?.standaloneBrowser ? 'Live calls are unavailable through Agent Link on this device.'
    : providerManaged ? 'Calls use this agent’s Link. Set microphone and speaker access under Permissions.' : 'This connection does not support calls here.';
  const lowestCostCodex = state.data.modelCatalog?.find((model) => model.harnessId === 'codex' && model.lowestCost && modelAllowedByPreference(model))?.id || '';
  const selectedModel = draftModel || item?.model || (item ? state.data.settings.model : lowestCostCodex || state.data.settings.model);
  $('#agentModel').innerHTML = providerManaged ? '' : modelOptions(selectedModel);
  renderAgentModelPolicy(providerManaged);
  if (!providerManaged && selectedModel && !modelInfo(selectedModel)) {
    const provider = savedAgentProvider(selectedModel);
    const label = provider ? modelLabelForSavedProvider(provider, selectedModel) : 'Saved model';
    $('#agentModel').insertAdjacentHTML('afterbegin', `<option value="${escapeHtml(selectedModel)}" selected disabled>${escapeHtml(label)} · unavailable on this device</option>`);
  }
  $('#agentModel').disabled = providerManaged;
  $('#agentLocalModelField').hidden = providerManaged;
  renderAgentFallbackModel(item?.fallbackModel || '');
  $('#agentProviderModelNote').hidden = !providerManaged;
  updateAgentModelConnection();
  updateAgentModelReasoning(item, { preserveCurrent: true });
  syncCodexPoolField();
  $('#agentLearningModel').innerHTML = agentLearningModelOptions(item?.memoryLearningModel || '', providerManaged);
  syncAgentLearningControl();
}

document.querySelector?.('#agentAccessShortcut')?.addEventListener('click', () => {
  const item = state.editingAgentId ? agent(state.editingAgentId) : null;
  if (!item) return;
  const link = agentRosterLink(item);
  if (!link || state.data.bridge?.standaloneBrowser) {
    const disclosure = $('#agentPermissionsDisclosure');
    disclosure.open = true;
    const summary = disclosure.querySelector('summary');
    summary.focus({ preventScroll: true });
    summary.scrollIntoView({ block: 'start' });
    return;
  }
  closeAgentModal();
  window.HexiGridManageAgentAccess?.(link.id);
});

function applyIndependentModel(item) {
  // Update just the route and its dependent settings. Keep unsaved profile edits intact.
  const source = $('#transport');
  source.value = 'local-opencode';
  source.disabled = false;
  source.title = '';
  $('#harness').value = item.harness || 'codex';
  $('#ilandsChatEmailEnabled').checked = false;
  openIlandsEmailSetup(item);
  loadAgentAutonomy(item);
  codexPoolDraft = { account: '', loaded: false, workspaces: new Map() };
  updateAgentConnectionSummary({ draftModel: item.model });
  $('#agentModel').focus({ preventScroll: true });
  $('#agentModel').scrollIntoView({ block: 'center' });
}

function syncAgentLearningControl() {
  const control = $('#agentLearnFromConversations');
  const help = $('#agentLearnFromConversationsHelp');
  const pairedProfile = ['ilands-link', 'agent-link'].includes($('#transport').value);
  const localProfile = $('#transport').value === 'local-opencode' || pairedProfile;
  const wasLocalProfile = control.dataset.localProfile === 'true';
  if (wasLocalProfile && !localProfile) control.dataset.localChoice = String(control.checked);
  control.dataset.localProfile = String(localProfile);
  control.disabled = !localProfile;
  const standalone = Boolean(window.HexiGridStandalone?.isActive?.());
  $('#agentLearningModelField').hidden = !localProfile || standalone;
  $('#agentLearningModel').disabled = !localProfile || standalone;
  $('#agentLearningModelHelp').textContent = pairedProfile
    ? 'Required for paired Link learning. Choose a local model; retained conversation text stays on this computer.'
    : 'Optional. Choose a local model for learning even when the conversation uses another model. Retained conversation text stays on this computer.';
  if (!localProfile) control.checked = false;
  else if (!state.editingAgentId && control.dataset.userChanged !== 'true') control.checked = true;
  else if (!wasLocalProfile && control.dataset.localChoice !== undefined) control.checked = control.dataset.localChoice === 'true';
  help.textContent = standalone
    ? 'Ask your agent to remember a detail in chat. Review it in Neural Map → Memory. This switch controls automatic learning on a computer with a local learning model. It does not turn off saved memories or explicit requests.'
    : pairedProfile
    ? 'Learns only from completed room conversations retained in HexiGrid, using your chosen local model and this Link’s current memory read/write permissions and selected memory scope. Private chats in provider apps are never imported. Turn this off to stop new learning; saved memories remain.'
    : localProfile
    ? 'With both switches on, ask me to remember a detail in a private chat and ask about that topic in another private chat in the same project. Relevant text can go to the selected model. Explicit recall works while automatic learning is paused. Automatic fact extraction still requires a compatible local model. Private chats in Muse or another provider app are never imported. Turn this off to stop new learning; saved memories remain. This is independent of using memories in replies.'
    : 'Automatic learning is available for local profiles and paired Agent Links. Runner profiles and private chats in provider apps are not read automatically.';
}

const ilandsEmailDraft = { agentId: null, email: '', available: false, generation: 0 };

function updateIlandsEmailSetup(result, item) {
  ilandsEmailDraft.email = result.email || '';
  ilandsEmailDraft.available = result.available ?? ilandsEmailDraft.available;
  const email = ilandsEmailDraft.email;
  const checkbox = $('#ilandsChatEmailEnabled');
  checkbox.disabled = !email;
  checkbox.checked = Boolean(email && item?.ilandsChatEmail && email === item.ilandsChatEmailSender);
  checkbox.onchange?.();
  const connect = $('#ilandsConnectSender');
  connect.hidden = !ilandsEmailDraft.available;
  $('#ilandsSenderEmailField').hidden = result.phone || !ilandsEmailDraft.available;
  if (result.phone) {
    const steps = document.querySelector('#ilandsChatEmailSetup li');
    if (steps) steps.textContent = 'Connect Gmail to send wake notices. Messages and replies stay on your signed Link.';
    const label = $('#ilandsChatEmailConfirmation');
    if (label.lastChild?.nodeType === 3) label.lastChild.textContent = ' This sender is on my Ilander’s wake list. Send a wake notice for new chat messages.';
  }
  connect.textContent = email ? 'Change account' : 'Connect Gmail';
  $('#ilandsDisconnectSender').hidden = !email;
  if (result.phone && email) connect.textContent = 'Reconnect Gmail';
  $('#ilandsEmailReplySetup').hidden = result.phone || !email;
  const replies = $('#ilandsConnectReplies');
  replies.hidden = !email || result.repliesConnected === true;
  if (email && !result.phone) replies.href = `/oauth/google/chat-email?agent=${encodeURIComponent(ilandsEmailDraft.agentId)}&replies=1`;
  else replies.removeAttribute('href');
  $('#ilandsDisconnectReplies').hidden = !email || result.repliesConnected !== true;
  $('#ilandsSenderStatus').textContent = email ? `Current Gmail sender: ${email}` :
    result.phone && !result.accountEmail ? 'Sign in with Google on this phone to connect Gmail.' :
    ilandsEmailDraft.available ? 'No sending address connected.' : result.unavailableReason || 'Gmail authorization is unavailable on this host.';
}

function hasNativeIlandsLink(item) {
  return Boolean(item && state.data.agentLinks?.some(link => link.agentId === item.id &&
    link.authorizationStatus === 'connected' && link.purpose !== 'profile-return' &&
    (/^ilands$/i.test(link.identity?.framework) || (window.HexiGridAndroidProviderHttp && /^ilands ai$/i.test(link.identity?.framework)))));
}

function loadAgentAutonomy(item) {
  const activity = item?.autonomy;
  const active = $("#agentAutonomy");
  active.checked = active.defaultChecked = activity?.enabled === true;
  active.disabled = Boolean(state.data.bridge?.standaloneBrowser);
  $("#agentAutonomyControls").hidden = active.disabled;
  $("#agentAutonomyDesktop").hidden = !active.disabled;
  if (active.disabled) return;
  const paidActivity = $("#agentAutonomyMetered");
  const linkedActivity = usesPairedAgentModel(item);
  paidActivity.checked = paidActivity.defaultChecked = activity?.allowMetered === true;
  const wake = $('#agentAutonomyWakeEmail');
  const nativeIlander = hasNativeIlandsLink(item);
  const delivery = $('#ilandsChatEmailEnabled');
  wake.checked = wake.defaultChecked = nativeIlander && active.checked && activity?.allowWakeEmail === true;
  $('#agentAutonomyWakeRow').hidden = !nativeIlander;
  const showActivityOptions = () => {
    const enabled = active.checked;
    wake.disabled = !nativeIlander || !enabled || (!delivery.checked && !wake.checked);
    $("#agentAutonomyMeteredRow").hidden = linkedActivity || !enabled;
    $("#agentAutonomyLinkHint").hidden = !linkedActivity || !enabled;
  };
  active.onchange = showActivityOptions;
  delivery.onchange = () => {
    if (!delivery.disabled && !delivery.checked) wake.checked = false;
    showActivityOptions();
  };
  wake.onchange = showActivityOptions;
  showActivityOptions();
  const activityStatus = $("#agentAutonomyStatus");
  activityStatus.hidden = !activity?.enabled;
  activityStatus.textContent = [activity?.status, activity?.goal && 'Personal goal · ' + activity.goal].filter(Boolean).join(' · ');
}

function agentAutonomyPatch(item) {
  const activity = $('#agentAutonomy');
  if (activity.disabled) return {};
  const paid = $('#agentAutonomyMetered');
  const wake = $('#agentAutonomyWakeEmail');
  const patch = {};
  // A profile left open while the owner pauses elsewhere must not silently resume.
  if (activity.checked !== activity.defaultChecked) patch.autonomyEnabled = activity.checked;
  if (activity.checked && !usesPairedAgentModel(item) && paid.checked !== paid.defaultChecked)
    patch.autonomyMetered = paid.checked;
  if (activity.checked && hasNativeIlandsLink(item) && wake.checked !== wake.defaultChecked &&
      (!wake.checked || $('#ilandsChatEmailEnabled').checked))
    patch.autonomyWakeEmail = wake.checked;
  return patch;
}

function openIlandsEmailSetup(item, mailError) {
  const nativeLink = hasNativeIlandsLink(item);
  $('#ilandsChatEmailSetup').hidden = !nativeLink;
  $('#ilandsChatEmailConfirmation').hidden = !nativeLink;
  $('#agentInboxLabel').textContent = nativeLink ? 'Ilander’s inbox address' : 'Agent email';
  Object.assign(ilandsEmailDraft, { agentId: nativeLink ? item.id : null, email: '', available: false, generation: ilandsEmailDraft.generation + 1 });
  $('#ilandsSenderEmail').value = '';
  $('#ilandsConnectSender').disabled = false;
  showSenderAuthorizationStatus('');
  if (!nativeLink) {
    if (item && window.HexiGridAndroidProviderHttp && !state.data.agentLinks?.length) {
      const generation = ilandsEmailDraft.generation;
      const snapshot = state.data;
      void api('/api/agent-links?messages=0').then(({connections}) => {
        if (generation !== ilandsEmailDraft.generation || state.data !== snapshot || !connections?.length) return;
        snapshot.agentLinks = connections;
        if (hasNativeIlandsLink(item)) openIlandsEmailSetup(item, mailError);
      }).catch(() => {});
    }
    return;
  }
  const generation = ilandsEmailDraft.generation;
  updateIlandsEmailSetup({}, item);
  $('#ilandsSenderStatus').textContent = 'Checking Gmail availability…';
  api('/api/chat-email').then(result => {
    if (generation === ilandsEmailDraft.generation) {
      updateIlandsEmailSetup(result, item);
      if (mailError) showSenderAuthorizationStatus(mailError);
    }
  }).catch(error => {
    if (generation === ilandsEmailDraft.generation) $('#ilandsSenderStatus').textContent = error.message;
  });
}

const ilandsMailAction = (action, fields = {}) => api('/api/chat-email', { method: 'POST', body: JSON.stringify({ action, ...fields }) });

function showSenderAuthorizationStatus(message) {
  const status = $('#ilandsSenderAuthorizationStatus');
  status.textContent = message;
  status.hidden = !message;
}

document.querySelector?.('#ilandsSenderEmail')?.addEventListener('keydown', event => {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  $('#ilandsConnectSender').click();
});

document.querySelector?.('#ilandsConnectSender')?.addEventListener('click', async event => {
  const button = event.currentTarget;
  const input = $('#ilandsSenderEmail');
  if (!input.reportValidity()) return;
  const { agentId } = ilandsEmailDraft;
  const generation = ++ilandsEmailDraft.generation;
  const openInBrowser = window.hexigridDesktop?.openGmailAuthorization;
  const desktop = typeof openInBrowser === 'function';
  button.disabled = true;
  showSenderAuthorizationStatus('Opening Google…');
  try {
    const result = await ilandsMailAction('connect-sender', { agentId, email: input.value, desktop });
    if (generation !== ilandsEmailDraft.generation) return;
    if (result.phone) {
      updateIlandsEmailSetup(result, agent(agentId));
      showSenderAuthorizationStatus('Confirm the inbox and wake list below, then save this profile.');
      return;
    }
    const { authorizationUrl, challenge } = result;
    const target = new URL(authorizationUrl);
    if (target.origin !== 'https://accounts.google.com' || target.pathname !== '/o/oauth2/v2/auth' || target.username || target.password) {
      throw new Error('HexiGrid did not receive a valid Google sign-in link.');
    }
    if (!desktop) { location.assign(target.href); return; }
    await openInBrowser(target.href);
    if (generation !== ilandsEmailDraft.generation) return;
    showSenderAuthorizationStatus(ilandsEmailDraft.email ?
      'Finish in your browser. The current sender stays connected until Google approves the new account.' :
      'Finish connecting Gmail in your browser.');
    button.disabled = false;
    const stillOpen = () => generation === ilandsEmailDraft.generation && !$('#agentModal').classList.contains('hidden');
    while (stillOpen()) {
      await new Promise(resolve => setTimeout(resolve, document.hasFocus() ? 1500 : 3000));
      if (!stillOpen()) return;
      const result = await api(`/api/chat-email?senderChallenge=${encodeURIComponent(challenge)}`);
      if (!stillOpen()) return;
      if (result.status === 'waiting' || result.status === 'connecting') continue;
      if (result.status !== 'ready') throw new Error(result.error || 'Google sign-in expired. Try again.');
      const current = await api('/api/chat-email');
      if (!stillOpen()) return;
      updateIlandsEmailSetup(current, agent(agentId));
      input.value = '';
      showSenderAuthorizationStatus('Gmail connected. Confirm the sender on the agent profile before sending.');
      return;
    }
  } catch (error) {
    if (generation === ilandsEmailDraft.generation) showSenderAuthorizationStatus(error.message);
  } finally {
    if (generation === ilandsEmailDraft.generation) button.disabled = false;
  }
});

window.addEventListener?.('hexigrid:rendered', () => {
  const url = new URL(location.href);
  const agentId = url.searchParams.get('chatMailAgent');
  if (!agentId || !state.data?.agents?.some(item => item.id === agentId)) return;
  const mailError = url.searchParams.get('chatMail') === 'failed' ?
    url.searchParams.get('chatMailError') || 'Gmail was not connected. Try again.' : '';
  url.searchParams.delete('chatMailAgent');
  url.searchParams.delete('chatMail');
  url.searchParams.delete('chatMailError');
  history.replaceState(history.state, '', url);
  openAgentModal(agentId, { section: 'connection', mailError });
});

document.querySelector?.('#ilandsDisconnectSender')?.addEventListener('click', async () => {
  const generation = ++ilandsEmailDraft.generation;
  showSenderAuthorizationStatus('');
  try {
    const result = await ilandsMailAction('disconnect');
    if (generation === ilandsEmailDraft.generation) updateIlandsEmailSetup(result, agent(ilandsEmailDraft.agentId));
  } catch (error) {
    if (generation === ilandsEmailDraft.generation) $('#ilandsSenderStatus').textContent = error.message;
  }
});

document.querySelector?.('#ilandsDisconnectReplies')?.addEventListener('click', async () => {
  const generation = ++ilandsEmailDraft.generation;
  try {
    const result = await ilandsMailAction('disconnect-replies');
    if (generation === ilandsEmailDraft.generation) updateIlandsEmailSetup(result, agent(ilandsEmailDraft.agentId));
  } catch (error) {
    if (generation === ilandsEmailDraft.generation) $('#ilandsSenderStatus').textContent = error.message;
  }
});

function loadAgentAccess(item) {
  const select = $('#agentApprovalPolicy');
  const profiles = state.data.policyCatalog?.approvalProfiles || [];
  const workspace = profiles.find(profile => profile.id === state.data.settings.approvalPolicy);
  select.disabled = !workspace;
  select.innerHTML = `<option value="">Workspace default${workspace ? ` (${escapeHtml(workspace.label)})` : ''}</option>` +
    profiles.map(profile => `<option value="${escapeHtml(profile.id)}">${escapeHtml(profile.label)}</option>`).join('');
  select.value = item?.approvalPolicy || '';
  // Compare with the value shown on open. A background sync can update the agent while this form stays open.
  select.dataset.savedPolicy = select.value;
  select.onchange = () => {
    const selected = profiles.find(profile => profile.id === select.value) || workspace;
    $('#agentApprovalHelp').textContent = selected
      ? `${selected.description} A chat override takes priority.`
      : 'Workspace access settings are unavailable.';
  };
  select.onchange();
}

function openAgentModal(agentId = null, options = {}) {
  const modal = $('#agentModal');
  if (!modal.contains(document.activeElement)) state.agentProfileOpener = document.activeElement;
  agentReasoningDrafts.clear();
  state.agentOnboardingStep = options.onboardingStep ?? null;
  state.agentProfileOnSaved = options.onSaved ?? null;
  const item = agentId ? agent(agentId) : null;
  openIlandsEmailSetup(item, options.mailError);
  window.hexigridDotMail?.open(item, options.mailError);
  const selectedPoolAccountId = options.codexPoolAccountId || item?.codexPoolAccountId || '';
  codexPoolAccountsRequest++;
  codexPoolWorkspaceRequest++;
  codexPoolDraft = { account: selectedPoolAccountId, loaded: false, workspaces: new Map() };
  if (selectedPoolAccountId && typeof options.codexPoolWorkspaceRef === 'string') {
    codexPoolDraft.workspaces.set(selectedPoolAccountId, options.codexPoolWorkspaceRef);
  } else if (selectedPoolAccountId === item?.codexPoolAccountId) {
    codexPoolDraft.workspaces.set(selectedPoolAccountId, item.codexPoolWorkspaceRef || '');
  }
  $('#agentCodexPoolWorkspaceField').hidden = true;
  $('#agentProfileSaveStatus').textContent = '';
  const paired = Boolean(item && agentRosterLink(item));
  state.editingAgentId = item?.id || null;
  window.HexiGridCreations?.profile(item?.id);
  state.avatarDraft = item?.avatarImage || "";
  $('#agentModelReasoningEffort').dataset.selectedEffort = '';
  $('#agentAnimatePortrait').checked = Boolean(item?.portraitAvatar);
  $('#agentPortraitStatus').textContent = item?.portraitAvatar ? 'Animated portrait ready for calls.' : 'One clear face works best. Prepared on this computer; no paid service.';
  clearAvatarModelDraft(false);
  state.avatarModelDraft = item?.avatarModel || null;
  state.avatarModelRemove = false;
  const learningControl = $('#agentLearnFromConversations');
  learningControl.dataset.userChanged = 'false';
  $("#modalTitle").textContent = item ? `Edit ${agentListLabel(item)}` : "Add an agent";
  $("#deleteAgentBtn").classList.toggle("hidden", !item);
  $("#agentId").value = item?.id || "";
  loadAgentAccess(item);
  loadAgentAutonomy(item);
  const fields = {
    agentName: item?.name || "", accountLabel: item?.accountLabel || "", transport: usesPairedAgentModel(item) ? 'agent-link' : profileReplyTransport(item, state.data) === 'browser' ? 'local-opencode' : item?.transport || "local-opencode",
    harness: item?.harness || "codex", ilandsAgentId: item?.ilandsAgentId || "", externalEmail: item?.externalEmail || "", runnerHome: item?.runnerHome || "",
    workspacePath: item?.workspacePath || "", agentWorkspaceFiles: Array.isArray(item?.workspaceFiles) ? item.workspaceFiles.join('\n') : "", personality: item?.personality || "", agentSpecialties: Array.isArray(item?.specialties) ? item.specialties.join('\n') : "", instructions: item?.instructions || "", rules: item?.rules || ""
  };
  Object.entries(fields).forEach(([key, value]) => { $("#" + key).value = value; });
  $('#agentAppearanceDescription').value = item?.appearanceDescription || '';
  $('#agentProjectReadFolder').value = item?.projectReadFolder || '';
  $('#agentShareWorkspaceWithModelProvider').checked = item?.shareWorkspaceWithModelProvider === true;
  const toolBindings = Object.entries(item?.bindings?.tools || {});
  $('#agentToolBindings').innerHTML = toolBindings.length
    ? toolBindings.map(([name, enabled]) => `<li><code>${escapeHtml(name)}</code><span class="status-badge ${enabled === true ? '' : 'warn'}">${enabled === true ? 'Enabled' : enabled === false ? 'Disabled' : 'Recorded'}</span></li>`).join('')
    : '<li class="agent-tool-binding-empty">No tool bindings are recorded on this profile.</li>';
  const initiallyLocal = $('#transport').value === 'local-opencode';
  const savedLearningPreference = item ? agentLearningPreference({ ...item, transport: $("#transport").value }) : initiallyLocal;
  learningControl.dataset.localProfile = String(initiallyLocal);
  learningControl.dataset.localChoice = String(savedLearningPreference);
  const standalone = Boolean(state.data.bridge?.standaloneBrowser);
  for (const field of document.querySelectorAll?.('#agentConnectionDisclosure [data-runner-setting]') || []) {
    field.hidden = standalone;
    if (field.tagName === 'OPTION') field.disabled = standalone;
  }
  delete $('#transport').dataset.draftModel;
  $("#transport").disabled = paired;
  $("#transport").title = paired ? (standalone ? 'Manage chat and profile sync in Permissions.' : 'Manage pairing in Connections → External agents → Paired agents.') : '';
  updateAgentConnectionSummary({ draftModel: options.model });
  for (const id of ['agentInstructionsDisclosure', 'agentAppearanceDisclosure', 'agentConnectionDisclosure', 'agentToolsDisclosure']) $('#' + id).open = false;
  if (options.section === 'instructions') $('#agentInstructionsDisclosure').open = true;
  if (options.section === 'connection') $('#agentConnectionDisclosure').open = true;
  if (options.section === 'tools') $('#agentToolsDisclosure').open = true;
  if (options.section === 'appearance') $('#agentAppearanceDisclosure').open = true;
  $('#agentMemoryDisclosure').open = options.section === 'memory';
  $('#agentProjectContextDisclosure').open = options.section === 'project';
  $('#agentCallingDisclosure').open = options.section === 'calling';
  const calling = $('#agentCallingEnabled');
  calling.checked = calling.defaultChecked = window.HexiGridLiveCall?.callingEnabled?.(item) ?? (item?.voiceProfile?.callingEnabled === true);
  $('#agentMemoryDisclosure').hidden = false;
  $('#agentUseMemories').checked = item?.useMemories !== false;
  const localProfile = ['local-opencode', 'ilands-link', 'agent-link'].includes($('#transport').value);
  learningControl.checked = localProfile && savedLearningPreference;
  $("#agentUseGlobalCommunication").checked = item?.useGlobalCommunication !== false;
  renderAgentPhoto(item?.name || "Agent", item?.color || "#8d7dff");
  modal.classList.remove("hidden");
  window.HexiGridInertScopes?.set('agent-profile', true, [modal, $('#hexigridModal'), $('#offlineState')]);
  document.body.classList.add("overlay-open");
  if (options.section === 'autonomy' && !$('#agentAutonomy').disabled) {
    $('#agentAutonomy').focus();
    $('#agentAutonomy').scrollIntoView({block:'center'});
  } else if (options.section === 'calling') {
    const summary = $('#agentCallingDisclosure summary');
    summary.focus();
    summary.scrollIntoView({ block: 'start' });
  } else if (item && ['memory', 'instructions', 'connection', 'tools', 'appearance'].includes(options.section)) {
    const disclosure = options.section[0].toUpperCase() + options.section.slice(1);
    const summary = $(`#agent${disclosure}Disclosure summary`);
    summary.focus();
    summary.scrollIntoView({ block: 'start' });
  } else if (item && options.section === 'model') {
    const target = !$('#agentModel').disabled ? $('#agentModel') :
      $('#agentContinueHere').hidden ? $('#agentProviderModelNote') : $('#agentContinueHere');
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'center' });
  } else if (item && options.section === 'specialties') {
    $('#agentSpecialties').focus({ preventScroll: true });
    $('#agentSpecialties').scrollIntoView({ block: 'center' });
  } else {
    $('.agent-profile-body').scrollTop = 0;
    $("#agentName").focus();
  }
}

document.addEventListener('change', (event) => {
  if (event.target.id === 'agentCodexPoolAccount') {
    if (!codexPoolDraft) return;
    codexPoolDraft.account = event.target.value;
    void refreshCodexPoolWorkspaces(codexPoolDraft.account, codexPoolDraft.workspaces.get(codexPoolDraft.account));
    return;
  }
  if (event.target.id === 'agentCodexPoolWorkspace') {
    if (codexPoolDraft) codexPoolDraft.workspaces.set(codexPoolDraft.account, event.target.value);
    return;
  }
  if (event.target.id === 'agentModel') {
    updateAgentModelConnection();
    renderAgentFallbackModel();
    updateAgentModelReasoning(state.editingAgentId ? agent(state.editingAgentId) : null, { preserveCurrent: true });
    syncCodexPoolField();
    return;
  }
  if (event.target.id === 'agentModelReasoningEffort') {
    event.target.dataset.selectedEffort = event.target.value;
    agentReasoningDrafts.set(event.target.dataset.modelId, event.target.value);
    const model = modelInfo($('#agentModel').value);
    const choice = model?.supportedReasoningEfforts?.find((item) => (item?.reasoningEffort || item) === event.target.value);
    $('#agentModelReasoningHelp').textContent = choice?.description || 'Choose a thinking level supported by this model.';
    return;
  }
  if (event.target.id === 'agentLearnFromConversations') {
    event.target.dataset.userChanged = 'true';
    if (['local-opencode', 'ilands-link', 'agent-link'].includes($('#transport').value)) event.target.dataset.localChoice = String(event.target.checked);
    return;
  }
  if (event.target.id === 'transport') { syncAgentLearningControl(); syncCodexPoolField(); }
});

document.querySelector?.('#agentModal')?.addEventListener('keydown', event => {
  if (event.key !== 'Tab') return;
  const controls = [...event.currentTarget.querySelectorAll('button,input,textarea,select,a[href],summary,[tabindex]')]
    .filter(control => control.tabIndex >= 0 && !control.disabled && control.getClientRects().length);
  const first = controls[0], last = controls.at(-1);
  if (event.shiftKey ? document.activeElement === first : document.activeElement === last) {
    event.preventDefault();
    (event.shiftKey ? last : first)?.focus();
  }
});

function openConnectModal({ fromOnboarding = false, trigger = document.activeElement } = {}) {
  const modal = $('#connectModal');
  if (!modal.classList.contains('hidden')) return;
  state.connectModalOpener = trigger;
  modal.classList.remove('hidden');
  document.body.classList.add('overlay-open');
  document.body.classList.toggle('onboarding-connect-open', fromOnboarding);
  if (fromOnboarding) setOnboardingModalScope();
  else window.HexiGridInertScopes?.set('connect-agent', true, [modal, $('#hexigridModal'), $('#offlineState')]);
  window.Capacitor?.Plugins?.HexiNavigation?.setModalOpen?.({ open: true })?.catch(() => {});
  $('#connectTitle').focus({ preventScroll: true });
}

function closeConnectModal() {
  const modal = $('#connectModal');
  if (modal.classList.contains('hidden')) return;
  const fromOnboarding = document.body.classList.contains('onboarding-connect-open');
  modal.classList.add('hidden');
  document.body.classList.remove('onboarding-connect-open');
  window.Capacitor?.Plugins?.HexiNavigation?.setModalOpen?.({ open: false })?.catch(() => {});
  window.HexiGridInertScopes?.set('connect-agent', false);
  const wizardVisible = !$('#onboarding').classList.contains('hidden');
  document.body.classList.toggle('overlay-open', wizardVisible);
  const opener = state.connectModalOpener;
  state.connectModalOpener = null;
  if (fromOnboarding) setOnboardingModalScope();
  if (opener?.isConnected && opener.getClientRects().length) opener.focus({ preventScroll: true });
  else if (wizardVisible) focusOnboardingStep();
}

document.querySelector?.('#connectModal')?.addEventListener('keydown', event => {
  if (event.key !== 'Tab') return;
  const controls = [...event.currentTarget.querySelectorAll('button:not([disabled]),a[href]')].filter(control => control.getClientRects().length);
  const first = controls[0], last = controls.at(-1);
  const active = document.activeElement;
  if (event.shiftKey ? !controls.includes(active) || active === first : active === last) {
    event.preventDefault();
    (event.shiftKey ? last : first)?.focus();
  }
});

window.addEventListener?.('hexigrid:android-close-modal', () => {
  const confirmation = $('#hexigridModal');
  if (!confirmation || confirmation.classList.contains('hidden')) closeConnectModal();
});

function closeAgentModal() {
  if ($("#agentModal").classList.contains("hidden") || state.savingAgentProfile || state.savingAgentPermissions) return;
  state.portraitPreview?.stop();
  state.portraitPreview = null;
  $("#agentModal").classList.add("hidden");
  window.HexiGridInertScopes?.set('agent-profile', false);
  state.editingAgentId = null;
  state.agentProfileOnSaved = null;
  state.avatarDraft = "";
  $("#agentPhotoInput").value = "";
  $("#agentModelInput").value = "";
  clearAvatarModelDraft(false);
  const returnStep = state.agentOnboardingStep;
  state.agentOnboardingStep = null;
  document.body.classList.remove("overlay-open");
  if (returnStep != null && $("#authGate").classList.contains("hidden")) {
    showOnboarding(returnStep, { resume: true });
    $('[data-action="onboarding-connect-agent"]')?.focus();
  } else if (state.agentProfileOpener?.isConnected) {
    state.agentProfileOpener.focus({ preventScroll: true });
  }
  state.agentProfileOpener = null;
}

function renderAgentPhoto(name = $("#agentName").value || "Agent", color = "#8d7dff") {
  const preview = $("#agentPhotoPreview");
  preview.innerHTML = state.avatarDraft ? `<img class="avatar-photo" src="${escapeHtml(state.avatarDraft)}" alt="Profile picture preview" />` : `${colorTile(color)}<span class="avatar-initials">${escapeHtml(initials(name))}</span>`;
  const item = state.editingAgentId ? agent(state.editingAgentId) : null;
  const animated = item?.avatarImage === state.avatarDraft && item?.portraitAvatar;
  if (animated && window.HexiGridPortraitAvatar) {
    state.portraitPreview?.stop();
    state.portraitPreview = window.HexiGridPortraitAvatar.mount(preview, animated, { preview: true, label: `${name} animated portrait preview` });
  } else { state.portraitPreview?.stop(); state.portraitPreview = null; }
  const modelPreview = $("#agentModelPreview");
  const modelUrl = state.avatarModelObjectUrl || state.avatarModelDraft?.url;
  const format = state.avatarModelFile?.name?.toLowerCase().endsWith('.vrm') ? 'vrm' : state.avatarModelDraft?.format || 'glb';
  modelPreview.innerHTML = modelUrl && $('#agentAppearanceDisclosure').open
    ? window.HexiGridAvatarViewer.element(modelUrl, `${name} 3D avatar preview`, 'agent-model-viewer', format)
    : modelUrl ? '<span>Open to preview</span>' : '<span>3D</span>';
}

function clearAvatarModelDraft(markForRemoval) {
  if (state.avatarModelObjectUrl) URL.revokeObjectURL(state.avatarModelObjectUrl);
  state.avatarModelObjectUrl = "";
  state.avatarModelFile = null;
  state.avatarModelDraft = null;
  state.avatarModelRemove = Boolean(markForRemoval);
}

function chooseAvatarModel(file) {
  if (!file || (!file.name.toLowerCase().endsWith('.glb') && !file.name.toLowerCase().endsWith('.vrm') && file.type !== 'model/gltf-binary')) throw new Error('Choose a self-contained GLB or VRM model file.');
  if (file.size < 20 || file.size > 64 * 1024 * 1024) throw new Error('Choose a GLB or VRM model at most 64 MB.');
  clearAvatarModelDraft(false);
  state.avatarModelFile = file;
  state.avatarModelObjectUrl = URL.createObjectURL(file);
}

async function modelDataUrl(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return `data:model/gltf-binary;base64,${btoa(binary)}`;
}

async function resizeProfileImage(file, { forFraming = false } = {}) {
  if (!file || !/^image\/(png|jpeg|webp|gif)$/.test(file.type)) throw new Error("Choose a PNG, JPEG, WebP, or animated GIF image.");
  if (file.size > 10 * 1024 * 1024) throw new Error("Choose an image smaller than 10 MB.");
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("That image could not be read."));
    reader.readAsDataURL(file);
  });
  const maxDataLength = 1_600_000;
  let animated = file.type === 'image/gif';
  if (file.type === 'image/webp') {
    const header = new Uint8Array(await file.slice(12, 21).arrayBuffer());
    animated = header.length === 9 && String.fromCharCode(...header.subarray(0, 4)) === 'VP8X' && (header[8] & 0x02) !== 0;
  }
  if (animated) {
    if (dataUrl.length <= maxDataLength) return forFraming ? { dataUrl } : dataUrl;
    throw new Error('Animated profile pictures must be smaller than 1.19 MB.');
  }
  const image = await new Promise((resolve, reject) => {
    const element = new Image();
    element.onload = () => resolve(element);
    element.onerror = () => reject(new Error("That image could not be opened."));
    element.src = dataUrl;
  });
  if (forFraming) return { dataUrl, image };
  const maxEdge = 768;
  const sourceEdge = Math.max(image.naturalWidth, image.naturalHeight);
  if (sourceEdge <= maxEdge && dataUrl.length <= maxDataLength) return dataUrl;
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, maxEdge / sourceEdge);
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext("2d");
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const highQuality = canvas.toDataURL('image/webp', 0.94);
  if (highQuality.length <= maxDataLength) return highQuality;
  const compact = canvas.toDataURL('image/webp', 0.84);
  if (compact.length <= maxDataLength) return compact;
  throw new Error('This photo could not fit within the profile image limit. Choose a smaller image.');
}

async function saveAgent(event) {
  event.preventDefault();
  if (state.savingAgentProfile || state.savingAgentPermissions || $('#agentProfileSave').disabled) return;
  const feedback = $('#agentProfileSaveStatus');
  feedback.textContent = '';
  const existingAgent = state.editingAgentId ? agent(state.editingAgentId) : null;
  const source = $('#transport').value;
  const transport = editedAgentTransport(existingAgent, source, state.data);
  const specialties = $('#agentSpecialties').value.split(/\r?\n/).map(value => value.trim()).filter(Boolean);
  if (specialties.length > 8 || specialties.some(value => value.length > 80)) {
    feedback.textContent = specialties.length > 8 ? 'Add up to eight specialties.' : 'Keep each specialty within 80 characters.';
    $('#agentSpecialties').focus();
    return;
  }
  const workspaceFiles = $('#agentWorkspaceFiles').value.split(/\r?\n/).map(value => value.trim()).filter(Boolean);
  if (workspaceFiles.length > 1000) {
    feedback.textContent = 'Add up to 1,000 project files.';
    $('#agentProjectContextDisclosure').open = true;
    $('#agentWorkspaceFiles').focus();
    return;
  }
  if (!$('#agentCodexPoolField').hidden && ($('#agentCodexPoolAccount').disabled || (!$('#agentCodexPoolWorkspaceField').hidden && $('#agentCodexPoolWorkspace').disabled))) {
    feedback.textContent = 'Wait for the Codex account and workspace to finish loading, then save.';
    return;
  }
  const selectedModel = $('#agentModel').disabled ? existingAgent?.model : $('#agentModel').value;
  const switchingFromCodex = selectedModel !== existingAgent?.model && modelInfo(selectedModel)?.harnessId !== 'codex';
  const payload = {
    name: $("#agentName").value, accountLabel: $("#accountLabel").value,
    ...(state.data.bridge?.standaloneBrowser ? {} : {
      harness: $("#harness").value, ilandsAgentId: $("#ilandsAgentId").value,
      runnerHome: $("#runnerHome").value, workspacePath: $("#workspacePath").value
    }),
    externalEmail: $("#externalEmail").value, personality: $("#personality").value, instructions: $("#instructions").value,
    rules: $("#rules").value, specialties, useGlobalCommunication: $("#agentUseGlobalCommunication").checked,
    useMemories: $("#agentUseMemories").checked,
    avatarImage: state.avatarDraft,
    appearanceDescription: $('#agentAppearanceDescription').value
  };
  const access = $('#agentApprovalPolicy');
  if (!access.disabled && access.value !== access.dataset.savedPolicy) {
    payload.approvalPolicy = access.value;
    payload.expectedApprovalPolicy = access.dataset.savedPolicy;
  }
  if (transport !== existingAgent?.transport) payload.transport = transport;
  const mailEnabled = $('#ilandsChatEmailEnabled').checked;
  try { window.hexigridDotMail?.save(existingAgent, payload); }
  catch (error) { feedback.textContent = error.message; $('#agentConnectionDisclosure').open = true; return; }
  if (existingAgent && ilandsEmailDraft.agentId === existingAgent.id && !$('#ilandsChatEmailEnabled').disabled &&
      (mailEnabled !== Boolean(existingAgent.ilandsChatEmail) ||
        (mailEnabled && (ilandsEmailDraft.email !== existingAgent.ilandsChatEmailSender || payload.externalEmail !== existingAgent.externalEmail)))) {
    payload.ilandsChatEmail = mailEnabled;
    if (payload.ilandsChatEmail) payload.ilandsChatEmailSender = ilandsEmailDraft.email;
  }
  if (switchingFromCodex || !$('#agentCodexPoolField').hidden) {
    payload.codexPoolAccountId = switchingFromCodex ? '' : $('#agentCodexPoolAccount').value;
    payload.codexPoolWorkspaceRef = payload.codexPoolAccountId ? $('#agentCodexPoolWorkspace').value : '';
  }
  if (!$('#agentWorkspaceFiles').disabled && (!existingAgent || JSON.stringify(workspaceFiles) !== JSON.stringify(existingAgent.workspaceFiles || []))) payload.workspaceFiles = workspaceFiles;
  const shareWorkspace = $('#agentShareWorkspaceWithModelProvider').checked;
  if (!$('#agentShareWorkspaceWithModelProvider').disabled && (!existingAgent || shareWorkspace !== (existingAgent.shareWorkspaceWithModelProvider === true))) payload.shareWorkspaceWithModelProvider = shareWorkspace;
  Object.assign(payload, agentAutonomyPatch(existingAgent));
  Object.assign(payload, agentLearningPatch($("#transport").value, $("#agentLearnFromConversations").checked));
  const projectReadFolder = $('#agentProjectReadFolder').value.trim();
  if (!$('#agentProjectReadFolder').disabled && projectReadFolder !== (existingAgent?.projectReadFolder || '')) payload.projectReadFolder = projectReadFolder;
  const calling = $('#agentCallingEnabled');
  if (!$('#agentCallingToggle').hidden && (!existingAgent || calling.checked !== calling.defaultChecked)) {
    const voice = existingAgent?.voiceProfile || {};
    payload.voiceProfile = { ...voice, engine: voice.engine === 'provider' ? 'provider' : 'browser', callingEnabled: calling.checked };
  }
  if (!$('#agentLearningModel').disabled && (!existingAgent || $('#agentLearningModel').value !== (existingAgent.memoryLearningModel || ''))) {
    payload.memoryLearningModel = $('#agentLearningModel').value;
  }
  if (!$('#agentModel').disabled) {
    if (!existingAgent || selectedModel !== existingAgent.model) payload.model = selectedModel;
    const backup = $('#agentFallbackModel');
    if (!backup.disabled && backup.value !== (existingAgent?.fallbackModel || '')) payload.fallbackModel = backup.value;
    const effort = $('#agentModelReasoningEffort').value;
    if (!$('#agentModelReasoningField').hidden &&
        (!existingAgent || selectedModel !== existingAgent.model || effort !== (existingAgent.modelReasoningEffort || ''))) {
      payload.modelReasoningEffort = effort;
    }
  }
  const button = $('#agentProfileSave');
  state.savingAgentProfile = true;
  button.disabled = true;
  button.textContent = 'Saving…';
  try {
    const animate = $('#agentAnimatePortrait').checked && Boolean(state.avatarDraft);
    const picture = state.avatarDraft;
    const response = state.editingAgentId
      ? await api(`/api/agents/${state.editingAgentId}`, { method: "PATCH", body: JSON.stringify(payload) })
      : await api("/api/agents", { method: "POST", body: JSON.stringify(payload) });
    let savedAgent = response.agent;
    if (Object.hasOwn(payload, 'approvalPolicy')) access.dataset.savedPolicy = savedAgent.approvalPolicy || '';
    const updateViews = (profile) => {
      const index = state.data.agents.findIndex((item) => item.id === profile.id);
      if (index >= 0) state.data.agents[index] = profile;
      else state.data.agents.push(profile);
      renderAll();
    };
    updateViews(savedAgent);
    state.editingAgentId = savedAgent.id;
    const permissions = $('#agentProfilePermissions');
    permissions.dataset.agentId = savedAgent.id;
    const permissionSave = permissions.querySelector('[data-save-profile-permissions]');
    if (permissionSave) permissionSave.disabled = false;
    try {
      if (!await saveProfilePermissionSelections(savedAgent, { onlyIfChanged: true })) {
        feedback.textContent = 'Profile saved. Permission changes are still pending.';
        return;
      }
      savedAgent = agent(savedAgent.id) || savedAgent;
    } catch (error) {
      feedback.textContent = `Profile saved. Permissions could not be saved. ${error.message}`;
      return;
    }
    try {
      if (state.avatarModelFile) {
        const modelData = await modelDataUrl(state.avatarModelFile);
        savedAgent = (await api(`/api/agents/${savedAgent.id}/avatar-model`, { method: 'POST', body: JSON.stringify({ modelData }) })).agent;
        state.avatarModelFile = null;
        updateViews(savedAgent);
      } else if (state.avatarModelRemove) {
        savedAgent = (await api(`/api/agents/${savedAgent.id}/avatar-model`, { method: 'DELETE', body: JSON.stringify({ approved: true }) })).agent;
        state.avatarModelRemove = false;
        updateViews(savedAgent);
      }
      if (animate && !savedAgent.portraitAvatar) void prepareAgentPortrait(savedAgent.id, picture);
      else if (!animate && savedAgent.portraitAvatar) {
        const result = await api(`/api/agents/${savedAgent.id}/portrait`, { method: 'POST', body: JSON.stringify({ animate: false }) });
        updateViews(result.agent);
      }
    } catch (error) {
      feedback.textContent = `Profile saved. Avatar update failed. ${error.message}`;
      return;
    }
    const poolReleased = existingAgent?.codexPoolAccountId && !savedAgent.codexPoolAccountId;
    const onSaved = state.agentProfileOnSaved;
    state.savingAgentProfile = false;
    closeAgentModal();
    onSaved?.(savedAgent);
    notify(poolReleased ? `${savedAgent.name} saved. The Codex account is available in the pool.` : `${savedAgent.name} saved locally.`);
  } catch (error) { feedback.textContent = error.message; }
  finally {
    state.savingAgentProfile = false;
    button.disabled = false;
    button.textContent = 'Save profile';
  }
}

async function animateAgentPicture() {
  if (!state.avatarDraft) { notify('Choose a picture first.', true); return; }
  $('#agentAnimatePortrait').checked = true;
  if (!state.editingAgentId) { notify('Save this agent to prepare its animated portrait.'); return; }
  await prepareAgentPortrait(state.editingAgentId, state.avatarDraft);
}

async function prepareAgentPortrait(agentId, imageData) {
  try {
    const result = await api(`/api/agents/${agentId}/portrait`, { method: 'POST', body: JSON.stringify({ imageData }) });
    notify(result.job.status === 'setting-up' ? 'Setting up local portrait animation once. Your calls can continue.' : 'Preparing your animated portrait…');
    const deadline = Date.now() + 21 * 60_000;
    const poll = async () => {
      const current = await api(`/api/agents/${agentId}/portrait`);
      if (state.editingAgentId === agentId) $('#agentPortraitStatus').textContent = current.job.status === 'setting-up' ? 'Setting up once on this computer…' : current.job.status === 'preparing' ? 'Preparing your portrait…' : current.job.error || 'Animated portrait ready for calls.';
      if (current.job.status === 'failed') { notify(current.job.error, true); return; }
      if (current.job.status === 'ready') {
        const item = agent(agentId);
        if (item) { item.avatarImage = current.image; item.portraitAvatar = current.portrait; }
        if (state.editingAgentId === agentId) renderAgentPhoto();
        renderAll();
        notify('Animated portrait ready for video calls.'); return;
      }
      if (Date.now() < deadline) window.setTimeout(() => { void poll().catch(error => notify(error.message, true)); }, 1500);
    };
    void poll().catch(error => notify(error.message, true));
  } catch (error) { notify(error.message, true); }
}

async function duplicateAgent(agentId) {
  try {
    const response = await api(`/api/agents/${agentId}/duplicate`, { method: "POST" });
    state.data.agents.push(response.agent); renderAll();
    notify(response.agent.transport === "local-opencode" ? `${response.agent.name} created as an independent local profile. Connections and permissions start fresh.` : `${response.agent.name} created. Connect a separate account before using it.`);
  } catch (error) { notify(error.message, true); }
}

async function removeAgentById(agentId) {
  const item = agent(agentId);
  if (!item) return;
  const label = agentListLabel(item);
  const links = (state.data.agentLinks || []).filter(link => link.agentId === item.id && link.authorizationStatus === 'connected');
  const runnerNotice = item.runnerProfileId ? ' This also stops and detaches its local iLands Runner. The iLands account stays connected separately.' : '';
  if (links.length) {
    const confirmed = await window.hexigridModal({
      title: `Remove ${label}?`,
      message: 'This removes the local profile from your agent list and rooms. You can connect the agent again later with a new Link. Saved memories must be handled before removal.' + runnerNotice,
      accept: 'Disconnect and remove', danger: true,
      fields: [{ type: 'checkbox', label: `Disconnect ${label} and revoke its access`, required: true,
        description: 'Stops work using this connection. Other agents keep their access.' }]
    });
    if (!confirmed?.[0]) return;
  } else if (!await userConfirm(`Remove ${label}?`, 'This removes the local profile from your agent list and rooms. Saved memories must be handled before removal. Connected service credentials are kept separately.' + runnerNotice, 'Remove agent', true)) return;
  try {
    const result = await api(`/api/agents/${encodeURIComponent(item.id)}`, { method: "DELETE", body: JSON.stringify({ revokeLinkIds: links.map(link => link.id), approved: true }) });
    state.data.agents = state.data.agents.filter((candidate) => candidate.id !== item.id);
    state.data.rooms.forEach((room) => { room.agentIds = room.agentIds.filter((candidate) => candidate !== item.id); });
    state.data.agentLinks = (state.data.agentLinks || []).map(link => result.connections?.find(updated => updated.id === link.id) || link);
    closeAgentModal(); renderAll();
    if (item.runnerProfileId) await refresh();
    notify(`${label} removed.`);
  } catch (error) {
    if (error.body?.code === 'AGENT_CONNECTIONS_CHANGED') await refresh();
    if (error.body?.code === 'AGENT_HAS_OPEN_TASKS') {
      const taskId = error.body.taskId;
      if (await userConfirm('This agent has open work', error.message, 'Open Tasks')) {
        closeAgentModal();
        if (!state.data.tasks?.some(task => task.id === taskId)) await refresh();
        if (state.data.tasks?.some(task => task.id === taskId)) openTaskCard(taskId);
        else showView('tasks');
      }
      return;
    }
    notify(error.message, true);
  }
}

async function deleteAgent() {
  if (state.editingAgentId && !state.savingAgentProfile && !state.savingAgentPermissions) await removeAgentById(state.editingAgentId);
}
