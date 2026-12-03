// Deliver only to a still-active room containing the agent. The run ID is a
// stable key so a repeated delivery attempt cannot create a second message.
export function deliverTaskOutput({ task, run, agent, rooms, now, allowed = true }) {
  if (!task?.deliveryRoomId || task.kind !== 'automation') return null;
  if (!allowed) return { status:'unavailable', reason:'The agent cannot currently send messages to this chat.' };
  if (!String(run?.output || '').trim()) return { status:'unavailable', reason:'The run returned no message to send.' };
  const room = (rooms || []).find(item => item.id === task.deliveryRoomId && !item.archived);
  if (!room || !Array.isArray(room.agentIds) || !room.agentIds.includes(agent?.id)) {
    return { status:'unavailable', reason:'The selected chat is unavailable or no longer includes this agent.' };
  }
  if (!Array.isArray(room.messages)) room.messages = [];
  const messageId = `task-result-${run.id}`;
  const inserted = !room.messages.some(message => message.id === messageId);
  if (inserted) {
    room.messages.push({ id:messageId, role:'agent', agentId:agent.id, author:agent.name,
      content:run.output, createdAt:now(), taskRunId:run.id });
  }
  return { status:'delivered', roomId:room.id, messageId, inserted };
}
