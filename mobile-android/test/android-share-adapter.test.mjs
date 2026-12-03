import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../android-share.js', import.meta.url), 'utf8');

test('Android share adapter maps pending text and consumes only after caller success', async () => {
  let listener;
  let pending = { available: true, id: 'share-1', text: 'untrusted plain text' };
  const calls = [];
  const plugin = {
    addListener: async (name, fn) => { assert.equal(name, 'shareReady'); listener = fn; return { remove() {} }; },
    share: async value => { calls.push(['share', value]); return { shared: true }; },
    pending: async () => pending,
    consume: async value => { calls.push(['consume', value]); return { consumed: value.id === 'share-1' }; }
  };
  class CustomEvent { constructor(type, init) { this.type = type; this.detail = init.detail; } }
  const events = [];
  const context = { CustomEvent, window: { Capacitor: { Plugins: { HexiGridAndroidShare: plugin } }, dispatchEvent: event => events.push(event) } };
  vm.runInNewContext(source, context);
  await new Promise(resolve => setImmediate(resolve));
  const share = context.window.HexiGridAndroidShare;

  assert.deepEqual(JSON.parse(JSON.stringify(await share.share({ text: 'outbound' }))), { shared: true });
  assert.deepEqual(JSON.parse(JSON.stringify(await share.pending())), { id: 'share-1', text: 'untrusted plain text' });
  assert.equal(await share.consume('share-1'), true);
  assert.equal(await share.consume(null), false);
  listener({ id: 'share-1', text: 'must not be forwarded in event' });
  assert.equal(events.at(-1).type, 'hexigrid:android-share-ready');
  assert.deepEqual(JSON.parse(JSON.stringify(events.at(-1).detail)), { id: 'share-1' });
  pending = { available: false };
  assert.equal(await share.pending(), null);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [['share', { text: 'outbound' }], ['consume', { id: 'share-1' }]]);
});

test('Android share adapter stays absent outside the native bridge', () => {
  const context = { window: { Capacitor: { Plugins: {} } } };
  vm.runInNewContext(source, context);
  assert.equal(context.window.HexiGridAndroidShare, undefined);
});
