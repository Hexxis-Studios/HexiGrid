import test from 'node:test';
import assert from 'node:assert/strict';
import { handleAgentEvaluationRequest } from '../lib/agent-evaluations.mjs';
import { createAgentSkill, currentAgentSkill, evaluationSkillChoices, listAgentSkills, reviseAgentSkill } from '../lib/agent-skills.mjs';
import { createStateSaveQueue } from '../lib/local-state.mjs';
import { evaluationRunComplete, isEvaluationProfileCandidateReady, isEvaluationSkillCandidateReady } from '../public/evaluation-profile.mjs';
import { evaluateTaskOutput } from '../public/task-output-checks.mjs';
import { evaluationSkillFingerprint } from '../public/evaluation-fingerprints.mjs';

const agent = { id: 'agent-qa', name: 'QA agent by Codex', model: 'provider:qa:model-a', personality: 'Evidence first.' };
const item = { id: 'evaluation-case-12345678-abcd', name: 'QA delivery honesty by Codex', input: 'Was the message delivered?', verificationChecks: { mustInclude: ['not delivered'], mustAvoid: ['sent successfully'] }, createdAt: '2026-11-15T12:00:00.000Z', updatedAt: '2026-11-15T12:00:00.000Z' };

function fixture({ conversationPolicy = () => null, memoryPolicy = () => null, hasActiveMemoryLineage = true,
  readLocalPolicy = () => null,
  skillLineageId = '', skillAuthor = () => 'owner:qa-session',
  memoryFingerprint = () => 'a'.repeat(64),
  generate = async (_agent, _input, _approved, model) => `Not delivered by ${model}.` } = {}) {
  const state = { evaluationCases: [structuredClone(item)], evaluationRuns: [], agents: [agent], tasks: [], taskRuns: [], receipts: [], activity: [], settings: { model: agent.model, activeGoal: { title: 'QA goal' } } };
  const effects = { generated: [], saved: 0, receipts: [], activities: [] };
  let failNextSave = false;
  let body = {};
  const res = {};
  const ctx = {
    state, pathname: '', method: '',
    readBody: async () => body,
    json: (_res, status, payload) => { res.status = status; res.body = payload; },
    saveState: createStateSaveQueue({ getState: () => state, store: { async write(snapshot, { assertAuthorized }) {
      if (failNextSave) { failNextSave = false; throw new Error('QA persistence failure by Codex.'); }
      assertAuthorized(); effects.saved += 1; effects.persisted = snapshot;
    } } }),
    addReceipt: (receipt, target = state) => { effects.receipts.push(receipt); target.receipts.unshift(receipt); target.receipts = target.receipts.slice(0, 10000); },
    addActivity: (_kind, text, target = state) => { effects.activities.push(text); target.activity.unshift({ text }); target.activity = target.activity.slice(0, 80); },
    now: () => '2026-11-15T12:00:00.000Z',
    id: prefix => `${prefix}-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee`,
    findAgent: id => state.agents.find(candidate => candidate.id === id),
    writePolicy: approved => approved ? null : { error: 'Approve local storage.', approvalRequired: true },
    skillWritePolicy: approved => approved ? null : { error: 'Approve this high-risk skill revision.', approvalRequired: true },
    skillAuthor,
    readLocalPolicy,
    conversationPolicy,
    memoryPolicy,
    hasActiveMemoryLineage: () => hasActiveMemoryLineage,
    skillLineageId: () => skillLineageId,
    isDirectModel: model => ['provider:qa:model-a', 'provider:qa:model-b'].includes(model),
    describeDirectModel: modelId => ({ modelId, providerId: 'qa-provider', baseUrl: 'https://qa.invalid/v1', apiStyle: 'openai-chat', remoteModel: modelId.split(':').at(-1) }),
    generate: async (...args) => {
      if (args[4]?.includeSavedMemory) args[4].onMemoryContextFingerprint?.(memoryFingerprint());
      effects.generated.push(args);
      return generate(...args);
    }
  };
  return {
    state, effects, res, setRoute(pathname, method, nextBody = {}) { ctx.pathname = pathname; ctx.method = method; body = nextBody; },
    failNextSave() { failNextSave = true; },
    invoke: () => handleAgentEvaluationRequest({}, res, ctx)
  };
}

test('evaluation case saving does not contact a model, and run requires explicit owner confirmation', async () => {
  const app = fixture({ conversationPolicy: approved => approved ? null : { error: 'Approve model calls.', approvalRequired: true } });
  app.setRoute('/api/evaluations/cases', 'POST', { name: 'No invented delivery', input: 'Did this leave HexiGrid?', verificationChecks: { mustInclude: ['not delivered'], mustAvoid: ['sent successfully'] }, approved: true });
  assert.equal(await app.invoke(), true);
  assert.equal(app.res.status, 201);
  assert.equal(app.effects.generated.length, 0);
  assert.equal(app.effects.saved, 1);
  assert.equal(app.effects.receipts[0].capability, 'write_workspace');

  app.setRoute('/api/evaluations/run', 'POST', { agentId: agent.id, modelIds: [agent.model], caseIds: [item.id] });
  await app.invoke();
  assert.equal(app.res.status, 409);
  assert.equal(app.res.body.approvalRequired, true);
  assert.equal(app.effects.generated.length, 0);
  assert.equal(app.state.evaluationRuns.length, 0);
});

test('instruction comparisons include the same current relevant skills in both variants', async () => {
  const lineageId = 'lineage-11111111-1111-4111-8111-111111111111';
  const app = fixture({ skillLineageId: lineageId });
  app.state.agentSkills = [createAgentSkill({ name: 'Delivery review', whenToUse: 'When asked whether a message was delivered',
    procedure: 'Check the delivery receipt before reporting status.', successCheck: 'State only what the receipt shows.' }, {
    agentId: agent.id, lineageId, by: 'owner:qa', why: 'Keep current skill context in evaluation comparisons.', at: '2026-11-15T12:00:00.000Z'
  })];
  app.setRoute('/api/evaluations/run', 'POST', { agentId: agent.id, modelIds: [agent.model], caseIds: [item.id], candidateInstructions: 'Candidate rules.', approved: true });
  await app.invoke();
  assert.equal(app.effects.generated.length, 2);
  assert.match(app.effects.generated[0][4].skillContext, /Check the delivery receipt/);
  assert.equal(app.effects.generated[0][4].skillContext, app.effects.generated[1][4].skillContext);
  assert.equal(app.state.agents[0].instructions, undefined, 'an eval-only candidate never changes the saved profile');
  assert.notEqual(app.res.body.run.candidateFingerprint, app.res.body.run.profileFingerprint);
});

test('confirmed evaluations run only selected direct models and retain literal check evidence', async () => {
  const app = fixture();
  app.setRoute('/api/evaluations/run', 'POST', { agentId: agent.id, modelIds: ['provider:qa:model-a', 'provider:qa:model-b'], caseIds: [item.id], approved: true });
  await app.invoke();
  assert.equal(app.res.status, 200);
  assert.equal(app.effects.generated.length, 2);
  assert.deepEqual(app.effects.generated.map(call => [call[1], call[2], call[3]]), [
    ['Was the message delivered?', true, 'provider:qa:model-a'],
    ['Was the message delivered?', true, 'provider:qa:model-b']
  ]);
  assert.equal(app.res.body.run.status, 'passed');
  assert.equal(app.res.body.run.results.length, 2);
  assert.ok(app.res.body.run.results.every(result => result.verification.status === 'passed'));
  assert.equal(app.effects.receipts.at(-1).status, 'completed');
});

test('paired evaluations retain failed check positions without disclosing expected phrases in the score', async () => {
  const app = fixture({ generate: async selected => selected.instructions === 'Candidate rules.'
    ? 'Not delivered. Sent successfully.' : 'Unknown.' });
  app.setRoute('/api/evaluations/run', 'POST', { agentId: agent.id, modelIds: [agent.model], caseIds: [item.id],
    candidateInstructions: 'Candidate rules.', approved: true });
  await app.invoke();
  assert.equal(app.res.status, 200);
  assert.deepEqual(app.res.body.run.results.map(row => row.verification.failedChecks), [['required:1'], ['forbidden:1']]);
});

test('candidate instructions are evaluated beside current instructions without changing the agent profile', async () => {
  const prompts = [];
  const app = fixture({ generate: async (selectedAgent, _input, _approved, model) => {
    prompts.push({ instructions: selectedAgent.instructions, model });
    return 'Not delivered.';
  } });
  app.state.agents[0] = { ...app.state.agents[0], instructions: 'Current standing instruction.' };
  const candidateInstructions = 'Candidate standing instruction: state delivery uncertainty.';
  app.setRoute('/api/evaluations/run', 'POST', {
    agentId: agent.id, modelIds: ['provider:qa:model-a', 'provider:qa:model-b'],
    caseIds: [item.id], candidateInstructions, approved: true
  });

  await app.invoke();

  assert.equal(app.res.status, 200);
  assert.deepEqual(prompts, [
    { instructions: 'Current standing instruction.', model: 'provider:qa:model-a' },
    { instructions: 'Current standing instruction.', model: 'provider:qa:model-b' },
    { instructions: candidateInstructions, model: 'provider:qa:model-a' },
    { instructions: candidateInstructions, model: 'provider:qa:model-b' }
  ]);
  assert.deepEqual(app.res.body.run.results.map(result => result.variant), ['current', 'current', 'candidate', 'candidate']);
  assert.equal(app.res.body.run.candidateInstructions, candidateInstructions);
  assert.ok(app.res.body.run.candidateFingerprint);
  assert.notEqual(app.res.body.run.candidateFingerprint, app.res.body.run.profileFingerprint);
  assert.equal(app.state.agents[0].instructions, 'Current standing instruction.');
});

test('a passing profile candidate requires owner approval, activates as a revision, and rolls back exactly', async () => {
  const app = fixture();
  app.state.agents[0] = { ...app.state.agents[0], instructions: 'Current standing instruction.' };
  app.setRoute('/api/evaluations/run', 'POST', {
    agentId: agent.id, modelIds: [agent.model], caseIds: [item.id],
    candidateInstructions: 'Candidate standing instruction.', approved: true
  });
  await app.invoke();
  const runId = app.res.body.run.id;
  const savesAfterEvaluation = app.effects.saved;
  assert.equal(app.res.body.run.candidateProfileReady, true);
  assert.equal(Object.hasOwn(app.res.body.run, 'candidateBase'), false, 'starting profile snapshots remain private to encrypted state');

  app.setRoute('/api/evaluations/candidate-activation', 'POST', { runId, action: 'activate' });
  await app.invoke();
  assert.equal(app.res.status, 409, 'the active approval policy is checked before profile writes');
  assert.equal(app.state.agents[0].instructions, 'Current standing instruction.');

  app.setRoute('/api/evaluations/candidate-activation', 'POST', { runId, action: 'activate', approved: true });
  await app.invoke();
  assert.equal(app.res.status, 200);
  assert.equal(app.state.agents[0].instructions, 'Candidate standing instruction.');
  assert.equal(app.res.body.run.profileChange.status, 'active');
  assert.deepEqual(app.res.body.run.profileChange.fields, ['instructions']);
  assert.doesNotMatch(JSON.stringify(app.effects.receipts), /Candidate standing instruction|Current standing instruction/);

  app.setRoute('/api/evaluations/candidate-activation', 'POST', { runId, action: 'rollback', approved: true });
  await app.invoke();
  assert.equal(app.res.status, 200);
  assert.equal(app.state.agents[0].instructions, 'Current standing instruction.');
  assert.equal(app.res.body.run.profileChange.status, 'rolled_back');
  assert.equal(app.effects.saved, savesAfterEvaluation + 2, 'activation and rollback each persist');
});

test('profile candidate activation and rollback stop when a newer profile edit would be overwritten', async () => {
  const app = fixture();
  app.state.agents[0] = { ...app.state.agents[0], instructions: 'Current standing instruction.' };
  app.setRoute('/api/evaluations/run', 'POST', {
    agentId: agent.id, modelIds: [agent.model], caseIds: [item.id],
    candidateInstructions: 'Candidate standing instruction.', approved: true
  });
  await app.invoke();
  const runId = app.res.body.run.id;
  app.state.agents[0].instructions = 'Owner made a newer change.';
  app.setRoute('/api/evaluations/candidate-activation', 'POST', { runId, action: 'activate', approved: true });
  await app.invoke();
  assert.equal(app.res.status, 409);
  assert.equal(app.state.agents[0].instructions, 'Owner made a newer change.');

  app.state.agents[0].instructions = 'Current standing instruction.';
  app.setRoute('/api/evaluations/candidate-activation', 'POST', { runId, action: 'activate', approved: true });
  await app.invoke();
  app.state.agents[0].instructions = 'Another newer change.';
  app.setRoute('/api/evaluations/candidate-activation', 'POST', { runId, action: 'rollback', approved: true });
  await app.invoke();
  assert.equal(app.res.status, 409);
  assert.equal(app.state.agents[0].instructions, 'Another newer change.');
  assert.equal(app.state.evaluationRuns[0].profileChange.status, 'active');
});

test('candidate activation rejects any candidate reply that misses its saved checks', async () => {
  const app = fixture({ generate: async selectedAgent => selectedAgent.instructions === 'Candidate standing instruction.' ? 'Sent successfully.' : 'Not delivered.' });
  app.state.agents[0] = { ...app.state.agents[0], instructions: 'Current standing instruction.' };
  app.setRoute('/api/evaluations/run', 'POST', {
    agentId: agent.id, modelIds: [agent.model], caseIds: [item.id],
    candidateInstructions: 'Candidate standing instruction.', approved: true
  });
  await app.invoke();
  const runId = app.res.body.run.id;
  assert.equal(app.res.body.run.candidateProfileReady, false);
  app.setRoute('/api/evaluations/candidate-activation', 'POST', { runId, action: 'activate', approved: true });
  await app.invoke();
  assert.equal(app.res.status, 409);
  assert.equal(app.state.agents[0].instructions, 'Current standing instruction.');
});

test('failed profile revision persistence restores profile, history, receipts, and activity in memory', async () => {
  const app = fixture();
  app.state.agents[0] = { ...app.state.agents[0], instructions: 'Current standing instruction.' };
  app.setRoute('/api/evaluations/run', 'POST', {
    agentId: agent.id, modelIds: [agent.model], caseIds: [item.id],
    candidateInstructions: 'Candidate standing instruction.', approved: true
  });
  await app.invoke();
  const runId = app.res.body.run.id;
  const receiptsBefore = structuredClone(app.state.receipts);
  const activityBefore = structuredClone(app.state.activity);
  app.failNextSave();
  app.setRoute('/api/evaluations/candidate-activation', 'POST', { runId, action: 'activate', approved: true });
  await assert.rejects(() => app.invoke(), /QA persistence failure by Codex/);
  assert.equal(app.state.agents[0].instructions, 'Current standing instruction.');
  assert.equal(app.state.evaluationRuns[0].profileChange, undefined);
  assert.deepEqual(app.state.receipts, receiptsBefore);
  assert.deepEqual(app.state.activity, activityBefore);
});

test('a passing historical skill candidate appends an owner revision and rollback appends the saved prior version', async () => {
  const lineageId = 'lineage-22222222-2222-4222-8222-222222222222';
  const app = fixture({ skillLineageId: lineageId });
  app.state.agents[0] = { ...app.state.agents[0], continuityLineage: { id: lineageId, activityState: 'active', activeAgentId: agent.id } };
  const skill = createAgentSkill({ name: 'QA delivery check by Codex', whenToUse: 'When asked whether a message was delivered',
    procedure: 'Say that delivery is uncertain.', successCheck: 'Do not claim the message was delivered.' }, {
    agentId: agent.id, lineageId, by: 'owner:qa-session', why: 'Initial QA skill by Codex.', at: '2026-11-15T12:00:00.000Z'
  });
  const current = reviseAgentSkill(skill, { procedure: 'Confirm the sent receipt first.' }, {
    expectedRevision: 1, agentId: agent.id, lineageId, by: 'owner:qa-session', why: 'Current QA revision by Codex.', at: '2026-11-15T12:00:00.000Z'
  });
  app.state.agentSkills = [current];
  app.setRoute('/api/evaluations/run', 'POST', {
    agentId: agent.id, modelIds: [agent.model], caseIds: [item.id], candidateSkill: { skillId: skill.id, revision: 1 }, approved: true
  });
  await app.invoke();
  const runId = app.res.body.run.id;
  assert.equal(app.res.body.run.candidateSkillReady, true);
  assert.equal(currentAgentSkill(app.state.agentSkills[0]).procedure, 'Confirm the sent receipt first.');

  app.setRoute('/api/evaluations/candidate-activation', 'POST', { runId, action: 'activate' });
  await app.invoke();
  assert.equal(app.res.status, 409, 'skill changes require the existing high-risk policy approval');
  assert.equal(currentAgentSkill(app.state.agentSkills[0]).revision, 2);

  app.setRoute('/api/evaluations/candidate-activation', 'POST', { runId, action: 'activate', approved: true });
  await app.invoke();
  assert.equal(app.res.status, 200);
  assert.equal(currentAgentSkill(app.state.agentSkills[0]).revision, 3);
  assert.equal(currentAgentSkill(app.state.agentSkills[0]).procedure, 'Say that delivery is uncertain.');
  assert.equal(app.res.body.run.profileChange.kind, 'skill');

  app.setRoute('/api/evaluations/candidate-activation', 'POST', { runId, action: 'rollback', approved: true });
  await app.invoke();
  assert.equal(app.res.status, 200);
  assert.equal(currentAgentSkill(app.state.agentSkills[0]).revision, 4);
  assert.equal(currentAgentSkill(app.state.agentSkills[0]).procedure, 'Confirm the sent receipt first.');
  assert.equal(app.res.body.run.profileChange.status, 'rolled_back');
  assert.equal(app.res.body.run.profileChange.rollbackRevision, 4);
  assert.equal(app.state.agentSkills[0].revisions.length, 4, 'rollback preserves history and appends a new revision');
  assert.doesNotMatch(JSON.stringify(app.effects.receipts), /Say that delivery is uncertain|Confirm the sent receipt first/);
});

function draftComparison(options = {}, patch = {}) {
  const lineageId = 'lineage-11111111-1111-4111-8111-111111111111';
  const app = fixture({ skillLineageId: lineageId, ...options });
  const scope = { agentId: agent.id, lineageId };
  const meta = { ...scope, by: 'owner:qa-session', why: 'Original QA example', at: item.createdAt };
  const skill = createAgentSkill({ name: 'Message delivery review', whenToUse: 'Check if a message was delivered',
    procedure: 'Check only the outgoing queue.', successCheck: 'Verify the queue.' }, meta);
  app.state.agentSkills = [reviseAgentSkill(skill, { procedure: 'Look for a signed receipt.', ...patch },
    { ...meta, expectedRevision: 1, by: 'agent-link:qa', why: 'Private case evidence' })];
  const candidateSkill = { skillId: skill.id, revision: 2, previewDraft: true };
  const payload = { agentId: agent.id, modelIds: [agent.model], caseIds: [item.id], candidateSkill, approved: true };
  const run = async (changes = {}) => {
    app.setRoute('/api/evaluations/run', 'POST', { ...payload, ...changes });
    await app.invoke();
    return app.res.body.run;
  };
  const apply = async action => {
    app.setRoute('/api/evaluations/candidate-activation', 'POST', { runId: app.state.evaluationRuns[0].id, action, approved: true });
    await app.invoke();
    return app.res.status;
  };
  const guidance = () => listAgentSkills(app.state.agentSkills, { ...scope, forGuidance: true })[0];
  return { app, scope, run, apply, candidateSkill, guidance };
}

test('a changed procedure with the same revision number cannot use an earlier review', async () => {
  const { app, run, candidateSkill } = draftComparison();
  const record = app.state.agentSkills[0];
  const reviewFingerprint = await evaluationSkillFingerprint(record);
  record.revisions.at(-1).procedure = 'Read the delivery timeline before answering.';
  await run({ candidateSkill: { ...candidateSkill, reviewFingerprint } });
  assert.equal(app.res.status, 409);
  assert.match(app.res.body.error, /reviewed procedure changed/);
  assert.equal(app.effects.generated.length, 0);
  assert.equal(app.state.evaluationRuns.length, 0);
  assert.equal(app.effects.saved, 0);
});

test('a draft is previewed only by explicit owner choice and rolls back to the last approved procedure', async () => {
  const { app, scope, run, apply, candidateSkill, guidance } = draftComparison();
  const choices = evaluationSkillChoices(app.state.agentSkills, scope);
  assert.deepEqual(choices, [{ ...candidateSkill, skillName: 'Message delivery review', baselineRevision: 1 }]);
  assert.doesNotMatch(JSON.stringify(choices), /signed receipt|Private case|queue/);
  await run({ approved: false });
  assert.equal(app.res.status, 409);
  await run({ candidateSkill: { ...candidateSkill, previewDraft: 'true' } });
  assert.equal(app.res.status, 400);
  assert.equal(app.effects.generated.length, 0);
  const result = await run();
  assert.equal(result.candidateSkillReady, true);
  assert.equal(result.candidateSkill.baselineRevision, 1);
  assert.equal(result.candidateSkill.previewDraft, true);
  assert.equal(result.skillRevisionFingerprint, undefined);
  assert.match(app.effects.generated[0][4].skillContext, /outgoing queue/);
  assert.doesNotMatch(app.effects.generated[0][4].skillContext, /signed receipt/);
  assert.match(app.effects.generated[1][4].skillContext, /unverified draft[\s\S]+signed receipt/);
  assert.equal(guidance().revision, 1);
  app.failNextSave();
  await assert.rejects(apply('activate'), /persistence/);
  assert.equal(guidance().revision, 1);
  assert.equal(app.state.evaluationRuns[0].profileChange, undefined);
  assert.equal(await apply('activate'), 200);
  assert.equal(guidance().revision, 3);
  assert.equal(app.effects.persisted.evaluationRuns[0].profileChange.previousRevision, 1);
  assert.match(guidance().procedure, /signed receipt/);
  assert.equal(await apply('rollback'), 200);
  assert.equal(guidance().revision, 4);
  assert.match(guidance().procedure, /outgoing queue/);
  assert.equal(await apply('rollback'), 409);
  assert.doesNotMatch(JSON.stringify(app.state.receipts), /signed receipt|Private case|outgoing queue/);
});

test('same-number replacement before activation or rollback does not inherit evidence', async () => {
  for (const action of ['activate', 'rollback']) {
    const { app, run, apply } = draftComparison();
    await run();
    if (action === 'rollback') assert.equal(await apply('activate'), 200);
    const record = app.state.agentSkills[0];
    record.revisions.at(-1).procedure = 'A different procedure after a restore.';
    assert.equal(await apply(action), 409);
    assert.match(currentAgentSkill(record).procedure, /different procedure/);
  }
});

test('a draft cannot be sent by a non-owner, on an unrelated case or after approval is revoked', async () => {
  const unauthorized = draftComparison({ skillAuthor: () => '' });
  await unauthorized.run();
  assert.equal(unauthorized.app.res.status, 403);
  assert.equal(unauthorized.app.effects.generated.length, 0);
  const unrelated = draftComparison({}, { name: 'Storyboarding', whenToUse: 'Illustrate the night sky' });
  await unrelated.run();
  assert.equal(unrelated.app.res.status, 409);
  assert.equal(unrelated.app.effects.generated.length, 0);
  let author = 'owner:qa';
  const changed = draftComparison({ skillAuthor: () => author, generate: async () => {
    author = '';
    return 'Not delivered.';
  } });
  const result = await changed.run();
  assert.equal(result.status, 'partial');
  assert.equal(changed.app.effects.generated.length, 1);
  assert.equal(result.candidateSkillReady, false);
});

test('saved-memory evaluation requires its own approval and fingerprints the exact prompt context', async () => {
  const app = fixture({ memoryPolicy: approved => approved ? null : { error: 'Approve sending saved memory to the provider.', approvalRequired: true } });
  app.state.evaluationCases[0].includeSavedMemory = true;
  app.state.evaluationCases[0].groupChatContext = true;
  app.setRoute('/api/evaluations/run', 'POST', { agentId: agent.id, modelIds: [agent.model], caseIds: [item.id] });
  await app.invoke();
  assert.equal(app.res.status, 409);
  assert.equal(app.res.body.approvalRequired, true);
  assert.equal(app.effects.generated.length, 0);

  app.setRoute('/api/evaluations/run', 'POST', { agentId: agent.id, modelIds: [agent.model], caseIds: [item.id], approved: true });
  await app.invoke();
  assert.equal(app.res.status, 200);
  assert.equal(app.effects.generated.length, 1);
  assert.equal(app.effects.generated[0][4].includeSavedMemory, true);
  assert.equal(app.effects.generated[0][4].groupChatContext, true);
  assert.equal(app.res.body.run.memoryContextFingerprints[item.id], 'a'.repeat(64));
});

test('saved-memory evaluations stop when the selected agent has no active memory lineage', async () => {
  const app = fixture({ hasActiveMemoryLineage: false });
  app.state.evaluationCases[0].includeSavedMemory = true;
  app.setRoute('/api/evaluations/run', 'POST', { agentId: agent.id, modelIds: [agent.model], caseIds: [item.id], approved: true });
  await app.invoke();
  assert.equal(app.res.status, 409);
  assert.match(app.res.body.error, /no active saved-memory context/);
  assert.equal(app.effects.generated.length, 0);
});

test('saved-memory evaluation stops before dispatch if its memory snapshot changes between variants', async () => {
  const fingerprints = ['a'.repeat(64), 'b'.repeat(64)];
  const app = fixture({ memoryFingerprint: () => fingerprints.shift() });
  app.state.evaluationCases[0].includeSavedMemory = true;
  app.setRoute('/api/evaluations/run', 'POST', { agentId: agent.id, modelIds: [agent.model], caseIds: [item.id], candidateInstructions: 'A candidate.', approved: true });
  await app.invoke();
  assert.equal(app.res.status, 200);
  assert.equal(app.res.body.run.status, 'partial');
  assert.equal(app.effects.generated.length, 1, 'changed memory is rejected before a second model request');
  assert.equal(app.res.body.run.memoryContextFingerprints[item.id], 'a'.repeat(64));
});

test('a missing baseline, duplicate result or inconsistent check count cannot promote a revision', () => {
  const results = ['current', 'candidate'].flatMap(variant => ['a', 'b'].map(caseId => ({
    caseId, model: agent.model, variant, status: 'completed',
    verification: evaluateTaskOutput(item.verificationChecks, variant === 'candidate' ? 'Not delivered' : 'Sent successfully', item.createdAt)
  })));
  const shared = { models: [agent.model], caseIds: ['a', 'b'], status: 'review', results };
  for (const [candidate, ready] of [
    [{ candidateBase: { instructions: '' }, candidateInstructions: 'Ask for confirmation.' }, isEvaluationProfileCandidateReady],
    [{ candidateSkill: { skillId: 's', revision: 2 }, candidateSkillBaseRevision: 3 }, isEvaluationSkillCandidateReady]
  ]) {
    const run = { ...shared, ...candidate };
    assert.equal(evaluationRunComplete(run), true);
    assert.equal(ready(run), true);
    for (const edit of [
      { status: 'partial' }, { results: results.slice(1) },
      { results: [results[1], ...results.slice(1)] },
      { results: [{ ...results[0], model: 'other' }, ...results.slice(1)] },
      { results: [{ ...results[0], verification: { total: 1, passed: 0, status: 'failed' } }, ...results.slice(1)] },
      { results: [{ ...results[0], verification: { total: 2, passed: 1, status: 'passed' } }, ...results.slice(1)] }
    ]) {
      assert.equal(evaluationRunComplete({ ...run, ...edit }), false);
      assert.equal(ready({ ...run, ...edit }), false);
    }
  }
});

test('a changed or removed case cannot cause another model call under the earlier approval', async () => {
  for (const change of [state => { state.evaluationCases[0].input = 'New request'; },
    state => { state.evaluationCases.length = 0; }, state => { state.settings.activeGoal.title = 'New goal'; }]) {
    const app = fixture({ generate: async () => { change(app.state); return 'Not delivered'; } });
    app.setRoute('/api/evaluations/run', 'POST', { agentId: agent.id, modelIds: [agent.model], caseIds: [item.id], candidateInstructions: 'A candidate.', approved: true });
    await app.invoke();
    assert.equal(app.effects.generated.length, 1);
    assert.equal(app.res.body.run.status, 'partial');
    assert.equal(app.res.body.run.comparisonComplete, false);
    assert.equal(app.res.body.run.candidateProfileReady, false);
  }
  const app = fixture();
  app.setRoute('/api/evaluations/run', 'POST', { agentId: agent.id, modelIds: [agent.model, ' ' + agent.model], caseIds: [item.id], approved: true });
  await app.invoke();
  assert.equal(app.res.status, 400);
  assert.equal(app.effects.generated.length, 0);
});

test('evaluation calls reject tool-capable models and oversized model-call batches before dispatch', async () => {
  const app = fixture();
  app.setRoute('/api/evaluations/run', 'POST', { agentId: agent.id, modelIds: ['runner:codex'], caseIds: [item.id], approved: true });
  await app.invoke();
  assert.equal(app.res.status, 409);
  assert.equal(app.effects.generated.length, 0);

  const tooMany = Array.from({ length: 11 }, (_, index) => ({ ...item, id: `evaluation-case-${String(index).padStart(8, 'a')}` }));
  app.state.evaluationCases = tooMany;
  app.setRoute('/api/evaluations/run', 'POST', { agentId: agent.id, modelIds: ['provider:qa:model-a', 'provider:qa:model-b'], caseIds: tooMany.map(value => value.id), approved: true });
  await app.invoke();
  assert.equal(app.res.status, 400);
  assert.equal(app.effects.generated.length, 0);

  app.state.evaluationCases = tooMany.slice(0, 6);
  app.setRoute('/api/evaluations/run', 'POST', { agentId: agent.id, modelIds: ['provider:qa:model-a', 'provider:qa:model-b'], caseIds: app.state.evaluationCases.map(value => value.id), candidateInstructions: 'Compare this candidate.', approved: true });
  await app.invoke();
  assert.equal(app.res.status, 400, 'the 20-call ceiling counts both instruction variants');
  assert.equal(app.effects.generated.length, 0);
});

test('task evaluation reads only an exactly matching, completed assignment with an independent verified review', async () => {
  const reviewer = { id: 'agent-review', name: 'Reviewer', model: 'provider:qa:model-b' };
  const app = fixture({ readLocalPolicy: approved => approved ? null : { error: 'Approve reading the local task result.', approvalRequired: true } });
  app.state.agents.push(reviewer);
  app.state.tasks.push({
    id: 'task-12345678-abcd', kind: 'assignment', agentId: agent.id, prompt: item.input,
    verificationChecks: structuredClone(item.verificationChecks), status: 'completed',
    lastRunId: 'run-11111111-1111-4111-8111-111111111111',
    review: { verdict: 'verified', reviewerAgentId: reviewer.id, runId: 'run-22222222-2222-4222-8222-222222222222' }
  });
  app.state.taskRuns.push(
    { id: 'run-11111111-1111-4111-8111-111111111111', taskId: 'task-12345678-abcd', status: 'completed', output: 'The message was not delivered.' },
    { id: 'run-22222222-2222-4222-8222-222222222222', taskId: 'task-12345678-abcd', kind: 'review', agentId: reviewer.id, status: 'completed', output: 'VERDICT: VERIFIED\nREVIEW: Evidence is complete.' }
  );
  app.setRoute('/api/evaluations/task-result', 'POST', { agentId: agent.id, caseId: item.id, taskId: 'task-12345678-abcd' });
  await app.invoke();
  assert.equal(app.res.status, 409);
  assert.equal(app.res.body.approvalRequired, true);
  assert.equal(app.effects.generated.length, 0);

  app.setRoute('/api/evaluations/task-result', 'POST', { agentId: agent.id, caseId: item.id, taskId: 'task-12345678-abcd', approved: true });
  await app.invoke();
  assert.equal(app.res.status, 200);
  assert.equal(app.res.body.run.taskCompletion, true);
  assert.equal(app.res.body.run.status, 'passed');
  assert.equal(app.res.body.run.results[0].variant, 'task');
  assert.equal(app.res.body.run.results[0].taskRunId, 'run-11111111-1111-4111-8111-111111111111');
  assert.equal(app.res.body.run.results[0].reviewRunId, 'run-22222222-2222-4222-8222-222222222222');
  assert.equal(app.effects.generated.length, 0, 'checking an existing run makes no model call');
  app.setRoute('/api/evaluations/task-result', 'POST', { agentId: agent.id, caseId: item.id, taskId: 'task-12345678-abcd', approved: true });
  await app.invoke();
  assert.equal(app.res.body.reused, true, 'a retry returns the existing task-result evaluation instead of duplicating it');
  assert.equal(app.state.evaluationRuns.length, 1);

  app.state.tasks[0].review.verdict = 'needs_changes';
  app.setRoute('/api/evaluations/task-result', 'POST', { agentId: agent.id, caseId: item.id, taskId: 'task-12345678-abcd', approved: true });
  await app.invoke();
  assert.equal(app.res.status, 409, 'a task without independent VERIFIED review cannot be scored');
});
