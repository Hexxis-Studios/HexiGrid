import { scanContinuitySecrets } from './continuity-security.mjs';
import { MAX_ROOM_DISCUSSION_ROUNDS } from './room-discussion.mjs';

const id = /^[A-Za-z0-9_-]{1,160}$/;
const providerModel = /^provider:[A-Za-z0-9_-]{1,120}:[^\s\p{Cc}\p{Cf}]{1,240}$/u;
const projectId = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const portableId = value => typeof value === 'string' && id.test(value);
const date = value => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
const positive = value => Number.isSafeInteger(value) && value > 0;
const remoteActive = ['ready', 'running', 'waiting'];
export const replyTransferExpiryMs = 20 * 60 * 1000;
const fail = message => { throw Object.assign(new Error(message), { status: 409 }); };
const ownerMessage = room => room?.messages.findLast(message => message.role === 'user')?.id;

export function portableReplyTransferRequest(value) {
  if (!value || ![value.requestId, value.controlId, value.transferId].every(portableId) ||
      !positive(value.controlVersion) || !date(value.requestedAt)) return undefined;
  return { requestId: value.requestId, controlId: value.controlId, controlVersion: value.controlVersion,
    transferId: value.transferId, requestedAt: value.requestedAt };
}

export function portableReplyTransfer(value) {
  const request = portableReplyTransferRequest(value?.request);
  if (!request || !portableId(value.ownerMessageId) || !portableId(value.anchorMessageId) || !date(value.createdAt) || !date(value.releasedAt) ||
      (value.memoryProjectId !== null && (typeof value.memoryProjectId !== 'string' || !projectId.test(value.memoryProjectId) ||
        value.memoryProjectId === 'owner-notes' || scanContinuitySecrets(value.memoryProjectId).length)) ||
      !Number.isSafeInteger(value.index) || value.index < 0 || !Array.isArray(value.steps) || !value.steps.length) return undefined;
  const steps = portableSteps(value.steps);
  if (!steps) return undefined;
  const discussion = value.discussion === undefined ? undefined : portableDiscussion(value.discussion, steps);
  if (value.discussion !== undefined && !discussion) return undefined;
  return { request, ownerMessageId: value.ownerMessageId, anchorMessageId: value.anchorMessageId, memoryProjectId: value.memoryProjectId, createdAt: value.createdAt,
    releasedAt: value.releasedAt, index: value.index, steps, ...(discussion ? { discussion } : {}) };
}

function portableSteps(input) {
  if (!Array.isArray(input) || !input.length) return undefined;
  const steps = input.map(step => {
    if (!portableId(step?.agentId) || typeof step.model !== 'string' || !providerModel.test(step.model) || scanContinuitySecrets(step.model).length) return null;
    return { agentId: step.agentId, model: step.model };
  });
  if (steps.some(step => !step) || new Set(steps.map(step => step.agentId)).size !== steps.length) return undefined;
  return steps;
}

function portableDiscussion(value, steps) {
  const participants = portableSteps(value?.participants);
  if (!participants || participants.length < 2 || !positive(value.round) || value.round > MAX_ROOM_DISCUSSION_ROUNDS ||
      typeof value.followUpRequested !== 'boolean' || !Array.isArray(value.failedAgentIds)) return undefined;
  const models = new Map(participants.map(step => [step.agentId, step.model]));
  if (!steps.every(step => models.get(step.agentId) === step.model) || !value.failedAgentIds.every(agentId => models.has(agentId))) return undefined;
  return { participants, round: value.round, followUpRequested: value.followUpRequested, failedAgentIds: [...new Set(value.failedAgentIds)] };
}

export function replyTransferMatches(progress, request) {
  return Boolean(progress?.requestId && request && progress.requestId === request.requestId &&
    progress.controlId === request.controlId && progress.controlVersion === request.controlVersion);
}

export function replyTransferRequestIsCurrent(progress, request, at = Date.now()) {
  return replyTransferMatches(progress, request) && date(request.requestedAt) && Date.parse(request.requestedAt) + replyTransferExpiryMs > at;
}

export function observedWorkspaceReply(room) {
  const reply = room?.syncedReplyProgress;
  const local = room?.replyChain;
  return reply && remoteActive.includes(reply.status) && ownerMessage(room) === reply.ownerMessageId &&
    (reply.requestId !== local?.requestId || (reply.controlVersion || 0) > (local.controlVersion || 0)) ? reply : null;
}

export function queueReplyTransfer(room, body, transferId, requestedAt) {
  const progress = observedWorkspaceReply(room);
  if (!progress?.canTransfer || room.archived || !replyTransferMatches(progress, body)) fail('The reply is no longer available to move.');
  const previous = portableReplyTransferRequest(room.syncedReplyTransferRequest);
  if (replyTransferRequestIsCurrent(progress, previous, Date.parse(requestedAt))) {
    if (room.localReplyTransferId !== previous.transferId) fail('This reply is already being moved to another device.');
    return previous;
  }
  const request = portableReplyTransferRequest({ ...body, transferId, requestedAt });
  if (!request) fail('That handoff request did not match the saved reply.');
  room.localReplyTransferId = transferId;
  room.syncedReplyTransferRequest = request;
  return request;
}

export function releaseReplyTransfer(room, releasedAt) {
  const chain = room.replyChain;
  const request = portableReplyTransferRequest(room.syncedReplyTransferRequest);
  if (!chain || chain.currentAgentId || !['ready', 'running'].includes(chain.status) || !chain.canTransfer || chain.approvalPending ||
      room.pendingHandoffs?.length || !replyTransferRequestIsCurrent(chain, request, Date.parse(releasedAt)) ||
      (chain.requestId === room.syncedReplyStop?.requestId && chain.controlId === room.syncedReplyStop.controlId) || !Array.isArray(chain.agentIds) ||
      ownerMessage(room) !== chain.ownerMessageId || (room.memoryProjectId || null) !== chain.memoryProjectId) return undefined;
  const steps = chain.agentIds.slice(chain.index).map(agentId => ({ agentId, model: chain.assignedModels?.[agentId] }));
  const anchor = room.messages.findLast(message => message.turnRequestId === chain.requestId && message.parentMessageId === chain.ownerMessageId);
  const participants = chain.discussionParticipants || chain.agentIds;
  const offer = portableReplyTransfer({ request, index: chain.index, steps, releasedAt, ownerMessageId: chain.ownerMessageId,
    anchorMessageId: anchor?.id || chain.ownerMessageId, memoryProjectId: chain.memoryProjectId, createdAt: chain.createdAt,
    ...(chain.discussion ? { discussion: { round: chain.discussionRound || 1, followUpRequested: Boolean(chain.followUpRequested),
      participants: participants.map(agentId => ({ agentId, model: chain.assignedModels?.[agentId] })),
      failedAgentIds: participants.filter(agentId => ['failed', 'timed-out'].includes(chain.responseOutcomes?.[agentId])) } } : {}) });
  if (!offer) return undefined;
  room.replyChain.status = 'transferred';
  room.syncedReplyTransfer = offer;
  return offer;
}

export function readyReplyTransfer(room, transferId, at = Date.now()) {
  const transfer = portableReplyTransfer(room?.syncedReplyTransfer);
  const progress = room?.syncedReplyProgress;
  const local = room?.replyChain;
  if (!transfer || room.archived || room.localReplyTransferId !== transferId || transfer.request.transferId !== transferId ||
      !replyTransferMatches(progress, transfer.request) || progress.status !== 'transferred' || progress.index !== transfer.index ||
      progress.ownerMessageId !== transfer.ownerMessageId || ownerMessage(room) !== transfer.ownerMessageId ||
      (room.memoryProjectId || null) !== transfer.memoryProjectId || Date.parse(transfer.releasedAt) + replyTransferExpiryMs <= at ||
      (local?.requestId === transfer.request.requestId && (local.controlVersion || 0) >= transfer.request.controlVersion) ||
      !(transfer.discussion?.participants || transfer.steps).every(step => room.agentIds.includes(step.agentId))) return undefined;
  if (transfer.anchorMessageId !== transfer.ownerMessageId && !room.messages.some(message => message.id === transfer.anchorMessageId &&
      message.turnRequestId === transfer.request.requestId && message.parentMessageId === transfer.ownerMessageId)) return undefined;
  return transfer;
}

export function transferredReplyChain(transfer) {
  const discussion = transfer.discussion;
  return { requestId: transfer.request.requestId, ownerMessageId: transfer.ownerMessageId, memoryProjectId: transfer.memoryProjectId,
    agentIds: transfer.steps.map(step => step.agentId), assignedModels: Object.fromEntries((discussion?.participants || transfer.steps).map(step => [step.agentId, step.model])),
    index: 0, status: 'ready', createdAt: transfer.createdAt, controlId: crypto.randomUUID(), controlVersion: transfer.request.controlVersion + 1,
    ...(discussion ? { discussion: true, discussionRound: discussion.round, followUpRequested: discussion.followUpRequested,
      discussionParticipants: discussion.participants.map(step => step.agentId),
      responseOutcomes: Object.fromEntries(discussion.failedAgentIds.map(agentId => [agentId, 'failed'])) } : {}) };
}

export function transferredReplyIsWaiting(room, at = Date.now()) {
  const outgoing = room?.replyChain;
  const incoming = room?.syncedReplyProgress;
  const transfer = room?.syncedReplyTransfer;
  const renewed = incoming?.requestId === outgoing?.requestId && incoming?.controlVersion > outgoing?.controlVersion;
  return Boolean((outgoing?.status === 'transferred' && !renewed && transfer?.ownerMessageId === ownerMessage(room) &&
    Date.parse(transfer.releasedAt) + replyTransferExpiryMs > at) || readyReplyTransfer(room, room?.localReplyTransferId, at));
}

export function assertWorkspaceReplyCanStart(room) {
  if (observedWorkspaceReply(room)) fail('This chat is still replying on another device.');
  if (transferredReplyIsWaiting(room)) fail('The saved reply is ready for the requested device.');
}
