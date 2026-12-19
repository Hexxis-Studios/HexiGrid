import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createWorkspaceDocumentSync } from '../lib/workspace-document-sync.mjs';
import { restoredEditableWorkspaceDocuments, workspaceDocumentDigest } from '../public/workspace-documents.mjs';
import { applyGoogleWorkspaceRecordChanges, googleWorkspaceRecordCloud, projectGoogleWorkspaceRecords,
  synchronizeGoogleWorkspaceRecords } from '../public/google-workspace-backup.mjs';
import '../public/browser-crypto.js';

test('legacy editable copies cannot overwrite a restored agent attachment, including Windows case aliases', async () => {
  const html = '<h1>Original</h1>';
  const sha256 = await workspaceDocumentDigest(html);
  const folder = 'agent-files/lineage-11111111-1111-4111-8111-111111111111/0123456789abcdef0123/';
  const file = { area: 'workspace', path: folder + sha256 + '/Home.html', size: html.length, sha256, data: btoa(html) };
  const privateFiles = { files: [file] };
  const standalone = { path: folder + sha256 + '/README.md', content: 'Legacy text only' };
  const note = { path: 'Notes/Draft.md', content: 'Updated offline' };
  assert.deepEqual(restoredEditableWorkspaceDocuments({ privateFiles }), []);
  const workspaceDocuments = [{ path: file.path.toLowerCase(), content: 'Stale copy' }, standalone, note];
  assert.deepEqual(restoredEditableWorkspaceDocuments({ privateFiles, workspaceDocuments }), [standalone, note]);
  assert.equal(atob(file.data), html);
});

test('the existing encrypted workspace migrates its documents and saves later text changes on both devices', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'hexigrid-doc-sync-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const original = 'Existing workspace file';
  const subject = 'fixture-google-user';
  const key = 'f'.repeat(64);
  const baseFileId = 'fixture-base';
  let head = 'fixture-v2';
  const crypto = globalThis.HexiGridBrowserCrypto;
  const pcState = { settings: { auth: { googleSubject: subject } }, rooms: [], memories: [] };
  const phoneState = structuredClone(pcState);
  const initial = { ...pcState, privateFiles: { files: [
    { area: 'workspace', path: 'Notes/Draft.md', size: original.length, data: Buffer.from(original).toString('base64') },
    { area: 'workspace', path: 'Notes/Secret.txt', size: 6, data: Buffer.from('secret').toString('base64') },
    { area: 'media', path: 'fixture.png', size: 6, data: Buffer.from('binary').toString('base64') },
  ] } };
  await mkdir(path.join(root, 'Notes'));
  const file = path.join(root, 'Notes', 'Draft.md');
  await writeFile(file, original);
  await writeFile(path.join(root, 'Notes', 'Secret.txt'), 'secret');
  const desktop = createWorkspaceDocumentSync(root);
  assert.deepEqual(await desktop.collect(), [{ path: 'Notes/Draft.md', content: original }]);
  const files = new Map([[baseFileId, await crypto.encryptWithPassphrase(initial, key, 'google-workspace')],
    [head, await crypto.encryptWithPassphrase({ subject, baseFileId, records: {} }, key, 'google-workspace-records-v2')]]);
  const drive = {
    downloadWorkspaceBackup: async id => files.get(id),
    uploadWorkspaceRecords: async envelope => {
      assert.equal(envelope.purpose, 'google-workspace-records-v4');
      const id = `fixture-revision-${files.size}`;
      files.set(id, envelope);
      return id;
    },
  };
  const keys = { publishRecords: async (record, id) => { assert.equal(head, record.recordsFileId); head = id; } };
  function makeDevice(state, files) {
    let fileId = 'fixture-v2';
    let documentsReady = false;
    const cache = new Map();
    return () => synchronizeGoogleWorkspaceRecords({ cloud: googleWorkspaceRecordCloud({ keys, drive, subject,
      record: { fileId: baseFileId, recordsFileId: head, key }, cache, checkAccount() {} }, crypto), local: {
      read: async () => ({ records: projectGoogleWorkspaceRecords({ ...state, workspaceDocuments: files ? await files.collect() : state.workspaceDocuments || [] }), fileId, documentsReady }),
      commit: async update => {
        assert.equal(update.expectedFileId, fileId);
        if (files) await files.apply(update.changes, () => {});
        else applyGoogleWorkspaceRecordChanges(state, update.changes);
        fileId = update.fileId;
        documentsReady = true;
      },
    } });
  }
  const syncDesktop = makeDevice(pcState, desktop);
  const syncPhone = makeDevice(phoneState);
  assert.equal((await syncDesktop()).status, 'synced');
  assert.equal((await syncPhone()).status, 'synced');
  assert.equal(phoneState.workspaceDocuments[0].content, original);
  await writeFile(file, 'Changed on Windows');
  assert.equal((await syncDesktop()).status, 'synced');
  assert.equal((await syncPhone()).status, 'synced');
  assert.equal(phoneState.workspaceDocuments[0].content, 'Changed on Windows');
  phoneState.workspaceDocuments[0].content = 'Changed offline on Android';
  assert.equal((await syncPhone()).status, 'synced');
  assert.equal((await syncDesktop()).status, 'synced');
  assert.equal(await readFile(file, 'utf8'), 'Changed offline on Android');
  assert.equal((await syncDesktop()).status, 'in-sync');
  await assert.rejects(desktop.apply([{ key: 'document:../outside.md', before: null, after: { path: '../outside.md', content: 'unsafe' } }], () => {}), { status: 400 });
  await assert.rejects(desktop.apply([{ key: 'document:notes/draft.md', before: { path: 'Notes/Draft.md', content: 'stale' },
    after: { path: 'Notes/Draft.md', content: 'unwanted change' } }], () => {}), { status: 409 });
  assert.equal(await readFile(file, 'utf8'), 'Changed offline on Android');
  assert.equal(await readFile(path.join(root, 'Notes', 'Secret.txt'), 'utf8'), 'secret');
});
