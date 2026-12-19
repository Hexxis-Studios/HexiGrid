import { createHash } from 'node:crypto';
import { evaluateTaskOutput, normalizeTaskVerificationChecks } from './task-routes.mjs';
import { createEvaluationFingerprints, evaluationInputGuard, evaluationSkillFingerprint } from '../public/evaluation-fingerprints.mjs';
import { currentAgentSkill, listAgentSkills, resolveEvaluationSkillRevision } from '../public/agent-skills.mjs';
import { commitEvaluatedSkill } from './owner-agent-skills.mjs';
import { buildAgentSkillContext } from '../public/agent-skill-context.mjs';
import {
  EVALUATION_PROFILE_CHANGE_FIELDS,
  publicEvaluationSkill,
  MAX_ACTIVE_PROFILE_REVISIONS,
  retainEvaluationRuns,
  visibleEvaluationRuns,
  evaluationProfileFieldValue,
  evaluationRunComplete,
  isEvaluationProfileCandidateReady,
  isEvaluationSkillCandidateReady,
  normalizeEvaluationCandidateProfile,
  prepareEvaluationProfileActivation,
  prepareEvaluationProfileRollback
} from '../public/evaluation-profile.mjs';
import { normalizeAgentSpecialties } from './agent-specialties.mjs';

const MAX_CASES = 100;
const MAX_CASES_PER_RUN = 10;
const MAX_MODEL_CALLS_PER_RUN = 20;
const MAX_STORED_OUTPUT_CHARS = 12_000;
const MAX_CANDIDATE_INSTRUCTIONS_BYTES = 4096;
const safeCaseId = value => /^evaluation-case-[a-f0-9-]{8,64}$/i.test(String(value || ''));
const safeTaskId = value => /^task-[a-z0-9-]{8,128}$/i.test(String(value || ''));

function normalizeCase(body, previous = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Evaluation case must be an object.');
  if (Object.keys(body).some(key => !['name', 'input', 'verificationChecks', 'includeSavedMemory', 'groupChatContext', 'approved'].includes(key))) throw new Error('Evaluation cases accept only name, input, verificationChecks, includeSavedMemory and groupChatContext.');
  const name = String(body.name ?? previous.name ?? '').normalize('NFC').trim();
  const input = String(body.input ?? previous.input ?? '').normalize('NFC').trim();
  if (!name || Buffer.byteLength(name, 'utf8') > 120) throw new Error('Give this evaluation case a name up to 120 bytes.');
  if (!input || Buffer.byteLength(input, 'utf8') > 4096 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(input)) throw new Error('Each evaluation input must be 1–4096 bytes of plain text.');
  const verificationChecks = normalizeTaskVerificationChecks(body.verificationChecks ?? previous.verificationChecks);
  if (!verificationChecks.mustInclude.length && !verificationChecks.mustAvoid.length) throw new Error('Add at least one expected or forbidden phrase so this case can be scored.');
  const includeSavedMemory = body.includeSavedMemory ?? previous.includeSavedMemory ?? false;
  if (typeof includeSavedMemory !== 'boolean') throw new Error('Choose whether this case can include saved agent memory.');
  const groupChatContext = body.groupChatContext ?? previous.groupChatContext ?? false;
  if (typeof groupChatContext !== 'boolean') throw new Error('Choose whether this case uses group-chat response instructions.');
  return { name, input, verificationChecks, includeSavedMemory, groupChatContext };
}

function publicRun(run) {
  if (!run || typeof run !== 'object') return null;
  let candidateProfile = null;
  if (run.candidateProfile && typeof run.candidateProfile === 'object' && !Array.isArray(run.candidateProfile)) {
    try { candidateProfile = normalizeEvaluationCandidateProfile(run.candidateProfile, normalizeAgentSpecialties); }
    catch { candidateProfile = null; }
  }
  return {
    id: run.id, status: run.status, agentId: run.agentId, model: run.model,
    models: Array.isArray(run.models) ? run.models.slice(0, MAX_MODEL_CALLS_PER_RUN) : (run.model ? [run.model] : []),
    taskCompletion: run.taskCompletion === true,
    comparisonComplete: evaluationRunComplete(run),
    profileFingerprint: /^[a-f0-9]{64}$/i.test(run.profileFingerprint || '') ? run.profileFingerprint : '',
    candidateFingerprint: /^[a-f0-9]{64}$/i.test(run.candidateFingerprint || '') ? run.candidateFingerprint : '',
    candidateInstructions: typeof run.candidateInstructions === 'string' ? run.candidateInstructions.slice(0, MAX_CANDIDATE_INSTRUCTIONS_BYTES) : '',
    candidateProfile,
    candidateProfileReady: isEvaluationProfileCandidateReady(run),
    candidateSkillReady: Boolean(run.skillRevisionFingerprint) && isEvaluationSkillCandidateReady(run),
    profileChange: run.profileChange && ['active', 'rolled_back'].includes(run.profileChange.status) ? {
      kind: run.profileChange.kind === 'skill' ? 'skill' : 'profile',
      status: run.profileChange.status,
      revision: Number.isSafeInteger(run.profileChange.revision) ? run.profileChange.revision : 0,
      fields: Array.isArray(run.profileChange.fields) ? run.profileChange.fields.filter(field => EVALUATION_PROFILE_CHANGE_FIELDS.includes(field)) : [],
      ...(run.profileChange.kind === 'skill' ? {
        skillId: typeof run.profileChange.skillId === 'string' ? run.profileChange.skillId : '',
        previousRevision: Number.isSafeInteger(run.profileChange.previousRevision) ? run.profileChange.previousRevision : 0,
        activatedRevision: Number.isSafeInteger(run.profileChange.activatedRevision) ? run.profileChange.activatedRevision : 0,
        rollbackRevision: Number.isSafeInteger(run.profileChange.rollbackRevision) ? run.profileChange.rollbackRevision : 0
      } : {}),
      activatedAt: run.profileChange.activatedAt || '',
      rolledBackAt: run.profileChange.rolledBackAt || ''
    } : null,
    candidateSkill: publicEvaluationSkill(run.candidateSkill),
    caseSetFingerprint: /^[a-f0-9]{64}$/i.test(run.caseSetFingerprint || '') ? run.caseSetFingerprint : '',
    memoryContextFingerprints: run.memoryContextFingerprints && typeof run.memoryContextFingerprints === 'object'
      ? Object.fromEntries(Object.entries(run.memoryContextFingerprints).filter(([caseId, fingerprint]) => safeCaseId(caseId) && /^[a-f0-9]{64}$/i.test(fingerprint))) : {},
    modelRouteFingerprints: run.modelRouteFingerprints && typeof run.modelRouteFingerprints === 'object' ? Object.fromEntries(Object.entries(run.modelRouteFingerprints).filter(([model, fingerprint]) => typeof model === 'string' && /^[a-f0-9]{64}$/i.test(fingerprint))) : {},
    startedAt: run.startedAt, finishedAt: run.finishedAt,
    results: (Array.isArray(run.results) ? run.results : []).map(result => ({
      model: String(result.model || run.model || '').slice(0, 300), variant: result.variant === 'candidate' ? 'candidate' : result.variant === 'task' ? 'task' : 'current', caseId: result.caseId, caseName: String(result.caseName || '').slice(0, 120), status: result.status, output: String(result.output || '').slice(0, MAX_STORED_OUTPUT_CHARS),
      ...(safeTaskId(result.taskId) ? { taskId: result.taskId } : {}),
      ...(typeof result.taskRunId === 'string' && /^run-[a-z0-9-]{8,128}$/i.test(result.taskRunId) ? { taskRunId: result.taskRunId } : {}),
      ...(typeof result.reviewRunId === 'string' && /^run-[a-z0-9-]{8,128}$/i.test(result.reviewRunId) ? { reviewRunId: result.reviewRunId } : {}),
      ...(typeof result.reviewerAgentId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(result.reviewerAgentId) ? { reviewerAgentId: result.reviewerAgentId } : {}),
      verification: result.verification || null, error: result.error || ''
    }))
  };
}

function policyResponse(json, policy) {
  const denied = policy?.denied === true || policy?.decision === 'deny' || policy?.policy?.decision === 'deny';
  json(denied ? 403 : 409, { error: policy?.error || policy?.reason || 'This action needs approval under the active policy.', denied, approvalRequired: !denied, policy });
}

export async function handleAgentEvaluationRequest(req, res, ctx) {
  const { state, pathname, method, readBody, json, saveState, addReceipt, addActivity, now, id, findAgent } = ctx;
  const ownerAuthor = () => typeof ctx.skillAuthor === 'function' ? ctx.skillAuthor(req) : String(ctx.skillAuthor || '');
  if (!Array.isArray(state.evaluationCases)) state.evaluationCases = [];
  if (!Array.isArray(state.evaluationRuns)) state.evaluationRuns = [];

  if (pathname === '/api/evaluations' && method === 'GET') {
    return json(res, 200, { cases: state.evaluationCases.slice(0, MAX_CASES), runs: visibleEvaluationRuns(state.evaluationRuns).map(publicRun).filter(Boolean) }), true;
  }

  if (pathname === '/api/evaluations/cases' && method === 'POST') {
    const body = await readBody(req, 16 * 1024);
    const denied = ctx.writePolicy(body.approved === true);
    if (denied) { policyResponse((status, value) => json(res, status, value), denied); return true; }
    if (state.evaluationCases.length >= MAX_CASES) return json(res, 409, { error: `Keep at most ${MAX_CASES} evaluation cases in this workspace.` }), true;
    let normalized;
    try { normalized = normalizeCase(body); } catch (error) { return json(res, 400, { error: error.message }), true; }
    const item = { id: id('evaluation-case'), ...normalized, createdAt: now(), updatedAt: now() };
    state.evaluationCases.unshift(item);
    addReceipt({ action: `evaluation-case:create:${item.id}`, capability: 'write_workspace', risk: 'low', status: 'completed', detail: `Saved evaluation case “${item.name}” in encrypted local workspace state.`, source: 'evaluation' });
    await saveState();
    return json(res, 201, { case: item }), true;
  }

  const caseMatch = pathname.match(/^\/api\/evaluations\/cases\/(evaluation-case-[a-f0-9-]{8,64})$/i);
  if (caseMatch) {
    const item = state.evaluationCases.find(entry => entry.id === caseMatch[1]);
    if (!item) return json(res, 404, { error: 'Evaluation case not found.' }), true;
    if (method === 'PATCH') {
      const body = await readBody(req, 16 * 1024);
      const denied = ctx.writePolicy(body.approved === true);
      if (denied) { policyResponse((status, value) => json(res, status, value), denied); return true; }
      let normalized;
      try { normalized = normalizeCase(body, item); } catch (error) { return json(res, 400, { error: error.message }), true; }
      Object.assign(item, normalized, { updatedAt: now() });
      addReceipt({ action: `evaluation-case:update:${item.id}`, capability: 'write_workspace', risk: 'low', status: 'completed', detail: `Updated evaluation case “${item.name}”.`, source: 'evaluation' });
      await saveState();
      return json(res, 200, { case: item }), true;
    }
    if (method === 'DELETE') {
      const body = await readBody(req, 1024);
      const denied = ctx.writePolicy(body.approved === true);
      if (denied) { policyResponse((status, value) => json(res, status, value), denied); return true; }
      state.evaluationCases = state.evaluationCases.filter(entry => entry.id !== item.id);
      for (const run of state.evaluationRuns) for (const result of run.results || []) if (result.caseId === item.id) result.caseName = item.name;
      addReceipt({ action: `evaluation-case:delete:${item.id}`, capability: 'write_workspace', risk: 'medium', status: 'completed', detail: `Removed evaluation case “${item.name}”; past run results are retained.`, source: 'evaluation' });
      await saveState();
      return json(res, 200, { ok: true }), true;
    }
    return json(res, 405, { error: 'Use PATCH or DELETE for an evaluation case.' }), true;
  }

  if (pathname === '/api/evaluations/candidate-activation' && method === 'POST') {
    const body = await readBody(req, 4096);
    if (Object.keys(body).some(key => !['runId', 'action', 'approved'].includes(key)) ||
        typeof body.runId !== 'string' || !/^evaluation-run-[a-f0-9-]{8,64}$/i.test(body.runId) ||
        !['activate', 'rollback'].includes(body.action) || (body.approved !== undefined && typeof body.approved !== 'boolean')) {
      return json(res, 400, { error: 'Choose one saved profile candidate and either activate or roll it back.' }), true;
    }
    const run = state.evaluationRuns.find(entry => entry.id === body.runId);
    const agent = run ? findAgent(run.agentId) : null;
    if (!run || !agent) return json(res, 404, { error: 'The evaluation run or its agent no longer exists.' }), true;
    const skillChange = Boolean(run.candidateSkill || run.profileChange?.kind === 'skill');
    const changePolicy = skillChange ? ctx.skillWritePolicy || ctx.profileWritePolicy || ctx.writePolicy : ctx.profileWritePolicy || ctx.writePolicy;
    if (typeof changePolicy !== 'function') return json(res, 503, { error: 'The profile-change policy is unavailable.' }), true;
    const denied = changePolicy(body.approved === true);
    if (denied) { policyResponse((status, value) => json(res, status, value), denied); return true; }
    if (skillChange && body.approved !== true)
      return json(res, 409, { error: 'Confirm this exact skill change.', approvalRequired: true }), true;
    if (skillChange) {
      try {
        await commitEvaluatedSkill(ctx, { agent, run, action: body.action, ownerAuthor, changePolicy });
        return json(res, 200, { run: publicRun(run) }), true;
      } catch (error) {
        if (!error.status) throw error;
        return json(res, error.status, { error: error.message }), true;
      }
    }
    const previousProfile = Object.fromEntries(EVALUATION_PROFILE_CHANGE_FIELDS.map(field => [field, { exists: Object.hasOwn(agent, field), value: agent[field] }]));
    const previousUpdatedAt = agent.updatedAt;
    const previousReceipts = structuredClone(state.receipts);
    const previousActivity = structuredClone(state.activity);
    const previousRuns = structuredClone(state.evaluationRuns);
    try {
      if (body.action === 'activate') {
        const activeRevisions = state.evaluationRuns.filter(entry => entry.agentId === agent.id && entry.profileChange?.status === 'active').length;
        if (activeRevisions >= MAX_ACTIVE_PROFILE_REVISIONS) return json(res, 409, { error: `Roll back one of this agent’s ${MAX_ACTIVE_PROFILE_REVISIONS} active profile revisions before activating another.` }), true;
        if (!isEvaluationProfileCandidateReady(run)) return json(res, 409, { error: 'Every candidate reply must finish and pass this run’s literal checks before activation.' }), true;
        const prepared = prepareEvaluationProfileActivation(run, agent, normalizeAgentSpecialties);
        if (!prepared.ok) return json(res, 409, { error: prepared.error }), true;
        const { fields, previous, active } = prepared;
        const revision = Math.max(0, ...state.evaluationRuns.filter(entry => entry.agentId === agent.id && entry.profileChange?.kind !== 'skill').map(entry => Number.isSafeInteger(entry.profileChange?.revision) ? entry.profileChange.revision : 0)) + 1;
        run.profileChange = { kind: 'profile', status: 'active', revision, fields, previous, active, activatedAt: now(), rolledBackAt: '' };
        for (const field of fields) agent[field] = active[field];
        agent.updatedAt = now();
        addReceipt({ agentId: agent.id, action: `evaluation:profile-activate:${run.id}`, capability: 'write_workspace', risk: 'medium', status: 'completed', detail: `Owner activated tested profile revision ${revision} for ${fields.join(', ')}. Candidate and prior profile text are stored in encrypted local evaluation state; text was excluded from this receipt.`, source: 'evaluation' });
        addActivity('evaluation', `${agent.name}’s owner-approved evaluation candidate was activated as profile revision ${revision}.`);
      } else {
        const change = run.profileChange;
        const prepared = prepareEvaluationProfileRollback(agent, change, normalizeAgentSpecialties);
        if (!prepared.ok) return json(res, 409, { error: prepared.error }), true;
        for (const field of prepared.fields) agent[field] = prepared.previous[field];
        agent.updatedAt = now();
        change.status = 'rolled_back';
        change.rolledBackAt = now();
        addReceipt({ agentId: agent.id, action: `evaluation:profile-rollback:${run.id}`, capability: 'write_workspace', risk: 'medium', status: 'completed', detail: `Owner rolled back profile revision ${change.revision} for ${change.fields.join(', ')}. Candidate and prior profile text are stored in encrypted local evaluation state; text was excluded from this receipt.`, source: 'evaluation' });
        addActivity('evaluation', `${agent.name}’s evaluation profile revision ${change.revision} was rolled back by the owner.`);
      }
      state.evaluationRuns = retainEvaluationRuns(state.evaluationRuns);
      await saveState();
    } catch (error) {
      for (const [field, snapshot] of Object.entries(previousProfile)) {
        if (snapshot.exists) agent[field] = snapshot.value;
        else delete agent[field];
      }
      agent.updatedAt = previousUpdatedAt;
      state.receipts = previousReceipts;
      state.activity = previousActivity;
      state.evaluationRuns = previousRuns;
      throw error;
    }
    return json(res, 200, { run: publicRun(run) }), true;
  }

  if (pathname === '/api/evaluations/task-result' && method === 'POST') {
    const body = await readBody(req, 4096);
    if (Object.keys(body).some(key => !['agentId', 'caseId', 'taskId', 'approved'].includes(key)) ||
        !safeCaseId(body.caseId) || !safeTaskId(body.taskId) || typeof body.agentId !== 'string' || !body.agentId) {
      return json(res, 400, { error: 'Choose one saved evaluation case, its agent, and one existing Tasks assignment.' }), true;
    }
    const readDenied = ctx.readLocalPolicy?.(body.approved === true);
    if (readDenied) { policyResponse((status, value) => json(res, status, value), readDenied); return true; }
    if (typeof ctx.readLocalPolicy !== 'function') return json(res, 503, { error: 'The local task review policy is unavailable.' }), true;
    const item = state.evaluationCases.find(entry => entry.id === body.caseId);
    const agent = findAgent(body.agentId);
    const task = (state.tasks || []).find(entry => entry.id === body.taskId);
    if (!item || !agent) return json(res, 404, { error: 'The saved evaluation case or agent no longer exists.' }), true;
    if (!task || task.kind !== 'assignment' || task.agentId !== agent.id || task.prompt !== item.input) {
      return json(res, 409, { error: 'Choose an assignment for this agent whose task instructions exactly match the saved evaluation prompt.' }), true;
    }
    if (task.status !== 'completed' || task.review?.verdict !== 'verified' || !task.lastRunId || !task.review.runId) {
      return json(res, 409, { error: 'This task must finish through the Tasks runner and receive independent VERIFIED review first.' }), true;
    }
    const reviewer = findAgent(String(task.review.reviewerAgentId || ''));
    if (!reviewer) return json(res, 409, { error: 'The task’s review agent is no longer available, so its review cannot be confirmed.' }), true;
    const otherAgents = (state.agents || []).filter(candidate => candidate?.id && candidate.id !== task.agentId);
    if (otherAgents.length && task.review.reviewerAgentId === task.agentId) {
      return json(res, 409, { error: 'This task was not reviewed by a different agent.' }), true;
    }
    const taskRun = (state.taskRuns || []).find(run => run.id === task.lastRunId && run.taskId === task.id && run.status === 'completed' && run.kind !== 'review');
    const reviewRun = (state.taskRuns || []).find(run => run.id === task.review.runId && run.taskId === task.id && run.status === 'completed' && run.kind === 'review');
    if (!taskRun?.output || taskRun.agentId && taskRun.agentId !== task.agentId ||
        taskRun.verification && taskRun.verification.status !== 'passed' ||
        task.review.sourceRunId && task.review.sourceRunId !== taskRun.id ||
        !reviewRun || reviewRun.agentId && reviewRun.agentId !== task.review.reviewerAgentId ||
        !/^VERDICT:\s*VERIFIED\s*$/i.test(String(reviewRun.output || '').split(/\r?\n/, 1)[0].trim())) {
      return json(res, 409, { error: 'The task output or independent review record is missing.' }), true;
    }
    let taskChecks;
    try { taskChecks = normalizeTaskVerificationChecks(task.verificationChecks); }
    catch { return json(res, 409, { error: 'The saved task checks are invalid; the evaluation cannot be matched safely.' }), true; }
    if (JSON.stringify(taskChecks) !== JSON.stringify(item.verificationChecks)) {
      return json(res, 409, { error: 'The task’s reply checks differ from this evaluation case. Create an assignment with the same checks.' }), true;
    }
    const previous = state.evaluationRuns.find(run => run.taskCompletion === true && run.agentId === agent.id &&
      (run.results || []).some(result => result.caseId === item.id && result.taskRunId === taskRun.id && result.reviewRunId === reviewRun.id));
    if (previous) return json(res, 200, { run: publicRun(previous), reused: true }), true;
    const verification = evaluateTaskOutput(item.verificationChecks, taskRun.output, now(), { includeFailedChecks: true });
    const passed = task.review.verdict === 'verified' && verification.status === 'passed';
    const run = {
      id: id('evaluation-run'), taskCompletion: true, agentId: agent.id, model: 'Tasks runner', models: [],
      status: passed ? 'passed' : 'review', startedAt: now(), finishedAt: now(),
      results: [{ model: 'Tasks runner', variant: 'task', caseId: item.id, caseName: item.name, status: 'completed',
        output: String(taskRun.output).slice(0, MAX_STORED_OUTPUT_CHARS), verification,
        taskId: task.id, taskRunId: taskRun.id, reviewRunId: reviewRun.id, reviewerAgentId: task.review.reviewerAgentId }]
    };
    state.evaluationRuns.unshift(run);
    state.evaluationRuns = retainEvaluationRuns(state.evaluationRuns);
    addReceipt({ agentId: agent.id, action: `evaluation:task-result:${run.id}`, capability: 'read_local', risk: 'low', status: passed ? 'completed' : 'review', detail: `Read Tasks run ${taskRun.id} and its independent review from ${task.review.reviewerAgentId}; ${passed ? 'saved checks passed' : 'saved checks need review'}.`, source: 'evaluation' });
    addActivity('evaluation', `${agent.name}’s verified Tasks result was checked against “${item.name}” (${run.status}).`);
    await saveState();
    return json(res, 200, { run: publicRun(run) }), true;
  }

  if (pathname !== '/api/evaluations/run' || method !== 'POST') return false;
  const body = await readBody(req, 16 * 1024);
  if (Object.keys(body).some(key => !['agentId', 'modelId', 'modelIds', 'caseIds', 'candidateInstructions', 'candidateProfile', 'candidateSkill', 'approved'].includes(key))) return json(res, 400, { error: 'Evaluation runs accept only agentId, modelId/modelIds, caseIds, candidateInstructions, candidateProfile, candidateSkill and approved.' }), true;
  let candidateInstructions = '';
  if (Object.hasOwn(body, 'candidateInstructions')) {
    if (typeof body.candidateInstructions !== 'string') return json(res, 400, { error: 'Candidate standing instructions must be plain text.' }), true;
    candidateInstructions = body.candidateInstructions.normalize('NFC').trim();
    if (!candidateInstructions || Buffer.byteLength(candidateInstructions, 'utf8') > MAX_CANDIDATE_INSTRUCTIONS_BYTES || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(candidateInstructions)) return json(res, 400, { error: 'Candidate standing instructions must be 1–4096 bytes of plain text.' }), true;
  }
  let candidateProfile = null;
  if (Object.hasOwn(body, 'candidateProfile')) {
    try { candidateProfile = normalizeEvaluationCandidateProfile(body.candidateProfile, normalizeAgentSpecialties); }
    catch (error) { return json(res, 400, { error: error.message }), true; }
  }
  if (!Array.isArray(body.caseIds) || !body.caseIds.length || body.caseIds.length > MAX_CASES_PER_RUN || body.caseIds.some(value => !safeCaseId(value)) || new Set(body.caseIds).size !== body.caseIds.length) {
    return json(res, 400, { error: `Choose 1–${MAX_CASES_PER_RUN} unique evaluation cases per run.` }), true;
  }
  const agent = findAgent(String(body.agentId || ''));
  if (!agent) return json(res, 400, { error: 'Choose an existing agent profile.' }), true;
  let candidateSkill = null;
  let candidateSkillBaseRevision = 0;
  let candidateRecord, candidateOwner;
  if (Object.hasOwn(body, 'candidateSkill')) {
    if (!body.candidateSkill || typeof body.candidateSkill !== 'object' || Array.isArray(body.candidateSkill)
        || Object.keys(body.candidateSkill).some(key => !['skillId', 'revision', 'previewDraft', 'reviewFingerprint'].includes(key))
        || (Object.hasOwn(body.candidateSkill, 'reviewFingerprint') && (typeof body.candidateSkill.reviewFingerprint !== 'string'
          || !/^[a-f0-9]{64}$/.test(body.candidateSkill.reviewFingerprint)))
        || (Object.hasOwn(body.candidateSkill, 'previewDraft') && body.candidateSkill.previewDraft !== true)
        || typeof body.candidateSkill.skillId !== 'string' || !Number.isSafeInteger(body.candidateSkill.revision)) {
      return json(res, 400, { error: 'Candidate skill must identify one saved skill revision.' }), true;
    }
    if (candidateInstructions || candidateProfile) return json(res, 400, { error: 'Choose a candidate profile change or a candidate skill revision, not both.' }), true;
    if (body.candidateSkill.previewDraft) {
      candidateOwner = ownerAuthor();
      if (!/^owner:.+/.test(candidateOwner)) return json(res, 403, { error: 'Only the owner can test a pending draft.' }), true;
      if (body.approved !== true) return json(res, 409, { error: 'Review and confirm the draft before sending it for evaluation.', approvalRequired: true }), true;
    }
    const lineageId = ctx.skillLineageId?.(agent) || '';
    if (!lineageId) return json(res, 409, { error: 'This agent has no active memory lineage for skill evaluation.' }), true;
    try {
      const record = (state.agentSkills || []).find(item => item.id === body.candidateSkill.skillId && item.agentId === agent.id && item.lineageId === lineageId);
      if (!record) return json(res, 409, { error: 'The selected skill no longer belongs to this agent’s active memory lineage.' }), true;
      candidateSkill = resolveEvaluationSkillRevision(state.agentSkills || [], {
        agentId: agent.id, lineageId, skillId: body.candidateSkill.skillId, revision: body.candidateSkill.revision,
        previewDraft: body.candidateSkill.previewDraft === true
      });
      candidateRecord = record;
      candidateSkillBaseRevision = currentAgentSkill(record).revision;
    } catch (error) { return json(res, 409, { error: error.message }), true; }
  }
  const requestedModels = body.modelIds ?? [body.modelId || agent.model || state.settings.model || ''];
  if (!Array.isArray(requestedModels) || !requestedModels.length || requestedModels.length > MAX_MODEL_CALLS_PER_RUN || requestedModels.some(model => typeof model !== 'string' || !model.trim()) || new Set(requestedModels).size !== requestedModels.length) {
    return json(res, 400, { error: 'Choose one or more unique direct API models.' }), true;
  }
  const models = requestedModels.map(model => model.trim());
  if (new Set(models).size !== models.length) return json(res, 400, { error: 'Select each model only once.' }), true;
  const hasCandidate = Boolean(candidateInstructions || candidateProfile || candidateSkill);
  const callsPerCase = models.length * (hasCandidate ? 2 : 1);
  if (body.caseIds.length * callsPerCase > MAX_MODEL_CALLS_PER_RUN) return json(res, 400, { error: `Keep each evaluation run to at most ${MAX_MODEL_CALLS_PER_RUN} model calls (cases × models × instruction variants).` }), true;
  if (models.some(model => !ctx.isDirectModel(model))) return json(res, 409, { error: 'Evaluation runs need configured direct API models. Browser-only and tool-capable CLI models are not used for evaluations.' }), true;
  const selected = structuredClone(body.caseIds.map(caseId => state.evaluationCases.find(item => item.id === caseId)));
  if (selected.some(item => !item)) return json(res, 404, { error: 'One or more selected evaluation cases no longer exist. Refresh the list and try again.' }), true;
  if (selected.some(item => item.includeSavedMemory === true)) {
    if (agent.useMemories === false || ctx.hasActiveMemoryLineage?.(agent) !== true) {
      return json(res, 409, { error: 'This agent has no active saved-memory context to evaluate.' }), true;
    }
    const memoryDenied = ctx.memoryPolicy?.(body.approved === true);
    if (memoryDenied) { policyResponse((status, value) => json(res, status, value), memoryDenied); return true; }
  }
  const denied = ctx.conversationPolicy(body.approved === true);
  if (denied) { policyResponse((status, value) => json(res, status, value), denied); return true; }


  const describeRoute = modelId => ctx.describeDirectModel ? ctx.describeDirectModel(modelId) : { modelId };
  const modelRoutes = models.map(describeRoute);
  if (modelRoutes.some(route => !route)) return json(res, 409, { error: 'Review the selected model connections before running again.' }), true;
  const checkInput = evaluationInputGuard({ agent, settings: state.settings, cases: selected, modelRoutes });
  const skillContexts = new Map();
  const skillLineageId = ctx.skillLineageId?.(agent) || '';
  // The context is fixed for a paired run. A newer lesson, replacement identity
  // or revoked owner session must not leak an older draft to another call.
  const skillSnapshot = () => JSON.stringify([agent.continuityLineage?.generation, agent.continuityLineage?.activatedAt,
    state.agentSkills?.filter(item => item.agentId === agent.id && item.lineageId === skillLineageId)]);
  const initialSkills = skillLineageId && skillSnapshot();
  const checkSkills = () => {
    if ((candidateOwner && ownerAuthor() !== candidateOwner) || (ctx.skillLineageId?.(agent) || '') !== skillLineageId ||
        (skillLineageId && (findAgent(agent.id) !== agent || initialSkills !== skillSnapshot())))
      throw new Error('The active agent, owner or skills changed during the comparison. Review the current skills and run again.');
  };
  if (skillLineageId) {
    const lineageId = skillLineageId;
    const activeSkills = listAgentSkills(state.agentSkills || [], { agentId: agent.id, lineageId, forGuidance: true });
    for (const item of selected) {
      const options = { agentId: agent.id, lineageId, query: item.input };
      const current = buildAgentSkillContext(activeSkills, options);
      let included = false;
      const candidate = candidateSkill ? buildAgentSkillContext(activeSkills, { ...options, candidateSkill,
        onSelected: id => { if (id === candidateSkill.id) included = true; } }) : current;
      skillContexts.set(item.id, { current, candidate, included });
    }
    if (candidateSkill && ![...skillContexts.values()].some(pair => pair.included && pair.current !== pair.candidate)) {
      return json(res, 409, { error: 'The selected skill is not relevant to these evaluation prompts, so the candidate would not change the tested context.' }), true;
    }
  }
  const fingerprintSkillContexts = variant => createHash('sha256')
    .update(JSON.stringify(selected.map(item => [item.id, skillContexts.get(item.id)?.[variant] || ''])))
    .digest('hex');
  const fingerprints = await createEvaluationFingerprints({
    profile: { agent, settings: state.settings }, cases: selected, modelRoutes,
    executionContext: 'server',
    ...(skillLineageId ? { skillContextFingerprint: fingerprintSkillContexts('current') } : {})
  });
  const candidateFingerprint = hasCandidate ? (await createEvaluationFingerprints({
    profile: { agent: { ...agent, ...(candidateInstructions ? { instructions: candidateInstructions } : {}), ...(candidateProfile || {}) }, settings: state.settings },
    cases: selected, modelRoutes,
    executionContext: 'server',
    ...(skillLineageId ? { skillContextFingerprint: fingerprintSkillContexts(candidateSkill ? 'candidate' : 'current') } : {})
  })).profileFingerprint : '';
  const candidateFields = [...new Set([...(candidateProfile ? Object.keys(candidateProfile) : []), ...(candidateInstructions ? ['instructions'] : [])])];
  const candidateBase = Object.fromEntries(candidateFields.map(field => [field, evaluationProfileFieldValue(agent, field, normalizeAgentSpecialties)]));
  const run = { id: id('evaluation-run'), agentId: agent.id, model: models[0], models, caseIds: body.caseIds.slice(),
    ...(candidateFields.length ? { candidateBase } : {}), ...fingerprints,
    ...(selected.some(item => item.includeSavedMemory === true) ? { memoryContextFingerprints: {} } : {}),
    ...(candidateInstructions ? { candidateInstructions } : {}),
    ...(candidateProfile ? { candidateProfile } : {}),
    ...(candidateSkill ? { candidateSkill: publicEvaluationSkill({ ...candidateSkill, skillId: candidateSkill.id }),
      skillRevisionFingerprint: await evaluationSkillFingerprint(candidateRecord, agent.continuityLineage?.generation),
      candidateSkillBaseRevision, candidateFingerprint } : {}),
    ...(!candidateSkill && hasCandidate ? { candidateFingerprint } : {}),
    status: 'running', startedAt: now(), results: [] };
  if (body.candidateSkill?.reviewFingerprint && body.candidateSkill.reviewFingerprint !== run.skillRevisionFingerprint)
    return json(res, 409, { error: 'The reviewed procedure changed. Review the latest version before running.' }), true;
  try { checkSkills(); } catch (error) { return json(res, 409, { error: error.message }), true; }
  state.evaluationRuns.unshift(run);
  state.evaluationRuns = retainEvaluationRuns(state.evaluationRuns);
  const comparisonLabel = candidateProfile ? ' comparing current and candidate profile fields'
    : candidateInstructions ? ' comparing current and candidate standing instructions'
    : candidateSkill ? ` comparing the approved procedure with skill revision ${candidateSkill.revision}` : '';
  addReceipt({ agentId: agent.id, action: `evaluation:run:${run.id}`, capability: 'conversation', risk: 'medium', status: 'started', detail: `Started ${selected.length * callsPerCase} tool-free model calls across ${selected.length} cases and ${models.length} direct API models${comparisonLabel}.`, source: 'evaluation' });
  addActivity('evaluation', `${agent.name} started a ${selected.length}-case response evaluation across ${models.length} model${models.length === 1 ? '' : 's'}${comparisonLabel}.`);
  await saveState();

  let inFlight;
  try {
    const candidateAgent = candidateProfile || candidateInstructions
      ? { ...agent, ...(candidateInstructions ? { instructions: candidateInstructions } : {}), ...(candidateProfile || {}) }
      : agent;
    const variants = [{ id: 'current', agent }, ...(hasCandidate ? [{ id: 'candidate', agent: candidateAgent }] : [])];
    for (const variant of variants) {
      for (const model of models) {
        for (const item of selected) {
          inFlight = { model, variant: variant.id, caseId: item.id, caseName: item.name };
          const dispatchGuard = () => {
            checkInput(state, model, describeRoute(model), item.id);
            checkSkills();
          };
          dispatchGuard();
          const skillContext = skillContexts.get(item.id)?.[variant.id] || '';
          const output = await ctx.generate(variant.agent, item.input, body.approved === true, model, {
            skillContext, dispatchGuard, includeSavedMemory: item.includeSavedMemory === true,
            groupChatContext: item.groupChatContext === true,
            ...(item.includeSavedMemory === true ? { onMemoryContextFingerprint: fingerprint => {
              if (!/^[a-f0-9]{64}$/i.test(String(fingerprint || ''))) throw new Error('Saved-memory evaluation did not return a safe context fingerprint.');
              const previous = run.memoryContextFingerprints[item.id];
              if (previous && previous !== fingerprint) throw new Error('Saved memory changed during this evaluation. The comparison stopped; refresh the case and run again.');
              run.memoryContextFingerprints[item.id] = fingerprint;
            } } : {})
          });
          run.results.push({ ...inFlight, status: 'completed', output: String(output || '').slice(0, MAX_STORED_OUTPUT_CHARS),
            verification: evaluateTaskOutput(item.verificationChecks, output, now(), { includeFailedChecks: true }) });
          checkSkills();
          checkInput(state, model, describeRoute(model), item.id);
          run.updatedAt = now();
          await saveState();
        }
      }
    }
    run.status = run.results.every(result => result.verification?.status === 'passed') ? 'passed' : 'review';
  } catch (error) {
    run.status = run.results.length ? 'partial' : 'failed';
    const failure = String(error?.message || 'The model request failed.').slice(0, 500);
    const last = run.results.at(-1);
    if (last && last.model === inFlight?.model && last.caseId === inFlight.caseId && last.variant === inFlight.variant) {
      // The provider already answered. Keep the evidence and do not invent a
      // failed request against the next model or the following case.
      last.error = failure;
      last.status = 'interrupted';
    } else run.results.push({ ...inFlight, status: 'failed', output: '', verification: null, error: failure });
  }
  run.finishedAt = now();
  addReceipt({ agentId: agent.id, action: `evaluation:result:${run.id}`, capability: 'conversation', risk: 'medium', status: run.status === 'passed' ? 'completed' : 'review', detail: `Evaluation finished with status ${run.status}; ${run.results.filter(result => result.verification?.status === 'passed').length}/${run.results.filter(result => result.verification).length} checked responses passed.`, source: 'evaluation' });
  addActivity('evaluation', `${agent.name} finished a response evaluation (${run.status}).`);
  await saveState();
  return json(res, 200, { run: publicRun(run) }), true;
}
