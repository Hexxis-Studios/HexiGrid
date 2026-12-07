import { APPROVAL_PROFILES, evaluatePolicy, WORK_MODES } from './policy.mjs';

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
    previousModes.every(previous => WORK_MODES[mode].capabilities.every(cap => WORK_MODES[previous].capabilities.includes(cap))));
}

export function isChatApprovalPolicy(value) {
  return typeof value === 'string' && Object.hasOwn(APPROVAL_PROFILES, value);
}

export function chatApprovalPolicy(room, fallback) {
  if (isChatApprovalPolicy(room?.approvalPolicy)) return room.approvalPolicy;
  return isChatApprovalPolicy(fallback) ? fallback : 'review';
}

export function chatPermitsRead(room, approvalPolicy) {
  return evaluatePolicy({ workMode: chatWorkMode(room), approvalPolicy: chatApprovalPolicy(room, approvalPolicy), capability: 'read_local', risk: 'low' }).decision === 'allow';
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

export function setChatApprovalPolicy(room, approval, expectedApproval, fallback) {
  const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
  if (!room) fail(404, 'Chat not found.');
  if (room.archived) fail(409, 'Restore the chat before changing its approval level.');
  if (!isChatApprovalPolicy(approval) || !isChatApprovalPolicy(expectedApproval)) fail(400, 'Choose a valid chat approval level.');
  if (chatApprovalPolicy(room, fallback) !== expectedApproval) fail(409, 'Chat approvals changed. Try again.');
  room.approvalPolicy = approval;
}

export function chatWorkModePrompt(room) {
  const mode = WORK_MODES[chatWorkMode(room)];
  return `Your work mode in this chat is ${mode.label}. ${mode.description}
To request a mode change, put [[work-mode:MODE]] on a line after your reply and before any group discussion marker. Modes: ${Object.keys(WORK_MODES).join(', ')}.
In a one-agent chat you can narrow capabilities. For any other change, the owner uses this chat’s Agent mode control. Wait for the updated mode before using it.`;
}

export function applyAgentChatModeReply(room, message, startedMode) {
  if (message?.role !== 'agent' || !room?.agentIds?.includes(message.agentId)) return message;
  const match = /(?:^|\r?\n)[ \t]*\[\[work-mode:([a-z]+)\]\][ \t]*$/.exec(String(message.content || '').trimEnd());
  if (!match || !isChatWorkMode(match[1])) return message;
  const requestedMode = match[1];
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
    notice = `Requested ${label} mode. Select ${label} in this chat’s Agent mode control to approve.`;
  }
  const content = message.content.trimEnd().slice(0, match.index).trimEnd();
  if (message.browserReplyId) message.browserReplyOriginalContent = message.content;
  message.content = [content, notice].filter(Boolean).join('\n\n');
  return message;
}

if (typeof window !== 'undefined') {
  window.HexiGridChatWorkMode = Object.freeze({ chatWorkMode, chatApprovalPolicy, chatPermitsRead, setChatWorkMode, setChatApprovalPolicy, chatWorkModePrompt, applyAgentChatModeReply, initializeChatWorkModes });
}
