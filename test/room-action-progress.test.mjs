import test from 'node:test';
import assert from 'node:assert/strict';
import { createActionProgress, roomToolResult, roomWorkspaceActionFingerprint } from '../lib/room-action-progress.mjs';
import { executeRoomWorkspaceAction, parseRoomWorkspaceAction } from '../lib/room-workspace-actions.mjs';
import { runWorkbench, workbenchTarget } from '../lib/agent-workbench.mjs';
import { fileURLToPath } from 'node:url';
import { taskStepKey } from '../lib/task-recovery.mjs';

test('fallback retains confirmed and uncertain mutations without leaking across turns or blocking reads', () => {
  const progress = createActionProgress();
  const write = taskStepKey({ action: 'write', path: 'example', text: 'one' }, 'project');
  const other = taskStepKey({ action: 'write', path: 'example', text: 'two' }, 'project');
  const read = taskStepKey({ action: 'hexigrid', tool: 'memory.search' }, '', { capability: 'read_local' });
  progress.rememberAction(write, 'completed', 'a'.repeat(64));
  assert.equal(progress.priorAction(write), undefined);
  progress.handoff();
  assert.equal(progress.priorAction(write).status, 'completed');
  assert.equal(progress.priorAction(other), undefined);
  progress.rememberAction(other, 'uncertain');
  progress.rememberAction(read, 'completed');
  assert.equal(progress.priorAction(other).status, 'uncertain');
  assert.equal(progress.priorAction(read), undefined);
  assert.equal(createActionProgress().priorAction(write), undefined);
});

const parse = action => parseRoomWorkspaceAction('[HEXIGRID_WORKSPACE]' + JSON.stringify(action));
const read = path => parse({ action:'read', path });
const root = fileURLToPath(new URL('.', import.meta.url));
const scope = { folder: root, grantId: 'read-grant', capability: 'read_local' };
const source = read('room-action-progress.test.mjs');
const list = parse({ action: 'list', path: 'helpers' });

async function observe(turn, action, permission = scope) {
  assert.equal(turn.before(action, false), null);
  const result = await executeRoomWorkspaceAction(root, action, () => {});
  return turn.record(action, false, result, permission);
}

test('reuse only a still-present identical read after executing it again under the same grant', async () => {
  const turn = createActionProgress();
  let context = 'Read the tests';
  async function append(action, permission=scope) {
    const data = await executeRoomWorkspaceAction(root,action,()=>{});
    assert.equal(turn.record(action,false,data,permission), null);
    const next = turn.appendResult(context,data);
    const added = next.slice(context.length);
    context = next;
    return added;
  }
  const first = await append(source);
  await append(list);
  const duplicate = await append(source);
  assert.match(duplicate, /"unchanged":true/);
  assert.ok(duplicate.length < first.length / 2);
  assert.equal(await append(source,{...scope,grantId:'new-grant'}),first);
  context = 'A refreshed turn without the file contents';
  assert.equal(await append(source),first);
  turn.record({action:'write'},false);
  assert.equal(await append(source),first);
});

test('a paged tool result reconstructs the omitted range exactly without redispatch', () => {
  let readNext;
  const result = {message:'🌍'.repeat(22501),end:'final'};
  const excerpt = roomToolResult({result}, read => { readNext = read; });
  const [head,tail] = excerpt.resultExcerpt.split('\n[… middle omitted …]\n');
  let restored = head;
  let next = excerpt.nextOffset;
  assert.throws(() => parse({action:'read-result',offset:2,tool:'write'}));
  assert.throws(() => parse({action:'read-result',offset:-1}));
  assert.throws(() => readNext(0));
  while (next !== null) {
    const request = parse({action:'read-result',offset:next});
    const page = readNext(request.offset);
    assert.ok(page.resultExcerpt.isWellFormed() && page.resultExcerpt.length <= 16000);
    assert.throws(() => readNext(request.offset));
    restored += page.resultExcerpt;
    next = page.nextOffset;
  }
  assert.equal(restored + tail, JSON.stringify(result));
  assert.equal(roomToolResult({result:'x'.repeat(1048576)},assert.fail).nextOffset,undefined);
});

test('tool excerpts preserve final errors and whole characters, and leave intact results alone', () => {
  const output = {summary:'Opening instructions', body:'🌄'.repeat(9000), final:'Check failed at line 418'};
  const partial = roomToolResult({ result:output });
  assert.ok(partial.truncated && partial.resultExcerpt.length <= 16000);
  assert.equal(partial.originalChars,JSON.stringify(output).length);
  assert.match(partial.resultExcerpt,/Opening instructions[\s\S]*middle omitted[\s\S]*Check failed at line 418/);
  assert.ok(partial.resultExcerpt.isWellFormed());
  const exact = {result:'X'.repeat(15998)};
  assert.deepEqual(roomToolResult(exact), exact);
  assert.deepEqual(roomToolResult({error:'denied',result:output}), {error:'denied'});
});

test('a failed real file read cannot loop, but a changed target and a fresh turn are allowed', async () => {
  const turn = createActionProgress();
  const missing = read('no-such-hexigrid-action-progress-file.txt');
  await assert.rejects(executeRoomWorkspaceAction(root, missing, () => {}));
  turn.record(missing, true);
  assert.equal(turn.before(missing).stop, false);
  assert.equal(turn.before(missing).stop, true);
  assert.equal(createActionProgress().before(missing), null);
  const alternate = read('room-action-progress.test.mjs');
  assert.equal(turn.before(alternate), null);
  const result = await executeRoomWorkspaceAction(root, alternate, () => {});
  assert.match(result.text, /createActionProgress/);
  turn.record(alternate, false);
  assert.equal(turn.before(missing), null);
});

test('an unchanged read/list cycle redirects once, then stops without repeating the data', async () => {
  const turn = createActionProgress();
  for (const action of [source, list, source]) assert.equal(await observe(turn, action), null);
  const warning = await observe(turn, list);
  assert.equal(warning.stop, false);
  assert.match(warning.reason, /same results/);
  assert.ok(!JSON.stringify(warning).includes(source.path));
  assert.ok(!JSON.stringify(warning).includes(root));
  assert.equal((await observe(turn, source)).stop, true);
  assert.equal(await observe(createActionProgress(), source), null);
});

test('changed ranges, permissions and new results break a repeated pattern', async () => {
  const turn = createActionProgress();
  const first = parse({ ...source, startLine: 1, endLine: 1 });
  const second = parse({ ...source, startLine: 2, endLine: 2 });
  for (const action of [first, list, first, second]) assert.equal(await observe(turn, action), null);
  const renewed = { ...scope, grantId: 'renewed-read-grant' };
  for (const grant of [renewed, scope, renewed, scope]) assert.equal(await observe(turn, second, grant), null);
  assert.equal((await observe(turn, second)).stop, false);
  assert.equal(await observe(turn, first), null);
  assert.equal((await observe(turn, first)).stop, false);
});

test('a four-step read cycle needs two complete matching passes', async () => {
  const turn = createActionProgress();
  const steps = [source, list, ...[1, 2].map(line => parse({ ...source, startLine: line, endLine: line }))];
  for (const action of [...steps, ...steps.slice(0, -1)]) assert.equal(await observe(turn, action), null);
  assert.equal((await observe(turn, steps.at(-1))).stop, false);
  assert.equal((await observe(turn, steps[0])).stop, true);
});

test('re-reading an unchanged file cannot indefinitely unlock the same failing action', async () => {
  const turn = createActionProgress();
  const missing = read('no-such-hexigrid-action-progress-file.txt');
  for (let i = 0; i < 2; i++) {
    assert.equal(turn.before(missing), null);
    await assert.rejects(executeRoomWorkspaceAction(root, missing, () => {}), error => {
      assert.equal(turn.record(missing, true, { error: error.message }, scope), null);
      return true;
    });
    const decision = await observe(turn, source);
    if (!i) assert.equal(decision, null);
    else assert.equal(decision.stop, false);
  }
  assert.equal(turn.before(missing).stop, true);
  assert.equal(await observe(turn, list), null);
  assert.equal(turn.before(missing), null);
});

test('workbench read cycles recover on a new skill revision and after an edit', () => {
  const agent = { id: 'agent-a', continuityLineage: { id: 'lineage-11111111-1111-4111-8111-111111111111' } };
  const state = { agents: [agent] };
  const turn = createActionProgress();
  const run = (tool, input) => {
    const action = parse({ action: 'hexigrid', tool, input: { agentId: agent.id, ...input } });
    const { capability, grant } = workbenchTarget(action, state);
    assert.equal(turn.before(action), null);
    const result = runWorkbench(state, agent, action, 'room-agent:' + agent.id);
    return { result, decision: turn.record(action, false, { result }, { capability, grant }) };
  };
  const skill = run('skills.create', { why: 'Verify revision handling', skill: {
    name: 'Check sources', whenToUse: 'While reviewing notes', procedure: 'Read relevant notes.',
    successCheck: 'The cited notes match the current file.'
  } }).result;
  const input = { skillId: skill.id };
  assert.equal(run('skills.read', input).decision, null);
  assert.equal(run('skills.read', input).decision.stop, false);
  // A concurrent edit changes the next result despite an identical request.
  const updated = runWorkbench(state, agent, { tool: 'skills.revise', input: {
    ...input, agentId: agent.id, expectedRevision: skill.revision,
    changes: { procedure: 'Read the latest notes and cite them.' }, why: 'Check new evidence'
  } }, 'owner');
  assert.notEqual(updated.revision, skill.revision);
  assert.equal(run('skills.read', input).decision, null);
  assert.equal(run('skills.read', input).decision.stop, false);
  assert.equal(run('skills.revise', { ...input, expectedRevision: updated.revision,
    changes: { procedure: 'Check the cited sources.' }, why: 'Clarify the check' }).decision, null);
  assert.equal(run('skills.read', input).decision, null);
});

test('unknown, partial and external results never establish read equivalence', async () => {
  const result = await executeRoomWorkspaceAction(root, source, () => {});
  const skillList = parse({ action: 'hexigrid', tool: 'skills.starters', input: {} });
  for (const [action, output, permission] of [
    [source, result, undefined], [source, undefined, scope], [list, { entries: [], truncated: true }, scope],
    [skillList, { resultExcerpt: result.text, truncated: true }, scope],
    [skillList, { result }, { capability: 'write_workspace' }],
    [{ action: 'mcp', tool: 'skills.starters', server: 'external', input: {} }, { result }, scope]
  ]) {
    const turn = createActionProgress();
    for (let i = 0; i < 3; i++) assert.equal(turn.record(action, false, output, permission), null);
  }
});

test('reordered keys, repeated discovery and repeated denials do not create new attempts', () => {
  const turn = createActionProgress();
  const action = {action:'hexigrid',tool:'tasks.update',input:{taskId:'a',revision:'r'}};
  turn.record(action, true);
  assert.equal(turn.before({...action,input:{revision:'r',taskId:'a'}}).stop,false);
  assert.equal(turn.before({...action,input:{taskId:'a',revision:'new'}}),null);
  const discover = {action:'discover-tools',offset:0};
  turn.record(discover,false);
  assert.equal(turn.before(discover).stop,true);
  assert.equal(turn.before({...discover,offset:10}),null);
  const second = createActionProgress();
  assert.equal(second.before(action,true).stop,false);
  assert.equal(second.before(action,true).stop,true);
  assert.notEqual(roomWorkspaceActionFingerprint('a',action),roomWorkspaceActionFingerprint('b',action));
});
