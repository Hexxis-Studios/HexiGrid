(() => {
  let localStream = null;
  let screenStream = null;
  let screenRequest = null;
  let mediaAttempt = 0, screenAttempt = 0;
  let mediaPending = false, screenPending = false;
  let recognition = null;
  let recognitionActive = false;
  let listeningRequested = false;
  let recognitionAttempt = 0;
  let turnController = null;
  let selectionRevision = 0;
  let finishTurnVoice = null;
  let transcript = [];
  let pendingFrame = '';
  let realtimeSharing = false;
  let mounted = false;
  let callStartBusy = false;
  let selectedCallLinkId = '';
  let contactSaveBusy = false;
  let directCall = null;
  let transcriptContext = null;
  let transcriptSaving = false;
  let savedTranscript = null;
  const androidCallSnapshotKey = 'hexigrid-android-call-session-v1';
  let androidCallRestoreChecked = false;
  const requestedAgentId = new URLSearchParams(location.search).get('agent') || '';

  const now = () => new Date().toISOString();
  const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[char]));
  const addEntry = (role, text, agentId = null, speaker = role === 'user' ? 'You' : 'HexiGrid') => {
    const clean = String(text || '').trim();
    if (!clean) return;
    transcript = [...transcript.slice(-599), { entryId: crypto.randomUUID(), role, text: clean, agentId, speaker, createdAt: now() }];
    renderTranscript();
  };

  function selectedAgent() {
    const id = document.querySelector('#liveAgentSelect')?.value;
    return state.data?.agents?.find((item) => item.id === id) || state.data?.agents?.[0] || null;
  }

  function agentForLink(linkId) {
    const connection = (state.data?.agentLinks || []).find((item) => item.id === linkId);
    return connection?.agentId ? (state.data?.agents || []).find((item) => item.id === connection.agentId) || null : null;
  }

  function connectionForLink(linkId) {
    return (state.data?.agentLinks || []).find((item) => item.id === linkId && item.purpose !== 'profile-return') || null;
  }

  function callLinks() {
    return (state.data?.agentLinks || []).filter(link => {
      if (!link || link.purpose === 'profile-return' || link.status === 'revoked' || link.authorizationStatus === 'revoked') return false;
      // A profile sync grant alone cannot take over a saved model's calls.
      if (!Array.isArray(link.capabilities) || link.capabilities.includes('messages') ||
          (link.grantedCapabilities || link.capabilities).some(value => ['microphone-listen', 'speaker-output'].includes(value))) return true;
      const profile = (state.data?.agents || []).find(item => item.id === link.agentId);
      return !usesDirectModel(profile);
    });
  }

  function hiddenCallProfiles() {
    const known = new Set((state.data?.agents || []).map(agent => agent.id));
    const legacy = new Map((state.data?.agentLinks || []).map(link => [link.id, link.agentId]));
    return new Set((state.data?.settings?.hiddenCallContacts || []).map(id => known.has(id) ? id : legacy.get(id)).filter(id => known.has(id)));
  }

  function nameForLink(linkId) {
    const agent = agentForLink(linkId);
    return agent ? phoneBookName(agent) : linkedAgentName(connectionForLink(linkId));
  }

  function callVoicePicker(agent, name, direct = false) {
    if (!agent) return '';
    const voices = (window.HexiGridAndroidVoice?.engine || window.speechSynthesis)?.getVoices?.().filter(voice => voice.localService === true) || [];
    const chosen = agent.voiceProfile?.voiceName || '';
    const presets = window.HexiGridExpressiveVoice?.options() || [];
    const options = [...presets, ...voices];
    const missing = chosen && !options.some(voice => voice.name === chosen);
    return `<label class="call-contact__voice">Reply voice<select data-call-voice="${escapeHtml(agent.id)}" aria-label="Reply voice for ${escapeHtml(name)}"><option value="">${direct ? 'Default device voice' : 'Agent-provided audio'}</option>${agent.voiceProfile?.engine === 'provider' ? '<option value="__provider__" selected>Configured provider voice</option>' : ''}${missing ? `<option value="${escapeHtml(chosen)}" selected>Saved voice · unavailable here</option>` : ''}${options.map(voice => `<option value="${escapeHtml(voice.name)}" ${chosen === voice.name ? 'selected' : ''}>${escapeHtml(voice.label ? 'Expressive · ' + voice.label : voice.name)}</option>`).join('')}</select></label>`;
  }

  function callAvatar(agent, name) {
    if (agent && typeof window.HexiGridAvatarMarkup === 'function') {
      return window.HexiGridAvatarMarkup(agent, 'agent-avatar call-contact__avatar');
    }
    const initials = String(name || 'A').trim().split(/\s+/).slice(0, 2).map(part => part[0] || '').join('').toUpperCase();
    return `<span class="call-contact__avatar" aria-hidden="true">${escapeHtml(initials || 'A')}</span>`;
  }

  function callProfileName(agent, name) {
    return agent
      ? `<button type="button" class="call-contact__profile" data-action="edit-agent" data-agent-id="${escapeHtml(agent.id)}" aria-label="Open ${escapeHtml(name)} profile">${escapeHtml(name)}<span>Profile</span></button>`
      : `<strong>${escapeHtml(name)}</strong>`;
  }

  function phoneBookName(agent) {
    return typeof agentListLabel === 'function' ? agentListLabel(agent) : agent.name;
  }

  function callReadiness(link) {
    const bridge = state.data?.settings?.desktopBridge || state.data?.desktopBridge || {};
    const required = ['microphone-listen', 'speaker-output'];
    const missing = required.filter((capability) => !(link.grantedCapabilities || link.capabilities || []).includes(capability));
    const connected = !['revoked', 'stale'].includes(link.status) && (link.authorizationStatus
      ? link.authorizationStatus === 'connected'
      : ['online', 'degraded', 'connected'].includes(link.status));
    const presence = window.HexiGridViewRenderers.linkPresence(link);
    const ready = connected && presence.state === 'online' && bridge.enabled === true && missing.length === 0;
    let reason = '';
    if (!connected) reason = 'Reconnect this agent to call';
    else if (presence.state === 'status-off') reason = 'Allow status updates in Manage access to check call availability';
    else if (presence.state === 'sync-pending') reason = 'Wait for this pairing to finish syncing';
    else if (presence.state !== 'online') reason = 'Wait for the agent to reconnect';
    else if (missing.length) reason = 'Allow microphone and speaker access for this agent';
    else if (!bridge.enabled) reason = 'Turn on Computer access to call';
    return { ready, reason, label: ready ? 'Ready to call' : presence.label };
  }

  function usesDirectModel(agent) {
    return agent && (['local-opencode', 'browser'].includes(agent.transport) || Boolean(window.HexiGridAndroidProviderHttp && !agent.transport));
  }

  function callingEnabled(agent) {
    const voice = agent?.voiceProfile;
    return voice?.callingEnabled ?? Boolean(agent && (window.HexiGridAndroidProviderHttp || voice?.voiceName || voice?.engine === 'provider'));
  }

  function directCallReadiness(agent) {
    if (!usesDirectModel(agent)) return { ready: false, reason: 'Connect this agent for calling' };
    if (!agent.model || !modelInfo(agent.model)) return { ready: false, reason: 'Choose an available response model' };
    const enabled = callingEnabled(agent);
    return { ready: enabled, reason: enabled ? 'Ready to call' : 'Calling is off' };
  }

  let lastDirectoryPoll = '';
  function renderCallDirectory({ poll = false } = {}) {
    // Incoming calls still ring in every view. Only the visible phonebook needs
    // portraits, voice pickers and sorting when an incoming call changes.
    if (state.activeView && state.activeView !== 'live') { lastDirectoryPoll = ''; return; }
    const root = document.querySelector('#callDirectoryList');
    if (!root || !state.data) return;
    const participants = window.HexiGridIncomingVoiceCall?.participants?.() || [];
    const callInProgress = Boolean(directCall || window.HexiGridIncomingVoiceCall?.hasLiveCall?.());
    // Preserve keyboard focus even on the first unchanged poll after opening Calls.
    const directoryLinks = callLinks();
    const digest = JSON.stringify([callInProgress, participants.map(item => [item.linkId, item.onHold]),
      directoryLinks.map(link => [link.id, link.agentId, callReadiness(link), link.grantedCapabilities || link.capabilities])]);
    if (poll && digest === lastDirectoryPoll) return;
    lastDirectoryPoll = digest;
    const profiles = state.data.agents || [];
    const profilesById = new Map(profiles.map(agent => [agent.id, agent]));
    const allLinks = directoryLinks.filter(link => profilesById.has(link.agentId));
    const hidden = hiddenCallProfiles();
    const participantIds = new Map(participants.map(item => [item.linkId, item]));
    const contacts = allLinks.map(link => {
      const agent = profilesById.get(link.agentId);
      return { link, agent, name: phoneBookName(agent), readiness: callReadiness(link) };
    }).sort((a, b) => Number(participantIds.has(b.link.id)) - Number(participantIds.has(a.link.id)) ||
      Number(b.readiness.ready) - Number(a.readiness.ready) || a.name.localeCompare(b.name));
    const contactsByAgent = new Map();
    for (const contact of contacts) if (!contactsByAgent.has(contact.agent.id)) contactsByAgent.set(contact.agent.id, contact);
    const primaryContacts = [...contactsByAgent.values()];
    const links = primaryContacts.filter(({ agent }) => !hidden.has(agent.id));
    const directAgents = profiles.filter(agent => !hidden.has(agent.id) && !contactsByAgent.has(agent.id));
    const removed = profiles.filter(agent => hidden.has(agent.id));
    const removedPanel = document.querySelector('#removedCallContacts');
    if (removedPanel) {
      removedPanel.hidden = removed.length === 0;
      document.querySelector('#removedCallContactsTitle').textContent = `Removed contacts (${removed.length})`;
      const removedList = document.querySelector('#removedCallContactsList');
      const removedContent = removed.map(agent => `<li><span>${escapeHtml(phoneBookName(agent))}</span><button type="button" class="secondary-button" data-call-restore="${escapeHtml(agent.id)}" aria-label="Restore ${escapeHtml(phoneBookName(agent))} to phonebook">Restore</button></li>`).join('');
      if (removedList.innerHTML !== removedContent) removedList.innerHTML = removedContent;
    }
    if (!links.length && !directAgents.length) {
      root.innerHTML = `<li class="call-directory__empty">${removed.length ? 'Your phonebook is empty. Open Removed contacts below to restore an agent.' : 'No paired agents yet. Connect an agent in <strong>Agents</strong>, then it will appear here.'}</li>`;
      return;
    }
    const content = links.map(({ link, agent, name, readiness }) => {
      const selected = selectedCallLinkId === link.id || (!selectedCallLinkId && readiness.ready);
      const participant = participantIds.get(link.id);
      const canCall = readiness.ready && !callStartBusy && !participant && !directCall;
      const callStatus = participant ? (participant.onHold ? 'On hold' : 'In call')
        : [readiness.label, readiness.reason].filter(Boolean).join(' · ');
      const videoButton = `<button type="button" class="secondary-button" data-call-start="${escapeHtml(link.id)}" data-call-video="true" ${canCall && (link.grantedCapabilities || link.capabilities || []).includes('camera-view') ? '' : 'disabled'} aria-label="Video call ${escapeHtml(name)}">Video</button>`;
      const voicePicker = callVoicePicker(agent, name);
      const setupButton = !readiness.ready && agent ? `<button type="button" class="secondary-button" data-call-setup="${escapeHtml(agent.id)}" aria-label="Set up calling for ${escapeHtml(name)}">Set up calling</button>` : '';
      return `<li class="call-contact ${readiness.ready ? 'is-ready' : ''} ${selected ? 'is-selected' : ''}">${callAvatar(agent, name)}<span class="call-contact__identity">${callProfileName(agent, name)}<small>${escapeHtml(agent?.accountLabel || link.identity?.provider || 'Paired agent')}</small><span class="call-contact__status"><i aria-hidden="true"></i>${escapeHtml(callStatus)}</span></span><span class="call-contact__actions"><button type="button" class="${readiness.ready ? 'primary-button' : 'secondary-button'}" data-call-start="${escapeHtml(link.id)}" ${canCall ? '' : 'disabled'} aria-label="${callInProgress ? 'Add' : 'Call'} ${escapeHtml(name)}">${callStartBusy && selected ? 'Connecting…' : participant ? participant.onHold ? 'On hold' : 'In call' : callInProgress ? 'Add to call' : 'Call'}</button>${callInProgress ? '' : videoButton}${setupButton}<button type="button" class="ghost-button call-contact__remove" data-call-hide="${escapeHtml(link.id)}" ${participant ? 'disabled title="End this contact’s call before removing it"' : ''} aria-label="Remove ${escapeHtml(name)} from phonebook">Remove</button></span>${voicePicker}</li>`;
    }).join('') + directAgents.map(agent => {
      const name = phoneBookName(agent);
      const active = directCall?.agentId === agent.id;
      const { ready, reason } = directCallReadiness(agent);
      const label = active ? (directCall.muted ? 'Microphone muted' : directCall.background ? 'Paused while app is in background' : directCall.waiting ? 'Responding' : 'In call') : reason;
      const button = active
        ? `<button type="button" class="secondary-button" data-direct-mute>${directCall.muted ? 'Unmute' : 'Mute'}</button><button type="button" class="ghost-button" data-direct-end>End call</button>`
        : ready ? `<button type="button" class="primary-button" data-direct-call="${escapeHtml(agent.id)}" aria-label="Call ${escapeHtml(name)}" ${!callInProgress && !callStartBusy ? '' : 'disabled'}>Call</button>`
        : `<button type="button" class="secondary-button" data-call-setup="${escapeHtml(agent.id)}" aria-label="Set up calling for ${escapeHtml(name)}">Set up calling</button>`;
      return `<li class="call-contact">${callAvatar(agent, name)}<span class="call-contact__identity">${callProfileName(agent, name)}<span class="call-contact__status">${escapeHtml(label)}</span></span><span class="call-contact__actions">${button}<button type="button" class="ghost-button call-contact__remove" data-call-hide="${escapeHtml(agent.id)}" ${active ? 'disabled' : ''} aria-label="Remove ${escapeHtml(name)} from phonebook">Remove</button></span>${ready ? callVoicePicker(agent, name, true) : ''}</li>`;
    }).join('');
    if (root.innerHTML !== content) root.innerHTML = content;
  }

  async function startDirectCall(agentId, { transcriptRoomId = '' } = {}) {
    const agentItem = (state.data?.agents || []).find(item => item.id === agentId);
    if (!agentItem || !directCallReadiness(agentItem).ready || directCall || callStartBusy || window.HexiGridIncomingVoiceCall?.hasLiveCall?.()) return;
    if (agentItem.voiceProfile?.voiceName?.startsWith('supertonic-3:')) window.HexiGridExpressiveVoice?.preparePlayback();
    callStartBusy = true; renderCallDirectory();
    try {
      const callRoom = transcriptRoomId
        ? state.data.rooms.find(room => room.id === transcriptRoomId && !room.archived && room.agentIds?.includes(agentId))
        : null;
      if (transcriptRoomId && !callRoom) throw new Error('Choose an active chat that includes this agent, or save the call in a new chat.');
      stopListening();
      startTranscript();
      // A new call has no transcript until the first spoken or typed message.
      directCall = { agentId, roomId: transcriptRoomId, muted: false, waiting: false,
        sessionId: window.HexiGridAndroidCall ? crypto.randomUUID() : '',
      };
      renderSelectors();
      document.querySelector('#liveAgentSelect').value = agentId;
      document.querySelector('#liveRoomSelect').value = transcriptRoomId;
      const tools = document.querySelector('.call-tools-disclosure');
      if (tools) tools.open = true;
      saveAndroidCallSnapshot();
      setStatus(`Calling ${agentItem.name} · allow microphone access when asked.`);
      startListening();
      const call = directCall;
      const localModel = modelInfo(agentItem.model);
      const engine = window.HexiGridOnDevice;
      if (call && localModel?.browser && !localModel.androidApp && engine) {
        const modelId = localModel.remoteModel;
        // Prepare only installed weights while the owner is speaking.
        if (modelId && engine.activeModel() !== modelId) {
          void engine.hasCachedModel(modelId).then(cached => {
            if (cached && directCall === call && !call.waiting) return engine.retryLoad(modelId);
          }).catch(() => { /* The normal turn path can retry and show a model error. */ });
        }
      }
    } catch (error) { setStatus(error.message || 'Could not start the call.', true); }
    finally { callStartBusy = false; renderCallDirectory(); }
  }

  function endDirectCall({ serviceEnded = false } = {}) {
    const call = directCall;
    directCall = null;
    clearAndroidCallSnapshot();
    if (call) {
      stopListening();
      turnController?.abort();
      finishTurnVoice = null;
      window.HexiGridLiveVoice?.stop();
      if (!call.roomId) renderSelectors();
      setStatus(call.roomId ? 'Call ended. The conversation is saved in Chat.' : 'Call ended.');
      renderCallDirectory();
    }
    if (!serviceEnded) return window.HexiGridAndroidCall?.stop?.({ sessionId: call?.sessionId || '' }).catch?.(() => {
      setStatus('Android could not confirm the call notification ended.', true);
    });
  }

  async function createCallTranscriptRoom(agentItem) {
    const timestamp = now().slice(0, 19).replace('T', ' ') + ' UTC';
    const base = `Call · ${agentItem.name}`;
    let name = `${base} · ${timestamp}`;
    for (let n = 2; state.data.rooms.some(room => room.name === name); n++) name = `${base} (${n}) · ${timestamp}`;
    const { room } = await api('/api/rooms', { method: 'POST',
      body: JSON.stringify({ name, description: 'Call transcript', agentIds: [agentItem.id] }) });
    // The room event can refresh the list before this POST returns.
    const existing = state.data.rooms.find(item => item.id === room.id);
    if (!existing) state.data.rooms.push(room);
    return existing || room;
  }

  function callCanContinueInBackground() {
    return Boolean(directCall?.sessionId && window.HexiGridAndroidCall?.isActive?.(directCall.sessionId) === true);
  }

  function saveAndroidCallSnapshot() {
    if (!directCall || !window.HexiGridAndroidCall || window.HexiGridStandalone?.isTemporarySession?.()) return;
    try {
      localStorage.setItem(androidCallSnapshotKey, JSON.stringify({
        sessionId: directCall.sessionId,
        agentId: String(directCall.agentId || ''),
        roomId: String(directCall.roomId || ''),
      }));
    } catch { /* A storage failure must not block an otherwise active call. */ }
  }

  function clearAndroidCallSnapshot() {
    if (window.HexiGridStandalone?.isTemporarySession?.()) return;
    try { localStorage.removeItem(androidCallSnapshotKey); } catch { /* Best effort cleanup. */ }
  }

  async function restoreAndroidCallAfterReload() {
    if (androidCallRestoreChecked || directCall || callStartBusy || !state.data || !window.HexiGridAndroidCall ||
        window.HexiGridStandalone?.isTemporarySession?.()) return;
    androidCallRestoreChecked = true;
    let snapshot = null;
    try { snapshot = JSON.parse(localStorage.getItem(androidCallSnapshotKey) || 'null'); } catch { clearAndroidCallSnapshot(); }
    let nativeState;
    try { nativeState = await window.HexiGridAndroidCall.status(); } catch { androidCallRestoreChecked = false; return; }
    if (directCall || callStartBusy || !state.data) return;
    if (!nativeState?.active) { clearAndroidCallSnapshot(); return; }

    const agent = (state.data.agents || []).find(item => item.id === snapshot?.agentId);
    const room = (state.data.rooms || []).find(item => item.id === snapshot?.roomId);
    const awaitingFirstMessage = snapshot?.roomId === '';
    if (!agent || (!awaitingFirstMessage && (!room || room.archived || !room.agentIds?.includes(agent.id))) ||
        snapshot?.sessionId !== nativeState.sessionId || !nativeState.sessionId) {
      clearAndroidCallSnapshot();
      await window.HexiGridAndroidCall.stop({ sessionId: nativeState.sessionId }).catch(() => {});
      setStatus('An interrupted call ended because its conversation could not be restored.', true);
      return;
    }

    startTranscript();
    directCall = { agentId: agent.id, roomId: snapshot.roomId, sessionId: nativeState.sessionId,
      muted: nativeState.muted === true, waiting: false, background: document.hidden === true,
    };
    renderSelectors();
    const agentSelect = document.querySelector('#liveAgentSelect');
    const roomSelect = document.querySelector('#liveRoomSelect');
    if (agentSelect) agentSelect.value = agent.id;
    if (roomSelect) roomSelect.value = snapshot.roomId;
    if (typeof showView === 'function') showView('live');
    renderCallDirectory();
    saveAndroidCallSnapshot();
    if (directCall.muted) {
      setStatus(`Call with ${agent.name} is active · microphone muted.`);
      return;
    }
    setStatus(`Reconnecting the call with ${agent.name}…`);
    if (!directCall.background) startListening();
  }

  function toggleDirectMute() {
    if (!directCall) return;
    if (directCall.muted && callCanContinueInBackground()) {
      updateAndroidCallMute(false);
      return;
    }
    directCall.muted = !directCall.muted;
    if (directCall.muted) { stopListening(); setStatus('Microphone muted · call active.'); }
    else if (!directCall.waiting && !callCanContinueInBackground()) startListening();
    updateAndroidCallMute();
    renderCallDirectory();
  }

  function updateAndroidCallMute(muted = directCall?.muted) {
    if (!directCall?.sessionId) return;
    window.HexiGridAndroidCall?.update?.({ sessionId: directCall.sessionId, agentName: selectedAgent()?.name || 'Agent', muted }).catch?.(() => {});
  }

  async function setContactVisibility(id, visible) {
    const agentId = connectionForLink(id)?.agentId || id;
    if (contactSaveBusy || !state.data?.agents?.some(agent => agent.id === agentId)) return;
    const workspace = state.data;
    const hidden = hiddenCallProfiles();
    if (visible) hidden.delete(agentId); else hidden.add(agentId);
    contactSaveBusy = true;
    try {
      const expected = [...hidden];
      const result = await api('/api/settings', { method: 'PATCH', body: JSON.stringify({ hiddenCallContacts: expected }) });
      if (!Array.isArray(result.settings?.hiddenCallContacts) || expected.length !== result.settings.hiddenCallContacts.length || expected.some(id => !result.settings.hiddenCallContacts.includes(id))) throw new Error('The phonebook change was not saved. Reload HexiGrid and try again.');
      if (state.data !== workspace) return;
      state.data.settings.hiddenCallContacts = result.settings.hiddenCallContacts;
      if (!visible && connectionForLink(selectedCallLinkId)?.agentId === agentId) selectedCallLinkId = '';
      renderCallDirectory();
      document.querySelector('#callDirectoryTitle')?.focus?.({ preventScroll: true });
      notify(visible ? 'Contact restored.' : 'Contact removed. You can restore it below.');
    } catch (error) { notify(error.message, true); }
    finally { contactSaveBusy = false; }
  }

  async function startPairedVoiceCall(linkId, { video = false, transcriptRoomId = '' } = {}) {
    if (callStartBusy) return;
    const adding = window.HexiGridIncomingVoiceCall?.hasLiveCall?.();
    const link = connectionForLink(linkId);
    const readiness = link && callReadiness(link);
    if (!link || !readiness?.ready) { setStatus(readiness?.reason || 'This agent is not available for calls.', true); return; }
    if (video && !(link.grantedCapabilities || link.capabilities || []).includes('camera-view')) { setStatus('Allow camera access for this agent to start a video call.', true); return; }
    selectedCallLinkId = link.id;
    callStartBusy = true; renderCallDirectory();
    const media = window.HexiGridDesktopMedia;
    const agentName = nameForLink(link.id);
    const mediaBefore = media?.state?.() || {};
    setStatus(`Preparing a private call with ${agentName}…`);
    try {
      if (adding) {
        const result = await api('/api/desktop-bridge/voice-call/add', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ linkId, approved: true }) });
        window.HexiGridIncomingVoiceCall?.update({ request: api, voiceCall: result.voiceCall });
        setStatus(`${agentName} has been added on hold. Select Talk when they answer.`);
        return;
      }
      // Begin getUserMedia and AudioContext.resume in the Call click's transient
      // browser gesture. Network checks happen in parallel, after those APIs start.
      const preparedAudio = media?.prepareCallAudioFromGesture?.({ request: api, agentName });
      if (!preparedAudio) throw new Error('Call audio is unavailable in this browser.');
      // Document Picture-in-Picture is the browser's always-on-top call window.
      // Open it from the same Call gesture so it can float above other apps.
      window.HexiGridIncomingVoiceCall?.openFloatingCallFromGesture?.();
      const [, latest] = await Promise.all([preparedAudio, api('/api/desktop-bridge')]);
      const bridge = latest.bridge || {};
      if (bridge.enabled !== true) throw new Error('Computer access changed. Turn it on to call.');
      if (!media?.setKind) throw new Error('Call audio controls are unavailable in this browser.');
      media.setMicrophoneMuted?.(false);
      media.setVoicePlaybackMuted?.(false);
      const result = await api('/api/desktop-bridge/voice-call/start', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ linkId, video, approved: true, ...(transcriptRoomId ? { transcriptRoomId } : {}) }) });
      if (result.voiceCall?.linkId !== link.id) throw new Error('The call was not started for the selected agent.');
      startTranscript();
      if (video) window.HexiGridIncomingVoiceCall?.requestCameraOnAnswer?.(result.voiceCall.id);
      window.HexiGridIncomingVoiceCall?.update({ request: api, voiceCall: result.voiceCall, bridge: result.callBridge || bridge, media: media.state?.() || {} });
      setStatus(`${agentName} is being called. Waiting for them to answer…`);
      notify(`Calling ${agentName}…`);
    } catch (error) {
      const mediaAfter = media?.state?.() || {};
      if (!mediaBefore.microphone && mediaAfter.microphone) await Promise.resolve(media.stop?.('microphone', false)).catch(() => {});
      if (!mediaBefore.speaker && mediaAfter.speaker) await Promise.resolve(media.stop?.('speaker', false)).catch(() => {});
      setStatus(error.message || `Could not start a call with ${agentName}.`, true);
    } finally { callStartBusy = false; renderCallDirectory(); }
  }

  function selectedRoom() {
    const id = document.querySelector('#liveRoomSelect')?.value;
    return state.data?.rooms?.find((item) => item.id === id && !item.archived) || null;
  }

  function startTranscript(context = null) {
    // Chat history and saved transcripts stay on disk. Only the current conversation belongs in the next save.
    turnController?.abort();
    if (finishTurnVoice) {
      finishTurnVoice = null;
      window.HexiGridLiveVoice?.stop();
    }
    transcript = [];
    savedTranscript = null;
    setTranscriptContext(context);
    renderTranscript();
  }

  function setTranscriptContext(context) {
    transcriptContext = context && typeof context === 'object'
      ? { ...context, previousEntries: new Set(transcript.map(entry => entry.entryId)) } : null;
  }

  async function requestCallFromChat({ agentId, roomId, transcriptDestination = 'this-chat' } = {}) {
    if (directCall || callStartBusy) return;
    const agentItem = (state.data?.agents || []).find(item => item.id === agentId);
    if (!agentItem) throw new Error('This agent profile is no longer available.');
    const transcriptRoomId = transcriptDestination === 'this-chat' ? String(roomId || '') : '';
    if (transcriptDestination === 'this-chat') {
      const sourceRoom = state.data.rooms.find(room => room.id === transcriptRoomId && !room.archived && room.agentIds?.includes(agentId));
      if (!sourceRoom) throw new Error('This chat no longer includes this agent. Choose a new call chat instead.');
    }
    showView('live');
    renderSelectors();
    const agentSelect = document.querySelector('#liveAgentSelect');
    const roomSelect = document.querySelector('#liveRoomSelect');
    if (agentSelect) agentSelect.value = agentId;
    if (roomSelect && transcriptRoomId) roomSelect.value = transcriptRoomId;
    const links = callLinks().filter(item => item.agentId === agentId);
    const link = links.find(item => callReadiness(item).ready) || links[0];
    if (link) {
      const readiness = callReadiness(link);
      if (!readiness.ready) { setStatus(readiness.reason, true); return; }
      return startPairedVoiceCall(link.id, { transcriptRoomId });
    }
    if (directCallReadiness(agentItem).ready) return startDirectCall(agentId, { transcriptRoomId });
    if (['local-opencode', 'browser'].includes(agentItem.transport)) return openAgentModal(agentId, { section: agentItem.model && modelInfo(agentItem.model) ? 'calling' : 'model' });
    const context = {
      agentId,
      roomId: transcriptRoomId,
      destination: transcriptRoomId ? 'this-chat' : 'new-chat',
      sessionId: `call-session-${crypto.randomUUID()}`
    };
    startTranscript(context);
    const tools = document.querySelector('.call-tools-disclosure');
    if (tools) tools.open = true;
    if (window.HexiGridRealtime?.startFromChat) return window.HexiGridRealtime.startFromChat({ agentId, roomId: transcriptRoomId });
    setStatus(`${agentItem.name} is selected. Start a supported voice call from the Calls controls.`, true);
  }

  function setStatus(text, error = false) {
    const status = document.querySelector('#liveStatus');
    if (status) { status.textContent = text; status.classList.toggle('error', error); }
    const voiceStatus = document.querySelector('[data-chat-voice-status]');
    if (voiceStatus) { voiceStatus.textContent = text; voiceStatus.classList.toggle('error', error); }
    const hint = document.querySelector('#liveSupportHint');
    if (hint && error) hint.textContent = text;
  }

  function updatePrivacy(sharing = realtimeSharing) {
    realtimeSharing = sharing === true;
    const autoFrame = document.querySelector('#liveAutoFrame')?.checked === true;
    const badge = document.querySelector('#livePrivacyBadge');
    if (badge) badge.textContent = realtimeSharing ? 'LIVE FRAMES SHARED' : autoFrame ? 'FRAMES ON SEND' : pendingFrame ? 'FRAME ATTACHED' : 'PRIVATE PREVIEW';
    const hint = document.querySelector('#liveSupportHint');
    if (hint) hint.textContent = realtimeSharing
      ? 'Preview frames are being sent to the selected realtime provider. Uncheck Share live visual context to stop. Recording is separate and local.'
      : autoFrame ? 'A fresh preview frame will be sent with each message to the selected agent’s vision-capable connection. Uncheck the frame option to stop.'
      : pendingFrame ? 'One captured frame remains attached to your next message, even if the preview is off. Remove frame to keep it out of the message.'
      : 'These previews stay on this device. Attach a frame, enable frames with messages, or explicitly share live visual context to send images. Recording is separate and local.';
  }

  function renderSelectors() {
    if (!mounted || !state.data) return;
    const agentSelect = document.querySelector('#liveAgentSelect');
    const roomSelect = document.querySelector('#liveRoomSelect');
    if (!agentSelect || !roomSelect) return;
    const priorAgent = agentSelect.value || requestedAgentId || selectedAgent()?.id;
    const priorRoom = roomSelect.value || selectedRoom()?.id;
    agentSelect.innerHTML = state.data.agents.length ? state.data.agents.map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(agentListLabel(item))} · ${escapeHtml(item.accountLabel || 'Local profile')}</option>`).join('') : '<option value="">No agents connected yet</option>';
    const rooms = state.data.rooms.filter((item) => !item.archived);
    const pending = directCall && !directCall.roomId;
    const options = rooms.map(item => `<option value="${escapeHtml(item.id)}">${escapeHtml(callRoomDisplayName(item))}</option>`).join('');
    roomSelect.innerHTML = pending ? '<option value="">New call chat on first message</option>' + options
      : options || '<option value="">Create a room when you send</option>';
    if ([...agentSelect.options].some((option) => option.value === priorAgent)) agentSelect.value = priorAgent;
    if (pending) roomSelect.value = '';
    else if ([...roomSelect.options].some((option) => option.value === priorRoom)) roomSelect.value = priorRoom;
    const presence = document.querySelector('#liveAgentPresence');
    if (presence) presence.textContent = selectedAgent() ? agentListLabel(selectedAgent()) : 'Choose an agent';
    const modelStage = document.querySelector('#liveAvatarModel');
    if (modelStage) {
      const current = selectedAgent();
      modelStage.innerHTML = current?.avatarModel ? window.HexiGridAvatarViewer?.element(current.avatarModel.url, `${current.name} 3D avatar`, 'live-avatar-viewer', current.avatarModel.format) || '' : '';
      modelStage.hidden = !current?.avatarModel;
    }
    document.querySelector('#liveNoAgent')?.classList.toggle('hidden', Boolean(state.data.agents.length));
    renderCallDirectory();
    window.HexiGridLiveVoice?.render();
    window.HexiGridGeneratedVoice?.render();
  }

  function renderTranscript() {
    const root = document.querySelector('#liveTranscript');
    if (!root) return;
    root.innerHTML = transcript.map((entry) => `<li class="live-transcript-entry ${escapeHtml(entry.role)}"><div><strong>${escapeHtml(entry.speaker)}</strong><time>${escapeHtml(new Date(entry.createdAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))}</time></div><div class="live-transcript-content">${window.HexiGridDimensions?.renderMessage(entry.text, entry.role) ?? escapeHtml(entry.text)}</div></li>`).join('') || '<li class="empty-state">Your live transcript stays in this tab until you choose Save transcript.</li>';
    root.scrollTop = root.scrollHeight;
    const save = document.querySelector('#liveSaveTranscript');
    if (save) save.disabled = transcriptSaving || !transcript.length || savedTranscript === transcript ||
      Boolean(transcriptContext?.previousEntries.has(transcript.at(-1)?.entryId));
  }

  function renderSavedTranscripts() {
    const root = document.querySelector('#liveSavedTranscripts');
    if (!root) return;
    const records = state.data?.liveTranscripts || [];
    root.innerHTML = records.map((record) => `<article class="live-saved-row" data-saved-transcript-id="${escapeHtml(record.id)}" tabindex="-1"><div class="live-saved-row-main"><strong>${escapeHtml(record.title)}</strong><small>${escapeHtml(new Date(record.createdAt).toLocaleString())} · ${record.entries.length} lines</small><details class="live-saved-transcript" data-live-transcript-content data-transcript-id="${escapeHtml(record.id)}"><summary>Read saved transcript</summary><ol class="live-saved-transcript-lines" data-transcript-lines></ol></details></div><button class="ghost-button" type="button" data-live-action="delete-transcript" data-transcript-id="${escapeHtml(record.id)}">Delete</button></article>`).join('') || '<p class="microcopy">No saved transcripts yet. Saving is always a deliberate choice.</p>';
    for (const details of root.querySelectorAll('[data-live-transcript-content]')) details.addEventListener('toggle', () => {
      if (!details.open || details.dataset.loaded === 'true') return;
      const record = records.find((item) => item.id === details.dataset.transcriptId);
      const lines = details.querySelector('[data-transcript-lines]');
      if (!record || !lines) return;
      lines.innerHTML = record.entries.map((entry) => `<li class="live-saved-transcript-line ${escapeHtml(entry.role)}"><div><strong>${escapeHtml(entry.speaker)}</strong><time>${escapeHtml(new Date(entry.createdAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))}</time></div><p>${escapeHtml(entry.text)}</p></li>`).join('') || '<li class="microcopy">This transcript contains no saved lines.</li>';
      details.dataset.loaded = 'true';
    });
  }

  function openSavedTranscript(transcriptId) {
    const toolsDisclosure = document.querySelector('#view-live .call-tools-disclosure');
    if (toolsDisclosure) toolsDisclosure.open = true;
    const row = [...document.querySelectorAll('[data-saved-transcript-id]')]
      .find((item) => item.dataset.savedTranscriptId === transcriptId);
    if (!row) return false;
    const details = row.querySelector('[data-live-transcript-content]');
    if (details) details.open = true;
    row.scrollIntoView({ behavior: 'smooth', block: 'center' });
    details?.querySelector('summary')?.focus({ preventScroll: true });
    return true;
  }

  function setButtons() {
    const hasStream = Boolean(localStream);
    const hasScreen = Boolean(screenStream);
    const mic = document.querySelector('#liveMuteMic'); const camera = document.querySelector('#liveToggleCamera'); const start = document.querySelector('#liveStartMedia'); const share = document.querySelector('#liveShareScreen'); const frame = document.querySelector('#liveCaptureFrame');
    if (start) { start.disabled = hasStream || mediaPending; start.textContent = mediaPending ? 'Requesting camera + mic…' : 'Start camera + mic'; }
    if (mic) { mic.disabled = !hasStream; mic.textContent = localStream?.getAudioTracks()?.[0]?.enabled === false ? 'Unmute mic' : 'Mute mic'; }
    if (camera) { camera.disabled = !hasStream; camera.textContent = localStream?.getVideoTracks()?.[0]?.enabled === false ? 'Turn camera on' : 'Turn camera off'; }
    if (share) {
      const supported = Boolean(window.HexiGridAndroidScreen || navigator.mediaDevices?.getDisplayMedia);
      share.disabled = screenPending || !supported;
      share.hidden = Boolean(window.HexiGridAndroidProviderHttp && !supported);
      share.textContent = screenPending ? 'Choose a screen…' : hasScreen ? 'Stop screen preview' : 'Preview screen';
    }
    const screenHelp = document.querySelector('#liveAndroidScreenHelp');
    if (screenHelp) screenHelp.hidden = !share?.hidden;
    if (frame) frame.disabled = !hasStream && !hasScreen;
    const stop = document.querySelector('#liveStopMedia');
    if (stop) stop.disabled = !hasStream && !hasScreen && !mediaPending && !screenPending;
    updatePrivacy();
  }

  async function startMedia() {
    if (localStream || mediaPending) return;
    if (!navigator.mediaDevices?.getUserMedia) return setStatus('Camera and microphone are not available in this browser. Text chat still works.', true);
    const attempt = ++mediaAttempt;
    mediaPending = true; setButtons(); setStatus('Requesting camera and microphone. Stop media keeps the preview off.');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
      if (attempt !== mediaAttempt) { stream.getTracks().forEach(track => track.stop()); return; }
      localStream = stream;
      for (const track of stream.getTracks()) track.addEventListener('ended', () => {
        if (localStream !== stream) return;
        releasePreviews({ discardFrame: true });
        setStatus('Camera or microphone access ended. Start the preview again when ready.');
      }, { once: true });
      const video = document.querySelector('#liveLocalVideo');
      video.srcObject = localStream; video.hidden = false; document.querySelector('#liveMediaEmpty').hidden = true;
      setStatus('Camera and mic ready'); setButtons();
    } catch (error) { if (attempt === mediaAttempt) setStatus(error.name === 'NotAllowedError' ? 'Camera or microphone permission was declined. You can still use text and voice output.' : `Camera and microphone could not start: ${error.message}`, true); }
    finally { if (attempt === mediaAttempt) { mediaPending = false; setButtons(); } }
  }

  async function toggleScreen() {
    if (screenStream) return stopScreen();
    if (screenPending) return;
    const android = window.HexiGridAndroidScreen;
    if (!android && !navigator.mediaDevices?.getDisplayMedia) return setStatus('Screen sharing is not supported by this browser.', true);
    const attempt = ++screenAttempt;
    if (android) screenRequest = new AbortController();
    screenPending = true; setButtons();
    try {
      setStatus(android ? 'Choose what to preview in Android’s screen sharing dialog.'
        : 'Choose a window, tab, or screen in the browser dialog. Nothing is shared until you confirm.');
      const stream = await (android ? android.open({ signal: screenRequest.signal })
        : navigator.mediaDevices.getDisplayMedia({ video: true, audio: false }));
      if (attempt !== screenAttempt) { stream.getTracks().forEach(track => track.stop()); return; }
      screenStream = stream;
      const video = document.querySelector('#liveScreenVideo'); video.srcObject = screenStream; video.hidden = false;
      screenStream.getVideoTracks()[0].addEventListener('ended', () => {
        if (screenStream !== stream) return;
        clearFrame();
        stopScreen();
        setStatus('Screen access ended. Start the preview again when ready.');
      }, { once: true });
      setStatus(android ? 'Private screen preview is on.' : 'Screen share is on'); setButtons();
    } catch (error) {
      if (attempt !== screenAttempt) return;
      releaseScreen();
      setButtons();
      setStatus(error.name === 'NotAllowedError' ? 'Screen sharing was cancelled.' : `Screen sharing could not start: ${error.message}`, true);
    }
    finally { if (attempt === screenAttempt) { screenPending = false; setButtons(); } }
  }

  function stopVisualSharing() {
    const auto = document.querySelector('#liveAutoFrame');
    if (auto) auto.checked = false;
    window.HexiGridRealtime?.stopVisualSharing?.();
    updatePrivacy(false);
  }

  function releaseScreen() {
    ++screenAttempt; screenPending = false;
    const request = screenRequest; screenRequest = null;
    const stream = screenStream; screenStream = null;
    if (request) request.abort();
    else stream?.getTracks().forEach(track => track.stop());
    const video = document.querySelector('#liveScreenVideo'); if (video) { video.srcObject = null; video.hidden = true; }
  }

  function stopScreen() {
    window.HexiGridLiveRecording?.stop();
    releaseScreen();
    stopVisualSharing();
    setStatus(localStream ? 'Camera and mic ready' : 'Ready'); setButtons();
  }

  function releasePreviews({ discardFrame = false, keepScreenChooser = false } = {}) {
    const hadPreview = Boolean(localStream || screenStream || mediaPending || (screenPending && !keepScreenChooser));
    ++mediaAttempt; mediaPending = false;
    window.HexiGridLiveRecording?.stop();
    const stream = localStream; localStream = null;
    stream?.getTracks().forEach(track => track.stop());
    if (!keepScreenChooser) releaseScreen();
    const video = document.querySelector('#liveLocalVideo'); if (video) { video.srcObject = null; video.hidden = true; }
    const empty = document.querySelector('#liveMediaEmpty'); if (empty) empty.hidden = false;
    stopVisualSharing();
    if (discardFrame) clearFrame();
    setButtons();
    return hadPreview;
  }

  function stopMedia() {
    stopListening();
    releasePreviews();
    setStatus('Ready');
  }

  function closeWorkspaceMedia() {
    stopListening();
    turnController?.abort();
    finishTurnVoice = null;
    window.HexiGridLiveVoice?.closeFromChat?.();
    window.HexiGridGeneratedVoice?.closeCustom?.();
    window.HexiGridLiveVoice?.stop();
    window.HexiGridRealtime?.stop?.('');
    releasePreviews({ discardFrame: true });
    startTranscript();
    const input = document.querySelector('#liveMessageInput');
    if (input) input.value = '';
    return endDirectCall();
  }

  function toggleMic() { const track = localStream?.getAudioTracks()?.[0]; if (track) { track.enabled = !track.enabled; setButtons(); setStatus(track.enabled ? 'Mic on' : 'Mic muted'); } }
  function toggleCamera() { const track = localStream?.getVideoTracks()?.[0]; if (track) { track.enabled = !track.enabled; setButtons(); setStatus(track.enabled ? 'Camera on' : 'Camera off'); } }

  function activeMediaStream() {
    const tracks = [];
    const videoTrack = screenStream?.getVideoTracks()?.[0] || localStream?.getVideoTracks()?.[0];
    const audioTrack = localStream?.getAudioTracks()?.[0];
    if (videoTrack) tracks.push(videoTrack);
    if (audioTrack) tracks.push(audioTrack);
    return tracks.length ? new MediaStream(tracks) : null;
  }

  function clearFrame() {
    pendingFrame = '';
    const preview = document.querySelector('#liveFramePreview');
    if (preview) { preview.removeAttribute('src'); preview.hidden = true; }
    const clear = document.querySelector('#liveClearFrame'); if (clear) clear.hidden = true;
    const capture = document.querySelector('#liveCaptureFrame'); if (capture) capture.textContent = 'Attach current frame';
    updatePrivacy();
  }

  function frameFromPreview(maxDimension = 720, quality = .76) {
    const track = (screenStream || localStream)?.getVideoTracks()?.[0];
    if (!track || track.enabled === false || track.readyState === 'ended') return '';
    const video = screenStream ? document.querySelector('#liveScreenVideo') : document.querySelector('#liveLocalVideo');
    if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return '';
    const scale = Math.min(1, maxDimension / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    canvas.getContext('2d', { alpha: false }).drawImage(video, 0, 0, canvas.width, canvas.height);
    let frame = canvas.toDataURL('image/jpeg', quality);
    if (frame.length > 1400 * 1024) frame = canvas.toDataURL('image/jpeg', .55);
    return frame;
  }

  function captureFrame() {
    const frame = frameFromPreview();
    if (!frame) return setStatus('Wait for the preview to appear, then try again.', true);
    pendingFrame = frame;
    const preview = document.querySelector('#liveFramePreview'); if (preview) { preview.src = pendingFrame; preview.hidden = false; }
    const clear = document.querySelector('#liveClearFrame'); if (clear) clear.hidden = false;
    const capture = document.querySelector('#liveCaptureFrame'); if (capture) capture.textContent = 'Replace attached frame';
    setStatus('One still frame is attached to the next message.');
    updatePrivacy();
  }

  async function ensureRoom(agentItem, call) {
    if (call) {
      if (!call.roomId) {
        // Two submissions during the first POST must share this call's room.
        call.creatingRoom ??= createCallTranscriptRoom(agentItem);
        let created;
        try { created = await call.creatingRoom; }
        finally { call.creatingRoom = null; }
        if (directCall !== call) return null;
        call.roomId = created.id;
        saveAndroidCallSnapshot();
        renderSelectors();
        document.querySelector('#liveRoomSelect').value = created.id;
      }
      const destination = selectedRoom();
      if (destination?.id !== call.roomId || !destination.agentIds.includes(agentItem.id)) return null;
      return destination;
    }
    const room = selectedRoom();
    if (!room) {
      const response = await api('/api/rooms', { method: 'POST', body: JSON.stringify({ name: `Live · ${agentItem.name}`, description: 'A local live session created by HexiGrid.', agentIds: [agentItem.id] }) });
      state.data.rooms.push(response.room);
      renderSelectors();
      document.querySelector('#liveRoomSelect').value = response.room.id;
      return response.room;
    }
    if (room.agentIds.includes(agentItem.id)) return room;

    const revision = selectionRevision;
    const { id, name, memoryProjectId } = room;
    const { id: agentId, name: agentName } = agentItem;
    const members = [...room.agentIds];
    if (listeningRequested) stopListening();
    if (!await userConfirm(`Add ${agentName} to “${name}”?`,
      `Sending this message adds ${agentName} to the chat. The agent may receive earlier messages as context.`, 'Add and send')) return null;
    const current = selectedRoom();
    if (revision !== selectionRevision || current?.id !== id || current.name !== name ||
        current.memoryProjectId !== memoryProjectId || current.agentIds.length !== members.length ||
        members.some((member, i) => member !== current.agentIds[i]) ||
        selectedAgent()?.id !== agentId || selectedAgent()?.name !== agentName) return null;
    // Both runtimes add the selected agent when saving the message, preserving other members.
    return current;
  }

  async function sendToAgent(content, input) {
    const agentItem = selectedAgent();
    if (!agentItem) return setStatus('Add an agent first, then start a live session.', true);
    const message = String(content || '').trim(); if (!message) return;
    const autoFrame = document.querySelector('#liveAutoFrame')?.checked;
    const turnFrame = autoFrame ? frameFromPreview() : pendingFrame;
    if (autoFrame && !turnFrame) return setStatus('Message not sent. Wait for a fresh preview or turn off automatic frames.', true);
    if (turnFrame && isLinkedRoomAgent(agentItem)) {
      return setStatus('Message not sent. Paired chat accepts text only. Remove the frame or turn off automatic frames.', true);
    }
    const activeCall = directCall?.agentId === agentItem.id ? directCall : null;
    if (activeCall) { activeCall.waiting = true; stopListening(); renderCallDirectory(); }
    if (turnController) turnController.abort();
    if (finishTurnVoice) {
      finishTurnVoice = null;
      window.HexiGridLiveVoice?.stop();
    }
    const turn = new AbortController();
    turnController = turn;
    const stagedFrame = pendingFrame;
    const current = () => turnController === turn && (!activeCall || directCall === activeCall);
    let resumed = false;
    const resume = () => {
      if (resumed || !activeCall || directCall !== activeCall || turn.signal.aborted) return;
      resumed = true;
      activeCall.waiting = false;
      renderCallDirectory();
      if (!activeCall.muted && (document.visibilityState === 'visible' || callCanContinueInBackground())) startListening();
    };
    try {
      const room = await ensureRoom(agentItem, activeCall);
      turn.signal.throwIfAborted();
      if (!room || (input && input.value !== content)) {
        resume();
        return setStatus('Message not sent. Review the selected agent and chat before trying again.');
      }
      const model = modelInfo(agentItem.model);
      if (turnFrame && model?.browser) throw new Error('Message not sent. This on-device model connection accepts text only. Choose a vision-capable API model to attach a frame.');
      if (input) input.value = '';
      addEntry('user', message, null, 'You');
      setStatus(`${agentItem.name} is thinking…`);
      let response = await api(`/api/rooms/${room.id}/messages/user`, { method: 'POST', signal: turn.signal, body: JSON.stringify({ content: message, agentIds: [agentItem.id], expectedMemoryProjectId: room.memoryProjectId || null }) });
      turn.signal.throwIfAborted();
      Object.assign(room, response.room);
      const latestUser = room.messages.findLast(item => item.role === 'user');
      const parentMessageId = response.ownerMessageId || latestUser?.id;
      if (!parentMessageId || latestUser?.id !== parentMessageId ||
          (!response.ownerMessageId && latestUser.content !== message)) {
        throw new Error('The chat changed before the call reply started. Send your request again.');
      }
      const trace = { roomId: room.id, parentMessageId, turnRequestId: crypto.randomUUID() };
      const previousReplies = new Set(room.messages.map(item => item.id));
      if (model?.browser) {
        const generated = await window.HexiGridBrowserChat.completeTurn({ agent: agentItem, room, settings: state.data.settings, memories: state.data.memories, model, modelId: model.remoteModel, ...trace, signal: turn.signal, spokenReply: Boolean(activeCall && !model.androidApp) });
        turn.signal.throwIfAborted();
        response = await api(`/api/rooms/${room.id}/messages/browser`, { method: 'POST', signal: turn.signal, body: JSON.stringify({ agentId: agentItem.id, content: generated.content, inputTokens: generated.inputTokens, outputTokens: generated.outputTokens, inputText: message, outputText: generated.content, usageReservationId: generated.usageReservationId, workspaceContextTag: generated.workspaceContextTag, elapsedMs: generated.elapsedMs, ...trace }) });
      } else {
        response = await api(`/api/rooms/${room.id}/messages`, { method: 'POST', signal: turn.signal, body: JSON.stringify({ agentIds: [agentItem.id], includeUserMessage: false, approved: false, imageDataUrl: turnFrame, parentMessageId, requestId: trace.turnRequestId }) });
      }
      turn.signal.throwIfAborted();
      Object.assign(room, response.room);
      const replies = response.replies ?? (response.message ? [response.message] : room.messages);
      const reply = replies.findLast(item => (item.role === 'agent' || item.delivery === 'failed') &&
        item.agentId === agentItem.id && (!item.turnRequestId || item.turnRequestId === trace.turnRequestId) && !previousReplies.has(item.id));
      if (reply?.delivery === 'failed') throw new Error(reply.content || 'The agent could not reply. Check its connection and try again.');
      let speaking = false;
      if (reply) {
        addEntry('agent', reply.content, agentItem.id, agentItem.name);
        const spokenText = window.HexiGridDimensions?.spokenText(reply.content) ?? reply.content;
        const finish = () => {
          if (finishTurnVoice !== finish) return;
          finishTurnVoice = null;
          resume();
        };
        finishTurnVoice = finish;
        speaking = Boolean(window.HexiGridLiveVoice?.speak(spokenText, agentItem, { onDone: finish }));
        if (!speaking) finish();
      }
      if (!speaking) resume();
      if (pendingFrame === stagedFrame) clearFrame();
      if (current() && !speaking) setStatus('Ready');
      if (typeof renderAll === 'function') renderAll({ preserveCommunication: true });
    } catch (error) {
      if (!current() || turn.signal.aborted) return;
      if (error.name === 'AbortError') { resume(); return setStatus('Response cancelled. The text already received remains in the transcript.'); }
      addEntry('system', error.message, agentItem.id, 'HexiGrid'); setStatus(error.message, true);
      resume();
    } finally { if (turnController === turn) turnController = null; }
  }

  function stopListening() {
    ++recognitionAttempt;
    const previous = recognition;
    recognition = null; recognitionActive = false; listeningRequested = false;
    try { previous?.abort(); } catch { /* An already-ended recognizer needs no cleanup. */ }
    const button = document.querySelector('#liveListen');
    if (button) button.textContent = 'Start listening';
  }

  function startListening() {
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) return setStatus('Live speech recognition is not available in this browser. Use the message box instead.', true);
    if (recognitionActive || listeningRequested) { stopListening(); setStatus('Dictation stopped.'); return; }
    const instance = new Recognition();
    const remote = document.querySelector('#liveRemoteSpeech')?.checked === true;
    if (!remote && !('processLocally' in instance))
      return setStatus('On-device dictation is unavailable in this browser. Use text, or explicitly allow browser-service transcription below.', true);
    if ('processLocally' in instance) instance.processLocally = !remote;
    const agentId = selectedAgent()?.id, roomId = selectedRoom()?.id;
    const ownerCall = directCall?.agentId === agentId ? directCall : null;
    instance.hexigridCallAgent = ownerCall ? selectedAgent()?.name || 'Agent' : '';
    instance.hexigridCallSessionId = ownerCall?.sessionId;
    const attempt = ++recognitionAttempt;
    recognition = instance;
    const current = () => recognition === instance && attempt === recognitionAttempt
      && selectedAgent()?.id === agentId && selectedRoom()?.id === roomId
      && (!remote || document.querySelector('#liveRemoteSpeech')?.checked === true);
    listeningRequested = true;
    instance.continuous = true; instance.interimResults = true; instance.lang = navigator.language || 'en-US';
    let finalText = '', failed = false;
    instance.onstart = () => { if (!current()) { try { instance.abort(); } catch {} return; } recognitionActive = true; setStatus(remote ? 'Listening · browser-service transcription allowed' : 'Listening · on-device transcription'); document.querySelector('#liveListen').textContent = 'Stop listening'; };
    instance.onresult = (event) => {
      if (!current() || !listeningRequested || ownerCall?.muted || (ownerCall && directCall !== ownerCall)) return;
      let interim = '';
      for (let index = event.resultIndex; index < event.results.length; index += 1) { const text = event.results[index][0].transcript; if (event.results[index].isFinal) finalText += ` ${text}`; else interim += text; }
      document.querySelector('#liveInterim').textContent = interim ? `Hearing: ${interim}` : '';
      if (finalText.trim()) {
        const raw = finalText.trim(); finalText = '';
        const wakeEnabled = document.querySelector('#liveWakeWordEnabled')?.checked;
        const wakeWord = document.querySelector('#liveWakeWord')?.value.trim().toLowerCase();
        if (wakeEnabled && wakeWord) {
          const phrase = raw.toLowerCase(); const wakeIndex = phrase.indexOf(wakeWord);
          if (wakeIndex < 0) { document.querySelector('#liveInterim').textContent = `Waiting for “${wakeWord}”…`; return; }
          const message = raw.slice(wakeIndex + wakeWord.length).trim();
          if (message) sendToAgent(message); else document.querySelector('#liveInterim').textContent = 'Wake word heard. What should I send?';
        } else sendToAgent(raw);
      }
    };
    instance.onerror = (event) => {
      if (!current()) return;
      failed = true; listeningRequested = false;
      if (directCall?.agentId === agentId) {
        directCall.muted = true;
        updateAndroidCallMute();
        renderCallDirectory();
      }
      setStatus(event.error === 'language-not-supported'
        ? 'Local speech support for this language is unavailable. Use text, or explicitly allow browser-service transcription.'
        : `Speech recognition stopped: ${event.error || 'browser error'}. Your message box remains available.`, true);
    };
    instance.onbackgroundunsupported = () => {
      if (!current()) return;
      setStatus('This Android version can call while HexiGrid is open; background calls need Android 11 or later.');
    };
    instance.onend = () => {
      if (!current()) return;
      recognitionActive = false;
      if (listeningRequested && (document.visibilityState === 'visible' || callCanContinueInBackground())) {
        setTimeout(() => { if (!current() || !listeningRequested) return; try { instance.start(); } catch { listeningRequested = false; setStatus('Dictation could not resume. Start listening again or use text.', true); } }, 250);
        return;
      }
      document.querySelector('#liveListen').textContent = 'Start listening'; if (!turnController && !failed) setStatus('Ready');
    };
    try { instance.start(); }
    catch { stopListening(); setStatus('Dictation could not start. Use text or check browser speech permissions.', true); }
  }

  function stopReply() {
    window.HexiGridLiveVoice?.stop();
    finishTurnVoice?.();
    setStatus(turnController ? 'Voice stopped. The agent is still finishing the written reply.' : 'Voice stopped. The full text stays in the transcript.');
  }

  async function saveTranscript() {
    if (transcriptSaving || savedTranscript === transcript) return;
    const snapshot = transcript;
    const context = transcriptContext;
    const entries = context ? snapshot.filter(entry => !context.previousEntries.has(entry.entryId)) : snapshot;
    if (!entries.length) return setStatus('There is no transcript to save yet.', true);
    const agentItem = context ? state.data.agents.find(item => item.id === context.agentId) : selectedAgent();
    let room = selectedRoom();
    let filedInChat = false;
    transcriptSaving = true;
    renderTranscript();
    try {
      if (context) {
        if (!agentItem) throw new Error('The call transcript cannot be filed because its agent profile was removed.');
        if (context.destination === 'new-chat' && !context.roomId) {
          room = await createCallTranscriptRoom(agentItem);
          context.roomId = room.id;
          renderSelectors();
        } else {
          room = state.data.rooms.find(item => item.id === context.roomId && !item.archived && item.agentIds?.includes(agentItem.id));
          if (!room) throw new Error('The selected chat is no longer available. Choose a new call chat.');
        }
        const filed = await api(`/api/rooms/${encodeURIComponent(room.id)}/call-transcripts`, { method: 'POST', body: JSON.stringify({ sessionId: context.sessionId, agentId: agentItem.id, entries }) });
        filedInChat = true;
        const index = state.data.rooms.findIndex(item => item.id === filed.room.id);
        if (index >= 0) state.data.rooms[index] = filed.room;
      }
      const payload = { title: `Live session · ${agentItem?.name || 'HexiGrid'}`, agentId: agentItem?.id || null, roomId: room?.id || null, entries,
        ...(context ? { callSessionId: context.sessionId } : {}) };
      const response = await api('/api/live/transcripts', { method: 'POST', body: JSON.stringify(payload) });
      if (response.transcript) state.data.liveTranscripts = [response.transcript, ...(state.data.liveTranscripts || []).filter(item => item.id !== response.transcript.id)];
      renderSavedTranscripts();
      window.dispatchEvent(new CustomEvent('hexigrid:saved-transcripts-changed'));
      if (transcriptContext === context) savedTranscript = snapshot;
      if (transcriptContext === context && transcript === snapshot) {
        setStatus(filedInChat ? 'Transcript saved in Chat and in saved call history.' : 'Transcript saved locally.');
      }
      notify(filedInChat ? `Call transcript saved in ${room.name} and call history.` : 'Transcript saved locally.');
    } catch (error) {
      const message = filedInChat ? `Saved in Chat. Call history could not be saved: ${error.message} Retry Save transcript.`
        : `Transcript could not be saved: ${error.message} The transcript is still in this session.`;
      if (transcriptContext === context) setStatus(message, true);
      else notify(message, true);
    } finally { transcriptSaving = false; renderTranscript(); }
  }

  async function deleteTranscript(transcriptId) {
    try {
      await api(`/api/live/transcripts/${transcriptId}`, { method: 'DELETE' });
      state.data.liveTranscripts = (state.data.liveTranscripts || []).filter((item) => item.id !== transcriptId);
      window.dispatchEvent(new CustomEvent('hexigrid:saved-transcripts-changed'));
      renderSavedTranscripts(); notify('Saved transcript deleted.');
    } catch (error) { notify(error.message, true); }
  }

  function clearTranscript() { transcript = []; renderTranscript(); setStatus('Transcript cleared from this live session.'); }

  function mount() {
    if (mounted) return;
    const main = document.querySelector('.main-content'); if (!main) return;
    const section = document.createElement('section'); section.id = 'view-live'; section.className = 'view'; section.innerHTML = `
      <div class="page-intro"><div><div class="eyebrow">CALLS</div><h2>Calls &amp; phonebook</h2></div><span id="liveStatus" class="status-badge">Ready</span></div>
      <section class="panel call-directory" aria-labelledby="callDirectoryTitle"><header class="module-header"><div><div class="eyebrow">AGENT PHONEBOOK</div><h3 id="callDirectoryTitle" tabindex="-1">Your agents</h3></div><span class="status-badge">CALL FROM HERE OR CHAT</span></header><p class="panel-copy">Call one agent at a time, then add other paired agents on hold. Open an agent profile from their name; Remove only hides a contact here and does not disconnect its Link.</p><ul id="callDirectoryList" class="call-directory__list" aria-live="polite"><li class="call-directory__empty">Loading agents…</li></ul><details id="removedCallContacts" class="removed-call-contacts" hidden><summary id="removedCallContactsTitle">Removed contacts</summary><ul id="removedCallContactsList"></ul></details></section>
      <details class="call-tools-disclosure"><summary><span>Advanced tools · previews and provider experiments</span><span class="status-badge">OPTIONAL</span></summary><p class="panel-copy">Paired calls use the call dock. Calls with a local agent use the live conversation below. Call transcripts are saved in Chat on this device. These optional tools are for local camera and screen previews, a separate text conversation, voice previews, or direct provider-realtime experiments.</p><div class="call-tools-disclosure__body"><div class="live-layout">
        <section class="panel live-stage"><header class="module-header"><div><div class="eyebrow">PRIVATE PREVIEW</div><h3>Camera and screen</h3></div><span class="status-badge" id="livePrivacyBadge">LOCAL ONLY</span></header><div class="live-video-stage"><div id="liveMediaEmpty" class="live-media-empty"><span class="live-core">◈</span><strong>Camera is off</strong><p>Press Start camera + mic when you are ready. The browser will ask for permission.</p></div><div id="liveAvatarModel" class="live-avatar-model" hidden></div><video id="liveLocalVideo" class="live-video" autoplay muted playsinline hidden></video><video id="liveScreenVideo" class="live-screen-video" autoplay muted playsinline hidden></video><div class="live-agent-presence"><span class="presence-wave"><i></i><i></i><i></i></span><strong id="liveAgentPresence">Choose an agent</strong><small>Agent replies appear as text and can be read aloud by this browser.</small></div></div><div class="live-controls"><button class="primary-button" id="liveStartMedia" type="button" data-live-action="start-media">Start camera + mic</button><button class="secondary-button" id="liveMuteMic" type="button" data-live-action="mute" disabled>Mute mic</button><button class="secondary-button" id="liveToggleCamera" type="button" data-live-action="camera" disabled>Turn camera off</button><button class="secondary-button" id="liveShareScreen" type="button" data-live-action="screen">Preview screen</button><button class="ghost-button" id="liveStopMedia" type="button" data-live-action="stop-media" disabled>Stop media</button></div><div id="liveRecordingControls" class="live-recording-controls"></div><p id="liveSupportHint" class="microcopy">The agent cannot see this preview. Nothing records automatically; recording requires a separate click and saves directly to your device.</p></section>
        <section class="panel live-conversation"><header class="module-header"><div><div class="eyebrow">ONE RESPONDER AT A TIME</div><h3>Live conversation</h3></div><span class="status-badge">TEXT + VOICE</span></header><div class="live-selectors"><label>Agent<select id="liveAgentSelect"></select></label><label>Room<select id="liveRoomSelect"></select></label></div><div class="live-wake-controls"><label class="checkbox-control"><input id="liveWakeWordEnabled" type="checkbox"> Wait for a wake phrase</label><label>Wake phrase<input id="liveWakeWord" maxlength="80" placeholder="Optional, e.g. hey grid"></label></div><p id="liveNoAgent" class="empty-state hidden">Add an agent in Agents first. This view will populate automatically.</p><ol id="liveTranscript" class="live-transcript"></ol><p id="liveInterim" class="live-interim" aria-live="polite"></p><label class="check-line"><input id="liveRemoteSpeech" type="checkbox"/>Allow browser-service transcription</label><p class="microcopy">Dictation uses on-device processing by default. Enabling this option permits your browser to send microphone audio to its speech service. Recognized text goes to the selected agent. Changing the agent, room, or this option stops dictation.</p><form id="liveMessageForm" class="live-composer"><textarea id="liveMessageInput" rows="3" placeholder="Type a message, or start listening…"></textarea><div><button class="primary-button" type="submit">Send to agent</button><button class="secondary-button" id="liveListen" type="button" data-live-action="listen">Start listening</button><button class="ghost-button" id="liveStopReply" type="button" data-live-action="stop-reply">Stop voice</button></div></form><div class="live-record-actions"><button class="secondary-button" id="liveSaveTranscript" type="button" data-live-action="save-transcript" disabled>Save transcript</button><button class="ghost-button" type="button" data-live-action="clear-transcript">Clear this session</button></div><div id="liveSavedTranscripts" class="live-saved-transcripts"></div></section>
      </div>
      <section class="panel live-voice-panel"><header class="module-header"><div><div class="eyebrow">VOICE PREVIEW</div><h3>Choose how this agent sounds</h3></div><span class="status-badge">DEVICE VOICE</span></header><p class="panel-copy">Choose a device voice, try the samples, and save your choice for this agent.</p><div id="expressiveVoiceControls" class="live-voice-actions" hidden><button class="secondary-button" type="button" data-live-voice-action="install-expressive">Download expressive voices</button><button class="ghost-button" type="button" data-live-voice-action="discard-expressive" hidden>Discard partial download</button><span class="microcopy">207 MB once on this device. Voice generation works offline after download.</span><p id="expressiveVoiceStatus" role="status" aria-live="polite"></p></div><div class="live-voice-controls"><label>Voice<select id="liveVoiceSelect"></select></label><label>Rate<input id="liveVoiceRate" type="range" min="0.5" max="2" step="0.01" value="1"></label><label>Pitch<input id="liveVoicePitch" type="range" min="0" max="2" step="0.01" value="1"></label><label>Volume<input id="liveVoiceVolume" type="range" min="0.1" max="1" step="0.01" value="0.72"></label></div><div class="live-voice-actions"><button class="secondary-button" type="button" data-live-voice-action="preview" data-preview="0">Greeting</button><button class="secondary-button" type="button" data-live-voice-action="preview" data-preview="1">Reassuring</button><button class="secondary-button" type="button" data-live-voice-action="preview" data-preview="2">Surprised</button><button class="primary-button" type="button" data-live-voice-action="save">Save voice</button><button class="ghost-button" type="button" data-live-voice-action="stop">Stop preview</button></div><p id="liveVoiceSupport" class="microcopy">Checking this browser’s speech voices…</p><p id="liveVoiceValue" class="microcopy">1.00× · pitch 1.00</p></section></div></details>`;
    if (window.HexiGridAndroidProviderHttp) {
      const help = section.querySelector('.call-directory .panel-copy');
      if (help) help.textContent = window.HexiGridAndroidCall
        ? 'On Android 11 and newer, you can switch apps during a call. Keep the HexiGrid call notification to mute or hang up. Older Android versions need HexiGrid open.'
        : 'Choose an agent to call. Your conversation is saved as text in Chat.';
      section.querySelector('.live-controls')?.insertAdjacentHTML('afterend',
        '<p id="liveAndroidScreenHelp" class="microcopy" hidden>Screen preview is unavailable on this Android device.</p>');
      const tools = section.querySelector('.call-tools-disclosure');
      tools?.addEventListener('toggle', () => { if (!tools.open) releasePreviews({ discardFrame: true }); });
    }
    section.querySelector('.live-controls')?.insertAdjacentHTML('beforeend', '<button class="secondary-button" id="liveCaptureFrame" type="button" data-live-action="capture-frame" disabled>Attach current frame</button>');
    section.querySelector('#liveRecordingControls')?.insertAdjacentHTML('beforebegin', '<div id="liveFrameAttachment" class="live-frame-attachment"><img id="liveFramePreview" alt="Frame attached to the next agent message" hidden><button class="ghost-button" id="liveClearFrame" type="button" data-live-action="clear-frame" hidden>Remove frame</button></div>');
    section.querySelector('#liveRecordingControls')?.insertAdjacentHTML('beforebegin', '<label class="checkbox-control live-auto-frame"><input id="liveAutoFrame" type="checkbox"> Include one fresh frame with every message</label>');
    const support = section.querySelector('#liveSupportHint');
    if (support) updatePrivacy();
    main.append(section);
    mounted = true;
    renderSelectors(); renderTranscript(); renderSavedTranscripts(); setButtons();
  }

  function bind() {
    document.addEventListener('change', async (event) => {
      const select = event.target.closest('[data-call-voice]');
      if (!select) return;
      const agent = state.data?.agents?.find(item => item.id === select.dataset.callVoice);
      if (!agent) return;
      if (select.value === '__provider__') return;
      try {
        const paired = callLinks().some(link => link.agentId === agent.id);
        const voiceProfile = { ...agent.voiceProfile, engine: paired && !select.value ? 'agent' : 'browser', voiceName: select.value };
        const result = await api(`/api/agents/${agent.id}`, { method: 'PATCH', body: JSON.stringify({ voiceProfile }) });
        Object.assign(agent, result.agent);
        document.dispatchEvent(new CustomEvent('hexigrid-agent-voice-changed', { detail: { agentId: agent.id } }));
        notify(`Reply voice saved for ${agent.name}.`);
      } catch (error) { setStatus(error.message, true); renderCallDirectory(); }
    });
    (window.HexiGridAndroidVoice?.engine || window.speechSynthesis)?.addEventListener?.('voiceschanged', renderCallDirectory);
    window.addEventListener?.('hexigrid:expressive-voices-changed', renderCallDirectory);
    document.addEventListener('click', (event) => {
      const setup = event.target.closest('[data-call-setup]');
      if (setup) {
        const agent = (state.data?.agents || []).find(item => item.id === setup.dataset.callSetup);
        if (agent) openAgentModal(agent.id, { section: ['local-opencode', 'browser'].includes(agent.transport) && !modelInfo(agent.model) ? 'model' : 'calling' });
        return;
      }
      const directButton = event.target.closest('[data-direct-call], [data-direct-end], [data-direct-mute]');
      if (directButton) {
        if (directButton.hasAttribute('data-direct-end')) endDirectCall();
        else if (directButton.hasAttribute('data-direct-mute')) toggleDirectMute();
        else void startDirectCall(directButton.dataset.directCall);
        return;
      }
      const contactButton = event.target.closest('[data-call-hide], [data-call-restore]');
      if (contactButton) { void setContactVisibility(contactButton.dataset.callHide || contactButton.dataset.callRestore, Boolean(contactButton.dataset.callRestore)); return; }
      const callButton = event.target.closest('[data-call-start]');
      if (callButton) return void startPairedVoiceCall(callButton.dataset.callStart, { video: callButton.dataset.callVideo === 'true' });
      const button = event.target.closest('[data-live-action]'); if (!button) return;
      const action = button.dataset.liveAction;
      if (action === 'start-media') startMedia();
      if (action === 'mute') toggleMic();
      if (action === 'camera') toggleCamera();
      if (action === 'screen') toggleScreen();
      if (action === 'capture-frame') captureFrame();
      if (action === 'clear-frame') { clearFrame(); setStatus('Attached frame removed.'); }
      if (action === 'stop-media') stopMedia();
      if (action === 'listen') startListening();
      if (action === 'stop-reply') stopReply();
      if (action === 'save-transcript') saveTranscript();
      if (action === 'clear-transcript') clearTranscript();
      if (action === 'delete-transcript') deleteTranscript(button.dataset.transcriptId);
    });
    document.addEventListener('submit', (event) => {
      if (event.target.id !== 'liveMessageForm') return;
      event.preventDefault();
      const input = document.querySelector('#liveMessageInput');
      void sendToAgent(input.value, input);
    });
    document.addEventListener('change', (event) => {
      if (event.target.matches('#liveAgentSelect, #liveRoomSelect, #liveRemoteSpeech')) {
        if (event.target.matches('#liveAgentSelect, #liveRoomSelect')) {
          ++selectionRevision;
          if (directCall) endDirectCall();
          startTranscript();
        }
        const listening = recognitionActive || listeningRequested;
        stopListening();
        if (listening) setStatus('Dictation stopped. Start listening again with the new selection.');
      }
      if (event.target.matches('#liveAgentSelect')) {
        clearFrame(); const autoFrame = document.querySelector('#liveAutoFrame'); if (autoFrame) autoFrame.checked = false;
        renderSelectors(); document.querySelector('#liveAgentPresence').textContent = selectedAgent() ? agentListLabel(selectedAgent()) : 'Choose an agent';
      }
      if (event.target.matches('#liveAgentSelect, #liveAutoFrame')) updatePrivacy();
    });
    document.addEventListener('visibilitychange', async () => {
      if (document.hidden) {
        const stoppedPreview = window.HexiGridAndroidProviderHttp && releasePreviews({
          discardFrame: true,
          keepScreenChooser: Boolean(screenPending && screenRequest && !screenStream),
        });
        if (directCall && callCanContinueInBackground()) {
          directCall.background = true; renderCallDirectory();
          setStatus('Call continues in the background. Use the HexiGrid call notification to mute or end it.');
        } else {
          if (directCall) { directCall.background = true; renderCallDirectory(); setStatus('Call paused while HexiGrid is in the background.'); }
          else if (stoppedPreview) setStatus('Preview stopped while HexiGrid was in the background.');
          if (recognitionActive || listeningRequested) stopListening();
        }
      } else if (directCall?.background) {
        const call = directCall;
        if (callCanContinueInBackground()) {
          const latest = await window.HexiGridAndroidCall.status().catch(() => null);
          if (directCall !== call || document.hidden) return;
          if (!latest?.active || latest.sessionId !== call.sessionId) { endDirectCall({ serviceEnded: Boolean(latest) }); return; }
          call.muted = latest.muted === true;
          if (call.muted && (recognitionActive || listeningRequested)) stopListening();
        }
        directCall.background = false; renderCallDirectory();
        if (!directCall.muted && !directCall.waiting && !recognitionActive && !listeningRequested) startListening();
      }
    });
    window.addEventListener('hexigrid:view-change', event => {
      if (event.detail?.view === 'live') {
        renderSelectors();
        renderSavedTranscripts();
      }
      if (window.HexiGridAndroidProviderHttp && event.detail?.previousView === 'live' && event.detail.view !== 'live') {
        releasePreviews({ discardFrame: true });
      }
    });
    window.addEventListener('hexigrid:android-call-action', event => {
      const action = event.detail?.action;
      if (!directCall || !directCall.sessionId || event.detail?.sessionId !== directCall.sessionId) return;
      if (action === 'end') { endDirectCall({ serviceEnded: true }); return; }
      if (action !== 'mute') return;
      const muted = event.detail?.muted === true;
      const changed = directCall.muted !== muted;
      directCall.muted = muted;
      if (directCall.muted) stopListening();
      else if (!directCall.waiting && !recognitionActive && !listeningRequested) startListening();
      renderCallDirectory();
      if (changed) setStatus(directCall.muted ? 'Microphone muted · call active.' : 'Microphone on · call active.');
    });
    window.addEventListener('beforeunload', () => {
      if (directCall) {
        if (callCanContinueInBackground()) { stopListening(); turnController?.abort(); }
        else endDirectCall();
      }
      stopMedia(); window.HexiGridLiveVoice?.stop();
    });
  }

  window.addEventListener('hexigrid:rendered', () => {
    if (!mounted) mount();
    else if (!state.activeView || state.activeView === 'live') { renderSelectors(); renderSavedTranscripts(); }
    void restoreAndroidCallAfterReload();
  });
  function editCallAvatar(linkId) {
    const item = agentForLink(linkId);
    if (!item) return;
    window.focus();
    openAgentModal(item.id, { section: 'appearance' });
  }
  window.HexiGridLiveCall = Object.freeze({ callingEnabled, selectedAgent, selectedRoom, agentForLink, nameForLink, setStatus, renderSelectors, renderCallDirectory, setContactVisibility, activeMediaStream, addEntry, frameFromPreview, updatePrivacy, editCallAvatar, openSavedTranscript, requestCallFromChat, startTranscript, setTranscriptContext, closeWorkspaceMedia, activeCall: () => Boolean(directCall || callStartBusy || window.HexiGridIncomingVoiceCall?.hasLiveCall?.()) });
  bind();
  setTimeout(mount, 0);
})();
