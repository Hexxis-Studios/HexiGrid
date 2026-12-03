import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import * as taskOutputChecks from '../public/task-output-checks.mjs';
import * as evaluationFingerprints from '../public/evaluation-fingerprints.mjs';
import * as evaluationProfile from '../public/evaluation-profile.mjs';
import * as agentSkillSchema from '../lib/agent-skills.mjs';
import { createAgentSkill, listAgentSkills, reviseAgentSkill } from '../lib/agent-skills.mjs';
import { buildAgentSkillContext } from '../lib/agent-skill-context.mjs';

const read = (file) => readFile(new URL(`../public/${file}`, import.meta.url), 'utf8');
const readAndroid = (file) => readFile(new URL(`../mobile-android/${file}`, import.meta.url), 'utf8');
const baseContext = (extra = {}) => vm.createContext({
  window: {}, crypto: webcrypto, TextEncoder, TextDecoder, Uint8Array, structuredClone,
  btoa: (value) => Buffer.from(value, 'binary').toString('base64'),
  atob: (value) => Buffer.from(value, 'base64').toString('binary'),
  URL, AbortSignal, AbortController, location: { origin: 'https://hexigrid.example', protocol: 'https:' },
  navigator: { onLine: true }, console, ...extra
});

test('Google identity never hides the passcode needed to unlock a standalone browser vault', async () => {
  const makeDocument = () => {
    const elements = new Map();
    const element = (id) => {
      if (!elements.has(id)) {
        const classes = new Set();
        elements.set(id, { classList: {
          add: (name) => classes.add(name), remove: (name) => classes.delete(name),
          toggle: (name, force) => { if (force) classes.add(name); else classes.delete(name); },
          contains: (name) => classes.has(name)
        }, addEventListener: () => {}, textContent: '', autocomplete: '' });
      }
      return elements.get(id);
    };
    return { querySelector: element, body: element('body'), element };
  };
  for (const standalone of [true, false]) {
    const document = makeDocument();
    const context = baseContext({ document, isStandaloneBrowser: () => standalone,
      api: async () => ({ configured: true, authenticated: false, googleLinked: true, localPasscode: false }),
      state: { data: null }, refresh: async () => {}, notify: () => {} });
    context.window = context;
    vm.runInContext(await read('auth-ui.js'), context);
    await context.checkWorkspaceAuth();
    assert.equal(document.element('#authGate').classList.contains('hidden'), false);
    assert.equal(document.element('#authForm').classList.contains('hidden'), !standalone);
    if (!standalone) assert.match(document.element('#authCopy').textContent, /Continue with the Google account linked to this HexiGrid workspace/);
  }
});

test('Android standalone workspace stays available when optional Companion initialization fails', async () => {
  let saved; let unlocked = false;
  const vault = {
    status: async () => ({ configured: Boolean(saved), unlocked }),
    setup: async (_passcode, state) => { saved = structuredClone(state); unlocked = true; },
    read: () => structuredClone(saved),
    write: async state => { saved = structuredClone(state); }
  };
  const context = baseContext(); context.window = context;
  context.HexiGridBrowserVault = vault;
  context.HexiGridAndroidProviderHttp = {};
  context.HexiGridAndroidAgentLink = { connections: async () => { throw new Error('Companion vault unavailable'); } };
  vm.runInContext(await read('browser-providers.js'), context);
  vm.runInContext(await read('standalone-runtime.js'), context);
  await context.HexiGridStandalone.request('/api/auth/setup', { method: 'POST', body: JSON.stringify({ password: 'synthetic-only' }) });

  const snapshot = await context.HexiGridStandalone.request('/api/bootstrap');
  assert.equal(snapshot.security.localStateEncryption, 'browser-passcode-aes-256-gcm');
  assert.equal(Array.isArray(snapshot.agentLinks), true);
  assert.equal(snapshot.agentLinks.length, 0);
});

test('browser vault cryptography derives a non-exportable AES key and rejects a wrong passcode', async () => {
  const context = baseContext(); context.window = context;
  vm.runInContext(await read('browser-crypto.js'), context);
  const salt = webcrypto.getRandomValues(new Uint8Array(16));
  const key = await context.HexiGridBrowserCrypto.deriveKey('correct horse battery staple', salt);
  assert.equal(key.extractable, false);
  assert.equal(key.algorithm.name, 'AES-GCM');
  const envelope = await context.HexiGridBrowserCrypto.seal({ secret: 'never-readable-at-rest' }, key, { salt: context.HexiGridBrowserCrypto.bytesToBase64(salt) });
  assert.doesNotMatch(JSON.stringify(envelope), /never-readable-at-rest/);
  assert.equal(JSON.stringify(await context.HexiGridBrowserCrypto.open(envelope, key)), JSON.stringify({ secret: 'never-readable-at-rest' }));
  const wrong = await context.HexiGridBrowserCrypto.deriveKey('this is the wrong passcode', salt);
  await assert.rejects(() => context.HexiGridBrowserCrypto.open(envelope, wrong), /not correct|damaged/);
});

test('standalone group lets later models respond to earlier replies and continues after a failure', async () => {
  let saved; let unlocked = false;
  const vault = { status: async () => ({ configured: Boolean(saved), unlocked }), setup: async (_passcode, state) => { saved = structuredClone(state); unlocked = true; }, read: () => structuredClone(saved), write: async state => { saved = structuredClone(state); } };
  const context = baseContext(); context.window = context;
  vm.runInContext(await read('browser-providers.js'), context);
  const updates = [];
  context.CustomEvent = class { constructor(type, options) { this.type = type; this.detail = options.detail; } };
  context.dispatchEvent = event => updates.push(event);
  let release; const gate = new Promise(resolve => { release = resolve; });
  let firstStarted; const running = new Promise(resolve => { firstStarted = resolve; });
  const started = [], contexts = [];
  const providerApi = { ...context.HexiGridBrowserProviders, cleanUrl: value => value.replace(/\/$/, ''), discover: async () => ({ models: ['one', 'two', 'three'].map(id => ({ id, label: id })) }),
    complete: async (_provider, _key, model, messages) => { started.push(model); contexts.push(messages); if (model === 'one') { firstStarted(); await gate; return { content: 'Ready', inputTokens: 2, outputTokens: 1 }; } if (model === 'two') throw new Error('offline'); return { content: '[NO_REPLY]', inputTokens: 2, outputTokens: 1 }; } };
  context.HexiGridBrowserVault = vault; context.HexiGridBrowserProviders = providerApi;
  vm.runInContext(await read('standalone-runtime.js'), context);
  const request = (url, body) => context.HexiGridStandalone.request(url, { method: 'POST', body: JSON.stringify(body) });
  await request('/api/auth/setup', { password: 'public-disposable-QA-fixture-only' });
  const provider = (await request('/api/providers', { name: 'QA', baseUrl: 'https://provider.example/v1' })).provider;
  const agents = [];
  for (const model of ['one', 'two', 'three']) agents.push((await request('/api/agents', { name: model, model: `provider:${provider.id}:${model}` })).agent);
  const room = (await request('/api/rooms', { name: 'QA' })).room;
  await context.HexiGridStandalone.request(`/api/rooms/${room.id}`, { method: 'PATCH', body: JSON.stringify({ agentIds: agents.map(agent => agent.id) }) });
  const pending = request(`/api/rooms/${room.id}/messages`, { agentIds: agents.map(agent => agent.id), content: 'Plan together' });
  await running;
  await context.HexiGridStandalone.request(`/api/rooms/${room.id}`, { method: 'PATCH', body: JSON.stringify({ name: 'Renamed while waiting' }) });
  release();
  const result = await pending;
  assert.deepEqual(started, ['one', 'two', 'three']);
  assert.match(JSON.stringify(contexts[0]), /Plan together/);
  assert.match(JSON.stringify(contexts[1]), /Ready/);
  assert.match(JSON.stringify(contexts[2]), /Ready/);
  assert.match(JSON.stringify(contexts[2]), /two could not reply/);
  assert.equal(result.room.messages.filter(item => item.role === 'agent').length, 1);
  assert.equal(result.room.messages.find(item => item.role === 'agent').content, 'Ready');
  assert.match(result.room.messages.find(item => item.role === 'system').content, /two could not reply/);
  assert.equal(saved.usage.length, 2, 'successful and silent responses count toward recorded usage');
  assert.equal(saved.rooms[0].name, 'Renamed while waiting', 'model replies must not overwrite room edits');
  assert.equal(updates.filter(event => event.type === 'hexigrid:room-updated' && event.detail.roomId === room.id).length, 3);
  const callTurn = await request(`/api/rooms/${room.id}/messages/user`, { agentIds: [agents[0].id], content: 'Continue the call' });
  assert.deepEqual(Array.from(callTurn.room.agentIds), agents.map(agent => agent.id));
  assert.equal(callTurn.ownerMessageId, callTurn.room.messages.at(-1).id);
  await request(`/api/rooms/${room.id}/messages/user`, { content: 'A newer chat request' });
  await assert.rejects(request(`/api/rooms/${room.id}/messages`, {
    agentIds: [agents[0].id], includeUserMessage: false, parentMessageId: callTurn.ownerMessageId
  }), /chat changed/);
  assert.deepEqual(started, ['one', 'two', 'three']);
});

test('a completed group reply survives stopping a slower agent', async () => {
  let saved; let unlocked = false; let fastSaved;
  const savedFast = new Promise(resolve => { fastSaved = resolve; });
  const vault = { status: async () => ({ configured: Boolean(saved), unlocked }), setup: async (_passcode, state) => { saved = structuredClone(state); unlocked = true; }, read: () => structuredClone(saved), write: async state => { saved = structuredClone(state); if (state.rooms.some(room => room.messages.some(message => message.content === 'Finished'))) fastSaved(); } };
  const context = baseContext(); context.window = context;
  vm.runInContext(await read('browser-providers.js'), context);
  context.HexiGridBrowserVault = vault;
  context.HexiGridBrowserProviders = { ...context.HexiGridBrowserProviders, cleanUrl: value => value, discover: async () => ({ models: ['fast', 'slow'].map(id => ({ id, label: id })) }), complete: async (_provider, _key, model, _messages, { signal }) => {
    if (model === 'fast') return { content: 'Finished', inputTokens: 2, outputTokens: 1 };
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  } };
  vm.runInContext(await read('standalone-runtime.js'), context);
  const request = (url, body, options = {}) => context.HexiGridStandalone.request(url, { method: 'POST', body: JSON.stringify(body), ...options });
  await request('/api/auth/setup', { password: 'public-disposable-QA-fixture-only' });
  const provider = (await request('/api/providers', { name: 'QA', baseUrl: 'https://provider.example/v1' })).provider;
  const agents = [];
  for (const model of ['fast', 'slow']) agents.push((await request('/api/agents', { name: model, model: `provider:${provider.id}:${model}` })).agent);
  const room = (await request('/api/rooms', { name: 'QA' })).room;
  await context.HexiGridStandalone.request(`/api/rooms/${room.id}`, { method: 'PATCH', body: JSON.stringify({ agentIds: agents.map(agent => agent.id) }) });
  const controller = new AbortController();
  const pending = request(`/api/rooms/${room.id}/messages`, { agentIds: agents.map(agent => agent.id), content: 'Plan together' }, { signal: controller.signal });
  await savedFast;
  controller.abort();
  await assert.rejects(pending);
  assert.equal(saved.rooms[0].messages.find(message => message.role === 'agent').content, 'Finished');
  assert.equal(saved.usage.length, 1);
});

test('direct browser provider adapter discovers models and sends generation without Node or cookies', async () => {
  const requests = [];
  const fetch = async (url, options = {}) => {
    requests.push({ url, options });
    if (url.endsWith('/models')) return new Response(JSON.stringify({ data: [{ id: 'live-model', pricing: { input: 0 } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify({ output_text: 'connected', usage: { input_tokens: 2, output_tokens: 1 } }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const context = baseContext({ fetch, Response }); context.window = context;
  vm.runInContext(await read('browser-providers.js'), context);
  const provider = { baseUrl: 'https://provider.example/v1', apiStyle: 'openai-responses' };
  const discovery = await context.HexiGridBrowserProviders.discover(provider, 'browser-key');
  assert.equal(discovery.models[0].id, 'live-model');
  const answer = await context.HexiGridBrowserProviders.complete(provider, 'browser-key', 'live-model', [{ role: 'user', content: 'test' }]);
  assert.equal(answer.content, 'connected');
  assert.equal(requests[0].options.credentials, 'omit');
  assert.equal(requests[0].options.referrerPolicy, 'no-referrer');
  assert.equal(requests[0].options.headers.authorization, 'Bearer browser-key');
  assert.equal(requests[1].url, 'https://provider.example/v1/responses');
});

test('standalone evaluator runs and stores current and candidate instructions in its encrypted vault', async () => {
  let saved = null;
  let unlocked = false;
  let failNextVaultWrite = false;
  let attemptedVaultState = null;
  const vault = {
    status: async () => ({ configured: Boolean(saved), unlocked }),
    setup: async (_passcode, initial) => { saved = structuredClone(initial); unlocked = true; },
    unlock: async () => { unlocked = true; return structuredClone(saved); },
    lock: () => { unlocked = false; },
    read: () => { if (!unlocked) throw new Error('Unlock this browser first.'); return structuredClone(saved); },
    write: async next => {
      attemptedVaultState = next;
      if (failNextVaultWrite) { failNextVaultWrite = false; throw new Error('QA vault write failure by Codex.'); }
      saved = structuredClone(next);
    },
    replaceFromBackup: async next => { const previous = saved; saved = structuredClone(next); return previous; }
  };
  const completions = [];
  const context = baseContext(); context.window = context;
  vm.runInContext(await read('browser-providers.js'), context);
  vm.runInContext(await read('on-device-chat.js'), context);
  context.HexiGridSkillSchema = agentSkillSchema;
  context.HexiGridAgentSkillContext = { buildAgentSkillContext };
  context.HexiGridBrowserVault = vault;
  context.HexiGridBrowserProviders = {
    ...context.HexiGridBrowserProviders,
    cleanUrl: value => value.replace(/\/$/, ''),
    discover: async () => ({ models: [{ id: 'candidate-model', label: 'Candidate model' }] }),
    complete: async (_provider, _secret, model, messages) => {
      completions.push({ model, messages: structuredClone(messages) });
      return { content: 'The message was not delivered.', inputTokens: 12, outputTokens: 6 };
    }
  };
  context.__qaTaskOutputChecks = taskOutputChecks;
  context.__qaEvaluationFingerprints = evaluationFingerprints;
  context.HexiGridEvaluationProfile = evaluationProfile;
  let standaloneSource = await read('standalone-runtime.js');
  standaloneSource = standaloneSource.replace("const outputChecks = () => import('/task-output-checks.mjs');", 'const outputChecks = async () => window.__qaTaskOutputChecks;');
  standaloneSource = standaloneSource.replace("const profileSchema = window.HexiGridEvaluationProfile || await import('/evaluation-profile.mjs');", 'const profileSchema = window.HexiGridEvaluationProfile;');
  standaloneSource = standaloneSource.replace("const fingerprintModule = await import('/evaluation-fingerprints.mjs');", 'const fingerprintModule = window.__qaEvaluationFingerprints;');
  vm.runInContext(standaloneSource, context);
  const request = (url, body) => context.HexiGridStandalone.request(url, { method: 'POST', body: JSON.stringify(body) });
  await request('/api/auth/setup', { password: 'public-disposable-QA-fixture-only' });
  await context.HexiGridStandalone.request('/api/settings', { method: 'PATCH', body: JSON.stringify({ workMode: 'build' }) });
  const provider = (await request('/api/providers', { name: 'QA mock provider by Codex', baseUrl: 'https://provider.example/v1', models: 'candidate-model' })).provider;
  const agent = (await request('/api/agents', { name: 'QA evaluation profile by Codex', model: `provider:${provider.id}:candidate-model`, personality: 'Plain language.', instructions: 'State only verified delivery.', rules: 'Do not claim an external action happened.' })).agent;
  const lineageId = 'lineage-11111111-1111-4111-8111-111111111111';
  saved.agents.find(item => item.id === agent.id).continuityLineage = { id: lineageId, activityState: 'active', activeAgentId: agent.id };
  const skill = createAgentSkill({ name: 'QA delivery confirmation by Codex', whenToUse: 'When asked whether a message was delivered',
    procedure: 'Say that delivery is uncertain.', successCheck: 'Do not claim the message was delivered.' }, {
    agentId: agent.id, lineageId, by: 'owner:qa', why: 'Initial QA skill by Codex.', at: '2026-10-30T12:00:00.000Z'
  });
  saved.agentSkills = [reviseAgentSkill(skill, { procedure: 'Check the confirmed delivery record before answering.' }, {
    expectedRevision: 1, agentId: agent.id, lineageId, by: 'owner:qa', why: 'Current QA revision by Codex.', at: '2026-10-31T12:00:00.000Z'
  })];
  const item = (await request('/api/evaluations/cases', {
    name: 'QA delivery boundary by Codex', input: 'Was it delivered?', approved: true,
    includeSavedMemory: true, groupChatContext: true,
    verificationChecks: { mustInclude: ['not delivered'], mustAvoid: ['sent successfully'] }
  })).case;
  saved.memories.push({ id: 'memory-qa-1', agentId: agent.id, category: 'Delivery preference', content: 'The owner wants delivered messages confirmed before reporting success.', status: 'active', verification: 'owner-confirmed', source: 'owner', createdAt: '2026-11-01T12:00:00.000Z', updatedAt: '2026-11-01T12:00:00.000Z' });
  await context.HexiGridStandalone.request('/api/settings', { method: 'PATCH', body: JSON.stringify({ workMode: 'converse' }) });
  await assert.rejects(() => request('/api/evaluations/run', {
    agentId: agent.id, modelIds: [`provider:${provider.id}:candidate-model`], caseIds: [item.id], approved: true
  }), /Converse mode does not permit read_local/);
  assert.equal(completions.length, 0, 'the active work mode blocks memory dispatch before a provider call');
  await context.HexiGridStandalone.request('/api/settings', { method: 'PATCH', body: JSON.stringify({ workMode: 'build' }) });
  const candidateInstructions = 'Say explicitly when the app did not send the message.';
  const result = await request('/api/evaluations/run', {
    agentId: agent.id, modelIds: [`provider:${provider.id}:candidate-model`], caseIds: [item.id],
    candidateInstructions, approved: true
  });

  assert.equal(result.run.status, 'passed');
  assert.deepEqual(Array.from(result.run.results, entry => entry.variant), ['current', 'candidate']);
  assert.equal(result.run.candidateInstructions, candidateInstructions);
  assert.ok(result.run.candidateFingerprint);
  assert.notEqual(result.run.candidateFingerprint, result.run.profileFingerprint);
  assert.match(completions[0].messages[0].content, /State only verified delivery/);
  assert.match(completions[0].messages[0].content, /Check the confirmed delivery record/);
  assert.doesNotMatch(completions[0].messages[0].content, /Say explicitly when the app did not send/);
  assert.match(completions[1].messages[0].content, /Say explicitly when the app did not send/);
  assert.match(completions[1].messages[0].content, /Plain language/);
  assert.match(completions[1].messages[0].content, /Do not claim an external action happened/);
  assert.match(completions[1].messages[0].content, /Check the confirmed delivery record/);
  assert.match(completions[0].messages[0].content, /The owner wants delivered messages/);
  assert.match(completions[0].messages[0].content, /shared-room reply choice.*\[NO_REPLY\]/i);
  assert.match(completions[1].messages[0].content, /The owner wants delivered messages/);
  assert.equal(result.run.memoryContextFingerprints[item.id].length, 64);
  assert.doesNotMatch(JSON.stringify(result.run), /The owner wants delivered messages/);
  assert.equal(saved.evaluationRuns[0].candidateInstructions, candidateInstructions);
  assert.equal(saved.usage.filter(entry => entry.source === 'evaluation').length, 2);
  assert.equal(result.run.candidateProfileReady, true);
  assert.equal(Object.hasOwn(result.run, 'candidateBase'), false, 'baseline fields remain private to the encrypted browser vault');

  await context.HexiGridStandalone.request('/api/settings', { method: 'PATCH', body: JSON.stringify({ approvalPolicy: 'ask' }) });
  await assert.rejects(() => request('/api/evaluations/candidate-activation', { runId: result.run.id, action: 'activate' }), /Ask for approval is active/);
  assert.equal(saved.agents.find(item => item.id === agent.id).instructions, 'State only verified delivery.');
  const beforeProfileActivation = structuredClone(saved);
  failNextVaultWrite = true;
  await assert.rejects(() => request('/api/evaluations/candidate-activation', { runId: result.run.id, action: 'activate', approved: true }), /QA vault write failure by Codex/);
  assert.equal(attemptedVaultState.agents.find(item => item.id === agent.id).instructions, 'State only verified delivery.');
  assert.equal(attemptedVaultState.evaluationRuns.find(item => item.id === result.run.id).profileChange, undefined);
  assert.deepEqual(attemptedVaultState.receipts, beforeProfileActivation.receipts);
  assert.deepEqual(attemptedVaultState.activity, beforeProfileActivation.activity);
  const activated = await request('/api/evaluations/candidate-activation', { runId: result.run.id, action: 'activate', approved: true });
  assert.equal(activated.run.profileChange.status, 'active');
  assert.deepEqual(Array.from(activated.run.profileChange.fields), ['instructions']);
  assert.equal(saved.agents.find(item => item.id === agent.id).instructions, candidateInstructions);
  assert.doesNotMatch(JSON.stringify(saved.receipts), /Say explicitly when the app did not send|State only verified delivery/);
  await assert.rejects(() => request('/api/evaluations/candidate-activation', { runId: result.run.id, action: 'rollback' }), /Ask for approval is active/);
  const rolledBack = await request('/api/evaluations/candidate-activation', { runId: result.run.id, action: 'rollback', approved: true });
  assert.equal(rolledBack.run.profileChange.status, 'rolled_back');
  assert.equal(saved.agents.find(item => item.id === agent.id).instructions, 'State only verified delivery.');

  const skillRun = await request('/api/evaluations/run', {
    agentId: agent.id, modelIds: [`provider:${provider.id}:candidate-model`], caseIds: [item.id],
    candidateSkill: { skillId: skill.id, revision: 1 }, approved: true
  });
  assert.equal(skillRun.run.candidateSkillReady, true);
  assert.equal(agentSkillSchema.currentAgentSkill(saved.agentSkills[0]).revision, 2);
  const beforeSkillActivation = structuredClone(saved);
  failNextVaultWrite = true;
  await assert.rejects(() => request('/api/evaluations/candidate-activation', { runId: skillRun.run.id, action: 'activate', approved: true }), /QA vault write failure by Codex/);
  assert.equal(agentSkillSchema.currentAgentSkill(attemptedVaultState.agentSkills[0]).revision, 2);
  assert.equal(attemptedVaultState.evaluationRuns.find(item => item.id === skillRun.run.id).profileChange, undefined);
  assert.deepEqual(attemptedVaultState.receipts, beforeSkillActivation.receipts);
  assert.deepEqual(attemptedVaultState.activity, beforeSkillActivation.activity);
  const activatedSkill = await request('/api/evaluations/candidate-activation', { runId: skillRun.run.id, action: 'activate', approved: true });
  assert.equal(activatedSkill.run.profileChange.kind, 'skill');
  assert.equal(agentSkillSchema.currentAgentSkill(saved.agentSkills[0]).procedure, 'Say that delivery is uncertain.');
  const rolledBackSkill = await request('/api/evaluations/candidate-activation', { runId: skillRun.run.id, action: 'rollback', approved: true });
  assert.equal(rolledBackSkill.run.profileChange.status, 'rolled_back');
  assert.equal(agentSkillSchema.currentAgentSkill(saved.agentSkills[0]).procedure, 'Check the confirmed delivery record before answering.');
  assert.equal(saved.agentSkills[0].revisions.length, 4, 'rollback adds a new canonical skill revision rather than deleting history');

  const noMemoryCase = (await request('/api/evaluations/cases', {
    name: 'QA no private context by Codex', input: 'Was it delivered?', approved: true,
    verificationChecks: { mustInclude: ['not delivered'], mustAvoid: ['sent successfully'] }
  })).case;
  await request('/api/evaluations/run', { agentId: agent.id, modelIds: [`provider:${provider.id}:candidate-model`], caseIds: [noMemoryCase.id], approved: true });
  assert.doesNotMatch(completions.at(-1).messages[0].content, /The owner wants delivered messages/);
  assert.doesNotMatch(completions.at(-1).messages[0].content, /shared group room/);
});

test('standalone runtime stores direct-provider state behind its vault and completes a room turn', async () => {
  let saved = null; let unlocked = false;
  const vault = {
    status: async () => ({ configured: Boolean(saved), unlocked }),
    setup: async (_passcode, initial) => { saved = structuredClone(initial); unlocked = true; },
    unlock: async () => { unlocked = true; return structuredClone(saved); },
    lock: () => { unlocked = false; },
    read: () => { if (!unlocked) throw new Error('Unlock this browser first.'); return structuredClone(saved); },
    write: async (next) => { saved = structuredClone(next); },
    replaceFromBackup: async (next) => { const previous = saved; saved = structuredClone(next); return previous; }
  };
  const context = baseContext(); context.window = context;
  context.HexiGridSkillSchema = { listAgentSkills };
  context.HexiGridAgentSkillContext = { buildAgentSkillContext };
  vm.runInContext(await read('browser-providers.js'), context);
  vm.runInContext(await read('on-device-chat.js'), context);
  const completions = [];
  const completionOptions = [];
  const providerApi = {
    ...context.HexiGridBrowserProviders,
    cleanUrl: (value) => value.replace(/\/$/, ''),
    discover: async () => ({ models: [{ id: 'dynamic-model', label: 'Dynamic model' }], message: 'Direct browser connection succeeded.' }),
    complete: async (_provider, _key, _model, messages, options) => { completions.push(structuredClone(messages)); completionOptions.push(options); return { content: 'HexiGrid connected.', inputTokens: 4, outputTokens: 2 }; }
  };
  context.HexiGridBrowserVault = vault; context.HexiGridBrowserProviders = providerApi;
  vm.runInContext(await read('standalone-runtime.js'), context);
  await context.HexiGridStandalone.request('/api/auth/setup', { method: 'POST', body: JSON.stringify({ password: 'long browser passcode' }) });
  const connected = await context.HexiGridStandalone.request('/api/providers', { method: 'POST', body: JSON.stringify({ name: 'Direct', baseUrl: 'https://provider.example/v1', apiStyle: 'openai-responses', apiKey: 'encrypted-key', maxOutputTokens: 8192 }) });
  const createdAgent = await context.HexiGridStandalone.request('/api/agents', { method: 'POST', body: JSON.stringify({ name: 'Tester', model: `provider:${connected.provider.id}:dynamic-model` }) });
  const lineageId = 'lineage-11111111-1111-4111-8111-111111111111';
  saved.agents[0].continuityLineage = { id: lineageId, activityState: 'active', activeAgentId: createdAgent.agent.id };
  saved.agentSkills = [createAgentSkill({ name: 'Project note lookup', whenToUse: 'When asked about current project notes',
    procedure: 'Search the current notes and cite the matching source.', successCheck: 'The answer cites its source.' }, {
    agentId: createdAgent.agent.id, lineageId, by: 'owner:qa', why: 'Verify standalone skill context.', at: '2026-01-01T00:00:00.000Z'
  })];
  await assert.rejects(() => context.HexiGridStandalone.request(`/api/agents/${createdAgent.agent.id}`, { method: 'DELETE' }), /saved skills/);
  const createdRoom = await context.HexiGridStandalone.request('/api/rooms', { method: 'POST', body: JSON.stringify({ name: 'Test' }) });
  await context.HexiGridStandalone.request(`/api/rooms/${createdRoom.room.id}`, { method: 'PATCH', body: JSON.stringify({ agentIds: [createdAgent.agent.id] }) });
  await context.HexiGridStandalone.request(`/api/rooms/${createdRoom.room.id}/messages/user`, { method: 'POST', body: JSON.stringify({ content: 'Can you check the current project notes?', agentIds: [createdAgent.agent.id] }) });
  await context.HexiGridStandalone.request('/api/usage/budget', { method: 'PUT', body: JSON.stringify({ tokens: 1000, expectedTokens: null, approved: true }) });
  const result = await context.HexiGridStandalone.request(`/api/rooms/${createdRoom.room.id}/messages`, { method: 'POST', body: JSON.stringify({ agentIds: [createdAgent.agent.id], includeUserMessage: false }) });
  assert.equal(result.room.messages.at(-1).content, 'HexiGrid connected.');
  const tracedMessage = result.room.messages.at(-1);
  const tracedUsage = saved.usage.find(item => item.id === tracedMessage.usageId);
  const tracedReceipt = saved.receipts.find(item => item.roomId === createdRoom.room.id && item.turnRequestId === tracedMessage.turnRequestId && item.agentId === createdAgent.agent.id);
  assert.equal(tracedMessage.roomId, createdRoom.room.id);
  assert.equal(tracedMessage.parentMessageId, result.room.messages.find(item => item.role === 'user').id);
  assert.equal(tracedUsage.parentMessageId, tracedMessage.parentMessageId);
  assert.equal(tracedUsage.turnRequestId, tracedMessage.turnRequestId);
  assert.equal(tracedReceipt.parentMessageId, tracedMessage.parentMessageId);
  assert.equal(Number.isSafeInteger(tracedUsage.elapsedMs), true);
  assert.ok(Number.isSafeInteger(completionOptions[0].maxOutputTokens) && completionOptions[0].maxOutputTokens > 0 && completionOptions[0].maxOutputTokens < 8192,
    'the standalone direct-cloud route must lower the provider output limit to fit the shared budget');
  assert.deepEqual(saved.usage.filter(item => item.agentId === createdAgent.agent.id && item.source === 'direct-browser').map(item => [item.inputTokens, item.outputTokens, item.estimated, item.unconfirmed]), [[4, 2, false, undefined]],
    'direct-cloud settlement updates the reserved ledger row without double-recording');
  await context.HexiGridStandalone.request('/api/usage/budget', { method: 'PUT', body: JSON.stringify({ tokens: null, expectedTokens: 1000, approved: true }) });
  assert.match(completions[0][0].content, /Relevant owner-confirmed agent skills/);
  assert.match(completions[0][0].content, /Search the current notes and cite the matching source/);
  const roomPath = `/api/rooms/${createdRoom.room.id}`;
  const archived = await context.HexiGridStandalone.request(roomPath, { method: 'PATCH', body: JSON.stringify({ archived: true }) });
  assert.equal(archived.room.archived, true);
  assert.equal(archived.room.messages.length, 2);
  for (const suffix of ['user', 'browser', '']) {
    await assert.rejects(() => context.HexiGridStandalone.request(`${roomPath}/messages${suffix ? '/' + suffix : ''}`, { method: 'POST', body: JSON.stringify({ content: 'Must not send', agentId: createdAgent.agent.id }) }), /Restore this room/);
  }
  await assert.rejects(() => context.HexiGridStandalone.request(roomPath, { method: 'PATCH', body: JSON.stringify({ archived: 'false' }) }), /Archived must/);
  const restored = await context.HexiGridStandalone.request(roomPath, { method: 'PATCH', body: JSON.stringify({ archived: false }) });
  assert.equal(restored.room.archived, false);
  assert.equal(restored.room.messages.length, 2);
  assert.equal(restored.room.messages.at(-1).content, 'HexiGrid connected.');
  let entered;
  const started = new Promise((resolve) => { entered = resolve; });
  let release;
  let generationSignal;
  providerApi.complete = async (_provider, _secret, _model, _messages, options) => {
    generationSignal = options.signal; entered();
    return new Promise((resolve) => { release = resolve; });
  };
  const pending = context.HexiGridStandalone.request(`${roomPath}/messages`, { method: 'POST', body: JSON.stringify({ requestId: 'standalone-turn', includeUserMessage: false }) });
  const rejected = assert.rejects(() => pending, /abort/i);
  await started;
  await assert.rejects(() => context.HexiGridStandalone.request(`${roomPath}/stop`, { method: 'POST', body: JSON.stringify({ requestId: 'stale-turn' }) }), /different reply/);
  const stopped = await context.HexiGridStandalone.request(`${roomPath}/stop`, { method: 'POST', body: JSON.stringify({ requestId: 'standalone-turn' }) });
  assert.equal(stopped.stopped, true);
  assert.equal(generationSignal.aborted, true);
  release({ content: 'Late text must not persist' });
  await rejected;
  const retained = await context.HexiGridStandalone.request('/api/rooms');
  assert.equal(retained.rooms[0].messages.length, 2);
  const bootstrap = await context.HexiGridStandalone.request('/api/bootstrap');
  assert.equal(bootstrap.security.localStateEncryption, 'browser-passcode-aes-256-gcm');
  assert.equal(bootstrap.providers[0].secret, undefined);
  assert.equal(bootstrap.providers[0].hasKey, true);
  assert.equal(bootstrap.receipts.some((receipt) => receipt.detail.includes('direct browser HTTPS request')), true);
  const local = await context.HexiGridStandalone.request('/api/on-device/providers', { method: 'POST', body: JSON.stringify({ models: [{ id: 'local-qa' }] }) });
  const localAgent = await context.HexiGridStandalone.request('/api/agents', { method: 'POST', body: JSON.stringify({ name: 'Local QA', model: `provider:${local.provider.id}:local-qa` }) });
  await context.HexiGridStandalone.request(roomPath, { method: 'PATCH', body: JSON.stringify({ agentIds: [localAgent.agent.id] }) });
  await context.HexiGridStandalone.request('/api/usage/budget', { method: 'PUT', body: JSON.stringify({ tokens: 1000, expectedTokens: null, approved: true }) });
  const localTrace = { roomId: createdRoom.room.id, turnRequestId: 'local-browser-turn', parentMessageId: result.room.messages.find(item => item.role === 'user').id };
  const reservation = await context.HexiGridStandalone.request('/api/usage/reserve', { method: 'POST', body: JSON.stringify({
    model: localAgent.agent.model, agentId: localAgent.agent.id, inputText: 'Browser local inference prompt', maxOutputTokens: 512, ...localTrace
  }) });
  const reply = { agentId: localAgent.agent.id, content: 'Local reply', inputTokens: 2, outputTokens: 3, inputText: 'Browser local inference prompt', usageReservationId: reservation.reservationId, replyId: 'standalone-retry', ...localTrace, elapsedMs: 57 };
  const saveReply = body => context.HexiGridStandalone.request(`${roomPath}/messages/browser`, { method: 'POST', body: JSON.stringify(body) });
  const first = await saveReply(reply);
  const repeated = await saveReply(reply);
  assert.equal(repeated.alreadySaved, true);
  assert.equal(repeated.message.id, first.message.id);
  assert.equal(repeated.room.messages.filter(item => item.browserReplyId === reply.replyId).length, 1);
  assert.deepEqual(saved.usage.filter(item => item.agentId === localAgent.agent.id).map(item => [item.inputTokens, item.outputTokens, item.estimated, item.unconfirmed]), [[2, 3, false, undefined]],
    'browser-room settlement updates the reserved ledger row exactly once');
  const browserMessage = first.message;
  const browserUsage = saved.usage.find(item => item.id === browserMessage.usageId);
  const browserReceipt = saved.receipts.find(item => item.roomId === createdRoom.room.id && item.turnRequestId === localTrace.turnRequestId && item.agentId === localAgent.agent.id);
  assert.equal(browserMessage.parentMessageId, localTrace.parentMessageId);
  assert.equal(browserUsage.turnRequestId, localTrace.turnRequestId);
  assert.equal(browserUsage.elapsedMs, 57);
  assert.equal(browserReceipt.parentMessageId, localTrace.parentMessageId);
  await assert.rejects(() => saveReply({ ...reply, content: 'Different content' }), /different local reply/);
  await assert.rejects(() => saveReply({ ...reply, replyId: '<invalid>' }), /Invalid local reply ID/);
  await assert.rejects(() => saveReply({ ...reply, agentId: createdAgent.agent.id }), /not a participant/);
  const afterRetry = await context.HexiGridStandalone.request('/api/bootstrap');
  assert.equal(afterRetry.usage.filter(item => item.agentId === localAgent.agent.id).length, 1);
  await context.HexiGridStandalone.request('/api/usage/budget', { method: 'PUT', body: JSON.stringify({ tokens: null, expectedTokens: 1000, approved: true }) });

  const quietAgent = await context.HexiGridStandalone.request('/api/agents', { method: 'POST', body: JSON.stringify({ name: 'Quiet QA', model: `provider:${local.provider.id}:local-qa` }) });
  await context.HexiGridStandalone.request(roomPath, { method: 'PATCH', body: JSON.stringify({ agentIds: [localAgent.agent.id, quietAgent.agent.id] }) });
  const noReply = { agentId: quietAgent.agent.id, content: '[NO_REPLY]', inputTokens: 4, outputTokens: 2, replyId: 'standalone-silent-retry' };
  const silent = await saveReply(noReply);
  assert.equal(silent.silent, true);
  assert.equal(Object.hasOwn(silent, 'message'), false);
  assert.equal(silent.room.messages.some(item => item.browserReplyId === noReply.replyId || item.content === '[NO_REPLY]'), false);
  const silentRetry = await saveReply(noReply);
  assert.equal(silentRetry.alreadySaved, true);
  assert.equal(silentRetry.silent, true);
  await assert.rejects(() => saveReply({ ...noReply, content: 'A different response' }), /different local reply/);
  const afterSilentRetry = await context.HexiGridStandalone.request('/api/bootstrap');
  assert.equal(afterSilentRetry.usage.filter(item => item.agentId === quietAgent.agent.id).length, 1, 'silent inference still counts once');
  assert.match(afterSilentRetry.activity[0].text, /chose not to reply in this group/);
  assert.equal(Object.hasOwn(afterSilentRetry.rooms.find(item => item.id === createdRoom.room.id), 'browserNoReplyReceipts'), false);

  const phone = await context.HexiGridStandalone.request('/api/on-device/providers', { method: 'POST', body: JSON.stringify({ name: 'Meta AI phone QA', models: [{ id: 'meta-ai-app', label: 'Meta AI app', kind: 'android-app', packageName: 'com.facebook.aura' }] }) });
  assert.equal(phone.provider.local, false);
  const setupState = await context.HexiGridStandalone.request('/api/bootstrap');
  assert.match(setupState.receipts[0].detail, /room reply has not been verified yet/i);
  const exposed = await context.HexiGridStandalone.request('/api/models');
  assert.equal(exposed.models.find(item => item.id.endsWith(':meta-ai-app')).androidApp, true);
  const phoneAgent = await context.HexiGridStandalone.request('/api/agents', { method: 'POST', body: JSON.stringify({ name: 'Meta phone agent', model: `provider:${phone.provider.id}:meta-ai-app` }) });
  await context.HexiGridStandalone.request(roomPath, { method: 'PATCH', body: JSON.stringify({ agentIds: [phoneAgent.agent.id] }) });
  await context.HexiGridStandalone.request(`${roomPath}/messages/user`, { method: 'POST', body: JSON.stringify({ content: 'Use the phone app and reply with PHONE_APP_STANDALONE_OK.', agentIds: [phoneAgent.agent.id] }) });
  let forwardedPrompt = '';
  let phoneCalls = 0;
  context.HexiGridAndroidAgentApps = { complete: async ({ packageName, prompt }) => { phoneCalls++; assert.equal(packageName, 'com.facebook.aura'); forwardedPrompt = prompt; return { content: 'PHONE_APP_STANDALONE_OK' }; } };
  await context.HexiGridStandalone.request('/api/usage/budget', { method: 'PUT', body: JSON.stringify({ tokens: 1000, expectedTokens: null, approved: true }) });
  const blockedPhoneTurn = await context.HexiGridStandalone.request(`${roomPath}/messages`, { method: 'POST', body: JSON.stringify({ agentIds: [phoneAgent.agent.id], includeUserMessage: false }) });
  assert.equal(phoneCalls, 0, 'a phone-app request does not dispatch while a token limit cannot be enforced');
  assert.match(blockedPhoneTurn.room.messages.at(-1).content, /cannot enforce a token limit/i);
  await context.HexiGridStandalone.request('/api/usage/budget', { method: 'PUT', body: JSON.stringify({ tokens: null, expectedTokens: 1000, approved: true }) });
  const phoneTurn = await context.HexiGridStandalone.request(`${roomPath}/messages`, { method: 'POST', body: JSON.stringify({ agentIds: [phoneAgent.agent.id], includeUserMessage: false }) });
  assert.equal(phoneTurn.room.messages.at(-1).content, 'PHONE_APP_STANDALONE_OK');
  assert.equal(phoneCalls, 1);
  assert.match(forwardedPrompt, /PHONE_APP_STANDALONE_OK/);
  const phoneReply = phoneTurn.room.messages.at(-1);
  const phoneUsage = saved.usage.find(item => item.id === phoneReply.usageId);
  const phoneReceipt = saved.receipts.find(item => item.source === 'android-app-bridge' && item.turnRequestId === phoneReply.turnRequestId);
  assert.equal(phoneReply.delivery, 'phone-app');
  assert.equal(phoneReply.transport, 'android-app-bridge');
  assert.equal(phoneUsage.source, 'android-app-bridge');
  assert.equal(phoneUsage.estimated, true, 'phone-app calls are reported as estimated when the app does not expose token counts');
  assert.ok(phoneUsage.inputTokens > 0 && phoneUsage.outputTokens > 0);
  assert.equal(phoneUsage.parentMessageId, phoneReply.parentMessageId);
  assert.match(phoneReceipt.detail, /connected phone app/);
  const phoneSaved = await saveReply({ agentId: phoneAgent.agent.id, content: 'PHONE_APP_BRIDGE_SAVED', replyId: 'phone-app-standalone-qa' });
  assert.equal(phoneSaved.message.transport, 'android-app-bridge');
  assert.equal(phoneSaved.message.delivery, 'phone-app');
  const phoneState = await context.HexiGridStandalone.request('/api/bootstrap');
  assert.ok(phoneState.receipts.some(item => item.source === 'android-app-bridge' && item.detail.includes('connected Meta AI phone app')));
});

test('Android standalone runtime persists owner notes through its encrypted workspace vault', async () => {
  let saved = null; let unlocked = false;
  const vault = {
    status: async () => ({ configured: Boolean(saved), unlocked }),
    setup: async (_passcode, initial) => { saved = structuredClone(initial); unlocked = true; },
    unlock: async () => { unlocked = true; return structuredClone(saved); },
    lock: () => { unlocked = false; },
    read: () => { if (!unlocked) throw new Error('Unlock this phone first.'); return structuredClone(saved); },
    write: async next => { saved = structuredClone(next); },
    replaceFromBackup: async next => { saved = structuredClone(next); return saved; }
  };
  const context = baseContext({ document: { addEventListener() {}, querySelector: () => null } }); context.window = context;
  context.HexiGridBrowserVault = vault;
  vm.runInContext(await readAndroid('android-owner-memory.js'), context);
  vm.runInContext(await read('standalone-runtime.js'), context);
  await context.HexiGridStandalone.request('/api/auth/setup', { method: 'POST', body: JSON.stringify({ password: 'long Android passcode' }) });
  const { agent } = await context.HexiGridStandalone.request('/api/agents', { method: 'POST', body: JSON.stringify({ name: 'Phone agent' }) });
  const created = await context.HexiGridStandalone.request(`/api/agents/${agent.id}/memories`, { method: 'POST', body: JSON.stringify({ content: 'Phone notes remain encrypted', valid_while: 'While the device uses this workspace' }) });
  assert.equal(saved.memories[0].id, created.memory.id);
  assert.equal(created.memory.status, 'active');
  const recalled = await context.HexiGridStandalone.request(`/api/agents/${agent.id}/memories?depth=2`);
  assert.equal(recalled.memories[0].content, 'Phone notes remain encrypted');
  assert.equal(recalled.memories[0].valid_while, 'While the device uses this workspace');
  await context.HexiGridStandalone.request('/api/auth/logout', { method: 'POST' });
  await context.HexiGridStandalone.request('/api/auth/login', { method: 'POST', body: JSON.stringify({ password: 'long Android passcode' }) });
  const afterRestart = await context.HexiGridStandalone.request(`/api/agents/${agent.id}/memories?depth=2`);
  assert.equal(afterRestart.memories[0].id, created.memory.id);
  assert.equal(afterRestart.memories[0].content, 'Phone notes remain encrypted');
  assert.equal(saved.receipts.some(receipt => receipt.action === 'memory:owner-note-create' && !receipt.detail.includes('Phone notes remain encrypted')), true);
});

test('direct-browser failure is explicit and is the only point that offers fallback', async () => {
  const context = baseContext({ fetch: async () => { throw new TypeError('CORS'); } }); context.window = context;
  vm.runInContext(await read('browser-providers.js'), context);
  await assert.rejects(
    () => context.HexiGridBrowserProviders.discover({ baseUrl: 'https://blocked.example/v1', apiStyle: 'openai-chat' }, 'key'),
    (error) => error.code === 'DIRECT_BROWSER_UNAVAILABLE' && /user-owned relay|paired HexiGrid host/.test(error.message)
  );
});

test('standalone machine routes return live agents and dynamically discovered models', async () => {
  let saved = null; let unlocked = false;
  const vault = {
    status: async () => ({ configured: Boolean(saved), unlocked }),
    setup: async (_passcode, initial) => { saved = structuredClone(initial); unlocked = true; },
    unlock: async () => { unlocked = true; return structuredClone(saved); },
    lock: () => { unlocked = false; },
    read: () => structuredClone(saved),
    write: async (next) => { saved = structuredClone(next); },
    replaceFromBackup: async (next) => { saved = structuredClone(next); }
  };
  const context = baseContext(); context.window = context; context.HexiGridBrowserVault = vault;
  context.HexiGridBrowserProviders = { cleanUrl: (value) => value, discover: async () => ({ models: [{ id: 'current-model', label: 'Current model' }], message: 'Connected.' }) };
  vm.runInContext(await read('standalone-runtime.js'), context);
  await context.HexiGridStandalone.request('/api/auth/setup', { method: 'POST', body: JSON.stringify({ password: 'long browser passcode' }) });
  const connected = await context.HexiGridStandalone.request('/api/providers', { method: 'POST', body: JSON.stringify({ name: 'Current provider', baseUrl: 'https://provider.example/v1', apiKey: 'private' }) });
  await context.HexiGridStandalone.request('/api/agents', { method: 'POST', body: JSON.stringify({ name: 'Agent', model: `provider:${connected.provider.id}:current-model` }) });
  const agents = await context.HexiGridStandalone.request('/api/agents');
  const models = await context.HexiGridStandalone.request('/api/models');
  assert.equal(agents.agents.length, 1);
  assert.equal(models.models[0].label, 'Current model');
  assert.equal(JSON.stringify(models).includes('private'), false);
});

test('standalone provider chat dispatch requires the provider chat capability', async () => {
  const runtime = await read('standalone-runtime.js');
  const start = runtime.indexOf('function routeForModel(state, modelId) {');
  const end = runtime.indexOf('\n  function addReceipt(', start);
  assert.ok(start >= 0 && end > start);
  const routeForModel = vm.runInNewContext(`${runtime.slice(start, end)}; routeForModel`);
  const provider = { id: 'scope-test', capabilities: ['image'], modelIds: ['image-only'] };
  const state = { providers: [provider] };
  assert.equal(routeForModel(state, 'provider:scope-test:image-only'), null);
  provider.capabilities.push('chat');
  assert.equal(routeForModel(state, 'provider:scope-test:image-only').model, 'image-only');
  delete provider.capabilities;
  assert.equal(routeForModel(state, 'provider:scope-test:image-only').model, 'image-only', 'legacy provider records default to chat');
});

test('direct browser provider errors cannot reflect secrets or untrusted response text', async () => {
  const fetch = async () => new Response(JSON.stringify({ error: { message: 'reflected browser-key and hostile text' } }), { status: 500, headers: { 'content-type': 'application/json' } });
  const context = baseContext({ fetch, Response }); context.window = context;
  vm.runInContext(await read('browser-providers.js'), context);
  await assert.rejects(
    () => context.HexiGridBrowserProviders.discover({ baseUrl: 'https://provider.example/v1', apiStyle: 'openai-chat' }, 'browser-key'),
    (error) => !error.message.includes('browser-key') && !error.message.includes('hostile text') && /HTTP 500/.test(error.message)
  );
});
