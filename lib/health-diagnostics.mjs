import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { agentLinkHealth } from './agent-link.mjs';
import { directModelQuota, isModelQuotaError } from './model-quota.mjs';

// Recreate only this process's missing discovery record. A foreign or
// malformed record, a symlink, or a lost instance lock requires inspection.
export function checkRuntimeIdentity(runtimeFile, lockFile, identity) {
  function read(file) {
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return null;
    if (!stat.isFile() || stat.size > 4096) throw Error();
    return JSON.parse(readFileSync(file, 'utf8'));
  }
  try {
    const lock = read(lockFile);
    if (!identity?.instanceId || identity.pid !== process.pid || lock?.product !== 'hexigrid' ||
        lock.instanceId !== identity.instanceId || lock.pid !== identity.pid) return 'conflict';
    const current = read(runtimeFile);
    if (current !== null) {
      return Object.keys(identity).every(key => current[key] === identity[key]) ? 'healthy' : 'conflict';
    }
    writeFileSync(runtimeFile, JSON.stringify(identity), { flag: 'wx', mode: 0o600 });
    return 'restored';
  } catch { return 'conflict'; }
}

const areas = {
  providers: ['Model connections', 'providers'], link: ['Agent Link', 'device-sharing'],
  memory: ['Memory', 'memory'], workers: ['Task worker', 'tasks'], host: ['Local host', 'setup']
};
function check(id, status, detail, nextStep = '') {
  const [label, view] = areas[id];
  return { id, label, status, detail, nextStep, view };
}

function providers({ state, actor, allowedModel, catalogError, isLinked }) {
  const profiles = actor ? [actor] : state.agents;
  const models = new Set(profiles.filter(agent => !isLinked(agent) &&
    ['local-opencode', 'browser'].includes(agent.transport)).map(agent => agent.model || state.settings.model));
  if (!actor && state.settings.model) models.add(state.settings.model);
  const enabled = actor ? [] : state.providers.filter(item => item.enabled !== false || item.invalid || item.requiresLocalApproval);
  const missing = enabled.some(item => item.invalid || item.lastError || item.requiresLocalApproval ||
    ((!item.capabilities || item.capabilities.includes('chat')) &&
      !item.modelIds?.some(id => allowedModel('provider:' + item.id + ':' + id))));
  let limited = false;
  for (const id of models) {
    const route = id && allowedModel(id);
    const provider = route?.providerId && state.providers.find(item => item.id === route.providerId);
    if (!route || provider?.lastError) return check('providers', 'attention',
      'An assigned model is unavailable.', 'Check sign-in, model availability and the cost policy.');
    try { directModelQuota(state, id, provider); }
    catch (error) {
      if (!isModelQuotaError(error)) throw error;
      limited = true;
    }
  }
  if (missing || (!actor && catalogError)) return check('providers', 'attention',
    'A saved connection needs review.', 'Check sign-in, local approval and allowed models.');
  if (limited) return check('providers', 'recovering',
    'A model is in a recorded cooldown.', 'Wait for the cooldown to expire. No requests were repeated.');
  return models.size || enabled.length ? check('providers', 'healthy',
    'Local connection checks passed. No model request was sent.') :
    check('providers', 'idle', 'No local model assignment to check.');
}

function links({ state, actor, reconnecting }, now) {
  const paired = state.agentLinks.filter(link => (!actor || link.agentId === actor.id) && link.status === 'connected');
  if (paired.some(link => link.restoreLinkSyncPending || !link.tokenHash || link.syncIssue?.kind)) {
    return check('link', 'attention', 'A saved Link needs credential or profile sync review.',
      'Check the saved connection and profile sync before pairing again.');
  }
  if (!actor && reconnecting) return check('link', 'recovering',
    'The existing relay is reconnecting.', 'Keep the saved pairing while the relay reconnects.');
  if (!paired.length) return check('link', 'idle', 'No active pairings.');
  const heartbeats = paired.map(link => agentLinkHealth(link, now));
  const online = heartbeats.filter(health => health.state === 'online').length;
  const off = heartbeats.filter(health => health.state === 'status-off').length;
  const result = check('link', online === paired.length ? 'healthy' : 'idle',
    `${online} of ${paired.length} paired connections have a current heartbeat.` +
      (off ? ` Heartbeat status is off for ${off}.` : ''),
    online + off === paired.length ? '' : 'Resume the saved Link on the other device if needed. Idle pairings are preserved.');
  // A profile can have multiple pairings. Never attribute one Link's timestamp to another.
  if (heartbeats.length === 1) result.heartbeat = heartbeats[0];
  return result;
}

function memory({ state, actor, memoryWorker, memoryAllowed }) {
  const profiles = actor ? [actor] : state.agents;
  const lineage = new Map(profiles.map(agent => [agent.id, agent.continuityLineage?.id]));
  if (state.memoryMaintenanceReports?.some(report => report?.lineageId &&
      lineage.get(report.agentId) === report.lineageId && ['review-needed', 'incomplete'].includes(report.status))) {
    return check('memory', 'attention', 'A memory review is pending.', 'Review flagged records before making changes.');
  }
  const learning = profiles.filter(agent => agent.learnFromConversations);
  if (!learning.length) return check('memory', 'idle', actor
    ? 'Automatic learning is off for this agent. Saved memories remain.'
    : profiles.length ? 'No agent has Learn from conversations enabled. Saved memories remain.' : 'No agents to check.',
    profiles.length ? 'For a specific fact, say “Remember this: …” in a one-on-one HexiGrid chat with memory enabled. Automatic learning is optional under Agents → Edit → Memory & learning.' : '');
  if (state.memoryLearningPaused) return check('memory', 'idle', 'Conversation learning is paused.',
    'Review memory settings before resuming.');
  if (!learning.some(memoryAllowed)) return check('memory', 'idle', 'Current policy blocks conversation learning.');
  if (!memoryWorker?.started || memoryWorker.error) return check('memory', 'attention',
    'The learning worker or its queue is unavailable.', 'Check memory settings and local storage.');
  return check('memory', 'healthy', actor || !Number.isSafeInteger(memoryWorker.queued) ?
    'The learning worker is running.' : `The learning worker is running with ${memoryWorker.queued} queued sources.`);
}

function workers({ state, actor, taskTickAt, readOnly, stopping }, now) {
  if (!readOnly && !stopping && taskTickAt === 0) return check('workers', 'recovering',
    'Waiting for the first scheduler check-in.');
  if (readOnly || stopping || !taskTickAt || now - taskTickAt > 15000) return check('workers', 'attention',
    'The task scheduler has no recent check-in.', 'Check the local host before starting more work.');
  const tasks = actor ? state.tasks.filter(task => task.agentId === actor.id) : state.tasks;
  if (tasks.some(task => task.status === 'failed' || (task.status === 'paused' && task.lastError))) {
    return check('workers', 'attention', 'A failed or paused task needs review.',
      'Check saved actions and results before running the task again.');
  }
  if (tasks.some(task => task.status === 'running' && task.retryCount > 0 && task.nextRunAt)) {
    return check('workers', 'recovering', 'The scheduler has a retry pending.', 'Check the existing run before starting another.');
  }
  return check('workers', 'healthy', 'The task scheduler checked in recently.');
}

function host({ readOnly, stopping, vaultReady, runtime, network, tls }) {
  if (readOnly || stopping || !vaultReady) return check('host', 'attention',
    'Local storage or the credential vault is unavailable.', 'Check the host and unlock protected storage.');
  if (runtime === 'conflict') return check('host', 'attention',
    'Local host discovery could not be verified.', 'Check that only one host uses this workspace.');
  if (network && !tls) return check('host', 'attention', 'Secure network access is unavailable.', 'Check the host certificate.');
  return check('host', 'healthy', network ? 'The host is listening with HTTPS.' : 'The local host is listening on this computer.');
}

// Construct every field from bounded local facts. No names, diagnostics,
// model IDs, paths, messages, secrets or provider responses are serialized.
export function healthDiagnostics(context, now = Date.now()) {
  const { state, actor, recoveredAt } = context;
  if (actor !== undefined && (!actor?.id || !state.agents.includes(actor))) throw Error('Profile unavailable.');
  const checks = [providers(context), links(context, now), memory(context), workers(context, now)];
  if (!actor) checks.push(host(context));
  const status = ['attention', 'recovering'].find(value => checks.some(item => item.status === value)) || 'healthy';
  const recoveries = !actor && Number.isSafeInteger(recoveredAt) && now - recoveredAt < 86400000 ?
    [{ id: 'host', detail: 'Restored the missing local host discovery record.', at: new Date(recoveredAt).toISOString() }] : [];
  return { ...(context.appVersion && { appVersion: context.appVersion }), checkedAt: new Date(now).toISOString(), status, checks, recoveries };
}
