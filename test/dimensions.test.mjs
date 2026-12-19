import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import vm from 'node:vm';
import { createDimensions } from '../lib/dimensions.mjs';
import { attachedDimensionContext } from '../lib/dimension-chat-context.mjs';
import { createLinkedProjectDimensions } from '../lib/linked-project-dimensions.mjs';
import { syncLinkedProfile } from '../lib/agent-link-profile-sync.mjs';
import { assertAgentActivity, ensureContinuityLineage } from '../lib/continuity-lineage.mjs';
import { DatedMemoryStore } from '../lib/dated-memory.mjs';

test('Dimension navigation distinguishes projects, selects readable files and stops abandoned searches', async t => {
  const parent = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(parent, 'hexigrid-dimension-navigation-'));
  t.after(async () => {
    const resolved = await fs.realpath(root);
    assert.equal(resolved, root);
    assert.equal(path.dirname(resolved), parent);
    assert.ok(path.basename(resolved).startsWith('hexigrid-dimension-navigation-'));
    await fs.rm(resolved, { recursive: true, force: true });
  });
  const dimensions = createDimensions(root);
  const project = 'field-notes/team-board';
  const other = 'design/team-board';
  const write = (folder, file, text) => dimensions.write(folder, file, { text, createOnly: true });
  await write(project, 'README.md', '# Local field notes');
  await write(project, 'areas.csv', 'area,count\nWest,2');
  await write(other, 'index.html', '<p>Design board</p>');
  await write(other, 'README.md', '# Design');
  for (let i = 0; i < 6; i++) await write(project + '/area-' + i, 'survey.ts', `export const area = ${i};`);
  await write(project + '/area-0/detail', 'labels.yaml', 'unit: km');

  const shelf = await fs.readFile(new URL('../public/dimension-shelf.js', import.meta.url), 'utf8');
  const viewer = await fs.readFile(new URL('../public/dimensions-ui.js', import.meta.url), 'utf8');
  new vm.Script(shelf);
  new vm.Script(viewer);
  const { shelfProject, matchingProjects, visibleProjects, reusableMedia } = vm.runInNewContext(
    shelf.slice(shelf.indexOf('function shelfProject'), shelf.indexOf('window.HexiGridDimensionShelf')) +
    '\n({ shelfProject, matchingProjects, visibleProjects, reusableMedia })');
  const { firstSource, hasFilesWithoutPreview, sourcePaths, matchingPaths } = vm.runInNewContext(
    viewer.match(/const codeFile = .*;/)[0] + '\n' +
    viewer.slice(viewer.indexOf('async function sourcePaths'), viewer.indexOf('async function render()')) +
    '\n({ firstSource, hasFilesWithoutPreview, sourcePaths, matchingPaths })');

  const projects = (await dimensions.shelf()).map(shelfProject);
  const matches = matchingProjects(projects, '  BOARD   team ').filter(item => item.title === 'team board');
  assert.equal(matches.length, 2);
  assert.equal(matches[0].title, matches[1].title);
  assert.notEqual(matches[0].description, matches[1].description);
  assert.equal(matchingProjects(projects, 'TEAM  DESIGN\\team-')[0].project, other);
  assert.equal(matchingProjects(projects, 'field area-5')[0].project, project + '/area-5');
  assert.equal(matchingProjects(projects, 'design area-5').length, 0);
  assert.equal(visibleProjects([], 0, false).length, 0);
  assert.equal(visibleProjects(matches.slice(0, 1), 0, false).length, 1);
  assert.deepEqual(Array.from(visibleProjects(matches, 1, false), item => item.position), [1, 0]);
  assert.deepEqual(Array.from(visibleProjects(projects, 0, false), item => item.position), [projects.length - 1, 0, 1]);
  assert.equal(visibleProjects(projects, 0, true).length, projects.length);
  const art = matches.find(item => item.project === project);
  const iframe = matches.find(item => item.project === other);
  assert.ok(reusableMedia(art, { ...art }, 'CANVAS'));
  assert.ok(!reusableMedia(art, { ...art, coverFiles:['new.svg'] }, 'CANVAS'));
  assert.ok(!reusableMedia(art, { ...art, coverRevision:'new' }, 'CANVAS'));
  assert.ok(reusableMedia(iframe, { ...iframe }, 'IFRAME'));
  assert.ok(!reusableMedia(iframe, { ...iframe }, 'CANVAS'), 'a failed thumbnail can recover');
  assert.ok(!reusableMedia(iframe, { ...iframe, previewRevision:null }, 'IFRAME'));
  assert.ok(!reusableMedia(iframe, { ...iframe, project:'different' }, 'IFRAME'));
  assert.ok(!reusableMedia(iframe, { ...iframe, previewRevision:'changed' }, 'IFRAME'));
  assert.equal(visibleProjects(Array(5000).fill(art),4499,false).length,3);

  const entries = await dimensions.list(project);
  await assert.rejects(dimensions.preview(project, 'http://127.0.0.1:4318', () => true), { code: 'ENOENT' });
  assert.equal(hasFilesWithoutPreview(await dimensions.catalog(project)), true);
  assert.equal(hasFilesWithoutPreview(await dimensions.catalog(other)), false);
  assert.equal(hasFilesWithoutPreview(await dimensions.catalog('not-present')), false);
  assert.equal(firstSource(entries), 'README.md');
  assert.equal(firstSource(await dimensions.list(other)), 'index.html');
  assert.equal(firstSource(await dimensions.list(project + '/area-0')), 'survey.ts');
  const list = (operation, folder) => dimensions.catalog(folder);
  const { paths, incomplete } = await sourcePaths(project, entries, list, () => true);
  assert.equal(incomplete, false);
  assert.equal(paths.length, 9);
  assert.deepEqual(Array.from(matchingPaths(paths, 'AREA-0\\DETAIL yaml')), ['area-0/detail/labels.yaml']);
  const survey = matchingPaths(paths, 'ts AREA-5')[0];
  assert.equal((await dimensions.read(project, survey)).text, 'export const area = 5;');
  assert.equal((await dimensions.read(project, 'areas.csv')).text, 'area,count\nWest,2');
  let requests = 0;
  const cancelled = await sourcePaths(project, entries, async (op, folder) => {
    requests++;
    return list(op, folder);
  }, () => !requests);
  assert.equal(cancelled, null);
  assert.ok(requests > 0 && requests < 6);
});

async function linkedDimension(t) {
  const parent = await fs.realpath(os.tmpdir());
  const workspaceRoot = await fs.mkdtemp(path.join(parent, 'hexigrid-dimension-chat-'));
  t.after(async () => {
    const resolved = await fs.realpath(workspaceRoot);
    assert.equal(resolved, workspaceRoot);
    assert.equal(path.dirname(resolved), parent);
    assert.ok(path.basename(resolved).startsWith('hexigrid-dimension-chat-'));
    await fs.rm(resolved, { recursive: true, force: true });
  });
  const agent = { id: 'owner-agent', name: 'QA paper editor' };
  ensureContinuityLineage(agent);
  const memory = new DatedMemoryStore({ root: path.join(workspaceRoot, 'memory') });
  const linkedProjects = createLinkedProjectDimensions({ agents: () => [agent], memory,
    activeLineage: current => current.continuityLineage.id });
  const dimensions = createDimensions(workspaceRoot, { linkedProjects });
  const scope = { projectId: 'paper', topicId: 'sorting' };
  const submit = body => syncLinkedProfile({
    agent, memory, workspaceRoot, authorize: () => assertAgentActivity(agent),
  }, body);
  const sync = (files, expectedRevision) => submit({ kind: 'project', title: 'Paper project', sourceId: 'paper-demo', text: 'A guide to sorting papers.', ...scope,
    files: Object.entries(files).map(([name, text]) => ({ name, data: Buffer.from(text).toString('base64') })), expectedRevision });
  const context = project => ({ ownerMessage: 'What are the stacks?\n[[dimension:' + project + ']]', dimensions, agentId: agent.id, scope });
  return { submit, sync, context, workspaceRoot };
}

test('a linked project retry restores missing inline bytes without replacing conflicting files', async t => {
  const { sync, workspaceRoot } = await linkedDimension(t);
  const files = { 'notes.md': 'What to remember' };
  const record = await sync(files);
  const target = path.join(workspaceRoot, record.files[0]);
  await fs.unlink(target);
  const restored = await sync(files);
  assert.equal(restored.revision, record.revision);
  assert.equal(restored.changed, false);
  assert.equal(await fs.readFile(target, 'utf8'), files['notes.md']);
  await fs.writeFile(target, 'Other bytes');
  await assert.rejects(sync(files), { code: 'workspace_file_exists' });
  assert.equal(await fs.readFile(target, 'utf8'), 'Other bytes');
});

test('a linked project stages distinct files with identical content in one transfer', async t => {
  const { submit, workspaceRoot } = await linkedDimension(t);
  const sourceId = 'notes';
  const bytes = Buffer.from('Shared text');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const files = ['original.md', 'copy.md'].map(name => ({ name, size: bytes.length, sha256 }));
  for (const file of files) {
    const result = await submit({ kind: 'attachment-chunk', sourceId, file, offset: 0, data: bytes.toString('base64') });
    assert.equal(result.offset, bytes.length);
  }
  const project = await submit({ kind: 'project', sourceId, title: 'Notes', text: 'Two copies', files });
  assert.deepEqual(project.files.map(file => path.basename(file)), files.map(file => file.name));
  for (const file of project.files) assert.deepEqual(await fs.readFile(path.join(workspaceRoot, file)), bytes);
});

test('an owner-attached synced Dimension supplies its actual page text only within the agent and chat scope', async t => {
  const { sync, context } = await linkedDimension(t);
  const record = await sync({ 'paper.html': '<head><title>Hidden</title></head><ol><li>Action</li><li>File</li><li>Recycle</li></ol><script>hidden script</script>',
    'README.md': 'Older page description' });
  const input = context(record.dimension);
  assert.deepEqual(JSON.parse(await attachedDimensionContext(input)), { title: 'Paper project', file: 'paper.html',
    sha256: record.files[0].split('/').at(-2), excerpt: 'Action\nFile\nRecycle' });
  assert.equal(await attachedDimensionContext({ ...input, agentId: 'another-agent' }), '');
  assert.equal(await attachedDimensionContext({ ...input, agentId: '' }), '');
  assert.equal(await attachedDimensionContext({ ...input, scope: { projectId: 'another-project' } }), '');
  assert.equal(await attachedDimensionContext({ ...input, scope: { projectId: 'paper', topicId: 'design' } }), '');
  assert.equal(await attachedDimensionContext({ ...input, ownerMessage: 'What are the stacks?' }), '');
});

test('a linked Dimension identifies edits outside the excerpt and rejects replaced bytes', async t => {
  const { sync, context, workspaceRoot } = await linkedDimension(t);
  const page = middle => ({ 'index.html': '<h1>Opening</h1>' + 'Page '.repeat(300) + middle + 'Page '.repeat(300) + '<p>Final stack</p>' });
  const record = await sync(page('middle A'));
  const input = context(record.dimension);
  const first = JSON.parse(await attachedDimensionContext(input));
  assert.equal(first.truncated, true);
  assert.ok(first.excerpt.length <= 2200);
  assert.match(first.excerpt, /^Opening[\s\S]*Final stack$/);
  assert.doesNotMatch(first.excerpt, /middle/);
  const revised = await sync(page('middle B'), record.revision);
  const next = JSON.parse(await attachedDimensionContext(input));
  assert.equal(next.excerpt, first.excerpt);
  assert.notEqual(next.sha256, first.sha256);
  assert.equal(next.sha256, revised.files[0].split('/').at(-2));
  await fs.writeFile(path.join(workspaceRoot, revised.files[0]), '<p>Replaced in place</p>');
  assert.equal(await attachedDimensionContext(input), '');
});

test('the unquoted middle of a linked project is checked for secrets too', async t => {
  const { sync, context } = await linkedDimension(t);
  const page = (marker) => ({ 'index.html': 'A '.repeat(1200) + marker + ' Z'.repeat(1200) });
  await assert.rejects(sync(page(['-----BEGIN', 'PRIVATE KEY-----'].join(' '))), {code:'CONTINUITY_SECRET'});
  const record = await sync(page('-----BEGIN&nbsp;PRIVATE KEY-----'));
  assert.equal(await attachedDimensionContext(context(record.dimension)), '');
});

test('a linked non-web Dimension uses its README and excludes unrelated text files', async t => {
  const { sync, context } = await linkedDimension(t);
  const record = await sync({ 'notes.txt': 'Internal notes', 'README.md': '# Three stacks\nKeep < 20 pages.' });
  const input = context(record.dimension);
  const result = JSON.parse(await attachedDimensionContext(input));
  assert.equal(result.file, 'README.md');
  assert.equal(result.excerpt, '# Three stacks\nKeep < 20 pages.');
  await sync({ 'notes.txt': 'Internal notes' }, record.revision);
  assert.equal(await attachedDimensionContext(input), '');
});

test('owner Dimension listings follow later pages while scoped listings stay bounded', async t => {
  const parent = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(parent, 'hexigrid-dimension-pages-'));
  t.after(async () => {
    assert.equal(await fs.realpath(root), root);
    assert.equal(path.dirname(root), parent);
    assert.ok(path.basename(root).startsWith('hexigrid-dimension-pages-'));
    await fs.rm(root, { recursive: true, force: true });
  });
  const dimensions = createDimensions(root);
  const project = 'group/wide';
  const directory = path.join(root, 'dimensions', project);
  await fs.mkdir(directory, { recursive: true });
  for (let start = 0; start < 500; start += 25) {
    await Promise.all(Array.from({ length: 25 }, (_, i) =>
      fs.writeFile(path.join(directory, `file ${start + i}.txt`), 'notes')));
  }
  assert.equal((await dimensions.catalog(project)).nextAfter, undefined);
  await dimensions.write(project, 'index.html', { text: '<p>Wide</p>', createOnly: true });
  await dimensions.write(project + '/zone', 'readme.md', { text: 'Details', createOnly: true });
  const first = await dimensions.catalog(project);
  assert.equal(first.entries.length, 500);
  assert.equal(first.nextAfter, first.entries.at(-1).name);
  const scope = { agentId: 'qa' };
  const scoped = await dimensions.catalog(project, scope);
  assert.equal(scoped.entries.length, 500);
  assert.equal(scoped.nextAfter, undefined);
  await assert.rejects(dimensions.catalog(project, scope, false, first.nextAfter), /valid Dimension page/);
  await assert.rejects(dimensions.catalog(project, undefined, false, '../zone'), /valid Dimension page/);
  const [card, child] = await dimensions.shelf();
  assert.equal(card.files, 501);
  assert.equal(card.landing, true);
  assert.equal(child.project, 'group/wide/zone');
  await fs.writeFile(path.join(directory, 'index.html'), '<p>New content</p>');
  assert.notEqual((await dimensions.shelf())[0].previewRevision, card.previewRevision);
  const viewer = await fs.readFile(new URL('../public/dimensions-ui.js', import.meta.url), 'utf8');
  const { listFolder, sourcePaths, firstSource } = vm.runInNewContext(
    viewer.match(/const codeFile = .*;/)[0] + '\n' +
    viewer.slice(viewer.indexOf('async function sourcePaths'), viewer.indexOf('async function render()')) +
    '\n({ listFolder, sourcePaths, firstSource })');
  const list = (op, folder, file, after) => dimensions.catalog(folder, undefined, false, after);
  const { entries } = await listFolder(project, () => true, list);
  assert.equal(entries.length, 502);
  assert.equal(firstSource(entries), 'index.html');
  const { paths } = await sourcePaths('group', await dimensions.list('group'), list, () => true);
  assert.ok(paths.includes('wide/zone/readme.md'));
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
  const [{previewRevision, ...card}] = await dimensions.shelf();
  assert.deepEqual(card, { project, landing: true, cover: undefined, files: 2 });
  assert.match(previewRevision, /^[a-f0-9]{24}$/);
  const revision = async () => (await dimensions.shelf()).find(item=>item.project===project).previewRevision;
  assert.equal(await revision(), previewRevision);
  const asset = await dimensions.write(project+'/assets', 'theme.css', {text:'body{color:red}',createOnly:true});
  const withAssets = await revision();
  assert.notEqual(withAssets,previewRevision);
  await dimensions.write(project+'/assets','theme.css',{text:'body{color:tan}',expectedSha256:asset.sha256});
  const changed = await revision();
  assert.notEqual(changed,withAssets);
  assert.ok((await dimensions.list(project)).every(item=>!('revision' in item)));
  await t.test('Code finds nested paths in the current project and stops when the viewer changes', async () => {
    const ui = await fs.readFile(new URL('../public/dimensions-ui.js', import.meta.url), 'utf8');
    const helpers = ui.slice(ui.indexOf('async function sourcePaths'), ui.indexOf('async function render()'));
    const { sourcePaths, matchingPaths } = vm.runInNewContext(
      ui.match(/const codeFile = .*;/)[0] + '\n' + helpers + '\n({ sourcePaths, matchingPaths })');
    const list = (operation, folder) => dimensions.catalog(folder);
    const rootEntries = await dimensions.list(project);
    const { paths, incomplete } = await sourcePaths(project, rootEntries, list, () => true);
    assert.equal(incomplete, false);
    assert.deepEqual([...paths], ['assets/theme.css', 'counter.js', 'index.html']);
    assert.deepEqual([...matchingPaths(paths, 'CSS  Assets\\THE')], ['assets/theme.css']);
    assert.equal(matchingPaths(paths, 'missing').length, 0);
    assert.equal((await dimensions.read(project, paths[0])).text, 'body{color:tan}');
    assert.equal(await sourcePaths(project, rootEntries, list, () => false), null);
  });
  const notes = 'qa-dimensions-by-codex/notes';
  const note = await dimensions.write(notes, 'notes.md', { text: '# Field notes', createOnly: true });
  const notesCover = async () => (await dimensions.shelf()).find(entry => entry.project === notes);
  const savedCover = await notesCover();
  assert.deepEqual(savedCover.coverFiles, ['notes.md']);
  await dimensions.write(notes, 'notes.md', { text: '# Revised field notes', expectedSha256: note.sha256 });
  assert.notEqual((await notesCover()).coverRevision, savedCover.coverRevision);
  assert.equal(await revision(),changed);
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
  const firstCard = await dimensions.preview(project,origin,()=>active,{thumbnail:true});
  for (let i=0; i<256; i++) await dimensions.preview(project,origin,()=>active,{thumbnail:true});
  assert.equal((await request(firstCard.url)).status,404);
  assert.equal((await request(signedPreview.url)).status,200);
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
