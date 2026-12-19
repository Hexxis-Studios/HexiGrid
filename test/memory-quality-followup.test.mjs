import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { normalizeEntry } from '../public/dated-memory-history.mjs';
import { DatedMemoryStore } from '../lib/dated-memory.mjs';
import { verifyLocalEmbeddingInstall } from '../lib/local-embeddings.mjs';
import { LocalMemoryRag } from '../lib/local-memory-rag.mjs';
import { buildMemoryTurnContext } from '../lib/memory-turn-context.mjs';
import { canonicalCurrentOwnerMemories, createOwnerMemory, ownerMemoryPrompt, reviseOwnerMemory } from '../lib/owner-memory.mjs';

const agentId = 'agent-qa';
const lineageId = 'lineage-12121212-1212-4212-8212-121212121212';
const scope = { projectId: 'studio', topicId: 'calendar' };
const at = '2026-12-01T08:00:00.000Z';
const query = 'When is the mosaic handoff?';
const answer = 'Mosaic handoff happens Friday.';

async function localStore(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'hexigrid-memory-quality-followup-'));
  let store, rag;
  async function reopen() {
    await rag?.close();
    store = new DatedMemoryStore({ root: path.join(root, 'logs') });
    rag = new LocalMemoryRag({ root: path.join(root, 'index'), store });
    return { store, rag, turn, reopen };
  }
  t.after(async () => {
    await rag.close();
    await rm(root, { recursive: true, force: true });
  });
  const turn = (latestMessage, options) => buildMemoryTurnContext({
    store, rag, lineageId, agentId, scope, latestMessage, now: Date.parse(at), ...options
  });
  return reopen();
}

test('reopened conditional facts match their current circumstances without leaking private evidence or unrelated notes', async t => {
  const { store, reopen } = await localStore(t);
  const add = (text, condition, options) => store.append({ lineageId, agentId, contextScope: scope, createdAt: at,
    text, status: 'conditional', valid_while: condition, ...options });
  const initial = await add('Pack the blue thermos.', 'Only while snowshoeing.', { evidence_excerpt: 'Private notebook.' });
  const id = initial.entry.id;
  const valid_while = 'Only while kayaking at dawn.';
  await store.appendRevision({ lineageId, id, expectedRevision: 0, createdAt: '2026-12-01T08:01:00.000Z',
    by: 'owner:qa', why: 'Private journal.', changes: { valid_while, text: 'Pack the amber flask.' } });
  await add('Outside topic.', valid_while, { contextScope: { ...scope, topicId: 'other' } });
  await add('Outside agent.', valid_while, { agentId: 'agent-other' });
  await add('Expired.', valid_while, { valid_until: at });
  for (let i = 0; i < 8; i++) await add(`We should file the invoice for desk ${i}.`, 'Only while reorganizing.');
  const { turn, rag } = await reopen();
  const now = Date.parse('2026-12-02T12:00:00.000Z');
  const current = await turn('What should we bring if kayaking?', { now });
  const switched = await turn('What should we bring if camping?', { now });
  t.diagnostic(`condition and topic switch, facts/UTF-8 bytes ${[current, switched].map(r => [r.factCount, Buffer.byteLength(r.text)].join('/')).join(', ')}`);
  assert.deepEqual(current.selectedFactIds, [id]);
  const row = JSON.parse(current.text.split('\n').find(line => line.startsWith('{')));
  assert.equal(row.valid_while, valid_while);
  assert.equal(row.text, 'Pack the amber flask.');
  assert.match(row.warning, /CONDITIONAL/);
  assert.doesNotMatch(current.text, /snowshoeing|thermos|Private|Outside|invoice|Expired/);
  assert.equal(switched.text, '');
  for (const term of ['snowshoeing', 'notebook', 'journal', 'What should we do?']) assert.equal((await turn(term, { now })).text, '');
  const past = await turn('snowshoeing', { asOf: at });
  assert.match(past.text, /blue thermos/);
  assert.doesNotMatch(past.text, /kayaking|amber flask/);
  assert.deepEqual(await rag.semanticSearch({ lineageId, query: 'kayaking' }), [], 'literal search still only ranks fact text');
});

test('a long revised creative brief retains the matching passage, its condition and the final correction', async t => {
  const { store, reopen } = await localStore(t);
  const valid_while = 'Only in the courtyard edition.';
  const brief = material => 'Atelier lighting notes. ' + 'Lamp bases are brass. '.repeat(130) +
    `The café skylight must use ${material}. ` + '🪴 [Planters] flank the doorway. '.repeat(115) +
    'Final change: keep the trim matte.';
  const original = await store.append({ lineageId, agentId, contextScope: scope, createdAt: at, status: 'conditional',
    valid_while, text: brief('indigo cotton'), evidence_excerpt: 'Private design proof.' });
  await store.appendRevision({ lineageId, id: original.entry.id, expectedRevision: 0,
    createdAt: '2026-12-01T08:02:00.000Z', by: 'owner:qa', why: 'Updated fabric.', changes: { text: brief('cobalt silk') } });
  const { turn } = await reopen();
  for (const maxFactBytes of [760, 4096]) {
    const result = await turn('What fabric frames the cafe skylight?', { maxFactBytes });
    t.diagnostic(`creative brief at ${maxFactBytes} bytes: answer ${result.text.includes('cobalt silk')}, correction ${result.text.includes('trim matte')}`);
    assert.deepEqual(result.selectedFactIds, [original.entry.id]);
    const row = JSON.parse(result.text.split('\n').find(line => line.startsWith('{')));
    assert.equal(row.valid_while, valid_while);
    assert.equal(row.text_truncated, true);
    assert.match(row.text, /^Atelier lighting/);
    assert.ok(row.text.includes('The café skylight must use cobalt silk.'));
    assert.match(row.text, /keep the trim matte\.$/);
    assert.doesNotMatch(result.text, /�|indigo|Private|\[Planters\]/);
    assert.ok(Buffer.byteLength(result.text.split('\n').slice(1, -1).join('\n')) <= maxFactBytes);
  }
  const past = await turn('cafe skylight', { asOf: at, maxFactBytes: 800 });
  assert.match(past.text, /indigo cotton/);
  assert.doesNotMatch(past.text, /cobalt silk/);
});

test('automatic recall excludes filler-only matches without changing explicit literal searches', async t => {
  const { store, rag, turn } = await localStore(t);
  const add = (text, changes) => store.append({ lineageId, agentId, contextScope: scope, createdAt: at, text, ...changes });
  const target = await add(answer, { importance: 0.1 });
  for (let i = 0; i < 10; i++) await add(`The lamp is numbered ${i}.`, { importance: 1 });
  await add('Mosaic handoff private.', { contextScope: { ...scope, topicId: 'private' } });
  const result = await turn(query);
  const switched = await turn('What is the albatross schedule?');
  t.diagnostic(`target ${result.text.includes(answer)}, ${result.factCount} facts / ${Buffer.byteLength(result.text)} bytes, unrelated topic ${switched.factCount} facts / ${Buffer.byteLength(switched.text)} bytes`);
  assert.deepEqual(result.selectedFactIds, [target.entry.id]);
  assert.equal(switched.text, '');
  assert.equal((await turn('What is it?')).text, '');
  assert.equal((await turn('What is it?', { currentTask: 'Mosaic handoff' })).factCount, 1);
  assert.equal((await rag.semanticSearch({ lineageId, query: 'the', limit: 1 })).length, 1);
});

test('the scoped candidate budget keeps rare task terms beyond 2,000 higher-priority records', async t => {
  const { store, turn } = await localStore(t);
  const entry = (text, options) => normalizeEntry({ agentId, text, contextScope: scope, ...options },
    { lineageId, date: at.slice(0, 10), now: at });
  const target = entry(answer, { importance: 0.1 });
  const conditional = entry('Switch to the indoor layout.', { importance: 0.1, status: 'conditional',
    valid_while: 'Only during the solstice workshop.' });
  const identity = entry('Use brief replies.', { identityAnchor: true });
  const history = [
    identity,
    ...Array.from({ length: 2000 }, (_, i) => entry(`Mosaic routine note ${i}.`, { importance: 1 })),
    target, conditional,
    entry('Mosaic handoff hidden.', { contextScope: { ...scope, topicId: 'private' } }),
    entry('Mosaic handoff unrelated.', { agentId: 'another-agent' }),
    entry('Mosaic handoff expired.', { valid_until: at })
  ];
  await store.applySyncHistory({ lineageId, before: [], history, assertAuthorized() {} });
  const result = await turn(query, { maxFacts: 1 });
  t.diagnostic(`large scope target ${result.text.includes(answer)}, ${result.identityCount} identity, ${result.factCount} fact`);
  assert.deepEqual(result.selectedFactIds, [identity.id, target.id]);
  assert.doesNotMatch(result.text, /hidden|unrelated|expired/);
  const special = await turn('solstice workshop', { maxFacts: 1 });
  assert.deepEqual(special.selectedFactIds, [identity.id, conditional.id]);
  assert.match(special.text, /Only during the solstice workshop/);
});

test('installed local embeddings retain a paraphrase and omit weak matches after a topic switch', async t => {
  if (!(await verifyLocalEmbeddingInstall()).ok) return t.skip('The optional pinned local embedding model is not installed.');
  const { store, rag, turn } = await localStore(t);
  const notes = [answer, 'The lamp is numbered 1.', 'The balcony is newly painted.',
    'The delivery van needs a tire change on Monday.', 'Orchids need a weekly soak.',
    'The kitchen is blue.', 'Mira favors chamomile before bedtime.', 'John likes espresso in the morning.',
    'The dentist appointment is next Thursday.', 'The garage parking spot is C14.'];
  for (const text of notes) await store.append({ lineageId, agentId, contextScope: scope, createdAt: at, text });
  const day = at.slice(0, 10);
  assert.equal((await rag.indexRange({ lineageId, from: day, to: day })).indexed, notes.length);
  const paraphrase = 'When should the wheels on the truck be replaced?';
  const exact = await turn(query);
  const related = await turn(paraphrase);
  const unrelated = await turn('Describe planetary orbits.');
  t.diagnostic(`hybrid [direct, paraphrase, unrelated] records and bytes: ${[exact, related, unrelated].map(r => [r.factCount, Buffer.byteLength(r.text)].join('/')).join(', ')}`);
  assert.equal(exact.factCount, 1);
  assert.match(exact.text, /Mosaic handoff/);
  assert.equal(related.factCount, 1);
  assert.match(related.text, /delivery van/);
  assert.equal(unrelated.text, '');
  const cases = [
    [paraphrase, [3]], ['Describe planetary orbits.', []], ['Where is the lunar telescope?', []],
    ['What color is the kitchen?', [5]], ['orchids', [4]], ['the garage parking spot', [9]],
    ['Mira chamomile bedtime', [6]], ['Who likes espresso?', [7]], ['the dentist appointment', [8]],
    ['volcanic basalt', []], ['quantum computing', []], ['balcony', [2]],
    ['Where do I park my car?', [9]], ['How often should I water the flowers?', [4]],
    ['Which herbal tea does Mira drink?', [6]]
  ];
  const results = [];
  for (const [search] of cases) {
    const rows = await rag.semanticSearch({ lineageId, query:search, limit:10 });
    results.push(rows.map(row => notes.indexOf(row.text)));
  }
  t.diagnostic('Explicit retrieval result counts: ' + results.map(rows => rows.length).join(','));
  assert.deepEqual(results, cases.map(([,expected]) => expected));
});

test('older owner notes compete on relevance before the page cap, with active standing and agent isolation', t => {
  const target = createOwnerMemory({ content: answer, importance: 1 }, { agentId, at });
  const notes = [
    ...Array.from({ length: 120 }, (_, i) => createOwnerMemory({ content: `The lamp is numbered ${i}.`, importance: 5 }, { agentId, at })),
    target,
    createOwnerMemory({ content: 'Mosaic handoff retired.', status: 'superseded' }, { agentId, at }),
    createOwnerMemory({ content: 'Mosaic handoff private.' }, { agentId: 'other-agent', at })
  ];
  const regular = canonicalCurrentOwnerMemories(notes, { agentId });
  assert.equal(regular.length, 100);
  assert.ok(!regular.some(note => note.id === target.id));
  const page = canonicalCurrentOwnerMemories(notes, { agentId, query });
  const selected = [];
  const prompt = ownerMemoryPrompt(page, { query, onSelected: id => selected.push(id) });
  t.diagnostic(`owner target ${prompt.includes(answer)}, ${selected.length} notes / ${Buffer.byteLength(prompt)} bytes`);
  assert.deepEqual(selected, [target.id]);
  assert.ok(page.length <= 100);
  assert.doesNotMatch(prompt, /retired|private|lamp/);
  assert.deepEqual(canonicalCurrentOwnerMemories(notes, { agentId }), regular);
});

test('a turn without a usable subject never falls back to unrelated owner notes', () => {
  const notes = [createOwnerMemory({ content: answer }, { agentId, at })];
  assert.match(ownerMemoryPrompt(notes), /Mosaic handoff/);
  for (const query of ['', '???', 'What is it?', 'Can you tell me?']) {
    const selected = [];
    const prompt = ownerMemoryPrompt(notes, { query, onSelected: id => selected.push(id) });
    assert.deepEqual(selected, []);
    assert.doesNotMatch(prompt, /Mosaic handoff/);
    assert.match(prompt, /Omitted 1/);
  }
});

async function browserPrompt() {
  const context = { window: {} };
  for (const file of ['agent-runtime-context.js', 'on-device-chat.js']) {
    runInNewContext(await readFile(new URL('../public/' + file, import.meta.url), 'utf8'), context);
  }
  return (memories, query) => context.window.HexiGridBrowserChat.browserAgentMessages({ agent: { id: agentId },
    room: { messages: [{ role: 'user', content: 'Please continue' }] }, settings: {}, memories,
    memoryContext: { relevanceQuery: query } })[0].content;
}

test('host and on-device owner notes match conditions without ranking filler alone', async () => {
  const browser = await browserPrompt();
  const note = createOwnerMemory({ content: 'We should pack the flask if possible.', status: 'conditional',
    valid_while: 'Only while kayaking.' }, { agentId, at });
  for (const render of [(memories, query) => ownerMemoryPrompt(memories, { query }), browser]) {
    assert.match(render([note], 'What should we bring if kayaking?'), /Only while kayaking/);
    for (const query of ['What should we do?', 'What if camping?', 'What about only while camping?']) {
      assert.ok(!render([note], query).includes(note.id), query);
    }
  }
});

test('host and on-device notes agree on subjectless turns, names, punctuation and misspellings', async () => {
  const browser = await browserPrompt();
  const memories = ['Zoë O’Malley likes rosemary.', 'Sofía likes lavender.', '李明喜欢茉莉花。', 'Will likes sage.',
    'Maria likes mint.', 'Marta likes basil.']
    .map(content => createOwnerMemory({ content }, { agentId, at }));
  for (const [query, expected] of [['Who is Zoe O\'Malley?', 0], ['Sofia?', 1], ['李明？', 2],
    ['What did Will say?', 3], ['rosmary', 0], ['Who is Maria?', 4], ['Marta?', 5],
    ['What is it?', -1], ['', -1], ['???', -1]]) {
    const ids = expected < 0 ? [] : [memories[expected].id];
    for (const prompt of [ownerMemoryPrompt(memories, { query }), browser(memories, query)]) {
      assert.deepEqual(memories.filter(note => prompt.includes(note.id)).map(note => note.id), ids, query);
    }
  }
  assert.match(browser(memories, 'Zoë ' + 'word '.repeat(1100)), /rosemary/);
});

test('only current owner corrections contribute retrieval terms, excluding private explanations and previous versions', async () => {
  const browser = await browserPrompt();
  const original = createOwnerMemory({ content: 'The pattern is triangular.', evidence_excerpt: 'Private photograph.' }, { agentId, at });
  const correct = verify_by => reviseOwnerMemory(original, { content: 'The pattern is hexagonal.', verify_by },
    { by: 'owner:qa', why: 'Private notebook.', expectedNextBehavior: 'Use calipers when checking fit.' });
  const current = correct('');
  const latest = reviseOwnerMemory(current, { content: 'The pattern is circular.' }, { why: 'New design.' });
  const expired = correct('2020-01-01');
  for (const render of [(memories, query) => ownerMemoryPrompt(memories, { query }), browser]) {
    const prompt = render([current], 'calipers');
    assert.match(prompt, /Use calipers/);
    assert.match(prompt, /hexagonal/);
    assert.doesNotMatch(prompt, /Private|triangular/);
    for (const term of ['photograph', 'notebook', 'triangular']) assert.ok(!render([current], term).includes(current.id));
    for (const note of [latest, expired]) assert.ok(!render([note], 'calipers').includes(note.id));
  }
});
