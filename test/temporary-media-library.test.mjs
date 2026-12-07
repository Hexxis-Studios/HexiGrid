import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

test('a shared-device media library uses memory and closes without touching the device library', async () => {
  const listeners = new Map();
  const window = {
    HexiGridStandalone: { isTemporarySession: () => true },
    indexedDB: { open: () => assert.fail('Guest media must never open IndexedDB') },
    addEventListener: (type, listener) => listeners.set(type, listener),
  };
  vm.runInNewContext(await readFile(new URL('../public/media-library-store.js', import.meta.url), 'utf8'), {
    window, indexedDB: window.indexedDB, structuredClone,
  });
  const library = window.HexiGridMediaStore;
  const content = new Blob(['fixture']);
  assert.equal((await library.list()).length, 0);
  await library.save({ id: 'demo', title: 'Guest file' }, content);
  assert.equal(await (await library.file('demo')).text(), 'fixture');
  assert.equal((await library.patch('demo', { title: 'Visitor file' })).title, 'Visitor file');
  const removed = await library.moveToTrash('demo');
  assert.ok(removed.removedAt);
  assert.equal((await library.restore(removed)).removedAt, undefined);
  assert.equal(await library.requestPersistentStorage(), false);
  listeners.get('hexigrid:temporary-workspace-closed')();
  assert.equal((await library.list()).length, 0);
  assert.equal(await library.file('demo'), undefined);
});
