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
      (!query || [record.action, record.detail, record.status, record.source, actorLabel(record.agentId), record.agentId, record.id]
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
      const replyDetail = reply ? `<p><strong>Agent reply</strong> ${escapeHtml(reply.content)}</p>` : '';
      const outputDetail = output || !reply ? `<p><strong>Result</strong> ${escapeHtml(output || 'No separate output recorded.')}</p>` : '';
      const actorId = record.agentId && !agents.has(record.agentId)
        ? `<p><strong>Recorded actor ID</strong> ${escapeHtml(record.agentId)}</p>` : '';
      const key = `${record.source}:${record.id}`;
      return `<details class="agent-work-log-entry" data-record-key="${escapeHtml(key)}"${expanded.has(key) ? ' open' : ''}><summary><span class="agent-work-log-summary"><strong>${escapeHtml(actorLabel(record.agentId))}</strong><span>${escapeHtml(shortSummary)}</span><small>${escapeHtml(when)} · ${escapeHtml(record.status || 'Recorded')}</small></span></summary><div class="agent-work-log-detail"><p><strong>Action</strong> ${escapeHtml(record.action || 'Recorded action')}</p><p><strong>Details</strong> ${escapeHtml(record.detail || 'No additional details recorded.')}</p><p><strong>Request</strong> ${escapeHtml(request?.content || task?.prompt || 'No linked request recorded.')}</p>${chatLink}${outputDetail}${replyDetail}${actorId}<small>${escapeHtml(record.source || 'HexiGrid')} · ${escapeHtml(record.id || '')}</small></div></details>`;
    }).join('') || (firstLoad ? '' : actionRecordsFailed
      ? '<p class="empty-state">No matches in the available records.</p>'
      : '<p class="empty-state">No records match.</p>');
    document.querySelector('#agentActionMore').hidden = records.length <= actionVisible;
  }
  const selectedLiveAgent = () => window.HexiGridLiveCall?.selectedAgent?.();
  const connectionFor = (agentId) => window.HexiGridViewRenderers.currentAgentLinks(state.data || {}).find(item => item.agentId === agentId) || null;
  const feedback = (message, error = false) => { const node = document.querySelector('#agentLinkFeedback') || document.querySelector('#agentLinkStatus'); if (node) { node.textContent = message; node.classList.toggle('error', error); } };
  const profileFeedback = (message, error = false) => { const node = document.querySelector('#agentProfileImportFeedback'); if (node) { node.textContent = message; node.classList.toggle('error', error); } };

  async function refreshLinks(importReplies = true) {
    const snapshot = state.data;
    const previousLinks = snapshot?.agentLinks;
    const generation = ++linkRefreshGeneration;
    const result = await api('/api/agent-links', { reportConnectivity: false, signal: AbortSignal.timeout(15000) });
    if (!Array.isArray(result.connections)) throw new Error('Incomplete Link response.');
    const connections = result.connections;
    // The Link watcher can wake before the authenticated bootstrap finishes.
    // Never manufacture a partial app state; bootstrap remains the authority.
    if (!snapshot || state.data !== snapshot || snapshot.agentLinks !== previousLinks || generation !== linkRefreshGeneration) return connections;
    const bindingsChanged = connections.length !== previousLinks?.length || connections.some((link, index) =>
      link.id !== previousLinks[index]?.id || link.agentId !== previousLinks[index]?.agentId);
    snapshot.agentLinks = connections; snapshot.continuityTransfers = result.transfers || []; snapshot.continuityApprovals = result.approvals || [];
    if (typeof renderAgents === 'function') renderAgents();
    if (typeof renderOverview === 'function') renderOverview();
    if (importReplies) {
      const agent = selectedLiveAgent(); const connection = connectionFor(agent?.id);
      if (connection) for (const message of connection.messages || []) {
        if (seenMessages.has(message.id)) continue; seenMessages.add(message.id);
        if (message.type === 'message' && message.text) window.HexiGridLiveCall?.addEntry?.('agent', message.text, agent.id, `${agent.name} · HexiGrid Link`);
      }
    }
    render();
    if (bindingsChanged && state.activeView === 'agent-records') renderActionRecords();
    if (typeof renderDesktopBridge === 'function') renderDesktopBridge();
    return connections;
  }

  async function copyContinuityPrompt() {
    const result = await api('/api/continuity/markdown-prompt');
    const copied = await copyPlainText(result.prompt);
    profileFeedback(copied ? 'Agent-record prompt copied. Give it to the agent in its current app, then download the Markdown file it creates.' : 'Copy the prompt from the open dialog and give it to the agent in its current app.');
    await modalRequest({ title: 'Private agent-record prompt', message: result.prompt, accept: 'Done' });
  }

  let markdownImportInFlight = false;
  async function importMarkdown(files) {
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
          title: 'Create a local agent profile',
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
          result = await approvedRequest('/api/continuity/import-markdown', { method: 'POST', body: JSON.stringify({ files: payloadFiles, name, model }) }, 'Create one local agent profile from these owner-supplied Markdown files?');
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
    const pending = (state.data.continuityApprovals || []).find((item) => item.linkId === linkId);
    const draft = await api(`/api/agent-links/${linkId}/continuity-draft`);
    const answer = await modalRequest({ title: 'Review and encrypt continuity backup', message: 'Read the agent-curated record below. HexiGrid rejects incomplete records and possible secrets. The source remains active unless you explicitly move activity during restore.', accept: 'Approve encrypted backup', danger: true, fields: [{ label: 'Agent-curated record', multiline: true, readonly: true, rows: 12, value: continuityReview(draft.snapshot), description: 'This review stays on this device.' }, { label: 'New backup passphrase (12+ characters)', type: 'password', required: true }] });
    if (!answer) return;
    const result = await approvedRequest(`/api/agent-links/${linkId}/continuity-package`, { method: 'POST', body: JSON.stringify({ passphrase: answer[1], requestId: pending?.id || '' }) }, 'Approve this signed encrypted continuity backup?');
    downloadJson(result.envelope, result.downloadName); feedback('Encrypted continuity backup downloaded. Keep its passphrase separately. No second active agent was created.'); await refresh();
  }

  async function exportLocalContinuity(agentId) {
    const target = (state.data.agents || []).find((item) => item.id === agentId); if (!target) return;
    const pending = (state.data.continuityApprovals || []).find((item) => item.agentId === agentId && !item.linkId);
    const draft = await api(`/api/agents/${agentId}/continuity-draft`);
    const answer = await modalRequest({ title: `Review and back up ${target.name}`, message: 'Read the agent-curated record below. HexiGrid verifies it, rejects possible secrets, and creates one owner-encrypted file. The source stays active.', accept: 'Create encrypted backup', danger: true, fields: [{ label: 'Agent-curated record', multiline: true, readonly: true, rows: 12, value: continuityReview(draft.snapshot), description: 'This review stays on this device.' }, { label: 'New backup passphrase (12+ characters)', type: 'password', required: true }] });
    if (!answer) return;
    const result = await approvedRequest(`/api/agents/${agentId}/continuity-package`, { method: 'POST', body: JSON.stringify({ passphrase: answer[1], requestId: pending?.id || '' }) }, `Approve ${target.name}'s encrypted continuity backup?`);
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
    report(result.transfer.retirementEligible ? 'Continuity checks passed. The original is eligible for a separate owner-controlled retirement in iLands; HexiGrid will not delete it.' : 'Verification did not pass. The original must remain active.'); await refresh();
  }

  async function sendLinkedMessage() {
    const agent = selectedLiveAgent(); const connection = connectionFor(agent?.id); if (!connection) throw new Error('Connect this agent through HexiGrid Link first.');
    const field = document.querySelector('#agentLinkMessage'); const text = field?.value.trim(); if (!text) throw new Error('Write a message first.');
    await approvedRequest(`/api/agent-links/${connection.id}/messages`, { method: 'POST', body: JSON.stringify({ text }) }, `Send this message to ${agent.name} through HexiGrid Link?`);
    window.HexiGridLiveCall?.addEntry?.('user', text, null, 'You · HexiGrid Link'); field.value = ''; feedback(`Message queued for ${agent.name}.`); startWatch();
  }

  async function disconnect(linkId) {
    const connection = (state.data.agentLinks || []).find((item) => item.id === linkId); if (!connection) return;
    const phone = Boolean(window.HexiGridAndroidProviderHttp && isStandaloneBrowser());
    const accepted = await modalRequest({ title: phone ? 'Revoke this connection?' : 'Remove this connection?',
      message: phone ? `This ends ${connection.identity.name}’s access through this Link. The profile and saved Link history stay on this phone.`
        : `This immediately revokes ${connection.identity.name}’s token and removes the saved connection from this list. The Hexonaut profile stays available until you remove it from Agents.`,
      accept: phone ? 'Revoke connection' : 'Remove connection', danger: true });
    if (!accepted) return;
    const result = await approvedRequest(`/api/agent-links/${encodeURIComponent(linkId)}`, { method: 'DELETE', body: JSON.stringify({ purge: !phone, approved: true }) }, `Revoke ${connection.identity.name}’s connection?`);
    feedback(phone ? `Connection revoked on this phone.${result.relayNotified === false ? ' The relay will be notified when it reconnects.' : ''}` : `${connection.identity.name} connection removed.`);
    await refreshLinks(false);
  }

  async function copyReconnectInstructions(linkId) {
    const findCurrent = () => window.HexiGridViewRenderers.currentAgentLinks(state.data).find(item => item.id === linkId);
    const link = findCurrent();
    if (!link) throw new Error('This connection is no longer paired. Refresh the page.');
    const network = await api('/api/network').catch(() => null);
    const current = findCurrent();
    if (!current || current.agentId !== link.agentId) throw new Error('This connection changed. Refresh before copying reconnect instructions.');
    const address = network?.tailnet?.running ? network.tailnet.url : '';
    const skill = address ? `${address.replace(/\/$/, '')}/agent-link/skill` : '/agent-link/skill at your saved HexiGrid origin';
    const prompt = `Resume your existing HexiGrid Link ${current.id}, paired as ${current.identity.name} from ${current.identity.framework}. Fetch the complete skill bundle from ${skill}, verify each SHA-256, install the listed files and read CONNECT.md. Run node scripts/companion_client.mjs status --connection ${current.id}, or the equivalent Python command if Python saved the Link. The client recovers missing local routing from your protected vault. Use storage-status with the same ID if status fails. Request a replacement invitation only if the saved Link is genuinely lost. Reconnect as needed, and use watch only when your runtime supports a persistent process. Use the current grants from orientation. For each new camera question, inspect a fresh snapshot and remove temporary images afterward. Keep credentials and vault diagnostics private.`;
    const copied = await copyPlainText(prompt).catch(() => false);
    await modalRequest({ title: 'Reconnect this agent', message: copied ? 'Give the copied instructions to the same agent in its own app.' : 'Copy the instructions below and give them to the same agent in its own app.', accept: 'Done', fields: [{ label: 'Reconnect instructions', value: prompt, multiline: true, readonly: true, rows: 9 }] });
  }

  async function replaceConnection(linkId) {
    if (replacingConnection) return;
    const link = (state.data?.agentLinks || []).find(item => item.id === linkId && (item.authorizationStatus || item.status) === 'connected');
    if (!link?.agentId) throw new Error('Choose a paired agent with an existing profile.');
    replacingConnection = true;
    try {
      const accepted = await modalRequest({ title: `Replace ${link.identity.name}’s connection?`, message: 'Use this when the agent cannot recover its saved Link. The replacement uses the same profile, conversations and current profile permissions. Start a new device-sharing session for the replacement.', accept: 'Create replacement', danger: true });
      if (!accepted) return;
      const current = (await api('/api/agent-links')).connections?.find(item => item.id === linkId && item.agentId === link.agentId && (item.authorizationStatus || item.status) === 'connected');
      if (!current) throw new Error('This connection changed. Refresh before replacing it.');
      const result = await approvedRequest('/api/agent-links/invites', { method: 'POST', body: JSON.stringify({ agentId: current.agentId, approved: true }) }, `Create a replacement invitation for ${current.identity.name} with its current profile permissions?`);
      if (!result.agentPrompt) throw new Error('Connection instructions were not returned. The old connection was not changed.');
      const copied = await copyPlainText(result.agentPrompt).catch(() => false);
      const revoke = await modalRequest({ title: `Reconnect ${current.identity.name}`,
        message: `${copied ? 'Give the copied instructions' : 'Copy the instructions below and give them'} to the same agent. Keep the old connection until you are ready to revoke its credential.`,
        accept: 'Revoke old connection', danger: true, fields: [{ label: 'Connection instructions', value: result.agentPrompt, multiline: true, readonly: true, rows: 10 }] });
      if (!revoke) { feedback('Replacement invitation created. The old connection is still active.'); return; }
      try { await approvedRequest(`/api/agent-links/${link.id}`, { method: 'DELETE', body: JSON.stringify({ purge: false, approved: true }) }, `Revoke ${link.identity.name}’s old connection?`); }
      catch { feedback('The old connection could not be revoked. Remove it after the agent reconnects.', true); return; }
      feedback('The old connection was revoked. Its history is still available.');
      try { await refreshLinks(false); }
      catch { feedback('The old connection was revoked. Refresh the list to update its status.', true); }
    } finally { replacingConnection = false; }
  }

  function renderConnections() {
    const root = document.querySelector('#agentLinks'); if (!root) return;
    const openDetails = new Set(Array.from(root.querySelectorAll('details[open] [data-link-replace]'), button => button.dataset.linkReplace));
    const transfers = state.data?.continuityTransfers || [];
    const renderLink = (link) => {
      const transfer = transfers.find((item) => item.linkId === link.id || item.agentId === link.agentId);
      const continuity = link.continuity; const complete = continuity?.complete;
      const connected = Date.parse(link.connectedAt || link.createdAt || '');
      const when = Number.isFinite(connected) ? new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' }).format(connected) : 'time unknown';
      const shortId = String(link.id || '').slice(-8) || 'unknown';
      const live = link.status === 'online'; const paired = (link.authorizationStatus || link.status) === 'connected'; const presence = window.HexiGridViewRenderers.linkPresence(link); const reason = link.heartbeat?.reason || 'Connection state unavailable.';
      const profile = paired && link.agentId ? agent(link.agentId) : null;
      const displayName = profile ? agentListLabel(profile) : link.identity.name;
      if (link.purpose === 'profile-return') {
        const status = !paired ? 'Revoked' : link.capabilities.includes('own-profile-sync') ? 'Authorized' : 'Paused';
        return `<article class="runner-profile" data-agent-link-id="${escapeHtml(link.id)}" tabindex="-1"><div class="connection-line"><div><strong>${escapeHtml(displayName)}</strong><small>iLands work return · ${escapeHtml(shortId)}</small></div><span class="status-badge">${status}</span></div><div class="provider-actions">${paired ? `<button class="secondary-button" data-link-manage="${escapeHtml(link.id)}">Manage access</button>` : ''}<button class="ghost-button" data-link-disconnect="${escapeHtml(link.id)}">Remove connection</button></div></article>`;
      }
      const badge = paired
        ? (profile ? (live ? 'CONNECTED' : 'PAIRED') : 'NO LOCAL PROFILE')
        : link.authorizationStatus === 'revoked' ? 'ACCESS REVOKED' : String(link.status || 'offline').toUpperCase();
      const resumeButton = (link.authorizationStatus || link.status) === 'connected' ? `<button class="secondary-button" data-link-resume="${link.id}">Copy reconnect instructions</button>` : '';
      const replacementButton = paired && link.agentId ? `<button class="secondary-button" data-link-replace="${escapeHtml(link.id)}">Replace connection</button>` : '';
      return `<article class="runner-profile" data-agent-link-id="${escapeHtml(link.id)}" tabindex="-1"><div class="connection-line"><span class="connection-pulse ${live ? 'online' : ''}"></span><div>${profile ? window.HexiGridAvatarMarkup?.(profile, "agent-avatar link-profile-avatar") || "" : ""}<strong>${escapeHtml(displayName)}</strong><small>${escapeHtml(link.identity.framework)}</small></div><span class="status-badge ${paired ? '' : 'warn'}">${escapeHtml(badge)}</span></div>${paired && !live ? '<p class="microcopy">Ready for requests when the agent runs. No new invitation needed.</p>' : ''}<details${openDetails.has(link.id) ? " open" : ""}><summary>Connection details</summary><p class="microcopy">Paired identity: ${escapeHtml(link.identity.name)}</p><p class="microcopy">Connected ${escapeHtml(when)} · ${escapeHtml(shortId)}<br>${escapeHtml(reason)}</p><p class="microcopy">${link.capabilities.map(escapeHtml).join(' · ')}</p>${continuity ? `<p class="microcopy">Continuity: ${complete ? 'all required categories complete' : `${continuity.missingRequired.length} required categories missing`}</p>` : ''}${replacementButton}</details><div class="provider-actions">${paired ? `<button class="secondary-button" data-link-manage="${escapeHtml(link.id)}">Manage access</button>` : ''}${resumeButton}${complete ? `<button class="secondary-button" data-link-export="${link.id}">Export continuity</button>` : ''}${transfer?.status === 'imported' ? `<button class="secondary-button" data-transfer-verify="${transfer.id}">Verify continuation</button>` : ''}<button class="ghost-button icon-action-button" data-link-disconnect="${link.id}" title="Remove this connection" aria-label="Remove ${escapeHtml(displayName)} connection"><span data-icon="remove" aria-hidden="true"></span></button></div></article>`;
    };
    const activeLinks = window.HexiGridViewRenderers.currentAgentLinks(state.data, { includeProfileReturn: true });
    const activeIds = new Set(activeLinks.map(link => link.id));
    const history = (state.data?.agentLinks || []).filter(link => !activeIds.has(link.id));
    const linkCards = activeLinks.map(renderLink).join('');
    const historyCards = history.length ? `<details class="connection-history"><summary>Previous connections (${history.length})</summary>${history.map(renderLink).join('')}</details>` : '';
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
      continuityRoot.innerHTML = localContinuityCards + importedCards;
      const continuityPanel = document.querySelector('#agentContinuityPanel');
      if (continuityPanel) continuityPanel.hidden = !continuityRoot.innerHTML;
    }
    root.innerHTML = linkCards + historyCards || '<div class="empty-state"><strong>No paired agents yet</strong><p>Choose Pair an existing agent to create a connection.</p></div>';
    for (const link of state.data?.agentLinks || []) {
      const shortId = String(link.id || '').slice(-8);
      const card = [...root.querySelectorAll('.runner-profile')].find((item) => shortId && item.textContent.includes(shortId));
      if (card) { card.dataset.agentLinkId = link.id; card.tabIndex = -1; }
    }
  }

  document.addEventListener('click', event => {
    const button = event.target.closest('[data-link-manage]');
    if (button) window.HexiGridManageAgentAccess?.(button.dataset.linkManage);
  });

  function mountLive() {
    const conversation = document.querySelector('.live-conversation'); if (!conversation || document.querySelector('#agentLinkPanel')) return;
    conversation.insertAdjacentHTML('beforeend', `<section id="agentLinkPanel" class="agent-mail-panel"><div class="generated-voice-head"><div><div class="eyebrow">AGENT CONNECTION</div><h4>HexiGrid Link</h4></div><span id="agentLinkBadge" class="status-badge warn">NOT CONNECTED</span></div><p id="agentLinkDetail" class="panel-copy">No HexiGrid Link is paired with this agent. Connect one in Connections → Agent connections to exchange messages here.</p><div id="agentLinkConnected" class="hidden"><textarea id="agentLinkMessage" rows="3" maxlength="50000" placeholder="Message the connected agent…"></textarea><div class="live-voice-actions"><button class="primary-button" data-agent-link-action="send" type="button">Send through Link</button><button class="secondary-button" data-agent-link-action="refresh" type="button">Check replies</button></div></div><p id="agentLinkStatus" class="form-feedback" role="status"></p></section>`);
  }

  function renderLive() {
    mountLive(); const agent = selectedLiveAgent(); const connection = connectionFor(agent?.id); const badge = document.querySelector('#agentLinkBadge');
    if (badge) { badge.textContent = connection ? String(connection.status || 'offline').toUpperCase() : 'NOT CONNECTED'; badge.classList.toggle('warn', !connection || connection.status !== 'online'); }
    const detail = document.querySelector('#agentLinkDetail');
    if (detail) detail.textContent = connection
      ? `Link ${String(connection.id).slice(-8)} · ${connection.heartbeat?.reason || 'Heartbeat status unavailable.'} Messages can be sent through this paired connection; Check replies refreshes this conversation.`
      : 'No HexiGrid Link is paired with this agent. Connect one in Connections → Agent connections to exchange messages here.';
    document.querySelector('#agentLinkConnected')?.classList.toggle('hidden', !connection);
  }

  function render() { renderConnections(); renderLive(); }
  let linkWatchInFlight = false;
  function startWatch() {
    if (watchTimer) return;
    watchTimer = setInterval(async () => {
      if (document.hidden || linkWatchInFlight) return;
      linkWatchInFlight = true;
      try { await refreshLinks(true); }
      catch (error) { feedback(error.message, true); }
      finally { linkWatchInFlight = false; }
    }, 5000);
  }

  document.addEventListener('click', (event) => {
    if (event.target.closest('#agentActionRefresh')) { void loadActionRecords(); return; }
    if (event.target.closest('#agentActionMore')) { actionVisible += 50; renderActionRecords(); return; }
    const copyPrompt = event.target.closest('#continuityPromptCopy'); if (copyPrompt) { copyPrompt.disabled = true; copyContinuityPrompt().catch((error) => profileFeedback(error.message, true)).finally(() => { copyPrompt.disabled = false; }); return; }
    const send = event.target.closest('[data-agent-link-action="send"]'); if (send) { sendLinkedMessage().catch((error) => feedback(error.message, true)); return; }
    if (event.target.closest('[data-agent-link-action="refresh"]')) { refreshLinks(true).catch((error) => feedback(error.message, true)); return; }
    const exportButton = event.target.closest('[data-link-export]'); if (exportButton) { exportContinuity(exportButton.dataset.linkExport).catch((error) => feedback(error.message, true)); return; }
    const localExportButton = event.target.closest('[data-local-continuity-export]'); if (localExportButton) { exportLocalContinuity(localExportButton.dataset.localContinuityExport).catch((error) => profileFeedback(error.message, true)); return; }
    const verifyButton = event.target.closest('[data-transfer-verify]'); if (verifyButton) { const report = verifyButton.closest('#agentContinuityRecords') ? profileFeedback : feedback; verifyTransfer(verifyButton.dataset.transferVerify, report).catch((error) => report(error.message, true)); return; }
    const resumeButton = event.target.closest('[data-link-resume]'); if (resumeButton) { copyReconnectInstructions(resumeButton.dataset.linkResume).catch(error => feedback(error.message, true)); return; }
    const replacementButton = event.target.closest('[data-link-replace]'); if (replacementButton) { replaceConnection(replacementButton.dataset.linkReplace).catch(error => feedback(error.message, true)); return; }
    const disconnectButton = event.target.closest('[data-link-disconnect]'); if (disconnectButton) disconnect(disconnectButton.dataset.linkDisconnect).catch((error) => feedback(error.message, true));
  });
  document.querySelector('#continuityMarkdownImport')?.addEventListener('click', () => document.querySelector('#continuityMarkdownFiles').click());
  document.querySelector('#continuityMarkdownFiles')?.addEventListener('change', (event) => { if (event.target.files?.length) importMarkdown(event.target.files).catch((error) => profileFeedback(error.message, true)); event.target.value = ''; });
  document.querySelector('#continuityPackageImport')?.addEventListener('click', () => document.querySelector('#continuityPackageFile')?.click());
  document.querySelector('#continuityPackageFile')?.addEventListener('change', (event) => { const file = event.target.files?.[0]; if (file) importContinuityPackage(file).catch((error) => profileFeedback(error.message, true)); event.target.value = ''; });
  document.addEventListener('change', (event) => { if (event.target.matches('#liveAgentSelect')) renderLive(); });
  document.addEventListener('change', event => { if (event.target.matches('#agentActionFilter')) { actionVisible = 50; renderActionRecords(); } });
  document.addEventListener('input', event => { if (event.target.matches('#agentActionSearch')) { actionVisible = 50; renderActionRecords(); } });
  window.addEventListener('hexigrid:view-change', event => { if (event.detail?.view === 'agent-records') void loadActionRecords(); });
  window.addEventListener('hexigrid:refresh-agent-records', () => { void loadActionRecords(); });
  window.addEventListener('hexigrid:temporary-workspace-closed', clearActionRecords);
  window.addEventListener('hexigrid:workspace-unlocked', () => {
    clearActionRecords();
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
