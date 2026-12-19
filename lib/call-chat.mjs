import { randomUUID } from 'node:crypto';

/** Calls are saved conversations in the existing local Chat store. No audio is retained. */
export function recordCallChatTurn(state, { connection, call, role, text, turnKey = '' } = {}) {
  if (call?.status !== 'active' || !connection || connection.status !== 'connected' || call.linkId !== connection.id ||
      !['user', 'agent'].includes(role) || !connection.agentId) return null;
  const content = String(text || '').trim().slice(0, 20_000);
  if (!content) return null;
  const createdAt = new Date().toISOString();
  state.rooms ||= [];
  let room = call.transcriptRoomId
    ? state.rooms.find(item => item.id === call.transcriptRoomId && !item.archived && item.agentIds?.includes(connection.agentId))
    : state.rooms.find(item => item.callId === call.id);
  if (call.transcriptRoomId && !room) return null;
  if (!room) {
    const timestamp = createdAt.slice(0, 19).replace('T', ' ') + ' UTC';
    const base = `Call · ${connection.identity?.name || 'Agent'}`;
    let name = `${base} · ${timestamp}`;
    for (let n = 2; state.rooms.some(item => item.name === name); n++) name = `${base} (${n}) · ${timestamp}`;
    room = { id: `room-${randomUUID()}`, name,
      description: 'Voice call transcript saved on this device.', agentIds: [connection.agentId], messages: [],
      callId: call.id, callLinkId: connection.id, createdAt, workMode: 'converse' };
    state.rooms.push(room);
  }
  if (!call.transcriptRoomId && room.callLinkId !== connection.id) return null;
  if (turnKey && room.messages.some(item => item.callId === call.id && item.callTurnKey === turnKey)) return room;
  room.messages.push({ id: `msg-${randomUUID()}`, role, agentId: role === 'agent' ? connection.agentId : null,
    author: role === 'agent' ? connection.identity?.name || 'Agent' : 'You', content, createdAt,
    source: 'voice-call', callId: call.id, ...(turnKey ? { callTurnKey: turnKey } : {}) });
  return room;
}
