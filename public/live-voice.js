(() => {
  const speech = () => window.speechSynthesis;
  let available = [];
  let speechAttempt = 0;
  let chatVoiceAgentId = '';
  let closeChatVoice = null;

  function selectedAgent() {
    return chatVoiceAgentId ? state.data?.agents?.find(agent => agent.id === chatVoiceAgentId) : window.HexiGridLiveCall?.selectedAgent?.();
  }

  function openFromChat(agentId, trigger, { custom = false } = {}) {
    const agent = state.data?.agents?.find(item => item.id === agentId);
    const panel = document.querySelector('.live-voice-panel');
    if (!agent || !panel) return;
    if (window.HexiGridLiveCall?.activeCall?.()) return notify('End the current call before previewing a voice.', true);
    if (chatVoiceAgentId) return;
    chatVoiceAgentId = agentId;
    const anchor = document.createComment('voice panel');
    panel.before(anchor);
    const dialog = document.createElement('div');
    dialog.className = 'modal-backdrop chat-voice-backdrop';
    dialog.innerHTML = '<section class="modal chat-voice-dialog" role="dialog" aria-modal="true" aria-labelledby="chatVoiceTitle"><header class="modal-head"><h2 id="chatVoiceTitle"></h2><button type="button" class="secondary-button" data-close-chat-voice>Done</button></header><p data-chat-voice-status role="status" aria-live="polite"></p></section>';
    const surface = dialog.firstElementChild;
    dialog.querySelector('h2').textContent = `Voice for ${agent.name}`;
    const done = dialog.querySelector('[data-close-chat-voice]');
    surface.append(panel);
    document.body.append(dialog);
    window.HexiGridInertScopes?.set('chat-voice', true, [dialog, document.getElementById('hexigridModal')]);
    function close() {
      closeChatVoice = null;
      stop();
      window.HexiGridGeneratedVoice?.closeCustom?.();
      anchor.replaceWith(panel);
      dialog.remove();
      chatVoiceAgentId = '';
      window.HexiGridInertScopes?.set('chat-voice', false);
      render();
      window.HexiGridGeneratedVoice?.render?.();
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    }
    closeChatVoice = close;
    done.addEventListener('click', close);
    dialog.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.stopPropagation(); event.preventDefault(); close(); return; }
      if (event.key !== 'Tab') return;
      const controls = [...surface.querySelectorAll('button,select,input,textarea,summary')].filter(item => !item.disabled && item.getClientRects().length);
      const first = controls[0], last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    });
    render();
    window.HexiGridGeneratedVoice?.mount?.();
    window.HexiGridGeneratedVoice?.render?.();
    if (custom) window.HexiGridGeneratedVoice?.openCustom?.();
    else done.focus();
  }

  function localVoices() {
    return supported() ? speech().getVoices().filter((voice) => voice?.name && voice.localService === true)
      .sort((a, b) => `${a.lang} ${a.name}`.localeCompare(`${b.lang} ${b.name}`)) : [];
  }

  function supported() {
    const engine = speech();
    return Boolean(engine && typeof engine.speak === 'function' && typeof engine.cancel === 'function' && typeof window.SpeechSynthesisUtterance === 'function');
  }

  function refreshVoices() {
    available = localVoices();
    const select = document.querySelector('#liveVoiceSelect');
    if (!select) return;
    const agent = selectedAgent();
    const selected = agent?.voiceProfile?.voiceName || '';
    const expressive = window.HexiGridExpressiveVoice;
    const presets = expressive?.options() || [];
    const missing = selected && !available.some(voice => voice.name === selected) && !presets.some(voice => voice.name === selected);
    const presetOptions = presets.map(voice => `<option value="${escapeHtml(voice.name)}">${escapeHtml(voice.label)}</option>`).join('');
    const systemOptions = available.map(voice => `<option value="${escapeHtml(voice.name)}">${escapeHtml(voice.name)} · ${escapeHtml(voice.lang)}</option>`).join('');
    select.innerHTML = `<option value="">Default local voice</option>${missing ? `<option value="${escapeHtml(selected)}">Saved voice · unavailable here</option>` : ''}${presetOptions ? `<optgroup label="Expressive voices">${presetOptions}</optgroup>` : ''}${systemOptions ? `<optgroup label="System voices">${systemOptions}</optgroup>` : ''}`;
    select.value = selected;
    const deviceSupport = document.querySelector('#liveVoiceSupport');
    if (deviceSupport) deviceSupport.textContent = available.length ? `${available.length} local voice${available.length === 1 ? '' : 's'} available on this device. Remote browser voices are excluded.` : 'System voices are unavailable on this device.';
    const controls = document.querySelector('#expressiveVoiceControls');
    if (controls && expressive) {
      controls.hidden = !expressive.supported;
      const button = controls.querySelector('button');
      const action = expressive?.downloading() ? 'cancel-expressive' : expressive?.installed() ? 'remove-expressive' : 'install-expressive';
      button.dataset.liveVoiceAction = action;
      button.textContent = action === 'cancel-expressive' ? 'Cancel download' : action === 'remove-expressive' ? 'Remove expressive voices' : 'Download expressive voices';
    }
    updatePitchControl();
  }

  function updatePitchControl() {
    const pitch = document.querySelector('#liveVoicePitch');
    if (pitch) pitch.disabled = document.querySelector('#liveVoiceSelect')?.value.startsWith('supertonic-3:') === true;
  }

  function escapeHtml(value) { return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[char])); }

  function profileFromControls() {
    const rate = Number(document.querySelector('#liveVoiceRate')?.value || 1);
    const pitch = Number(document.querySelector('#liveVoicePitch')?.value || 1);
    const volume = Number(document.querySelector('#liveVoiceVolume')?.value || 1);
    return { voiceName: document.querySelector('#liveVoiceSelect')?.value || '', rate, pitch, volume };
  }

  function speak(text, agent = null, { onDone, previewExpression } = {}) {
    if (agent?.voiceProfile?.engine === 'provider' && window.HexiGridGeneratedVoice?.speakText) {
      window.HexiGridGeneratedVoice.speakText(text, agent, { onDone });
      return true;
    }
    if (!text) return false;
    const profile = agent?.voiceProfile || profileFromControls();
    const expressive = window.HexiGridExpressiveVoice;
    if (profile.voiceName?.startsWith('supertonic-3:')) {
      stop();
      if (!expressive?.installed()) {
        window.HexiGridLiveCall?.setStatus('Download expressive voices on this device to use the saved voice. Your reply remains in Chat.', true);
        return false;
      }
      const attempt = speechAttempt;
      window.HexiGridLiveCall?.setStatus('Preparing expressive speech…');
      void expressive.speak(text, profile, {
        previewExpression,
        onStart: () => { if (attempt === speechAttempt) window.HexiGridLiveCall?.setStatus('Speaking · expressive voice'); },
        onDone: () => { if (attempt === speechAttempt) { window.HexiGridLiveCall?.setStatus('Ready'); onDone?.(); } },
        onError: () => { if (attempt === speechAttempt) { window.HexiGridLiveCall?.setStatus('Expressive speech could not play. Your reply remains in Chat.', true); onDone?.(); } },
      });
      return true;
    }
    if (!supported()) return false;
    expressive?.stop();
    // Recheck at dispatch: a saved voice may no longer be installed or local.
    available = localVoices();
    const voice = profile.voiceName ? available.find((item) => item.name === profile.voiceName)
      : available.find((item) => item.default) || available[0];
    if (profile.voiceName && !voice) { stop(); window.HexiGridLiveCall?.setStatus('The chosen voice is unavailable on this device. Choose another voice; your reply remains as text.', true); return false; }
    if (!voice) { stop(); window.HexiGridLiveCall?.setStatus('No local speech voice is available. Your reply remains as text.', true); return false; }
    const attempt = ++speechAttempt;
    speech().cancel();
    const utterance = new SpeechSynthesisUtterance(String(text).slice(0, 20000));
    utterance.voice = voice;
    utterance.rate = Math.min(2, Math.max(0.5, Number(profile.rate) || 1));
    utterance.pitch = Math.min(2, Math.max(0, Number.isFinite(Number(profile.pitch)) ? Number(profile.pitch) : 1));
    utterance.volume = Math.min(1, Math.max(0, Number.isFinite(Number(profile.volume)) ? Number(profile.volume) : 1));
    utterance.onstart = () => { if (attempt === speechAttempt) window.HexiGridLiveCall?.setStatus('Speaking · local device voice'); };
    utterance.onend = () => { if (attempt === speechAttempt) { window.HexiGridLiveCall?.setStatus('Ready'); onDone?.(); } };
    utterance.onerror = () => { if (attempt === speechAttempt) { window.HexiGridLiveCall?.setStatus('Voice playback could not finish. Your reply remains as text.', true); onDone?.(); } };
    speech().speak(utterance);
    return true;
  }

  function stop() { ++speechAttempt; if (supported()) speech().cancel(); window.HexiGridGeneratedVoice?.stop?.(); window.HexiGridExpressiveVoice?.stop(); }

  async function saveProfile() {
    const agent = selectedAgent();
    if (!agent) return notify('Choose an agent before saving a voice.', true);
    try {
      const response = await api(`/api/agents/${agent.id}`, { method: 'PATCH', body: JSON.stringify({ voiceProfile: {
        ...agent.voiceProfile, ...profileFromControls(), engine: 'browser', providerId: '', model: '', voiceId: '',
      } }) });
      Object.assign(agent, response.agent);
      document.dispatchEvent(new CustomEvent('hexigrid-agent-voice-changed', { detail: { agentId: agent.id } }));
      window.HexiGridLiveCall?.renderSelectors();
      window.HexiGridLiveCall?.setStatus('Voice choice saved to this agent.');
      notify('Voice choice saved to this agent.');
    } catch (error) { notify(error.message, true); }
  }

  function preview(index) {
    const samples = [
      'Hi, good to hear from you! What should we work on today?',
      'Hmm, that sounds tricky. Let’s take it one step at a time.',
      'Oh, that worked! I wasn’t expecting it to come together so quickly.'
    ];
    window.HexiGridExpressiveVoice?.preparePlayback();
    speak(samples[index] || samples[0], { voiceProfile: profileFromControls() }, { previewExpression: ['breath', 'sigh', 'laugh'][index] });
  }

  function render() {
    const agent = selectedAgent();
    const profile = agent?.voiceProfile || { rate: 1, pitch: 1, volume: 1, voiceName: '' };
    const select = document.querySelector('#liveVoiceSelect');
    if (!select) return;
    refreshVoices();
    select.value = profile.voiceName || '';
    const rate = document.querySelector('#liveVoiceRate'); const pitch = document.querySelector('#liveVoicePitch'); const volume = document.querySelector('#liveVoiceVolume');
    if (rate) rate.value = profile.rate;
    if (pitch) pitch.value = profile.pitch;
    if (volume) volume.value = profile.volume;
  }

  document.addEventListener('click', (event) => {
    const button = event.target.closest('[data-live-voice-action]');
    if (!button) return;
    const action = button.dataset.liveVoiceAction;
    if (action === 'preview') preview(Number(button.dataset.preview || 0));
    if (action === 'save') saveProfile();
    if (action === 'stop') { stop(); window.HexiGridLiveCall?.setStatus('Voice preview stopped.'); }
    const expressive = window.HexiGridExpressiveVoice;
    const installStatus = document.querySelector('#expressiveVoiceStatus');
    if (action === 'install-expressive') {
      void expressive?.install((loaded, total) => { installStatus.textContent = `Downloading voices · ${Math.floor(100 * loaded / total)}%`; }).then(() => {
        installStatus.textContent = 'Expressive voices are ready on this device.';
      }).catch(error => {
        installStatus.textContent = error.name === 'AbortError' ? 'Download paused. You can resume or remove the downloaded files.' : error.message;
        document.querySelector('[data-live-voice-action="discard-expressive"]').hidden = false;
      });
    }
    if (action === 'cancel-expressive') expressive?.cancelDownload();
    if (action === 'remove-expressive' || action === 'discard-expressive') {
      void expressive?.remove().then(() => {
        installStatus.textContent = 'Expressive voice files removed from this device.';
        document.querySelector('[data-live-voice-action="discard-expressive"]').hidden = true;
      }).catch(() => { installStatus.textContent = 'Could not remove the expressive voice files.'; });
    }
  });
  document.addEventListener('change', (event) => {
    if (event.target.matches('#liveAgentSelect')) stop();
    if (event.target.matches('#liveVoiceSelect, #liveVoiceRate, #liveVoicePitch, #liveVoiceVolume')) {
      updatePitchControl();
      document.querySelector('#liveVoiceValue')?.replaceChildren(document.createTextNode(`${Number(document.querySelector('#liveVoiceRate')?.value || 1).toFixed(2)}× · pitch ${Number(document.querySelector('#liveVoicePitch')?.value || 1).toFixed(2)}`));
    }
  });
  speech()?.addEventListener?.('voiceschanged', refreshVoices);
  window.addEventListener?.('hexigrid:expressive-voices-changed', refreshVoices);
  window.HexiGridLiveVoice = Object.freeze({ speak, stop, render, refreshVoices, supported, openFromChat, selectedAgent, closeFromChat: () => closeChatVoice?.() });
})();
