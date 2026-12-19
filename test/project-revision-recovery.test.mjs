import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { completeWithProvider } from '../lib/providers.mjs';
import { roomProjectAssignmentBrief } from '../lib/room-turn-context.mjs';
import { executeRoomWorkspaceAction } from '../lib/room-workspace-actions.mjs';
import { beginTaskAction, finishTaskAction, prepareTaskRecovery, recoveredTaskAction, taskStepKey } from '../lib/task-recovery.mjs';
import { parseTaskReview, publicTaskRun, recoverInterruptedTasks, taskReviewDecision, taskReviewSource } from '../lib/task-routes.mjs';
import { localUsageReport } from '../lib/usage-report.mjs';

// Opt in with an installed Ollama model. Supply a second local model to
// exercise model selection as well. Only synthetic data goes to this adapter.
const first = process.env.HEXIGRID_QA_OLLAMA_WORKER;
const second = process.env.HEXIGRID_QA_OLLAMA_RESUME || first;
const host = 'http://127.0.0.1:11434';
// A local OpenAI-compatible server can take over the saved run from Ollama.
const resumePort = Number(process.env.HEXIGRID_QA_RESUME_LOCAL_PORT || 0);
const resumeHost = resumePort ? 'http://127.0.0.1:' + resumePort : host;
const now = () => new Date().toISOString();

test('local project revision survives a disk checkpoint' + (first !== second ? ' and a changed worker model' : ''), {
  skip: !first && 'requires a local Ollama model'
}, async t => {
  t.diagnostic('HexiGrid local revision test PID ' + process.pid);
  const { models } = await (await fetch(host + '/api/tags', { redirect: 'error' })).json();
  for (const model of resumePort ? [first] : [first, second]) {
    assert.ok(models.some(item => item.name === model && item.details?.format === 'gguf' && !item.remote_model));
  }
  if (resumePort) {
    assert.notEqual(first, second);
    const res = await fetch(resumeHost + '/v1/models', { redirect: 'error' });
    assert.ok(res.ok);
    assert.ok((await res.json()).data.some(model => model.id === second));
  }
  const directory = await mkdtemp(join(tmpdir(), 'hexigrid-revision-'));
  const file = join(directory, 'label.txt'), checkpoint = join(directory, 'state.json');
  t.diagnostic(directory);
  t.after(async () => {
    for (const path of [file, checkpoint]) await unlink(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
    await rmdir(directory);
  });
  const room = { id: 'room', memoryProjectId: 'observatory', agentIds: ['author', 'reviewer'] };
  const author = { id: 'author', projectReadFolder: directory, model: first };
  const reviewer = { id: 'reviewer', model: first };
  let task = { id: 'labels', kind: 'assignment', name: 'Correct labels', agentId: author.id, reviewerAgentId: reviewer.id,
    originRoomId: room.id, originProjectId: room.memoryProjectId, status: 'awaiting_review', lastRunId: 'run-draft' };
  let state = { tasks: [task], taskRuns: [], usage: [], receipts: [], settings: {} };
  const save = () => writeFile(checkpoint, JSON.stringify(state));
  const brief = () => roomProjectAssignmentBrief(room, author.id, state.tasks, state.taskRuns);
  const start = (id, agent, kind) => {
    const run = { id, taskId: task.id, agentId: agent.id, kind, status: 'running', tokenBudgetGroupId: 'run-draft' };
    state.taskRuns.unshift(run);
    return run;
  };
  const ask = async (run, agent, prompt) => {
    const endpoint = run.id === 'run-resume' ? resumeHost : host;
    const { content, inputTokens, outputTokens } = await completeWithProvider({ baseUrl: endpoint + '/v1' }, '', agent.model, prompt,
      { maxAttempts: 1, maxOutputTokens: 80 });
    assert.ok(inputTokens > 0 && outputTokens > 0);
    state.usage.push({ taskRunId: run.id, agentId: agent.id, model: agent.model, inputTokens, outputTokens,
      estimated: false, createdAt: now() });
    return content.trim();
  };
  const draft = start('run-draft', author);
  draft.output = await ask(draft, author, 'Return only the original one-word label in uppercase: COPPER');
  assert.equal(draft.output, 'COPPER');
  draft.status = 'completed';
  const source = taskReviewSource(task, state.taskRuns, draft.id);
  const review = start('run-review', reviewer, 'review');
  review.output = await ask(review, reviewer, 'Review this label: ' + source.output +
    '. Required label: BRASS. First line exactly VERDICT: VERIFIED if correct, otherwise VERDICT: NEEDS_CHANGES. Second line: explain the correction. Plain text only.');
  const decision = taskReviewDecision(task, source, parseTaskReview(review.output), now());
  assert.equal(decision.verdict, 'needs_changes');
  assert.match(decision.note, /brass/i);
  review.status = 'completed';
  task.review = { ...decision, sourceRunId: draft.id, runId: review.id, reviewerAgentId: reviewer.id };
  task.status = 'running';
  const revision = start('run-revision', author);
  prepareTaskRecovery(task, author, revision);
  const before = brief();
  const label = await ask(revision, author, before + '\n' + decision.note + '\nReturn only the corrected one-word label in uppercase.');
  assert.equal(label, 'BRASS');
  const action = { action: 'write', path: 'label.txt', createOnly: true, text: label };
  const key = taskStepKey(action, directory);
  const check = () => assert.equal(task.status, 'running');
  await beginTaskAction(state, revision.id, save, check, key, action.action);
  const saved = await executeRoomWorkspaceAction(directory, action, check);
  const receipt = { id: 'receipt-save', agentId: author.id, taskRunId: revision.id, action: 'workspace:write',
    capability: 'write_workspace', risk: 'medium', status: 'completed', createdAt: now() };
  state.receipts.push(receipt);
  finishTaskAction(revision, receipt.status, receipt.id, saved.sha256);
  await save();

  state = JSON.parse(await readFile(checkpoint, 'utf8'));
  task = state.tasks[0];
  assert.equal(recoverInterruptedTasks(state, now()), true);
  assert.equal(task.status, 'paused');
  assert.match(brief(), /Check with the owner/);
  const prior = state.taskRuns[0];
  const trace = publicTaskRun(prior, { includeTrace: true });
  assert.deepEqual(trace.receipts.map(item => item.id), [receipt.id]);
  assert.equal(trace.usage[0].inputTokens, state.usage[2].inputTokens);
  assert.equal(trace.usage[0].estimated, false);
  author.model = second;
  task.status = 'running';
  const resumed = start('run-resume', author);
  const note = prepareTaskRecovery(task, author, resumed, prior);
  assert.equal(brief(), before);
  assert.match(brief(), /"sourceRunId":"run-draft","reviewRunId":"run-review"/);
  assert.equal(roomProjectAssignmentBrief(room, reviewer.id, state.tasks, state.taskRuns), '');
  const recorded = recoveredTaskAction(resumed, key);
  assert.equal(recorded.receiptId, receipt.id);
  const current = await executeRoomWorkspaceAction(directory, { action: 'read', path: action.path }, check);
  assert.equal(current.sha256, recorded.fileHash);
  const answer = await ask(resumed, author, brief() + note + '\nVerified file contents: ' + current.text +
    '\nWhat is the saved label? Answer with only the uppercase word.');
  assert.equal(answer, label);
  assert.equal(createHash('sha256').update(await readFile(file)).digest('hex'), saved.sha256);
  assert.equal(state.receipts.length, 1);
  const { report } = localUsageReport(state);
  assert.equal(report.requests, 4);
  assert.equal(report.agents.length, 2);
  assert.equal(report.estimatedRequests + report.unknownMeteringRequests, 0);
  t.diagnostic(JSON.stringify({ sha256: current.sha256, receipt: recorded.receiptId,
    requests: state.usage.map(({ model, inputTokens, outputTokens }) => [model, inputTokens, outputTokens]) }));
});
