import { evaluateTaskOutput } from '../public/task-output-checks.mjs';

// Deliver only to a still-active room containing the agent. The run ID is a
// stable key so a repeated delivery attempt cannot create a second message.
export function deliverTaskOutput({ task, run, agent, rooms, now, allowed = true }) {
  if (!task?.deliveryRoomId || task.kind !== 'automation') return null;
  if (!allowed) return { status:'unavailable', reason:'The agent cannot currently send messages to this chat.' };
  if (!String(run?.output || '').trim()) return { status:'unavailable', reason:'The run returned no message to send.' };
  if (!run.id || run.kind === 'review' || (run.taskId && run.taskId !== task.id) ||
      (task.lastRunId && task.lastRunId !== run.id) || (task.agentId && task.agentId !== agent?.id) ||
      (run.agentId && run.agentId !== agent?.id)) {
    return { status:'unavailable', reason:'The result does not belong to this task and agent.' };
  }
  const room = (rooms || []).find(item => item.id === task.deliveryRoomId && !item.archived);
  if (!room || !Array.isArray(room.agentIds) || !room.agentIds.includes(agent?.id)) {
    return { status:'unavailable', reason:'The selected chat is unavailable or no longer includes this agent.' };
  }
  const deliveredAt = now();
  const checks = evaluateTaskOutput(task.verificationChecks, run.output, deliveredAt);
  if ((checks && checks.status !== 'passed') || (run.verification && run.verification.status !== 'passed')) {
    return { status:'unavailable', reason:'Held for review because the result did not pass the configured reply checks.' };
  }
  if (run.status && run.status !== 'completed') {
    return { status:'unavailable', reason:'The run did not complete successfully.' };
  }
  if (!Array.isArray(room.messages)) room.messages = [];
  const messageId = `task-result-${run.id}`;
  const inserted = !room.messages.some(message => message.id === messageId);
  if (inserted) {
    room.messages.push({ id:messageId, role:'agent', agentId:agent.id, author:agent.name,
      content:run.output, createdAt:deliveredAt, taskRunId:run.id });
  }
  return { status:'delivered', roomId:room.id, messageId, inserted };
}
