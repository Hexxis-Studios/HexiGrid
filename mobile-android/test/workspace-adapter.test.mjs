import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

test('Android editor only exposes the file chosen in the system picker and preserves conflict errors', async () => {
  let listener; let click; let saved;
  const plugin = {
    choose: async () => ({ selected: true, name: 'notes.txt', selectionId: 'one' }),
    read: async () => ({ content: 'hello', sha256: 'old-hash' }),
    save: async (value) => { saved = value; throw Object.assign(new Error('File changed'), { code: 'workspace_file_changed' }); }
  };
  const document = {
    addEventListener: (_, callback) => { listener = callback; },
    querySelector: (selector) => selector === '.file-panel-head' ? { append() {} } : { value: '' },
    createElement: () => ({ addEventListener: (_, callback) => { click = callback; } })
  };
  const context = vm.createContext({ window: { Capacitor: { Plugins: { HexiWorkspaceFile: plugin } } }, document,
    workspaceDraftChanged: () => false, workspaceSavedDraft: null, loadWorkspace: async () => {}, openWorkspaceFile: async () => {}, notify: () => {} });
  vm.runInContext(await readFile(new URL('../android-workspace.js', import.meta.url), 'utf8'), context);
  listener(); await click();
  const adapter = context.window.HexiGridAndroidWorkspace;
  const url = (path) => new URL(path, 'https://localhost');
  const tree = await adapter.request(url('/api/workspace/tree'));
  assert.equal(tree.entries[0].name, 'notes.txt');
  await assert.rejects(adapter.request(url('/api/workspace/file?path=/other')), /Choose a file/);
  const file = await adapter.request(url('/api/workspace/file?path=/notes.txt'));
  assert.equal(file.content, 'hello');
  await assert.rejects(adapter.request(url('/api/workspace/file'), { method: 'PUT', body: JSON.stringify({ path: '/notes.txt', content: 'edited', expectedSha256: file.sha256 }) }), error => error.body.code === 'workspace_file_changed');
  assert.equal(saved.expectedSha256, 'old-hash');
  await assert.rejects(adapter.request(url('/api/workspace/file'), { method: 'PUT', body: JSON.stringify({ path: '/other', content: 'edited', expectedSha256: file.sha256 }) }), /Open a selected file/);
});
