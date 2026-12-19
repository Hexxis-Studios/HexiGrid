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
  if (isMedia) window.HexiGridCreations?.appendAgentMedia(content, agentId);
  try {
    let after = '';
    const mediaItems = isMedia
      ? (await api(`/api/media/linked?agentId=${encodeURIComponent(agentId)}`)).items || []
      : [];
    do {
      const params = new URLSearchParams({ category, limit: '30', ...(after ? { after } : {}) });
      const result = isMedia && isStandaloneBrowser() && !window.HexiGridAndroidOwnerMemory
        ? {} : await api(`/api/agents/${encodeURIComponent(agentId)}/memory-facts?${params}`);
      if (root.dataset.loadId !== loadId || !root.isConnected) return;
      const displayed = new Set((window.HexiGridCreations?.byAgent(agentId) || []).map(item=>item.linkedRecordId));
      const saved = after ? [] : mediaItems.filter(item=>!displayed.has(item.id)).map(item => ({ id:item.id, text:item.text, metadata:{ linkedProfile:item } }));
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
        const url = fileName && (isStandaloneBrowser()
          ? window.HexiGridStandalone.attachmentUrl(record.file, agentId)
          : `/api/workspace/file?download=1&path=${encodeURIComponent(record.file)}`);
        if (url) {
          const download = Object.assign(document.createElement('a'), { href: url, download: fileName, textContent: 'Download file' });
          if (isMedia) download.className = 'secondary-button';
          actions.append(download);
          if (record.kind === 'media' && window.HexiGridPlayAgentMedia) {
            const play = Object.assign(document.createElement('button'), { type: 'button', className: isMedia ? 'secondary-button' : 'text-button', textContent: 'Play' });
            play.addEventListener('click', () => window.HexiGridPlayAgentMedia({ id: fact.id, title: record.title, fileName, url }));
            if (window.HexiGridPlayAgentMedia.supports(fileName)) actions.prepend(play);
          }
        } else if (fileName) actions.append(agentMediaStatus('File unavailable on this device.'));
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
