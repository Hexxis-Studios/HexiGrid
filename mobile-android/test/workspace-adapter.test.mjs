import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const [adapterSource, workspaceSource] = await Promise.all([
  readFile(new URL('../android-workspace.js', import.meta.url), 'utf8'),
  readFile(new URL('../../public/workspace-ui.js', import.meta.url), 'utf8'),
]);

function editor(plugin) {
  const nodes = new Map();
  const buttons = new Map();
  const events = new Map();
  const notifications = [];
  const node = () => ({ value: '', dataset: {}, classList: { add() {}, toggle() {} }, listeners: {},
    addEventListener(event, callback) { this.listeners[event] = callback; },
    append(...items) { for (const button of items) buttons.set(button.textContent, button); },
  });
  const $ = selector => {
    if (selector === '#view-workspace .workspace-layout') return null;
    if (!nodes.has(selector)) nodes.set(selector, node());
    return nodes.get(selector);
  };
  const context = vm.createContext({
    window: { Capacitor: { Plugins: { HexiWorkspaceFile: plugin } } },
    document: { querySelector: $, querySelectorAll: () => [], getElementById: id => [...buttons.values()].find(button => button.id === id),
      createElement: node, addEventListener: (event, callback) => events.set(event, callback),
    },
    $, state: { workspaceFolder: '/' }, userConfirm: async () => true, notify: message => notifications.push(message),
  });
  vm.runInContext(adapterSource, context);
  const adapter = context.window.HexiGridAndroidWorkspace;
  const request = (route, options) => adapter.request(new URL(route, 'https://localhost'), options);
  context.api = request;
  context.approvedRequest = request;
  vm.runInContext(workspaceSource, context);
  vm.runInContext('loadWorkspace = async () => {}', context);
  events.get('DOMContentLoaded')();
  const click = label => buttons.get(label).listeners.click();
  const draft = $('#workspaceEditor');
  function edit(value) { draft.value = value; draft.listeners.input(); }
  return { $, context, adapter, request, click, buttons, draft, edit, notifications, events };
}

test('Android sends only selected vault downloads in bounded writes and cancels if access ends', async () => {
  const url = URL.createObjectURL(new Blob(['abcde']));
  try {
    const writes = [];
    let locked = false;
    const app = editor({
      createDownload: async info => {
        assert.deepEqual(info, { filename: 'asset.txt', size: 5 });
        return { downloadId: 'selected-copy' };
      },
      writeDownload: async input => {
        writes.push({ ...input });
        return { written: input.offset + Buffer.from(input.data || '', 'base64').length };
      },
    });
    app.context.window.HexiGridStandalone = {
      isActive: () => true,
      downloadChunk: (href, offset) => {
        assert.equal(href, url);
        if (offset === undefined) return { filename: 'asset.txt', size: 5 };
        if (locked) return;
        return offset === 0 ? 'YWJj' : 'ZGU=';
      }
    };
    const download = trusted => app.events.get('click')({ isTrusted: trusted, preventDefault() {},
      target: { closest: () => ({ href: url }) } });
    await download(false);
    assert.equal(writes.length, 0);
    await download(true);
    assert.deepEqual(writes, [
      { downloadId: 'selected-copy', offset: 0, data: 'YWJj' },
      { downloadId: 'selected-copy', offset: 3, data: 'ZGU=' }
    ]);
    assert.equal(app.notifications.at(-1), 'File saved.');
    locked = true;
    await download(true);
    assert.deepEqual(writes.at(-1), { downloadId: 'selected-copy', cancel: true });
    assert.match(app.notifications.at(-1), /workspace or file changed/);
  } finally { URL.revokeObjectURL(url); }
});

test('Android opens a validated picker result and keeps the original selection and edit through cancellation or failure', async () => {
  let next = async () => ({ selected: true, name: 'notes.txt', selectionId: 'one', content: 'original', sha256: 'original-hash' });
  let writes = 0;
  const app = editor({ choose: () => next(), read: async () => assert.fail('Open should reuse the already validated file contents'),
    save: async (data) => { writes++; assert.equal(data.selectionId, 'one'); assert.equal(data.expectedSha256, 'original-hash'); return { sha256: 'new-hash' }; },
  });
  assert.equal(app.$('#workspacePathInput').readOnly, true);
  await app.click('Choose a file');
  assert.equal(app.draft.value, 'original');
  app.edit('retained draft');
  next = async () => ({ selected: false });
  await app.click('Choose a file');
  next = async () => { throw new Error('Cannot read this file as UTF-8 text'); };
  await app.click('Choose a file');
  assert.equal(app.draft.value, 'retained draft');
  assert.equal((await app.request('/api/workspace/tree')).entries[0].path, '/@phone/notes.txt');
  await assert.rejects(app.request('/api/workspace/file?path=/other.txt'), /Choose a file/);
  await app.context.saveWorkspaceFile();
  assert.equal(writes, 1);
  assert.equal(app.$('#workspaceDraftStatus').textContent, 'No unsaved changes');
});

test('Android removes a missing phone document from Files and preserves the draft for Save a copy', async () => {
  let missing = true;
  const unavailable = () => { throw Object.assign(new Error('File unavailable'), { code: 'workspace_file_unavailable' }); };
  let saved;
  const app = editor({
    choose: async () => ({ selected: true, name: 'notes.txt', selectionId: 'one', content: 'original', sha256: 'first' }),
    read: async () => missing ? unavailable() : { content: 'restored', sha256: 'second' },
    save: unavailable,
    saveCopy: async data => { saved = data; return { saved: true }; },
  });
  const files = async () => (await app.request('/api/workspace/tree')).entries;
  await app.click('Choose a file');
  app.edit('local draft');
  await app.context.openWorkspaceFile('/@phone/notes.txt');
  assert.equal((await files()).length, 0);
  assert.equal(app.draft.value, 'local draft');
  assert.match(app.$('#workspaceDraftStatus').textContent, /unavailable/);
  await app.click('Save a copy');
  assert.equal(saved.selectionId, 'one');
  assert.equal(saved.content, 'local draft');
  assert.match(app.notifications.at(-1), /Choose the new file/);
  missing = false;
  await app.context.openWorkspaceFile('/@phone/notes.txt');
  assert.equal((await files())[0].path, '/@phone/notes.txt');
  assert.equal(app.draft.value, 'restored');
  app.edit('edited again');
  await app.context.saveWorkspaceFile();
  assert.equal((await files()).length, 0);
  assert.equal(app.draft.value, 'edited again');
  assert.equal(app.buttons.get('Save a copy').hidden, false);
  assert.match(app.$('#workspaceDraftStatus').textContent, /unavailable/);
});

test('Android keeps the original path and draft during conflict recovery and only retries from a current read', async () => {
  let copyResult = { saved: false };
  let copy;
  let saveError = 'workspace_file_changed';
  const writes = [];
  const app = editor({ choose: async () => ({ selected: true, name: 'notes.txt', selectionId: 'fixture', content: 'original', sha256: 'old-hash' }),
    read: async () => ({ content: 'other app revision', sha256: 'latest-hash' }),
    save: async (data) => { writes.push(data.expectedSha256); if (saveError) throw Object.assign(new Error('Write failed'), { code: saveError }); return { sha256: 'verified' }; },
    saveCopy: async (data) => { copy = data; return copyResult; },
  });
  await app.click('Choose a file');
  app.edit('keep these edits');
  await app.context.saveWorkspaceFile();
  assert.match(app.$('#workspaceDraftStatus').textContent, /original file changed/);
  assert.equal(app.buttons.get('Save a copy').hidden, false);
  assert.equal(app.$('[data-action="save-workspace-file"]').disabled, true);
  await app.click('Save a copy');
  assert.deepEqual(JSON.parse(JSON.stringify(copy)), { selectionId: 'fixture', content: 'keep these edits' });
  assert.equal(app.notifications.some(message => message.startsWith('Draft copy saved')), false);
  copyResult = { saved: true };
  await app.click('Save a copy');
  assert.equal(app.draft.value, 'keep these edits');
  assert.equal(app.$('#workspacePathInput').value, '/@phone/notes.txt');
  await app.context.openWorkspaceFile('/@phone/notes.txt');
  assert.equal(app.draft.value, 'other app revision');
  assert.equal(app.buttons.get('Save a copy').hidden, true);
  app.edit('new edit');
  saveError = 'workspace_file_write_unconfirmed';
  await app.context.saveWorkspaceFile();
  assert.match(app.$('#workspaceDraftStatus').textContent, /could not verify/);
  assert.equal(app.draft.value, 'new edit');
  await app.context.openWorkspaceFile('/@phone/notes.txt');
  app.edit('retry with current revision');
  saveError = '';
  await app.context.saveWorkspaceFile();
  assert.deepEqual(writes, ['old-hash', 'latest-hash', 'latest-hash']);
  assert.equal(app.$('#workspaceDraftStatus').textContent, 'No unsaved changes');
});

test('a read-only Android document stays read-only in the shared editor', async () => {
  const app = editor({ choose: async () => ({ selected: true, name: 'notes.txt', selectionId: 'fixture', content: 'original', sha256: 'hash', readOnly: true }),
    save: async () => assert.fail('Read-only documents cannot be written'),
  });
  await app.click('Choose a file');
  assert.equal(app.draft.readOnly, true);
  assert.match(app.$('#workspaceDraftStatus').textContent, /Android opened this file as read-only/);
  await app.context.saveWorkspaceFile();
});
