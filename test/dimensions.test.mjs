import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { createDimensions } from '../lib/dimensions.mjs';

test('one local Dimension supports source, revisions, and a revocable sandboxed preview', async t => {
  const tempRoot = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(tempRoot, 'hexigrid-dimensions-'));
  t.after(async () => {
    const resolved = await fs.realpath(root);
    assert.equal(path.dirname(resolved), tempRoot);
    assert.ok(path.basename(resolved).startsWith('hexigrid-dimensions-'));
    await fs.rm(resolved, { recursive: true, force: true });
  });
  const dimensions = createDimensions(root);
  const project = 'qa-dimensions-by-codex/counter';
  const origin = 'https://fixture.example.ts.net';
  const first = '<!doctype html><script type="module" src="./counter.js"></script><button>Count</button>';
  const revised = first.replace('Count', 'Count again');
  assert.deepEqual(await dimensions.list(), []);
  const { sha256 } = await dimensions.write(project, 'index.html', { text: first, createOnly: true });
  await dimensions.write(project, 'counter.js', { text: 'export const count = 1;', createOnly: true });
  assert.equal((await dimensions.list())[0].name, 'qa-dimensions-by-codex');
  assert.equal((await dimensions.read(project, 'index.html')).text, first);
  await assert.rejects(dimensions.write(project, 'index.html', { text: revised, createOnly: true }), { status: 409 });

  let active = true;
  const preview = await dimensions.preview(project, origin, () => active);
  async function request(pathname, requestOrigin = origin) {
    const res = new PassThrough();
    const buffers = [];
    let status, headers;
    res.on('data', buffer => buffers.push(buffer));
    res.writeHead = (code, fields) => { status = code; headers = fields; res.headersSent = true; return res; };
    await dimensions.serve({ method: 'GET' }, res, new URL(pathname, requestOrigin));
    return { status, headers, body: Buffer.concat(buffers).toString() };
  }

  const document = await request(preview);
  assert.equal(document.status, 200);
  assert.match(document.body, /dimensionStorage/);
  assert.match(document.body, /<button>Count<\/button>/);
  assert.match(document.headers['content-security-policy'], /sandbox allow-scripts; default-src 'none'/);
  assert.doesNotMatch(document.headers['content-security-policy'], /allow-same-origin/);
  assert.equal((await request(preview.replace('index.html', 'counter.js'))).body, 'export const count = 1;');
  assert.equal((await request(preview.replace('index.html', '..%2f..%2fsecret.json'))).status, 400);
  assert.equal((await request(preview, 'http://localhost:4318')).status, 404);
  assert.equal((await request(preview, 'http://fixture.example.ts.net')).status, 404);
  assert.throws(() => dimensions.read('../owner', 'private.json'), { status: 400 });
  await dimensions.write(project, 'index.html', { text: revised, expectedSha256: sha256 });
  await assert.rejects(dimensions.write(project, 'index.html', { text: first, expectedSha256: sha256 }),
    { status: 409, code: 'workspace_file_changed' });
  assert.equal((await dimensions.read(project, 'index.html')).text, revised);
  assert.match((await request(preview)).body, /Count again/);
  active = false;
  assert.equal((await request(preview)).status, 404);
});
