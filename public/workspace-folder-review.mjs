import { scanContinuitySecrets } from './continuity-security.mjs';

const identifier = /^[A-Za-z0-9_-]{1,160}$/;
const terminalStatuses = ['allowed-once', 'allowed-in-chat', 'completed', 'failed', 'denied', 'revoked', 'review-on-host'];
const secretPath = /(?:^|[\\/])(?:\.env(?:\.[^\\/]*)?|\.ssh|credentials?(?:\.[^\\/]*)?|id_(?:rsa|dsa|ecdsa|ed25519))(?:[\\/]|$)/i;
const safeId = value => typeof value === 'string' && identifier.test(value);
const date = value => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
const safePath = value => typeof value === 'string' && value.length > 0 && value.length <= 2048 &&
  !/[\p{Cc}\p{Cf}]/u.test(value) && !secretPath.test(value) && !scanContinuitySecrets(value).length;
const textBytes = new TextEncoder();
const safeEditText = value => typeof value === 'string' && textBytes.encode(value).length <= 18_000 &&
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cf}]/u.test(value) && !scanContinuitySecrets(value).length;

export function folderEditPreview(action) {
  if (action?.action === 'replace') return { kind: 'replace', oldText: action.oldText, newText: action.newText };
  if (action?.action === 'write') return { kind: action.createOnly ? 'create' : 'overwrite', text: action.text };
}

function portableFolderEdit(operation, edit) {
  if (operation === 'replace' && edit?.kind === 'replace' && edit.oldText && safeEditText(edit.oldText) && safeEditText(edit.newText)) {
    return { kind: 'replace', oldText: edit.oldText, newText: edit.newText };
  }
  if (operation === 'write' && ['create', 'overwrite'].includes(edit?.kind) && safeEditText(edit.text)) return { kind: edit.kind, text: edit.text };
}

export function portableFolderReview(value) {
  if (!value || !safeId(value.id) || !safeId(value.reviewId) || !safeId(value.agentId) || !date(value.expiresAt) ||
      !['pending', ...terminalStatuses].includes(value.status) || !['list', 'read', 'write', 'replace'].includes(value.operation) ||
      !safePath(value.folder) || !/^(?:[a-z]:[\\/]|\/(?!\/))/i.test(value.folder) ||
      !safePath(value.path) || /^[\\/]|:/.test(value.path) || value.path.split(/[\\/]/).includes('..')) return undefined;
  const { startLine, endLine } = value;
  const ranged = startLine !== undefined || endLine !== undefined;
  if (ranged && (value.operation !== 'read' || !Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine) ||
      startLine < 1 || endLine < startLine || endLine - startLine >= 200)) return undefined;
  const needsEdit = value.status === 'pending' && ['write', 'replace'].includes(value.operation);
  const edit = needsEdit ? portableFolderEdit(value.operation, value.edit) : undefined;
  if (needsEdit && !edit) return undefined;
  return { id: value.id, reviewId: value.reviewId, agentId: value.agentId, status: value.status,
    expiresAt: value.expiresAt, operation: value.operation, folder: value.folder, path: value.path,
    ...(ranged && { startLine, endLine }), ...(edit && { edit }) };
}

export function localFolderReview(message, action) {
  const card = message?.chatApproval;
  if (card?.kind !== 'chat-folder' || !['read', 'write'].includes(card.access)) return undefined;
  const review = { ...card, agentId: message.agentId, edit: folderEditPreview(action),
    status: card.remoteReviewClosed && card.status === 'pending' ? 'review-on-host' : card.status };
  return portableFolderReview(review) || (card.status === 'pending' && card.access === 'write'
    ? portableFolderReview({ ...review, status: 'review-on-host' }) : undefined);
}

export function portableFolderDecision(value) {
  const reviewed = portableFolderReview(value?.reviewed);
  if (!reviewed || reviewed.status !== 'pending' || !['once', 'deny'].includes(value.decision) || !date(value.requestedAt)) return undefined;
  return { reviewed, decision: value.decision, requestedAt: value.requestedAt };
}

export function folderDecisionMatches(preview, decision) {
  const review = portableFolderReview(preview);
  return Boolean(review && decision && JSON.stringify(review) === JSON.stringify(portableFolderReview(decision.reviewed)));
}

export function queueFolderDecision(workspace, roomId, approvalId, reviewId, decision, requestedAt) {
  const room = workspace.rooms.find(item => item.id === roomId);
  if (!['once', 'deny'].includes(decision)) throw Object.assign(new Error('Choose Approve once or Decline.'), { status: 400 });
  for (const message of room?.messages || []) {
    const key = `folder-review:${roomId}:${message.id}`;
    const preview = portableFolderReview(workspace.syncedFolderReviews?.[key]);
    if (!preview || preview.id !== approvalId || preview.reviewId !== reviewId) continue;
    if (room.archived || message.role !== 'system' || message.chatApproval || preview.status !== 'pending' || Date.parse(preview.expiresAt) <= Date.parse(requestedAt) ||
        message.agentId !== preview.agentId || !room.agentIds.includes(preview.agentId)) break;
    const decisionKey = `folder-decision:${roomId}:${message.id}`;
    workspace.syncedFolderDecisions ??= {};
    const saved = workspace.syncedFolderDecisions[decisionKey];
    if (!saved) workspace.syncedFolderDecisions[decisionKey] = { reviewed: preview, decision, requestedAt };
    else if (saved.decision !== decision || !folderDecisionMatches(preview, saved)) break;
    return room;
  }
  throw Object.assign(new Error('That folder request is no longer available for review on this device.'), { status: 409 });
}

export function roomsWithFolderReviews(workspace, rooms = workspace.rooms) {
  if (!Object.keys(workspace.syncedFolderReviews || {}).length) return rooms;
  return rooms.map(room => {
    let changed = false;
    const messages = room.messages.map(message => {
      if (message.role !== 'system' || message.chatApproval) return message;
      const review = portableFolderReview(workspace.syncedFolderReviews[`folder-review:${room.id}:${message.id}`]);
      if (!review || message.agentId !== review.agentId) return message;
      const decision = workspace.syncedFolderDecisions?.[`folder-decision:${room.id}:${message.id}`];
      changed = true;
      return { ...message, chatApproval: { ...review, kind: 'chat-folder', access: ['write', 'replace'].includes(review.operation) ? 'write' : 'read', remote: true,
        decisionRequested: folderDecisionMatches(review, decision) } };
    });
    return changed ? { ...room, messages } : room;
  });
}
