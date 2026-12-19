import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import fs from 'node:fs/promises';

const source = await readFile(new URL('../public/workspace-ui.js', import.meta.url), 'utf8');

test('two Chromium Workspace editors prevent stale overwrites and recover through Reload file', {
  skip: process.env.HEXIGRID_NATIVE_BROWSER_TEST !== '1',
}, async t => {
  const temp = await realpath(tmpdir());
  const scratch = await mkdtemp(path.join(temp, 'hexigrid-workspace-editor-'));
  const electron = fileURLToPath(new URL(process.platform === 'win32'
    ? '../node_modules/electron/dist/electron.exe' : '../node_modules/electron/dist/electron', import.meta.url));
  try {
    const fixture = fileURLToPath(new URL('./fixtures/workspace-editor-windows.cjs', import.meta.url));
    const child = spawn(electron, [fixture], { windowsHide: true,
      env: { ...process.env, HEXIGRID_WORKSPACE_EDITOR_FIXTURE: scratch } });
    t.diagnostic(`Electron PID ${child.pid}, disposable workspace and profile ${scratch}`);
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
    const result = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) => resolve({ code, signal }));
    });
    assert.deepEqual(result, { code: 0, signal: null }, output);
    t.diagnostic(output.trim());
  } finally {
    if (path.dirname(await realpath(scratch)) === temp) await rm(scratch, { recursive: true, maxRetries: 5, retryDelay: 150 });
  }
});
function fixture(api, confirm = async () => false, { stubFolder = true } = {}) {
  const nodes = new Map();
  const $ = id => {
    if (id === '#view-workspace .workspace-layout') return null;
    if (!nodes.has(id)) nodes.set(id, { value: id === '#workspacePathInput' ? '/Welcome.md' : '', textContent: '', innerHTML: '', dataset: {}, disabled: false, hidden: false, listeners: {},
      addEventListener(name, fn) { this.listeners[name] = fn; }, focus() {}, setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; } });
    return nodes.get(id);
  };
  const notifications = [];
  const ctx = vm.createContext({ document: { querySelector: $, querySelectorAll: () => [] }, api, userConfirm: confirm, notify: (...args) => notifications.push(args), state: { workspaceFolder: '/' }, encodeURIComponent, escapeHtml: String });
  vm.runInContext(source, ctx);
  ctx.$ = $; // app.js defines this after workspace-ui.js loads.
  if (stubFolder) vm.runInContext('loadWorkspace = async () => {}', ctx);
  return { ctx, $, notifications };
}

test('workspace tree pages sorted folders and files without dropping late entries or replacing newer views', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'hexigrid-tree-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const server = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
  const helpers = server.slice(server.indexOf('function safeWorkspacePath('), server.indexOf('function splitCommand('));
  const route = server.slice(server.indexOf('  if (method === "GET" && pathname === "/api/workspace/tree")'), server.indexOf('  if (method === "GET" && pathname === "/api/workspace/file")'));
  const run = vm.runInNewContext(`${helpers}\n(async url => { ${route} })`, {
    fs, path, WORKSPACE_DIR: root, method: 'GET', pathname: '/api/workspace/tree', res: {},
    cleanString: String, json: (_, status, body) => ({ status, body }),
  });
  const names = Array.from({ length: 302 }, (_, i) => `a${String(i).padStart(3, '0')} &%.txt`);
  for (const name of names) await fs.writeFile(path.join(root, name), '');
  await fs.mkdir(path.join(root, 'z'));
  const request = value => run(new URL(value, 'http://localhost'));
  assert.equal((await request('?path=../')).status, 400);
  const first = (await request('/')).body;
  assert.equal(first.entries.length, 300);
  assert.equal(first.entries[0].name, 'z');
  assert.equal(first.nextCursor, names[298]);
  assert.equal(first.total, 303);
  await fs.writeFile(path.join(root, '00.txt'), '');
  const last = (await request('?after=' + encodeURIComponent(first.nextCursor))).body;
  assert.deepEqual(Array.from(last.entries, entry => entry.name), names.slice(299));
  assert.equal(last.nextCursor, null);
  let more, release;
  const { ctx, $ } = fixture(async value => {
    const { status, body } = await request(value);
    assert.equal(status, 200);
    return body;
  }, undefined, { stubFolder: false });
  const files = $('#workspaceFiles');
  files.append = button => { more = button; };
  ctx.document.createElement = () => ({
    insertAdjacentHTML(_, html) { files.innerHTML += html; },
    remove() { more = null; },
  });
  await ctx.loadWorkspace('/');
  assert.match(more.textContent, /300 of 304/);
  await more.onclick();
  assert.equal(more, null);
  assert.match(files.innerHTML, /a301/);
  assert.equal($('#workspaceFolderSummary').textContent, '303 files · 1 folder');
  await ctx.loadWorkspace('/');
  const api = ctx.api;
  ctx.api = value => value.includes('&after=') ? new Promise(resolve => { release = () => resolve(api(value)); }) : api(value);
  const pending = more.onclick();
  await ctx.loadWorkspace('/z');
  release();
  await pending;
  assert.match(files.innerHTML, /empty-state/);
  assert.doesNotMatch(files.innerHTML, /a301/);
  await fs.unlink(path.join(root, first.nextCursor));
  assert.equal((await request('?after=' + encodeURIComponent(first.nextCursor))).status, 400);
});

test('the most recent folder read wins and refresh preserves the editor draft', async () => {
  let finishOld;
  const { ctx, $ } = fixture(async url => {
    if (url.endsWith('%2Fold')) return new Promise(resolve => { finishOld = resolve; });
    return { path: '/new', entries: [{ path: '/new/Notes.md', name: 'Notes.md', type: 'text-file' }] };
  }, undefined, { stubFolder: false });
  $('#workspaceEditor').value = 'Unsaved draft';
  const oldRead = ctx.loadWorkspace('/old');
  await ctx.loadWorkspace('/new');
  finishOld({ path: '/old', entries: [] });
  await oldRead;
  await ctx.refreshWorkspaceFiles();
  assert.equal(ctx.state.workspaceFolder, '/new');
  assert.equal($('#workspaceEditor').value, 'Unsaved draft');
  assert.match($('#workspaceFiles').innerHTML, /Notes\.md/);
});

test('a linked project changes the current folder listing without replacing drafts, searches or newer navigation', async () => {
  let calls=0;
  const { ctx, $ } = fixture(async () => {
    calls++;
    return { path:'/projects', entries:[{path:'/projects/Brief.md',name:'Brief.md',type:'text-file'}] };
  }, undefined, {stubFolder:false});
  let timer;
  ctx.setTimeout=fn=>{timer=fn;return 1;};
  ctx.state.workspaceFolder='/projects';
  ctx.state.activeView='room';
  $('#workspaceSearchClear').hidden=true;
  $('#workspaceEditor').value='Unsaved draft';
  ctx.refreshLinkedWorkspaceFiles(true);
  assert.equal(timer,undefined);
  ctx.state.activeView='workspace';
  ctx.refreshLinkedWorkspaceFiles();
  $('#workspaceSearchQuery').value='query';
  timer();assert.equal(calls,0);
  $('#workspaceSearchQuery').value='';
  ctx.refreshLinkedWorkspaceFiles();
  timer();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls,1);assert.match($('#workspaceFiles').innerHTML,/Brief\.md/);
  assert.equal($('#workspaceEditor').value,'Unsaved draft');
});

test('cancel keeps unsaved file content and prevents the replacement request', async () => {
  let calls = 0;
  const { ctx, $ } = fixture(async () => { calls++; return { path: '/one', content: 'saved' }; });
  await ctx.openWorkspaceFile('/one');
  $('#workspaceEditor').value = 'unsaved';
  $('#workspaceEditor').listeners.input();
  assert.equal($('#workspaceDraftStatus').textContent, 'Unsaved changes');
  await ctx.openWorkspaceFile('/two');
  assert.equal(calls, 1);
  assert.equal($('#workspaceEditor').value, 'unsaved');
  assert.equal($('#workspacePathInput').value, '/one');
});

test('save is enabled only for a changed draft and stays disabled during a disk conflict', async () => {
  const { ctx, $ } = fixture(async () => ({ path: '/one', content: 'saved', sha256: 'first' }));
  const save = $('[data-action="save-workspace-file"]');
  save.disabled = true;
  ctx.renderWorkspaceDraftStatus();
  assert.equal(save.disabled, true);
  await ctx.openWorkspaceFile('/one');
  assert.equal(save.disabled, true);
  $('#workspaceEditor').value = 'edited';
  $('#workspaceEditor').listeners.input();
  assert.equal(save.disabled, false);
  vm.runInContext('workspaceSaveConflict = true; renderWorkspaceDraftStatus()', ctx);
  assert.equal(save.disabled, true);
});

test('a late file read cannot overwrite text typed while it is loading', async () => {
  let resolve;
  const { ctx, $ } = fixture(() => new Promise(done => { resolve = done; }));
  const pending = ctx.openWorkspaceFile('/one');
  $('#workspaceEditor').value = 'new draft';
  $('#workspaceEditor').listeners.input();
  resolve({ path: '/one', content: 'old response' });
  await pending;
  assert.equal($('#workspaceEditor').value, 'new draft');
});

test('confirmed replacement clears standing only after a successful read', async () => {
  const { ctx, $ } = fixture(async path => {
    if (path.includes('missing')) throw new Error('Unavailable');
    return { path: '/two', content: 'replacement' };
  }, async () => true);
  $('#workspaceEditor').value = 'keep on failure';
  await ctx.openWorkspaceFile('/missing');
  assert.equal($('#workspaceEditor').value, 'keep on failure');
  await ctx.openWorkspaceFile('/two');
  assert.equal($('#workspaceEditor').value, 'replacement');
  assert.equal($('#workspaceDraftStatus').textContent, 'No unsaved changes');
});

test('approval retry writes the exact requested draft and retains newer edits as unsaved', async () => {
  const writes = [];
  let $;
  const ui = fixture(async (path, options) => {
    writes.push(JSON.parse(options.body));
    if (writes.length === 1) throw { body: { approvalRequired: true }, message: 'Approval required' };
    return { path: '/qa' };
  }, async () => { $('#workspaceEditor').value = 'newer'; return true; });
  const changes = [];
  ui.ctx.Event = Event;
  ui.ctx.dispatchEvent = event => changes.push(event.type);
  $ = ui.$;
  $('#workspacePathInput').value = '/qa';
  $('#workspaceEditor').value = 'original';
  await ui.ctx.saveWorkspaceFile();
  assert.deepEqual(changes, ['hexigrid:workspace-file-saved']);
  assert.deepEqual(writes, [{ path: '/qa', content: 'original', createOnly:true, approved: false }, { path: '/qa', content: 'original', createOnly:true, approved: true }]);
  assert.equal($('#workspaceEditor').value, 'newer');
  assert.equal($('#workspaceDraftStatus').textContent, 'Unsaved changes');
});
test('stale save carries the opened digest, preserves the draft and clears conflict only on reload',async()=>{
  const writes=[];let current='first';const ui=fixture(async(path,options)=>{
    if(!options) return {path:'/qa',content:current,sha256:current};
    writes.push(JSON.parse(options.body));throw {body:{code:'workspace_file_changed'},message:'File changed'};
  },async()=>true);
  await ui.ctx.openWorkspaceFile('/qa');ui.$('#workspaceEditor').value='owner draft';current='agent edit';
  await ui.ctx.saveWorkspaceFile();assert.equal(writes[0].expectedSha256,'first');
  assert.equal(ui.$('#workspaceEditor').value,'owner draft');assert.match(ui.$('#workspaceDraftStatus').textContent,/draft is kept/);
  await ui.ctx.openWorkspaceFile('/qa');assert.equal(ui.$('#workspaceEditor').value,'agent edit');assert.equal(ui.$('#workspaceDraftStatus').textContent,'No unsaved changes');
});

test('a delayed save cannot replace the version of another opened file', async () => {
  let finishSave;
  const writes = [];
  const ui = fixture(async (path, options) => {
    if (!options) return path.includes('second') ? { path: '/second', content: 'second', sha256: 'second-hash' } : { path: '/first', content: 'first', sha256: 'first-hash' };
    writes.push(JSON.parse(options.body));
    if (writes.length === 1) return new Promise(resolve => { finishSave = resolve; });
    return { path: '/second', sha256: 'second-updated' };
  }, async () => true);
  await ui.ctx.openWorkspaceFile('/first');
  ui.$('#workspaceEditor').value = 'saved first';
  const pending = ui.ctx.saveWorkspaceFile();
  await ui.ctx.openWorkspaceFile('/second');
  finishSave({ path: '/first', sha256: 'first-updated' });
  await pending;
  assert.equal(ui.$('#workspaceDraftStatus').textContent, 'No unsaved changes');
  ui.$('#workspaceEditor').value = 'saved second';
  await ui.ctx.saveWorkspaceFile();
  assert.equal(writes[1].expectedSha256, 'second-hash');
  assert.equal(writes[1].createOnly, undefined);
});

test('a delayed failed save cannot mark another opened file as conflicted', async () => {
  let failSave;
  const ui = fixture(async (path, options) => {
    if (!options) return { path: path.includes('second') ? '/second' : '/first', content: 'saved', sha256: 'hash' };
    return new Promise((_, reject) => { failSave = reject; });
  }, async () => true);
  await ui.ctx.openWorkspaceFile('/first');
  ui.$('#workspaceEditor').value = 'edited';
  const pending = ui.ctx.saveWorkspaceFile();
  await ui.ctx.openWorkspaceFile('/second');
  failSave({ body: { code: 'workspace_file_changed' }, message: 'First file changed' });
  await pending;
  assert.equal(ui.$('#workspaceDraftStatus').textContent, 'No unsaved changes');
});

test('a late save receipt cannot replace a newer read of the same file', async () => {
  let finishSave, reads = 0;
  const writes = [];
  const ui = fixture(async (path, options) => {
    if (!options) { reads++; return { path: '/same', content: `read-${reads}`, sha256: `hash-${reads}` }; }
    writes.push(JSON.parse(options.body));
    if (writes.length === 1) return new Promise(resolve => { finishSave = resolve; });
    return { path: '/same', sha256: 'latest' };
  }, async () => true);
  await ui.ctx.openWorkspaceFile('/same');
  ui.$('#workspaceEditor').value = 'first save';
  const pending = ui.ctx.saveWorkspaceFile();
  await ui.ctx.openWorkspaceFile('/same');
  finishSave({ path: '/same', sha256: 'old-receipt' });
  await pending;
  assert.equal(ui.$('#workspaceDraftStatus').textContent, 'No unsaved changes');
  ui.$('#workspaceEditor').value = 'next edit';
  await ui.ctx.saveWorkspaceFile();
  assert.equal(writes[1].expectedSha256, 'hash-2');
});

test('Workspace search opens the cited source line and adds a reviewed excerpt to chat without sending it', async () => {
  const requests = [];
  const excerpt = 'The approved workspace excerpt.';
  const ui = fixture(async (path, options) => {
    requests.push({ path, options });
    if (path === '/api/workspace/search') return { scannedFiles: 2, matches: [{ path: '/Research/brief.md', line: 12,
      excerptStart: 11, excerptEnd: 13, snippet: 'The approved workspace excerpt.', excerpt }] };
    if (path.startsWith('/api/workspace/file?')) return { path: '/Research/brief.md', content: Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join('\n'), sha256: 'source-hash' };
    throw new Error(`Unexpected request: ${path}`);
  });
  const views = [];
  const chat = await readFile(new URL('../public/chat-ui.js', import.meta.url), 'utf8');
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  ui.ctx.state.data = { rooms: [] };
  vm.runInContext(`const roomComposerProjects = new Map(), roomComposerFiles = new Map();
    ${app.match(/^function activeRoom\(\).*$/m)[0]}
    ${chat.slice(chat.indexOf('function rememberChatDraftProject('), chat.indexOf('async function moveRoomReply('))}`, ui.ctx);
  ui.ctx.showView = view => views.push(view);
  ui.$('#workspaceSearchQuery').value = 'approved phrase';
  await ui.ctx.searchWorkspace({ preventDefault() {} });
  assert.equal(JSON.parse(requests[0].options.body).query, 'approved phrase');
  assert.match(ui.$('#workspaceFiles').innerHTML, /Research\/brief\.md/);
  assert.match(ui.$('#workspaceSearchStatus').textContent, /1 matching excerpt in 2 files/);

  const result = { dataset: { workspaceSearchPath: '/Research/brief.md', line: '12' } };
  ui.$('#workspaceFiles').listeners.click({ target: { closest: selector => selector === '[data-workspace-search-path]' ? result : null } });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(ui.$('#workspacePathInput').value, '/Research/brief.md');
  assert.equal(ui.$('#workspaceEditor').selectionStart, 'line 1\nline 2\nline 3\nline 4\nline 5\nline 6\nline 7\nline 8\nline 9\nline 10\nline 11\n'.length);

  const attach = { dataset: { workspaceAttach: '/Research/brief.md', startLine: '11', endLine: '13', excerpt: encodeURIComponent(excerpt) } };
  ui.$('#chatInput').value = '  Review this draft  ';
  ui.$('#workspaceFiles').listeners.click({ target: { closest: selector => selector === '[data-workspace-attach]' ? attach : null } });
  assert.match(ui.notifications.at(-1)[0], /Open or create a chat/);
  assert.equal(ui.$('#chatInput').value, '  Review this draft  ');
  ui.ctx.state.data.rooms.push({ id: 'review', memoryProjectId: 'research' });
  ui.$('#workspaceFiles').listeners.click({ target: { closest: selector => selector === '[data-workspace-attach]' ? attach : null } });
  assert.deepEqual(views, ['room']);
  assert.equal(vm.runInContext("roomComposerProjects.get('review')", ui.ctx), 'research');
  assert.ok(ui.$('#chatInput').value.startsWith('  Review this draft  \n\n'));
  assert.match(ui.$('#chatInput').value, /Source: \/Research\/brief\.md:11-13/);
  assert.match(ui.$('#chatInput').value, /The approved workspace excerpt\./);
  assert.equal(ui.notifications.at(-1)[0], 'Added a text excerpt from /Research/brief.md:11-13 to the chat draft. Review it before sending.');
  assert.equal(requests.length, 2, 'only local search and file-read requests ran; no chat send request was made');
});

test('clearing a pending search re-enables Search and ignores its late result', async () => {
  let finish;
  const ui = fixture(async path => {
    if (path === '/api/workspace/search') return new Promise(resolve => { finish = resolve; });
    throw new Error(`Unexpected request: ${path}`);
  });
  ui.$('#workspaceSearchQuery').value = 'pending search';
  const pending = ui.ctx.searchWorkspace({ preventDefault() {} });
  const button = ui.$('#workspaceSearchForm button[type="submit"]');
  assert.equal(button.disabled, true);
  ui.$('#workspaceSearchClear').listeners.click();
  assert.equal(button.disabled, false);
  const restored = ui.$('#workspaceFiles').innerHTML;
  finish({ scannedFiles: 1, matches: [{ path: '/late', line: 1, snippet: 'stale' }] });
  await pending;
  assert.equal(ui.$('#workspaceFiles').innerHTML, restored);
  assert.equal(button.disabled, false);
});
