import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import vm from 'node:vm';
import { requiresProviderKey } from '../lib/providers.mjs';
import { claudePlanLogin } from '../lib/harnesses.mjs';
import { providerReasoningForModel } from '../public/provider-reasoning.mjs';
import '../public/model-cost-policy.js';
const source = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
const from = source.indexOf('function allowedModel('), to = source.indexOf('\nfunction isSafeMemoryLearningModelId(', from);
assert.ok(from >= 0 && to > from);
function fixture(policy, overrides = {}) {
  const provider = { id: 'synthetic', baseUrl: 'https://api.openai.com/v1', local: false, enabled: true, hasKey: true, modelIds: ['known'], ...overrides };
  const context = vm.createContext({ state: { providers: [provider], settings: { modelPolicy: policy } }, modelCatalog: [{ id: 'native-free', free: true }, { id: 'native-paid', free: false }], requiresProviderKey, isOnDeviceProvider: () => false, accountSessionsByStyle: new Map(), providerReasoningForModel, HexiGridCreationRoutes: globalThis.HexiGridCreationRoutes, HexiGridModelCostPolicy: globalThis.HexiGridModelCostPolicy });
  vm.runInContext(source.slice(from, to), context);
  return context;
}
test('media tools cannot be selected as chat models', () => {
  const ctx = fixture('all', { modelIds: ['gpt-image-2'] });
  assert.equal(ctx.allowedModel('provider:synthetic:gpt-image-2'), null);
});
test('server routing applies no-cost policy to configured remote providers as well as native catalog models', () => {
  const restricted = fixture('free-only');
  assert.equal(restricted.allowedModel('provider:synthetic:known'), null);
  assert.equal(restricted.allowedModel('native-paid'), null);
  assert.equal(restricted.allowedModel('native-free').id, 'native-free');
  assert.equal(fixture('all-models').allowedModel('provider:synthetic:known').remoteModel, 'known');
  assert.equal(fixture('free-only', { baseUrl: 'http://127.0.0.1:1234/v1', local: true, hasKey: false }).allowedModel('provider:synthetic:known').remoteModel, 'known');
});
test('changing the current model policy immediately blocks a retained cloud choice without restoring disabled or unauthenticated providers', () => {
  const context = fixture('all-models');
  assert.ok(context.allowedModel('provider:synthetic:known'));
  context.state.settings.modelPolicy = 'free-only';
  assert.equal(context.allowedModel('provider:synthetic:known'), null);
  for (const override of [{ enabled: false }, { hasKey: false }]) assert.equal(fixture('all-models', override).allowedModel('provider:synthetic:known'), null);
  assert.equal(fixture('all-models').allowedModel('provider:synthetic:unknown'), null);
});

test('no-cost mode allows only the enabled models on a confirmed ChatGPT Free connection', () => {
  const free = { apiStyle: 'chatgpt-plan', chatGPTPlanAtSignIn: 'free' };
  const route = 'provider:synthetic:known';
  assert.equal(fixture('free-only', free).allowedModel(route).remoteModel, 'known');
  assert.equal(fixture('free-only', free).allowedModel('provider:synthetic:unknown'), null);
  for (const denied of [{ hasKey: false }, { enabled: false }, { chatGPTPlanAtSignIn: '', chatGPTPlanLabel: 'free' },
    { chatGPTReportedPlan: 'plus', chatGPTPlanReportedAt: '2026-12-10T00:00:00Z' },
    { apiStyle: 'openai-responses' }, { baseUrl: 'https://other.example/v1' }]) {
    assert.equal(fixture('free-only', { ...free, ...denied }).allowedModel(route), null);
  }
  assert.ok(fixture('free-only', { apiStyle: 'chatgpt-plan', chatGPTPlanAtSignIn: 'plus',
    chatGPTReportedPlan: 'free', chatGPTPlanReportedAt: '2026-12-10T00:00:00Z' }).allowedModel(route));
});

test('provider chat capability is a real route scope while legacy providers default to chat', () => {
  assert.equal(fixture('all-models', { capabilities: [] }).allowedModel('provider:synthetic:known'), null);
  assert.equal(fixture('all-models', { capabilities: ['image'] }).allowedModel('provider:synthetic:known'), null);
  assert.equal(fixture('all-models', { capabilities: ['chat'] }).allowedModel('provider:synthetic:known').remoteModel, 'known');
  assert.equal(fixture('all-models').allowedModel('provider:synthetic:known').remoteModel, 'known');
});

test('Zen API and desktop OpenCode have different chat access without a paid default', () => {
  const ctx = fixture('all-models', { baseUrl: 'https://opencode.ai/zen/v1', modelIds: ['big-pickle', 'deepseek-v4.1-flash-free', 'deepseek-v4.1-flash', 'kokoro-82m', 'gpt-image-2.5-sunburst'],
    capabilities: ['chat', 'image', 'speech'], modelKinds: { 'kokoro-82m': 'speech', 'gpt-image-2.5-sunburst': 'image' } });
  ctx.modelCatalog = [];
  const routes = globalThis.HexiGridCreationRoutes, [provider] = ctx.state.providers;
  assert.equal(ctx.firstAllowedModelId(), '');
  assert.equal(ctx.allowedModel('provider:synthetic:deepseek-v4.1-flash')?.remoteModel, 'deepseek-v4.1-flash');
  for (const id of ['big-pickle', 'deepseek-v4.1-flash-free', 'kokoro-82m', 'gpt-image-2.5-sunburst']) {
    assert.equal(ctx.allowedModel('provider:synthetic:' + id), null);
  }
  assert.deepEqual(routes.mediaModels(provider, 'speech'), ['kokoro-82m']);
  assert.equal(routes.route(provider, 'gpt-image-2.5-sunburst', 'image'), 'images');
  assert.equal(routes.route(provider, 'deepseek-v4.1-flash', 'image'), '');
  assert.throws(() => routes.checkChatModel(provider, 'big-pickle'), /OpenCode CLI/);
  assert.doesNotThrow(() => routes.checkChatModel({ baseUrl: 'http://127.0.0.1:11434/v1' }, 'big-pickle'));
});

test('policy fallback selects an available permitted provider and never falls back to a blocked paid model', () => {
  const context = fixture('free-only');
  context.modelCatalog = [{ id: 'native-paid', free: false }];
  assert.equal(context.firstAllowedModelId(), '');
  context.state.providers.push({ id: 'local', baseUrl: 'http://127.0.0.1:1234/v1', local: true, enabled: true, modelIds: ['cpu'] });
  assert.equal(context.firstAllowedModelId(), 'provider:local:cpu');
  context.state.providers[1].enabled = false;
  assert.equal(context.firstAllowedModelId(), '');
  context.state.settings.modelPolicy = 'all-models';
  assert.equal(context.firstAllowedModelId(), 'native-paid');
});

test('plan mode keeps enabled ChatGPT account models separate from keys and manual labels', () => {
  const route = 'provider:synthetic:known';
  const account = { apiStyle: 'chatgpt-plan' };
  for (const plan of ['free', 'go', 'plus', 'pro', 'business', 'enterprise', 'edu', '']) {
    const ctx = fixture('free-and-plans', { ...account, chatGPTPlanAtSignIn: plan });
    assert.equal(ctx.allowedModel(route).remoteModel, 'known');
    assert.equal(ctx.allowedModel('provider:synthetic:unlisted'), null);
    assert.equal(ctx.allowedModel('native-paid'), null);
    assert.ok(ctx.allowedModel('native-free'));
  }
  for (const denied of [{ apiStyle: 'openai-responses', chatGPTPlanLabel: 'go' },
    { baseUrl: 'https://other.example/v1' }, { requiresLocalApproval: true },
    { enabled: false }, { hasKey: false }, { invalid: true }]) {
    assert.equal(fixture('free-and-plans', { ...account, ...denied }).allowedModel(route), null);
  }
  const ctx = fixture('free-and-plans');
  ctx.modelCatalog = [{ id: 'codex', harnessId: 'codex', free: false, planAccess: true }];
  assert.ok(ctx.allowedModel('codex'));
  ctx.modelCatalog[0].planAccess = false;
  assert.equal(ctx.allowedModel('codex'), null);
  ctx.modelCatalog[0].planAccess = true;
  ctx.state.settings.modelPolicy = 'free-only';
  assert.equal(ctx.allowedModel('codex'), null);
});

test('Claude Code plan access requires a verified first-party subscription under the connected plans policy', () => {
  const status = { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'pro' };
  const ctx = fixture('free-and-plans');
  const route = 'harness:claude-code:default';
  const assign = (stdout) => {
    ctx.modelCatalog = [{ id: route, harnessId: 'claude-code', free: false, planAccess: claudePlanLogin(stdout) }];
    return ctx.allowedModel(route);
  };
  assert.ok(assign(JSON.stringify(status)));
  for (const change of [
    { loggedIn: false }, { authMethod: 'api_key' }, { authMethod: 'api_key_helper' }, { authMethod: 'oauth_token' },
    { apiProvider: 'thirdParty' }, { apiKeySource: 'external' }, { subscriptionType: null }, { subscriptionType: 'unknown' }
  ]) assert.equal(assign(JSON.stringify({ ...status, ...change })), null);
  assert.equal(assign(''), null);
  ctx.state.settings.modelPolicy = 'free-only';
  assert.equal(assign(JSON.stringify(status)), null);
});

test('actual owner APIs refuse cloud model selection and fall back to a configured local model under no-cost policy', { timeout: 30000 }, async () => {
  const prefix = 'hexigrid-provider-policy-', qa = await mkdtemp(path.join(os.tmpdir(), prefix));
  const profile = path.join(qa, 'profile'); await mkdir(profile);
  async function port() { const s = net.createServer(); await new Promise(r => s.listen(0, '127.0.0.1', r)); const p = s.address().port; await new Promise(r => s.close(r)); return p; }
  const ownerPort = await port(), relayPort = await port(), origin = `http://127.0.0.1:${ownerPort}`;
  const child = spawn(process.execPath, ['server.mjs'], { cwd: fileURLToPath(new URL('..', import.meta.url)), windowsHide: true, stdio: 'ignore', env: {
    SystemRoot: process.env.SystemRoot || '', HEXIGRID_PORT: String(ownerPort), HEXIGRID_AGENT_RELAY_PORT: String(relayPort), HEXIGRID_AGENT_RELAY_PUBLIC_ORIGIN: `http://127.0.0.1:${relayPort}`, HEXIGRID_DATA_DIR: path.join(qa, 'data'), HEXIGRID_DISABLE_OS_VAULT: '1', HOME: profile, USERPROFILE: profile, APPDATA: profile, LOCALAPPDATA: profile, CODEX_CLI: path.join(qa, 'missing-codex'), OPENCODE_CLI: path.join(qa, 'missing-opencode'), CLAUDE_CLI: path.join(qa, 'missing-claude')
  } });
  const cookies = new Map();
  async function call(route, method = 'GET', body, expectedStatus) {
    const headers = { cookie: [...cookies].map(([k,v]) => `${k}=${v}`).join('; ') };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (method !== 'GET') headers['x-hexigrid-csrf'] = decodeURIComponent(cookies.get('hexigrid_csrf') || '');
    const response = await fetch(origin + route, { method, headers, signal: AbortSignal.timeout(5000), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    for (const cookie of response.headers.getSetCookie()) { const pair = cookie.split(';')[0], at = pair.indexOf('='); cookies.set(pair.slice(0,at), pair.slice(at+1)); }
    const value = await response.json();
    if (expectedStatus === undefined) assert.ok(response.ok, `synthetic owner API ${response.status}: ${value.error || ''}`);
    else assert.equal(response.status, expectedStatus, `synthetic owner API ${response.status}: ${value.error || ''}`);
    return value;
  }
  try {
    let ready = false;
    for (let i = 0; i < 100; i++) { try { if ((await fetch(origin + '/api/system/identity', { signal: AbortSignal.timeout(1000) })).ok) { ready = true; break; } } catch {} assert.equal(child.exitCode, null); await new Promise(r => setTimeout(r, 100)); }
    assert.ok(ready, 'owned synthetic server started');
    await call('/api/auth/status'); await call('/api/auth/setup', 'POST', { password: 'synthetic-provider-policy-only' });
    // Explicit model IDs avoid discovery. No model server exists and no inference is requested.
    const local = (await call('/api/providers', 'POST', { name: 'Synthetic local', baseUrl: 'http://127.0.0.1:1/v1', models: 'cpu,spare' })).provider;
    const cloud = (await call('/api/providers', 'POST', { name: 'Synthetic remote', baseUrl: 'https://model-policy.invalid/v1', models: 'remote' })).provider;
    const localId = `provider:${local.id}:cpu`, cloudId = `provider:${cloud.id}:remote`;
    await call('/api/settings', 'PATCH', { modelPolicy: 'free-only', model: localId });
    assert.equal((await call('/api/settings', 'PATCH', { model: cloudId })).settings.model, localId);
    await call('/api/agents', 'POST', { name: 'Policy fixture', model: cloudId, useMemories: false, learnFromConversations: false }, 400);
    const agent = (await call('/api/agents', 'POST', { name: 'Policy fixture', model: localId, useMemories: false, learnFromConversations: false }, 201)).agent;
    assert.equal(agent.model, localId);
    const spare = `provider:${local.id}:spare`;
    await call('/api/settings','PATCH',{fallbackModel:cloudId},400);
    await call('/api/settings','PATCH',{fallbackModel:'unknown'},400);
    assert.equal((await call('/api/settings','PATCH',{fallbackModel:spare})).settings.fallbackModel,spare);
    await call(`/api/agents/${agent.id}`,'PATCH',{fallbackModel:localId},400);
    await call(`/api/agents/${agent.id}`,'PATCH',{fallbackModel:cloudId},400);
    for(const fallbackModel of [spare,'off','']) {
      await call(`/api/agents/${agent.id}`,'PATCH',{fallbackModel});
      const saved = (await call('/api/agents')).agents.find(item => item.id === agent.id);
      assert.equal(saved.fallbackModel,fallbackModel);
      assert.equal(saved.model,localId);
    }
    assert.equal((await call('/api/settings','PATCH',{fallbackModel:''})).settings.fallbackModel,'');
    await call(`/api/agents/${agent.id}`, 'PATCH', { model: cloudId }, 400);
    assert.equal((await call('/api/agents')).agents.find(item => item.id === agent.id).model, localId);
    assert.equal((await call('/api/settings', 'PATCH', { modelPolicy: 'all-models', model: cloudId })).settings.model, cloudId);
    const plans = (await call('/api/settings', 'PATCH', { modelPolicy: 'free-and-plans', model: cloudId })).settings;
    assert.equal(plans.modelPolicy, 'free-and-plans');
    assert.equal(plans.model, localId);
    await call(`/api/agents/${agent.id}`, 'PATCH', { model: cloudId }, 400);
    await call('/api/settings', 'PATCH', { modelPolicy: 'all-models', model: cloudId });
    assert.equal((await call('/api/settings', 'PATCH', { modelPolicy: 'free-only' })).settings.model, localId);
  } finally {
    const exited = child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise(resolve => child.once('close', resolve));
    child.kill(); await exited;
    const realTemp = await realpath(os.tmpdir()), realRoot = await realpath(qa), relative = path.relative(realTemp, realRoot);
    assert.ok(path.basename(realRoot).startsWith(prefix) && relative && !relative.startsWith('..') && !path.isAbsolute(relative));
    await rm(realRoot, { recursive: true, force: true });
  }
});
