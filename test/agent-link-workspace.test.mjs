import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import JSZip from 'jszip';
import { reviewedRoomTools } from '../lib/room-workspace-actions.mjs';
import { chatWorkModePrompt } from '../public/chat-work-mode.mjs';

test('a first private check-in has no saved chat or inherited chat authority', () => {
  for (const room of [undefined, null]) {
    const prompt = chatWorkModePrompt(room, 'full');
    assert.match(prompt, /No chat is open/);
    assert.doesNotMatch(prompt, /Chat ID|Full access|tasks\.create|goal\.update|work-mode:/i);
  }
});
import { WORK_MODES } from '../public/policy.mjs';
import { buildAgentWorkspaceContext, listAgentLinkWorkspace, listApprovedProjectFiles, normalizeAgentWorkspaceFiles, readAgentLinkWorkspaceFile, searchAgentLinkWorkspace, writeAgentLinkWorkspaceFile } from '../lib/agent-link-workspace.mjs';
import { executeRoomWorkspaceAction, parseRoomWorkspaceAction, roomWorkspaceCapability, roomWorkspaceInstructions, roomWorkspacePrompt } from '../lib/room-workspace-actions.mjs';

test('local chat catalog explains each workbench grant, risk, and approval path', () => {
  assert.match(roomWorkspaceInstructions, /rooms\.create\([^)]*\) \[grant=workbench-rooms; capability=write_workspace; risk=high\]/);
  assert.match(roomWorkspaceInstructions, /agents\.access\([^)]*\) \[grant=workbench-profiles-edit; capability=external_write; risk=critical\]/);
  assert.match(roomWorkspaceInstructions, /permissions\.update\([^)]*\) \[self-management=owner-enabled; capability=external_write; risk=critical\]/);
  assert.match(roomWorkspaceInstructions, /missing or inactive profile grant can trigger a chat approval/);
  assert.match(roomWorkspaceInstructions, /Approval for one action does not change standing profile grants/);
  assert.match(roomWorkspaceInstructions, /startOnSave:false/);
  assert.doesNotMatch(roomWorkspaceInstructions, /automations are created paused/);
  assert.match(roomWorkspaceInstructions, /work even if your native CLI tool list is empty/);
  assert.match(roomWorkspaceInstructions, /entire final reply \[HEXIGRID_WORKSPACE\] followed by exactly one JSON object/);
});

test('chat guidance, discovery and exact tool lookup follow each mode even with full approval', () => {
  const capabilities = ['read_local', 'write_workspace', 'run_tools', 'generate_media', 'schedule'];
  const server = { enabled: true, id: 'tools', tools: capabilities.map(name => ({ name, digest: name })),
    toolGrants: Object.fromEntries(capabilities.map(name => [name, { approved: true, capability: name, digest: name }])) };
  for (const [mode, definition] of Object.entries(WORK_MODES)) {
    const allowed = cap => definition.capabilities.includes(cap);
    const reviewed = reviewedRoomTools([server], { mode });
    assert.deepEqual(reviewed.items.map(item => item.tool), capabilities.filter(allowed));
    for (const tool of capabilities) {
      assert.equal(reviewedRoomTools([server], { mode, server: server.id, tool }).items.length, Number(allowed(tool)));
    }
    const work = roomWorkspacePrompt(mode, reviewed);
    const prompt = chatWorkModePrompt({ id: 'room', workMode: mode }, 'full');
    assert.equal(prompt.includes('tasks.create'), allowed('schedule'), mode);
    assert.equal(prompt.includes('startOnSave:false'), allowed('schedule'), mode);
    if (allowed('schedule')) assert.match(prompt, /enabled on creation.*status and nextRunAt.*"status":"paused"/);
    assert.equal(prompt.includes('goal.update'), allowed('write_workspace'), mode);
    assert.equal(work.includes('rooms.create('), allowed('write_workspace'), mode);
    assert.equal(work.includes('browser.open('), allowed('run_tools'), mode);
    assert.match(prompt, /Full access/);
    const browser = chatWorkModePrompt({ id: 'room', workMode: mode }, 'full', { replyOnly: true });
    assert.doesNotMatch(browser, /tasks\.create|goal\.update/);
    assert.match(browser, /cannot execute HexiGrid workbench/);
  }
});

test('escaped workspace JSON cannot execute or appear as a successful memory reply', () => {
  const value = JSON.stringify({action:'hexigrid',tool:'neural-map.memory.create',input:{type:'MEMORY',text:'wrong source'}});
  assert.throws(() => parseRoomWorkspaceAction('\\[HEXIGRID_WORKSPACE] ' + value), /did not run/);
  assert.equal(parseRoomWorkspaceAction('Example: \\[HEXIGRID_WORKSPACE] ' + value), null);
});

test('Dimensions search example and explicit read variants reach the same validated workbench action', () => {
  const expected = { action: 'hexigrid', tool: 'dimensions.search', input: { query: 'Atlas' } };
  const example = roomWorkspacePrompt('plan', {items: []}).split('\n').find(line => line.startsWith('[HEXIGRID_WORKSPACE]'));
  assert.deepEqual(parseRoomWorkspaceAction(example), expected);
  const request = value => '[HEXIGRID_WORKSPACE] ' + JSON.stringify({input: expected.input, ...value});
  for (const value of [{action:'dimensions',tool:'search'}, {action:'dimensions',tool:'dimensions.search'}, {action:'dimensions.search'}]) {
    assert.deepEqual(parseRoomWorkspaceAction(request(value)), expected);
  }
  assert.throws(() => parseRoomWorkspaceAction(request({action:'dimensions',tool:'update'})));
  assert.equal(parseRoomWorkspaceAction(JSON.stringify(expected)), null);
});

test('chat memory guidance matches work mode and explains cursor paging and review', () => {
  for (const { id, capabilities } of Object.values(WORK_MODES)) {
    const prompt = roomWorkspacePrompt(id, { items: [] });
    assert.equal(prompt.includes('nextCursor as cursor'), true, id);
    assert.equal(prompt.includes('type:"MEMORY"'), id !== 'plan', id);
    assert.equal(prompt.includes('pendingOwnerReview'), id !== 'plan', id);
    assert.doesNotMatch(chatWorkModePrompt({id:'a', workMode:id}, 'full'), /\bsetup\b/i);
  }
});

test('Plan keeps the read and discovery protocol without sending write or unrelated MCP tools', () => {
  const reviewed = { items: [{ name: 'Unrelated long MCP description', tool: 'fixture.write' }] };
  const plan = roomWorkspacePrompt('plan', reviewed);
  assert.match(plan, /HEXIGRID_WORKSPACE/);
  assert.match(plan, /discover-tools/);
  assert.match(plan, /rooms\.workspace-read\(/);
  assert.match(plan, /"action":"read"/);
  assert.doesNotMatch(plan, /rooms\.create|permissions\.update|fixture\.write/);
  assert.ok(plan.length < roomWorkspacePrompt('build', reviewed).length / 2);
  assert.match(roomWorkspacePrompt('build', reviewed), /rooms\.create/);
  const converse = roomWorkspacePrompt('converse', reviewed);
  assert.match(converse, /neural-map.memory.create/);
  assert.doesNotMatch(converse, /rooms\.create|discover-tools|fixture\.write|permissions\.update/);
  const action = parseRoomWorkspaceAction('[HEXIGRID_WORKSPACE] ' + converse.match(/Use (\{"action":"hexigrid".+?\}\}) to save/)[1]);
  assert.equal(action.tool, 'neural-map.memory.create');
});

let root = '';
async function fixture() {
  root = await mkdtemp(path.join(os.tmpdir(), 'hexigrid-link-workspace-'));
  await mkdir(path.join(root, 'docs'));
  await mkdir(path.join(root, 'data'));
  await writeFile(path.join(root, 'README.md'), 'local project text\n');
  await writeFile(path.join(root, '.env'), 'OWNER_SECRET=never-forward\n');
  await writeFile(path.join(root, 'data', 'private.json'), '{"token":"never-forward"}\n');
  return root;
}

async function officeArchive(parts) {
  const archive=new JSZip();
  for (const [name,content] of Object.entries(parts)) archive.file(name,content);
  return archive.generateAsync({type:'nodebuffer',compression:'DEFLATE'});
}

afterEach(async () => { if (root) await rm(root, { recursive: true, force: true }); root = ''; });

test('owner workspace options preserve scoped defaults, safely create parents and reject stale edits',async()=>{
 const workspace=await fixture();const owner={allowPrivatePaths:true,createDirectories:true};
 const first=await writeAgentLinkWorkspaceFile(workspace,{path:'data/qa/nested.txt',text:'one',createOnly:true},owner);
 await assert.rejects(readAgentLinkWorkspaceFile(workspace,'data/qa/nested.txt'),/agent-accessible/);
 await assert.rejects(writeAgentLinkWorkspaceFile(workspace,{path:'data/qa/nested.txt',text:'untrusted',allowPrivatePaths:true,createDirectories:true}),/agent-accessible/);
 const read=await readAgentLinkWorkspaceFile(workspace,'data/qa/nested.txt',owner);assert.equal(read.sha256,first.sha256);
 await writeAgentLinkWorkspaceFile(workspace,{path:'data/qa/nested.txt',text:'agent edit',expectedSha256:read.sha256},owner);
 await assert.rejects(writeAgentLinkWorkspaceFile(workspace,{path:'data/qa/nested.txt',text:'stale owner draft',expectedSha256:read.sha256},owner),/changed since/);
 assert.equal(await readFile(path.join(workspace,'data/qa/nested.txt'),'utf8'),'agent edit');
 await symlink(path.join(workspace,'docs'),path.join(workspace,'shortcut'),process.platform==='win32'?'junction':'dir');
 await assert.rejects(writeAgentLinkWorkspaceFile(workspace,{path:'shortcut/new/file.txt',text:'blocked',createOnly:true},owner),/Symbolic links/);
 await assert.rejects(readFile(path.join(workspace,'docs/new/file.txt')),error=>error.code==='ENOENT');
});

test('scoped project door lists and reads text while excluding runtime and secret files', async () => {
  const workspace = await fixture();
  const listing = await listAgentLinkWorkspace(workspace, '.');
  assert.deepEqual(listing.entries.map((item) => item.name).sort(), ['README.md', 'docs'].sort());
  const read = await readAgentLinkWorkspaceFile(workspace, 'README.md');
  assert.equal(read.text, 'local project text\n');
  assert.equal(read.sha256, crypto.createHash('sha256').update(read.text).digest('hex'));
  await assert.rejects(readAgentLinkWorkspaceFile(workspace, '.env'), (error) => error.status === 400);
  await assert.rejects(readAgentLinkWorkspaceFile(workspace, 'data/private.json'), (error) => error.status === 400);
  await assert.rejects(readAgentLinkWorkspaceFile(workspace, '../outside.txt'), (error) => error.status === 400);
  await assert.rejects(readAgentLinkWorkspaceFile(workspace, path.join(workspace, 'README.md')), (error) => error.status === 400);
});

test('workspace edits are atomic, size bounded, and require create-only or a current digest', async () => {
  const workspace = await fixture();
  await assert.rejects(writeAgentLinkWorkspaceFile(workspace, { path: 'README.md', text: 'overwritten' }), (error) => error.status === 409);
  const original = await readAgentLinkWorkspaceFile(workspace, 'README.md');
  const updated = await writeAgentLinkWorkspaceFile(workspace, { path: 'README.md', text: 'reviewed project text\n', expectedSha256: original.sha256 });
  assert.equal(updated.created, false);
  assert.equal(await readFile(path.join(workspace, 'README.md'), 'utf8'), 'reviewed project text\n');
  await assert.rejects(writeAgentLinkWorkspaceFile(workspace, { path: 'README.md', text: 'stale write', expectedSha256: original.sha256 }), (error) => error.status === 409 && error.code === 'workspace_file_changed');
  const created = await writeAgentLinkWorkspaceFile(workspace, { path: 'docs/new-note.md', text: 'new note\n', createOnly: true });
  assert.equal(created.created, true);
  const automatic = await writeAgentLinkWorkspaceFile(workspace, { path: 'docs/automatic.md', text: 'new automatic note\n' });
  assert.equal(automatic.created, true);
  assert.equal(await readFile(path.join(workspace, 'docs/automatic.md'), 'utf8'), 'new automatic note\n');
  await assert.rejects(writeAgentLinkWorkspaceFile(workspace, { path: 'docs/automatic.md', text: 'clobber' }), error => error.code === 'workspace_expected_hash_required');
  await assert.rejects(writeAgentLinkWorkspaceFile(workspace, { path: 'docs/missing.md', text: 'stale replacement', expectedSha256: original.sha256 }), error => error.code === 'workspace_expected_hash_required');
  await assert.rejects(writeAgentLinkWorkspaceFile(workspace, { path: 'docs/invalid.md', text: 'invalid', createOnly: 'false' }), error => error.status === 400);
  await assert.rejects(writeAgentLinkWorkspaceFile(workspace, { path: 'docs/new-note.md', text: 'clobber', createOnly: true }), (error) => error.status === 409);
  await assert.rejects(writeAgentLinkWorkspaceFile(workspace, { path: 'docs/large.md', text: 'x'.repeat(1024 * 1024 + 1), createOnly: true }), (error) => error.status === 413);
  await assert.rejects(writeAgentLinkWorkspaceFile(workspace, { path: 'docs/.env.local', text: 'SECRET=x', createOnly: true }), (error) => error.status === 400);
});

test('workspace door blocks symlink reads and writes', async (t) => {
  const workspace = await fixture();
  const outside = path.join(path.dirname(workspace), `hexigrid-link-outside-${crypto.randomUUID()}.txt`);
  await writeFile(outside, 'outside owner data');
  try {
    await symlink(outside, path.join(workspace, 'outside-link.txt'));
  } catch (error) {
    await rm(outside, { force: true });
    if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) return t.skip('This Windows account cannot create a symlink in the temporary test directory.');
    throw error;
  }
  try {
    await assert.rejects(readAgentLinkWorkspaceFile(workspace, 'outside-link.txt'), (error) => error.status === 403 && error.code === 'workspace_symlink_denied');
    await assert.rejects(writeAgentLinkWorkspaceFile(workspace, { path: 'outside-link.txt', text: 'do not replace', expectedSha256: crypto.createHash('sha256').update('outside owner data').digest('hex') }), (error) => error.status === 403);
    assert.equal(await readFile(outside, 'utf8'), 'outside owner data');
  } finally { await rm(outside, { force: true }); }
});

test('scoped agent project retrieval returns cited excerpts only from approved readable files', async () => {
  const workspace=await fixture();
  await writeFile(path.join(workspace,'docs','architecture.md'),'The agent context keeps one project per room.\nUse local citations for source lines.\n');
  await writeFile(path.join(workspace,'README.md'),'Private unrelated phrase should not be retrieved.\n');
  const scope=normalizeAgentWorkspaceFiles(['docs/architecture.md','docs/architecture.md']);
  assert.deepEqual(scope,['docs/architecture.md']);
  assert.deepEqual(await listApprovedProjectFiles(workspace, [...scope, 'missing.md']), ['docs/architecture.md']);
  const result=await searchAgentLinkWorkspace(workspace,{query:'agent context project',allowedPaths:scope,mode:'terms',resultLimit:8});
  assert.equal(result.scannedFiles,1);
  assert.equal(result.matches.length,1);
  assert.equal(result.matches[0].path,'/docs/architecture.md');
  assert.equal(result.matches[0].line,1);
  const context=await buildAgentWorkspaceContext(workspace,scope,'agent context project');
  assert.match(context.text,/Source: \/docs\/architecture\.md:1-3/);
  assert.deepEqual(context.citations,['/docs/architecture.md:1-3']);
  assert.doesNotMatch(context.text,/Private unrelated phrase/);
  assert.throws(()=>normalizeAgentWorkspaceFiles(['data/private.json']),/outside the agent-accessible|private and generated/);
  assert.throws(()=>normalizeAgentWorkspaceFiles(['agents/other-agent/notes.md']),/outside the agent-accessible|private and generated/);
  assert.equal((await searchAgentLinkWorkspace(workspace,{query:'agent context',allowedPaths:[],mode:'terms'})).matches.length,0);
});

test('workspace context ranks strong later matches ahead of noisy files and avoids overlapping source lines', async () => {
  const workspace = await fixture();
  const noisy = 'docs/noisy.js';
  const source = 'docs/final.js';
  const other = 'docs/private-draft.js';
  await writeFile(path.join(workspace, noisy), 'drawReceiptBackup lookup\n'.repeat(240));
  const lines = ['// Intro', '  const key = "drawReceipt";', '    export function drawReceipt() {', '      return key;', '    }',
    `const later = "${'x'.repeat(260)} drawReceipt";`, 'render(drawReceipt);', '// Ending'];
  await writeFile(path.join(workspace, source), lines.join('\n'));
  await writeFile(path.join(workspace, other), 'drawReceipt unauthorized-evidence');
  const scope = [noisy, source];
  const result = await searchAgentLinkWorkspace(workspace, { query: 'drawReceipt', mode: 'terms', allowedPaths: scope, resultLimit: 2 });
  assert.equal(result.scannedFiles, 2);
  assert.equal(result.matches[0].path, '/docs/final.js');
  assert.equal(result.matches[1].path, '/docs/final.js');
  assert.ok(result.matches[0].excerptEnd < result.matches[1].excerptStart);
  assert.match(result.matches[0].excerpt, /3:     export function drawReceipt/);
  assert.match(result.matches[1].excerpt, /6: .*drawReceipt/);
  const context = await buildAgentWorkspaceContext(workspace, scope, 'drawReceipt', { maxBytes: 430 });
  assert.ok(Buffer.byteLength(context.text, 'utf8') <= 430);
  assert.match(context.text, /export function drawReceipt/);
  assert.doesNotMatch(context.text, /unauthorized-evidence/);
});

test('a named approved file beyond the scan limit is eligible for workspace context', async () => {
  const workspace = await fixture();
  const source = 'docs/selected.js';
  await writeFile(path.join(workspace, source), 'function preferredRenderer() {}');
  const scope = [...Array.from({ length: 80 }, (_, n) => `docs/other-${n}.js`), source];
  const query = `Find preferredRenderer in selected.js. ${'Additional context. '.repeat(24)}`;
  const context = await buildAgentWorkspaceContext(workspace, scope, query);
  assert.match(context.text, /selected\.js:1-1/);
  assert.match(context.text, /function preferredRenderer\(\)/);
  assert.equal(context.truncated, true);
});

test('focused workspace context keeps a full path from the middle of the request and never substitutes an ungranted path', async () => {
  const workspace = await fixture();
  await writeFile(path.join(workspace, 'docs', 'selected.js'), 'function compareRows() { return "right"; }');
  await writeFile(path.join(workspace, 'selected.js'), 'function compareRows() { return "different file"; }');
  const scope = ['selected.js', 'docs/selected.js'];
  const filler = 'Please keep the response brief and to the point. '.repeat(6);
  const query = filler + 'Explain `compareRows()` in `docs/selected.js`. ' + filler;
  const selected = await buildAgentWorkspaceContext(workspace, scope, query, { namedFilesOnly: true });
  assert.deepEqual(selected.citations, ['/docs/selected.js:1-1']);
  assert.match(selected.text, /compareRows/);
  assert.equal((await buildAgentWorkspaceContext(workspace, ['selected.js'], query, { namedFilesOnly: true })).text, '');
  assert.equal((await buildAgentWorkspaceContext(workspace, scope, 'Compare `array.find()` with `array.findLast()`.', { namedFilesOnly: true })).text, '');
  const general = await buildAgentWorkspaceContext(workspace, scope, query);
  assert.equal(general.citations[0], '/docs/selected.js:1-1');
});

test('a follow-up can reuse an emitted citation only within the current approved scope', async () => {
  const workspace = await fixture();
  await writeFile(path.join(workspace, 'docs/lines.txt'), 'one\ntwo\nthree\nfour\nfive\nsix\nneedle\neight\nnine\nten');
  await writeFile(path.join(workspace, 'lines.txt'), 'unrelated');
  const scope = ['lines.txt', 'docs/lines.txt'];
  const first = await buildAgentWorkspaceContext(workspace, scope, 'needle');
  assert.deepEqual(first.citations, ['/docs/lines.txt:5-9']);
  for (const query of [`Explain \`${first.citations[0]}\``, 'Explain /docs/lines.txt:7']) {
    const selected = await buildAgentWorkspaceContext(workspace, scope, query, { namedFilesOnly: true });
    assert.equal(selected.text, first.text);
    assert.equal((await buildAgentWorkspaceContext(workspace, ['lines.txt'], query, { namedFilesOnly: true })).text, '');
  }
});

test('explicit file context survives unrelated high-scoring hits even without lexical overlap', async () => {
  const workspace = await fixture();
  await writeFile(path.join(workspace, 'docs/selected.js'), 'const answer = 42;');
  await writeFile(path.join(workspace, 'other.js'), 'Explain selected\n'.repeat(250));
  const context = await buildAgentWorkspaceContext(workspace, ['other.js','docs/selected.js'], 'Explain selected.js', { maxBytes: 130 });
  assert.equal(context.citations[0], '/docs/selected.js:1-1');
  assert.match(context.text, /answer = 42/);
  assert.equal(context.truncated, true);
});

test('an approved chat read expands a cited line range without sending the rest of the file', async () => {
  const workspace = await fixture();
  const source = 'docs/lines.txt';
  await writeFile(path.join(workspace, source), 'Skip this preface\r\n  keep indentation\r\nexact last line');
  const parse = value => parseRoomWorkspaceAction('[HEXIGRID_WORKSPACE] ' + JSON.stringify({ action: 'read', path: source, ...value }));
  assert.throws(() => parse({ startLine: 2 }), /inclusive range/);
  assert.throws(() => parse({ startLine: 1, endLine: 201 }), /inclusive range/);
  assert.throws(() => parse({ action: 'list', startLine: 1, endLine: 2 }), /inclusive range/);
  const read = parse({ startLine: 2, endLine: 5 });
  const range = await executeRoomWorkspaceAction(workspace, read, () => {});
  const full = await executeRoomWorkspaceAction(workspace, parse({}), () => {});
  assert.deepEqual(range, {
    sha256: full.sha256,
    path: source, startLine: 2, endLine: 3, totalLines: 3, text: '  keep indentation\r\nexact last line', truncated: false
  });
  let checks = 0;
  await assert.rejects(executeRoomWorkspaceAction(workspace, read, () => {
    if (++checks > 1) throw new Error('Approval revoked');
  }), /Approval revoked/);
  assert.match(range.sha256, /^[a-f0-9]{64}$/);
  const replacement = 'Skip this preface\r\n  keep indentation\r\nupdated last line';
  const write = parseRoomWorkspaceAction('[HEXIGRID_WORKSPACE] ' + JSON.stringify({ action: 'write', path: source, text: replacement, expectedSha256: range.sha256 }));
  await executeRoomWorkspaceAction(workspace, write, () => {});
  assert.equal(await readFile(path.join(workspace, source), 'utf8'), replacement);
  await assert.rejects(executeRoomWorkspaceAction(workspace, write, () => {}), /changed since it was read/);
});

test('chat agents can make a checked targeted edit in a large file', async () => {
  assert.equal(roomWorkspaceCapability('replace'), 'write_workspace');
  const workspace = await fixture();
  const source = 'docs/large.txt';
  const original = 'before\n'.repeat(4000) + 'unique target\n' + 'after\n'.repeat(4000);
  await writeFile(path.join(workspace, source), original);
  const read = parseRoomWorkspaceAction('[HEXIGRID_WORKSPACE] ' + JSON.stringify({ action: 'read', path: source, startLine: 4001, endLine: 4001 }));
  const range = await executeRoomWorkspaceAction(workspace, read, () => {});
  const action = parseRoomWorkspaceAction('[HEXIGRID_WORKSPACE] ' + JSON.stringify({ action: 'replace', path: source, oldText: 'unique target', newText: 'updated target', expectedSha256: range.sha256 }));
  await executeRoomWorkspaceAction(workspace, action, () => {});
  assert.equal(await readFile(path.join(workspace, source), 'utf8'), original.replace('unique target', 'updated target'));
  await assert.rejects(executeRoomWorkspaceAction(workspace, action, () => {}), /changed/);
  const fresh = await executeRoomWorkspaceAction(workspace, read, () => {});
  await assert.rejects(executeRoomWorkspaceAction(workspace, { ...action, expectedSha256: fresh.sha256, oldText: 'before' }, () => {}), /exactly once/);
});

test('scoped Workspace reads PowerPoint slide text and Excel rows with source citations',async()=>{
  const workspace=await fixture();
  const pptx=await officeArchive({'ppt/slides/slide1.xml':'<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>QA room</a:t></a:r><a:r><a:t> handoff by Codex</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>'});
  const xlsx=await officeArchive({
    'xl/workbook.xml':'<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="QA Plan by Codex" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="outside" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="https://example.invalid/sheet.xml" TargetMode="External"/></Relationships>',
    'xl/sharedStrings.xml':'<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>QA verified context by Codex</t></si></sst>',
    'xl/worksheets/sheet1.xml':'<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="4"><c r="A4" t="s"><v>0</v></c><c r="B4" t="inlineStr"><is><t>Ready</t></is></c><c r="C4"><f>1+2</f><v>3</v></c><c r="D4"><v>45200</v></c></row></sheetData></worksheet>'
  });
  await writeFile(path.join(workspace,'docs','QA presentation text by Codex.pptx'),pptx);
  await writeFile(path.join(workspace,'docs','QA spreadsheet rows by Codex.xlsx'),xlsx);
  const listing=await listAgentLinkWorkspace(workspace,'docs');
  assert.deepEqual(listing.entries.map(item=>item.type),['document-file','document-file']);
  const presentation=await readAgentLinkWorkspaceFile(workspace,'docs/QA presentation text by Codex.pptx');
  assert.equal(presentation.documentType,'pptx');
  assert.match(presentation.text,/QA room handoff by Codex/);
  assert.equal(presentation.sections[0].location,'slide 1 paragraph 1');
  const spreadsheet=await readAgentLinkWorkspaceFile(workspace,'docs/QA spreadsheet rows by Codex.xlsx');
  assert.equal(spreadsheet.documentType,'xlsx');
  assert.match(spreadsheet.text,/QA verified context by Codex/);
  assert.match(spreadsheet.text,/C4: 3 \[formula =1\+2\]/);
  assert.match(spreadsheet.text,/D4: 45200/);
  assert.equal(spreadsheet.sections[0].location,'sheet "QA Plan by Codex" row 4');
  const result=await searchAgentLinkWorkspace(workspace,{query:'QA verified context by Codex',allowedPaths:['docs/QA spreadsheet rows by Codex.xlsx'],mode:'phrase'});
  assert.equal(result.matches.length,1);
  assert.equal(result.matches[0].citation,'/docs/QA spreadsheet rows by Codex.xlsx:sheet "QA Plan by Codex" row 4');
  const context=await buildAgentWorkspaceContext(workspace,['docs/QA spreadsheet rows by Codex.xlsx'],'QA verified context by Codex');
  assert.match(context.text,/Source: \/docs\/QA spreadsheet rows by Codex\.xlsx:sheet "QA Plan by Codex" row 4/);
  assert.match(context.text,/QA verified context by Codex/);
  await assert.rejects(writeAgentLinkWorkspaceFile(workspace,{path:'docs/QA spreadsheet rows by Codex.xlsx',text:'not editable',expectedSha256:spreadsheet.sha256}),error=>error.code==='workspace_document_read_only');
});

test('OOXML Workspace previews reject DTDs and skip external worksheet relationships',async()=>{
  const workspace=await fixture();
  const malicious=await officeArchive({'ppt/slides/slide1.xml':'<!DOCTYPE sld [<!ENTITY x SYSTEM "file:///private-data">]><sld>&x;</sld>'});
  await writeFile(path.join(workspace,'docs','QA malformed presentation by Codex.pptx'),malicious);
  await assert.rejects(readAgentLinkWorkspaceFile(workspace,'docs/QA malformed presentation by Codex.pptx'),error=>error.code==='workspace_document_invalid');
  const external=await officeArchive({
    'xl/workbook.xml':'<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="External" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="https://example.invalid/private.xml" TargetMode="External"/></Relationships>'
  });
  await writeFile(path.join(workspace,'docs','QA external relation by Codex.xlsx'),external);
  const externalPreview=await readAgentLinkWorkspaceFile(workspace,'docs/QA external relation by Codex.xlsx');
  assert.equal(externalPreview.truncated,true);
  assert.deepEqual(externalPreview.sections,[]);
  assert.deepEqual(normalizeAgentWorkspaceFiles(['docs/roadmap.pptx','docs/plan.xlsx']),['docs/roadmap.pptx','docs/plan.xlsx']);
  assert.throws(()=>normalizeAgentWorkspaceFiles(['docs/plan.xlsm']),/readable project text/);
});
