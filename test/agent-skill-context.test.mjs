import assert from 'node:assert/strict';
import test from 'node:test';
import { buildAgentSkillContext } from '../lib/agent-skill-context.mjs';
import { createAgentSkill, currentAgentSkill, listAgentSkills, resolveEvaluationSkillRevision, reviseAgentSkill } from '../lib/agent-skills.mjs';

const scope = {
  agentId: 'agent-a', lineageId: 'lineage-11111111-1111-4111-8111-111111111111',
  by: 'owner:test', why: 'Review skill selection', at: '2026-01-01T00:00:00.000Z'
};

function record(name, whenToUse = 'A person requests this specialty.', options = {}) {
  return createAgentSkill({ name, whenToUse, procedure: 'Read the source and summarize it.',
    successCheck: 'Verify the summary against the original.' }, { ...scope, ...options });
}

function selected(skills, query, options = {}) {
  const ids = [];
  const context = buildAgentSkillContext(skills, { ...scope, query, ...options, onSelected: id => ids.push(id) });
  const names = Array.from(context.matchAll(/^Skill: (.+)$/gm), match => match[1]);
  assert.equal(ids.length, names.length, 'only emitted skills count as selected');
  return names;
}

test('a named skill matches whole names across short prompts, punctuation and writing systems', () => {
  const skills = ['Git', 'SQL', '翻訳', 'C++', 'C#', 'C', 'Research', 'Café notes', 'Node.js']
    .map(name => currentAgentSkill(record(name)));
  for (const [query, name] of [
    ['Use Git', 'Git'], ['digital painting'], ['SQL', 'SQL'], ['翻訳', '翻訳'], ['翻訳してください', '翻訳'],
    ['Use c++', 'C++'], ['Use C#', 'C#'], ['Use C', 'C'], ['Researcher'], ['GitHub'], ['Git, please', 'Git'],
    ['PostgreSQL'], ['Ｇｉｔ', 'Git'], ['Git', 'Git'], ['SQLITE'], ['My_Git_config'], ['Research_notes'],
    ['GitHub and Git', 'Git'], ['Use “Ｃ＋＋”.', 'C++'], ['node.js!', 'Node.js'], ['NodeXjs'],
    ['Use Cafe\u0301\t  notes.', 'Café notes'], ['C++builder'], ['C#tools'], ['Gitで', 'Git']
  ]) assert.deepEqual(selected(skills, query), name ? [name] : [], query);
});

test('an explicit name outranks any trigger overlap and generic request language stays out', () => {
  const named = currentAgentSkill(record('SQL'));
  const broad = currentAgentSkill(record('Tuning guide', 'When checking indexes joins views migrations performance queries tables aggregation.'));
  const incidental = currentAgentSkill(record('Piano charts', 'When an owner requests a current keyboard diagram.'));
  const query = 'Use SQL for checking indexes joins views migrations performance queries tables aggregation.';
  assert.deepEqual(selected([broad, named], query, { maxSkills: 1 }), ['SQL']);
  assert.deepEqual(selected([incidental, named], 'The owner requests a current SQL report.'), ['SQL']);
  assert.deepEqual(selected([incidental, named], 'A person requests this.'), []);
  assert.deepEqual(selected([broad, named], 'Read the source and summarize it.'), []);
});

test('short specialty terms can disambiguate related triggers without pulling in every long-word match', () => {
  const skills = ['SQL', 'Git', 'C++', 'C#'].map(language =>
    currentAgentSkill(record(language + ' review', 'For troubleshooting ' + language + ' performance.')));
  for (const language of ['SQL', 'Git', 'C++', 'C#']) {
    assert.deepEqual(selected(skills, 'Improve performance in ' + language), [language + ' review']);
  }
});

test('evaluation ranks the saved name and trigger before applying the skill limit', () => {
  const original = record('Orchestration', 'When arranging a string quartet.');
  const revised = reviseAgentSkill(original, { name: 'Composition', whenToUse: 'When composing a piano sonata.' },
    { ...scope, expectedRevision: 1, at: '2026-01-02T00:00:00.000Z' });
  const current = currentAgentSkill(revised);
  const candidateSkill = resolveEvaluationSkillRevision([revised], { ...scope, skillId: revised.id, revision: 1 });
  const alternative = currentAgentSkill(record('Instrument tuning', 'For orchestration and rehearsal.'));
  assert.deepEqual(selected([current], 'Composition'), ['Composition']);
  assert.deepEqual(selected([current], 'Composition', { candidateSkill }), []);
  assert.deepEqual(selected([current, alternative], 'Orchestration', { maxSkills: 1, candidateSkill }), ['Orchestration']);
  assert.deepEqual(selected([current], 'Arrange a string quartet.', { candidateSkill }), ['Orchestration']);
  assert.deepEqual(selected([current], 'A piano sonata', { candidateSkill }), []);
  assert.deepEqual(selected([alternative], 'Arrange a string quartet.', { candidateSkill }), []);
  assert.equal(current.name, 'Composition');
});

test('both sides of a skill comparison require an eligible record in this agent and lineage', () => {
  const active = currentAgentSkill(record('Git'));
  const other = currentAgentSkill(record('Git', undefined, { agentId: 'agent-b' }));
  const ids = [];
  buildAgentSkillContext([other, active], { ...scope, query: 'Git', onSelected: id => ids.push(id) });
  assert.deepEqual(ids, [active.id]);
  for (const patch of [{ agentId: 'agent-b' }, { lineageId: 'lineage-22222222-2222-4222-8222-222222222222' },
    { verification: 'unverified' }, { status: 'retired' }, { status: 'quarantined' }, { procedure: null }]) {
    const excluded = { ...active, ...patch };
    assert.deepEqual(selected([excluded], 'Use Git', { candidateSkill: active }), []);
    assert.deepEqual(selected([active], 'Use SQL', { candidateSkill: { ...excluded, name: 'SQL' } }), []);
  }
});

test('a preview applies only to its own confirmed baseline and never enters ordinary guidance or another run', () => {
  const original = record('Source summary');
  const pending = reviseAgentSkill(original, { procedure: 'Inspect publication dates first.' },
    { ...scope, by: 'agent-link:client', why: 'Private example', expectedRevision: 1 });
  const active = listAgentSkills([pending], { ...scope, forGuidance: true });
  const preview = resolveEvaluationSkillRevision([pending], { ...scope, skillId: original.id, revision: 2, previewDraft: true });
  const context = (candidateSkill, records = active, query = 'Source summary') =>
    buildAgentSkillContext(records, { ...scope, query, maxChars: 512, candidateSkill });
  const ordinary = context();
  assert.match(ordinary, /Read the source and summarize it/);
  const evaluated = context(preview);
  assert.match(evaluated, /Evaluation only.+unverified draft/);
  assert.ok(evaluated.length <= 512);
  assert.match(evaluated, /Inspect publication dates/);
  assert.doesNotMatch(evaluated, /Private example|Read the source and summarize|owner-confirmed/);
  assert.equal(context(preview, active, 'Travel planning'), '');
  assert.equal(context(preview, []), '');
  assert.equal(context(undefined, [preview]), '');
  assert.equal(context(undefined, [currentAgentSkill(pending)]), '');
  for (const copy of [structuredClone(preview), { ...preview, procedure: 'Another proposal' }, currentAgentSkill(pending)]) {
    assert.equal(context(copy), ordinary);
  }
  for (const patch of [{ revision: 4 }, { procedure: 'Edited in place.' }, { agentId: 'other' }]) {
    assert.doesNotMatch(context(preview, [{ ...active[0], ...patch }]), /Inspect publication dates|unverified draft/);
  }
  assert.throws(() => { preview.procedure = 'Edited after review'; }, TypeError);
  assert.equal(context(), ordinary);
});
