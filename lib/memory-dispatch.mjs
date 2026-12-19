import { normalizeContextScope, normalizeMemoryAsOf, normalizeMemoryValidAt } from './dated-memory.mjs';
import { assertAgentActivity } from './continuity-lineage.mjs';
import { buildMemoryTurnContext as retrieve } from './memory-turn-context.mjs';
import { makeMistakeId } from './memory-mistake-identity.mjs';
import { normalizeOwnerMemory, ownerMemoryStaleness } from './owner-memory.mjs';

// Owner-note corrections are stored separately from the notes themselves.
// Reconstruct the existing signed capture key from the last content change,
// allowing later confirmation or condition changes without reviving old text.
function currentOwnerNoteTargets(entries, memories, agentId, lineageId) {
  const targets = new Map();
  const candidates = new Map();
  const sources = new Set();
  for (const entry of entries) {
    const record = entry.metadata?.memoryMistake?.record;
    if (record?.evidence?.kind === 'link-message' && record.agentId === agentId && record.lineageId === lineageId) {
      candidates.set(record.id, entry);
      sources.add(record.evidence.id);
    }
  }
  if (!candidates.size) return targets;
  for (const memory of memories || []) {
    if (memory?.agentId !== agentId || !['active', 'conditional'].includes(memory.status) || !Array.isArray(memory.revisions)) continue;
    const index = memory.revisions.findLastIndex(revision => revision?.changes?.content);
    const revision = memory.revisions[index];
    if (revision?.source?.kind !== 'agent-link-message' || !sources.has(revision.source.id) ||
        revision.changes.content.to !== memory.content) continue;
    const author = /^(agent-link|owner):(.+)$/.exec(revision.by);
    if (!author) continue;
    const id = makeMistakeId({ lineageId, author: { kind: author[1] === 'owner' ? 'owner' : 'agent', id: author[2] } },
      `owner-note-correction:${memory.id}:${index + 1}`);
    const entry = candidates.get(id);
    if (!entry || entry.createdAt !== revision.at ||
        entry.metadata.memoryMistake.record.evidence.id !== revision.source.id) continue;
    let note;
    try { note = normalizeOwnerMemory(memory); } catch { continue; }
    const audit = note.revisions.at(-1)?.audit?.hash;
    if (!audit || ownerMemoryStaleness(note).stale || (note.status === 'conditional' && !note.valid_while)) continue;
    targets.set(entry.id, { revision: audit, valid_while: note.valid_while });
  }
  return targets;
}

export function memoryScopeKey(scope) {
  return scope == null ? 'null' : JSON.stringify([scope.projectId, scope.topicId || '']);
}

// Re-read live permissions after asynchronous retrieval, including state replacement.
export function createMemoryDispatch({
  getState, findAgent, currentActiveMemoryLineage, ownerReplyMemoryPolicy, connectorPolicy,
  datedMemoryStore, localMemoryRag, buildMemoryTurnContext = retrieve
}) {
  async function currentMemoryScopeForAgent(agent, lineageId, { includeDisputed = false, asOf, validAt, roomScope } = {}) {
    if (roomScope !== undefined) return { scope: roomScope, selected: true, reason: 'room-project' };
    const inventory = await datedMemoryStore.contextScopeInventory({ lineageId,
      ...(includeDisputed ? { includeDisputed: true } : {}), ...(asOf === undefined ? {} : { asOf }),
      ...(validAt === undefined ? {} : { validAt }) });
    const available = inventory.scopes;
    const generalAvailable = available.filter(scope => scope?.projectId !== 'owner-notes');
    const availableByKey = new Map(available.map((scope) => [memoryScopeKey(scope), scope]));
    const selected = new Map();
    for (const connection of getState().agentLinks || []) {
      if (connection?.agentId !== agent.id || connection.status !== 'connected' ||
        !connection.capabilities?.includes('memory-read') || connection.memoryScope?.lineageId !== lineageId) continue;
      try {
        const normalized = normalizeContextScope({ projectId: connection.memoryScope.projectId,
          ...(connection.memoryScope.topicId === undefined ? {} : { topicId: connection.memoryScope.topicId }) });
        const current = availableByKey.get(memoryScopeKey(normalized));
        if (current) selected.set(memoryScopeKey(current), current);
      } catch { /* Invalid or stale Link scope is not a selection. */ }
    }
    if (selected.size > 1) return { scope: null, selected: false, reason: 'ambiguous-link-selection' };
    if (selected.size === 1) return { scope: selected.values().next().value, selected: true, reason: 'selected-link-scope' };
    if (generalAvailable.length === 1 && inventory.unscopedCount === 0) return { scope: generalAvailable[0], selected: true, reason: 'single-current-scope' };
    if (generalAvailable.length === 0 && inventory.unscopedCount > 0) return { scope: null, selected: true, reason: 'single-unscoped-scope' };
    return { scope: null, selected: false, reason: generalAvailable.length || inventory.unscopedCount ? 'scope-ambiguous' : 'scope-empty' };
  }

  async function memoryTurnContextForAgent(agent, { latestMessage = '', currentTask = '', includeDisputed = false, asOf, validAt,
    includeOwnerNoteWarnings = false, includeProjectDecision = false, approved = false, roomScope } = {}) {
    const empty = (status, reason) => ({ status, text: '', identityCount: 0, factCount: 0, omittedCount: 0, reason });
    const originalState = getState();
    const memoriesEnabled = () => agent?.useMemories !== false;
    if (!memoriesEnabled()) return empty('disabled', 'memories-disabled');
    if (typeof includeDisputed !== 'boolean') return empty('empty', 'invalid-lifecycle-options');
    if (typeof includeOwnerNoteWarnings !== 'boolean' || typeof approved !== 'boolean') return empty('empty', 'invalid-owner-note-options');
    let selectedAsOf;
    try { selectedAsOf = normalizeMemoryAsOf(asOf); }
    catch { return empty('empty', 'invalid-as-of'); }
    let selectedValidAt;
    try { selectedValidAt = normalizeMemoryValidAt(validAt); }
    catch { return empty('empty', 'invalid-valid-at'); }
    const lineageId = currentActiveMemoryLineage(agent);
    if (!lineageId) return empty('unavailable', 'agent-lineage-inactive');
    assertAgentActivity(agent);
    const ownerNoteAuthorityCurrent = () => {
      if (!includeOwnerNoteWarnings) return true;
      try {
        if (getState() !== originalState || findAgent(agent.id) !== agent || agent.useMemories === false ||
            currentActiveMemoryLineage(agent) !== lineageId) return false;
        assertAgentActivity(agent);
        return !ownerReplyMemoryPolicy(approved);
      } catch { return false; }
    };
    try {
      const selection = await currentMemoryScopeForAgent(agent, lineageId, { includeDisputed, asOf: selectedAsOf, validAt: selectedValidAt, roomScope });
      if (!memoriesEnabled()) return empty('disabled', 'memories-disabled');
      if (currentActiveMemoryLineage(agent) !== lineageId) return empty('unavailable', 'agent-lineage-changed');
      if (!selection.selected && !includeOwnerNoteWarnings) return empty('empty', selection.reason);
      if (!ownerNoteAuthorityCurrent()) return empty('unavailable', 'owner-note-authorization-changed');
      // Dated facts are owned by the stable lineage; agentId is authorship metadata
      // and may name the pre-restore profile that first recorded a still-current fact.
      const context = await buildMemoryTurnContext({ store: datedMemoryStore, rag: localMemoryRag, lineageId,
        rankingAgentId: agent.id,
        scope: selection.selected ? selection.scope : null, includeFacts: selection.selected,
        includeProjectDecision,
        ...(includeOwnerNoteWarnings ? { ownerNoteAgentId: agent.id,
          ownerNoteTargets: entries => ownerNoteAuthorityCurrent()
            ? currentOwnerNoteTargets(entries, originalState.memories, agent.id, lineageId) : new Map() } : {}),
        latestMessage, currentTask, includeDisputed, asOf: selectedAsOf, validAt: selectedValidAt, useMemories: true });
      if (!memoriesEnabled()) return empty('disabled', 'memories-disabled');
      if (currentActiveMemoryLineage(agent) !== lineageId) return empty('unavailable', 'agent-lineage-changed');
      if (!ownerNoteAuthorityCurrent()) return empty('unavailable', 'owner-note-authorization-changed');
      const dispatchSelection = includeOwnerNoteWarnings ? {
        lineageId, includeDisputed, asOf: selectedAsOf, validAt: selectedValidAt,
        factsSelected: selection.selected,
        scopeKey: selection.selected ? memoryScopeKey(selection.scope) : null
      } : null;
      if (!selection.selected) return dispatchSelection ? { ...context, dispatchSelection } : context;
      const currentSelection = await currentMemoryScopeForAgent(agent, lineageId, { includeDisputed, asOf: selectedAsOf, validAt: selectedValidAt, roomScope });
      if (!memoriesEnabled()) return empty('disabled', 'memories-disabled');
      if (currentActiveMemoryLineage(agent) !== lineageId) return empty('unavailable', 'agent-lineage-changed');
      if (!ownerNoteAuthorityCurrent()) return empty('unavailable', 'owner-note-authorization-changed');
      if (!currentSelection.selected || memoryScopeKey(currentSelection.scope) !== memoryScopeKey(selection.scope)) {
        return empty('unavailable', 'memory-scope-changed');
      }
      return dispatchSelection ? { ...context, dispatchSelection } : context;
    } catch { return empty('unavailable', 'memory-retrieval-unavailable'); }
  }

  // Bind each prepared authorization to the live workspace without copying
  // the workspace, its credentials or its contents into a dispatch packet.
  const workspaceByAuthorization = new WeakMap();
  function signedLinkMemoryScope(agent, connection, expected = null) {
    if (!agent || !connection || findAgent(agent.id) !== agent || agent.useMemories === false) return null;
    const workspace = getState();
    if (expected && (workspaceByAuthorization.get(expected) !== workspace || expected.linkId !== connection.id)) return null;
    const current = (workspace.agentLinks || []).find((item) => item?.id === connection.id);
    const tokenHash = expected?.tokenHash || connection.tokenHash || '';
    if (!current || current.agentId !== agent.id || !tokenHash || current.tokenHash !== tokenHash || current.status !== 'connected' ||
      !Array.isArray(current.capabilities) || !current.capabilities.includes('memory-read')) return null;
    const lineageId = currentActiveMemoryLineage(agent);
    if (!lineageId || current.memoryScope?.lineageId !== lineageId) return null;
    let scope;
    try {
      scope = normalizeContextScope({ projectId: current.memoryScope.projectId,
        ...(current.memoryScope.topicId === undefined ? {} : { topicId: current.memoryScope.topicId }) });
    } catch { return null; }
    if (expected && (expected.lineageId !== lineageId || memoryScopeKey(expected.scope) !== memoryScopeKey(scope))) return null;
    if (connectorPolicy('read_own_memory', 'medium', true, { external: true })) return null;
    const grant = { linkId: current.id, tokenHash, lineageId, scope };
    workspaceByAuthorization.set(grant, workspace);
    return grant;
  }

  async function memoryTurnContextForSignedLink(agent, connection, { latestMessage = '' } = {}) {
    const empty = (status, reason) => ({ context: { status, text: '', identityCount: 0, factCount: 0, omittedCount: 0, reason }, authorization: null });
    if (agent?.useMemories === false) return empty('disabled', 'memories-disabled');
    const initial = signedLinkMemoryScope(agent, connection);
    if (!initial) return empty('unavailable', 'link-memory-not-authorized');
    const includesScope = (scopes, scope) => Array.isArray(scopes) && scopes.some((candidate) => memoryScopeKey(candidate) === memoryScopeKey(scope));
    try {
      assertAgentActivity(agent);
      const available = await datedMemoryStore.listContextScopes({ lineageId: initial.lineageId });
      const afterScopeRead = signedLinkMemoryScope(agent, connection, initial);
      if (!afterScopeRead || !includesScope(available, initial.scope)) return empty('unavailable', 'link-memory-authorization-changed');
      const context = await buildMemoryTurnContext({ store: datedMemoryStore, rag: localMemoryRag,
        rankingAgentId: agent.id,
        lineageId: initial.lineageId, scope: initial.scope, latestMessage, useMemories: true });
      const afterBuild = signedLinkMemoryScope(agent, connection, initial);
      if (!afterBuild) return empty('unavailable', 'link-memory-authorization-changed');
      const currentScopes = await datedMemoryStore.listContextScopes({ lineageId: initial.lineageId });
      const beforeReturn = signedLinkMemoryScope(agent, connection, initial);
      if (!beforeReturn || !includesScope(currentScopes, initial.scope)) return empty('unavailable', 'link-memory-authorization-changed');
      const authorization = context.text ? Object.assign(initial, { agent, connection }) : null;
      return { context, authorization };
    } catch { return empty('unavailable', 'memory-retrieval-unavailable'); }
  }

  function assertSignedLinkMemoryDispatchAllowed(authorization) {
    if (!authorization) return;
    if (!signedLinkMemoryScope(authorization.agent, authorization.connection, authorization)) {
      throw Object.assign(new Error('Signed Link memory authorization changed before model dispatch.'), { status: 409, code: 'LINK_MEMORY_AUTHORIZATION_CHANGED' });
    }
  }

  return { currentMemoryScopeForAgent, memoryTurnContextForAgent, signedLinkMemoryScope,
    memoryTurnContextForSignedLink, assertSignedLinkMemoryDispatchAllowed };
}
