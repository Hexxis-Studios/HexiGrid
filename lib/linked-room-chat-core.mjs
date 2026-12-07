import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { handoffFingerprint, parseNaturalRoomHandoff, parseRoomHandoff, removeDuplicateHandoffQuestion } from './room-handoff.mjs';
import { parseRoomDiscussionDecision, roomOwnerAddressesAgentForReply } from './room-discussion.mjs';
import { applyAgentChatModeReply, chatWorkMode, chatWorkModePrompt } from '../public/chat-work-mode.mjs';

const fail = (message, status = 409) => { throw Object.assign(new Error(message), { status }); };
const LINKED_ROOM_MESSAGE_TTL_MS = 90 * 60 * 1000;

export function currentLinkedRoomEventPage(page, connection, rooms, now = Date.now()) {
  const roomById = new Map(rooms.map(room => [room.id, room]));
  const project = event => {
    if (event.type !== 'room-message') return event;
    const room = roomById.get(event.metadata?.roomId);
    if (connection.status === 'connected' && connection.capabilities.includes('messages') && room && !room.archived && room.agentIds.includes(connection.agentId)) {
      const turn = room.messages.find(message => message.linkedTurn?.eventId === event.id && message.linkedTurn.linkId === connection.id)?.linkedTurn;
      const expires = Date.parse(turn?.expiresAt);
      if (turn?.status === 'queued' && (!Number.isFinite(expires) || expires > now)) {
        const workMode = chatWorkMode(room);
        if (event.metadata.workMode === workMode) return event;
        const guidanceStart = event.text.lastIndexOf(ROOM_WORDING_GUIDANCE);
        const transcript = guidanceStart < 0 ? event.text : event.text.slice(0, guidanceStart).trimEnd();
        return { ...event, metadata: { ...event.metadata, workMode }, text: linkedTranscript(transcript, room) };
      }
    }
    return { id:event.id, sequence:event.sequence, type:'room-message-inactive', text:'', metadata:{}, createdAt:event.createdAt, acknowledgedAt:event.acknowledgedAt };
  };
  const events = page.events.map(project);
  const currentPage = { ...page, events };
  if (!page.hasMore || events.some(event => event.type === 'room-message')) return currentPage;
  const compacted = events.filter(event => event.type !== 'room-message-inactive');
  if (compacted.length === events.length) return currentPage;

  // A stale client can repeatedly scan its first page. Reuse slots occupied
  // by inactive room markers so a pending turn can surface in order without
  // dropping any actionable event or advancing the client's saved cursor.
  for (const raw of connection.events || []) {
    if (raw.sequence <= page.nextAfter) continue;
    const event = project(raw);
    if (event.type === 'room-message-inactive') continue;
    compacted.push(event);
    if (compacted.length >= page.limit) break;
  }
  if (!compacted.some(event => event.type === 'room-message')) return currentPage;
  const nextAfter = compacted.at(-1).sequence;
  return { ...page, events:compacted, nextAfter, hasMore:connection.events.some(event => event.sequence > nextAfter),
    inactiveRoomMarkersOmitted:true };
}

export function recordLinkedRoomAcknowledgment(rooms, connection, event) {
  if (event.type !== 'room-message' || connection.status !== 'connected' || !connection.capabilities.includes('messages')) return false;
  const room = rooms.find(item => item.id === event.metadata?.roomId);
  if (!room || room.archived || !room.agentIds.includes(connection.agentId)) return false;
  const turn = room.messages.find(message => message.agentId === connection.agentId &&
    message.linkedTurn?.linkId === connection.id && message.linkedTurn.eventId === event.id)?.linkedTurn;
  const acknowledged = Date.parse(event.acknowledgedAt);
  if (turn?.status !== 'queued' || turn.acknowledgedAt || !Number.isFinite(acknowledged) || Date.parse(turn.expiresAt) <= acknowledged) return false;
  turn.acknowledgedAt = event.acknowledgedAt;
  return true;
}

export function recordLinkedRoomEventOffers(rooms, connection, page) {
  let changed = false;
  for (const event of page.events) {
    if (event.type !== 'room-message') continue;
    const room = rooms.find(item => item.id === event.metadata?.roomId);
    const turn = room?.messages.find(item => item.linkedTurn?.eventId === event.id &&
      item.linkedTurn.linkId === connection.id)?.linkedTurn;
    if (turn?.status !== 'queued' || turn.offeredAt) continue;
    turn.offeredAt = new Date().toISOString();
    changed = true;
  }
  return changed;
}

export function isLinkedRoomAgent(agent, connections = []) {
  return Boolean(agent && (['agent-link', 'ilands-link'].includes(agent.transport)
    || connections.some(link => link.agentId === agent.id && (link.authorizationStatus || link.status) === 'connected' && (link.capabilities || []).includes('messages'))));
}

export function selectLinkedRoomConnection(agent, connections = []) {
  if (!agent) return null;
  return connections
    .filter(link => link.agentId === agent.id && link.status === 'connected' && (link.capabilities || []).includes('messages'))
    .sort((a, b) => (Date.parse(b.lastHeartbeatAt || b.lastSeenAt || b.connectedAt || '') || 0)
      - (Date.parse(a.lastHeartbeatAt || a.lastSeenAt || a.connectedAt || '') || 0))[0] || null;
}

function validateRoomTurn({ room, connection, agent, ownerMessageId }) {
  if (!room || room.archived || !room.agentIds.includes(agent.id)) fail('This agent is not a current responder in this room.');
  if (connection?.status !== 'connected' || connection.agentId !== agent.id || !connection.capabilities.includes('messages')) fail('This paired Link cannot receive room messages.', 403);
  const source = room.messages.find(message => message.id === ownerMessageId);
  const ownerMessage = source?.role === 'user';
  const directedHandoff = source?.role === 'agent' && source.handoffToAgentId === agent.id && source.agentId !== agent.id;
  if (!ownerMessage && !directedHandoff) fail('A saved owner message or directed room handoff is required.');
}

function saveRoomTurn({ room, connection, agent, requestId, ownerMessageId, event, now, createMessageId }) {
  if (!event?.id) throw new Error('The Link room event could not be saved.');
  const prior = room.messages.find(message => message.linkedTurn?.eventId === event.id && message.linkedTurn.linkId === connection.id);
  if (prior) return prior;
  const expiresAt = event.metadata?.expiresAt || new Date(now() + LINKED_ROOM_MESSAGE_TTL_MS).toISOString();
  const message = { id:`msg-${(createMessageId || (() => globalThis.crypto.randomUUID()))()}`, role:'system', agentId:agent.id, author:agent.name,
    content:'Message saved in the paired Link queue. The agent can receive it when its Link client checks in.', delivery:'queued-link', createdAt:new Date(now()).toISOString(),
    linkedTurn:{ linkId:connection.id, eventId:event.id, ownerMessageId, requestId, expiresAt, status:'queued',
      startedWorkMode: event.metadata?.workMode, ...(event.metadata?.replyRequired ? { replyRequired: true } : {}),
      ...(event.metadata?.reviewingHandoff ? { reviewingHandoff: true } : {}) } };
  room.messages.push(message);
  return message;
}

const ROOM_WORDING_GUIDANCE = 'Interpret the owner’s message in the context of this conversation. Informal wording, punctuation, repetition and examples can express a broader intent. Ask a focused question if an important detail is genuinely unclear while progressing on independent work.';
const linkedTranscript = (transcript, room) => {
  const guidance = `${ROOM_WORDING_GUIDANCE}\n\n${chatWorkModePrompt(room)}\nUse roomId "${room.id}" and a stable requestId for each signed workbench action from this turn. Keep the same requestId when resuming that action after approval.`;
  return `${String(transcript).slice(-(48000 - guidance.length - 2))}\n\n${guidance}`;
};

function linkedRoomEvent({ room, agent, requestId, transcript, ownerMessageId, now, groupTurn, directedHandoff, followUpRound, reviewingHandoff }) {
  const expiresAt = new Date(now() + LINKED_ROOM_MESSAGE_TTL_MS).toISOString();
  const roomParticipation = (groupTurn ?? room.agentIds.length > 1) ? 'group' : 'direct';
  const owner = room.messages.find(message => message.id === ownerMessageId && message.role === 'user');
  const replyRequired = Boolean(!followUpRound && owner && roomOwnerAddressesAgentForReply(owner.content, agent.name));
  const replyGuidance = directedHandoff || replyRequired
    ? '\n\nThis turn is addressed to you. Answer the request or briefly explain what prevents you from answering.'
    : '';
  return {
    type:'room-message',
    text:linkedTranscript(transcript + replyGuidance, room),
    metadata:{ roomId:room.id, roomName:room.name, requestId, ownerMessageId, expiresAt, roomParticipation,
      memoryProjectId:room.memoryProjectId || null,
      workMode:chatWorkMode(room), replyWhenUseful:!replyRequired && !directedHandoff,
      silenceIsAcceptable:roomParticipation === 'group' && !replyRequired && !directedHandoff,
      ...(replyRequired ? { replyRequired } : {}), ...(reviewingHandoff ? { reviewingHandoff } : {}) }
  };
}

export async function prepareLinkedRoomEventPage({ result, connection, rooms, save, buildContext, onOffer }) {
  const page = currentLinkedRoomEventPage(result, connection, rooms);
  const contexts = new Map();
  if (typeof buildContext === 'function') {
    await Promise.all(page.events.filter(event => event.type === 'room-message').map(async event => {
      const room = rooms.find(candidate => candidate.id === event.metadata.roomId);
      const context = await buildContext(room, connection, event);
      if (context) contexts.set(event.id, context);
    }));
  }
  const offered = recordLinkedRoomEventOffers(rooms, connection, currentLinkedRoomEventPage(result, connection, rooms));
  if (offered) {
    await save();
    onOffer?.();
  }
  const current = currentLinkedRoomEventPage(result, connection, rooms);
  return { ...current, events: current.events.map(event => {
    const sections = event.type === 'room-message' ? contexts.get(event.id)?.() : '';
    return sections ? { ...event, text: `${event.text}\n\n${sections}` } : event;
  }) };
}

export function queueLinkedRoomTurn(options) {
  const { room, connection, agent, requestId, ownerMessageId, queueEvent, now = () => Date.now(), createMessageId } = options;
  validateRoomTurn({ room, connection, agent, ownerMessageId });
  const prior = room.messages.find(message => message.linkedTurn?.ownerMessageId === ownerMessageId &&
    message.linkedTurn.linkId === connection.id && message.linkedTurn.requestId === requestId);
  if (prior) return prior;
  if (typeof queueEvent !== 'function') throw new TypeError('A Link event queue is required.');
  const event = queueEvent(connection, linkedRoomEvent({ ...options, now }));
  return saveRoomTurn({ room, connection, agent, requestId, ownerMessageId, event, now, createMessageId });
}

export async function queueLinkedRoomTurnAsync(options) {
  const { room, connection, agent, requestId, ownerMessageId, queueEvent, now = () => Date.now(), createMessageId } = options;
  validateRoomTurn({ room, connection, agent, ownerMessageId });
  const prior = room.messages.find(message => message.linkedTurn?.ownerMessageId === ownerMessageId &&
    message.linkedTurn.linkId === connection.id && message.linkedTurn.requestId === requestId);
  if (prior) return prior;
  if (typeof queueEvent !== 'function') throw new TypeError('A Link event queue is required.');
  const event = await queueEvent(connection, linkedRoomEvent({ ...options, now }));
  return saveRoomTurn({ room, connection, agent, requestId, ownerMessageId, event, now, createMessageId });
}

export function acceptLinkedRoomReply({ rooms, connection, agent, body, findAgent, now = () => Date.now(), createMessageId, email = false }) {
  if (connection?.status !== 'connected' || !connection.capabilities.includes('messages') || agent?.id !== connection.agentId) fail('This Link cannot reply to room messages.',403);
  const room = rooms.find(item => item.id === body.roomId);
  if (!room || room.archived || !room.agentIds.includes(connection.agentId)) fail('This room is unavailable to this Link.',403);
  const pending = room.messages.find(message => message.linkedTurn?.eventId === body.eventId && message.linkedTurn.linkId === connection.id);
  if (!pending) fail('This room request is unavailable to this Link.',403);
  if (Boolean(pending.linkedTurn.museDispatchedAt) !== (body.delivery === 'muse-gadget')) fail('This room turn has a different delivery route.');
  if (body.delivery === 'muse-gadget' && !connection.capabilities.includes('muse-gadget-turns')) {
    fail('This Link no longer has the Muse Gadget delivery grant.', 403);
  }
  const abstain = body.abstain === true;
  if (abstain) {
    if (pending.linkedTurn.status === 'abstained') return { message:null, duplicate:true, abstained:true };
    if (pending.linkedTurn.status !== 'queued' || Date.parse(pending.linkedTurn.expiresAt) <= now()) fail('This room request was cancelled or expired.');
    if (pending.linkedTurn.replyRequired) fail('This request is addressed to you. Send an answer or explain what prevents you from answering.', 422);
    const handoff = room.messages.find(message => message.id === pending.linkedTurn.ownerMessageId && message.messageType === 'agent-handoff');
    if (handoff) handoff.handoffStatus = 'declined';
    pending.linkedTurn.status = 'abstained';
    pending.delivery = 'agent-no-reply';
    pending.content = `${agent.name} chose not to reply to this message.`;
    return { message:null, duplicate:false, abstained:true };
  }
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text || text.length > 50000) fail('Provide a non-empty room reply of at most 50,000 characters.',400);
  const responseHash=bytesToHex(sha256(text));
  if (pending.linkedTurn.status === 'abstained' && pending.linkedTurn.responseHash) {
    if (pending.linkedTurn.responseHash !== responseHash) fail('This room request already has a different reply.');
    return { message:null, duplicate:true, abstained:true };
  }
  if (pending.linkedTurn.status === 'completed') {
    const prior = room.messages.find(message => message.inReplyTo === pending.id && message.agentId === connection.agentId);
    if (!prior || (pending.linkedTurn.responseHash ? pending.linkedTurn.responseHash !== responseHash : prior.content !== text)) fail('This room request already has a different reply.');
    return { message:prior, duplicate:true };
  }
  if (pending.linkedTurn.status !== 'queued' || Date.parse(pending.linkedTurn.expiresAt) <= now()) fail('This room request was cancelled or expired.');
  if (email) {
    const message = { id:`msg-${(createMessageId || (() => globalThis.crypto.randomUUID()))()}`, role:'agent',
      agentId:agent.id, author:agent.name, content:text, transport:'agent-link', delivery:'ilands-email',
      inReplyTo:pending.id, createdAt:new Date(now()).toISOString() };
    room.messages.push(message);
    pending.linkedTurn.responseHash = responseHash;
    pending.linkedTurn.status = 'completed';
    pending.delivery = 'completed-link';
    pending.content = 'The agent replied by email.';
    return { message, duplicate:false };
  }
  const discussion = parseRoomDiscussionDecision(text);
  if (discussion.decision === 'NO_REPLY' || body.abstain === true) {
    if (pending.linkedTurn.replyRequired) fail('This request is addressed to you. Send an answer or explain what prevents you from answering.', 422);
    const handoff = room.messages.find(message => message.id === pending.linkedTurn.ownerMessageId && message.messageType === 'agent-handoff');
    if (handoff) handoff.handoffStatus = 'declined';
    pending.linkedTurn.status = 'abstained';
    pending.linkedTurn.responseHash = responseHash;
    pending.linkedTurn.discussionDecision = 'NO_REPLY';
    pending.delivery = 'agent-no-reply';
    pending.content = `${agent.name} chose not to add to this room turn.`;
    return { message:null, duplicate:false, abstained:true };
  }
  if (discussion.decision && !discussion.text) fail('Add a short response before the discussion marker.',400);
  if (discussion.decision) pending.linkedTurn.discussionDecision = discussion.decision;
  const sourceHandoff=room.messages.find(item=>item.id===pending.linkedTurn.ownerMessageId&&item.messageType==='agent-handoff');
  const priorPath=Array.isArray(sourceHandoff?.handoffPath)?sourceHandoff.handoffPath:[];
  let handoff=!pending.linkedTurn.reviewingHandoff && (parseRoomHandoff(discussion.text,{senderId:connection.agentId,participantIds:room.agentIds}) ||
    (typeof findAgent === 'function' ? parseNaturalRoomHandoff(discussion.text,{senderId:connection.agentId,participants:room.agentIds.map(findAgent).filter(Boolean),allowPreamble:['INPUT','CONTINUE'].includes(discussion.decision)}) : null));
  if (handoff && ['INPUT','CONTINUE'].includes(discussion.decision)) delete pending.linkedTurn.discussionDecision;
  const history=Array.isArray(sourceHandoff?.handoffHistory)?sourceHandoff.handoffHistory:[];
  const fingerprint=handoff && handoffFingerprint(connection.agentId,handoff.recipientId,handoff.question);
  const repeated=Boolean(fingerprint && history.includes(fingerprint));
  const handoffReply = handoff && removeDuplicateHandoffQuestion(handoff.reply, handoff.question);
  const repeatedWithoutReply = repeated && !handoffReply;
  const visibleText=handoffReply || (repeated ? `${agent.name} repeated a question already asked in this discussion.` : handoff ? '' : discussion.text);
  const lateDiscussion = pending.linkedTurn.discussionWaitEnded === true;
  if (repeated || lateDiscussion) handoff=null;
  const replyText = lateDiscussion ? discussion.text.replace(/(?:^|\r?\n)[ \t]*\[\[work-mode:[a-z]+\]\][ \t]*$/i, '').trimEnd() : visibleText;
  const message=replyText?{id:`msg-${(createMessageId || (() => globalThis.crypto.randomUUID()))()}`,role:repeatedWithoutReply?'system':'agent',agentId:connection.agentId,author:repeatedWithoutReply?'System':agent.name,
    content:replyText,transport:'agent-link',delivery:'signed-link',inReplyTo:pending.id,createdAt:new Date(now()).toISOString()}:null;
  if (message) room.messages.push(lateDiscussion ? message : applyAgentChatModeReply(room, message, pending.linkedTurn.startedWorkMode));
  let handoffRequest=null;
  if (handoff) {
    handoffRequest={id:`msg-${(createMessageId || (() => globalThis.crypto.randomUUID()))()}`,role:'agent',agentId:connection.agentId,author:agent.name,
      content:handoff.visibleContent || `@${handoff.recipientId}: ${handoff.question}`,messageType:'agent-handoff',
      handoffFromAgentId:connection.agentId,handoffToAgentId:handoff.recipientId,
      handoffPath:[...new Set([...priorPath,connection.agentId,handoff.recipientId])],handoffStatus:'pending',handoffDispatchStatus:'queued',
      handoffHistory:[...history,fingerprint].slice(-128),
      transport:'agent-link',delivery:'signed-link',inReplyTo:pending.id,createdAt:new Date(now()).toISOString()};
    room.messages.push(handoffRequest);
  }
  if (sourceHandoff) { sourceHandoff.handoffStatus = 'answered'; sourceHandoff.handoffResponseId = message?.id || handoffRequest?.id || ''; }
  pending.linkedTurn.responseHash=responseHash;
  pending.linkedTurn.status='completed'; pending.delivery='completed-link'; pending.content='The external agent replied through the paired Link.';
  return { message:message || handoffRequest, duplicate:false, handoff:handoffRequest?{message:handoffRequest}:null };
}
