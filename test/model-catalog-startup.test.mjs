import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../public/model-selection.js', import.meta.url), 'utf8');
const costPolicy = await readFile(new URL('../public/model-cost-policy.js', import.meta.url), 'utf8');
function getAvailableModels(data) {
  const context = vm.createContext({ state: { data }, providerCanAnswer: () => true });
  context.window = context;
  vm.runInContext(costPolicy, context);
  vm.runInContext(source, context);
  const helper = context.availableModels;
  return Array.from(helper());
}

test('model catalog rendering tolerates the UI loading before bootstrap data arrives', () => {
  assert.deepEqual(getAvailableModels(null), []);
  assert.deepEqual(getAvailableModels({ modelCatalog: [], providers: [] }), []);
});

test('profile dropdown allows ChatGPT, Claude and Codex plans without enabling paid API options', () => {
  const base = { enabled: true, name: 'Account', modelIds: ['listed'], baseUrl: 'https://api.openai.com/v1' };
  const data = { settings: { modelPolicy: 'free-only' }, providers: [
    { ...base, id: 'go', apiStyle: 'chatgpt-plan', chatGPTPlanAtSignIn: 'go' },
    { ...base, id: 'key', apiStyle: 'openai-responses', chatGPTPlanLabel: 'go' }
  ], modelCatalog: [{ id: 'cli', harnessId: 'codex', label: 'Codex', planAccess: true, free: false },
    { id: 'claude-subscription', harnessId: 'claude-code', label: 'Claude', planAccess: true, free: false },
    { id: 'claude-api', harnessId: 'claude-code', label: 'Claude', planAccess: false, free: false }] };
  const context = vm.createContext({ state: { data }, providerCanAnswer: () => true, escapeHtml: String });
  context.window = context;
  vm.runInContext(costPolicy, context);
  vm.runInContext(source, context);
  const blocked = id => context.modelOptions('').split('<option ').find(row => row.startsWith('value="' + id + '"')).split('>')[0].includes('disabled');
  for (const [policy, plans, keys] of [['free-only', true, true], ['free-and-plans', false, true], ['all-models', false, false]]) {
    data.settings.modelPolicy = policy;
    assert.equal(blocked('cli'), plans);
    assert.equal(blocked('claude-subscription'), plans);
    assert.equal(blocked('claude-api'), keys);
    assert.equal(blocked('provider:go:listed'), plans);
    assert.equal(blocked('provider:key:listed'), keys);
  }
});

test('identical model names from two ChatGPT connections stay separately assignable', () => {
  const provider = { name: 'qa@example.test', apiStyle: 'chatgpt-plan', enabled: true, modelIds: ['listed-model'] };
  const models = getAvailableModels({ providers: [
    { ...provider, id: 'provider-00000001' }, { ...provider, id: 'provider-00000002' }
  ] });
  assert.deepEqual(models.map(model => model.id), ['provider:provider-00000001:listed-model', 'provider:provider-00000002:listed-model']);
  assert.notEqual(models[0].label, models[1].label);
});

test('the catalog labels the exact refreshed workspace and distinguishes accounts with the same display name', () => {
  const account = { name: 'qa@example.test', enabled: true, modelIds: ['listed-model'] };
  const personal = { ...account, id: 'provider-personal', apiStyle: 'chatgpt-plan', chatGPTPlanAtSignIn: 'plus', chatGPTReportedPlan: 'unknown' };
  const business = { ...account, id: 'provider-business', apiStyle: 'chatgpt-plan', chatGPTPlanAtSignIn: 'business', chatGPTReportedPlan: 'enterprise',
    chatGPTPlanReportedAt: '2026-12-04T12:00:00.000Z' };
  const model = { ...account, name: 'same-hugging-face-name', apiStyle: 'huggingface-oauth' };
  const models = getAvailableModels({ providers: [personal, business, { ...model, id: 'provider-00000001' }, { ...model, id: 'provider-00000002' }] });
  assert.equal(models[0].label, 'qa@example.test · Plus / listed-model');
  assert.equal(models[1].label, 'qa@example.test · Enterprise / listed-model');
  assert.equal(models[1].id, 'provider:provider-business:listed-model');
  assert.notEqual(models[2].label, models[3].label);
});

test('OpenCode keeps the underlying provider label and identifies its own route', () => {
  const direct = { id: 'harness:codex:model:shared', label: 'Codex · Shared', harnessId: 'codex' };
  const wrapped = { id: 'harness:opencode:openai/shared', label: 'Codex pool · Shared', harnessId: 'opencode', provider: 'openai' };
  const named = { id: 'harness:opencode:opencode/test', label: 'OpenCode test', harnessId: 'opencode' };
  const models = getAvailableModels({ modelCatalog: [direct, wrapped, named] });
  assert.deepEqual(models.map(model => model.id), [direct.id, wrapped.id, named.id]);
  assert.deepEqual(models.map(model => model.label), [direct.label, 'OpenCode · Codex pool · Shared', named.label]);
  assert.equal(models[1].provider, 'openai');
  assert.equal(wrapped.label, 'Codex pool · Shared');
});
