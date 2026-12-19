(() => {
  let current = null, session = null, localExpression = '';
  const $ = selector => document.querySelector(selector);
  const settings = () => $('.bridge-call-settings');
  function activeAgent() {
    const panel = settings();
    return state.activeView === 'device-sharing' && !document.hidden && panel?.open && !panel.hidden
      ? $('#avatarStageAgent')?.value : '';
  }
  function active(request) {
    return request && request === session && request.id === activeAgent();
  }
  function releaseBody() {
    const stage = $('#avatarStageBody');
    stage.hidden = true;
    const model = stage.querySelector('model-viewer') || stage.querySelector('hexi-vrm-viewer');
    if (model?.paused === false) model.pause();
    stage.innerHTML = '';
    delete stage.dataset.asset;
    localExpression = '';
    $('#avatarStageExpressionLabel').hidden = true;
    $('#avatarStageExpression').innerHTML = '<option value="">Model default</option>';
    $('#avatarStageAnimation').innerHTML = '<option value="">Default animation</option>';
    $('#avatarStageAnimation').disabled = $('#avatarStagePlay').disabled = true;
  }
  function sync() {
    const id = activeAgent();
    if (session && id !== session.id) {
      clearInterval(session.timer);
      session.controller.abort();
      session = current = null;
      releaseBody();
    }
    if (session) return;
    $('#avatarStageToggle').disabled = true;
    $('#avatarStageStatus').textContent = id ? 'Loading avatar controls…' : 'Add an agent to use an avatar.';
    if (!id) return;
    session = { id, controller: new AbortController(), timer: setInterval(refresh, 3000) };
    void refresh();
  }
  async function refresh() {
    const request = session;
    if (!active(request) || request.loading || request.saving) return;
    request.loading = true;
    try {
      const result = await api(`/api/agents/${encodeURIComponent(request.id)}/avatar-presence`, { signal: request.controller.signal });
      if (!active(request) || request.saving || result.avatar.revision < current?.revision) return;
      current = result.avatar;
      paint();
    } catch (error) {
      if (active(request)) $('#avatarStageStatus').textContent = error.message;
    } finally { request.loading = false; }
  }
  function paint() {
    if (!current || !active(session)) return;
    const selected = session.id;
    const item = agent(selected), stage = $('#avatarStageBody');
    const source = item?.avatarModel?.url || item?.avatarImage || '';
    const kind = item?.avatarModel?.url ? '3d' : '2d';
    const format = item?.avatarModel?.format || 'glb';
    const key = `${selected}:${kind}:${format}:${source}`;
    if (stage.dataset.asset && (!current.visible || stage.dataset.asset !== key)) releaseBody();
    if (current.visible && stage.dataset.asset !== key) {
      stage.dataset.asset = key;
      localExpression = '';
      stage.innerHTML = kind === '3d' ? window.HexiGridAvatarViewer.element(source, item.name, 'avatar-stage-model', format) : source ? `<img src="${escapeHtml(source)}" alt="${escapeHtml(item.name)} avatar" />` : `<span class="avatar-stage-initials">${escapeHtml(initials(item?.name || 'Agent'))}</span>`;
      const model = stage.querySelector('model-viewer') || stage.querySelector('hexi-vrm-viewer');
      const image = stage.querySelector('img');
      if (image) {
        image.dataset.loadState = 'loading';
        image.addEventListener('load', () => { image.dataset.loadState = 'ready'; paint(); });
        image.addEventListener('error', () => { image.dataset.loadState = 'failed'; paint(); });
      }
      if (model) {
        model.dataset.loadState = 'loading';
        model.addEventListener('load', () => { model.dataset.loadState = 'ready'; paint(); });
        model.addEventListener('error', () => { model.dataset.loadState = 'failed'; paint(); });
      }
    }
    stage.hidden = !current.visible;
    stage.dataset.state = current.state;
    const model = stage.querySelector('model-viewer') || stage.querySelector('hexi-vrm-viewer');
    // Transform the body, not its clipped frame. A prior 2D pose must never
    // rotate or scale a subsequently selected 3D viewer's controls.
    stage.style.transform = '';
    if (model) {
      const presentation = { orientation: `0deg 0deg ${current.yaw}deg`, scale: `${current.scale} ${current.scale} ${current.scale}` };
      for (const [name, value] of Object.entries(presentation)) if (model.getAttribute(name) !== value) model.setAttribute(name, value);
      const clips = model.availableAnimations || [];
      const clip = $('#avatarStageAnimation');
      const options = ['<option value="">Default animation</option>', ...clips.map(name => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`)].join('');
      if (clip.innerHTML !== options) clip.innerHTML = options;
      clip.value = clips.includes(current.animation) ? current.animation : '';
      const expressionSelect = $('#avatarStageExpression');
      const expressionLabel = $('#avatarStageExpressionLabel');
      const expressions = model.availableExpressions || [];
      if (expressionSelect) {
        const expressionOptions = ['<option value="">Model default</option>', ...expressions.map(name => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`)].join('');
        if (expressionSelect.innerHTML !== expressionOptions) expressionSelect.innerHTML = expressionOptions;
        if (expressionLabel) expressionLabel.hidden = !expressions.length;
        if (localExpression && !expressions.includes(localExpression)) localExpression = '';
        expressionSelect.value = localExpression;
        if (model.getAttribute('expression') !== localExpression) model.setAttribute('expression', localExpression);
      }
      if (model.dataset.loadState === 'failed') {
        $('#avatarStageStatus').textContent = `Model could not load. ${model.shadowRoot?.querySelector('.error')?.textContent || model.textContent?.trim() || 'Edit this agent to choose a self-contained GLB or VRM.'}`;
      } else if (!model.loaded && model.dataset.loadState !== 'ready') {
        $('#avatarStageStatus').textContent = 'Loading 3D avatar…';
      } else if (current.animation && !clips.includes(current.animation) && model.loaded) {
        $('#avatarStageStatus').textContent = `Animation unavailable: ${current.animation}. Choose a listed clip.`;
      } else $('#avatarStageStatus').textContent = `${clip.value || 'Default animation'} · ${current.playing ? 'playing' : 'paused'} · ${localExpression || 'no expression'} · revision ${current.revision} · ${current.visible ? 'visible' : 'hidden'} · ${format === 'vrm' ? 'VRM' : 'GLB'} model`;
      if (clip.value) {
        if (model.getAttribute('animation-name') !== clip.value) model.setAttribute('animation-name', clip.value);
      } else model.removeAttribute('animation-name');
      // play() reselects the clip and emits a play event. Status refreshes
      // must leave a running timeline alone rather than reselect it every 3s.
      if (current.visible && current.playing) {
        if (model.paused === true) model.play?.();
      } else if (model.paused === false) model.pause?.();
    } else {
      const body = stage.querySelector('img') || stage.querySelector('.avatar-stage-initials');
      if (body) body.style.transform = `rotateY(${current.yaw}deg) scale(${current.scale})`;
      const image = stage.querySelector('img');
      $('#avatarStageStatus').textContent = image?.dataset.loadState === 'failed'
        ? 'Image could not load. Edit this agent to choose another avatar image.'
        : `${current.state} · revision ${current.revision} · ${current.visible ? 'visible' : 'hidden'} · ${kind === '3d' ? '3D model; loads when shown' : source ? '2D image' : 'initials; add an image or GLB in Edit agent'}`;
    }
    $('#avatarStageToggle').disabled = false;
    $('#avatarStageToggle').textContent = current.visible ? 'Hide avatar' : 'Show avatar';
    $('#avatarStagePlay').textContent = current.playing ? 'Pause animation' : 'Play animation';
    $('#avatarStagePlay').disabled = !model;
    $('#avatarStageAnimation').disabled = !model || !(model.availableAnimations || []).length;
  }
  async function change(patch) {
    const request = session;
    if (!current || !active(request) || request.saving) return;
    request.saving = true;
    try {
      const result = await api(`/api/agents/${encodeURIComponent(request.id)}/avatar-presence`, { method: 'PATCH', body: JSON.stringify({ ...patch, expectedRevision: current.revision }) });
      if (active(request)) { current = result.avatar; paint(); }
    } catch (error) {
      if (!active(request)) return;
      request.saving = false;
      await refresh();
      if (active(request)) $('#avatarStageStatus').textContent = error.message;
    } finally { request.saving = false; }
  }
  let observedPanel;
  const observer = new MutationObserver(sync);
  function render() {
    if (state.activeView !== 'device-sharing') {
      if (session) sync();
      return;
    }
    const select = $('#avatarStageAgent');
    if (!select) return;
    const value = select.value;
    const agents = (state.data?.agents || []).filter(item => item.status !== 'suspended');
    const nameCounts = typeof chatAgentNameCounts === 'function' ? chatAgentNameCounts(state.data?.agents || []) : undefined;
    select.innerHTML = agents.map(item => `<option value="${escapeHtml(item.id)}">${escapeHtml(agentListLabel(item, nameCounts))}</option>`).join('') || '<option value="">No agents yet</option>';
    select.value = agents.some(item => item.id === value) ? value : agents[0]?.id || '';
    const panel = settings();
    if (panel && panel !== observedPanel) {
      observer.disconnect();
      observer.observe(panel, { attributes: true, attributeFilter: ['hidden', 'open'] });
      observedPanel = panel;
    }
    sync();
    if (current) paint();
  }
  window.addEventListener('hexigrid:view-change', render);
  document.addEventListener('visibilitychange', () => { if (observedPanel) sync(); });
  document.addEventListener('change', event => {
    if (event.target.id === 'avatarStageAgent') sync();
    if (event.target.id === 'avatarStageAnimation') void change({ animation: event.target.value });
    if (event.target.id === 'avatarStageExpression') { localExpression = event.target.value; paint(); }
  });
  document.addEventListener('click', event => {
    const button = event.target.closest('[data-avatar-stage]');
    if (!button || !current) return;
    const action = button.dataset.avatarStage;
    if (action === 'toggle') void change({ visible: !current.visible });
    if (action === 'play') void change({ playing: !current.playing });
    if (action === 'turn') void change({ yaw: current.yaw >= 180 ? -180 : Math.min(180, current.yaw + 45) });
    if (action === 'reset') { localExpression = 'neutral'; void change({ yaw: 0, scale: 1, animation: current.animations?.find(name => name.toLowerCase() === 'idle') || '', playing: true, state: 'idle' }); }
  });
  window.HexiGridAvatarStage = Object.freeze({ render });
})();
