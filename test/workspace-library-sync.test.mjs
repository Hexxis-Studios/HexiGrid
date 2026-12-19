import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import '../public/browser-crypto.js';
import { applyGoogleWorkspaceRecordChanges, googleWorkspaceFingerprint, googleWorkspaceRecordChanges,
  mergeGoogleWorkspaceRecords, openGoogleWorkspaceRecords, projectGoogleWorkspaceBackupRecords,
  projectGoogleWorkspaceRecords, sealGoogleWorkspaceRecords } from '../public/google-workspace-backup.mjs';
import { decodeWorkspaceAgentFile, portableLinkedAgentMedia, restoredLinkedAgentMedia } from '../public/workspace-agent-files.mjs';

const subject = 'library-qa';
const baseFileId = 'library-backup-id';
const passcode = 'public-disposable-QA-fixture-only';
const lineageId = 'lineage-' + randomUUID();
const agent = { id: 'library-agent', continuityLineage: { id: lineageId } };
const workspace = () => ({ rooms: [], memories: [], agents: [agent], settings: {} });
const item = {
  kind: 'media', id: 'memory-' + randomUUID(), agentId: agent.id, lineageId, sourceId: 'source-01',
  title: 'Spring photo', text: 'Snow under the apple tree', createdAt: '2026-02-24T12:30:00.000Z',
  revision: 0, related: [{ kind: 'project', id: 'memory-' + randomUUID() }],
  contextScope: { projectId: 'garden', topicId: 'seasons' }, url: 'https://example.org/snow.png'
};
const key = 'linked-media:' + item.id;

test('agent media titles, project references and attachment identity travel with the encrypted catalog', async () => {
  const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/5V0AAAAASUVORK5CYII=';
  const bytes = Buffer.from(data, 'base64');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const file = `agent-files/${lineageId}/${'a'.repeat(20)}/${sha256}/snow.png`;
  const record = { ...item, file };
  const source = { ...workspace(), linkedAgentMedia: [{ ...record, localPath: 'ignored' }],
    privateFiles: { files: [{ area: 'workspace', path: file, size: bytes.length, sha256, data }] } };
  const records = await projectGoogleWorkspaceBackupRecords(source);
  assert.deepEqual(records[key], record);
  assert.deepEqual(restoredLinkedAgentMedia(source), [record]);
  assert.deepEqual(records['agent-file:' + file], { path: file, size: bytes.length, sha256 });
  const envelope = await sealGoogleWorkspaceRecords({ subject, baseFileId, records }, passcode);
  assert.equal(envelope.purpose, 'google-workspace-records-v28');
  assert.ok(!JSON.stringify(envelope).includes(record.title));
  const opened = await openGoogleWorkspaceRecords({ subject, envelope }, passcode);
  const target = workspace();
  const before = await googleWorkspaceFingerprint(target);
  const changes = googleWorkspaceRecordChanges(projectGoogleWorkspaceRecords(target), opened.records);
  applyGoogleWorkspaceRecordChanges(target, changes.filter(change => change.key === key));
  const { bytes: downloaded, ...saved } = await decodeWorkspaceAgentFile('agent-file:' + file, opened.records['agent-file:' + file], data);
  assert.deepEqual(Buffer.from(downloaded), bytes);
  target.privateFiles = { files: [saved] };
  assert.deepEqual(target.linkedAgentMedia, [record]);
  assert.deepEqual(projectGoogleWorkspaceRecords(target), records);
  assert.notEqual(await googleWorkspaceFingerprint(target), before);
  assert.throws(() => applyGoogleWorkspaceRecordChanges(target, changes.filter(change => change.key === key)), { status: 409 });
  target.linkedAgentMedia[0] = { ...record, revision: 1, text: 'The apple tree after a late frost' };
  const revised = projectGoogleWorkspaceRecords(target);
  const second = await sealGoogleWorkspaceRecords({ subject, baseFileId, records: revised }, passcode);
  const returned = await openGoogleWorkspaceRecords({ subject, envelope: second }, passcode);
  applyGoogleWorkspaceRecordChanges(source, googleWorkspaceRecordChanges(records, returned.records));
  assert.deepEqual(projectGoogleWorkspaceRecords(source), revised);
});

test('linked project HTML syncs once as the original attachment and legacy documents remain recoverable', () => {
  const content = '<p>The first blossom</p>';
  const sha256 = createHash('sha256').update(content).digest('hex');
  const path = `agent-files/${lineageId}/${'a'.repeat(20)}/${sha256}/index.html`;
  const state = { ...workspace(), workspaceDocuments: [{ path, content }] };
  const documentKey = 'document:' + path;
  assert.equal(projectGoogleWorkspaceRecords(state)[documentKey].content, content);
  const records = projectGoogleWorkspaceRecords({ ...state,
    agentFiles: [{ area: 'workspace', path, size: Buffer.byteLength(content), sha256 }] });
  assert.equal(records[documentKey], undefined);
  assert.equal(records['agent-file:' + path].sha256, sha256);
});

test('catalog edits preserve lineage, reject private fields, and keep concurrent revisions for review', () => {
  const target = { ...workspace(), linkedAgentMedia: [item] };
  const base = projectGoogleWorkspaceRecords(target);
  const edit = { ...item, revision: 1, title: 'Late snowfall' };
  const remote = { ...base, [key]: edit };
  assert.deepEqual(mergeGoogleWorkspaceRecords({ base, local: {}, remote }).records[key], edit);
  assert.equal(mergeGoogleWorkspaceRecords({ base, local: { [key]: { ...edit, title: 'First blossom' } }, remote })
    .conflicts[0].key, key);
  for (const after of [
    { ...edit, localPath: 'do not import' }, { ...edit, contextScope: { projectId: 'owner-notes' } },
    { ...edit, file: '../outside.png' }, { ...edit, url: 'http://example.org/photo' },
    { ...edit, file: `agent-files/lineage-${randomUUID()}/${'a'.repeat(20)}/${'b'.repeat(64)}/snow.png` }
  ]) assert.throws(() => applyGoogleWorkspaceRecordChanges(target, [{ key, before: item, after }]), { status: 400 });
  assert.equal(portableLinkedAgentMedia({ ...edit, url: 'https://user:pass@example.org/' }), null);
  assert.throws(() => applyGoogleWorkspaceRecordChanges(target, [{ key, before: item,
    after: { ...edit, lineageId: 'lineage-' + randomUUID() } }]), { status: 409 });
  applyGoogleWorkspaceRecordChanges(target, [{ key, before: item, after: edit }]);
  assert.deepEqual(target.linkedAgentMedia, [edit]);
  assert.throws(() => applyGoogleWorkspaceRecordChanges(target, [{ key, before: edit, after: item }]), { status: 409 });
});

test('only new library records require an update and unsupported revisions stop before merge', async () => {
  const records = projectGoogleWorkspaceRecords(workspace());
  const legacy = await sealGoogleWorkspaceRecords({ subject, baseFileId, records }, passcode);
  assert.equal(legacy.purpose, 'google-workspace-records-v4');
  const asset = { path: 'dimensions/garden/cover.png', size: 15, sha256: 'a'.repeat(64) };
  const withAssets = projectGoogleWorkspaceRecords({ ...workspace(), privateFiles: {
    files: [{ ...asset, area: 'workspace' }]
  }, workspaceDocuments: [{ path: 'dimensions/garden/tree.gltf', content: '{}' }] });
  assert.deepEqual(withAssets['dimension-file:' + asset.path], asset);
  assert.equal(withAssets['document:dimensions/garden/tree.gltf'].content, '{}');
  const current = await sealGoogleWorkspaceRecords({ subject, baseFileId, records: withAssets }, passcode);
  assert.equal(current.purpose, 'google-workspace-records-v28');
  await assert.rejects(openGoogleWorkspaceRecords({ subject,
    envelope: { ...current, purpose: 'google-workspace-records-v999' } }, passcode), /Update HexiGrid/);
});
