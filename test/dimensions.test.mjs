import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import vm from 'node:vm';
import { createDimensions } from '../lib/dimensions.mjs';
import { attachedDimensionContext } from '../lib/dimension-chat-context.mjs';

test('an owner-attached synced Dimension supplies its actual page text only within the agent and chat scope', async () => {
  const project = 'linked-agent-projects/agent-000000000000000000000000/memory-00000000-0000-4000-8000-000000000000';
  const dimensions = {
    async catalog(_project, { agentId }) {
      if (agentId !== 'owner-agent') throw new Error('This synced Dimension is unavailable.');
      return { project: { title: 'Paper project', contextScope: { projectId: 'paper' } } };
    },
    async read(actual, file) {
      assert.equal(actual, project);
      assert.equal(file, 'index.html');
      return { text: '<head><title>Hidden</title></head><ol><li>Action</li><li>File</li><li>Recycle</li></ol><script>hidden script</script>' };
    },
  };
  const input = { ownerMessage: `What are the stacks?\n[[dimension:${project}]]`, dimensions, agentId: 'owner-agent', scope: { projectId: 'paper' } };
  assert.deepEqual(JSON.parse(await attachedDimensionContext(input)), { title: 'Paper project', excerpt: 'Action\nFile\nRecycle' });
  assert.equal(await attachedDimensionContext({ ...input, agentId: 'another-agent' }), '');
  assert.equal(await attachedDimensionContext({ ...input, scope: { projectId: 'another-project' } }), '');
  assert.equal(await attachedDimensionContext({ ...input, ownerMessage: 'What are the stacks?' }), '');
});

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
  const { url: preview, storageKey } = await dimensions.preview(project, origin, () => active, { storage: true });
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
  assert.match(storageKey, /^[\w-]{43}$/);
  assert.ok(document.body.includes(`const key = ${JSON.stringify(storageKey)};`));
  assert.ok(!preview.includes(storageKey));
  const signedPreview = await dimensions.preview(project, origin, () => active);
  assert.equal(signedPreview.storageKey, undefined);
  assert.doesNotMatch((await request(signedPreview.url)).body, new RegExp(storageKey));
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

test('Dimension storage requires the current owner preview channel and closes it when the preview changes', async () => {
  const source = await fs.readFile(new URL('../public/dimensions-ui.js', import.meta.url), 'utf8');
  const begin = source.indexOf('  const workspaceLocked =');
  const end = source.indexOf("  window.addEventListener('hexigrid:temporary-workspace-closed'", begin);
  const resetBegin = source.indexOf('  function resetPreview()');
  const resetEnd = source.indexOf('  function close(', resetBegin);
  assert.ok(begin > 0 && end > begin && resetBegin > 0 && resetEnd > resetBegin);
  const stored = new Map();
  const frame = { contentWindow: {}, isConnected: true, remove() { this.isConnected = false; } };
  let listener;
  let locked = false;
  const context = vm.createContext({ frame, frameStorageKey: 'current-fixture-binding', selected: 'fixture-project', storagePort: null,
    window: { addEventListener(name, handler) { assert.equal(name, 'message'); listener = handler; } },
    document: { querySelector: () => ({ classList: { contains: () => !locked } }) },
    localStorage: { getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, value) } });
  vm.runInContext(source.slice(resetBegin, resetEnd) + source.slice(begin, end), context);
  const makePort = () => ({ closed: false, messages: [], close() { this.closed = true; }, postMessage(message) { this.messages.push(message); } });
  const openChannel = (key, port) => listener({ source: frame.contentWindow, origin: 'null', data: { type: 'hexigrid:dimension-storage-connect', key }, ports: [port] });
  const rejected = makePort();
  openChannel('different-fixture-binding', rejected);
  assert.equal(rejected.closed, true);
  assert.equal(rejected.onmessage, undefined);
  const port = makePort();
  openChannel(context.frameStorageKey, port);
  port.onmessage({ data: { id: 1, operation: 'save', value: { count: 12 } } });
  port.onmessage({ data: { id: 2, operation: 'load' } });
  assert.equal(port.messages.at(-1).value.count, 12);
  assert.equal(stored.get('hexigrid:dimension-data:fixture-project'), '{"count":12}');
  locked = true;
  port.onmessage({ data: { id: 3, operation: 'load' } });
  assert.equal(port.messages.length, 2);
  locked = false;
  context.resetPreview();
  assert.equal(port.closed, true);
  assert.equal(context.frameStorageKey, '');
  port.onmessage({ data: { id: 4, operation: 'save', value: null } });
  assert.equal(stored.get('hexigrid:dimension-data:fixture-project'), '{"count":12}');
});
