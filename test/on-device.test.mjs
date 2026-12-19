import test from 'node:test';
import assert from 'node:assert/strict';
import { handleProviderSettingsRequest } from '../lib/provider-settings-routes.mjs';
import { createOnDeviceProvider, isOnDeviceModel, isOnDeviceProvider, isRetiredOnDeviceRoute, normalizeOnDeviceModels, sanitizeOnDeviceProvider } from '../lib/on-device.mjs';

test('on-device model records are normalized, deduplicated, and bounded', () => {
  const models = normalizeOnDeviceModels([
    { id: 'Llama-3.2-1B-Instruct-q4f16_1-MLC', label: 'Small model', vramRequiredMB: 900.4, lowResource: true },
    { id: 'Llama-3.2-1B-Instruct-q4f16_1-MLC', label: 'Updated label' },
    { id: 'not valid/model' },
    'Phi-3.5-mini-instruct-q4f16_1-MLC'
  ]);
  assert.deepEqual(models.map((model) => model.id), ['Llama-3.2-1B-Instruct-q4f16_1-MLC', 'Phi-3.5-mini-instruct-q4f16_1-MLC']);
  assert.equal(models[0].label, 'Updated label');
  assert.equal(models[0].lowResource, false);
  assert.throws(() => normalizeOnDeviceModels([]), /at least one/);
});

test('on-device provider contains no credential fields and accepts browser models', () => {
  const provider = createOnDeviceProvider({
    name: 'My browser',
    deviceId: 'browser-12345678',
    models: [{ id: 'Phi-3.5-mini-instruct-q4f16_1-MLC', label: 'Phi mini' }],
    apiKey: 'must-not-be-stored'
  }, { id: 'provider-browser-test', createdAt: '2026-09-14T00:00:00.000Z' });
  assert.equal(isOnDeviceProvider(provider), true);
  assert.equal(isOnDeviceModel(provider.modelIds[0], provider), true);
  assert.equal(provider.hasKey, false);
  assert.equal('apiKey' in provider, false);
  assert.equal(provider.baseUrl, 'browser://webllm');
  const sanitized = sanitizeOnDeviceProvider({ ...provider, apiKey: 'must-not-leak', hasKey: true });
  assert.equal(sanitized.hasKey, false);
  assert.equal('apiKey' in sanitized, false);
});

const retiredModel = { id: 'meta-ai-app', label: 'Meta AI app', kind: 'android-app', packageName: 'com.facebook.aura' };
const oldConnection = {
  id: 'provider-meta-ai-test', name: 'Previous connection', kind: 'browser-webllm', enabled: true,
  deviceId: 'browser-12345678', createdAt: '2026-11-13T00:00:00.000Z',
  modelIds: [retiredModel.id], modelMeta: [retiredModel]
};

test('retired app identifiers and metadata cannot create or dispatch on-device models', () => {
  for (const model of [retiredModel, retiredModel.id, { model_id: retiredModel.id },
    { id: 'alias', kind: 'android-app' }, { model_id: 'alias', androidApp: true }]) {
    const id = typeof model === 'string' ? model : model.id || model.model_id;
    assert.throws(() => normalizeOnDeviceModels([model]), /not valid/);
    assert.throws(() => createOnDeviceProvider({ models: ['local', model] }, oldConnection), /retired/);
    assert.equal(isOnDeviceModel(id, { ...oldConnection, modelIds: [id], modelMeta: [model] }), false);
  }
});

test('legacy records survive reload without registering an active model or leaking credentials', () => {
  const saved = sanitizeOnDeviceProvider({ ...oldConnection, modelMeta: [{ ...retiredModel, secret: 'discard' }] }, { preserveRetired: true });
  assert.deepEqual(saved.retiredModels, [retiredModel]);
  assert.deepEqual(sanitizeOnDeviceProvider(saved, { preserveRetired: true }), saved);
  for (const source of [saved, { ...oldConnection, modelMeta: [] }]) {
    const provider = sanitizeOnDeviceProvider(source);
    assert.equal(provider.id, oldConnection.id);
    assert.equal(provider.name, oldConnection.name);
    assert.equal(provider.deviceId, oldConnection.deviceId);
    assert.equal(provider.retired, true);
    assert.equal(provider.enabled, false);
    assert.equal(provider.local, false);
    assert.deepEqual(provider.modelIds, []);
    assert.deepEqual(provider.modelMeta, []);
    assert.equal(Object.hasOwn(provider, 'retiredModels'), false);
    assert.deepEqual(sanitizeOnDeviceProvider(provider), provider);
  }
});

test('a mixed legacy connection keeps supported WebLLM models available', () => {
  const mixed = { ...oldConnection, modelIds: [retiredModel.id, 'local'], modelMeta: [retiredModel, { id: 'local' }] };
  const saved = sanitizeOnDeviceProvider(mixed, { preserveRetired: true });
  assert.deepEqual(saved.retiredModels, [retiredModel]);
  const provider = sanitizeOnDeviceProvider(saved);
  assert.equal(provider.enabled, true);
  assert.equal(provider.local, true);
  assert.deepEqual(provider.modelIds, ['local']);
  assert.equal(isOnDeviceModel('local', provider), true);
  assert.equal(isOnDeviceModel(retiredModel.id, provider), false);
  assert.equal(isRetiredOnDeviceRoute(`provider:${saved.id}:${retiredModel.id}`, [saved]), true);
  assert.equal(isRetiredOnDeviceRoute(`provider:${saved.id}:local`, [saved]), false);
  assert.equal(isRetiredOnDeviceRoute(`provider:${saved.id}:${retiredModel.id}`, [{ ...saved, kind: 'api' }]), false);
  assert.deepEqual(mixed.modelIds, [retiredModel.id, 'local']);
});

test('provider test refuses retired connections and reports supported browser models', async () => {
  const check = provider => handleProviderSettingsRequest(null, null, {
    pathname: `/api/providers/${provider.id}/test`, method: 'POST',
    getState: () => ({ providers: [provider], receipts: [] }),
    json: (_, status, body) => ({ status, body })
  });
  const disabled = await check(sanitizeOnDeviceProvider(oldConnection, { preserveRetired: true }));
  assert.equal(disabled.status, 409);
  assert.match(disabled.body.error, /retired/);
  const local = await check(createOnDeviceProvider({ models: ['local'] }, { id: 'browser-provider' }));
  assert.equal(local.status, 200);
  assert.deepEqual(local.body.models, ['local']);
});
