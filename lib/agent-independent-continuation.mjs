import { randomUUID } from 'node:crypto';
import { PROFILE_RETURN_PURPOSE, revokeAgentLink } from './agent-link.mjs';
import { PROFILE_SYNC_KINDS, hasSavedLinkedProfile } from './agent-link-profile-sync.mjs';
import { setAutonomy } from './agent-autonomy.mjs';

const fail = (message, status = 409) => { throw Object.assign(new Error(message), { status }); };

export async function linkedMemoryCoverage(store, lineageId) {
  const records = await store.recall({ lineageId, from: '0001-01-01', to: '9999-12-31' });
  let count = 0, first, last;
  for (const record of records) {
    if (record.metadata?.linkedProfile?.kind !== 'memory') continue;
    count++;
    if (record.date && (!first || record.date < first)) first = record.date;
    if (record.date && (!last || record.date > last)) last = record.date;
  }
  return { count, first, last };
}

// Recheck the owner's choice after model validation and at the encrypted write
// boundary. Disconnection during a paired review must never imply consent to
// continue from the saved profile alone. A return-only Link is unrelated.
export function reviewedProfileLink(state, agent, body) {
  if (!body || body.approved !== true) fail('Confirm switching this profile to the selected model.');
  if (typeof body.model !== 'string' || !body.model.trim() ||
      ['codexPoolAccountId', 'codexPoolWorkspaceRef', 'modelReasoningEffort', 'reviewedSyncAt']
        .some(key => body[key] !== undefined && typeof body[key] !== 'string')) {
    fail('Choose a profile and an available chat model.', 400);
  }
  const incoming = state.agentLinks.filter(link => link.agentId === agent.id && link.purpose !== PROFILE_RETURN_PURPOSE);
  if (body.disconnected === true) {
    if (body.linkId !== undefined || body.reviewedSyncAt !== undefined || typeof body.reviewedProfileAt !== 'string') {
      fail('Review the disconnected profile before switching.', 400);
    }
    // A protected backup can carry a revoked-looking placeholder while a
    // device is still restoring the real pairing credential.
    if (incoming.some(link => link.restoreLinkSyncPending)) fail('Finish restoring this Link before changing its response model.');
    if (!['agent-link', 'ilands-link'].includes(agent.transport) ||
        incoming.some(link => !['revoked', 'stale'].includes(link.status))) {
      fail('The incoming Link changed. Review this profile again.');
    }
    if (body.reviewedProfileAt !== (agent.updatedAt || agent.createdAt || '')) {
      fail('The saved profile changed. Review it again before switching.');
    }
    if (body.acceptPartialSync !== true) {
      fail('Confirm that only the records already saved here will carry over.');
    }
    return null;
  }
  if (typeof body.linkId !== 'string' || !body.linkId) fail('Choose a paired profile.', 400);
  const links = incoming.filter(link => link.status === 'connected');
  const link = links[0];
  if (links.length !== 1 || link.id !== body.linkId) fail('The incoming Link changed. Review this profile again.');
  if (link.restoreLinkSyncPending) fail('Finish restoring this Link before changing its response model.');
  const syncedAt = Number.isFinite(Date.parse(link.lastProfileSyncAt)) ? new Date(link.lastProfileSyncAt).toISOString() : '';
  if (!syncedAt && !(Array.isArray(link.syncedKinds) && PROFILE_SYNC_KINDS.some(kind => link.syncedKinds.includes(kind)))) {
    if (!hasSavedLinkedProfile(agent)) fail('Sync the profile to HexiGrid before switching to an independent model.');
    if (body.acceptPartialSync !== true) fail('Review the previously saved profile. This Link has no transfer history.');
  }
  if (body.reviewedSyncAt !== undefined && body.reviewedSyncAt !== syncedAt) {
    fail('New records arrived. Review the latest sync before switching.');
  }
  if (link.syncIssue && body.acceptPartialSync !== true) {
    fail('A transfer failed. Retry the sync or confirm continuing with only the records already saved here.');
  }
  return link;
}

export async function independentModelSelection(route, provider, reasoningEffort, vault, sessions) {
  if (!route || route.browser || (!route.harnessId && (!provider || provider.id !== route.providerId))) {
    fail('Choose an available chat model on this computer.', 400);
  }
  if (reasoningEffort === null) fail('Choose a thinking level supported by this model.', 400);
  // Registration reads the saved OAuth identity locally without refreshing
  // tokens or sending a request to the model provider.
  if (provider?.hasKey) {
    const saved = sessions ? sessions.registration(provider.id) : vault.get(provider.id);
    if (!await saved.catch(() => null)) fail('Reconnect this model account on this computer before switching.');
  }
  return { model: route.id, modelReasoningEffort: reasoningEffort,
    harness: route.harnessId === 'claude-code' ? 'claude-code' : 'codex' };
}

function assignIndependentModel(state, agent, selection, updatedAt) {
  // Retain the same identity, lineage, source references, permissions and chat history.
  // The new model must not inherit permission for unattended work or email wake.
  setAutonomy(agent, false, state.rooms);
  if (agent.autonomy) {
    agent.autonomy.allowMetered = false;
    agent.autonomy.allowWakeEmail = false;
  }
  let paused = 0;
  for (const task of state.tasks) {
    if (task.agentId !== agent.id || !['running', 'waiting_approval'].includes(task.status)) continue;
    Object.assign(task, { status: 'paused', nextRunAt: null, updatedAt,
      lastError: 'Paused after changing the response model. Review this task before resuming.' });
    paused++;
  }
  agent.bindings ||= { identities: [], routes: [], tools: {}, devices: {} };
  agent.bindings.cognition = { model: selection.model };
  Object.assign(agent, {
    transport: 'local-opencode', status: 'local_ready', harness: selection.harness,
    model: selection.model, modelReasoningEffort: selection.modelReasoningEffort,
    codexPoolAccountId: selection.accountId, codexPoolWorkspaceRef: selection.workspaceRef,
    ilandsChatEmail: false, ilandsChatEmailSender: '', dotWake: null,
    learnFromConversations: agent.learnFromConversations === true, updatedAt
  });
  return paused;
}

// A failed encrypted write must leave the live profile and its Link intact.
// Use one event identity across the private snapshot and the live commit.
export async function saveIndependentContinuation({ state, link, agentId = link?.agentId, selection, saveState, check, onCommit, receipt }) {
  const at = new Date().toISOString();
  const eventId = link && 'link-event-' + randomUUID();
  let record;
  function apply(target, staged) {
    const profile = target.agents.find(item => item.id === agentId);
    const paused = assignIndependentModel(target, profile, selection, at);
    receipt?.(target, profile, paused);
    return link ? revokeAgentLink(target.agentLinks.find(item => item.id === link.id), { staged, at, eventId }) : null;
  }
  await saveState({
    assertAuthorized: check,
    prepareSnapshot(snapshot) { apply(snapshot, true); return snapshot; },
    commit() { onCommit?.(); record = apply(state, false); }
  });
  return record;
}
