// A call can also be filed in an ordinary conversation. Only offer the
// history shortcut for a dedicated transcript, never a chat or a fork.
export function transcriptSnapshot(room) {
  if (!room || room.archived || !room.name?.startsWith('Call · ') ||
      !(room.callId || room.description === 'Call transcript') ||
      !Array.isArray(room.agentIds) || room.agentIds.length !== 1 ||
      !Array.isArray(room.messages) || room.syncedReplyProgress ||
      room.messages.some(m => m.linkedTurn?.status === 'queued' || m.handoffStatus === 'pending' ||
        m.chatApproval?.status === 'pending' || m.forkedFromRoomId)) return null;
  return JSON.stringify([room.id, room.agentIds[0], room.name, room.createdAt, room.callId,
    room.updatedAt, room.messages.length, room.messages.at(-1)?.id]);
}

if (typeof window !== 'undefined') window.HexiGridCallHistory = Object.freeze({ transcriptSnapshot });
