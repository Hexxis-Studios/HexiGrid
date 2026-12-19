import { assertContinuitySafe } from './continuity-security.mjs';
import { assessMemoryWriteRisk } from './memory-risk.mjs';

const utf8ByteLength = (value) => new TextEncoder().encode(String(value)).byteLength;

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const SKILL_ID = new RegExp(`^agent-skill-${UUID}$`);
const LINEAGE_ID = new RegExp(`^lineage-${UUID}$`);
const PROCEDURE_FIELDS = Object.freeze(['name', 'whenToUse', 'procedure', 'successCheck']);
const SNAPSHOT_FIELDS = Object.freeze([...PROCEDURE_FIELDS, 'status']);
const REVISION_FIELDS = Object.freeze(['revision', ...SNAPSHOT_FIELDS, 'by', 'why', 'at']);
const RECORD_FIELDS = Object.freeze(['id', 'agentId', 'lineageId', 'revisions']);
const TEXT_LIMITS = Object.freeze({ name: 120, whenToUse: 1000, procedure: 8000, successCheck: 2000, by: 160, why: 500 });

export const AGENT_SKILL_STATUSES = Object.freeze(['active', 'retired']);

function recordObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new Error(`${label} must be an object.`);
  }
  return value;
}

function onlyFields(value, allowed, label) {
  const extra = Object.keys(value).find((key) => !allowed.includes(key));
  if (extra) throw new Error(`${label} contains an unknown field.`);
}

function textField(value, label, maxBytes) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label} is required.`);
  const text = value.trim();
  if (utf8ByteLength(text) > maxBytes) throw new Error(`${label} exceeds ${maxBytes} UTF-8 bytes.`);
  return text;
}

function identity(value, label, pattern) {
  if (typeof value !== 'string' || !pattern.test(value)) throw new Error(`${label} is invalid.`);
  return value;
}

function agentIdentity(value) {
  const id = textField(value, 'Agent ID', 160);
  if (id !== value || /[\u0000-\u001f\u007f]/u.test(id)) throw new Error('Agent ID is invalid.');
  return id;
}

function timestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ||
    !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) {
    throw new Error('Revision timestamp must be a valid UTC ISO timestamp.');
  }
  return value;
}

function status(value) {
  if (!AGENT_SKILL_STATUSES.includes(value)) throw new Error('Agent skill status is invalid.');
  return value;
}

export function assessAgentSkillRisk(value) {
  return assessMemoryWriteRisk({ text: JSON.stringify({
    name: value.name,
    whenToUse: value.whenToUse,
    procedure: value.procedure,
    successCheck: value.successCheck,
    status: value.status
  }) });
}

function rejectRiskySnapshot(value) {
  const risk = assessAgentSkillRisk(value);
  if (risk.disposition === 'allow') return;
  const error = new Error('Agent skill content is quarantined by the local memory risk gate.');
  error.code = 'AGENT_SKILL_QUARANTINED';
  error.status = 422;
  error.reasonCodes = risk.reasonCodes;
  throw error;
}

function snapshot(value, { rejectRisk = false } = {}) {
  const result = {
    name: textField(value.name, 'Skill name', TEXT_LIMITS.name),
    whenToUse: textField(value.whenToUse, 'When to use', TEXT_LIMITS.whenToUse),
    procedure: textField(value.procedure, 'Procedure', TEXT_LIMITS.procedure),
    successCheck: textField(value.successCheck, 'Success check', TEXT_LIMITS.successCheck),
    status: status(value.status)
  };
  assertContinuitySafe(result);
  if (rejectRisk) rejectRiskySnapshot(result);
  return result;
}

function ownerAuthor(by) {
  return typeof by === 'string' && by.startsWith('owner:') && Boolean(by.slice('owner:'.length).trim());
}

function revisionTrust(by) {
  if (by === 'workflow-practice') return {
    provenance: 'workflow-practice',
    verification: 'unverified',
    warning: 'Draft from two checked task runs. Review the steps and test the success check before confirming.'
  };
  if (by === 'skill-handoff') return {
    provenance: 'owner-handoff',
    verification: 'unverified',
    warning: 'Review this shared procedure before using it for this agent.'
  };
  if (by.startsWith('status:')) return {
    provenance: 'authenticated-owner',
    verification: 'unverified',
    warning: 'The owner changed the status only. The procedure still needs review.'
  };
  if (by.startsWith('agent-link:')) return {
    provenance: 'agent-link',
    verification: 'unverified',
    warning: '[UNVERIFIED AGENT SKILL — owner review required]'
  };
  if (ownerAuthor(by)) return {
    provenance: 'authenticated-owner',
    verification: 'owner-confirmed',
    warning: ''
  };
  return {
    provenance: 'legacy-or-unspecified',
    verification: 'unverified',
    warning: '[UNVERIFIED SKILL SOURCE — verify before acting]'
  };
}

function revisionMetadata({ by, why, at }) {
  const result = {
    by: textField(by, 'Revision authorizer', TEXT_LIMITS.by),
    why: textField(why, 'Revision reason', TEXT_LIMITS.why),
    at: timestamp(at)
  };
  assertContinuitySafe(result);
  return result;
}

function sameSnapshot(left, right) {
  return SNAPSHOT_FIELDS.every((field) => left[field] === right[field]);
}

// Confirming a reviewed draft changes its trust even if the text was already correct.
// Keep other duplicate snapshots invalid, including repeat owner confirmations.
function confirmsDraft(previous, next) {
  return previous.status === 'active' && !ownerAuthor(previous.by) &&
    ownerAuthor(next.by) && assessAgentSkillRisk(previous).disposition === 'allow';
}

/** Validate a stored skill and return a detached canonical copy without discarding history. */
export function normalizeAgentSkill(value) {
  const record = recordObject(value, 'Agent skill');
  onlyFields(record, RECORD_FIELDS, 'Agent skill');
  const id = identity(record.id, 'Agent skill ID', SKILL_ID);
  const agentId = agentIdentity(record.agentId);
  const lineageId = identity(record.lineageId, 'Continuity lineage ID', LINEAGE_ID);
  if (!Array.isArray(record.revisions) || !record.revisions.length) throw new Error('Agent skill history is required.');
  const revisions = [];
  for (const [index, raw] of record.revisions.entries()) {
    const entry = recordObject(raw, 'Agent skill revision');
    onlyFields(entry, REVISION_FIELDS, 'Agent skill revision');
    if (entry.revision !== index + 1) throw new Error('Agent skill revision history is out of sequence.');
    const normalized = { revision: entry.revision, ...snapshot(entry), ...revisionMetadata(entry) };
    if (revisions.length && sameSnapshot(revisions.at(-1), normalized) && !confirmsDraft(revisions.at(-1), normalized))
      throw new Error('Agent skill history contains a no-op revision.');
    if (revisions.length && normalized.at < revisions.at(-1).at) throw new Error('Agent skill revision timestamps are out of order.');
    revisions.push(normalized);
  }
  return { id, agentId, lineageId, revisions };
}

/** Missing persisted state migrates to an empty collection; malformed records fail closed. */
export function normalizeAgentSkills(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error('Agent skills must be an array.');
  const seen = new Set();
  return Array.from(value, (record) => {
    const normalized = normalizeAgentSkill(record);
    if (seen.has(normalized.id)) throw new Error('Duplicate agent skill ID.');
    seen.add(normalized.id);
    return normalized;
  });
}

/** Create an agent and continuity scoped skill with revision 1. */
export function createAgentSkill(input, { agentId, lineageId, by, why, at } = {}) {
  const draft = recordObject(input, 'Agent skill draft');
  onlyFields(draft, SNAPSHOT_FIELDS, 'Agent skill draft');
  const initial = { ...draft, status: draft.status ?? 'active' };
  return {
    id: `agent-skill-${globalThis.crypto.randomUUID()}`,
    agentId: agentIdentity(agentId),
    lineageId: identity(lineageId, 'Continuity lineage ID', LINEAGE_ID),
    revisions: [{ revision: 1, ...snapshot(initial, { rejectRisk: true }), ...revisionMetadata({ by, why, at }) }]
  };
}

/** Append a full snapshot only when the caller holds the current revision and scope. */
export function reviseAgentSkill(value, patch, { expectedRevision, agentId, lineageId, by, why, at } = {}) {
  const record = normalizeAgentSkill(value);
  if (agentIdentity(agentId) !== record.agentId || identity(lineageId, 'Continuity lineage ID', LINEAGE_ID) !== record.lineageId) {
    throw new Error('Agent skill scope does not match its agent and continuity lineage.');
  }
  const current = record.revisions.at(-1);
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1 || expectedRevision !== current.revision) {
    const error = new Error('Agent skill revision conflict: expectedRevision is stale or invalid.');
    error.code = 'AGENT_SKILL_REVISION_CONFLICT';
    error.status = 409;
    throw error;
  }
  const changes = recordObject(patch, 'Agent skill patch');
  onlyFields(changes, SNAPSHOT_FIELDS, 'Agent skill patch');
  const next = snapshot({ ...current, ...changes }, { rejectRisk: true });
  const metadata = revisionMetadata({ by, why, at });
  const reviewed = PROCEDURE_FIELDS.every(field => Object.hasOwn(changes, field));
  if (sameSnapshot(current, next) && !(confirmsDraft(current, metadata) && reviewed))
    throw new Error('Agent skill revision must change at least one field.');
  if (!ownerAuthor(current.by) && ownerAuthor(metadata.by) && !reviewed) {
    // Retiring and restoring a draft must never confirm its unreviewed text.
    if (PROCEDURE_FIELDS.some(field => Object.hasOwn(changes, field)))
      throw new Error('Review the full skill name, use, procedure and success check before confirming a draft.');
    metadata.by = 'status:' + metadata.by.slice('owner:'.length);
  }
  if (metadata.at < current.at) throw new Error('Agent skill revision timestamp precedes the current revision.');
  return { ...record, revisions: [...record.revisions, { revision: current.revision + 1, ...next, ...metadata }] };
}

/** Return a compact, current-state view while keeping history on the stored record. */
export function currentAgentSkill(value) {
  return editableSkillView(normalizeAgentSkill(value));
}

function editableSkillView(record) {
  const view = skillView(record);
  if (view.status === 'active' && view.verification === 'unverified') {
    const baseline = guidanceVersion(record);
    if (baseline && !sameSnapshot(view, baseline)) view.baselineRevision = baseline.revision;
  }
  return view;
}

function skillView(record, current = record.revisions.at(-1)) {
  const risk = assessAgentSkillRisk(current);
  const trust = revisionTrust(current.by);
  const quarantined = risk.disposition === 'quarantine';
  return {
    id: record.id,
    agentId: record.agentId,
    lineageId: record.lineageId,
    revision: current.revision,
    name: current.name,
    whenToUse: current.whenToUse,
    procedure: current.procedure,
    successCheck: current.successCheck,
    status: quarantined && current.status === 'active' ? 'quarantined' : current.status,
    provenance: trust.provenance,
    verification: trust.verification,
    warning: quarantined
      ? '[QUARANTINED SKILL — excluded from current guidance; owner review required]'
      : trust.warning,
    riskReasonCodes: risk.reasonCodes,
    createdAt: record.revisions[0].at,
    updatedAt: current.at
  };
}

/** Read complete historical snapshots in descending revision order. Cursor is exclusive. */
export function pageAgentSkillRevisions(value, { beforeRevision, limit = 10 } = {}) {
  const record = normalizeAgentSkill(value);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 20) throw new Error('Agent skill revision page limit must be 1 to 20.');
  if (beforeRevision !== undefined && (!Number.isSafeInteger(beforeRevision) || beforeRevision < 1 || beforeRevision > record.revisions.length + 1)) {
    throw new Error('Agent skill revision cursor must be a valid positive revision.');
  }
  const end = beforeRevision === undefined ? record.revisions.length : beforeRevision - 1;
  const start = Math.max(0, end - limit);
  const revisions = record.revisions.slice(start, end).reverse().map((revision) => {
    const risk = assessAgentSkillRisk(revision);
    return {
      ...revision,
      ...revisionTrust(revision.by),
      riskReasonCodes: risk.reasonCodes,
      ...(risk.disposition === 'quarantine' ? {
        guidanceEligible: false,
        warning: '[QUARANTINED SKILL VERSION — historical content is not current guidance]'
      } : { guidanceEligible: true })
    };
  });
  const hasMore = start > 0;
  return { revisions, nextBeforeRevision: hasMore ? revisions.at(-1).revision : null, hasMore };
}

// A saved record, a tool result or a serialized preview cannot opt itself into a
// prompt. Only an explicitly resolved draft can replace its own approved baseline.
const evaluationPreviews = new WeakMap();

export function isEvaluationSkillPreview(candidate, active) {
  const baseline = evaluationPreviews.get(candidate);
  return !!baseline && active?.agentId === candidate.agentId && active.lineageId === candidate.lineageId &&
    active.id === candidate.id && active.revision === baseline.revision && sameSnapshot(active, baseline);
}

// A single compact projection avoids fetching every private revision just to
// populate the comparison menu. Approval and eligibility are checked again at run time.
export function evaluationSkillChoices(records, { agentId, lineageId }) {
  const owner = agentIdentity(agentId), scope = identity(lineageId, 'Continuity lineage ID', LINEAGE_ID);
  const choices = [];
  for (const item of records) {
    if (item.agentId !== owner || item.lineageId !== scope) continue;
    const record = normalizeAgentSkill(item);
    const head = skillView(record);
    if (head.status !== 'active') continue;
    if (head.verification === 'unverified') {
      const baseline = guidanceVersion(record);
      if (baseline && !sameSnapshot(head, baseline)) {
        choices.push({ skillId: record.id, skillName: head.name, revision: head.revision,
          previewDraft: true, baselineRevision: baseline.revision });
      }
      continue;
    }
    for (let index = record.revisions.length - 2; index >= 0; index--) {
      const prior = record.revisions[index];
      if (prior.status !== 'active' || !ownerAuthor(prior.by) || sameSnapshot(head, prior) ||
          assessAgentSkillRisk(prior).disposition !== 'allow') continue;
      choices.push({ skillId: record.id, skillName: head.name, revision: prior.revision });
    }
  }
  return choices;
}

/** Resolve an owner-confirmed historical revision or a specifically requested, isolated draft comparison. */
export function resolveEvaluationSkillRevision(records, { agentId, lineageId, skillId, revision, previewDraft = false } = {}) {
  const record = normalizeAgentSkills(records).find(item => item.id === skillId && item.agentId === agentId && item.lineageId === lineageId);
  return evaluationRevision(record, revision, previewDraft);
}

function evaluationRevision(record, revision, previewDraft) {
  if (previewDraft === true) {
    const draft = record && skillView(record);
    const baseline = record && guidanceVersion(record);
    if (!draft || draft.revision !== revision || draft.status !== 'active' || draft.verification !== 'unverified' ||
        !baseline || sameSnapshot(draft, baseline)) {
      throw new Error('Choose a current, unverified draft with a different approved procedure to compare against.');
    }
    const candidate = Object.freeze({ ...draft, previewDraft: true, guidanceEligible: false, baselineRevision: baseline.revision });
    evaluationPreviews.set(candidate, baseline);
    return candidate;
  }
  if (!record || !Number.isSafeInteger(revision) || revision < 1 || revision >= record.revisions.length) {
    throw new Error('Choose an earlier saved revision of an active skill for this agent.');
  }
  const current = skillView(record);
  if (current.status !== 'active' || current.verification !== 'owner-confirmed') {
    throw new Error('Only an active, owner-confirmed skill can be compared.');
  }
  const selected = record.revisions[revision - 1];
  const trust = revisionTrust(selected.by);
  const risk = assessAgentSkillRisk(selected);
  if (selected.status !== 'active' || trust.verification !== 'owner-confirmed' || risk.disposition !== 'allow') {
    throw new Error('The selected historical revision is not eligible for model context.');
  }
  return {
    id: record.id, agentId: record.agentId, lineageId: record.lineageId,
    ...selected, provenance: trust.provenance, verification: trust.verification,
    warning: '', riskReasonCodes: risk.reasonCodes, guidanceEligible: true
  };
}

export function assertNoActiveSkillNameCollision(records, revisedRecord, excludeId) {
  const current = skillView(revisedRecord);
  if (current.status !== 'active') return;
  const name = current.name.toLowerCase();
  if (records.some(item => {
    if (item.id === excludeId || item.agentId !== revisedRecord.agentId || item.lineageId !== revisedRecord.lineageId) return false;
    const latest = skillView(item);
    return latest.status === 'active' && (latest.name.toLowerCase() === name || guidanceVersion(item)?.name.toLowerCase() === name);
  })) {
    const error = new Error('An active skill with that name already exists for this agent.');
    error.status = 409;
    throw error;
  }
}

function requireSkillOwner(by) {
  if (!ownerAuthor(by))
    throw Object.assign(new Error('An authenticated owner must approve this skill change.'), { status: 403 });
}

/** Create a reviewable local copy without inheriting the source's text, identity, trust or history. */
export function handoffAgentSkill(records, {
  agentId, lineageId, skillId, expectedRevision, recipientAgentId, recipientLineageId, draft, approved, by, at
} = {}) {
  requireSkillOwner(by);
  if (approved !== true)
    throw Object.assign(new Error('Confirm the reusable fields and recipient for this skill handoff.'), { status: 409 });
  if (agentId === recipientAgentId || lineageId === recipientLineageId)
    throw Object.assign(new Error('Choose another agent with a separate continuity lineage.'), { status: 409 });
  const skills = normalizeAgentSkills(records);
  const source = skills.find(item => item.id === skillId && item.agentId === agentId && item.lineageId === lineageId);
  const current = source && skillView(source);
  if (!current || current.revision !== expectedRevision || current.status !== 'active' || current.verification !== 'owner-confirmed')
    throw Object.assign(new Error('Review the current owner-confirmed skill again before sharing it.'), { status: 409 });
  // Never fill missing fields from a private source. Even the current procedure
  // can contain a worked example that must stay in its original lineage.
  onlyFields(recordObject(draft, 'Shared procedure'), PROCEDURE_FIELDS, 'Shared procedure');
  const copy = createAgentSkill(draft, {
    agentId: recipientAgentId, lineageId: recipientLineageId, by: 'skill-handoff',
    why: 'The owner shared a reusable procedure for review.', at
  });
  assertNoActiveSkillNameCollision(skills, copy);
  skills.push(copy);
  return { skills, skill: skillView(copy) };
}

/** Append the evaluated skill after owner approval and an exact revision check. */
export function activateEvaluationSkillRevision(records, { agentId, lineageId, skillId, candidateRevision, expectedCurrentRevision, approveDraft = false, by, why, at } = {}) {
  requireSkillOwner(by);
  const skills = normalizeAgentSkills(records);
  const index = skills.findIndex(item => item.id === skillId && item.agentId === agentId && item.lineageId === lineageId);
  if (index < 0) throw Object.assign(new Error('The evaluated skill no longer exists in this agent’s active continuity identity.'), { status: 409 });
  const record = skills[index];
  const current = skillView(record);
  if (current.revision !== expectedCurrentRevision || current.status !== 'active' ||
      current.verification !== (approveDraft === true ? 'unverified' : 'owner-confirmed')) {
    throw Object.assign(new Error('The skill changed after this evaluation or is no longer owner-confirmed. Run the comparison again.'), { status: 409 });
  }
  const candidate = evaluationRevision(record, candidateRevision, approveDraft);
  const revised = reviseAgentSkill(record, Object.fromEntries(SNAPSHOT_FIELDS.map(field => [field, candidate[field]])), {
    expectedRevision: current.revision, agentId, lineageId, by, why, at
  });
  assertNoActiveSkillNameCollision(skills, revised, record.id);
  skills[index] = revised;
  return { skills, skill: skillView(revised), previousRevision: candidate.baselineRevision ?? current.revision, activeRevision: revised.revisions.at(-1).revision };
}

/** Append a new revision restoring the exact pre-activation skill snapshot, only if no newer edit exists. */
export function rollbackEvaluationSkillRevision(records, { agentId, lineageId, skillId, activatedRevision, previousRevision, by, why, at } = {}) {
  requireSkillOwner(by);
  const skills = normalizeAgentSkills(records);
  const index = skills.findIndex(item => item.id === skillId && item.agentId === agentId && item.lineageId === lineageId);
  if (index < 0) throw Object.assign(new Error('The activated skill no longer exists in this agent’s active continuity identity.'), { status: 409 });
  const record = skills[index];
  const current = currentAgentSkill(record);
  if (current.revision !== activatedRevision || current.status !== 'active' || current.verification !== 'owner-confirmed') {
    throw Object.assign(new Error('The skill has a newer revision after activation. The saved history is left untouched.'), { status: 409 });
  }
  const previous = record.revisions.find(item => item.revision === previousRevision);
  if (!previous || previousRevision >= activatedRevision || previous.status !== 'active' ||
      revisionTrust(previous.by).verification !== 'owner-confirmed' || assessAgentSkillRisk(previous).disposition !== 'allow') {
    throw Object.assign(new Error('The saved pre-activation skill revision is no longer eligible for safe rollback.'), { status: 409 });
  }
  const revised = reviseAgentSkill(record, Object.fromEntries(SNAPSHOT_FIELDS.map(field => [field, previous[field]])), {
    expectedRevision: current.revision, agentId, lineageId, by, why, at
  });
  assertNoActiveSkillNameCollision(skills, revised, record.id);
  skills[index] = revised;
  return { skills, skill: currentAgentSkill(revised), rollbackRevision: revised.revisions.at(-1).revision };
}

/** List skills only for one bound agent and continuity lineage. */
// Display and edit the latest revision. Only prompt construction may use the
// previous confirmed version while a newer active proposal awaits review.
function guidanceVersion(record) {
  const latest = record.revisions.at(-1);
  if (latest.status !== 'active') return null;
  for (let index = record.revisions.length - 1; index >= 0; index--) {
    const revision = record.revisions[index];
    if (revision.status !== 'active' || assessAgentSkillRisk(revision).disposition !== 'allow') return null;
    if (ownerAuthor(revision.by)) return revision;
  }
  return null;
}

export function listAgentSkills(records, { agentId, lineageId, includeRetired = false, forGuidance = false } = {}) {
  const selectedAgentId = agentIdentity(agentId);
  const selectedLineageId = identity(lineageId, 'Continuity lineage ID', LINEAGE_ID);
  if (typeof includeRetired !== 'boolean') throw new Error('includeRetired must be a boolean.');
  const selected = normalizeAgentSkills(records)
    .filter((record) => record.agentId === selectedAgentId && record.lineageId === selectedLineageId);
  if (!forGuidance) return selected.map(editableSkillView).filter(view => includeRetired || view.status === 'active');
  const views = [];
  for (const record of selected) {
    const revision = guidanceVersion(record);
    if (revision) views.push(skillView(record, revision));
  }
  return views;
}

