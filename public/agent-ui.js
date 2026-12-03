/* Agent roster, profile editor, pictures, duplication, and removal. */
const CODEX_REASONING_EFFORT_ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
function usesPairedAgentModel(item) {
  return Boolean(item && (['ilands-link', 'agent-link'].includes(item.transport) || agentRosterLink(item)));
}

function agentSavedModelLabel(id) {
  const value = String(id || '');
  const codex = /^harness:codex:model:([A-Za-z0-9._-]+)$/.exec(value);
  if (codex) return `Codex · ${codex[1]} · not in current model list`;
  if (value.startsWith('provider:')) return 'Disconnected model';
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
  if (item.transport === 'ilands-runner' && item.runnerProfileId && item.ilandsAgentId) return 'iLands Runner linked';
  return 'No account linked';
}

function agentRosterLink(item) {
  return (state.data.agentLinks || [])
    .filter((link) => link.agentId === item.id && link.authorizationStatus === "connected")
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
  const paired = usesPairedAgentModel(item);
  if (!paired && (item.transport === 'browser' || String(item.model || '').startsWith('provider:')) && !modelInfo(item.model)) {
    return { label: item.model ? 'Model unavailable' : 'Choose a model', className: '', health: 'attention' };
  }
  if (link) {
    const presence = window.HexiGridViewRenderers.linkPresence(link);
    const health = presence.state === 'online' ? 'ready' : presence.label === 'Paired · heartbeat idle' ? 'waiting' : 'attention';
    return { ...agentRosterPresence(link), health };
  }
  if (paired) return { label: 'Offline', className: '', health: 'attention' };
  if (item.transport === 'local-opencode' && item.codexPoolAccountId) return { ...window.HexiGridViewRenderers.poolAgentStanding(item), className: '' };
  const ready = ['local-opencode', 'browser'].includes(item.transport) ? item.status === 'local_ready' : item.status === 'connected';
  return { label: statusLabel(item.status), className: statusClass(item.status), health: ready ? 'ready' : 'attention' };
}

function agentLearningPreference(item) {
  return item?.learnFromConversations === true ||
    (item?.learnFromConversations === undefined && item?.transport === 'local-opencode');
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

function renderAgents() {
  const query = $("#agentSearch").value.trim().toLowerCase();
  const sourceFilter = $('#agentSourceFilter').value;
  const statusFilter = $('#agentStatusFilter').value;
  const sortBy = $('#agentSort').value;
  const allAgents = window.HexiGridViewRenderers.orderAgents(state.data.agents, state.data.agentLinks);
  const agents = allAgents.filter((item) => {
    const searchable = `${item.name} ${agentRosterAccountLabel(item)} ${agentRosterLink(item)?.id || ""} ${Array.isArray(item.specialties) ? item.specialties.join(' ') : ''} ${modelInfo(item.model)?.label || item.model || ''}`.toLowerCase();
    const health = agentRosterConnectionState(item).health;
    return searchable.includes(query) && (sourceFilter === 'all' || agentRosterSource(item) === sourceFilter) && (statusFilter === 'all' || statusFilter === health);
  });
  if (sortBy === 'name') agents.sort((a, b) => agentListLabel(a).localeCompare(agentListLabel(b)));
  else if (sortBy === 'source') agents.sort((a, b) => agentRosterSource(a).localeCompare(agentRosterSource(b)) || agentListLabel(a).localeCompare(agentListLabel(b)));
  else if (sortBy === 'attention') {
    const rank = { attention: 0, waiting: 1, ready: 2 };
    agents.sort((a, b) => rank[agentRosterConnectionState(a).health] - rank[agentRosterConnectionState(b).health]);
  }
  const count = document.querySelector('#agentRosterCount');
  const filtered = Boolean(query || sourceFilter !== 'all' || statusFilter !== 'all');
  if (count) count.textContent = filtered ? `${agents.length} of ${state.data.agents.length} agents` : `${agents.length} agent${agents.length === 1 ? '' : 's'}`;
  $("#agentsList").innerHTML = agents.length ? agents.map((item) => {
    const link = agentRosterLink(item);
    const pairedModel = usesPairedAgentModel(item);
    const connection = pairedModel ? link ? `Agent Link · ${link.id.slice(-8)}` : "No active link" : item.transport === 'browser' ? 'Local agent' : item.transport === "local-opencode" ? item.codexPoolAccountId ? `Codex LB · ${String(item.codexPoolAccountId).slice(-8)}` : modelInfo(item.model)?.label || "Choose a model" : `iLands · ${item.harness === "codex" ? "Codex" : "Claude Code"}`;
    const presence = agentRosterConnectionState(item);
    const model = pairedModel ? "Managed in agent’s app" : modelInfo(item.model)?.label || agentSavedModelLabel(item.model);
    const focus = (Array.isArray(item.specialties) ? item.specialties : []).filter(value => typeof value === 'string' && value.trim()).slice(0, 3);
    const focusSummary = focus.length
      ? `<small class="agent-row-specialties">Focus · ${focus.map(escapeHtml).join(' · ')}</small>`
      : '<small class="agent-row-specialties is-empty">Specialties not set</small>';
    const hasPersonality = typeof item.personality === 'string' && Boolean(item.personality.trim());
    const usesMemory = item.useMemories !== false;
    const profileSignals = `<div class="agent-row-profile-state" aria-label="Profile setup"><span class="${hasPersonality ? 'is-ready' : 'is-missing'}">${hasPersonality ? 'Personality ready' : 'Personality needs detail'}</span><span class="${usesMemory ? 'is-on' : 'is-off'}">Memory recall ${usesMemory ? 'on' : 'off'}</span></div>`;
    const profileAvatar = window.HexiGridAgentProfileAvatar?.(item, 'agent-avatar') || avatarMarkup(item);
    return `<article class="agent-row" data-agent-id="${escapeHtml(item.id)}"><div class="agent-row-main">${profileAvatar}<div><h4>${escapeHtml(agentListLabel(item))}</h4><p>${escapeHtml(agentRosterAccountLabel(item))}</p>${focusSummary}${profileSignals}<small class="agent-row-mobile-connection">${escapeHtml(connection)} · ${escapeHtml(presence.label)} · ${escapeHtml(model)}</small></div></div><div class="agent-row-detail agent-row-connection"><span>CONNECTION</span><strong>${escapeHtml(connection)}</strong><small class="agent-row-compact-status">${escapeHtml(presence.label)}</small></div><div class="agent-row-detail agent-row-model"><span>MODEL</span><strong>${escapeHtml(model)}</strong></div><div class="row-actions"><button class="secondary-button" aria-label="Edit ${escapeHtml(agentListLabel(item))}" data-action="edit-agent" data-agent-id="${item.id}">Edit profile</button><button class="ghost-button" aria-label="Duplicate ${escapeHtml(agentListLabel(item))}" data-action="duplicate-agent" data-agent-id="${item.id}">Duplicate</button><button class="ghost-button agent-remove" aria-label="Remove ${escapeHtml(agentListLabel(item))}" data-action="remove-agent" data-agent-id="${item.id}">Remove</button></div></article>`;
  }).join("") : state.data.agents.length ? `<div class="panel empty-state">No matching agents.</div>` : `<div class="panel empty-agent-state"><div class="empty-core"><span>+</span></div><div><div class="eyebrow">YOUR TEAM STARTS HERE</div><h3>No agents connected yet</h3><p>Connect an account and its verified agent will appear here, or create an independent local agent.</p><button class="primary-button" data-action="open-connect-agent">Connect or create your first agent</button></div></div>`;
}

const agentReasoningDrafts = new Map();
function updateAgentModelReasoning(item = null, { preserveCurrent = false } = {}) {
  const field = $('#agentModelReasoningField');
  const selector = $('#agentModelReasoningEffort');
  const model = modelInfo($('#agentModel').value);
  const choices = ['codex', 'grok'].includes(model?.harnessId) && Array.isArray(model.supportedReasoningEfforts)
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
  if (!choices.length) {
    field.hidden = true;
    selector.innerHTML = '';
    return;
  }
  const values = choices.map((choice) => choice.value);
  selector.innerHTML = choices.map((choice) => `<option value="${escapeHtml(choice.value)}">${escapeHtml(choice.label)}</option>`).join('');
  const saved = item?.model === model?.id ? String(item.modelReasoningEffort || '') : '';
  const current = preserveCurrent ? String(agentReasoningDrafts.get(model?.id) || '') : '';
  const preferred = model?.harnessId === 'grok' ? model.defaultReasoningEffort : '';
  selector.value = [current, saved, preferred, values[0]].find((value) => values.includes(value)) || values[0];
  selector.dataset.selectedEffort = selector.value;
  selector.dataset.modelId = model?.id || '';
  const description = choices.find((choice) => choice.value === selector.value)?.description;
  $('#agentModelReasoningHelp').textContent = description || 'Choose a thinking level supported by this model.';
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

function updateAgentConnectionSummary() {
  $('#agentConnectionSummary').textContent = ({ 'ilands-link': 'Paired Agent Link', 'local-opencode': 'Agent created in HexiGrid', 'ilands-runner': 'iLands Runner' })[$('#transport').value] || 'Choose a profile source';
  const item = state.editingAgentId ? agent(state.editingAgentId) : null;
  $('#agentAccessShortcut').hidden = !item || !agentRosterLink(item);
  const providerManaged = ['ilands-link', 'agent-link'].includes($('#transport').value) || Boolean(item && agentRosterLink(item));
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
    : providerManaged ? 'Calls use this agent’s Link. Set microphone and speaker access under Permissions.' : 'This connection does not support calls here.';
  const lowestCostCodex = state.data.modelCatalog?.find((model) => model.harnessId === 'codex' && model.lowestCost && modelAllowedByPreference(model))?.id || '';
  const selectedModel = item?.model || (item ? state.data.settings.model : lowestCostCodex || state.data.settings.model);
  $('#agentModel').innerHTML = providerManaged ? '' : modelOptions(selectedModel);
  if (!providerManaged && selectedModel && !modelInfo(selectedModel)) {
    $('#agentModel').insertAdjacentHTML('afterbegin', `<option value="${escapeHtml(selectedModel)}" selected disabled>Disconnected model · choose another</option>`);
  }
  $('#agentModel').disabled = providerManaged;
  $('#agentLocalModelField').hidden = providerManaged;
  $('#agentProviderModelNote').hidden = !providerManaged;
  updateAgentModelReasoning(item);
  syncCodexPoolField();
  $('#agentLearningModel').innerHTML = agentLearningModelOptions(item?.memoryLearningModel || '', providerManaged);
  syncAgentLearningControl();
}

document.querySelector?.('#agentAccessShortcut')?.addEventListener('click', () => {
  const item = state.editingAgentId ? agent(state.editingAgentId) : null;
  const link = item && agentRosterLink(item);
  if (!link) return;
  closeAgentModal();
  window.HexiGridManageAgentAccess?.(link.id);
});

function syncAgentLearningControl() {
  const control = $('#agentLearnFromConversations');
  const help = $('#agentLearnFromConversationsHelp');
  const pairedProfile = ['ilands-link', 'agent-link'].includes($('#transport').value);
  const localProfile = $('#transport').value === 'local-opencode' || pairedProfile;
  const wasLocalProfile = control.dataset.localProfile === 'true';
  if (wasLocalProfile && !localProfile) control.dataset.localChoice = String(control.checked);
  control.dataset.localProfile = String(localProfile);
  control.disabled = !localProfile;
  $('#agentLearningModelField').hidden = !localProfile;
  $('#agentLearningModel').disabled = !localProfile;
  $('#agentLearningModelHelp').textContent = pairedProfile
    ? 'Required for paired Link learning. Choose a local model; retained conversation text stays on this computer.'
    : 'Optional. Choose a local model for learning even when the conversation uses another model. Retained conversation text stays on this computer.';
  if (!localProfile) control.checked = false;
  else if (!state.editingAgentId && control.dataset.userChanged !== 'true') control.checked = !pairedProfile;
  else if (!wasLocalProfile && control.dataset.localChoice !== undefined) control.checked = control.dataset.localChoice === 'true';
  help.textContent = pairedProfile
    ? 'Learns only from completed room conversations retained in HexiGrid, using your chosen local model and this Link’s current memory read/write permissions and selected memory scope. Private chats in provider apps are never imported. Turn this off to stop new learning; saved memories remain.'
    : localProfile
    ? 'Learns from completed conversations retained in HexiGrid when a compatible local model is configured. Private chats in Muse or another provider app are never imported. Turn this off to stop new learning; saved memories remain. This is independent of using memories in replies.'
    : 'Automatic learning is available for local profiles and paired Agent Links. Runner profiles and private chats in provider apps are not read automatically.';
}

function openAgentModal(agentId = null, options = {}) {
  const modal = $('#agentModal');
  if (!modal.contains(document.activeElement)) state.agentProfileOpener = document.activeElement;
  agentReasoningDrafts.clear();
  state.agentOnboardingStep = options.onboardingStep ?? null;
  const item = agentId ? agent(agentId) : null;
  const selectedPoolAccountId = options.codexPoolAccountId || item?.codexPoolAccountId || '';
  codexPoolAccountsRequest++;
  codexPoolWorkspaceRequest++;
  codexPoolDraft = { account: selectedPoolAccountId, loaded: false, workspaces: new Map() };
  if (selectedPoolAccountId === item?.codexPoolAccountId) {
    codexPoolDraft.workspaces.set(selectedPoolAccountId, item.codexPoolWorkspaceRef || '');
  }
  $('#agentCodexPoolWorkspaceField').hidden = true;
  $('#agentProfileSaveStatus').textContent = '';
  const paired = Boolean(item && state.data.agentLinks?.some(link => link.agentId === item.id && link.authorizationStatus === 'connected'));
  state.editingAgentId = item?.id || null;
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
  const fields = {
    agentName: item?.name || "", accountLabel: item?.accountLabel || "", transport: usesPairedAgentModel(item) ? 'ilands-link' : item?.transport === 'browser' ? 'local-opencode' : item?.transport || "local-opencode",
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
  const savedLearningPreference = item ? agentLearningPreference(item) : initiallyLocal;
  learningControl.dataset.localProfile = String(initiallyLocal);
  learningControl.dataset.localChoice = String(savedLearningPreference);
  $("#transport").disabled = paired;
  $("#transport").title = paired ? 'This profile uses its existing paired Link. Manage pairing in Connections → Agent connections.' : '';
  updateAgentConnectionSummary();
  for (const id of ['agentInstructionsDisclosure', 'agentAppearanceDisclosure', 'agentConnectionDisclosure', 'agentToolsDisclosure']) $('#' + id).open = false;
  if (options.section === 'instructions') $('#agentInstructionsDisclosure').open = true;
  if (options.section === 'connection') $('#agentConnectionDisclosure').open = true;
  if (options.section === 'tools') $('#agentToolsDisclosure').open = true;
  if (options.section === 'appearance') $('#agentAppearanceDisclosure').open = true;
  $('#agentMemoryDisclosure').open = options.section === 'memory';
  $('#agentProjectContextDisclosure').open = options.section === 'project';
  $('#agentCallingDisclosure').open = options.section === 'calling';
  $('#agentCallingEnabled').checked = item?.voiceProfile?.callingEnabled ?? Boolean(item?.voiceProfile?.voiceName || item?.voiceProfile?.engine === 'provider');
  $('#agentMemoryDisclosure').hidden = false;
  $('#agentUseMemories').checked = item?.useMemories !== false;
  const localProfile = ['local-opencode', 'ilands-link', 'agent-link'].includes($('#transport').value);
  learningControl.checked = localProfile && savedLearningPreference;
  $("#agentUseGlobalCommunication").checked = item?.useGlobalCommunication !== false;
  renderAgentPhoto(item?.name || "Agent", item?.color || "#8d7dff");
  modal.classList.remove("hidden");
  window.HexiGridInertScopes?.set('agent-profile', true, [modal, $('#hexigridModal'), $('#offlineState')]);
  document.body.classList.add("overlay-open");
  if (options.section === 'calling') {
    const summary = $('#agentCallingDisclosure summary');
    summary.focus();
    summary.scrollIntoView({ block: 'start' });
  } else if (item && ['memory', 'instructions', 'connection', 'tools', 'appearance'].includes(options.section)) {
    const disclosure = options.section[0].toUpperCase() + options.section.slice(1);
    const summary = $(`#agent${disclosure}Disclosure summary`);
    summary.focus();
    summary.scrollIntoView({ block: 'start' });
  } else if (item && options.section === 'model') {
    $('#agentModel').focus({ preventScroll: true });
    $('#agentModel').scrollIntoView({ block: 'center' });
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

function openConnectModal({ fromOnboarding = false } = {}) { $("#connectModal").classList.remove("hidden"); document.body.classList.add("overlay-open"); document.body.classList.toggle("onboarding-connect-open", fromOnboarding); }
function closeConnectModal() { $("#connectModal").classList.add("hidden"); document.body.classList.remove("onboarding-connect-open"); document.body.classList.toggle("overlay-open", !$("#onboarding").classList.contains("hidden")); }

function closeAgentModal() {
  if ($("#agentModal").classList.contains("hidden") || state.savingAgentProfile || state.savingAgentPermissions) return;
  state.portraitPreview?.stop();
  state.portraitPreview = null;
  $("#agentModal").classList.add("hidden");
  window.HexiGridInertScopes?.set('agent-profile', false);
  state.editingAgentId = null;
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
  if (state.savingAgentProfile || state.savingAgentPermissions) return;
  const feedback = $('#agentProfileSaveStatus');
  feedback.textContent = '';
  const existingAgent = state.editingAgentId ? agent(state.editingAgentId) : null;
  const source = $('#transport').value;
  const transport = existingAgent?.transport === 'browser' && source === 'local-opencode' ? 'browser'
    : existingAgent?.transport === 'agent-link' && source === 'ilands-link' ? 'agent-link' : source;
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
    harness: $("#harness").value, ilandsAgentId: $("#ilandsAgentId").value, externalEmail: $("#externalEmail").value, runnerHome: $("#runnerHome").value,
    workspacePath: $("#workspacePath").value, personality: $("#personality").value, instructions: $("#instructions").value,
    rules: $("#rules").value, specialties, useGlobalCommunication: $("#agentUseGlobalCommunication").checked,
    useMemories: $("#agentUseMemories").checked,
    avatarImage: state.avatarDraft,
    appearanceDescription: $('#agentAppearanceDescription').value
  };
  if (transport !== existingAgent?.transport) payload.transport = transport;
  if (switchingFromCodex || !$('#agentCodexPoolField').hidden) {
    payload.codexPoolAccountId = switchingFromCodex ? '' : $('#agentCodexPoolAccount').value;
    payload.codexPoolWorkspaceRef = payload.codexPoolAccountId ? $('#agentCodexPoolWorkspace').value : '';
  }
  if (!$('#agentWorkspaceFiles').disabled && (!existingAgent || JSON.stringify(workspaceFiles) !== JSON.stringify(existingAgent.workspaceFiles || []))) payload.workspaceFiles = workspaceFiles;
  const shareWorkspace = $('#agentShareWorkspaceWithModelProvider').checked;
  if (!$('#agentShareWorkspaceWithModelProvider').disabled && (!existingAgent || shareWorkspace !== (existingAgent.shareWorkspaceWithModelProvider === true))) payload.shareWorkspaceWithModelProvider = shareWorkspace;
  Object.assign(payload, agentLearningPatch($("#transport").value, $("#agentLearnFromConversations").checked));
  const projectReadFolder = $('#agentProjectReadFolder').value.trim();
  if (!$('#agentProjectReadFolder').disabled && projectReadFolder !== (existingAgent?.projectReadFolder || '')) payload.projectReadFolder = projectReadFolder;
  if (!$('#agentCallingToggle').hidden) {
    const voice = existingAgent?.voiceProfile || {};
    payload.voiceProfile = { ...voice, engine: voice.engine === 'provider' ? 'provider' : 'browser', callingEnabled: $('#agentCallingEnabled').checked };
  }
  if (!$('#agentLearningModel').disabled && (!existingAgent || $('#agentLearningModel').value !== (existingAgent.memoryLearningModel || ''))) {
    payload.memoryLearningModel = $('#agentLearningModel').value;
  }
  if (!$('#agentModel').disabled) {
    payload.model = $('#agentModel').value;
    if (!$('#agentModelReasoningField').hidden && $('#agentModelReasoningEffort').value) {
      payload.modelReasoningEffort = $('#agentModelReasoningEffort').value;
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
    const updateViews = (profile) => {
      const index = state.data.agents.findIndex((item) => item.id === profile.id);
      if (index >= 0) state.data.agents[index] = profile;
      else state.data.agents.push(profile);
      renderAll();
    };
    updateViews(savedAgent);
    state.editingAgentId = savedAgent.id;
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
    state.savingAgentProfile = false;
    closeAgentModal();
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
    notify(error.message, true);
  }
}

async function deleteAgent() {
  if (state.editingAgentId && !state.savingAgentProfile && !state.savingAgentPermissions) await removeAgentById(state.editingAgentId);
}
