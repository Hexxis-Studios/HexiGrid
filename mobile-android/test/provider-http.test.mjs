import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { webcrypto } from 'node:crypto';
import vm from 'node:vm';

const source = await readFile(new URL('../android-provider-http.js', import.meta.url), 'utf8');
const makeContext = plugin => {
  const context = { window: { Capacitor: { Plugins: { HexiProviderHttp: plugin } } }, crypto: webcrypto, Response, DOMException, atob, Uint8Array };
  vm.runInNewContext(source, context);
  return context.window.HexiGridAndroidProviderHttp;
};

test('provider requests preserve HTTP status and JSON without exposing keys', async () => {
  let request;
  const adapter = makeContext({ request: async value => { request = value; return { status: 401, body: '{"error":"denied"}' }; }, cancel: async () => {} });
  const response = await adapter.fetch('https://provider.example/v1/models', { headers: { authorization: 'test-only' } });
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, 'denied');
  assert.equal(request.headers.authorization, 'test-only');
});

test('provider speech preserves audio bytes and MIME type through the native bridge', async () => {
  let request;
  const adapter = makeContext({ request: async value => { request = value; return { status: 200, contentType: 'audio/mpeg', base64: 'AAEC/f7/' }; }, cancel: async () => {} });
  const response = await adapter.fetch('https://provider.example/v1/audio/speech', { method: 'POST', audio: true });
  assert.equal(request.audio, true);
  assert.equal(response.headers.get('content-type'), 'audio/mpeg');
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [0, 1, 2, 253, 254, 255]);
});

test('aborting a pending provider request cancels the native request', async () => {
  let resolveRequest, cancelled;
  const adapter = makeContext({ request: () => new Promise(resolve => { resolveRequest = resolve; }), cancel: async ({ id }) => { cancelled = id; } });
  const controller = new AbortController();
  const pending = adapter.fetch('https://provider.example/v1/models', { signal: controller.signal });
  controller.abort();
  resolveRequest({ status: 200, body: '{}' });
  await assert.rejects(pending, error => error.name === 'AbortError');
  assert.ok(cancelled);
});

test('cancellation settles immediately even if native networking never responds', async () => {
  let cancelled = 0;
  const adapter = makeContext({ request: () => new Promise(() => {}), cancel: async () => { cancelled++; } });
  const controller = new AbortController();
  const pending = adapter.fetch('https://provider.example/v1/models', { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, error => error.name === 'AbortError');
  assert.equal(cancelled, 1);
});

test('already cancelled requests do not reach native networking', async () => {
  let requests = 0;
  const adapter = makeContext({ request: () => { requests++; }, cancel: async () => {} });
  const controller = new AbortController(); controller.abort();
  await assert.rejects(adapter.fetch('https://provider.example/v1/models', { signal: controller.signal }), error => error.name === 'AbortError');
  assert.equal(requests, 0);
});
