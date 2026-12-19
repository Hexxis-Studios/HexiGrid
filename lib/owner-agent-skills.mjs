import { activateEvaluationSkillRevision, assertNoActiveSkillNameCollision, createAgentSkill, currentAgentSkill, handoffAgentSkill,
  reviseAgentSkill, rollbackEvaluationSkillRevision } from './agent-skills.mjs';
import { evaluationSkillFingerprint } from '../public/evaluation-fingerprints.mjs';
import { isEvaluationSkillCandidateReady, MAX_ACTIVE_PROFILE_REVISIONS, retainEvaluationRuns } from '../public/evaluation-profile.mjs';

const conflict = message => Object.assign(new Error(message), { status: 409 });

// An evaluation can be open for a long time. Bind both transitions to the
// actual procedure and history, including the generation of the restored agent.
export async function commitEvaluatedSkill(ctx, { agent, run, action, ownerAuthor, changePolicy }) {
  const { state, now, addActivity, addReceipt, saveState } = ctx;
  const activate = action === 'activate';
  const candidate = run.candidateSkill, change = run.profileChange;
  const by = ownerAuthor(), lineageId = ctx.skillLineageId?.(agent);
  if (!lineageId || !/^owner:.+/.test(by))
    throw Object.assign(new Error('An authenticated owner must approve this skill.'), { status: 403 });
  if (activate && !isEvaluationSkillCandidateReady(run))
    throw conflict('Every candidate reply must finish and pass this run’s saved checks before skill activation.');
  if (!activate && (change?.kind !== 'skill' || change.status !== 'active' || change.skillId !== candidate?.skillId))
    throw conflict('This comparison has no active skill revision to restore.');
  const record = (state.agentSkills || []).find(item => item.id === candidate.skillId &&
    item.agentId === agent.id && item.lineageId === lineageId);
  if (!record) throw conflict('This skill is no longer available for this agent.');
  const generation = agent.continuityLineage?.generation;
  const before = JSON.stringify(record);
  const expected = activate ? run.skillRevisionFingerprint : change.activatedSkillFingerprint;
  const check = () => {
    if (ctx.findAgent(agent.id) !== agent || ctx.skillLineageId(agent) !== lineageId ||
        agent.continuityLineage?.generation !== generation || !state.evaluationRuns.includes(run) ||
        run.profileChange !== change || !state.agentSkills.includes(record) || JSON.stringify(record) !== before ||
        ownerAuthor() !== by || changePolicy(true))
      throw conflict('This skill or its owner changed. Review the current version again.');
    if (activate && state.evaluationRuns.filter(entry => entry.agentId === agent.id && entry.profileChange?.status === 'active').length >= MAX_ACTIVE_PROFILE_REVISIONS)
      throw conflict('Roll back a previously activated revision before activating another.');
  };
  if ((activate || expected || candidate.previewDraft || run.skillRevisionFingerprint) &&
      await evaluationSkillFingerprint(record, generation) !== expected)
    throw conflict('This skill changed since the comparison. The current version has been kept.');
  check();
  const meta = { agentId: agent.id, lineageId, skillId: record.id, by, at: now() };
  const result = activate ? activateEvaluationSkillRevision(state.agentSkills, {
    ...meta, candidateRevision: candidate.revision, expectedCurrentRevision: run.candidateSkillBaseRevision,
    approveDraft: candidate.previewDraft === true, why: `Owner approved evaluated skill candidate in ${run.id}.`
  }) : rollbackEvaluationSkillRevision(state.agentSkills, {
    ...meta, activatedRevision: change.activatedRevision, previousRevision: change.previousRevision,
    why: `Owner rolled back evaluated skill change in ${run.id}.`
  });
  const prior = activate ? result.previousRevision : change.previousRevision;
  if (prior !== (candidate.previewDraft ? candidate.baselineRevision : run.candidateSkillBaseRevision))
    throw conflict('The approved baseline changed. Review the current procedure.');
  const revised = result.skills.find(item => item.id === record.id);
  const next = activate ? { kind: 'skill', status: 'active', revision: result.activeRevision, skillId: record.id,
    previousRevision: prior, activatedRevision: result.activeRevision, activatedAt: meta.at, rolledBackAt: '',
    activatedSkillFingerprint: await evaluationSkillFingerprint(revised, generation) }
    : { ...change, status: 'rolled_back', rollbackRevision: result.rollbackRevision, rolledBackAt: meta.at };
  const revision = activate ? result.activeRevision : result.rollbackRevision;
  const pending = { activity: [], receipts: [] };
  const detail = `The owner ${activate ? 'activated the tested procedure' : 'restored the previous procedure'} for ${agent.name} as skill revision ${revision}.`;
  addReceipt({ agentId: agent.id, action: `evaluation:skill-${action}:${run.id}`, capability: 'self_modify',
    risk: 'high', status: 'completed', detail, source: 'evaluation' }, pending);
  addActivity('evaluation', detail, pending);
  const publish = target => {
    target.agentSkills = target.agentSkills.map(item => item.id === record.id ? revised : item);
    target.evaluationRuns.find(item => item.id === run.id).profileChange = next;
    target.evaluationRuns = retainEvaluationRuns(target.evaluationRuns);
    target.receipts = [...pending.receipts, ...target.receipts].slice(0, 10000);
    target.activity = [...pending.activity, ...target.activity].slice(0, 80);
    return target;
  };
  // A rename or another newly taught skill can conflict while the hash is computed.
  const collisionGuard = () => {
    check();
    assertNoActiveSkillNameCollision(state.agentSkills, revised, record.id);
  };
  await saveState({ assertAuthorized: collisionGuard, prepareSnapshot: publish, commit: () => publish(state) });
}

// Use the same encrypted commit for edits and handoffs. Do not publish a
// draft, a new revision or its receipt before the protected write succeeds.
export async function saveOwnerSkill({ state, agent, lineageId, record, action, body, by, authorize,
  currentLineage, findAgent, now, addReceipt, saveState }) {
  if (body?.approved !== true) throw conflict('Confirm this exact agent skill change.');
  if (!/^owner:.+/.test(by)) throw Object.assign(new Error('An owner session is required.'), { status: 403 });
  const handoff = action === 'handoff';
  if (handoff && Object.keys(body).some(key => !['recipientAgentId', 'recipientLineageId', 'expectedRevision', 'draft', 'approved'].includes(key)))
    throw Object.assign(new Error('Share only the selected agent and the reviewed procedure.'), { status: 400 });
  const recipient = handoff && typeof body.recipientAgentId === 'string' ? findAgent(body.recipientAgentId) : null;
  const records = state.agentSkills || [];
  const original = record && JSON.stringify(record);
  const generation = agent.continuityLineage?.generation, recipientGeneration = recipient?.continuityLineage?.generation;
  let updated;
  const guard = () => {
    authorize();
    if (!lineageId || currentLineage(agent) !== lineageId ||
        generation !== agent.continuityLineage?.generation ||
        (handoff && (!recipient || !body.recipientLineageId || currentLineage(recipient) !== body.recipientLineageId ||
          recipientGeneration !== recipient.continuityLineage?.generation)))
      throw conflict('An agent or its active identity changed. Review the selected agents again.');
    const current = state.agentSkills || [];
    if (action !== 'create' && (!record || !current.includes(record) || record.agentId !== agent.id ||
        record.lineageId !== lineageId || JSON.stringify(record) !== original))
      throw conflict('A skill changed. Refresh the skills before saving.');
    if (updated) assertNoActiveSkillNameCollision(current, updated, action === 'revise' ? record.id : undefined);
  };
  guard();
  const meta = { agentId: agent.id, lineageId, by, at: now() };
  if (handoff) {
    updated = handoffAgentSkill(records, {
      ...meta, skillId: record.id, expectedRevision: body.expectedRevision, approved: body.approved,
      recipientAgentId: recipient.id, recipientLineageId: body.recipientLineageId, draft: body.draft
    }).skills.at(-1);
  } else {
    updated = action === 'revise'
      ? reviseAgentSkill(record, body.changes, { ...meta, expectedRevision: body.expectedRevision, why: body.why })
      : createAgentSkill({ name: body.name, whenToUse: body.whenToUse, procedure: body.procedure,
        successCheck: body.successCheck }, { ...meta, why: body.why });
  }
  const skill = currentAgentSkill(updated);
  const receipt = addReceipt({ agentId: skill.agentId, action: `agent-skill:${action}`, capability: 'self_modify',
    risk: 'high', status: 'completed', source: 'agent-skills', detail: handoff
      ? `The owner shared a procedure from ${agent.name} with ${recipient.name} for review. No history or permissions were transferred.`
      : `The owner ${record ? 'revised' : 'created'} a skill for ${agent.name}. Skill text was excluded.` }, { receipts: [] });
  const publish = target => {
    // Merge only this edit into the queued snapshot, preserving other agents' work.
    target.agentSkills = action === 'revise'
      ? target.agentSkills.map(item => item.id === record.id ? updated : item)
      : [...(target.agentSkills || []), updated];
    target.receipts = [receipt, ...(target.receipts || [])].slice(0, 10000);
    return target;
  };
  await saveState({ assertAuthorized: guard, prepareSnapshot: publish, commit: () => publish(state) });
  return skill;
}
