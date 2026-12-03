import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../public/browser-vault.js', import.meta.url), 'utf8');

function fixture() {
  let stored;
  let failNext = false;
  const commits = [];
  const indexedDB = { open() {
    const request = {};
    queueMicrotask(() => {
      const db = {
        close() {},
        transaction(_, mode) {
          const transaction = { objectStore() { return {
            get() { const result = {}; queueMicrotask(() => { result.result = structuredClone(stored); result.onsuccess(); }); return result; },
            put(value) { const result = {}; queueMicrotask(() => {
              if (failNext) { failNext = false; transaction.onabort(); return; }
              stored = structuredClone(value); commits.push(structuredClone(value.state)); result.onsuccess(); transaction.oncomplete();
            }); return result; }
          }; } };
          return transaction;
        }
      };
      request.result = db;
      request.onsuccess();
    });
    return request;
  } };
  const browserCrypto = {
    deriveKey: async () => ({}), bytesToBase64: () => 'salt', base64ToBytes: () => new Uint8Array(), ITERATIONS: 1,
    seal: async (value, key, options) => ({ ...options, state: structuredClone(value.state) }),
    open: async envelope => ({ marker: 'hexigrid-standalone-state', state: structuredClone(envelope.state) })
  };
  const context = { window: { HexiGridBrowserCrypto: browserCrypto }, indexedDB, structuredClone,
    crypto: { getRandomValues: value => value }, Uint8Array };
  vm.runInNewContext(source, context);
  return { vault: context.window.HexiGridBrowserVault, commits, fail: () => { failNext = true; } };
}

test('queued writes persist their own snapshots in order', async () => {
  const { vault, commits } = fixture();
  await vault.setup('fixture', { value: 0 });
  await Promise.all([vault.write({ value: 1 }), vault.write({ value: 2 })]);
  assert.deepEqual(commits, [{ value: 0 }, { value: 1 }, { value: 2 }]);
  vault.lock(); await vault.unlock('fixture');
  assert.equal(vault.read().value, 2);
});

test('a failed write is reported, restores the last committed state, and does not poison future saves', async () => {
  const { vault, fail } = fixture();
  await vault.setup('fixture', { value: 0 });
  fail();
  await assert.rejects(vault.write({ value: 1 }), /could not save/);
  assert.equal(vault.read().value, 0);
  await vault.write({ value: 2 });
  vault.lock(); await vault.unlock('fixture');
  assert.equal(vault.read().value, 2);
});

test('a queued save can recover after the preceding save fails', async () => {
  const { vault, fail } = fixture();
  await vault.setup('fixture', { value: 0 });
  fail();
  const first = vault.write({ value: 1 });
  const second = vault.write({ value: 2 });
  await assert.rejects(first, /could not save/);
  await second;
  assert.equal(vault.read().value, 2);
  vault.lock(); await vault.unlock('fixture');
  assert.equal(vault.read().value, 2);
});
