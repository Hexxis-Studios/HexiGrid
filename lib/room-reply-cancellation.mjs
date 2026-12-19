// Keep the running controller out of saved room state. A check-in can outlive
// its originating task and be running in a room by the time the owner stops it.
const initiativeWorkers = new WeakMap();
export function trackInitiativeWorker(chain, controller) {
  if (!chain.initiativeTaskId) return;
  if (controller) initiativeWorkers.set(chain, controller);
  else initiativeWorkers.delete(chain);
}

export function cancelInitiativeWork(room, matches, reason) {
  const sources = new Set();
  for (const source of room.messages || []) {
    if (source.messageType !== 'agent-handoff' || !source.initiativeTaskId || !matches(source.initiativeTaskId)) continue;
    sources.add(source.id);
    if (source.handoffStatus === 'pending') source.handoffStatus = source.handoffDispatchStatus = 'cancelled';
  }
  if (sources.size && room.pendingHandoffs?.length)
    room.pendingHandoffs = room.pendingHandoffs.filter(item => !sources.has(item.messageId));
  const chain = room.replyChain;
  if (chain?.initiativeTaskId && matches(chain.initiativeTaskId) &&
      ['ready', 'running', 'waiting', 'interrupted'].includes(chain.status)) {
    chain.status = 'cancelled';
    chain.error = reason;
    delete chain.currentAgentId;
    delete chain.currentActivity;
    delete chain.runningAgentIds;
    initiativeWorkers.get(chain)?.abort('initiative-cancelled');
  }
  cancelQueuedLinks(room, ({linkedTurn:turn}) =>
    (turn.initiativeTaskId && matches(turn.initiativeTaskId)) || sources.has(turn.ownerMessageId), reason);
}

export function replyRequestIds(chain, requestId) {
  const ids = new Set([requestId]);
  if (chain && chain.requestId === requestId) {
    for (const id of [chain.currentLinkedRequestId, ...Object.values(chain.discussionRoundRequests || {})]) {
      if (typeof id === 'string' && id) ids.add(id);
    }
  }
  return ids;
}

export function cancelRemovedParticipants(room, agentIds, archiving) {
  const remaining = new Set(agentIds);
  const removed = id => archiving || !remaining.has(id);
  // Consent was for the complete group. Re-adding a member must not revive an
  // earlier invitation that was never addressed to this new group.
  if (archiving || room.agentIds.some(removed))
    cancelInitiativeWork(room, () => true, archiving ? 'This chat was archived.' : 'The check-in group changed.');
  const cancelled = new Set();
  for (const item of room.messages) {
    if (item.messageType === 'agent-handoff' && item.handoffStatus === 'pending' &&
        (removed(item.handoffFromAgentId) || removed(item.handoffToAgentId))) {
      item.handoffStatus = item.handoffDispatchStatus = 'cancelled';
      cancelled.add(item.id);
    }
  }
  if (room.pendingHandoffs) room.pendingHandoffs = room.pendingHandoffs.filter(item => !cancelled.has(item.messageId));
  cancelQueuedLinks(room, message => removed(message.agentId) || cancelled.has(message.linkedTurn.ownerMessageId),
    archiving ? 'This reply was cancelled when the chat was archived.' : 'A participant left the chat before this reply arrived.');
}

export function cancelQueuedLinks(room, matches, reason = 'The owner cancelled this external reply request. Saved messages were retained.') {
  const queued = (room.messages || []).filter(item => item.linkedTurn?.status === 'queued' && matches(item));
  if (!queued.length) return queued;
  const parents = new Set();
  for (const message of queued) {
    message.linkedTurn.status = 'cancelled';
    delete message.linkedTurn.wakePending;
    message.delivery = 'cancelled-link';
    message.content = reason;
    parents.add(message.linkedTurn.ownerMessageId);
  }
  for (const source of room.messages) {
    if (parents.has(source.id) && source.messageType === 'agent-handoff' && source.handoffStatus === 'pending') {
      source.handoffStatus = source.handoffDispatchStatus = 'cancelled';
    }
  }
  if (room.pendingHandoffs?.length)
    room.pendingHandoffs = room.pendingHandoffs.filter(item => !parents.has(item.messageId));
  return queued;
}

export function cancelDiscussionWork(room, reason) {
  const chain = room.replyChain;
  const ids = replyRequestIds(chain, chain.requestId);
  cancelQueuedLinks(room, item => ids.has(item.linkedTurn.requestId), reason);
  const messages = new Map(room.messages.map(item => [item.id, item]));
  const related = new Set();
  for (const source of room.messages) {
    if (source.messageType !== 'agent-handoff' || source.handoffStatus !== 'pending') continue;
    const parent = messages.get(source.inReplyTo);
    if (source.id !== chain.ownerMessageId && !ids.has(source.turnRequestId) && !ids.has(parent?.linkedTurn?.requestId)) continue;
    source.handoffStatus = source.handoffDispatchStatus = 'cancelled';
    related.add(source.id);
  }
  if (Array.isArray(room.pendingHandoffs)) {
    room.pendingHandoffs = room.pendingHandoffs.filter(item =>
      !related.has(item.messageId) && messages.get(item.messageId)?.handoffStatus !== 'cancelled');
  }
}

export async function cancelLinkedMessage(room, body, { addReceipt, saveState, linkedRoomWaiters, roomEvents }) {
  if (typeof body.linkedMessageId !== 'string' || !body.linkedMessageId.trim()) {
    throw Object.assign(new Error('Select the pending agent request to cancel.'), { status: 400 });
  }
  const cancelled = cancelQueuedLinks(room, message =>
    message.id === body.linkedMessageId && message.linkedTurn.requestId === body.requestId);
  if (cancelled.length) {
    addReceipt({ action: 'room:link-cancel', capability: 'conversation', risk: 'low', status: 'cancelled',
      detail: 'The owner cancelled one pending agent reply.', source: 'owner', agentId: cancelled[0].agentId,
      roomId: room.id, turnRequestId: body.requestId });
    await saveState();
    linkedRoomWaiters.changed();
    roomEvents.publish();
  }
  return Boolean(cancelled.length);
}
