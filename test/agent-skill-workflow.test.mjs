import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EncryptedStateStore, createStateSaveQueue } from '../lib/local-state.mjs';
import { practiceKey, recordPractice } from '../lib/agent-skill-practice.mjs';
import { recordWorkflowEvidence, saveWorkflowDraft } from '../lib/agent-skill-workflow.mjs';
import { currentAgentSkill, listAgentSkills, reviseAgentSkill } from '../lib/agent-skills.mjs';
import { evaluateTaskOutput, publicTaskRun } from '../lib/task-routes.mjs';
import { executeRoomWorkspaceAction } from '../lib/room-workspace-actions.mjs';

const scope = { agentId: 'writer', lineageId:'lineage-11111111-1111-4111-8111-111111111111' };
const now = () => new Date().toISOString();
function history(connection) {
  const agent = { id:scope.agentId, autonomy:{ enabled:true }, learnFromConversations:true,
    continuityLineage:{ id:scope.lineageId, activeAgentId:scope.agentId, activityState:'active' } };
  const task = { id:'private-task', kind:'automation', status:'running', agentId:agent.id,
    name:'Private spreadsheet review', prompt:'Secret customer needs a summary',
    verificationChecks:{ mustInclude:['private-check'], mustAvoid:['sensitive-phrase'] } };
  if (connection) Object.assign(task, { source:'agent-link', sourceLinkId:connection.id });
  const state = { agentSkills:[], agents:[agent], tasks:[task], taskRuns:[], receipts:[] };
  const addReceipt = (data, target = state) => {
    const receipt = { ...data, id:randomUUID(), createdAt:now() };
    target.receipts.unshift(receipt);
    return receipt;
  };
  const submit = (actions = ['list','read'], output = 'private-check with private-result') => {
    const previous = state.taskRuns[0];
    const run = { id:'run-' + randomUUID().slice(0,8), agentId:agent.id, taskId:task.id,
      startedAt:now(), finishedAt:now(), status:'completed', output };
    run.verification = evaluateTaskOutput(task.verificationChecks, output, run.finishedAt);
    state.taskRuns.unshift(run);
    task.lastRunId = run.id;
    task.lastOutput = output;
    recordPractice(run, previous, practiceKey(task, agent, connection, state));
    addReceipt({ agentId:agent.id, taskRunId:run.id, source:'provider', action:'provider:request', status:'started' });
    for (const action of actions) {
      const write = ['write','replace'].includes(action);
      addReceipt({ agentId:agent.id, taskRunId:run.id, source:'task', status:'completed', action:'workspace:' + action,
        capability:write ? 'write_workspace' : 'read_local', risk:write ? 'medium' : 'low', detail:'sensitive/private/tool.txt' });
    }
    run.receipts = state.receipts.filter(r => r.taskRunId === run.id).map(({detail, ...row}) => row);
    recordWorkflowEvidence(state, run);
    return run;
  };
  const save = (options = {}) => saveWorkflowDraft({state, task, agent, connection, run:state.taskRuns[0],
    now, addReceipt, allowed:() => true, ...options});
  return { agent, task, state, submit, save };
}

test('two verified traces produce a single encrypted review draft with evidence, never automatic guidance', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'hexigrid-workflow-'));
  t.after(() => rm(folder, { recursive:true, force:true }));
  const file = join(folder,'state');
  const key = randomBytes(32);
  const open = () => {
    const store = new EncryptedStateStore(file);
    store.key = key;
    return store;
  };
  const { state, submit, save, agent } = history();
  agent.projectReadFolder = folder;
  const path = 'private-source.csv';
  await writeFile(join(folder,path), 'item,quantity\nprivate,1\n');
  async function update(previous, current) {
    const actions = [];
    const execute = async action => {
      const result = await executeRoomWorkspaceAction(folder, { ...action, path }, () => {
        assert.equal(agent.projectReadFolder, folder);
      });
      actions.push(action.action);
      return result;
    };
    const source = await execute({action:'read'});
    await execute({ action:'replace', oldText:'private,'+previous, newText:'private,'+current, expectedSha256:source.sha256 });
    const saved = await execute({action:'read'});
    assert.equal(saved.text, 'item,quantity\nprivate,'+current+'\n');
    return submit(actions, 'private-check ' + saved.text);
  }
  const saveState = createStateSaveQueue({ getState:() => state, store:open() });
  const first = await update(1,2);
  assert.equal(await save({saveState}), undefined);
  const second = await update(2,3);
  assert.doesNotMatch(JSON.stringify(publicTaskRun(second, {includeTrace:true})), /workflowEvidence|practiceEvidence/);
  const skill = await save({saveState});
  assert.equal(await save({saveState}), undefined);
  assert.doesNotMatch(await readFile(file,'utf8'), /spreadsheet|workflow-practice|private-check/);
  const restored = await open().read();
  assert.deepEqual(restored.agentSkills, [skill]);
  const view = currentAgentSkill(skill);
  assert.equal(view.verification, 'unverified');
  assert.equal(view.provenance, 'workflow-practice');
  assert.match(view.procedure, /Read the selected file[\s\S]*Replace just[\s\S]*Reopen the saved[\s\S]*row counts/);
  assert.match(view.successCheck, /reply checks/);
  assert.ok(skill.revisions[0].why.includes(first.id) && skill.revisions[0].why.includes(second.id));
  const receipts = restored.receipts.filter(item => item.source === 'agent-skills');
  assert.equal(receipts.length, 1);
  assert.doesNotMatch(JSON.stringify([skill,receipts]), /private|sensitive|secret customer/i);
  const guidance = { ...scope, forGuidance:true };
  assert.deepEqual(listAgentSkills(restored.agentSkills, guidance), []);
  const {name, whenToUse, procedure, successCheck} = view;
  const confirmed = reviseAgentSkill(skill, {name, whenToUse, procedure, successCheck},
    {...scope, expectedRevision:1, by:'owner:editor', why:'Reviewed against task results', at:now()});
  assert.equal(listAgentSkills([confirmed], guidance)[0].verification, 'owner-confirmed');
});

test('a confirmed repair contributes only the relevant safeguard to an encrypted skill draft', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'hexigrid-contrast-'));
  t.after(() => rm(folder, { recursive:true, force:true }));
  for (const [output, missing, unwanted, changed] of [
    ['irrelevant', true, false], ['private-check sensitive-phrase', false, true],
    ['sensitive-phrase', true, true], ['sensitive-phrase', false, false, true]
  ]) {
    const { state, submit, save } = history();
    const file = join(folder, randomUUID());
    const store = new EncryptedStateStore(file);
    store.key = randomBytes(32);
    const saveState = createStateSaveQueue({ getState:() => state, store });
    const prior = submit(['read', 'write'], output);
    prior.status = 'failed';
    submit();
    assert.equal(await save({saveState}), undefined);
    submit();
    if (changed) prior.output += ' different';
    const draft = await save({saveState});
    const skill = currentAgentSkill((await store.read()).agentSkills[0]);
    assert.equal(skill.verification, 'unverified');
    assert.equal(skill.procedure.includes('Match each requested'), missing);
    assert.equal(skill.procedure.includes('exclusions'), unwanted);
    assert.doesNotMatch(JSON.stringify(draft), /private-check|sensitive-phrase|irrelevant|Save only the requested/);
  }
});

test('changed, incomplete, failed, out-of-scope and unauthorized evidence cannot produce drafts', async () => {
  for (const change of [
    h => h.state.memoryLearningPaused = true,
    h => h.agent.autonomy.enabled = false,
    h => h.agent.learnFromConversations = false,
    h => h.agent.useMemories = false,
    h => h.agent.continuityLineage.generation = 2,
    h => h.task.prompt += ' changed',
    h => h.state.taskRuns[1].output += ' changed',
    h => h.state.taskRuns[1].status = 'failed',
    h => h.state.taskRuns[0].actionPending = true,
    h => h.state.taskRuns[0].workflowEvidence = 'invalid',
    h => h.state.receipts[0].status = 'accepted',
    h => h.state.receipts[0].source = 'provider',
    h => h.state.receipts[0].agentId = 'other',
    h => h.state.taskRuns[1].receipts.shift(),
    h => h.state.agentSkillQuarantines = [{ ...scope, status:'pending' }],
    h => h.state.taskRuns.splice(1,0,{taskId:h.task.id, status:'failed'})
  ]) {
    const h = history();
    h.submit(); h.submit();
    change(h);
    assert.equal(await h.save(), undefined, String(change));
    assert.deepEqual(h.state.agentSkills, []);
  }
  for (const actions of [['read','list'],['read'],['unknown','read'],['read','read']]) {
    const h = history();
    h.submit(); h.submit(actions);
    assert.equal(await h.save(), undefined);
  }
  const h = history();
  h.submit(undefined, 'failed checks'); h.submit();
  assert.equal(await h.save(), undefined);
  h.submit();
  assert.equal(await h.save({allowed:() => false}), undefined);
});

test('revalidates signed Link, permissions and evidence before publishing a protected write', async () => {
  const link = {id:'connection', agentId:scope.agentId, tokenHash:'first', status:'connected',
    capabilities:['tasks','workbench-read','workbench-skills-edit']};
  const h = history(link);
  h.submit(); h.submit();
  link.capabilities.pop();
  assert.equal(await h.save(), undefined);
  link.capabilities.push('workbench-skills-edit');
  link.tokenHash = 'different';
  assert.equal(await h.save(), undefined);
  link.tokenHash = 'first';
  const destination = new EncryptedStateStore(join(tmpdir(), randomUUID(), 'state'));
  const saveState = createStateSaveQueue({ getState:() => h.state, store:destination });
  const write = h.save({saveState});
  link.status = 'revoked';
  await assert.rejects(write, /evidence or permission changed/);
  assert.equal(h.state.agentSkills.length, 0);
  assert.equal(h.state.receipts.some(item => item.source === 'agent-skills'), false);
});
