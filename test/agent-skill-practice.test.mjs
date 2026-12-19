import test from 'node:test';
import assert from 'node:assert/strict';
import { practiceKey, recordPractice, skillPractice, taskPracticeFeedback } from '../lib/agent-skill-practice.mjs';
import { createAgentSkill, reviseAgentSkill } from '../lib/agent-skills.mjs';
import { evaluateTaskOutput, publicTaskRun, taskReviewDecision } from '../lib/task-routes.mjs';

const scope = { agentId: 'writer', lineageId: 'lineage-11111111-1111-4111-8111-111111111111',
  by: 'owner:editor', why: 'Check copy before delivery', at: '2026-01-01T00:00:00.000Z' };

function practiceHistory({ kind = 'automation', checks, legacy = false } = {}) {
  const agent = { id: 'writer', learnFromConversations: true, autonomy: { enabled: true },
    continuityLineage: { id: scope.lineageId, activityState: 'active', activeAgentId: 'writer' } };
  const reviewer = { id: 'reviewer', continuityLineage: { id: 'peer', activityState: 'active', activeAgentId: 'reviewer' } };
  const task = { id: 'task', agentId: agent.id, kind, status: 'completed', verificationChecks: checks,
    reviewerAgentId: kind === 'assignment' ? 'reviewer' : undefined };
  const state = { agents: [agent, reviewer], tasks: [task], taskRuns: [] };
  let previous;
  function submit(id, output, trigger) {
    const run = { id, agentId: agent.id, taskId: task.id, status: 'completed', output, trigger,
      startedAt: '2026-01-02T00:00:00.000Z', verification: evaluateTaskOutput(checks, output, 0) };
    recordPractice(run, previous, practiceKey(task, agent, null, legacy ? undefined : state));
    if (kind !== 'assignment' && run.verification?.status === 'failed') run.status = 'failed';
    task.lastRunId = run.id;
    task.lastOutput = run.output;
    previous = run;
    state.taskRuns.unshift(run);
    return run;
  }
  function review(verdict) {
    const { verdict: outcome, note } = taskReviewDecision(task, previous, { verdict, note: 'Private review' }, 0);
    previous.reviewOutcome = outcome;
    const run = { id: 'review-' + previous.id, agentId: task.reviewerAgentId, taskId: task.id, status: 'completed',
      kind: 'review', sourceRunId: previous.id, output: 'VERDICT: ' + outcome.toUpperCase() + '\nREVIEW: ' + note };
    task.review = { runId: run.id, sourceRunId: previous.id, reviewerAgentId: run.agentId, verdict: outcome, note };
    task.status = outcome === 'verified' ? 'completed' : 'needs_changes';
    state.taskRuns.unshift(run);
    return run;
  }
  return { submit, review, task, state, agent, reviewer, offer: () => skillPractice(JSON.parse(JSON.stringify(state)), agent) };
}

const checks = { mustInclude: ['atlas', 'birch'], mustAvoid: ['cedar'] };

test('matched attempts distinguish regressions, stalls and recovery without leaking private checks', () => {
  const { state, submit, task, agent } = practiceHistory({ checks });
  const read = () => taskPracticeFeedback(JSON.parse(JSON.stringify(state)), task, agent);
  submit('1', 'birch cedar');
  assert.equal(read(), '');
  submit('2', 'atlas cedar');
  assert.match(read(), /1 fixed, 1 newly failing, 1 still failing/);
  assert.doesNotMatch(read(), /atlas|birch|cedar|forbidden|required|practiceKey/i);
  submit('3', 'atlas and cedar');
  assert.match(read(), /same checks failed twice/);
  submit('4', 'atlas birch');
  assert.match(read(), /cleared all failed checks/);
  submit('5', 'atlas birch');
  assert.equal(read(), '');
  submit('6', 'atlas');
  assert.match(read(), /previous attempt passed/);
});

test('practice comparisons stop across changed scope, evidence, webhook event and learning settings', () => {
  const event = { kind: 'webhook', eventId: 'e1', payloadHash: 'b'.repeat(64) };
  for (const change of [
    h => h.state.memoryLearningPaused = true,
    h => h.agent.learnFromConversations = false,
    h => h.agent.useMemories = false,
    h => h.agent.continuityLineage.generation = 2,
    h => h.task.prompt = 'Changed',
    h => h.task.lastOutput = 'Changed',
    h => h.state.taskRuns[1].output += ' changed',
    h => h.state.taskRuns[0].verification.total++,
    h => h.state.taskRuns[0].partialModelTurn = true,
    h => h.state.taskRuns[1].actionPending = true,
    h => h.state.taskRuns.splice(1, 0, { taskId:h.task.id, status:'interrupted' }),
    h => h.next.trigger = { ...event, eventId:'e2' }
  ]) {
    const h = practiceHistory({ checks });
    h.next = { trigger:event };
    h.submit('one', 'atlas', event);
    h.submit('two', 'birch', event);
    const compare = () => taskPracticeFeedback(h.state, h.task, h.agent, null, h.next);
    assert.match(compare(), /newly failing/);
    change(h);
    assert.equal(compare(), '', String(change));
  }
});

test('practice identifies repeated individual check failures without exposing phrases or replies', () => {
  for (const [first, count] of [['birch cedar', 2], ['atlas cedar', 1], ['atlas', 0]]) {
    const { submit, offer } = practiceHistory({ checks });
    submit('first', first);
    submit('second', 'BIRCH CEDAR');
    const last = submit('third', 'atlas birch');
    const prompt = offer().prompt;
    if (count) assert.ok(prompt.includes('Both preceding attempts failed ' + count + ' identical reply check'));
    else assert.doesNotMatch(prompt, /Both preceding attempts/);
    assert.doesNotMatch(prompt, /atlas|birch|cedar/i);
    assert.doesNotMatch(JSON.stringify(publicTaskRun(last, { includeTrace: true })), /practice|recovery/i);
  }
});

test('an earlier cue suppresses the same failed checks, not a new failure with the same total', () => {
  for (const [output, fresh] of [['BIRCH', false], ['atlas', true], ['atlas birch cedar', true], ['birch cedar', true]]) {
    const { submit, offer } = practiceHistory({ checks });
    submit('one', 'birch');
    const offered = submit('two', 'atlas birch');
    assert.equal(offer().run.id, offered.id);
    offered.practiceOfferedAt = scope.at;
    submit('three', output);
    submit('four', 'atlas birch');
    assert.equal(Boolean(offer()), fresh);
  }
});

test('different events and interrupted or replaced attempts cannot establish a recurrence', () => {
  const event = { kind: 'webhook', eventId: 'a', payloadHash: 'a'.repeat(64) };
  const { submit, state, offer } = practiceHistory({ checks });
  const first = submit('first', 'birch', { ...event, eventId: 'b' });
  submit('second', 'birch', event);
  submit('third', 'atlas birch', event);
  assert.doesNotMatch(offer().prompt, /Both preceding attempts/);
  state.taskRuns.splice(2, 0, { ...first, id: 'stopped', status: 'cancelled' });
  assert.doesNotMatch(offer().prompt, /Both preceding attempts/);
  state.taskRuns.splice(1, 1);
  assert.equal(offer(), undefined);
});

test('an offer for one webhook input cannot suppress a different input with the same failure', () => {
  const { submit, offer } = practiceHistory({ checks });
  const event = { kind: 'webhook', eventId: 'first', payloadHash: 'a'.repeat(64) };
  submit('one', 'birch', event);
  submit('two', 'atlas birch', event).practiceOfferedAt = scope.at;
  const other = { ...event, eventId: 'second' };
  submit('three', 'birch', other);
  submit('four', 'atlas birch', other);
  assert.equal(offer().run.id, 'four');
  const malformed = { ...other, payloadHash: 'not-a-digest' };
  submit('five', 'birch', malformed);
  submit('six', 'atlas birch', malformed);
  assert.equal(offer(), undefined);
});

test('changing either submission invalidates practice even when the same checks still pass or fail', () => {
  const { submit, task, offer } = practiceHistory({ checks });
  const first = submit('first', 'birch');
  const second = submit('second', 'atlas birch');
  assert.equal(offer().run.id, second.id);
  first.output = 'other birch';
  assert.equal(offer(), undefined);
  first.output = 'birch';
  second.output = task.lastOutput = 'different atlas birch';
  assert.equal(offer(), undefined);
  second.output = 'atlas birch';
  assert.equal(offer(), undefined);
  task.lastOutput = second.output;
  delete first.practiceEvidence;
  assert.equal(offer(), undefined);
});

test('a review recovery requires the recorded reviewer and latest completed verdict on unchanged work', () => {
  const { submit, review, state, offer } = practiceHistory({ kind: 'assignment', checks });
  submit('first', 'atlas birch');
  review('needs_changes');
  const second = submit('second', 'revised atlas birch');
  const verified = review('verified');
  assert.equal(offer().run.id, second.id);
  assert.doesNotMatch(offer().prompt, /Private review|atlas|birch|cedar/);
  for (const patch of [{ status: 'failed' }, { agentId: 'other' }, { output: 'VERDICT: NEEDS_CHANGES\nREVIEW: stale' }]) {
    state.taskRuns[0] = { ...verified, ...patch };
    assert.equal(offer(), undefined);
  }
  state.taskRuns[0] = verified;
  state.taskRuns.unshift({ ...verified, id: 'newer' });
  assert.equal(offer(), undefined);
  state.taskRuns.splice(0, 2);
  assert.equal(offer(), undefined);
});

test('practice never selects a revision target from a tie or a single incidental term', () => {
  for (const query of ['Editorial review and delivery review', 'Editorial']) {
    const { submit, task, state, offer } = practiceHistory({ checks });
    task.name = query;
    state.agentSkills = ['Editorial review', 'Delivery review'].map(name =>
      createAgentSkill({ name, whenToUse: 'Before delivering copy',
        procedure: 'Check the source.', successCheck: 'Copy agrees with the source.' }, scope));
    submit('one', 'birch');
    submit('two', 'atlas birch');
    assert.match(offer().prompt, /Skip skill changes/);
    assert.doesNotMatch(offer().prompt, /skills\.revise|skill-revise/);
  }
});

test('practice binds to the same confirmed skill across attempts, edits, retirement and restoration', () => {
  const { submit, task, state, offer } = practiceHistory({ checks });
  task.name = 'Editorial review';
  const skill = createAgentSkill({ name: task.name, whenToUse: 'Before delivering copy',
    procedure: 'Check the source.', successCheck: 'Copy agrees with the source.' }, scope);
  const edit = patch => reviseAgentSkill(skill, patch, { ...scope, expectedRevision: 1 });
  state.agentSkills = [skill];
  submit('one', 'birch');
  submit('two', 'atlas birch');
  assert.ok(offer().prompt.includes(skill.id + ' at revision 1'));
  for (const replacement of [[], [edit({ status: 'retired' })], [edit({ name: 'Photo caption' })],
    [edit({ procedure: 'Review the copy.' })], [{ ...skill, revisions: [{ ...skill.revisions[0], by: 'owner:other' }] }]]) {
    state.agentSkills = replacement;
    assert.equal(offer(), undefined);
  }
  state.agentSkills = [skill];
  submit('three', 'atlas');
  state.agentSkills = [edit({ procedure: 'Review the copy.' })];
  submit('four', 'atlas birch');
  assert.equal(offer(), undefined);
  submit('five', 'atlas');
  submit('six', 'atlas birch');
  assert.ok(offer().prompt.includes(skill.id + ' at revision 2'));
});

test('a recovery without a match cannot target a newly imported skill or an unreadable history', () => {
  const { submit, task, state, agent, offer } = practiceHistory({ checks });
  task.name = 'Editorial review';
  submit('one', 'birch');
  submit('two', 'atlas birch');
  assert.match(offer().prompt, /Skip skill changes/);
  assert.doesNotMatch(offer().prompt, /skills\.revise|skill-revise/);
  const skill = createAgentSkill({ name: task.name, whenToUse: 'Before delivering copy',
    procedure: 'Check the source.', successCheck: 'Copy agrees with the source.' }, scope);
  state.agentSkills = [skill];
  assert.equal(offer(), undefined);
  state.agentSkills = [{ ...skill, revisions: [] }];
  assert.equal(practiceKey(task, agent, null, state), '');
  assert.equal(offer(), undefined);
});

test('private practice stays with the same task, project folder, chat project and audience', () => {
  for (const kind of ['automation', 'assignment']) {
    const { submit, task, agent, state, review, offer } = practiceHistory({ kind, checks });
    const room = { id: 'room', memoryProjectId: 'private-project', agentIds: ['writer', 'second'] };
    state.rooms = [room, { ...room, id: 'other' }];
    const assignment = kind === 'assignment';
    const roomField = assignment ? 'originRoomId' : 'deliveryRoomId';
    task[roomField] = room.id;
    if (assignment) task.originProjectId = room.memoryProjectId;
    agent.projectReadFolder = 'Private work';
    submit('one', 'birch');
    if (assignment) review('needs_changes');
    submit('two', 'atlas birch');
    if (assignment) review('verified');
    assert.doesNotMatch(offer().prompt, /private-project|Private work/);
    room.agentIds.reverse();
    assert.ok(offer());
    for (const [object, field, replacement] of [[room, 'archived', true], [room, 'memoryProjectId', 'new'],
      [room, 'agentIds', ['writer', 'different']], [room, 'agentIds', ['second']], [task, roomField, 'other'],
      [task, 'goalId', 'unrelated'], [task, 'createdAt', scope.at], [task, 'startConversations', true],
      [agent, 'projectReadFolder', 'Another project']]) {
      const original = object[field];
      object[field] = replacement;
      assert.equal(offer(), undefined, field);
      object[field] = original;
    }
    assert.ok(offer());
  }
});

test('a different author or a change of continuity cannot be skipped over to recover an old attempt', () => {
  const { submit, agent, state, offer } = practiceHistory({ checks });
  submit('first', 'birch');
  submit('second', 'atlas birch');
  assert.ok(offer());
  const other = { taskId: 'task', agentId: 'other', id: 'newer', status: 'failed' };
  state.taskRuns.unshift(other);
  assert.equal(offer(), undefined);
  state.taskRuns.shift();
  state.taskRuns.splice(1, 0, other);
  assert.equal(offer(), undefined);
  state.taskRuns.splice(1, 1);
  agent.continuityLineage.generation = 1;
  assert.equal(offer(), undefined);
});

test('practice requires independent review of each submission in order, including a corrected check failure', () => {
  for (const first of ['atlas birch', 'birch']) {
    const { submit, review, task, state, reviewer, offer } = practiceHistory({ kind: 'assignment', checks });
    submit('first', first);
    const declined = review('needs_changes');
    submit('second', 'updated atlas birch');
    const accepted = review('verified');
    assert.ok(offer());
    for (const [item, key, value] of [[declined, 'agentId', 'other'], [declined, 'status', 'failed'],
      [declined, 'sourceRunId', 'second'], [declined, 'output', accepted.output], [declined, 'id', accepted.id],
      [accepted, 'sourceRunId', 'first'], [accepted, 'output', 'VERDICT: VERIFIED\nREVIEW: Changed'],
      [task.review, 'runId', undefined], [reviewer.continuityLineage, 'activityState', 'suspended'],
      [reviewer.continuityLineage, 'id', 'replacement']]) {
      const original = item[key];
      item[key] = value;
      assert.equal(offer(), undefined, key);
      item[key] = original;
    }
    state.taskRuns.splice(2, 1);
    assert.equal(offer(), undefined);
    state.taskRuns.push(declined);
    assert.equal(offer(), undefined);
    state.taskRuns = [state.taskRuns[1], accepted, declined, state.taskRuns[2]];
    assert.equal(offer(), undefined);
  }
});

test('self-review cannot establish an independent practice lesson, even without another agent', () => {
  const { submit, task, review, state, offer } = practiceHistory({ kind: 'assignment' });
  task.reviewerAgentId = task.agentId;
  state.agents.pop();
  submit('first', 'Draft');
  review('needs_changes');
  submit('second', 'Revised draft');
  review('verified');
  assert.equal(offer(), undefined);
});

test('legacy review summaries still require distinct agents and cannot override contradictory review history', () => {
  const { submit, task, review, state, offer } = practiceHistory({ kind: 'assignment', legacy: true });
  const first = submit('first', 'Draft');
  review('needs_changes');
  const second = submit('second', 'Revised draft');
  const accepted = review('verified');
  delete task.review.runId;
  state.taskRuns = [second, first];
  assert.ok(offer());
  state.taskRuns.unshift({ ...accepted, status: 'failed' });
  assert.equal(offer(), undefined);
});
