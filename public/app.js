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
const codexDeliveryReview = window.HexiGridCodexDeliveries.attach(document.querySelector('#ownerCodexDeliveries'), { request: api, refresh });
let memoryLearningResumePending = false;
let memoryLearningResumeMessage = '';
let workspaceRefreshInFlight = null;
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
    if (identity.product === 'hexigrid' && typeof identity.version === 'string') {
      window.HexiGridAppVersion = identity.version;
    }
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
const isHostBrowser = () => !isStandaloneBrowser() && ['localhost', '127.0.0.1', '::1', '[::1]'].includes(location.hostname.toLowerCase());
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

function showComputerRequest(request, worker) {
  if (!request && worker) request = worker;
  const panel = document.querySelector('#computerRequest');
  if (!panel) return;
  if (!request || !isHostBrowser() || !state.data || document.querySelector('#authGate')?.classList.contains('hidden') === false) {
    panel.hidden = true;
    delete panel.dataset.request;
    panel.querySelector('p').textContent = '';
    panel.querySelector('strong').textContent = '';
    panel.querySelector('[data-allow]').onclick = panel.querySelector('[data-decline]').onclick = null;
    return;
  }
  if (panel.dataset.busy || panel.dataset.request === request.id) return;
  panel.dataset.request = request.id;
  const job = request === worker;
  panel.setAttribute('aria-label', job ? 'Worker request' : 'Computer access request');
  panel.querySelector('[data-allow]').textContent = job ? 'Allow once' : 'Allow sharing';
  panel.querySelector('strong').textContent = request.name + (job ? ' wants to run a worker' : ' wants to use this computer');
  const detail = panel.querySelector('p');
  const access = request.controlGranted ? 'see your screen and use the mouse and keyboard' : 'see your screen';
  detail.textContent = job ? 'Run this request using ' + worker.model + '? Model usage may apply.\n\n' + worker.prompt : 'Allow ' + request.name + ' to ' + access + (request.textGranted ? ', including typing text' : '') + '? You can stop access in Device sharing.';
  const respond = async decline => {
    if (panel.dataset.busy || panel.dataset.request !== request.id) return;
    panel.dataset.busy = 'true';
    const buttons = panel.querySelectorAll('button');
    buttons.forEach(button => button.disabled = true);
    try {
      const result = job
        ? await api('/api/harness-jobs/' + encodeURIComponent(worker.id) + '/review', {method:'POST', body:JSON.stringify({allow:!decline})})
        : await api('/api/desktop-bridge/start', {method:'POST', body:JSON.stringify({
            requestId:request.id, linkId:request.linkId, approved:!decline, decline
          })});
      if (result.bridge && state.data?.settings) {
        state.data.settings.desktopBridge = result.bridge;
        renderChatComputerSharing(activeRoom());
      }
      showComputerRequest(null);
      if (!decline) notify(job ? 'Worker request approved once.' : 'Computer sharing started for ' + request.name + '.');
    } catch (error) {
      if (panel.dataset.request === request.id) notify(error.message, true);
    }
    finally {
      delete panel.dataset.busy;
      buttons.forEach(button => button.disabled = false);
    }
  };
  panel.querySelector('[data-allow]').onclick = () => respond(false);
  panel.querySelector('[data-decline]').onclick = () => respond(true);
  panel.hidden = false;
}

async function refreshIncomingVoiceCall() {
  if (!state.data || incomingVoiceCallPollInFlight || isStandaloneBrowser()) return;
  const workspace = state.data;
  incomingVoiceCallPollInFlight = true;
  try {
    const result = await api('/api/desktop-bridge');
    if (state.data !== workspace) return;
    showComputerRequest(result.computerRequests?.[0], result.workerRequest);
    if (result.bridge && state.data.settings && document.querySelector('#chatActions')?.open !== true) {
      const previous = state.data.settings.desktopBridge;
      if (previous?.enabled !== result.bridge.enabled || previous?.startedAt !== result.bridge.startedAt || previous?.stoppedAt !== result.bridge.stoppedAt ||
          previous?.ownerControlPaused !== result.bridge.ownerControlPaused || previous?.linkId !== result.bridge.linkId ||
          Object.keys(previous?.sessions || {}).length !== Object.keys(result.bridge.sessions || {}).length) {
        state.data.settings.desktopBridge = result.bridge;
        renderChatComputerSharing(activeRoom());
      }
    }
    const bridge = result.callBridge || result.bridge || state.data.settings?.desktopBridge || state.data.desktopBridge || {};
    window.HexiGridIncomingVoiceCall?.update({
      request: api,
      voiceCall: result.voiceCall || { status: 'idle' },
      bridge,
      media: window.HexiGridDesktopMedia?.state?.(),
      transcripts: result.transcripts || []
    });
  } catch {
    showComputerRequest(null);
    // Call monitoring must not interrupt normal app use or spam notices while
    // the local owner session is unavailable. A later poll retries once.
  } finally {
    incomingVoiceCallPollInFlight = false;
  }
}

function startIncomingVoiceCallMonitor() {
  // Only a hosted workspace has a desktop bridge. Android calls use the native session.
  if (isStandaloneBrowser()) {
    if (incomingVoiceCallPollTimer) window.clearInterval(incomingVoiceCallPollTimer);
    incomingVoiceCallPollTimer = 0;
    return;
  }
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
function agentListLabel(item, nameCounts) {
  const key = item.name.trim().toLowerCase();
  const duplicate = nameCounts instanceof Map ? nameCounts.get(key) > 1
    : state.data.agents.some(candidate => candidate.id !== item.id && candidate.name.trim().toLowerCase() === key);
  return duplicate ? `${item.name} · ${String(item.id).slice(-6)}` : item.name;
}
function providerUsesAccountSignIn(item) {
  return ['chatgpt-plan', 'grok-oauth', 'huggingface-oauth'].includes(item.apiStyle);
}
function providerKeyRequired(address, invalidAddress = false) {
  try { return ['opencode.ai', 'api.openai.com', 'api.anthropic.com', 'generativelanguage.googleapis.com', 'router.huggingface.co', 'api.deepseek.com', 'api.z.ai', 'api.x.ai'].includes(new URL(address).hostname.toLowerCase()); }
  catch { return invalidAddress; }
}
function providerNeedsKey(item) {
  return !item.invalid && !item.local && item.kind !== 'browser-webllm' && !item.hasKey &&
    !providerUsesAccountSignIn(item) && providerKeyRequired(item.baseUrl);
}
function providerCanAnswer(item) {
  if (item.invalid || item.requiresLocalApproval) return false;
  if (providerUsesAccountSignIn(item)) return item.hasKey === true;
  if (item.kind === 'browser-webllm' || item.local || item.hasKey) return true;
  return !providerKeyRequired(item.baseUrl, true);
}
function activeRoom() { return state.data.rooms.find((room) => room.id === state.activeRoomId && !room.archived) || state.data.rooms.find((room) => !room.archived); }
function approvalProfile(profileId) { return state.data.policyCatalog.approvalProfiles.find((profile) => profile.id === profileId); }
function renderChatComputerSharing(room) {
  const root = document.querySelector('#chatComputerSharing');
  if (!root) return;
  const links = room && isHostBrowser() && !window.HexiGridAndroidProviderHttp
    ? (window.HexiGridViewRenderers?.currentAgentLinks(state.data) || []).filter(l => room.agentIds.includes(l.agentId))
    : [];
  root.hidden = !links.length;
  root.replaceChildren();
  for (const link of links) {
    const label = agent(link.agentId)?.name || link.identity.name;
    const caps = link.capabilities || [];
    const enabled = caps.includes('desktop-view');
    const bridge = state.data.settings.desktopBridge;
    const active = bridge?.ownerControlPaused || bridge?.recoveryBlocked ||
      (bridge?.linkId === link.id ? bridge.enabled : bridge?.sessions?.[link.id]?.enabled);
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = !enabled ? 'Computer permissions for ' + label : active ? 'Manage sharing with ' + label : 'Share computer with ' + label;
    button.onclick = async () => {
      if (!enabled) return openAgentModal(link.agentId, {section:'permissions'});
      if (active) return window.HexiGridManageAgentAccess(link.id);
      const controlGranted = caps.includes('desktop-control');
      const textGranted = controlGranted && caps.includes('desktop-type');
      const access = controlGranted ? 'see your screen and use the mouse and keyboard' : 'see your screen';
      if (!await userConfirm('Share this computer with ' + label + '?',
        label + ' can ' + access + (textGranted ? ', including typing text' : '') + '. Camera and microphone stay off. Stop access in Device sharing.', 'Start sharing')) return;
      if (!state.data || activeRoom()?.id !== room.id || !activeRoom()?.agentIds.includes(link.agentId)) return;
      try {
        const result = await api('/api/desktop-bridge/start', {method:'POST', body:JSON.stringify({
          linkId:link.id, viewGranted:true, controlGranted, textGranted, approved:true, computerOnly:true
        })});
        state.data.settings.desktopBridge = result.bridge;
        renderChatComputerSharing(activeRoom());
        notify('Computer sharing started for ' + label + '.');
      } catch (error) { notify(error.message, true); }
    };
    root.append(button);
  }
}
function workMode(modeId) { return state.data.policyCatalog.workModes.find((mode) => mode.id === modeId); }
function chatAccessDefaults(room, modes) {
  const workspace = state.data.settings.approvalPolicy;
  const agents = (room.agentIds || []).map(agent).filter(Boolean);
  const byPolicy = new Map();
  for (const member of agents) {
    const policy = modes.agentApprovalPolicy(member, workspace);
    if (!byPolicy.has(policy)) byPolicy.set(policy, []);
    byPolicy.get(policy).push(member);
  }
  if (byPolicy.size > 1) {
    const details = [...byPolicy].map(([policy, members]) =>
      `<div><dt>${escapeHtml(approvalProfile(policy).label)}</dt><dd>${escapeHtml(members.map(agentListLabel).join(', '))}</dd></div>`).join('');
    return { label: 'Per agent', description: 'Use each agent’s access shown below.', details: `<strong>Agent defaults</strong><dl>${details}</dl>` };
  }
  const policy = byPolicy.keys().next().value || modes.agentApprovalPolicy(null, workspace);
  const label = approvalProfile(policy).label;
  const description = agents.some(member => member.approvalPolicy)
    ? `${agents.length > 1 ? 'All agents use' : 'This agent uses'} ${label}.`
    : `Workspace default (${label}).`;
  return { label, description, details: '' };
}

function renderChatPolicyControls() {
  const mode = $('#chatWorkModeSelect');
  const approvals = $('#chatApprovalChoices');
  if (!mode || !approvals || !state.data) return;
  const room = activeRoom();
  renderChatComputerSharing(room);
  const options = state.data.policyCatalog.workModes
    .map(({ id, label }) => `<option value="${escapeHtml(id)}">${escapeHtml(label)}</option>`)
    .join('');
  if (mode.innerHTML !== options) mode.innerHTML = options;
  const modes = window.HexiGridChatWorkMode;
  mode.value = modes?.chatWorkMode(room) || 'converse';
  const unavailable = !room || room.archived || !modes?.agentApprovalPolicy;
  mode.disabled = unavailable || mode.dataset.saving === 'true';
  approvals.disabled = unavailable || approvals.dataset.saving === 'true';
  const label = $('#chatApprovalLabel');
  const override = $('#chatApprovalOverride');
  override.hidden = unavailable || !room.approvalPolicy;
  if (unavailable) {
    label.textContent = 'Access';
    approvals.replaceChildren();
    delete approvals.dataset.catalog;
    return;
  }
  const defaults = chatAccessDefaults(room, modes);
  const active = approvalProfile(room.approvalPolicy);
  label.textContent = active?.label || defaults.label;
  const modeHelp = mode.value === 'plan'
    ? 'Plan limits this chat to reading and planning. Choose Build under + to allow project changes.'
    : mode.value === 'build'
      ? 'Build allows project changes and tools in this chat within existing permissions.'
      : mode.value === 'converse'
        ? `${workMode(mode.value).description} Choose Build under + for project changes.`
        : `${workMode(mode.value).label} mode applies only to this chat. Choose Build under + for project changes.`;
  const profiles = [{ id: '', label: 'Follow defaults', description: defaults.description }, ...state.data.policyCatalog.approvalProfiles];
  const catalogKey = JSON.stringify(profiles);
  if (approvals.dataset.catalog !== catalogKey) {
    approvals.innerHTML = '<legend class="sr-only">Access for this chat</legend><p class="chat-mode-help"></p>' + profiles.map(profile =>
      `<label class="composer-approval-choice"><input type="radio" name="composerApproval" value="${escapeHtml(profile.id)}"><span><strong>${escapeHtml(profile.label)}</strong><small>${escapeHtml(profile.description)}</small></span><i aria-hidden="true">✓</i></label>`).join('') +
      '<div class="chat-agent-defaults"></div>';
    approvals.dataset.catalog = catalogKey;
  }
  approvals.querySelector('.chat-mode-help').textContent = modeHelp;
  const details = approvals.querySelector('.chat-agent-defaults');
  if (details.innerHTML !== defaults.details) details.innerHTML = defaults.details;
  for (const input of approvals.querySelectorAll('input')) input.checked = input.value === (active?.id || '');
}

function safeAgentColor(value) { return /^#[0-9a-f]{6}$/i.test(String(value || "")) ? String(value) : "#8d7dff"; }
function colorTile(value, className = "avatar-color-layer") {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><path fill="${safeAgentColor(value)}" d="M0 0h1v1H0z"/></svg>`;
  return `<img class="${className}" src="data:image/svg+xml,${encodeURIComponent(svg)}" alt="" aria-hidden="true" />`;
}
function levelClass(value, maximum = 100) { return `level-${Math.max(0, Math.min(20, Math.round((Number(value) || 0) / Math.max(1, maximum) * 20)))}`; }

function avatarMarkup(item, className = "agent-avatar", attachPhoto = true) {
  const fallback = escapeHtml(item.avatar || initials(item.name));
  const color = safeAgentColor(item.color);
  if (item.avatarImage) {
    const photo = attachPhoto ? `src="${escapeHtml(item.avatarImage)}"`
      : `data-avatar-agent="${escapeHtml(item.id || '')}" decoding="async" loading="lazy"`;
    return `<div class="${className} has-photo">${colorTile(color)}<span class="avatar-initials">${fallback}</span><img class="avatar-photo" ${photo} alt="${escapeHtml(item.name)} profile picture" /></div>`;
  }
  return `<div class="${className}">${colorTile(color)}<span class="avatar-initials">${fallback}</span></div>`;
}
window.HexiGridAvatarMarkup = avatarMarkup;
window.HexiGridAgentProfileAvatar = (item, className = 'agent-avatar', buttonClass = 'agent-profile-avatar', attachPhoto = true, nameCounts) => {
  if (!item?.id) return avatarMarkup(item || { name: 'Agent' }, className);
  const label = agentListLabel(item, nameCounts);
  return `<button type="button" class="${buttonClass}" data-action="edit-agent" data-agent-id="${escapeHtml(item.id)}"${item.avatarImage ? ' data-agent-section="appearance"' : ''} aria-label="Open ${escapeHtml(label)} profile from avatar" title="Open ${escapeHtml(label)} profile">${avatarMarkup(item, className, attachPhoto)}</button>`;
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
  refreshOverviewHealth();
}
function refreshOverviewHealth() {
  const active = () => state.activeView === 'overview' && state.data && !isStandaloneBrowser() &&
    !document.hidden && $('#authGate')?.classList.contains('hidden');
  if (active()) void window.HexiGridConnections?.refreshHealth?.(api, active);
}
window.addEventListener('hexigrid:view-change', refreshOverviewHealth);
window.addEventListener('hexigrid:workspace-unlocked', refreshOverviewHealth);
document.addEventListener('visibilitychange', refreshOverviewHealth);


function renderUsage() {
  window.HexiGridViewRenderers.renderUsage({ state, $, $$, escapeHtml, timeAgo, agent, avatarMarkup, levelClass });
}



function renderModels() {
  window.HexiGridViewRenderers.renderModels({ state, $, escapeHtml, availableModels, modelOptions, modelAllowedByPreference, avatarMarkup, selectionPending: modelSelectionPending });
  const backup = $('#fallbackModelSelect');
  const standalone = Boolean(state.data.bridge?.standaloneBrowser);
  $('#fallbackModelField').hidden = standalone;
  backup.disabled = standalone || Boolean(modelSelectionPending);
  if (!standalone) backup.innerHTML = fallbackModelOptions(modelSelectionPending?.fallbackModel ?? state.data.settings.fallbackModel);
  const saved = state.data.settings.assistantModel;
  const model = modelInfo(saved ?? state.data.settings.model);
  const selected = model && !model.androidApp && modelAllowedByPreference(model) ? model : null;
  if (!selected && saved) {
    $("#assistantModelBadge").textContent = 'Saved model unavailable';
    $("#assistantModelDetail").textContent = `${model?.label || saved} is your saved choice. Check AI connections and model availability on this device.`;
    return;
  }

  $("#assistantModelBadge").textContent = !selected ? "Choose a model" : selected.browser ? "On this device" : selected.cloud ? "Cloud model" : "Default model";
  $("#assistantModelDetail").textContent = !selected ? availableModels().some(item => !item.androidApp && modelAllowedByPreference(item))
    ? "Choose a model below to ask HexiGrid a question."
    : "Open Connections → Add connection, then come back here and choose a model."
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
  const local = isStandaloneBrowser();
  const messages = {
    workspace: window.HexiGridAndroidWorkspace ? "Choose a text file on this device to edit it. Agent file access and commands are not yet available here." : local
      ? "Workspace files are saved in this browser. Choose New workspace file to start writing here."
      : "Files and commands run on the linked HexiGrid computer. Your phone controls them from here.",
    models: window.HexiGridAndroidProviderHttp ? "Open Manage AI connections to sign in to a provider, add an API key or set up a local model." : local
      ? "Manage AI connections lets you connect a provider or choose an on-device model for this browser."
      : "Local AI models run on the linked computer. Your phone can still choose and use them.",
    setup: "Use this device on its own or sign in with the same Google account to sync your workspace. Sign in to your AI providers on each device."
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

// Queue only the renderer, never a snapshot. Repeated phone syncs coalesce,
// and returning to an unchanged panel leaves its draft and scroll position intact.
const pendingPhonePanels = new Map();

function renderPendingPhonePanel(view) {
  const render = pendingPhonePanels.get(view);
  if (!render) return;
  pendingPhonePanels.delete(view);
  withModelCatalog(render);
}

function renderAll({ preserveCommunication = false } = {}) {
  if (!state.data) return;
  if (isStandaloneBrowser()) withModelCatalog(() => renderWorkspacePanels(true, preserveCommunication));
  else renderWorkspacePanels(false, preserveCommunication);
  window.dispatchEvent(new CustomEvent("hexigrid:rendered"));
}

function renderWorkspacePanels(phone, preserveCommunication) {
  const panel = (view, render) => {
    if (phone && state.activeView !== view) {
      pendingPhonePanels.set(view, render);
      return;
    }
    pendingPhonePanels.delete(view);
    render();
  };
  renderMemoryLearningNotice();
  renderAccess();
  if (!phone || state.activeView === 'overview') renderOverview();
  else $('#agentCountNav').textContent = state.data.agents.length;
  if (!phone || state.activeView === 'agents') renderAgents();
  if (!phone || state.activeView === 'rules') renderAgentRules();
  panel('room', renderRooms);
  if (!phone || state.activeView === 'models' || state.activeView === 'assistant') renderModels();
  panel('setup', renderSetup);
  if (!phone || state.activeView === 'activity') renderActivity();
  if (!phone || state.activeView === 'usage') renderUsage();
  // The directory registers saved routes even when their workbench is hidden.
  if (phone && state.activeView !== 'providers' && !state.activeView.startsWith('connect-')) window.renderConnectionDirectory?.();
  else if (typeof renderProviders === 'function') renderProviders();
  if (typeof renderTasks === 'function') panel('tasks', renderTasks);
  if (typeof renderPlugins === 'function') panel('plugins', renderPlugins);
  if (typeof renderSecurity === 'function') panel('settings', renderSecurity);
  renderSettings();
  renderNetwork();
  if (!preserveCommunication) panel('communication', renderCommunication);
  syncNeuralMapTypes();
  syncNeuralMapProfiles();
  if (workspaceRefreshInFlight && (!phone || !phoneMapIsCurrent())) scheduleNeuralRecordRefresh();
  const hasModels = availableModels().length > 0;
  const connectionButton = $("#localStatus").closest('.connection-pill');
  $("#localStatus").textContent = "Add connection";
  connectionButton.classList.toggle('has-models', hasModels);
  connectionButton.setAttribute('aria-label', 'Add connection');
  connectionButton.title = 'Add connection';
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

// Android Back dismisses the foreground surface before stepping through view history.
window.HexiGridAndroidBack = () => {
  if (document.querySelector('#authGate:not(.hidden)')) return 'root';
  const dialog = document.activeElement?.closest?.('dialog[open]') || document.querySelector('dialog[open]');
  if (dialog) {
    if (dialog.requestClose) dialog.requestClose();
    else if (dialog.dispatchEvent(new Event('cancel', { cancelable:true }))) dialog.close();
  } else if (document.querySelector('#guideDrawer:not(.hidden)')) closeGuideTopic();
  else if (document.querySelector('#agentModal:not(.hidden)')) closeAgentModal();
  else if (document.querySelector('#onboarding:not(.hidden)')) return 'root';
  else {
    const menu = document.querySelector('.active-view :is(#chatActions, #chatApprovals, #roomActions)[open]');
    if (menu) {
      menu.open = false;
      menu.querySelector('summary')?.focus({ preventScroll:true });
    } else if (document.querySelector('.active-view [data-agent-message-actions]:not([hidden])')) {
      window.HexiGridChatActions.closeAgentMessageActions();
    } else {
      const list = document.querySelector('#view-room.active-view .mobile-show-chat [data-action="show-room-list"]');
      if (!list?.getClientRects().length) return false;
      list.click();
    }
  }
  return true;
};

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

function showView(view, { updateHistory = true, refreshMapSnapshot = true, connectionKind } = {}) {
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
  const phone = isStandaloneBrowser();
  if (state.data && previousView !== view && phone) {
    if (view === 'activity') renderActivity();
    if (view === 'usage') renderUsage();
    if (view === 'agents') withModelCatalog(renderAgents);
    if (view === 'overview') withModelCatalog(renderOverview);
    if (view === 'models' || view === 'assistant') withModelCatalog(renderModels);
  }
  if (previousView === 'neural' && view !== 'neural') {
    neuralMapSyncGeneration++;
    neuralMapSyncController?.abort();
  }
  window.dispatchEvent(new CustomEvent('hexigrid:view-change', { detail: { view, previousView, openCodexPool, connectionKind } }));
  if (!phone || document.body.classList.contains('nav-open')) setMobileNavigation(false, { restoreFocus: false });
  const destination = document.getElementById(`view-${view}`);
  for (const section of document.querySelectorAll('.view.active-view')) {
    if (section !== destination) section.classList.remove('active-view');
  }
  destination?.classList.add('active-view');
  for (const button of document.querySelectorAll(`[data-view].active, [data-view="${navigationView}"]`)) {
    button.classList.toggle('active', button.dataset.view === navigationView);
  }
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
    'image-generator': 'Image generator', github: 'GitHub', discord: 'Discord', 'mcp-servers': 'MCP servers', plugins: 'Plugins', hexikeys: 'HexiKeys',
    guide: 'Help', settings: 'Settings'
  };
  const viewTitle = selectedMapType?.label || titles[view] || destination?.dataset.connectionTitle || PRODUCT.name;
  $("#viewTitle").textContent = viewTitle;
  $("#mobileViewTitle").textContent = viewTitle === PRODUCT.name ? "" : viewTitle;
  if (view === 'guide') renderGuide();
  const refreshButton = $('#refreshBtn');
  if (refreshButton) {
    refreshButton.hidden = view === 'browser' || (view === 'virtual-computer' && isStandaloneBrowser() && !window.HexiGridAndroidComputers) || (phone &&
      (view === 'steamos' || (view === 'games' && !window.hexigridDesktop?.games)));
    const refreshLabel = view === 'overview' ? 'Refresh dashboard'
      : view === 'neural' ? 'Refresh Neural Map and linked sources'
        : `Refresh ${viewTitle} data`;
    refreshButton.setAttribute('aria-label', refreshLabel);
    refreshButton.title = refreshLabel;
  }
  renderDeviceNotice();
  // Chat measures its list. Finish switching the visible layout first.
  if (phone && state.data) renderPendingPhonePanel(view);
  // A destination starts at its own top, rather than inheriting another page's scroll.
  window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  document.querySelector('.main-content')?.scrollTo?.({ top: 0, left: 0, behavior: 'instant' });
  const heading = $('#viewTitle').getClientRects().length ? $('#viewTitle') : document.querySelector('.active-view h2');
  if (heading) { heading.setAttribute('tabindex', '-1'); heading.focus({ preventScroll: true }); }
  if (view === 'neural') {
    if (['memory', 'skills'].includes(previousView) && $('#memoryRecallAgent').value) {
      neuralMapActiveAgentId = $('#memoryRecallAgent').value;
    }
    ensureNeuralMap();
    if (refreshMapSnapshot && previousView !== 'neural' && state.data && !isStandaloneBrowser() && roomEventStream?.readyState !== 1) {
      void refreshAgentProfiles();
    }
    if (!phone || !phoneMapIsCurrent()) scheduleNeuralRecordRefresh();
  }
  if (view === "workspace" && !state.workspaceLoaded) loadWorkspace("/", true);
  else if (view === "workspace") refreshLinkedWorkspaceFiles();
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
      hasComputerHost: () => !isStandaloneBrowser(),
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
    const sharing = $('#humanMemorySharing');
    sharing.hidden = Boolean(selectedMapType);
    if (!selectedMapType && !state.memoryReview) state.memoryReview = window.HexiGridViewRenderers.createMemoryReview({
      root: $("#humanMemoryReview"), request: api, agents: () => state.data?.agents || []
    });
    if (!selectedMapType) {
      void state.memoryReview.refresh();
      if (phone) {
        sharing.textContent = 'To share selected memories with another agent, open Neural Map → Memory → Shared memory in the desktop app. You can save and edit your own records here.';
      } else {
        if (!state.memorySharing) state.memorySharing = window.HexiGridMemorySharing.create({ root: sharing, request: api, agents: () => state.data?.agents || [], links: () => state.data?.agentLinks || [] });
        void state.memorySharing.refresh();
      }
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




async function chooseModel(modelId, { backup = false } = {}) {
  if (modelSelectionPending) { renderModels(); return; }
  const setting = backup ? 'fallbackModel' : 'assistantModel';
  modelSelectionPending = backup ? { fallbackModel: modelId } : { model: modelId };
  renderModels();
  try {
    const response = await api('/api/settings', { method: 'PATCH', body: JSON.stringify({ [setting]: modelId }) });
    state.data.settings = response.settings;
    state.data.bridge.model = response.settings.model;
    if (response.settings[setting] !== modelId) throw new Error('The requested model was not saved. Refresh AI connections and choose an available model.');
    renderAll({ preserveCommunication: true });
    if (backup && !modelId) notify('Default agent backup turned off.');
    else notify(`${modelInfo(modelId)?.label || modelId} is now the ${backup ? 'default agent backup' : 'assistant model'}.`);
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
    renderModels();
    renderProviders();
    renderAgents();
    if (response.error) notify(response.error, true);
    else notify(`Found ${response.models.length} current models.`);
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
  messages.querySelector('.assistant-welcome')?.remove();
  messages.insertAdjacentHTML("beforeend", `<div class="assistant-message owner"><strong>You</strong><br>${escapeHtml(content)}</div>`);
  input.value = ""; input.disabled = true;
  const submit = event.currentTarget.querySelector('button[type="submit"]');
  submit.disabled = true;
  messages.setAttribute('aria-busy', 'true');
  messages.scrollTop = messages.scrollHeight;
  try {
    const modelId = state.data.settings.assistantModel ?? state.data.settings.model;
    const selected = modelInfo(modelId);
    if (!selected) throw new Error($("#assistantModelDetail").textContent);
    if (selected.androidApp || !modelAllowedByPreference(selected)) throw new Error("Choose an available assistant model first.");
    let response;
    if (selected.browser && !state.data.bridge?.standaloneBrowser) {
      if (!window.HexiGridOnDevice?.complete) throw new Error("The browser model engine is unavailable. Refresh the page or choose another model.");
      await window.hexigridCheckUsageBudget();
      const generated = await window.HexiGridOnDevice.complete({ modelId: selected.remoteModel, model: selected.id, messages: [{ role: "system", content: window.HexiGridBrowserChat.assistantPrompt(state.data.settings) }, { role: "user", content } ] });
      await api("/api/usage/browser", { method: "POST", body: JSON.stringify({ model: modelId, inputTokens: generated.inputTokens, outputTokens: generated.outputTokens, inputText: content, outputText: generated.content, reservationId: generated.usageReservationId }) });
      response = { content: generated.content, model: modelId };
    } else response = await api("/api/assistant", { method: "POST", body: JSON.stringify({ content, model: modelId }) });
    messages.insertAdjacentHTML("beforeend", `<div class="assistant-message"><strong>HexiGrid · ${escapeHtml(modelInfo(response.model)?.label || response.model)}</strong><br>${escapeHtml(response.content)}</div>`);
  } catch (error) {
    input.value = content;
    const retryAdvice = /7-day token budget is exhausted/i.test(error.message || '')
      ? 'Open AI usage to adjust the workspace budget, or wait for older usage to expire. Switching models does not reset this budget.'
      : 'Check the connection or choose another available model below, then retry.';
    messages.insertAdjacentHTML("beforeend", `<div class="assistant-message error-message"><strong>Unavailable</strong><br>${escapeHtml(error.message)}<br>${retryAdvice} Your request is kept in the input.</div>`);
  }
  finally {
    input.disabled = submit.disabled = false;
    messages.removeAttribute('aria-busy');
    messages.scrollTop = messages.scrollHeight;
  }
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
      : 'Creating an agent? Choose a local or cloud model below. Bringing an existing agent? Choose Continue to pair it using its own model.';
  $("#onboardingModelList").innerHTML = readyModels.slice(0, 3).map(model =>
    `<span>${escapeHtml(model.label)} <strong>${model.free ? 'No cost' : 'Connected'}</strong></span>`
  ).join('') || (connectedModels.length ? '<span>Model preference <strong>Review</strong></span>' : '');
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
  const inferences=new Map();
  const send = (stage, data) => api(base + '/' + stage, { method: 'POST', body: JSON.stringify(data) });
  stream.addEventListener('desktop-workbench-action', async event => {
    const id = event.data;
    if (id.startsWith('cancel-')) { inferences.get(id.slice(7))?.abort(); return; }
    const controller=new AbortController();
    inferences.set(id,controller);
    let answer;
    try {
      const { tool, input } = await send('claim', { id });
      if (tool === 'internal.inference') {
        const {modelId,model,agentId,messages}=input;
        answer=await window.HexiGridOnDevice.complete({modelId,model,agentId,messages,signal:controller.signal});
      } else if (tool === 'device.appearance' || tool === 'device.set-appearance') {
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
    finally { inferences.delete(id); }
    await send('result', { id, result: answer }).catch(() => {});
  });
}

function refresh({ afterWrite = false } = {}) {
  // An older bootstrap may still be loading network status when a write
  // finishes. Share one subsequent read among all writes waiting on it.
  if (workspaceRefreshInFlight) {
    return afterWrite ? workspaceRefreshInFlight.then(() => refresh()) : workspaceRefreshInFlight;
  }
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
    if (firstSnapshot) {
      showView(viewFromHash(window.location.hash), { updateHistory: false, refreshMapSnapshot: false });
      window.dispatchEvent?.(new Event('hexigrid:workspace-ready'));
    }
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

// A full-page navigation would discard an unlocked standalone workspace.
// Keep the bundled workbench in the same authenticated session until dismissed.
function openPhoneWorkbench() {
  if ($('#phoneWorkbench') || !$('#authGate')?.classList.contains('hidden')) return;
  setMobileNavigation(false);
  const dialog = document.createElement('dialog');
  dialog.id = 'phoneWorkbench';
  dialog.setAttribute('aria-label', 'Agent interface');
  const back = document.createElement('button');
  back.className = 'secondary-button';
  back.type = 'button';
  back.textContent = '‹ Back to HexiGrid';
  const frame = document.createElement('iframe');
  frame.title = 'Agent workbench';
  frame.src = '/agent-interface.html';
  const close = () => dialog.close();
  const nativeModal = open => window.Capacitor?.Plugins?.HexiNavigation?.setModalOpen?.({ open })?.catch(() => {});
  back.addEventListener('click', close);
  window.addEventListener('hexigrid:android-close-modal', close);
  window.addEventListener('hexigrid:temporary-workspace-closed', close);
  dialog.addEventListener('close', () => {
    window.removeEventListener('hexigrid:android-close-modal', close);
    window.removeEventListener('hexigrid:temporary-workspace-closed', close);
    nativeModal(false);
    dialog.remove();
  }, { once:true });
  dialog.append(back, frame);
  document.body.append(dialog);
  dialog.showModal();
  nativeModal(true);
}

document.addEventListener("click", async (event) => {
  if (event.target.closest('a[href="/agent-interface.html"]') && isStandaloneBrowser()) {
    event.preventDefault();
    openPhoneWorkbench();
    return;
  }
  const usageBar = event.target.closest("#usageChart [data-usage-detail]");
  if (usageBar) { $("#usageChartDetail").textContent = usageBar.dataset.usageDetail; return; }
  const nav = event.target.closest("[data-view]");
  if (nav) return showView(nav.dataset.view, { connectionKind: nav.dataset.setupKind });
  const target = event.target.closest("[data-action], [data-view-target], [data-usage-period]");
  if (!target) return;
  if (target.dataset.viewTarget === 'workspace' && target.closest('#chatActions')) {
    showView('workspace');
    setWorkspacePane('files', { bringIntoView: true });
    $('#workspaceSearchQuery').focus();
    return;
  }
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
    openAgentModal(target.dataset.agentId, {section: target.dataset.agentSection});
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
  if (action === "set-agent-autonomy") await setRosterAutonomy(target);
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
  if (action === "archive-transcript") setRoomArchived(target.dataset.roomId, true, true);
  if (action === "restore-room") setRoomArchived(target.dataset.roomId, false);
  if (action === "stop-chat") stopChat();
  if (action === 'move-room-reply') moveRoomReply();
  if (action === 'resume-room-reply') resumeRoomReply();
  if (action === 'refresh-room') refreshRoomReplies();
  if (action === 'save-local-reply') saveLocalReply(target.dataset.replyId);
  if (action === 'cancel-linked-reply') cancelLinkedRoomReply(target.dataset.requestId, target.dataset.linkedMessageId);
  if (action === "show-room-list") {
    setMobileRoomView('list');
    requestAnimationFrame(() => (document.querySelector('#roomList .room-item.active') || document.querySelector('.room-create-button'))?.focus());
    return;
  }
  if (action === "select-room") {
    state.activeRoomId = target.dataset.roomId;
    setMobileRoomView('chat');
    if (isStandaloneBrowser()) withModelCatalog(renderRooms);
    else renderRooms();
  }
  if (action === 'open-room-assignment') openTaskCard(target.dataset.assignmentId);
  if (action === 'open-assignment-chat' || action === 'open-dashboard-chat') {
    const room = state.data?.rooms?.find(item => item.id === target.dataset.roomId && !item.archived);
    if (!room) {
      if (action === 'open-assignment-chat') notify('The originating chat is no longer active.');
      else notify('This chat is no longer available.', true);
      return;
    }
    state.activeRoomId = room.id;
    setMobileRoomView('chat');
    const phone = isStandaloneBrowser();
    if (phone) pendingPhonePanels.set('room', renderRooms);
    showView('room');
    if (!phone) renderRooms();
    return;
  }
  if (action === "choose-approval") updateSettings({ approvalPolicy: target.dataset.approval }, `Workspace default set to ${approvalProfile(target.dataset.approval)?.label}.`, true);
  if (action === "save-quiet-hours") {
    const start = $("#quietStart").value, end = $("#quietEnd").value;
    const enabled = $("#quietEnabled").checked;
    if (enabled && (!start || !end || start === end)) return notify("Choose different start and end times.");
    if (await updateSettings({ taskQuietHours: enabled ? { start, end } : null }, "Quiet hours saved.", true)) {
      $("#taskQuietHours").open = false;
    }
    return;
  }
  if (action === "save-subagents") {
    const limit = $("#subagentLimit");
    const maxConcurrent = Number(limit.value);
    if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > 16) {
      limit.focus();
      return notify("Choose a whole number from 1 to 16 for parallel work.", true);
    }
    await updateSettings({ subagents: { enabled: $("#subagentsEnabled").checked, maxConcurrent } }, "Subagent limits saved.", true);
  }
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
  if (action === "open-guide-topic") openGuideTopic(target.dataset.guide, target.closest('#guideGrid')?.dataset.guideQuery);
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
  if (event.target.matches('[data-chatgpt-plan-label]')) void saveChatGPTPlanLabel(event);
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
        expectedApprovalPolicy: modes.chatApprovalPolicy(room, state.data.settings.approvalPolicy),
        expectedOverride: room.approvalPolicy || ''
      })
    });
    const current = state.data?.rooms.find(item => item.id === room.id);
    if (current) {
      current.approvalPolicy = result.approvalPolicy || '';
      window.dispatchEvent(new CustomEvent('hexigrid:rooms-synced'));
    }
    notify(result.approvalPolicy ? 'Access changed for this chat only.' : 'This chat now follows agent defaults.');
  } catch (error) { notify(error.message, true); }
  finally { delete choices.dataset.saving; renderChatPolicyControls(); }
});
$("#globalModelSelect").addEventListener("change", (event) => chooseModel(event.target.value));
$("#defaultModelSelect").addEventListener("change", (event) => chooseModel(event.target.value));
$("#fallbackModelSelect").addEventListener("change", event => chooseModel(event.target.value, { backup: true }));
$("#modelCatalogSearch").addEventListener("input", () => renderModels());
$("#modelCatalogFilter").addEventListener("change", () => renderModels());
$("#modelPolicySelect").addEventListener("change", async event => {
  const select = event.currentTarget;
  const choice = select.selectedOptions[0].textContent;
  select.disabled = true;
  try {
    if (!await updateSettings({ modelPolicy: select.value }, 'Models allowed: ' + choice, true)) {
      select.value = state.data.settings.modelPolicy;
    }
  } finally { select.disabled = false; }
});
$("#refreshBtn").addEventListener("click", async () => {
  const refreshPool = state.data && document.querySelector('#view-connect-openai.active-view .connection-pool[open]:not([hidden]) #view-codex-cli');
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
// Remember the position before the keyboard or a split pane takes space.
// Reading an older reply must not cause a jump to the newest message.
const editorMessages = $('#messageList');
let followingLatest = true;
function rememberChatPosition() {
  if (editorMessages.clientHeight) {
    followingLatest = editorMessages.scrollHeight - editorMessages.scrollTop - editorMessages.clientHeight <= 8;
  }
}
function keepLatestVisible() {
  if (followingLatest && editorMessages.clientHeight && window.matchMedia('(max-width:900px)').matches) {
    editorMessages.scrollTop = editorMessages.scrollHeight;
  }
}
editorMessages.addEventListener('scroll', rememberChatPosition, { passive:true });
$('#chatInput').addEventListener('focus', rememberChatPosition);
if (typeof ResizeObserver === 'function') new ResizeObserver(keepLatestVisible).observe(editorMessages);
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
    if (mobile && unzoomed && field?.id === 'chatInput') keepLatestVisible();
    const keyEditor = field?.closest('.provider-key-editor');
    if (mobile && unzoomed && keyEditor) {
      const bounds = keyEditor.getBoundingClientRect();
      const footer = document.querySelector('.mobile-bottom-nav')?.getBoundingClientRect();
      const bottom = Math.min((viewport?.offsetTop || 0) + height, footer?.height ? footer.top : Infinity);
      if (bounds.bottom > bottom && bounds.height + 80 < height) keyEditor.scrollIntoView({ block: 'start' });
    }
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
$("#goalForm").addEventListener("submit", (event) => {
  event.preventDefault();
  const title = $("#goalInput").value;
  if (!title.trim()) return notify("Enter a goal title.", true);
  const goal = state.data.settings.activeGoal;
  const activeGoal = goal?.title ? { id: goal.id || 'active-goal', title } : { title, status: 'active' };
  return updateSettings({ activeGoal }, "Goal saved.", true);
});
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
window.addEventListener('hexigrid:tasks-changed', event => {
  if (!state.workspaceLoaded) return;
  if (event.detail) return notify(event.detail, true);
  refresh().catch(error => notify(error.message, true));
});

window.addEventListener('hexigrid:memory-changed', () => {
  scheduleNeuralRecordRefresh();
  if (state.workspaceLoaded) refreshLinkedWorkspaceFiles(true);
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


$('#globalSearchDialog').addEventListener('close', resetWorkspaceSearch);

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
    navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).catch(() => {});
  }
  await refresh();
}

document.addEventListener('DOMContentLoaded', initialize, { once: true });
