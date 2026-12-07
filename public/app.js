const state = {
  data: null,
  activeView: "room",
  activeMapTypeId: '',
  activeRoomId: null,
  chatTurn: null,
  editingAgentId: null,
  avatarDraft: "",
  ownerPhotoEdit: null,
  avatarModelDraft: null,
  avatarModelFile: null,
  avatarModelRemove: false,
  avatarModelObjectUrl: "",
  onboardingStep: 0,
  onboardingReturnStep: null,
  network: null,
  usagePeriod: "week",
  activityVisibleCount: 100,
  deferredInstallPrompt: null,
  workspaceFolder: "/",
  workspaceLoaded: false
};
let modelSelectionPending = null;
let incomingVoiceCallPollTimer = 0;
let incomingVoiceCallPollInFlight = false;
let workspaceFinderTimer = 0;
let workspaceFinderGeneration = 0;
const codexDeliveryReview = window.HexiGridCodexDeliveries.attach(document.querySelector('#ownerCodexDeliveries'), { request: api, refresh });
let memoryLearningResumePending = false;
let memoryLearningResumeMessage = '';
let neuralMapSyncGeneration = 0;
let neuralMapActiveAgentId = '';
let neuralMapSyncController = null;
let neuralMapSourceAgentId = '';
let neuralMapSourceSyncHintTimer = 0;
let neuralMapNextSourceRefresh = 0;
let releaseInitialNeuralMap = null;
const neuralMapMemoryWrites = new Set();
let workspaceRefreshInFlight = null;
let neuralActivityController = null;
async function readNeuralActivity() {
  const agentId = neuralMapActiveAgentId;
  const frame = $('#neuralMapFrame');
  if (state.activeView !== 'neural' || !agentId || frame?.dataset.ready !== 'true' ||
      neuralActivityController || document.hidden || isStandaloneBrowser()) return;
  const controller = new AbortController();
  neuralActivityController = controller;
  const timeout = setTimeout(() => controller.abort(), 10000);
  const current = () => state.activeView === 'neural' && agentId === neuralMapActiveAgentId &&
    neuralActivityController === controller && !document.hidden;
  try {
    const { events } = await api('/api/neural-map/activity?activityOnly=1&agent=' + encodeURIComponent(agentId),
      { signal: controller.signal, reportConnectivity: false });
    if (!current() || controller.signal.aborted) return;
    frame.contentWindow.postMessage({ type:'context-activity', agentId, events }, location.origin);
    if (Date.now() >= neuralMapNextSourceRefresh && !neuralMapSyncController) {
      neuralMapNextSourceRefresh = Date.now() + 60_000;
      if (roomEventStream?.readyState === 1) void loadNeuralMapSources(agentId);
      else void refreshAgentProfiles();
    }
  } catch {
    if (current()) frame.contentWindow.postMessage({ type:'context-activity', agentId, unavailable:true }, location.origin);
  } finally {
    clearTimeout(timeout);
    if (neuralActivityController === controller) neuralActivityController = null;
  }
}
let neuralActivityTimer;
function stopNeuralActivity() {
  clearInterval(neuralActivityTimer);
  neuralActivityController?.abort();
  neuralActivityController = null;
}
function syncNeuralActivityPolling() {
  stopNeuralActivity();
  if (state.activeView === 'neural' && !document.hidden && !isStandaloneBrowser()) {
    neuralActivityTimer = setInterval(readNeuralActivity, 2000);
  }
}
window.addEventListener('hexigrid:view-change', syncNeuralActivityPolling);
document.addEventListener('visibilitychange', syncNeuralActivityPolling);
window.addEventListener('pagehide', stopNeuralActivity);
window.addEventListener('pageshow', syncNeuralActivityPolling);

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

window.hexigridCheckUsageBudget = async ({ model = '', agentId = null, inputText = '', maxOutputTokens = 512, roomId = null, turnRequestId = null, parentMessageId = null, workspaceContextTag } = {}) => {
  if (!model || !inputText) {
    const { budget } = await api('/api/usage/budget');
    if (budget?.flag === 'exhausted') throw new Error('The local 7-day token budget is exhausted. Increase or disable it in Usage, or wait for older usage to leave the window.');
    return null;
  }
  return api('/api/usage/reserve', { method: 'POST', body: JSON.stringify({ model, agentId, inputText, maxOutputTokens, roomId, turnRequestId, parentMessageId, workspaceContextTag }) });
};
window.hexigridMarkUsageUnconfirmed = async ({ model, reservationId } = {}) => {
  if (!model || !reservationId) return;
  try { await api('/api/usage/browser', { method: 'POST', body: JSON.stringify({ model, reservationId, failed: true }) }); }
  catch { /* The server already saved the reservation as a held estimate. */ }
};

function migrateLocalPreferences() {
  const preferences = window.HexiGridPreferences;
  for (const key of ['theme', 'motion', 'compact', 'button-sounds']) {
    const current = preferences.getItem(`hexigrid-${key}`);
    const legacy = preferences.getItem(`aveniq-${key}`);
    if (current === null && legacy !== null) preferences.setItem(`hexigrid-${key}`, legacy);
  }
}

async function prepareDevelopmentSession() {
  // The packaged Android app always uses its local standalone runtime; probing
  // a server that does not exist can hold the first screen on “Checking connection”.
  if (isStandaloneBrowser()) return;
  try {
    const response = await fetch('/api/system/identity', { cache: 'no-store', credentials: 'same-origin' });
    if (!response.ok) return;
    const identity = await response.json();
    if (!identity.developmentFreshStart || !identity.instanceId) return;
    const sessionKey = 'hexigrid-development-session';
    if (localStorage.getItem(sessionKey) === identity.instanceId) return;
    for (const key of Object.keys(localStorage)) if (key.startsWith('hexigrid-') || key.startsWith('aveniq-')) localStorage.removeItem(key);
    for (const key of Object.keys(sessionStorage)) if (key.startsWith('hexigrid-') || key.startsWith('aveniq-')) sessionStorage.removeItem(key);
    localStorage.setItem(sessionKey, identity.instanceId);
  } catch {
    // A development convenience must never prevent the normal app from opening.
  }
}
const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" })[char]);
const isHostBrowser = () => ['localhost', '127.0.0.1', '::1', '[::1]'].includes(location.hostname.toLowerCase());
const isStandaloneBrowser = () => Boolean(window.HexiGridStandalone?.isActive());
function protectHostOnlyControls(root, message = 'Open HexiGrid on the computer that runs it to configure credentials or install local code.') {
  if (isHostBrowser() || !root) return true;
  root.querySelectorAll('input, textarea, select, button').forEach((control) => {
    control.disabled = true;
    control.setAttribute('aria-disabled', 'true');
  });
  if (!root.querySelector('.host-only-notice')) root.insertAdjacentHTML('afterbegin', `<p class="host-only-notice" role="note">${escapeHtml(message)}</p>`);
  return false;
}
const initials = (name) => String(name || "?").split(/\s+/).map((part) => part[0]).join("").slice(0, 2).toUpperCase();
const timeAgo = (date) => {
  const seconds = Math.max(1, Math.floor((Date.now() - new Date(date).getTime()) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return new Date(date).toLocaleDateString();
};
const statusLabel = (status) => ({ connected: "Account linked", local_ready: "Local ready", not_connected: "Not connected", setup: "Needs setup" })[status] || "Needs setup";
const statusClass = (status) => status === "connected" ? "linked" : status === "local_ready" ? "local_ready" : "";

class ApiError extends Error {
  constructor(message, body, status) { super(message); this.body = body; this.status = status; }
}

async function api(url, options = {}) {
  if (isStandaloneBrowser()) return window.HexiGridStandalone.request(url, options);
  const csrf = document.cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith('hexigrid_csrf='))?.slice('hexigrid_csrf='.length) || '';
  const { headers: optionHeaders, imageBlob, reportConnectivity = true, ...requestOptions } = options;
  let response;
  try {
    response = await fetch(url, { ...requestOptions, headers: { "content-type": "application/json", ...(csrf ? { "x-hexigrid-csrf": decodeURIComponent(csrf) } : {}), ...(optionHeaders || {}) } });
  } catch (error) {
    if (options.signal?.aborted || error?.name === 'AbortError') throw error;
    if (reportConnectivity && (navigator.onLine === false || error instanceof TypeError)) window.HexiGridConnectivity?.markOffline();
    throw new ApiError('The HexiGrid server is unavailable. Reconnect and try again; this action was not retried.', { code: 'HOST_UNAVAILABLE' }, 503);
  }
  const contentType = response.headers.get('content-type') || '';
  if (imageBlob && response.ok) {
    if (contentType.startsWith('image/')) return response.blob();
    throw new ApiError('This host did not return a cover image.', {}, 502);
  }
  const body = contentType.includes('application/json') ? await response.json().catch(() => ({})) : await response.text().catch(() => '');
  if (window.HexiGridStandalone?.shouldFallback(response, body, contentType, url, options.method || 'GET')) {
    window.HexiGridStandalone.activate();
    return window.HexiGridStandalone.request(url, options);
  }
  if (!response.ok) throw new ApiError(body.error || `Request failed (${response.status})`, body, response.status);
  return body;
}

async function refreshIncomingVoiceCall() {
  if (!state.data || incomingVoiceCallPollInFlight) return;
  incomingVoiceCallPollInFlight = true;
  try {
    const result = await api('/api/desktop-bridge');
    const bridge = result.callBridge || result.bridge || state.data.settings?.desktopBridge || state.data.desktopBridge || {};
    window.HexiGridIncomingVoiceCall?.update({
      request: api,
      voiceCall: result.voiceCall || { status: 'idle' },
      bridge,
      media: window.HexiGridDesktopMedia?.state?.(),
      transcripts: result.transcripts || []
    });
  } catch {
    // Call monitoring must not interrupt normal app use or spam notices while
    // the local owner session is unavailable. A later poll retries once.
  } finally {
    incomingVoiceCallPollInFlight = false;
  }
}

function startIncomingVoiceCallMonitor() {
  if (incomingVoiceCallPollTimer) return;
  void refreshIncomingVoiceCall();
  incomingVoiceCallPollTimer = window.setInterval(() => { void refreshIncomingVoiceCall(); }, 1000);
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void refreshIncomingVoiceCall();
});
window.addEventListener('pageshow', () => { if (state.data) void refreshIncomingVoiceCall(); });

async function userConfirm(title, message, accept = "Continue", danger = false) {
  if (typeof window.hexigridModal === "function") return Boolean(await window.hexigridModal({ title, message, accept, danger }));
  return false;
}

async function userInput(title, label, value = "", options = {}) {
  if (typeof window.hexigridModal !== "function") return null;
  const result = await window.hexigridModal({ title, message: options.message || "", accept: options.accept || "Save", fields: [{ label, value, required: options.required !== false, type: options.type || "text", multiline: options.multiline === true }] });
  return result ? result[0] : null;
}

function openWorkspaceSearch() {
  const dialog = $('#globalSearchDialog');
  if (!dialog) return;
  if (!dialog.open) dialog.showModal();
  const input = $('#globalSearchInput');
  if (input.dataset.searchBound !== 'true') {
    input.addEventListener('input', event => scheduleWorkspaceSearch(event.target.value));
    input.addEventListener('keydown', event => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      $('#globalSearchResults [data-action="open-workspace-search-result"]')?.click();
    });
    input.dataset.searchBound = 'true';
  }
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
  const trimmed = query.trim();
  const results = $('#globalSearchResults');
  const status = $('#globalSearchStatus');
  if (trimmed.length < 2) {
    ++workspaceFinderGeneration;
    results.innerHTML = '';
    status.textContent = 'Search stays on this device. Enter at least 2 characters.';
    return;
  }
  status.textContent = 'Searching chats, agents, tasks and memory…';
  workspaceFinderTimer = window.setTimeout(() => void runWorkspaceSearch(trimmed), 220);
}

async function runWorkspaceSearch(query) {
  const generation = ++workspaceFinderGeneration;
  const results = $('#globalSearchResults');
  const status = $('#globalSearchStatus');
  try {
    const response = await api(`/api/search?q=${encodeURIComponent(query)}`);
    if (generation !== workspaceFinderGeneration || !$('#globalSearchDialog')?.open || $('#globalSearchInput').value.trim() !== query) return;
    const items = response.results || [];
    const labels = { chat: 'Chat', agent: 'Agent', task: 'Task', 'memory-note': 'Memory', 'memory-fact': 'Memory fact', 'memory-skill': 'Skill' };
    const icons = { chat: 'chat', agent: 'agents', task: 'tasks', 'memory-note': 'memory', 'memory-fact': 'memory', 'memory-skill': 'skill' };
    results.innerHTML = items.length ? items.map(item => `<button type="button" class="workspace-search-result workspace-search-${['chat', 'agent', 'task', 'memory-note', 'memory-fact', 'memory-skill'].includes(item.kind) ? item.kind : 'other'}" role="option" data-action="open-workspace-search-result" data-result-kind="${escapeHtml(item.kind)}" data-result-id="${escapeHtml(item.id)}" data-result-agent="${escapeHtml(item.agentId || '')}" data-result-store="${escapeHtml(item.store || '')}" data-result-message="${escapeHtml(item.messageId || '')}" data-result-query="${escapeHtml(query)}"><span class="workspace-search-kind" data-icon="${icons[item.kind] || 'activity'}" aria-hidden="true"></span><span class="workspace-search-copy"><strong>${escapeHtml(item.title || 'Untitled')}</strong><small>${escapeHtml(item.subtitle || '')}</small>${item.excerpt ? `<em>${escapeHtml(item.excerpt)}</em>` : ''}</span><span class="workspace-search-type">${labels[item.kind] || 'Result'}</span></button>`).join('') : '<div class="workspace-search-empty"><strong>No matches found</strong><span>Try an agent name, chat phrase, task, or saved memory.</span></div>';
    status.textContent = `${items.length} result${items.length === 1 ? '' : 's'} · local workspace search`;
  } catch (error) {
    if (generation !== workspaceFinderGeneration) return;
    results.innerHTML = '<div class="workspace-search-empty"><strong>Search is unavailable</strong><span>Check that HexiGrid is connected, then try again.</span></div>';
    status.textContent = `Search failed: ${error.message || 'local search request failed.'}`;
  }
}

async function openWorkspaceSearchResult(target) {
  const { resultKind: kind, resultId: id, resultAgent: agentId, resultStore: store, resultMessage: messageId, resultQuery: query } = target.dataset;
  closeWorkspaceSearch();
  if (kind === 'chat') {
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

function notify(message, error = false) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.className = `toast show${error ? " error" : ""}`;
  clearTimeout(notify.timer);
  notify.timer = setTimeout(() => { toast.className = "toast"; }, 4200);
}

function agent(agentId) { return state.data.agents.find((item) => item.id === agentId); }
function linkedAgentName(link, fallback = "Connected agent") {
  return String(state.data?.agents?.find(item => item.id === link?.agentId)?.name || link?.identity?.name || link?.name || fallback).trim().slice(0, 120);
}
function agentListLabel(item) {
  const duplicates = state.data.agents.filter((candidate) => candidate.name.trim().toLowerCase() === item.name.trim().toLowerCase());
  return duplicates.length > 1 ? `${item.name} · ${String(item.id).slice(-6)}` : item.name;
}
function providerUsesAccountSignIn(item) {
  return ['chatgpt-plan', 'grok-oauth', 'huggingface-oauth'].includes(item.apiStyle);
}
function providerCanAnswer(item) {
  if (item.invalid || item.requiresLocalApproval) return false;
  if (providerUsesAccountSignIn(item)) return item.hasKey === true;
  if (item.kind === 'browser-webllm' || item.local || item.hasKey) return true;
  try { return !['opencode.ai', 'api.openai.com', 'api.anthropic.com', 'generativelanguage.googleapis.com', 'router.huggingface.co', 'api.deepseek.com', 'api.z.ai', 'api.x.ai'].includes(new URL(item.baseUrl).hostname.toLowerCase()); }
  catch { return false; }
}
function activeRoom() { return state.data.rooms.find((room) => room.id === state.activeRoomId && !room.archived) || state.data.rooms.find((room) => !room.archived); }
function approvalProfile(profileId) { return state.data.policyCatalog.approvalProfiles.find((profile) => profile.id === profileId); }
function workMode(modeId) { return state.data.policyCatalog.workModes.find((mode) => mode.id === modeId); }
function providerConnectionLabel(provider, providers = state.data?.providers || []) {
  const label = providerAccountLabel(provider);
  const identicalLabel = providers.some(other => other.id !== provider.id && other.apiStyle === provider.apiStyle && providerAccountLabel(other) === label);
  return identicalLabel ? `${label} · ${provider.id.slice(-8)}` : label;
}
function chatGPTAccountPlan(provider) {
  if (provider.apiStyle !== 'chatgpt-plan') return { name: '', reportedAt: null };
  const reportedAt = Date.parse(provider.chatGPTPlanReportedAt || '');
  if (typeof provider.chatGPTReportedPlan === 'string' && provider.chatGPTReportedPlan && Number.isFinite(reportedAt)) return { name: provider.chatGPTReportedPlan, reportedAt };
  return { name: typeof provider.chatGPTPlanAtSignIn === 'string' ? provider.chatGPTPlanAtSignIn : '', reportedAt: null };
}
function providerAccountLabel(provider) {
  const { name } = chatGPTAccountPlan(provider);
  const plan = name.replace(/[-_]/g, ' ').replace(/^./, letter => letter.toUpperCase());
  return plan ? `${provider.name} · ${plan}` : provider.name;
}
function availableModels() {
  const providers = (state.data?.providers || []).filter(provider =>
    provider.enabled && (!provider.capabilities || provider.capabilities.includes('chat')) && providerCanAnswer(provider));
  const connectedModels = providers.flatMap(provider => {
    const providerName = providerConnectionLabel(provider);
    return provider.modelIds.map(model => {
      const modelMeta = provider.modelMeta?.find(item => item.id === model) || null;
      const androidApp = modelMeta?.kind === 'android-app';
      const browser = provider.kind === 'browser-webllm';
      const name = androidApp ? 'Phone app' : browser ? 'This device' : providerName;
      return { id: `provider:${provider.id}:${model}`, label: `${name} / ${modelMeta?.label || model}`, free: provider.local,
        provider: providerName, providerId: provider.id, remoteModel: model, browser, androidApp, lowestCost: modelMeta?.lowestCost === true,
        supportedReasoningEfforts: modelMeta?.supportedReasoningEfforts, defaultReasoningEffort: modelMeta?.defaultReasoningEffort,
        packageName: modelMeta?.packageName || '', cloud: !provider.local, local: provider.local, modelMeta };
    });
  });
  const harnessModels = (state.data?.modelCatalog || []).map(model => model.harnessId === 'opencode'
    ? { ...model, label: /^OpenCode\b/i.test(model.label) ? model.label : `OpenCode · ${model.label}` }
    : model);
  return [...harnessModels, ...connectedModels];
}
function modelInfo(modelId) { return availableModels().find((model) => model.id === modelId); }
function modelAllowedByPreference(model) { return state.data.settings.modelPolicy !== 'free-only' || model.free; }
function modelCostLabel(meta) {
  const reference = meta?.planCreditReference;
  if (Number.isFinite(reference?.multiplier)) {
    const ratio = Number(reference.multiplier.toFixed(2));
    return `${ratio}× credit ref.${meta.lowestCost ? ' · lowest reference rate' : ''}`;
  }
  if (!meta?.lowestCost) return '';
  return meta.lowestCostBasis === 'combined' ? 'lowest combined text rate' : 'lowest standard rates';
}
function modelOptions(selected, choices = availableModels()) {
  const groups = new Map();
  for (const model of choices) {
    const group = model.harnessId === 'codex' ? 'Codex CLI'
      : model.harnessId === 'opencode' ? 'OpenCode' : model.provider || 'Connected models';
    const options = groups.get(group) || [];
    const cost = modelCostLabel(model.modelMeta);
    options.push(`<option value="${escapeHtml(model.id)}" ${model.id === selected ? "selected" : ""} ${modelAllowedByPreference(model) ? '' : 'disabled'}>${escapeHtml(model.label)}${model.free ? ' · no cost' : ''}${cost ? ` · ${cost}` : ''}</option>`);
    groups.set(group, options);
  }
  return [...groups].map(([label, options]) => `<optgroup label="${escapeHtml(label)}">${options.join('')}</optgroup>`).join("") || '<option value="">No model connected</option>';
}

function renderChatPolicyControls() {
  const mode = $('#chatWorkModeSelect');
  const approvals = $('#chatApprovalChoices');
  if (!mode || !approvals || !state.data) return;
  const room = activeRoom();
  const options = state.data.policyCatalog.workModes
    .map(({ id, label }) => `<option value="${escapeHtml(id)}">${escapeHtml(label)}</option>`)
    .join('');
  if (mode.innerHTML !== options) mode.innerHTML = options;
  mode.value = window.HexiGridChatWorkMode?.chatWorkMode(room) || 'converse';
  mode.disabled = !room || room.archived || !window.HexiGridChatWorkMode || mode.dataset.saving === 'true';
  const profiles = state.data.policyCatalog.approvalProfiles;
  const label = profile => profile.id === 'full' ? 'Full access' : profile.label;
  const catalogKey = JSON.stringify(profiles);
  if (approvals.dataset.catalog !== catalogKey) {
    approvals.innerHTML = '<legend class="sr-only">Approval level for this chat</legend>' + profiles.map(profile =>
      `<label class="composer-approval-choice"><input type="radio" name="composerApproval" value="${escapeHtml(profile.id)}"><span><strong>${escapeHtml(label(profile))}</strong><small>${escapeHtml(profile.description)}</small></span><i aria-hidden="true">✓</i></label>`).join('');
    approvals.dataset.catalog = catalogKey;
  }
  const selected = window.HexiGridChatWorkMode?.chatApprovalPolicy(room, state.data.settings.approvalPolicy);
  const active = profiles.find(profile => profile.id === selected);
  $('#chatApprovalLabel').textContent = active ? label(active) : 'Approvals';
  approvals.disabled = !room || room.archived || !window.HexiGridChatWorkMode || approvals.dataset.saving === 'true';
  for (const input of approvals.querySelectorAll('input')) input.checked = input.value === active?.id;
}

function safeAgentColor(value) { return /^#[0-9a-f]{6}$/i.test(String(value || "")) ? String(value) : "#8d7dff"; }
function colorTile(value, className = "avatar-color-layer") {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><path fill="${safeAgentColor(value)}" d="M0 0h1v1H0z"/></svg>`;
  return `<img class="${className}" src="data:image/svg+xml,${encodeURIComponent(svg)}" alt="" aria-hidden="true" />`;
}
function levelClass(value, maximum = 100) { return `level-${Math.max(0, Math.min(20, Math.round((Number(value) || 0) / Math.max(1, maximum) * 20)))}`; }

function avatarMarkup(item, className = "agent-avatar") {
  const fallback = escapeHtml(item.avatar || initials(item.name));
  const color = safeAgentColor(item.color);
  if (item.avatarImage) return `<div class="${className} has-photo">${colorTile(color)}<span class="avatar-initials">${fallback}</span><img class="avatar-photo" src="${escapeHtml(item.avatarImage)}" alt="${escapeHtml(item.name)} profile picture" /></div>`;
  return `<div class="${className}">${colorTile(color)}<span class="avatar-initials">${fallback}</span></div>`;
}
window.HexiGridAvatarMarkup = avatarMarkup;
window.HexiGridAgentProfileAvatar = (item, className = 'agent-avatar', buttonClass = 'agent-profile-avatar') => {
  if (!item?.id) return avatarMarkup(item || { name: 'Agent' }, className);
  const label = agentListLabel(item);
  return `<button type="button" class="${buttonClass}" data-action="edit-agent" data-agent-id="${escapeHtml(item.id)}"${item.avatarImage ? ' data-agent-section="appearance"' : ''} aria-label="Open ${escapeHtml(label)} profile from avatar" title="Open ${escapeHtml(label)} profile">${avatarMarkup(item, className)}</button>`;
};
document.addEventListener('error', (event) => {
  if (event.target instanceof HTMLImageElement && event.target.matches('.avatar-photo')) {
    event.target.hidden = true;
    event.target.parentElement?.classList.remove('has-photo');
  }
}, true);

const guideTopics = window.HEXIGRID_GUIDES || {};


function renderOverview() {
  window.HexiGridViewRenderers.renderOverview({ state, $, escapeHtml, timeAgo, workMode, approvalProfile, renderAgentCard, avatarMarkup, agentRosterConnectionState });
}


function renderUsage() {
  window.HexiGridViewRenderers.renderUsage({ state, $, $$, escapeHtml, timeAgo, agent, avatarMarkup, levelClass });
}



function renderModels() {
  window.HexiGridViewRenderers.renderModels({ state, $, escapeHtml, availableModels, modelOptions, modelAllowedByPreference, avatarMarkup, selectionPending: modelSelectionPending });
  const saved = state.data.settings.assistantModel;
  const model = modelInfo(saved ?? state.data.settings.model);
  const selected = model && !model.androidApp && modelAllowedByPreference(model) ? model : null;
  if (!selected && saved) {
    $("#assistantModelBadge").textContent = 'Saved model unavailable';
    $("#assistantModelDetail").textContent = `${model?.label || saved} is your saved choice. Check AI connections and model availability on this device.`;
    return;
  }

  $("#assistantModelBadge").textContent = !selected ? "Choose a model" : selected.browser ? "On this device" : selected.androidApp ? "Phone app" : selected.cloud ? "Cloud model" : "Default model";
  $("#assistantModelDetail").textContent = !selected ? "Choose a default model to ask HexiGrid a question."
    : selected.browser ? `${selected.label} answers on this device.`
        : `${selected.label} receives your question and workspace setup context.`;
}

function renderSetup() {
  window.HexiGridViewRenderers.renderSetup({ state, $, escapeHtml, modelInfo });
}

function renderAccess() {
  codexDeliveryReview.render(state.data.codexDeliveries || []);
  window.HexiGridViewRenderers.renderAccess({ state, $, escapeHtml, workMode, approvalProfile });
}

function renderActivity(newPageFrom) {
  window.HexiGridViewRenderers.renderActivity({ state, $, escapeHtml, timeAgo, avatarMarkup, newPageFrom });
}


function renderSettings() {
  window.HexiGridViewRenderers.renderSettings({ state, $, $$, escapeHtml, initials });
  renderOwnerPhoto();
}

function agentMediaStatus(message) {
  return Object.assign(document.createElement('p'), { className: 'media-library-empty', textContent: message });
}

async function renderLinkedKnowledge(agentId, category, root) {
  const isMedia = category === 'Agent media';
  const loadId = crypto.randomUUID();
  root.dataset.loadId = loadId;
  root.replaceChildren();
  if (isMedia) root.append(agentMediaStatus(agentId ? 'Loading agent media…' : 'No agents available.'));
  if (!agentId) return;
  const content = document.createDocumentFragment();
  try {
    let after = '';
    const mediaItems = isMedia && !isStandaloneBrowser()
      ? (await api(`/api/media/linked?agentId=${encodeURIComponent(agentId)}`)).items || []
      : [];
    do {
      const params = new URLSearchParams({ category, limit: '30', ...(after ? { after } : {}) });
      const result = await api(`/api/agents/${encodeURIComponent(agentId)}/memory-facts?${params}`);
      if (root.dataset.loadId !== loadId || !root.isConnected) return;
      const saved = after ? [] : mediaItems.map(item => ({ id:item.id, text:item.text, metadata:{ linkedProfile:item } }));
      for (const fact of [...saved, ...(result.facts || []).filter(fact => !mediaItems.some(item =>
        item.sourceId === fact.metadata?.linkedProfile?.sourceId))]) {
        const record = fact.metadata?.linkedProfile;
        if (typeof record?.title !== 'string' || typeof fact.text !== 'string') continue;
        const section = document.createElement('section');
        const title = document.createElement('h3');
        const description = document.createElement('p');
        title.textContent = record.goalStatus ? `${record.title} · ${record.goalStatus}` : record.title;
        let summary = fact.text.startsWith(record.title + '\n\n') ? fact.text.slice(record.title.length + 2) : fact.text;
        const fileName = typeof record.file === 'string' ? record.file.split('/').at(-1) : '';
        const hasSource = typeof record.url === 'string' && record.url.startsWith('https://');
        const actions = isMedia ? document.createElement('div') : section;
        if (isMedia) {
          for (const suffix of [fileName && `Workspace file: ${record.file}`, record.url && `Source: ${record.url}`].filter(Boolean)) {
            if (summary === suffix) summary = '';
            else if (summary.endsWith('\n\n' + suffix)) summary = summary.slice(0, -suffix.length - 2);
          }
          section.className = 'agent-media-card';
          actions.className = 'agent-media-actions';
          const format = fileName.match(/\.([a-z0-9]{1,8})$/i)?.[1].toUpperCase() || (fileName ? 'FILE' : 'LINK');
          const badge = Object.assign(document.createElement('span'), { className: 'media-kind-badge', textContent: format });
          const details = Object.assign(document.createElement('div'), { className: 'agent-media-details' });
          details.append(title);
          if (summary) details.append(description);
          if (fileName) details.append(Object.assign(document.createElement('small'), { textContent: fileName }));
          if (fileName || hasSource) section.append(badge);
          section.append(details);
        } else {
          section.append(title, description);
        }
        description.textContent = summary;
        if (fileName) {
          const url = `/api/workspace/file?download=1&path=${encodeURIComponent(record.file)}`;
          const download = Object.assign(document.createElement('a'), { href: url, download: fileName, textContent: 'Download file' });
          if (isMedia) download.className = 'secondary-button';
          actions.append(download);
          if (record.kind === 'media' && window.HexiGridPlayAgentMedia) {
            const play = Object.assign(document.createElement('button'), { type: 'button', className: isMedia ? 'secondary-button' : 'text-button', textContent: 'Play' });
            play.addEventListener('click', () => window.HexiGridPlayAgentMedia({ id: fact.id, title: record.title, fileName, url }));
            if (window.HexiGridPlayAgentMedia.supports(fileName)) actions.prepend(play);
          }
        }
        if (hasSource) {
          actions.append(Object.assign(document.createElement('a'), { href: record.url, target: '_blank', rel: 'noopener noreferrer', className: isMedia ? 'secondary-button' : '', textContent: 'Open source' }));
        }
        if (isMedia && actions.childElementCount) section.append(actions);
        content.append(section);
      }
      after = result.nextCursor || '';
    } while (after);
  } catch (error) {
    if (root.dataset.loadId === loadId && root.isConnected) {
      if (isMedia) root.replaceChildren(agentMediaStatus(error.message));
      else root.textContent = error.message;
    }
    return;
  }
  if (isMedia && !content.childElementCount) content.append(agentMediaStatus('No media saved for this agent.'));
  if (root.dataset.loadId === loadId && root.isConnected) root.replaceChildren(content);
}

function renderAgentKnowledgeCollection(picker, category, root) {
  if (!state.data || !picker) return;
  const agents = state.data.agents || [];
  const selected = picker.value || neuralMapActiveAgentId;
  picker.innerHTML = agents.map(agent => `<option value="${escapeHtml(agent.id)}">${escapeHtml(agentListLabel(agent))}</option>`).join('');
  if (agents.some(agent => agent.id === selected)) picker.value = selected;
  void renderLinkedKnowledge(picker.value, category, root);
}
const renderLinkedAgentGoals = () => renderAgentKnowledgeCollection($('#linkedGoalsAgent'), 'Agent goal', $('#linkedAgentGoals'));
const renderLinkedAgentMedia = () => renderAgentKnowledgeCollection($('#linkedMediaAgent'), 'Agent media', $('#linkedAgentMedia'));

function renderAgentRules(preferredAgentId = '') {
  const picker = $('#rulesAgent');
  if (!picker || !state.data) return;
  const agents = state.data.agents || [];
  const selected = preferredAgentId || picker.value || neuralMapActiveAgentId;
  picker.innerHTML = agents.map(agent => `<option value="${escapeHtml(agent.id)}">${escapeHtml(agentListLabel(agent))}</option>`).join('');
  if (agents.some(agent => agent.id === selected)) picker.value = selected;
  const agent = agents.find(item => item.id === picker.value);
  const entries = [['Personality', agent?.personality], ['Instructions', agent?.instructions], ['Rules', agent?.rules]]
    .filter(([, value]) => typeof value === 'string' && value.trim());
  const content = $('#selectedAgentRules');
  content.replaceChildren();
  for (const [title, value] of entries) {
    const section = document.createElement('section');
    const heading = document.createElement('h3');
    const text = document.createElement('p');
    heading.textContent = title;
    text.textContent = value.trim();
    section.append(heading, text);
    content.append(section);
  }
  if (!agent) content.textContent = 'Choose an agent to see its rules.';
  const communication = state.data.settings?.communicationGuide || state.data.communicationDefaults;
  if (agent && agent.useGlobalCommunication !== false && communication?.enabled !== false) {
    const examples = (communication?.examples || []).map(example =>
      [example.situation && `Situation: ${example.situation}`, example.avoid && `Avoid: ${example.avoid}`, example.prefer && `Prefer: ${example.prefer}`].filter(Boolean).join('\n'));
    const guide = [communication?.instructions, ...examples].filter(Boolean).join('\n\n');
    if (guide.trim()) {
      const details = document.createElement('details');
      const summary = document.createElement('summary');
      const text = document.createElement('p');
      summary.textContent = 'Shared communication';
      text.textContent = guide;
      details.append(summary, text);
      content.append(details);
    }
  }
  $('#editSelectedAgentRules').disabled = !agent;
  if (state.activeView === 'rules' && agent) {
    const linked = document.createElement('div');
    content.append(linked);
    void renderLinkedKnowledge(agent?.id, 'Agent rule', linked);
  }
}

function ownerPhotoCrop(image, zoom, horizontal, vertical) {
  const side = Math.min(image.naturalWidth, image.naturalHeight) / zoom;
  return [(image.naturalWidth - side) * horizontal, (image.naturalHeight - side) * vertical, side, side];
}

function ownerPhotoFrame(image) {
  return ownerPhotoCrop(image, Number($('#ownerPhotoZoom').value) / 100, Number($('#ownerPhotoX').value) / 100, Number($('#ownerPhotoY').value) / 100);
}

function drawOwnerPhoto(canvas, image, frame) {
  const context = canvas.getContext('2d');
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, ...frame, 0, 0, canvas.width, canvas.height);
}

function renderOwnerPhoto() {
  const preview = $('#ownerPhotoPreview');
  const owner = state.data.settings.owner || {};
  const draft = state.ownerPhotoEdit;
  const photo = draft?.dataUrl || owner.avatarImage;
  let animatedWebp = false;
  if (photo?.startsWith('data:image/webp;base64,') && photo.length >= 51) {
    const start = photo.indexOf(',') + 1;
    const header = atob(photo.slice(start, start + 28));
    animatedWebp = header.slice(12, 16) === 'VP8X' && (header.charCodeAt(20) & 2) !== 0;
  }
  $('[data-action="adjust-owner-photo"]').hidden = !photo || Boolean(draft) || photo.startsWith('data:image/gif;') || animatedWebp;
  $('[data-action="cancel-owner-photo"]').hidden = !draft;
  $('#ownerPhotoFraming').hidden = !draft?.image;
  if (draft?.image) {
    if (!preview.querySelector('canvas')) preview.innerHTML = '<canvas width="192" height="192" role="img" aria-label="Profile photo preview"></canvas>';
    drawOwnerPhoto(preview.querySelector('canvas'), draft.image, ownerPhotoFrame(draft.image));
  } else if (photo) {
    if (preview.querySelector('img')?.getAttribute('src') !== photo) {
      preview.innerHTML = `<img alt="Profile photo preview" src="${escapeHtml(photo)}" />`;
    }
  } else {
    preview.textContent = initials(owner.displayName || 'Owner');
  }
}

async function prepareOwnerPhoto(file) {
  const pending = { pending: true };
  state.ownerPhotoEdit = pending;
  const feedback = $('#ownerProfileFeedback');
  feedback.hidden = true;
  $('#ownerPhotoZoom').value = 100;
  $('#ownerPhotoX').value = $('#ownerPhotoY').value = 50;
  try {
    let photo;
    if (file) photo = await resizeProfileImage(file, { forFraming: true });
    else {
      const dataUrl = state.data.settings.owner?.avatarImage;
      if (!dataUrl) return;
      const image = new Image();
      image.src = dataUrl;
      await image.decode();
      photo = { dataUrl, image };
    }
    if (state.ownerPhotoEdit === pending) state.ownerPhotoEdit = photo;
  } catch (error) {
    if (state.ownerPhotoEdit !== pending) return;
    state.ownerPhotoEdit = null;
    $('#ownerPicture').value = '';
    feedback.textContent = error.message;
    feedback.hidden = false;
  } finally {
    if (state.ownerPhotoEdit === pending) state.ownerPhotoEdit = null;
    renderOwnerPhoto();
  }
}

function renderNetwork() {
  window.HexiGridViewRenderers.renderNetwork({ state, $, escapeHtml });
}

const desktopThemes = window.HexiGridPreferences.themes;
function workspaceUsesGoogleAccount() {
  return Boolean(state.data?.settings?.auth?.googleLinked || currentAuthStatus?.googleWorkspace);
}
function applyWorkspaceTheme() {
  const saved = state.data?.settings?.workspaceTheme;
  const deviceTheme = workspaceUsesGoogleAccount() ? null : window.HexiGridPreferences.getItem('hexigrid-theme');
  applyTheme(saved || deviceTheme);
}
function applyTheme(theme, { remember = !workspaceUsesGoogleAccount() } = {}) {
  const selected = window.HexiGridPreferences.resolveTheme(theme);
  document.documentElement.dataset.theme = selected;
  if (remember) window.HexiGridPreferences.setItem("hexigrid-theme", selected);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', getComputedStyle(document.documentElement).getPropertyValue('--bg').trim());
  syncNeuralMapTheme();
  // Changing appearance must not reset an unsaved profile form.
  $$('[data-theme-choice]').forEach((card) => {
    const active = card.dataset.themeChoice === selected;
    card.classList.toggle('active', active);
    card.setAttribute('aria-pressed', String(active));
  });
}

async function chooseWorkspaceTheme(theme) {
  applyTheme(theme);
  if (!state.data?.settings) return;
  const selected = document.documentElement.dataset.theme;
  if (state.data.settings.workspaceTheme !== selected) {
    await updateSettings({ workspaceTheme: selected }, '', true);
  }
}

function applyDevicePreferences() {
  const motion = window.HexiGridPreferences.getItem("hexigrid-motion") !== "off";
  const compact = window.HexiGridPreferences.getItem("hexigrid-compact") === "on";
  document.body.classList.toggle("reduce-motion", !motion);
  document.body.classList.toggle("compact-ui", compact);
  document.body.classList.toggle("touch-device", matchMedia("(pointer: coarse)").matches);
  document.body.classList.toggle("mobile-device", /Android|iPhone|iPad|iPod/i.test(navigator.userAgent));
}

function renderDeviceNotice() {
  const isPhone = document.body.classList.contains("mobile-device");
  const notice = $("#deviceNotice");
  if (!isPhone || sessionStorage.getItem("hexigrid-device-notice") === "hidden") return notice.classList.add("hidden");
  const messages = {
    workspace: window.HexiGridAndroidWorkspace ? "Choose a text file on this device to edit it. Agent file access and commands are not yet available here." : "Files and commands run on the linked HexiGrid computer. Your phone safely controls them from here.",
    models: window.HexiGridAndroidProviderHttp ? "Run a model on this phone, connect a compatible local model server, or add a provider API key." : "Local AI models run on the linked computer. Your phone can still choose and use them.",
    setup: "Windows-only runners stay on the linked computer. Phone controls remain available after pairing."
  };
  if (!messages[state.activeView]) return notice.classList.add('hidden');
  $("#deviceNoticeText").textContent = messages[state.activeView];
  notice.classList.remove("hidden");
}

function memoryLearningPauseState(data = state.data) {
  const learning = data?.memoryLearning;
  if (typeof learning?.paused === 'boolean') return {
    known: true, paused: learning.paused, pauseReason: learning.pauseReason,
    workerStarted: learning.workerStarted, policyBlock: learning.policyBlock
  };
  const settings = data?.settings;
  if (typeof settings?.memoryLearningPaused === 'boolean') return {
    known: true, paused: settings.memoryLearningPaused, pauseReason: settings.memoryLearningPauseReason,
    workerStarted: undefined
  };
  return { known: false, paused: false, pauseReason: '', workerStarted: undefined };
}

function memoryLearningPauseReason(reason) {
  const reasons = {
    'emergency-stop': 'Automatic learning was paused by Stop. Resume when you are ready for eligible completed work to be processed under current policy again.',
    'restore-review': 'Automatic learning is paused after restoring a backup. Review the restored memories and settings before resuming.',
    'owner-review': 'Automatic learning is paused for owner review. You can resume processing eligible completed work under current policy.',
    'resume-save-failed': 'Automatic learning remains paused because the resume state could not be saved. Resolve the local storage issue before trying again.',
    'resume-unavailable': 'Automatic learning could not start and remains paused. Check local model setup before trying again.'
  };
  return reasons[String(reason || '')] || reasons['owner-review'];
}

function renderMemoryLearningNotice() {
  const notice = $('#memoryLearningPausedNotice');
  if (!notice) return;
  const status = memoryLearningPauseState();
  const paused = status.known && status.paused;
  const blocked = status.known && !paused && Boolean(status.policyBlock);
  const button = $('#memoryLearningResume');
  notice.classList.toggle('hidden', !paused && !blocked);
  const title = $('#memoryLearningPausedTitle');
  if (title) title.textContent = paused ? 'Automatic learning is paused' : 'Automatic learning is waiting';
  const policyLink = $('#memoryLearningPolicyLink');
  if (policyLink) policyLink.hidden = !blocked;
  if (button) {
    button.hidden = !paused;
    button.disabled = !paused || memoryLearningResumePending;
  }
  if (paused || blocked) {
    $('#memoryLearningPausedReason').textContent = paused ? memoryLearningPauseReason(status.pauseReason) : status.policyBlock;
    $('#memoryLearningPausedMessage').textContent = paused ? memoryLearningResumeMessage : '';
  }
}

function applyMemoryLearningResumeStatus(result) {
  const returned = result?.memoryLearning;
  const returnedSettings = result?.settings;
  const nextLearning = returned && typeof returned.paused === 'boolean'
    ? returned
    : typeof returnedSettings?.memoryLearningPaused === 'boolean'
      ? { paused: returnedSettings.memoryLearningPaused, pauseReason: returnedSettings.memoryLearningPauseReason || '' }
      : null;
  if (!nextLearning || !state.data) return false;
  state.data = {
    ...state.data,
    memoryLearning: { ...(state.data.memoryLearning || {}), ...nextLearning },
    ...(returnedSettings ? { settings: { ...(state.data.settings || {}), ...returnedSettings } } : {})
  };
  return true;
}

function memoryLearningResumeFailure(error, status, { refreshConfirmed = true } = {}) {
  if (!refreshConfirmed && status.known && status.paused) return 'The last confirmed status is paused, but the current server status could not be checked. Refresh and retry before relying on automatic learning.';
  if (!status.known || !status.paused) return 'The resume request did not complete, and the latest status does not confirm whether learning is running. Refresh Memory before relying on automatic learning.';
  const message = String(error?.message || '');
  if (/action cancelled/i.test(message)) return 'Approval was cancelled. Automatic learning remains paused.';
  if (/read-only/i.test(message)) return 'This workspace is read-only. Restore local write access before trying again; automatic learning remains paused.';
  if (/authenticated local owner|computer running hexigrid/i.test(message)) return 'Resume requires an authenticated owner session on the computer running HexiGrid. Automatic learning remains paused.';
  if (/approval|policy|blocked|denied/i.test(message)) return 'The current approval policy did not allow resume. Review the policy and try again; automatic learning remains paused.';
  if (/save|persist|storage|disk/i.test(message)) return 'HexiGrid could not save the resume state. Resolve the local storage issue and retry; automatic learning remains paused.';
  if (/start|unavailable|cannot resume/i.test(message)) return 'Automatic learning could not start. Check local model setup and retry; it remains paused.';
  return 'Resume failed. Check the local workspace and try again; automatic learning remains paused.';
}

async function resumeMemoryLearning() {
  const current = memoryLearningPauseState();
  if (memoryLearningResumePending || !current.known || !current.paused) return;
  memoryLearningResumePending = true;
  memoryLearningResumeMessage = 'Waiting for the current owner approval and policy check.';
  renderMemoryLearningNotice();
  try {
    const result = await approvedRequest('/api/memory-learning/resume', {
      method: 'POST', body: JSON.stringify({})
    }, 'Resume local automatic learning for eligible completed work? Eligible facts may be saved as unverified memories, and changes needing review may be queued for owner review. Resuming does not verify whether any claim is true. Current policy still applies.');
    const returnedStatus = applyMemoryLearningResumeStatus(result);
    memoryLearningResumeMessage = '';
    renderMemoryLearningNotice();
    const refreshConfirmed = await refresh();
    const latest = memoryLearningPauseState();
    if (latest.known && !latest.paused && latest.policyBlock) notify(latest.policyBlock);
    else if (latest.known && !latest.paused && latest.workerStarted === true) notify('Automatic memory learning resumed.');
    else if (latest.known && latest.paused) {
      memoryLearningResumeMessage = refreshConfirmed || returnedStatus
        ? 'The server still reports learning paused. Review the status above and try again when ready.'
        : 'The last confirmed status is paused, but the current server status could not be checked. Refresh before relying on automatic learning.';
      renderMemoryLearningNotice();
    } else notify('The resume request completed, but the current status does not confirm that automatic learning is running.', true);
  } catch (error) {
    const refreshConfirmed = await refresh();
    const latest = memoryLearningPauseState();
    memoryLearningResumeMessage = memoryLearningResumeFailure(error, latest, { refreshConfirmed });
    renderMemoryLearningNotice();
    if (!latest.known || !latest.paused) notify(memoryLearningResumeMessage, true);
  } finally {
    memoryLearningResumePending = false;
    renderMemoryLearningNotice();
  }
}

function renderAll({ preserveCommunication = false } = {}) {
  if (!state.data) return;
  renderMemoryLearningNotice();
  renderAccess();
  renderOverview();
  renderAgents();
  renderAgentRules();
  renderRooms();
  renderModels();
  renderSetup();
  renderActivity();
  renderUsage();
  if (typeof renderProviders === 'function') renderProviders();
  if (typeof renderTasks === 'function') renderTasks();
  if (typeof renderPlugins === 'function') renderPlugins();
  if (typeof renderSecurity === 'function') renderSecurity();
  renderGuide();
  renderSettings();
  renderNetwork();
  if (!preserveCommunication) renderCommunication();
  syncNeuralMapTypes();
  syncNeuralMapProfiles();
  scheduleNeuralRecordRefresh();
  const hasModels = availableModels().length > 0;
  const connectionButton = $("#localStatus").closest('.connection-pill');
  $("#localStatus").textContent = "Add connection";
  connectionButton.classList.toggle('has-models', hasModels);
  connectionButton.setAttribute('aria-label', 'Add connection');
  connectionButton.title = 'Add connection';
  window.dispatchEvent(new CustomEvent("hexigrid:rendered"));
}

let mobileNavigationTrigger = null;

function setMobileNavigation(open, { restoreFocus = true, trigger } = {}) {
  const mobile = window.matchMedia('(max-width: 900px)').matches;
  const visible = mobile && open;
  const sidebar = document.querySelector('#workspaceNavigation');
  const toggle = document.querySelector('.mobile-menu');
  const wasVisible = document.body.classList.contains('nav-open');
  if (visible) mobileNavigationTrigger = trigger || toggle;
  document.body.classList.toggle('nav-open', visible);
  sidebar.inert = mobile && !visible;
  sidebar.setAttribute('aria-hidden', String(mobile && !visible));
  document.querySelector('.nav-scrim').inert = !visible;
  if (visible) { sidebar.setAttribute('role', 'dialog'); sidebar.setAttribute('aria-modal', 'true'); }
  else { sidebar.removeAttribute('role'); sidebar.removeAttribute('aria-modal'); }
  for (const element of document.querySelectorAll('.main-content,.mobile-header,.mobile-bottom-nav')) element.inert = visible;
  for (const button of document.querySelectorAll('[data-action="toggle-mobile-nav"]')) {
    button.setAttribute('aria-expanded', String(visible));
  }
  toggle.setAttribute('aria-label', visible ? 'Close navigation' : 'Open navigation');
  if (visible) {
    sidebar.querySelector('.sidebar-close').focus();
  } else {
    if (mobile && wasVisible && restoreFocus) (mobileNavigationTrigger || toggle).focus({ preventScroll: true });
    mobileNavigationTrigger = null;
  }
  if (wasVisible !== visible) {
    window.Capacitor?.Plugins?.HexiNavigation?.setDrawerOpen?.({ open: visible })?.catch(() => {});
  }
}

window.addEventListener('hexigrid:android-close-drawer', () => setMobileNavigation(false));

function setSidebarCollapsed(collapsed, { persist = true } = {}) {
  const mobile = window.matchMedia('(max-width: 900px)').matches;
  const compact = !mobile && Boolean(collapsed);
  document.body.classList.toggle('sidebar-collapsed', compact);
  const sidebar = document.querySelector('#workspaceNavigation');
  const toggle = document.querySelector('#sidebarCollapseToggle');
  const inert = mobile && !document.body.classList.contains('nav-open');
  sidebar.inert = inert;
  sidebar.setAttribute('aria-hidden', String(inert));
  sidebar.querySelectorAll('.primary-nav [data-view]').forEach((item) => {
    const label = item.querySelector('.nav-label')?.textContent.trim();
    if (!label) return;
    if (!item.hasAttribute('aria-label')) item.setAttribute('aria-label', label);
    if (compact) {
      item.title = label;
      item.dataset.navTooltip = 'true';
    } else if (item.dataset.navTooltip === 'true') {
      item.removeAttribute('title');
      delete item.dataset.navTooltip;
    }
  });
  const label = compact ? 'Expand navigation' : 'Collapse navigation';
  toggle.setAttribute('aria-expanded', String(!compact));
  toggle.setAttribute('aria-label', label);
  toggle.title = label;
  if (persist) window.HexiGridPreferences.setItem('hexigrid-sidebar-collapsed', compact ? 'on' : 'off');
  return compact;
}

function customMapTypeForView(view) {
  const match = /^map-type-([a-f0-9]{32})$/.exec(String(view || ''));
  if (!match) return null;
  const id = `CUSTOM_${match[1].toUpperCase()}`;
  return state.data?.settings?.neuralMapTypes?.types?.find(type => type.id === id && !type.archived) || null;
}

function viewFromHash(hash) {
  const candidate = String(hash || '').replace(/^#/, '');
  if (candidate === 'codex-cli' && document.getElementById('view-connect-openai')) return 'connect-openai';
  if (/^map-type-[a-f0-9]{32}$/.test(candidate)) return customMapTypeForView(candidate) ? candidate : 'memory';
  return /^[a-z][a-z0-9-]*$/.test(candidate) && document.getElementById(`view-${candidate}`)
    ? candidate : 'room';
}

function ensureNeuralMap() {
  const frame = $('#neuralMapFrame');
  if (!frame) return;
  if (frame.dataset.started === 'true') {
    if (frame.dataset.ready === 'true') syncNeuralMapProfiles();
    return;
  }
  frame.dataset.started = 'true';
  frame.addEventListener('load', () => {
    frame.dataset.ready = 'true';
    syncNeuralMapTheme();
    syncNeuralMapTypes();
    syncNeuralMapProfiles(true);
  }, { once: true });
  frame.src = frame.dataset.src;
}

function syncNeuralMapTypes() {
  const types = state.data?.settings?.neuralMapTypes?.types || [];
  window.HexiGridNavigation?.setMapTypes(types);
  if (state.activeView === 'memory' && state.activeMapTypeId) {
    const active = types.find(type => type.id === state.activeMapTypeId && !type.archived);
    if (!active) { showView('memory'); return; }
    $('#viewTitle').textContent = active.label;
    $('#humanMemoryRecall .memory-review-heading h3').textContent = active.label;
    state.memoryRecall?.refreshLabels?.();
  }
  const frame = $('#neuralMapFrame');
  if (!frame?.contentWindow || frame.dataset.ready !== 'true') return;
  frame.contentWindow.postMessage({ type:'hexigrid-map-types',
    config:state.data?.settings?.neuralMapTypes || { revision:0, types:[] } }, window.location.origin);
}
window.addEventListener('hexigrid:navigation-ready', syncNeuralMapTypes);

function syncNeuralMapTheme() {
  const frame = $('#neuralMapFrame');
  if (!frame?.contentWindow || frame.dataset.ready !== 'true') return;
  const root = document.documentElement;
  const styles = getComputedStyle(root);
  const names = ['bg', 'surface', 'surface-2', 'surface-3', 'line', 'line-bright',
    'text', 'muted', 'dim', 'violet', 'violet-soft', 'mint', 'mint-soft', 'amber', 'red'];
  const colors = Object.fromEntries(names.map(name => [name, styles.getPropertyValue(`--${name}`).trim()]));
  frame.contentWindow.postMessage({
    type: 'hexigrid-theme',
    theme: root.dataset.theme || 'aurora-dark',
    light: styles.colorScheme === 'light' || (root.dataset.theme || '').endsWith('-light'),
    colors
  }, window.location.origin);
}

function syncNeuralMapProfiles(initialize = false) {
  const frame = $('#neuralMapFrame');
  if (state.activeView !== 'neural' || !frame?.contentWindow || frame.dataset.ready !== 'true') return;
  const profiles = (state.data?.agents || []).map((profile, index) => ({
    bboBuddyId: String(profile.id),
    name: profile.name,
    persona: profile.personality || '',
    avatarImage: profile.avatarImage || '',
    model: profile.model || '',
    colorIdx: index % 8
  }));
  // Let the embedded map restore its saved active buddy on first load. It
  // reports that profile back through the existing bridge; only fall back
  // when the previously selected HexiGrid profile no longer exists.
  if (neuralMapActiveAgentId && !profiles.some((profile) => profile.bboBuddyId === neuralMapActiveAgentId)) {
    neuralMapActiveAgentId = profiles[0]?.bboBuddyId || '';
  }
  frame.contentWindow.postMessage({
    type: initialize ? 'init-buddies' : 'sync-buddies',
    profiles,
    ownerName: state.data?.settings?.owner?.displayName || '',
    activeBboBuddyId: neuralMapActiveAgentId || null,
    persistLocalBrain: true
  }, window.location.origin);
  if (!profiles.length) {
    neuralMapSyncController?.abort();
    neuralMapSourceAgentId = '';
    setNeuralMapStatus('Create an agent profile to populate its Neural Map.', 'empty');
    releaseInitialNeuralMap?.(); releaseInitialNeuralMap = null;
  }
}

function setNeuralMapStatus(message, state = 'info') {
  const status = $('#neuralMapStatus');
  if (!status) return;
  status.textContent = message;
  status.dataset.state = state;
  const retry = $('#neuralMapRetry');
  if (retry) retry.hidden = state !== 'partial' && state !== 'error';
  if (state === 'empty') {
    const details = $('#neuralMapSourceDetailsText');
    if (details) details.textContent = message;
  }
}

$('#neuralMapRetry')?.addEventListener('click', () => {
  void loadNeuralMapSources();
});

async function loadNeuralMapSources(agentId = neuralMapActiveAgentId) {
  const frame = $('#neuralMapFrame');
  const profile = state.data?.agents?.find((item) => item.id === agentId);
  if (state.activeView !== 'neural' || !frame?.contentWindow || frame.dataset.ready !== 'true' || !profile) return;
  neuralMapNextSourceRefresh = Date.now() + 60_000;
  const generation = ++neuralMapSyncGeneration;
  neuralMapSyncController?.abort();
  const controller = new AbortController();
  neuralMapSyncController = controller;
  const sourceDetails = $('#neuralMapSourceDetailsText');
  if (neuralMapSourceAgentId !== agentId && sourceDetails) sourceDetails.textContent = 'Loading saved records…';
  neuralMapSourceAgentId = agentId;
  const readSource = async path => {
    const requestController = new AbortController();
    const abort = () => requestController.abort();
    if (controller.signal.aborted) abort();
    else controller.signal.addEventListener('abort', abort, { once: true });
    const timer = window.setTimeout(abort, 15000);
    try { return await api(path, { signal: requestController.signal, reportConnectivity: false }); }
    catch (error) {
      if (requestController.signal.aborted && !controller.signal.aborted) throw new Error('The source request timed out.');
      throw error;
    } finally {
      window.clearTimeout(timer);
      controller.signal.removeEventListener('abort', abort);
    }
  };
  const sources = [];
  const warnings = [];
  const preserveSources = [];
  const configuredTypes = new Map((state.data.settings?.neuralMapTypes?.types || []).map(type => [type.id, type]));
  const memoryType = fact => {
    const type = fact.metadata?.linkedProfile?.kind;
    if (type === 'rule' || type === 'goal') return type.toUpperCase();
    const mapType = fact.metadata?.neuralMapType;
    return configuredTypes.has(mapType) && String(mapType).startsWith('CUSTOM_') ? mapType : 'MEMORY';
  };
  const add = (type, source, id, label, summary = '', detail = '', extra = {}) => {
    if (!['AGENT','MEMORY','RULE','SKILL','GOAL'].includes(type) && !configuredTypes.has(type)) return;
    if (!String(label || summary || detail).trim()) return;
    sources.push({ type, source, id: String(id || `${source}-${sources.length + 1}`), label: String(label).slice(0, 120),
      summary: String(summary).slice(0, 12000), detail: String(detail).slice(0, 12000), agentId: profile.id, ...extra });
  };
  const displayName = agentListLabel(profile);
  window.clearTimeout(neuralMapSourceSyncHintTimer);
  const loadingStatus = `Reading ${displayName}’s current HexiGrid sources…`;
  const sourceSyncHintTimer = window.setTimeout(() => {
    if (generation !== neuralMapSyncGeneration || controller.signal.aborted) return;
    const status = $('#neuralMapStatus');
    if (status?.textContent === loadingStatus) {
      setNeuralMapStatus(`${displayName} · Live HexiGrid sources are taking longer than expected. Your saved map remains available; reopen the map to retry.`, 'partial');
    }
  }, 30000);
  neuralMapSourceSyncHintTimer = sourceSyncHintTimer;
  try {
    setNeuralMapStatus(loadingStatus, 'loading');
    const link = (state.data.agentLinks || []).find((item) => item.agentId === profile.id && (item.authorizationStatus || item.status) === 'connected');
    const modelLabel = modelInfo(profile.model)?.label || profile.model || 'No model selected';
    const tools = Object.entries(profile.bindings?.tools || {}).filter(([, enabled]) => enabled === true).map(([name]) => name);
    const anchorId = `profile-${profile.id}`;
    add('AGENT', 'agent-profile', anchorId, displayName,
      [profile.role, modelLabel, link ? `Linked · ${(link.capabilities || []).join(', ') || 'no capabilities listed'}` : profile.transport || 'Not connected'].filter(Boolean).join(' · '),
      [`Specialties: ${(profile.specialties || []).join(', ') || 'Not set'}`, `Memory: ${profile.useMemories === false ? 'off' : 'on'}`, `Tools: ${tools.join(', ') || 'No agent tools configured'}`].join('\n'),
      { anchor: true });

    for (const [key, label] of [['personality', 'Personality'], ['instructions', 'Standing instructions'], ['rules', 'Rules and boundaries']]) {
      if (profile[key]) add('RULE', 'agent-profile', `${profile.id}-${key}`, label, profile[key], `Source: ${displayName} profile · ${label}`);
    }
    const communication = state.data.settings?.communicationGuide || state.data.communicationDefaults;
    if (profile.useGlobalCommunication !== false && communication?.enabled !== false &&
        (communication?.instructions || communication?.examples?.length)) {
      const examples = (communication.examples || []).map((example, index) =>
        `${index + 1}. Situation: ${example.situation || ''}\n   Avoid: ${example.avoid || ''}\n   Prefer: ${example.prefer || ''}`).join('\n\n');
      add('RULE', 'communication-guide', `${profile.id}-communication-guide`, 'Shared communication style',
        communication.instructions || 'Shared examples guide tone and phrasing.', examples || 'Source: HexiGrid conversation style settings.');
    }
    const readPages = async (path, collection, limit, baseParams = {}) => {
      const rows = [];
      let after = '';
      const seen = new Set();
      do {
        const params = new URLSearchParams({ ...baseParams, limit: String(limit), ...(after ? { after } : {}) });
        const result = await readSource(`${path}?${params}`);
        if (!Array.isArray(result?.[collection])) throw new Error('The source response was incomplete.');
        rows.push(...result[collection]);
        const next = result?.nextCursor ?? '';
        if (typeof next !== 'string') throw new Error('The source returned an invalid page cursor.');
        if (!next) break;
        if (seen.has(next)) throw new Error('The source returned a repeated page cursor.');
        seen.add(next);
        after = next;
      } while (!controller.signal.aborted);
      return rows;
    };
    const basePath = `/api/agents/${encodeURIComponent(profile.id)}`;
    const sourceReads = await Promise.allSettled([
      readPages(`${basePath}/memory-facts`, 'facts', 100, { standing: 'all', kind: 'all', depth: '0' }),
      readSource(`${basePath}/memories?manage=1`).then(result => {
        if (!Array.isArray(result?.memories)) throw new Error('The owner-memory response was incomplete.');
        return result.memories;
      }),
      readPages(`${basePath}/skills`, 'skills', 20, { includeRetired: '1' })
    ]);
    if (generation !== neuralMapSyncGeneration || controller.signal.aborted) return;
    const [facts, ownerNotes, skills] = sourceReads.map((result, index) => {
      if (result.status === 'fulfilled') return result.value;
      const [kind, label] = [
        ['memory-fact', 'Dated memories'], ['memory-note', 'Owner memories'], ['agent-skill', 'Learned skills']
      ][index];
      if (result.reason?.status !== 401 && result.reason?.status !== 403) preserveSources.push(kind);
      warnings.push(`${label}: ${result.reason?.message || 'Could not load records.'}`);
      return [];
    });
    const mapFacts = facts.filter(fact => fact.metadata?.linkedProfile?.kind !== 'media');
    const currentFacts = mapFacts.filter((fact) => ['active', 'conditional'].includes(fact.status));
    const historicalFacts = mapFacts.filter((fact) => !['active', 'conditional'].includes(fact.status));
    const factsById = new Map(facts.map((fact) => [fact.id, fact]));
    const completeConflictFacts = new Map();
    const truncatedConflictIds = facts.filter((fact) => fact.conflictsTruncated === true).map((fact) => fact.id);
    let conflictReadFailures = 0;
    for (let offset = 0; offset < truncatedConflictIds.length; offset += 8) {
      const batch = truncatedConflictIds.slice(offset, offset + 8);
      const resolved = await Promise.all(batch.map(async (id) => {
        try {
          const response = await readSource(`/api/agents/${encodeURIComponent(profile.id)}/memory-facts/${encodeURIComponent(id)}?depth=1`);
          return response.memory?.id === id ? response.memory : null;
        } catch (error) {
          if (controller.signal.aborted) throw error;
          conflictReadFailures += 1;
          return null;
        }
      }));
      for (const fact of resolved) if (fact) completeConflictFacts.set(fact.id, fact);
      if (generation !== neuralMapSyncGeneration || controller.signal.aborted) return;
    }
    if (conflictReadFailures) warnings.push(`${conflictReadFailures} memory conflict history record${conflictReadFailures === 1 ? '' : 's'} could not be fully loaded.`);
    if (generation !== neuralMapSyncGeneration || controller.signal.aborted) return;
    for (const fact of currentFacts) {
      const text = fact.text || '';
      const linked = fact.metadata?.linkedProfile;
      const category = configuredTypes.get(memoryType(fact))?.label || fact.metadata?.category || fact.category || 'Memory';
      const firstLine = text.replace(/\s+/g, ' ').trim();
      const label = linked?.title || `${category} · ${firstLine.slice(0, 34)}${firstLine.length > 34 ? '…' : ''}`;
      const scopeLabel = fact.contextScope ? [fact.contextScope.projectId, fact.contextScope.topicId].filter(Boolean).join(' / ') : 'General memory';
      const relationFacts = completeConflictFacts.get(fact.id) || fact;
      const activeConflicts = (relationFacts.conflicts || []).filter((link) => link.active !== false);
      const activeConflictCount = activeConflicts.filter((link) => link.relation === 'contradicts').length;
      const supersedesCount = activeConflicts.filter((link) => link.relation === 'supersedes' &&
        link.role === 'source' && factsById.has(link.otherId)).length;
      const metadata = [`Current standing: ${fact.status || 'active'}`, `Project / topic: ${scopeLabel}`,
        activeConflictCount ? `Active contradiction links: ${activeConflictCount}` : '',
        supersedesCount ? `Supersedes ${supersedesCount} historical fact${supersedesCount === 1 ? '' : 's'}` : '', fact.date ? `Recorded date: ${fact.date}` : '',
        fact.valid_while ? `Valid while: ${fact.valid_while}` : '', `Canonical record: ${fact.id}`].filter(Boolean).join('\n');
      const conflictEdges = activeConflicts.filter((link) => link.relation === 'contradicts' &&
        link.role === 'source' && factsById.has(link.otherId))
        .map((link) => ({ kind: 'memory-fact', id: link.otherId, type: 'CONTRADICTS' }));
      const supersedesEdges = activeConflicts.filter((link) => link.relation === 'supersedes' &&
        link.role === 'source' && factsById.has(link.otherId))
        .map((link) => ({ kind: 'memory-fact', id: link.otherId, type: 'SUPERSEDES' }));
      const linkedEdges = (Array.isArray(linked?.related) ? linked.related : []).filter(item => typeof item?.id === 'string')
        .map(item => ({ kind: item.kind === 'skill' ? 'agent-skill' : 'memory-fact', id: item.id, type: 'RELATED' }));
      add(memoryType(fact), 'memory-fact', fact.id, label, firstLine.slice(0, 420), `${text}\n\n${metadata}`, {
        ...(linked?.goalStatus ? { status: linked.goalStatus, progress: linked.goalStatus === 'complete' ? 1 : undefined } : {}),
        relatedTo: [...conflictEdges, ...supersedesEdges, ...linkedEdges]
      });
    }
    for (const fact of historicalFacts) {
      const text = fact.text || '';
      const category = configuredTypes.get(memoryType(fact))?.label || fact.metadata?.category || fact.category || 'Former memory';
      const firstLine = text.replace(/\s+/g, ' ').trim();
      const scopeLabel = fact.contextScope ? [fact.contextScope.projectId, fact.contextScope.topicId].filter(Boolean).join(' / ') : 'General memory';
      const relationFacts = completeConflictFacts.get(fact.id) || fact;
      const activeConflicts = (relationFacts.conflicts || []).filter((link) => link.active !== false);
      const detail = [`Standing: ${fact.status}`, `Project / topic: ${scopeLabel}`,
        fact.valid_from ? `Valid from: ${fact.valid_from}` : '', fact.valid_until ? `Valid until: ${fact.valid_until}` : '',
        fact.date ? `Recorded date: ${fact.date}` : '', `Canonical record: ${fact.id}`].filter(Boolean).join('\n');
      const relationEdges = activeConflicts.filter((link) => link.role === 'source' && factsById.has(link.otherId) &&
        ['contradicts', 'supersedes'].includes(link.relation))
        .map((link) => ({ kind: 'memory-fact', id: link.otherId, type: link.relation === 'supersedes' ? 'SUPERSEDES' : 'CONTRADICTS' }));
      const relationSummary = [
        activeConflicts.filter((link) => link.relation === 'contradicts').length ? 'Active contradiction links are shown on the map.' : '',
        activeConflicts.some((link) => link.relation === 'supersedes' && link.role === 'target') ? 'This fact was superseded by a later memory.' : ''
      ].filter(Boolean).join(' ');
      const statusLabel = String(fact.status || 'historical').replaceAll('-', ' ');
      const titleLabel = statusLabel.charAt(0).toUpperCase() + statusLabel.slice(1);
      const relatedTo = [...relationEdges];
      add(memoryType(fact), 'memory-fact', fact.id, `${category} · ${titleLabel}: ${firstLine.slice(0, 28)}${firstLine.length > 28 ? '…' : ''}`,
        `${statusLabel} fact · retained in the canonical memory history${relationSummary ? ` · ${relationSummary}` : ''}`,
        `${text}\n\n${detail}`, relatedTo.length ? { relatedTo } : {});
    }
    const notes = ownerNotes.filter((memory) => memory.agentId === profile.id);
    for (const memory of notes) {
      const text = String(memory.content || '');
      const firstLine = text.split(/\r?\n/, 1)[0].replace(/\s+/g, ' ').trim();
      const status = memory.status || 'active';
      const statusPrefix = ['active', 'conditional'].includes(status) ? '' : `${String(status).replaceAll('-', ' ')} · `;
      const label = `${statusPrefix}${memory.category === 'Neural Map' ? memory.category : memory.category || 'Owner note'} · ${(firstLine || text).replace(/\s+/g, ' ').slice(0, 34)}`;
      const noteDetails = [
        `Owner note standing · ${status}`,
        `Importance: ${Number(memory.importance) || 3} of 5`,
        memory.verification ? `Verification: ${memory.verification}` : '',
        memory.createdAt ? `Recorded: ${new Date(memory.createdAt).toLocaleString()}` : '',
        memory.valid_while ? `Valid while: ${memory.valid_while}` : '',
        memory.verify_by ? `Review by: ${memory.verify_by}` : '',
        `Canonical record: ${memory.id}`
      ].filter(Boolean).join('\n');
      add('MEMORY', 'memory-note', memory.id, label,
        text.replace(/\s+/g, ' ').slice(0, 420), `${text}\n\n${noteDetails}`);
    }

    for (const skill of skills) add('SKILL', 'agent-skill', skill.id,
      `${skill.status && skill.status !== 'active' ? `${String(skill.status).replaceAll('-', ' ')} · ` : ''}${skill.name || skill.title || 'Learned skill'}`,
      `${skill.status && skill.status !== 'active' ? `Status: ${skill.status} · ` : ''}${skill.whenToUse || skill.description || ''}`,
      [skill.procedure || skill.content || '', skill.successCheck ? `Success check: ${skill.successCheck}` : ''].filter(Boolean).join('\n'));

    const activeGoal = state.data.settings?.activeGoal;
    if (activeGoal?.title) {
      const status = activeGoal.status || 'active';
      const label = status === 'complete' ? `Completed · ${activeGoal.title}` : status === 'paused' ? `Paused · ${activeGoal.title}` : activeGoal.title;
      const detail = [activeGoal.description || 'Workspace-wide goal shown on each agent map.',
        status === 'complete' && activeGoal.completedAt ? `Completed: ${new Date(activeGoal.completedAt).toLocaleString()}` : ''].filter(Boolean).join('\n');
      add('GOAL', 'workspace-goal', activeGoal.id || 'active-goal', label, status, detail,
        { status, progress: status === 'complete' ? 1 : undefined, completedAt: activeGoal.completedAt || null });
    }

    if (generation !== neuralMapSyncGeneration || controller.signal.aborted) return;
    frame.contentWindow.postMessage({ type: 'replace-source-nodes', agentId: profile.id, nodes: sources, preserveSources }, window.location.origin);
    void readNeuralActivity();
    const counts = sources.reduce((result, item) => (result[item.type] = (result[item.type] || 0) + 1, result), {});
    const sourceSummary = Object.entries(counts).map(([type, count]) => type.toLowerCase() + ' · ' + count);
    setNeuralMapStatus(warnings.length
      ? `${displayName} · Couldn’t refresh ${warnings.length} source${warnings.length === 1 ? '' : 's'}`
      : `${displayName} · ${sources.length} linked records synced`, warnings.length ? 'partial' : 'synced');
    if (sourceDetails) sourceDetails.textContent = [
      ...sourceSummary,
      'Lights mark the context selected for a reported model dispatch.',
      ...(warnings.length ? [`Sources unavailable: ${warnings.join('; ')}`] : [])
    ].join(' · ');
  } catch (error) {
    if (generation !== neuralMapSyncGeneration || controller.signal.aborted) return;
    setNeuralMapStatus(`Could not refresh ${displayName}’s map sources: ${error.message}. Your saved memory and profile are unchanged.`, 'error');
    if (sourceDetails) sourceDetails.textContent = 'Source coverage could not be confirmed.';
  } finally {
    window.clearTimeout(sourceSyncHintTimer);
    if (neuralMapSourceSyncHintTimer === sourceSyncHintTimer) neuralMapSourceSyncHintTimer = 0;
    if (neuralMapSyncController === controller) neuralMapSyncController = null;
    if (generation === neuralMapSyncGeneration) {
      releaseInitialNeuralMap?.(); releaseInitialNeuralMap = null;
    }
  }
}

window.addEventListener('message', async (event) => {
  const frame = $('#neuralMapFrame');
  if (event.source !== frame?.contentWindow || event.origin !== window.location.origin) return;
  const message = event.data;
  if (!message || typeof message !== 'object') return;
  if (message.type === 'neural-map-save-types') {
    const respond = (saved, error = '') => frame.contentWindow.postMessage({ type:'neural-map-types-result', saved, error }, window.location.origin);
    try {
      const result = await api('/api/settings', { method:'PATCH', body:JSON.stringify({
        neuralMapTypes:{ revision:message.revision, types:message.types }
      }) });
      if (result.settings?.neuralMapTypes?.revision !== message.revision + 1) throw new Error('The map settings were not saved. Restart HexiGrid and try again.');
      state.data.settings = result.settings;
      syncNeuralMapTypes();
      void loadNeuralMapSources(neuralMapActiveAgentId);
      respond(true);
    } catch (error) {
      if (error.status === 409) {
        void refreshAgentProfiles();
        respond(false, 'Map types changed while you were editing. Close and reopen Map types to see the latest values.');
      } else respond(false, error.message || 'Could not save map types.');
    }
    return;
  }
  if (message.type === 'neural-map-active-agent' && typeof message.agentId === 'string') {
    if (state.data?.agents?.some((item) => item.id === message.agentId)) {
      neuralMapActiveAgentId = message.agentId;
      if (neuralMapSourceAgentId !== message.agentId || !neuralMapSyncController) scheduleNeuralRecordRefresh();
    } else {
      neuralMapActiveAgentId = '';
      neuralMapSyncGeneration++;
      neuralMapSyncController?.abort();
      setNeuralMapStatus('This Neural Map profile is not linked to a HexiGrid agent profile.', 'empty');
    }
  }
  if (message.type === 'neural-map-open-source' && typeof message.agentId === 'string') {
    const sourceAgent = state.data?.agents?.find((item) => item.id === message.agentId);
    if (!sourceAgent) return;
    const kind = String(message.kind || '');
    const sourceId = String(message.id || '');
    if (kind === 'agent-connection') {
      showView('agent-records');
      requestAnimationFrame(() => {
        const row = [...document.querySelectorAll('#agentLinks [data-agent-link-id]')].find((item) => item.dataset.agentLinkId === sourceId);
        row?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        row?.focus({ preventScroll: true });
      });
      return;
    }
    if (['continuity-lineage', 'continuity-draft', 'continuity-transfer', 'continuity-approval'].includes(kind)) {
      showView('agent-records');
      requestAnimationFrame(() => {
        const root = $('#agentLinks');
        const transfer = kind === 'continuity-transfer'
          ? (state.data.continuityTransfers || []).find((item) => item.id === sourceId) : null;
        const approval = kind === 'continuity-approval'
          ? (state.data.approvalRequests || []).find((item) => item.id === sourceId) : null;
        const profileLink = (state.data.agentLinks || []).find((item) => item.agentId === sourceAgent.id);
        const linkId = transfer?.linkId || approval?.linkId || profileLink?.id || '';
        const row = kind === 'continuity-transfer'
          ? [...(root?.querySelectorAll('[data-continuity-transfer-id]') || [])].find((item) => item.dataset.continuityTransferId === sourceId)
          : null;
        const localDraft = [...(root?.querySelectorAll('[data-continuity-agent-id]') || [])]
          .find((item) => item.dataset.continuityAgentId === sourceAgent.id);
        const linkedConnection = linkId
          ? [...(root?.querySelectorAll('[data-agent-link-id]') || [])].find((item) => item.dataset.agentLinkId === linkId)
          : null;
        const target = row || (['continuity-lineage', 'continuity-draft'].includes(kind) || (kind === 'continuity-approval' && !approval?.linkId)
          ? localDraft || linkedConnection : linkedConnection || localDraft);
        target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        target?.focus({ preventScroll: true });
      });
      return;
    }
    if (kind === 'provider-record' || kind === 'plugin-record') {
      const isProvider = kind === 'provider-record';
      showView(isProvider ? 'providers' : 'plugins');
      requestAnimationFrame(() => {
        const selector = isProvider ? '#providerList [data-provider-id]' : '#pluginList [data-plugin-id]';
        const attribute = isProvider ? 'providerId' : 'pluginId';
        const row = [...document.querySelectorAll(selector)].find((item) => item.dataset[attribute] === sourceId);
        row?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        row?.focus({ preventScroll: true });
        if (!row) notify(`This ${isProvider ? 'provider' : 'plugin'} is no longer available. Refresh the view and the Neural Map.`, true);
      });
      return;
    }
    if (kind === 'mcp-server' || kind === 'mcp-task') {
      showView('mcp-servers');
      requestAnimationFrame(() => {
        const selector = kind === 'mcp-server' ? '[data-mcp-server-id]' : '[data-mcp-task-id]';
        const attribute = kind === 'mcp-server' ? 'mcpServerId' : 'mcpTaskId';
        const row = [...document.querySelectorAll(selector)].find((item) => item.dataset[attribute] === sourceId);
        row?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        row?.focus?.({ preventScroll: true });
        if (!row) notify('This tool connection is no longer available. Refresh the view and the Neural Map.', true);
      });
      return;
    }
    if (kind === 'harness-record') {
      showView('providers');
      requestAnimationFrame(() => {
        const row = [...document.querySelectorAll('#view-providers [data-harness-id]')]
          .find((item) => item.dataset.harnessId === sourceId);
        if (row?.closest('#harnessPanel.hidden')) setConnectionKind('harness');
        row?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        row?.focus({ preventScroll: true });
      });
      return;
    }
    if (['agent-profile', 'agent-specialty', 'agent-model', 'agent-tool', 'communication-guide'].includes(kind)) {
      if (kind === 'communication-guide') { showView('communication'); return; }
      const section = kind === 'agent-profile' && /-(instructions|rules)$/.test(sourceId) ? 'instructions'
        : kind === 'agent-specialty' ? 'specialties'
          : kind === 'agent-model' ? 'model'
            : kind === 'agent-tool' ? 'tools' : 'profile';
      openAgentModal(sourceAgent.id, { section });
      return;
    }
    if (kind === 'chat-room') {
      const room = state.data.rooms.find((item) => item.id === sourceId && item.agentIds?.includes(sourceAgent.id));
      if (!room || room.archived) {
        notify('This conversation is no longer available on this agent’s map.', true);
        return;
      }
      state.activeRoomId = room.id;
      setMobileRoomView('chat');
      renderRooms();
      showView('room');
      return;
    }
    if (kind === 'task-run') {
      const run = (state.data.taskRuns || []).find((item) => item.id === sourceId);
      if (!run) {
        notify('This task run is no longer available in the current workspace.', true);
        return;
      }
      showView('tasks');
      requestAnimationFrame(() => {
        const taskRow = [...document.querySelectorAll('#view-tasks [data-task-id]')]
          .find((item) => item.dataset.taskId === run.taskId);
        const runRow = [...(taskRow?.querySelectorAll('[data-task-run-id]') || [])]
          .find((item) => item.dataset.taskRunId === run.id);
        if (runRow) {
          const history = runRow.closest('details');
          if (history) history.open = true;
          runRow.scrollIntoView({ behavior: 'smooth', block: 'center' });
          runRow.focus({ preventScroll: true });
        } else {
          taskRow?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          taskRow?.focus({ preventScroll: true });
          notify('The task is available, but this run is outside its displayed recent history.', true);
        }
      });
      return;
    }
    if (kind === 'task') {
      openTaskCard(sourceId);
      return;
    }
    if (kind === 'memory-proposal') {
      showView('memory');
      await state.memoryReview?.refresh();
      if (state.activeView !== 'memory') return;
      const proposal = [...$('#humanMemoryReview').querySelectorAll('[data-memory-review-id]')]
        .find(item => item.dataset.memoryReviewId === sourceId);
      if (proposal) {
        proposal.open = true;
        proposal.querySelector('summary')?.focus();
      } else $('#humanMemoryReview').scrollIntoView({ block: 'start' });
      return;
    }
    if (kind === 'agent-evaluation') {
      showView('tasks');
      const picker = $('#evaluationAgent');
      if (picker) picker.value = sourceAgent.id;
      await window.HexiGridEvaluationsUi?.load?.();
      requestAnimationFrame(() => {
        const row = [...document.querySelectorAll('#evaluationRuns [data-evaluation-run-id]')]
          .find((item) => item.dataset.evaluationRunId === sourceId);
        row?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        row?.focus({ preventScroll: true });
      });
      return;
    }
    if (kind === 'memory-entity') {
      openAgentModal(sourceAgent.id, { section: 'memory', focusMemoryEntityId: sourceId });
      return;
    }
    if (kind === 'memory-health') {
      const report = (state.data.memoryLearning?.maintenance || []).find((item) =>
        item.agentId === sourceAgent.id && item.lineageId === (sourceAgent.continuityLineage?.id || sourceId));
      const issue = report?.issues?.[0];
      showView('memory');
      if (issue?.memoryId) {
        await state.memoryRecall?.focusRecord({
          agentId: sourceAgent.id,
          store: issue.store === 'notes' ? 'notes' : 'facts',
          id: issue.memoryId
        });
      } else {
        const picker = $('#memoryRecallAgent');
        if (picker) picker.value = sourceAgent.id;
        await state.memoryRecall?.refresh();
        requestAnimationFrame(() => $('#memoryRecallList')?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
      }
      return;
    }
    if (kind === 'live-transcript') {
      if (!state.data.liveTranscripts?.some((item) => item.id === sourceId && item.agentId === sourceAgent.id)) {
        notify('This saved call is no longer available on this agent’s map.', true);
        return;
      }
      showView('live');
      requestAnimationFrame(() => window.HexiGridLiveCall?.openSavedTranscript(sourceId));
      return;
    }
    if (kind === 'workspace-goal') {
      showView('goals');
      requestAnimationFrame(() => $('#goalInput')?.focus({ preventScroll: true }));
      return;
    }
    if (kind === 'runner-profile') {
      showView('ilands-runner');
      requestAnimationFrame(() => {
        const row = [...document.querySelectorAll('#runnerProfiles [data-runner-card]')]
          .find((item) => item.dataset.runnerCard === sourceId);
        row?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        row?.focus({ preventScroll: true });
        if (!row) notify('This runner connection is no longer available. Refresh the view and the Neural Map.', true);
      });
      return;
    }
    if (kind === 'agent-workspace') {
      openAgentModal(sourceAgent.id, { section: 'connection' });
      return;
    }
    if (kind === 'activity' || kind === 'receipt') {
      showView('activity');
      const search = $('#activitySearch');
      const filter = $('#activityFilter');
      const outcome = $('#activityOutcome');
      if (search) search.value = sourceId;
      if (filter) filter.value = 'all';
      if (outcome) outcome.value = 'all';
      renderActivity();
      requestAnimationFrame(() => {
        const row = [...document.querySelectorAll('[data-activity-id]')]
          .find((item) => item.dataset.activityId === sourceId);
        row?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        row?.focus({ preventScroll: true });
      });
      return;
    }
    if (kind === 'codex-delivery') {
      showView('activity');
      const deliveries = $('#ownerCodexDeliveries')?.closest('details');
      if (deliveries) deliveries.open = true;
      requestAnimationFrame(() => {
        const row = [...document.querySelectorAll('#ownerCodexDeliveries [data-codex-delivery-id]')]
          .find((item) => item.dataset.codexDeliveryId === sourceId);
        row?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        row?.focus({ preventScroll: true });
      });
      return;
    }
    if (kind === 'usage-summary') {
      state.usagePeriod = 'month';
      showView('usage');
      const filter = $('#usageAgentFilter');
      if (filter) filter.value = sourceAgent.id;
      renderUsage();
      return;
    }
    if (['memory-fact', 'memory-note', 'agent-skill'].includes(kind)) {
      const store = kind === 'memory-fact' ? 'facts' : kind === 'agent-skill' ? 'skills' : 'notes';
      showView(store === 'skills' ? 'skills' : 'memory');
      const opened = await state.memoryRecall?.focusRecord({ agentId: sourceAgent.id, store, id: sourceId });
      if (!opened) requestAnimationFrame(() => $('#memoryRecallList')?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
    }
  }
  if (message.type === 'neural-map-create-source' && typeof message.agentId === 'string') {
    const agentId = message.agentId;
    const profile = state.data?.agents?.find((item) => item.id === agentId);
    const sourceType = String(message.sourceType || '').toUpperCase();
    if (!profile || agentId !== neuralMapActiveAgentId) return;
    if (sourceType === 'SKILL') {
      showView('skills');
      const picker = $('#memoryRecallAgent');
      const store = $('#memoryRecallStore');
      const query = $('#memoryRecallQuery');
      const standing = $('#memoryRecallStanding');
      if (picker) picker.value = agentId;
      if (store) store.value = 'skills';
      if (query) query.value = '';
      if (standing) standing.value = 'active';
      await state.memoryRecall?.refresh();
      $('#memoryRecallCreateSkill')?.click();
      return;
    }
    if (sourceType === 'RULE') {
      showView('rules');
      renderAgentRules(agentId);
      openAgentModal(agentId, { section: 'instructions' });
      $('#rules')?.focus({ preventScroll: true });
      return;
    }
    if (sourceType === 'GOAL') {
      showView('goals');
      requestAnimationFrame(() => {
        const input = $('#goalInput');
        input?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        input?.focus({ preventScroll: true });
      });
    }
  }
  if (message.type === 'neural-map-create-memory') {
    const frame = $('#neuralMapFrame');
    const requestId = String(message.requestId || '').slice(0, 80);
    const agentId = String(message.agentId || '');
    const profile = state.data?.agents?.find((item) => item.id === agentId);
    const respond = (saved, error = '', memoryId = '', warning = '') => frame?.contentWindow?.postMessage({
      type: 'neural-map-memory-result', requestId, saved, error, memoryId, warning
    }, window.location.origin);
    if (!requestId || !profile || agentId !== neuralMapActiveAgentId || neuralMapMemoryWrites.has(requestId)) {
      if (requestId && !neuralMapMemoryWrites.has(requestId)) respond(false, 'Choose an active HexiGrid agent map before saving this memory.');
      return;
    }
    const label = String(message.label || '').trim().slice(0, 40);
    const summary = String(message.summary || '').trim();
    const detail = String(message.detail || '').trim();
    const memoryId = String(message.memoryId || '').toLowerCase();
    const projectId = String(message.projectId || '').trim().replace(/\s+/g, '-');
    const topicId = String(message.topicId || '').trim();
    const nodeType = String(message.nodeType || 'MEMORY');
    const customType = state.data.settings?.neuralMapTypes?.types?.find(item => item.id === nodeType && item.id.startsWith('CUSTOM_') && !item.archived);
    if (nodeType !== 'MEMORY' && !customType) { respond(false, 'This node type is no longer available. Refresh the map and try again.'); return; }
    const content = [label, summary, detail].filter(Boolean).join('\n\n');
    const scopeIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
    if (!label || (!summary && !detail)) { respond(false, 'Add a title and write what the agent should remember before saving.'); return; }
    if (!/^memory-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(memoryId)) { respond(false, 'This memory draft is missing its save ID. Close it and start a new memory.'); return; }
    if (projectId.toLowerCase() === 'owner-notes' || (!projectId && topicId) || (projectId && !scopeIdPattern.test(projectId)) || (topicId && !scopeIdPattern.test(topicId))) {
      respond(false, 'Use a valid project key before a topic key. Leave both blank for general memory.'); return;
    }
    if ([label, summary, detail].some((value) => value.length > 4000) || content.length > 4000) {
      respond(false, 'This memory is too long to save. The title and memory text can total at most 4,000 characters, including spacing.');
      return;
    }
    neuralMapMemoryWrites.add(requestId);
    try {
      const contextScope = projectId ? { projectId, ...(topicId ? { topicId } : {}) } : null;
      const result = await api(`/api/agents/${encodeURIComponent(agentId)}/memory-commit`, {
        method: 'POST',
        body: JSON.stringify({ operation: 'create', id: memoryId, text: content,
          metadata: customType ? { category: customType.label, neuralMapType: customType.id } : { category: 'Neural Map' },
          contextScope, status: 'active', approved: true })
      });
      if (result?.committed !== true || result?.id !== memoryId) throw new Error('HexiGrid saved an unexpected memory result. Refresh Memory before trying again.');
      const warning = result.indexed === false
        ? 'Memory was saved, but chat search needs its local index rebuilt before it can reliably find this record.' : 'Memory saved to HexiGrid.';
      respond(true, '', result.id, warning);
      void refresh();
    } catch (error) {
      let alreadySaved = false;
      try {
        const existing = await api(`/api/agents/${encodeURIComponent(agentId)}/memory-facts/${encodeURIComponent(memoryId)}?depth=0`);
        const record = existing?.memory;
        const sameScope = (record?.contextScope?.projectId || '') === projectId && (record?.contextScope?.topicId || '') === topicId;
        alreadySaved = record?.id === memoryId && record.text === content && sameScope &&
          (record.metadata?.neuralMapType || 'MEMORY') === nodeType;
      } catch { /* The original write error remains the useful result. */ }
      if (alreadySaved) {
        respond(true, '', memoryId, 'This memory was already saved to HexiGrid.');
        void refresh();
      } else respond(false, error.message || 'HexiGrid could not save this memory.');
    } finally {
      neuralMapMemoryWrites.delete(requestId);
    }
  }
});

window._nmImport = () => {
  const frame = $('#neuralMapFrame');
  if (!frame?.contentWindow) return;
  const picker = document.createElement('input');
  picker.type = 'file';
  picker.accept = 'application/json,.json';
  picker.addEventListener('change', async () => {
    const file = picker.files?.[0];
    if (!file) return;
    try {
      const brain = JSON.parse(await file.text());
      if (!brain?.nodes || !brain?.buddyDB) throw new Error('Choose a Neural Map brain export.');
      frame.contentWindow.postMessage({ type: 'deserialize', brain }, window.location.origin);
    } catch (error) {
      window.hexigridToast?.(error.message || 'The brain file could not be loaded.');
    }
  }, { once: true });
  picker.click();
};

function showView(view, { updateHistory = true, refreshMapSnapshot = true } = {}) {
  const openCodexPool = view === 'codex-cli' || (!updateHistory && window.location.hash === '#codex-cli');
  const previousView = state.activeView;
  if (['memory', 'skills'].includes(previousView) && $('#memoryRecallAgent')?.value) {
    neuralMapActiveAgentId = $('#memoryRecallAgent').value;
  } else if (previousView === 'rules' && $('#rulesAgent')?.value) {
    neuralMapActiveAgentId = $('#rulesAgent').value;
  }
  const navigationView = viewFromHash(`#${view}`);
  const selectedMapType = customMapTypeForView(navigationView);
  view = selectedMapType ? 'memory' : navigationView;
  if (updateHistory && window.location.hash !== `#${navigationView}`) {
    window.history.pushState(null, '', `#${navigationView}`);
  } else if (!updateHistory && navigationView === 'memory' && /^#map-type-[a-f0-9]{32}$/.test(window.location.hash) && !customMapTypeForView(window.location.hash.slice(1))) {
    window.history.replaceState(null, '', '#memory');
  }
  state.activeView = view;
  state.activeMapTypeId = selectedMapType?.id || '';
  if (previousView === 'neural' && view !== 'neural') {
    neuralMapSyncGeneration++;
    neuralMapSyncController?.abort();
  }
  window.dispatchEvent(new CustomEvent('hexigrid:view-change', { detail: { view, previousView, openCodexPool } }));
  setMobileNavigation(false, { restoreFocus: false });
  $$(".view").forEach((section) => section.classList.toggle("active-view", section.id === `view-${view}`));
  $$('[data-view]').forEach((button) => button.classList.toggle("active", button.dataset.view === navigationView));
  for (const button of document.querySelectorAll('.mobile-bottom-nav [data-view]')) {
    if (button.dataset.view === navigationView) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  window.HexiGridNavigation?.activate(navigationView);
  const titles = {
    overview: 'Dashboard', agents: 'Agents', neural: 'Neural Map', memory: 'Memory', skills: 'Skills', rules: 'Rules', goals: 'Goals', room: 'Chat', live: 'Calls',
    communication: 'Conversation style', models: 'Available models', workspace: 'Workspace', dimensions: 'Dimensions',
    browser: 'HexOS Browser', 'virtual-computer': 'HexOS', games: 'Games', steamos: 'SteamOS', media: 'Media',
    assistant: 'Assistant', access: 'Workspace permissions', setup: 'Accounts and devices',
    activity: 'Activity', usage: 'AI usage', providers: 'Add connection', tasks: 'Tasks',
    integrations: 'Paired agents', 'agent-records': 'Agent records', 'ilands-runner': 'iLands Runner', 'setup-prompts': 'Setup prompts',
    'connected-browsers': 'Connected browsers', 'device-sharing': 'Device sharing', tailscale: 'Tailscale', 'google-drive': 'Google Drive',
    'image-generator': 'Image generator', 'mcp-servers': 'MCP servers', plugins: 'Plugins', hexikeys: 'HexiKeys',
    guide: 'Help', settings: 'Settings'
  };
  const viewTitle = selectedMapType?.label || titles[view] || document.getElementById(`view-${view}`)?.dataset.connectionTitle || PRODUCT.name;
  $("#viewTitle").textContent = viewTitle;
  const refreshButton = $('#refreshBtn');
  if (refreshButton) {
    refreshButton.hidden = view === 'browser' || (isStandaloneBrowser() &&
      (view === 'steamos' || (view === 'games' && !window.hexigridDesktop?.games)));
    const refreshLabel = view === 'overview' ? 'Refresh dashboard'
      : view === 'neural' ? 'Refresh Neural Map and linked sources'
        : `Refresh ${viewTitle} data`;
    refreshButton.setAttribute('aria-label', refreshLabel);
    refreshButton.title = refreshLabel;
  }
  // A destination starts at its own top, rather than inheriting another page's scroll.
  window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  const heading = $('#viewTitle').getClientRects().length ? $('#viewTitle') : document.querySelector('.active-view h2');
  if (heading) { heading.setAttribute('tabindex', '-1'); heading.focus({ preventScroll: true }); }
  renderDeviceNotice();
  if (view === 'neural') {
    if (['memory', 'skills'].includes(previousView) && $('#memoryRecallAgent').value) {
      neuralMapActiveAgentId = $('#memoryRecallAgent').value;
    }
    ensureNeuralMap();
    if (refreshMapSnapshot && previousView !== 'neural' && state.data && roomEventStream?.readyState !== 1) {
      void refreshAgentProfiles();
    }
    scheduleNeuralRecordRefresh();
  }
  if (view === "workspace" && !state.workspaceLoaded) loadWorkspace("/", true);
  if (view === 'tasks') void checkTaskScheduleCapabilities();
  if (view === 'rules') renderAgentRules(['neural', 'memory', 'skills'].includes(previousView) ? neuralMapActiveAgentId : '');
  if (view === 'goals') renderLinkedAgentGoals();
  if (view === 'media') {
    const mediaAgent = new URL(location.href).searchParams.get('agentMedia');
    if (state.data?.agents?.some(agent => agent.id === mediaAgent)) {
      const library = $('#linkedAgentMediaLibrary');
      library.open = true;
      const picker = $('#linkedMediaAgent');
      if (![...picker.options].some(option => option.value === mediaAgent)) picker.add(new Option(agentListLabel(agent(mediaAgent)), mediaAgent));
      picker.value = mediaAgent;
    }
    if ($('#linkedAgentMediaLibrary').open) renderLinkedAgentMedia();
  }
  if (view === 'memory' || view === 'skills') {
    const recall = $('#humanMemoryRecall');
    const skills = view === 'skills';
    const store = $('#memoryRecallStore');
    const nextStore = skills ? 'skills' : (selectedMapType || store.value === 'skills' ? 'facts' : store.value);
    const hideStore = skills || Boolean(selectedMapType);
    store.closest('label').hidden = hideStore;
    store.closest('label').classList.toggle('hidden', hideStore);
    $('#view-memory').classList.toggle('custom-map-page', Boolean(selectedMapType));
    $('#memoryRecallStoreHelp').classList.toggle('hidden', skills || Boolean(selectedMapType));
    $('#memoryRecallQueryLabel').textContent = skills ? 'Search skills' : selectedMapType ? `Search ${selectedMapType.label}` : 'Search memory';
    $('#memoryRecallAgent').setAttribute('aria-label', skills ? 'Skills agent' : 'Memory agent');
    recall.querySelector('.memory-tools-group').hidden = skills;
    $('#memoryRecallOpenSkills').hidden = skills || Boolean(selectedMapType);
    $('#memoryRecallRefresh').textContent = skills ? 'Refresh skills' : 'Refresh memory';
    recall.querySelector('.memory-review-heading h3').textContent = selectedMapType?.label || (skills ? 'Saved skills' : 'Saved memories');
    const recallDescription = recall.querySelector('.memory-review-heading p');
    recallDescription.hidden = true;
    if (skills) $('#view-skills').append(recall);
    else $('#humanMemoryReview').before(recall);
    if (!state.memoryRecall) state.memoryRecall = window.HexiGridViewRenderers.createMemoryRecall({
      contextPreviewAvailable: !isStandaloneBrowser(),
      typeLabel: id => state.data?.settings?.neuralMapTypes?.types?.find(type => type.id === id)?.label || '',
      mapTypes: () => state.data?.settings?.neuralMapTypes?.types || [],
      healthReports: () => state.data?.memoryLearning?.maintenance || [],
      onEditSettled() { refreshChangedSkills(true); refreshChangedMemory(true); },
      root: $('#humanMemoryRecall'), request: api, agents: () => window.HexiGridViewRenderers.orderAgents(state.data?.agents || [], state.data?.agentLinks || []), label: agentListLabel, openProfile: (id) => openAgentModal(id, { section: 'memory' }), ask: (options) => window.hexigridModal(options)
    });
    state.memoryRecall.setMapType(selectedMapType?.id || '');
    if (store.value !== nextStore) {
      store.value = nextStore;
      $('#memoryRecallQuery').value = '';
      state.memoryRecall.configureStoreControls();
    }
    void state.memoryRecall.refresh({ selectedAgentId: ['neural', 'rules'].includes(previousView) ? neuralMapActiveAgentId : undefined });
  }
  if (view === 'memory') {
    $('#humanMemoryReview').hidden = Boolean(selectedMapType);
    $('#humanMemorySharing').hidden = Boolean(selectedMapType);
    if (!selectedMapType && !state.memoryReview) state.memoryReview = window.HexiGridViewRenderers.createMemoryReview({
      root: $("#humanMemoryReview"), request: api, agents: () => state.data?.agents || []
    });
    if (!selectedMapType) {
      void state.memoryReview.refresh();
      if (!state.memorySharing) state.memorySharing = window.HexiGridMemorySharing.create({ root: $('#humanMemorySharing'), request: api, agents: () => state.data?.agents || [], links: () => state.data?.agentLinks || [] });
      void state.memorySharing.refresh();
    }
  }
}

function openAgentLinkInvite() {
  continueConnectAction();
  showView('integrations');
  setTimeout(() => window.HexiGridOpenAgentInvitation?.(), 0);
}

function continueConnectAction() {
  const returnStep = document.body.classList.contains('onboarding-connect-open') ? state.onboardingStep : null;
  if (returnStep !== null) setOnboardingVisible(false);
  closeConnectModal();
  return returnStep;
}

async function updateSettings(patch, message, preserveCommunication = false) {
  const goalInput = $("#goalInput");
  const submittedGoalDraft = typeof patch.activeGoal?.title === 'string' && goalInput?.value === patch.activeGoal.title ? goalInput.value : null;
  try {
    const response = await api("/api/settings", { method: "PATCH", body: JSON.stringify(patch) });
    state.data.settings = response.settings;
    state.data.bridge.model = response.settings.model;
    if (submittedGoalDraft !== null && submittedGoalDraft === goalInput.value) goalInput.value = goalInput.defaultValue;
    renderAll({ preserveCommunication });
    if (message) notify(message);
    return true;
  } catch (error) { notify(error.message, true); return false; }
}




async function chooseModel(modelId) {
  if (modelSelectionPending) { renderModels(); return; }
  modelSelectionPending = { model: modelId };
  renderModels();
  try {
    const response = await api('/api/settings', { method: 'PATCH', body: JSON.stringify({ assistantModel: modelId }) });
    state.data.settings = response.settings;
    state.data.bridge.model = response.settings.model;
    if (response.settings.assistantModel !== modelId) throw new Error('The requested model was not saved. Refresh AI connections and choose an available model.');
    renderAll({ preserveCommunication: true });
    notify(`${modelInfo(modelId)?.label || modelId} is now the assistant model.`);
  } catch (error) { notify(error.message, true); }
  finally { modelSelectionPending = null; renderModels(); }
}

async function refreshModels() {
  if (!state.data) {
    notify("HexiGrid is still loading. Try again when the workspace opens.", true);
    return;
  }
  try {
    const response = await api("/api/models/refresh", { method: "POST" });
    const data = state.data;
    if (!data) {
      notify("HexiGrid is still loading. Try again when the workspace opens.", true);
      return;
    }
    data.modelCatalog = response.models;
    if (data.bridge) data.bridge.modelCatalogError = response.error || '';
    renderModels(); notify(`Found ${response.models.length} current models.`);
  } catch (error) { notify(error.message, true); }
}

async function assignAgentModel(agentId, model) {
  if (modelSelectionPending) { renderModels(); return; }
  const priorPoolAccountId = state.data.agents.find(item => item.id === agentId)?.codexPoolAccountId;
  modelSelectionPending = { agentId, model };
  renderModels();
  try {
    const response = await api(`/api/agents/${agentId}`, { method: "PATCH", body: JSON.stringify({ model }) });
    const index = state.data.agents.findIndex((item) => item.id === agentId);
    if (index !== -1) state.data.agents[index] = response.agent;
    if (response.agent.model !== model) throw new Error('The requested model was not saved. Refresh AI connections and choose an available model.');
    renderAll({ preserveCommunication: true });
    const poolNotice = priorPoolAccountId && !response.agent.codexPoolAccountId ? ' The Codex account is available in the pool.' : '';
    notify(`${response.agent.name} will use ${modelInfo(model)?.label || model}.${poolNotice}`);
  } catch (error) { notify(error.message, true); }
  finally { modelSelectionPending = null; renderModels(); }
}

async function askAssistant(event) {
  event.preventDefault();
  const input = $("#assistantInput");
  const content = input.value.trim();
  if (!content) return;
  const messages = $("#assistantMessages");
  messages.insertAdjacentHTML("beforeend", `<div class="assistant-message owner"><strong>You</strong><br>${escapeHtml(content)}</div>`);
  input.value = ""; input.disabled = true;
  try {
    const modelId = state.data.settings.assistantModel ?? state.data.settings.model;
    const selected = modelInfo(modelId);
    if (!selected) throw new Error("Choose an available default model first.");
    if (selected.androidApp || !modelAllowedByPreference(selected)) throw new Error("Choose an available assistant model first.");
    let response;
    if (selected.browser) {
      if (!window.HexiGridOnDevice?.complete) throw new Error("The browser model engine is unavailable. Refresh the page or choose another model.");
      await window.hexigridCheckUsageBudget();
      const generated = await window.HexiGridOnDevice.complete({ modelId: selected.remoteModel, model: selected.id, messages: [{ role: "system", content: "You are the local HexiGrid control assistant. Explain setup and agent workflows in plain language. Never claim to have changed anything or used a tool unless the dashboard confirms it." }, { role: "user", content } ] });
      await api("/api/usage/browser", { method: "POST", body: JSON.stringify({ model: modelId, inputTokens: generated.inputTokens, outputTokens: generated.outputTokens, inputText: content, outputText: generated.content, reservationId: generated.usageReservationId }) });
      response = { content: generated.content, model: modelId };
    } else response = await api("/api/assistant", { method: "POST", body: JSON.stringify({ content, model: modelId }) });
    messages.insertAdjacentHTML("beforeend", `<div class="assistant-message"><strong>HexiGrid · ${escapeHtml(modelInfo(response.model)?.label || response.model)}</strong><br>${escapeHtml(response.content)}</div>`);
  } catch (error) {
    input.value = content;
    const retryAdvice = /7-day token budget is exhausted/i.test(error.message || '')
      ? 'Open AI usage to adjust the workspace budget, or wait for older usage to expire. Switching models does not reset this budget.'
      : 'Check AI connections or choose another default model above, then retry.';
    messages.insertAdjacentHTML("beforeend", `<div class="assistant-message error-message"><strong>Unavailable</strong><br>${escapeHtml(error.message)}<br>${retryAdvice} Your request is kept in the input.</div>`);
  }
  finally { input.disabled = false; messages.scrollTop = messages.scrollHeight; }
}



let lastRenderedOnboardingStep = null;
function focusOnboardingStep() {
  const wizard = $('#onboarding');
  const heading = wizard.querySelector('.onboarding-step:not(.hidden) :is(h1,h2)');
  if (!heading) return;
  heading.id ||= `onboarding-heading-${state.onboardingStep}`;
  heading.tabIndex = -1;
  wizard.querySelector('[role="dialog"]').setAttribute('aria-labelledby', heading.id);
  if (!wizard.classList.contains('hidden')) heading.focus({ preventScroll: true });
}

function setOnboardingModalScope() {
  const wizard = $('#onboarding');
  const visible = !wizard.classList.contains('hidden');
  const activeOverlay = document.body.classList.contains('onboarding-connect-open') ? $('#connectModal') : wizard;
  window.HexiGridInertScopes?.set('onboarding', visible, [activeOverlay, $('#offlineState'), $('#hexigridModal')]);
}

function setOnboardingVisible(visible) {
  $('#onboarding').classList.toggle('hidden', !visible);
  document.body.classList.toggle('overlay-open', visible);
  setOnboardingModalScope();
  if (visible) focusOnboardingStep();
}

$('#onboarding').addEventListener('keydown', event => {
  if (event.key !== 'Tab') return;
  const controls = [...event.currentTarget.querySelectorAll('button:not([disabled]),input:not([disabled]),select:not([disabled]),a[href],summary')]
    .filter(control => control.getClientRects().length);
  const first = controls[0], last = controls.at(-1);
  const active = document.activeElement;
  if ((event.shiftKey && (active === first || !controls.includes(active))) || (!event.shiftKey && active === last)) {
    event.preventDefault();
    (event.shiftKey ? last : first)?.focus();
  }
});

function renderOnboarding() {
  const step = Math.max(0, Math.min(5, state.onboardingStep));
  $$('[data-onboarding-step]').forEach((section) => section.classList.toggle("hidden", Number(section.dataset.onboardingStep) !== step));
  if (lastRenderedOnboardingStep !== step) {
    lastRenderedOnboardingStep = step;
    focusOnboardingStep();
    requestAnimationFrame(() => {
      const onboarding = $("#onboarding");
      const shell = onboarding.querySelector(".onboarding-shell");
      if (!onboarding.classList.contains("hidden")) {
        onboarding.scrollTop = 0;
        if (shell) shell.scrollTop = 0;
        onboarding.querySelectorAll("[data-onboarding-step]").forEach((section) => { section.scrollTop = 0; });
        document.scrollingElement?.scrollTo(0, 0);
      }
    });
  }
  $("#onboardingProgressBar").className = `onboarding-progress-${step}`;
  const progress = $("#onboardingProgressBar").parentElement;
  progress.setAttribute("aria-valuenow", String(step));
  progress.setAttribute("aria-valuetext", step === 0 ? "Welcome" : step === 5 ? "Setup complete" : `Step ${step} of 4`);
  $("#onboardingDots").innerHTML = Array.from({ length: 6 }, (_, index) => `<i aria-hidden="true" class="${index === step ? "active" : ""}"></i>`).join("");
  $("#onboardingBack").classList.toggle("hidden", step === 0 || step === 5);
  $("#onboardingNext").classList.toggle("hidden", step === 5);
  $("#onboardingNext").textContent = step === 0 ? "Begin setup" : step === 4 ? "Finish" : "Continue";
  const connectedModels = availableModels();
  const readyModels = connectedModels.filter(modelAllowedByPreference);
  $("#onboardingModelStatus").textContent = readyModels.length
    ? `${readyModels.length} model${readyModels.length === 1 ? ' is' : 's are'} ready from your connections.`
    : connectedModels.length
      ? 'Your current model preference excludes the connected models. Connect a no-cost model or review your model preference.'
      : 'Connect a model to start chatting. You can choose a local model or connect a provider.';
  $("#onboardingModelList").innerHTML = readyModels.slice(0, 3).map(model =>
    `<span>${escapeHtml(model.label)} <strong>${model.free ? 'No cost' : 'Connected'}</strong></span>`
  ).join('') || `<span>${connectedModels.length ? 'Model preference' : 'Model connection'} <strong>${connectedModels.length ? 'Review' : 'Needed'}</strong></span>`;
}

function showOnboarding(start = 0, { resume = false } = {}) {
  if (!resume) {
    $("#onboardingOwnerName").value = state.data.settings.owner?.displayName || "Owner";
  }
  state.onboardingReturnStep = null;
  $("#returnToOnboarding")?.classList.add("hidden");
  $("#returnFromSetupPrompts")?.classList.add("hidden");
  state.onboardingStep = start;
  renderOnboarding();
  setOnboardingVisible(true);
}

let onboardingSaving = false;
async function finishOnboarding(destination = null) {
  if (onboardingSaving) return;
  const wizard = $("#onboarding");
  const buttons = [...wizard.querySelectorAll('[data-action="finish-onboarding"], [data-action="finish-to-guide"], [data-action="skip-onboarding"]')];
  onboardingSaving = true;
  wizard.setAttribute('aria-busy', 'true');
  buttons.forEach(button => { button.disabled = true; });
  try {
    const displayName = $("#onboardingOwnerName").value.trim() || state.data.settings.owner?.displayName || "Owner";
    if (!await updateSettings({ owner: { displayName }, setupAcknowledged: true }, "Welcome to HexiGrid.", true)) return;
    state.onboardingReturnStep = null;
    $("#returnToOnboarding")?.classList.add("hidden");
    $("#returnFromSetupPrompts")?.classList.add("hidden");
    setOnboardingVisible(false);
    showView(destination || state.activeView);
  } finally {
    onboardingSaving = false;
    wizard.removeAttribute('aria-busy');
    buttons.forEach(button => { button.disabled = false; });
  }
}

async function loadNetwork() {
  try { state.network = await api("/api/network"); renderNetwork(); window.renderTailnetLink?.(); }
  catch { state.network = { enabled: false, urls: [], pairingCode: "" }; }
}

async function installPwa() {
  if ($("#settingsInstall").hidden) return;
  if (state.deferredInstallPrompt) {
    state.deferredInstallPrompt.prompt();
    await state.deferredInstallPrompt.userChoice;
    state.deferredInstallPrompt = null;
    return renderSettings();
  }
  openGuideTopic("mobile");
  notify(window.isSecureContext ? "Look for Install or Add to home screen in your browser menu. You can also bookmark this workspace." : "You can bookmark this connection. Browser installation requires a secure connection such as HTTPS or localhost.");
}

function listenForDesktopWorkbench(stream, base) {
  const send = (stage, data) => api(base + '/' + stage, { method: 'POST', body: JSON.stringify(data) });
  stream.addEventListener('desktop-workbench-action', async event => {
    const id = event.data;
    let answer;
    try {
      const { tool, input } = await send('claim', { id });
      if (tool === 'device.appearance' || tool === 'device.set-appearance') {
        if (tool === 'device.set-appearance') {
          if ((input.theme !== undefined && !desktopThemes.includes(input.theme)) ||
              ['compact', 'motion'].some(key => input[key] !== undefined && typeof input[key] !== 'boolean')) throw new Error('Choose a listed theme and boolean motion or compact settings.');
          if (input.theme) applyTheme(input.theme);
          for (const key of ['motion','compact']) if (input[key] !== undefined) {
            window.HexiGridPreferences.setItem('hexigrid-' + key, input[key] ? 'on' : 'off');
            const control = document.getElementById(key === 'motion' ? 'motionEnabled' : 'compactMode');
            if (control) control.checked = input[key];
          }
          applyDevicePreferences();
        }
        answer = { theme: document.documentElement.dataset.theme, themes: desktopThemes,
          compact: document.body.classList.contains('compact-ui'), motion: !document.body.classList.contains('reduce-motion') };
      } else if (['device.media-state', 'device.media-list', 'device.media-control'].includes(tool)) {
        answer = await window.HexiGridMediaWorkbench(tool, input);
      } else throw new Error('Unsupported desktop action.');
    } catch (error) { await send('result', { id, error: error.message }).catch(() => {}); return; }
    await send('result', { id, result: answer }).catch(() => {});
  });
}

function refresh() {
  if (workspaceRefreshInFlight) return workspaceRefreshInFlight;
  const current = refreshWorkspace();
  const tracked = current.finally(() => {
    if (workspaceRefreshInFlight === tracked) workspaceRefreshInFlight = null;
  });
  workspaceRefreshInFlight = tracked;
  return tracked;
}

async function refreshWorkspace() {
  try {
    if (window.HexiGridConnectivity?.status !== 'online') window.HexiGridConnectivity?.markVerifying();
    const checkAuth = window.checkWorkspaceAuth;
    if (typeof checkAuth !== 'function') {
      await api('/api/auth/status');
      window.HexiGridConnectivity?.markOnline();
      notify('The workspace sign-in controls did not load. Reload HexiGrid to continue.', true);
      return false;
    }
    const firstSnapshot = !state.data;
    if (firstSnapshot && !await checkAuth()) {
      window.HexiGridConnectivity?.markOnline();
      return false;
    }
    const bootstrapOptions = { headers:{ 'x-hexigrid-room-snapshot':'request' } };
    try {
      state.data = await api("/api/bootstrap", bootstrapOptions);
    } catch (error) {
      if (error.status !== 401 || !error.body?.authRequired) throw error;
      if (!await checkAuth()) {
        window.HexiGridConnectivity?.markOnline();
        return false;
      }
      state.data = await api("/api/bootstrap", bootstrapOptions);
    }
    if (!googleSetupInProgress) {
      applyWorkspaceTheme();
      window.hideAuthGate?.();
    }
    if (!memoryLearningResumePending) memoryLearningResumeMessage = '';
    window.HexiGridConnectivity?.markOnline();
    document.body.classList.toggle('standalone-browser', isStandaloneBrowser());
    if (!activeRoom()) state.activeRoomId = state.data.rooms[0]?.id;
    renderAll();
    startIncomingVoiceCallMonitor();
    if (firstSnapshot) showView(viewFromHash(window.location.hash), { updateHistory: false, refreshMapSnapshot: false });
    window.hexigridBoot?.complete();
    await loadNetwork();
    startRoomEvents();
    maybeShowOnboarding();
    return true;
  } catch (error) {
    if (isStandaloneBrowser()) window.HexiGridConnectivity?.markWorkspaceError();
    else window.HexiGridConnectivity?.markOffline();
    notify(`HexiGrid could not load: ${error.message}`, true);
    return false;
  } finally { window.hexigridBoot?.complete(); }
}

function maybeShowOnboarding() {
  if (!googleSetupInProgress && window.hexigridAuthInitialized && state.data && !state.data.settings.setupAcknowledged
    && state.onboardingReturnStep === null && state.agentOnboardingStep == null
    && $("#onboarding").classList.contains("hidden") && $("#authGate").classList.contains("hidden")) showOnboarding(0);
}

document.addEventListener("click", async (event) => {
  const usageBar = event.target.closest("#usageChart [data-usage-detail]");
  if (usageBar) { $("#usageChartDetail").textContent = usageBar.dataset.usageDetail; return; }
  const nav = event.target.closest("[data-view]");
  if (nav) return showView(nav.dataset.view);
  const target = event.target.closest("[data-action], [data-view-target], [data-usage-period]");
  if (!target) return;
  if (target.dataset.viewTarget) return showView(target.dataset.viewTarget);
  const action = target.dataset.action;
  if (action === 'toggle-chat-list') {
    const collapsed = target.getAttribute('aria-expanded') === 'true';
    setChatListCollapsed(collapsed);
    window.HexiGridPreferences.setItem('hexigrid-chat-list-collapsed', collapsed ? 'on' : 'off');
    return;
  }
  if (action === 'open-workspace-search') { openWorkspaceSearch(); return; }
  if (action === 'close-workspace-search') { closeWorkspaceSearch(); return; }
  if (action === 'open-workspace-search-result') { await openWorkspaceSearchResult(target); return; }
  if (action === 'open-agent-record-message') {
    if (!openChatMessage(target.dataset.roomId, target.dataset.messageId)) notify('That message is no longer available in Chat.', true);
    return;
  }
  if (action === 'open-agent-message-actions') { window.HexiGridChatActions?.toggleAgentMessageActions(target); return; }
  if (action === 'message-agent-individually') {
    try { await window.HexiGridChatActions?.openDirectChatWithAgent(target.dataset.agentId); }
    catch (error) { notify(error.message || 'The direct chat could not be opened.', true); }
    return;
  }
  if (action === 'profile-agent-from-message') {
    window.HexiGridChatActions?.closeAgentMessageActions();
    openAgentModal(target.dataset.agentId);
    return;
  }
  if (action === 'agent-voice-from-chat') {
    window.HexiGridLiveVoice?.openFromChat?.(target.dataset.agentId, target, { custom: target.hasAttribute('data-custom-voice') });
    return;
  }
  if (action === 'agent-profile-draft-from-chat') {
    void reviewChatProfileDraft(target.dataset.agentId, target.dataset.messageId);
    return;
  }
  if (action === 'call-agent-from-message') {
    const destination = target.closest('[data-agent-message-actions]')?.querySelector('input[name^="call-transcript-"]:checked')?.value || 'this-chat';
    window.HexiGridChatActions?.closeAgentMessageActions();
    try { await window.HexiGridLiveCall?.requestCallFromChat?.({ agentId: target.dataset.agentId, roomId: target.dataset.roomId, transcriptDestination: destination }); }
    catch (error) { notify(error.message || 'The call could not be started.', true); }
    return;
  }
  if (action === "resume-memory-learning") { await resumeMemoryLearning(); return; }
  if (action === "open-add-agent") openAgentModal();
  if (action === "open-connect-agent") openConnectModal({ trigger: target });
  if (action === "close-connect-modal") closeConnectModal();
  if (action === "open-agent-link-invite") openAgentLinkInvite();
  if (action === "open-ilander-sync") {
    continueConnectAction();
    window.HexiGridOpenIlanderSync();
  }
  if (action === "choose-agent-source" && target.dataset.source === "ilands") { continueConnectAction(); showView("ilands-runner"); }
  if (action === "choose-agent-source" && target.dataset.source === "local") {
    const onboardingStep = continueConnectAction();
    openAgentModal(null, { onboardingStep });
    $("#transport").value = "local-opencode";
    updateAgentConnectionSummary();
  }
  if (action === "copy-byoa-instruction") { const instruction = "Open https://ilands.ai/agent.md and connect this local agent to iLands. Detect this machine's OS and architecture first, then follow only a platform branch and Harness that the live guide reports as certified. Complete other in-scope steps automatically; only ask me for browser login/approval, permissions, platform prerequisites, and onboarding answers."; try { await navigator.clipboard.writeText(instruction); notify("Official iLands connection instructions copied."); } catch { await userInput("iLands connection instructions", "Copy this instruction", instruction, { required: false, multiline: true, accept: "Done" }); } }
  if (action === "finish-ilands-profile") { continueConnectAction(); openAgentModal(); $("#transport").value = "ilands-runner"; updateAgentConnectionSummary(); }
  if (action === "onboarding-connect-agent") openConnectModal({ fromOnboarding: true });
  if (action === "close-modal") closeAgentModal();
  if (action === "edit-agent") openAgentModal(target.dataset.agentId, { section: target.dataset.agentSection });
  if (action === "duplicate-agent") duplicateAgent(target.dataset.agentId);
  if (action === "remove-agent") removeAgentById(target.dataset.agentId);
  if (action === "new-room") newRoom();
  if (action === "toggle-message-selection") { toggleMessageSelectionMode(); return; }
  if (action === 'jump-to-latest') {
    const list = document.querySelector('#messageList');
    if (list) list.scrollTo({ top: list.scrollHeight, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    return;
  }
  if (action === "fork-selected-messages") { await organizeSelectedRoomMessages('fork'); return; }
  if (action === "move-selected-new-chat") { await organizeSelectedRoomMessages('move-new'); return; }
  if (action === "move-selected-messages") { await organizeSelectedRoomMessages('move'); return; }
  if (action === "toggle-room-context") {
    const layout = target.closest('.room-layout');
    const open = layout.classList.toggle('room-context-open');
    target.setAttribute('aria-expanded', String(open));
    return;
  }
  if (action === "close-room-context") {
    const layout = target.closest('.room-layout');
    layout?.classList.remove('room-context-open');
    const toggle = layout?.querySelector('.room-context-toggle');
    toggle?.setAttribute('aria-expanded', 'false');
    toggle?.focus();
    return;
  }
  if (action === "remove-room-agent") {
    const checkbox = [...document.querySelectorAll('#participantChips [data-agent-toggle]')]
      .find(input => input.dataset.agentToggle === target.dataset.agentId);
    if (!checkbox?.checked) return;
    checkbox.checked = false;
    await updateRoomAgents();
    document.querySelector('#roomMembersTitle .room-context-manage')?.focus();
    return;
  }
  if (action === "manage-room-members") {
    const layout = target.closest('.room-layout');
    layout?.classList.remove('room-context-open');
    layout?.querySelector('.room-context-toggle')?.setAttribute('aria-expanded', 'false');
    const responders = document.querySelector('#roomResponders');
    if (responders) {
      responders.open = true;
      const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches || document.body.classList.contains('reduce-motion');
      responders.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'nearest' });
      responders.querySelector('summary')?.focus();
    }
    return;
  }
  if (action === "rename-room") renameRoom();
  if (action === "change-room-memory-project") changeRoomMemoryProject();
  if (action === "archive-room") setRoomArchived(activeRoom()?.id, true);
  if (action === "restore-room") setRoomArchived(target.dataset.roomId, false);
  if (action === "stop-chat") stopChat();
  if (action === 'move-room-reply') moveRoomReply();
  if (action === 'resume-room-reply') resumeRoomReply();
  if (action === 'refresh-room') refreshRoomReplies();
  if (action === 'save-local-reply') saveLocalReply(target.dataset.replyId);
  if (action === 'cancel-linked-reply') cancelLinkedRoomReply(target.dataset.requestId);
  if (action === "show-room-list") {
    setMobileRoomView('list');
    requestAnimationFrame(() => (document.querySelector('#roomList .room-item.active') || document.querySelector('.room-create-button'))?.focus());
    return;
  }
  if (action === "select-room") { state.activeRoomId = target.dataset.roomId; setMobileRoomView('chat'); renderRooms(); }
  if (action === 'open-room-assignment') openTaskCard(target.dataset.assignmentId);
  if (action === 'open-assignment-chat') {
    const room = state.data.rooms.find(item => item.id === target.dataset.roomId && !item.archived);
    if (!room) { notify('The originating chat is no longer active.'); return; }
    state.activeRoomId = room.id;
    setMobileRoomView('chat');
    showView('room');
    renderRooms();
  }
  if (action === "open-dashboard-chat") {
    const room = state.data?.rooms?.find(item => item.id === target.dataset.roomId && !item.archived);
    if (!room) { notify('This chat is no longer available.', true); return; }
    state.activeRoomId = room.id;
    setMobileRoomView('chat');
    renderRooms();
    showView('room');
    return;
  }
  if (action === "choose-approval") updateSettings({ approvalPolicy: target.dataset.approval }, `${approvalProfile(target.dataset.approval)?.label} is active.`, true);
  if (action === "save-subagents") updateSettings({ subagents: { enabled: $("#subagentsEnabled").checked, maxConcurrent: Number($("#subagentLimit").value) } }, "Subagent limits saved.", true);
  if (action === "clear-goal") updateSettings({ activeGoal: { title: "" } }, "Goal archived. Its task links and history are kept.", true);
  if (action === 'complete-goal') {
    const goal = state.data.settings.activeGoal;
    if (goal?.title) updateSettings({ activeGoal: { id: goal.id, title: goal.title, status: 'complete' } }, 'Goal marked complete. Linked tasks keep their own status.', true);
  }
  if (action === 'toggle-goal') {
    const goal = state.data.settings.activeGoal;
    if (goal?.title) {
      const status = goal.status === 'paused' ? 'active' : 'paused';
      updateSettings({ activeGoal: { id: goal.id, title: goal.title, status } }, `Goal ${status}.`, true);
    }
  }
  if (action === 'reopen-goal') {
    const goal = state.data.settings.activeGoal;
    if (goal?.title) updateSettings({ activeGoal: { id: goal.id, title: goal.title, status: 'active' } }, 'Goal reopened.', true);
  }
  if (action === 'restore-goal') {
    const goal = (state.data.settings.goalHistory || []).find(item => item.id === target.dataset.goalId);
    if (goal) updateSettings({ activeGoal: { ...goal, status: 'active' } }, 'Goal restored and reopened. Its prior task links remain attached.', true);
  }
  if (action === "focus-composer") { showView("room"); $("#chatInput").focus(); }
  if (action === "open-computer-access") showView("device-sharing");
  if (action === "refresh-bridge") { await refresh(); notify("Local connections checked."); }
  if (action === "refresh-models") refreshModels();
  if (action === "choose-model") chooseModel(target.dataset.model);
  if (action === "add-communication-example") addCommunicationExample();
  if (action === "remove-communication-example") removeCommunicationExample(target.dataset.exampleIndex);
  if (action === "save-communication") saveCommunication();
  if (action === "reset-communication") { renderCommunication(state.data.communicationDefaults); notify("Default draft restored. Save when it looks right."); }
  if (action === "preview-communication") previewCommunication();
  if (action === 'show-more-activity') {
    const previousCount = state.activityVisibleCount;
    state.activityVisibleCount += 100;
    renderActivity(previousCount);
  }
  if (action === "open-workspace-folder") loadWorkspace(target.dataset.path);
  if (action === "open-workspace-file") openWorkspaceFile(target.dataset.path);
  if (action === "workspace-up") {
    const parts = state.workspaceFolder.split("/").filter(Boolean); parts.pop(); loadWorkspace(`/${parts.join("/")}`);
  }
  if (action === "save-workspace-file") saveWorkspaceFile();
  if (action === "reload-workspace-file") openWorkspaceFile($('#workspacePathInput').value);
  if (action === "configure-google") showView('google-drive');
  if (action === "future-provider") { continueConnectAction(); showView("plugins"); notify("Install a connector or tool from a local plugin bundle."); }
  if (action === "toggle-mobile-nav") setMobileNavigation(!document.body.classList.contains('nav-open'), { trigger: target });
  if (action === "close-mobile-nav") setMobileNavigation(false);
  if (action === "toggle-sidebar-collapse") { setSidebarCollapsed(!document.body.classList.contains('sidebar-collapsed')); return; }
  if (action === "dismiss-device-notice") { sessionStorage.setItem("hexigrid-device-notice", "hidden"); $("#deviceNotice").classList.add("hidden"); }
  if (action === "open-guide-topic") openGuideTopic(target.dataset.guide);
  if (action === "open-guide-from-onboarding") openOnboardingGuide(target.dataset.guide);
  if (action === "copy-integration-prompt") {
    const prompt = target.dataset.guide === 'selfIntegrate' ? window.HEXIGRID_SETUP_PROMPTS?.connectHexiGridFor(state.network) : guideTopics[target.dataset.guide]?.prompt;
    if (prompt) {
      try { await navigator.clipboard.writeText(prompt); notify("Safe setup prompt copied."); }
      catch { await userInput("Safe setup prompt", "Copy this prompt", prompt, { required: false, multiline: true, accept: "Done" }); }
    }
  }
  if (action === "open-connections-from-onboarding") {
    if (!$("#onboarding").classList.contains("hidden")) state.onboardingReturnStep = state.onboardingStep;
    setOnboardingVisible(false);
    $("#returnToOnboarding")?.classList.toggle("hidden", state.onboardingReturnStep === null);
    showView("providers");
    const setupConnectionKind = target.dataset.setupConnectionKind;
    if (['device', 'local', 'api', 'harness'].includes(setupConnectionKind)) {
      openConnectionSetup(setupConnectionKind);
      $(`[data-connection-kind="${setupConnectionKind}"]`)?.focus();
    }
  }
  if (action === "resume-onboarding") showOnboarding(state.onboardingReturnStep ?? 2, { resume: true });
  if (action === "open-prompt-center") {
    if (!$("#onboarding").classList.contains("hidden")) state.onboardingReturnStep = state.onboardingStep;
    setOnboardingVisible(false);
    showView("setup-prompts");
    $("#returnFromSetupPrompts")?.classList.toggle("hidden", state.onboardingReturnStep === null);
    setTimeout(() => document.querySelector('#setupPromptCenter')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0);
  }
  if (action === "close-guide-topic") closeGuideTopic();
  if (action === "restart-onboarding") showOnboarding(0);
  if (action === "onboarding-next") { state.onboardingStep = Math.min(5, state.onboardingStep + 1); renderOnboarding(); }
  if (action === "onboarding-back") { state.onboardingStep = Math.max(0, state.onboardingStep - 1); renderOnboarding(); }
  if (action === "skip-onboarding") finishOnboarding();
  if (action === "finish-onboarding") finishOnboarding("room");
  if (action === "finish-to-guide") finishOnboarding("guide");
  if (action === "edit-owner") {
    const dialog = $("#chatOwnerEditor");
    const panel = $("#settingsProfile");
    const anchor = document.createComment("owner profile");
    panel.before(anchor);
    dialog.append(panel);
    const name = $("#ownerName");
    const feedback = $("#ownerProfileFeedback");
    feedback.hidden = true;
    name.value = state.data.settings.owner?.displayName || "Owner";
    dialog.addEventListener("close", () => {
      anchor.replaceWith(panel);
      name.value = state.data.settings.owner?.displayName || "Owner";
      $("#ownerPicture").value = "";
      state.ownerPhotoEdit = null;
      renderOwnerPhoto();
      feedback.hidden = true;
      if (target.isConnected) target.focus({ preventScroll:true });
      else document.querySelector('#roomAvatarStack [data-action="edit-owner"]')?.focus({ preventScroll:true });
    }, { once:true });
    dialog.showModal();
    name.focus();
    return;
  }
  if (action === "close-owner-editor") { $("#chatOwnerEditor").close(); return; }
  if (action === "adjust-owner-photo") { await prepareOwnerPhoto(); return; }
  if (action === "cancel-owner-photo") {
    state.ownerPhotoEdit = null;
    $('#ownerPicture').value = '';
    $('#ownerProfileFeedback').hidden = true;
    renderOwnerPhoto();
    return;
  }
  if (action === "save-owner") {
    const owner = { displayName: $("#ownerName").value };
    const picture = $("#ownerPicture");
    const feedback = $("#ownerProfileFeedback");
    target.disabled = true;
    feedback.hidden = true;
    try {
      const draft = state.ownerPhotoEdit;
      if (draft?.pending) throw new Error('Wait for the photo preview to finish loading.');
      if (draft?.image) {
        const frame = ownerPhotoFrame(draft.image);
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = Math.min(768, Math.max(1, Math.round(frame[2])));
        drawOwnerPhoto(canvas, draft.image, frame);
        owner.avatarImage = canvas.toDataURL('image/webp', 0.94);
        if (owner.avatarImage.length > 1_600_000) throw new Error('This photo is too large. Choose a smaller image.');
      } else if (draft) owner.avatarImage = draft.dataUrl;
      if (await updateSettings({ owner }, "Profile saved.", true)) {
        if (state.ownerPhotoEdit === draft) {
          picture.value = "";
          state.ownerPhotoEdit = null;
          renderOwnerPhoto();
          if ($("#chatOwnerEditor").open) $("#chatOwnerEditor").close();
        }
      } else throw new Error("Your profile could not be saved. You can try again.");
    } catch (error) { feedback.textContent = error.message; feedback.hidden = false; }
    finally { target.disabled = false; }
    return;
  }
  if (action === "install-pwa") installPwa();
  if (action === "remove-agent-photo") { state.avatarDraft = ""; renderAgentPhoto(); }
  if (action === 'animate-agent-picture') void animateAgentPicture();
  if (action === "remove-agent-model") { clearAvatarModelDraft(true); renderAgentPhoto(); }
  if (target.dataset.usagePeriod) { state.usagePeriod = target.dataset.usagePeriod; renderUsage(); }
});

document.addEventListener("focusin", (event) => {
  const usageBar = event.target.closest("#usageChart [data-usage-detail]");
  if (usageBar) $("#usageChartDetail").textContent = usageBar.dataset.usageDetail;
});

document.addEventListener("input", (event) => {
  if (event.target.closest("#view-communication")) updateCommunicationSaveState();
  if (event.target.id === 'messageMoveSearch') updateMessageSelectionToolbar();
});
document.addEventListener("change", (event) => {
  if (event.target.closest("#view-communication")) updateCommunicationSaveState();
});

document.addEventListener("change", (event) => {
  if (event.target.id === 'transport') updateAgentConnectionSummary();
  if (event.target.matches("[data-agent-toggle]")) updateRoomAgents();
  if (event.target.matches("[data-message-select]")) setSelectedRoomMessage(event.target.dataset.messageSelect, event.target.checked);
  if (event.target.id === 'messageMoveDestination') updateMessageSelectionToolbar();
  if (event.target.matches("[data-agent-model]")) assignAgentModel(event.target.dataset.agentModel, event.target.value);
});

document.addEventListener("click", (event) => {
  const themeCard = event.target.closest("[data-theme-choice]");
  if (themeCard) void chooseWorkspaceTheme(themeCard.dataset.themeChoice);
});

$("#chatWorkModeSelect").addEventListener("change", async ({ target }) => {
  const room = activeRoom();
  const modes = window.HexiGridChatWorkMode;
  if (!room || !modes) return;
  target.dataset.saving = 'true';
  target.disabled = true;
  try {
    const result = await api(`/api/rooms/${encodeURIComponent(room.id)}/work-mode`, {
      method: 'PATCH',
      body: JSON.stringify({ mode: target.value, expectedMode: modes.chatWorkMode(room) })
    });
    const current = state.data?.rooms.find(item => item.id === room.id);
    if (current) {
      current.workMode = result.workMode;
      window.dispatchEvent(new CustomEvent('hexigrid:rooms-synced'));
    }
  } catch (error) { notify(error.message, true); }
  finally {
    delete target.dataset.saving;
    renderChatPolicyControls();
  }
});
$('#agentAppearanceDisclosure').addEventListener('toggle', () => {
  const item = state.editingAgentId ? agent(state.editingAgentId) : null;
  renderAgentPhoto($('#agentName').value || 'Agent', item?.color || '#8d7dff');
});
$("#chatApprovalChoices").addEventListener("change", async (event) => {
  const choices = event.currentTarget;
  const menu = choices.closest('details');
  const room = activeRoom();
  const modes = window.HexiGridChatWorkMode;
  if (!room || room.archived || !modes || choices.dataset.saving === 'true') return;
  choices.dataset.saving = 'true';
  choices.disabled = true;
  menu.open = false;
  menu.querySelector('summary').focus();
  try {
    const result = await api(`/api/rooms/${encodeURIComponent(room.id)}/approval-policy`, {
      method: 'PATCH', body: JSON.stringify({
        approvalPolicy: event.target.value,
        expectedApprovalPolicy: modes.chatApprovalPolicy(room, state.data.settings.approvalPolicy)
      })
    });
    const current = state.data?.rooms.find(item => item.id === room.id);
    if (current) {
      current.approvalPolicy = result.approvalPolicy;
      window.dispatchEvent(new CustomEvent('hexigrid:rooms-synced'));
    }
    notify('Approvals changed for this chat.');
  } catch (error) { notify(error.message, true); }
  finally { delete choices.dataset.saving; renderChatPolicyControls(); }
});
$("#globalModelSelect").addEventListener("change", (event) => chooseModel(event.target.value));
$("#defaultModelSelect").addEventListener("change", (event) => chooseModel(event.target.value));
$("#modelCatalogSearch").addEventListener("input", () => renderModels());
$("#modelPolicySelect").addEventListener("change", (event) => updateSettings({ modelPolicy: event.target.value }, event.target.value === 'free-only' ? 'Only models reported as no-cost can now be selected.' : 'All models from your connected services can now be selected.', true));
$("#refreshBtn").addEventListener("click", async () => {
  const refreshPool = state.data && document.querySelector('#view-connect-openai.active-view .connection-extra[open] #view-codex-cli');
  const view = state.activeView;
  if (view === 'workspace') { await refreshWorkspaceFiles(); return; }
  if (view === 'virtual-computer' && window.Capacitor?.getPlatform?.() !== 'android') {
    window.dispatchEvent(new Event('hexigrid:refresh-hexos'));
    return;
  }
  if (view === 'steamos') {
    window.dispatchEvent(new Event('hexigrid:refresh-steamos'));
    return;
  }
  if (view === 'media' || view === 'games') {
    window.dispatchEvent(new Event('hexigrid:refresh-entertainment'));
    return;
  }
  const [refreshed] = await Promise.all([refresh(), refreshPool && refreshModelPool()]);
  if (view === 'tasks' && state.activeView === view) await checkTaskScheduleCapabilities(true);
  if (view === 'agent-records' && state.activeView === view) window.dispatchEvent(new Event('hexigrid:refresh-agent-records'));
  if (view === 'ilands-runner' && state.activeView === view) window.dispatchEvent(new Event('hexigrid:refresh-ilands-runner'));
  if (view === 'dimensions' && state.activeView === view) await window.HexiGridDimensions?.refreshLibrary();
  if (refreshed && state.activeView === view && ['memory', 'skills'].includes(view)) {
    await state.memoryRecall?.refresh();
    if (view === 'memory') await Promise.all([state.memoryReview?.refresh(), state.memorySharing?.refresh()]);
  }
});
$("#agentSearch").addEventListener("input", renderAgents);
$("#agentSourceFilter").addEventListener("change", renderAgents);
$("#agentStatusFilter").addEventListener("change", renderAgents);
$("#agentSort").addEventListener("change", renderAgents);
$("#activitySearch").addEventListener("input", () => { state.activityVisibleCount = 100; renderActivity(); });
$("#activityFilter").addEventListener("change", () => { state.activityVisibleCount = 100; renderActivity(); });
$('#activityOutcome').addEventListener('change', () => { state.activityVisibleCount = 100; renderActivity(); });
$("#usageAgentFilter").addEventListener("change", renderUsage);
$('#usageBudgetInput').addEventListener('input', event => { event.target.dataset.edited = 'true'; });
$('#usageBudgetReload').addEventListener('click', async () => {
  try {
    state.data = await api('/api/bootstrap');
    $('#usageBudgetInput').dataset.edited = 'false'; renderUsage();
    $('#usageBudgetStatus').textContent = 'Current budget loaded. Unsaved changes cleared.';
  } catch (error) { $('#usageBudgetStatus').textContent = error.message; }
});
$('#usageBudgetForm').addEventListener('submit', async event => {
  event.preventDefault();
  const input = $('#usageBudgetInput'), buttons = [...event.currentTarget.querySelectorAll('button')];
  if (buttons.some(button => button.disabled)) return;
  const tokens = event.submitter?.value === 'clear' ? null : Number(input.value);
  if (tokens !== null && (!Number.isSafeInteger(tokens) || tokens < 1 || tokens > 1000000000)) {
    $('#usageBudgetStatus').textContent = 'Enter a whole number from 1 to 1,000,000,000, or choose Disable budget.'; return;
  }
  buttons.forEach(button => { button.disabled = true; });
  let committed = false;
  try {
    await api('/api/usage/budget', { method: 'PUT', body: JSON.stringify({ tokens, expectedTokens: JSON.parse(input.dataset.expectedTokens || 'null'), approved: true }) });
    committed = true;
    input.dataset.edited = 'false';
    state.data = await api('/api/bootstrap'); renderUsage();
    $('#usageBudgetStatus').textContent = tokens === null ? 'Local token budget disabled.' : 'Local token budget saved.';
  } catch (error) {
    $('#usageBudgetStatus').textContent = committed
      ? `Budget change saved, but the display could not refresh. ${error.message} Choose Reload budget to read the saved setting.`
      : `${error.message} Your entry is retained; Reload budget reads the current setting.`;
  } finally { buttons.forEach(button => { button.disabled = false; }); }
});
$("#agentForm").addEventListener("submit", saveAgent);
$('#ownerPicture').addEventListener('change', event => {
  if (event.target.files[0]) void prepareOwnerPhoto(event.target.files[0]);
});
$('#ownerPhotoFraming').addEventListener('input', renderOwnerPhoto);
$("#agentName").addEventListener("input", () => { if (!state.avatarDraft) renderAgentPhoto(); });
$("#agentPhotoInput").addEventListener("change", async (event) => {
  try { state.avatarDraft = await resizeProfileImage(event.target.files?.[0]); $('#agentAnimatePortrait').checked = event.target.files?.[0]?.type !== 'image/gif'; renderAgentPhoto(); }
  catch (error) { notify(error.message, true); event.target.value = ""; }
});
$("#agentModelInput").addEventListener("change", (event) => {
  try { chooseAvatarModel(event.target.files?.[0]); renderAgentPhoto(); }
  catch (error) { notify(error.message, true); event.target.value = ""; }
});
$("#deleteAgentBtn").addEventListener("click", deleteAgent);
$("#chatForm").addEventListener("submit", sendChat);
$("#chatInput").addEventListener("keydown", handleChatComposerKeydown);
$("#chatInput").addEventListener("input", rememberChatDraftProject);
let mobileEditorFrame = 0;
function syncMobileEditorViewport() {
  if (mobileEditorFrame) return;
  mobileEditorFrame = requestAnimationFrame(() => {
    mobileEditorFrame = 0;
    const root = document.documentElement;
    const viewport = window.visualViewport;
    const mobile = window.matchMedia('(max-width:900px)').matches;
    const height = viewport?.height ?? root.clientHeight;
    const unzoomed = !viewport || Math.abs(viewport.scale - 1) < 0.02;
    const visuallyResized = mobile && unzoomed && height < root.clientHeight - 1;
    const keyboard = visuallyResized && root.clientHeight - height >= 80;
    document.body.classList.toggle('mobile-editor-viewport', visuallyResized);
    document.body.classList.toggle('mobile-editor-keyboard', keyboard);
    document.body.classList.toggle('mobile-editor-short-keyboard', mobile && unzoomed && height < 160);
    if (visuallyResized) {
      root.style.setProperty('--mobile-editor-height', `${Math.floor(height)}px`);
      root.style.setProperty('--mobile-editor-top', `${Math.max(0, Math.round(viewport.offsetTop))}px`);
    } else {
      root.style.removeProperty('--mobile-editor-height');
      root.style.removeProperty('--mobile-editor-top');
    }
    const field = document.activeElement;
    const scrollPane = field?.closest('#agentModal:not(.hidden) .agent-profile-body');
    if (!mobile || !unzoomed || height > 550 || !scrollPane) return;
    const bounds = field.getBoundingClientRect();
    const pane = scrollPane.getBoundingClientRect();
    const margin = Math.max(0, Math.min(8, (pane.height - bounds.height) / 2));
    if (bounds.top < pane.top + margin) scrollPane.scrollTop -= pane.top + margin - bounds.top;
    else if (bounds.bottom > pane.bottom - margin) scrollPane.scrollTop += Math.min(bounds.bottom - pane.bottom + margin, bounds.top - pane.top - margin);
  });
}
window.addEventListener('resize', syncMobileEditorViewport);
window.visualViewport?.addEventListener('resize', syncMobileEditorViewport);
window.visualViewport?.addEventListener('scroll', syncMobileEditorViewport);
$('#agentModal').addEventListener('focusin', syncMobileEditorViewport);
syncMobileEditorViewport();
$("#assistantForm").addEventListener("submit", askAssistant);
$("#terminalForm").addEventListener("submit", runTerminal);
$("#goalForm").addEventListener("submit", (event) => { event.preventDefault(); updateSettings({ activeGoal: { title: $("#goalInput").value, status: "active" } }, "Goal saved as active. Existing task links are preserved.", true); });
$('#rulesAgent').addEventListener('change', () => {
  neuralMapActiveAgentId = $('#rulesAgent').value;
  renderAgentRules(neuralMapActiveAgentId);
});
$('#linkedGoalsAgent').addEventListener('change', renderLinkedAgentGoals);
$('#linkedMediaAgent').addEventListener('change', renderLinkedAgentMedia);
$('#linkedAgentMediaLibrary').addEventListener('toggle', event => {
  if (event.currentTarget.open) renderLinkedAgentMedia();
});
$('#editSelectedAgentRules').addEventListener('click', () => {
  if ($('#rulesAgent').value) openAgentModal($('#rulesAgent').value, { section: 'instructions' });
});
$("#agentModal").addEventListener("click", (event) => { if (event.target.id === "agentModal") closeAgentModal(); });
$("#connectModal").addEventListener("click", (event) => { if (event.target.id === "connectModal") closeConnectModal(); });
$("#guideDrawer").addEventListener("click", (event) => { if (event.target.id === "guideDrawer") closeGuideTopic(); });
$("#motionEnabled").addEventListener("change", (event) => { window.HexiGridPreferences.setItem("hexigrid-motion", event.target.checked ? "on" : "off"); applyDevicePreferences(); });
$("#buttonSoundsEnabled").addEventListener("change", (event) => { window.HexiInteractions?.setSoundsEnabled(event.target.checked, { preview: true }); });
$("#compactMode").addEventListener("change", (event) => { window.HexiGridPreferences.setItem("hexigrid-compact", event.target.checked ? "on" : "off"); applyDevicePreferences(); });
window.addEventListener("resize", renderDeviceNotice);
window.matchMedia('(max-width: 900px)').addEventListener('change', () => {
  setMobileNavigation(false, { restoreFocus: false });
  setSidebarCollapsed(window.HexiGridPreferences.getItem('hexigrid-sidebar-collapsed') === 'on', { persist: false });
});
window.addEventListener("beforeinstallprompt", (event) => { event.preventDefault(); state.deferredInstallPrompt = event; if (state.data) renderSettings(); });
window.addEventListener('hexigrid:reconnect-requested', () => refresh());
window.addEventListener('hexigrid:agent-link-updated', () => { if (state.data) void refresh(); });
let pendingSkillListRefresh = false;
let pendingMemoryListRefresh = false;
let neuralRecordRefreshTimer = 0;
let memoryListRefreshRunning = false;
let memoryListRefreshRetryTimer = 0;
let memoryListRefreshRetryDelay = 5000;
function scheduleNeuralRecordRefresh() {
  if (state.activeView !== 'neural' || !neuralMapActiveAgentId) return;
  if (neuralRecordRefreshTimer) return;
  const firstReadForAgent = neuralMapSourceAgentId !== neuralMapActiveAgentId;
  neuralRecordRefreshTimer = setTimeout(() => {
    neuralRecordRefreshTimer = 0;
    if (state.activeView === 'neural' && neuralMapActiveAgentId) void loadNeuralMapSources(neuralMapActiveAgentId);
  }, firstReadForAgent ? 40 : 150);
}
function scheduleMemoryListRefreshRetry() {
  if (memoryListRefreshRetryTimer || document.hidden) return;
  memoryListRefreshRetryTimer = setTimeout(() => {
    memoryListRefreshRetryTimer = 0;
    refreshChangedSkills(); refreshChangedMemory();
  }, memoryListRefreshRetryDelay);
  memoryListRefreshRetryDelay = Math.min(memoryListRefreshRetryDelay * 2, 60000);
}
function refreshChangedMemoryList(kind, preserveStatus = false) {
  const pending = kind === 'skills' ? pendingSkillListRefresh : pendingMemoryListRefresh;
  const view = kind === 'skills' ? 'skills' : 'memory';
  if (!pending || document.hidden || state.activeView !== view || !state.memoryRecall || memoryListRefreshRunning) return;
  if (state.memoryRecall.isEditing?.()) return;
  const editor = document.activeElement;
  if (editor?.closest('#humanMemoryRecall') && editor.matches('input, select, textarea, [contenteditable="true"]')) return;
  if (kind === 'skills') pendingSkillListRefresh = false;
  else pendingMemoryListRefresh = false;
  clearTimeout(memoryListRefreshRetryTimer); memoryListRefreshRetryTimer = 0;
  memoryListRefreshRunning = true;
  let failed = false;
  let refresh;
  try { refresh = state.memoryRecall.refresh({ preserveStatus }); } catch { refresh = false; }
  void Promise.resolve(refresh).then(result => {
    if (result === false) {
      failed = true;
      if (kind === 'skills') pendingSkillListRefresh = true;
      else pendingMemoryListRefresh = true;
    } else memoryListRefreshRetryDelay = 5000;
  }).catch(() => {
    failed = true;
    if (kind === 'skills') pendingSkillListRefresh = true;
    else pendingMemoryListRefresh = true;
  }).finally(() => {
    memoryListRefreshRunning = false;
    if (failed) scheduleMemoryListRefreshRetry();
    else { refreshChangedSkills(); refreshChangedMemory(); }
  });
}
function refreshChangedSkills(preserveStatus = false) {
  refreshChangedMemoryList('skills', preserveStatus);
}
window.addEventListener('hexigrid:skills-changed', () => {
  scheduleNeuralRecordRefresh();
  if (state.activeView === 'skills') { pendingSkillListRefresh = true; refreshChangedSkills(); }
});
function refreshChangedMemory(preserveStatus = false) {
  refreshChangedMemoryList('memory', preserveStatus);
}
let linkedKnowledgeRefreshTimer;
window.addEventListener('hexigrid:memory-changed', () => {
  scheduleNeuralRecordRefresh();
  if (state.activeView === 'memory') { pendingMemoryListRefresh = true; refreshChangedMemory(); }
  if (['rules', 'goals', 'media'].includes(state.activeView)) {
    clearTimeout(linkedKnowledgeRefreshTimer);
    linkedKnowledgeRefreshTimer = setTimeout(() => {
      if (state.activeView === 'rules') renderAgentRules();
      if (state.activeView === 'goals') renderLinkedAgentGoals();
      if (state.activeView === 'media' && $('#linkedAgentMediaLibrary').open) renderLinkedAgentMedia();
    }, 350);
  }
});
document.addEventListener('visibilitychange', () => { refreshChangedSkills(); refreshChangedMemory(); });
document.addEventListener('focusout', () => { if (pendingSkillListRefresh || pendingMemoryListRefresh) setTimeout(() => { refreshChangedSkills(); refreshChangedMemory(); }, 0); });
window.addEventListener('pagehide', () => {
  clearTimeout(memoryListRefreshRetryTimer); memoryListRefreshRetryTimer = 0;
  clearTimeout(neuralRecordRefreshTimer); neuralRecordRefreshTimer = 0;
  clearTimeout(linkedKnowledgeRefreshTimer);
});
window.addEventListener('pageshow', () => {
  if (state.data) startRoomEvents();
  refreshChangedSkills(); refreshChangedMemory();
});
window.addEventListener('hashchange', () => {
  if (state.data) showView(viewFromHash(window.location.hash), { updateHistory: false });
});
document.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    openWorkspaceSearch();
    return;
  }
  if (document.body.classList.contains('nav-open')) {
    if (event.key === 'Escape') { event.preventDefault(); setMobileNavigation(false); return; }
    if (event.key === 'Tab') {
      const controls = [...document.querySelectorAll('#workspaceNavigation button,#workspaceNavigation a[href]')].filter((element) => !element.disabled && element.getClientRects().length);
      const first = controls[0], last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
    return;
  }
  if (event.key === 'Escape') { closeGuideTopic(); closeConnectModal(); closeAgentModal(); }
});

$('#globalSearchDialog').addEventListener('close', () => { clearTimeout(workspaceFinderTimer); ++workspaceFinderGeneration; });

async function initialize() {
  await prepareDevelopmentSession();
  await connectionDirectoryReady.catch(error => console.error('Could not load the Connections directory.', error));
  $('#view-goals').prepend($('#goalForm').closest('.panel'));
  migrateLocalPreferences();
  applyTheme(undefined, { remember: false });
  applyDevicePreferences();
  setMobileNavigation(false, { restoreFocus: false });
  setSidebarCollapsed(window.HexiGridPreferences.getItem('hexigrid-sidebar-collapsed') === 'on', { persist: false });
  initializeChatControls();
  if ("serviceWorker" in navigator && !window.Capacitor?.isNativePlatform?.()) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }
  await refresh();
}

document.addEventListener('DOMContentLoaded', initialize, { once: true });
