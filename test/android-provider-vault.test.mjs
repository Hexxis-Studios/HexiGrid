import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { webcrypto } from 'node:crypto';
import vm from 'node:vm';

test('Android provider keys migrate, rotate safely, and are omitted from backups', async () => {
  let saved, failWrite = false, backup, usedKey;
  const keys = new Map();
  const vault = {
    setup: async (_, value) => { saved = structuredClone(value); },
    read: () => structuredClone(saved),
    write: async value => { if (failWrite) { failWrite = false; throw new Error('storage failed'); } saved = structuredClone(value); },
    status: async () => ({ configured: true, unlocked: true })
  };
  const context = vm.createContext({ window: {}, crypto: webcrypto, URL, structuredClone, AbortController, AbortSignal,
    location: { origin: 'https://localhost', protocol: 'https:' }, navigator: { onLine: true } });
  context.window = context;
  context.HexiGridBrowserVault = vault;
  context.HexiGridAndroidProviderKeys = {
    put: async (ref, value) => { keys.set(ref, value); }, get: async ref => keys.get(ref), remove: async ref => { keys.delete(ref); }
  };
  context.HexiGridBrowserCrypto = { encryptWithPassphrase: async value => { backup = value; return {}; } };
  context.HexiGridBrowserProviders = { cleanUrl: value => value, usageBudgetFeedback: () => ({}),
    discover: async (_, secret) => { usedKey = secret; return { models: [{ id: 'model' }], message: 'connected' }; } };
  vm.runInContext(await readFile(new URL('../public/standalone-runtime.js', import.meta.url), 'utf8'), context);
  const request = context.HexiGridStandalone.request;
  await request('/api/auth/setup', { method: 'POST', body: JSON.stringify({ password: 'fixture' }) });
  const created = await request('/api/providers', { method: 'POST', body: JSON.stringify({ name: 'Example', baseUrl: 'https://example.test', apiKey: 'first-key', models: 'model' }) });
  const id = created.provider.id;
  assert.equal(created.provider.hasKey, true);
  assert.doesNotMatch(JSON.stringify(saved), /first-key/);
  const originalRef = saved.providers[0].credentialRef;
  assert.equal(keys.get(originalRef), 'first-key');
  await request(`/api/providers/${id}/test`, { method: 'POST' });
  assert.equal(usedKey, 'first-key');
  failWrite = true;
  await assert.rejects(request(`/api/providers/${id}/key`, { method: 'PUT', body: JSON.stringify({ apiKey: 'new-key' }) }), /storage failed/);
  assert.equal(keys.size, 1);
  assert.equal(keys.get(originalRef), 'first-key');
  await request(`/api/providers/${id}/key`, { method: 'PUT', body: JSON.stringify({ apiKey: 'new-key' }) });
  assert.equal(keys.has(originalRef), false);
  assert.equal(keys.get(saved.providers[0].credentialRef), 'new-key');
  const priorRef = saved.providers[0].credentialRef;
  saved.providers[0].secret = 'legacy-key';
  await request('/api/bootstrap');
  assert.equal(saved.providers[0].secret, '');
  assert.equal(keys.get(saved.providers[0].credentialRef), 'legacy-key');
  assert.equal(keys.has(priorRef), false);
  await request('/api/backup/export', { method: 'POST', body: JSON.stringify({ passphrase: 'fixture' }) });
  assert.doesNotMatch(JSON.stringify(backup), /legacy-key|credentialRef/);
});
