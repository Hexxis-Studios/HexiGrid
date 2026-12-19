const PROFILE_TEXT_FIELDS = new Set(['personality', 'rules']);
const PROFILE_FIELDS = new Set([...PROFILE_TEXT_FIELDS, 'specialties']);
const MAX_PROFILE_FIELD_BYTES = 12000;
export const MAX_ACTIVE_PROFILE_REVISIONS = 20;
export const MAX_EVALUATION_RUNS = 50;
export const VISIBLE_EVALUATION_RUNS = 20;
export const EVALUATION_PROFILE_CHANGE_FIELDS = Object.freeze(['instructions', 'personality', 'rules', 'specialties']);

export function retainEvaluationRuns(runs) {
  const kept = new Map();
  for (const run of runs.slice(0, MAX_EVALUATION_RUNS)) kept.set(run.id, run);
  for (const run of runs) if (run.profileChange?.status === 'active') kept.set(run.id, run);
  return [...kept.values()].sort((a, b) => Date.parse(b.startedAt || '') - Date.parse(a.startedAt || ''));
}

export function visibleEvaluationRuns(runs) {
  const retained = new Map();
  for (const run of runs.slice(0, VISIBLE_EVALUATION_RUNS)) retained.set(run.id, run);
  for (const run of runs) if (run.profileChange?.status === 'active') retained.set(run.id, run);
  return [...retained.values()].sort((a, b) => Date.parse(b.startedAt || '') - Date.parse(a.startedAt || ''));
}

/** Normalize owner-authored profile variants shared by the desktop and browser evaluators. */
export function normalizeEvaluationCandidateProfile(value, normalizeSpecialties) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new Error('Candidate profile changes must be an object.');
  }
  const keys = Object.keys(value);
  if (!keys.length || keys.some(key => !PROFILE_FIELDS.has(key))) {
    throw new Error('Choose one or more supported candidate profile fields.');
  }
  const result = {};
  for (const key of keys) {
    if (PROFILE_TEXT_FIELDS.has(key)) {
      const text = value[key];
      if (typeof text !== 'string') throw new Error(`Candidate ${key} must be plain text.`);
      const normalized = text.normalize('NFC').trim();
      if (new TextEncoder().encode(normalized).byteLength > MAX_PROFILE_FIELD_BYTES ||
          /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(normalized)) {
        throw new Error(`Candidate ${key} is too large or contains unsupported control characters.`);
      }
      result[key] = normalized;
      continue;
    }
    if (typeof normalizeSpecialties !== 'function') throw new Error('Candidate specialty normalization is unavailable.');
    result.specialties = normalizeSpecialties(value.specialties);
  }
  return result;
}

export function evaluationProfileCandidateFields(run) {
  const candidateProfile = run?.candidateProfile && typeof run.candidateProfile === 'object' && !Array.isArray(run.candidateProfile) ? run.candidateProfile : {};
  return EVALUATION_PROFILE_CHANGE_FIELDS.filter(field =>
    field === 'instructions' ? typeof run?.candidateInstructions === 'string' && run.candidateInstructions.length > 0 : Object.hasOwn(candidateProfile, field));
}

// A completed comparison needs one scored response per model, case and variant.
// An interrupted save can leave every candidate response but only part of the baseline.
export function evaluationRunComplete(run) {
  if (!['passed', 'review'].includes(run?.status) || !Array.isArray(run.results) ||
      !Array.isArray(run.caseIds) || !run.caseIds.length || !Array.isArray(run.models) || !run.models.length) return false;
  const hasCandidate = !!(run.candidateInstructions || run.candidateProfile || run.candidateSkill);
  const size = run.models.length * run.caseIds.length;
  if (run.results.length !== size * (hasCandidate ? 2 : 1)) return false;
  const seen = new Map();
  for (const result of run.results) {
    if (result?.status !== 'completed' || !run.models.includes(result.model) || !run.caseIds.includes(result.caseId)) return false;
    const variant = result.variant ?? 'current';
    if (variant !== 'current' && !(hasCandidate && variant === 'candidate')) return false;
    const check = result.verification;
    if (!Number.isSafeInteger(check?.total) || !Number.isSafeInteger(check.passed) ||
        check.total <= 0 || check.passed < 0 || check.passed > check.total ||
        check.status !== (check.passed === check.total ? 'passed' : 'failed')) return false;
    const key = JSON.stringify([result.model, result.caseId]);
    const pair = seen.get(key) || { total: check.total };
    if (pair.total !== check.total || pair[variant]) return false;
    pair[variant] = true;
    seen.set(key, pair);
  }
  return seen.size === size;
}

function candidateResultsPassed(run) {
  if (run?.profileChange || !evaluationRunComplete(run)) return false;
  return run.results.every(result => result.variant !== 'candidate' || result.verification.status === 'passed');
}

export function isEvaluationProfileCandidateReady(run) {
  return Boolean(run?.candidateBase) && !run.candidateSkill && evaluationProfileCandidateFields(run).length > 0 && candidateResultsPassed(run);
}

export function publicEvaluationSkill(candidate) {
  if (typeof candidate?.skillId !== 'string' || !candidate.skillId ||
      !Number.isSafeInteger(candidate.revision) || candidate.revision < 1) return null;
  const value = { skillId: candidate.skillId, revision: candidate.revision, name: String(candidate.name || '').slice(0, 120) };
  if (candidate.previewDraft === true) {
    if (!Number.isSafeInteger(candidate.baselineRevision) || candidate.baselineRevision < 1 ||
        candidate.baselineRevision >= candidate.revision) return null;
    return { ...value, previewDraft: true, baselineRevision: candidate.baselineRevision };
  }
  return value;
}

export function isEvaluationSkillCandidateReady(run) {
  const skill = publicEvaluationSkill(run?.candidateSkill);
  if (!skill || !Number.isSafeInteger(run.candidateSkillBaseRevision)) return false;
  const matches = skill.previewDraft ? run.candidateSkillBaseRevision === skill.revision
    : run.candidateSkillBaseRevision > skill.revision;
  return matches && candidateResultsPassed(run);
}

export function evaluationProfileFieldValue(agent, field, normalizeSpecialties) {
  if (!EVALUATION_PROFILE_CHANGE_FIELDS.includes(field)) throw new Error('Unsupported profile field.');
  if (field === 'specialties') return normalizeSpecialties(agent?.specialties ?? []);
  return String(agent?.[field] || '');
}

/** Build a safe, optimistic-concurrency-checked profile revision from an evaluated candidate. */
export function prepareEvaluationProfileActivation(run, agent, normalizeSpecialties) {
  if (!isEvaluationProfileCandidateReady(run)) return { ok: false, error: 'Every candidate reply must finish and pass this run’s literal checks before activation.' };
  const fields = evaluationProfileCandidateFields(run);
  const previous = {};
  const active = {};
  let candidateProfile = null;
  try {
    if (run.candidateProfile) candidateProfile = normalizeEvaluationCandidateProfile(run.candidateProfile, normalizeSpecialties);
    if (fields.includes('instructions') && (typeof run.candidateInstructions !== 'string' || !run.candidateInstructions.trim() || new TextEncoder().encode(run.candidateInstructions).byteLength > 4096)) {
      return { ok: false, error: 'This candidate’s instructions are invalid. Run the evaluation again.' };
    }
    for (const field of fields) {
      if (!Object.hasOwn(run.candidateBase, field)) return { ok: false, error: 'This candidate has no saved starting profile for safe activation.' };
      previous[field] = field === 'specialties' ? normalizeSpecialties(run.candidateBase[field] ?? []) : String(run.candidateBase[field] || '');
      const current = evaluationProfileFieldValue(agent, field, normalizeSpecialties);
      if (JSON.stringify(current) !== JSON.stringify(previous[field])) return { ok: false, error: `The agent’s ${field} changed after this evaluation. Run the candidate again against the current profile.` };
      const value = field === 'instructions' ? run.candidateInstructions : candidateProfile?.[field];
      active[field] = field === 'specialties' ? normalizeSpecialties(value ?? []) : String(value || '');
    }
  } catch {
    return { ok: false, error: 'This saved candidate or profile is invalid. Review the profile and run the evaluation again.' };
  }
  return { ok: true, fields, previous, active };
}

/** Rollback only the fields that still exactly match the revision being undone. */
export function prepareEvaluationProfileRollback(agent, change, normalizeSpecialties) {
  if (!change || change.status !== 'active' || !Array.isArray(change.fields) || !change.fields.length) {
    return { ok: false, error: 'This evaluation has no active profile revision to roll back.' };
  }
  const previous = {};
  try {
    for (const field of change.fields) {
      if (!EVALUATION_PROFILE_CHANGE_FIELDS.includes(field) || !Object.hasOwn(change.active || {}, field) || !Object.hasOwn(change.previous || {}, field)) {
        return { ok: false, error: 'This saved profile revision is incomplete and cannot be rolled back safely.' };
      }
      const current = evaluationProfileFieldValue(agent, field, normalizeSpecialties);
      const active = field === 'specialties' ? normalizeSpecialties(change.active[field] ?? []) : String(change.active[field] || '');
      if (JSON.stringify(current) !== JSON.stringify(active)) return { ok: false, error: `The agent’s ${field} changed after activation. The saved profile is left untouched; review the current profile before making another change.` };
      previous[field] = field === 'specialties' ? normalizeSpecialties(change.previous[field] ?? []) : String(change.previous[field] || '');
    }
  } catch {
    return { ok: false, error: 'This saved profile revision is invalid and cannot be rolled back safely.' };
  }
  return { ok: true, fields: change.fields.slice(), previous };
}
