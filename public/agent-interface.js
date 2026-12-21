(() => {
  const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' })[character]);
  const records = (items, render) => `<div class="records">${items.length ? items.map(render).join('') : '<p>No records.</p>'}</div>`;
  const providerNeedsKey = (provider) => {
    try { return ['opencode.ai', 'api.openai.com', 'api.anthropic.com', 'generativelanguage.googleapis.com', 'router.huggingface.co'].includes(new URL(provider.baseUrl).hostname.toLowerCase()); }
    catch { return false; }
  };
  const agentLabel = (item, agents) => agents.filter((candidate) => String(candidate.name).trim().toLowerCase() === String(item.name).trim().toLowerCase()).length > 1 ? `${item.name} · ${String(item.id).slice(-6)}` : item.name;
  function rosterStanding(item, state) {
    const link = rosterLink(item, state);
    if (link || ['ilands-link', 'agent-link'].includes(item.transport)) {
      return link ? window.HexiGridViewRenderers.linkPresence(link).label : 'No active link';
    }
    if (item.transport === 'local-opencode' && item.codexPoolAccountId) return window.HexiGridViewRenderers.poolAgentStanding(item).label;
    return item.status === 'local_ready' ? 'Local ready' : item.status || 'Unknown';
  }
  function rosterLink(item, state) {
    return connectedLinks(state).filter(candidate => candidate.agentId === item.id)
      .sort((a, b) => (Date.parse(b.connectedAt || 0) || 0) - (Date.parse(a.connectedAt || 0) || 0))[0] || null;
  }
  function rosterModel(item, state) {
    if (rosterLink(item, state)) return 'Managed in agent’s app';
    return ['ilands-link', 'agent-link'].includes(item.transport) ? 'No active link' : item.model || 'not-configured';
  }
  const interfaceRoot = document.querySelector('#agentInterface');
  const phoneDialog = window.frameElement?.closest?.('dialog#phoneWorkbench');
  const nativePhone = Boolean(phoneDialog?.ownerDocument.defaultView.HexiGridAndroidProviderHttp);
  if (phoneDialog) {
    document.querySelector('header a[href="/"]').hidden = true;
    const manifestLink = document.querySelector('header a[href="/api/agent-interface"]');
    manifestLink.textContent = 'API actions';
    manifestLink.href = '#api-actions';
  }
  const statusRoot = document.querySelector('#agentStatus');
  const workspaceContent = document.querySelector('#agentWorkspaceContent');
  const refreshButton = document.querySelector('#agentWorkspaceRefresh');
  const unlockPanel = document.querySelector('#agentUnlock');
  const unlockForm = document.querySelector('#agentUnlockForm');
  const passcodeInput = document.querySelector('#agentPasscode');
  const googleSignInButton = document.querySelector('#agentGoogleSignIn');
  const codexRelayForm = document.querySelector('#codexRelayForm');
  const codexDeliveryReview = window.HexiGridCodexDeliveries.attach(document.querySelector('#agentCodexDeliveries'), { request, refresh: start });
  let latestManifest = null;
  let latestState = null;
  let codexRelaySelection = '';
  let codexConversationChoices = [];
  let desktopFrameTimer = null;
  let desktopFrameBusy = false;
  let desktopBridgeSelection = '';
  let desktopBridgeSelectionTouched = false;
  let memoryReview;
  let memoryRecall;
  let memorySharing;
  const refreshMemoryReview = () => memoryReview.refresh();
  let desktopVoiceCall = { status: 'idle', ownerMuted: false };
  let desktopVoiceTimer = null;
  let speechDraftLink = '', speechDirty = false, speechSaving = false;
  let poolStatuses = new Map(), poolStatusCheckedAt = 0, poolStatusTimer, poolStatusRequest, poolStatusStopped = false;
  window.HexiGridPoolStatus = accountId => Date.now() - poolStatusCheckedAt < 600000 ? poolStatuses.get(accountId) || '' : '';
  async function refreshWorkbenchPool() {
    clearTimeout(poolStatusTimer);
    if (phoneDialog || poolStatusStopped || !latestState?.agents?.some(agent => agent.codexPoolAccountId)) return;
    if (document.hidden) { poolStatusTimer = setTimeout(refreshWorkbenchPool, 300000); return; }
    if (poolStatusRequest) return;
    if (Date.now() - poolStatusCheckedAt < 300000) {
      poolStatusTimer = setTimeout(refreshWorkbenchPool, 300000 - (Date.now() - poolStatusCheckedAt)); return;
    }
    poolStatusRequest = request('/api/model-pool');
    try {
      const { pool } = await poolStatusRequest;
      if (!Array.isArray(pool?.accounts)) throw new Error('Invalid pool status');
      poolStatuses = new Map(pool.accounts.filter(account => account.id).map(account => [account.id, account.status || 'unknown']));
      poolStatusCheckedAt = Date.now();
    } catch { poolStatuses = new Map(); poolStatusCheckedAt = 0; }
    finally {
      poolStatusRequest = null;
      if (!poolStatusStopped) {
        rosterPending = true; void refreshRoster();
        poolStatusTimer = setTimeout(refreshWorkbenchPool, 300000);
      }
    }
  }

  function setBusy(busy) {
    interfaceRoot?.setAttribute('aria-busy', String(busy));
  }

  function revealUnlockPanel(auth = {}) {
    if (!unlockPanel) return;
    unlockPanel.hidden = false;
    const googleOnly = auth.googleLinked === true && auth.localPasscode !== true;
    if (unlockForm) unlockForm.hidden = googleOnly;
    if (googleSignInButton) googleSignInButton.hidden = auth.googleLinked !== true;
    const title = document.querySelector('#agentUnlockTitle');
    const copy = document.querySelector('#agentUnlockCopy');
    if (title) title.textContent = googleOnly ? 'Continue with Google' : 'Unlock this device';
    if (copy) copy.textContent = googleOnly
      ? 'This workspace uses your linked Google account. HexiGrid will restore the local owner session on this computer.'
      : 'Continue with the linked Google account, or use the local passcode if one has been configured.';
    if (!googleOnly) window.requestAnimationFrame(() => passcodeInput?.focus());
  }

  function csrfToken() {
    const raw = document.cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith('hexigrid_csrf='))?.slice('hexigrid_csrf='.length) || '';
    try { return decodeURIComponent(raw); } catch { return raw; }
  }

  async function request(path, options = {}) {
    if (phoneDialog) {
      const host = phoneDialog.ownerDocument.defaultView;
      if (!phoneDialog.open || !phoneDialog.isConnected || !host.HexiGridStandalone?.isActive()
          || !host.document.querySelector('#authGate.hidden')) {
        throw Object.assign(new Error('Reopen the workspace to continue.'), { status:401 });
      }
      return host.HexiGridStandalone.request(path, options);
    }
    if (window.HexiGridStandalone?.isActive()) return window.HexiGridStandalone.request(path, options);
    try {
      const method = String(options.method || 'GET').toUpperCase();
      const csrf = csrfToken();
      const response = await fetch(path, { ...options, credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json', ...(method !== 'GET' && csrf ? { 'x-hexigrid-csrf': csrf } : {}), ...(options.headers || {}) } });
      const type = response.headers.get('content-type') || '';
      if (window.HexiGridStandalone?.shouldFallback(response, '', type, path, method)) { window.HexiGridStandalone.activate(); return window.HexiGridStandalone.request(path, options); }
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw Object.assign(new Error(body.error || `Request failed (${response.status}).`), { status: response.status, body });
      return body;
    } catch (error) {
      if (error.status) throw error;
      if (options.signal?.aborted || error?.name === 'AbortError') throw error;
      throw Object.assign(new Error('The HexiGrid server is unavailable. Use Refresh workspace after it reconnects; this action was not retried.'), { status: 503, code: 'HOST_UNAVAILABLE' });
    }
  }

  function connectedLinks(state) {
    return window.HexiGridViewRenderers.currentAgentLinks(state);
  }

  function profileForLink(linkId) {
    const link = (latestState?.agentLinks || []).find(item => item.id === linkId);
    return (latestState?.agents || []).find(item => item.id === link?.agentId);
  }

  function currentLinkName(link) {
    return profileForLink(link?.id)?.name || link?.identity?.name || link?.id || 'Connected agent';
  }

  function linkLabel(link) {
    const name = currentLinkName(link);
    const connected = Date.parse(link.connectedAt || '');
    const when = Number.isFinite(connected) ? new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' }).format(connected) : 'time unknown';
    const shortId = String(link.id || '').slice(-8) || 'unknown';
    return `${name} · ${window.HexiGridViewRenderers.linkPresence(link).label} · paired ${when} · ${shortId}`;
  }

  function renderMicrophoneState(state = {}) {
    const select = document.querySelector('#desktopBridgeMicrophoneDevice');
    const status = document.querySelector('#desktopBridgeMicrophoneStatus');
    const meter = document.querySelector('#desktopBridgeMicrophoneMeter');
    const level = document.querySelector('#desktopBridgeMicrophoneLevel');
    const levelText = document.querySelector('#desktopBridgeMicrophoneLevelText');
    const active = state.microphone === true;
    const label = state.microphoneDeviceLabel || (state.microphoneDeviceId ? 'Selected microphone' : 'System default microphone');
    if (select && state.microphoneDeviceId && [...select.options].some((option) => option.value === state.microphoneDeviceId)) select.value = state.microphoneDeviceId;
    if (status) status.textContent = active ? `Active microphone: ${label}` : 'No microphone is being shared.';
    if (meter) meter.hidden = !active;
    const currentLevel = Math.max(0, Math.min(1, Number(state.microphoneLevel) || 0));
    if (level) level.value = currentLevel;
    if (levelText) levelText.textContent = active ? `${Math.round(currentLevel * 100)}%` : 'Not active';
  }

  function renderMicrophoneDevices(devices = [], selectedId = '') {
    const select = document.querySelector('#desktopBridgeMicrophoneDevice');
    if (!select) return;
    const current = selectedId || select.value;
    select.innerHTML = `<option value="">System default microphone</option>${devices.map((device) => `<option value="${escape(device.deviceId)}">${escape(device.label)}</option>`).join('')}`;
    if ([...select.options].some((option) => option.value === current)) select.value = current;
    select.disabled = devices.length === 0;
  }

  function renderSpeakerState(state = {}) {
    const status = document.querySelector('#desktopBridgeSpeakerStatus');
    const enable = document.querySelector('#desktopBridgeSpeakerEnable');
    const granted = state.speaker === true;
    const blocked = state.speakerPlaybackBlocked === true;
    if (status) status.textContent = granted ? (blocked ? 'Agent audio is waiting for a click to enable playback.' : 'Agent audio will play through this browser session.') : 'Agent speaker output is off.';
    if (enable) {
      enable.hidden = !blocked;
      enable.disabled = false;
    }
  }

  async function refreshMicrophoneDevices() {
    try {
      const devices = await window.HexiGridDesktopMedia?.enumerateMicrophones?.() || [];
      const mediaState = window.HexiGridDesktopMedia?.state?.() || {};
      renderMicrophoneDevices(devices, mediaState.microphoneDeviceId || '');
      renderMicrophoneState(mediaState);
    } catch (error) {
      const status = document.querySelector('#desktopBridgeMicrophoneStatus');
      if (status) status.textContent = error.message || 'Microphone devices are unavailable in this browser.';
    }
  }

  async function refreshDesktopFrame() {
    if (desktopFrameBusy) return;
    const bridge = latestState?.settings?.desktopBridge || latestState?.desktopBridge;
    if (!bridge?.enabled || !bridge.viewGranted) return;
    desktopFrameBusy = true;
    try {
      const result = await request('/api/desktop-bridge/frame');
      const image = document.querySelector('#desktopBridgeFrame');
      const preview = document.querySelector('#desktopBridgePreview');
      const frameState = document.querySelector('#desktopBridgeFrameState');
      if (image && result.frame?.data) {
        const hasRenderedFrame = !image.hidden && image.naturalWidth > 0;
        if (!hasRenderedFrame && frameState) { frameState.textContent = 'Loading screen preview…'; frameState.hidden = false; }
        image.onload = () => { image.hidden = false; if (frameState) frameState.hidden = true; };
        image.onerror = () => {
          image.hidden = true;
          if (frameState) { frameState.textContent = 'The screen capture could not be displayed. Refresh to try again.'; frameState.hidden = false; }
        };
        image.src = `data:${result.frame.mimeType || 'image/png'};base64,${result.frame.data}`;
      } else {
        if (image) { image.hidden = true; image.removeAttribute('src'); }
        if (frameState) { frameState.textContent = 'The screen capture is not available yet. Refresh to try again.'; frameState.hidden = false; }
      }
      if (preview) preview.hidden = false;
      if (latestState?.settings) latestState.settings.desktopBridge = result.bridge;
      const status = document.querySelector('#desktopBridgeStatus');
      if (status) {
        const controlState = result.bridge?.agentControlActive ? 'Agent control is active' : 'You have control';
        status.textContent = result.frame?.source === 'owner-browser' ? `${controlState} · owner browser screen` : controlState;
      }
    } catch (error) {
      const image = document.querySelector('#desktopBridgeFrame');
      const frameState = document.querySelector('#desktopBridgeFrameState');
      if (image) { image.hidden = true; image.removeAttribute('src'); }
      if (frameState) { frameState.textContent = 'Screen view unavailable. Refresh to try again.'; frameState.hidden = false; }
      const feedback = document.querySelector('#desktopBridgeFeedback');
      if (feedback) feedback.textContent = error.message;
    } finally { desktopFrameBusy = false; }
  }

  function renderVoiceCall() {
    const bridge = latestState?.settings?.desktopBridge || latestState?.desktopBridge || {};
    const media = window.HexiGridDesktopMedia?.state?.() || {};
    const live = desktopVoiceCall.linkId === bridge.linkId && ['offered', 'active'].includes(desktopVoiceCall.status);
    const linkOnline = connectedLinks(latestState || {}).some((link) => link.id === bridge.linkId && link.status === 'online');
    const status = document.querySelector('#desktopVoiceCallStatus');
    const start = document.querySelector('#desktopVoiceCallStart');
    const mute = document.querySelector('#desktopVoiceCallMute');
    const end = document.querySelector('#desktopVoiceCallEnd');
    if (status) status.textContent = desktopVoiceCall.status === 'offered' ? 'Calling… waiting for the Hexonaut to answer.' : desktopVoiceCall.status === 'ringing' ? `${desktopVoiceCall.callerName || 'Your agent'} is calling. Accept or decline in the incoming-call prompt.` : desktopVoiceCall.status === 'active' ? (desktopVoiceCall.ownerMuted ? 'Call connected · microphone muted' : 'Call connected · microphone live') : desktopVoiceCall.status === 'ended' ? 'Call ended.' : 'Start computer access with microphone and agent audio to call. Incoming calls ring here; you choose whether to answer.';
    if (start) start.disabled = !bridge.enabled || !linkOnline || !media.microphone || !media.speaker || live;
    if (mute) { mute.disabled = !live; mute.textContent = desktopVoiceCall.ownerMuted ? 'Unmute' : 'Mute'; }
    if (end) end.disabled = !live;
  }

  async function refreshVoiceCall() {
    const bridge = latestState?.settings?.desktopBridge || latestState?.desktopBridge || {};
    if (!bridge.enabled) { desktopVoiceCall = { status: 'idle', ownerMuted: false }; window.HexiGridIncomingVoiceCall?.update({ request, voiceCall: desktopVoiceCall, bridge }); renderVoiceCall(); return; }
    try { const result = await request('/api/desktop-bridge'); desktopVoiceCall = result.voiceCall || desktopVoiceCall; window.HexiGridIncomingVoiceCall?.update({ request, voiceCall: desktopVoiceCall, bridge: result.bridge || bridge, media: window.HexiGridDesktopMedia?.state?.(), transcripts: result.transcripts || [] }); renderVoiceCall(); }
    catch { /* The bridge feedback reports connection failures. */ }
  }

  function renderSpeechSettings(link) {
    const changed = speechDraftLink !== (link?.id || '');
    if (changed) { speechDraftLink = link?.id || ''; speechDirty = false; }
    const fields = ['agentSpeechEnabled', 'agentSpeechMemoryOnly', 'agentSpeechModel', 'agentSpeechLanguage'];
    for (const id of fields) { const input = document.querySelector(`#${id}`); if (input) input.disabled = !link || speechSaving; }
    const save = document.querySelector('#agentSpeechSave'); if (save) save.disabled = !link || speechSaving;
    if (speechDirty && !changed) return;
    const settings = link?.transcription || {};
    const enabled = document.querySelector('#agentSpeechEnabled'), memoryOnly = document.querySelector('#agentSpeechMemoryOnly');
    const model = document.querySelector('#agentSpeechModel'), language = document.querySelector('#agentSpeechLanguage');
    if (enabled) enabled.checked = settings.enabled === true;
    if (memoryOnly) memoryOnly.checked = settings.memoryOnly === true;
    if (model) model.value = settings.model || 'tiny';
    if (language) language.value = settings.language || 'en';
    const status = document.querySelector('#agentSpeechStatus');
    if (status) status.textContent = !link ? 'Choose a connected Link.' : settings.lastError ? `Local speech engine: ${settings.lastError}`
      : !settings.enabled ? 'Off for this Link. Microphone permission alone does not produce transcripts.'
      : settings.memoryOnly ? 'Blocked: the installed file-based engine cannot satisfy memory-only audio.'
      : `Enabled for this Link with ${settings.model || 'tiny'} (${settings.language || 'en'}). Requires active microphone sharing and an installed local engine; this setting is not a successful call test.`;
  }

  function renderDesktopBridge(state) {
    const bridge = state.settings.desktopBridge || state.desktopBridge || {};
    const mediaLinkId = window.HexiGridDesktopMedia?.sharingLinkId?.() || bridge.linkId;
    window.HexiGridDesktopMedia?.setSharingAgentName?.(currentLinkName((state.agentLinks || []).find(link => link.id === mediaLinkId)));
    window.HexiGridIncomingVoiceCall?.refreshProfiles?.(profileForLink);
    const select = document.querySelector('#desktopBridgeLink');
    if (select) {
      const pendingLinkId = select.value;
      select.innerHTML = `<option value="">Choose a connected link</option>${connectedLinks(state).map((link) => `<option value="${escape(link.id)}">${escape(linkLabel(link))}</option>`).join('')}`;
      const selectedLinkId = desktopBridgeSelectionTouched ? desktopBridgeSelection : (bridge.linkId || desktopBridgeSelection || pendingLinkId);
      select.value = connectedLinks(state).some((link) => link.id === selectedLinkId) ? selectedLinkId : '';
      if (!desktopBridgeSelectionTouched && select.value) desktopBridgeSelection = select.value;
    }
    const selectedLink = connectedLinks(state).find((link) => link.id === (select?.value || bridge.linkId));
    renderSpeechSettings(selectedLink);
    const bridgeLive = bridge.enabled && bridge.linkId === selectedLink?.id;
    const selectedScopes = selectedLink?.capabilities || [];
    const profileAccess = document.querySelector('#desktopDoorAccessStatus');
    if (profileAccess) {
      const granted = selectedLink?.grantedCapabilities || selectedLink?.capabilities || [];
      const active = selectedLink?.capabilities || [];
      profileAccess.textContent = selectedLink
        ? `${granted.length} profile grants · ${active.length} active on this connection. Change access from the agent profile; session switches below control temporary device sharing.`
        : 'Choose a connected agent. Manage its permissions from its profile so every connection stays in sync.';
    }
    const startButton = document.querySelector('#desktopBridgeForm button[type="submit"]');
    if (startButton) { startButton.disabled = !selectedScopes.some(scope => ['desktop-view', 'camera-view', 'microphone-listen', 'speaker-output'].includes(scope)); startButton.title = startButton.disabled ? 'Choose a paired agent with a screen or media permission.' : ''; }
    const view = document.querySelector('#desktopBridgeView'); if (view) { view.checked = bridgeLive ? bridge.viewGranted === true : selectedScopes.includes('desktop-view'); view.disabled = !selectedScopes.includes('desktop-view'); }
    const control = document.querySelector('#desktopBridgeControl'); if (control) control.checked = bridge.controlGranted === true;
    const text = document.querySelector('#desktopBridgeText'); if (text) text.checked = bridge.textGranted === true;
    if (bridge.enabled) {
      const active = window.HexiGridDesktopMedia?.active?.() || {};
      const camera = document.querySelector('#desktopBridgeCamera'); if (camera) camera.checked = active.camera === true;
      const microphone = document.querySelector('#desktopBridgeMicrophone'); if (microphone) microphone.checked = active.microphone === true;
      const speaker = document.querySelector('#desktopBridgeSpeaker'); if (speaker) speaker.checked = active.speaker === true;
      renderMicrophoneState(active);
      renderSpeakerState(active);
    }
    if (!bridge.enabled) {
      const active = window.HexiGridDesktopMedia?.state?.() || {};
      renderMicrophoneState(active);
      renderSpeakerState(active);
    }
    const preview = document.querySelector('#desktopBridgePreview'); if (preview) preview.hidden = !bridgeLive || !bridge.viewGranted || !selectedScopes.includes('desktop-view');
    const status = document.querySelector('#desktopBridgeStatus'); if (status) status.textContent = bridge.enabled && !bridgeLive ? 'Another agent has the current session. Start access to switch to the selected agent.' : bridgeLive ? (bridge.agentControlActive ? 'Agent control is active' : 'Selected sharing permissions are active') : (bridge.message || 'Computer access is off.');
    const stop = document.querySelector('#desktopBridgeStop'); if (stop) stop.disabled = !bridge.enabled;
    const takeover = document.querySelector('#desktopBridgeTakeover'); if (takeover) takeover.disabled = !bridgeLive || !bridge.agentControlActive;
    const resume = document.querySelector('#desktopBridgeResume'); if (resume) resume.disabled = !bridgeLive || !bridge.controlGranted || bridge.agentControlActive;
    renderVoiceCall();
    if (desktopFrameTimer) { clearInterval(desktopFrameTimer); desktopFrameTimer = null; }
    if (bridgeLive && bridge.viewGranted && selectedScopes.includes('desktop-view')) { desktopFrameTimer = setInterval(refreshDesktopFrame, 3000); void refreshDesktopFrame(); }
    if (desktopVoiceTimer) { clearInterval(desktopVoiceTimer); desktopVoiceTimer = null; }
    if (bridgeLive) { desktopVoiceTimer = setInterval(refreshVoiceCall, 2000); void refreshVoiceCall(); }
  }

  const actionList = document.querySelector('#agentActions');
  const actionMore = document.querySelector('#agentActionsMore');
  const actionAuthLabels = { signed: 'Signed Link', owner: 'Owner session', workspace: 'Workspace session' };
  const actionPageSize = 8;
  let actionMatches = [];
  let actionShown = 0;
  let actionTotal = 0;

  function renderActionCatalog() {
    if (!latestManifest) return;
    const query = document.querySelector('#agentActionSearch').value;
    const authentication = document.querySelector('#agentActionAuthentication').value;
    actionMatches = window.HexiGridViewRenderers.agentCatalogEntries(latestManifest, { query, authentication });
    actionTotal = Object.keys(latestManifest.actions || {}).length + Object.keys(latestManifest.resources || {}).length;
    actionList.replaceChildren();
    actionShown = 0;
    appendActionResults();
  }

  function appendActionResults({ moveFocus = false } = {}) {
    const firstNew = actionShown;
    const entries = actionMatches.slice(firstNew, firstNew + actionPageSize);
    const html = entries.map(({name, kind, action, path, authentication}, i) => `<details class="action-record" data-action-index="${firstNew + i}" data-${kind === 'actions' ? 'action' : 'resource'}-name="${escape(name)}">
        <summary><strong>${escape(name)}</strong><span class="action-auth">${actionAuthLabels[authentication]}</span><code>${escape(action.method)} ${escape(path)}</code></summary>
      </details>`).join('');
    if (html) actionList.insertAdjacentHTML('beforeend', html);
    else if (!firstNew) actionList.innerHTML = '<p>No matching actions.</p>';
    actionShown += entries.length;
    document.querySelector('#agentActionCount').textContent = `${actionMatches.length} of ${actionTotal} endpoints · ${actionShown} shown`;
    actionMore.hidden = actionShown >= actionMatches.length;
    if (moveFocus) actionList.children[firstNew]?.querySelector('summary')?.focus();
  }

  actionMore.addEventListener('click', () => appendActionResults({ moveFocus: true }));
  actionList.addEventListener('toggle', ({target: row}) => {
    if (!row.matches('[data-action-index]') || !row.open || row.dataset.loaded) return;
    const {name, action} = actionMatches[Number(row.dataset.actionIndex)];
    const needle = document.querySelector('#agentActionSearch').value.trim().toLowerCase();
    const guides = needle ? Object.values(action).filter(value => value && typeof value === 'object' &&
      typeof value.tool === 'string' && value.tool.toLowerCase().includes(needle)) : [];
    const tools = window.HexiGridViewRenderers.matchingAgentTools(action, needle).map(([tool, spec]) => ({tool, ...spec}));
    const focused = [...guides, ...tools].map(({tool, note, ...contract}) => `<div class="action-tool-guide">
        <h3>${escape(tool)}</h3>${note ? '<p>' + escape(note) + '</p>' : ''}
        <pre aria-label="Tool contract for ${escape(tool)}">${escape(JSON.stringify({ tool, requiredCapabilities: action.capabilitiesByTool?.[tool] || [], ...contract }, null, 2))}</pre>
      </div>`).join('');
    const description = action.description || action.note;
    const full = `${description ? '<p>' + escape(description) + '</p>' : ''}
      <pre aria-label="Request contract for ${escape(name)}">${escape(JSON.stringify(action, null, 2))}</pre>`;
    row.insertAdjacentHTML('beforeend', focused ? `${focused}<details class="action-full-contract"><summary>Full endpoint contract</summary>${full}</details>` : full);
    row.dataset.loaded = 'true';
  }, true);


  function renderUsageSnapshot() {
    if (!latestState) return;
    const days = Number(document.querySelector('#agentUsagePeriod').value);
    const report = window.HexiGridViewRenderers.agentUsageReport(latestState, { days });
    document.querySelector('#agentUsageSummary').textContent = `${report.requests} recorded requests · ${report.inputTokens.toLocaleString()} input + ${report.outputTokens.toLocaleString()} output = ${(report.inputTokens + report.outputTokens).toLocaleString()} tokens · ${report.metering}`;
    document.querySelector('#agentUsageRows').innerHTML = records(report.agents, row => `<article class="record"><strong>${escape(row.name)}</strong><code>${escape(row.agentId)}</code><small>${row.requests} requests · ${row.inputTokens.toLocaleString()} input · ${row.outputTokens.toLocaleString()} output · ${escape(row.metering)}</small></article>`);
    document.querySelector('#agentUsageJson').textContent = JSON.stringify(report, null, 2);
  }

  function renderCodexRelaySettings(state) {
    const relay = state.settings.codexRelay || {};
    const links = connectedLinks(state);
    const selected = links.some(link => link.id === codexRelaySelection) ? codexRelaySelection : links.some(link => link.id === relay.linkId) ? relay.linkId : links[0]?.id || '';
    codexRelaySelection = selected;
    const route = relay.linkId === selected ? relay : (relay.routes || []).find(item => item.linkId === selected) || {};
    const linkSelect = document.querySelector('#codexRelayLink');
    if (linkSelect) {
      linkSelect.innerHTML = `<option value="">Choose an agent</option>${links.map(link => `<option value="${escape(link.id)}">${escape(linkLabel(link))}</option>`).join('')}`;
      linkSelect.value = selected;
    }
    const threadInput = document.querySelector('#codexRelayThread'); if (threadInput) threadInput.value = route.threadId || '';
    const approvedSelect = document.querySelector('#codexApprovedChats');
    if (approvedSelect) {
      const saved = [{ threadId: route.threadId, title: route.threadTitle || route.threadId }, ...(route.approvedChats || [])].filter(chat => chat.threadId);
      const choices = [...new Map([...saved.map(chat => ({ id: chat.threadId, title: chat.title })), ...codexConversationChoices].map(chat => [chat.id, chat])).values()];
      approvedSelect.innerHTML = choices.map(chat => `<label><input type="checkbox" value="${escape(chat.id)}" data-chat-title="${escape(chat.title)}" ${chat.id === route.threadId ? 'disabled title="Default conversation"' : ''} ${saved.some(item => item.threadId === chat.id) ? 'checked' : ''} /> ${escape(chat.title)}</label>`).join('');
      if (threadInput) { threadInput.innerHTML = `<option value="">Choose a conversation</option>${choices.map(chat => `<option value="${escape(chat.id)}">${escape(chat.title)}</option>`).join('')}`; threadInput.value = route.threadId || ''; }
    }
    const repliesInput = document.querySelector('#codexRelayReplies'); if (repliesInput) repliesInput.checked = route.forwardReplies !== false;
    const namedInput = document.querySelector('#codexRelayNamedThreads');
    if (namedInput) {
      namedInput.checked = route.allowNamedThreads === true;
      namedInput.disabled = !links.find(link => link.id === selected)?.capabilities?.includes('codex-all-conversations');
      namedInput.title = namedInput.disabled ? 'Grant this capability on the agent profile first.' : '';
    }
    const enabledInput = document.querySelector('#codexRelayEnabled'); if (enabledInput) enabledInput.checked = route.enabled === true;
    const feedback = document.querySelector('#codexRelayFeedback'); if (feedback) feedback.textContent = route.enabled ? 'Messages enabled for this agent.' : 'Messages disabled for this agent.';
  }

  document.querySelector('#loadCodexConversations')?.addEventListener('click', async event => {
    const feedback = document.querySelector('#codexRelayFeedback'); event.target.disabled = true;
    try {
      const result = await request('/api/codex-chats?linkId=' + encodeURIComponent(codexRelaySelection));
      codexConversationChoices = result.chats || [];
      renderCodexRelaySettings(latestState);
      feedback.textContent = 'Choose the conversations this agent may message, then save.';
    } catch (error) { feedback.textContent = error.message; }
    finally { event.target.disabled = false; }
  });

  document.querySelector('#codexRelayLink')?.addEventListener('change', event => {
    codexRelaySelection = event.target.value;
    if (latestState) renderCodexRelaySettings(latestState);
  });

  function render(manifest, state) {
    document.querySelector('#memory-recall').hidden = false;
    const firstSnapshot = workspaceContent.hidden;
    const catalogChanged = latestManifest !== manifest && (!latestManifest ||
      JSON.stringify([latestManifest.resources, latestManifest.actions]) !== JSON.stringify([manifest.resources, manifest.actions]));
    latestManifest = manifest;
    latestState = state;
    workspaceContent.hidden = false;
    const standalone = manifest.platform?.standaloneBrowser === true;
    if (!standalone) codexDeliveryReview.render(state.codexDeliveries || []);
    document.querySelector('#agentUnlock').hidden = true;
    const links = connectedLinks(state);
    const bridge = state.settings.desktopBridge || state.desktopBridge || {};
    const activeLink = links.find((link) => link.id === bridge.linkId);
    const online = links.filter((link) => (link.heartbeat?.state || link.status) === 'online').length;
    document.querySelector('#agentStatus').classList.remove('error');
    const presence = window.HexiGridViewRenderers.linkPresence(activeLink || {});
    const sessionLabel = standalone ? 'Manage on your computer' : !bridge.enabled ? 'Off' : !activeLink ? 'No authorized Link' : presence.state !== 'online' ? `Enabled · ${presence.label.toLowerCase()}` : bridge.agentControlActive ? 'Agent control active' : 'Session active · owner control';
    const checkedAt = new Intl.DateTimeFormat(undefined, { timeStyle: 'medium' }).format(new Date());
    const linkSummary = standalone && !nativePhone ? 'Pair in the Android or desktop app' : state.phoneLinkUnavailable
      ? phoneDialog?.ownerDocument.defaultView.HexiGridStandalone?.isTemporarySession?.()
        ? 'Phone Link is off for shared sessions. On your own device, choose Personal when signing in.'
        : 'Phone Link unavailable. Check Paired agents on this device.'
      : `${links.length} paired · ${online} online`;
    document.querySelector('#agentStatus').innerHTML = `<h2>Workspace connected</h2><dl class="workspace-snapshot"><div><dt>Session</dt><dd>${nativePhone ? 'Phone workspace' : standalone ? 'Browser vault' : 'Signed-in owner'}</dd></div><div><dt>Agent Links</dt><dd>${escape(linkSummary)}</dd></div><div><dt>Computer session</dt><dd>${escape(sessionLabel)}</dd></div></dl><small>Updated ${escape(checkedAt)}</small>${activeLink ? `<p class="connection-contact">${escape(presence.detail)}</p>` : ''}`;
    document.querySelector('#agentRules').innerHTML = manifest.operatingRules.map((rule) => `<li>${escape(rule)}</li>`).join('');
    document.querySelector('#agentPolicy').innerHTML = `<div><dt>Approval profile</dt><dd><code>${escape(state.settings.approvalPolicy)}</code></dd></div><div><dt>Default model</dt><dd><code>${escape(state.settings.model || 'not-configured')}</code></dd></div><div><dt>Secret values exposed</dt><dd>No</dd></div>`;
    if (!standalone) {
      renderCodexRelaySettings(state);
      renderDesktopBridge(state);
    }
    document.querySelector('#agentProviders').innerHTML = records(state.providers || [], (provider) => `<article class="record" data-provider-id="${escape(provider.id)}"><strong>${escape(provider.name)}</strong><small>${escape(provider.kind || (provider.local ? 'local' : 'cloud'))} · ${provider.modelIds?.length || 0} models · ${provider.hasKey ? 'key configured' : providerNeedsKey(provider) ? 'key required before chat' : 'no key required'}</small></article>`);
    document.querySelector('#agentRoster').innerHTML = records(window.HexiGridViewRenderers.orderAgents(state.agents || [], state.agentLinks || []), (agent) => `<article class="record" data-agent-id="${escape(agent.id)}"><strong>${escape(agentLabel(agent, state.agents || []))}</strong><small>model <code>${escape(rosterModel(agent, state))}</code> · ${escape(rosterStanding(agent, state))}</small></article>`);
    const workRecords=window.HexiGridViewRenderers.agentWorkRecords(state);
    document.querySelector('#agentRooms').innerHTML=workRecords.rooms;
    document.querySelector('#agentTasks').innerHTML=workRecords.tasks;
    renderUsageSnapshot();
    document.querySelector('#agentReceipts').innerHTML = records((state.receipts || []).slice(0, 20), (receipt) => `<article class="record" data-receipt-id="${escape(receipt.id)}"><strong>${escape(receipt.status || 'unknown')} · ${escape(receipt.action)}</strong><small>${escape(receipt.detail)}</small><code>${escape(receipt.id || 'ID not recorded')}</code><small>Permission: ${escape(receipt.capability || 'not recorded')} · Agent: ${escape(receipt.agentId || 'not recorded')}</small></article>`);
    if (catalogChanged) renderActionCatalog();
    if (firstSnapshot && location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
    if (!standalone) window.HexiGridWakeWordUI?.sync?.({ request, state });
  }

  let rosterStream;
  let rosterLifecycleInstalled = false;
  let rosterPending = false;
  let rosterLoading = false;
  let rosterRetryTimer = 0;
  let rosterRetryDelay = 5000;
  let skillsPending = false;
  let memoriesPending = false;
  let memoryListRefreshing = false;
  let memoryListRetryTimer = 0;
  let memoryListRetryDelay = 5000;
  function scheduleMemoryListRetry() {
    if (memoryListRetryTimer || document.hidden) return;
    memoryListRetryTimer = setTimeout(() => {
      memoryListRetryTimer = 0;
      refreshChangedSkills(); refreshChangedMemories();
    }, memoryListRetryDelay);
    memoryListRetryDelay = Math.min(memoryListRetryDelay * 2, 60000);
  }
  function runMemoryListRefresh(kind, preserveStatus = false) {
    if (memoryListRefreshing || memoryRecall.isEditing?.()) return;
    if (kind === 'skills') skillsPending = false;
    else memoriesPending = false;
    clearTimeout(memoryListRetryTimer); memoryListRetryTimer = 0;
    memoryListRefreshing = true;
    let failed = false;
    let refresh;
    try { refresh = memoryRecall.refresh({ preserveStatus }); } catch { refresh = false; }
    void Promise.resolve(refresh).then(result => {
      if (result === false) {
        failed = true;
        if (kind === 'skills') skillsPending = true;
        else memoriesPending = true;
      } else memoryListRetryDelay = 5000;
    }).catch(() => {
      failed = true;
      if (kind === 'skills') skillsPending = true;
      else memoriesPending = true;
    }).finally(() => {
      memoryListRefreshing = false;
      if (failed) scheduleMemoryListRetry();
      else { refreshChangedSkills(); refreshChangedMemories(); }
    });
  }
  function refreshChangedSkills(preserveStatus = false) {
    if (!skillsPending || document.hidden || !memoryRecall) return;
    if (document.querySelector('#memoryRecallStore')?.value !== 'skills') { skillsPending = false; return; }
    const editor = document.activeElement;
    if (editor?.closest('#memory-recall') && editor.matches('input, select, textarea, [contenteditable="true"]')) return;
    runMemoryListRefresh('skills', preserveStatus);
  }
  function refreshChangedMemories(preserveStatus = false) {
    if (!memoriesPending || document.hidden || !memoryRecall) return;
    if (!['facts', 'notes'].includes(document.querySelector('#memoryRecallStore')?.value)) { memoriesPending = false; return; }
    const editor = document.activeElement;
    if (editor?.closest('#memory-recall') && editor.matches('input, select, textarea, [contenteditable="true"]')) return;
    runMemoryListRefresh('memories', preserveStatus);
  }
  async function refreshRoster() {
    if (!rosterPending || rosterLoading || document.hidden || !latestState
      || document.activeElement?.matches('input, select, textarea, [contenteditable="true"]')) return;
    clearTimeout(rosterRetryTimer);
    rosterRetryTimer = 0;
    rosterPending = false;
    rosterLoading = true;
    let failed = false;
    try {
      const snapshot = latestState;
      const roster = await request('/api/agents?includeLinks=1');
      if (latestState !== snapshot) { rosterPending = true; return; }
      if (!Array.isArray(roster.agents) || !Array.isArray(roster.agentLinks)) throw new Error('Agent roster response was incomplete.');
      latestState.agents = roster.agents;
      latestState.agentLinks = roster.agentLinks;
      if (roster.workspaceContext) {
        Object.assign(latestState.settings, roster.workspaceContext);
        memoryRecall.refreshLabels?.();
      }
      rosterRetryDelay = 5000;
      if (document.hidden || document.activeElement?.matches('input, select, textarea, [contenteditable="true"]')) {
        rosterPending = true;
      } else render(latestManifest, latestState);
    } catch { failed = true; rosterPending = true; }
    finally {
      rosterLoading = false;
      if (rosterPending && !failed) void refreshRoster();
      else if (failed && !document.hidden && !rosterRetryTimer) {
        rosterRetryTimer = setTimeout(() => { rosterRetryTimer = 0; void refreshRoster(); }, rosterRetryDelay);
        rosterRetryDelay = Math.min(rosterRetryDelay * 2, 60000);
      }
    }
  }
  function monitorRoster() {
    if (phoneDialog) return;
    if (rosterStream || typeof EventSource !== 'function') return;
    rosterStream = new EventSource('/api/rooms/events');
    const invalidate = () => { rosterPending = true; void refreshRoster(); };
    rosterStream.addEventListener('agent-profiles-changed', invalidate);
    rosterStream.addEventListener('workspace-context-changed', invalidate);
    rosterStream.addEventListener('agent-skills-changed', () => { skillsPending = true; refreshChangedSkills(); });
    rosterStream.addEventListener('agent-memory-changed', () => { memoriesPending = true; refreshChangedMemories(); });
    let streamOpened = false;
    rosterStream.addEventListener('open', () => {
      invalidate();
      if (streamOpened) { skillsPending = true; memoriesPending = true; refreshChangedSkills(); refreshChangedMemories(); }
      streamOpened = true;
    });
    if (!rosterLifecycleInstalled) {
      rosterLifecycleInstalled = true;
      document.addEventListener('visibilitychange', () => { void refreshRoster(); refreshChangedSkills(); refreshChangedMemories(); if (!document.hidden) void refreshWorkbenchPool(); });
      document.addEventListener('focusout', () => setTimeout(() => { void refreshRoster(); refreshChangedSkills(); refreshChangedMemories(); }, 0));
      window.addEventListener('pagehide', () => { rosterStream?.close(); rosterStream = null; poolStatusStopped = true; clearTimeout(poolStatusTimer); clearTimeout(rosterRetryTimer); clearTimeout(memoryListRetryTimer); rosterRetryTimer = 0; memoryListRetryTimer = 0; });
      window.addEventListener('pageshow', event => {
        if (!event.persisted) return;
        poolStatusStopped = false; monitorRoster();
        skillsPending = true; memoriesPending = true;
        refreshChangedSkills(); refreshChangedMemories(); void refreshWorkbenchPool();
      });
    }
  }
  async function start() {
    if (refreshButton.disabled) return;
    refreshButton.disabled = true;
    setBusy(true);
    try {
      let auth = await request('/api/auth/status');
      if (!auth.authenticated && auth.googleLinked && window.HexiGridGoogle) {
        await window.HexiGridGoogle.prepare();
        const idToken = await window.HexiGridGoogle.idToken();
        if (idToken) await request('/api/auth/google/firebase', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ idToken }) });
        auth = await request('/api/auth/status');
      }
      if (!auth.authenticated) {
        hideWorkspaceSnapshot();
        statusRoot?.classList.add('error');
        if (statusRoot) statusRoot.innerHTML = `<h2>Sign in required</h2><p>${escape(auth.googleLinked ? 'Continue with the linked Google account to restore your owner session.' : 'Unlock this tab to use your HexiGrid workspace.')}</p>`;
        revealUnlockPanel(auth);
        return;
      }
      const [manifest, state] = await Promise.all([request('/api/agent-interface'), request('/api/bootstrap')]);
      if (phoneDialog && (!phoneDialog.open || !phoneDialog.isConnected)) return;
      if (manifest.platform?.standaloneBrowser) {
        for (const id of ['codex-routing', 'computer-access', 'voice-activation', 'memory-sharing', 'agent-tasks', 'hexikeys-addon']) {
          document.getElementById(id).hidden = true;
          const sectionLink = document.querySelector('a[href="#' + id + '"]');
          if (sectionLink) sectionLink.hidden = true;
        }
        document.querySelector('#workbenchHostHelp').hidden = false;
        document.querySelector('#agent-usage > p').textContent = 'Requests recorded by HexiGrid on this device. Refresh workspace to update the totals.';
        const link = document.querySelector('header a[href="/api/agent-interface"]');
        if (link) {
          link.href = '#api-actions';
          link.textContent = 'API actions';
        }
      }
      if (nativePhone) {
        // Bootstrap deliberately omits native phone connections. Don't turn
        // an unavailable phone Link service into a false zero-pairings report.
        const links = await request('/api/agent-links?messages=0').catch(() => null);
        if (!phoneDialog.open || !phoneDialog.isConnected) return;
        state.agentLinks = links?.connections || [];
        state.phoneLinkUnavailable = !Array.isArray(links?.connections);
      }
      render(manifest, state);
      const refreshes = [refreshMemoryReview(), memoryRecall.refresh()];
      if (!manifest.platform?.standaloneBrowser) {
        monitorRoster();
        void refreshWorkbenchPool();
        refreshes.push(memorySharing.refresh());
      }
      await Promise.allSettled(refreshes);
    } catch (error) {
      const locked = error.status === 401;
      if (locked) hideWorkspaceSnapshot();
      statusRoot?.classList.add('error');
      if (statusRoot) statusRoot.innerHTML = `<h2>${locked ? 'Sign in required' : 'Workspace refresh failed'}</h2><p>${escape(locked ? 'Unlock this tab to use your HexiGrid workspace.' : error.message)}${latestState ? ' Showing the last successful snapshot.' : ''}</p>`;
      if (locked) {
        const auth = await request('/api/auth/status').catch(() => ({}));
        if (auth.authenticated === false) revealUnlockPanel(auth);
      }
    } finally {
      refreshButton.disabled = false;
      setBusy(false);
    }
  }

  function hideWorkspaceSnapshot() {
    if (latestState) {
      window.HexiGridDesktopScreen?.stop?.();
      void window.HexiGridDesktopMedia?.stop?.('all', false);
    }
    workspaceContent.hidden = true;
    latestState = null;
    rosterStream?.close();
    rosterStream = null;
    clearTimeout(poolStatusTimer);
    clearInterval(desktopFrameTimer);
    clearInterval(desktopVoiceTimer);
  }

  memoryReview = window.HexiGridViewRenderers.createMemoryReview({ root: document.querySelector('#memory-review'), request, agents: () => latestState?.agents || [] });
  memoryRecall = window.HexiGridViewRenderers.createMemoryRecall({ root: document.querySelector('#memory-recall'), request,
    hasComputerHost: () => !latestManifest?.platform?.standaloneBrowser,
    onEditSettled() { refreshChangedSkills(true); refreshChangedMemories(true); },
    typeLabel: id => latestState?.settings?.neuralMapTypes?.types?.find(type => type.id === id)?.label || '',
    mapTypes: () => latestState?.settings?.neuralMapTypes?.types || [],
    healthReports: () => latestState?.memoryLearning?.maintenance || [],
    agents: () => window.HexiGridViewRenderers.orderAgents(latestState?.agents || [], latestState?.agentLinks || []),
    label: agent => agentLabel(agent, latestState?.agents || []), openProfile() {}, ask: window.HexiGridModal.create() });
  memorySharing = window.HexiGridMemorySharing.create({ root: document.querySelector('#memory-sharing'), request, agents: () => latestState?.agents || [], links: () => latestState?.agentLinks || [] });
  document.querySelector('#agentActionSearch').addEventListener('input', renderActionCatalog);
  document.querySelector('#agentActionAuthentication').addEventListener('change', renderActionCatalog);
  refreshButton.addEventListener('click', () => { void start(); });
  document.querySelector('#agentUsagePeriod').addEventListener('change', renderUsageSnapshot);

  googleSignInButton?.addEventListener('click', async () => {
    const feedback = document.querySelector('#agentUnlockFeedback');
    googleSignInButton.disabled = true;
    if (feedback) feedback.textContent = 'Restoring the linked Google session…';
    try {
      if (!window.HexiGridGoogle) throw new Error('Google sign-in did not load. Check the internet connection and reload HexiGrid.');
      await window.HexiGridGoogle.connect();
      const idToken = await window.HexiGridGoogle.idToken();
      if (!idToken) throw new Error('Google did not return a sign-in token. Choose Continue with Google again.');
      await request('/api/auth/google/firebase', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ idToken }) });
      statusRoot?.classList.remove('error');
      if (feedback) feedback.textContent = '';
      await start();
    } catch (error) {
      if (feedback) feedback.textContent = error.message;
    } finally { googleSignInButton.disabled = false; }
  });

  document.querySelector('#agentUnlockForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const feedback = document.querySelector('#agentUnlockFeedback');
    const button = form.querySelector('button');
    form.setAttribute('aria-busy', 'true');
    button.disabled = true;
    feedback.textContent = 'Unlocking locally…';
    try {
      await request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: passcodeInput.value }) });
      passcodeInput.value = '';
      statusRoot?.classList.remove('error');
      await start();
      feedback.textContent = '';
    } catch (error) { feedback.textContent = error.message; }
    finally { form.removeAttribute('aria-busy'); button.disabled = false; }
  });

  codexRelayForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const feedback = document.querySelector('#codexRelayFeedback');
    const button = codexRelayForm.querySelector('button[type="submit"]');
    button.disabled = true; feedback.textContent = 'Saving locally…';
    try {
      const threadId = document.querySelector('#codexManualThread').value.trim() || document.querySelector('#codexRelayThread').value;
      const body = { codexRelay: {
        enabled: document.querySelector('#codexRelayEnabled').checked,
        linkId: document.querySelector('#codexRelayLink').value,
        threadId,
        threadTitle: codexConversationChoices.find(chat => chat.id === threadId)?.title || '',
        approvedChats: Array.from(document.querySelectorAll('#codexApprovedChats input:checked')).map(option => ({ threadId: option.value, title: option.dataset.chatTitle })),
        forwardReplies: document.querySelector('#codexRelayReplies').checked,
        allowNamedThreads: document.querySelector('#codexRelayNamedThreads').checked
      } };
      const result = await request('/api/settings', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      latestState = { ...latestState, settings: result.settings };
      render(latestManifest, latestState);
    } catch (error) { feedback.textContent = error.message; }
    finally { button.disabled = false; }
  });

  document.querySelector('#desktopBridgeForm')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const feedback = document.querySelector('#desktopBridgeFeedback'); const button = event.currentTarget.querySelector('button[type="submit"]');
    button.disabled = true; feedback.textContent = 'Starting computer access…';
    let screenCaptureWarning = '';
    try {
      const select = document.querySelector('#desktopBridgeLink');
      const viewGranted = document.querySelector('#desktopBridgeView').checked;
      const cameraGranted = document.querySelector('#desktopBridgeCamera').checked;
      const microphoneGranted = document.querySelector('#desktopBridgeMicrophone').checked;
      const speakerGranted = document.querySelector('#desktopBridgeSpeaker').checked;
      const microphoneDeviceId = document.querySelector('#desktopBridgeMicrophoneDevice').value;
      if (!select.value) throw new Error('Choose the exact connected Hexonaut link before starting computer access.');
      const result = await request('/api/desktop-bridge/start', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ linkId: select.value, viewGranted, controlGranted: document.querySelector('#desktopBridgeControl').checked, textGranted: document.querySelector('#desktopBridgeText').checked, cameraGranted, microphoneGranted, speakerGranted, approved: true }) });
      latestState.settings.desktopBridge = result.bridge;
      desktopBridgeSelection = result.bridge.linkId;
      desktopBridgeSelectionTouched = false;
      if (viewGranted && window.HexiGridDesktopScreen?.start) {
        void window.HexiGridDesktopScreen.start({ request }).catch((error) => {
          screenCaptureWarning = error.message || 'Browser screen sharing was not granted; native capture will be attempted.';
          const captureFeedback = document.querySelector('#desktopBridgeFeedback');
          if (captureFeedback) captureFeedback.textContent = `Computer access is on. ${screenCaptureWarning}`;
        });
      }
      const media = await window.HexiGridDesktopMedia.start({ camera: cameraGranted, microphone: microphoneGranted, speaker: speakerGranted, microphoneDeviceId, linkId: result.bridge.linkId, agentName: currentLinkName((latestState.agentLinks || []).find(link => link.id === result.bridge.linkId)), request });
      render(latestManifest, latestState);
      const notes = [screenCaptureWarning, ...media.failures].filter(Boolean);
      feedback.textContent = notes.length ? `Computer access is on. ${notes.join(' ')}` : 'Computer access is on.';
    } catch (error) {
      window.HexiGridDesktopScreen?.stop?.();
      feedback.textContent = error.message;
    }
    finally { button.disabled = false; }
  });

  async function desktopAction(path, message) {
    const feedback = document.querySelector('#desktopBridgeFeedback');
    try { const result = await request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ approved: true }) }); if (path.endsWith('/stop')) { window.HexiGridDesktopScreen?.stop?.(); await window.HexiGridDesktopMedia?.stop?.('all', false); } else if (path.endsWith('/takeover')) await window.HexiGridDesktopMedia?.stop?.('all', false); latestState.settings.desktopBridge = result.bridge; render(latestManifest, latestState); feedback.textContent = message; }
    catch (error) { feedback.textContent = error.message; }
  }
  document.querySelector('#desktopBridgeStop')?.addEventListener('click', () => { void desktopAction('/api/desktop-bridge/stop', 'Computer access stopped.'); });
  document.querySelector('#desktopBridgeTakeover')?.addEventListener('click', () => { void desktopAction('/api/desktop-bridge/takeover', 'You have control. Agent input is paused.'); });
  document.querySelector('#desktopBridgeResume')?.addEventListener('click', () => { void desktopAction('/api/desktop-bridge/resume', 'Agent control resumed.'); });
  document.querySelector('#desktopVoiceCallStart')?.addEventListener('click', async () => {
    const feedback = document.querySelector('#desktopBridgeFeedback');
    try { const result = await request('/api/desktop-bridge/voice-call/start', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }); desktopVoiceCall = result.voiceCall; renderVoiceCall(); feedback.textContent = 'Voice call started. Waiting for the Hexonaut to answer.'; }
    catch (error) { feedback.textContent = error.message; }
  });
  document.querySelector('#desktopVoiceCallMute')?.addEventListener('click', async () => {
    const muted = desktopVoiceCall.ownerMuted !== true; const feedback = document.querySelector('#desktopBridgeFeedback');
    try { const result = await request('/api/desktop-bridge/voice-call/mute', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ muted }) }); desktopVoiceCall = result.voiceCall; window.HexiGridDesktopMedia?.setMicrophoneMuted?.(muted); window.HexiGridDesktopMedia?.setVoicePlaybackMuted?.(muted); renderVoiceCall(); feedback.textContent = muted ? 'Call audio muted.' : 'Call audio resumed.'; }
    catch (error) { feedback.textContent = error.message; }
  });
  document.querySelector('#desktopVoiceCallEnd')?.addEventListener('click', async () => {
    const feedback = document.querySelector('#desktopBridgeFeedback');
    try { const result = await request('/api/desktop-bridge/voice-call/end', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }); desktopVoiceCall = result.voiceCall; await window.HexiGridDesktopMedia?.stop?.('microphone', false); await window.HexiGridDesktopMedia?.stop?.('speaker', false); renderVoiceCall(); feedback.textContent = 'Voice call ended.'; }
    catch (error) { feedback.textContent = error.message; }
  });
  document.querySelector('#desktopBridgeRefresh')?.addEventListener('click', () => { void refreshDesktopFrame(); });
  window.addEventListener('hexigrid-desktop-screen', (event) => {
    const detail = event.detail || {};
    if (detail.lastError) {
      const feedback = document.querySelector('#desktopBridgeFeedback');
      if (feedback) feedback.textContent = detail.lastError;
    }
  });
  window.addEventListener('hexigrid-desktop-media', (event) => { renderMicrophoneState(event.detail || {}); renderSpeakerState(event.detail || {}); });
  document.querySelector('#desktopBridgeSpeakerEnable')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try { await window.HexiGridDesktopMedia?.enableSpeaker?.(); }
    finally { button.disabled = false; }
  });
  document.querySelector('#desktopBridgeLink')?.addEventListener('change', (event) => {
    desktopBridgeSelection = event.currentTarget.value;
    desktopBridgeSelectionTouched = true;
    if (latestManifest && latestState) render(latestManifest, latestState);
  });
  document.querySelector('#agentSpeechSettings')?.addEventListener('input', () => { speechDirty = true; });
  document.querySelector('#agentSpeechSave')?.addEventListener('click', async () => {
    if (speechSaving) return;
    const linkId = document.querySelector('#desktopBridgeLink')?.value;
    const link = connectedLinks(latestState || {}).find(item => item.id === linkId);
    const status = document.querySelector('#agentSpeechStatus');
    if (!link) { if (status) status.textContent = 'Choose the exact connected Link first.'; return; }
    const input = { enabled: document.querySelector('#agentSpeechEnabled').checked, memoryOnly: document.querySelector('#agentSpeechMemoryOnly').checked,
      model: document.querySelector('#agentSpeechModel').value, language: document.querySelector('#agentSpeechLanguage').value.trim() || 'en' };
    speechSaving = true; renderSpeechSettings(link);
    try {
      const result = await request(`/api/agent-links/${encodeURIComponent(linkId)}/transcription`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) });
      if (result.connection?.id !== linkId || !result.transcription) throw new Error('Speech settings receipt did not match the selected Link. Refresh before retrying.');
      const stored = connectedLinks(latestState || {}).find(item => item.id === linkId); if (stored) stored.transcription = result.transcription;
      if (speechDraftLink === linkId) speechDirty = false;
    } catch (error) {
      if (speechDraftLink === linkId) { speechDirty = true; if (status) status.textContent = error.body?.approvalRequired ? 'Speech settings need owner approval. The draft is retained; use the human interface approval flow.' : error.message; }
    } finally {
      speechSaving = false; renderSpeechSettings(connectedLinks(latestState || {}).find(item => item.id === document.querySelector('#desktopBridgeLink')?.value));
    }
  });
  for (const [id, kind] of [['desktopBridgeCamera', 'camera'], ['desktopBridgeMicrophone', 'microphone'], ['desktopBridgeSpeaker', 'speaker']]) {
    document.querySelector(`#${id}`)?.addEventListener('change', async (event) => {
      const bridge = latestState?.settings?.desktopBridge;
      if (!bridge?.enabled) return;
      const input = event.currentTarget;
      const enabled = input.checked;
      const feedback = document.querySelector('#desktopBridgeFeedback');
      const link = connectedLinks(latestState || {}).find((item) => item.id === bridge.linkId);
      input.disabled = true;
      try {
        await window.HexiGridDesktopMedia.setKind(kind, enabled, {
          request,
          microphoneDeviceId: document.querySelector('#desktopBridgeMicrophoneDevice')?.value || '',
          agentName: currentLinkName(link)
        });
        render(latestManifest, latestState);
        feedback.textContent = `${kind} ${enabled ? 'on' : 'off'} for this session.`;
      } catch (error) { input.checked = !enabled; feedback.textContent = error.message; }
      finally { input.disabled = false; }
    });
  }
  document.querySelector('#desktopBridgeMicrophoneDevice')?.addEventListener('change', async (event) => {
    const deviceId = event.currentTarget.value;
    const feedback = document.querySelector('#desktopBridgeFeedback');
    try {
      const result = await window.HexiGridDesktopMedia?.switchMicrophone?.(deviceId);
      if (result?.failures?.length) feedback.textContent = result.failures.join(' ');
      else if (latestState?.settings?.desktopBridge?.enabled) feedback.textContent = 'Microphone switched for this session.';
      renderMicrophoneState(window.HexiGridDesktopMedia?.state?.() || {});
    } catch (error) {
      feedback.textContent = error.message || 'The microphone could not be switched.';
      renderMicrophoneState(window.HexiGridDesktopMedia?.state?.() || {});
    }
  });

  void refreshMicrophoneDevices();
  start();
})();
