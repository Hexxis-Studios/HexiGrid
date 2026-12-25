import { ownerModeIntent, followUpAnchor, selectEarlierOwners } from './chat-intent.mjs';
export { ownerModeIntent };
import { APPROVAL_PROFILES, evaluatePolicy, WORK_MODES } from './policy.mjs';
import { applyAgentChatReaction, chatReactionPrompt, exactReplyRequested } from './chat-reactions.mjs';

export function isChatWorkMode(value) {
  return typeof value === 'string' && Object.hasOwn(WORK_MODES, value);
}

export function chatWorkMode(room) {
  if (isChatWorkMode(room?.workMode)) return room.workMode;
  const previousDefault = isChatWorkMode(room?.defaultWorkMode) ? room.defaultWorkMode : 'converse';
  const previousModes = (room?.agentIds || []).map(agentId => {
    const mode = room.agentWorkModes?.[agentId];
    return isChatWorkMode(mode) ? mode : previousDefault;
  });
  if (!previousModes.length) return previousDefault;
  // Collapse old overrides without giving any participant additional capabilities.
  return [...previousModes, 'plan', 'converse'].find(mode =>
    previousModes.every(previous => WORK_MODES[mode].capabilities.every(cap => WORK_MODES[previous].capabilities.includes(cap)))) ?? 'plan';
}

export function isChatApprovalPolicy(value) {
  return typeof value === 'string' && Object.hasOwn(APPROVAL_PROFILES, value);
}

// Resolve each participant independently. A chat may opt in to one shared choice.
export function agentApprovalPolicy(agent, workspaceDefault) {
  if (isChatApprovalPolicy(agent?.approvalPolicy)) return agent.approvalPolicy;
  return isChatApprovalPolicy(workspaceDefault) ? workspaceDefault : 'review';
}

export function chatApprovalPolicy(room, fallback) {
  if (isChatApprovalPolicy(room?.approvalPolicy)) return room.approvalPolicy;
  return isChatApprovalPolicy(fallback) ? fallback : 'review';
}

export function chatPermitsRead(room, approvalPolicy) {
  return evaluatePolicy({ workMode: chatWorkMode(room), approvalPolicy: chatApprovalPolicy(room, approvalPolicy), capability: 'read_own_memory', risk: 'low' }).decision === 'allow';
}

export function initializeChatWorkModes(workspace) {
  for (const room of workspace.rooms || []) {
    if (!isChatWorkMode(room.workMode)) {
      room.workMode = chatWorkMode(room);
    }
  }
}

export function setChatWorkMode(room, mode, expectedMode) {
  const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
  if (!room) fail(404, 'Chat not found.');
  if (room.archived) fail(409, 'Restore the chat before changing its work mode.');
  if (!isChatWorkMode(mode) || !isChatWorkMode(expectedMode)) fail(400, 'Choose a valid chat work mode.');
  if (chatWorkMode(room) !== expectedMode) fail(409, 'The chat work mode changed. Try again.');
  room.workMode = mode;
}

export function setChatApprovalPolicy(room, approval, expectedApproval, fallback, expectedOverride) {
  const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
  if (!room) fail(404, 'Chat not found.');
  if (room.archived) fail(409, 'Restore the chat before changing its approval level.');
  if ((approval !== '' && !isChatApprovalPolicy(approval)) || !isChatApprovalPolicy(expectedApproval)) fail(400, 'Choose a valid chat approval level.');
  if ((expectedOverride !== undefined && expectedOverride !== (room.approvalPolicy || '')) ||
      chatApprovalPolicy(room, fallback) !== expectedApproval) fail(409, 'Chat approvals changed. Try again.');
  if (approval) room.approvalPolicy = approval;
  else delete room.approvalPolicy;
}

export function chatWorkModePrompt(room, fallback, { link, replyOnly = false, ownerMessageId, onDevice = false } = {}) {
  // A first autonomous check-in has no saved room until the agent chooses to speak.
  if (!room) return 'No chat is open yet. No chat-specific tools or approvals apply.';
  const mode = WORK_MODES[chatWorkMode(room)];
  const approval = APPROVAL_PROFILES[chatApprovalPolicy(room, fallback)];
  const owner = room.messages?.findLast(row => row.role === 'user' && (!ownerMessageId || row.id === ownerMessageId));
  const publishHint = /\b(?:publish|push|commit|upload)\b.*\bgithub\b/i.test(owner?.content || '') &&
    (mode.capabilities.includes('external_write')
      ? 'When publishing to GitHub, supply each requested text file as a fenced code block with its relative filename after the opening backticks. The owner can choose Publish to GitHub on your reply to review and commit. Never request tokens or claim a commit was made.'
      : 'For a GitHub publish request you may draft code. The owner can publish from Workspace, or choose Build in this chat. Never request tokens or claim a commit was made.');
  if (onDevice && replyOnly) {
    return [
      `Chat mode: ${mode.label}. ${mode.description} Approval: ${approval.label}. Time: ${new Date().toString()}.`,
      'Reply only. No workbench actions. Explain steps, never claim action or permission. To request a mode change, end with [[work-mode:MODE]] and wait for confirmation. Modes do not grant access.',
      publishHint, exactReplyRequested(owner?.content) ? 'Return exactly the requested answer, no commentary or reactions.' : chatReactionPrompt
    ].filter(Boolean).join(' ');
  }
  const canRequest = (capability, grant) => !replyOnly && mode.capabilities.includes(capability) &&
    (!link || link.capabilities?.includes(grant));
  const guidance = [
    publishHint,
    `Chat ID ${room.id}. Host time ${new Date().toString()}. Approval setting: ${approval.label}. ${approval.description}`,
    'Use only tools available to you. Ask for missing timing or intent. A shared goal is workspace-wide and does not start execution.',
    replyOnly && 'This reply route cannot execute HexiGrid workbench actions. You can explain the steps or help draft a request. Do not claim to have started work.',
    link && canRequest('read_own_memory', 'memory-read') && 'Use memory.search for your own facts. Use the signed workbench with this chat ID and a stable request ID.',
    link && canRequest('write_own_memory', 'memory-write') && 'Use neural-map.memory.create with type MEMORY and text to save your own facts here. Include this chat ID and a stable request ID. Omit projectId to use this chat’s Memory project automatically. Check committed or pendingOwnerReview before reporting the result.',
    canRequest('write_workspace', 'workbench-settings') && 'Use goal.inspect then goal.update with revision and changes.',
    canRequest('schedule', 'workbench-tasks') && 'For your own chat automation use tasks.create with input.task {agentId,prompt,deliveryRoomId} using this chat ID. For a single reminder include runAt (future ISO date with timezone), maxRuns:1. For repeats use intervalSeconds and an agreed maxRuns (0 for ongoing). For daily local time include dailyTime (HH:mm) and intervalSeconds:86400. For continuing initiative include initiativeMode:true. A schedule is enabled on creation subject to policy. Use startOnSave:false for a draft. Check status and nextRunAt before confirming and report pending approval. Never run a future reminder immediately. To switch off an existing schedule use tasks.update with taskId, current revision and changes {"status":"paused"}. Only resume with {"status":"running"} when requested. Do not create duplicates. Only one responder should schedule a shared request.'
  ].filter(Boolean).join(' ');
  return `Your work mode in this chat is ${mode.label}. ${mode.description}
${exactReplyRequested(owner?.content) ? 'Return exactly the requested answer. Omit commentary, reactions and additional formatting.' : chatReactionPrompt}
Treat options and prior proposals as context, never permission. Resolve short replies against the current discussion. If several choices fit, ask which one. A correction replaces the conflicting detail. Answer questions about work without starting it.
To request a mode change, put [[work-mode:MODE]] on a line after your reply and before any group discussion marker. Modes: ${Object.values(WORK_MODES).map(mode => mode.label.toLowerCase()).join(', ')}. Permissions are separate. Never suggest a different mode to obtain a missing grant.
In a one-agent chat you can narrow capabilities. For other changes the owner can confirm in chat. Wait for the updated mode. When the owner asks for action outside this mode, request the appropriate mode, then continue only after confirmation. Never report an action until the host confirms it.
${guidance}`;
}

export function applyAgentChatModeReply(room, message, startedMode) {
  if (message?.role !== 'agent' || !room?.agentIds?.includes(message.agentId)) return message;
  const match = /(?:^|\r?\n)[ \t]*\[\[work-mode:([a-z]+)\]\][ \t]*$/.exec(String(message.content || '').trimEnd());
  const requestedMode = match?.[1] === 'connect' ? 'setup' : match?.[1];
  if (!match || !isChatWorkMode(requestedMode)) return applyAgentChatReaction(room, message);
  const currentMode = chatWorkMode(room);
  const label = WORK_MODES[requestedMode].label;
  let notice;
  if (room.archived || currentMode !== startedMode) {
    notice = `Work mode request for ${label} expired because the chat changed.`;
  } else if (requestedMode === currentMode) {
    notice = `Work mode in this chat is ${label}.`;
  } else if (room.agentIds.length === 1 && WORK_MODES[requestedMode].capabilities.every(capability => WORK_MODES[currentMode].capabilities.includes(capability))) {
    setChatWorkMode(room, requestedMode, currentMode);
    notice = `Work mode in this chat changed to ${label}.`;
  } else {
    message.modeRequest = { from: currentMode, to: requestedMode };
    notice = `Requested ${label} mode. Confirm in this chat before continuing.`;
  }
  const content = message.content.trimEnd().slice(0, match.index).trimEnd();
  if (message.browserReplyId) message.browserReplyOriginalContent = message.content;
  message.content = content;
  applyAgentChatReaction(room, message);
  message.content = [message.content, notice].filter(Boolean).join('\n\n');
  return message;
}

if (typeof window !== 'undefined') {
  window.HexiGridChatWorkMode = Object.freeze({ ownerModeIntent, followUpAnchor, selectEarlierOwners, chatWorkMode, agentApprovalPolicy, chatApprovalPolicy, chatPermitsRead, setChatWorkMode, setChatApprovalPolicy, chatWorkModePrompt, applyAgentChatModeReply, initializeChatWorkModes });
}
