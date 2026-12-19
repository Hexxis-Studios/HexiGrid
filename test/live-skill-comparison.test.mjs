import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { handleAgentEvaluationRequest } from '../lib/agent-evaluations.mjs';
import { evaluationSkillChoices, listAgentSkills, reviseAgentSkill } from '../lib/agent-skills.mjs';
import { saveOwnerSkill } from '../lib/owner-agent-skills.mjs';
import { createStateSaveQueue, EncryptedStateStore } from '../lib/local-state.mjs';
import { evaluatePolicy } from '../lib/policy.mjs';
import { completeWithProvider } from '../lib/providers.mjs';
import { CredentialVault } from '../lib/vault.mjs';
import { evaluationSkillFingerprint } from '../public/evaluation-fingerprints.mjs';

// No service is started, and the owner workspace isn't opened. This exercises
// the evaluation handler with its actual local provider and a temporary vault.
const enabled = process.platform === 'win32' && process.env.HEXIGRID_QA_SKILL_COMPARISON === '1';
const host = 'http://127.0.0.1:11434', local = 'gemma3:4b';
const get = async route => (await fetch(host + route, { redirect: 'error', signal: AbortSignal.timeout(5000) })).json();
const id = prefix => prefix + '-' + randomUUID();
const now = () => new Date().toISOString();
const agent = name => ({ id: id('qa'), name, continuityLineage: { id: id('lineage'), generation: 1 } });

test('Windows encrypted review, real local comparison, activation, handoff and rollback after reopen', {
  skip: !enabled && 'Set HEXIGRID_QA_SKILL_COMPARISON=1 to use the installed local Gemma 3 4B'
}, async t => {
  const tag = (await get('/api/tags')).models.find(item => item.name === local);
  assert.ok(tag?.details?.format === 'gguf' && !tag.remote_model && !tag.remote_host);
  assert.equal((await get('/api/ps')).models.length, 0, 'Ollama is already in use');
  const temp = await realpath(tmpdir());
  const directory = await mkdtemp(path.join(temp, 'hexigrid-skill-review-'));
  const file = path.join(directory, 'skills.json');
  t.diagnostic(JSON.stringify({ pid: process.pid, directory, local, digest: tag.digest }));
  t.after(async () => {
    assert.equal(await realpath(directory), directory);
    assert.equal(path.dirname(directory), temp);
    await rm(directory, { recursive: true });
    if ((await get('/api/ps')).models.some(model => model.digest === tag.digest)) {
      const response = await fetch(host + '/api/generate', { method: 'POST', redirect: 'error',
        body: JSON.stringify({ model: local, keep_alive: 0 }), signal: AbortSignal.timeout(10000) });
      assert.ok(response.ok);
      await response.text();
    }
  });
  let store = new EncryptedStateStore(file, new CredentialVault(directory));
  let state = { version: 2, agents: [agent('QA editorial by Codex'), agent('QA receiver by Codex')],
    settings: {}, evaluationCases: [], evaluationRuns: [], agentSkills: [], receipts: [], activity: [] };
  let saveState;
  function bind() { saveState = createStateSaveQueue({ getState: () => state, store }); }
  bind();
  async function reopen() {
    assert.equal(store.degraded, false);
    assert.doesNotMatch(await readFile(file, 'utf8'), /PLUM|SAFFRON|private example|QA editorial/);
    store = new EncryptedStateStore(file, new CredentialVault(directory));
    state = await store.read();
    bind();
  }
  const model = 'provider:qa-local:' + local;
  const provider = { id: 'qa-local', baseUrl: host + '/v1', apiStyle: 'openai-chat' };
  const by = 'owner:qa-review';
  const scope = index => ({ agentId: state.agents[index].id, lineageId: state.agents[index].continuityLineage.id });
  const record = () => state.agentSkills.find(row => row.agentId === scope(0).agentId);
  const guidance = index => listAgentSkills(state.agentSkills, { ...scope(index), forGuidance: true });
  const policy = (capability, risk) => approved => {
    const decision = evaluatePolicy({ capability, risk, ownerAction: true, approvalPolicy: 'review' });
    return decision.decision === 'deny' || (decision.decision === 'ask' && !approved) ? decision : null;
  };
  const findAgent = key => state.agents.find(row => row.id === key);
  const currentLineage = row => findAgent(row.id) === row ? row.continuityLineage.id : '';
  const addReceipt = (receipt, target = state) => {
    const row = { id: id('receipt'), ...receipt };
    target.receipts.unshift(row);
    return row;
  };
  const addActivity = (kind, text, target = state) => target.activity.unshift({ kind, text });
  const save = (action, body) => saveOwnerSkill({ state, agent: state.agents[0], lineageId: scope(0).lineageId,
    record: record(), action, body: { ...body, approved: true }, by, currentLineage, findAgent, now, addReceipt, saveState,
    authorize: () => assert.equal(policy('self_modify', 'high')(true), null) });
  const usage = [];
  const send = async (path, body) => {
    let response;
    const ok = await handleAgentEvaluationRequest({}, {}, {
      state, pathname: '/api/evaluations/' + path, method: 'POST', readBody: async () => ({ ...body, approved: true }),
      json(_res, status, result) { response = { status, result }; },
      saveState, addReceipt, addActivity, now, id, findAgent, skillAuthor: () => by, skillLineageId: currentLineage,
      skillWritePolicy: policy('self_modify', 'high'), writePolicy: policy('write_workspace', 'low'),
      conversationPolicy: policy('conversation', 'medium'), isDirectModel: key => key === model,
      describeDirectModel: key => ({ modelId: key, providerId: provider.id, baseUrl: provider.baseUrl, remoteModel: local }),
      generate: async (_agent, input, approved, key, options) => {
        assert.equal(approved, true);
        assert.equal(key, model);
        assert.equal(options.includeSavedMemory, false);
        options.dispatchGuard();
        const prompt = [options.skillContext, input].filter(Boolean).join('\n\n');
        const result = await completeWithProvider(provider, '', local, prompt, { maxAttempts: 1, maxOutputTokens: 32 });
        usage.push({ input: result.inputTokens, output: result.outputTokens });
        return result.content;
      }
    });
    assert.equal(ok, true);
    assert.ok([200, 201].includes(response.status), response.result?.error);
    return response.result;
  };
  const skill = await save('create', { name: 'Editorial color key', whenToUse: 'Choose a label from the editorial color key.',
    procedure: 'For dusk return only PLUM. For dawn return only GOLD.', successCheck: 'A single label.',
    why: 'Keep this private example in the source history.' });
  state.agentSkills[0] = reviseAgentSkill(record(), { procedure: 'For dusk return only SAFFRON. For dawn return only GOLD.' },
    { ...scope(0), by: 'agent-link:qa', why: 'Corrected the evening label.', at: now(), expectedRevision: 1 });
  await saveState();
  await reopen();
  const choices = evaluationSkillChoices(state.agentSkills, scope(0));
  assert.deepEqual(choices, [{ skillId: skill.id, skillName: skill.name, revision: 2, previewDraft: true, baselineRevision: 1 }]);
  assert.equal(guidance(0)[0].revision, 1);
  const caseIds = [];
  for (const [subject, label] of [['dusk', 'SAFFRON'], ['dawn', 'GOLD']]) {
    const { case: item } = await send('cases', { name: 'QA ' + subject,
      input: `Use the editorial color key for ${subject}. Answer with its single label, nothing else.`,
      verificationChecks: { mustInclude: [label], mustAvoid: ['PLUM'] } });
    caseIds.push(item.id);
  }
  const { run } = await send('run', { agentId: scope(0).agentId, modelIds: [model], caseIds,
    candidateSkill: { skillId: skill.id, revision: 2, previewDraft: true, reviewFingerprint: await evaluationSkillFingerprint(record(), 1) } });
  t.diagnostic(JSON.stringify({ usage, results: run.results.map(row => [row.variant, row.caseName, row.output, row.verification?.status, row.error]) }));
  assert.equal(usage.length, 4);
  assert.equal(run.comparisonComplete, true);
  assert.equal(run.candidateSkillReady, true);
  assert.equal(guidance(0)[0].revision, 1);
  await reopen();
  await send('candidate-activation', { runId: run.id, action: 'activate' });
  await reopen();
  assert.equal(guidance(0)[0].revision, 3);
  assert.match(guidance(0)[0].procedure, /SAFFRON/);
  const copy = await save('handoff', { expectedRevision: 3, recipientAgentId: scope(1).agentId, recipientLineageId: scope(1).lineageId,
    draft: { name: 'Editorial labels', whenToUse: 'Assign a label.', procedure: 'Consult the current color key.', successCheck: 'One approved label.' } });
  await reopen();
  assert.equal(copy.verification, 'unverified');
  assert.equal(guidance(1).length, 0);
  assert.doesNotMatch(JSON.stringify(state.agentSkills.find(row => row.id === copy.id)), /private example|PLUM|SAFFRON|agent-link/);
  await send('candidate-activation', { runId: run.id, action: 'rollback' });
  await reopen();
  assert.equal(guidance(0)[0].revision, 4);
  assert.match(guidance(0)[0].procedure, /PLUM/);
  assert.equal(state.evaluationRuns[0].profileChange.status, 'rolled_back');
  assert.equal(usage.length, 4);
});
