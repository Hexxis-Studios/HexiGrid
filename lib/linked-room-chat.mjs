import crypto from 'node:crypto';
import { queueAgentLinkEvent } from './agent-link.mjs';
import { acceptLinkedRoomReply as acceptRoomReply, queueLinkedRoomTurn as queueRoomTurn } from './linked-room-chat-core.mjs';

export function queueLinkedRoomTurn(options) {
  return queueRoomTurn({ ...options, queueEvent: queueAgentLinkEvent, createMessageId: crypto.randomUUID });
}

export function acceptLinkedRoomReply(options) {
  return acceptRoomReply({ ...options, createMessageId: crypto.randomUUID });
}
