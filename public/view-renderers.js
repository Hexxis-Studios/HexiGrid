(() => {
  // Authorization, transport liveness and session permissions are separate.
  function linkPresence(link = {}) {
    const authorization = link.authorizationStatus;
    const heartbeat = link.heartbeat;
    let state = link.pairingSyncPending ? 'sync-pending' :
      authorization && authorization !== 'connected' ? authorization : heartbeat?.state || link.status || 'unknown';
    if (state === 'online' || state === 'degraded') {
      const now = Date.now();
      if (Number.isFinite(heartbeat?.offlineAt) && now > heartbeat.offlineAt) state = 'offline';
      else if (state === 'online' && Number.isFinite(heartbeat?.delayedAt) && now > heartbeat.delayedAt) state = 'degraded';
    }
    if (authorization === 'connected' && !link.pairingSyncPending && Array.isArray(link.capabilities) && !link.capabilities.includes('status')) {
      state = 'status-off';
    }
    const idleDot = link.dotRelay && authorization === 'connected' && (state === 'degraded' || state === 'offline');
    const label = idleDot ? (link.lastHeartbeatAt ? 'Paired · idle' : 'Awaiting first heartbeat') :
      { online: 'Online', degraded: 'Heartbeat delayed', offline: authorization === 'connected' ? 'Paired · heartbeat idle' : 'Offline', revoked: 'Revoked', disabled: 'Disabled', 'status-off': 'Paired · status off', 'sync-pending': 'Pairing needs sync', stale: 'Replaced', unknown: 'Status unknown' }[state] || 'Status unknown';
    const format = (value) => {
      const at = Date.parse(value || '');
      return Number.isFinite(at) ? (linkPresence.timestamp ||= new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'medium' })).format(at) : 'not received';
    };
    const checks = [];
    let syncAdvice = '';
    if (authorization === 'connected' && !link.pairingSyncPending) {
      if (link.capabilities?.includes('own-profile-sync')) {
        const names = { profile:'profile', memory:'memories', rule:'rules', goal:'goals', skill:'skills', media:'media', project:'projects' };
        const kinds = Object.keys(names).filter(key => link.syncedKinds?.includes(key));
        checks.push(kinds.length ? 'Received on this connection: ' + kinds.map(key => names[key]).join(', ') + '.'
          : 'No profile transfers recorded on this connection yet.');
        if (Number.isFinite(Date.parse(link.lastProfileSyncAt))) {
          checks.push('Last received: ' + format(link.lastProfileSyncAt) + '.');
        }
        if (link.syncIssue) {
          const kind = { profile:'profile', memory:'memory', rule:'rule', goal:'goal', skill:'skill', project:'project',
            media:'media', 'attachment-chunk':'file' }[link.syncIssue.kind] || 'file';
          const advice = link.syncIssue.reason === 'size' ? (['media','project','file'].includes(kind)
            ? 'Ask the agent to resend that file in smaller chunks.' : 'Ask the agent to shorten that item before retrying.')
            : link.syncIssue.reason === 'conflict' ? 'Ask the agent to check the saved version before retrying that item.'
            : 'Ask the agent to check the error and retry only that item.';
          syncAdvice = 'A ' + kind + ' transfer failed. ' + advice + ' Keep this connection.';
          checks.push(syncAdvice);
        }
      }
      if (link.capabilities?.includes('messages')) {
        checks.push(Number.isFinite(Date.parse(link.lastSignedReplyAt))
          ? 'Last signed chat reply: ' + format(link.lastSignedReplyAt) + '.'
          : 'No signed chat reply recorded yet.');
      }
    }
    if (authorization === 'connected' && !link.pairingSyncPending && link.capabilities?.includes('messages') && link.capabilities.includes('tasks')) {
      const check = link.lastCheckIn;
      const recorded = ['scheduled','autonomous'].includes(check?.kind) && ['skipped','replied'].includes(check.outcome) && Number.isFinite(Date.parse(check.at));
      checks.push(recorded
        ? `Last ${check.kind} check-in on ${format(check.at)}. The agent ${check.outcome === 'skipped' ? 'chose to stay quiet' : 'replied'}.`
        : 'No signed check-in result recorded yet.');
    }
    return { state, label, syncAdvice, checks: checks.join(' '), detail: `Last heartbeat: ${format(link.lastHeartbeatAt || link.heartbeat?.lastAt)}. Last signed contact: ${format(link.lastSeenAt)}.` };
  }
  function orderAgents(agents, links = []) {
    const paired = new Set(links.filter((link) => link.authorizationStatus === 'connected').map((link) => link.agentId));
    const rank = (item) => paired.has(item.id) ? 0 : item.status === 'local_ready' ? 1 : 2;
    return [...agents].sort((a, b) => rank(a) - rank(b));
  }
  function poolAgentStanding(item) {
    const status = window.HexiGridPoolStatus?.(item.codexPoolAccountId);
    return ({ active: { label:'Pool · active', health:'ready' }, reauth_required: { label:'Pool · sign-in needed', health:'attention' },
      quota_exceeded: { label:'Pool · usage limit reached', health:'waiting' }, rate_limited: { label:'Pool · rate limited', health:'waiting' },
      paused: { label:'Pool · paused', health:'attention' }, deactivated: { label:'Pool · unavailable', health:'attention' } })[status]
      || { label:'Pool account assigned', health:'waiting' };
  }
  function renderOverview({ state, $, escapeHtml, timeAgo, workMode, approvalProfile, renderAgentCard, avatarMarkup, agentRosterConnectionState }) {
    const agents = orderAgents(state.data.agents, state.data.agentLinks);
    const rooms = Array.isArray(state.data.rooms) ? state.data.rooms : [];
    const isCallRoom = (room) => Boolean(room.callId) || /call transcript/i.test(`${room.name || ''} ${room.description || ''}`);
    const openRooms = rooms.filter((room) => !room.archived && !isCallRoom(room));
    const openCallTranscripts = rooms.filter((room) => !room.archived && isCallRoom(room)).length;
    const settings = state.data.settings;
    const goal = settings.activeGoal;
    const localReadyAgents = agents.filter(item => item.status === 'local_ready' && agentRosterConnectionState(item).health === 'ready');
    const localReady = localReadyAgents.length;
    const configuredAgentSummary = agents.length
      ? `${agents.length} configured · ${localReady} local ready`
      : "Add your first agent";
    $("#metricAgentsMeta").textContent = configuredAgentSummary;
    const runningRunners = (state.data.runnerProfiles || []).filter((profile) => profile.runtime?.running === true);
    const onlineLinks = (state.data.agentLinks || []).filter((link) => link.authorizationStatus === 'connected' && (link.heartbeat?.state || link.status) === 'online');
    const readyAgentIds = new Set([
      ...runningRunners.map((profile) => profile.agentId || profile.id),
      ...onlineLinks.map((link) => link.agentId || link.id),
      ...localReadyAgents.map((agent) => agent.id),
    ].filter(Boolean));
    $("#metricConnected").textContent = readyAgentIds.size.toLocaleString();
    const readyUnit = readyAgentIds.size === 1 ? 'agent' : 'agents';
    $("#metricConnected").closest('button')?.setAttribute('aria-label', `${readyAgentIds.size} ${readyUnit} ready; ${agents.length} configured; ${localReady} local ready.`);
    $("#metricRooms").textContent = openRooms.length.toLocaleString();
    const directChats = openRooms.filter((room) => (Array.isArray(room.agentIds) ? room.agentIds : []).length === 1).length;
    const groupChats = openRooms.filter((room) => (Array.isArray(room.agentIds) ? room.agentIds : []).length > 1).length;
    const unassignedChats = openRooms.filter((room) => !(Array.isArray(room.agentIds) ? room.agentIds : []).length).length;
    const archivedChats = rooms.filter((room) => room.archived && !isCallRoom(room)).length;
    const callSummary = openCallTranscripts ? [`${openCallTranscripts} calls in Calls`] : [];
    const conversationDetails = [
      `${groupChats} groups`,
      `${directChats} direct`,
      ...(unassignedChats ? [`${unassignedChats} unassigned`] : []),
      ...(archivedChats ? [`${archivedChats} archived`] : []),
      ...callSummary,
    ];
    $("#overviewConversationsMeta").textContent = openRooms.length
      ? conversationDetails.join(' · ')
      : [archivedChats ? `No open chats · ${archivedChats} archived` : 'Start a conversation', ...callSummary].join(' · ');
    $("#metricRooms").closest('button')?.setAttribute(
      'aria-label',
      `Open Chat. ${openRooms.length} open conversations: ${groupChats} groups, ${directChats} direct, ${unassignedChats} unassigned; ${openCallTranscripts} call transcripts are in Calls${archivedChats ? `; ${archivedChats} archived conversations` : ''}.`,
    );
    const providers = Array.isArray(state.data.providers) ? state.data.providers : [];
    const enabledProviders = providers.filter(provider => provider.enabled !== false);
    const providersWithErrors = enabledProviders.filter(provider => provider.lastError || provider.invalid === true);
    const providersChecked = enabledProviders.filter(provider => Number.isFinite(Date.parse(provider.lastCheckedAt || '')));
    const providerCheckSummary = !enabledProviders.length ? 'None configured'
      : providersWithErrors.length ? `${providersWithErrors.length} need attention`
        : providersChecked.length === enabledProviders.length ? `${providersChecked.length} checked`
          : `${providersChecked.length}/${enabledProviders.length} checked`;
    const providerChecks = $("#metricProviderChecks");
    if (providerChecks) {
      providerChecks.textContent = providerCheckSummary;
      providerChecks.closest('button')?.setAttribute('aria-label', `Open AI connections. Provider checks: ${providerCheckSummary}.`);
    }
    const tasks = Array.isArray(state.data.tasks) ? state.data.tasks : [];
    const activeRuns = (Array.isArray(state.data.taskRuns) ? state.data.taskRuns : []).filter((run) => run.status === 'running').length;
    const enabledSchedules = tasks.filter((task) => task.status === 'running').length;
    const approvals = tasks.filter((task) => task.status === 'waiting_approval').length;
    const pausedTasks = tasks.filter((task) => task.status === 'paused').length;
    const reviews = tasks.filter(task => task.status === 'awaiting_review').length;
    const taskMeta = [reviews && `${reviews} awaiting review`, approvals && `${approvals} awaiting approval`,
      `${enabledSchedules} scheduled`, pausedTasks && `${pausedTasks} paused`].filter(Boolean).join(' · ');
    const usage = state.data.usageBudget || {};
    const usedTokens = Number.isFinite(usage.used) ? usage.used : 0;
    const modelRoutes = (Array.isArray(state.data.modelCatalog) ? state.data.modelCatalog.length : 0)
      + (Array.isArray(state.data.providers) ? state.data.providers.filter((provider) => provider.enabled).reduce((sum, provider) => sum + (Array.isArray(provider.modelIds) ? provider.modelIds.length : 0), 0) : 0);
    $("#overviewRunningTasks").textContent = activeRuns.toLocaleString();
    $("#overviewTaskMeta").textContent = taskMeta;
    $("#overviewUsage").textContent = usedTokens.toLocaleString();
    $("#overviewUsageMeta").textContent = Number.isFinite(usage.limit) && usage.limit > 0
      ? `${(Number.isFinite(usage.remaining) ? Math.max(0, usage.remaining) : Math.max(0, usage.limit - usedTokens)).toLocaleString()} of ${usage.limit.toLocaleString()} local tokens remaining`
      : 'Recorded tokens · no local target set';
    $("#overviewModels").textContent = modelRoutes.toLocaleString();
    $("#overviewModels").closest('button')?.setAttribute('aria-label', `Open AI connections. ${modelRoutes} configured model routes.`);
    const taskById = new Map(tasks.map((task) => [task.id, task]));
    const agentById = new Map(agents.map((agent) => [agent.id, agent]));
    const recentChats = rooms
      .filter(room => !room.archived && !isCallRoom(room))
      .map((room, index) => {
        const lastMessage = room.messages?.findLast(message => ['user', 'agent'].includes(message.role) && message.delivery !== 'completed-link');
        const activityAt = lastMessage?.createdAt || room.updatedAt || room.createdAt || '';
        const timestamp = Date.parse(activityAt);
        const participantIds = Array.isArray(room.agentIds) ? room.agentIds : [];
        const replyStatus = room.replyChain?.status;
        const responding = ['ready', 'waiting', 'running'].includes(replyStatus);
        return { room, index, timestamp: Number.isFinite(timestamp) ? timestamp : 0, activityAt, participantIds, responding };
      })
      .sort((left, right) => right.timestamp - left.timestamp || left.index - right.index)
      .slice(0, 4);
    const recentChatsRoot = $('#overviewRecentChats');
    if (recentChatsRoot) recentChatsRoot.innerHTML = recentChats.length
      ? recentChats.map(({ room, activityAt, participantIds, responding }) => {
        const participantsLabel = participantIds.length > 1 ? `Group · ${participantIds.length} agents`
          : participantIds.length === 1 ? `Direct · ${agentById.get(participantIds[0])?.name || '1 agent'}` : 'No agents selected';
        const roomKind = room.memoryProjectId ? `${room.memoryProjectId} · ${participantsLabel}` : participantsLabel;
        const when = Number.isFinite(Date.parse(activityAt)) ? new Date(activityAt).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'}) : 'Time not recorded';
        const stateLabel = responding ? '<span class="home-recent-chat-state is-active">In progress</span>' : `<span class="home-recent-chat-state">${escapeHtml(when)}</span>`;
        const ariaLabel = `Open ${room.name}, ${roomKind}${responding ? ', in progress' : `, ${when}`}`;
        const participants = participantIds.map(id => agentById.get(id)).filter(Boolean).slice(0, 2);
        const participantVisual = participants.length && avatarMarkup
          ? `<span class="home-recent-chat-avatars" aria-hidden="true">${participants.map(agent => avatarMarkup(agent, 'agent-avatar home-recent-chat-avatar')).join('')}</span>`
          : `<span class="home-recent-chat-icon" data-icon="chat" aria-hidden="true"></span>`;
        return `<button type="button" class="home-recent-chat" data-action="open-dashboard-chat" data-room-id="${escapeHtml(room.id)}" aria-label="${escapeHtml(ariaLabel)}">${participantVisual}<span class="home-recent-chat-copy"><strong>${escapeHtml(room.name)}</strong><small>${escapeHtml(roomKind)}</small></span>${stateLabel}<span class="home-recent-chat-arrow" aria-hidden="true">→</span></button>`;
      }).join('')
      : `<div class="home-recent-chat-empty"><span>No chats yet. Start a conversation with one agent or bring a group together.</span><button type="button" class="text-button" data-action="new-room">Start a chat ↗</button></div>`;
    const allLiveWork = (Array.isArray(state.data.taskRuns) ? state.data.taskRuns : [])
      .filter((run) => run.status === 'running')
      .map((run) => ({ run, task: taskById.get(run.taskId), status: 'Running' }))
      .filter((item) => item.task)
      .concat(tasks.filter((task) => task.status === 'waiting_approval')
        .map((task) => ({ task, status: 'Waiting for approval' })));
    const alreadyListed = new Set(allLiveWork.map(item=>item.task.id));
    const attention = new Map([['awaiting_review','Needs review'],['blocked','Blocked'],['failed','Failed'],['declined','Declined'],['paused','Paused']]);
    for (const task of tasks.filter(t=>t.kind==='assignment' && attention.has(t.status) && !alreadyListed.has(t.id))
        .sort((a,b)=>String(b.updatedAt||'').localeCompare(String(a.updatedAt||'')))) {
      allLiveWork.push({task,status:attention.get(task.status)});
    }
    // Put decisions before running jobs. A long queue must never hide a review.
    const priority = ['Waiting for approval', 'Needs review', 'Blocked', 'Failed', 'Running', 'Declined', 'Paused'];
    allLiveWork.sort((a,b) => priority.indexOf(a.status) - priority.indexOf(b.status));
    const liveWork = allLiveWork.slice(0, 5);
    const needsAction = liveWork.some(item => priority.indexOf(item.status) < 4);
    const workPanel = $('#overviewLiveWork')?.closest?.('.home-live-work');
    const recentPanel = recentChatsRoot?.closest?.('.home-recent-chats');
    if (workPanel?.parentElement && recentPanel?.parentElement === workPanel.parentElement) {
      workPanel.classList.toggle('needs-action', needsAction);
      if (needsAction && workPanel.previousElementSibling === recentPanel) recentPanel.before(workPanel);
      if (!needsAction && recentPanel.previousElementSibling === workPanel) workPanel.before(recentPanel);
    }
    const liveTitle = $('#overviewLiveWorkTitle');
    if (liveTitle) liveTitle.textContent = reviews + approvals ? `Active work · ${reviews + approvals} awaiting a decision` : 'Active work';
    const liveWorkRoot = $("#overviewLiveWork");
    if (liveWorkRoot) liveWorkRoot.innerHTML = liveWork.length
      ? liveWork.map(({ run, task, status }) => {
        const agentName = agentById.get(task.agentId)?.name || 'Agent unavailable';
        const when = run?.startedAt || task.updatedAt;
        const stamp = Number.isFinite(Date.parse(when)) ? new Date(when).toLocaleString(undefined, {dateStyle:'medium', timeStyle:'short'}) : '';
        const reviewer = task.status === 'awaiting_review' && agentById.get(task.reviewerAgentId)?.name;
        const detail = [agentName, reviewer && 'Review by ' + reviewer, task.originProjectId, stamp].filter(Boolean).join(' · ');
        return `<button type="button" class="home-live-work-item" data-action="open-room-assignment" data-assignment-id="${escapeHtml(task.id)}"><span class="home-work-state ${status === 'Running' ? 'is-running' : 'is-waiting'}">${escapeHtml(status)}</span><span class="home-work-description"><strong>${escapeHtml(task.name)}</strong><small>${escapeHtml(detail)}</small></span></button>`;
      }).join('') + (allLiveWork.length > liveWork.length
        ? `<div class="home-live-work-more">${allLiveWork.length - liveWork.length} more active item${allLiveWork.length - liveWork.length === 1 ? '' : 's'} · open Tasks to see all</div>` : '')
      : `<div class="home-live-work-empty"><span>No tasks are running or waiting for approval.</span><button type="button" class="text-button" data-view-target="tasks">Set up a task ↗</button></div>`;
    $("#agentCountNav").textContent = agents.length;
    const goalStatus = goal?.status || (goal?.title ? 'active' : 'idle');
    $("#activeGoalTitle").textContent = goal?.title || "No active goal";
    $("#activeGoalMeta").textContent = goal?.title
      ? goalStatus === 'complete' ? `Completed${goal.completedAt ? ` · ${new Date(goal.completedAt).toLocaleDateString()}` : ''} · kept in goal history`
        : `${goalStatus} · shared context for agents; linked tasks track their own progress`
      : "Save an outcome, then create a task to work toward it.";
    const hasActiveGoal = typeof goal?.title === "string" && Boolean(goal.title.trim()) && goalStatus === 'active';
    $("#overviewCommand")?.classList.toggle("has-active-goal", hasActiveGoal);
    const goalSetupButton = $("#overviewGoalSetup");
    const goalTaskButton = $("#overviewGoalTask");
    if (goalSetupButton) { goalSetupButton.hidden = hasActiveGoal; goalSetupButton.textContent = goalStatus === 'complete' ? 'Manage goals' : goalStatus === 'paused' ? 'Resume goal' : 'Set a goal'; }
    if (goalTaskButton) goalTaskButton.disabled = goalTaskButton.hidden = !hasActiveGoal;
    $("#postureApproval").textContent = approvalProfile(settings.approvalPolicy)?.label || "Review";
    $("#postureSubagents").textContent = state.data.bridge?.standaloneBrowser ? "Manage on computer" : settings.subagents.enabled ? `Up to ${settings.subagents.maxConcurrent}` : "Disabled";
    $("#overviewAgents").innerHTML = agents.length ? agents.slice(0, 8).map(renderAgentCard).join("") : `<div class="panel empty-overview"><div class="empty-core"><span>+</span></div><div><strong>Connect your first agent</strong><p>Bring in an account or create a local personality. Nothing appears here until you add it.</p></div><button class="primary-button" data-action="open-connect-agent">Connect or create</button></div>`;
    const manageAgents = $("#overviewAgentsManage");
    if (manageAgents) manageAgents.textContent = agents.length > 8 ? `Manage all ${agents.length.toLocaleString()} agents ↗` : 'Manage agents ↗';
    const icons = { chat: "chat", room: "chat", policy: "shield", assistant: "assistant", communication: "speech", model: "models", workspace: "workspace", terminal: "terminal", agent: "agents", system: "activity" };
    const recentActivity = [];
    for (const event of (Array.isArray(state.data.activity) ? state.data.activity : []).slice(0, 5)) {
      const previous = recentActivity[recentActivity.length - 1];
      if (previous && previous.event.kind === event.kind && previous.event.text === event.text) previous.count += 1;
      else recentActivity.push({ event, count: 1 });
    }
    $("#activityList").innerHTML = recentActivity.map(({ event, count }) => {
      const activityAgent = event.agentId ? agentById.get(event.agentId) : null;
      const glyph = activityAgent && avatarMarkup
        ? `<span class="activity-icon activity-icon--agent" aria-hidden="true">${avatarMarkup(activityAgent, 'agent-avatar activity-agent-avatar')}</span>`
        : `<span class="activity-icon" data-icon="${icons[event.kind] || 'activity'}" aria-hidden="true"></span>`;
      return `<div class="activity-item">${glyph}<div class="activity-text">${escapeHtml(event.text)}<span class="activity-time">${timeAgo(event.createdAt)}${count > 1 ? ` · ${count} entries` : ''}</span></div></div>`;
    }).join("") || `<div class="empty-state">No activity yet.</div>`;
  }

  function usageWindow(snapshot, { days = 7, endAt = Date.now(), agentId = 'all' } = {}) {
    const cutoff = endAt - days * 86400000;
    return (snapshot.usage || []).filter(item => {
      const at = new Date(item.createdAt).getTime();
      return at >= cutoff && at <= endAt && (agentId === 'all' || (item.agentId || 'assistant') === agentId);
    });
  }
  function usageNumber(value) {
    return Number.isFinite(value) && value >= 0 ? value : 0;
  }
  function usageSummary(items) {
    let inputTokens = 0, outputTokens = 0, unconfirmedRequests = 0, failedRequests = 0, rejectedRequests = 0;
    let unknown = false, estimated = false, held = false, missing = false;
    for (const item of items) {
      inputTokens += usageNumber(item.inputTokens);
      outputTokens += usageNumber(item.outputTokens);
      if (item.unconfirmed === true) unconfirmedRequests++;
      if (item.attemptStatus === 'failed') failedRequests++;
      if (item.attemptStatus === 'rejected') rejectedRequests++;
      unknown ||= item.estimated !== false && item.estimated !== true;
      estimated ||= item.estimated === true;
      held ||= item.unconfirmed === true && item.estimated === true;
      missing ||= item.inputTokens == null || item.outputTokens == null;
    }
    const labels = [];
    if (!items.length) labels.push('No requests recorded');
    else {
      if (missing) labels.push(inputTokens + outputTokens > 0 ? 'Partial token count' : 'Token count unavailable');
      if (held) labels.push('Includes unconfirmed estimates');
      else if (estimated) labels.push('Includes estimates');
      else if (!missing) labels.push(unknown ? 'Metering source not recorded' : 'Provider-reported tokens');
      if (failedRequests) labels.push(failedRequests + ' failed');
      if (rejectedRequests) labels.push(rejectedRequests + ' rejected');
    }
    return { requests: items.length, inputTokens, outputTokens, unconfirmedRequests, failedRequests, rejectedRequests,
      metering: labels.join(' · ') };
  }
  function agentUsageReport(snapshot, { days = 7, endAt = Date.now() } = {}) {
    const records = usageWindow(snapshot, { days, endAt });
    const groups = new Map();
    for (const record of records) {
      const key = record.agentId || 'assistant';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(record);
    }
    const totals = usageSummary;
    return { from: new Date(endAt - days * 86400000).toISOString(), through: new Date(endAt).toISOString(), days, ...totals(records), agents: [...groups].map(([agentId, items]) => ({ agentId, name: (snapshot.agents || []).find(item => item.id === agentId)?.name || (agentId === 'assistant' ? 'HexiGrid assistant' : 'Removed agent'), ...totals(items) })) };
  }
  function renderUsage({ state, $, $$, escapeHtml, timeAgo, agent, avatarMarkup, levelClass }) {
    const days = state.usagePeriod === "day" ? 1 : state.usagePeriod === "month" ? 30 : 7;
    const endAt = Date.now();
    const select = $("#usageAgentFilter");
    const requested = select.value || "all";
    const filter = requested === 'assistant' || state.data.agents.some(item => item.id === requested) ? requested : "all";
    select.innerHTML = `<option value="all">All agents</option><option value="assistant">HexiGrid assistant</option>${state.data.agents.map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(agentListLabel(item))}</option>`).join("")}`;
    select.value = filter;
    const usage = usageWindow(state.data, { days, endAt, agentId: filter });
    const meteringLabel = rows => usageSummary(rows).metering;
    const { inputTokens: totalInput, outputTokens: totalOutput, metering } = usageSummary(usage);
    const unknownOnly = items => items.length && items.every(item => item.inputTokens == null && item.outputTokens == null);
    const tokenLabel = (items, count) => unknownOnly(items) ? 'Tokens unreported' : count.toLocaleString() + ' tokens';
    $("#usageTotal").textContent = unknownOnly(usage) ? '—' : (totalInput + totalOutput).toLocaleString();
    $("#usageTotalMetering").textContent = metering;
    const budget = state.data.usageBudget;
    const browserOnly = state.data.bridge?.standaloneBrowser === true;
    const budgetForm = $('#usageBudgetForm'), budgetNotice = $('#usageBudgetPlatformNotice');
    if (budgetForm) budgetForm.hidden = false;
    if (budgetNotice) budgetNotice.hidden = !browserOnly;
    const budgetNode = $("#usageBudgetFeedback");
    if (budgetNode) budgetNode.textContent = !budget || budget.flag === 'unconfigured' ? 'No 7-day token budget configured' : `${budget.remaining.toLocaleString()} tokens remaining · ${budget.flag === 'under-budget' ? 'under budget' : budget.flag}`;
    const budgetInput = $('#usageBudgetInput');
    if (budgetInput?.dataset && budgetInput.dataset.edited !== 'true') {
      budgetInput.value = budget?.limit ?? '';
      budgetInput.dataset.expectedTokens = JSON.stringify(budget?.limit ?? null);
    }
    const countFor = (field, total) => usage.length && usage.every(item => item[field] == null) ? '—' : total.toLocaleString();
    $("#usageInput").textContent = countFor('inputTokens', totalInput);
    $("#usageOutput").textContent = countFor('outputTokens', totalOutput);
    $("#usageChartTitle").textContent = days === 1 ? "Last 24 hours · 2-hour intervals" : `Last ${days} days`;
    $$('[data-usage-period]').forEach((button) => {
      const selected = button.dataset.usagePeriod === state.usagePeriod;
      button.classList.toggle("active", selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    const count = days === 1 ? 12 : days;
    const interval = days === 1 ? 2 * 3600000 : 86400000;
    const chartStart = endAt - count * interval;
    const buckets = Array.from({ length: count }, (_, index) => {
      const start = chartStart + index * interval;
      const end = start + interval;
      const date = new Date(end);
      const label = days === 1 ? date.toLocaleTimeString([], { hour: "numeric" }) : date.toLocaleDateString([], { month: "short", day: "numeric" });
      return { value: 0, start, end, label, items: [] };
    });
    for (const item of usage) {
      const offset = new Date(item.createdAt).getTime() - chartStart;
      const bucket = buckets[Math.min(count - 1, Math.floor(offset / interval))];
      bucket.value += usageNumber(item.inputTokens) + usageNumber(item.outputTokens);
      bucket.items.push(item);
    }
    const max = Math.max(1, ...buckets.map((bucket) => bucket.value));
    const chart = $("#usageChart");
    chart.dataset.columns = String(count);
    chart.dataset.empty = String(usage.length === 0);
    const localDateTime = timestamp => new Date(timestamp).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
    const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
    chart.innerHTML = buckets.map((bucket) => {
      const detail = `${bucket.label} · ${tokenLabel(bucket.items, bucket.value)} · Local interval: ${localDateTime(bucket.start)} → ${localDateTime(bucket.end)} · ${meteringLabel(bucket.items)}`;
      const safeDetail = escapeHtml(detail);
      const valueLabel = unknownOnly(bucket.items) ? '—' : bucket.value >= 10000 ? compact.format(bucket.value) : bucket.value.toLocaleString();
      return `<button type="button" class="usage-bar-wrap" title="${safeDetail}" aria-label="${safeDetail}" data-usage-detail="${safeDetail}"><i class="${levelClass(bucket.value, max)}"${bucket.value === 0 ? ' hidden' : ''} aria-hidden="true"></i><span class="usage-bar-value">${escapeHtml(valueLabel)}</span><small>${escapeHtml(bucket.label)}</small></button>`;
    }).join("");
    const rangeKey = JSON.stringify([days, filter]);
    if (chart.dataset.rangeKey !== rangeKey && chart.clientWidth) {
      // Keep recent dates visible, but don't open a month on a screen of zeros.
      const lastUsed = buckets.findLastIndex(bucket => bucket.value > 0);
      const lastRequest = lastUsed < 0 ? buckets.findLastIndex(bucket => bucket.items.length) : lastUsed;
      const bar = chart.children[lastRequest];
      const end = chart.scrollWidth - chart.clientWidth;
      const position = bar ? bar.offsetLeft - chart.children[0].offsetLeft : end;
      chart.scrollLeft = position < end ? Math.max(0, position - (chart.clientWidth - bar.offsetWidth) / 2) : end;
      chart.dataset.rangeKey = rangeKey;
    }
    $("#usageChartDetail").textContent = chart.scrollWidth > chart.clientWidth && usage.length
      ? 'Scroll sideways for more dates. Select a bar for the full count.'
      : 'Select a bar for its count and time range.';
    const groups = new Map();
    for (const item of usage) {
      const key = item.agentId || "assistant";
      const group = groups.get(key) || { value: 0, items: [] };
      group.value += usageNumber(item.inputTokens) + usageNumber(item.outputTokens);
      group.items.push(item);
      groups.set(key, group);
    }
    $("#usageAgentBreakdown").innerHTML = [...groups.entries()].sort((a,b) => b[1].value-a[1].value).map(([key, group]) => { const { value, items } = group; const item = agent(key); const name = item ? agentListLabel(item) : key === 'assistant' ? 'HexiGrid assistant' : `Removed agent · ${key}`; const identity = item ? window.HexiGridAgentProfileAvatar?.(item, 'agent-avatar compact-avatar') || avatarMarkup(item, 'agent-avatar compact-avatar') : `<div class="agent-avatar compact-avatar" data-icon="assistant"></div>`; return `<div class="usage-agent-row">${identity}<div><strong>${escapeHtml(name)}</strong><small>${escapeHtml(tokenLabel(items, value))} · ${meteringLabel(items)}</small></div><div class="usage-meter"><i class="${levelClass(value, Math.max(1,totalInput+totalOutput))}"></i></div><b>${unknownOnly(items) ? '—' : Math.round(value / Math.max(1,totalInput+totalOutput) * 100) + '%'}</b></div>`; }).join("") || `<div class="empty-state">No requests recorded for this agent and time period.</div>`;
  }

  function renderModels({ state, $, escapeHtml, availableModels, modelOptions, modelAllowedByPreference, avatarMarkup, selectionPending = null }) {
    const busy = Boolean(selectionPending);
    const selected = selectionPending?.model && !selectionPending.agentId ? selectionPending.model : (state.data.settings.assistantModel ?? state.data.settings.model);
    const catalogModels = availableModels();
    const choices = [...new Map(catalogModels.filter(model => !model.androidApp && modelAllowedByPreference(model)).map(model => [model.id, model])).values()];
    const needsChoice = !choices.some(model => model.id === selected);
    const selectionLabel = state.data.settings.assistantModel ? 'Saved model unavailable' : 'Choose assistant model';
    const placeholder = needsChoice && (choices.length || state.data.settings.assistantModel)
      ? `<option value="" disabled selected>${selectionLabel}</option>` : '';
    const options = choices.length || !placeholder ? placeholder + modelOptions(selected, choices) : placeholder;
    const assistantOnly = state.data.bridge?.standaloneBrowser && state.activeView === 'assistant';
    for (const selector of assistantOnly ? ['#globalModelSelect'] : ['#globalModelSelect', '#defaultModelSelect']) {
      const modelSelect = $(selector);
      modelSelect.innerHTML = options;
      modelSelect.title = modelSelect.selectedOptions[0]?.textContent?.trim() || 'Choose a model';
      modelSelect.disabled = busy;
      modelSelect.setAttribute('aria-busy', String(busy));
    }
    if (assistantOnly) return;
    $("#modelPolicySelect").disabled = busy;
    $("#modelPolicySelect").setAttribute('aria-busy', String(busy));
    $("#modelPolicySelect").value = state.data.settings.modelPolicy || 'free-only';
    const catalogSearch = $("#modelCatalogSearch").value.trim().toLocaleLowerCase();
    const catalogFilter = $("#modelCatalogFilter").value || 'all';
    const filteredModels = catalogModels.filter(model => catalogFilter === 'all' || (model.free &&
      (catalogFilter === 'free' || (model.harnessId === 'opencode' && model.provider === 'opencode'))));
    const visibleModels = filteredModels.filter(model => `${model.label} ${model.provider || ""} ${model.id}`.toLocaleLowerCase().includes(catalogSearch));
    $("#modelCatalogCount").textContent = `(${visibleModels.length})`;
    $("#openCodeCatalogNote").hidden = catalogFilter !== 'opencode-free';
    $("#modelCatalog").innerHTML = visibleModels.map((model) => `<button class="model-card ${model.id === selected ? "active" : ""} ${modelAllowedByPreference(model) ? '' : 'model-blocked'}" data-action="choose-model" data-model="${escapeHtml(model.id)}" ${!busy && modelAllowedByPreference(model) ? '' : 'disabled'}><span class="model-status"></span><div><strong>${escapeHtml(model.label)}</strong><small>${escapeHtml(model.id)}</small></div><span class="free-tag">${model.browser ? "IN BROWSER" : model.planIncluded ? "FREE PLAN" : model.free ? "NO COST" : model.planAccess ? "ACCOUNT PLAN" : model.cloud ? "CONNECTED" : "LOCAL"}</span></button>`).join("") || `<div class="panel empty-state"><strong>${catalogModels.length ? "No matching models" : "No models connected"}</strong></div>`;
    const modelIds = new Set(catalogModels.map(model => model.id));
    const agentOptions = new Map();
    $("#agentModelList").innerHTML = state.data.agents.length ? orderAgents(state.data.agents, state.data.agentLinks).map((item) => {
      const paired = ['ilands-link', 'agent-link'].includes(item.transport);
      const connected = paired && (state.data.agentLinks || []).some(link => link.agentId === item.id && link.authorizationStatus === 'connected');
      const account = paired ? (connected ? 'Paired agent' : 'No active Link') : item.accountLabel;
      const assigned = selectionPending?.agentId === item.id ? selectionPending.model : item.model || state.data.settings.model;
      const unavailable = assigned && !modelIds.has(assigned)
        ? '<option selected disabled>Saved model unavailable on this device</option>' : '';
      if (!paired && !agentOptions.has(assigned)) agentOptions.set(assigned, modelOptions(assigned, catalogModels));
      const label = escapeHtml(agentListLabel(item));
      const profileAvatar = window.HexiGridAgentProfileAvatar?.(item, 'agent-avatar compact-avatar') || avatarMarkup(item, 'agent-avatar compact-avatar');
      return `<div class="agent-model-row${paired ? ' provider-managed' : ''}">${profileAvatar}<div><strong>${label}</strong><small>${escapeHtml(account)}</small></div>${paired ? '<span class="provider-model-note">Model managed in the agent’s app</span>' : `<select aria-label="Model for ${label}" data-agent-model="${escapeHtml(item.id)}" ${busy ? 'disabled aria-busy="true"' : ''}>${unavailable}${agentOptions.get(assigned)}</select>`}</div>`;
    }).join("") : `<div class="empty-state">Add an agent to assign a model.</div>`;
  }

  function renderSetup({ state, $, escapeHtml, modelInfo }) {
    const bridge = state.data.bridge;
    const policyId = state.data.settings.modelPolicy || 'free-only';
    const modelPolicyLabel = [...$("#modelPolicySelect").options].find(option => option.value === policyId)?.textContent || 'Free only';
    $("#bridgeDetails").innerHTML = `<div class="bridge-line"><span>Saved AI connections</span><strong>${(state.data.providers?.length||0)+(state.data.harnesses?.filter(item=>item.connected).length||0)}</strong></div><div class="bridge-line"><span>Runtime</span><strong>${bridge.standaloneBrowser ? (window.HexiGridAndroidProviderHttp ? 'On this Android device' : 'Standalone browser · no desktop') : 'Local HexiGrid service'}</strong></div><div class="bridge-line"><span>Room messages</span><strong>Local to HexiGrid</strong></div><div class="bridge-line"><span>Default model</span><strong>${escapeHtml(modelInfo(bridge.model)?.label || (bridge.model && bridge.standaloneBrowser ? 'Saved model unavailable on this device' : bridge.model) || 'Choose a model')}</strong></div><div class="bridge-line"><span>Model choice</span><strong>${modelPolicyLabel}</strong></div>${bridge.port ? `<div class="bridge-line"><span>Local address</span><strong>127.0.0.1:${bridge.port}</strong></div>` : ''}`;
    const policy = document.querySelector('#view-setup .model-policy');
    if (policy) {
      const detail = state.data.settings.modelPolicy === 'all-models' ? 'Separately billed models are allowed.'
        : state.data.settings.modelPolicy === 'free-and-plans' ? 'Connected account limits and credits apply. Separately billed APIs are blocked.'
        : 'Use local models, no-cost models or a confirmed ChatGPT Free plan.';
      policy.innerHTML = `<span class="policy-check">✓</span><div><strong>${escapeHtml(modelPolicyLabel)}</strong><p>${detail}</p></div>`;
    }
  }

  function renderAccess({ state, $, escapeHtml, approvalProfile }) {
    const settings = state.data.settings;
    const catalog = state.data.policyCatalog;
    $("#agentWorkspaceDefault").textContent = approvalProfile(settings.approvalPolicy)?.label || "Review";
    const cards = $("#approvalCards");
    const markup = catalog.approvalProfiles.map((profile) => {
      const selected = profile.id === settings.approvalPolicy;
      return `<button type="button" class="approval-card ${selected ? "active" : ""}" aria-pressed="${selected}" data-action="choose-approval" data-approval="${escapeHtml(profile.id)}"><span class="approval-radio" aria-hidden="true"></span><span><strong>${escapeHtml(profile.label)}</strong><small>${escapeHtml(profile.description)}</small></span></button>`;
    }).join("");
    if (cards.innerHTML !== markup) {
      const focused = cards.querySelector?.('[data-approval]:focus')?.dataset.approval;
      cards.innerHTML = markup;
      if (focused) cards.querySelector(`[data-approval="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    }
    const goal = settings.activeGoal || {};
    const hasGoal = Boolean(String(goal.title || '').trim());
    const goalStatus = goal.status || (hasGoal ? 'active' : 'idle');
    const goalId = goal.id || 'active-goal';
    const linkedTasks = (state.data.tasks || []).filter(task => task.goalId === goalId);
    const finishedTasks = linkedTasks.filter(task => task.status === 'completed').length;
    const stoppedTasks = linkedTasks.filter(task => task.status === 'cancelled').length;
    const openTasks = linkedTasks.length - finishedTasks - stoppedTasks;
    const goalInput = $("#goalInput");
    const hasGoalDraft = goalInput.value !== goalInput.defaultValue;
    goalInput.defaultValue = goal.title || '';
    if (!hasGoalDraft) goalInput.value = goalInput.defaultValue;
    const saveButton = $("#goalForm button[type=submit]");
    if (saveButton) saveButton.textContent = 'Save goal';
    const archiveButton = $("#goalArchive");
    if (archiveButton) archiveButton.hidden = !hasGoal;
    const toggleButton = $("#goalToggle");
    if (toggleButton) { toggleButton.hidden = !hasGoal || goalStatus === 'complete'; toggleButton.textContent = goalStatus === 'paused' ? 'Resume goal' : 'Pause goal'; }
    const completeButton = $("#goalComplete");
    if (completeButton) completeButton.hidden = !hasGoal || goalStatus === 'complete';
    const reopenButton = $("#goalReopen");
    if (reopenButton) reopenButton.hidden = !hasGoal || goalStatus !== 'complete';
    const createTaskButton = $('#goalForm [data-task-from-goal]');
    if (createTaskButton) createTaskButton.disabled = createTaskButton.hidden = !hasGoal || goalStatus !== 'active';
    const statusSummary = $('#goalStatusSummary');
    if (statusSummary) statusSummary.textContent = hasGoal
      ? goalStatus === 'complete'
        ? `Completed${goal.completedAt ? ` on ${new Date(goal.completedAt).toLocaleString()}` : ''} · ${openTasks} linked task${openTasks === 1 ? '' : 's'} still open. Goal completion does not stop tasks.`
        : goalStatus === 'paused'
          ? `Paused · ${openTasks} linked task${openTasks === 1 ? '' : 's'} remain open and keep their own status. Resume the goal before adding linked work.`
          : `Active · ${linkedTasks.length} linked task${linkedTasks.length === 1 ? '' : 's'} · ${finishedTasks} completed · ${stoppedTasks} stopped · ${openTasks} still open. Tasks never complete the goal automatically.`
      : 'No shared goal is active. Completed and archived goals remain below.';
    const taskSummary = $('#goalTaskSummary');
    if (taskSummary) {
      taskSummary.hidden = !hasGoal;
      taskSummary.innerHTML = hasGoal
      ? `<strong>Linked tasks</strong>${linkedTasks.length
        ? `<ul>${linkedTasks.slice(0, 8).map(task => `<li><span>${escapeHtml(task.name)}</span><small>${escapeHtml(String(task.status || 'paused').replaceAll('_', ' '))}</small></li>`).join('')}</ul>${linkedTasks.length > 8 ? `<p>${linkedTasks.length - 8} more · see Work → Tasks</p>` : ''}`
        : state.data.bridge?.standaloneBrowser
          ? '<p>To schedule work for this goal, open Work → Tasks on a computer running HexiGrid.</p>'
          : '<p>No tasks are linked yet. Create a task from this goal to keep the work connected.</p>'}`
      : '';
    }
    const history = Array.isArray(settings.goalHistory) ? settings.goalHistory : [];
    const historyRoot = $('#goalHistoryList');
    if (historyRoot) historyRoot.innerHTML = history.length ? history.map(item => {
      const standing = item.status === 'complete' ? 'Completed' : 'Archived';
      const date = item.completedAt || item.archivedAt || item.updatedAt || item.createdAt;
      const time = date && Number.isFinite(Date.parse(date)) ? new Date(date).toLocaleDateString() : '';
      return `<article class="goal-history-item"><div><strong>${escapeHtml(item.title)}</strong><small>${standing}${time ? ` · ${escapeHtml(time)}` : ''}</small></div><button type="button" class="text-button" data-action="restore-goal" data-goal-id="${escapeHtml(item.id || '')}">Reopen</button></article>`;
    }).join('') : '<p class="panel-copy">No completed or archived goals yet.</p>';
    $("#subagentsEnabled").checked = settings.subagents.enabled;
    $("#subagentLimit").value = settings.subagents.maxConcurrent;
    $("#terminalMode").textContent = `Owner controls · ${approvalProfile(settings.approvalPolicy)?.label || "Review"}`;
  }

  function receiptStanding(status) {
    return ({
      completed: ['Completed', 'complete'], failed: ['Failed', 'deny'], blocked: ['Blocked', 'deny'], denied: ['Denied', 'deny'],
      waiting_approval: ['Needs approval', 'ask'], review: ['Needs review', 'ask'], uncertain: ['Verify outcome', 'ask'],
      queued: ['Queued', 'ask'], pending: ['Pending', 'ask'], started: ['In progress', 'ask'], running: ['Running', 'ask'],
      'retry-scheduled': ['Retry scheduled', 'ask'], cancelled: ['Cancelled', 'neutral'], 'no-change': ['No change', 'neutral'],
      skipped: ['Skipped', 'neutral'],
    })[status] || (status ? ['Unknown', 'neutral'] : ['Recorded', 'neutral']);
  }

  function receiptCategory(receipt) {
    const action = String(receipt.action || '');
    const capability = String(receipt.capability || '');
    if (/^(auth:|backup[:\-]|security:|capability:|permissions?:|emergency-stop)/.test(action) || /^(manage_sessions|restore_backup|write_backup|emergency_stop|manage_permissions)$/.test(capability)) return 'policy';
    if (/^(room:|chat:|codex-relay:|presence:|voice[.:])/.test(action)) return 'chat';
    if (action.startsWith('desktop-bridge:')) return 'computer';
    if (/^(workspace:|terminal:|harness-job:|runner:|plugin:|mcp:|owner-agent:(exec|fs\/))/.test(action)) return 'workspace';
    if (/^(model:|provider:)/.test(action)) return 'model';
    if (/^(agent[:\-]|avatar[:_]|memory:|skill:|continuity:)/.test(action)) return 'agent';
    if (/^(write_workspace|run_tools|owner-process|workspace-read|workspace-write|owner-filesystem-read|owner-filesystem-write)$/.test(capability)) return 'workspace';
    if (capability === 'conversation') return 'chat';
    return receipt.source || 'tool';
  }

  function renderActivity({ state, $, escapeHtml, timeAgo, avatarMarkup, newPageFrom }) {
    const search = $("#activitySearch").value.trim().toLowerCase();
    const filter = $("#activityFilter").value;
    const outcome = $('#activityOutcome')?.value || 'all';
    const receipts = (state.data.receipts || []).map((receipt) => ({ id: receipt.id, action: receipt.action, kind: receiptCategory(receipt), source: receipt.source || 'Not recorded', text: `${receipt.action}: ${receipt.detail}`, createdAt: receipt.createdAt, receiptStatus: receipt.status || 'unknown', risk: receipt.risk, capability: receipt.capability, agentId: receipt.agentId }));
    const events = [...receipts, ...state.data.activity].filter((event) => {
      const category = ({ room: 'chat', communication: 'chat', security: 'policy', 'agent-link': 'agent', terminal: 'workspace' })[event.kind] || event.kind;
      const kindMatch = filter === "all" || category === filter;
      const outcomeMatch = outcome === 'all' || (outcome === 'attention' ? ['failed', 'blocked', 'denied', 'waiting_approval', 'review', 'uncertain'].includes(event.receiptStatus) : outcome === 'in_progress' ? ['queued', 'pending', 'started', 'running', 'retry-scheduled'].includes(event.receiptStatus) : outcome === 'recorded' ? !event.receiptStatus : event.receiptStatus === outcome);
      return kindMatch && outcomeMatch && (!search || `${event.kind} ${event.source || ''} ${event.text} ${event.receiptStatus || 'recorded'} ${event.capability || ''} ${event.id || ''}`.toLowerCase().includes(search));
    }).map(event => {
      const timestamp = Date.parse(event.createdAt);
      return { event, timestamp: Number.isFinite(timestamp) ? timestamp : -Infinity };
    }).sort((left, right) => right.timestamp - left.timestamp);
    const icons = { agent: "agents", chat: "chat", room: "chat", workspace: "workspace", terminal: "terminal", policy: "shield", model: "models", assistant: "assistant", communication: "speech", system: "activity" };
    const agentById = new Map((state.data.agents || []).map(agent => [agent.id, agent]));
    const visibleCount = Math.max(100, Number(state.activityVisibleCount) || 100);
    const visibleEvents = events.slice(0, visibleCount).map(({ event }) => event);
    const count = $('#activityResultCount');
    const countLabel = events.length > visibleEvents.length ? `Showing ${visibleEvents.length} of ${events.length} events` : `${events.length} event${events.length === 1 ? '' : 's'}`;
    if (count.textContent !== countLabel) count.textContent = countLabel;
    const telemetryActions = new Set(['desktop-bridge:frame', 'desktop-bridge:input']);
    const dayFormatter = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
    const formatDay = event => {
      const date = Date.parse(event.createdAt);
      return Number.isFinite(date) ? dayFormatter.format(date) : 'Date unavailable';
    };
    const timeline = $("#activityTimeline");
    const expandedBurstRows = new Set([...timeline.querySelectorAll('[data-activity-burst][open] [data-activity-id]')]
      .map(row => row.dataset.activityId));
    const expandedReceipts = new Set([...timeline.querySelectorAll('[data-activity-id] .receipt-details[open]')]
      .map(details => details.closest('[data-activity-id]').dataset.activityId));
    const focused = timeline.ownerDocument?.activeElement;
    const active = focused && timeline.contains(focused) ? focused : null;
    const activeRow = active?.closest('[data-activity-id]')?.dataset.activityId;
    const activeBurst = activeRow ? '' : active?.closest('[data-activity-burst]')?.dataset.activityBurst;
    const activeSummary = active?.matches('.receipt-details > summary');
    const activePager = active?.matches('[data-action="show-more-activity"]');
    const groups = [];
    for (const event of visibleEvents) {
      const previous = groups.at(-1)?.at(-1);
      const sameBurst = !search && event.agentId && event.agentId === previous?.agentId
        && event.receiptStatus === 'completed' && previous.receiptStatus === 'completed'
        && telemetryActions.has(event.action) && telemetryActions.has(previous.action)
        && formatDay(event) === formatDay(previous)
        && Date.parse(previous.createdAt) - Date.parse(event.createdAt) <= 120_000;
      if (sameBurst) groups.at(-1).push(event);
      else groups.push([event]);
    }
    const timelineRow = event => {
      const [label, tone] = receiptStanding(event.receiptStatus);
      const date = new Date(event.createdAt);
      const eventAgent = event.agentId ? agentById.get(event.agentId) : null;
      const glyph = eventAgent && avatarMarkup
        ? window.HexiGridAgentProfileAvatar?.(eventAgent, 'agent-avatar timeline-agent-avatar', 'agent-profile-avatar timeline-glyph timeline-agent-glyph') || `<div class="timeline-glyph timeline-agent-glyph" aria-hidden="true">${avatarMarkup(eventAgent, 'agent-avatar timeline-agent-avatar')}</div>`
        : `<div class="timeline-glyph" data-icon="${icons[event.kind] || 'activity'}" aria-hidden="true"></div>`;
      return `<article class="timeline-event" tabindex="-1"${event.id ? ` data-activity-id="${escapeHtml(event.id)}"` : ''}>${glyph}<div><div class="timeline-meta"><span>${escapeHtml(event.kind === 'computer' ? 'Computer access' : event.kind || "system")}${event.risk ? ` · ${escapeHtml(event.risk)} risk` : ''}</span><time>${timeAgo(event.createdAt)}</time></div><p>${escapeHtml(event.text)}</p><small>${date.toLocaleString()}</small>${event.receiptStatus ? `<details class="receipt-details"${expandedReceipts.has(event.id) ? ' open' : ''}><summary>Receipt details</summary><dl><dt>ID</dt><dd>${escapeHtml(event.id)}</dd><dt>Source</dt><dd>${escapeHtml(event.source)}</dd><dt>Permission</dt><dd>${escapeHtml(event.capability || 'Not recorded')}</dd><dt>Agent</dt><dd>${escapeHtml(eventAgent?.name || event.agentId || 'Not recorded')}</dd><dt>Standing</dt><dd>${escapeHtml(event.receiptStatus)}</dd></dl></details>` : ''}</div><span class="receipt-status ${tone}">${escapeHtml(label)}</span></article>`;
    };
    let previousDay = null;
    const timelineMarkup = groups.map(group => {
      const [event] = group;
      const day = formatDay(event);
      const heading = day === previousDay ? '' : `${previousDay === null ? '' : '</div></section>'}<section class="activity-day-group"><h4 class="activity-day">${escapeHtml(day)}</h4><div class="activity-day-events">`;
      previousDay = day;
      if (group.length === 1) return heading + timelineRow(event);
      const last = group.at(-1);
      const agentName = agentById.get(event.agentId)?.name || 'Agent';
      return `${heading}<details class="activity-burst" data-activity-burst="${escapeHtml(last.id)}"${group.some(item => expandedBurstRows.has(item.id)) ? ' open' : ''}><summary>${escapeHtml(agentName)} · ${group.length} computer access events <small>${timeAgo(event.createdAt)}</small></summary><div class="activity-day-events">${group.map(timelineRow).join('')}</div></details>`;
    }).join("");
    const timelineContent = `${timelineMarkup}${previousDay === null ? '' : '</div></section>'}${events.length > visibleEvents.length ? `<button class="secondary-button activity-show-more" type="button" data-action="show-more-activity">Show 100 more</button>` : ''}`;
    timeline.innerHTML = timelineContent || `<div class="empty-state">No activity matches these filters.</div>`;
    if (newPageFrom !== undefined) {
      const row = timeline.querySelectorAll('.timeline-event')[newPageFrom];
      const groupSummary = row?.closest('[data-activity-burst]:not([open])')?.querySelector('summary');
      (groupSummary || row || count).focus();
    } else if (activeRow || activeBurst || activePager) {
      const row = activeRow || activeBurst ? [...timeline.querySelectorAll('[data-activity-id]')]
        .find(item => item.dataset.activityId === (activeRow || activeBurst)) : null;
      const groupSummary = row?.closest(activeBurst ? '[data-activity-burst]' : '[data-activity-burst]:not([open])')?.querySelector('summary');
      const control = activePager ? timeline.querySelector('[data-action="show-more-activity"]') :
        groupSummary || (activeSummary ? row?.querySelector('.receipt-details > summary') : row);
      (control || count).focus({ preventScroll: true });
    }
  }

  function renderSettings({ state, $, $$, escapeHtml, initials }) {
    const owner = state.data.settings.owner || { displayName: "Owner", avatarImage: "" };
    if (!$("#chatOwnerEditor")?.open && document.activeElement !== $("#ownerName")) $("#ownerName").value = owner.displayName || "Owner";
    const ownerAvatar = $("#ownerAvatar");
    if (owner.avatarImage) {
      if (ownerAvatar.querySelector('img')?.getAttribute('src') !== owner.avatarImage) {
        ownerAvatar.innerHTML = `<img src="${escapeHtml(owner.avatarImage)}" alt="Owner profile picture" />`;
      }
    } else ownerAvatar.textContent = initials(owner.displayName || "Owner");
    const theme = document.documentElement.dataset.theme || 'aurora-dark';
    $$('[data-theme-choice]').forEach((card) => {
      const active = card.dataset.themeChoice === theme;
      card.classList.toggle('active', active);
      card.setAttribute('aria-pressed', String(active));
    });
    $("#motionEnabled").checked = window.HexiGridPreferences.getItem("hexigrid-motion") !== "off";
    $("#buttonSoundsEnabled").checked = window.HexiInteractions?.soundsEnabled() !== false;
    $("#compactMode").checked = window.HexiGridPreferences.getItem("hexigrid-compact") === "on";
    const installButton = $("#installPwaBtn");
    const installed = Boolean(window.hexigridDesktop || window.Capacitor?.isNativePlatform?.() ||
      navigator.standalone || matchMedia("(display-mode: standalone), (display-mode: minimal-ui), (display-mode: window-controls-overlay)").matches);
    $("#settingsInstall").hidden = installed;
    $('[data-settings-section="settingsInstall"]').hidden = installed;
    installButton.textContent = state.deferredInstallPrompt ? "Install browser shortcut" : "Browser shortcut help";
    installButton.disabled = installed;
  }

  function renderNetwork({ state, $, escapeHtml }) {
    const network = state.network;
    if (!network) return;
    const badge = $("#networkBadge");
    const tailnet = network.tailnet || {};
    if (network.standaloneBrowser) {
      badge.textContent = "STANDALONE";
      badge.className = "status-badge";
      const device = window.HexiGridAndroidProviderHttp ? "this Android device" : "this browser";
      $("#networkDescription").textContent = `You can chat on ${device} with your computer off if your cloud account is connected here or your model runs here. Check the model in Agents → Agent profiles. Files and tools on a computer need that computer online.`;
      $("#networkDetails").innerHTML = `<div><span>Cloud requests</span><strong>Direct from ${device}</strong></div><div><span>Local protection</span><strong>Passcode-derived AES-256 vault</strong></div>`;
      return;
    }
    badge.textContent = tailnet.running ? "TAILNET READY" : tailnet.agentCheckRequired ? "AGENT CHECK PENDING" : tailnet.available ? "TAILNET OFF" : "TAILSCALE UNAVAILABLE";
    badge.className = tailnet.running ? "status-badge" : "status-badge warn";
    $("#networkDescription").textContent = tailnet.running
      ? "HexiGrid is reachable only inside this private Tailscale tailnet. Sign-in and each agent’s permissions still apply."
      : tailnet.error || "Connect the HexiGrid host and agent devices to the same Tailscale tailnet, then open the private link in Connections.";
    $("#networkDetails").innerHTML = tailnet.running
      ? `<div><span>Private address</span><strong>${escapeHtml(tailnet.url)}</strong></div><div><span>Agent devices</span><strong>Join this tailnet</strong></div>`
      : `<div><span>Connection route</span><strong>Private Tailscale</strong></div>`;
  }

  function taskHistoryHtml(task, allRuns, { includeLatest = true } = {}) {
    const escape = value => String(value ?? '').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'}[char]));
    const runs = (allRuns || []).filter(run => run.taskId === task.id)
      .sort((left, right) => Number(right.status === 'running') - Number(left.status === 'running') ||
        Date.parse(right.startedAt || '') - Date.parse(left.startedAt || ''))
      .slice(0, 10);
    const output = includeLatest && task.lastOutput ? `<details class="task-instructions"><summary>Last completed result</summary><pre>${escape(task.lastOutput)}</pre></details>` : '';
    const history = `<details class="task-instructions"><summary>Recent runs (${runs.length})</summary>${runs.length ? runs.map(run => {
      const elapsedMs = Number.isFinite(run.elapsedMs) ? run.elapsedMs : Date.parse(run.finishedAt || '') - Date.parse(run.startedAt || '');
      const duration = Number.isFinite(elapsedMs) && elapsedMs >= 0 ? ` · ${Math.round(elapsedMs / 1000)}s` : '';
      const usage = (run.usage || []).map(item => {
        const outcome = item.attemptStatus === 'rejected' ? 'Request rejected · ' : item.attemptStatus === 'failed' ? 'Request failed · ' : '';
        const count = item.inputTokens == null && item.outputTokens == null ? 'Token count unavailable'
          : `${escape(item.inputTokens ?? '?')} in / ${escape(item.outputTokens ?? '?')} out tokens`;
        const status = item.unconfirmed && item.estimated ? ' (unconfirmed estimate)' : item.estimated ? ' (estimated)' : '';
        return `${escape(item.model)} · ${outcome}${count}${status}`;
      }).join('<br>');
      const trigger = run.trigger?.kind === 'webhook' && run.trigger.eventId
        ? `<small>Incoming webhook event ${escape(run.trigger.eventId)} · ${escape(run.trigger.receivedAt || 'time unavailable')}</small>`
        : Number.isFinite(Date.parse(run.nextCheckAt))
          ? `<small>Agent delayed the next check to ${escape(new Date(run.nextCheckAt).toLocaleString())}</small>`
          : '';
      const uncertainReservation = Number.isSafeInteger(run.unconfirmedTokenReservation) && run.unconfirmedTokenReservation > 0
        ? `<small>${run.unconfirmedTokenReservation.toLocaleString()} tokens held after an interrupted provider request; actual usage was not reported.</small>` : '';
      const receipts = (run.receipts || []).map(item => `${escape(item.action)} · ${escape(item.status)} · ${escape(item.capability)} / ${escape(item.risk)}`).join('<br>');
      return `<div class="work-run" data-task-run-id="${escape(run.id)}" tabindex="-1"><code>${escape(run.id)}</code><small>${escape(run.status)} · ${escape(run.startedAt || 'Time not recorded')}${duration}</small>${trigger}${usage ? `<small>Model usage: ${usage}</small>` : ''}${uncertainReservation}${receipts ? `<small>Action receipts: ${receipts}</small>` : ''}${run.verification ? `<p class="work-outcome">${run.verification.status === 'unavailable' ? 'Saved output checks are invalid; edit this task before its next run.' : `Output checks: ${escape(run.verification.passed)}/${escape(run.verification.total)} passed · ${run.verification.status === 'passed' ? 'all checks passed' : 'review the result'}`}</p>` : ''}${run.error ? `<p>${run.status === 'cancelled' ? '' : 'Error: '}${escape(taskErrorText(run.error))}</p>` : ''}${run.output ? `<pre>${escape(run.output)}</pre>` : !run.error ? `<p>${run.status === 'running' ? 'Execution is in progress; no completed result yet.' : 'No completed output recorded.'}</p>` : ''}</div>`;
    }).join('') : '<p>No run records are included in this view.</p>'}</details>`;
    return output + history;
  }

  function taskErrorText(value) {
    return String(value || '').replace(/\bspawn_subagents\b/g, 'autonomous tasks');
  }

  function agentWorkRecords(snapshot) {
    const escape = value => String(value ?? '').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'}[char]));
    const people=snapshot.agents || [];
    const person=id => people.find(item=>item.id===id)?.name || 'Missing agent';
    const tasks=(snapshot.tasks || []).map(task=>{
      const origin=task.source==='agent-link'?'Signed Link task':'Owner task';
      const limit=task.maxRuns===0?'no run limit':`limit ${task.maxRuns ?? 1}`;
      return `<article class="record" data-task-id="${escape(task.id)}"><strong>${escape(task.name)}</strong><small>${escape(person(task.agentId))} · ${escape(task.status || 'paused')} · ${origin}</small><code>${escape(task.id)}</code><small>${task.runCount || 0} runs · ${limit} · interval ${task.intervalSeconds || 0}s · ${task.retryCount || 0}/${task.maxRetries || 0} retries</small>${task.lastError?`<p class="work-outcome">${task.status === 'cancelled' ? '' : 'Error: '}${escape(task.lastError)}</p>`:''}<details><summary>Instructions</summary><pre>${escape(task.prompt)}</pre></details>${taskHistoryHtml(task, snapshot.taskRuns)}</article>`;
    }).join('') || '<p>No tasks. Create a paused task using the local owner createTask contract, or signedLinkTasks with the Tasks grant.</p>';
    const rooms=(snapshot.rooms || []).map(room=>{
      const chain=room.replyChain;
      const responder=chain?.agentIds?.[chain.index];
      return `<article class="record" data-room-id="${escape(room.id)}"><strong>${escape(room.name)}</strong><small>${room.archived?'Archived':'Active'} · ${room.agentIds?.length || 0} participants · ${room.messages?.length || 0} messages</small><code>${escape(room.id)}</code>${chain?`<dl class="work-standing"><div><dt>Reply status</dt><dd>${escape(chain.status)}</dd></div><div><dt>Request ID for Stop</dt><dd><code>${escape(chain.requestId)}</code></dd></div>${responder?`<div><dt>Current responder</dt><dd>${escape(person(responder))}</dd></div>`:''}</dl>${chain.error?`<p class="work-outcome">${escape(chain.error)}</p>`:''}`:'<small>No saved host continuation.</small>'}</article>`;
    }).join('') || '<p>No rooms.</p>';
    return {tasks,rooms};
  }

  const agentCatalogIndex = new WeakMap();
  const catalogWords = text => text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[._-]/g, ' ').toLowerCase();
  const catalogTerms = query => query.trim().toLowerCase().split(/\s+/).filter(term => term && !['a', 'an', 'the'].includes(term));
  const matchesCatalogTerm = (text, term) => text.includes(term) || (['chat', 'chats'].includes(term) && /\brooms?\b/.test(text));
  function matchingAgentTools(action, query) {
    const terms = catalogTerms(query);
    if (!terms.length || !action.tools || Array.isArray(action.tools)) return [];
    return Object.entries(action.tools).filter(([tool]) => {
      const title = `${tool.toLowerCase()} ${catalogWords(tool)}`;
      return terms.every(term => matchesCatalogTerm(title, term));
    });
  }
  function agentCatalogEntries(manifest, { query = '', authentication = 'all' } = {}) {
    const terms = catalogTerms(query);
    if (!agentCatalogIndex.has(manifest)) agentCatalogIndex.set(manifest, ['resources', 'actions'].flatMap((kind) => Object.entries(manifest[kind] || {}).map(([name, action]) => {
      const path = action.path || action.pathTemplate || action.pathPrefix || '';
      const auth = path.startsWith('/agent-link/') || action.authentication === 'signed Link' ? 'signed' : action.ownerOnly ? 'owner' : 'workspace';
      const title = `${name.toLowerCase()} ${catalogWords(name)} ${path.toLowerCase()}`;
      const tools = action.tools && !Array.isArray(action.tools) ? Object.keys(action.tools) : [];
      const toolText = tools.map(tool => `${tool.toLowerCase()} ${catalogWords(tool)}`);
      const raw = JSON.stringify(action);
      return { entry: { name, kind, action, path, authentication: auth }, title, toolText, search: `${title} ${raw.toLowerCase()} ${catalogWords(raw)}` };
    })));
    const results = agentCatalogIndex.get(manifest).filter(({entry, search}) => (authentication === 'all' || entry.authentication === authentication)
      && terms.every(term => matchesCatalogTerm(search, term)));
    if (terms.length) {
      const rank = ({title, toolText}) => terms.every(term => matchesCatalogTerm(title, term)) ? 0
        : toolText.some(text => terms.every(term => matchesCatalogTerm(text, term))) ? 1 : 2;
      results.sort((a, b) => rank(a) - rank(b));
    }
    return results.map(({entry}) => entry);
  }

  function createMemoryRecall({ root, request, agents = () => [], label = (agent) => agent.name, openProfile, ask, healthReports = () => [], hasComputerHost = () => true, contextPreviewAvailable = false, typeLabel = () => '', mapTypes = () => [], onEditSettled }) {
    const find = (selector) => root.querySelector(selector);
    const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' })[char]);
    const picker = find('#memoryRecallAgent');
    const createNoteButton = find('#memoryRecallCreateNote');
    const timelinePanel = find('#memoryTimelineFilters');
    const timelineFrom = find('#memoryTimelineFrom'), timelineTo = find('#memoryTimelineTo');
    const timelineOrder = find('#memoryTimelineOrder');
    const status = find('#memoryRecallStatus');
    const list = find('#memoryRecallList');
    const healthStatus = find('#memoryHealthStatus'), healthIssues = find('#memoryHealthIssues');
    const healthCheck = find('#memoryHealthCheck'), healthMore = find('#memoryHealthMore');
    const latencyPanel = find('#memoryRetrievalLatencyPanel'), latencyStatus = find('#memoryRetrievalLatencyStatus');
    const latencyRefresh = find('#memoryRetrievalLatencyRefresh');
    const rollbackPanel = find('#memoryRollbackPanel'), rollbackStatus = find('#memoryRollbackStatus'), rollbackList = find('#memoryRollbackList');
    const rollbackCreate = find('#memoryRollbackCreate'), rollbackLabel = find('#memoryRollbackLabel');
    const turnContextPrompt = find('#memoryTurnContextPrompt'), turnContextRun = find('#memoryTurnContextRun');
    const turnContextStatus = find('#memoryTurnContextStatus'), turnContextOutput = find('#memoryTurnContextOutput');
    const turnContextPanel = find('#memoryTurnContextPanel');
    let healthVersion = 0, healthCursor = null, healthPending = false, latencyVersion = 0, timelineSupported = false;
    let rollbackVersion = 0, rollbackCurrent = null, rollbackBusy = false, rollbackRows = [];
    let turnContextGeneration = 0;
    if (turnContextPanel) turnContextPanel.hidden = contextPreviewAvailable !== true;
    const healthReason = reason => ({ stale: 'Recheck date passed', disputed: 'Unresolved fact',
      'recorded-conflict': 'Recorded contradiction', 'suspicious-content': 'Content needs inspection',
      'unconfirmed-anchor': 'Identity fact not confirmed', 'inactive-anchor': 'Identity fact no longer current',
      'invalid-provenance': 'Note history needs inspection' })[reason] || 'Needs review';
    if (latencyPanel) latencyPanel.hidden = contextPreviewAvailable !== true;
    async function refreshRetrievalLatency() {
      const agentId = picker?.value || '';
      const version = ++latencyVersion;
      if (!latencyStatus) return;
      if (!agentId) { latencyStatus.textContent = 'Choose an agent first.'; return; }
      if (latencyRefresh) latencyRefresh.disabled = true;
      latencyStatus.textContent = 'Loading saved retrieval timings…';
      try {
        const result = await request(`/api/agents/${encodeURIComponent(agentId)}/retrieval-metrics?days=30&limit=1&offset=0`);
        if (version !== latencyVersion || picker?.value !== agentId) return;
        const latency = result?.summary?.latency;
        if (!latency || !Number.isSafeInteger(latency.samples) || latency.samples < 0 ||
            latency.samples > 0 && (!Number.isFinite(latency.p50Ms) || !Number.isFinite(latency.p95Ms))) {
          throw new Error('The timing summary is unavailable.');
        }
        latencyStatus.textContent = latency.samples
          ? `Last 30 days · ${latency.samples} timed retrieval${latency.samples === 1 ? '' : 's'} · p50 ${Number(latency.p50Ms).toFixed(1)} ms · p95 ${Number(latency.p95Ms).toFixed(1)} ms. These are local measurements, not a performance guarantee.`
          : 'No timed retrieval samples in the last 30 days. A completed agent memory read is needed before HexiGrid can report speed.';
      } catch (error) {
        if (version === latencyVersion && picker?.value === agentId) latencyStatus.textContent = `Retrieval timings unavailable: ${error.message || 'request failed'}.`;
      } finally {
        if (version === latencyVersion && latencyRefresh) latencyRefresh.disabled = false;
      }
    }
    function clearTurnContextPreview(message = 'Choose an agent and enter a sample message.') {
      turnContextGeneration += 1;
      if (turnContextStatus) turnContextStatus.textContent = message;
      if (turnContextOutput) { turnContextOutput.textContent = ''; turnContextOutput.hidden = true; }
      if (turnContextRun) turnContextRun.disabled = !picker?.value;
    }
    async function previewTurnContext() {
      const agentId = picker?.value || '';
      const latestMessage = String(turnContextPrompt?.value || '');
      if (!agentId) { clearTurnContextPreview('Add or select an agent first.'); return; }
      if (new TextEncoder().encode(latestMessage).byteLength > 4096) { clearTurnContextPreview('Keep the sample message within 4,096 UTF-8 bytes.'); return; }
      const ownGeneration = ++turnContextGeneration;
      if (turnContextRun) turnContextRun.disabled = true;
      if (turnContextOutput) { turnContextOutput.textContent = ''; turnContextOutput.hidden = true; }
      if (turnContextStatus) turnContextStatus.textContent = 'Retrieving local dated memory…';
      try {
        const response = await request(`/api/agents/${encodeURIComponent(agentId)}/memory-turn-context`, {
          method: 'POST', body: JSON.stringify({ latestMessage })
        });
        if (ownGeneration !== turnContextGeneration || picker?.value !== agentId) return;
        const context = response?.memoryContext;
        if (!context || typeof context !== 'object') throw new Error('The local recall preview returned an invalid response.');
        const counts = [`${Number(context.identityCount) || 0} identity anchors`, `${Number(context.factCount) || 0} facts`,
          ...(Number(context.mistakeCount) > 0 ? [`${Number(context.mistakeCount)} past-mistake warnings`] : [])].join(' · ');
        const omitted = Number(context.omittedCount) || 0;
        if (turnContextStatus) turnContextStatus.textContent = `${context.status || 'unknown'} · ${counts}${omitted ? ` · ${omitted} omitted by limits or retrieval changes` : ''}. No chat-provider request was sent.`;
        if (turnContextOutput) {
          turnContextOutput.textContent = typeof context.text === 'string' && context.text
            ? context.text : `No dated-memory context was retrieved. Reason: ${String(context.reason || 'no eligible records')}.`;
          turnContextOutput.hidden = false;
        }
      } catch (error) {
        if (ownGeneration !== turnContextGeneration || picker?.value !== agentId) return;
        if (turnContextStatus) turnContextStatus.textContent = `Local recall preview failed: ${error.message || 'request failed'}.`;
      } finally {
        if (ownGeneration === turnContextGeneration && turnContextRun) turnContextRun.disabled = !picker?.value;
      }
    }
    clearTurnContextPreview();
    function renderHealth(report) {
      if (!healthStatus) return;
      healthCursor = report?.nextCursor || null;
      healthMore?.classList.toggle('hidden', !healthCursor);
      if (!report) { healthStatus.textContent = 'Checks saved facts and notes without changing them. No automatic check recorded yet.'; if (healthIssues) healthIssues.innerHTML = ''; return; }
      const issues = Array.isArray(report.issues) ? report.issues : [];
      healthStatus.textContent = `${report.scanned} of ${report.total} saved items checked. ${report.incomplete ? 'This is a partial scan. ' : ''}${report.anchors?.status === 'not-configured' ? 'No pinned identity facts yet. ' : ''}${report.anchors?.changed ? 'Pinned identity facts changed since the previous check. ' : ''}${issues.length ? 'Review the flagged items below.' : 'No known consistency warning in these checked items.'} This checks recorded claims, not whether they are true.`;
      if (healthIssues) healthIssues.innerHTML = issues.map(issue => `<p><button class="text-button" type="button" data-memory-health-id="${escape(issue.memoryId)}" data-memory-health-store="${issue.store === 'notes' ? 'notes' : 'facts'}">Review ${issue.store === 'notes' ? 'note' : 'fact'}</button> ${escape((issue.reasons || []).map(healthReason).join(' · '))}</p>`).join('') +
        (report.omittedIssues ? `<p>${escape(report.omittedIssues)} more flagged items; use targeted recall or continue the scan.</p>` : '');
    }
    function renderRollback(rows = []) {
      if (!rollbackList) return;
      rollbackRows = rows;
      rollbackList.innerHTML = rows.map(item => `<article class="memory-recall-card" data-memory-checkpoint="${escape(item.id)}">
        <header><strong>${escape(item.label || 'Saved memory checkpoint')}</strong><span>${item.available ? `History position ${escape(item.sequence)}` : 'Earlier memory identity'}</span></header>
        <p>${escape(formatTime(item.createdAt))}${item.available ? '' : ` · ${escape(item.unavailableReason || 'Not available for this agent identity')}`}</p>
        <div class="memory-recall-actions">${item.available ? `<button class="secondary-button" type="button" data-memory-checkpoint-restore="${escape(item.id)}" ${rollbackBusy || (Number(rollbackCurrent?.sequence) <= Number(item.sequence)) ? 'disabled' : ''}>Restore</button>` : ''}<button class="text-button" type="button" data-memory-checkpoint-delete="${escape(item.id)}" ${rollbackBusy ? 'disabled' : ''}>Delete checkpoint</button></div>
      </article>`).join('') || '<div class="empty-state"><strong>No saved checkpoints</strong><p>Save one before a large memory change if you may want to return to this point.</p></div>';
    }
    async function refreshRollback(agentId = picker?.value || '') {
      if (!hasComputerHost() || !rollbackPanel || !rollbackStatus || !rollbackList) return;
      const version = ++rollbackVersion;
      if (!ask || !isFacts()) { rollbackPanel.classList.add('hidden'); return; }
      rollbackPanel.classList.remove('hidden');
      rollbackCurrent = null;
      if (!agentId) { rollbackStatus.textContent = 'Choose an agent to see saved checkpoints.'; rollbackList.innerHTML = ''; if (rollbackCreate) rollbackCreate.disabled = true; return; }
      if (rollbackCreate) rollbackCreate.disabled = true;
      rollbackStatus.textContent = 'Loading saved checkpoints…';
      try {
        const result = await request(`/api/agents/${encodeURIComponent(agentId)}/memory-rollback-checkpoints`);
        if (version !== rollbackVersion || picker.value !== agentId || !isFacts()) return;
        rollbackCurrent = result.current || null;
        const rows = Array.isArray(result.checkpoints) ? result.checkpoints : [];
        renderRollback(rows);
        rollbackStatus.textContent = rows.length ? `${rows.length} saved checkpoint${rows.length === 1 ? '' : 's'}. Restore adds revisions to the existing history.` : 'No checkpoints saved yet.';
        if (rollbackCreate) rollbackCreate.disabled = rollbackBusy || !agentId;
      } catch (error) {
        if (version !== rollbackVersion || picker.value !== agentId) return;
        rollbackCurrent = null; rollbackList.innerHTML = '';
        rollbackStatus.textContent = `Checkpoints could not be loaded: ${error.message || 'request failed'}. Refresh to retry.`;
      } finally { if (version === rollbackVersion && rollbackCreate) rollbackCreate.disabled = rollbackBusy || !picker.value; }
    }
    if (rollbackCreate) rollbackCreate.addEventListener('click', async () => {
      const agentId = picker.value;
      if (rollbackBusy || !agentId || !ask || !isFacts()) return;
      rollbackBusy = true; rollbackCreate.disabled = true; rollbackStatus.textContent = 'Saving a checkpoint…';
      try {
        const result = await request(`/api/agents/${encodeURIComponent(agentId)}/memory-rollback-checkpoints`, {
          method: 'POST', body: JSON.stringify({ label: rollbackLabel?.value.trim() || '', approved: true })
        });
        if (picker.value !== agentId) return;
        if (rollbackLabel) rollbackLabel.value = '';
        rollbackStatus.textContent = 'Checkpoint saved. Your memory history was not changed.';
        await refreshRollback(agentId);
      } catch (error) { if (picker.value === agentId) rollbackStatus.textContent = `Checkpoint was not saved: ${error.message || 'request failed'}.`; }
      finally { rollbackBusy = false; if (rollbackCreate) rollbackCreate.disabled = !picker.value; renderRollback(rollbackRows); }
    });
    if (rollbackList) rollbackList.addEventListener('click', async (event) => {
      const restoreButton = event.target?.closest('[data-memory-checkpoint-restore]');
      const deleteButton = event.target?.closest('[data-memory-checkpoint-delete]');
      const checkpointId = restoreButton?.dataset.memoryCheckpointRestore || deleteButton?.dataset.memoryCheckpointDelete;
      const agentId = picker.value;
      if (!checkpointId || !agentId || rollbackBusy || !ask) return;
      rollbackBusy = true; renderRollback(rollbackRows); rollbackStatus.textContent = restoreButton ? 'Checking the current memory point…' : 'Removing the selected checkpoint…';
      try {
        if (restoreButton) {
          const latest = await request(`/api/agents/${encodeURIComponent(agentId)}/memory-rollback-checkpoints`);
          if (picker.value !== agentId) return;
          rollbackCurrent = latest.current || null;
          const saved = (latest.checkpoints || []).find(item => item.id === checkpointId && item.available);
          if (!saved || !rollbackCurrent) throw new Error('This checkpoint is no longer available. Refresh the list.');
          const confirmed = await ask({ title: 'Restore this memory checkpoint?',
            message: 'HexiGrid will add revisions that return eligible facts to this saved point. Newer facts become historical, rejected facts stay rejected, and permanently deleted facts cannot be recovered.',
            accept: 'Restore memory', danger: true });
          if (!confirmed || picker.value !== agentId) { rollbackStatus.textContent = 'Restore cancelled. Memory was not changed.'; return; }
          const result = await request(`/api/agents/${encodeURIComponent(agentId)}/memory-rollback-checkpoints/${encodeURIComponent(checkpointId)}/restore`, {
            method: 'POST', body: JSON.stringify({ approved: true, expectedCurrent: rollbackCurrent, why: 'Owner restored a saved memory checkpoint.' })
          });
          if (picker.value !== agentId) return;
          await refresh({ more: false });
          rollbackStatus.textContent = result.restored ? `Memory restored with ${result.changedRecords} history-preserving revision${result.changedRecords === 1 ? '' : 's'}.` : 'Memory already matched this checkpoint; nothing changed.';
          return;
        }
        const confirmed = await ask({ title: 'Delete this checkpoint?', message: 'This removes only the selected restore point. It does not delete or change memory history.', accept: 'Delete checkpoint', danger: true });
        if (!confirmed || picker.value !== agentId) { rollbackStatus.textContent = 'Checkpoint kept.'; return; }
        await request(`/api/agents/${encodeURIComponent(agentId)}/memory-rollback-checkpoints/${encodeURIComponent(checkpointId)}`, {
          method: 'DELETE', body: JSON.stringify({ approved: true })
        });
        if (picker.value !== agentId) return;
        rollbackStatus.textContent = 'Checkpoint deleted. Memory history was not changed.';
        await refreshRollback(agentId);
      } catch (error) {
        if (picker.value === agentId) { rollbackStatus.textContent = `Checkpoint action did not finish: ${error.message || 'request failed'}. Refresh before retrying.`; await refreshRollback(agentId); }
      } finally { rollbackBusy = false; if (rollbackCreate) rollbackCreate.disabled = !picker.value; renderRollback(rollbackRows); }
    });
    async function checkHealth(more = false) {
      if (!hasComputerHost() || healthPending || !picker.value || !healthStatus) return;
      const agentId = picker.value, version = healthVersion;
      healthPending = true;
      if (healthCheck) healthCheck.disabled = true;
      if (healthMore) healthMore.disabled = true;
      healthStatus.textContent = 'Checking saved memory locally…';
      try {
        const report = await request(`/api/agents/${encodeURIComponent(agentId)}/memory-health${more && healthCursor ? `?after=${encodeURIComponent(healthCursor)}` : ''}`);
        if (version === healthVersion && picker.value === agentId) renderHealth(report);
      } catch (error) {
        if (version === healthVersion && picker.value === agentId) {
          healthStatus.textContent = `The check could not finish: ${error.message || 'request failed'}. Existing memories were preserved.`;
          if (healthIssues) healthIssues.innerHTML = '';
          healthCursor = null;
          healthMore?.classList.add('hidden');
        }
      } finally {
        healthPending = false;
        if (healthCheck) healthCheck.disabled = !picker.value;
        if (healthMore) healthMore.disabled = false;
      }
    }
    healthCheck?.addEventListener('click', () => { void checkHealth(); });
    healthMore?.addEventListener('click', () => { void checkHealth(true); });
    healthIssues?.addEventListener('click', event => {
      const button = event.target.closest('[data-memory-health-id]');
      const id = button?.dataset.memoryHealthId;
      if (!id) return;
      find('#memoryRecallStore').value = button.dataset.memoryHealthStore === 'notes' ? 'notes' : 'facts';
      configureStoreControls();
      setKindOptions('all');
      if (categoryFilter.select) categoryFilter.select.value = '';
      if (scopeFilter.select) scopeFilter.select.value = '';
      find('#memoryRecallStanding').value = 'all';
      find('#memoryRecallQuery').value = id;
      void refresh();
    });
    const renderMemoryText = (content) => {
      const text = typeof content === 'string' ? content : String(content ?? '');
      if (text.length <= 360) return `<p class="memory-fact-text">${escape(text)}</p>`;
      const rawExcerpt = text.slice(0, 220);
      const excerpt = rawExcerpt.slice(0, rawExcerpt.lastIndexOf(' ')) || rawExcerpt;
      return `<details class="memory-long-copy"><summary><span>${escape(excerpt)}…</span><strong>Read full note · ${text.length.toLocaleString()} characters</strong></summary><div><p class="memory-fact-text">${escape(text)}</p></div></details>`;
    };
    let notes = [], visible = 30, generation = 0, loading = false, failed = false, nextCursor = null, total = 0, searchTimer;
    let lastSuccessfulMemoryUrl = '';
    let activeMapType = '';
    let activeAgentId = '', disputedCount = 0, truncatedCategoryFacets = false, truncatedScopeFacets = false;
    const skillDrafts = new Map();
    function discardSkillDrafts() {
      skillDrafts.clear();
      if (recordEditPending) generation++;
    }
    window.addEventListener?.('hexigrid:temporary-workspace-closed', discardSkillDrafts);
    window.addEventListener?.('hexigrid:workspace-unlocked', discardSkillDrafts);
    function skillRecipients() {
      if (window.HexiGridAndroidOwnerMemory) return [];
      const source = agents().find(agent => agent.id === picker.value);
      const lineage = source?.continuityLineage;
      if (!lineage?.id || lineage.activityState !== 'active' || lineage.activeAgentId !== source.id) return [];
      return agents().filter(agent => agent.id !== source.id && agent.continuityLineage?.id &&
        agent.continuityLineage.id !== lineage.id && agent.continuityLineage.activityState === 'active' &&
        agent.continuityLineage.activeAgentId === agent.id);
    }
    const skillStarterTemplates = [
      ...(window.HexiGridAgentRuntimeContext?.starterSkills || []),
      { name: 'Evidence-led research', whenToUse: 'Use for fact-finding, comparisons, or recommendations where current, supportable claims matter.', procedure: 'Restate the question and the decision it supports. Identify primary or first-party sources and check when they were published or updated. Gather evidence for each important claim; separate source-backed facts from your inference. Call out missing, conflicting, or outdated evidence. Never invent a source, quote, or measurement.', successCheck: 'Important claims have directly relevant citations; dates and uncertainty are clear; inferences are labelled; no source or result is fabricated.' },
      { name: 'Repository orientation', whenToUse: 'Use when entering an unfamiliar codebase or tracing how an existing feature works.', procedure: 'Start from the requested behavior. Inspect the relevant entry points, data model, API or event path, persistence, and existing tests. Trace the behavior through real files and symbols. Search for reusable components before proposing a new one. Cite file paths and symbols for findings, and distinguish code evidence from documentation or assumption.', successCheck: 'The explanation follows the real execution path, names existing reusable systems, cites inspected files, and labels anything not verified.' },
      { name: 'Focused code review', whenToUse: 'Use when asked to review a change or implementation without modifying it.', procedure: 'Read the full changed code and its callers. Check behavior, boundary cases, errors, permissions, private-data handling, and platform parity where applicable. Report only actionable findings with file and line references, impact, and concrete evidence. Separate confirmed defects from open questions. Do not edit files during a review.', successCheck: 'Each finding is reproducible or directly supported by the code; severity reflects impact; no style-only or speculative comments are reported as defects.' },
      { name: 'Bounded implementation', whenToUse: 'Use for a defined change with a clear expected result and limited scope.', procedure: 'Inspect the current implementation and local project rules first. State the outcome and relevant limits. Make one coherent change through its existing product path; include persistence, failure, cancellation, and recovery behavior when relevant. Avoid parallel systems for the same job. Run only authorized checks and record skipped verification honestly.', successCheck: 'The requested behavior is implemented in the existing path, relevant data and failure states are handled, and the report distinguishes changes from verified results.' },
      { name: 'Bug triage', whenToUse: 'Use when a user reports inconsistent, failing, or confusing behavior.', procedure: 'Record the exact symptom, expected behavior, environment, and current revision. Trace the failing path from the visible control to its handler and data/provider boundary. Compare a working path if one exists. Change one cause at a time; do not mask the failure with a retry, timeout, or duplicate pathway. Preserve user data and report what evidence would distinguish remaining hypotheses.', successCheck: 'The failure condition is specific, the proposed cause is backed by path-level evidence, and any fix addresses that cause rather than hiding its symptom.' },
      { name: 'Decision brief', whenToUse: 'Use when the owner must choose between technical approaches or prioritize experiments.', procedure: 'State the decision and the owner’s non-negotiables. Compare only viable options against the same criteria: user flow, compatibility, privacy, maintenance, failure modes, and measurable cost where known. Mark sourced evidence separately from inference. Recommend one option and name a small experiment with an observable pass/fail result.', successCheck: 'The recommendation follows from explicit criteria and evidence; unknowns remain visible; the next experiment can change the decision if it fails.' },
      { name: 'Memory candidate review', whenToUse: 'Use before proposing information for durable agent memory.', procedure: 'Consider only explicit, durable information that could help this agent later. Preserve an exact supporting excerpt and its source. Identify the agent, project or topic scope, validity condition, and review date when relevant. Check for contradictions and sensitive data. Present a proposed fact for owner review; do not save or broaden it yourself.', successCheck: 'Every proposed fact has provenance and a narrow scope; temporary, sensitive, inferred, or unsupported details are excluded; nothing is committed without owner approval.' },
      { name: 'Repeatable model evaluation', whenToUse: 'Use when comparing model or profile behavior against saved examples.', procedure: 'Keep test inputs and checks fixed. Record the agent guidance, cases, and model routes being compared. Use a bounded number of calls and report failures as well as passes. Treat literal phrase checks as regression signals, not proof of factuality or answer quality. Compare deltas only when the evaluation fingerprints match; disclose provider usage or costs only when actually recorded.', successCheck: 'Another person can identify the exact cases, guidance, and routes used; comparisons use compatible baselines; limitations and usage evidence are stated.' },
      { name: 'Cross-platform parity review', whenToUse: 'Use when a feature runs in desktop, browser, or standalone mobile HexiGrid.', procedure: 'Trace the shared behavior and data contract first, then inspect each platform adapter and its actual permissions. Compare ready, unavailable, denied, busy, canceled, and failed states. Keep labels and saved data consistent while adapting navigation, keyboard, touch, and native capability access. Never report success on a platform whose adapter did not perform the operation.', successCheck: 'Platform differences are explicit and truthful; shared behavior is consistent; denial or interruption preserves data and has a usable recovery path.' },
      { name: 'Branded UI refinement', whenToUse: 'Use when adapting a visual reference to an existing HexiGrid screen.', procedure: 'Identify the exact screen and task shown in the reference. Preserve HexiGrid branding, real navigation, current data, and specialized controls. Borrow layout hierarchy and spacing only where they fit the real product. Do not infer that decorative maps, sample agents, fake metrics, or illustrative art are wanted. Check the changed layout at desktop and narrow mobile widths.', successCheck: 'The screen uses real HexiGrid data and controls, keeps brand identity, and improves the requested task without introducing speculative interface elements.' }
    ];
    const skillTemplatesButton = find('#memoryRecallSkillTemplates');
    const importSkillsButton = find('#memoryRecallImportSkills');
    let skillQuarantines = [], skillQuarantineError = '', skillQuarantineLoading = false;
    const skillQuarantineBusy = new Set();
    const skillQuarantineSection = find('#skillQuarantineReview');
    const skillQuarantineStatus = find('#skillQuarantineStatus');
    const skillQuarantineList = find('#skillQuarantineList');
    const factDrafts = new Map();
    let factActionBusy = false;
    let recordEditPending = false;
    let ownerMemoryReconfirmBusy = false;
    let ownerMemoryRetireBusy = false;
    const factToolbar = find('.memory-recall-meta');
    const createFactButton = find('#memoryRecallCreateFact') || (() => {
      if (!root.ownerDocument?.createElement || !factToolbar) return { disabled: true, classList: { toggle() {} }, addEventListener() {} };
      const button = root.ownerDocument.createElement('button');
      button.id = 'memoryRecallCreateFact';
      button.type = 'button';
      button.className = 'secondary-button hidden';
      button.textContent = 'New fact';
      factToolbar.appendChild(button);
      return button;
    })();
    const reviewDisputedButton = find('#memoryRecallReviewDisputed') || (() => {
      if (!root.ownerDocument?.createElement || !factToolbar) return { disabled: true, classList: { toggle() {} }, addEventListener() {} };
      const button = root.ownerDocument.createElement('button');
      button.id = 'memoryRecallReviewDisputed';
      button.type = 'button';
      button.className = 'text-button hidden';
      button.textContent = 'Review disputed (0)';
      factToolbar.appendChild(button);
      return button;
    })();
    const factFilterControls = find('#memoryAdvancedControls') || root.querySelector('.memory-recall-controls');
    function ensureFactFilter(id, labelText, ariaLabel) {
      let select = find(`#${id}`);
      let labelNode = select?.closest?.('label');
      if (!select && factFilterControls && root.ownerDocument?.createElement) {
        labelNode = root.ownerDocument.createElement('label');
        labelNode.textContent = labelText;
        select = root.ownerDocument.createElement('select');
        select.id = id;
        select.setAttribute('aria-label', ariaLabel);
        labelNode.appendChild(select);
        factFilterControls.appendChild(labelNode);
      }
      return { select, labelNode };
    }
    const categoryFilter = ensureFactFilter('memoryRecallCategory', 'Category', 'Fact category');
    const scopeFilter = ensureFactFilter('memoryRecallScope', 'Scope', 'Fact scope');
    const kindFilter = ensureFactFilter('memoryRecallKind', 'Record kind', 'Fact kind');
    const isFacts = () => find('#memoryRecallStore')?.value === 'facts';
    const isSkills = () => find('#memoryRecallStore')?.value === 'skills';
    function syncCreateNoteButton() {
      if (!createNoteButton) return;
      const available = Boolean(window.HexiGridAndroidOwnerMemory && ask && picker?.value && !isFacts() && !isSkills());
      createNoteButton.hidden = !available;
      createNoteButton.classList.toggle('hidden', !available);
    }
    function setKindOptions(selected = 'all') {
      if (!kindFilter.select) return;
      kindFilter.select.replaceChildren();
      for (const [value, text] of [['all', 'All facts'], ['mistakes', 'Past mistakes']]) {
        const option = root.ownerDocument.createElement('option');
        option.value = value;
        option.textContent = text;
        kindFilter.select.appendChild(option);
      }
      kindFilter.select.value = selected === 'mistakes' ? 'mistakes' : 'all';
    }
    setKindOptions();
    const selectedKind = () => kindFilter.select?.value === 'mistakes' ? 'mistakes' : 'all';
    const formatTime = (value) => Number.isFinite(Date.parse(value || '')) ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)) : 'Time not recorded';
    const changeLabel = (key) => ({ content: 'Text', status: 'Standing', valid_while: 'Valid while', verify_by: 'Recheck by', evidence_excerpt: 'Evidence excerpt' })[key] || key.replaceAll('_', ' ');
    const changeText = (value) => value && typeof value === 'object' ? 'from' in value && 'to' in value ? `${value.from ?? '(empty)'} → ${value.to ?? '(empty)'}` : value.changed === true ? 'Changed; choose evidence detail to read it.' : JSON.stringify(value) : value;
    const utf8ByteLength = (text) => {
      let bytes = 0;
      for (const character of text) {
        const point = character.codePointAt(0);
        bytes += point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
      }
      return bytes;
    };
    const factCategory = (fact) => {
      const custom = typeLabel(fact?.metadata?.neuralMapType);
      if (typeof custom === 'string' && custom.trim()) return custom.trim();
      const value = fact?.metadata?.category;
      if (typeof value !== 'string') return 'General';
      const selected = value.trim();
      return selected && utf8ByteLength(selected) <= 160 ? selected : 'General';
    };
    function memoryMistakeRecord(fact) {
      const wrapper = fact?.metadata?.memoryMistake;
      const record = wrapper?.record;
      const idPattern = /^mistake-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
      if (!wrapper || wrapper.format !== 'hexigrid-memory-mistake' || wrapper.version !== 1 ||
        !record || typeof record !== 'object' || Array.isArray(record) ||
        record.format !== 'hexigrid-memory-mistake' || record.version !== 1 ||
        typeof record.id !== 'string' || typeof record.agentId !== 'string' || typeof record.lineageId !== 'string' ||
        typeof fact?.id !== 'string' || typeof fact.agentId !== 'string' || typeof fact.lineageId !== 'string' ||
        !['whatWentWrong', 'correction', 'resultingFix'].every(field => typeof record[field] === 'string') ||
        !record.author || typeof record.author !== 'object' ||
        typeof record.author.kind !== 'string' || typeof record.author.id !== 'string' ||
        !record.evidence || typeof record.evidence !== 'object' ||
        typeof record.evidence.kind !== 'string' || typeof record.evidence.id !== 'string' ||
        typeof record.evidence.observedAt !== 'string' || !Array.isArray(record.recurrenceOf)) return null;
      const idMatch = record.id.match(idPattern);
      if (!idMatch || fact.id.toLowerCase() !== `memory-${idMatch[1]}`.toLowerCase() ||
        fact.agentId !== record.agentId || fact.lineageId.toLowerCase() !== record.lineageId.toLowerCase()) return null;
      const sameScope = (left, right) => {
        if (left == null || right == null) return left == null && right == null;
        return typeof left === 'object' && !Array.isArray(left) && typeof right === 'object' && !Array.isArray(right) &&
          left.projectId === right.projectId && (left.topicId || '') === (right.topicId || '');
      };
      return sameScope(fact.contextScope, record.contextScope) ? record : null;
    }
    const factScopeLabel = (fact) => fact.contextScope ? [fact.contextScope.projectId, fact.contextScope.topicId].filter(Boolean).join(' / ') : 'Unscoped';
    const factOriginLabel = (fact) => {
      switch (fact.originKind) {
        case 'owner-entry': return 'Entered by owner';
        case 'agent-proposal': return 'Agent proposal';
        case 'automatic-learning': return 'Automatic learning';
        default: return 'Origin not recorded';
      }
    };
    function setFilterOptions(select, defaultLabel, entries, selected) {
      if (!select) return;
      select.replaceChildren();
      const add = (value, text) => {
        const option = root.ownerDocument.createElement('option');
        option.value = value;
        option.textContent = text;
        select.appendChild(option);
      };
      add('', defaultLabel);
      if (selected && !entries.some(([value]) => value === selected)) entries = [[selected, selected], ...entries];
      for (const [value, text] of entries) add(value, text);
      select.value = entries.some(([value]) => value === selected) ? selected : '';
    }
    function refreshFactFilterOptions(facets = {}) {
      const categories = Array.isArray(facets.categories)
        ? [...new Set(facets.categories.filter(value => typeof value === 'string' && value.trim()))].sort((a, b) => a.localeCompare(b)) : [];
      const scopes = Array.isArray(facets.scopes)
        ? facets.scopes.filter(item => item && typeof item.value === 'string' && typeof item.label === 'string')
          .map(item => [item.value, item.label]) : [];
      setFilterOptions(categoryFilter.select, 'All categories', categories.map(value => [value, value]), categoryFilter.select?.value || '');
      setFilterOptions(scopeFilter.select, 'All scopes', scopes, scopeFilter.select?.value || '');
      truncatedCategoryFacets = facets.truncated?.categories === true;
      truncatedScopeFacets = facets.truncated?.scopes === true;
    }
    function syncFactControls() {
      find('#memoryRecallDepth').disabled = isSkills() || (!isFacts() && find('#memoryRecallStanding').value === 'inactive');
      createFactButton.classList.toggle('hidden', !isFacts() || !ask || !picker.value);
      createFactButton.disabled = factActionBusy || !isFacts() || !ask || !picker.value;
      reviewDisputedButton.textContent = `Review disputed (${disputedCount})`;
      reviewDisputedButton.classList.toggle('hidden', !isFacts() || disputedCount < 1);
      reviewDisputedButton.disabled = loading || !isFacts() || disputedCount < 1;
      categoryFilter.labelNode?.classList.toggle('hidden', !isFacts() || Boolean(activeMapType));
      scopeFilter.labelNode?.classList.toggle('hidden', !isFacts());
      kindFilter.labelNode?.classList.toggle('hidden', !isFacts());
      timelinePanel?.classList.toggle('hidden', !isFacts() || !timelineSupported);
      const filterSummary = find('#memoryFilterSummary');
      if (filterSummary) {
        const standing = find('#memoryRecallStanding').value;
        const defaultStanding = isFacts() ? 'current' : isSkills() ? 'active' : 'all';
        const active = Number(standing !== defaultStanding) + Number(isFacts() && Boolean(categoryFilter.select?.value))
          + Number(isFacts() && Boolean(scopeFilter.select?.value)) + Number(isFacts() && selectedKind() !== 'all')
          + Number(isFacts() && timelineSupported && Boolean(timelineFrom?.value || timelineTo?.value));
        const detailed = !isSkills() && !find('#memoryRecallDepth').disabled && find('#memoryRecallDepth').value !== '0';
        filterSummary.textContent = active ? `${active} active filter${active === 1 ? '' : 's'}${detailed ? ' · expanded detail' : ''}`
          : detailed ? 'Expanded detail' : 'Detail, standing, category and scope';
      }
    }
    function renderSkillQuarantines() {
      if (!skillQuarantineSection) return;
      const visible = hasComputerHost() && Boolean(ask) && isSkills();
      skillQuarantineSection.classList.toggle('hidden', !visible);
      if (!visible || !skillQuarantineStatus || !skillQuarantineList) return;
      if (!picker.value) {
        skillQuarantineStatus.textContent = 'Choose an agent to review pending skill drafts.';
        skillQuarantineList.innerHTML = '';
        return;
      }
      if (skillQuarantineLoading) {
        skillQuarantineStatus.textContent = 'Loading pending skill drafts…';
        skillQuarantineList.innerHTML = '';
        return;
      }
      if (skillQuarantineError) {
        skillQuarantineStatus.textContent = `Pending skill drafts could not be loaded: ${skillQuarantineError}. Refresh to retry.`;
        skillQuarantineList.innerHTML = '';
        return;
      }
      if (!skillQuarantines.length) {
        skillQuarantineStatus.textContent = '';
        skillQuarantineList.innerHTML = '<div class="empty-state"><strong>No pending skill drafts</strong><p>New drafts held for owner review will appear here.</p></div>';
        return;
      }
      const selectedAgent = agents().find(agent => agent.id === picker.value);
      skillQuarantineStatus.textContent = `${skillQuarantines.length} pending skill draft${skillQuarantines.length === 1 ? '' : 's'} for ${escape(label(selectedAgent || { name: 'selected agent' }))}.`;
      skillQuarantineList.innerHTML = skillQuarantines.map(item => {
        const intent = item.intent || {}, draft = item.draft || {};
        const operation = intent.operation === 'revise'
          ? `Revision request for ${escape(intent.skillId || 'an existing skill')} · expected version ${escape(intent.expectedRevision ?? 'unknown')}`
          : 'New skill draft';
        const reasons = (Array.isArray(item.riskReasonCodes) ? item.riskReasonCodes : []).map(memoryRiskReasonLabel).map(escape).join('; ');
        const id = escape(item.id);
        return `<article class="memory-recall-card" data-skill-quarantine-card="${id}">
          <header><strong>${escape(draft.name || 'Untitled skill draft')}</strong><span class="memory-standing">Pending review</span></header>
          <p><strong>Agent:</strong> ${escape(label(selectedAgent || { name: 'Selected agent' }))}</p>
          <p><strong>Source:</strong> Link <code>${escape(item.linkId || 'unknown')}</code> · ${escape(formatTime(item.createdAt))}</p>
          <p><strong>Request:</strong> ${operation}</p>
          <p><strong>Agent reason:</strong> ${escape(intent.why || 'No reason supplied')}</p>
          <p><strong>Review flags:</strong> ${reasons || 'Requires inspection'}</p>
          <p><strong>Requested standing:</strong> ${escape(draft.status || 'active')}</p>
          <p><strong>Use when:</strong> ${escape(draft.whenToUse)}</p>
          <p><strong>Procedure:</strong></p><pre>${escape(draft.procedure)}</pre>
          <p><strong>Success check:</strong> ${escape(draft.successCheck)}</p>
          <div class="memory-review-actions"><input type="text" maxlength="500" required data-skill-quarantine-reason="${id}" aria-label="Reason to reject skill draft ${id}" placeholder="Reason to reject"><button class="secondary-button" type="button" data-skill-quarantine-reject="${id}" ${skillQuarantineBusy.has(item.id) ? 'disabled' : ''}>Reject draft</button></div>
          <p role="status" data-skill-quarantine-feedback="${id}"></p>
        </article>`;
      }).join('');
    }
    async function loadSkillQuarantines(agentId, ownGeneration) {
      skillQuarantineLoading = true;
      skillQuarantineError = '';
      renderSkillQuarantines();
      try {
        const response = await request(`/api/agents/${encodeURIComponent(agentId)}/skill-quarantines`);
        if (ownGeneration !== generation || picker.value !== agentId || !isSkills()) return;
        skillQuarantines = (Array.isArray(response.drafts) ? response.drafts : []).filter(item => item?.status === 'pending');
      } catch (error) {
        if (ownGeneration !== generation || picker.value !== agentId || !isSkills()) return;
        skillQuarantines = [];
        skillQuarantineError = error.message || 'request failed';
      } finally {
        if (ownGeneration === generation && picker.value === agentId && isSkills()) {
          skillQuarantineLoading = false;
          renderSkillQuarantines();
        }
      }
    }
    function render() {
      if (loading || failed) return;
      syncFactControls();
      find('#memoryRecallQuery').placeholder = isSkills() ? 'Find a skill, procedure or success check' : isFacts() ? selectedKind() === 'mistakes' ? 'Find a past mistake or correction' : 'Find a fact, project or condition' : 'Find a note, category or condition';
      const query = find('#memoryRecallQuery').value.trim().toLowerCase();
      const standing = find('#memoryRecallStanding').value;
      const depth = Number(find('#memoryRecallDepth').value);
      if (isSkills()) {
        const canShare = Boolean(ask && skillRecipients().length);
        const matches = notes.filter(skill => (standing === 'all' || skill.status === standing) && [skill.name, skill.whenToUse, skill.procedure, skill.successCheck, skill.id].some(value => String(value || '').toLowerCase().includes(query)));
        status.textContent = !picker.value ? 'Add an agent to begin.' : `${matches.length} matching skills from ${notes.length} loaded. ${nextCursor ? 'Load more to search the remaining skills.' : 'All skills in this standing loaded.'}`;
        const describe = skill => `<p><b>Use when:</b> ${escape(skill.whenToUse)}</p><p class="memory-fact-text">${escape(skill.procedure)}</p><p><b>Success check:</b> ${escape(skill.successCheck)}</p>`;
        const starters = (window.HexiGridAgentRuntimeContext?.starterSkills || []).filter(skill =>
          [skill.name, skill.whenToUse, skill.procedure, skill.successCheck].some(value => value.toLowerCase().includes(query)));
        list.innerHTML = matches.map(skill => `<article class="memory-recall-card" data-memory-record-id="${escape(skill.id)}" tabindex="-1"><header><strong>${escape(skill.name)}</strong><span class="memory-standing">${escape(skill.status)} · version ${escape(skill.revision)}</span></header>${describe(skill)}<footer><span>${escape(formatTime(skill.updatedAt))}</span><code>${escape(skill.id)}</code></footer>
          <p>Provenance: ${escape(skill.provenance || 'legacy-or-unspecified')} · Verification: ${escape(skill.verification || 'unverified')}</p>${skill.warning ? `<div class="warning-callout" role="note"><strong>${skill.baselineRevision ? 'Version ' + escape(skill.baselineRevision) + ' still guides replies' : 'Skill trust warning'}</strong><p>${skill.baselineRevision ? 'Review this draft before using it.' : escape(skill.warning)}</p>${skill.baselineRevision && window.HexiGridEvaluationsUi?.open ? `<button type="button" class="text-button" data-skill-compare="${escape(skill.id)}">Compare draft</button>` : ''}</div>` : ''}
          ${skill.history ? `<details class="memory-recall-history" open><summary>Version history (${escape(skill.history.length)} loaded)</summary>${skill.history.map(revision => `<section><strong>Version ${escape(revision.revision)} · ${escape(formatTime(revision.at))}</strong><p>${escape(revision.why)} · ${escape(revision.by)}</p><p>Provenance: ${escape(revision.provenance || 'legacy-or-unspecified')} · Verification: ${escape(revision.verification || 'unverified')}</p>${revision.warning ? `<div class="warning-callout" role="note"><strong>Version trust warning</strong><p>${escape(revision.warning)}</p></div>` : ''}<b>${escape(revision.name)} · ${escape(revision.status)}</b>${describe(revision)}</section>`).join('')}</details>` : ''}
          ${!skill.history || skill.nextBefore ? `<button class="secondary-button" data-skill-history="${escape(skill.id)}" ${skill.nextBefore ? `data-before-revision="${skill.nextBefore}"` : ''}>${skill.history ? 'Load older versions' : 'Read version history'}</button>` : ''}${ask ? `<button class="secondary-button" data-skill-edit="${escape(skill.id)}">${skill.verification === 'unverified' && skill.status === 'active' ? 'Review update' : 'Edit skill'}</button>${canShare && skill.status === 'active' && skill.verification === 'owner-confirmed' ? `<button type="button" class="text-button" data-skill-share="${escape(skill.id)}">Share procedure</button>` : ''}${skill.status === 'quarantined' ? '' : `<button class="text-button" data-skill-standing="${escape(skill.id)}">${skill.status === 'active' ? 'Retire skill' : 'Restore skill'}</button>`}` : ''}<p role="status" data-skill-history-status="${escape(skill.id)}"></p></article>`).join('') || '<div class="empty-state"><strong>No matching agent skills</strong><p>Try another search, agent or standing, or choose another Store. Skills are versioned procedures, separate from memory facts.</p></div>';
        if (picker.value && standing !== 'retired' && starters.length) {
          const shared = `<details class="memory-recall-card" ${query || !matches.length ? 'open' : ''}><summary>Built into HexiGrid · ${starters.length}</summary>
            <p>All agents can use these skills from chat. Choose Start from template to customize one for this agent. Tools still need permission.</p>
            ${starters.map(skill => `<details><summary>${escape(skill.name)}</summary>${describe(skill)}</details>`).join('')}</details>`;
          if (matches.length) list.insertAdjacentHTML('afterbegin', shared);
          else list.innerHTML = shared;
          status.textContent = `${starters.length} built-in · ${matches.length} saved skills shown.${nextCursor ? ' Load more to search the remaining skills.' : ''}`;
        }
        find('#memoryRecallMore').classList.toggle('hidden', !nextCursor);
        return;
      }
      const matches = isFacts() ? notes
        : notes.filter((note) => (standing === 'inactive' ? note.inactiveIndex === true : standing === 'all' || standing === 'current' || note.status === standing) && (note.inactiveIndex === true || [note.content, note.category, note.valid_while, note.id].some((value) => String(value || '').toLowerCase().includes(query))));
      const facetHints = [
        ...(truncatedCategoryFacets ? ['Some categories are omitted; narrow the search to see more.'] : []),
        ...(truncatedScopeFacets ? ['Some scopes are omitted; narrow the search to see more.'] : [])
      ].join(' ');
      const factResultLabel = selectedKind() === 'mistakes' ? 'past mistakes' : 'dated facts';
      const timelineSummary = isFacts() && timelineSupported ? [timelineFrom?.value ? `from ${timelineFrom.value}` : '',
        timelineTo?.value ? `through ${timelineTo.value}` : '',
        timelineOrder?.value === 'timeline-oldest' ? 'oldest first' : timelineOrder?.value === 'timeline-newest' ? 'newest first' : 'default order']
        .filter(Boolean).join(' · ') : '';
      status.textContent = !picker.value ? 'Add an agent to begin.' : isFacts()
        ? `Showing ${Math.min(visible, matches.length)} of ${total} matching ${factResultLabel}${timelineSummary ? ` · ${timelineSummary}` : ''}. ${nextCursor ? 'Load more results to continue.' : 'All matching results loaded.'} Search stays on this device.${facetHints ? ` ${facetHints}` : ''}`
        : standing === 'inactive' ? `Showing ${Math.min(visible, matches.length)} of ${total} inactive note IDs. ${nextCursor ? '' : total > notes.length ? 'Only the first 100 are listed; narrow the search.' : 'All matching IDs loaded.'} Excluded from current recall; use the human agent profile to review retained text/history.` : `Showing ${Math.min(visible, matches.length)} of ${matches.length} matching notes. Search stays on this device.`;
      const emptyState = isFacts()
        ? selectedKind() === 'mistakes'
          ? ['No matching past mistakes', 'Try another search, category, scope or standing, or choose All facts in Record kind.']
          : ['No matching dated facts', 'Try another search, agent, category, scope or standing, or change Record kind.']
        : standing === 'inactive'
          ? ['No inactive note IDs match', 'Search retained text, category, condition or ID, or choose Active + conditional.']
          : notes.length
          ? ['No matching owner notes', 'Try another search, agent or standing, or choose another Store.']
          : window.HexiGridAndroidOwnerMemory
          ? ['No owner notes for this agent and standing', 'Add a note for this agent or choose a different agent or standing.']
          : ['No owner notes for this agent and standing', 'Choose another agent or standing, or switch Store to browse facts or learned skills.'];
      list.innerHTML = matches.slice(0, visible).map((note) => {
        const mistake = isFacts() ? memoryMistakeRecord(note) : null;
        const recurrenceIds = mistake?.recurrenceOf.filter(reference => reference && typeof reference.id === 'string').map(reference => reference.id) || [];
        const body = mistake ? `<div class="memory-mistake-fields">
          <p class="memory-fact-text"><strong>What went wrong</strong><br>${escape(mistake.whatWentWrong)}</p>
          <p class="memory-fact-text"><strong>Correction</strong><br>${escape(mistake.correction)}</p>
          <p class="memory-fact-text"><strong>Resulting fix</strong><br>${escape(mistake.resultingFix)}</p>
          <p class="memory-condition"><strong>Evidence source</strong> ${escape(mistake.evidence.kind)} · <code>${escape(mistake.evidence.id)}</code> · observed ${escape(formatTime(mistake.evidence.observedAt))}</p>
          <p class="memory-condition"><strong>Provenance</strong> ${escape(mistake.author.kind)} · ${escape(mistake.author.id)} · recorded ${escape(formatTime(mistake.createdAt))}</p>
          ${recurrenceIds.length ? `<p class="memory-condition"><strong>Recurring from</strong> ${recurrenceIds.map(id => `<code>${escape(id)}</code>`).join(', ')}</p>` : ''}
        </div>` : note.inactiveIndex ? '<p class="memory-condition memory-stale"><strong>Inactive note</strong> · Historical context, excluded from current recall. Use the human agent profile to review retained text and history; signed agents can use get-owner-note-history.</p>' : renderMemoryText(note.content);
        const headerStatus = mistake || note.inactiveIndex
          ? `${escape(note.status || 'historical')} · revision ${escape(note.inactiveIndex ? note.revision_count ?? 0 : note.revision ?? 0)}`
          : `${escape(note.status || 'active')} · ${note.verification === 'owner-confirmed' ? 'Owner-confirmed' : 'Unverified'}`;
        const recordId = mistake?.id || note.id;
        const mayEditFact = ask && isFacts();
        const mayManageFactLinks = mayEditFact && !note.fromDesktopBackup;
        const evidenceExcerpt = depth >= 2 ? note.evidence_excerpt || mistake?.evidence?.excerpt || '' : '';
        const canReconfirmOwnerNote = !isFacts() && !isSkills() && ask && note.verification === 'owner-confirmed' &&
          note.stale === true && ['active', 'conditional'].includes(note.status);
        const linked = isFacts() ? note.metadata?.linkedProfile : null;
        const attachment = typeof linked?.file === 'string' && !note.fromDesktopBackup
          ? `<a class="text-button" href="/api/workspace/file?download=1&amp;path=${encodeURIComponent(linked.file)}" download>Download ${escape(linked.file.split('/').at(-1))}</a>` : '';
        return `<article class="memory-recall-card" data-memory-record-id="${escape(recordId)}" tabindex="-1">
        <header><strong>${mistake ? 'Past mistake' : escape(linked?.title || note.category || 'Context')}</strong><span class="memory-standing" data-standing="${escape(note.status || 'unknown')}">${headerStatus}</span></header>
        ${body}
        ${attachment}
        ${note.fromDesktopBackup ? '<p class="memory-condition">Changes are saved on this device.</p>' : ''}
        ${isFacts() ? `<p class="memory-condition"><strong>Scope</strong> ${escape(factScopeLabel(note))}${mistake ? '' : ` · <strong>Origin</strong> ${escape(factOriginLabel(note))}`}</p>` : ''}
        ${note.valid_while ? `<p class="memory-condition"><strong>Valid while</strong> ${escape(note.valid_while)}</p>` : ''}
        ${note.conflictCount ? `<p class="memory-condition memory-stale"><strong>Conflicts recorded:</strong> ${escape(note.conflictCount)}. Choose Facts + history + evidence to review the links below before relying on this fact.</p>` : ''}
        ${isFacts() && depth >= 1 && note.conflicts?.length ? `<details class="memory-recall-evidence"><summary>Conflict history (${escape(note.conflictCount || 0)} active · ${escape(note.conflicts.length)} recorded)</summary>${note.conflicts.slice(0, 20).map(link => `<div class="memory-condition"><p><strong>${escape(link.relation)}</strong> · ${link.active === false ? `retracted ${escape(formatTime(link.retractedAt))}` : 'active'} · linked fact <code>${escape(link.otherId)}</code></p><p>Reason: ${escape(link.why || 'No reason retained.')}</p>${depth >= 2 ? `<blockquote>${escape(link.evidence?.text || 'No conflict evidence excerpt retained.')}</blockquote>` : '<p>Choose Facts + history + evidence for the source excerpt.'}</p>${link.active === false ? `<p>Retraction reason: ${escape(link.retractionWhy || 'No reason retained.')}</p>${depth >= 2 && link.retractionEvidence?.text ? `<blockquote>${escape(link.retractionEvidence.text)}</blockquote>` : ''}` : ''}${mayManageFactLinks && link.active !== false && link.relation === 'contradicts' ? `<button class="text-button" type="button" data-fact-retract-conflict="${escape(note.id)}" data-conflict-id="${escape(link.id)}" ${factActionBusy ? 'disabled' : ''}>Retract this link</button>` : ''}</div>`).join('')}${note.conflicts.length > 20 ? `<p>${escape(note.conflicts.length - 20)} more links. Read this exact fact at depth 2 through the memory API for the complete link history.</p>` : ''}</details>` : ''}
        ${note.verify_by ? `<p class="memory-condition ${note.stale ? 'memory-stale' : ''}"><strong>Recheck by</strong> ${escape(note.verify_by)}${note.stale ? ' · Re-verify before acting' : ''}</p>` : ''}
        ${note.stale && !note.verify_by ? '<p class="memory-condition memory-stale"><strong>Recheck needed</strong> · Category lifetime passed. Verify this memory before relying on it.</p>' : ''}
        <footer><span>${escape(formatTime(note.updatedAt || note.createdAt || mistake?.createdAt))}</span><code>${escape(recordId)}</code></footer>
        ${depth >= 1 && !note.inactiveIndex ? `<details class="memory-recall-history"><summary>Revision history (${escape(note.revision_count ?? note.revisions?.length ?? 0)})${note.revisions_truncated ? ' · recent revisions only' : ''}</summary>${(note.revisions || []).map((revision) => `<section><strong>${escape(formatTime(revision.at || revision.createdAt))}</strong><p>${escape(revision.why || 'Reason not recorded')} · ${escape(revision.by || 'Author not recorded')}</p>${Object.entries(revision.changes || {}).filter(([key]) => key !== 'source').map(([key, value]) => `<p><b>${escape(changeLabel(key))}:</b> ${escape(changeText(value))}</p>`).join('')}</section>`).join('') || '<p>No revisions recorded.</p>'}</details>` : ''}
        ${depth >= 2 && (isFacts() || note.evidence_excerpt) ? `<details class="memory-recall-evidence"><summary>Source evidence</summary>${evidenceExcerpt ? `<blockquote>${escape(evidenceExcerpt)}</blockquote>` : '<p>No evidence excerpt recorded.</p>'}</details>` : ''}
        ${canReconfirmOwnerNote ? `<div class="memory-recall-actions"><button class="secondary-button" type="button" data-owner-memory-reconfirm="${escape(note.id)}" ${ownerMemoryReconfirmBusy ? 'disabled' : ''}>Recheck &amp; confirm</button></div>` : ''}
        ${ask && !isFacts() && !isSkills() && ['active', 'conditional'].includes(note.status) ? `<div class="memory-recall-actions"><button class="text-button" type="button" data-owner-memory-retire="${escape(note.id)}" ${ownerMemoryRetireBusy ? 'disabled' : ''}>Retire note</button></div>` : ''}
        ${mayEditFact ? `<div class="memory-recall-actions">${mistake ? '' : `<button class="secondary-button" type="button" data-fact-edit="${escape(note.id)}" ${factActionBusy ? 'disabled' : ''}>Edit fact</button>`}${mayManageFactLinks && !mistake && (note.status === 'disputed' || note.conflictCount) ? `<button class="secondary-button" type="button" data-fact-review="${escape(note.id)}" ${factActionBusy ? 'disabled' : ''}>Review standing</button>` : ''}${mayManageFactLinks && !mistake && note.conflictCount && ['active', 'conditional'].includes(note.status) ? `<button class="secondary-button" type="button" data-fact-supersede="${escape(note.id)}" ${factActionBusy ? 'disabled' : ''}>Replace older fact</button>` : ''}${note.status === 'rejected' ? '' : `<button class="text-button" type="button" data-fact-reject="${escape(note.id)}" ${factActionBusy ? 'disabled' : ''}>${mistake ? 'Reject record' : 'Reject from recall'}</button>`}</div><p role="status" data-fact-action-status="${escape(note.id)}"></p>` : ''}
      </article>`;
      }).join('') || `<div class="empty-state"><strong>${emptyState[0]}</strong><p>${emptyState[1]}</p></div>`;
      find('#memoryRecallMore').classList.toggle('hidden', matches.length <= visible && !nextCursor);
    }
    async function refresh({ more = false, selectedAgentId, preserveStatus = false } = {}) {
      const previousStatus = preserveStatus ? status.textContent : '';
      clearTimeout(searchTimer);
      const prior = selectedAgentId || picker.value;
      picker.innerHTML = agents().map((agent) => `<option value="${escape(agent.id)}">${escape(label(agent))}</option>`).join('');
      if (agents().some((agent) => agent.id === prior)) picker.value = prior;
      clearTurnContextPreview();
      syncCreateNoteButton();
      const agentId = picker.value;
      const hosted = hasComputerHost();
      if (rollbackPanel) rollbackPanel.hidden = !hosted;
      if (healthCheck) healthCheck.disabled = !hosted || !agentId || healthPending;
      if (!hosted && healthStatus) {
        healthStatus.textContent = 'Use the desktop app to check memory history and save restore points. You can browse and edit saved memories here.';
        const summary = healthCheck?.closest?.('details')?.querySelector('summary');
        if (summary) summary.textContent = 'Memory check · desktop app';
      }
      if (agentId !== activeAgentId) {
        healthVersion++;
        if (hosted) renderHealth(healthReports().find(report => report.agentId === agentId));
        activeAgentId = agentId;
        disputedCount = 0;
        truncatedCategoryFacets = false;
        truncatedScopeFacets = false;
        setKindOptions('all');
        setFilterOptions(categoryFilter.select, 'All categories', [], '');
        setFilterOptions(scopeFilter.select, 'All scopes', [], '');
      }
      const ownGeneration = ++generation;
      if (!more) void refreshRollback(agentId);
      failed = false;
      find('#memoryRecallProfile').disabled = !agentId;
      find('#memoryRecallMore').classList.add('hidden');
      if (!agentId) { notes = []; visible = 30; nextCursor = null; lastSuccessfulMemoryUrl = ''; loading = false; render(); renderSkillQuarantines(); return; }
      loading = true; status.textContent = 'Reading private local memory…';
      syncFactControls();
      find('#memoryRecallRefresh').disabled = true;
      let keepingLastMemoryView = false;
      try {
        const quarantineRead = hosted && isSkills() && ask ? loadSkillQuarantines(agentId, ownGeneration) : null;
        const params = new URLSearchParams({ depth: find('#memoryRecallDepth').value });
        if (isFacts()) {
          params.set('query', find('#memoryRecallQuery').value);
          params.set('kind', selectedKind());
          params.set('standing', find('#memoryRecallStanding').value);
          params.set('limit', '30');
          if (timelineFrom?.value) params.set('recordedFrom', timelineFrom.value);
          if (timelineTo?.value) params.set('recordedTo', timelineTo.value);
          if (timelineOrder?.value) params.set('order', timelineOrder.value);
          if (categoryFilter.select?.value) params.set('category', categoryFilter.select.value);
          if (activeMapType) params.set('mapType', activeMapType);
          if (scopeFilter.select?.value) params.set('scope', scopeFilter.select.value);
          if (more && nextCursor) params.set('after', nextCursor);
        }
        if (!isFacts() && !isSkills() && find('#memoryRecallStanding').value === 'inactive') { params.set('standing', 'inactive'); params.set('query', find('#memoryRecallQuery').value); }
        if (isSkills()) { params.delete('depth'); params.set('limit', '20'); params.set('includeRetired', find('#memoryRecallStanding').value === 'active' ? '0' : '1'); if (more && nextCursor) params.set('after', nextCursor); }
        const memoryUrl = `/api/agents/${encodeURIComponent(agentId)}/${isFacts() ? 'memory-facts' : isSkills() ? 'skills' : 'memories'}?${params}`;
        const keepLastView = !more && memoryUrl === lastSuccessfulMemoryUrl;
        keepingLastMemoryView = keepLastView;
        if (!more && !keepLastView) { notes = []; visible = 30; nextCursor = null; list.innerHTML = ''; }
        const response = await request(memoryUrl);
        if (ownGeneration !== generation) return;
        if (quarantineRead) await quarantineRead;
        if (ownGeneration !== generation) return;
        const collection = isFacts() ? 'facts' : isSkills() ? 'skills' : 'memories';
        if (!Array.isArray(response?.[collection])) throw new Error('The saved records response was incomplete');
        const page = isFacts() ? (response.facts || []).map((fact) => ({ ...fact, content: fact.text, category: factCategory(fact) })) : isSkills() ? response.skills || [] : response.memories || [];
        if (!more) { lastSuccessfulMemoryUrl = memoryUrl; visible = 30; }
        notes = more ? [...new Map([...notes, ...page].map((note) => [note.id, note])).values()] : page;
        if (isFacts()) {
          timelineSupported = response.timelineSupported === true;
          syncFactControls();
          refreshFactFilterOptions(response.facets || {});
          disputedCount = Number.isSafeInteger(response.disputedCount) && response.disputedCount >= 0 ? response.disputedCount : 0;
        }
        nextCursor = response.nextCursor || null; total = response.total ?? notes.length;
        if (more) visible = notes.length;
        loading = false;
        render();
        if (isFacts() && response.archiveWarning) status.textContent += ' ' + response.archiveWarning;
        else if (keepLastView && previousStatus) status.textContent = previousStatus;
        return true;
      } catch (error) {
        if (ownGeneration !== generation) return;
        if (error.status === 401 || error.status === 403) {
          skillDrafts.clear();
          generation++;
          notes = [];
          visible = 30;
          total = 0;
          nextCursor = null;
          lastSuccessfulMemoryUrl = '';
          disputedCount = 0;
          if (categoryFilter.select) categoryFilter.select.value = '';
          if (scopeFilter.select) scopeFilter.select.value = '';
          refreshFactFilterOptions({});
          list.replaceChildren();
          if (isSkills()) {
            skillQuarantines = [];
            skillQuarantineLoading = false;
            skillQuarantineError = error.message;
            renderSkillQuarantines();
          }
          find('#memoryRecallRefresh').disabled = false;
          keepingLastMemoryView = false;
        }
        loading = false;
        failed = true;
        syncFactControls();
        status.textContent = `Memory could not be read: ${error.message}. ${keepingLastMemoryView ? 'Showing the last saved results. ' : ''}Refresh to retry.`;
        return false;
      } finally { if (ownGeneration === generation) find('#memoryRecallRefresh').disabled = false; }
    }
    async function focusRecord({ agentId, store, id } = {}) {
      const recordId = String(id || '').trim();
      if (!recordId || !['facts', 'notes', 'skills'].includes(store)) return false;
      if (!agents().some(item => item.id === agentId)) {
        status.textContent = 'This memory record is not linked to an available agent profile.';
        return false;
      }
      picker.value = agentId;
      find('#memoryRecallStore').value = store;
      configureStoreControls();
      find('#memoryRecallStanding').value = 'all';
      find('#memoryRecallQuery').value = recordId;
      if (isFacts()) {
        setKindOptions('all');
        if (categoryFilter.select) categoryFilter.select.value = '';
        if (scopeFilter.select) scopeFilter.select.value = '';
        if (timelineFrom) timelineFrom.value = '';
        if (timelineTo) timelineTo.value = '';
        if (timelineOrder) timelineOrder.value = 'id';
      }
      if (isSkills()) {
        const ownGeneration = ++generation;
        loading = true;
        failed = false;
        list.replaceChildren();
        status.textContent = 'Opening the exact saved skill…';
        try {
          // Depth 1 allows a retained retired skill to open from its Neural
          // Map history node; depth 0 intentionally hides retired records.
          const response = await request(`/api/agents/${encodeURIComponent(agentId)}/skills/${encodeURIComponent(recordId)}?depth=1&limit=1`);
          if (ownGeneration !== generation || picker.value !== agentId || !isSkills()) return false;
          if (response?.skill?.id !== recordId) throw new Error('The saved skill did not match the selected map node.');
          notes = [response.skill];
          nextCursor = null;
          total = 1;
          visible = 30;
          loading = false;
          render();
        } catch (error) {
          if (ownGeneration !== generation) return false;
          loading = false;
          list.innerHTML = '<div class="empty-state"><strong>Could not open this skill</strong><p>Refresh the map and try again.</p></div>';
          status.textContent = `The exact saved skill could not be opened: ${error.message || 'request failed'}.`;
          return false;
        }
      } else {
        await refresh();
      }
      const card = [...list.querySelectorAll('[data-memory-record-id]')].find(item => item.dataset.memoryRecordId === recordId);
      if (!card) {
        status.textContent = 'This exact record is no longer in this agent’s Memory view. Refresh the map and try again.';
        return false;
      }
      card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      card.focus({ preventScroll: true });
      return true;
    }
    picker.addEventListener('change', () => { clearTurnContextPreview(); latencyVersion += 1; if (latencyStatus) latencyStatus.textContent = 'Choose Load 30-day summary to view this agent’s timings.'; void refresh(); });
    find('#memoryTimelineApply')?.addEventListener('click', () => { void refresh(); });
    find('#memoryTimelineClear')?.addEventListener('click', () => {
      if (timelineFrom) timelineFrom.value = '';
      if (timelineTo) timelineTo.value = '';
      if (timelineOrder) timelineOrder.value = 'timeline-newest';
      void refresh();
    });
    latencyRefresh?.addEventListener('click', () => { void refreshRetrievalLatency(); });
    turnContextRun?.addEventListener('click', () => { void previewTurnContext(); });
    turnContextPrompt?.addEventListener('input', () => { clearTurnContextPreview('Sample changed. Preview again to retrieve current local context.'); });
    createNoteButton?.addEventListener('click', async () => {
      if (!window.HexiGridAndroidOwnerMemory || !ask || !picker.value || isFacts() || isSkills()) return;
      const agentId = picker.value;
      const target = agents().find(agent => agent.id === agentId);
      if (!target) return;
      createNoteButton.disabled = true;
      try {
        const values = await ask({ title: 'Add a note',
          message: `For ${label(target)}. This note stays in this device’s encrypted vault and can guide direct model context while the vault is unlocked.`,
          accept: 'Save note', fields: [
            { label: 'Note', multiline: true, required: true },
            { label: 'Valid while (optional)', multiline: true }
          ] });
        if (!values || picker.value !== agentId) return;
        const [content, validWhile] = values.map(value => String(value || '').trim());
        if (!content) { status.textContent = 'Enter a note before saving. Nothing changed.'; return; }
        const result = await request(`/api/agents/${encodeURIComponent(agentId)}/memories`, { method: 'POST', body: JSON.stringify({
          category: 'General', content, valid_while: validWhile
        }) });
        if (picker.value !== agentId) return;
        if (!result?.memory || result.memory.agentId !== agentId || !result.memory.id) {
          status.textContent = 'The save did not confirm this agent’s note. Refresh to check its status before retrying.';
          return;
        }
        await refresh();
        if (picker.value === agentId) status.textContent = 'Note saved in this device’s encrypted vault.';
      } catch (error) {
        if (picker.value === agentId) status.textContent = `Note was not saved: ${error.message || 'request failed'}.`;
      } finally { createNoteButton.disabled = false; }
    });
    find('#memoryRecallDepth').addEventListener('change', () => { void refresh(); });
    find('#memoryRecallQuery').addEventListener('input', () => { if (isFacts() || (!isSkills() && find('#memoryRecallStanding').value === 'inactive')) { clearTimeout(searchTimer); ++generation; list.innerHTML = ''; status.textContent = 'Searching local memory…'; searchTimer = setTimeout(() => { void refresh(); }, 300); } else { visible = 30; render(); } });
    find('#memoryRecallStanding').addEventListener('change', () => { void refresh(); });
    kindFilter.select?.addEventListener('change', () => {
      if (selectedKind() === 'mistakes') find('#memoryRecallStanding').value = 'all';
      void refresh();
    });
    categoryFilter.select?.addEventListener('change', () => { void refresh(); });
    scopeFilter.select?.addEventListener('change', () => { void refresh(); });
    reviewDisputedButton.addEventListener('click', () => {
      if (!isFacts() || reviewDisputedButton.disabled || disputedCount < 1) return;
      find('#memoryRecallQuery').value = '';
      find('#memoryRecallStanding').value = 'disputed';
      if (categoryFilter.select) categoryFilter.select.value = '';
      if (scopeFilter.select) scopeFilter.select.value = '';
      void refresh();
    });
    function configureStoreControls() {
      clearTimeout(searchTimer);
      if (!isFacts()) setKindOptions('all');
      find('#memoryRecallDepth').disabled = isSkills();
      find('#memoryRecallDepth').closest?.('label')?.classList.toggle('hidden', isSkills());
      find('#memoryRecallCreateSkill')?.classList.toggle('hidden', !isSkills() || !ask);
      skillTemplatesButton?.classList.toggle('hidden', !isSkills() || !ask);
      importSkillsButton?.classList.toggle('hidden', !isSkills() || !ask);
      renderSkillQuarantines();
      find('#memoryRecallStanding').innerHTML = isSkills() ? '<option value="active">Active skills</option><option value="all">Active + retired skills</option><option value="retired">Retired skills</option>' : isFacts() ? '<option value="current">Active + conditional</option><option value="all">All standings</option>' + ['active','conditional','superseded','disputed','rejected','historical'].map((value) => `<option value="${value}">${value}</option>`).join('') : '<option value="all">Active + conditional</option><option value="active">Active</option><option value="conditional">Conditional</option><option value="inactive">Inactive note IDs</option>';
    }
    configureStoreControls();
    find('#memoryRecallStore')?.addEventListener('change', () => {
      configureStoreControls();
      find('#memoryRecallQuery').value = ''; void refresh();
    });
    find('#memoryRecallRefresh').addEventListener('click', () => { void refresh(); });
    find('#memoryRecallMore').addEventListener('click', () => { if (isFacts() || isSkills()) { if (!loading) void refresh({ more: true }); } else { visible += 30; render(); } });
    function sameOwnerMemoryView(agentId, store, ownGeneration) {
      return ownGeneration === generation && picker.value === agentId && find('#memoryRecallStore')?.value === store && !isFacts() && !isSkills();
    }
    function validFutureReviewDate(value) {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
      const parsed = new Date(`${value}T00:00:00.000Z`);
      return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value &&
        value > new Date().toISOString().slice(0, 10);
    }
    async function retireOwnerMemory(button, selectedNote) {
      if (ownerMemoryRetireBusy || button.disabled || !ask || isFacts() || isSkills()) return;
      const agentId = picker.value, store = find('#memoryRecallStore')?.value, ownGeneration = generation;
      const target = agents().find(agent => agent.id === agentId);
      if (!target || !['active', 'conditional'].includes(selectedNote.status)) return;
      ownerMemoryRetireBusy = true; button.disabled = true;
      let feedback = '';
      try {
        status.textContent = 'Reading the current note before retirement…';
        const detail = await request(`/api/agents/${encodeURIComponent(agentId)}/memories?depth=2`);
        if (!sameOwnerMemoryView(agentId, store, ownGeneration)) return;
        const current = (detail.memories || []).find(note => note.id === selectedNote.id);
        if (!current || current.agentId !== agentId || current.status !== selectedNote.status ||
          current.content !== selectedNote.content || current.updatedAt !== selectedNote.updatedAt ||
          !Number.isInteger(current.revision_count)) {
          feedback = 'This note changed or is no longer current. Refresh and review it again.'; return;
        }
        const accepted = await ask({ title: 'Retire this owner note?',
          message: `For ${label(target)}. The note stops being used in current recall. Its history stays local; restore it from the agent profile by editing its standing.`,
          accept: 'Retire note', fields: [{ label: 'Exact note', value: current.content, multiline: true, readonly: true },
            { label: 'Validity condition', value: current.valid_while || '', multiline: true, readonly: true }] });
        if (!accepted) { feedback = 'Retirement canceled. The note is unchanged.'; return; }
        if (!sameOwnerMemoryView(agentId, store, ownGeneration)) return;
        const result = await request(`/api/memories/${encodeURIComponent(current.id)}`, {
          method: 'DELETE', body: JSON.stringify({ expectedRevision: current.revision_count }) });
        if (!sameOwnerMemoryView(agentId, store, ownGeneration)) return;
        const matched = result?.memory?.id === current.id && result.memory.agentId === agentId && result.memory.status === 'historical';
        await refresh();
        if (picker.value !== agentId || find('#memoryRecallStore')?.value !== store) return;
        feedback = matched ? failed ? 'The note was retired, but the list could not refresh. Refresh before taking another action.'
          : 'Note retired from current recall. Its history remains in the agent profile.'
          : 'The result did not match this note. Refresh to verify its current standing.';
      } catch (error) {
        if (sameOwnerMemoryView(agentId, store, ownGeneration)) feedback = `Retirement did not return a confirmed result: ${error.message}. Refresh to verify the note before retrying.`;
      } finally {
        ownerMemoryRetireBusy = false; button.disabled = false;
        render(); if (feedback) status.textContent = feedback;
      }
    }
    async function reconfirmOwnerMemory(button, selectedNote) {
      if (ownerMemoryReconfirmBusy || button.disabled || !ask || isFacts() || isSkills()) return;
      const agentId = picker.value, store = find('#memoryRecallStore')?.value, ownGeneration = generation;
      const selectedStanding = find('#memoryRecallStanding').value;
      const target = agents().find(agent => agent.id === agentId);
      if (!agentId || !target || selectedNote.verification !== 'owner-confirmed' || selectedNote.stale !== true ||
          !['active', 'conditional'].includes(selectedNote.status)) return;
      ownerMemoryReconfirmBusy = true;
      button.disabled = true;
      let feedback = '';
      try {
        status.textContent = 'Reading the current owner note before recheck…';
        const detailResponse = await request(`/api/agents/${encodeURIComponent(agentId)}/memories?depth=2`);
        if (!sameOwnerMemoryView(agentId, store, ownGeneration)) return;
        const current = (detailResponse.memories || []).find(note => note.id === selectedNote.id);
        if (!current || current.id !== selectedNote.id || current.agentId !== agentId || current.status !== selectedNote.status ||
            !['active', 'conditional'].includes(current.status) ||
            (selectedStanding !== 'all' && selectedStanding !== 'current' && selectedStanding !== current.status) ||
            current.verification !== 'owner-confirmed' || current.stale !== true || !Number.isInteger(current.revision_count)) {
          feedback = 'This owner note is no longer the same current, confirmed, stale note. Refresh the list and review it again.';
          return;
        }
        const values = await ask({
          title: 'Recheck this owner note?',
          message: `For ${label(target)}. Review the exact note and its source again. Reconfirmation appends a new review date and owner confirmation while preserving the note and its standing.`,
          accept: 'Recheck & confirm',
          fields: [
            { label: 'Exact note', value: current.content, multiline: true, readonly: true },
            { label: 'Source', value: current.source || 'unknown', readonly: true },
            { label: 'Validity condition', value: current.valid_while || '', multiline: true, readonly: true },
            { label: 'Source evidence excerpt', value: current.evidence_excerpt || '', multiline: true, readonly: true },
            { label: 'Previous recheck date', value: current.verify_by || 'No date recorded', readonly: true },
            { label: 'New recheck date (YYYY-MM-DD)', type: 'date', required: true },
            { label: 'Why was this note rechecked?', required: true }
          ]
        });
        if (!values) { feedback = 'Recheck canceled. This note remains marked stale.'; return; }
        if (!sameOwnerMemoryView(agentId, store, ownGeneration)) return;
        const nextVerifyBy = String(values[5] || '').trim();
        const why = String(values[6] || '').trim();
        if (!validFutureReviewDate(nextVerifyBy)) {
          feedback = 'Choose a valid future calendar date. The note was not changed and remains marked stale.';
          return;
        }
        if (!why) {
          feedback = 'Enter why you rechecked this note. It was not changed and remains marked stale.';
          return;
        }
        const result = await request(`/api/memories/${encodeURIComponent(current.id)}/confirm`, {
          method: 'POST', body: JSON.stringify({ expectedRevision: current.revision_count, why, approved: true, nextVerifyBy })
        });
        if (!sameOwnerMemoryView(agentId, store, ownGeneration)) return;
        const saved = result?.memory;
        const responseMatches = saved?.id === current.id && saved.agentId === agentId && saved.verification === 'owner-confirmed' && saved.verify_by === nextVerifyBy;
        await refresh();
        if (picker.value !== agentId || find('#memoryRecallStore')?.value !== store || isFacts() || isSkills()) return;
        if (failed) {
          feedback = responseMatches
            ? 'The note was reconfirmed, but the updated list could not be loaded. Refresh before relying on it.'
            : 'The server returned an unmatched result and the list could not be loaded. Refresh before relying on this note.';
        } else if (responseMatches) feedback = `Owner note rechecked and confirmed. Next review date: ${nextVerifyBy}.`;
        else feedback = 'The response did not match this owner note. Review the refreshed state before relying on it.';
      } catch (error) {
        if (sameOwnerMemoryView(agentId, store, ownGeneration)) {
          feedback = `Reconfirmation did not return a result: ${error.message || 'unexpected error'}. Reload to verify its current state; keep treating the note as stale until then.`;
        }
      } finally {
        ownerMemoryReconfirmBusy = false;
        render();
        if (feedback) status.textContent = feedback;
      }
    }
    async function runRecordEdit(action) {
      if (recordEditPending) return;
      recordEditPending = true;
      try { await action(); }
      finally {
        recordEditPending = false;
        onEditSettled?.();
      }
    }
    async function runFactAction(button, action) {
      if (button.disabled) return;
      return runRecordEdit(async () => {
        factActionBusy = true;
        button.disabled = true;
        syncFactControls();
        try { await action(); }
        catch (error) { status.textContent = `Memory action could not be completed: ${error.message || 'unexpected error'}. No further action was taken.`; }
        finally {
          factActionBusy = false;
          button.disabled = false;
          const message = status.textContent;
          render();
          status.textContent = message;
          syncFactControls();
        }
      });
    }
    createFactButton.addEventListener('click', () => { void runFactAction(createFactButton, () => editFact()); });
    list.addEventListener('click', async event => {
      const retireButton = event.target.closest('[data-owner-memory-retire]');
      if (retireButton && !isFacts() && !isSkills()) {
        const selectedNote = notes.find(item => item.id === retireButton.dataset.ownerMemoryRetire);
        if (selectedNote) await retireOwnerMemory(retireButton, selectedNote);
        return;
      }
      const reconfirmButton = event.target.closest('[data-owner-memory-reconfirm]');
      if (reconfirmButton && !isFacts() && !isSkills()) {
        const selectedNote = notes.find(item => item.id === reconfirmButton.dataset.ownerMemoryReconfirm);
        if (selectedNote) await reconfirmOwnerMemory(reconfirmButton, selectedNote);
        return;
      }
      const retractConflict = event.target.closest('[data-fact-retract-conflict]');
      if (retractConflict && isFacts() && !retractConflict.disabled) {
        const selectedFact = notes.find(item => item.id === retractConflict.dataset.factRetractConflict);
        if (selectedFact) await runFactAction(retractConflict, () => retractConflictLink(selectedFact, retractConflict.dataset.conflictId));
        return;
      }
      const factAction = event.target.closest('[data-fact-edit], [data-fact-reject], [data-fact-review], [data-fact-supersede]');
      if (factAction && isFacts() && !factAction.disabled) {
        const selectedFact = notes.find(item => item.id === (factAction.dataset.factEdit || factAction.dataset.factReject || factAction.dataset.factReview || factAction.dataset.factSupersede));
        if (selectedFact) await runFactAction(factAction, () => factAction.dataset.factSupersede ? supersedeOlderFact(selectedFact) : factAction.dataset.factReview ? reviewFactStanding(selectedFact) : editFact(selectedFact, Boolean(factAction.dataset.factReject)));
        return;
      }
      const compare = event.target.closest('[data-skill-compare]');
      if (compare && isSkills()) {
        const skill = notes.find(item => item.id === compare.dataset.skillCompare);
        if (skill?.baselineRevision && skill.status === 'active' && skill.verification === 'unverified')
          await window.HexiGridEvaluationsUi?.open?.({ agentId: picker.value, draft: skill });
        return;
      }
      const share = event.target.closest('[data-skill-share]');
      if (share && isSkills()) {
        const skill = notes.find(item => item.id === share.dataset.skillShare);
        if (skill?.status === 'active' && skill.verification === 'owner-confirmed')
          await runRecordEdit(() => shareSkill(skill));
        return;
      }
      const edit = event.target.closest('[data-skill-edit], [data-skill-standing]');
      if (edit && isSkills()) { const skill = notes.find(item => item.id === (edit.dataset.skillEdit || edit.dataset.skillStanding)); if (skill) await runRecordEdit(() => editSkill(skill, Boolean(edit.dataset.skillStanding))); return; }
      const button = event.target.closest('[data-skill-history]');
      if (!button || !isSkills() || button.disabled) return;
      const id = button.dataset.skillHistory, ownerGeneration = generation;
      const skill = notes.find(item => item.id === id);
      if (!skill) return;
      button.disabled = true;
      const feedback = list.querySelector(`[data-skill-history-status="${id}"]`);
      if (feedback) feedback.textContent = 'Reading version history…';
      try {
        const params = new URLSearchParams({ depth: '1', limit: '5' });
        if (button.dataset.beforeRevision) params.set('beforeRevision', button.dataset.beforeRevision);
        const response = await request(`/api/agents/${encodeURIComponent(picker.value)}/skills/${encodeURIComponent(id)}?${params}`);
        if (ownerGeneration !== generation || !isSkills()) return;
        if (response.skill?.id === id && response.skill.revision >= skill.revision) {
          delete skill.baselineRevision;
          Object.assign(skill, response.skill);
        }
        skill.history = [...new Map([...(skill.history || []), ...(response.revisions || [])].map(item => [item.revision, item])).values()];
        skill.nextBefore = response.nextBeforeRevision || null;
        render();
      } catch (error) {
        if (ownerGeneration !== generation || !isSkills()) return;
        button.disabled = false;
        if (feedback) feedback.textContent = `History could not be read: ${error.message}. Try again.`;
      }
    });
    find('#memoryRecallProfile').addEventListener('click', () => { if (picker.value) openProfile(picker.value); });
    async function readFact(agentId, memoryId) {
      const response = await request(`/api/agents/${encodeURIComponent(agentId)}/memory-facts/${encodeURIComponent(memoryId)}?depth=2`);
      if (response.memory?.id !== memoryId) throw new Error('The current fact detail did not match the selected record. Refresh memory and try again.');
      return response.memory;
    }
    function rememberFact(fact) {
      const item = { ...fact, content: fact.text, category: factCategory(fact) };
      const index = notes.findIndex((note) => note.id === item.id);
      if (index >= 0) notes[index] = item;
      else notes.unshift(item);
      return item;
    }
    const factPath = (agentId) => `/api/agents/${encodeURIComponent(agentId)}/memory-commit`;
    async function retractConflictLink(fact, conflictId) {
      if (!ask || !picker.value || !isFacts()) return;
      const agentId = picker.value, ownGeneration = generation;
      let current, link, from, to;
      try {
        current = await readFact(agentId, fact.id);
        link = current.conflicts?.find(item => item.id === conflictId && item.active !== false && item.relation === 'contradicts');
        if (!link) throw new Error('This contradiction is already retracted or unavailable. Refresh the fact history.');
        [from, to] = await Promise.all([readFact(agentId, link.fromId), readFact(agentId, link.toId)]);
      } catch (error) {
        if (ownGeneration === generation) status.textContent = `The relationship could not be reloaded: ${error.message}. Nothing was changed.`;
        return;
      }
      if (ownGeneration !== generation || picker.value !== agentId) return;
      const values = await ask({ title: 'Retract this contradiction link?', accept: 'Retract link',
        message: 'This removes the link from active conflict warnings while preserving the original link and your decision in history. It does not delete either fact or declare either one true.',
        fields: [
          { label: 'First exact fact', value: `${from.id} · revision ${from.revision}\n${from.text}`, readonly: true, multiline: true },
          { label: 'Second exact fact', value: `${to.id} · revision ${to.revision}\n${to.text}`, readonly: true, multiline: true },
          { label: 'Original reason and evidence', value: `${link.why || 'No reason retained.'}\n${link.evidence?.text || 'No evidence excerpt retained.'}`, readonly: true, multiline: true },
          { label: 'Why is this link no longer valid?', required: true, multiline: true },
          { label: 'Evidence for retracting the link', required: true, multiline: true }
        ] });
      if (!values || ownGeneration !== generation || picker.value !== agentId) return;
      const why = String(values[3] || '').trim(), evidence = String(values[4] || '').trim();
      if (!why || !evidence) { status.textContent = 'Add a reason and evidence. Nothing was changed.'; return; }
      try {
        const result = await request(factPath(agentId), { method: 'POST', body: JSON.stringify({ operation: 'retract-conflict',
          conflictId, expectedFromRevision: from.revision, expectedToRevision: to.revision,
          why, source: { kind: 'owner-feedback', text: evidence }, approved: true }) });
        if (ownGeneration !== generation || picker.value !== agentId) return;
        if (result?.committed !== true || result.conflictId !== conflictId) throw new Error('The retraction receipt did not match the selected link.');
        await refresh();
        if (ownGeneration === generation && picker.value === agentId) status.textContent = 'Contradiction link retracted. Both facts and the complete decision history remain saved.';
      } catch (error) {
        if (ownGeneration === generation) status.textContent = `The link was not retracted: ${error.message}. Refresh both facts before reviewing it again.`;
      }
    }
    async function supersedeOlderFact(fact) {
      if (!ask || !picker.value || !isFacts()) return;
      const agentId = picker.value, ownGeneration = generation, draftKey = `${agentId}:${fact.id}:supersede`;
      const sameView = () => ownGeneration === generation && picker.value === agentId && isFacts();
      const isCurrent = item => ['active', 'conditional'].includes(item.status);
      const sameScope = (a, b) => a.contextScope && b.contextScope && a.contextScope.projectId === b.contextScope.projectId &&
        Object.hasOwn(a.contextScope, 'topicId') === Object.hasOwn(b.contextScope, 'topicId') && a.contextScope.topicId === b.contextScope.topicId;
      let current, candidates;
      try {
        current = await readFact(agentId, fact.id);
        if (!isCurrent(current)) throw new Error('Review this fact to a current standing before replacing another fact');
        const ids = [...new Set((current.conflicts || []).filter(link => link.relation === 'contradicts').map(link => link.otherId))];
        const details = await Promise.allSettled(ids.slice(0, 8).map(id => readFact(agentId, id)));
        candidates = details.filter(item => item.status === 'fulfilled').map(item => item.value)
          .filter(item => item.id !== current.id && isCurrent(item) && sameScope(item, current));
        if (!candidates.length) throw new Error('No current linked fact in the same exact scope is available. Review its standing or inspect the conflict first');
        if (!sameView()) return;
        const draft = factDrafts.get(draftKey)?.values || [];
        const excerpt = (value, limit) => { const points = Array.from(String(value || '')); return points.length > limit ? points.slice(0, limit).join('') + '\n[Excerpt truncated; inspect this exact fact at depth 2 for complete detail.]' : points.join(''); };
        const describe = item => [item.id, excerpt(item.text, 2000),
          `Standing: ${item.status} · ${item.verification || 'unverified'}`, item.warning || '',
          `Valid while: ${item.valid_while || 'No condition recorded.'}`,
          item.valid_from ? `Valid from: ${item.valid_from}` : '', item.valid_until ? `Valid until: ${item.valid_until}` : '',
          `Evidence: ${excerpt(item.evidence_excerpt || 'No excerpt retained.', 1000)}`].filter(Boolean).join('\n');
        const values = await ask({ title: 'Replace an older fact', accept: 'Record replacement',
          message: `The selected fact becomes the successor. Choose its older linked fact and the exact time the new fact became true. This closes the older validity window and preserves both texts and history; it does not certify the successor. Up to eight linked facts are checked (${ids.length} ${ids.length === 1 ? 'link' : 'links'} total). Unavailable, inactive or differently scoped records are excluded.`,
          fields: [
            { label: 'Successor fact and evidence', value: describe(current), readonly: true, multiline: true },
            { label: 'Older fact to supersede', options: candidates.map(item => item.id), value: candidates.some(item => item.id === draft[1]) ? draft[1] : candidates[0].id },
            { label: 'Older linked facts and evidence', value: candidates.map(describe).join('\n\n'), readonly: true, multiline: true },
            { label: 'New fact became true at (UTC)', value: current.valid_from || draft[3] || '', placeholder: '2026-10-04T12:00:00.000Z', required: true, readonly: Boolean(current.valid_from) },
            { label: 'Reason for this replacement', value: draft[4] || '', required: true, multiline: true },
            { label: 'Evidence you used for this decision', value: draft[5] || '', required: true, multiline: true }
          ] });
        if (!values || !sameView()) return;
        factDrafts.set(draftKey, { values });
        const older = candidates.find(item => item.id === values[1]);
        const boundary = String(values[3] || '').trim(), why = String(values[4] || '').trim(), evidence = String(values[5] || '').trim();
        if (!older || !why || !evidence || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(boundary) || !Number.isFinite(Date.parse(boundary)) || new Date(boundary).toISOString() !== boundary || current.valid_from && current.valid_from !== boundary) {
          status.textContent = 'Choose the older fact, an exact UTC boundary, reason and evidence. Nothing was changed; your draft is retained.'; return;
        }
        const result = await request(factPath(agentId), { method: 'POST', body: JSON.stringify({ operation: 'conflict',
          fromId: current.id, toId: older.id, relation: 'supersedes', expectedFromRevision: current.revision,
          expectedToRevision: older.revision, valid_from: boundary, why, source: { kind: 'owner-feedback', text: evidence }, approved: true }) });
        if (!sameView()) return;
        if (result?.committed !== true || result.fromId !== current.id || result.toId !== older.id || result.relation !== 'supersedes' || !result.linkId) throw new Error('The replacement receipt did not match these two facts');
        factDrafts.delete(draftKey); await refresh();
        if (picker.value === agentId && isFacts() && generation === ownGeneration + 1) status.textContent = 'Replacement recorded. The older fact is superseded; both texts, conditions and decision evidence remain in history.';
      } catch (error) {
        if (sameView()) status.textContent = `Replacement was not confirmed: ${error.message}. Nothing is retried automatically; reopen Replace older fact to review fresh revisions and your retained draft.`;
      }
    }
    async function reviewFactStanding(fact) {
      if (!ask || !picker.value || !isFacts()) return;
      const agentId = picker.value, ownGeneration = generation, draftKey = `${agentId}:${fact.id}:review`;
      const sameView = () => ownGeneration === generation && picker.value === agentId && isFacts();
      let current;
      try { current = await readFact(agentId, fact.id); }
      catch (error) { if (sameView()) status.textContent = `Review could not load: ${error.message}. Nothing was changed.`; return; }
      if (!sameView()) return;
      const draft = factDrafts.get(draftKey) || {};
      const currentStanding = current.valid_while ? 'conditional' : 'active';
      const options = ['disputed', currentStanding, 'rejected'];
      const links = (current.conflicts || []).slice(0, 20).map(link =>
        `${link.relation} · ${link.otherId}\n${link.why || ''}\n${link.evidence?.text || 'No conflict evidence excerpt retained.'}`);
      const values = await ask({ title: 'Review memory standing', accept: 'Save standing',
        message: `Current revision ${current.revision}. Choose how this exact fact may be used. Disputed and rejected facts stay out of ordinary recall. Returning it to ${currentStanding} preserves its conditions and does not certify it, choose a winner, or erase conflicting records.`,
        fields: [
          { label: 'Fact, condition and source', value: [current.id, current.text, `Standing: ${current.status} · ${current.verification || 'unverified'}`, current.warning || '',
            `Valid while: ${current.valid_while || 'No condition recorded.'}`, current.valid_from ? `Valid from: ${current.valid_from}` : '',
            current.valid_until ? `Valid until: ${current.valid_until}` : '', current.verify_by ? `Recheck by: ${current.verify_by}` : '',
            `Source evidence: ${current.evidence_excerpt || 'No excerpt retained.'}`].filter(Boolean).join('\n'), readonly: true, multiline: true },
          { label: 'Linked conflicts and evidence', value: (links.join('\n\n') || 'No conflict links recorded.') + (current.conflicts?.length > 20 ? '\n\nMore links remain: read this exact fact at depth 2 for the complete history.' : ''), readonly: true, multiline: true },
          { label: 'Standing after review', value: options.includes(draft.values?.[2]) ? draft.values[2] : options.includes(current.status) ? current.status : 'disputed', options },
          { label: 'Evidence-backed reason for this decision', value: draft.values?.[3] || '', required: true, multiline: true, rows: 3 }
        ] });
      if (!values || !sameView()) return;
      const nextStatus = String(values[2] || ''), why = String(values[3] || '').trim();
      factDrafts.set(draftKey, { values });
      if (!options.includes(nextStatus) || !why) { status.textContent = 'Choose a standing and explain the evidence for your decision. Nothing was changed.'; return; }
      if (nextStatus === current.status) { factDrafts.delete(draftKey); status.textContent = 'Standing is unchanged. No revision was added.'; return; }
      try {
        const result = await request(factPath(agentId), { method: 'POST', body: JSON.stringify({ operation: 'revise', id: current.id,
          expectedRevision: current.revision, changes: { status: nextStatus }, why, approved: true }) });
        if (!sameView()) return;
        if (result?.committed !== true || result.id !== current.id || result.revision !== current.revision + 1) throw new Error('The returned revision did not match this fact; refresh its history before retrying');
        factDrafts.delete(draftKey); await refresh();
        if (picker.value !== agentId || !isFacts() || generation !== ownGeneration + 1) return;
        status.textContent = `Review saved as ${nextStatus}. Earlier standing, source evidence and linked records remain in history.`;
      } catch (error) {
        if (!sameView()) return;
        if (await handleFactRevisionConflict(error, { agentId, memoryId: current.id, draftKey, draft: { values }, ownGeneration })) return;
        status.textContent = `Standing was not confirmed: ${error.message}. Your reason is retained; reopen Review standing to retry.`;
      }
    }
    async function editFact(fact = null, reject = false) {
      if (!ask || !picker.value || !isFacts()) return;
      const agentId = picker.value, ownGeneration = generation, memoryId = fact?.id || null;
      const draftKey = `${agentId}:${memoryId || `new-${activeMapType || 'all'}`}:${reject ? 'reject' : 'edit'}`;
      let draft = factDrafts.get(draftKey) || {};
      let current = null;
      if (fact) {
        status.textContent = `Loading current detail for ${factCategory(fact)}…`;
        try { current = await readFact(agentId, memoryId); }
        catch (error) {
          if (ownGeneration === generation && picker.value === agentId) status.textContent = `Fact detail could not be loaded: ${error.message}. Nothing was changed.`;
          return;
        }
        if (ownGeneration !== generation || picker.value !== agentId || !isFacts()) return;
        fact = rememberFact(current);
        render();
      }
      const target = agents().find((item) => item.id === agentId);
      if (!target) return;
      if (reject) {
        const mistake = memoryMistakeRecord(fact);
        const values = await ask({
          title: mistake ? 'Reject this past-mistake record?' : 'Reject this fact from recall?',
          message: mistake
            ? `For ${label(target)}. This appends a rejected standing and keeps the record in local history. Rejected records are excluded from future mistake warnings. Current revision: ${fact.revision}.`
            : `For ${label(target)}. This appends a rejected standing so the fact is excluded from ordinary recall. It remains in local history; nothing is physically erased. Current revision: ${fact.revision}.`,
          accept: mistake ? 'Reject record' : 'Reject from recall', danger: true,
          fields: [{ label: 'Reason for rejection', value: draft.values?.[0] || '', required: true, multiline: true, rows: 3 }]
        });
        if (!values || ownGeneration !== generation || picker.value !== agentId || !isFacts()) return;
        draft = { ...draft, values };
        factDrafts.set(draftKey, draft);
        const why = String(values[0] || '').trim();
        if (!why) { status.textContent = 'Enter a reason. The fact was not changed.'; return; }
        try {
          await request(factPath(agentId), { method: 'POST', body: JSON.stringify({ operation: 'revise', id: memoryId, expectedRevision: fact.revision, why, changes: { status: 'rejected' }, approved: true }) });
          if (ownGeneration !== generation) return;
          factDrafts.delete(draftKey);
          await refresh();
          status.textContent = mistake
            ? 'Past-mistake record rejected. Its history remains saved and it is excluded from future mistake warnings.'
            : 'Fact rejected from ordinary recall. Its revision history remains saved.';
        } catch (error) {
          if (ownGeneration !== generation) return;
          if (await handleFactRevisionConflict(error, { agentId, memoryId, draftKey, draft, ownGeneration })) return;
          status.textContent = `Fact was not rejected: ${error.message.replace(/\.+$/, '')}. The reason is retained; reopen Reject from recall to retry.`;
        }
        return;
      }

      const baseFields = [
        { label: 'Fact', value: draft.values?.[0] ?? current?.text ?? '', required: true, multiline: true, rows: 4 },
        { label: 'Category', value: draft.values?.[1] ?? current?.metadata?.category ?? '', required: false, description: 'Use Decision for a project-wide decision you want agents to recall when resuming. Confirm it after saving.' },
        { label: 'Project / scope key', value: draft.values?.[2] ?? current?.contextScope?.projectId ?? '', required: false, description: 'Optional. Use a short key with letters, digits, dots, dashes, underscores or colons.' },
        { label: 'Topic key', value: draft.values?.[3] ?? current?.contextScope?.topicId ?? '', required: false },
        { label: 'Standing', value: draft.values?.[4] ?? current?.status ?? 'active', options: ['active', 'conditional', 'superseded', 'disputed', 'rejected', 'historical'] },
        { label: 'Valid while', value: draft.values?.[5] ?? current?.valid_while ?? '', required: false, multiline: true, rows: 2 },
        { label: 'Recheck by (ISO date or timestamp)', value: draft.values?.[6] ?? current?.verify_by ?? '', required: false },
        { label: 'Source evidence excerpt', value: draft.values?.[7] ?? current?.evidence_excerpt ?? '', required: false, multiline: true, rows: 3 }
      ];
      const currentMapType = current?.metadata?.neuralMapType || (!fact && activeMapType) || 'MEMORY';
      const customTypes = mapTypes().filter(type => type.id?.startsWith('CUSTOM_') && (!type.archived || type.id === currentMapType));
      const types = [{ id:'MEMORY', label:'Memory' }, ...customTypes];
      const choices = types.map((type, index) => {
        const repeated = types.some((other, otherIndex) => otherIndex !== index && other.label.toLowerCase() === type.label.toLowerCase());
        return { id:type.id, value:type.label + (type.archived ? ' (removed)' : '') + (repeated ? ` (${index + 1})` : '') };
      });
      const typeFieldIndex = fact ? 9 : 8;
      const selectedType = choices.find(type => type.id === currentMapType) || choices[0];
      const typeField = choices.length > 1 ? [{ label:'Map type', options:choices.map(type => type.value),
        value:draft.values?.[typeFieldIndex] ?? selectedType.value }] : [];
      const values = await ask({
        title: fact ? 'Edit versioned fact' : 'Create memory fact',
        message: fact
          ? `For ${label(target)}. Current revision ${current.revision} and evidence are loaded. Saving appends a revision and keeps earlier versions in history; it does not turn the prior text into a separate superseded record. Review history/evidence using Detail → Facts + history + evidence.`
          : `For ${label(target)}. The new fact is saved locally as unverified. It can be used in recall only within its selected scope and standing.`,
        accept: fact ? 'Save revision' : 'Create fact',
        fields: fact ? [...baseFields, { label: 'Reason for this revision (required)', value: draft.values?.[8] || '', required: true, multiline: true, rows: 3 }, ...typeField] : [...baseFields, ...typeField]
      });
      if (!values || ownGeneration !== generation || picker.value !== agentId || !isFacts()) return;
      draft = { ...draft, id: draft.id || (fact ? memoryId : `memory-${crypto.randomUUID()}`), values };
      factDrafts.set(draftKey, draft);
      const text = String(values[0] || '').trim();
      const category = String(values[1] || '').trim();
      const projectId = String(values[2] || '').trim();
      const topicId = String(values[3] || '').trim();
      const nextStatus = String(values[4] || 'active');
      const validWhile = String(values[5] || '').trim();
      const verifyBy = String(values[6] || '').trim();
      const evidenceExcerpt = String(values[7] || '').trim();
      const scopeIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
      if ((!projectId && topicId) || (projectId && !scopeIdPattern.test(projectId)) || (topicId && !scopeIdPattern.test(topicId))) {
        status.textContent = 'Use a valid project key before a topic key. Scope keys start with a letter or number and contain at most 128 letters, digits, dots, dashes, underscores or colons.';
        return;
      }
      if (nextStatus === 'conditional' && !validWhile) { status.textContent = 'Conditional facts need a “Valid while” condition.'; return; }
      const contextScope = projectId ? { projectId, ...(topicId ? { topicId } : {}) } : null;
      const metadata = { ...(current?.metadata || {}) };
      if (category) metadata.category = category; else delete metadata.category;
      if (typeField.length && values[typeFieldIndex] !== undefined) {
        const chosen = choices.find(type => type.value === values[typeFieldIndex]);
        if (!chosen) { status.textContent = 'Choose a current map type.'; return; }
        if (chosen.id === 'MEMORY') delete metadata.neuralMapType;
        else metadata.neuralMapType = chosen.id;
      }
      const why = fact ? String(values[8] || '').trim() : '';
      if (fact && !why) { status.textContent = 'Enter a reason for this revision. The fact was not changed.'; return; }
      const body = fact
        ? { operation: 'revise', id: memoryId, expectedRevision: current.revision, why, changes: { text, metadata, contextScope, status: nextStatus, valid_while: validWhile, verify_by: verifyBy || null, evidence_excerpt: evidenceExcerpt } }
        : { operation: 'create', id: draft.id, text, metadata: { ...metadata, category: category || 'General' }, contextScope, status: nextStatus, valid_while: validWhile, verify_by: verifyBy || null, evidence_excerpt: evidenceExcerpt };
      try {
        await request(factPath(agentId), { method: 'POST', body: JSON.stringify({ ...body, approved: true }) });
        if (ownGeneration !== generation) return;
        factDrafts.delete(draftKey);
        await refresh();
        status.textContent = fact ? 'Fact revision saved. Earlier versions remain in history.' : 'Fact created locally as unverified.';
      } catch (error) {
        if (ownGeneration !== generation) return;
        if (fact && await handleFactRevisionConflict(error, { agentId, memoryId, draftKey, draft, ownGeneration })) return;
        status.textContent = `${fact ? 'Fact was not saved' : 'Fact may not have been saved'}: ${error.message.replace(/\.+$/, '')}. Your draft is retained; reopen the same action to review it.`;
      }
    }
    async function handleFactRevisionConflict(error, { agentId, memoryId, draftKey, draft, ownGeneration }) {
      const conflictMessage = error.message || error.body?.error || '';
      const revisionConflict = /memory revision conflict/i.test(conflictMessage) ||
        (error.status === 409 && /memory.*(?:revision|conflict)|(?:revision|conflict).*memory/i.test(conflictMessage));
      if (!revisionConflict) return false;
      try {
        const latest = await readFact(agentId, memoryId);
        if (ownGeneration !== generation || picker.value !== agentId) return true;
        rememberFact(latest);
        factDrafts.set(draftKey, draft);
        render();
        status.textContent = `This fact changed while you were editing. Revision ${latest.revision} is now loaded and your attempted values are retained. Review the current history and click ${draftKey.endsWith(':reject') ? 'Reject from recall' : draftKey.endsWith(':review') ? 'Review standing' : 'Edit fact'} again; nothing was overwritten.`;
      } catch (reloadError) {
        if (ownGeneration === generation) status.textContent = `This fact changed while you were editing, and current detail could not be reloaded: ${reloadError.message}. Your draft is retained; refresh before trying again.`;
      }
      return true;
    }
    async function shareSkill(skill) {
      const recipients = skillRecipients();
      if (!ask || !recipients.length) return;
      const agentId = picker.value, ownGeneration = generation, expectedRevision = skill.revision;
      const scopes = new Map(recipients.map(agent => [agent.id, agent.continuityLineage.id]));
      const key = JSON.stringify(['handoff', agentId, skill.lineageId, skill.id, expectedRevision]);
      const draft = skillDrafts.get(key) || [];
      const values = await ask({ title: 'Share a procedure', accept: 'Save for review',
        message: 'Write a reusable version without private examples. Only the four fields you enter go to the selected agent. Review the draft in their Skills before it guides replies.',
        fields: [
          { label: 'Share with', options: recipients.map(agent => ({ value: agent.id, label: label(agent) })),
            value: draft[0] || '', placeholder: 'Choose an agent', required: true },
          { label: 'Original for reference only', value: [skill.name, skill.whenToUse, skill.procedure, skill.successCheck].join('\n\n'), readonly: true, multiline: true, rows: 4 },
          { label: 'Skill name', value: draft[1] || '', required: true },
          { label: 'Use when', value: draft[2] || '', required: true, multiline: true, rows: 3 },
          { label: 'Procedure', value: draft[3] || '', required: true, multiline: true, rows: 4 },
          { label: 'Success check', value: draft[4] || '', required: true, multiline: true, rows: 3 }
        ] });
      if (!values || ownGeneration !== generation || picker.value !== agentId) return;
      const [recipientAgentId, , name, whenToUse, procedure, successCheck] = values;
      const recipient = skillRecipients().find(agent => agent.id === recipientAgentId);
      const recipientLineageId = scopes.get(recipientAgentId);
      if (!recipient || !recipientLineageId || recipient.continuityLineage.id !== recipientLineageId ||
          skill.revision !== expectedRevision) {
        status.textContent = 'The skill or agent changed. Review the current version before sharing.';
        return;
      }
      try {
        await request(`/api/agents/${encodeURIComponent(agentId)}/skills/${encodeURIComponent(skill.id)}/handoff`,
          { method: 'POST', body: JSON.stringify({ expectedRevision, recipientAgentId, recipientLineageId,
            draft: { name, whenToUse, procedure, successCheck }, approved: true }) });
        skillDrafts.delete(key);
        if (ownGeneration === generation) status.textContent = `Saved for ${label(recipient)}. Select that agent here and choose Review update to use it.`;
      } catch (error) {
        if (ownGeneration !== generation) return;
        if (error.status === 401 || error.status === 403) skillDrafts.clear();
        else skillDrafts.set(key, [recipientAgentId, name, whenToUse, procedure, successCheck]);
        status.textContent = `Could not share the procedure. ${error.message}`;
      }
    }
    async function editSkill(skill, standingOnly = false, starterValues = null) {
      if (!ask || !picker.value) return;
      const agentId = picker.value, ownGeneration = generation;
      const nextStatus = skill?.status === 'active' ? 'retired' : 'active';
      const draftKey = JSON.stringify([agentId, agents().find(agent => agent.id === agentId)?.continuityLineage?.id,
        skill?.id || 'new', skill?.revision, standingOnly]);
      const draft = skillDrafts.get(draftKey) || starterValues;
      const reviewing = !standingOnly && skill?.status === 'active' && skill.verification === 'unverified';
      const fields = standingOnly ? [{ label: 'Reason', value: draft?.[0] || '', required: true }] : [
        { label: 'Skill name', value: draft?.[0] ?? skill?.name ?? '', required: true },
        { label: 'Use when', value: draft?.[1] ?? skill?.whenToUse ?? '', required: true, multiline: true, rows: 3 },
        { label: 'Procedure', value: draft?.[2] ?? skill?.procedure ?? '', required: true, multiline: true, rows: 3 },
        { label: 'Success check', value: draft?.[3] ?? skill?.successCheck ?? '', required: true, multiline: true, rows: 3 },
        { label: 'Reason', value: draft?.[4] ?? (reviewing ? 'Reviewed the procedure and success check.' : ''), required: true }
      ];
      const target = agents().find(agent => agent.id === agentId);
      if (!target) return;
      const values = await ask({ title: standingOnly ? `${nextStatus === 'retired' ? 'Retire' : 'Restore'} this skill?` : reviewing ? 'Review skill update' : skill ? 'Edit versioned skill' : 'Create versioned skill',
        message: reviewing ? `Check the procedure and success check for ${label(target)}. Confirm to use this version on future turns. This does not run it or change access.` :
          `Save a local revision for ${label(target)}. Retired skills keep their history.`,
        accept: standingOnly ? nextStatus === 'retired' ? 'Retire skill' : 'Restore skill' : reviewing ? 'Confirm skill' : 'Save skill', fields });
      if (!values || ownGeneration !== generation || picker.value !== agentId) return;
      skillDrafts.set(draftKey, values);
      const changes = standingOnly ? { status: nextStatus } : { name: values[0], whenToUse: values[1], procedure: values[2], successCheck: values[3] };
      const body = skill ? { changes, expectedRevision: skill.revision, why: values.at(-1), approved: true } : { ...changes, why: values.at(-1), approved: true };
      try {
        await request(`/api/agents/${encodeURIComponent(agentId)}/skills${skill ? `/${encodeURIComponent(skill.id)}/revise` : ''}`, { method: 'POST', body: JSON.stringify(body) });
        if (ownGeneration !== generation) return;
        skillDrafts.delete(draftKey);
        await refresh();
        status.textContent += ' Skill version saved.';
      } catch (error) { if (ownGeneration === generation) status.textContent = `Skill was not saved: ${error.message.replace(/\.+$/, '')}. Your draft is retained; reopen the same action to review it.`; }
    }
    find('#memoryRecallCreateSkill')?.addEventListener('click', () => { void runRecordEdit(() => editSkill()); });
    importSkillsButton?.addEventListener('click', async () => {
      const agentId = picker.value;
      const target = agents().find(agent => agent.id === agentId);
      if (!target || !ask || !isSkills()) return;
      const stillSelected = () => picker.value === agentId && isSkills();
      const values = await ask({ title: 'Import skills', message: `Add procedures to ${label(target)}. Paste a JSON array with name, whenToUse, procedure and successCheck for each skill. Existing active names are skipped.`,
        accept: 'Review skills', fields: [{ label: 'Skill list (JSON)', multiline: true, rows: 8, required: true }] });
      if (!values || !stillSelected()) return;
      let saved = 0, skipped = 0;
      importSkillsButton.disabled = true;
      try {
        const list = JSON.parse(values[0]);
        if (!Array.isArray(list) || !list.length) throw Error('Enter a nonempty list of skills.');
        const fields = ['name', 'whenToUse', 'procedure', 'successCheck'];
        const pack = list.map((item, index) => {
          for (const field of fields) {
            if (typeof item?.[field] !== 'string' || !item[field].trim()) throw Error(`Skill ${index + 1} needs ${field}.`);
          }
          return Object.fromEntries(fields.map(field => [field, item[field].trim()]));
        });
        const reviewed = await ask({ title: `Import into ${label(target)}?`, message: pack.map(item => item.name).join(', '), accept: 'Import skills' });
        if (!reviewed || !stillSelected()) return;
        for (const skill of pack) {
          if (!stillSelected()) break;
          try {
            await request(`/api/agents/${encodeURIComponent(agentId)}/skills`, { method: 'POST', body: JSON.stringify({ ...skill, why: 'Imported from an owner-reviewed skill list.', approved: true }) });
            saved++;
          } catch (error) {
            if (/active skill with that name already exists/i.test(error.message)) { skipped++; continue; }
            throw Error(`${skill.name}: ${error.message}`);
          }
        }
        if (stillSelected()) { await refresh(); if (stillSelected()) status.textContent += ` Imported ${saved}. Already active: ${skipped}.`; }
      } catch (error) {
        if (stillSelected()) { await refresh(); if (stillSelected()) status.textContent = `Import stopped. Saved ${saved}, skipped ${skipped}. ${error.message} You can retry the same list.`; }
      } finally { importSkillsButton.disabled = false; }
    });
    skillTemplatesButton?.addEventListener('click', async () => {
      if (!ask || !picker.value || !isSkills()) return;
      const selected = await ask({ title: 'Choose a starter skill', message: 'Built-in skills work automatically. Choose a template to review and save a personal version for this agent.', accept: 'Review template', fields: [{ label: 'Starter skill', required: true, placeholder: 'Choose a template', options: skillStarterTemplates.map(item => item.name) }] });
      if (!selected || !isSkills()) return;
      const template = skillStarterTemplates.find(item => item.name === selected[0]);
      if (template) await runRecordEdit(() => editSkill(null, false, [template.name, template.whenToUse, template.procedure, template.successCheck, `Created from the “${template.name}” starter template.`]));
    });
    skillQuarantineList?.addEventListener('click', async event => {
      const button = event.target.closest('[data-skill-quarantine-reject]');
      const item = skillQuarantines.find(candidate => candidate.id === button?.dataset.skillQuarantineReject);
      if (!button || button.disabled || !item || !ask || !isSkills()) return;
      const card = button.closest('[data-skill-quarantine-card]');
      const reasonInput = card?.querySelector('[data-skill-quarantine-reason]');
      const reason = String(reasonInput?.value || '').trim();
      if (!reason) {
        skillQuarantineStatus.textContent = 'Enter a reason before rejecting this draft.';
        reasonInput?.focus?.();
        return;
      }
      const agentId = picker.value, ownGeneration = generation;
      skillQuarantineBusy.add(item.id);
      button.disabled = true;
      try {
        await request(`/api/agents/${encodeURIComponent(agentId)}/skill-quarantines/${encodeURIComponent(item.id)}`, {
          method: 'POST', body: JSON.stringify({ decision: 'rejected', reason, approved: true })
        });
        if (ownGeneration !== generation || picker.value !== agentId || !isSkills()) return;
        skillQuarantines = skillQuarantines.filter(candidate => candidate.id !== item.id);
        skillQuarantineBusy.delete(item.id);
        renderSkillQuarantines();
        skillQuarantineStatus.textContent = 'Draft rejected. Its contents were not applied.';
      } catch (error) {
        if (ownGeneration === generation && picker.value === agentId && isSkills()) {
          const feedback = card?.querySelector('[data-skill-quarantine-feedback]');
          if (feedback) feedback.textContent = `Draft was not rejected: ${error.message || 'request failed'}. The reason is still available to edit.`;
          button.disabled = false;
        }
      } finally {
        skillQuarantineBusy.delete(item.id);
      }
    });
    function setMapType(typeId = '') {
      const next = /^CUSTOM_[A-F0-9]{32}$/.test(typeId) ? typeId : '';
      if (activeMapType === next) return;
      activeMapType = next;
      clearTimeout(searchTimer);
      ++generation;
      find('#memoryRecallQuery').value = '';
      if (categoryFilter.select) categoryFilter.select.value = '';
      if (scopeFilter.select) scopeFilter.select.value = '';
      setKindOptions('all');
      if (timelineFrom) timelineFrom.value = '';
      if (timelineTo) timelineTo.value = '';
      if (timelineOrder) timelineOrder.value = 'id';
    }
    function refreshLabels() {
      if (isFacts()) notes = notes.map(note => ({ ...note, category:factCategory(note) }));
      render();
    }
    return { refresh, focusRecord, configureStoreControls, setMapType, refreshLabels, isEditing: () => recordEditPending };
  }

  function memoryRiskReasonLabel(reason) {
    return ({ delayed_prompt_injection: 'Instructions trying to override future decisions',
      high_confidence_ssn: 'Possible government identification number',
      payment_card_number: 'Possible payment card number',
      unsupported_shape: 'Unsupported memory format', input_too_large: 'Content exceeds the review limit',
      write_spike: 'Unusual burst of memory writes — review before using' })[reason] || 'Requires inspection';
  }

  function createMemoryReview({ root, request, agents = () => [] }) {
    const find = (selector) => root.querySelector(selector);
    const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' })[char]);
    const list = find('#memoryReviewList');
    const count = find('#memoryReviewCount');
    const status = find('#memoryReviewStatus');
    let proposals = [];
    let loading = null;
    const isCapturePending = (proposal) => proposal?.capturePending === true &&
      proposal.kind === 'owner-memory-correction' && proposal.quarantined !== true;
    function render() {
      count.textContent = `(${proposals.length})`;
      list.innerHTML = proposals.map((proposal) => {
        const agent = agents().find((item) => item.id === proposal.agentId);
        const quarantined = proposal.kind === 'risk-quarantine' || proposal.quarantined === true;
        const capturePending = isCapturePending(proposal);
        const captureRetryUnavailable = capturePending && proposal.captureRetryUnavailable === true;
        const kind = quarantined ? 'Quarantined candidate' : capturePending ? 'Saved owner note · correction record unfinished' : proposal.kind === 'relationship' ? 'Possible contradiction link' : proposal.kind === 'duplicate' ? 'Exact duplicate candidate' : proposal.kind === 'create' ? 'New fact' : proposal.kind === 'correction' ? 'Fact correction' : 'Owner note correction';
        const payload = proposal.payload || {};
        const source = payload.source || {};
        return `<details class="memory-review-item" data-memory-review-id="${escape(proposal.id)}"><summary>${escape(agent?.name || 'Agent')} · ${escape(kind)}</summary>
          <small>${escape(proposal.id)} · ${escape(payload.contextScope?.projectId || 'Agent memory')} · ${escape(proposal.createdAt || '')}</small>
          ${quarantined ? `<p>Excluded from memory and recall. This candidate cannot be approved. Detection: ${escape((proposal.riskReasonCodes || []).map(memoryRiskReasonLabel).join('; '))}.</p>` : ''}
          ${proposal.writeLimitReason === 'write_spike' ? '<p>This change is waiting for your review because the agent reached its short-term change limit. Review it here; the limit prevents an automated burst from changing memory repeatedly.</p>' : ''}
          ${capturePending ? captureRetryUnavailable ? '<p>This correction belongs to an inactive or replaced agent lineage. It cannot be finished here. Stop retry leaves the saved note and any existing correction evidence unchanged.</p>' : '<p>The owner note is already saved. Finish the correction record to retain its evidence, or stop retrying it. Stopping the retry leaves the saved note and any existing correction evidence unchanged.</p>' : ''}
          <pre>${escape(payload.text || payload.changes?.text || '')}</pre>
          ${payload.valid_while ? `<p>Valid while: ${escape(payload.valid_while)}</p>` : ''}
          ${payload.verify_by ? `<p>Recheck by: ${escape(payload.verify_by)}</p>` : ''}
          ${payload.why ? `<p>Reason: ${escape(payload.why)}</p>` : ''}
          ${payload.expectedNextBehavior ? `<p>Expected behavior: ${escape(payload.expectedNextBehavior)}</p>` : ''}
          ${payload.evidence_excerpt ? `<p>Evidence excerpt: ${escape(payload.evidence_excerpt)}</p>` : ''}
          ${source.text ? `<p>Agent's source message (verify independently): ${escape(source.text)}</p>` : ''}
          ${proposal.kind === 'relationship' ? `<section class="memory-condition"><p>The worker noticed wording overlap. It cannot decide whether the facts conflict. Proposed target: <code>${escape(proposal.relationship?.targetId || 'unavailable')}</code> at revision ${escape(proposal.relationship?.targetRevision ?? 'unknown')}.</p><button class="text-button" type="button" data-memory-target-load>Load exact target fact</button><pre data-memory-related-target>Load the exact current fact before approving this link.</pre><label>Why should these facts be linked as contradicting?<textarea data-memory-relationship-why maxlength="4096" rows="3"></textarea></label><label>Evidence for linking these facts<textarea data-memory-relationship-evidence maxlength="4096" rows="3"></textarea></label></section>` : ''}
          ${proposal.kind === 'duplicate' ? `<section class="memory-condition"><p>This candidate matches one saved fact exactly. Load the saved revision before deciding what to do.</p><button class="text-button" type="button" data-memory-target-load>Load exact saved fact</button><pre data-memory-related-target>Load the exact current fact before deciding.</pre><label>Decision<select data-memory-duplicate-disposition><option value="keep-copy">Keep this as a separate memory</option><option value="supersede">Supersede the saved fact</option></select></label><div data-memory-duplicate-supersede hidden><label>When did the replacement become true? Use an exact UTC timestamp.<input data-memory-duplicate-valid-from maxlength="24" placeholder="2026-11-18T12:00:00.000Z"></label><label>Why is this a replacement?<textarea data-memory-duplicate-why maxlength="4096" rows="3"></textarea></label><label>Evidence for this decision<textarea data-memory-duplicate-evidence maxlength="4096" rows="3"></textarea></label></div></section>` : ''}
          <div class="memory-review-actions">${quarantined || captureRetryUnavailable ? '' : `<button class="secondary-button" type="button" data-memory-decision="approve">${capturePending ? 'Finish correction record' : 'Approve as unverified'}</button>`}${capturePending ? `<button class="ghost-button" type="button" data-memory-decision="discard-capture">Stop retry</button>` : `<input aria-label="Reason to reject ${escape(proposal.id)}" maxlength="1000" placeholder="Reason to reject"><button class="ghost-button" type="button" data-memory-decision="reject">Reject</button>`}</div>
        </details>`;
      }).join('') || '<p>No memory proposals need review.</p>';
    }
    function refresh() {
      if (loading) return loading;
      status.textContent = 'Checking proposals…';
      find('#memoryReviewRefresh').disabled = true;
      loading = (async () => {
        try {
          proposals = (await request('/api/memory-proposals')).proposals || [];
          render();
          status.textContent = '';
          return true;
        } catch (error) {
          proposals = [];
          count.textContent = '(?)';
          list.innerHTML = '<p>Proposals could not be loaded. Refresh to retry.</p>';
          status.textContent = error.message;
          return false;
        } finally {
          find('#memoryReviewRefresh').disabled = false;
          loading = null;
        }
      })();
      return loading;
    }
    find('#memoryReviewRefresh').addEventListener('click', () => { void refresh(); });
    list.addEventListener('click', async (event) => {
      const targetButton = event.target.closest('[data-memory-target-load]');
      if (targetButton) {
        const card = targetButton.closest('[data-memory-review-id]');
        const proposal = proposals.find((item) => item.id === card?.dataset.memoryReviewId);
        const relationship = proposal?.relationship || proposal?.duplicate;
        const agent = agents().find((item) => item.id === proposal?.agentId);
        if (!proposal || !['relationship', 'duplicate'].includes(proposal.kind) || !agent || targetButton.disabled) return;
        targetButton.disabled = true;
        try {
          const result = await request(`/api/agents/${encodeURIComponent(proposal.agentId)}/memory-facts/${encodeURIComponent(relationship.targetId)}?depth=2`);
          const fact = result.memory;
          if (fact?.id !== relationship.targetId || fact.revision !== relationship.targetRevision || !['active', 'conditional'].includes(fact.status)) {
            throw new Error('The exact saved fact changed. Refresh proposals and review a new suggestion.');
          }
          const targetView = card.querySelector('[data-memory-related-target]');
          targetView.textContent = `${fact.id} · revision ${fact.revision} · ${fact.status}\n${fact.text}\nSource evidence: ${fact.evidence_excerpt || 'No excerpt retained.'}`;
          card.dataset.relatedTargetRevision = String(fact.revision);
          status.textContent = 'Exact saved fact loaded at the proposed revision. Review it alongside the candidate before deciding.';
        } catch (error) {
          card.dataset.relatedTargetRevision = '';
          status.textContent = `Could not load the exact target fact: ${error.message || 'request failed'}`;
        } finally { targetButton.disabled = false; }
        return;
      }
      const button = event.target.closest('[data-memory-decision]');
      const card = button?.closest('[data-memory-review-id]');
      const proposal = proposals.find((item) => item.id === card?.dataset.memoryReviewId);
      if (!button || button.disabled || !proposal) return;
      const decision = button.dataset.memoryDecision;
      if (!['approve', 'reject', 'discard-capture'].includes(decision)) return;
      const capturePending = isCapturePending(proposal);
      if (capturePending && proposal.captureRetryUnavailable === true && decision === 'approve') {
        status.textContent = 'This correction belongs to an inactive or replaced agent lineage. You can stop its retry without changing the saved note.';
        return;
      }
      if (capturePending && decision === 'reject') {
        status.textContent = 'The owner note is already saved. Finish the correction record or stop its retry; it cannot be rejected as though the note were undone.';
        return;
      }
      if (!capturePending && decision === 'discard-capture') {
        status.textContent = 'There is no unfinished correction record to stop.';
        return;
      }
      if (decision === 'approve' && (proposal.kind === 'risk-quarantine' || proposal.quarantined === true)) {
        status.textContent = 'Quarantined candidates cannot be approved or recalled.';
        return;
      }
      const reason = decision === 'reject' ? card.querySelector('input')?.value.trim() || '' : '';
      if (decision === 'reject' && !reason) { status.textContent = 'Enter a short rejection reason first.'; return; }
      let relationshipBody = {};
      if (decision === 'approve' && proposal.kind === 'relationship') {
        const why = card.querySelector('[data-memory-relationship-why]')?.value.trim() || '';
        const evidence = card.querySelector('[data-memory-relationship-evidence]')?.value.trim() || '';
        if (card.dataset.relatedTargetRevision !== String(proposal.relationship?.targetRevision)) {
          status.textContent = 'Load the exact target fact at the proposed revision before approving this relationship.';
          return;
        }
        if (!why || !evidence) { status.textContent = 'Add a reason and evidence before approving this relationship.'; return; }
        relationshipBody = { relationshipWhy: why, relationshipEvidence: evidence };
      }
      let duplicateBody = {};
      if (decision === 'approve' && proposal.kind === 'duplicate') {
        if (card.dataset.relatedTargetRevision !== String(proposal.duplicate?.targetRevision)) {
          status.textContent = 'Load the exact saved fact at the proposed revision before deciding what to do.';
          return;
        }
        const disposition = card.querySelector('[data-memory-duplicate-disposition]')?.value;
        if (!['keep-copy', 'supersede'].includes(disposition)) {
          status.textContent = 'Choose how to handle this exact duplicate.';
          return;
        }
        duplicateBody = { duplicateDisposition: disposition };
        if (disposition === 'supersede') {
          const validFrom = card.querySelector('[data-memory-duplicate-valid-from]')?.value.trim() || '';
          const why = card.querySelector('[data-memory-duplicate-why]')?.value.trim() || '';
          const evidence = card.querySelector('[data-memory-duplicate-evidence]')?.value.trim() || '';
          if (!validFrom || !Number.isFinite(Date.parse(validFrom)) || new Date(validFrom).toISOString() !== validFrom) {
            status.textContent = 'Enter the exact UTC timestamp when the replacement became true.';
            return;
          }
          if (!why || !evidence) { status.textContent = 'Add a reason and evidence before superseding the saved fact.'; return; }
          duplicateBody = { duplicateDisposition: disposition, duplicateValidFrom: validFrom,
            duplicateWhy: why, duplicateEvidence: evidence };
        }
      }
      for (const action of card.querySelectorAll('button')) action.disabled = true;
      try {
        const result = await request(`/api/memory-proposals/${encodeURIComponent(proposal.id)}/decision`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decision,
            ...(decision === 'reject' ? { reason } : {}), ...relationshipBody, ...duplicateBody })
        });
        const refreshed = await refresh();
        const captureComplete = result.ownerNote && (result.captureComplete === true || result.ownerNoteCaptureState === 'complete');
        const captureDiscarded = result.captureDiscarded === true || result.ownerNoteCaptureState === 'discarded';
        const stillPending = proposals.some(item => item.id === proposal.id && isCapturePending(item));
        const discardConfirmed = captureDiscarded && refreshed && !stillPending;
        const message = capturePending && discardConfirmed
          ? 'The saved owner note remains. Its correction-record retry stopped; any existing correction evidence remains unchanged.'
          : capturePending && decision === 'discard-capture'
            ? captureDiscarded && !refreshed
              ? 'The stop request was saved, but the proposal list could not be refreshed. Refresh to verify the correction-record retry was removed.'
              : refreshed && !stillPending
                ? 'The capture is no longer pending, but the stop request was not confirmed. Refresh to inspect its current state.'
                : 'The correction record still appears unfinished. Refresh to verify before retrying.'
          : capturePending
          ? captureComplete
            ? 'The owner note is saved and the correction record is finished.'
            : 'Note saved; correction record is still unfinished. Retry when available.'
          : result.status === 'approved'
          ? proposal.kind === 'relationship' ? 'New fact saved as unverified with its reviewed contradiction link. The link remains retractable in fact history.' : proposal.kind === 'duplicate' ? duplicateBody.duplicateDisposition === 'supersede' ? 'Replacement fact saved as unverified, and the exact older fact was superseded with your reason and evidence.' : 'Candidate saved as an unverified separate copy; the existing fact was left unchanged.' : `Saved as ${result.ownerNote ? 'an owner note' : 'unverified memory'}.${result.indexed === false ? ' Search indexing is pending; text recall remains available.' : ''}`
          : 'Proposal rejected.';
        status.textContent = message + (refreshed ? '' : ' Refresh to reload the remaining proposals.');
      } catch (error) {
        if (decision === 'discard-capture') {
          const refreshed = await refresh();
          const stillPending = proposals.some(item => item.id === proposal.id && isCapturePending(item));
          status.textContent = refreshed && stillPending
            ? `The correction-record retry remains pending. ${error.message}`
            : refreshed
              ? `Could not verify that the retry stopped; the capture is no longer pending. Refresh to inspect its current state. ${error.message}`
              : `Could not verify that the retry stopped. Refresh to inspect the capture's current state. ${error.message}`;
        } else status.textContent = error.message;
        for (const action of card.querySelectorAll('button')) action.disabled = false;
      }
    });
    list.addEventListener('change', (event) => {
      const select = event.target.closest('[data-memory-duplicate-disposition]');
      if (!select) return;
      const card = select.closest('[data-memory-review-id]');
      const fields = card?.querySelector('[data-memory-duplicate-supersede]');
      if (fields) fields.hidden = select.value !== 'supersede';
    });
    return { refresh };
  }

  function currentAgentLinks(state, { includeProfileReturn = false } = {}) {
    const agents = new Set((state.agents || []).map(agent => agent.id));
    return (state.agentLinks || []).filter(link => agents.has(link.agentId) && (link.authorizationStatus || link.status) === 'connected' &&
      (includeProfileReturn || link.purpose !== 'profile-return'));
  }
  window.HexiGridViewRenderers = { renderOverview, renderUsage, renderModels, renderSetup, renderAccess, renderActivity, renderSettings, renderNetwork, agentCatalogEntries, matchingAgentTools, agentWorkRecords, taskHistoryHtml, agentUsageReport, createMemoryReview, createMemoryRecall, memoryRiskReasonLabel, linkPresence, orderAgents, poolAgentStanding, currentAgentLinks };
})();

(() => {
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' })[char]);
  function create({ root, request, agents, links }) {
    root.innerHTML = `<div class="memory-review-heading"><div><h3>Shared memory</h3><p>Give another agent read access to one project or topic. Other memories stay private; sharing does not certify that a fact is true.</p></div><button type="button" class="secondary-button" data-share-refresh>Refresh shares</button></div>
      <form data-share-form><div class="memory-share-controls"><label>Source agent<select data-share-source required></select></label><label>Project or topic<select data-share-scope required></select></label><label>Receiving agent Link<select data-share-target required></select></label></div>
      <button type="button" class="text-button" data-share-more hidden>Load more scopes</button><p data-share-scope-help></p><p data-share-target-help></p><button type="submit" class="secondary-button" data-share-submit disabled>Review sharing</button></form>
      <div data-share-confirm hidden><p data-share-summary></p><button type="button" class="secondary-button" data-share-confirm-button>Confirm sharing</button><button type="button" class="text-button" data-share-cancel>Cancel</button></div>
      <p data-share-status role="status" aria-live="polite"></p><div data-share-list></div>`;
    const find = name => root.querySelector(`[data-share-${name}]`);
    const source = find('source'), target = find('target'), scope = find('scope'), status = find('status');
    let shares = [], scopes = [], cursor = null, generation = 0, loading = false, mutating = false, pending = null;
    const name = id => agents().find(agent => agent.id === id)?.name || 'Unavailable agent';
    const eligible = () => links().filter(link => (link.authorizationStatus || link.status) === 'connected' && link.agentId !== source.value && link.capabilities?.includes('memory-read'));
    function cancel() { pending = null; find('confirm').hidden = true; }
    function readiness() { find('submit').disabled = loading || mutating || scope.value === '' || !scopes[Number(scope.value)] || !eligible().some(link => link.id === target.value); }
    function targets() {
      const selected = target.value;
      target.innerHTML = '<option value="">Select a receiving Link</option>' + eligible().map(link => `<option value="${escape(link.id)}">${escape(name(link.agentId))} · ${escape(link.id.slice(-8))}</option>`).join('');
      if (eligible().some(link => link.id === selected)) target.value = selected;
      find('target-help').textContent = eligible().length ? 'Choose the exact receiving Link. Only connected Links with memory read are listed.' : 'Connect another agent with memory read enabled before sharing.';
      readiness();
    }
    function render() {
      find('list').innerHTML = shares.map(share => `<article class="memory-recall-card"><header><strong>${escape(name(share.sourceAgentId))} → ${escape(name(share.targetAgentId))}</strong><span>${escape(share.status)}</span></header><p>${escape(share.scope.projectId)}${share.scope.topicId ? ` / ${escape(share.scope.topicId)}` : ''}</p><small>Link ${escape(share.targetLinkId.slice(-8))}</small>${share.status === 'active' ? `<button type="button" class="text-button" data-share-revoke="${escape(share.id)}">Review revocation</button>` : ''}</article>`).join('') || '<p>No memory is shared. Each agent’s memory is private.</p>';
    }
    async function loadScopes(more = false) {
      const read = ++generation, agentId = source.value;
      cancel(); loading = true; readiness();
      if (!more) { scopes = []; cursor = null; scope.innerHTML = '<option value="">Select a project or topic</option>'; }
      find('scope-help').textContent = agentId ? 'Loading current memory scopes…' : agents().length ? 'Choose a source agent to load its projects and topics.' : 'Add an agent to begin.';
      find('more').hidden = true;
      try {
        if (!agentId) return;
        const result = await request(`/api/agents/${encodeURIComponent(agentId)}/memory-mcp`, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list-context-scopes', arguments: { maxBytes: 8192, ...(more && cursor ? { cursor } : {}) } } }) });
        if (read !== generation) return;
        if (result.error) throw new Error(result.error.message || 'Scope discovery failed.');
        const packet = result.result?.structuredContent;
        if (!packet || !Array.isArray(packet.scopes)) throw new Error('Scope discovery returned no inventory.');
        scopes.push(...packet.scopes); cursor = packet.nextCursor;
        const selected = scope.value;
        scope.innerHTML = '<option value="">Select a project or topic</option>' + scopes.map((item, index) => `<option value="${index}">${escape(item.projectId)}${item.topicId ? ` / ${escape(item.topicId)}` : ''}</option>`).join('');
        if (more) scope.value = selected;
        find('more').hidden = !cursor;
        find('scope-help').textContent = scopes.length ? `${scopes.length} current scopes loaded. Unscoped memories are not shared here.` : 'No current project or topic facts. Tag a memory with its project before sharing it.';
      } catch (error) { if (read === generation) { find('scope-help').textContent = `${error.message} Refresh to retry.`; scopes = []; scope.innerHTML = '<option value="">Unavailable</option>'; } }
      finally { if (read === generation) { loading = false; readiness(); } }
    }
    async function refresh() {
      if (mutating) return;
      cancel(); find('refresh').disabled = true;
      try {
        const result = await request('/api/memory-shares');
        shares = result.shares || []; render(); status.textContent = '';
        const selected = source.value;
        source.innerHTML = '<option value="">Select a source agent</option>' + agents().map(agent => `<option value="${escape(agent.id)}">${escape(agent.name)} · ${escape(agent.id.slice(-6))}</option>`).join('');
        if (agents().some(agent => agent.id === selected)) source.value = selected;
        targets(); await loadScopes();
      } catch (error) { ++generation; scopes = []; loading = false; readiness(); find('list').innerHTML = ''; status.textContent = `${error.message} Use Refresh shares to retry.`; }
      finally { find('refresh').disabled = false; }
    }
    function review(action) { pending = action; find('summary').textContent = action.summary; find('confirm-button').textContent = action.revoke ? 'Confirm revocation' : 'Confirm sharing'; find('confirm').hidden = false; }
    find('form').addEventListener('submit', event => {
      event.preventDefault(); readiness(); if (find('submit').disabled) return;
      const selected = scopes[Number(scope.value)], link = eligible().find(item => item.id === target.value);
      review({ body: { sourceAgentId: source.value, targetLinkId: link.id, scope: { projectId: selected.projectId, ...(selected.topicId ? { topicId: selected.topicId } : {}) }, approved: true }, summary: `Share ${name(source.value)}’s ${selected.projectId}${selected.topicId ? ' / ' + selected.topicId : ''} with ${name(link.agentId)} on Link ${link.id.slice(-8)}? This grants read access only.` });
    });
    find('confirm-button').addEventListener('click', async () => {
      if (!pending || mutating) return;
      const action = pending; mutating = true; find('confirm-button').disabled = true; readiness();
      try { await request(action.revoke ? `/api/memory-shares/${encodeURIComponent(action.revoke)}/revoke` : '/api/memory-shares', { method: 'POST', body: JSON.stringify(action.body) }); cancel(); mutating = false; await refresh(); status.textContent = action.revoke ? 'Read access revoked. Memory history is retained.' : 'Read access shared for that exact Link and scope.'; }
      catch (error) { status.textContent = `${error.message} The action was not retried. Refresh shares to inspect its standing.`; cancel(); }
      finally { mutating = false; find('confirm-button').disabled = false; readiness(); }
    });
    find('list').addEventListener('click', event => {
      const button = event.target.closest('[data-share-revoke]');
      const share = button && shares.find(item => item.id === button.dataset.shareRevoke && item.status === 'active');
      if (share && !mutating) review({ revoke: share.id, body: { approved: true }, summary: `Revoke ${name(share.targetAgentId)}’s access to ${name(share.sourceAgentId)}’s ${share.scope.projectId}${share.scope.topicId ? ' / ' + share.scope.topicId : ''} on Link ${share.targetLinkId.slice(-8)}?` });
    });
    source.addEventListener('change', () => { targets(); void loadScopes(); });
    for (const picker of [target, scope]) picker.addEventListener('change', () => { cancel(); readiness(); });
    find('refresh').addEventListener('click', () => { void refresh(); });
    find('more').addEventListener('click', () => { if (!loading) void loadScopes(true); });
    find('cancel').addEventListener('click', cancel);
    return { refresh };
  }
  window.HexiGridMemorySharing = { create };
})();

(() => {
  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#039;' })[character]);
  function create() {
    const modalRoot = document.createElement('div');
    modalRoot.id = 'hexigridModal';
    modalRoot.className = 'hexigrid-modal hidden';
    modalRoot.innerHTML = '<div class="modal-surface" role="dialog" aria-modal="true" aria-labelledby="confirmModalTitle" aria-describedby="confirmModalMessage"><div class="modal-signal"></div><div class="eyebrow" id="confirmModalKicker">CONFIRM</div><h2 id="confirmModalTitle"></h2><p id="confirmModalMessage"></p><div id="confirmModalFields" class="modal-fields"></div><div class="modal-actions"><button class="ghost-button" id="confirmModalCancel" type="button">Cancel</button><button class="primary-button" id="confirmModalAccept" type="button">Continue</button></div></div>';
    document.body.append(modalRoot);
    const backgroundInert = new Map();

    function setBackgroundInert(enabled) {
      if (window.HexiGridInertScopes?.set) {
        window.HexiGridInertScopes.set('confirm-modal', enabled, modalRoot);
        return;
      }
      if (enabled) {
        for (const element of document.body.children) {
          if (element === modalRoot || backgroundInert.has(element)) continue;
          backgroundInert.set(element, element.inert);
          element.inert = true;
        }
      } else {
        for (const [element, wasInert] of backgroundInert) element.inert = wasInert;
        backgroundInert.clear();
      }
    }

    function focusableControls(root) {
      return [...root.querySelectorAll('button:not([disabled]),input:not([disabled]),textarea:not([disabled]),select:not([disabled]),a[href],[tabindex]:not([tabindex="-1"])')]
        .filter(control => !control.hidden && control.getClientRects().length);
    }

    function modalRequest({ title, message = '', accept = 'Continue', danger = false, fields = [] }) {
      function restoreAuthGateInertness() {
        const gate = document.getElementById?.('authGate');
        if (!gate || gate.classList.contains('hidden')) return;
        window.HexiGridInertScopes?.set('auth', true, [gate, document.getElementById?.('offlineState')]);
      }
      return new Promise((resolve) => {
        const root = document.querySelector('#hexigridModal');
        document.querySelector('#confirmModalTitle').textContent = title;
        document.querySelector('#confirmModalMessage').textContent = message;
        const fieldRoot = document.querySelector('#confirmModalFields');
        fieldRoot.innerHTML = fields.map((field, index) => {
          const help = field.description ? `<small>${escapeHtml(field.description)}</small>` : '';
          if (Array.isArray(field.options)) {
            const options = field.options.map(option => {
              const { value, label } = typeof option === 'string' ? { value: option, label: option } : option;
              return `<option value="${escapeHtml(value)}">${escapeHtml(label)}</option>`;
            }).join('');
            return `<label>${escapeHtml(field.label)}<select data-modal-field="${index}" ${field.required ? 'required' : ''}>${field.placeholder ? `<option value="" disabled>${escapeHtml(field.placeholder)}</option>` : ''}${options}</select>${help}</label>`;
          }
          if (field.type === 'checkbox') return `<label class="checkbox-control"><input data-modal-field="${index}" type="checkbox" ${field.required ? 'required' : ''}><span>${escapeHtml(field.label)}${help}</span></label>`;
          return `<label>${escapeHtml(field.label)}<${field.multiline ? 'textarea' : 'input'} aria-label="${escapeHtml(field.label)}" data-modal-field="${index}" ${field.multiline ? `rows="${Math.max(3, Math.min(16, Number(field.rows) || 5))}"` : `type="${field.type || 'text'}"`} placeholder="${escapeHtml(field.placeholder || '')}" ${Number.isSafeInteger(field.minLength) && field.minLength > 0 ? `minlength="${field.minLength}"` : ''} ${field.required ? 'required' : ''} ${field.readonly ? 'readonly' : ''}>${field.multiline ? escapeHtml(field.value || '') : ''}</${field.multiline ? 'textarea' : 'input'}>${help}</label>`;
        }).join('');
        fields.forEach((field, index) => { const input = fieldRoot.querySelector(`[data-modal-field="${index}"]`); if (field.type === 'checkbox') input.checked = field.value === true; else if (!field.multiline) input.value = field.value ?? ''; if (!Array.isArray(field.options) && Number.isSafeInteger(field.maxLength) && field.maxLength > 0) input.maxLength = field.maxLength; });
        fields.forEach((field, index) => {
          if (!field.readonly || !field.multiline || !field.copyLabel) return;
          const input = fieldRoot.querySelector(`[data-modal-field="${index}"]`);
          const copy = document.createElement('button');
          copy.type = 'button';
          copy.className = 'secondary-button';
          copy.textContent = field.copyLabel;
          const status = document.createElement('small');
          status.setAttribute('role', 'status');
          copy.onclick = async () => {
            copy.disabled = true;
            const copied = await copyPlainText(input.value, fieldRoot).catch(() => false);
            copy.disabled = false;
            if (!copy.isConnected) return;
            if (!copied) { input.focus(); input.select(); }
            status.textContent = copied ? 'Full invitation copied.' : 'All text selected. Use Copy on your device.';
          };
          input.closest('label').before(copy, status);
        });
        const acceptButton = document.querySelector('#confirmModalAccept'); acceptButton.textContent = accept; acceptButton.classList.toggle('danger-button', danger);
        const opener = document.activeElement;
        const overlayWasOpen = document.body.classList.contains?.('overlay-open') === true;
        root.classList.remove('hidden'); document.body.classList.add('overlay-open'); setBackgroundInert(true);
        // The auth scope was applied before this dynamically opened dialog existed,
        // so it may have marked the dialog itself inert. The modal scope now owns
        // background inertness; suspend auth's stale snapshot until this dialog closes.
        const authGate = document.getElementById?.('authGate');
        if (authGate && !authGate.classList.contains('hidden')) window.HexiGridInertScopes?.set('auth', false);
        const onKeyDown = event => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            close(null);
            return;
          }
          if (event.key !== 'Tab') return;
          const controls = focusableControls(root);
          if (!controls.length) return;
          const first = controls[0], last = controls[controls.length - 1];
          if (!controls.includes(document.activeElement) || (event.shiftKey && document.activeElement === first) || (!event.shiftKey && document.activeElement === last)) {
            event.preventDefault();
            (event.shiftKey ? last : first).focus();
          }
        };
        const close = (value) => {
          globalThis.window?.removeEventListener?.('hexigrid:android-close-modal', onAndroidBack);
          setNativeModalOpen(false);
          root.classList.add('hidden'); document.body.classList.toggle('overlay-open', overlayWasOpen); setBackgroundInert(false);
          restoreAuthGateInertness();
          document.removeEventListener('keydown', onKeyDown, true);
          acceptButton.onclick = null; document.querySelector('#confirmModalCancel').onclick = null;
          fieldRoot.textContent = '';
          const visibleOpener = opener?.closest?.('details:not([open])')?.querySelector('summary') || opener;
          visibleOpener?.focus?.({ preventScroll: true });
          resolve(value);
        };
        const onAndroidBack = () => close(null);
        const setNativeModalOpen = open => globalThis.window?.Capacitor?.Plugins?.HexiNavigation?.setModalOpen?.({ open })?.catch(() => {});
        globalThis.window?.addEventListener?.('hexigrid:android-close-modal', onAndroidBack);
        setNativeModalOpen(true);
        document.addEventListener('keydown', onKeyDown, true);
        document.querySelector('#confirmModalCancel').onclick = () => close(null);
        acceptButton.onclick = () => {
          for (const control of fieldRoot.querySelectorAll('input,textarea,select')) {
            control.setCustomValidity(control.value && control.minLength > 0 && control.value.length < control.minLength ? `Use at least ${control.minLength} characters.` : '');
            if (!control.reportValidity()) return;
          }
          const values = fields.map((field, index) => { const control = fieldRoot.querySelector(`[data-modal-field="${index}"]`); return field.type === 'checkbox' ? control.checked : control.value; });
          if (fields.some((field, index) => field.required && String(values[index]).trim() === '')) return;
          close(values);
        };
        (fieldRoot.querySelector('input,textarea,select') || focusableControls(root)[0])?.focus();
      });
    }
    return modalRequest;
  }
  window.HexiGridModal = { create };
})();
