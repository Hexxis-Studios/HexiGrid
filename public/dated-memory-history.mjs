import { ensureDate, iso, safeClone, boundedString, normalizeStatus, normalizeVerification, normalizeImportance, normalizeIdentityAnchor,
  normalizeValidWhile, normalizeValidTime, validateValidityWindow, normalizeVerifyBy, isStale, normalizeEvidence, normalizeContextScope,
  normalizeChanges, assertMemoryWriteRiskSafe } from './dated-memory-schema.mjs';
import { assertContinuitySafe, stableContinuityJson } from './continuity-security.mjs';
import { memoryWriteRiskLimits } from './memory-risk.mjs';
import { materializeEntityRegistry, normalizeEntityEvent } from './memory-entities.mjs';

const utf8 = new TextEncoder();
export const DATED_MEMORY_FORMAT = 'hexigrid-dated-memory';
export const DATED_MEMORY_VERSION = 1;
const LINEAGE_ID = /^lineage-[0-9a-f-]{36}$/i;
const AGENT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/;
const ENTRY_ID = /^memory-[0-9a-f-]{36}$/i;
const REVISION_ID = /^revision-[0-9a-f-]{36}$/i;
const EVALUATION_ID = /^evaluation-[0-9a-f-]{36}$/i;
const CONFLICT_ID = /^conflict-[0-9a-f-]{36}$/i;
const CONFLICT_RETRACTION_ID = /^conflict-retraction-[0-9a-f-]{36}$/i;
const LEARNING_SOURCE_ID = /^(?:link-message|link-event|feedback)-[A-Za-z0-9-]{8,160}$/;
const CURRENT_STATUSES = new Set(['active', 'conditional']);
const ORIGIN_KINDS = new Set(['owner-entry', 'agent-proposal', 'automatic-learning', 'legacy-unknown']);
const CONFLICT_RELATIONS = new Set(['contradicts', 'supersedes']);
const AUDIT_HASH = /^[0-9a-f]{64}$/;
const AUDIT_GENESIS = '0'.repeat(64);
const MAX_TEXT_BYTES = memoryWriteRiskLimits.textBytes;
const MAX_METADATA_BYTES = 16 * 1024;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_ENTRIES_PER_DAY = 10000;

function ensureLineageId(value) {
  const lineageId = String(value || '').toLowerCase();
  if (!LINEAGE_ID.test(lineageId)) throw new Error('Memory logs require a valid continuity lineage.');
  return lineageId;
}

function ensureAgentId(value) {
  const agentId = String(value || '').trim();
  if (!AGENT_ID.test(agentId)) throw new Error('Memory logs require a valid agent identity.');
  return agentId;
}

function normalizeOriginKind(value) {
  const originKind = value === undefined ? 'legacy-unknown' : String(value);
  if (!ORIGIN_KINDS.has(originKind)) throw new Error('Memory origin kind is invalid.');
  return originKind;
}

function defaultImportance(originKind) {
  if (originKind === 'owner-entry') return 1;
  if (originKind === 'agent-proposal' || originKind === 'automatic-learning') return 0.4;
  return 0.5;
}

function normalizeAudit(value) {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    Object.keys(value).some((key) => !['sequence', 'previousHash', 'hash'].includes(key)) ||
    !Number.isSafeInteger(value.sequence) || value.sequence < 1 ||
    !AUDIT_HASH.test(String(value.previousHash || '')) || !AUDIT_HASH.test(String(value.hash || ''))) {
    throw new Error('Memory audit link is invalid.');
  }
  return { sequence: value.sequence, previousHash: value.previousHash, hash: value.hash };
}

function auditPayload(event) {
  const { audit, sourceFile, chunkIndex, ...payload } = event;
  return payload;
}

function normalizeLearningSource(source) {
  if (!source || typeof source !== 'object' || Array.isArray(source) || !['agent-link-message', 'owner-feedback'].includes(source.kind)) throw new Error('Memory correction source is invalid.');
  const sourceId = String(source.id ?? '');
  if (!LEARNING_SOURCE_ID.test(sourceId)) throw new Error('Memory correction source ID is invalid.');
  const text = String(source.text ?? '');
  if (!text.trim() || utf8.encode(text).length > MAX_TEXT_BYTES) throw new Error('Memory correction source is empty or too large.');
  const linkId = source.kind === 'agent-link-message' ? boundedString(source.linkId, 160, 'Memory correction link ID', { required: true }) : '';
  return { kind: source.kind, id: sourceId, text, createdAt: iso(source.createdAt), ...(linkId ? { linkId } : {}) };
}

function normalizeLearning(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Memory correction evidence is invalid.');
  return {
    source: normalizeLearningSource(value.source),
    expectedNextBehavior: boundedString(value.expectedNextBehavior, 4096, 'Expected next behavior', { required: true })
  };
}

function normalizeEntry(input, { lineageId, date, now }) {
  const createdAt = iso(input?.createdAt || now);
  if (createdAt.slice(0, 10) !== date) throw new Error('A memory entry timestamp must match its dated log.');
  if (input?.kind === 'entity') {
    const event = normalizeEntityEvent(input, { lineageId, date, now: createdAt });
    if (input.audit !== undefined) event.audit = normalizeAudit(input.audit);
    assertContinuitySafe(event);
    return event;
  }
  if (input?.kind === 'conflict') {
    const conflictId = String(input.conflictId || '').toLowerCase();
    const fromId = String(input.fromId || '').toLowerCase();
    const toId = String(input.toId || '').toLowerCase();
    if (!CONFLICT_ID.test(conflictId) || !ENTRY_ID.test(fromId) || !ENTRY_ID.test(toId) || fromId === toId ||
      !CONFLICT_RELATIONS.has(input.relation)) throw new Error('Memory conflict link is invalid.');
    if (!Number.isSafeInteger(input.expectedFromRevision) || input.expectedFromRevision < 0 ||
      !Number.isSafeInteger(input.expectedToRevision) || input.expectedToRevision < 0) throw new Error('Memory conflict revision is invalid.');
    const by = boundedString(input.by, 200, 'Memory conflict authorizer', { required: true });
    if (!/^owner:[A-Za-z0-9._:-]+$/.test(by)) throw new Error('Memory conflict requires an authenticated owner.');
    const conflict = {
      kind: 'conflict', conflictId, lineageId, date, createdAt, fromId, toId,
      relation: input.relation, expectedFromRevision: input.expectedFromRevision,
      expectedToRevision: input.expectedToRevision, by,
      why: boundedString(input.why, 4096, 'Memory conflict reason', { required: true }),
      evidence: normalizeLearningSource(input.evidence),
      ...(input.valid_from === undefined ? {} : { valid_from: normalizeValidTime(input.valid_from, 'Memory conflict valid_from') }),
      ...(input.audit === undefined ? {} : { audit: normalizeAudit(input.audit) })
    };
    if (conflict.valid_from !== undefined && conflict.relation !== 'supersedes') {
      throw new Error('Only a supersedes conflict may close a valid-time window.');
    }
    assertContinuitySafe(conflict);
    return conflict;
  }
  if (input?.kind === 'conflict-retraction') {
    const retractionId = String(input.retractionId || '').toLowerCase();
    const conflictId = String(input.conflictId || '').toLowerCase();
    const fromId = String(input.fromId || '').toLowerCase();
    const toId = String(input.toId || '').toLowerCase();
    if (!CONFLICT_RETRACTION_ID.test(retractionId) || !CONFLICT_ID.test(conflictId) ||
      !ENTRY_ID.test(fromId) || !ENTRY_ID.test(toId) || fromId === toId) {
      throw new Error('Memory conflict retraction is invalid.');
    }
    if (!Number.isSafeInteger(input.expectedFromRevision) || input.expectedFromRevision < 0 ||
      !Number.isSafeInteger(input.expectedToRevision) || input.expectedToRevision < 0) {
      throw new Error('Memory conflict retraction revision is invalid.');
    }
    const by = boundedString(input.by, 200, 'Memory conflict retraction authorizer', { required: true });
    if (!/^owner:[A-Za-z0-9._:-]+$/.test(by)) {
      throw new Error('Memory conflict retraction requires an authenticated owner.');
    }
    const retraction = { kind: 'conflict-retraction', retractionId, conflictId,
      lineageId, date, createdAt, fromId, toId,
      expectedFromRevision: input.expectedFromRevision, expectedToRevision: input.expectedToRevision,
      by, why: boundedString(input.why, 4096, 'Memory conflict retraction reason', { required: true }),
      evidence: normalizeLearningSource(input.evidence),
      ...(input.audit === undefined ? {} : { audit: normalizeAudit(input.audit) }) };
    assertContinuitySafe(retraction);
    return retraction;
  }
  if (input?.kind === 'evaluation') {
    if (!ENTRY_ID.test(String(input.id || '')) || !EVALUATION_ID.test(String(input.evaluationId || '')) || !REVISION_ID.test(String(input.correctionRevisionId || ''))) throw new Error('Memory evaluation identity is invalid.');
    const outcome = String(input.outcome || '');
    if (!['pass', 'fail', 'unknown'].includes(outcome)) throw new Error('Memory evaluation outcome is invalid.');
    const evaluation = {
      kind: 'evaluation', id: String(input.id).toLowerCase(), evaluationId: String(input.evaluationId).toLowerCase(),
      correctionRevisionId: String(input.correctionRevisionId).toLowerCase(), lineageId,
      agentId: ensureAgentId(input.agentId), date, createdAt, outcome,
      by: boundedString(input.by, 200, 'Memory evaluation authorizer', { required: true }),
      why: boundedString(input.why, 4096, 'Memory evaluation reason', { required: true }),
      observed: normalizeLearningSource(input.observed),
      ...(input.audit === undefined ? {} : { audit: normalizeAudit(input.audit) })
    };
    assertContinuitySafe(evaluation);
    return evaluation;
  }
  if (input?.kind === 'revision') {
    if (!ENTRY_ID.test(String(input.id || '')) || !REVISION_ID.test(String(input.revisionId || ''))) throw new Error('Memory revision identity is invalid.');
    const verificationOnly = input.verificationOnly === true;
    if (verificationOnly && input.learning !== undefined) throw new Error('Memory verification revision is invalid.');
    const revision = {
      kind: 'revision', id: String(input.id).toLowerCase(), revisionId: String(input.revisionId).toLowerCase(),
      lineageId, agentId: ensureAgentId(input.agentId), date, createdAt,
      expectedRevision: Number(input.expectedRevision),
      by: boundedString(input.by, 200, 'Memory revision authorizer', { required: true }),
      why: boundedString(input.why, 4096, 'Memory revision reason', { required: true }),
      changes: normalizeChanges(input.changes, { verificationOnly }),
      ...(verificationOnly ? { verificationOnly: true } : {}),
      ...(input.learning !== undefined ? { learning: normalizeLearning(input.learning) } : {}),
      ...(input.audit === undefined ? {} : { audit: normalizeAudit(input.audit) })
    };
    if (!Number.isSafeInteger(revision.expectedRevision) || revision.expectedRevision < 0) throw new Error('Memory revision number is invalid.');
    assertContinuitySafe(revision);
    return revision;
  }
  const text = String(input?.text ?? '');
  if (!text.trim()) throw new Error('A memory entry cannot be empty.');
  if (utf8.encode(text).length > MAX_TEXT_BYTES) throw new Error('A memory entry is larger than 64 KB.');
  const metadata = safeClone(input?.metadata, MAX_METADATA_BYTES, 'Memory metadata');
  const verification = normalizeVerification(input?.verification);
  const originKind = normalizeOriginKind(input?.originKind);
  if (verification !== 'unverified') throw new Error('A base memory cannot be owner-confirmed.');
  const entry = {
    id: ENTRY_ID.test(String(input?.id || '')) ? String(input.id).toLowerCase() : `memory-${crypto.randomUUID()}`,
    lineageId,
    agentId: ensureAgentId(input?.agentId),
    date,
    createdAt,
    text,
    metadata,
    originKind,
    verification,
    ...(input?.importance === undefined ? {} : { importance: normalizeImportance(input.importance) }),
    ...(input?.identityAnchor === undefined ? {} : { identityAnchor: normalizeIdentityAnchor(input.identityAnchor) }),
    ...(input?.audit === undefined ? {} : { audit: normalizeAudit(input.audit) }),
    ...(input?.status !== undefined ? { status: normalizeStatus(input.status) } : {}),
    ...(input?.valid_from === undefined ? {} : { valid_from: normalizeValidTime(input.valid_from, 'Memory valid_from') }),
    ...(input?.valid_until === undefined ? {} : { valid_until: normalizeValidTime(input.valid_until, 'Memory valid_until') }),
    ...(input?.valid_while !== undefined ? { valid_while: normalizeValidWhile(input.valid_while) } : {}),
    ...(input?.verify_by !== undefined ? { verify_by: normalizeVerifyBy(input.verify_by) } : {}),
    ...(input?.evidence_excerpt !== undefined ? { evidence_excerpt: normalizeEvidence(input.evidence_excerpt) } : {}),
    ...(input?.contextScope !== undefined ? { contextScope: normalizeContextScope(input.contextScope) } : {})
  };
  validateValidityWindow(entry);
  if (entry.status === 'conditional' && !entry.valid_while) throw new Error('Conditional memory requires valid_while.');
  if (entry.identityAnchor && !entry.contextScope) throw new Error('A memory identity anchor requires a project scope.');
  assertContinuitySafe(entry);
  return entry;
}

function normalizeLog(value, { lineageId, date }, auditDigest) {
  if (value?.format !== DATED_MEMORY_FORMAT || value?.version !== DATED_MEMORY_VERSION || value?.lineageId !== lineageId || value?.date !== date || !Array.isArray(value?.entries)) {
    throw new Error('A dated memory log has an invalid format or identity.');
  }
  if (value.entries.length > MAX_ENTRIES_PER_DAY) throw new Error('A dated memory log exceeds its daily entry limit.');
  const ids = new Set();
  const entries = value.entries.map((entry) => {
    const normalized = normalizeEntry(entry, { lineageId, date, now: entry?.createdAt });
    if (normalized.audit && stableContinuityJson(entry) !== stableContinuityJson(normalized)) {
      throw new Error('Memory audit chain is broken.');
    }
    if (auditDigest && normalized.audit && normalized.audit.hash !== auditDigest(normalized.audit.previousHash, normalized)) {
      throw new Error('Memory audit chain is broken.');
    }
    const eventId = normalized.kind === 'revision' ? normalized.revisionId : normalized.kind === 'evaluation' ? normalized.evaluationId :
      normalized.kind === 'entity' ? normalized.eventId : normalized.kind === 'conflict' ? normalized.conflictId :
      normalized.kind === 'conflict-retraction' ? normalized.retractionId : normalized.id;
    if (ids.has(eventId)) throw new Error('A dated memory log contains duplicate entry IDs.');
    ids.add(eventId);
    return normalized;
  });
  return { format: DATED_MEMORY_FORMAT, version: DATED_MEMORY_VERSION, lineageId, date, entries };
}

function sameConflictScope(left, right) {
  return left && right && stableContinuityJson(left) === stableContinuityJson(right);
}

function conflictKey(relation, fromId, toId) {
  return relation === 'contradicts' ? `${relation}:${[fromId, toId].sort().join(':')}` : `${relation}:${fromId}:${toId}`;
}

function supersessionEffect(oldRecord, successor, event) {
  if (event.relation !== 'supersedes') return null;
  const boundary = event.valid_from ?? successor.valid_from;
  if (event.valid_from !== undefined && event.valid_from !== null && successor.valid_from !== undefined &&
    successor.valid_from !== null && event.valid_from !== successor.valid_from) {
    throw new Error('A supersedes boundary must match the successor valid_from.');
  }
  // Legacy supersedes links did not carry an effective boundary. Keep them
  // readable without inventing one from their recorded timestamp.
  if (boundary === undefined || boundary === null) return null;
  if (typeof successor.valid_until === 'string' && Date.parse(successor.valid_until) <= Date.parse(boundary)) {
    throw new Error('A superseding memory must remain valid at its valid_from boundary.');
  }
  if (typeof oldRecord.valid_until === 'string' && Date.parse(oldRecord.valid_until) < Date.parse(boundary)) {
    throw new Error('A supersedes boundary cannot extend an earlier valid_until.');
  }
  const changes = { status: 'superseded', valid_until: boundary };
  if (oldRecord.verification === 'owner-confirmed' && oldRecord.status !== 'superseded') {
    changes.verification = 'unverified';
  }
  const previous = Object.fromEntries(Object.keys(changes).map((key) => [key, oldRecord[key]]));
  validateValidityWindow({ ...oldRecord, ...changes });
  return { boundary, changes, previous };
}

function validateConflictReferences(events) {
  const memories = new Map();
  const links = new Set();
  const linksById = new Map();
  const retractionIds = new Set();
  for (const event of events) {
    if (event.kind === 'entity' || event.kind === 'evaluation') continue;
    if (event.kind === 'revision') {
      const current = memories.get(event.id);
      if (!current) continue;
      if (Object.hasOwn(event.changes, 'contextScope') && current.hasConflict &&
        stableContinuityJson(event.changes.contextScope) !== stableContinuityJson(current.contextScope)) {
        throw new Error('A conflict-linked memory cannot move to another scope.');
      }
      if (Object.hasOwn(event.changes, 'contextScope')) current.contextScope = event.changes.contextScope;
      for (const key of ['status', 'valid_from', 'valid_until']) {
        if (Object.hasOwn(event.changes, key)) current[key] = event.changes[key];
      }
      validateValidityWindow(current);
      current.revision += 1;
      continue;
    }
    if (event.kind === 'conflict') {
      const from = memories.get(event.fromId);
      const to = memories.get(event.toId);
      if (!from || !to || from.revision !== event.expectedFromRevision || to.revision !== event.expectedToRevision ||
        !CURRENT_STATUSES.has(from.status) || !CURRENT_STATUSES.has(to.status) ||
        !sameConflictScope(from.contextScope, to.contextScope)) throw new Error('Memory conflict link requires two current revisions in the same exact scope.');
      const key = conflictKey(event.relation, event.fromId, event.toId);
      if (links.has(key) || linksById.has(event.conflictId)) throw new Error('Memory conflict link already exists.');
      links.add(key);
      const effect = supersessionEffect(to, from, event);
      if (effect) {
        Object.assign(to, effect.changes);
        validateValidityWindow(to);
        to.revision += 1;
      }
      from.hasConflict = true;
      to.hasConflict = true;
      linksById.set(event.conflictId, { key, fromId: event.fromId, toId: event.toId,
        relation: event.relation, active: true });
      continue;
    }
    if (event.kind === 'conflict-retraction') {
      const link = linksById.get(event.conflictId);
      const from = memories.get(event.fromId);
      const to = memories.get(event.toId);
      if (retractionIds.has(event.retractionId) || !link || !link.active || link.fromId !== event.fromId || link.toId !== event.toId ||
        link.relation !== 'contradicts' || !from || !to ||
        from.revision !== event.expectedFromRevision || to.revision !== event.expectedToRevision) {
        throw new Error('Memory conflict retraction must reference one active contradiction at the exact current revisions.');
      }
      retractionIds.add(event.retractionId);
      link.active = false;
      links.delete(link.key);
      continue;
    }
    if (ENTRY_ID.test(String(event.id || ''))) memories.set(event.id, {
      revision: 0, status: event.status || 'active', contextScope: event.contextScope === undefined ? null : event.contextScope,
      valid_from: event.valid_from, valid_until: event.valid_until, hasConflict: false
    });
  }
}

function orderDatedMemoryEvents(logs, { lineageId } = {}, auditDigest) {
  const selectedLineage = ensureLineageId(lineageId);
  if (!Array.isArray(logs)) throw new Error('Memory audit chain is broken.');
  const events = [];
  const dates = new Set();
  for (const log of [...logs].sort((left, right) => String(left?.date).localeCompare(String(right?.date)))) {
    const date = ensureDate(log?.date);
    if (dates.has(date)) throw new Error('Memory audit chain is broken.');
    dates.add(date);
    const normalized = normalizeLog(log, { lineageId: selectedLineage, date }, auditDigest);
    normalized.entries.forEach((entry, chunkIndex) => events.push({ ...entry,
      sourceFile: `${selectedLineage}/${date}.json`, chunkIndex }));
  }
  const legacy = events.filter((event) => !event.audit);
  const linked = events.filter((event) => event.audit).sort((left, right) => left.audit.sequence - right.audit.sequence);
  return [...legacy, ...linked];
}

function validateMemoryRelations(ordered) {
  if (ordered.some((event) => ['entity', 'conflict', 'conflict-retraction'].includes(event.kind) && !event.audit)) throw new Error('Memory audit event is missing its link.');
  materializeEntityRegistry(ordered);
  validateConflictReferences(ordered);
}

export function materializeDatedMemory(events, { onRegistry } = {}) {
  const records = new Map();
  const revisionIds = new Set();
  const conflictRetractionIds = new Set();
  const conflictsById = new Map();
  for (const event of events) {
    if (event.kind === 'entity') continue;
    if (event.kind === 'conflict') {
      const from = records.get(event.fromId);
      const to = records.get(event.toId);
      if (!from || !to || from.revision !== event.expectedFromRevision || to.revision !== event.expectedToRevision ||
        !CURRENT_STATUSES.has(from.status) || !CURRENT_STATUSES.has(to.status) ||
        !sameConflictScope(from.contextScope, to.contextScope)) throw new Error('Memory conflict link requires two current revisions in the same exact scope.');
      if (conflictsById.has(event.conflictId) || from.conflicts.some((link) => link.active !== false &&
        conflictKey(link.relation, link.fromId, link.toId) === conflictKey(event.relation, event.fromId, event.toId))) {
        throw new Error('Memory conflict link already exists.');
      }
      if (event.createdAt < from.updatedAt || event.createdAt < to.updatedAt) {
        throw new Error('Memory conflict link cannot predate a current revision.');
      }
      const effect = supersessionEffect(to, from, event);
      const common = { id: event.conflictId, relation: event.relation, fromId: event.fromId, toId: event.toId,
        at: event.createdAt, by: event.by, why: event.why, evidence: event.evidence,
        active: true,
        ...(effect ? { valid_from: effect.boundary } : {}),
        ...(event.audit ? { audit: event.audit } : {}) };
      if (effect) {
        const revisionId = `revision-${event.conflictId.slice('conflict-'.length)}`;
        if (revisionIds.has(revisionId)) throw new Error('A memory revision ID was reused.');
        revisionIds.add(revisionId);
        Object.assign(to, effect.changes);
        to.revision += 1;
        to.updatedAt = event.createdAt;
        to.revisions.push({ id: revisionId, at: event.createdAt, by: event.by, why: event.why,
          previous: effect.previous, changes: effect.changes, number: to.revision,
          causedByConflictId: event.conflictId, ...(event.audit ? { audit: event.audit } : {}) });
      }
      const source = { ...common, role: 'source', otherId: to.id };
      const target = { ...common, role: 'target', otherId: from.id };
      from.conflicts.push(source);
      to.conflicts.push(target);
      conflictsById.set(event.conflictId, { relation: event.relation, fromId: from.id,
        toId: to.id, source, target, active: true });
      continue;
    }
    if (event.kind === 'conflict-retraction') {
      const link = conflictsById.get(event.conflictId);
      const from = records.get(event.fromId);
      const to = records.get(event.toId);
      if (conflictRetractionIds.has(event.retractionId) || !link || !link.active || link.relation !== 'contradicts' ||
        link.fromId !== event.fromId || link.toId !== event.toId || !from || !to ||
        from.revision !== event.expectedFromRevision || to.revision !== event.expectedToRevision) {
        throw new Error('Memory conflict retraction must reference one active contradiction at the exact current revisions.');
      }
      const details = { active: false, retractedAt: event.createdAt, retractedBy: event.by,
        retractionWhy: event.why, retractionEvidence: event.evidence,
        retractionId: event.retractionId,
        ...(event.audit ? { retractionAudit: event.audit } : {}) };
      Object.assign(link.source, details);
      Object.assign(link.target, details);
      link.active = false;
      conflictRetractionIds.add(event.retractionId);
      continue;
    }
    if (event.kind === 'evaluation') {
      const record = records.get(event.id);
      if (!record || record.agentId !== event.agentId || !record.revisions.some((revision) => revision.id === event.correctionRevisionId && revision.learning)) throw new Error('A memory evaluation has no valid correction source.');
      if (record.evaluations.some((evaluation) => evaluation.id === event.evaluationId || (evaluation.correctionRevisionId === event.correctionRevisionId && evaluation.observed.id === event.observed.id))) throw new Error('A memory evaluation was duplicated.');
      record.evaluations.push({ id: event.evaluationId, correctionRevisionId: event.correctionRevisionId,
        at: event.createdAt, by: event.by, why: event.why, outcome: event.outcome, observed: event.observed,
        ...(event.audit ? { audit: event.audit } : {}) });
      continue;
    }
    if (event.kind !== 'revision') {
      if (records.has(event.id)) throw new Error('A memory ID appears in multiple dated logs.');
      records.set(event.id, {
        ...event, status: normalizeStatus(event.status), valid_while: normalizeValidWhile(event.valid_while),
        valid_from: event.valid_from, valid_until: event.valid_until,
        verify_by: event.verify_by === undefined ? null : normalizeVerifyBy(event.verify_by),
        originKind: normalizeOriginKind(event.originKind), verification: normalizeVerification(event.verification),
        importance: event.importance === undefined ? defaultImportance(normalizeOriginKind(event.originKind)) : normalizeImportance(event.importance),
        identityAnchor: event.identityAnchor === true,
        contextScope: event.contextScope === undefined ? null : normalizeContextScope(event.contextScope),
        evidence_excerpt: normalizeEvidence(event.evidence_excerpt), revision: 0, revisions: [], evaluations: [], conflicts: [], updatedAt: event.createdAt,
        chunkId: event.id
      });
      continue;
    }
    if (revisionIds.has(event.revisionId)) throw new Error('A memory revision ID was reused.');
    revisionIds.add(event.revisionId);
    const record = records.get(event.id);
    if (!record || record.agentId !== event.agentId || record.revision !== event.expectedRevision) throw new Error('A memory revision has invalid lineage, agent, or order.');
    if (event.verificationOnly && record.verification === 'owner-confirmed') throw new Error('A memory verification is already owner-confirmed.');
    const resetsVerification = !event.verificationOnly && Object.entries(event.changes).filter(([key]) =>
      ['text', 'evidence_excerpt', 'valid_while', 'verify_by', 'valid_from', 'valid_until', 'status'].includes(key) ||
      (event.by === 'owner:standalone-vault' && ['contextScope', 'metadata'].includes(key))).some(([key, value]) =>
      stableContinuityJson(value) !== stableContinuityJson(record[key]));
    const appliedChanges = { ...event.changes, ...(resetsVerification && record.verification !== 'unverified' ? { verification: 'unverified' } : {}) };
    const previous = Object.fromEntries(Object.keys(appliedChanges).map((key) => [key, record[key]]));
    if (Object.hasOwn(appliedChanges, 'contextScope') && record.conflicts.length &&
      stableContinuityJson(appliedChanges.contextScope) !== stableContinuityJson(record.contextScope)) {
      throw new Error('A conflict-linked memory cannot move to another scope.');
    }
    Object.assign(record, appliedChanges);
    validateValidityWindow(record);
    if (record.status === 'conditional' && !record.valid_while) throw new Error('Conditional memory requires valid_while.');
    record.revision += 1;
    record.updatedAt = event.createdAt;
    record.revisions.push({ id: event.revisionId, at: event.createdAt, by: event.by, why: event.why, previous, changes: appliedChanges, number: record.revision,
      ...(event.audit ? { audit: event.audit } : {}),
      ...(event.learning ? { learning: event.learning } : {}) });
  }
  const registry = materializeEntityRegistry(events);
  onRegistry?.(registry);
  for (const record of records.values()) {
    const linked = registry.links.get(record.id) || [];
    const confirmed = new Set();
    const pending = [];
    for (const entityId of linked) {
      const entity = registry.entities.get(entityId);
      if (!entity) continue;
      const resolved = entity.status === 'merged' ? registry.entities.get(entity.targetEntityId) : entity;
      if (resolved?.status === 'confirmed') confirmed.add(resolved.id);
      else if (entity.status === 'pending') pending.push({ id: entity.id, label: entity.label,
        warning: '[UNVERIFIED ENTITY — owner review required]' });
    }
    record.entityIds = [...confirmed].sort();
    record.pendingEntities = pending;
  }
  return records;
}

const UNVERIFIED_WARNING = '[UNVERIFIED SOURCE — verify before acting]';
const STALE_WARNING = '[STALE — re-verify before acting]';
const CONFLICT_WARNING = '[CONFLICT — review linked memories before acting]';

export function projectDatedMemory(record, depth, now = Date.now()) {
  if (![0, 1, 2].includes(depth)) throw new Error('Memory recall depth must be 0, 1, or 2.');
  const { revisions, evaluations, conflicts, evidence_excerpt, ...current } = record;
  const activeConflicts = conflicts.filter((item) => item.active !== false);
  const mistake = current.metadata?.memoryMistake;
  if (depth < 2 && mistake?.record?.evidence) {
    const { excerpt, ...evidence } = mistake.record.evidence;
    current.metadata = { ...current.metadata, memoryMistake: { ...mistake,
      record: { ...mistake.record, evidence } } };
  }
  const warnings = [];
  if (current.verification === 'unverified') warnings.push(UNVERIFIED_WARNING);
  if (isStale(current.verify_by, now)) { current.stale = true; warnings.push(STALE_WARNING); }
  if (activeConflicts.length) {
    warnings.push(CONFLICT_WARNING);
    current.conflictCount = activeConflicts.length;
    current.conflicts = activeConflicts.slice(-3).map(({ id, relation, role, otherId, active }) => ({ id, relation, role, otherId, active }));
    if (activeConflicts.length > 3 && depth === 0) current.conflictsTruncated = true;
  }
  if (warnings.length) current.warning = warnings.join(' ');
  if (depth === 0) return current;
  current.revisions = depth === 1
    ? revisions.map(({ changes, previous, learning, ...revision }) => ({ ...revision,
      ...(learning ? { learning: { ...learning, source: (({ text, ...source }) => source)(learning.source) } } : {}),
      previous: Object.fromEntries(Object.entries(previous).filter(([key]) => key !== 'evidence_excerpt')),
      changes: Object.fromEntries(Object.entries(changes).filter(([key]) => key !== 'evidence_excerpt')) }))
    : revisions.map((revision) => ({ ...revision, previous: { ...revision.previous }, changes: { ...revision.changes } }));
  current.evaluations = depth === 1
    ? evaluations.map(({ observed, ...evaluation }) => ({ ...evaluation, observed: (({ text, ...source }) => source)(observed) }))
    : evaluations.map((evaluation) => ({ ...evaluation, observed: { ...evaluation.observed } }));
  if (conflicts.length) current.conflicts = depth === 1
    ? conflicts.map(({ evidence, retractionEvidence, ...link }) => ({ ...link,
      evidence: (({ text, ...source }) => source)(evidence),
      ...(retractionEvidence ? { retractionEvidence: (({ text, ...source }) => source)(retractionEvidence) } : {}) }))
    : conflicts.map((link) => ({ ...link, evidence: { ...link.evidence },
      ...(link.retractionEvidence ? { retractionEvidence: { ...link.retractionEvidence } } : {}) }));
  if (depth === 2) current.evidence_excerpt = evidence_excerpt;
  return current;
}

const digestHex = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
  byte => byte.toString(16).padStart(2, '0')).join('');

export function normalizeDatedMemoryRevision(record, changes) {
  const normalized = normalizeChanges(changes);
  const updated = { ...record, ...normalized };
  validateValidityWindow(updated);
  const moved = Object.hasOwn(normalized, 'contextScope') && stableContinuityJson(updated.contextScope) !== stableContinuityJson(record.contextScope);
  if (moved && record.conflicts?.length) throw new Error('A conflict-linked memory cannot move to another scope.');
  if (moved && record.identityAnchor && normalized.identityAnchor !== false) throw new Error('Unpin the identity anchor before moving its project scope.');
  if (updated.identityAnchor && !updated.contextScope) throw new Error('A memory identity anchor requires a project scope.');
  if (updated.status === 'conditional' && !updated.valid_while) throw new Error('Conditional memory requires valid_while.');
  const contentChanged = ['text', 'valid_while', 'evidence_excerpt'].some(key =>
    Object.hasOwn(normalized, key) && normalized[key] !== (record[key] ?? ''));
  if (contentChanged || CURRENT_STATUSES.has(updated.status)) assertMemoryWriteRiskSafe({
    text: updated.text, valid_while: updated.valid_while ?? '', evidence_excerpt: updated.evidence_excerpt ?? '', verify_by: updated.verify_by ?? null,
  });
  return normalized;
}

export async function datedMemoryBackupLogs(files) {
  const lineages = new Map();
  const decoder = new TextDecoder();
  for (const file of files) {
    const match = file?.area === 'dated-memory' && /^(lineage-[0-9a-f-]{36})\/(\d{4}-\d{2}-\d{2})\.json$/.exec(file.path);
    if (!match) continue;
    const [, lineageId, date] = match;
    if (!Number.isSafeInteger(file.size) || file.size < 0 || file.size > MAX_FILE_BYTES ||
        typeof file.data !== 'string' || file.data.length !== 4 * Math.ceil(file.size / 3)) {
      throw new Error('A saved dated memory file is too large or unreadable.');
    }
    const bytes = Uint8Array.fromBase64 ? Uint8Array.fromBase64(file.data) : Uint8Array.from(atob(file.data), value => value.charCodeAt(0));
    if (bytes.length !== file.size || await digestHex(bytes) !== file.sha256) {
      throw new Error('A saved dated memory file failed its integrity check.');
    }
    const raw = JSON.parse(decoder.decode(bytes));
    if (raw?.date !== date) throw new Error('A saved dated memory file does not match its recorded date.');
    if (!lineages.has(lineageId)) lineages.set(lineageId, []);
    lineages.get(lineageId).push(raw);
  }
  return lineages;
}

export async function verifyBackupEvents(logs, lineageId) {
  const events = orderDatedMemoryEvents(logs, { lineageId });
  let tip = AUDIT_GENESIS;
  const digest = (event, previous) => digestHex(utf8.encode(`${previous}\n${stableContinuityJson(auditPayload(event))}`));
  for (let index = 0; index < events.length;) {
    // Legacy entries have no recorded predecessor to hash against. Audited
    // entries do, so check a bounded batch in WebCrypto and still require
    // every predecessor to match the actual digest of the preceding event.
    if (!events[index].audit) {
      tip = await digest(events[index++], tip);
      continue;
    }
    let end = index;
    while (end < events.length && end < index + 32 && events[end].audit) end++;
    const hashes = await Promise.all(events.slice(index, end).map(event => digest(event, event.audit.previousHash)));
    for (const hash of hashes) {
      const { audit } = events[index++];
      if (audit.sequence !== index || audit.previousHash !== tip || audit.hash !== hash) throw new Error('Memory audit chain is broken.');
      tip = hash;
    }
  }
  validateMemoryRelations(events);
  return { events, tip };
}

const syncedEvent = ({ sourceFile, chunkIndex, ...event }) => event;

async function linkBackupEvent(event, sequence, previousHash) {
  return { ...event, audit: { sequence, previousHash,
    hash: await digestHex(utf8.encode(`${previousHash}\n${stableContinuityJson(auditPayload(event))}`)) } };
}

export async function verifiedDatedMemoryEvents(files, lineageId) {
  ensureLineageId(lineageId);
  const selected = files.filter(file => file?.area === 'dated-memory' && file.path?.startsWith(`${lineageId}/`));
  const logs = (await datedMemoryBackupLogs(selected)).get(lineageId) || [];
  if (logs.length !== selected.length) throw new Error('A dated memory file has an invalid path.');
  const { events } = await verifyBackupEvents(logs, lineageId);
  return events;
}

export async function datedMemoryBackupHistory(files, lineageId, readEvents = verifiedDatedMemoryEvents) {
  return (await readEvents(files, lineageId)).map(syncedEvent);
}

export async function datedMemoryBackupHistories(workspace, readEvents) {
  const files = (workspace.privateFiles?.files || []).filter(file => file?.area === 'dated-memory');
  const lineages = new Set((workspace.agents || []).map(agent => agent.continuityLineage?.id).filter(id => LINEAGE_ID.test(id || '')));
  const histories = new Map();
  for (const lineageId of lineages) {
    const history = await datedMemoryBackupHistory(files, lineageId, readEvents);
    if (history.length) histories.set(lineageId, history);
  }
  return histories;
}

export function datedMemoryHistoryLogs(lineageId, history) {
  ensureLineageId(lineageId);
  if (!Array.isArray(history)) throw new Error('The dated memory history is invalid.');
  const byDate = Map.groupBy(history, event => ensureDate(event?.date));
  return [...byDate].map(([date, entries]) => ({ format: DATED_MEMORY_FORMAT, version: DATED_MEMORY_VERSION, lineageId, date, entries }));
}

// A revision can advance an exact audit prefix. Rewritten or divergent
// histories require review so an offline device cannot resurrect erased facts.
export const datedMemoryHistoryExtends = (current, incoming) => Array.isArray(incoming) && incoming.length >= current.length &&
  current.every((event, index) => stableContinuityJson(syncedEvent(event)) === stableContinuityJson(incoming[index])) &&
  (!current.length || incoming.slice(current.length).every(event => event?.audit));

export async function planDatedMemoryHistoryAppend(lineageId, current, incoming, expected = current) {
  const logs = datedMemoryHistoryLogs(lineageId, incoming);
  const { events } = await verifyBackupEvents(logs, lineageId);
  const received = events.map(syncedEvent);
  const equal = (left, right) => stableContinuityJson(left) === stableContinuityJson(right);
  if (!equal(received, incoming)) throw new Error('The synced dated memory history is not canonical.');
  if (!datedMemoryHistoryExtends(current, received) ||
      (!equal(current.map(syncedEvent), received) && !equal(current.map(syncedEvent), expected || []))) {
    throw Object.assign(new Error('Dated memory histories differ. Both copies were kept.'), { status: 409, code: 'DATED_MEMORY_HISTORY_CONFLICT' });
  }
  if (events.length === current.length) return [];
  materializeDatedMemory(events);
  const dates = new Set(events.slice(current.length).map(event => event.date));
  return logs.filter(log => dates.has(log.date));
}

export async function datedMemoryBackupFile(log) {
  const bytes = utf8.encode(`${stableContinuityJson(log)}\n`);
  if (bytes.length > MAX_FILE_BYTES) throw new Error('A dated memory log is larger than 8 MB.');
  let data;
  if (bytes.toBase64) data = bytes.toBase64();
  else {
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    data = btoa(binary);
  }
  return { area: 'dated-memory', path: `${log.lineageId}/${log.date}.json`, size: bytes.length, sha256: await digestHex(bytes), data };
}

export async function readDatedMemoryBackup(files) {
  const lineages = await datedMemoryBackupLogs(files);
  const facts = [];
  for (const [lineageId, logs] of lineages) {
    const { events } = await verifyBackupEvents(logs, lineageId);
    for (const fact of materializeDatedMemory(events).values()) facts.push(fact);
  }
  return facts;
}

export async function reviseDatedMemoryBackup(files, { lineageId, agentId, id, operation, expectedRevision, changes, why }) {
  const lineageFiles = files.filter(file => file?.area === 'dated-memory' && file.path?.startsWith(`${lineageId}/`));
  const logs = (await datedMemoryBackupLogs(lineageFiles)).get(lineageId) || [];
  const { events, tip } = await verifyBackupEvents(logs, lineageId);
  const record = materializeDatedMemory(events).get(id);
  if (!record || record.agentId !== agentId || record.revision !== expectedRevision) {
    throw Object.assign(new Error('Memory revision conflict. Reload the current fact.'), { status: 409 });
  }
  const confirm = operation === 'confirm';
  if (!confirm && operation !== 'revise') throw new Error('Choose revise or confirm for a saved fact.');
  if (confirm && (record.verification === 'owner-confirmed' || record.status === 'rejected')) {
    throw Object.assign(new Error('This fact is already confirmed or has been rejected.'), { status: 409 });
  }
  const now = new Date().toISOString();
  const createdAt = now < record.updatedAt ? record.updatedAt : now;
  const date = createdAt.slice(0, 10);
  const event = normalizeEntry({ kind: 'revision', id, revisionId: `revision-${crypto.randomUUID()}`, agentId,
    createdAt, expectedRevision, by: 'owner:standalone-vault', why,
    ...(confirm ? { verificationOnly: true, changes: { verification: 'owner-confirmed' } }
      : { changes: normalizeDatedMemoryRevision(record, changes) }) }, { lineageId, date, now: createdAt });
  const log = logs.find(item => item.date === date) || { format: DATED_MEMORY_FORMAT, version: DATED_MEMORY_VERSION, lineageId, date, entries: [] };
  if (log.entries.length >= MAX_ENTRIES_PER_DAY) throw new Error('This dated memory log reached its daily entry limit.');
  const linked = await linkBackupEvent(event, events.length + 1, tip);
  log.entries.push(linked);
  const updated = materializeDatedMemory([...events, linked]).get(id);
  const file = await datedMemoryBackupFile(log);
  return { file, revision: updated.revision, revisionId: event.revisionId, verification: updated.verification };
}

export { ENTRY_ID, REVISION_ID, CONFLICT_ID, CONFLICT_RELATIONS, AUDIT_HASH, AUDIT_GENESIS, CURRENT_STATUSES, MAX_FILE_BYTES,
  MAX_ENTRIES_PER_DAY, ensureLineageId, ensureAgentId, normalizeOriginKind, defaultImportance, auditPayload, normalizeEntry, normalizeLog,
  sameConflictScope, conflictKey, validateConflictReferences, orderDatedMemoryEvents, validateMemoryRelations, linkBackupEvent };
