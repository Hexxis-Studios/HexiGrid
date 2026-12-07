import { assertContinuitySafe, stableContinuityJson } from './continuity-security.mjs';
import { assessMemoryWriteRisk, memoryWriteRiskLimits } from './memory-risk.mjs';

const utf8Bytes = value => new TextEncoder().encode(value).byteLength;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const MEMORY_AS_OF = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const CONTEXT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export const MEMORY_STATUSES = Object.freeze(['active', 'conditional', 'superseded', 'disputed', 'rejected', 'historical']);
const STATUSES = new Set(MEMORY_STATUSES);

const VERIFICATIONS = new Set(['unverified', 'owner-confirmed']);

const MAX_TEXT_BYTES = memoryWriteRiskLimits.textBytes;

const MAX_METADATA_BYTES = 16 * 1024;

export function ensureDate(value) {
  const date = String(value || '');
  if (!DATE.test(date) || new Date(`${date}T00:00:00.000Z`).toISOString().slice(0, 10) !== date) {
    throw new Error('Memory logs require a valid ISO calendar date.');
  }
  return date;
}

export function normalizeMemoryAsOf(value) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !MEMORY_AS_OF.test(value) ||
    !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) {
    throw new Error('Memory as-of time must be a canonical UTC ISO timestamp.');
  }
  return value;
}

export function normalizeMemoryValidAt(value) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !MEMORY_AS_OF.test(value) ||
    !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) {
    throw new Error('Memory valid-at time must be a canonical UTC ISO timestamp.');
  }
  return value;
}

export function iso(value = new Date().toISOString()) {
  const timestamp = new Date(value);
  if (!Number.isFinite(timestamp.valueOf())) throw new Error('Memory logs require a valid timestamp.');
  return timestamp.toISOString();
}

export function safeClone(value, maxBytes, label) {
  const serialized = stableContinuityJson(value ?? {});
  if (utf8Bytes(serialized) > maxBytes) throw new Error(`${label} is too large.`);
  return JSON.parse(serialized);
}

export function boundedString(value, maxBytes, label, { required = false } = {}) {
  const result = String(value ?? '').trim();
  if (required && !result) throw new Error(`${label} is required.`);
  if (utf8Bytes(result, 'utf8') > maxBytes) throw new Error(`${label} is too large.`);
  return result;
}

export function normalizeStatus(value) {
  const status = value === undefined ? 'active' : String(value);
  if (!STATUSES.has(status)) throw new Error('Memory status is invalid.');
  return status;
}

export function normalizeVerification(value) {
  const verification = value === undefined ? 'unverified' : String(value);
  if (!VERIFICATIONS.has(verification)) throw new Error('Memory verification is invalid.');
  return verification;
}

export function normalizeImportance(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error('Memory importance must be a number from 0 to 1.');
  }
  return value;
}

export function normalizeIdentityAnchor(value) {
  if (typeof value !== 'boolean') throw new Error('Memory identity anchor must be true or false.');
  return value;
}

export function normalizeValidWhile(value) {
  return boundedString(value, memoryWriteRiskLimits.validWhileBytes, 'Memory valid_while');
}

export function normalizeValidTime(value, label) {
  if (value === undefined || value === null) return value;
  try { return normalizeMemoryValidAt(value); }
  catch { throw new Error(`${label} must be a canonical UTC ISO timestamp.`); }
}

export function validateValidityWindow(value) {
  const validFrom = value?.valid_from;
  const validUntil = value?.valid_until;
  if (validFrom && validUntil && Date.parse(validFrom) >= Date.parse(validUntil)) {
    throw new Error('Memory valid-time window must end after it starts.');
  }
}

export function withinKnownValidityBounds(record, atMs) {
  if (!record || record.status === 'rejected') return false;
  if (typeof record.valid_from === 'string' && Date.parse(record.valid_from) > atMs) return false;
  if (typeof record.valid_until === 'string' && Date.parse(record.valid_until) <= atMs) return false;
  return true;
}

export function normalizeVerifyBy(value) {
  if (value === null || value === '') return null;
  if (typeof value !== 'string') throw new Error('Memory verify_by must be an ISO date or timestamp.');
  if (DATE.test(value)) return ensureDate(value);
  const match = value.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(Z|[+-](\d{2}):(\d{2}))$/);
  if (!match) {
    throw new Error('Memory verify_by must be an ISO date or timestamp.');
  }
  try {
    ensureDate(match[1]);
    if (Number(match[2]) > 23 || Number(match[3]) > 59 || Number(match[4]) > 59 ||
      (match[6] && (Number(match[6]) > 23 || Number(match[7]) > 59))) {
      throw new Error('Invalid ISO clock time.');
    }
    return iso(value);
  }
  catch { throw new Error('Memory verify_by must be an ISO date or timestamp.'); }
}

export function isStale(verifyBy, now = Date.now()) {
  if (!verifyBy) return false;
  const deadline = DATE.test(verifyBy) ? `${verifyBy}T23:59:59.999Z` : verifyBy;
  return now > Date.parse(deadline);
}

export function normalizeEvidence(value) {
  return boundedString(value, memoryWriteRiskLimits.evidenceExcerptBytes, 'Memory evidence excerpt');
}

export function normalizeContextScope(value) {
  if (value === null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Memory context scope is invalid.');
  const keys = Object.keys(value);
  if (!keys.includes('projectId') || keys.some((key) => !['projectId', 'topicId'].includes(key))) throw new Error('Memory context scope is invalid.');
  const projectId = String(value.projectId ?? '');
  if (!CONTEXT_ID.test(projectId)) throw new Error('Memory context project ID is invalid.');
  if (!Object.hasOwn(value, 'topicId')) return { projectId };
  const topicId = String(value.topicId ?? '');
  if (!CONTEXT_ID.test(topicId)) throw new Error('Memory context topic ID is invalid.');
  return { projectId, topicId };
}

export function normalizeChanges(value, { verificationOnly = false } = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Memory revision changes are invalid.');
  const keys = Object.keys(value);
  if (verificationOnly) {
    if (keys.length !== 1 || keys[0] !== 'verification' || normalizeVerification(value.verification) !== 'owner-confirmed') {
      throw new Error('Memory verification revision is invalid.');
    }
    return { verification: 'owner-confirmed' };
  }
  if (!keys.length || keys.some((key) => !['text', 'status', 'valid_while', 'verify_by', 'valid_from', 'valid_until', 'metadata', 'evidence_excerpt', 'contextScope', 'importance', 'identityAnchor'].includes(key))) throw new Error('Memory revision changes are invalid.');
  const changes = {};
  if (Object.hasOwn(value, 'text')) {
    changes.text = String(value.text ?? '');
    if (!changes.text.trim() || utf8Bytes(changes.text, 'utf8') > MAX_TEXT_BYTES) throw new Error('A memory entry is empty or larger than 64 KB.');
  }
  if (Object.hasOwn(value, 'status')) changes.status = normalizeStatus(value.status);
  if (Object.hasOwn(value, 'valid_while')) changes.valid_while = normalizeValidWhile(value.valid_while);
  if (Object.hasOwn(value, 'verify_by')) changes.verify_by = normalizeVerifyBy(value.verify_by);
  if (Object.hasOwn(value, 'valid_from')) changes.valid_from = normalizeValidTime(value.valid_from, 'Memory valid_from');
  if (Object.hasOwn(value, 'valid_until')) changes.valid_until = normalizeValidTime(value.valid_until, 'Memory valid_until');
  if (Object.hasOwn(value, 'metadata')) changes.metadata = safeClone(value.metadata, MAX_METADATA_BYTES, 'Memory metadata');
  if (Object.hasOwn(value, 'evidence_excerpt')) changes.evidence_excerpt = normalizeEvidence(value.evidence_excerpt);
  if (Object.hasOwn(value, 'contextScope')) changes.contextScope = normalizeContextScope(value.contextScope);
  if (Object.hasOwn(value, 'importance')) changes.importance = normalizeImportance(value.importance);
  if (Object.hasOwn(value, 'identityAnchor')) changes.identityAnchor = normalizeIdentityAnchor(value.identityAnchor);
  validateValidityWindow(changes);
  return changes;
}

export function validateMemoryProposal(input = {}) {
  const text = String(input.text ?? '');
  if (!text.trim() || utf8Bytes(text, 'utf8') > MAX_TEXT_BYTES) throw new Error('A memory entry is empty or larger than 64 KB.');
  const proposal = {
    text, status: normalizeStatus(input.status), valid_while: normalizeValidWhile(input.valid_while),
    ...(Object.hasOwn(input, 'valid_from') ? { valid_from: normalizeValidTime(input.valid_from, 'Memory valid_from') } : {}),
    ...(Object.hasOwn(input, 'valid_until') ? { valid_until: normalizeValidTime(input.valid_until, 'Memory valid_until') } : {}),
    verify_by: input.verify_by === undefined ? null : normalizeVerifyBy(input.verify_by),
    evidence_excerpt: normalizeEvidence(input.evidence_excerpt),
    metadata: safeClone(input.metadata, MAX_METADATA_BYTES, 'Memory metadata'),
    contextScope: input.contextScope === undefined ? null : normalizeContextScope(input.contextScope)
  };
  validateValidityWindow(proposal);
  if (proposal.status === 'conditional' && !proposal.valid_while) throw new Error('Conditional memory requires valid_while.');
  assertContinuitySafe(proposal);
  return proposal;
}

export function assertMemoryWriteRiskSafe(candidate) {
  // Keep the credential boundary first. Risk reasons are deliberately fixed
  // and content-free so they are safe to return from local write APIs.
  assertContinuitySafe(candidate);
  const assessment = assessMemoryWriteRisk(candidate);
  if (assessment.disposition !== 'quarantine') return;
  const error = new Error('Memory content requires safety review.');
  error.code = 'MEMORY_RISK_QUARANTINED';
  error.status = 422;
  error.reasonCodes = Object.freeze(assessment.reasonCodes.slice(0, 4));
  throw error;
}
