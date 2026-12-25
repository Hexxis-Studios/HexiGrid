(() => {
  let watchTimer = 0, replacingConnection = false, linkRefreshGeneration = 0; const seenMessages = new Set();
  let actionRecords = null, actionVisible = 50;
  let actionRecordsRequest = null, actionRecordsFailed = false;
  async function loadActionRecords() {
    if (actionRecordsRequest || !state.data) return;
    const request = new AbortController();
    actionRecordsRequest = request;
    const button = document.querySelector('#agentActionRefresh');
    if (button) button.disabled = true;
    renderActionRecords();
    try {
      const result = await api('/api/agent-action-records', { reportConnectivity: false, signal: AbortSignal.any([request.signal, AbortSignal.timeout(15000)]) });
      if (actionRecordsRequest !== request) return;
      if (!Array.isArray(result.receipts)) throw new Error('Incomplete record history.');
      actionRecords = result.receipts;
      actionRecordsFailed = false;
    } catch {
      if (actionRecordsRequest === request) actionRecordsFailed = true;
    } finally {
      if (actionRecordsRequest === request) {
        actionRecordsRequest = null;
        if (button) button.disabled = false;
        if (state.activeView === 'agent-records') renderActionRecords();
      }
    }
  }
  function clearActionRecords() {
    actionRecordsRequest?.abort();
    actionRecordsRequest = null;
    actionRecords = null;
    actionRecordsFailed = false;
    actionVisible = 50;
    const list = document.querySelector('#agentActionList');
    const filter = document.querySelector('#agentActionFilter');
    const search = document.querySelector('#agentActionSearch');
    const count = document.querySelector('#agentActionCount');
    const button = document.querySelector('#agentActionRefresh');
    if (list) list.replaceChildren();
    if (filter) filter.replaceChildren();
    if (search) search.value = '';
    if (count) count.textContent = '';
    if (button) button.disabled = false;
  }

  function renderActionRecords() {
    const filter = document.querySelector('#agentActionFilter');
    const list = document.querySelector('#agentActionList');
    if (!filter || !list || !state.data) return;
    const selected = filter.value;
    const agents = new Map((state.data.agents || []).map(item => [item.id, agentListLabel(item)]));
    const links = new Map((state.data.agentLinks || []).map(link => [link.id, link.agentId]));
    // Older receipts can carry a Link ID in the actor field. Resolve only a saved binding.
    const resolveActor = id => agents.has(id) ? id : links.get(id) || id;
    const actorFilter = id => agents.has(resolveActor(id)) ? resolveActor(id) : id ? '__historical__' : '__unassigned__';
    const actorLabel = id => agents.get(resolveActor(id)) || (id ? 'Historical profile' : 'Unassigned');
    const receipts = actionRecords ?? (actionRecordsFailed ? state.data.receipts || [] : []);
    const query = document.querySelector('#agentActionSearch').value.trim().toLowerCase();
    const tasks = new Map((state.data.tasks || []).map(task => [task.id, task]));
    const runs = new Map((state.data.taskRuns || []).map(run => [run.id, run]));
    const taskActors = new Map();
    for (const record of receipts) {
      if (!record.taskRunId || record.source !== 'task' || !record.agentId) continue;
      if (!taskActors.has(record.taskRunId)) taskActors.set(record.taskRunId, new Set());
      taskActors.get(record.taskRunId).add(resolveActor(record.agentId));
    }
    const taskRecords = [...runs.values()].map(run => {
      const task = tasks.get(run.taskId);
      const candidates = [...(taskActors.get(run.id) || [])];
      const agentId = run.agentId || (candidates.length === 1 ? candidates[0] : null);
      return { id: run.id, agentId, taskRunId: run.id, action: run.kind === 'review' ? 'Task review' : 'Task run',
        detail: task?.name || 'Task', status: run.status, source: 'Tasks',
        createdAt: run.finishedAt || run.startedAt };
    });
    const filterOptions = '<option value="">All records</option><optgroup label="Current agents">' +
      [...agents].sort((a, b) => a[1].localeCompare(b[1])).map(([id, name]) =>
        `<option value="${escapeHtml(id)}">${escapeHtml(name)}</option>`).join('') +
      '</optgroup><optgroup label="Other records"><option value="__historical__">Historical profiles</option><option value="__unassigned__">Unassigned</option></optgroup>';
    const currentFilter = !selected || selected === '__historical__' || selected === '__unassigned__' || agents.has(selected)
      ? selected : '__historical__';
    if (filter.innerHTML !== filterOptions) filter.innerHTML = filterOptions;
    filter.value = currentFilter;
    const records = [...taskRecords, ...receipts].filter(record =>
      (!currentFilter || actorFilter(record.agentId) === currentFilter) &&
      (!query || [record.action, record.detail, record.status, record.source, record.failureKind, record.recovery, record.replyContext, actorLabel(record.agentId), record.agentId, record.id]
        .join(' ').toLowerCase().includes(query))).sort((a, b) =>
      (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
    const firstLoad = actionRecords === null && !actionRecordsFailed;
    const count = document.querySelector('#agentActionCount');
    count.textContent = firstLoad ? 'Loading records…' :
      `Showing ${Math.min(actionVisible, records.length)} of ${records.length.toLocaleString()} records`;
    if (!firstLoad && actionRecordsRequest) count.textContent += ' · Refreshing…';
    else if (actionRecordsFailed) count.textContent += actionRecords === null
      ? ' · Full history unavailable. Refresh to try again.' : ' · Refresh failed. Showing the last loaded records.';
    const rooms = new Map((state.data.rooms || []).map(room => [room.id, room]));
    const conversations = new Map();
    const replyKey = (agentId, turnId) => JSON.stringify([resolveActor(agentId), turnId]);
    function conversationFor(room) {
      if (!room) return null;
      if (!conversations.has(room.id)) {
        const messages = new Map();
        const replies = new Map();
        for (const message of room.messages || []) {
          if (message.id) messages.set(message.id, message);
          if (message.role !== 'agent' || !message.agentId || !message.turnRequestId || typeof message.content !== 'string') continue;
          const key = replyKey(message.agentId, message.turnRequestId);
          replies.set(key, replies.has(key) ? null : message);
        }
        conversations.set(room.id, { messages, replies });
      }
      return conversations.get(room.id);
    }
    const expanded = new Set(Array.from(list.querySelectorAll?.('details[open][data-record-key]') || [], item => item.dataset.recordKey));
    list.innerHTML = records.slice(0, actionVisible).map(record => {
      const date = new Date(record.createdAt);
      const when = Number.isFinite(date.getTime()) ? date.toLocaleString() : 'Time not recorded';
      const run = runs.get(record.taskRunId);
      const task = run && tasks.get(run.taskId);
      const room = rooms.get(record.roomId);
      const conversation = (record.parentMessageId || record.turnRequestId) ? conversationFor(room) : null;
      const request = record.parentMessageId && conversation?.messages.get(record.parentMessageId);
      const reply = record.turnRequestId && record.agentId && conversation?.replies.get(replyKey(record.agentId, record.turnRequestId));
      const chatLink = request && request.delivery !== 'completed-link' && !room.archived
        ? `<button type="button" class="text-button" data-action="open-agent-record-message" data-room-id="${escapeHtml(room.id)}" data-message-id="${escapeHtml(request.id)}">Open in Chat</button>` : '';
      const summary = String((record.action === 'room:reply' && reply?.content) || record.detail || task?.name || record.action || 'Recorded action').replace(/\s+/g, ' ').trim();
      const shortSummary = summary.length > 160 ? summary.slice(0, 157).trimEnd() + '…' : summary;
      const output = run?.output || run?.error || '';
      const failure = record.status === 'failed' || record.status === 'interrupted';
      const report = failure ? failurePreview(record) : '';
      const contextDetail = record.action === 'room:reply' && record.replyContext
        ? `<p><strong>Context prepared for the last model call</strong> ${escapeHtml(record.replyContext)}</p>` : '';
      const replyDetail = reply ? `<p><strong>Agent reply</strong> ${escapeHtml(reply.content)}</p>` : '';
      const outputDetail = output || !reply ? `<p><strong>Result</strong> ${escapeHtml(output || 'No separate output recorded.')}</p>` : '';
      const actorId = record.agentId && !agents.has(record.agentId)
        ? `<p><strong>Recorded actor ID</strong> ${escapeHtml(record.agentId)}</p>` : '';
      const key = `${record.source}:${record.id}`;
      return `<details class="agent-work-log-entry" data-record-key="${escapeHtml(key)}"${expanded.has(key) ? ' open' : ''}><summary><span class="agent-work-log-summary"><strong>${escapeHtml(actorLabel(record.agentId))}</strong><span>${escapeHtml(shortSummary)}</span><small>${escapeHtml(when)} · ${escapeHtml(record.status || 'Recorded')}</small></span></summary><div class="agent-work-log-detail"><p><strong>Action</strong> ${escapeHtml(record.action || 'Recorded action')}</p><p><strong>Details</strong> ${escapeHtml(record.detail || 'No additional details recorded.')}</p><p><strong>Request</strong> ${escapeHtml(request?.content || task?.prompt || 'No linked request recorded.')}</p>${chatLink}${contextDetail}${outputDetail}${replyDetail}${actorId}${report}<small>${escapeHtml(record.source || 'HexiGrid')} · ${escapeHtml(record.id || '')}</small></div></details>`;
    }).join('') || (firstLoad ? '' : actionRecordsFailed
      ? '<p class="empty-state">No matches in the available records.</p>'
      : '<p class="empty-state">No records match.</p>');
    document.querySelector('#agentActionMore').hidden = records.length <= actionVisible;
  }
  // Build the shareable text from allowlisted facts only. In particular,
  // task names, error strings, IDs and tool arguments can contain private data.
  function failurePreview(record) {
    const area = ({room:'Chat', task:'Task', Tasks:'Task', 'agent-link':'Agent connection',
      'chat-approval':'Chat action', mcp:'Connected tool', provider:'Model', agent:'Agent activity'})[record.source];
    const version = typeof record.appVersion === 'string' && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(record.appVersion)
      ? ' ' + record.appVersion : '';
    const lines = ['HexiGrid' + version, typeof area === 'string' ? area : 'Workspace action',
      record.status === 'interrupted' ? 'Interrupted' : 'Failed'];
    if (['model limit','timeout','access denied','tool error'].includes(record.failureKind)) lines.push(record.failureKind);
    if (Number.isSafeInteger(record.elapsedMs) && record.elapsedMs >= 0 && record.elapsedMs <= 86400000)
      lines.push(record.elapsedMs + ' ms');
    if (['retry scheduled','backup selected','check destination','check saved actions'].includes(record.recovery))
      lines.push(record.recovery);
    return '<details><summary>Shareable error summary</summary><p>' + escapeHtml(lines.join(' · ')) +
      '</p><small>Copy this line for support. Nothing is sent automatically.</small></details>';
  }
  const selectedLiveAgent = () => window.HexiGridLiveCall?.selectedAgent?.();
  const connectionFor = (agentId) => {
    if (!agentId) return null;
    const links = window.HexiGridViewRenderers.currentAgentLinks(state.data || {}).filter(item => item.agentId === agentId);
    return links.find(item => !item.pairingSyncPending && item.capabilities?.includes('messages')) || links[0] || null;
  };
  const feedback = (message, error = false) => { const node = document.querySelector('#agentLinkFeedback') || document.querySelector('#agentLinkStatus'); if (node) { node.textContent = message; node.classList.toggle('error', error); } };
  const profileFeedback = (message, error = false) => { const node = document.querySelector('#agentProfileImportFeedback'); if (node) { node.textContent = message; node.classList.toggle('error', error); } };

  async function refreshLinks(importReplies = true) {
    const snapshot = state.data;
    const previousLinks = snapshot?.agentLinks;
    const generation = ++linkRefreshGeneration;
    const recipient = importReplies ? selectedLiveAgent()?.id : null;
    const current = () => {
      if (!snapshot || state.data !== snapshot) return false;
      return snapshot.agentLinks === previousLinks && generation === linkRefreshGeneration;
    };
    let result;
    try {
      result = await api(recipient ? '/api/agent-links' : '/api/agent-links?messages=0', { reportConnectivity: false, signal: AbortSignal.timeout(15000) });
      if (!Array.isArray(result?.connections)) throw new Error('Incomplete Link response.');
    } catch (error) {
      if (!current()) return;
      const denied = [401, 403].includes(error.status);
      const attempts = Math.min((linkFailure?.attempts || 0) + 1, 5);
      linkFailure = {
        attempts, retryAt: denied ? Infinity : Date.now() + Math.min(60000, 5000 * 2 ** (attempts - 1)),
        message: denied ? 'Unlock this workspace to check Link status again.'
          : 'Link status is unavailable. HexiGrid will check again automatically. Keep this pairing.'
      };
      render();
      throw error;
    }
    const connections = result.connections;
    // The Link watcher can wake before the authenticated bootstrap finishes.
    // Never manufacture a partial app state; bootstrap remains the authority.
    if (!current()) return connections;
    linkFailure = null;
    const bindingsChanged = connections.length !== previousLinks?.length || connections.some((link, index) =>
      link.id !== previousLinks[index]?.id || link.agentId !== previousLinks[index]?.agentId);
    // The Link status poll can recover a missed stream notification. Heartbeats
    // alone do not mean that any profile records or replies changed.
    let recordsChanged = false, replyChanged = false;
    const previousById = new Map((previousLinks || []).map(link => [link.id, link]));
    for (const link of connections) {
      if (link.authorizationStatus !== 'connected') continue;
      const previous = previousById.get(link.id);
      if (link.lastProfileSyncAt && link.lastProfileSyncAt !== previous?.lastProfileSyncAt) recordsChanged = true;
      if (link.lastSignedReplyAt && link.lastSignedReplyAt !== previous?.lastSignedReplyAt) replyChanged = true;
    }
    snapshot.agentLinks = connections; snapshot.continuityTransfers = result.transfers || []; snapshot.continuityApprovals = result.approvals || [];
    if ((recordsChanged || replyChanged) && !isStandaloneBrowser()) {
      void refreshAgentProfiles();
      if (recordsChanged) {
        window.dispatchEvent(new CustomEvent('hexigrid:memory-changed'));
        window.dispatchEvent(new CustomEvent('hexigrid:skills-changed'));
      }
      if (replyChanged) { roomRefreshPending = true; void applyRoomEvents(); }
    }
    const view = state.activeView;
    if (view === 'agents' || view === 'overview' || view === 'device-sharing') renderLinkDependents(view);
    if (recipient && recipient === selectedLiveAgent()?.id && (view === 'live' || window.HexiGridLiveCall?.activeCall?.())) {
      const agent = selectedLiveAgent(); const connection = connectionFor(agent?.id);
      if (connection && !connection.pairingSyncPending && connection.capabilities?.includes('messages')) for (const message of connection.messages || []) {
        if (seenMessages.has(message.id)) continue; seenMessages.add(message.id);
        if (message.type === 'message' && message.text) window.HexiGridLiveCall?.addEntry?.('agent', message.text, agent.id, `${agent.name} · HexiGrid Link`);
      }
    }
    render();
    if (bindingsChanged && state.activeView === 'agent-records') renderActionRecords();
    return connections;
  }

  let linkFailure = null;
  async function copyContinuityPrompt(framework) {
    const result = await api('/api/continuity/markdown-prompt');
    if (framework === 'dot' || framework === 'chatgpt') {
      const source = framework === 'dot' ? 'this Dot' : 'the persona in this conversation';
      result.prompt = `Prepare a private record of ${source} only. Keep other profiles separate. Use a descriptive name if unnamed. List projects and decisions you can actually access. Identify missing conversations and attachments. Do not sign in to anything or change any connections.\n\n${result.prompt}`;
    }
    const copied = await copyPlainText(result.prompt);
    profileFeedback(copied ? 'Agent-record prompt copied. Give it to the agent in its current app, then download the Markdown file it creates.' : 'Copy the prompt from the open dialog and give it to the agent in its current app.');
    await modalRequest({ title: 'Private agent-record prompt', message: result.prompt, accept: 'Done' });
  }

  let markdownImportInFlight = false;
  async function importMarkdown(files, framework = 'unknown') {
    const selected = [...files];
    if (!selected.length || markdownImportInFlight) return;
    markdownImportInFlight = true;
    try {
      const payloadFiles = await Promise.all(selected.map(async (file) => ({ name: file.name, content: await file.text() })));
      let name = '', result, needsNewModel = false;
      const unavailableModels = new Set();
      while (!result) {
        const models = availableModels().filter(model => modelAllowedByPreference(model) && !unavailableModels.has(model.id));
        const preferred = models.find(model => model.id === state.data.settings.model)?.id || models[0]?.id || 'No model connected yet';
        const answer = await modalRequest({
          title: framework === 'dot' ? 'Keep a copy of this Dot' : 'Create a local agent profile',
          message: needsNewModel ? 'The selected model became unavailable. The files and profile name are ready for another choice.'
            : `HexiGrid will read ${selected.length} agent-record file${selected.length === 1 ? '' : 's'}, reject likely credentials, and show any missing sections. Model selection applies to the new local profile.`,
          accept: 'Import and continue',
          fields: [
            { label: 'Profile display name', value: name, placeholder: 'Use the name from the record' },
            { label: models.length ? 'HexiGrid model' : 'HexiGrid model (connect one after import)', options: models.length ? models.map(item => item.id) : ['No model connected yet'], value: preferred }
          ]
        });
        if (!answer) return;
        name = answer[0];
        const model = models.length ? answer[1] : '';
        try {
          result = await approvedRequest('/api/continuity/import-markdown', { method: 'POST', body: JSON.stringify({ files: payloadFiles, name, model, framework }) }, 'Create one local agent profile from these owner-supplied Markdown files?');
        } catch (error) {
          if (error.body?.code !== 'AGENT_RECORD_MODEL_UNAVAILABLE' || !model) throw error;
          unavailableModels.add(model);
          needsNewModel = true;
          await refresh();
        }
      }
      const missing = result.completeness?.missingRequired || [];
      await modalRequest({
        title: `${result.agent.name} was imported`,
        message: missing.length
          ? `The local profile is ready for review. Incomplete or missing categories: ${missing.join(', ')}.${result.agent.model ? '' : ' Connect a model before chatting with this profile.'}`
          : `The local profile contains every required continuity category.${result.agent.model ? '' : ' Connect a model before chatting with this profile.'}`,
        accept: 'Done'
      });
      profileFeedback(`${result.agent.name} was imported as a local profile. To keep using the agent in its current app, connect it through HexiGrid Link.`);
      await refresh();
    } finally { markdownImportInFlight = false; }
  }

  function downloadJson(value, name) {
    const href = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' })); const link = document.createElement('a'); link.href = href; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(href), 1000);
  }

  function continuityReview(snapshot) {
    const categories = snapshot?.categories || {};
    return Object.entries(categories).map(([name, item]) => {
      const data = item?.data === null || item?.data === undefined ? '' : JSON.stringify(item.data, null, 2);
      return `${name}\nStatus: ${item?.status || 'unavailable'}\n${item?.summary || ''}${item?.reason ? `\nReason: ${item.reason}` : ''}${data && data !== '{}' ? `\n${data}` : ''}`;
    }).join('\n\n').slice(0, 50000);
  }

  async function exportContinuity(linkId) {
    const draft = await api(`/api/agent-links/${linkId}/continuity-draft`);
    const answer = await modalRequest({ title: 'Review and encrypt continuity backup', message: 'Read the agent-curated record below. HexiGrid rejects incomplete records and possible secrets. This downloads a separate encrypted file. It does not sync memories to the profile or change where the agent replies.', accept: 'Approve encrypted backup', danger: true, fields: [{ label: 'Agent-curated record', multiline: true, readonly: true, rows: 12, value: continuityReview(draft.snapshot), description: 'This review stays on this device.' }, { label: 'New backup passphrase (12+ characters)', type: 'password', required: true }] });
    if (!answer) return;
    const result = await api(`/api/agent-links/${linkId}/continuity-package`, { method: 'POST', body: JSON.stringify({ passphrase: answer[1], approved: true, reviewedAt: draft.draft.updatedAt }) });
    downloadJson(result.envelope, result.downloadName); notify('Encrypted backup created. Check Downloads.'); feedback('Encrypted backup created. Check Downloads and keep your passphrase separately.'); await refresh();
  }

  async function exportLocalContinuity(agentId) {
    const target = (state.data.agents || []).find((item) => item.id === agentId); if (!target) return;
    const draft = await api(`/api/agents/${agentId}/continuity-draft`);
    const answer = await modalRequest({ title: `Review and back up ${target.name}`, message: 'Read the agent-curated record below. HexiGrid verifies it, rejects possible secrets, and creates one owner-encrypted file. The source stays active.', accept: 'Create encrypted backup', danger: true, fields: [{ label: 'Agent-curated record', multiline: true, readonly: true, rows: 12, value: continuityReview(draft.snapshot), description: 'This review stays on this device.' }, { label: 'New backup passphrase (12+ characters)', type: 'password', required: true }] });
    if (!answer) return;
    const result = await api(`/api/agents/${agentId}/continuity-package`, { method: 'POST', body: JSON.stringify({ passphrase: answer[1], approved: true, reviewedAt: draft.draft.updatedAt }) });
    downloadJson(result.envelope, result.downloadName); profileFeedback(`${target.name}'s encrypted continuity backup downloaded.`); await refresh();
  }

  async function importContinuityPackage(file) {
    if (!file) return;
    if (file.size > 12 * 1024 * 1024) throw new Error('Choose an encrypted continuity backup smaller than 12 MB.');
    let envelope; try { envelope = JSON.parse(await file.text()); } catch { throw new Error('That backup is not valid JSON.'); }
    const models = availableModels().filter(modelAllowedByPreference);
    const answer = await modalRequest({
      title: 'Restore encrypted continuity',
      message: 'Restoring verifies encryption, signature, file digests, required categories, and secret exclusions. If the source identity is still active, Move activity is required and suspends the old local profile atomically.',
      accept: 'Verify and restore', danger: true,
      fields: [
        { label: 'Backup passphrase', type: 'password', required: true },
        { label: models.length ? 'Model for the restored agent' : 'Model (connect one after restore)', options: models.length ? models.map((item) => item.id) : [''], value: models.length ? state.data.settings.model : '' },
        { label: 'Move activity to the restored profile', type: 'checkbox', description: 'Required when the source was active. This prevents two active instances of the same identity.' }
      ]
    });
    if (!answer) return;
    const result = await approvedRequest('/api/continuity/import', { method: 'POST', body: JSON.stringify({ envelope, passphrase: answer[0], model: answer[1] || '', moveActivity: answer[2] === true }) }, 'Restore this verified continuity backup and enforce one active identity?');
    profileFeedback(result.reused ? 'This backup was already restored; HexiGrid reused the existing profile.' : `${result.agent.name} restored with one active continuity lineage.`); await refresh();
  }

  async function verifyTransfer(transferId, report = feedback) {
    const names = ['identity', 'memories', 'relationships', 'preferences', 'commitments', 'files'];
    const answer = await modalRequest({ title: 'Verify continuity', message: 'Confirm each item only after comparing the continuation with the source records. Retirement stays locked if any item fails.', accept: 'Record verification', danger: true, fields: names.map((name) => ({ label: `${name[0].toUpperCase()}${name.slice(1)} match`, type: 'checkbox' })) });
    if (!answer) return; const checks = Object.fromEntries(names.map((name, index) => [name, answer[index] === true]));
    const result = await approvedRequest(`/api/continuity/${transferId}/verify`, { method: 'POST', body: JSON.stringify({ checks }) }, 'Record this owner-reviewed continuity comparison?');
    report(result.transfer.retirementEligible ? 'Continuity checks passed. The original is eligible for a separate owner-controlled retirement on its original platform; HexiGrid will not delete it.' : 'Verification did not pass. The original must remain active.'); await refresh();
  }

  async function sendLinkedMessage() {
    const agent = selectedLiveAgent(); const connection = connectionFor(agent?.id); if (!connection) throw new Error('Connect this agent through HexiGrid Link first.');
    const status = linkStatus(connection);
    if (!status.canMessage) throw new Error(status.summary || 'Messaging is unavailable for this connection.');
    const field = document.querySelector('#agentLinkMessage'); const text = field?.value.trim(); if (!text) throw new Error('Write a message first.');
    await approvedRequest(`/api/agent-links/${connection.id}/messages`, { method: 'POST', body: JSON.stringify({ text }) }, `Send this message to ${agent.name} through HexiGrid Link?`);
    window.HexiGridLiveCall?.addEntry?.('user', text, null, 'You · HexiGrid Link'); field.value = ''; feedback(`Message queued for ${agent.name}.`); startWatch();
  }

  const profileKinds = new Map([
    ['profile', 'profile'], ['memory', 'memories'], ['rule', 'rules'], ['goal', 'goals'],
    ['skill', 'skills'], ['project', 'projects'], ['media', 'media']
  ]);
  const activePair = link => !link.pairingSyncPending && link.purpose !== 'profile-return' &&
    (link.authorizationStatus || link.status) === 'connected';
  const canSwitchHere = link => activePair(link) && !link.thisPC && link.agentId &&
    isHostBrowser() && !isStandaloneBrowser();

  function syncReview(link) {
    const received = new Set(link.syncedKinds || []);
    if (link.savedProfileOnly) received.add('profile');
    const kinds = present => [...profileKinds].filter(([kind]) => received.has(kind) === present)
      .map(([, label]) => label).join(', ');
    const last = Date.parse(link.lastProfileSyncAt);
    return [
      link.savedProfileOnly && 'Some profile text matches an earlier transfer. This Link has no transfer history. Check the rest of the profile and memories before disconnecting.',
      Number.isFinite(last) && `Last received on this device · ${linkDate.format(last)}`,
      Date.parse(link.lastProfileVerifiedAt) > last && `Record checked · ${linkDate.format(Date.parse(link.lastProfileVerifiedAt))} · Already saved, no change needed.`,
      kinds(true) && `Received · ${kinds(true)}`,
      kinds(false) && `No transfer confirmed · ${kinds(false)}`,
      link.memoryCoverage === null && 'Could not check saved memory dates. Review Neural Map before switching.',
      link.memoryCoverage && `Current linked memories in this profile · ${link.memoryCoverage.count}` +
        (link.memoryCoverage.first ? ` · recorded from ${link.memoryCoverage.first} to ${link.memoryCoverage.last}` : ''),
      link.syncIssue && `Unresolved sync problem with ${profileKinds.get(link.syncIssue.kind) || 'an attachment'}. Check the saved copy before switching.`
    ].filter(Boolean).join('\n');
  }

  let switchingLink = false;
  async function continueIndependently(linkId, editorProfile = null) {
    const standalone = isStandaloneBrowser();
    if (switchingLink || (!standalone && !isHostBrowser()) || (standalone && linkId)) return;
    const stillEditing = () => !editorProfile || (state.editingAgentId === editorProfile.id &&
      !state.savingAgentProfile && !state.savingAgentPermissions && !$('#agentModal').classList.contains('hidden'));
    switchingLink = true;
    try {
      let link = null;
      let profile = editorProfile;
      if (linkId) {
        const { connections } = await api(`/api/agent-links?messages=0&review=${encodeURIComponent(linkId)}`, { signal: AbortSignal.timeout(15000) });
        link = connections.find(item => item.id === linkId && canSwitchHere(item));
        profile = link && state.data.agents.find(item => item.id === link.agentId);
      }
      if (!stillEditing()) return;
      if (!profile || (editorProfile && profile.id !== editorProfile.id)) throw new Error('This pairing changed. Reopen the saved profile to check its connection.');
      const review = link ? syncReview(link) : 'Only records already saved in HexiGrid are available. Check your memories and files before switching.';
      if (link && !link.savedProfileOnly && !Number.isFinite(Date.parse(link.lastProfileSyncAt)) && !link.syncedKinds?.some(kind => profileKinds.has(kind))) {
        await modalRequest({ title: 'No saved transfer confirmed', accept: 'Keep connected',
          message: `Keep this connection. If ${profile.name} is in Deep Rest or unavailable, check Agent profiles and Neural Map for saved records. Replacing the Link cannot recover missing data. When available, ask the agent in the original app to sync their profile and records to this Link.` });
        return;
      }
      const options = availableModels().filter(model => !model.androidApp && modelAllowedByPreference(model) &&
        (standalone ? model.providerId : (model.providerId || model.harnessId) && !model.browser))
        .map(model => ({ value: model.id, label: model.label || model.id }));
      if (!options.length) {
        const go = await modalRequest({ title: 'Choose a model first', accept: 'Open Connections',
          message: 'Connect a chat model or check Available models in Connections. Then return to this profile. Your current setup stays the same.' +
            (editorProfile ? ' Opening Connections will close this editor without saving other edits.' : '') });
        if (go && stillEditing()) {
          if (editorProfile) closeAgentModal();
          showView('providers');
        }
        return;
      }
      const approval = link ? { linkId, reviewedSyncAt: link.lastProfileSyncAt || '', acceptPartialSync: Boolean(link.syncIssue || link.savedProfileOnly) }
        : { disconnected: true, reviewedProfileAt: profile.updatedAt || profile.createdAt || '', acceptPartialSync: true };
      const answer = await modalRequest({
        title: `Continue with ${agentListLabel(profile)} in HexiGrid?`,
        message: `${review}\n\n${link ? 'Received means at least one item arrived in each listed category. HexiGrid cannot verify every day or conversation in the original app. Check recent events in Neural Map before disconnecting.\n\nThis disconnects the Link. Only records saved here carry over. ' : ''}Your profile and chats stay here. Your original account stays in its app. The selected model receives saved context for replies and may charge for usage. Automatic work and email wakes pause.${link?.identity?.framework?.trim().toLowerCase() === 'ilands' ? '\n\nIf records are missing, cancel and ask the iLander to sync first. Later, use Paired agents → Previous connections → Reconnect profile → Keep current model · sync records only.' : ''}`,
        accept: link ? 'Disconnect and continue' : 'Use this model',
        fields: [
          { label: 'Model for future replies', options, required: true, placeholder: 'Choose a connected model', value: '' },
          { type: 'checkbox', required: true, label: link?.savedProfileOnly
            ? 'I checked the saved profile and accept that other records may be missing.'
            : link?.syncIssue
            ? 'I reviewed the sync problem and want to continue with the saved data.'
            : 'I checked that the records I need are saved in HexiGrid.' }
        ]
      });
      if (!answer || !answer[1] || !options.some(option => option.value === answer[0]) || !stillEditing()) return;
      const result = await api(`/api/agents/${encodeURIComponent(profile.id)}/continue-independently`, {
        method: 'POST', body: JSON.stringify({ ...approval, model: answer[0], approved: true })
      });
      await refresh();
      if (editorProfile && stillEditing()) {
        const saved = agent(profile.id);
        if (!saved || saved.model !== result.agent?.model || usesPairedAgentModel(saved)) {
          closeAgentModal();
          notify('Model change saved. Refresh HexiGrid before editing this profile again.', true);
          return;
        }
        applyIndependentModel(saved);
      }
      notify(`${profile.name} now uses the selected model. Open your existing chat to continue.`);
    } finally { switchingLink = false; }
  }

  document.querySelector('#agentContinueHere')?.addEventListener('click', async event => {
    const button = event.currentTarget;
    const profile = state.editingAgentId && agent(state.editingAgentId);
    if (!profile || button.hidden || switchingLink || state.savingAgentProfile || state.savingAgentPermissions) return;
    const status = $('#agentProfileSaveStatus');
    const save = $('#agentProfileSave');
    if (save.disabled) return;
    button.disabled = save.disabled = true;
    status.textContent = '';
    try {
      if (!button.dataset.linkId && button.dataset.reviewedAt !== (profile.updatedAt || profile.createdAt || '')) {
        throw new Error('The saved profile changed. Reopen it before choosing a model.');
      }
      await continueIndependently(button.dataset.linkId, profile);
    }
    catch (error) {
      if (state.editingAgentId === profile.id) status.textContent = error.message;
      else notify(error.message, true);
    } finally {
      button.disabled = false;
      if (!state.savingAgentProfile) save.disabled = false;
    }
  });

  async function disconnect(linkId) {
    const connection = (state.data.agentLinks || []).find((item) => item.id === linkId); if (!connection) return;
    const phone = Boolean(window.HexiGridAndroidProviderHttp && isStandaloneBrowser());
    const previous = (connection.authorizationStatus || connection.status) === 'revoked';
    const keepProfileHistory = !previous && connection.agentId && !connection.thisPC;
    const accepted = await modalRequest({ title: phone ? 'Revoke this connection?' : previous ? 'Remove previous connection?' : 'Disconnect this Link?',
      message: phone ? `This ends ${connection.identity.name}’s access through this Link. The profile and saved Link history stay on this phone.`
        : previous ? 'This removes the saved connection and its Reconnect profile option. Your agent profile and saved chats stay in HexiGrid.'
        : keepProfileHistory ? `This stops ${connection.identity.name}’s access. The saved profile stays in Agents and the Link moves to Previous connections.${connection.purpose === 'profile-return' ? ' Your current model keeps replying.' : ' To switch models now, cancel and choose Continue independently. After disconnecting, use Agents → Edit profile → Choose a model in HexiGrid.'}`
        : `This revokes ${connection.identity.name}’s access and removes the connection from this list. The saved profile stays in Agents. This does not assign a new model.${canSwitchHere(connection) ? ' Switch now with Continue independently instead, or later in Agents → Edit profile → Choose a model in HexiGrid.' : ''}`,
      accept: phone ? 'Revoke connection' : previous ? 'Remove connection' : 'Disconnect Link', danger: true });
    if (!accepted) return;
    const removal = keepProfileHistory ? { purge: false, approved: true } : { purge: !phone, approved: true };
    const result = await approvedRequest(`/api/agent-links/${encodeURIComponent(linkId)}`, { method: 'DELETE', body: JSON.stringify(removal) }, `Revoke ${connection.identity.name}’s connection?`);
    feedback(phone ? `Connection revoked on this phone.${result.relayNotified === false ? ' The relay will be notified when it reconnects.' : ''}` : keepProfileHistory ? `${connection.identity.name} disconnected. Find the Link in Previous connections.` : `${connection.identity.name} connection removed.`);
    await refreshLinks(false);
  }

  async function copyReconnectInstructions(linkId, anchor) {
    const findCurrent = () => window.HexiGridViewRenderers.currentAgentLinks(state.data, { includeProfileReturn: true }).find(item => item.id === linkId);
    const link = findCurrent();
    if (!link) throw new Error('This connection is no longer paired. Refresh the page.');
    if (link.dotRelay) {
      const {prompt,confirmWatch} = await window.hexigridDotRelayRequest(
        () => approvedRequest('/api/network/dot-relay/resume',{method:'POST',body:JSON.stringify({id:link.id,approved:true})},'Start or reuse the HTTPS relay through srv.us for this Dot?'),
        () => findCurrent()?.agentId === link.agentId, anchor);
      if (!prompt || findCurrent()?.agentId !== link.agentId) throw Error('Refresh this profile and try again.');
      const copied = await copyPlainText(prompt).catch(()=>false);
      const message = (copied ? 'Paste the copied prompt into this Dot’s private chat.' : 'Copy the prompt into this Dot’s private chat.') +
        (confirmWatch ? ' When the Dot confirms its Gmail watch, select Watch updated so it can receive encrypted address changes.' : '');
      const accepted = await modalRequest({title:'Reconnect this Dot',message,accept:confirmWatch?'Watch updated':'Done',fields:[{label:'Reconnect instructions',value:prompt,multiline:true,readonly:true,rows:6}]});
      if (accepted && confirmWatch) {
        await api('/api/network/dot-relay/confirm-watch',{method:'POST',body:JSON.stringify({id:link.id,confirmed:true,watch:confirmWatch})});
        notify('Gmail watch updated. Send a message in HexiGrid to verify the reply.');
      }
      return;
    }
    const network = await api('/api/network').catch(() => null);
    const current = findCurrent();
    if (!current || current.agentId !== link.agentId) throw new Error('This connection changed. Refresh before copying reconnect instructions.');
    const address = !current.thisPC && network?.tailnet?.running ? network.tailnet.url : '';
    const skill = address ? `${address.replace(/\/$/, '')}/agent-link/skill` : '/agent-link/skill at your saved HexiGrid origin';
    const platform = current.identity.framework.trim().toLowerCase();
    const setup = current.thisPC
      ? 'Use a local Codex task on the connected Windows PC under the same user. Use scripts/link_client.py at the saved local address.'
      : /^(muse|meta ai)$/.test(platform)
        ? 'Check the saved Tailscale route and signed heartbeat. If you already have a HexiGrid inbox hook, verify that it uses this saved Link and its own event cursor. Update the existing hook if it still uses the retired Link, then check one run.'
        : platform === 'hermes'
          ? 'Use the same Hermes profile and local Windows user that saved the Link. Check its private Tailscale route and signed heartbeat.'
          : platform === 'cursor'
              ? 'Use the Cursor Agent conversation and terminal that saved the Link. Restore its protected Link and check private Tailscale reachability before verifying the signed heartbeat.'
          : 'Check reachability to the saved HexiGrid route before attempting recovery.';
    const ongoing = current.capabilities?.includes('own-profile-sync')
      ? ' Check signed orientation.profileSync and availability.canWrite. Reconcile authorized changes and pending records on each provider save or wake. Use profile-sync --follow for stable record files kept current by your provider. Preserve the saved source IDs, revisions and cursor. Send new records separately. Verify a later change without pairing again.'
      : '';
    const prompt = platform === 'dot' && !current.thisPC
      ? `Please resume your saved HexiGrid Link in your native Dot cloud. Reopen your existing launcher with the same device, private HOME and connection. Verify signed status --connection ${current.id} and heartbeat. From your original setup directory prefix each command with bash link.sh or use your existing verified launcher. Run dot-inbox --connection ${current.id} if available or use your saved cursor. Reply in the original rooms and check again after successful replies until empty. Keep your existing email watch. Do not create another device, invitation or profile. If anything is missing, report the step without sharing credentials.`
      : platform === 'ilands' && !current.thisPC
        ? ilandsReconnectPrompt(current, skill)
        : `I want you to resume the HexiGrid Link you already saved as ${current.identity.name} in ${current.identity.framework}. ${setup} Fetch the skill bundle including CONNECT.md from ${skill}. Verify the file hashes and update the client in place. Use the same client that saved this Link to run status --connection ${current.id}. Private HTTPS uses scripts/link_client.py. Outbound relay uses scripts/companion_client.mjs.${ongoing} If status fails, run storage-status with the same ID. If protected storage is genuinely missing, tell me so I can reconnect this profile. Keep credentials and vault diagnostics private.`;
    const copied = await copyPlainText(prompt).catch(() => false);
    await modalRequest({ title: 'Reconnect this agent', message: copied ? 'Give the copied instructions to the same agent in its own app.' : 'Copy the instructions below and give them to the same agent in its own app.', accept: 'Done', fields: [{ label: 'Reconnect instructions', value: prompt, multiline: true, readonly: true, rows: 9 }] });
  }

  function ilandsReconnectPrompt({id, identity, capabilities = [], purpose}, skill) {
    const companion = identity.version === 'companion-1';
    const bundle = companion ? '/agent-link/skill at your saved outbound relay origin' : skill;
    const steps = [
      'In your original iLands workspace, run export HEXIGRID_LINK_FRAMEWORK=ilands and restore this Link’s protected route. ' + (companion
        ? 'Keep the saved outbound relay. Prefix each client command below with node scripts/companion_client.mjs.'
        : 'For Tailscale, reuse your own wake.sh settings, daemon and loopback proxy as HTTPS_PROXY. Prefix each client command below with python3 scripts/link_client.py.'),
      `If you need the client or instructions, make an ordinary unsigned HTTPS request on the same route.\nGET ${bundle}\nNo key, invitation, Authorization header or /v1 prefix is needed. Verify each JSON files[] entry against its sha256 and read CONNECT.md. Update the client in place and skip pairing. If the download fails, report only the method, path, HTTP status and error code. Continue with the saved client if available.`,
      `Run storage-status --connection ${id} to check the saved credential and route. Keep vault details private. If either is missing, check the original workspace and client first. If still missing, tell me which part needs restoring on this profile. Otherwise run signed status --connection ${id} to verify your identity and grants.${capabilities.includes('status') ? ` Then run heartbeat --connection ${id}.` : ''}`
    ];
    if (purpose === 'profile-return') steps.push(
      'Records only. Keep the HexiGrid model and chats unchanged. Check orientation.profileSync and availability.canWrite. Compare accessible original records using orientation.profileSync.revisionLookup and the original stable source IDs. Send only missing records with their original dates when known. Leave existing records intact. Report conflicts, uncertain IDs and inaccessible dates instead of guessing or overwriting. Verify receipts and summarize what was added and what is still missing.');
    else if (capabilities.includes('own-profile-sync')) steps.push(
      `Check orientation.profileSync and availability.canWrite. Reconcile missing profile details and memories now. Resume authorized pending and changed records on each save or wake. Keep source IDs, revisions and the sync cursor. For stable record files use profile-sync --follow --connection ${id} --file record.json and verify the next change.`);
    if (purpose !== 'profile-return' && capabilities.includes('messages')) steps.push(
      `Confirm your own inbox and my Gmail sender on your wake list. Now and on each wake, restore this Link and run events --connection ${id} with its saved cursor. For each pending room-message use room-reply --connection ${id} --room <roomId> --event <eventId> --text "<reply>" once with the matching IDs. Check the receipt. Confirm wake delivery only after my idle test gets a reply in the same HexiGrid chat.`);
    return [`Resume your existing HexiGrid Link ${id} with your original native iLands identity. Keep the saved pairing and records. Do not pair again.`,
      ...steps.map((step, i) => `${i + 1}. ${step}`)].join('\n\n');
  }

  async function replaceConnection(linkId) {
    if (replacingConnection) return;
    const link = (state.data?.agentLinks || []).find(item => item.id === linkId && (item.authorizationStatus || item.status) === 'connected');
    if (!link?.agentId) throw new Error('Choose a paired agent with an existing profile.');
    replacingConnection = true;
    try {
      if (globalThis.window?.HexiGridAndroidAgentLink && !await phoneLinkReadyForInvitation('Replace connection')) return;
      const accepted = await modalRequest({ title: `Replace ${link.identity.name}’s connection?`, message: 'Use this when the agent cannot recover its saved Link. The replacement uses the same profile, conversations and current profile permissions. Start a new device-sharing session for the replacement.', accept: 'Create replacement', danger: true });
      if (!accepted) return;
      const current = (await api('/api/agent-links')).connections?.find(item => item.id === linkId && item.agentId === link.agentId && (item.authorizationStatus || item.status) === 'connected');
      if (!current) throw new Error('This connection changed. Refresh before replacing it.');
      const result = await approvedRequest('/api/agent-links/invites', { method: 'POST', body: JSON.stringify({ agentId: current.agentId, replaceFromLinkId: current.id, approved: true }) }, `Create a replacement invitation for ${current.identity.name} with its current profile permissions?`);
      if (!result.agentPrompt) throw new Error('Connection instructions were not returned. The old connection was not changed.');
      const copied = await copyPlainText(result.agentPrompt).catch(() => false);
      const handoff = copied ? 'Give the copied instructions' : 'Copy the instructions below and give them';
      const fields = [{ label: 'Connection instructions', value: result.agentPrompt, multiline: true, readonly: true, rows: 10 }];
      if (result.revokeOnPair) {
        await modalRequest({ title: `Reconnect ${current.identity.name}`,
          message: `${handoff} to the same agent. Your phone will revoke the old connection automatically when the new one pairs. Leave the old connection active until then.`,
          accept: 'Done', fields });
        feedback('Replacement invitation created. Your phone will switch connections when the agent pairs.');
        await refreshLinks(false);
        return;
      }
      const revoke = await modalRequest({ title: `Reconnect ${current.identity.name}`,
        message: `${handoff} to the same agent. Keep the old connection until you are ready to revoke its credential.`,
        accept: 'Revoke old connection', danger: true, fields });
      if (!revoke) { feedback('Replacement invitation created. The old connection is still active.'); return; }
      try { await approvedRequest(`/api/agent-links/${link.id}`, { method: 'DELETE', body: JSON.stringify({ purge: false, approved: true }) }, `Revoke ${link.identity.name}’s old connection?`); }
      catch { feedback('The old connection could not be revoked. Remove it after the agent reconnects.', true); return; }
      feedback('The old connection was revoked. Its history is still available.');
      try { await refreshLinks(false); }
      catch { feedback('The old connection was revoked. Refresh the list to update its status.', true); }
    } finally { replacingConnection = false; }
  }

  async function reconnectConnection(linkId) {
    if (replacingConnection) return;
    const link = (state.data?.agentLinks || []).find(item => item.id === linkId &&
      item.agentId && !item.pairingSyncPending && (item.authorizationStatus || item.status) === 'revoked');
    const profile = link && agent(link.agentId);
    if (!profile) throw new Error('The saved agent profile is unavailable. Refresh the page.');
    replacingConnection = true;
    try {
      const ilands = link.identity.framework?.trim().toLowerCase() === 'ilands';
      const phone = Boolean(globalThis.window?.HexiGridAndroidAgentLink);
      const phoneChat = phone && link.capabilities?.includes('messages');
      const phoneSync = phone && link.capabilities?.includes('own-profile-sync');
      const independent = ilands && (phone ? phoneChat && phoneSync && ['browser', 'local-opencode'].includes(profile.transport)
        : profile.transport === 'local-opencode');
      const label = agentListLabel(profile);
      const recordsLink = links => links?.find(item => item.agentId === profile.id && item.purpose === 'profile-return' &&
        (item.authorizationStatus || item.status) === 'connected' && item.identity?.framework?.trim().toLowerCase() === 'ilands');
      const existing = independent && recordsLink(state.data.agentLinks);
      if (phone && !existing && !await phoneLinkReadyForInvitation('Reconnect profile')) return;
      const allows = grant => phone ? link.capabilities?.includes(grant) : profile.grantedCapabilities?.includes(grant) &&
        (profile.activeCapabilities || profile.grantedCapabilities).includes(grant);
      const canSync = allows('own-profile-sync');
      const accepted = await modalRequest({ title: `Reconnect ${label}?`,
        message: phone && !independent
          ? (phoneChat ? 'Pairing switches replies to the agent’s original app.' : 'Messages are off for this Link. Pairing will not switch replies.') +
            (phoneSync ? ' The agent can sync its own records into this profile.' : ' To receive records after pairing, open this agent’s Permissions and enable “Keep its own profile, knowledge and files current”.')
          : existing
          ? 'iLands is connected for records only. Keep your current model to copy instructions for that connection, or switch replies back to iLands with a new invitation.'
          : independent
          ? 'Missing memories? Keep your current model and send the reconnect instructions to the original iLander. Mention any missing dates. Check Neural Map afterward. Choose “Switch replies to iLands” only if you want iLands answering again. Both use the same profile and chats.' +
            (canSync ? '' : ' To receive records, first enable “Keep its own profile, knowledge and files current” in this agent’s Permissions.')
          : 'When the agent pairs, replies switch to Agent Link. Your existing profile, chats and records stay in HexiGrid.',
        fields: independent ? [{ label: 'Replies after pairing', required: true, value: 'profile-return', options: [
          { value: 'profile-return', label: 'Keep current model · sync records only' },
          { value: 'chat', label: 'Switch replies to iLands' }
        ] }] : [],
        accept: phoneChat && !independent ? 'Create chat invitation' : existing ? 'Continue' : 'Create reconnect link' });
      if (!accepted) return;
      const recordsOnly = independent && accepted[0] !== 'chat';
      if (phone && existing && !recordsOnly && !await phoneLinkReadyForInvitation('Reconnect profile')) return;
      if (recordsOnly && !canSync) throw new Error('Enable “Keep its own profile, knowledge and files current” in this agent’s Permissions first.');
      if (independent && !recordsOnly && !allows('messages')) throw new Error('Enable “Send and receive chat messages” in this agent’s Permissions first.');
      const { connections } = await api('/api/agent-links');
      const current = connections?.find(item => item.id === linkId &&
        item.agentId === link.agentId && !item.pairingSyncPending && (item.authorizationStatus || item.status) === 'revoked');
      if (!current) throw new Error('This revoked connection changed. Refresh and choose the saved profile again.');
      if (recordsOnly) {
        if (existing?.id !== recordsLink(connections)?.id) throw new Error('The records-only connection changed. Refresh and choose the saved profile again.');
        if (existing) {
          await copyReconnectInstructions(existing.id);
          return;
        }
      }
      const result = await approvedRequest('/api/agent-links/invites', { method: 'POST',
        body: JSON.stringify({ agentId: current.agentId, repair: true, repairFromLinkId: current.id, approved: true,
          ...(recordsOnly && { purpose: 'profile-return' }) }) },
      `Create a new private link for ${label}’s existing profile?`);
      if (!result.agentPrompt) throw new Error('Reconnect instructions were not returned. The saved profile was not changed.');
      const copied = await copyPlainText(result.agentPrompt).catch(() => false);
      await modalRequest({ title: `Reconnect ${label}`,
        message: `${copied ? 'Give the copied instructions' : 'Copy the instructions below and give them'} to the same agent${ilands ? ' in its private iLands chat' : ''}. ${recordsOnly ? 'Your current model will keep replying. Check the returned records in this profile and Neural Map.' : 'The old revoked connection and its history remain in place.'}`,
        accept: 'Done', fields: [{ label: 'Reconnect instructions', value: result.agentPrompt, multiline: true, readonly: true, rows: 10 }] });
      feedback('Reconnect link created. The existing profile and its records were kept.');
      await refreshLinks(false);
    } finally { replacingConnection = false; }
  }

  const linkDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' });
  function latestChatRequests(rooms = []) {
    // Use saved room evidence keyed by the complete Link and profile. The
    // pending event count includes unrelated work and cannot prove delivery.
    const latest = new Map();
    for (const room of rooms) {
      if (room.archived) continue;
      for (const message of room.messages || []) {
        const turn = message.linkedTurn;
        if (message.role !== 'system' || !turn?.linkId || turn.initiativeTaskId) continue;
        const at = Date.parse(message.createdAt);
        if (!Number.isFinite(at) || latest.get(turn.linkId)?.at > at) continue;
        latest.set(turn.linkId, {at, agentId:message.agentId, turn});
      }
    }
    return latest;
  }
  function linkStatus(link, latest) {
    const presence = window.HexiGridViewRenderers.linkPresence(link);
    const paired = !link.pairingSyncPending && (link.authorizationStatus || link.status) === 'connected';
    const canMessage = paired && link.capabilities?.includes('messages') === true;
    const sharesStatus = link.capabilities?.includes('status');
    const live = paired && !linkFailure && sharesStatus && presence.state === 'online';
    const badge = !paired ? presence.label : linkFailure ? 'Status unavailable' : !sharesStatus ? 'Paired · status off'
      : !link.lastHeartbeatAt && !live ? 'Awaiting first heartbeat' : presence.label;
    let summary = '';
    if (link.pairingSyncPending) summary = 'Waiting for workspace sync. Keep the existing pairing.';
    else if (paired && linkFailure) summary = linkFailure.message;
    else if (paired) {
      const sync = link.capabilities?.includes('own-profile-sync');
      const reply = Date.parse(link.lastSignedReplyAt || '');
      const phase = latest?.agentId === link.agentId && latest && !(reply >= latest.at)
        ? linkedChatTurnPhase(latest.turn) : '';
      const delivery = {
        queued: 'Chat request queued. Waiting for the agent to check in.',
        offered: 'Chat request offered to the agent. Delivery is unconfirmed.',
        acknowledged: 'The agent acknowledged the chat request. Waiting for a signed reply.',
        expired: 'The chat request expired. Reconnect the agent before sending a new request.',
        abstained: 'The agent chose not to reply to the last chat request.',
        cancelled: 'The last chat request was cancelled.'
      }[phase];
      if (presence.syncAdvice) summary = presence.syncAdvice;
      else if (!canMessage) summary = 'Messaging is off. Review permissions in Manage access.';
      else if (delivery) summary = delivery;
      else if (sharesStatus && !Number.isFinite(Date.parse(link.lastHeartbeatAt || link.heartbeat?.lastAt))) {
        summary = 'Open the agent and use Copy reconnect instructions to confirm its first signed heartbeat.';
      }
      else if (sharesStatus && !live && !link.dotRelay) {
        summary = 'If the agent is awake, use Copy reconnect instructions to resume this pairing.';
      }
      else {
        const chat = Number.isFinite(reply)
          ? 'Last signed reply ' + linkDate.format(reply)
          : 'Send a message in Chat to check for a signed reply.';
        const profile = !sync ? '' : link.syncedKinds?.includes('profile') ? 'Profile received' : 'Profile sync unconfirmed';
        summary = [profile, chat].filter(Boolean).join(' · ');
      }
    }
    return { presence, paired, live, canMessage, badge: badge.toUpperCase(), summary };
  }

  // Keep a card stable across heartbeats. The key includes the whole connection id,
  // never a short id from a label, and never duplicates the encoded portrait.
  const cardMarkup = new WeakMap();
  function updateLinkCard(previous, html, profile, contact) {
    let card = previous;
    const saved = card && cardMarkup.get(card);
    if (saved?.html !== html) {
      const template = document.createElement('template');
      template.innerHTML = html;
      const next = template.content.firstElementChild;
      if (card) {
        const focus = card.contains(document.activeElement) ? document.activeElement : null;
        const details = next.querySelector('details');
        if (details && card.querySelector('details')?.open) details.open = true;
        card.replaceWith(next);
        if (focus) {
          const action = [...next.querySelectorAll('button, summary')].find(item =>
            item.tagName === focus.tagName && (item.tagName === 'SUMMARY' ||
              Object.keys(focus.dataset).some(key => item.dataset[key] === focus.dataset[key])));
          (action || next).focus({ preventScroll: true });
        }
      }
      card = next;
    }
    const stamp = card.querySelector('[data-link-contact]');
    if (stamp && stamp.textContent !== contact) stamp.textContent = contact;
    const portrait = card.querySelector('[data-link-portrait]');
    if (portrait && profile && (card !== previous || saved?.image !== profile.avatarImage ||
        saved?.color !== profile.color || saved?.avatar !== profile.avatar)) {
      portrait.innerHTML = window.HexiGridAvatarMarkup?.(profile, 'agent-avatar link-profile-avatar') || '';
    }
    cardMarkup.set(card, { html, image: profile?.avatarImage, color: profile?.color, avatar: profile?.avatar });
    return card;
  }

  function renderConnections() {
    if (!state.data) return;
    const transfers = state.data?.continuityTransfers || [];
    if (state.activeView === 'agents') return renderContinuityRecords(transfers);
    const root = document.querySelector('#agentLinks'); if (!root) return;
    const links = state.data.agentLinks || [];
    const requests = latestChatRequests(state.data.rooms);
    const profiles = new Map(state.data.agents.map(profile => [profile.id, profile]));
    const nameCounts = new Map();
    for (const profile of profiles.values()) {
      const key = profile.name.trim().toLowerCase();
      nameCounts.set(key, (nameCounts.get(key) || 0) + 1);
    }
    const pairedAgents = new Set(links.filter(item => item.purpose !== 'profile-return' &&
      (item.authorizationStatus || item.status) === 'connected').map(item => item.agentId));
    const byLink = new Map(), byProfile = new Map();
    for (const item of transfers) {
      if (item.linkId && !byLink.has(item.linkId)) byLink.set(item.linkId, item);
      if (!item.linkId && item.agentId && !byProfile.has(item.agentId)) byProfile.set(item.agentId, item);
    }
    const renderLink = (link) => {
      const transfer = byLink.get(link.id) || (link.agentId && byProfile.get(link.agentId));
      const continuity = link.continuity; const complete = continuity?.complete;
      const connected = Date.parse(link.connectedAt || link.createdAt || '');
      const when = Number.isFinite(connected) ? linkDate.format(connected) : 'time unknown';
      const shortId = String(link.id || '').slice(-8) || 'unknown';
      const { presence, paired, live, badge, summary } = linkStatus(link, requests.get(link.id));
      const profile = profiles.get(link.agentId);
      const displayName = profile ? agentListLabel(profile, nameCounts) : link.identity.name;
      const card = html => updateLinkCard(previous.get(link.id), html, profile, presence.detail);
      if (link.purpose === 'profile-return') {
        const status = !paired ? presence.label : link.capabilities?.includes('own-profile-sync') ? 'Authorized' : 'Paused';
        const progress = paired ? syncReview(link) : '';
        return card(`<article class="runner-profile" data-agent-link-id="${escapeHtml(link.id)}" tabindex="-1"><div class="connection-line"><div><strong>${escapeHtml(displayName)}</strong><small>Records only · ${escapeHtml(shortId)}</small></div><span class="status-badge">${escapeHtml(status)}</span></div>${progress ? `<p class="microcopy">${escapeHtml(progress).replaceAll('\n', '<br>')}</p>` : ''}${presence.checks ? `<p class="microcopy">${escapeHtml(presence.checks)}</p>` : ''}<div class="provider-actions">${paired ? `<button class="secondary-button" data-link-manage="${escapeHtml(link.id)}">Manage access</button>` : ''}<button class="ghost-button" data-link-disconnect="${escapeHtml(link.id)}">Remove connection</button></div></article>`);
      }
      const resumeButton = paired ? `<button class="secondary-button" data-link-resume="${link.id}">Copy reconnect instructions</button>` : '';
      const canIssueInvite = !link.thisPC && String(link.identity?.framework || '').trim().toLowerCase() !== 'dot';
      const replacementButton = canIssueInvite && paired && link.agentId ? `<button class="secondary-button" data-link-replace="${escapeHtml(link.id)}">Replace connection</button>` : '';
      const switchButton = profile && canSwitchHere(link)
        ? `<button type="button" class="secondary-button" data-link-continue="${escapeHtml(link.id)}">Continue independently</button>` : '';
      const disconnectButton = `<button type="button" class="ghost-button" data-link-disconnect="${escapeHtml(link.id)}" aria-label="${paired ? 'Disconnect Link' : 'Remove connection'} · ${escapeHtml(displayName)}">${paired ? 'Disconnect Link' : 'Remove connection'}</button>`;
      const alreadyPaired = profile && pairedAgents.has(profile.id);
      const reconnectButton = canIssueInvite && !paired && !alreadyPaired && profile && !link.pairingSyncPending && (link.authorizationStatus || link.status) === 'revoked' ? `<button class="secondary-button" data-link-reconnect="${escapeHtml(link.id)}">Reconnect profile</button>` : '';
      const phone = Boolean(globalThis.window?.HexiGridAndroidAgentLink);
      const missingSync = !phone && paired && profile?.grantedCapabilities?.includes('own-profile-sync') &&
        !link.grantedCapabilities?.includes('own-profile-sync') && !link.capabilities?.includes('own-profile-sync');
      const hint = phone && (paired || reconnectButton)
        ? [paired ? summary : 'Your saved profile and chats are still here.', paired && (link.capabilities?.includes('own-profile-sync')
          ? syncReview(link) : 'Profile sync is off. To receive records, enable it in this agent’s Permissions.')].filter(Boolean).join(' ')
        : reconnectButton ? 'Access was revoked. Reconnect this profile to keep its history.'
        : missingSync ? 'Profile sync is selected but missing from this Link. Choose Manage access, review the checked permissions and select Save permissions. Keep this pairing.'
        : paired && !profile ? '' : summary;
      const recovery = paired && !linkFailure && !live && profile && link.capabilities?.includes('status')
        ? '<p class="microcopy">If the agent is awake but unreachable, copy reconnect instructions into its private chat. No new invitation needed.</p>' : '';
      return card(`<article class="runner-profile" data-agent-link-id="${escapeHtml(link.id)}" tabindex="-1"><div class="connection-line"><span class="connection-pulse ${live ? 'online' : ''}"></span><div>${profile ? '<span data-link-portrait></span>' : ''}<strong>${escapeHtml(displayName)}</strong><small>${escapeHtml(link.identity.framework)}</small></div><span class="status-badge ${paired ? '' : 'warn'}">${escapeHtml(paired && !profile ? 'NO LOCAL PROFILE' : badge)}</span></div>${hint ? `<p class="microcopy">${escapeHtml(hint)}</p>` : ''}<details><summary>Connection details</summary><p class="microcopy">Paired identity: ${escapeHtml(link.identity.name)}</p><p class="microcopy">Connected ${escapeHtml(when)} · ${escapeHtml(shortId)}<br><span data-link-contact></span></p>${presence.checks ? `<p class="microcopy">${escapeHtml(presence.checks)}</p>` : ''}<p class="microcopy">${(link.capabilities || []).map(grant => escapeHtml(linkPermissionLabel(grant))).join(' · ')}</p>${continuity ? `<p class="microcopy">Continuity: ${complete ? 'all required categories complete' : `${continuity.missingRequired.length} required categories missing`}</p>` : ''}${replacementButton}${recovery}${disconnectButton}</details><div class="provider-actions">${paired ? `<button class="secondary-button" data-link-manage="${escapeHtml(link.id)}">Manage access</button>` : ''}${switchButton}${resumeButton}${reconnectButton}${complete ? `<button class="secondary-button" data-link-export="${escapeHtml(link.id)}">Export continuity</button>` : ''}${transfer?.status === 'imported' ? `<button class="secondary-button" data-transfer-verify="${escapeHtml(transfer.id)}">Verify continuation</button>` : ''}</div></article>`);
    };
    const activeLinks = window.HexiGridViewRenderers.currentAgentLinks(state.data, { includeProfileReturn: true });
    const activeIds = new Set(activeLinks.map(link => link.id));
    const history = links.filter(link => !activeIds.has(link.id));
    if (!links.length) {
      if (!root.querySelector('.empty-state')) root.innerHTML = '<div class="empty-state"><strong>No paired agents yet</strong><p>Choose Pair an existing agent to create a connection.</p></div>';
      return;
    }
    root.querySelector('.empty-state')?.remove();
    const previous = new Map([...root.querySelectorAll('[data-agent-link-id]')].map(card => [card.dataset.agentLinkId, card]));
    let older = root.querySelector('.connection-history');
    if (history.length) {
      if (!older) {
        older = document.createElement('details');
        older.className = 'connection-history';
        older.append(document.createElement('summary'));
        root.append(older);
      }
      const title = 'Previous connections (' + history.length + ')';
      if (older.firstElementChild.textContent !== title) older.firstElementChild.textContent = title;
    }
    function mount(group, container, offset) {
      group.forEach((link, index) => {
        const card = renderLink(link);
        previous.delete(link.id);
        const here = container.children[index + offset] || null;
        if (card !== here) container.insertBefore(card, here);
      });
    }
    mount(activeLinks, root, 0);
    mount(history, older, 1);
    for (const card of previous.values()) card.remove();
    if (!history.length) older?.remove();
  }

  function renderContinuityRecords(transfers) {
    const importedCards = transfers.map((transfer) => {
      const status = String(transfer.status || 'recorded').replaceAll('_', ' ');
      if (transfer.sourceFormat === 'markdown') return `<article class="runner-profile" data-continuity-transfer-id="${escapeHtml(transfer.id)}" tabindex="-1"><div class="connection-line"><div><strong>Agent record imported</strong><small>${escapeHtml((transfer.sourceFiles || []).join(', ') || 'private Markdown')} · ${escapeHtml(status)}</small></div><span class="status-badge">READY TO REVIEW</span></div><p class="microcopy">Open the agent profile, review its details, choose a model, and then use the matching destination setup prompt.</p></article>`;
      const canVerify = ['imported', 'verification_failed', 'verified'].includes(transfer.status);
      const title = transfer.status === 'exported' ? 'Encrypted continuity backup'
        : transfer.status === 'awaiting-memory-sync' ? 'Continuity restore · memory sync'
          : 'Encrypted record review';
      const badge = transfer.retirementEligible ? 'REVIEW PASSED'
        : transfer.status === 'exported' ? 'BACKUP CREATED'
          : transfer.status === 'awaiting-memory-sync' ? 'SYNC PENDING' : 'REVIEW NEEDED';
      return `<article class="runner-profile" data-continuity-transfer-id="${escapeHtml(transfer.id)}" tabindex="-1"><div class="connection-line"><div><strong>${title}</strong><small>${escapeHtml(status)} · ${escapeHtml(transfer.createdAt || 'time not recorded')}</small></div><span class="status-badge ${transfer.retirementEligible || transfer.status === 'exported' ? '' : 'warn'}">${badge}</span></div>${canVerify ? `<div class="provider-actions"><button class="secondary-button" data-transfer-verify="${escapeHtml(transfer.id)}">${transfer.status === 'verified' ? 'Review again' : 'Verify record'}</button></div>` : ''}</article>`;
    }).join('');
    const hasContinuityHistory = agent => {
      const lineage = agent?.continuityLineage || {};
      return Boolean(agent?.continuityDraft || Number(lineage.generation) > 0 || lineage.activityState === 'suspended'
        || ['awaiting-sync', 'verified'].includes(lineage.memorySyncState) || lineage.lastBackupId
        || lineage.restoredFromBackupId || lineage.restoredAt || lineage.sourceAgentId);
    };
    const localContinuityCards = (state.data?.agents || []).filter(hasContinuityHistory).map((agent) => {
      const draft = agent.continuityDraft;
      const completeness = draft?.completeness || {};
      const complete = completeness.complete === true;
      const missing = Array.isArray(completeness.missingRequired) ? completeness.missingRequired.length : 0;
      const lineage = agent.continuityLineage;
      const status = draft
        ? complete ? 'Draft ready for owner review' : `${missing} required section${missing === 1 ? '' : 's'} missing`
        : `Generation ${Number(lineage?.generation) || 0} · ${lineage?.memorySyncState === 'verified' ? 'memory sync verified' : lineage?.memorySyncState === 'awaiting-sync' ? 'memory sync pending' : 'active identity'}`;
      const description = draft
        ? `${draft.status || 'Saved locally'} · encrypted local state. Draft contents stay protected until you review them.`
        : `Identity continuity is ${lineage?.activityState === 'suspended' ? 'suspended' : 'active'}. No backup draft is saved for this profile.`;
      const backupAction = complete
        ? `<div class="provider-actions"><button class="secondary-button" data-local-continuity-export="${escapeHtml(agent.id)}">Create backup</button></div>`
        : '';
      return `<article class="runner-profile" data-continuity-agent-id="${escapeHtml(agent.id)}" tabindex="-1"><div class="connection-line continuity-line"><div><strong>${escapeHtml(agent.name)} · identity continuity</strong><small>${escapeHtml(status)}</small></div><span class="status-badge ${draft && !complete ? 'warn' : ''}">${draft && !complete ? 'INCOMPLETE' : draft ? 'READY' : 'ACTIVE'}</span></div><p class="microcopy">${escapeHtml(description)}</p>${backupAction}</article>`;
    }).join('');
    const continuityRoot = document.querySelector('#agentContinuityRecords');
    if (continuityRoot) {
      const html = localContinuityCards + importedCards;
      if (cardMarkup.get(continuityRoot) !== html) {
        continuityRoot.innerHTML = html;
        cardMarkup.set(continuityRoot, html);
      }
      const continuityPanel = document.querySelector('#agentContinuityPanel');
      if (continuityPanel) continuityPanel.hidden = !html;
    }
  }

  document.addEventListener('click', event => {
    const button = event.target.closest('[data-link-manage]');
    if (button) window.HexiGridManageAgentAccess?.(button.dataset.linkManage, { permissions: true });
  });

  function mountLive() {
    const conversation = document.querySelector('.live-conversation'); if (!conversation || document.querySelector('#agentLinkPanel')) return;
    conversation.insertAdjacentHTML('beforeend', `<section id="agentLinkPanel" class="agent-mail-panel"><div class="generated-voice-head"><div><div class="eyebrow">AGENT CONNECTION</div><h4>HexiGrid Link</h4></div><span id="agentLinkBadge" class="status-badge warn">NOT CONNECTED</span></div><p id="agentLinkDetail" class="panel-copy">No HexiGrid Link is paired with this agent. Connect one in Connections → Agent connections to exchange messages here.</p><div id="agentLinkConnected" class="hidden"><textarea id="agentLinkMessage" rows="3" maxlength="50000" placeholder="Message the connected agent…"></textarea><div class="live-voice-actions"><button class="primary-button" data-agent-link-action="send" type="button">Send through Link</button><button class="secondary-button" data-agent-link-action="refresh" type="button">Check replies</button></div></div><p id="agentLinkStatus" class="form-feedback" role="status"></p></section>`);
  }

  function renderLive() {
    mountLive(); const agent = selectedLiveAgent(); const connection = connectionFor(agent?.id); const badge = document.querySelector('#agentLinkBadge');
    const status = connection && linkStatus(connection);
    if (badge) { badge.textContent = status?.badge || 'NOT CONNECTED'; badge.classList.toggle('warn', !status?.canMessage); }
    const detail = document.querySelector('#agentLinkDetail');
    if (detail) detail.textContent = status
      ? status.canMessage && !linkFailure ? `${status.presence.detail} Check replies refreshes this conversation.` : status.summary
      : 'No HexiGrid Link is paired with this agent. Connect one in Connections → Agent connections to exchange messages here.';
    document.querySelector('#agentLinkConnected')?.classList.toggle('hidden', !status?.canMessage);
  }

  let rosterDigest = '';
  function renderLinkDependents(view) {
    const links = state.data?.agentLinks || [];
    const digest = JSON.stringify([view, links.map(link => [link.id, link.agentId, link.authorizationStatus,
      link.purpose, link.capabilities, link.identity?.name, link.identity?.framework,
      window.HexiGridViewRenderers.linkPresence(link).label])]);
    if (digest === rosterDigest) return;
    rosterDigest = digest;
    if (view === 'agents') renderAgents();
    if (view === 'overview') renderOverview();
    if (view === 'device-sharing') renderDesktopBridge();
  }
  function render() {
    if (!state.data) return;
    if (state.activeView === 'integrations' || state.activeView === 'agents') renderConnections();
    if (state.activeView === 'live') renderLive();
  }
  let linkWatchInFlight = false;
  async function checkLinks(resume = false) {
    if (!state.data || document.hidden || linkWatchInFlight) return;
    if (linkFailure && (linkFailure.retryAt === Infinity || (!resume && Date.now() < linkFailure.retryAt))) return;
    linkWatchInFlight = true;
    try { await refreshLinks(state.activeView === 'live' || Boolean(window.HexiGridLiveCall?.activeCall?.())); }
    catch (error) { if (!linkFailure) feedback(error.message, true); }
    finally { linkWatchInFlight = false; }
  }
  function startWatch() {
    if (watchTimer || (state.data?.bridge?.standaloneBrowser && !window.HexiGridAndroidProviderHttp)) return;
    watchTimer = setInterval(checkLinks, 5000);
    window.addEventListener('online', () => { void checkLinks(true); });
    document.addEventListener('visibilitychange', () => { if (linkFailure) void checkLinks(true); });
  }

  document.addEventListener('click', (event) => {
    const upload = event.target.closest('[data-record-upload]');
    if (upload) { upload.parentElement.querySelector('input[data-record-source]').click(); return; }
    if (event.target.closest('#agentActionRefresh')) { void loadActionRecords(); return; }
    if (event.target.closest('#agentActionMore')) { actionVisible += 50; renderActionRecords(); return; }
    const copyPrompt = event.target.closest('#continuityPromptCopy, [data-record-prompt]'); if (copyPrompt) { copyPrompt.disabled = true; copyContinuityPrompt(copyPrompt.dataset.recordPrompt).catch((error) => profileFeedback(error.message, true)).finally(() => { copyPrompt.disabled = false; }); return; }
    const send = event.target.closest('[data-agent-link-action="send"]'); if (send) { sendLinkedMessage().catch((error) => feedback(error.message, true)); return; }
    if (event.target.closest('[data-agent-link-action="refresh"]')) { refreshLinks(true).catch((error) => feedback(error.message, true)); return; }
    const exportButton = event.target.closest('[data-link-export]'); if (exportButton) { exportContinuity(exportButton.dataset.linkExport).catch((error) => { feedback(error.message, true); notify(error.message, true); }); return; }
    const localExportButton = event.target.closest('[data-local-continuity-export]'); if (localExportButton) { exportLocalContinuity(localExportButton.dataset.localContinuityExport).catch((error) => { profileFeedback(error.message, true); notify(error.message, true); }); return; }
    const verifyButton = event.target.closest('[data-transfer-verify]'); if (verifyButton) { const report = verifyButton.closest('#agentContinuityRecords') ? profileFeedback : feedback; verifyTransfer(verifyButton.dataset.transferVerify, report).catch((error) => report(error.message, true)); return; }
    const resumeButton = event.target.closest('[data-link-resume]');
    if (resumeButton) {
      const status = resumeButton.closest('.connection-extra')?.querySelector('[data-dot-feedback]');
      if (status) status.textContent = 'Preparing reconnect instructions…';
      resumeButton.disabled = true;
      copyReconnectInstructions(resumeButton.dataset.linkResume, status || resumeButton.closest('#agentLinks') || resumeButton).then(() => {
        if (status) status.textContent = '';
      }).catch(error => {
        if (status) status.textContent = error.message;
        else feedback(error.message, true);
      }).finally(() => { resumeButton.disabled = false; });
      return;
    }
    const continuation = event.target.closest('[data-link-continue]');
    if (continuation) {
      continueIndependently(continuation.dataset.linkContinue).catch(error => { feedback(error.message, true); notify(error.message, true); });
      return;
    }
    const replacementButton = event.target.closest('[data-link-replace]'); if (replacementButton) { replaceConnection(replacementButton.dataset.linkReplace).catch(error => feedback(error.message, true)); return; }
    const reconnectButton = event.target.closest('[data-link-reconnect]'); if (reconnectButton) { reconnectConnection(reconnectButton.dataset.linkReconnect).catch(error => feedback(error.message, true)); return; }
    const disconnectButton = event.target.closest('[data-link-disconnect]'); if (disconnectButton) disconnect(disconnectButton.dataset.linkDisconnect).catch((error) => feedback(error.message, true));
  });
  document.querySelector('#continuityMarkdownImport')?.addEventListener('click', () => document.querySelector('#continuityMarkdownFiles').click());
  document.addEventListener('change', event => {
    const input = event.target.closest('input[data-record-source]');
    if (!input?.files?.length) return;
    const feedback = input.parentElement.querySelector('[role="status"]');
    feedback.textContent = '';
    importMarkdown(input.files, input.dataset.recordSource).catch(error => { feedback.textContent = error.message; });
    input.value = '';
  });
  document.querySelector('#continuityMarkdownFiles')?.addEventListener('change', (event) => { if (event.target.files?.length) importMarkdown(event.target.files).catch((error) => profileFeedback(error.message, true)); event.target.value = ''; });
  document.querySelector('#continuityPackageImport')?.addEventListener('click', () => document.querySelector('#continuityPackageFile')?.click());
  document.querySelector('#continuityPackageFile')?.addEventListener('change', (event) => { const file = event.target.files?.[0]; if (file) importContinuityPackage(file).catch((error) => profileFeedback(error.message, true)); event.target.value = ''; });
  document.addEventListener('change', (event) => { if (event.target.matches('#liveAgentSelect')) renderLive(); });
  document.addEventListener('change', event => { if (event.target.matches('#agentActionFilter')) { actionVisible = 50; renderActionRecords(); } });
  document.addEventListener('input', event => { if (event.target.matches('#agentActionSearch')) { actionVisible = 50; renderActionRecords(); } });
  window.addEventListener('hexigrid:view-change', event => {
    if (!state.data) return;
    const view = event.detail?.view;
    if (view === 'agent-records') void loadActionRecords();
    // Standalone view changes render these lists from the local snapshot.
    if ((view === 'agents' || view === 'overview') && !isStandaloneBrowser()) renderLinkDependents(view);
    render();
  });
  window.addEventListener('hexigrid:refresh-agent-records', () => { void loadActionRecords(); });
  function resetLinkView() {
    linkRefreshGeneration++;
    linkFailure = null;
    seenMessages.clear();
    rosterDigest = '';
    clearActionRecords();
  }
  window.addEventListener('hexigrid:temporary-workspace-closed', resetLinkView);
  window.addEventListener('hexigrid:workspace-unlocked', () => {
    resetLinkView();
    if (state.activeView === 'agent-records') void loadActionRecords();
  });
  const appRendered = () => {
    render();
    startWatch();
    if (state.activeView === 'agent-records') renderActionRecords();
  };
  window.addEventListener('hexigrid:rendered', appRendered);
  window.addEventListener('hexigrid:agent-link-updated', () => { void refreshLinks(false).catch((error) => feedback(error.message, true)); });
  window.addEventListener('beforeunload', () => clearInterval(watchTimer));
  setTimeout(() => {
    if (!state.data) return;
    appRendered();
    if (state.activeView === 'agent-records' && actionRecords === null) void loadActionRecords();
  }, 0);
})();
