let neuralMapSyncGeneration = 0;
let neuralMapActiveAgentId = '';
let neuralMapSyncController = null;
let neuralMapSourceAgentId = '';
let neuralMapSourceSyncHintTimer = 0;
let neuralMapNextSourceRefresh = 0;
let releaseInitialNeuralMap = null;
const neuralMapMemoryWrites = new Set();

let neuralActivityController = null;
let neuralMapSourceKey = '';
let neuralMapRoster = null;
let neuralMapTypeKey = '';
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
      else {
        // The fallback roster refresh must also re-read memories and skills.
        neuralMapSourceKey = '';
        void refreshAgentProfiles();
      }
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

function ensureNeuralMap() {
  const frame = $('#neuralMapFrame');
  if (!frame) return;
  if (frame.dataset.started === 'true') {
    if (frame.dataset.ready === 'true') syncNeuralMapProfiles();
    return;
  }
  frame.dataset.started = 'true';
  frame.addEventListener('load', () => {
    delete frame.phoneMap;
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
  const config = state.data?.settings?.neuralMapTypes || { revision:0, types:[] };
  const key = JSON.stringify(config);
  if (key === neuralMapTypeKey) return;
  neuralMapTypeKey = key;
  frame.contentWindow.postMessage({ type:'hexigrid-map-types', config }, window.location.origin);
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

// Only these snapshot fields feed the active map. Memory and skill changes
// have their own events, independent of unrelated chat and presence updates.
function neuralMapSourceInputs() {
  const data = state.data;
  const p = data?.agents?.find(item => item.id === neuralMapActiveAgentId);
  if (!p) return '';
  const link = data.agentLinks?.find(item => item.agentId === p.id && (item.authorizationStatus || item.status) === 'connected');
  const creations = window.HexiGridCreations?.byAgent(p.id).map(item =>
    [item.id, item.type, item.prompt, item.model, item.project, item.createdAt]);
  return JSON.stringify([
    p.id, agentListLabel(p), p.role, p.model, modelInfo(p.model)?.label, p.transport, link && (link.capabilities || []),
    p.specialties, p.useMemories, p.bindings?.tools, p.personality, p.instructions, p.rules, p.useGlobalCommunication,
    data.settings?.communicationGuide || data.communicationDefaults, data.settings?.activeGoal, neuralMapTypeKey, creations
  ]);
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
  const sourceKey = neuralMapSourceInputs();
  if (sourceKey && sourceKey !== neuralMapSourceKey) scheduleNeuralRecordRefresh();
  neuralMapSourceKey = sourceKey;
  // Compare avatar references directly instead of serializing all the images.
  const ownerName = state.data?.settings?.owner?.displayName || '';
  if (!initialize && neuralMapRoster?.ownerName === ownerName && neuralMapRoster.active === neuralMapActiveAgentId &&
      profiles.length === neuralMapRoster.profiles.length &&
      profiles.every((profile, i) => Object.keys(profile).every(key => profile[key] === neuralMapRoster.profiles[i][key]))) return;
  neuralMapRoster = { profiles, ownerName, active: neuralMapActiveAgentId };
  frame.contentWindow.postMessage({
    type: initialize ? 'init-buddies' : 'sync-buddies',
    profiles,
    ownerName,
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

document.querySelector('#neuralMapRetry')?.addEventListener('click', () => {
  void loadNeuralMapSources(neuralMapActiveAgentId, true);
});

function phoneMapIsCurrent() {
  const lastPhoneMap = $('#neuralMapFrame')?.phoneMap;
  return lastPhoneMap && lastPhoneMap.agentId === neuralMapActiveAgentId &&
    lastPhoneMap.key === neuralMapSourceKey && Date.now() < neuralMapNextSourceRefresh &&
    lastPhoneMap.revision === window.HexiGridStandalone?.mapRevision?.();
}

async function loadNeuralMapSources(agentId = neuralMapActiveAgentId, retry = false) {
  const frame = $('#neuralMapFrame');
  const profile = state.data?.agents?.find((item) => item.id === agentId);
  if (state.activeView !== 'neural' || !frame?.contentWindow || frame.dataset.ready !== 'true' || !profile) return;
  // Let slow paginated reads finish. Fold same-agent updates into one follow-up.
  if (!retry && neuralMapSourceAgentId === agentId && neuralMapSyncController && !neuralMapSyncController.signal.aborted) {
    neuralMapSyncController.refreshPending = true;
    return;
  }
  const revision = window.HexiGridStandalone?.mapRevision?.();
  const sourceKey = revision != null ? neuralMapSourceKey : '';
  delete frame.phoneMap;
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
      setNeuralMapStatus(`Still reading ${displayName}’s records. The map will update here automatically.`, 'loading');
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
        if (result?.archiveWarning && !warnings.includes(result.archiveWarning)) {
          warnings.push(result.archiveWarning);
          if (!preserveSources.includes('memory-fact')) preserveSources.push('memory-fact');
        }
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
    const localView = revision != null ? { view:'map' } : {};
    const sourceReads = await Promise.allSettled([
      readPages(`${basePath}/memory-facts`, 'facts', 100, { standing: 'all', kind: 'all', depth: '0', ...localView }),
      readSource(`${basePath}/memories?manage=1`).then(result => {
        if (!Array.isArray(result?.memories)) throw new Error('The owner-memory response was incomplete.');
        return result.memories;
      }),
      readPages(`${basePath}/skills`, 'skills', 20, { includeRetired: '1', ...localView })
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

    for (const item of window.HexiGridCreations?.byAgent(profile.id) || []) {
      add('MEMORY', 'creation', item.id, 'Created ' + item.type + ' · ' + item.prompt.slice(0, 34),
        item.prompt, [item.prompt, item.model, item.project, item.createdAt].filter(Boolean).join('\n'));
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
    if (revision != null && !warnings.length && !controller.refreshPending &&
        revision === window.HexiGridStandalone?.mapRevision?.() && sourceKey === neuralMapSourceKey) {
      frame.phoneMap = { agentId, key: sourceKey, revision };
    }
    void readNeuralActivity();
    const counts = sources.reduce((result, item) => (result[item.type] = (result[item.type] || 0) + 1, result), {});
    const sourceSummary = Object.entries(counts).map(([type, count]) => type.toLowerCase() + ' · ' + count);
    setNeuralMapStatus(warnings.length
      ? `${displayName} · Couldn’t refresh ${warnings.length} source${warnings.length === 1 ? '' : 's'}`
      : `${displayName} · ${sources.length} ${sources.length === 1 ? 'record' : 'records'} on this device`, warnings.length ? 'partial' : 'synced');
    if (sourceDetails) sourceDetails.textContent = [
      ...sourceSummary,
      'This count includes saved records on this device. To compare devices, check the same agent and Google account under Connections → Google Drive. Workspace sync and records received from an external agent are separate.',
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
      if (controller.refreshPending) scheduleNeuralRecordRefresh();
      releaseInitialNeuralMap?.(); releaseInitialNeuralMap = null;
    }
  }
}

window.addEventListener('message', async (event) => {
  const frame = $('#neuralMapFrame');
  if (event.source !== frame?.contentWindow || event.origin !== window.location.origin) return;
  const message = event.data;
  if (!message || typeof message !== 'object') return;
  if (message.type === 'buddies-inited') {
    frame.dataset.initialized = 'true';
    return;
  }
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
        if (isStandaloneBrowser()) void refresh();
        else void refreshAgentProfiles();
        respond(false, 'Map types changed while you were editing. Close and reopen Map types to see the latest values.');
      } else respond(false, error.message || 'Could not save map types.');
    }
    return;
  }
  if (message.type === 'neural-map-active-agent' && typeof message.agentId === 'string') {
    if (state.data?.agents?.some((item) => item.id === message.agentId)) {
      neuralMapActiveAgentId = message.agentId;
      neuralMapSourceKey = neuralMapSourceInputs();
      if (neuralMapRoster) neuralMapRoster.active = message.agentId;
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
    if (kind === 'creation') return window.HexiGridCreations?.open(sourceId, sourceAgent.id);
    if (['agent-connection', 'continuity-lineage', 'continuity-draft', 'continuity-transfer', 'continuity-approval'].includes(kind)) {
      const snapshot = state.data;
      const missing = () => notify('This record is no longer available for this agent. Refresh the Neural Map.', true);
      const owned = row => row.id === sourceId && row.agentId === sourceAgent.id;
      const links = (snapshot.agentLinks || []).filter(item => item.agentId === sourceAgent.id);
      const approval = kind === 'continuity-approval' && (snapshot.continuityApprovals || snapshot.approvalRequests || [])
        .find(item => owned(item) && item.kind === 'continuity-export');
      if (kind === 'continuity-approval' && !approval) return missing();
      const transfer = kind === 'continuity-transfer';
      if (transfer && !(snapshot.continuityTransfers || []).some(owned)) return missing();
      const linkId = kind === 'agent-connection' ? sourceId : approval?.linkId ||
        (kind === 'continuity-draft' && links.find(link => link.continuityDraft?.id === sourceId)?.id);
      if ((kind === 'agent-connection' || linkId) && !links.some(link => link.id === linkId)) return missing();
      const view = linkId ? 'integrations' : 'agents';
      const [selector, key, id] = linkId ? ['#agentLinks [data-agent-link-id]', 'agentLinkId', linkId] :
        transfer ? ['#agentContinuityRecords [data-continuity-transfer-id]', 'continuityTransferId', sourceId] :
          ['#agentContinuityRecords [data-continuity-agent-id]', 'continuityAgentId', sourceAgent.id];
      showView(view);
      requestAnimationFrame(() => {
        if (state.data !== snapshot || state.activeView !== view) return;
        const target = [...document.querySelectorAll(selector)].find(row => row.dataset[key] === id);
        if (!target) return missing();
        const group = target.closest('details');
        if (group) group.open = true;
        target.scrollIntoView({ block: 'center' });
        target.focus({ preventScroll: true });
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
      await window.HexiGridEvaluationsUi?.open?.({ agentId: sourceAgent.id, runId: sourceId });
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

