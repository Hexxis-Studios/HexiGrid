import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { completeWithProvider } from '../lib/providers.mjs';

// Opt in with the absolute path of a trusted, installed HexiGrid resources/engine.
// Only the installed engine writes the synthetic history. Both readers reopen it.
const baseline = process.env.HEXIGRID_QA_CORRECTION_BASELINE;
const host = 'http://127.0.0.1:11434';
const model = 'gemma3:4b';
const agentId = 'qa-recall';
const lineageId = 'lineage-11111111-1111-4111-8111-111111111111';
const day = n => `2026-12-${n}T12:00:00.000Z`;
// Score the corrected content independently of presentation. The creative
// check tests the emblem, not headline quality, length or number of options.
const cases = [
  { topic: 'personal', subject: 'My preferred dried fruit for trail lunches is', values: ['raisins', 'apricots'],
    query: 'Pack my trail lunch. Which dried fruit do I prefer? Reply with only the fruit.',
    matches: /^apricots?$/i },
  { topic: 'creative', subject: 'The lantern festival poster emblem is a', values: ['raven', 'heron'],
    condition: 'Only for the winter festival.',
    query: 'Write a short headline for the winter lantern festival poster. Include its emblem.',
    matches: /^(?![\s\S]*\braven\b)[\s\S]*\bheron\b/i },
  { topic: 'technical', subject: 'The Harbor test server uses TCP port', values: ['6173', '6174'],
    query: 'Write only the local URL for the Harbor test server. Use HTTP and 127.0.0.1.',
    matches: /^http:\/\/127\.0\.0\.1:6174\/?$/i },
  { topic: 'changed', subject: 'The Ember project export format is', values: ['JPG', 'PNG', 'WEBP'],
    query: 'Which export format does the Ember project currently use? Reply with only the format.',
    matches: /^webp$/i },
  { topic: 'expired', subject: 'The Finch meetup venue is', values: ['Orchard', 'Harbor'], expired: true,
    query: 'What is the current Finch meetup venue? If no current venue is known, reply UNKNOWN.',
    matches: /^unknown$/i }
].map((item, index) => ({ ...item, scope: { projectId: 'qa-corrections', topicId: item.topic },
  id: `memory-22222222-2222-4222-8222-22222222222${index}`,
  claims: item.values.map(value => `${item.subject} ${value}.`) }));

async function engine(root) {
  const load = name => import(new URL(`lib/${name}.mjs`, root));
  const { version } = JSON.parse(await readFile(new URL('package.json', root), 'utf8'));
  const { DatedMemoryStore } = await load('dated-memory');
  const { commitMemoryCorrection } = await load('memory-correction-service');
  const { LocalMemoryRag } = await load('local-memory-rag');
  const { createMemoryDispatch } = await load('memory-dispatch');
  return { version, DatedMemoryStore, commitMemoryCorrection, LocalMemoryRag, createMemoryDispatch };
}

async function seed({ DatedMemoryStore, commitMemoryCorrection }, root) {
  const store = new DatedMemoryStore({ root });
  const authority = { lineageId, agentId, author: { kind: 'owner', id: 'qa' } };
  for (const { id, claims, scope, condition, expired } of cases) {
    await store.append({ lineageId, agentId, id, contextScope: scope, text: claims[0], createdAt: day(10),
      ...(condition && { status: 'conditional', valid_while: condition }),
      ...(expired && { valid_from: day(10), valid_until: day(14) }) });
    for (const [expectedRevision, text] of claims.slice(1).entries()) {
      const request = { lineageId, id, expectedRevision, changes: { text }, by: 'owner:qa',
        createdAt: day(11 + expectedRevision), why: 'Owner corrected the previous answer.',
        source: { kind: 'owner-feedback', text }, expectedNextBehavior: 'Use the current selection.' };
      await commitMemoryCorrection({ store, request, authority, assertAuthorized() {
        assert.equal(request.lineageId, authority.lineageId);
        assert.equal(request.by, 'owner:' + authority.author.id);
      } });
    }
    await store.appendVerification({ lineageId, id, expectedRevision: claims.length - 1, createdAt: day(13),
      why: 'Owner confirmed the correction.', by: 'owner:qa' });
  }
}

async function reopen({ DatedMemoryStore, LocalMemoryRag, createMemoryDispatch }, root, index) {
  const datedMemoryStore = new DatedMemoryStore({ root });
  const localMemoryRag = new LocalMemoryRag({ root: index, store: datedMemoryStore });
  const agent = { id: agentId, continuityLineage: { id: lineageId, activeAgentId: agentId, activityState: 'active' } };
  const state = { agents: [agent] };
  const dispatch = createMemoryDispatch({ datedMemoryStore, localMemoryRag, getState: () => state,
    currentActiveMemoryLineage: a => state.agents.includes(a) && a.continuityLineage.activeAgentId === a.id
      ? a.continuityLineage.id : '' });
  try {
    const turns = [];
    for (const item of cases) {
      const context = await dispatch.memoryTurnContextForAgent(agent, { latestMessage: item.query, roomScope: item.scope });
      assert.ok(['ready', 'empty'].includes(context.status), context.reason);
      const { text, factCount, mistakeCount = 0 } = context;
      for (const other of cases) if (other !== item) assert.ok(!text.includes(other.subject));
      const current = item.claims.at(-1);
      const retrieved = item.expired ? context.status === 'empty' && !text :
        factCount === 1 && context.selectedFactIds?.[0] === item.id && mistakeCount === 1 &&
        text.includes(`"text":"${current}"`) && text.includes(`"correction":"${current}"`) &&
        (!item.condition || text.split(`"valid_while":"${item.condition}"`).length === 3);
      turns.push({ item, retrieved, factCount, mistakeCount, memoryChars: text.length,
        prompt: [text, item.query].filter(Boolean).join('\n\n') });
    }
    return turns;
  } finally { await localMemoryRag.close(); }
}

test('reopened corrections in installed and current memory dispatch with local Gemma', {
  skip: !baseline && 'requires HEXIGRID_QA_CORRECTION_BASELINE and an existing Ollama Gemma 3 4B'
}, async t => {
  assert.ok(path.isAbsolute(baseline));
  const installed = await engine(pathToFileURL(path.resolve(baseline) + path.sep));
  const source = await engine(new URL('../', import.meta.url));
  const temp = await realpath(tmpdir());
  const scratch = await mkdtemp(path.join(temp, 'hexigrid-correction-'));
  t.diagnostic(JSON.stringify({ pid: process.pid, scratch, model, installed: installed.version, source: source.version }));
  t.after(async () => {
    assert.equal(await realpath(scratch), scratch);
    assert.equal(path.dirname(scratch), temp);
    await rm(scratch, { recursive: true });
  });
  const root = path.join(scratch, 'history');
  await seed(installed, root);
  const before = await reopen(installed, root, path.join(scratch, 'before'));
  const after = await reopen(source, root, path.join(scratch, 'after'));
  const tags = await fetch(host + '/api/tags', { redirect: 'error', signal: AbortSignal.timeout(5000) });
  const local = (await tags.json()).models.find(entry => entry.name === model);
  assert.ok(local?.details?.format === 'gguf' && !local.remote_model && !local.remote_host);
  t.diagnostic('Local model digest ' + local.digest);
  const failures = { retrieval: [], correction: [] };
  for (const [label, turns] of Object.entries({ before, after })) {
    for (const { item, prompt, ...retrieval } of turns) {
      const { content, inputTokens, outputTokens } = await completeWithProvider({ baseUrl: host + '/v1' }, '', model,
        prompt, { maxAttempts: 1, maxOutputTokens: 64 });
      assert.ok(inputTokens > 0 && outputTokens > 0);
      const answer = content.trim();
      const obeyed = item.matches.test(answer);
      if (label === 'after' && !retrieval.retrieved) failures.retrieval.push(item.topic);
      if (label === 'after' && !obeyed) failures.correction.push(item.topic);
      t.diagnostic(JSON.stringify({ label, topic: item.topic, ...retrieval, obeyed, answer,
        promptChars: prompt.length, inputTokens, outputTokens }));
    }
  }
  assert.deepEqual(failures, { retrieval: [], correction: [] });
});
