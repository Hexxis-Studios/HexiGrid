import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { createDimensions } from '../lib/dimensions.mjs';
import { runWorkbench, workbenchTarget } from '../lib/agent-workbench.mjs';
import { listAgentLinkWorkspace, stageAgentAttachment } from '../lib/agent-link-workspace.mjs';

const project = 'qa-game';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const mib = 1024 * 1024;
const actor = { id: 'qa-author' };
const second = { id: 'qa-second' };
async function fixture(t) {
  const temp = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temp, 'hexigrid-dimension-assets-'));
  t.after(async () => {
    assert.equal(await fs.realpath(root), root);
    assert.equal(path.dirname(root), temp);
    assert.match(path.basename(root), /^hexigrid-dimension-assets-/);
    await fs.rm(root, { recursive: true, force: true });
  });
  const dimensions = createDimensions(root);
  const invoke = async (operation, input, agent = actor, authorize) => runWorkbench({ agents: [actor, second] }, agent,
    { tool: 'dimensions.' + operation, input: { project, ...input } }, 'agent-link:' + agent.id,
    undefined, undefined, dimensions, authorize);
  return { invoke, root, dimensions };
}

test('workbench serves a working WebAssembly module, owner preview revision follows replacement', async t => {
  const { dimensions, invoke } = await fixture(t);
  const file = 'assets/module.wasm';
  const wasm = Buffer.from('0061736d010000000105016000017f03020100070a0106616e7377657200000a06010400412a0b', 'hex');
  const base64 = wasm.toString('base64');
  const target = workbenchTarget({ tool: 'dimensions.create', input: { project, file, base64 } });
  assert.equal(target.grant, 'dimensions-manage');
  assert.equal(target.capability, 'write_workspace');
  assert.equal(target.risk, 'high');
  await invoke('create', { file: 'index.html', text: '<canvas></canvas>' });
  const result = await invoke('create', { file, base64 });
  assert.equal(result.sha256, sha(wasm));
  assert.equal(result.created, true);
  assert.equal((await invoke('read', { file })).base64, base64);
  await assert.rejects(invoke('create', { file, base64 }), { status: 409 });
  const revision = async () => (await dimensions.shelf()).find(item => item.project === project).previewRevision;
  const before = await revision();
  const origin = 'https://qa.invalid';
  const preview = await dimensions.preview(project, origin, () => true);
  const response = new PassThrough();
  const chunks = [];
  response.on('data', chunk => chunks.push(chunk));
  response.writeHead = (status, headers) => {
    response.status = status;
    response.headers = headers;
    return response;
  };
  await dimensions.serve({ method: 'GET' }, response, new URL(preview.url.replace('index.html', file), origin));
  assert.equal(response.status, 200);
  assert.equal(response.headers['content-type'], 'application/wasm');
  const { instance } = await WebAssembly.instantiate(Buffer.concat(chunks));
  assert.equal(instance.exports.answer(), 42);
  const revised = Buffer.from(wasm);
  revised[revised.length - 2] = 43;
  const update = { file, base64: revised.toString('base64'), expectedSha256: result.sha256 };
  const attempts = await Promise.allSettled([invoke('update', update), invoke('update', update)]);
  assert.equal(attempts.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(attempts.find(item => item.status === 'rejected').reason.status, 409);
  assert.notEqual(await revision(), before);
  await assert.rejects(invoke('read', { file, expectedSha256: result.sha256 }), { status: 409 });
  assert.equal((await invoke('read', { file })).base64, update.base64);
});

test('large game assets publish only on a complete, scoped, digest-verified upload and read back by offset', async t => {
  const { invoke, root } = await fixture(t);
  const bytes = Buffer.alloc(7 * mib + 333, 0xa5);
  bytes.writeUInt32LE(0x000000ff, mib - 2);
  const file = 'game.pck';
  const meta = { file, size: bytes.length, sha256: sha(bytes) };
  const chunk = offset => ({ ...meta, offset, base64: bytes.subarray(offset, offset + mib).toString('base64') });
  const first = await invoke('create', chunk(0));
  assert.equal(first.offset, mib);
  assert.equal(first.complete, false);
  assert.deepEqual(await invoke('list', {}), []);
  await assert.rejects(invoke('read', { file }), { status: 404 });
  await assert.rejects(invoke('create', chunk(mib), second), { status: 409 });
  await assert.rejects(invoke('create', chunk(2 * mib)), { status: 409 });
  let response = first;
  while (!response.complete) response = await invoke('create', chunk(response.offset));
  assert.equal(response.sha256, meta.sha256);
  assert.deepEqual(await invoke('list', {}), [{ name: file, size: bytes.length, type: 'binary-file', mimeType: 'application/octet-stream' }]);
  assert.deepEqual((await listAgentLinkWorkspace(root, 'dimensions/' + project)).entries, []);
  const received = [];
  let offset = 0;
  do {
    const part = await invoke('read', { file, offset, expectedSha256: meta.sha256 });
    assert.ok(part.offset > offset && part.offset - offset <= mib);
    received.push(Buffer.from(part.base64, 'base64'));
    offset = part.offset;
    assert.equal(part.complete, offset === bytes.length);
  } while (offset < bytes.length);
  assert.deepEqual(Buffer.concat(received), bytes);
  const replace = { file, expectedSha256: meta.sha256, size: 2, sha256: sha(Buffer.from([0, 1])) };
  await invoke('update', { ...replace, offset: 0, base64: 'AA==' });
  const winner = await invoke('update', { file, expectedSha256: meta.sha256, base64: 'Aw==' }, second);
  await assert.rejects(invoke('update', { ...replace, offset: 1, base64: 'AQ==' }), { status: 409 });
  assert.equal((await invoke('read', { file })).sha256, winner.sha256);
  assert.deepEqual(await fs.readdir(path.join(root, 'dimensions', project)), [file]);
});

test('invalid bytes, authorization loss, reserved paths and symbolic links cannot commit assets', async t => {
  const { invoke, root } = await fixture(t);
  const file = 'sprite.png';
  const valid = { file, base64: 'AA==' };
  for (const input of [{ ...valid, text: 'text' }, { file }, { file, base64: 'A!A==' }, { ...valid, offset: 0 },
    { ...valid, file: '../sprite.png' }, { ...valid, file: 'secrets/item.bin' }, { ...valid, file: 'script.js' },
    { ...valid, file: 'script.exe' }, { ...valid, size: 257 * mib, offset: 0, sha256: '0'.repeat(64) }]) {
    await assert.rejects(invoke('create', input));
  }
  await assert.rejects(invoke('create', { ...valid, size: 1, offset: 0, sha256: '0'.repeat(64) }), { status: 409 });
  let checks = 0;
  await assert.rejects(invoke('create', valid, actor, () => {
    if (++checks >= 4) throw Object.assign(new Error('Revoked'), { status: 403 });
  }), { status: 403 });
  const dir = path.join(root, 'dimensions', project);
  assert.deepEqual(await fs.readdir(dir), []);
  await fs.mkdir(path.join(root, 'outside'));
  await fs.symlink(path.join(root, 'outside'), path.join(dir, 'redirect'), 'junction');
  await assert.rejects(invoke('create', { ...valid, file: 'redirect/escape.png' }), { status: 403 });
  assert.deepEqual(await fs.readdir(path.join(root, 'outside')), []);
});

test('profile staging retains validation, explicit finalization and immutable content', async t => {
  const { root } = await fixture(t);
  const file = 'agent-files/qa/content.bin';
  const bytes = Buffer.from([0, 255, 1]);
  const options = { uploadKey: 'qa-link', size: bytes.length, digest: sha(bytes), assertCurrent() {},
    validateChunk: () => { throw new Error('Rejected profile attachment'); } };
  const stage = fields => stageAgentAttachment(root, file, { ...options, ...fields });
  await stage({ offset: 0, bytes });
  await assert.rejects(fs.stat(path.join(root, file)), { code: 'ENOENT' });
  await assert.rejects(stage(), /Rejected profile attachment/);
  await stage({ offset: 0, bytes });
  await stage({ validateChunk: () => '' });
  await assert.rejects(stage({ digest: sha(Buffer.from([1, 2, 3])) }), { status: 409 });
  assert.deepEqual(await fs.readFile(path.join(root, file)), bytes);
});
