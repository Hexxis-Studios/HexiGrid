import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import '../public/browser-crypto.js';
import { applyGoogleWorkspaceRecordChanges, cacheImportedGoogleWorkspaceRoot, googleWorkspaceRecordChanges, googleWorkspaceRecordCloud, openGoogleWorkspaceRecords, projectGoogleWorkspaceRecords, sealGoogleWorkspaceRecords, synchronizeGoogleWorkspaceRecords, workspaceMediaPurpose } from '../public/google-workspace-backup.mjs';
import { applyWorkspaceMedia, mediaRecordKey, prepareWorkspaceMedia, updateVaultMedia, projectWorkspaceMedia } from '../public/workspace-media.mjs';
import { prepareChatAttachments } from '../public/chat-attachments.mjs';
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

test('forked chat messages share one bound original across sync without copying grants', async () => {
  const [{ data, ...file }] = await prepareChatAttachments([{ name: 'image.png', mimeType: 'image/png', data: png.toString('base64') }]);
  const createdAt = '2026-12-17T01:00:00.000Z';
  const room = index => ({ id: 'room-' + index, name: 'Chat ' + index, createdAt,
    messages: [{ id: 'msg-' + index, role: 'user', content: 'Look', attachments: [file], createdAt }] });
  const source = { ...structuredClone(original), rooms: [room(1)], privateFiles: { files: [
    { area: 'media', path: file.id + '.bin', data, size: file.bytes, sha256: file.sha256 }
  ] } };
  const previous = structuredClone(source);
  source.rooms.push(room(2));
  const key = 'attachment:' + file.id;
  const next = projectGoogleWorkspaceRecords(source);
  assert.deepEqual(next[key].copies, ['message:room-2:msg-2']);
  assert.deepEqual(projectGoogleWorkspaceRecords({ ...source, rooms: [...source.rooms].reverse() })[key], next[key]);
  for (const state of [structuredClone(original), previous]) {
    const changes = googleWorkspaceRecordChanges(projectGoogleWorkspaceRecords(state), next);
    const prepared = await prepareWorkspaceMedia(changes, { [file.sha256]: data });
    const received = applyGoogleWorkspaceRecordChanges(structuredClone(state), changes.filter(change => !mediaRecordKey(change.key)));
    updateVaultMedia(received, changes, prepared, state);
    assert.deepEqual(received.privateFiles.files, source.privateFiles.files);
    assert.deepEqual(projectGoogleWorkspaceRecords(received)[key], next[key]);
    assert.equal(received.rooms[1].messages[0].attachmentRecipients, undefined);
    const invalid = structuredClone(received);
    invalid.rooms[1].messages[0].id = 'wrong-message';
    assert.throws(() => applyWorkspaceMedia(invalid, key, prepared.get(key)), { status: 409 });
  }
});

test('chat originals follow encrypted message sync without gallery entries or portable grants', async t => {
  const createdAt = '2026-12-12T00:00:00Z';
  const [{ data, ...file }] = await prepareChatAttachments([{ name: 'sample.png', mimeType: 'image/png', data: png.toString('base64') }]);
  const pathName = file.id + '.bin', mediaKey = 'attachment:' + file.id, messageKey = 'message:room-1:msg-1';
  const message = { id: 'msg-1', role: 'user', content: '', createdAt, attachments: [file], attachmentRecipients: ['agent-media'] };
  const phone = { ...structuredClone(original), rooms: [{ id: 'room-1', name: 'Sample', createdAt, messages: [message] }],
    privateFiles: { files: [{ area: 'media', path: pathName, data, size: file.bytes, sha256: file.sha256 }] } };
  const records = projectGoogleWorkspaceRecords(phone);
  assert.deepEqual(records[messageKey].attachments, [file]);
  assert.equal(records[mediaKey].messageId, message.id);
  assert.equal(JSON.stringify(records).includes(data), false);
  assert.equal(JSON.stringify(records).includes('attachmentRecipients'), false);
  const envelope = await sealGoogleWorkspaceRecords({ subject, baseFileId: 'fixture-original', records }, key);
  const opened = await openGoogleWorkspaceRecords({ subject, envelope }, key);
  const pc = structuredClone(original);
  const changes = googleWorkspaceRecordChanges(projectGoogleWorkspaceRecords(pc), opened.records);
  const edits = changes.filter(change => !mediaRecordKey(change.key));
  const prepared = await prepareWorkspaceMedia(changes, { [file.sha256]: data });
  await assert.rejects(prepareWorkspaceMedia(edits, {}), /missing its original/);
  const wrongScope = changes.map(change => change.key === mediaKey
    ? { ...change, after: { ...change.after, messageId: 'msg-2' } } : change);
  await assert.rejects(prepareWorkspaceMedia(wrongScope, { [file.sha256]: data }), /missing its original/);
  const decoded = prepared.get(mediaKey);
  assert.throws(() => applyWorkspaceMedia(pc, mediaKey, decoded), { status: 409 });
  await assert.rejects(prepareWorkspaceMedia(changes, { [file.sha256]: Buffer.alloc(png.length).toString('base64') }), /integrity/);
  const folder = await mkdtemp(path.join(os.tmpdir(), 'hexigrid-chat-sync-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const store = createWorkspaceMediaStore(folder);
  await store.commit(pc, prepared, [], () => {}, async () => {
    applyGoogleWorkspaceRecordChanges(pc, edits);
    applyWorkspaceMedia(pc, mediaKey, decoded);
  });
  assert.deepEqual(pc.media, []);
  assert.equal(pc.rooms[0].messages[0].attachmentRecipients, undefined);
  assert.deepEqual(await readFile(path.join(folder, pathName)), png);
  const uploaded = await store.read(pc, mediaKey, records[mediaKey]);
  assert.equal(uploaded, data);
  assert.deepEqual(projectGoogleWorkspaceRecords({ ...pc, mediaFiles: await store.collect(pc) }), records);
  const next = applyGoogleWorkspaceRecordChanges(structuredClone(original), edits);
  updateVaultMedia(next, changes, await prepareWorkspaceMedia(changes, { [file.sha256]: uploaded }));
  assert.deepEqual(next.privateFiles.files, phone.privateFiles.files);
  assert.deepEqual(next.media, []);
  const before = records[messageKey];
  applyGoogleWorkspaceRecordChanges(phone, [{ key: messageKey, before, after: { ...before, content: 'Please check' } }]);
  assert.deepEqual(phone.rooms[0].messages[0].attachmentRecipients, ['agent-media']);
});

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
  assert.deepEqual(await Promise.all([laterSync.media(fileId, mediaKey, item), laterSync.media(fileId, mediaKey, item)]), [data, data]);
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

test('a new encrypted revision inherits attachments and active routes without rereading the original message bodies', async () => {
  const baseFileId = 'fixture-original', recordsFileId = 'fixture-revision';
  const room = { id: 'history', name: 'History', workMode: 'converse', messages: Array.from({ length: 2000 },
    (_, i) => ({ id: 'entry-' + i, role: 'user', content: 'Original text ' + i })) };
  const sha256 = createHash('sha256').update(png).digest('hex');
  const attachment = { path: 'dimensions/garden/cover.png', size: png.length, sha256 };
  const snapshot = { ...original, rooms: [room], privateFiles: { files: [{ ...attachment, area: 'workspace' }] },
    providers: [{ id: 'removed', name: 'Removed plan', apiStyle: 'chatgpt-plan',
      baseUrl: 'https://api.openai.com/v1', modelIds: ['default'] }],
    agents: [{ id: 'local', transport: 'local-opencode', model: 'harness:codex:default' },
      { id: 'previous', transport: 'browser', model: 'provider:removed:default' }] };
  const root = projectGoogleWorkspaceRecords(snapshot);
  assert.ok(root['provider-route:previous']);
  const cache = new Map();
  const messageKey = 'message:history:entry-1999';
  const originalMessage = root[messageKey];
  let reads = 0;
  Object.defineProperty(root, messageKey, { enumerable: true, get() { reads++; return originalMessage; } });
  Object.freeze(root);
  cacheImportedGoogleWorkspaceRoot(cache, baseFileId, root);
  const updated = projectGoogleWorkspaceRecords({ ...original, rooms: [{ ...room, workMode: undefined }] });
  updated[messageKey].content = 'New text';
  const latest = await sealGoogleWorkspaceRecords({ subject, baseFileId, records: updated }, key);
  assert.equal(latest.purpose, 'google-workspace-records-v4');
  const cloud = googleWorkspaceRecordCloud({ subject, cache, checkAccount() {}, record: { key, fileId: baseFileId, recordsFileId },
    drive: { downloadWorkspaceBackup: async id => { assert.equal(id, recordsFileId); return latest; } } });
  const { records, blobs } = await cloud.head();
  assert.equal(reads, 0);
  assert.equal(records[messageKey].content, 'New text');
  assert.equal(records['codex-route:local'].model, 'harness:codex:default');
  assert.equal(records['provider-route:previous'], undefined);
  assert.equal(records['work-mode:history'].mode, 'converse');
  assert.deepEqual(records['dimension-file:' + attachment.path], attachment);
  assert.deepEqual(blobs[sha256], []);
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
