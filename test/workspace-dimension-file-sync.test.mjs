import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDimensions } from '../lib/dimensions.mjs';
import { collectPortableFiles, portableFileLimits, restorePortableFiles } from '../lib/portable-files.mjs';
import { createWorkspaceDimensionFileSync } from '../lib/workspace-dimension-file-sync.mjs';
import { decodeWorkspaceDimensionFile, dimensionFileLimit, dimensionFilePath, projectDimensionFiles } from '../public/workspace-dimension-files.mjs';
import { googleWorkspaceRecordChanges, openGoogleWorkspaceRecords, projectGoogleWorkspaceRecords,
  sealGoogleWorkspaceRecords, workspaceMediaPurpose } from '../public/google-workspace-backup.mjs';
import '../public/browser-crypto.js';

const project = 'qa-demo';
const file = 'assets/Demo.wasm';
const target = 'dimensions/' + project + '/' + file;
const key = 'dimension-file:' + target.toLowerCase();
const moduleBytes = Buffer.from('0061736d010000000105016000017f03020100070a0106616e7377657200000a06010400412a0b', 'hex');
const metadata = bytes => ({ path: target, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });

async function fixture(t) {
  const temp = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temp, 'hexigrid-dimension-sync-'));
  t.after(async () => {
    assert.equal(await fs.realpath(root), root);
    assert.equal(path.dirname(root), temp);
    assert.match(path.basename(root), /^hexigrid-dimension-sync-/);
    await fs.rm(root, { recursive: true, force: true });
  });
  return root;
}

test('Dimension files transfer between workspaces with encrypted metadata and bytes, and reject stale revisions', async t => {
  const source = await fixture(t);
  const destination = await fixture(t);
  const writer = createDimensions(source);
  const sender = createWorkspaceDimensionFileSync(source);
  const receiver = createWorkspaceDimensionFileSync(destination);
  const reader = createDimensions(destination);
  const receive = (before, after, data, authorize = () => {}) =>
    receiver.apply({}, [{ key, before, after }], { [after.sha256]: data }, authorize);
  assert.deepEqual(await sender.collect(), []);
  await writer.write(project, file, { createOnly: true, base64: moduleBytes.toString('base64') });
  const subject = 'dimension-qa';
  const passcode = 'public-disposable-QA-fixture-only';
  const records = projectGoogleWorkspaceRecords({ dimensionFiles: await sender.collect() });
  const envelope = await sealGoogleWorkspaceRecords({ subject, baseFileId: 'dimension-qa-backup', records }, passcode);
  assert.equal(JSON.stringify(envelope).includes(target), false);
  const saved = await openGoogleWorkspaceRecords({ subject, envelope }, passcode);
  const first = saved.records[key];
  assert.deepEqual(first, metadata(moduleBytes));
  const original = await sender.read({}, key, first);
  const crypto = globalThis.HexiGridBrowserCrypto;
  const blob = await crypto.encryptWithPassphrase({ subject, sha256: first.sha256, index: 0, data: original }, passcode, workspaceMediaPurpose);
  assert.equal(JSON.stringify(blob).includes(original), false);
  const chunk = await crypto.decryptWithPassphrase(blob, passcode, workspaceMediaPurpose);
  const changes = googleWorkspaceRecordChanges(projectGoogleWorkspaceRecords({}), saved.records);
  await receiver.apply({}, changes, { [chunk.sha256]: chunk.data }, () => {});
  await receive(null, first, original);
  const loaded = await reader.read(project, file);
  assert.equal(loaded.mimeType, 'application/wasm');
  assert.equal((await WebAssembly.instantiate(Buffer.from(loaded.base64, 'base64'))).instance.exports.answer(), 42);
  const edited = Buffer.from(moduleBytes);
  edited[edited.length - 2]++;
  await writer.write(project, file, { expectedSha256: first.sha256, base64: edited.toString('base64') });
  await assert.rejects(sender.read({}, key, first), { status: 409 });
  const second = projectDimensionFiles({}, await sender.collect())[key];
  const update = await sender.read({}, key, second);
  await assert.rejects(receive(null, second, update), { status: 409 });
  await assert.rejects(receive(first, second, original), /integrity/);
  await assert.rejects(receive(first, second, update, () => { throw new Error('account changed'); }), /account changed/);
  assert.equal((await reader.read(project, file)).sha256, first.sha256);
  await receive(first, second, update);
  assert.equal((await reader.read(project, file)).sha256, second.sha256);
  await assert.rejects(receiver.apply({}, [{ key, before: second, after: null }], {}, () => {}), { status: 400 });
  assert.equal((await reader.read(project, file)).sha256, second.sha256);
});

test('Dimension projection rejects traversal, private paths, collisions and credential-like content', async t => {
  for (const path of ['outside/qa/file.png', 'dimensions/demo/index.html', 'dimensions/demo/tmp/secret.bin',
    'dimensions/demo/../file.png', 'dimensions/demo/con.webp', 'dimensions/demo/private-key.bin',
    'dimensions/linked-agent-projects/agent-1/file.png', 'dimensions/test/a.png:stream.jpg']) {
    assert.equal(dimensionFilePath(path), false, path);
  }
  const item = { area: 'workspace', ...metadata(moduleBytes) };
  assert.throws(() => projectDimensionFiles({}, [item, { ...item, path: item.path.toLowerCase() }]), { status: 409 });
  assert.deepEqual(projectDimensionFiles({}, [{ ...item, area: 'media' }]), {});
  const workspace = await fixture(t);
  const sender = createWorkspaceDimensionFileSync(workspace);
  await fs.mkdir(path.dirname(path.join(workspace, target)), { recursive: true });
  const text = Buffer.from('password=' + 'x'.repeat(16));
  await fs.writeFile(path.join(workspace, target), text);
  await assert.rejects(sender.read({}, key, metadata(text)), { code: 'CONTINUITY_SECRET' });
  await assert.rejects(decodeWorkspaceDimensionFile(key, metadata(text), text.toString('base64')), { code: 'CONTINUITY_SECRET' });
  await assert.rejects(sender.read({}, 'dimension-file:other', item), { status: 400 });
});

test('portable backups accept larger Dimension files only within the supported project and sync size bounds', async t => {
  const root = await fixture(t);
  const workspace = path.join(root, 'source');
  const restored = path.join(root, 'destination');
  const asset = path.join(workspace, target);
  await fs.mkdir(path.dirname(asset), { recursive: true });
  await fs.writeFile(asset, moduleBytes);
  await fs.truncate(asset, portableFileLimits.maxFileBytes + 1);
  const bundle = await collectPortableFiles({ workspace });
  assert.equal(projectDimensionFiles({ privateFiles: bundle })[key].size, portableFileLimits.maxFileBytes + 1);
  await restorePortableFiles(bundle, { workspace: restored });
  assert.equal((await fs.stat(path.join(restored, target))).size, portableFileLimits.maxFileBytes + 1);
  bundle.files[0].path = 'outside/module.wasm';
  await assert.rejects(restorePortableFiles(bundle, { workspace: restored }), /too large|invalid size/);
  await fs.truncate(asset, dimensionFileLimit + 1);
  await assert.rejects(createWorkspaceDimensionFileSync(workspace).collect(), { status: 413 });
  await assert.rejects(collectPortableFiles({ workspace }), /64 MB/);
});
