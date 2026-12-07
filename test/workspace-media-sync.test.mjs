import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import '../public/browser-crypto.js';
import { cacheImportedGoogleWorkspaceRoot, googleWorkspaceRecordCloud, projectGoogleWorkspaceRecords, sealGoogleWorkspaceRecords, synchronizeGoogleWorkspaceRecords, workspaceMediaPurpose } from '../public/google-workspace-backup.mjs';
import { mediaRecordKey, prepareWorkspaceMedia, updateVaultMedia, projectWorkspaceMedia } from '../public/workspace-media.mjs';
import { createWorkspaceMediaStore } from '../lib/workspace-media-sync.mjs';

const subject = 'synthetic-media-account';
const key = 'workspace-media-fixture-password';
const original = { settings: { auth: { googleSubject: subject } }, rooms: [], memories: [], media: [], agents: [{ id: 'agent-media' }] };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/5V0AAAAASUVORK5CYII=', 'base64');
function asset(state, bytes = png) {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const item = { id: 'media-example', type: 'image', mimeType: 'image/png', filename: 'picture.png', size: bytes.length };
  state.media = [item];
  state.privateFiles = { files: [{ area: 'media', path: item.filename, size: bytes.length, sha256, data: bytes.toString('base64') }] };
}

test('inline media reuses the opened backup without keeping private bytes in the shared cache', async () => {
  const snapshot = structuredClone(original);
  asset(snapshot);
  const fileId = 'fixture-original';
  const envelope = await HexiGridBrowserCrypto.encryptWithPassphrase(snapshot, key, 'google-workspace');
  const cache = new Map();
  let downloads = 0;
  const newCloud = () => googleWorkspaceRecordCloud({
    subject, cache, record: { key, fileId }, checkAccount() {},
    drive: { downloadWorkspaceBackup: async id => {
      assert.equal(id, fileId);
      downloads++;
      return envelope;
    } },
  });
  const firstSync = newCloud();
  const { records } = await firstSync.head();
  const mediaKey = 'image:media-example';
  const item = records[mediaKey];
  const data = png.toString('base64');
  assert.equal(await firstSync.media(fileId, mediaKey, item), data);
  assert.equal(downloads, 1);
  assert.ok(!JSON.stringify(cache.get(fileId)).includes(data));

  const laterSync = newCloud();
  await laterSync.head();
  assert.equal(downloads, 1);
  assert.equal(await laterSync.media(fileId, mediaKey, item), data);
  assert.equal(await laterSync.media(fileId, mediaKey, item), data);
  assert.equal(downloads, 2);
});

test('first sync after import reads the newer revision without downloading the backup again', async () => {
  const snapshot = structuredClone(original);
  asset(snapshot);
  const baseFileId = 'fixture-original';
  const recordsFileId = 'fixture-revision';
  const records = projectGoogleWorkspaceRecords(snapshot);
  const updatedRecords = { ...records, 'preference:display-name': 'Updated elsewhere' };
  const mediaHash = records['image:media-example'].sha256;
  const latest = await sealGoogleWorkspaceRecords({
    subject, baseFileId, records: updatedRecords, blobs: { [mediaHash]: [] },
  }, key);
  const cache = new Map();
  cacheImportedGoogleWorkspaceRoot(cache, baseFileId, records);
  const drive = { downloadWorkspaceBackup: async id => {
    assert.equal(id, recordsFileId, 'the imported root and its inline media are already local');
    return latest;
  } };
  const cloud = googleWorkspaceRecordCloud({ subject, cache, drive, checkAccount() {}, record: { key, fileId: baseFileId, recordsFileId } });
  let committed;
  const result = await synchronizeGoogleWorkspaceRecords({ cloud, local: {
    read: async () => ({ records, fileId: null, mediaReady: false, documentsReady: false }),
    commit: async update => { committed = update; },
  } });
  assert.equal(result.status, 'synced');
  assert.equal(committed.fileId, recordsFileId);
  assert.deepEqual(committed.changes, [{ key: 'preference:display-name', before: null, after: 'Updated elsewhere' }]);
  assert.ok(!JSON.stringify(cache.get(baseFileId)).includes(png.toString('base64')));
});

test('new and replaced files travel separately from records; subsequent sign-ins apply the latest revision', async t => {
  const baseFileId = 'fixture-original';
  const files = new Map([[baseFileId, await HexiGridBrowserCrypto.encryptWithPassphrase(original, key, 'google-workspace')]]);
  let head = null, uploads = 0, downloads = 0;
  const drive = {
    downloadWorkspaceBackup: async id => { const envelope = files.get(id); if (envelope.purpose === workspaceMediaPurpose) downloads++; return envelope; },
    uploadWorkspaceRecords: async envelope => {
      const id = 'fixture-media-' + files.size;
      if (envelope.purpose === workspaceMediaPurpose) uploads++;
      assert.ok(!JSON.stringify(envelope).includes('picture.png'));
      files.set(id, envelope);
      return id;
    },
    discardWorkspaceRecords: async id => files.delete(id),
  };
  function device(state) {
    const cache = new Map();
    let fileId = null, ready = false;
    return () => synchronizeGoogleWorkspaceRecords({
      cloud: googleWorkspaceRecordCloud({ drive, cache, checkAccount() {}, subject, record: { key, fileId: baseFileId, recordsFileId: head },
        keys: { publishRecords: async (before, id) => { assert.equal(head, before.recordsFileId); head = id; } } }),
      local: { read: async () => ({ records: projectGoogleWorkspaceRecords(state), fileId, mediaReady: ready }),
        readMedia: async (_, record) => state.privateFiles.files.find(file => file.sha256 === record.sha256).data,
        commit: async update => {
          assert.equal(update.expectedFileId, fileId);
          const decoded = await prepareWorkspaceMedia(update.changes, update.mediaData);
          updateVaultMedia(state, update.changes, decoded);
          for (const change of update.changes.filter(change => !mediaRecordKey(change.key))) {
            assert.equal(change.key, 'preference:display-name');
            state.settings.owner = { displayName: change.after };
          }
          fileId = update.fileId; ready = true;
        },
      },
    });
  }
  const pc = structuredClone(original), phone = structuredClone(original);
  const windows = device(pc), android = device(phone);
  asset(pc);
  await windows(); await android();
  assert.equal(phone.privateFiles.files[0].data, png.toString('base64'));
  assert.deepEqual([uploads, downloads], [1, 1]);
  phone.settings.owner = { displayName: 'Fixture owner' };
  await android(); await windows();
  assert.deepEqual([uploads, downloads], [1, 1]);
  const replacement = Buffer.concat([png, Buffer.from([1])]);
  asset(phone, replacement);
  await android(); await windows();
  assert.deepEqual([uploads, downloads], [2, 2]);
  assert.equal(pc.privateFiles.files[0].data, replacement.toString('base64'));
  const fresh = structuredClone(original);
  const syncFresh = device(fresh);
  await syncFresh();
  assert.deepEqual(projectGoogleWorkspaceRecords(fresh), projectGoogleWorkspaceRecords(pc));
  assert.equal(fresh.privateFiles.files[0].data, replacement.toString('base64'));
  const folder = await mkdtemp(path.join(os.tmpdir(), 'hexigrid-media-sync-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const store = createWorkspaceMediaStore(folder);
  const record = projectWorkspaceMedia(pc)['image:media-example'];
  const changes = [{ key: 'image:media-example', before: null, after: record }];
  const prepared = await prepareWorkspaceMedia(changes, { [record.sha256]: replacement.toString('base64') });
  const decoded = prepared.get(changes[0].key);
  await store.stage(decoded); await store.stage(decoded);
  assert.deepEqual(await readFile(path.join(folder, decoded.item.filename)), replacement);
  assert.equal(await store.read(pc, changes[0].key, record), replacement.toString('base64'));
  await writeFile(path.join(folder, decoded.item.filename), png);
  await assert.rejects(store.read(pc, changes[0].key, record), { status: 409 });
  await assert.rejects(prepareWorkspaceMedia(changes, { [record.sha256]: png.toString('base64') }));
  asset(pc, Buffer.concat([png, Buffer.from([2])]));
  asset(phone, Buffer.concat([png, Buffer.from([3])]));
  await android();
  assert.equal((await windows()).status, 'conflict');
  assert.equal(pc.privateFiles.files[0].data, Buffer.concat([png, Buffer.from([2])]).toString('base64'));
  phone.media = [];
  await android(); await syncFresh();
  assert.equal(fresh.media.length, 0);
});
