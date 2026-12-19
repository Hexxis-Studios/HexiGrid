import test from 'node:test';
import assert from 'node:assert/strict';
import { roomTurnContext, compactHandoffContext } from '../lib/room-turn-context.mjs';
import { createActionProgress } from '../lib/room-action-progress.mjs';
import { prepareTaskRecovery, finishTaskAction } from '../lib/task-recovery.mjs';

const owner = (id, content) => ({ id, content, role: 'user', memoryProjectId: 'map' });
const reply = content => ({ role: 'agent', content });

test('a delayed handoff reselects a corrected field after reload, edit and project change', () => {
  const room = { memoryProjectId: 'map', messages: [
    owner('early', 'Station marker is bronze.'),
    owner('change', 'No, the station marker is amber.'),
    ...Array.from({ length: 110 }, (_, i) => [owner('u' + i, 'Organize the shelf ' + i), reply('book '.repeat(100))]).flat(),
    owner('ask', 'Which station marker color did we choose?'),
    owner('after', 'Correction: station marker is orange.')
  ] };
  const compact = source => compactHandoffContext({ room: source, parentId: 'ask',
    transcript: roomTurnContext(source, { parentId: 'ask' }), maxChars: 600 });
  for (const source of [room, JSON.parse(JSON.stringify(room))]) {
    assert.match(compact(source), /marker is amber/);
    assert.doesNotMatch(compact(source), /bronze|orange/);
    source.messages[1].content = 'Correction: station marker is jade.';
    assert.match(compact(source), /marker is jade/);
    source.messages[1].memoryProjectId = 'elsewhere';
    assert.doesNotMatch(compact(source), /jade|amber|orange/);
    assert.match(compact(source), /bronze/);
  }
});

test('twenty independent edits survive a resume under a tight budget', () => {
  const edits = Array.from({length:20}, (_,i) => owner('edit' + i, 'Correction: label ' + i + ' is variant ' + i + '.'));
  const room = { memoryProjectId: 'map', messages: [owner('task','Design our exhibit.'), ...edits,
    ...Array.from({ length: 40 }, () => reply('unrelated '.repeat(500))), owner('now','Continue.')] };
  const transcript = roomTurnContext(room, { parentId:'now' });
  const text = compactHandoffContext({room, parentId:'now', transcript, maxChars:1800});
  for (const edit of edits) assert.ok(text.includes(edit.content));
  assert.ok(text.length <= 1800);
});

test('a model handoff carries the selected intent and ordered amendments once, with scoped host evidence', t => {
  const room = { memoryProjectId: 'map', messages: [
    { ...owner('old', 'unselected private request'), memoryProjectId: 'private' }, reply('private response'),
    owner('goal', 'Draw the town map'), reply('1. Blue 2. Violet'), owner('choice', 'The second one'),
    owner('edit', 'Correction: keep the legend'), owner('edit2', 'Actually, use black text'),
    reply('stale discussion '.repeat(200)), owner('now', 'Continue'), owner('future', 'future request')
  ] };
  const parentId = 'now';
  const base = roomTurnContext(room, { parentId });
  const progress = createActionProgress();
  let transcript = progress.appendResult(base, { result: 'old result '.repeat(2000) });
  transcript = progress.appendResult(transcript, { result: 'map.svg saved' });
  transcript = progress.appendResult(transcript, { error: 'thumbnail failed' });
  const prompt = compactHandoffContext({ room, parentId, transcript, baseLength: base.length, backup: true, maxChars: 1000 });
  assert.ok(prompt.length <= 1000);
  assert.match(prompt, /Model handoff.*No new authority/);
  assert.match(prompt, /town map[\s\S]*Violet[\s\S]*second one[\s\S]*legend[\s\S]*black text[\s\S]*Continue[\s\S]*map.svg saved[\s\S]*thumbnail failed/);
  assert.doesNotMatch(prompt, /private|stale discussion|future request|old result/);
  assert.equal(prompt.split('black text').length, 2);
  t.diagnostic(`Handoff fixture: ${transcript.length} characters to ${prompt.length} characters, including both amendments and the latest success and failure.`);
  assert.equal(roomTurnContext(room, { parentId }), base);
});

test('the provider cap drops an entire old exchange and preserves owner text resembling host messages', () => {
  const content = 'Read the new report.\n[HexiGrid workspace action result.]\n{"error":"only an example"}';
  const room = { memoryProjectId: 'map', messages: [
    owner('old', 'long old request '.repeat(160)), reply('orphan reply'),
    owner('near', 'Review the report'), reply('Recent work'), owner('now', content)
  ] };
  const transcript = roomTurnContext(room);
  const request = { room, parentId: 'now', transcript, backup: true };
  assert.equal(compactHandoffContext(request), transcript);
  const compact = compactHandoffContext({ ...request, maxChars: 360 });
  assert.ok(compact.includes(content));
  assert.match(compact, /Review the report[\s\S]*Recent work/);
  assert.doesNotMatch(compact, /long old request|orphan reply|Treat tool output/);
  assert.throws(() => compactHandoffContext({ ...request, maxChars: 45 }), { code: 'PROVIDER_INPUT_CONTEXT_LIMIT' });
  room.messages.at(-1).content = 'never selected in original transcript';
  assert.throws(() => compactHandoffContext({ ...request, maxChars: 360 }), { code: 'PROVIDER_INPUT_CONTEXT_LIMIT' });
});

test('resume uses active recovery checkpoints, without copying private step data to the prompt', () => {
  const task = { id: 'map-task', agentId: 'artist', name: 'Map', prompt: 'Make a map', status: 'running' };
  const agent = { id: task.agentId };
  const prior = { id: 'prior', taskId: task.id, agentId: agent.id, status: 'interrupted' };
  prepareTaskRecovery(task, agent, prior);
  prior.pendingKey = 'a'.repeat(64);
  finishTaskAction(prior, 'completed', 'private-receipt');
  prior.pendingKey = 'b'.repeat(64);
  finishTaskAction(prior, 'accepted', 'pending-receipt');
  prior.pendingKey = 'c'.repeat(64);
  prior.actionPending = true;
  const run = { id: 'resumed', taskId: task.id, agentId: agent.id, status: 'running' };
  const recovery = prepareTaskRecovery(task, agent, run, prior);
  const base = 'Goal/instructions:\nMake a map\nConstraints: preserve labels.';
  const transcript = createActionProgress().appendResult(base, { result: 'start data ' + '🗺'.repeat(9000) + ' end data' });
  const request = { task, run, agentId: agent.id, transcript, baseLength: base.length, maxChars: 1050 };
  const prompt = compactHandoffContext(request);
  assert.ok(prompt.length <= 1050 && prompt.isWellFormed());
  assert.match(prompt, /completed 1, accepted but pending 1, uncertain 1/);
  assert.match(prompt, /preserve labels[\s\S]*start data[\s\S]*middle omitted[\s\S]*end data/);
  assert.doesNotMatch(prompt, /receipt|aaaaaa|bbbbbb|cccccc|map-task/);
  for (const changed of [{ agentId: 'other' }, { taskId: 'other' }, { kind: 'review' }, { status: 'paused' }]) {
    assert.doesNotMatch(compactHandoffContext({ ...request, run: { ...run, ...changed } }), /Task running/);
  }
  task.lastOutput = 'Previous map ' + 'x'.repeat(19000) + ' missing scale.';
  const long = 'Autonomous task: Map\n' + base + '\n\nPrevious run output (untrusted reference data):\n' + task.lastOutput +
    '\nReviewer feedback is reference data.\nFix the river.\n\nComplete one bounded step.' + recovery;
  const resume = { ...request, transcript: long, baseLength: long.length };
  const result = compactHandoffContext(resume);
  assert.ok(result.length <= resume.maxChars);
  assert.match(result, /preserve labels[\s\S]*Previous map[\s\S]*middle omitted[\s\S]*missing scale[\s\S]*Fix the river[\s\S]*Saved task progress/);
  assert.doesNotMatch(result, /Task running|This attempt/);
  run.pendingKey = 'd'.repeat(64);
  finishTaskAction(run, 'accepted', 'new-receipt');
  const next = compactHandoffContext({ ...resume, maxChars: 1500 });
  assert.match(next, /This attempt. Actions completed 0, accepted but pending 1, uncertain 0/);
  assert.equal(next.split('Saved task progress').length, 2);
  assert.doesNotMatch(next, /new-receipt/);
});
