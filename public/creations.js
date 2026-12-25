(() => {
  const routes = window.HexiGridCreationRoutes;
  const el = id => document.getElementById(id);
  const media = () => (state.data?.media || []).filter(item =>
    ['image','music','video'].includes(item.type) && /^media-[a-z0-9-]+$/.test(item.id) && typeof item.prompt === 'string');
  const byAgent = id => id ? media().filter(item => item.creatorId === id) : [];
  const author = item => state.data.agents.find(a => a.id === item.creatorId)?.name || '';
  let indexed, messages;
  function chatItem(id) {
    const items = state.data.media;
    if (!items) return;
    if (indexed !== items || messages.size !== items.length) {
      indexed = items;
      messages = new Map(items.map(row => [row.messageId || row.id,row]));
    }
    return messages.get(id);
  }
  function card(item, inline = false) {
    let src;
    if (isStandaloneBrowser()) {
      if (item.url?.startsWith('vault-media:') || item.url?.startsWith('vault-linked:')) {
        src = window.HexiGridStandalone.resolveMediaUrl(item.url);
      }
      if (!src?.startsWith('blob:')) return '<p>Creation unavailable on this device.</p>';
    } else {
      src = item.url === '/api/media/linked-output/'+item.messageId && /^msg-[a-z0-9-]+$/.test(item.messageId)
        ? item.url : '/api/media/' + item.id;
    }
    const preview = item.type === 'image' ? '<img loading="lazy" alt="Generated image" src="' + src + '">' :
      item.type === 'video' ? '<video controls playsinline preload="metadata" src="' + src + '"></video>' :
      '<audio controls preload="none" src="' + src + '"></audio>';
    const meta = [author(item),item.model,item.dimension || item.project,new Date(item.createdAt).toLocaleDateString()].filter(Boolean).join(' · ');
    return '<figure class="creation-card">' + preview + '<figcaption>' +
      (inline ? '' : '<strong>' + escapeHtml(item.prompt.slice(0,120)) + '</strong>') +
      '<small>' + escapeHtml(meta) + '</small><div class="form-actions"><a class="text-button" download="' +
      escapeHtml(item.filename) + '" href="' + src + '">Download</a>' +
      (inline || !item.messageId ? '' : '<button type="button" class="text-button" data-creation-chat="' + item.id + '">Open chat</button>') +
      (inline ? '<button type="button" class="text-button" data-creation-show="' + item.id + '">View in Media</button>' : '') +
      '</div></figcaption></figure>';
  }
  function grid(container, items) {
    container.innerHTML = items.slice(0,24).map(item => card(item)).join('') || '<p>No matching creations.</p>';
    if (items.length > 24) {
      const more = document.createElement('button');
      more.type = 'button'; more.className = 'secondary-button'; more.textContent = 'Show more';
      more.onclick = () => {
        more.insertAdjacentHTML('beforebegin',items.splice(24,24).map(item => card(item)).join(''));
        if (items.length <= 24) more.remove();
      };
      container.append(more);
    }
  }
  let featuredId = '';
  function render() {
    const library = el('creationLibrary');
    if (!library) return;
    const items = media();
    library.hidden = !items.length;
    if (!library.open) return;
    if (featuredId) items.sort((a,b) => Number(b.id === featuredId) - Number(a.id === featuredId));
    const search = el('creationSearch').value.toLowerCase().trim();
    grid(el('creationGrid'),items.filter(item => [item.id,item.type,item.prompt,item.model,author(item),item.project,item.dimension]
      .some(value => value?.toLowerCase().includes(search))));
  }
  function profile(id) {
    const section = el('profileCreations');
    if (!section) return;
    const items = byAgent(id);
    section.hidden = !items.length;
    section.open = false;
    const list = section.querySelector('.creation-grid');
    list.replaceChildren();
    section.ontoggle = () => { if (section.open) grid(list,byAgent(id)); };
  }
  function open(id,creatorId) {
    const item = media().find(row => row.id === id && (!creatorId || row.creatorId === creatorId));
    if (!item) return notify('This creation is no longer on this device.',true);
    showView('media');
    featuredId = id; el('creationSearch').value = '';
    el('creationLibrary').open = true;
    render();
    el('creationLibrary').scrollIntoView({block:'center'});
  }
  function dimension(panel, project) {
    const actions = panel.querySelector('.dimension-actions');
    actions.querySelector('[data-project-media]')?.remove();
    const items = media().filter(item => item.dimension === project || (!item.dimension && item.project === project));
    if (!items.length) return;
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'ghost-button'; button.dataset.projectMedia = project;
    button.textContent = 'Media (' + items.length + ')';
    button.onclick = () => {
      showView('media'); el('creationLibrary').open = true;
      el('creationSearch').value = project; render(); el('creationLibrary').scrollIntoView({block:'center'});
    };
    actions.prepend(button);
  }

  let pending = false;
  let workspaceGeneration = 0;
  function clearCreation() {
    workspaceGeneration++;
    pending = false;
    el('creationDialog')?.remove();
  }
  window.addEventListener('hexigrid:temporary-workspace-closed', clearCreation);
  window.addEventListener('hexigrid:workspace-unlocked', clearCreation);
  function nativeImageModels() {
    return (state.data?.modelCatalog || []).filter(m => m.harnessId === 'codex' && m.planAccess && m.remoteModel &&
      window.HexiGridModelCostPolicy.modelAllowed(state.data.settings.modelPolicy, m));
  }
  function creationOptions(kind, account, person) {
    const assigned = person?.model;
    const standalone = isStandaloneBrowser();
    const options = [];
    for (const provider of state.data?.providers || []) for (const id of provider.modelIds || []) {
      if (standalone && provider.local) continue;
      const route = standalone ? routes.standaloneRoute(provider,id,kind) : routes.route(provider,id,kind);
      if (route) options.push({provider,id,route,cost:provider.local ? 'local' : 'api',assigned:assigned === 'provider:' + provider.id + ':' + id});
    }
    if (!standalone && kind === 'image' && account?.ref && !person?.codexPoolAccountId && !person?.codexPoolWorkspaceRef) {
      const seen = new Set();
      const nativeModels = nativeImageModels();
      for (const entry of nativeModels) {
        if (seen.has(entry.remoteModel)) continue;
        seen.add(entry.remoteModel);
        options.push({provider:{id:'native-codex-image'},routeId:entry.id,id:entry.remoteModel,cost:'plan',
          assigned:nativeModels.some(m=>m.remoteModel===entry.remoteModel && m.id===assigned)});
      }
    }
    return options;
  }
  function setupOptions(kind, help) {
    if (help.view === 'models' || !['image', 'video'].includes(kind)) return [help];
    const choices = kind === 'video' ? ['gemini','grok'] : ['openai','gemini','grok'];
    const labels = { openai:'OpenAI', gemini:'Gemini', grok:'Grok / xAI' };
    const links = choices.map(key => ({ view: 'connect-' + key, connectionKind:'api', label: labels[key] }));
    if (help.connectionKind === 'harness') return [help, ...links];
    return links.sort((a,b) => Number(b.view === help.view) - Number(a.view === help.view));
  }
  function renderSetup(container, kind, help, dialog) {
    container.replaceChildren(...setupOptions(kind, help).map(item => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'text-button';
      button.textContent = item.label;
      if (item.connectionKind === 'api' && kind !== 'music') button.setAttribute('aria-label', 'Open ' + item.label + ' API setup');
      button.onclick = () => { dialog?.close(); showView(item.view, item); };
      return button;
    }));
  }
  function setupHelp(kind, { blocked, accountError, pooled, standalone, grok } = {}) {
    if (blocked) return { view: 'models', label: 'Review allowed models',
      text: 'Your model settings exclude the available ' + kind + ' connections.' };
    if (grok && kind !== 'music') return { view: 'connect-grok', connectionKind: 'api', label: 'Open Grok / xAI API setup',
      text: 'For Grok, connect an xAI API key and refresh models. Look for grok-imagine-' + kind + '. ' +
        (kind === 'video' ? 'Gemini also supports video.' : 'OpenAI and Gemini also support images.') +
        ' Chat sign-in alone does not enable generation. API charges may apply.' };
    if (kind === 'video') return { view: 'connect-gemini', connectionKind: 'api', label: 'Open Gemini setup',
      text: 'Video requires API access to Gemini Omni or Grok Imagine Video. Connect a Google or xAI key and refresh models. Separate API charges may apply.' };
    if (kind !== 'image') {
      const name = kind === 'music' ? 'Lyria' : 'Gemini Omni';
      return { view: 'connect-gemini', connectionKind: 'api', label: 'Open Gemini API setup',
        text: 'For ' + kind + ', connect a Google API key with access to ' + name + ' and refresh models. Separate API charges may apply.' };
    }
    if (standalone) return { view: 'connect-openai', connectionKind: 'api', label: 'Open OpenAI API setup',
      text: 'Connect an OpenAI, Gemini or Grok API key with image access and refresh models. ChatGPT sign-in alone covers chat. API charges may apply.' };
    if (pooled) return { view: 'connect-openai', connectionKind: 'api', label: 'Open OpenAI API setup',
      text: 'This agent uses a Codex pool. Use a connected image API for this chat. API charges may apply.' };
    return { view: 'connect-openai', connectionKind: 'harness', label: 'Open Direct Codex CLI',
      text: (accountError ? accountError + ' ' : '') +
        'ChatGPT sign-in and Claude Code alone don’t enable images. Choose Direct Codex CLI and sign in with ChatGPT to use your plan, or connect a separately billed image API.' };
  }
  function choose(room, description, kind, automatic) {
    const generation = workspaceGeneration;
    const existing = el('creationDialog');
    if (pending && existing) {
      if (!existing.open) existing.showModal();
      return;
    }
    if (pending || existing?.open) return notify('Finish the current creation first.',true);
    // A close event can arrive after the user returns from account setup.
    existing?.remove();
    const roomId = room?.id;
    const projectId = room?.memoryProjectId || null;
    const dimension = room && window.HexiGridDimensions?.currentRoomProject?.(roomId);
    const dialog = document.createElement('dialog');
    dialog.id = 'creationDialog';
    dialog.className = 'creation-dialog';
    dialog.innerHTML = '<form class="stack-form"><h2>Create media</h2>' +
      '<label id="creatorField">For agent<select id="creationAgent"></select></label>' +
      '<label>Output<select id="creationKind"><option value="image">Image</option><option value="video">Video</option><option value="music">Music</option></select></label>' +
      '<label>Account and generation model<select id="creationModel" required></select></label>' +
      '<label>Description<textarea required id="creationPrompt" rows="4" maxlength="12000"></textarea></label>' +
      '<p id="creationCost" class="form-note"></p><p role="status" id="creationStatus"></p>' +
      '<div id="creationSetup" class="creation-setup-links" hidden></div>' +
      '<div class="form-actions"><button class="ghost-button" type="button" id="creationCancel">Cancel</button>' +
      '<button class="secondary-button" type="button" id="creationStop" hidden>Stop generation</button>' +
      (automatic ? '<button class="secondary-button" type="button" id="creationText">Send as text</button>' : '') +
      '<button class="primary-button" type="submit" id="creationStart">Generate</button></div></form>';
    document.body.append(dialog);
    const creator = el('creationAgent'), type = el('creationKind'), model = el('creationModel'), prompt = el('creationPrompt');
    const status = el('creationStatus'), start = el('creationStart');
    const initial = el('chatInput')?.value;
    const participants = (room?.agentIds || []).map(id => agent(id)).filter(Boolean);
    el('creatorField').hidden = !room;
    if (participants.length > 1) creator.add(new Option('Choose one agent',''));
    for (const participant of participants) creator.add(new Option(agentListLabel(participant),participant.id));
    type.value = kind; prompt.value = description;
    let options = [], account, checking = false, accountError = '';
    function update() {
      const option = options[model.value];
      const blocked = option && !option.paired && option.cost !== 'plan' && !window.HexiGridModelCostPolicy.providerAllowed(state.data.settings.modelPolicy,option.provider);
      const mode = room && window.HexiGridChatWorkMode?.chatWorkMode(room);
      const person = participants.find(a=>a.id===creator.value);
      const waiting = checking && type.value === 'image';
      const help = setupHelp(type.value, { blocked, accountError, standalone: isStandaloneBrowser() || !isHostBrowser(), grok: state.data.providers?.some(p=>p.baseUrl === 'https://api.x.ai/v1'), pooled: person?.codexPoolAccountId || person?.codexPoolWorkspaceRef });
      const setup = el('creationSetup');
      setup.hidden = pending || (options.length ? !blocked : waiting);
      if (!setup.hidden) renderSetup(setup, type.value, help, dialog);
      status.textContent = room && !creator.value ? 'Choose which agent this creation belongs to.' :
        room && !['sketch','build'].includes(mode) ? 'Choose Sketch or Build in Chat actions (+) to generate media.' :
        waiting && !option ? 'Checking the signed-in Codex CLI account…' :
        !options.length ? help.text :
        !option ? 'Choose a compatible connection. No automatic fallback will run.' :
        blocked ? 'Blocked by Models to allow. Review Connections → Available models.' : '';
      const cost = option?.cost;
      el('creationCost').textContent = (option?.paired ? 'Send this request to your paired agent. It must have its own generation tool and media sync permission. No desktop account will be used.' :
        cost === 'plan' ? 'Uses the displayed Codex CLI account’s ChatGPT allowance. Only your description is sent. No API fallback.' :
        cost === 'api' ? 'Separate API billing may apply. Only the description goes to this provider.' :
        cost === 'local' ? 'Uses the selected local service.' :
        'Choose an account to see how generation is billed.') +
        (option?.paired ? '' : room ? ' Saves to this chat and Media' + (dimension ? ' and links to ' + dimension : '') + '.' : ' Saves to Media.');
      start.textContent = option?.paired ? 'Ask agent' : 'Generate';
      start.disabled = Boolean(status.textContent);
    }
    function populate() {
      const person = participants.find(a=>a.id===creator.value);
      options = creationOptions(type.value, account, person);
      if (person && room.agentIds.length===1 && isLinkedRoomAgent(person)) {
        options.unshift({provider:{id:'agent-link'},paired:true,assigned:true,id:'Agent Link'});
      }
      options.sort((a,b) => Number(b.assigned)-Number(a.assigned));
      model.replaceChildren();
      if (!options[0]?.assigned) model.add(new Option(options.length ? 'Choose a connection' : 'No compatible models',''));
      options.forEach((opt,i) => model.add(new Option(opt.paired ? 'Ask '+person.name+' through Agent Link' : (opt.cost==='plan' ? 'Codex CLI · '+account.label : providerConnectionLabel(opt.provider)) + ' · ' + opt.id +
        (opt.assigned ? ' (assigned)' : '') + (opt.cost === 'api' ? ' · API' : ''),String(i))));
      update();
    }
    const nativeModels = nativeImageModels();
    if (!isStandaloneBrowser() && nativeModels.length && !(participants.length && participants.every(p=>p.codexPoolAccountId || p.codexPoolWorkspaceRef))) {
      checking = true;
      api('/api/media/codex-account').then(info=>{account=info;}).catch(error=>{accountError=error.message;}).finally(()=>{
        checking=false;
        if (!dialog.open || pending) return;
        const selected = options[model.value];
        populate();
        if (selected) { model.value=String(options.findIndex(o=>o.provider.id===selected.provider.id && o.id===selected.id)); update(); }
      });
    }
    creator.onchange = type.onchange = populate; model.onchange = update;
    populate();
    el('creationCancel').onclick = () => dialog.close();
    dialog.onclose = () => { if (!pending && !dialog.open) dialog.remove(); };
    if (automatic) el('creationText').onclick = () => {
      dialog.close();
      if (activeRoom()?.id === roomId && el('chatInput').value === initial) sendChat(new Event('submit'),null,true);
    };
    dialog.querySelector('form').onsubmit = async event => {
      event.preventDefault();
      if (pending || start.disabled || !prompt.value.trim()) return;
      const opt = options[model.value];
      if (opt.paired) {
        if (activeRoom()?.id!==roomId || el('chatInput').value!==initial || state.chatTurn ||
            activeRoom().agentIds.length!==1 || activeRoom().agentIds[0]!==creator.value)
          return notify('The conversation changed. Reopen Create media.',true);
        const description = prompt.value.trim();
        el('chatInput').value = routes.intent(description)===type.value ? description :
          'Please create '+({image:'an image',video:'a video',music:'music'})[type.value]+' using your own available tools. '+description;
        el('chatInput').dispatchEvent(new Event('input'));
        dialog.close();
        return sendChat(new Event('submit'),null,true);
      }
      const body = { providerId:opt.provider.id, model:opt.id, cost:opt.cost, kind:type.value, prompt:prompt.value.trim(), approved:true };
      if (opt.cost==='plan') Object.assign(body,{accountRef:account.ref,routeId:opt.routeId});
      if (room) Object.assign(body,{roomId, agentId:creator.value,assignment:participants.find(a=>a.id===creator.value)?.model, projectId,dimension});
      body.requestId = crypto.randomUUID();
      pending = true;
      for (const control of dialog.querySelectorAll('input,select,textarea,button')) control.disabled = true;
      el('creationCancel').disabled = false; el('creationCancel').textContent = 'Hide';
      const stop = el('creationStop');
      stop.hidden = stop.disabled = false;
      stop.onclick = async () => {
        stop.disabled = true;
        status.textContent = 'Stopping…';
        try {
          const result = await api('/api/media/create/stop',{method:'POST',body:JSON.stringify({requestId:body.requestId})});
          if (pending && dialog.isConnected) {
            status.textContent = result.stopped ?
              'Stopping… The provider may still count this request.' : 'Could not stop yet. The request may already be saving.';
            stop.disabled = result.stopped;
          }
        } catch (error) {
          if (pending && dialog.isConnected) { status.textContent = error.message; stop.disabled = false; }
        }
      };
      status.textContent = 'Generating… You can hide this window and keep working.';
      try {
        const result = await api('/api/media/create',{method:'POST',body:JSON.stringify(body)});
        if (generation !== workspaceGeneration) return;
        const showResult = dialog.open;
        if (dialog.open) dialog.close();
        if (room && activeRoom()?.id === roomId && initial === description && el('chatInput').value === initial) {
          el('chatInput').value = ''; el('chatInput').dispatchEvent(new Event('input'));
        }
        try { await refresh(); }
        catch { return notify('Saved in Media. Refresh to see the result. No need to generate again.',true); }
        if (generation !== workspaceGeneration) return;
        if (showResult && !room) open(result.id);
        else if (showResult && room && activeRoom()?.id === roomId && state.activeView === 'room') openChatMessage(roomId,result.messageId);
        notify('Saved in Media → Creations.');
      } catch (error) {
        if (generation !== workspaceGeneration) return;
        if (!dialog.open) notify(error.message,true);
        else {
          status.textContent = error.message;
          for (const control of dialog.querySelectorAll('select,textarea,button')) control.disabled = false;
          start.disabled = true;
          prompt.oninput = update;
          el('creationCancel').textContent = 'Close';
        }
      } finally {
        if (generation === workspaceGeneration) pending = false;
        stop.hidden = true;
        if (!dialog.open) dialog.remove();
      }
    };
    dialog.showModal();
  }
  document.addEventListener('click', event => {
    const target = event.target.closest('button');
    if (!target) return;
    if (target.id === 'createInChat') {
      el('chatActions').open = false;
      const text = el('chatInput').value.trim();
      if (isStandaloneBrowser()) {
        const description = el('imagePrompt');
        if (!description.value && text && text.length <= description.maxLength) {
          description.value = text;
          const kind = routes.intent(text);
          if (kind && kind !== el('imageKind').value) {
            el('imageKind').value = kind;
            el('imageKind').dispatchEvent(new Event('change'));
          }
        }
        showView('image-generator');
        return;
      }
      if (!activeRoom()?.agentIds.length) return notify('Choose an agent in this chat first.',true);
      choose(activeRoom(),text,routes.intent(text) || 'image',false);
    }
    if (target.dataset.creationShow) open(target.dataset.creationShow);
    if (target.dataset.creationChat) {
      const item = media().find(row=>row.id===target.dataset.creationChat);
      if (target.closest('#agentModal')) closeAgentModal();
      if (!item || !openChatMessage(item.roomId,item.messageId)) notify('The original chat is unavailable.',true);
    }
  });
  document.addEventListener('DOMContentLoaded', () => {
    el('creationLibrary').addEventListener('toggle',render);
    el('creationSearch').addEventListener('input',() => { featuredId = ''; render(); });
    if (isStandaloneBrowser() && el('createInChat')) el('createInChat').title = 'Open the image, video and music generator';
  });
  window.HexiGridCreations = Object.freeze({
    card,
    render, byAgent, profile, open, dimension, creationOptions, nativeImageModels, setupHelp, setupOptions, renderSetup,
    appendAgentMedia(container,id) {
      const items = byAgent(id);
      if (!items.length) return;
      const list = document.createElement('div'); list.className = 'creation-grid'; grid(list,items); container.append(list);
    },
    attachment(message,room) {
      if (!message.id || message.role !== 'agent') return '';
      const item = chatItem(message.id);
      if (!item || item.messageId !== message.id || item.roomId !== room.id || item.creatorId !== message.agentId) return '';
      return item && /^media-[a-z0-9-]+$/.test(item.id) ? card(item,true) : '';
    },
    offer(room,text) {
      const kind = routes.intent(text);
      if (!kind || isStandaloneBrowser() || room.agentIds.some(id => isLinkedRoomAgent(id))) return false;
      choose(room,text,kind,true);
      return true;
    }
  });
})();
