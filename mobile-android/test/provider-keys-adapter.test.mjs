import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../android-provider-keys.js', import.meta.url), 'utf8');
test('Android keys use the native plugin and do not fall back to browser storage', async () => {
  let value;
  const plugin = { put: async input => { value = input.value; }, get: async () => ({ value }), remove: async () => { value = ''; } };
  const context = { window: { Capacitor: { Plugins: { HexiProviderKey: plugin } } } };
  vm.runInNewContext(source, context);
  await context.window.HexiGridAndroidProviderKeys.put('provider-fixture', 'synthetic');
  assert.equal(await context.window.HexiGridAndroidProviderKeys.get('provider-fixture'), 'synthetic');
  await context.window.HexiGridAndroidProviderKeys.remove('provider-fixture');
  assert.equal(value, '');
  const missing = { window: { Capacitor: { Plugins: {} } } };
  vm.runInNewContext(source, missing);
  assert.throws(() => missing.window.HexiGridAndroidProviderKeys.put('provider-fixture', 'synthetic'), /unavailable/);
});
