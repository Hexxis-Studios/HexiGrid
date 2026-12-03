import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

test('Android backup save forwards the encrypted envelope and reports picker cancellation', async () => {
  const source = await readFile(new URL('../android-backup.js', import.meta.url), 'utf8');
  let received;
  const context = { window: { Capacitor: { Plugins: { HexiBackupFile: { save: async args => { received = args; return { saved: false }; } } } } } };
  vm.runInNewContext(source, context);
  const envelope = { format: 'hexigrid-browser-vault', purpose: 'backup', ciphertext: 'synthetic' };
  const result = await context.window.HexiGridAndroidBackup.save(envelope, 'test.json');
  assert.equal(result.saved, false);
  assert.deepEqual(JSON.parse(received.content), envelope);
  assert.equal(received.filename, 'test.json');
});

test('Android backup open returns the native picker result without changing its contents', async () => {
  const source = await readFile(new URL('../android-backup.js', import.meta.url), 'utf8');
  let opened = 0;
  const plugin = {
    save: async () => ({}),
    open: async () => { opened++; return { selected: true, name: 'fixture.json', content: '{"ciphertext":"synthetic"}' }; }
  };
  const context = { window: { Capacitor: { Plugins: { HexiBackupFile: plugin } } } };
  vm.runInNewContext(source, context);
  const result = await context.window.HexiGridAndroidBackup.open();
  assert.equal(opened, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), { selected: true, name: 'fixture.json', content: '{"ciphertext":"synthetic"}' });
});
