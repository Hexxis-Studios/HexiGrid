/* One-to-one and multi-agent local room conversations. */
const roomComposerDrafts = new Map();
const roomComposerProjects = new Map();
const roomComposerRecoveryHints = new Map();
const unsavedLocalReplies = new Map();
let roomComposerId = null;
let unreadRoomId = null;
let unreadRoomMessageCount = 0;
let roomEventStream = null;
let standaloneRoomEventsStarted = false;
let roomRefreshPending = false;
let roomRefreshRunning = false;
let roomSnapshotToCheck = null;
let messageSelectionMode = false;
let messageSelectionRoomId = null;
let mobileRoomView = null;
const selectedRoomMessageIds = new Set();
const MAX_ORGANIZED_ROOM_MESSAGES = 100;
const ROOM_MESSAGE_PAGE_SIZE = 100;
const roomMessageVisibleCounts = new Map();

function openChatMessage(roomId, messageId) {
  const room = state.data?.rooms?.find(item => item.id === roomId && !item.archived);
  if (!room) return false;
  if (messageId) {
    const messages = (room.messages || []).filter(message => message.delivery !== 'completed-link');
    const index = messages.findIndex(message => message.id === messageId);
    if (index < 0) return false;
    roomMessageVisibleCounts.set(room.id, Math.max(roomMessageVisibleCounts.get(room.id) || ROOM_MESSAGE_PAGE_SIZE, messages.length - index));
  }
  state.activeRoomId = room.id;
  setMobileRoomView('chat');
  renderRooms();
  showView('room');
  if (messageId) requestAnimationFrame(() => {
    if (state.activeView !== 'room' || state.activeRoomId !== room.id) return;
    const message = document.querySelector(`#messageList [data-message-id="${CSS.escape(messageId)}"]`);
    if (!message) return;
    message.classList.add('search-match');
    message.tabIndex = -1;
    message.focus({ preventScroll: true });
    message.scrollIntoView({ block: 'center' });
  });
  return true;
}

function chatProfileAction(message, participant, room) {
  const content = String(message.content || '');
  const customVoice = /\b(?:clone|create|make|design|build)\b.{0,38}\b(?:custom voice|(?:my|your|this|that|a)\s+(?:new\s+)?voice)\b|\bvoice clon(?:e|ing)\b/i.test(content);
  if (message.role === 'user' && !room.archived && room.agentIds?.length === 1 &&
      (customVoice || (/\b(?:your|agent(?:'s)?|this agent(?:'s)?)\s+(?:speaking\s+)?voice\b/i.test(content) &&
      /\b(?:work on|change|choose|pick|set|preview|try|hear|tune|adjust|improve|edit|update|clone|design|make|give|use)\b/i.test(content)))) {
    return { content, button: `<button class="secondary-button" type="button" data-action="agent-voice-from-chat" data-agent-id="${escapeHtml(room.agentIds[0])}"${customVoice ? ' data-custom-voice' : ''}>${customVoice ? 'Create a custom voice' : 'Preview and choose a voice'}</button>` };
  }
  const proposal = window.HexiGridChatProfile?.readChatProfileProposal(message, participant, room);
  if (!proposal) return { content, button: '' };
  const { voice, custom, draft } = proposal;
  const canReview = Boolean(draft && message.id && message.agentId === participant.id && typeof participant.updatedAt === 'string');
  const action = voice ? 'agent-voice-from-chat' : canReview ? 'agent-profile-draft-from-chat' : 'profile-agent-from-message';
  return {
    content: proposal.content,
    draft,
    button: `<button class="secondary-button" type="button" data-action="${action}" data-agent-id="${escapeHtml(participant.id)}" data-message-id="${escapeHtml(message.id || '')}"${custom ? ' data-custom-voice' : ''}>${custom ? 'Create a custom voice' : voice ? 'Preview and choose a voice' : 'Review agent profile'}</button>`,
  };
}

async function reviewChatProfileDraft(agentId, messageId) {
  const room = activeRoom();
  const message = room?.messages?.find(item => item.id === messageId && item.agentId === agentId);
  const agent = state.data?.agents?.find(item => item.id === agentId);
  if (!message || !agent) return;
  const draft = chatProfileAction(message, agent, room).draft;
  if (!draft || typeof agent.updatedAt !== 'string') return;
  const revision = agent.updatedAt;
  const keys = Object.keys(draft);
  const { chatProfileFields } = window.HexiGridChatProfile;
  const answer = await window.hexigridModal?.({
    title: `Review changes for ${agent.name}`,
    message: 'Review or edit the proposed values before saving.',
    accept: 'Save profile changes',
    fields: keys.map(key => ({
      label: chatProfileFields[key][0], maxLength: chatProfileFields[key][1], multiline: key !== 'name',
      value: draft[key], required: key === 'name',
    })),
  });
  if (!answer || activeRoom()?.id !== room.id) return;
  const changes = Object.fromEntries(keys.map((key, index) => [key, answer[index]]));
  try {
    await api(`/api/agents/${encodeURIComponent(agentId)}/profile-draft`, { method: 'PATCH', body: JSON.stringify({
      roomId: room.id, messageId, revision, changes, approved: true,
    }) });
    await refresh();
    notify('Agent profile changes saved.');
  } catch (error) { notify(error.message, true); }
}
function setChatListCollapsed(collapsed) {
  const toggle = document.querySelector('#chatListToggle');
  if (!toggle) return;
  toggle.closest('.room-layout').classList.toggle('chat-list-collapsed', collapsed);
  toggle.setAttribute('aria-expanded', String(!collapsed));
  toggle.title = collapsed ? 'Expand chat list' : 'Collapse chat list';
  toggle.setAttribute('aria-label', toggle.title);
}
function setMobileRoomView(view) {
  if (!['list', 'chat'].includes(view)) return;
  mobileRoomView = view;
  const layout = document.querySelector('#view-room .room-layout');
  layout?.classList.toggle('mobile-show-list', view === 'list');
  layout?.classList.toggle('mobile-show-chat', view === 'chat');
}
function updateMessageJumpButton() {
  const button = document.querySelector('#messageJumpLatest');
  if (!button) return;
  button.hidden = unreadRoomMessageCount === 0;
  const count = unreadRoomMessageCount;
  button.textContent = count ? `${count} new ${count === 1 ? 'message' : 'messages'} ↓` : 'Latest message ↓';
  button.setAttribute('aria-label', count ? `Jump to latest, ${count} new ${count === 1 ? 'message' : 'messages'}` : 'Jump to latest message');
}
if (typeof document !== 'undefined') {
  document.querySelector('#messageList')?.addEventListener('scroll', event => {
    const list = event.currentTarget;
    if (list.scrollHeight - list.scrollTop - list.clientHeight <= 64 && unreadRoomMessageCount) {
      unreadRoomMessageCount = 0;
      updateMessageJumpButton();
    }
  }, { passive: true });
}
function isLinkedRoomAgent(agentOrId) {
  const participant = typeof agentOrId === 'string' ? agent(agentOrId) : agentOrId;
  return Boolean(participant && (['agent-link', 'ilands-link'].includes(participant.transport)
    || (state.data?.agentLinks || []).some(link => link.agentId === participant.id && (link.authorizationStatus || link.status) === 'connected' && (link.capabilities || []).includes('messages'))));
}
function messageAgent(message) {
  if (message?.role === 'user') return null;
  if (message?.agentId) return agent(message.agentId) || null;
  const author = String(message?.author || '').trim().toLocaleLowerCase();
  if (!author) return null;
  const profiles = state.data?.agents || [];
  const exact = profiles.filter((item) => [item.name, agentListLabel(item)]
    .some((label) => String(label || '').trim().toLocaleLowerCase() === author));
  if (exact.length === 1) return exact[0];
  if (exact.length > 1 || author.includes(' ')) return null;
  const named = profiles.filter((item) => String(item.name || '').toLocaleLowerCase().split(/\s+/).includes(author));
  return named.length === 1 ? named[0] : null;
}

function isChatReplyFailure(message) {
  return message.role === 'system' && message.delivery === 'failed';
}

function linkedChatTurnPhase(turn, at = Date.now()) {
  if (turn?.status !== 'queued') return turn?.status || '';
  if (Date.parse(turn.expiresAt) <= at) return 'expired';
  if (Number.isFinite(Date.parse(turn.acknowledgedAt))) return 'acknowledged';
  return Number.isFinite(Date.parse(turn.offeredAt)) ? 'offered' : 'queued';
}

function pendingLinkedChatTurn(turn, at) {
  const phase = linkedChatTurnPhase(turn, at);
  return ['queued', 'offered', 'acknowledged'].includes(phase);
}

function chatReplyFailureLabel(message, participant) {
  const name = participant ? agentListLabel(participant) : message.author;
  return name && !['System', 'HexiGrid'].includes(name) ? `Reply failed · ${name}` : 'Reply failed';
}

function closeAgentMessageActions() {
  document.querySelectorAll('[data-agent-message-actions]:not([hidden])').forEach((menu) => {
    menu.hidden = true;
    menu.style.removeProperty('position');
    menu.style.removeProperty('left');
    menu.style.removeProperty('top');
    menu.__messageActionTrigger?.setAttribute('aria-expanded', 'false');
    menu.__messageActionParent?.append(menu);
    delete menu.__messageActionTrigger;
    delete menu.__messageActionParent;
  });
}

function toggleAgentMessageActions(trigger) {
  const article = trigger?.closest('.message');
  const menu = article?.querySelector('[data-agent-message-actions]');
  if (!menu) return;
  const open = menu.hidden;
  closeAgentMessageActions();
  if (!open) return;
  menu.__messageActionParent = article;
  menu.__messageActionTrigger = trigger;
  document.body.append(menu);
  menu.hidden = false;
  const thisChat = menu.querySelector('input[value="this-chat"]');
  if (![...menu.querySelectorAll('input[type="radio"]')].some((choice) => choice.checked) && thisChat) thisChat.checked = true;
  trigger.setAttribute('aria-expanded', 'true');
  const anchor = trigger.getBoundingClientRect();
  const bounds = menu.getBoundingClientRect();
  const margin = 12;
  const left = Math.max(margin, Math.min(anchor.left + 42, window.innerWidth - bounds.width - margin));
  const below = anchor.bottom + 8 + bounds.height <= window.innerHeight - margin;
  const top = below ? anchor.bottom + 8 : Math.max(margin, anchor.top - bounds.height - 8);
  menu.style.position = 'fixed';
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
  menu.querySelector('[data-action="call-agent-from-message"]')?.focus({ preventScroll: true });
}

async function openDirectChatWithAgent(agentId) {
  const target = (state.data?.agents || []).find((item) => item.id === agentId);
  if (!target) throw new Error('This agent profile is no longer available.');
  closeAgentMessageActions();
  const direct = (state.data.rooms || [])
    .filter((room) => !room.archived && !room.callId && Array.isArray(room.agentIds) && room.agentIds.length === 1 && room.agentIds[0] === agentId)
    .sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')))[0];
  let room = direct;
  if (!room) {
    room = await createChatWithMembers({ name: target.name, description: `Direct chat with ${target.name}.`, agentIds: [agentId] });
    state.data.rooms.push(room);
  }
  state.activeRoomId = room.id;
  setMobileRoomView('chat');
  renderAll();
  showView('room');
  requestAnimationFrame(() => document.querySelector('#chatInput')?.focus({ preventScroll: true }));
  return room;
}

window.HexiGridChatActions = Object.freeze({ closeAgentMessageActions, toggleAgentMessageActions, openDirectChatWithAgent, chatProfileAction });

document.addEventListener('click', (event) => {
  if (!event.target.closest('[data-agent-message-actions], #messageList [data-action="open-agent-message-actions"]')) closeAgentMessageActions();
  const historyButton = event.target.closest('#messageList [data-action="load-older-messages"]');
  if (historyButton) {
    const room = state.data?.rooms?.find(item => item.id === historyButton.dataset.roomId);
    const list = document.querySelector('#messageList');
    if (!room || !list) return;
    const total = (room.messages || []).filter(message => message.delivery !== 'completed-link').length;
    const shown = Math.min(total, roomMessageVisibleCounts.get(room.id) || ROOM_MESSAGE_PAGE_SIZE);
    const previousHeight = list.scrollHeight;
    const previousTop = list.scrollTop;
    const anchor = list.querySelector('article[data-message-id]');
    const anchorTop = anchor?.getBoundingClientRect().top;
    const restoreFocus = document.activeElement === historyButton;
    roomMessageVisibleCounts.set(room.id, Math.min(total, shown + ROOM_MESSAGE_PAGE_SIZE));
    renderRooms();
    const updatedList = document.querySelector('#messageList');
    const restoredAnchor = anchor && updatedList.querySelector(`[data-message-id="${CSS.escape(anchor.dataset.messageId)}"]`);
    if (restoredAnchor) {
      updatedList.scrollTop += restoredAnchor.getBoundingClientRect().top - anchorTop;
      if (restoreFocus) {
        restoredAnchor.tabIndex = -1;
        restoredAnchor.focus({ preventScroll:true });
      }
    } else {
      updatedList.scrollTop = previousTop + updatedList.scrollHeight - previousHeight;
    }
    return;
  }
  const button = event.target.closest('#messageList [data-chat-approval-decision]');
  if (button) void handleChatApproval(button);
});

const selectedChatApprovalFolders = new Map();
const reviewedChatApprovalDetails = new Map();
const remoteChatEditReview = ({ reviewId, folder, path, operation, edit }) => JSON.stringify([reviewId, folder, path, operation, edit]);

function reviewedChatApprovalEdit(request) {
  const reviewed = reviewedChatApprovalDetails.get(request.id);
  if (!request.remote) return reviewed;
  if (request.edit && reviewed === remoteChatEditReview(request)) return request.edit;
}

function renderChatApproval(request) {
  if (!request) return '';
  const isTool = request.kind === 'chat-mcp' || request.kind === 'chat-workbench';
  const isEdit = !isTool && request.access === 'write';
  const chosen = request.status === 'pending' ? selectedChatApprovalFolders.get(request.id) || request.folder : request.folder;
  const details = reviewedChatApprovalEdit(request);
  const ready = (isTool || Boolean(chosen)) && (!(isTool || isEdit) || details !== undefined);
  const button = (decision, label, disabled = false) => `<button type="button" class="ghost-button" data-chat-approval-decision="${decision}" data-chat-approval-id="${escapeHtml(request.id)}"${disabled ? ' disabled' : ''}>${label}</button>`;
  const expired = request.status === 'pending' && Date.parse(request.expiresAt) <= Date.now();
  const status = expired ? 'Expired' : request.decisionRequested ? 'Decision queued for the host' :
    ({ 'allowed-once': 'Approved once', 'allowed-in-chat': 'Allowed in this chat',
      completed: 'Used once', failed: 'Operation failed', denied: 'Declined', revoked: 'Revoked', 'review-on-host': 'Review on the host' })[request.status];
  const pending = request.status === 'pending' && !expired && !request.decisionRequested;
  const canReviewRemotely = state.data?.settings?.sync?.workspaceAgentProfilesEnabled === true;
  const operation = ({ list: 'List folder', read: 'Read file', write: 'Write file', replace: 'Replace text' })[request.operation];
  const duration = isTool ? 'Allow in this chat covers this action with the same arguments.' : isEdit
    ? 'Allow in this chat lets this agent read and edit eligible files in this folder.'
    : 'Allow in this chat lets this agent read eligible files in this folder.';
  let preview = '';
  if (pending && details !== undefined) {
    const textPreview = (label, text) => `<div>${label}</div><pre>${text === '' ? '<em>Empty text</em>' : escapeHtml(text)}</pre>`;
    if (isTool) preview = `<pre>${escapeHtml(JSON.stringify(details, null, 2))}</pre>`;
    else if (isEdit && details.kind === 'replace') preview = textPreview('Find', details.oldText) + textPreview('Replace with', details.newText);
    else if (isEdit) preview = textPreview(details.kind === 'create' ? 'New file contents' : 'New contents for the entire file', details.text);
  }
  return `<div class="room-delivery-actions"><div class="chat-approval-details"><strong>${escapeHtml(isTool ? request.target : chosen || 'Choose a folder')}</strong>
    ${operation ? `<div>${operation}</div>` : ''}
    ${request.path && request.path !== '.' ? `<div>${escapeHtml(request.path)}</div>` : ''}
    ${Number.isSafeInteger(request.startLine) ? `<div>Lines ${request.startLine}–${request.endLine}</div>` : ''}
    ${pending && !request.remote ? `<p>${duration}</p>` : ''}
    ${pending && request.access === 'read' && request.operation === 'read' ? '<p>File contents may be sent to this agent’s selected model.</p>' : ''}
    ${preview}
    ${status ? `<p role="status">${status}</p>` : ''}</div>
    ${pending && request.remote && canReviewRemotely ? (isEdit && request.edit ? button('review', 'Review edit') : '') +
      button('once', 'Approve once', isEdit && !details) + button('deny', 'Decline') : ''}
    ${pending && request.remote && !canReviewRemotely ? '<p>Enable workspace sync to review on this device.</p>' : ''}
    ${pending && !request.remote ? (isTool ? button('review', 'Review arguments') : button('choose', 'Choose folder') + (isEdit ? button('review', 'Review edit') : '')) +
      button('once', 'Approve once', !ready) + button('chat', 'Allow in this chat', !ready) + button('deny', 'Decline') : ''}
    ${!request.remote && ['allowed-once', 'allowed-in-chat'].includes(request.status) ? button('revoke', 'Revoke access') : ''}</div>`;
}

async function handleChatApproval(button) {
  const room = activeRoom();
  const approvalId = button.dataset.chatApprovalId;
  const request = room?.messages.find(message => message.chatApproval?.id === approvalId)?.chatApproval;
  if (!request || button.disabled) return;
  const decision = button.dataset.chatApprovalDecision;
  if (request.remote && (request.status !== 'pending' || request.decisionRequested || Date.parse(request.expiresAt) <= Date.now())) return;
  if (request.remote && decision === 'once' && request.access === 'write' && !reviewedChatApprovalEdit(request)) return;
  const endpoint = `/api/rooms/${encodeURIComponent(room.id)}/approvals/${encodeURIComponent(approvalId)}`;
  button.disabled = true;
  try {
    if (decision === 'review') {
      if (request.remote) {
        if (!request.edit) return;
        reviewedChatApprovalDetails.set(approvalId, remoteChatEditReview(request));
      } else {
        const result = await api(endpoint);
        reviewedChatApprovalDetails.set(approvalId, result.edit ?? result.input);
      }
      if (activeRoom()?.id === room.id) {
        renderRooms();
        document.querySelector(`#messageList [data-chat-approval-decision="review"][data-chat-approval-id="${CSS.escape(approvalId)}"]`)?.focus();
      }
      return;
    }
    if (request.remote) {
      const result = await api(endpoint, { method: 'POST', body: JSON.stringify({ decision, reviewId: request.reviewId, onOtherDevice: true }) });
      reviewedChatApprovalDetails.delete(approvalId);
      const savedRoom = state.data?.rooms?.find(item => item.id === room.id);
      if (savedRoom) Object.assign(savedRoom, result.room);
      window.dispatchEvent(new CustomEvent('hexigrid:rooms-synced'));
      renderRooms();
      return;
    }
    if (decision === 'choose') {
      const picker = window.hexigridDesktop?.chooseProjectDirectory;
      const folder = picker
        ? (await picker())?.directory
        : await userInput('Choose a project folder', 'Folder path on this computer', selectedChatApprovalFolders.get(approvalId) || request.folder || '');
      if (folder && request.status === 'pending') {
        selectedChatApprovalFolders.set(approvalId, folder);
        if (activeRoom()?.id === room.id) {
          renderRooms();
          document.querySelector(`#messageList [data-chat-approval-decision="choose"][data-chat-approval-id="${CSS.escape(approvalId)}"]`)?.focus();
        }
      }
      return;
    }
    await api(endpoint, {
      method: 'POST', body: JSON.stringify({ decision, folder: selectedChatApprovalFolders.get(approvalId) || request.folder })
    });
    selectedChatApprovalFolders.delete(approvalId);
    reviewedChatApprovalDetails.delete(approvalId);
    roomRefreshPending = true;
    if (state.chatTurn) {
      const latest = await api('/api/rooms');
      const currentRoom = latest.rooms.find(item => item.id === room.id);
      if (currentRoom) {
        const freshCard = currentRoom.messages.find(message => message.chatApproval?.id === approvalId)?.chatApproval;
        if (freshCard) Object.assign(request, freshCard);
        renderRooms();
      }
    } else await applyRoomEvents();
  } catch (error) { notify(error.message); }
  finally { button.disabled = false; }
}
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  const open = document.querySelector('[data-agent-message-actions]:not([hidden])');
  if (!open) return;
  const trigger = open.__messageActionTrigger;
  closeAgentMessageActions();
  trigger?.focus({ preventScroll: true });
});

let replyTransferTools;
let replyTransferInFlight = false;
void import('/workspace-reply-transfer.mjs').then(module => {
  replyTransferTools = module;
  if (typeof state !== 'undefined' && state.data) renderRooms();
}).catch(() => {});

function remoteRoomReply(room) {
  const progress = room?.syncedReplyProgress;
  if (!progress || !['ready', 'running', 'waiting'].includes(progress.status) ||
      (room.replyChain?.requestId === progress.requestId && (room.replyChain.controlVersion || 0) >= (progress.controlVersion || 0)) ||
      room.messages.findLast(message => message.role === 'user')?.id !== progress.ownerMessageId) return null;
  return progress;
}

function chatOwnerAvatar(className, buttonClass) {
  const owner = state.data?.settings?.owner;
  const avatar = avatarMarkup({ name: owner?.displayName || 'Owner', avatarImage: owner?.avatarImage }, `${className} owner-portrait`);
  return `<button type="button" class="${buttonClass}" data-action="edit-owner" aria-haspopup="dialog" aria-label="Edit your profile" title="Edit your profile">${avatar}</button>`;
}
function startRoomEvents() {
  if (isStandaloneBrowser()) {
    if (!standaloneRoomEventsStarted) {
      standaloneRoomEventsStarted = true;
      window.addEventListener('hexigrid:room-updated', async (event) => {
        if (!state.data?.rooms?.some(room => room.id === event.detail?.roomId)) return;
        try {
          const latest = await api('/api/rooms');
          state.data.rooms = latest.rooms;
          renderRooms();
          window.dispatchEvent(new CustomEvent('hexigrid:rooms-synced'));
        } catch { /* The completed turn still returns the saved room. */ }
      });
    }
    return;
  }
  if (roomEventStream || typeof EventSource === 'undefined') return;
  const device = isHostBrowser() ? crypto.randomUUID() : '';
  roomEventStream = new EventSource('/api/rooms/events' + (device ? '?desktop=' + device : ''));
  if (device) listenForDesktopWorkbench(roomEventStream,'/api/desktop-workbench/' + device);
  const changed = () => { roomRefreshPending = true; void applyRoomEvents(); };
  roomEventStream.addEventListener('rooms-changed', changed);
  roomEventStream.addEventListener('room-assignments-changed', () => { void refreshRoomAssignments(); });
  roomEventStream.addEventListener('agent-profiles-changed', () => { void refreshAgentProfiles(); });
  roomEventStream.addEventListener('workspace-context-changed', () => { void refreshAgentProfiles(); });
  roomEventStream.addEventListener('browser-presented', () => window.HexiGridEmbeddedBrowser?.checkPresentation());
  roomEventStream.addEventListener('agent-skills-changed', () => window.dispatchEvent(new CustomEvent('hexigrid:skills-changed')));
  roomEventStream.addEventListener('agent-memory-changed', () => window.dispatchEvent(new CustomEvent('hexigrid:memory-changed')));
  let firstConnection = true;
  roomEventStream.addEventListener('open', () => {
    roomSnapshotToCheck = firstConnection && state.data?.roomSnapshot ? state.data : null;
    firstConnection = false;
    changed(); void refreshRoomAssignments(); void refreshAgentProfiles();
    // Reconcile on the first connection too: writes between initial page data
    // and stream subscription cannot be replayed by this invalidation stream.
    window.dispatchEvent(new CustomEvent('hexigrid:skills-changed'));
    window.dispatchEvent(new CustomEvent('hexigrid:memory-changed'));
  });
  if (!agentProfilesVisibilityMonitoring) {
    agentProfilesVisibilityMonitoring = true;
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && agentProfilesPending) void refreshAgentProfiles();
      if (!document.hidden && roomAssignmentsPending) void refreshRoomAssignments();
    });
  }
  window.addEventListener('pagehide', () => { roomEventStream?.close(); roomEventStream = null; clearTimeout(agentProfilesRetryTimer); agentProfilesRetryTimer = 0; clearTimeout(roomAssignmentsRetryTimer); roomAssignmentsRetryTimer = 0; }, {once:true});
}
let agentProfilesRefreshing = false;
let agentProfilesPending = false;
let agentProfilesVisibilityMonitoring = false;
let agentProfilesRetryTimer = 0;
let agentProfilesRetryDelay = 5000;
async function refreshAgentProfiles() {
  agentProfilesPending = true;
  if (agentProfilesRefreshing || !state.data) return;
  clearTimeout(agentProfilesRetryTimer);
  agentProfilesRetryTimer = 0;
  agentProfilesRefreshing = true;
  try {
    do {
      agentProfilesPending = false;
      const snapshot = state.data;
      const settings = snapshot.settings;
      const roster = await api('/api/agents?includeLinks=1');
      if (!state.data) return;
      if (agentProfilesPending || state.data !== snapshot || snapshot.settings !== settings) { agentProfilesPending = true; continue; }
      if (!Array.isArray(roster.agents) || !Array.isArray(roster.agentLinks)) { agentProfilesPending = true; return; }
      snapshot.agents = roster.agents;
      snapshot.agentLinks = roster.agentLinks;
      const guideChanged = roster.workspaceContext && roster.workspaceContext.communicationGuide?.updatedAt !== settings?.communicationGuide?.updatedAt;
      const preserveCommunication = !guideChanged || typeof updateCommunicationSaveState !== 'function' || updateCommunicationSaveState();
      if (roster.owner && typeof roster.owner === 'object' && settings) settings.owner = roster.owner;
      if (roster.workspaceContext && settings) Object.assign(settings, roster.workspaceContext);
      agentProfilesRetryDelay = 5000;
      renderAll({ preserveCommunication });
      if (guideChanged && preserveCommunication && typeof updateCommunicationSaveState === 'function') updateCommunicationSaveState();
    } while (agentProfilesPending);
  } catch { agentProfilesPending = true; }
  finally {
    agentProfilesRefreshing = false;
    if (agentProfilesPending && !document.hidden && state.data && !agentProfilesRetryTimer) {
      agentProfilesRetryTimer = setTimeout(() => { agentProfilesRetryTimer = 0; void refreshAgentProfiles(); }, agentProfilesRetryDelay);
      agentProfilesRetryDelay = Math.min(agentProfilesRetryDelay * 2, 60000);
    }
  }
}
let roomAssignmentsRefreshing = false;
let roomAssignmentsPending = false;
let roomAssignmentsRetryTimer = 0;
let roomAssignmentsRetryDelay = 5000;
async function refreshRoomAssignments() {
  roomAssignmentsPending = true;
  if (roomAssignmentsRefreshing || !state.data) return;
  clearTimeout(roomAssignmentsRetryTimer);
  roomAssignmentsRetryTimer = 0;
  roomAssignmentsRefreshing = true;
  try {
    do {
      roomAssignmentsPending = false;
      const snapshot = state.data;
      const latest = await api('/api/tasks');
      if (!state.data) return;
      if (state.data !== snapshot) { roomAssignmentsPending = true; continue; }
      if (!Array.isArray(latest.tasks)) { roomAssignmentsPending = true; return; }
      state.data.tasks = latest.tasks;
      roomAssignmentsRetryDelay = 5000;
      renderRooms();
      window.dispatchEvent(new CustomEvent('hexigrid:tasks-synced'));
    } while (roomAssignmentsPending);
  } catch { roomAssignmentsPending = true; }
  finally {
    roomAssignmentsRefreshing = false;
    if (roomAssignmentsPending && !document.hidden && state.data && !roomAssignmentsRetryTimer) {
      roomAssignmentsRetryTimer = setTimeout(() => { roomAssignmentsRetryTimer = 0; void refreshRoomAssignments(); }, roomAssignmentsRetryDelay);
      roomAssignmentsRetryDelay = Math.min(roomAssignmentsRetryDelay * 2, 60000);
    }
  }
}
function localModelStatusName(model) {
  const name = String(model?.modelMeta?.label || model?.label || model?.remoteModel || 'local model')
    .replace(/^This device\s*\/\s*/i, '')
    .replace(/-MLC$/i, '')
    .replace(/-/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return name || 'local model';
}
async function applyRoomEvents() {
  if (roomRefreshRunning || state.chatTurn || !state.data || !roomRefreshPending) return;
  roomRefreshRunning = true;
  let roomsSynced = false;
  try {
    do {
      roomRefreshPending = false;
      const workspace = state.data;
      const expected = workspace === roomSnapshotToCheck ? workspace.roomSnapshot : null;
      roomSnapshotToCheck = null;
      const latest = await api('/api/rooms', expected ? { headers:{ 'x-hexigrid-room-snapshot':expected } } : undefined);
      if (state.chatTurn) { roomRefreshPending = true; break; }
      if (state.data !== workspace) { roomRefreshPending = Boolean(state.data); continue; }
      if (expected && latest.unchanged === true) continue;
      if (!Array.isArray(latest.rooms)) throw new Error('Room refresh did not return the saved rooms.');
      workspace.rooms = latest.rooms;
      renderRooms();
      roomsSynced = true;
    } while (roomRefreshPending && !state.chatTurn);
  } catch { roomRefreshPending = true; /* Manual refresh and stream reconnect remain available. */ }
  finally {
    roomRefreshRunning = false;
    if (roomsSynced) window.dispatchEvent(new CustomEvent('hexigrid:rooms-synced'));
  }
}
function isCallTranscriptRoom(room) {
  return Boolean(room.callId) || /call transcript/i.test(`${room.name || ''} ${room.description || ''}`);
}

function renderRoomList() {
  const room = activeRoom();
  const query = document.querySelector('#roomSearch').value.trim().toLowerCase();
  const typeFilter = document.querySelector('#roomTypeFilter')?.value || 'conversations';
  const activityTime = (item) => {
    const timestamp = Date.parse(item.updatedAt || item.createdAt || '');
    return Number.isFinite(timestamp) ? timestamp : 0;
  };
  const rooms = state.data.rooms.filter(item => !item.archived).sort((left, right) => {
    const activeRoomOrder = Number(right.id === room?.id) - Number(left.id === room?.id);
    return activeRoomOrder || activityTime(right) - activityTime(left);
  });
  const typedRooms = rooms.filter(item => {
    const call = isCallTranscriptRoom(item);
    if (typeFilter === 'calls') return call;
    if (typeFilter === 'conversations') return !call || item.id === room?.id;
    if (call) return typeFilter === 'all';
    if (typeFilter === 'groups') return (Array.isArray(item.agentIds) ? item.agentIds.length : 0) > 1;
    if (typeFilter === 'direct') return (Array.isArray(item.agentIds) ? item.agentIds.length : 0) === 1;
    return true;
  });
  const matches = typedRooms.filter(item => !query || [item.name, item.description, ...(Array.isArray(item.agentIds) ? item.agentIds : []).map(id => agent(id)?.name || '')].join(' ').toLowerCase().includes(query));
  const typeNames = {
    all: ['chat', 'chats'], conversations: ['conversation', 'conversations'], direct: ['direct chat', 'direct chats'],
    groups: ['group chat', 'group chats'], calls: ['call transcript', 'call transcripts']
  };
  const listCount = document.querySelector('#roomListCount');
  if (listCount) {
    const countLabel = typeNames[typeFilter]?.[matches.length === 1 ? 0 : 1] || typeNames.all[matches.length === 1 ? 0 : 1];
    listCount.textContent = matches.length.toLocaleString();
    listCount.setAttribute('aria-label', `${matches.length} ${countLabel}`);
    listCount.title = `${matches.length} ${countLabel}`;
  }
  const roomListEmpty = query ? `No ${typeNames[typeFilter]?.[1] || typeNames.all[1]} match this search.` : ({
    all: 'No chats yet. Start a new chat to see it here.',
    conversations: 'No conversations yet. Start a direct chat or add agents to create a project group.',
    direct: 'No direct chats yet. Choose one agent for a private conversation.',
    groups: 'No group chats yet. Add multiple agents to a chat to make a project room.',
    calls: 'No call transcripts yet.'
  }[typeFilter] || 'No chats found.');
  const roomListContent = matches.map((item) => {
    const members = Array.isArray(item.agentIds) ? item.agentIds : [];
    const memberNames = members.map(id => agent(id)).filter(Boolean).map(agentListLabel);
    const memberSummary = memberNames.length
      ? `${memberNames.slice(0, 2).join(', ')}${memberNames.length > 2 ? ` +${memberNames.length - 2}` : ''}`
      : members.length ? `${members.length} agents` : 'No agents selected';
    const lastMessage = (item.messages || []).findLast(message => ['user', 'agent'].includes(message.role) && message.delivery !== 'completed-link');
    const author = lastMessage?.role === 'user' ? 'You'
      : lastMessage?.agentId && agent(lastMessage.agentId) ? agentListLabel(agent(lastMessage.agentId))
        : lastMessage?.author || 'Agent';
    const messageText = String(lastMessage?.content || '').replace(/\s+/g, ' ').trim();
    const waiting = (item.messages || []).findLast(message => message.chatApproval?.status === 'pending' &&
      Date.parse(message.chatApproval.expiresAt) > Date.now());
    const previewText = waiting ? 'Approval requested' : messageText ? `${author}: ${messageText}` : item.description || 'No messages yet';
    const previewCharacters = Array.from(String(previewText));
    const preview = previewCharacters.length > 160 ? `${previewCharacters.slice(0, 157).join('')}…` : previewText;
    const updatedAt = waiting?.createdAt || lastMessage?.createdAt || item.updatedAt || item.createdAt || '';
    const updatedMs = Date.parse(updatedAt);
    const time = Number.isFinite(updatedMs)
      ? `<time datetime="${escapeHtml(new Date(updatedMs).toISOString())}" title="${escapeHtml(new Date(updatedMs).toLocaleString())}">${escapeHtml(timeAgo(updatedAt))}</time>`
      : '';
    const current = item.id === room?.id;
    return `<button class="room-item ${current ? 'active' : ''}" data-action="select-room" data-room-id="${escapeHtml(item.id)}"${current ? ' aria-current="true"' : ''}><strong>${escapeHtml(item.name)}</strong><span class="room-item-preview">${escapeHtml(preview)}</span><span class="room-item-details"><span>${escapeHtml(memberSummary)}</span>${time}</span></button>`;
  }).join("");
  $("#roomList").innerHTML = roomListContent || `<p class="room-list-empty">${escapeHtml(roomListEmpty)}</p>`;
  const summary = document.querySelector('#roomSearchResult');
  const searchSummary = document.querySelector('.room-search summary');
  if (searchSummary) searchSummary.textContent = typeFilter === 'all' ? 'Find a chat' : `Find a chat · ${{ conversations: 'Conversations', calls: 'Calls', groups: 'Groups', direct: 'Direct' }[typeFilter] || 'Conversations'}`;
  if (summary) {
    const names = typeNames[typeFilter] || typeNames.all;
    summary.textContent = query
      ? `${matches.length} of ${typedRooms.length} ${typedRooms.length === 1 ? names[0] : names[1]}${matches.length ? '' : ' · No matches'}`
      : typeFilter === 'all' ? '' : `${matches.length} ${matches.length === 1 ? names[0] : names[1]}`;
  }
}
if (typeof document !== 'undefined') {
  document.querySelector('#roomSearch')?.addEventListener('input', () => { if (state.data) renderRoomList(); });
  document.querySelector('#roomTypeFilter')?.addEventListener('change', () => { if (state.data) renderRoomList(); });
  document.querySelector('.room-search')?.addEventListener('toggle', (event) => {
    if (event.currentTarget.open) return;
    const input = document.querySelector('#roomSearch');
    if (input?.value) { input.value = ''; if (state.data) renderRoomList(); }
  });
}
function renderRooms() {
  const room = activeRoom();
  renderChatPolicyControls();
  if (!room) mobileRoomView = 'list';
  else if (mobileRoomView === null) mobileRoomView = 'chat';
  setMobileRoomView(mobileRoomView);
  if (messageSelectionRoomId !== (room?.id || null)) {
    selectedRoomMessageIds.clear();
    messageSelectionMode = false;
    messageSelectionRoomId = room?.id || null;
    const destinationSearch = document.querySelector('#messageMoveSearch');
    if (destinationSearch) destinationSearch.value = '';
  }
  const availableMessageIds = new Set((room?.messages || []).filter(message => ['user', 'agent'].includes(message.role) && message.delivery !== 'completed-link').map(message => message.id).filter(Boolean));
  for (const selectedId of selectedRoomMessageIds) if (!availableMessageIds.has(selectedId)) selectedRoomMessageIds.delete(selectedId);
  renderRoomList();
  const archived = state.data.rooms.filter((room) => room.archived);
  $("#archivedRoomCount").textContent = archived.length;
  $("#archivedRoomList").innerHTML = archived.map((room) => `<button class="room-item" data-action="restore-room" data-room-id="${escapeHtml(room.id)}" aria-label="Restore ${escapeHtml(room.name)}"><strong>${escapeHtml(room.name)}</strong><small>Restore chat · history retained</small></button>`).join('') || '<p class="filter-note">No archived chats.</p>';
  const roomAvatarStack = document.querySelector('#roomAvatarStack');
  if (roomAvatarStack) {
    const roomAgents = (room?.agentIds || []).map(id => agent(id)).filter(Boolean);
    roomAvatarStack.innerHTML = room ? `${chatOwnerAvatar("room-head-avatar agent-avatar human", "room-head-agent-profile")}${roomAgents.slice(0, 3).map(item => `<button type="button" class="room-head-agent-profile" data-action="edit-agent" data-agent-id="${escapeHtml(item.id)}" aria-label="Open ${escapeHtml(agentListLabel(item))} profile" title="Open ${escapeHtml(agentListLabel(item))} profile">${window.HexiGridAvatarMarkup?.(item, 'room-head-avatar agent-avatar') || `<span class="room-head-avatar">${escapeHtml(initials(agentListLabel(item)))}</span>`}</button>`).join('')}${roomAgents.length > 3 ? `<span class="room-head-overflow">+${roomAgents.length - 3}</span>` : ''}` : '';
  }
  const activity = document.querySelector('#roomActivity');
  const members = document.querySelector('#roomMembers');
  const memberCount = document.querySelector('#roomMemberCount');
  const renderRoomContext = (selectedRoom) => {
    if (!activity || !members || !memberCount) return;
    if (!selectedRoom) {
      activity.innerHTML = '<p class="room-context-empty">Room activity will appear here.</p>';
      members.innerHTML = '<p class="room-context-empty">No members yet.</p>';
      memberCount.textContent = '0';
      return;
    }
    const recent = (selectedRoom.messages || []).filter(message => message.delivery !== 'completed-link').slice(-4).reverse();
    const taskActivityTime = task => Date.parse(task.updatedAt) || Date.parse(task.createdAt) || 0;
    const recentAssignments = (state.data.tasks || [])
      .filter(task => task.originRoomId === selectedRoom.id)
      .sort((a, b) => taskActivityTime(b) - taskActivityTime(a))
      .slice(0, 4);
    const taskUpdates = recentAssignments.map(task => {
      const status = ({ offered: 'Awaiting acceptance', waiting_approval: 'Awaiting approval', awaiting_review: 'Awaiting review', completed: 'Verified' })[task.status] || String(task.status || 'offered').replaceAll('_', ' ');
      const result = String(task.status === 'completed' ? task.lastOutput || '' : task.status === 'declined' ? task.declineNote || '' : task.reviewError || task.lastError || '').slice(0, 240);
      const action = task.status === 'waiting_approval'
        ? `<button type="button" class="text-button" data-task-run="${escapeHtml(task.id)}">Review &amp; run once</button>`
        : task.status === 'awaiting_review'
          ? `<button type="button" class="text-button" data-task-review="${escapeHtml(task.id)}">Run independent review</button>`
          : '';
      return `<div class="room-activity-item"><span class="activity-mark" aria-hidden="true"></span><span><strong>${escapeHtml(task.name)}</strong><small>${escapeHtml(status)}</small>${result ? `<small>${escapeHtml(result)}</small>` : ''}${action}<button type="button" class="text-button" data-action="open-room-assignment" data-assignment-id="${escapeHtml(task.id)}" aria-label="Open assignment ${escapeHtml(task.name)}">Open assignment</button></span></div>`;
    });
    activity.innerHTML = [...taskUpdates, ...recent.map(message => {
      const participant = messageAgent(message);
      const failed = isChatReplyFailure(message);
      const linkedPhase = linkedChatTurnPhase(message.linkedTurn);
      const pairedName = participant ? agentListLabel(participant) : message.author || 'Paired agent';
      const linkedActivity = ({ queued: `Message queued for ${pairedName}`, offered: `Sent to ${pairedName}’s Link`, acknowledged: `${pairedName}’s Link acknowledged`,
        expired: `Link request expired · ${pairedName}`, cancelled: `Link request cancelled · ${pairedName}`,
        abstained: `${pairedName} chose not to reply` })[linkedPhase];
      const name = message.role === 'user' ? 'You sent a message'
        : failed ? chatReplyFailureLabel(message, participant)
        : linkedActivity ? linkedActivity
        : message.chatApproval ? (participant ? `${agentListLabel(participant)} requested approval` : 'Approval requested')
        : message.role === 'agent' && participant ? `${agentListLabel(participant)} replied`
        : message.role === 'agent' ? `${message.author || 'Agent'} replied` : 'Chat notice';
      const kind = failed ? 'failed' : message.role === 'user' ? 'human' : message.role === 'system' ? 'system' : 'agent';
      return `<div class="room-activity-item"><span class="activity-mark ${kind}" aria-hidden="true"></span><span><strong>${escapeHtml(name)}</strong><small>${timeAgo(message.createdAt)}</small></span></div>`;
    })].join('') || '<p class="room-context-empty">No activity yet. Start the conversation.</p>';
    const participants = selectedRoom.agentIds.map(id => agent(id)).filter(Boolean);
    const replyStatus = selectedRoom.replyChain?.status;
    const currentAgentId = ['ready','waiting','running'].includes(replyStatus)
      ? selectedRoom.replyChain.agentIds?.[selectedRoom.replyChain.index] : null;
    const pendingLinks = new Map();
    for (const message of selectedRoom.messages) {
      if (pendingLinkedChatTurn(message.linkedTurn)) pendingLinks.set(message.agentId, linkedChatTurnPhase(message.linkedTurn));
    }
    memberCount.textContent = String(participants.length + 1);
    members.innerHTML = `<div class="room-member">${chatOwnerAvatar("room-member-avatar agent-avatar human-avatar", "room-member-profile")}<span class="room-member-details"><span class="room-member-name">You</span></span><small class="room-member-status">Here</small></div>` + participants.map(item => {
      const linked = isLinkedRoomAgent(item);
      const responderState = item.id === currentAgentId ? ({ running: 'Working', waiting: 'Waiting', ready: 'Queued' })[replyStatus] : '';
      const waitingApproval = selectedRoom.messages.some(message => message.agentId === item.id &&
        message.chatApproval?.status === 'pending' && Date.parse(message.chatApproval.expiresAt) > Date.now());
      const outcome = ({ skipped: 'No reply', 'timed-out': 'Reply timed out', failed: 'Reply failed' })[selectedRoom.replyChain?.responseOutcomes?.[item.id]];
      const specialties = Array.isArray(item.specialties) ? item.specialties.filter(value => typeof value === 'string' && value.trim()) : [];
      const focus = `${specialties.slice(0, 2).join(' · ')}${specialties.length > 2 ? ` +${specialties.length - 2}` : ''}`;
      const activityLabel = responderState === 'Working' ? ({ generating: 'Generating reply', command: 'Running a command',
        mcp: 'Using a tool', editing: 'Editing files', reading: 'Checking files' })[selectedRoom.replyChain.currentActivity] : '';
      const standing = agentRosterConnectionState(item);
      const waitingTurn = responderState === 'Waiting' && selectedRoom.replyChain.currentLinkedEventId
        ? selectedRoom.messages.find(message => message.linkedTurn?.eventId === selectedRoom.replyChain.currentLinkedEventId)?.linkedTurn : null;
      const linkPhase = responderState === 'Waiting' ? linkedChatTurnPhase(waitingTurn) : pendingLinks.get(item.id);
      const linkStatus = linked && ({ queued: 'Waiting for Link', offered: 'Awaiting reply', acknowledged: 'Awaiting reply' })[linkPhase];
      const status = activityLabel || (responderState === 'Working' && responderState) || (waitingApproval && 'Needs approval')
        || linkStatus || responderState || outcome || standing.label;
      const statusClass = responderState ? ` is-${responderState.toLowerCase()}` : linkStatus ? ' is-waiting'
        : waitingApproval || outcome || standing.health !== 'ready' ? ' is-attention' : linked ? ' is-paired' : '';
      const label = agentListLabel(item);
      const focusContent = specialties.length
        ? `<small class="room-member-focus" title="${escapeHtml(specialties.join(', '))}">${escapeHtml(focus)}</small>`
        : `<button type="button" class="room-member-focus-edit" data-action="edit-agent" data-agent-id="${escapeHtml(item.id)}" aria-label="Set specialties for ${escapeHtml(label)}">Set specialties</button>`;
      return `<div class="room-member"><button type="button" class="room-member-profile" data-action="edit-agent" data-agent-id="${escapeHtml(item.id)}" aria-label="Open ${escapeHtml(label)} profile" title="Open ${escapeHtml(label)} profile">${window.HexiGridAvatarMarkup?.(item, 'room-member-avatar agent-avatar') || `<span class="room-member-avatar">${escapeHtml(initials(label))}</span>`}</button><span class="room-member-details"><span class="room-member-name">${escapeHtml(label)}</span>${focusContent}</span><small class="room-member-status${statusClass}">${escapeHtml(status)}</small><button type="button" class="room-member-remove" data-action="remove-room-agent" data-agent-id="${escapeHtml(item.id)}" aria-label="Remove ${escapeHtml(label)} from this chat" title="Remove ${escapeHtml(label)} from this chat"><span data-icon="remove" aria-hidden="true"></span></button></div>`;
    }).join('') || '<p class="room-context-empty">Choose responders for this room.</p>';
  };
  renderRoomContext(room);
  const input = $("#chatInput");
  if (roomComposerId !== (room?.id || null)) {
    if (roomComposerId) roomComposerDrafts.set(roomComposerId, input.value);
    roomComposerId = room?.id || null;
    input.value = roomComposerDrafts.get(roomComposerId) || '';
  }
  const send = $("#chatForm button[type='submit']");
  const addResponders = $('#chatAddResponders');
  const composerFoot = $('#chatForm .composer-foot');
  const rename = document.querySelector(".chat-head [data-action='rename-room']");
  const projectButton = document.querySelector('#roomMemoryProjectButton');
  if (projectButton) projectButton.hidden = !room || state.data.bridge?.roomProjectMemory !== true;
  const archive = document.querySelector(".chat-head [data-action='archive-room']");
  const selectionToggle = document.querySelector('#roomMessageSelectionToggle');
  rename.hidden = archive.hidden = !room;
  selectionToggle.disabled = !room || !room.messages.some(message => ['user', 'agent'].includes(message.role) && message.id && message.delivery !== 'completed-link');
  const chainBusy = ['ready','waiting','running'].includes(room?.replyChain?.status);
  const busy = Boolean(state.chatTurn) || chainBusy;
  const replyingHere = state.chatTurn?.roomId === room?.id || chainBusy;
  const stop = $('#chatStop');
  const moveReply = $('#chatReplyTransfer');
  const resumeControls = $('#roomResumeControls');
  const resumeChoice = $('#chatResumeChoice');
  const resumeButton = $('#chatResumeButton');
  const pendingLinked = room?.messages?.some(message => pendingLinkedChatTurn(message.linkedTurn));
  const stoppingHere = Boolean(room && state.chatTurn?.roomId === room.id && state.chatTurn.stopping);
  const syncedReply = remoteRoomReply(room);
  const remoteStop = !replyingHere && !pendingLinked && syncedReply?.controlId && state.data.settings?.sync?.workspaceAgentProfilesEnabled === true;
  const remoteStopPending = remoteStop && room.syncedReplyStop?.requestId === syncedReply.requestId && room.syncedReplyStop.controlId === syncedReply.controlId;
  const canMove = !replyingHere && !pendingLinked && (isHostBrowser() || isStandaloneBrowser()) && state.data.settings?.sync?.workspaceAgentProfilesEnabled === true;
  const transfer = canMove && replyTransferTools?.readyReplyTransfer(room, room?.localReplyTransferId);
  const requestPending = Boolean(canMove && syncedReply?.canTransfer &&
    replyTransferTools?.replyTransferRequestIsCurrent(syncedReply, room.syncedReplyTransferRequest) &&
    room.localReplyTransferId === room.syncedReplyTransferRequest.transferId);
  const transferWaiting = replyTransferTools?.transferredReplyIsWaiting(room);
  if (moveReply) {
    moveReply.hidden = !(transfer || (canMove && syncedReply?.canTransfer && !remoteStopPending));
    moveReply.disabled = replyTransferInFlight || requestPending;
    moveReply.textContent = transfer ? 'Continue here' : requestPending ? 'Handoff requested' : 'Move replies here';
  }
  stop.hidden = !(room && state.chatTurn?.roomId === room.id && state.chatTurn.saved) && !chainBusy && !pendingLinked && !remoteStop;
  stop.disabled = stoppingHere || Boolean(remoteStopPending);
  stop.textContent = stoppingHere ? 'Stopping…' : remoteStopPending ? 'Stop requested' : remoteStop ? 'Stop on other device' : 'Stop reply';
  const interrupted = room?.replyChain?.status === 'interrupted';
  const uncertainAgentId = interrupted ? room.replyChain.interruptedAgentId : null;
  const retryOption = resumeChoice?.querySelector('option[value="retry"]');
  resumeControls.hidden = !interrupted;
  if (retryOption) {
    retryOption.hidden = !uncertainAgentId;
    retryOption.disabled = !uncertainAgentId;
    retryOption.textContent = uncertainAgentId
      ? `Retry ${agent(uncertainAgentId)?.name || 'uncertain agent'} (may repeat request)`
      : 'Retry uncertain agent (may repeat request)';
  }
  resumeChoice.hidden = !uncertainAgentId;
  resumeButton.textContent = uncertainAgentId ? 'Resume reply' : 'Continue replies';
  archive.disabled = !room || replyingHere || Boolean(syncedReply) || Boolean(transferWaiting);
  if (!room) {
    $("#roomTitle").textContent = "No chat yet";
    $("#roomDescription").textContent = "Create a chat, then choose who joins.";
    $("#participantChips").innerHTML = '<div class="participant-empty"><span>Add an agent to start a conversation.</span><button type="button" class="text-button" data-action="open-add-agent">Add an agent</button></div>';
    $("#roomResponderSummary").textContent = 'No room selected';
    $("#messageList").innerHTML = '<div class="empty-state"><strong>Your chats will appear here</strong><p>Choose New chat to start a conversation.</p></div>';
    $("#composerHint").textContent = "Create a room first.";
    addResponders.hidden = true;
    composerFoot.classList.remove('composer-needs-responders');
    input.disabled = true;
    send.disabled = true;
    rename.disabled = true;
    const list = $('#messageList');
    $('#chatReplyAnnouncement').textContent = '';
    list.dataset.roomId = '';
    list.dataset.lastMessageId = '';
    list.dataset.lastReplyFailureId = '';
    unreadRoomId = null;
    unreadRoomMessageCount = 0;
    updateMessageJumpButton();
    updateMessageSelectionToolbar(null);
    return;
  }
  input.disabled = replyingHere;
  send.disabled = busy || !room.agentIds.length || Boolean(syncedReply) || Boolean(transferWaiting);
  addResponders.hidden = room.agentIds.length > 0;
  composerFoot.classList.toggle('composer-needs-responders', room.agentIds.length === 0);
  rename.disabled = false;
  $("#roomTitle").textContent = room.name;
  $("#roomDescription").textContent = room.memoryProjectId
    ? [room.description, `Memory project · ${room.memoryProjectId}`].filter(Boolean).join(' · ')
    : room.description || 'HexiGrid conversation';
  $("#participantChips").innerHTML = state.data.agents.map((item) => {
    const name = agentListLabel(item);
    const standing = agentRosterConnectionState(item);
    const specialties = Array.isArray(item.specialties) ? item.specialties.filter(value => typeof value === 'string' && value.trim()) : [];
    const specialtySummary = specialties.length
      ? `${specialties.slice(0, 2).join(' · ')}${specialties.length > 2 ? ` +${specialties.length - 2}` : ''}`
      : 'Specialties not set';
    const detail = standing.health === 'ready' ? specialtySummary : standing.label;
    return `<label class="participant-chip ${room.agentIds.includes(item.id) ? "selected" : ""}" title="${escapeHtml(`${name} · ${specialtySummary} · ${standing.label}`)}"><input type="checkbox" data-agent-toggle="${escapeHtml(item.id)}" ${room.agentIds.includes(item.id) ? "checked" : ""} />${window.HexiGridAvatarMarkup?.(item, 'participant-chip-avatar agent-avatar') || colorTile(item.color, "agent-color-dot")}<span class="participant-chip-copy"><span class="participant-chip-name">${escapeHtml(name)}</span><small class="participant-chip-specialties">${escapeHtml(detail)}</small></span></label>`;
  }).join("") || '<div class="participant-empty"><span>Add an agent to start a conversation.</span><button type="button" class="text-button" data-action="open-add-agent">Add an agent</button></div>';
  const responderNames = room.agentIds.map((id) => agent(id)).filter(Boolean).map(agentListLabel);
  $("#chatInput").placeholder = responderNames.length ? "Message " + responderNames.slice(0, 2).join(" and ") + (responderNames.length > 2 ? " and " + (responderNames.length - 2) + " more" : "") + "…" : "Message the selected agents…";
  $("#roomResponderSummary").textContent = responderNames.length
    ? `${responderNames.length} ${responderNames.length === 1 ? 'agent' : 'agents'} · Manage`
    : 'None selected';
  $("#composerHint").textContent = busy ? (replyingHere ? (state.chatTurn?.stopping ? 'Stopping the reply…' : state.chatTurn?.localProgress || (state.chatTurn?.waitingFor ? `Waiting for ${state.chatTurn.waitingFor} before the next responder…` : 'The selected agents are responding…')) : 'A reply is running in another room. Stop it or wait before sending.') : room.agentIds.length ? '' : "Choose one or more agents to start this chat.";
  if (chainBusy && !state.chatTurn) {
    const responder=agent(room.replyChain.agentIds[room.replyChain.index]);
    const linkedTurn = room.replyChain.currentLinkedEventId && room.messages.find(message => message.linkedTurn?.eventId === room.replyChain.currentLinkedEventId)?.linkedTurn;
    const waitingName = responder?.name || 'the paired agent';
    $("#composerHint").textContent = room.replyChain.status==='waiting'
      ? ['offered', 'acknowledged'].includes(linkedChatTurnPhase(linkedTurn)) ? `Waiting for a reply from ${waitingName}…` : `Waiting for ${waitingName}’s Link to check in…`
      : 'HexiGrid is continuing the saved responder sequence.';
  } else if (!busy && room.replyChain?.error) $("#composerHint").textContent=room.replyChain.error;
  else if (!busy && room.replyChain?.stopReason === 'responders-unavailable') {
    $("#composerHint").textContent = 'Discussion paused before all responders finished.';
  } else if (!busy && room.replyChain?.stopReason === 'unresolved-handoff') {
    $("#composerHint").textContent = 'A peer question is still open.';
  }
  if (!busy && roomComposerRecoveryHints.has(room.id)) $("#composerHint").textContent = roomComposerRecoveryHints.get(room.id);
  if (!busy && !roomComposerRecoveryHints.has(room.id) && syncedReply) {
    const responder = agent(syncedReply.currentAgentId);
    $("#composerHint").textContent = remoteStopPending ? 'Stop requested. Waiting for the other device to confirm.'
      : responder ? `Another device last reported ${responder.name} was replying.` : 'Another device last reported this reply was in progress.';
  }
  if (requestPending) $('#composerHint').textContent = 'The current reply can finish on the phone before the remaining agents move here.';
  if (transferWaiting) $('#composerHint').textContent = transfer ? 'Ready to continue on this device.' : 'Ready to continue on the requested device.';
  let previousDayKey = '';
  let previousConversationMessage = null;
  const messageMarkup = [];
  const roomMessages = (room.messages || []).filter(message => message.delivery !== 'completed-link');
  const visibleCount = Math.min(roomMessages.length, roomMessageVisibleCounts.get(room.id) || ROOM_MESSAGE_PAGE_SIZE);
  const visibleMessages = roomMessages.slice(-visibleCount);
  for (const message of visibleMessages) {
    const timestamp = new Date(message.createdAt || '');
    const timestampValue = timestamp.getTime();
    const hasTimestamp = Number.isFinite(timestampValue);
    const dayKey = hasTimestamp
      ? `${timestamp.getFullYear()}-${String(timestamp.getMonth() + 1).padStart(2, '0')}-${String(timestamp.getDate()).padStart(2, '0')}`
      : '';
    if (dayKey && dayKey !== previousDayKey) {
      const today = new Date();
      const yesterday = new Date(today);
      yesterday.setDate(yesterday.getDate() - 1);
      const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
      const yesterdayKey = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`;
      const dayLabel = dayKey === todayKey ? 'Today' : dayKey === yesterdayKey ? 'Yesterday' : new Intl.DateTimeFormat(undefined, {
        month: 'long', day: 'numeric', ...(timestamp.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' })
      }).format(timestamp);
      messageMarkup.push(`<div class="message-day-divider" role="separator" aria-label="${escapeHtml(dayLabel)}"><span>${escapeHtml(dayLabel)}</span></div>`);
      previousDayKey = dayKey;
      previousConversationMessage = null;
    }
    const systemNotice = message.role === 'system';
    const failed = isChatReplyFailure(message);
    const subject = messageAgent(message);
    const participant = systemNotice ? null : subject;
    const speakerName = message.role === 'user' ? (state.data?.settings?.owner?.displayName || 'You')
      : failed ? chatReplyFailureLabel(message, subject)
      : systemNotice ? 'HexiGrid' : participant ? agentListLabel(participant) : message.author || 'Agent';
    const speakerKey = message.role === 'user' ? 'owner' : participant?.id ? `agent:${participant.id}` : `${message.role}:${speakerName}`;
    const isConversationMessage = ['user', 'agent'].includes(message.role);
    const messageContinuation = isConversationMessage && hasTimestamp && previousConversationMessage?.role === message.role
      && previousConversationMessage.speakerKey === speakerKey && previousConversationMessage.dayKey === dayKey
      && timestampValue >= previousConversationMessage.timestamp && timestampValue - previousConversationMessage.timestamp <= 5 * 60 * 1000;
    const speakerColor = participant ? safeAgentColor(participant.color) : '';
    const avatar = participant
      ? `<button type="button" class="message-avatar-action" data-action="open-agent-message-actions" data-agent-id="${escapeHtml(participant.id)}" data-room-id="${escapeHtml(room.id)}" aria-haspopup="dialog" aria-expanded="false" aria-label="Actions for ${escapeHtml(agentListLabel(participant))}">${window.HexiGridAvatarMarkup?.(participant, 'message-avatar agent-avatar') || `<span class="message-avatar agent-avatar">${colorTile(participant.color)}<span class="avatar-initials">${escapeHtml(initials(agentListLabel(participant)))}</span></span>`}</button>`
      : message.role === 'user'
        ? chatOwnerAvatar('message-avatar agent-avatar', 'message-avatar-action')
        : systemNotice ? '' : `<div class="message-avatar">${escapeHtml(initials(speakerName))}</div>`;
    const delivery = message.handoffOrigin === 'owner' ? ' · OWNER QUESTION · RELAYED BY HEXIGRID'
      : message.delivery === 'signed-link' ? ' · EXTERNAL AGENT · SIGNED LINK' : message.delivery === 'ilands-email' ? ' · EMAIL REPLY' : message.role === 'agent' && message.delivery === 'local-only' ?
      (isLinkedRoomAgent(participant) ? ' · LOCAL PROFILE REPLY · NOT EXTERNAL AGENT' : '') : '';
    const linkedPhase = linkedChatTurnPhase(message.linkedTurn);
    const pending = pendingLinkedChatTurn(message.linkedTurn) ? `<div class="room-delivery-actions"><button type="button" class="ghost-button" data-action="refresh-room">Check for reply</button><button type="button" class="ghost-button" data-action="cancel-linked-reply" data-request-id="${escapeHtml(message.linkedTurn.requestId)}">Cancel request</button></div>` : '';
    const selectable = ['user', 'agent'].includes(message.role) && Boolean(message.id) && message.linkedTurn?.status !== 'queued';
    const checked = selectable && selectedRoomMessageIds.has(message.id);
    const exactTime = hasTimestamp ? timestamp.toLocaleString() : timeAgo(message.createdAt);
    const timeVerb = systemNotice ? 'Recorded' : 'Sent';
    const timeMarkup = hasTimestamp
      ? `<time datetime="${timestamp.toISOString()}" title="${escapeHtml(exactTime)}" aria-label="${timeVerb} ${escapeHtml(exactTime)}">${escapeHtml(timeAgo(message.createdAt))}</time>`
      : `<span>${escapeHtml(timeAgo(message.createdAt))}</span>`;
    const accessibleSpeaker = message.role === 'user' ? 'Your message' : systemNotice ? (failed ? speakerName : 'HexiGrid chat notice') : `${speakerName}'s message`;
    const continuationLabel = messageContinuation ? ', continued message from the same speaker' : '';
    const agentActions = participant ? `<div class="agent-message-actions" data-agent-message-actions hidden role="dialog" aria-label="Actions for ${escapeHtml(speakerName)}"><strong>${escapeHtml(speakerName)}</strong><fieldset><legend>Keep call transcript in</legend><label><input type="radio" name="call-transcript-${escapeHtml(message.id || participant.id)}" value="this-chat" checked> This chat</label><label><input type="radio" name="call-transcript-${escapeHtml(message.id || participant.id)}" value="new-chat"> A new call chat</label></fieldset><div class="agent-message-actions__buttons"><button type="button" class="primary-button" data-action="call-agent-from-message" data-agent-id="${escapeHtml(participant.id)}" data-room-id="${escapeHtml(room.id)}">Call</button><button type="button" class="secondary-button" data-action="message-agent-individually" data-agent-id="${escapeHtml(participant.id)}">Message</button><button type="button" class="ghost-button" data-action="profile-agent-from-message" data-agent-id="${escapeHtml(participant.id)}">Profile</button></div></div>` : '';
    const notice = linkedPhase === 'acknowledged' ? 'The Link acknowledged this request. Waiting for the agent’s reply.'
      : linkedPhase === 'offered' ? 'Sent to the paired Link. Waiting for the agent’s reply.'
      : linkedPhase === 'expired' && message.linkedTurn?.status === 'queued' ? 'This request expired. Send a new message to ask again.' : message.content;
    const profileAction = systemNotice ? { content: notice, button: '' } : chatProfileAction(message, participant, room);
    const memoryReview = message.localMemoryProposalId ? '<button type="button" class="text-button" data-view-target="memory">Review memory proposals</button>' : '';
    messageMarkup.push(`<article class="message ${message.role}${failed ? ' reply-failed' : ''}${messageContinuation ? ' message-continuation' : ''}${message.linkedTurn ? ' link-status' : ''}${checked ? ' selected-for-organization' : ''}" aria-label="${escapeHtml(`${accessibleSpeaker}${continuationLabel}, ${timeVerb.toLowerCase()} ${exactTime}`)}"${message.id ? ` data-message-id="${escapeHtml(message.id)}"` : ''}>${selectable ? `<label class="message-select-control"${messageSelectionMode ? '' : ' hidden'}><input type="checkbox" data-message-select="${escapeHtml(message.id)}" aria-label="Select ${escapeHtml(message.role === 'user' ? 'your' : speakerName)} message" ${checked ? 'checked' : ''}><span aria-hidden="true"></span></label>` : ''}${avatar}${agentActions}<div class="message-body"><div class="message-meta"><span>${escapeHtml(speakerName)}</span>${timeMarkup}${delivery ? `<span class="room-delivery-badge${message.delivery === 'signed-link' ? ' verified' : ''}">${delivery.slice(3)}</span>` : ''}</div><div class="message-content">${window.HexiGridDimensions?.renderMessage(profileAction.content, message.role) ?? escapeHtml(profileAction.content)}</div>${profileAction.button}${memoryReview}${pending}${renderChatApproval(message.chatApproval)}</div></article>`);
    previousConversationMessage = isConversationMessage && hasTimestamp ? { role: message.role, speakerKey, dayKey, timestamp: timestampValue } : null;
  }
  if (roomMessages.length > visibleMessages.length) {
    const remaining = roomMessages.length - visibleMessages.length;
    const batch = Math.min(ROOM_MESSAGE_PAGE_SIZE, remaining);
    messageMarkup.unshift(`<div class="message-history-pagination"><button type="button" class="ghost-button" data-action="load-older-messages" data-room-id="${escapeHtml(room.id)}">Load ${batch} older messages · ${remaining} earlier</button></div>`);
  }
  const selectableMessages = messageMarkup.join('') || `<div class="empty-state">No messages yet. Start the room.</div>`;
  const list = $("#messageList");
  const renderedRoomId = room?.id || '';
  const roomChanged = list.dataset.roomId !== renderedRoomId;
  if (roomChanged) {
    window.HexiGridDimensions?.roomChanged(renderedRoomId);
    window.HexiGridEmbeddedBrowser?.roomChanged(renderedRoomId);
  }
  const wasNearBottom = roomChanged || list.scrollHeight === 0 || list.scrollHeight - list.scrollTop - list.clientHeight <= 64;
  const previousLastMessageId = list.dataset.lastMessageId || '';
  const savedConversationMessages = (room?.messages || []).filter(message => ['user', 'agent'].includes(message.role) && message.delivery !== 'completed-link' && message.id);
  const latestConversationMessage = savedConversationMessages.at(-1);
  const previousMessageIndex = previousLastMessageId ? savedConversationMessages.findIndex(message => message.id === previousLastMessageId) : -1;
  const latestMessageIndex = latestConversationMessage ? savedConversationMessages.length - 1 : -1;
  const appendedConversationMessage = !roomChanged && previousLastMessageId && latestConversationMessage?.id !== previousLastMessageId
    && previousMessageIndex >= 0 && latestMessageIndex > previousMessageIndex;
  const announcement = $('#chatReplyAnnouncement');
  const latestFailure = roomMessages.findLast(isChatReplyFailure);
  const failureArrived = !roomChanged && latestFailure?.id && latestFailure.id !== list.dataset.lastReplyFailureId;
  let announcementText = '';
  if (roomChanged) announcement.textContent = '';
  else if (appendedConversationMessage || (!previousLastMessageId && latestConversationMessage)) {
    const newReplies = savedConversationMessages.slice(previousMessageIndex + 1).filter(message => message.role === 'agent');
    if (newReplies.length) {
      const latest = newReplies.at(-1);
      const responder = agent(latest.agentId);
      const name = responder ? agentListLabel(responder) : latest.author || 'an agent';
      const replyNumber = savedConversationMessages.filter(message => message.role === 'agent').length;
      announcementText = newReplies.length === 1
        ? `Reply ${replyNumber} is available from ${name}.`
        : `${newReplies.length} new replies. Reply ${replyNumber} is from ${name}.`;
    }
  }
  if (failureArrived) announcementText = `${announcementText} ${chatReplyFailureLabel(latestFailure, messageAgent(latestFailure))}.`.trim();
  if (announcementText) announcement.textContent = announcementText;
  if (roomChanged) {
    unreadRoomId = renderedRoomId || null;
    unreadRoomMessageCount = 0;
  } else if (appendedConversationMessage && !wasNearBottom) {
    if (unreadRoomId !== renderedRoomId) { unreadRoomId = renderedRoomId; unreadRoomMessageCount = 0; }
    unreadRoomMessageCount += latestMessageIndex - previousMessageIndex;
  } else if (wasNearBottom) unreadRoomMessageCount = 0;
  list.classList.toggle('selection-mode', messageSelectionMode);
  closeAgentMessageActions();
  list.innerHTML = selectableMessages;
  for (const pending of unsavedLocalReplies.values()) {
    if (pending.roomId !== room.id) continue;
    list.innerHTML += `<div class="message system"><div class="message-body"><div class="message-meta">Local reply · save not confirmed</div><div class="message-content">${escapeHtml(pending.body.content || pending.body.error)}</div><p>This reply is kept in this tab. Keep it open until saving succeeds.</p><button type="button" class="ghost-button" data-action="save-local-reply" data-reply-id="${escapeHtml(pending.body.replyId)}" ${pending.saving ? 'disabled' : ''}>${pending.saving ? 'Saving…' : 'Retry save'}</button></div></div>`;
  }
  if (roomChanged || wasNearBottom) list.scrollTop = list.scrollHeight;
  list.dataset.roomId = renderedRoomId;
  list.dataset.lastMessageId = latestConversationMessage?.id || '';
  list.dataset.lastReplyFailureId = latestFailure?.id || '';
  if (appendedConversationMessage && wasNearBottom && latestConversationMessage?.id) {
    const row = list.querySelector(`[data-message-id="${CSS.escape(latestConversationMessage.id)}"]`);
    row?.classList.add('is-entering');
    row?.addEventListener('animationend', () => row.classList.remove('is-entering'), { once: true });
  }
  updateMessageJumpButton();
  updateMessageSelectionToolbar(room);
}

function updateMessageSelectionToolbar(room = activeRoom()) {
  const toolbar = document.querySelector('#messageSelectionToolbar');
  if (!toolbar) return;
  const toggle = document.querySelector('#roomMessageSelectionToggle');
  const count = selectedRoomMessageIds.size;
  toolbar.hidden = !messageSelectionMode;
  toggle?.setAttribute('aria-pressed', String(messageSelectionMode));
  if (toggle) {
    toggle.textContent = messageSelectionMode ? 'Done' : 'Select';
    toggle.setAttribute('aria-label', messageSelectionMode ? 'Finish selecting messages' : 'Select messages to organize');
  }
  const countLabel = document.querySelector('#messageSelectionCount');
  if (countLabel) countLabel.textContent = `${count} / ${MAX_ORGANIZED_ROOM_MESSAGES} selected`;
  const hint = document.querySelector('#messageSelectionHint');
  const toolbarAtLimit = count >= MAX_ORGANIZED_ROOM_MESSAGES;
  toolbar?.classList.toggle('at-selection-limit', toolbarAtLimit);
  if (hint) {
    hint.textContent = toolbarAtLimit
      ? 'Selection limit reached. Deselect one message to choose another.'
      : count
        ? `${MAX_ORGANIZED_ROOM_MESSAGES - count} more available. Messages keep their original order.`
        : 'Select up to 100 saved messages. Copy keeps them here; move removes them.';
  }
  document.querySelectorAll('#messageList [data-message-select]').forEach((input) => {
    const selected = selectedRoomMessageIds.has(input.dataset.messageSelect);
    input.disabled = messageSelectionMode && toolbarAtLimit && !selected;
    input.setAttribute('aria-disabled', String(input.disabled));
    input.title = input.disabled ? 'Selection limit reached. Deselect a message first.' : '';
  });
  const destination = document.querySelector('#messageMoveDestination');
  const destinationSearch = document.querySelector('#messageMoveSearch');
  if (destination && room) {
    const previous = destination.value;
    const destinationQuery = String(destinationSearch?.value || '').trim().toLocaleLowerCase();
    const roomActivityTime = (item) => {
      const lastMessage = [...(item.messages || [])].reverse().find(message => ['user', 'agent'].includes(message.role) && message.delivery !== 'completed-link');
      for (const value of [lastMessage?.createdAt, item.updatedAt, item.createdAt]) {
        const timestamp = Date.parse(value || '');
        if (Number.isFinite(timestamp)) return timestamp;
      }
      return 0;
    };
    const rooms = state.data.rooms.filter(item => !item.archived && item.id !== room.id)
      .sort((left, right) => roomActivityTime(right) - roomActivityTime(left));
    const destinationLabels = rooms.map(item => {
      const name = String(item.name || 'Untitled chat');
      const nameKey = name.toLocaleLowerCase();
      const members = (Array.isArray(item.agentIds) ? item.agentIds : []).map(id => agent(id)).filter(Boolean).map(agentListLabel);
      const distinctMembers = members.filter(member => !nameKey.includes(String(member).toLocaleLowerCase()));
      const memberSummary = distinctMembers.length
        ? `${distinctMembers.slice(0, 2).join(', ')}${distinctMembers.length > 2 ? ` +${distinctMembers.length - 2}` : ''}`
        : '';
      const timestamp = roomActivityTime(item);
      const activity = timestamp
        ? new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(timestamp)
        : 'No activity time';
      const count = (item.messages || []).filter(message => ['user', 'agent'].includes(message.role) && message.delivery !== 'completed-link').length;
      const details = [memberSummary, activity, `${count} ${count === 1 ? 'message' : 'messages'}`].filter(Boolean);
      return { id: item.id, name, search: [name, ...members, activity, `${count} messages`].join(' ').toLocaleLowerCase(), base: [name, ...details].join(' · ') };
    }).filter(item => !destinationQuery || item.search.includes(destinationQuery));
    const labelTotals = new Map();
    for (const item of destinationLabels) labelTotals.set(item.base, (labelTotals.get(item.base) || 0) + 1);
    const labelIndexes = new Map();
    const options = destinationLabels.map(item => {
      const index = (labelIndexes.get(item.base) || 0) + 1;
      labelIndexes.set(item.base, index);
      const suffix = labelTotals.get(item.base) > 1 ? ` · Chat ${index} of ${labelTotals.get(item.base)}` : '';
      return `<option value="${escapeHtml(item.id)}">${escapeHtml(item.base + suffix)}</option>`;
    });
    destination.innerHTML = `<option value="">Choose a conversation</option>${options.join('')}`;
    if (rooms.some(item => item.id === previous)) destination.value = previous;
    destination.disabled = !rooms.length;
    if (!rooms.length) destination.options[0].textContent = 'No other chats yet';
    else if (!options.length) destination.options[0].textContent = 'No chats match that filter';
  }
  const fork = toolbar.querySelector('[data-action="fork-selected-messages"]');
  const moveNew = toolbar.querySelector('[data-action="move-selected-new-chat"]');
  const move = toolbar.querySelector('[data-action="move-selected-messages"]');
  if (fork) fork.disabled = count === 0;
  if (moveNew) moveNew.disabled = count === 0;
  if (move) move.disabled = count === 0 || !destination?.value;
}

function toggleMessageSelectionMode() {
  messageSelectionMode = !messageSelectionMode;
  selectedRoomMessageIds.clear();
  renderRooms();
  if (messageSelectionMode) document.querySelector('#messageSelectionToolbar')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function setSelectedRoomMessage(messageId, selected) {
  if (selected && selectedRoomMessageIds.size >= MAX_ORGANIZED_ROOM_MESSAGES) {
    const checkbox = document.querySelector(`[data-message-select="${CSS.escape(messageId)}"]`);
    if (checkbox) checkbox.checked = false;
    updateMessageSelectionToolbar();
    return;
  }
  if (selected) selectedRoomMessageIds.add(messageId);
  else selectedRoomMessageIds.delete(messageId);
  const row = document.querySelector(`[data-message-select="${CSS.escape(messageId)}"]`)?.closest('.message');
  row?.classList.toggle('selected-for-organization', selected);
  updateMessageSelectionToolbar();
}

async function organizeSelectedRoomMessages(mode) {
  const source = activeRoom();
  const messageIds = [...selectedRoomMessageIds];
  if (!source || !messageIds.length) return;
  let body;
  if (mode === 'fork' || mode === 'move-new') {
    const name = await userInput(mode === 'fork' ? 'Copy selected messages' : 'Move selected messages to a new chat', 'New chat name', `${source.name} · topic`);
    if (!name?.trim()) return;
    body = { mode, messageIds, name: name.trim() };
    if (mode === 'move-new' && !await userConfirm('Move these messages?', `${messageIds.length} selected ${messageIds.length === 1 ? 'message will' : 'messages will'} be removed from “${source.name}” and placed in “${name.trim()}”. The new chat keeps this room’s selected agents.`, 'Move to new chat')) return;
  } else {
    const destinationId = document.querySelector('#messageMoveDestination')?.value;
    const destination = state.data.rooms.find(item => item.id === destinationId && !item.archived);
    if (!destination) { notify('Choose an active destination chat.', true); return; }
    const selectedMessages = source.messages.filter(message => messageIds.includes(message.id));
    const selectedAgentIds = new Set(selectedMessages.map(message => messageAgent(message)?.id || message.agentId).filter(Boolean));
    const destinationAgentIds = new Set(Array.isArray(destination.agentIds) ? destination.agentIds : []);
    const notInDestination = [...selectedAgentIds].filter(agentId => !destinationAgentIds.has(agentId)).map(agentId => agent(agentId)).filter(Boolean);
    const participantWarning = notInDestination.length
      ? ` ${notInDestination.map(agentListLabel).join(', ')} ${notInDestination.length === 1 ? 'is' : 'are'} not a participant in “${destination.name}”. Their moved messages will stay visible, but they will not receive future prompts there unless you add them in Responders.`
      : '';
    if (!await userConfirm('Move these messages?', `${messageIds.length} selected ${messageIds.length === 1 ? 'message will' : 'messages will'} be removed from “${source.name}” and added to “${destination.name}”. The destination keeps its existing members and instructions.${participantWarning}`, 'Move messages')) return;
    body = { mode, messageIds, destinationRoomId: destination.id };
  }
  try {
    const result = await api(`/api/rooms/${encodeURIComponent(source.id)}/messages/organize`, { method: 'POST', body: JSON.stringify(body) });
    Object.assign(source, result.sourceRoom);
    if (result.createdRoom) state.data.rooms.push(result.createdRoom);
    else {
      const destination = state.data.rooms.find(item => item.id === result.destinationRoom.id);
      if (destination) Object.assign(destination, result.destinationRoom);
    }
    selectedRoomMessageIds.clear();
    messageSelectionMode = false;
    state.activeRoomId = result.destinationRoom.id;
    setMobileRoomView('chat');
    renderAll();
    showView('room');
    notify(mode === 'fork' ? `New chat created with ${result.organizedCount} messages.` : `${result.organizedCount} messages moved.`);
  } catch (error) { notify(error.message, true); }
}

async function saveLocalReply(replyId) {
  const pending = unsavedLocalReplies.get(replyId);
  if (!pending || pending.saving || state.chatTurn) return;
  pending.saving = true;
  renderRooms();
  try {
    const result = await api(`/api/rooms/${encodeURIComponent(pending.roomId)}/messages/browser`, { method: 'POST', body: JSON.stringify(pending.body) });
    const room = state.data.rooms.find(item => item.id === pending.roomId);
    if (room) Object.assign(room, result.room);
    unsavedLocalReplies.delete(replyId);
    notify('Local reply saved. The model was not run again.');
  } catch (error) {
    if (error.body?.code === 'BROWSER_TURN_CHANGED') {
      unsavedLocalReplies.delete(replyId);
      notify(error.message, true);
    } else notify('Save is still not confirmed. Keep this tab open and retry when HexiGrid is available.', true);
  }
  finally { pending.saving = false; renderRooms(); }
}

async function refreshRoomReplies() {
  try { const result = await api('/api/rooms'); state.data.rooms=result.rooms; renderRooms(); }
  catch(error) { notify(error.message,true); }
}
async function cancelLinkedRoomReply(requestId) {
  try { await api(`/api/rooms/${encodeURIComponent(activeRoom().id)}/stop`,{method:'POST',body:JSON.stringify({requestId})}); await refreshRoomReplies(); }
  catch(error) { notify(error.message,true); }
}

async function resumeRoomReply() {
  const room=activeRoom(), chain=room?.replyChain;
  if (!room || chain?.status!=='interrupted') return;
  const choice=$('#chatResumeChoice')?.value==='retry' ? 'retry' : 'continue';
  try {
    const result=await api(`/api/rooms/${encodeURIComponent(room.id)}/resume`,{method:'POST',body:JSON.stringify({requestId:chain.requestId,choice})});
    Object.assign(room,result.room);
    renderRooms();
    notify(choice==='retry'?'Retry started. The earlier result may already have completed.':'Remaining responders continued; the uncertain reply was skipped.');
  } catch(error) { notify(error.message,true); }
}

async function setRoomArchived(roomId, archived) {
  const room = state.data.rooms.find((item) => item.id === roomId);
  if (!room) return;
  if (archived && !await userConfirm('Archive this chat?', 'Its messages and agents stay on this device. You can restore it from Archived chats.', 'Archive chat')) return;
  try {
    const response = await api(`/api/rooms/${encodeURIComponent(room.id)}`, { method: 'PATCH', body: JSON.stringify({ archived }) });
    Object.assign(room, response.room);
    state.activeRoomId = archived ? state.data.rooms.find((item) => !item.archived)?.id : room.id;
    setMobileRoomView('chat');
    renderAll();
    notify(archived ? 'Chat archived. Its history is retained.' : 'Chat restored.');
  } catch (error) { notify(error.message, true); }
}

async function updateRoomAgents() {
  const room = activeRoom();
  if (!room) return;
  const checked = $$("[data-agent-toggle]:checked").map((input) => input.dataset.agentToggle);
  const selected = [...room.agentIds.filter(id => checked.includes(id)),...checked.filter(id => !room.agentIds.includes(id))];
  try {
    const response = await api(`/api/rooms/${room.id}`, { method: "PATCH", body: JSON.stringify({ agentIds: selected }) });
    Object.assign(room, response.room); renderRooms();
  } catch (error) { notify(error.message, true); renderRooms(); }
}

function handleChatComposerKeydown(event) {
  if (event.key !== 'Enter' || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey ||
      event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
  event.preventDefault();
  if (!event.repeat && event.currentTarget.value.trim()) {
    event.currentTarget.form?.querySelector('button[type="submit"]')?.click();
  }
}

function initializeChatControls() {
  setChatListCollapsed(window.HexiGridPreferences.getItem('hexigrid-chat-list-collapsed') === 'on');
  for (const menu of document.querySelectorAll('#chatActions, #chatApprovals, #roomActions')) {
    document.addEventListener('click', event => {
      if (menu.open && (!menu.contains(event.target) || event.target.closest('button'))) menu.open = false;
    });
    menu.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        menu.open = false;
        menu.querySelector('summary').focus();
      }
    });
  }
}

async function sendChat(event) {
  event.preventDefault();
  if (state.chatTurn) return;
  const room = activeRoom();
  const input = $("#chatInput");
  const content = input.value.trim();
  if (!content) return;
  if (!room) return notify("Create a chat first.", true);
  if (!room.agentIds.length) return notify("Select at least one agent first.", true);
  if (remoteRoomReply(room) || replyTransferTools?.transferredReplyIsWaiting(room)) return notify('Keep the draft until the other device releases this reply.', true);
  const expectedMemoryProjectId = room.memoryProjectId || null;
  if (roomComposerProjects.has(room.id) && roomComposerProjects.get(room.id) !== expectedMemoryProjectId) {
    const destination = expectedMemoryProjectId ? `“${expectedMemoryProjectId}”` : 'general memory';
    if (!await userConfirm('Send draft in this project?', `This chat’s Memory project changed while you were writing. Send the draft using ${destination}?`, 'Send draft')) return;
    const current = activeRoom();
    if (state.chatTurn || current?.id !== room.id || (current.memoryProjectId || null) !== expectedMemoryProjectId ||
        input.value.trim() !== content) return;
  }
  roomComposerProjects.set(room.id, expectedMemoryProjectId);
  roomComposerRecoveryHints.delete(room.id);
  const turn = { roomId: room.id, requestId: crypto.randomUUID(), controller: new AbortController(), saved: false, stopping: false };
  state.chatTurn = turn;
  input.value = ""; renderRooms();
  try {
    if (window.HexiGridAndroidProviderHttp) {
      const workspace = state.data;
      // The Android bootstrap stays available even when the native Link
      // service is unavailable. Read its saved connections before routing.
      const links = await api('/api/agent-links', { signal: turn.controller.signal, reportConnectivity: false }).catch(() => null);
      turn.controller.signal.throwIfAborted();
      if (state.data !== workspace || activeRoom()?.id !== room.id) throw new Error('The workspace changed. Send the saved draft again.');
      if (Array.isArray(links?.connections)) workspace.agentLinks = links.connections;
    }
    const hostParticipants=room.agentIds.map(id=>agent(id)).filter(Boolean);
    const linkedOnly = hostParticipants.length > 0 && hostParticipants.every(participant => isLinkedRoomAgent(participant));
    if ((window.HexiGridAndroidProviderHttp && linkedOnly) || (typeof isStandaloneBrowser==='function' && !isStandaloneBrowser() && hostParticipants.every(participant=>isLinkedRoomAgent(participant) || !modelInfo(participant.model)?.browser))) {
      const accepted=await api(`/api/rooms/${room.id}/turns`,{method:'POST',body:JSON.stringify({content,agentIds:room.agentIds,requestId:turn.requestId,expectedMemoryProjectId})});
      Object.assign(room,accepted.room); turn.saved=true;
      roomComposerProjects.delete(room.id);
      renderAll();
      return;
    }
    let response = await api(`/api/rooms/${room.id}/messages/user`, { method: "POST", body: JSON.stringify({ content, agentIds: room.agentIds, expectedMemoryProjectId }) });
    Object.assign(room, response.room); turn.saved = true;
    roomComposerProjects.delete(room.id);
    const latestOwnerId = room.messages?.findLast(message => message.role === 'user')?.id;
    turn.parentMessageId = response.ownerMessageId || latestOwnerId || null;
    if (response.ownerMessageId && response.ownerMessageId !== latestOwnerId) throw new Error('The chat changed before this reply started.');
    renderAll();
    const participants = room.agentIds.map((agentId) => agent(agentId)).filter(Boolean);
    if (typeof isStandaloneBrowser === 'function' && isStandaloneBrowser() && !state.data.settings?.tokenBudget7d && participants.every(item => !modelInfo(item.model)?.browser && !isLinkedRoomAgent(item))) {
      response = await api(`/api/rooms/${room.id}/messages`, { method: 'POST', signal: turn.controller.signal, body: JSON.stringify({ agentIds: room.agentIds, includeUserMessage: false, requestId: turn.requestId, parentMessageId: turn.parentMessageId, expectedMemoryProjectId, checkpoint: true }) });
      Object.assign(room, response.room); renderAll();
      return;
    }
    for (const participant of participants) {
      if (turn.controller.signal.aborted) break;
      const model = modelInfo(participant.model);
      if (model?.browser && !isLinkedRoomAgent(participant)) {
        const modelStatusName = localModelStatusName(model);
        let replyBody;
        try {
          const inference = window.HexiGridBrowserChat.completeTurn({
            agent: participant,
            room,
            settings: state.data.settings,
            memories: state.data.memories,
            modelId: model.remoteModel,
            model,
            roomId: room.id,
            turnRequestId: turn.requestId,
            parentMessageId: turn.parentMessageId,
            signal: turn.controller.signal,
            onProgress: (progress) => {
              if (turn.controller.signal.aborted) return;
              const status = $("#composerHint");
              if (progress?.generating) {
                turn.localProgress = `Generating locally with ${modelStatusName}…`;
                if (activeRoom()?.id === turn.roomId) status.textContent = turn.localProgress;
                return;
              }
              const fraction = Number(progress?.progress);
              turn.localProgress = Number.isFinite(fraction)
                ? `Preparing ${modelStatusName} · ${Math.round(Math.max(0, Math.min(1, fraction)) * 100)}%`
                : `Preparing ${modelStatusName}…`;
              if (activeRoom()?.id === turn.roomId) status.textContent = turn.localProgress;
            }
          });
          if (!model.androidApp) turn.localInference = inference;
          const generated = await inference;
          if (turn.controller.signal.aborted) break;
          replyBody = { agentId: participant.id, content: generated.content, inputTokens: generated.inputTokens, outputTokens: generated.outputTokens, inputText: content, outputText: generated.content, usageReservationId: generated.usageReservationId, workspaceContextTag: generated.workspaceContextTag, startedWorkMode: generated.startedWorkMode, roomId: room.id, turnRequestId: turn.requestId, parentMessageId: turn.parentMessageId, elapsedMs: generated.elapsedMs };
        } catch (error) {
          if (turn.controller.signal.aborted || error.name === 'AbortError') break;
          turn.localInferenceFailed = true;
          if (error.code === 'BROWSER_TURN_CHANGED') {
            notify(error.message, true);
            break;
          }
          replyBody = { agentId: participant.id, error: error.message };
        } finally { turn.localInference = null; }
        replyBody.replyId = crypto.randomUUID();
        try {
          response = await api(`/api/rooms/${room.id}/messages/browser`, { method: 'POST', body: JSON.stringify(replyBody) });
        } catch (error) {
          if (error.body?.code === 'BROWSER_TURN_CHANGED') notify(error.message, true);
          else {
            unsavedLocalReplies.set(replyBody.replyId, { roomId: room.id, body: replyBody, saving: false });
            notify('Local reply save is not confirmed. Use Retry save below; the model will not run again. Keep this tab open.', true);
          }
          break;
        }
      } else {
        try {
          const route = window.HexiGridAndroidProviderHttp && isLinkedRoomAgent(participant) ? 'turns' : 'messages';
          response = await api(`/api/rooms/${room.id}/${route}`, { method: "POST", signal: turn.controller.signal, body: JSON.stringify({ agentIds: [participant.id], includeUserMessage: false, requestId: turn.requestId, parentMessageId: turn.parentMessageId, expectedMemoryProjectId }) });
        } catch (error) {
          if (turn.controller.signal.aborted) break;
          notify(`${participant.name}: ${error.message}`, true);
          roomComposerRecoveryHints.set(room.id, 'A reply could not be completed. Your message is saved above. Check the model connection and try again.');
          continue;
        }
      }
      Object.assign(room, response.room);
      renderAll();
      const queued = response.replies?.find(message => message.linkedTurn?.status === 'queued');
      if (queued) {
        turn.localProgress = `Message queued for ${participant.name}. Other agents can reply while this Link waits.`;
        if (activeRoom()?.id === turn.roomId) $("#composerHint").textContent = turn.localProgress;
      }
    }
  } catch (error) {
    if (!turn.controller.signal.aborted) {
      notify(error.message, true);
      if (error.body?.code === 'CHAT_MEMORY_PROJECT_CHANGED') {
        roomRefreshPending = true;
        roomComposerRecoveryHints.set(room.id, 'The draft is still here. Review the current Memory project before sending it again.');
      }
      if (turn.saved) roomComposerRecoveryHints.set(room.id, 'A reply could not be completed. Your message is saved above. Check the model connection and try again.');
    }
    if (!turn.saved) {
      roomComposerDrafts.set(room.id, content);
      if (activeRoom()?.id === room.id) input.value = content;
    }
  }
  finally {
    if (turn.stopping) await turn.stopPromise;
    if (state.chatTurn === turn) state.chatTurn = null;
    renderRooms();
    if (turn.localInferenceFailed && !turn.controller.signal.aborted) {
      roomComposerDrafts.set(room.id, content);
      roomComposerProjects.set(room.id, expectedMemoryProjectId);
      roomComposerRecoveryHints.set(room.id, 'The previous prompt is saved above. This composer keeps a retry draft you can edit or send again.');
      if (activeRoom()?.id === room.id) {
        input.value = content;
        $("#composerHint").textContent = roomComposerRecoveryHints.get(room.id);
      }
    }
    if (activeRoom()?.id === room.id) input.focus();
    void applyRoomEvents();
  }
}

function rememberChatDraftProject() {
  const room = activeRoom();
  if (!room) return;
  if (!$("#chatInput").value.trim()) roomComposerProjects.delete(room.id);
  else if (!roomComposerProjects.has(room.id)) roomComposerProjects.set(room.id, room.memoryProjectId || null);
}

async function moveRoomReply() {
  const room = activeRoom();
  if (!room || replyTransferInFlight || !replyTransferTools || (!isHostBrowser() && !isStandaloneBrowser())) return;
  const transfer = replyTransferTools.readyReplyTransfer(room, room.localReplyTransferId);
  const progress = remoteRoomReply(room);
  if (!transfer && !progress?.canTransfer) return;
  const body = transfer ? { action: 'continue', transferId: transfer.request.transferId } :
    { action: 'request', requestId: progress.requestId, controlId: progress.controlId, controlVersion: progress.controlVersion };
  replyTransferInFlight = true;
  renderRooms();
  try {
    const result = await api(`/api/rooms/${encodeURIComponent(room.id)}/reply-transfer`, { method: 'POST', body: JSON.stringify(body) });
    const updated = state.data?.rooms.find(item => item.id === room.id);
    if (updated) Object.assign(updated, result.room);
    window.dispatchEvent(new CustomEvent('hexigrid:rooms-synced'));
  } catch (error) { notify(error.message, true); }
  finally { replyTransferInFlight = false; renderRooms(); }
}

async function stopChat() {
  const room=activeRoom();
  if (!room) return;
  const pending = (room.messages || []).filter(message => pendingLinkedChatTurn(message.linkedTurn)).map(message => message.linkedTurn.requestId).filter(Boolean);
  const current = state.chatTurn?.roomId === room.id && state.chatTurn.saved ? state.chatTurn : null;
  const chainRequest = ['ready','waiting','running'].includes(room.replyChain?.status) ? room.replyChain.requestId : null;
  const requests = [...new Set([current?.requestId, chainRequest, ...pending].filter(Boolean))];
  const remote = !requests.length && remoteRoomReply(room);
  if (remote?.controlId && state.data.settings?.sync?.workspaceAgentProfilesEnabled === true) {
    const button = $('#chatStop');
    button.disabled = true;
    try {
      const result = await api(`/api/rooms/${encodeURIComponent(room.id)}/stop`, { method: 'POST', body: JSON.stringify({
        requestId: remote.requestId, controlId: remote.controlId, onOtherDevice: true
      }) });
      Object.assign(room, result.room);
      window.dispatchEvent(new CustomEvent('hexigrid:rooms-synced'));
      notify('Stop requested on the other device.');
    } catch (error) { notify(error.message, true); }
    finally { renderRooms(); }
    return;
  }
  const turn = current || (requests.length ? {roomId:room.id,requestId:chainRequest || pending[0],saved:true,controller:new AbortController()} : null);
  if (!turn?.saved || turn.stopping) return;
  turn.stopping = true;
  const localInference = turn.localInference;
  turn.stopPromise = (async () => {
    try {
      const failures = [];
      for (const requestId of requests) {
        try { await api(`/api/rooms/${encodeURIComponent(turn.roomId)}/stop`, { method: 'POST', body: JSON.stringify({ requestId }) }); }
        catch (error) { failures.push(error.message); }
      }
      await localInference?.catch(() => {});
      const latest = await api('/api/rooms');
      state.data.rooms = latest.rooms;
      renderRooms();
      if (failures.length) notify(`Some replies could not be stopped: ${failures[0]}`, true);
      else notify('Reply stopped. Saved messages are retained.');
    } catch (error) { notify(`Stop could not be confirmed: ${error.message}`, true); }
  })();
  turn.controller.abort();
  renderRooms();
  await turn.stopPromise;
}

async function createChatWithMembers(details) {
  const { room } = await api('/api/rooms', { method: 'POST', body: JSON.stringify(details) });
  // Older running hosts create the room empty. Finish that same room through its membership route.
  if (details.agentIds.length && !room.agentIds.length) {
    const assigned = await api(`/api/rooms/${encodeURIComponent(room.id)}`, { method: 'PATCH', body: JSON.stringify({ agentIds: details.agentIds }) });
    return assigned.room;
  }
  return room;
}

async function newRoom() {
  const agents = [...state.data.agents];
  const values = await window.hexigridModal({
    title: 'Create a chat', accept: 'Create chat',
    message: agents.length ? 'Select one agent for a private chat or several for a group.' : 'You can add agents after creating this chat.',
    fields: [
      { label: 'Chat name', value: `Chat ${state.data.rooms.length + 1}`, required: true },
      ...agents.map(item => ({ type: 'checkbox', label: agentListLabel(item) }))
    ]
  });
  if (!values) return;
  const agentIds = agents.filter((item, index) => values[index + 1] === true).map(item => item.id);
  try {
    const room = await createChatWithMembers({ name: values[0].trim(), agentIds });
    state.data.rooms.push(room); state.activeRoomId = room.id; setMobileRoomView('chat'); renderAll(); showView("room");
    notify(`${room.name} created.`);
  } catch (error) { notify(error.message, true); }
}

async function renameRoom() {
  const room = activeRoom();
  if (!room) return;
  const name = await userInput("Rename this chat", "Chat name", room.name);
  if (!name?.trim()) return;
  try {
    const response = await api(`/api/rooms/${room.id}`, { method: "PATCH", body: JSON.stringify({ name }) });
    Object.assign(room, response.room); renderAll(); notify("Chat updated.");
  } catch (error) { notify(error.message, true); }
}

async function changeRoomMemoryProject() {
  const room = activeRoom();
  if (!room) return;
  const expectedMemoryProjectId = room.memoryProjectId || null;
  const projectIds = [...new Set((state.data.rooms || []).map(item => item.memoryProjectId).filter(Boolean))].sort();
  const existing = projectIds.length ? ` Existing project names include ${projectIds.slice(0, 8).join(', ')}.` : '';
  const project = await userInput('Chat memory project', 'Project name', room.memoryProjectId || '', {
    required: false,
    message: 'Use the same name in other chats for this project. Leave blank for general memory. Changing the project applies to future turns.' + existing
  });
  if (project === null) return;
  try {
    const response = await api(`/api/rooms/${encodeURIComponent(room.id)}`, {
      method: 'PATCH', body: JSON.stringify({ memoryProjectId: project.trim(), expectedMemoryProjectId })
    });
    if (!response.room) return;
    const current = state.data.rooms.find(item => item.id === room.id);
    if (current) {
      if (!response.room.memoryProjectId) delete current.memoryProjectId;
      Object.assign(current, response.room);
    }
    renderAll();
    notify('Chat memory project updated.');
  } catch (error) {
    notify(error.message, true);
    if (error.body?.code === 'CHAT_MEMORY_PROJECT_CHANGED') {
      roomRefreshPending = true;
      void applyRoomEvents();
    }
  }
}
