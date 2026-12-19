import { linkPayloadDigest } from './agent-link.mjs';
import { publicTaskRun } from './task-routes.mjs';

// Hold only active requests here. Completed requests travel with the saved task or run.
const pending = new WeakMap();

export async function withLinkedTaskRequest(ctx, connection, body, res, dispatch, publicTask) {
  const { state, json } = ctx;
  if (typeof body.requestId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{7,159}$/.test(body.requestId)) {
    return json(res, 400, { error: 'Choose a stable requestId of 8 to 160 letters, digits, dots, dashes, underscores or colons.' });
  }
  const key = linkPayloadDigest([connection.id, connection.agentId, body.operation, body.requestId]);
  const digest = linkPayloadDigest(body);
  const busy = () => json(res, 409, { error: 'This request is still in progress. Check its status before retrying with the same requestId.' });
  const active = pending.get(state) ?? new Set();
  if (active.has(key)) return busy();
  const creating = body.operation === 'create';
  const prior = (creating ? state.tasks : state.taskRuns).find(item => item.linkRequest?.key === key);
  if (prior) {
    if (prior.linkRequest.digest !== digest) return json(res, 409, { error: 'This requestId already identifies different work.' });
    const blocked = ctx.connectorPolicy('read_local', 'low', false, { external: true });
    if (blocked) return json(res, blocked.denied ? 403 : 409, blocked);
    if (creating) {
      if (prior.sourceLinkId !== connection.id || prior.createdByAgentId !== connection.agentId)
        return json(res, 403, { error: 'This task is no longer available to this Link.' });
      return json(res, 200, { replayed: true, task: publicTask(prior) });
    }
    if (prior.taskId !== body.taskId || prior.agentId !== connection.agentId)
      return json(res, 403, { error: 'This result is unavailable to this Link.' });
    if (prior.status === 'running') return busy();
    if (prior.status !== 'completed') return json(res, 409, { replayed: true, ok: false, run: publicTaskRun(prior),
      error: 'This run stopped. Check its activity before requesting another run.' });
    return json(res, 200, { replayed: true, ok: true, run: publicTaskRun(prior) });
  }
  pending.set(state, active);
  active.add(key);
  try { return await dispatch({ key, digest }); }
  finally { active.delete(key); }
}
