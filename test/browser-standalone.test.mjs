import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatedMemoryStore } from '../lib/dated-memory.mjs';
import vm from 'node:vm';
import { createHash, webcrypto } from 'node:crypto';
import * as taskOutputChecks from '../public/task-output-checks.mjs';
import * as evaluationFingerprints from '../public/evaluation-fingerprints.mjs';
import * as evaluationProfile from '../public/evaluation-profile.mjs';
import * as agentSkillSchema from '../lib/agent-skills.mjs';
import { createAgentSkill, listAgentSkills, reviseAgentSkill } from '../lib/agent-skills.mjs';
import { buildAgentSkillContext } from '../lib/agent-skill-context.mjs';
import * as agentProfileSync from '../public/agent-profile-sync.mjs';
import * as chatProfile from '../public/chat-profile.mjs';
import * as chatModes from '../public/chat-work-mode.mjs';

const read = (file) => readFile(new URL(`../public/${file}`, import.meta.url), 'utf8');
const readAndroid = (file) => readFile(new URL(`../mobile-android/${file}`, import.meta.url), 'utf8');
const baseContext = (extra = {}) => vm.createContext({
  window: {}, setTimeout, clearTimeout, crypto: webcrypto, TextEncoder, TextDecoder, Uint8Array, structuredClone,
  btoa: (value) => Buffer.from(value, 'binary').toString('base64'),
  atob: (value) => Buffer.from(value, 'base64').toString('binary'),
  URL, AbortSignal, AbortController, location: { origin: 'https://hexigrid.example', protocol: 'https:' },
  navigator: { onLine: true }, console, ...extra
});

test('Android restores its Google workspace with agents, chat history, and settings after PIN setup', async () => {
  await import('../public/browser-crypto.js');
  const subject = 'google-workspace-fixture';
  const password = 'public-disposable-QA-fixture-only';
  const preferences = new Map();
  const context = baseContext();
  let saved;
  let rollback;
  const workspaceSync = await import('../public/google-workspace-backup.mjs');
  const workspaceDocuments = await import('../public/workspace-documents.mjs');
  context.window = context;
  context.workspaceSync = workspaceSync;
  context.workspaceDocuments = workspaceDocuments;
  context.datedMemoryHistory = await import('../public/dated-memory-history.mjs');
  context.localMemoryFacts = await import('../public/local-memory-facts.mjs');
  context.workspaceMedia = await import('../public/workspace-media.mjs');
  context.workspaceAgentFiles = await import('../public/workspace-agent-files.mjs');
  context.dimensionFileModule = await import('../public/workspace-dimension-files.mjs');
  context.dimensions = await import('../public/standalone-dimensions.mjs');
  context.avatarBytes = await import('../public/avatar-model-bytes.mjs');
  context.HexiGridAndroidWorkspace = { request: async () => ({ entries: [] }) };
  context.HexiGridChatWorkMode = chatModes;
  context.HexiGridPreferences = { getItem: key => preferences.get(key), setItem: (key, value) => preferences.set(key, value) };
  context.HexiGridGoogle = { native: true, current: () => ({ uid: subject }), workspaceKey: async () => password };
  context.HexiGridBrowserVault = {
    status: async () => ({ configured: Boolean(saved), unlocked: Boolean(saved), pinProtected: Boolean(saved) }),
    hasLocalWorkspace: async () => true,
    setup: async (_key, value) => { saved = value; },
    read: () => structuredClone(saved),
    readDesktopFacts: state => context.datedMemoryHistory.readDatedMemoryBackup(state.privateFiles.files),
    replaceFromBackup: async (value, authorize) => {
      authorize(saved);
      rollback = saved;
      saved = { ...value, localRestoreVersion: 'fixture-restore' };
      return rollback;
    },
    writeProjection: async (apply, authorize) => { authorize(saved); saved = apply(saved); },
  };
  for (const source of ['browser-crypto.js', 'browser-providers.js', 'standalone-runtime.js']) {
    vm.runInContext((await read(source)).replaceAll("import('/google-workspace-backup.mjs')", 'Promise.resolve(workspaceSync)')
      .replaceAll("import('/dated-memory-history.mjs')", 'Promise.resolve(datedMemoryHistory)')
      .replaceAll("import('/local-memory-facts.mjs')", 'Promise.resolve(localMemoryFacts)')
      .replaceAll("import('/avatar-model-bytes.mjs')", 'Promise.resolve(avatarBytes)')
      .replaceAll("import('/workspace-media.mjs')", 'Promise.resolve(workspaceMedia)')
      .replaceAll("import('/workspace-agent-files.mjs')", 'Promise.resolve(workspaceAgentFiles)')
      .replaceAll("import('/workspace-dimension-files.mjs')", 'Promise.resolve(dimensionFileModule)')
      .replaceAll("import('/standalone-dimensions.mjs')", 'Promise.resolve(dimensions)')
      .replaceAll("import('/workspace-documents.mjs')", 'Promise.resolve(workspaceDocuments)'), context);
  }
  const request = (path, method, body) => context.HexiGridStandalone.request(path, { method, body: JSON.stringify(body) });
  await request('/api/auth/workspace', 'POST', {});
  await request('/api/auth/pin', 'PUT', { pin: '4821' });
  saved.settings.setupAcknowledged = true;
  assert.equal((await request('/api/bootstrap', 'GET')).settings.sync.canRestoreGoogleWorkspace, true);
  saved.workspaceDocuments = [{ path: 'dimensions/local/index.html', content: '<h1>Local project</h1>' }];
  assert.equal((await request('/api/bootstrap', 'GET')).settings.sync.canRestoreGoogleWorkspace, false);
  delete saved.workspaceDocuments;
  const snapshot = {
    backup: { format: 'hexigrid-local-data', version: 3 },
    settings: { auth: { googleSubject: subject, hash: 'ignore fixture hash' }, owner: { displayName: 'Fixture owner' }, workspaceTheme: 'parchment' },
    agents: [{ id: 'agent-fixture', name: 'Fixture agent' }],
    rooms: [{ id: 'room-fixture', agentIds: ['agent-fixture'], messages: [{ content: 'Fixture conversation' }] }],
    providers: [{ id: 'provider-fixture', name: 'Fixture provider', modelIds: ['fixture-model'], secret: 'discard this fixture secret' }],
    memories: [{ id: 'memory-fixture', text: 'Fixture memory' }],
    memoryProposals: [{ id: 'desktop-proposal-fixture', kind: 'correction', status: 'pending', agentId: 'agent-fixture' }],
  };
  const encrypt = value => globalThis.HexiGridBrowserCrypto.encryptWithPassphrase(value, password, 'google-workspace');
  const envelope = await encrypt(snapshot);
  const otherAccount = await encrypt({ ...snapshot, settings: { auth: { googleSubject: 'other-fixture' } } });
  const cloudFileId = 'fixture-workspace-file';
  const restore = (envelope, passphrase = password) => request('/api/backup/import', 'POST', {
    googleWorkspace: true, googleWorkspaceFileId: cloudFileId, passphrase, envelope,
  });
  await assert.rejects(restore(otherAccount), { status: 403 });
  await assert.rejects(restore(envelope, 'incorrect fixture password'), error => error.body?.code === 'GOOGLE_WORKSPACE_PASSWORD');
  assert.equal(saved.agents.length, 0);
  const { state, workspaceRecordBase } = await restore(envelope);
  assert.equal(workspaceRecordBase['preference:theme'], 'parchment');
  assert.equal(workspaceRecordBase['preference:display-name'], 'Fixture owner');
  assert.doesNotMatch(JSON.stringify(workspaceRecordBase), /discard this fixture secret|ignore fixture hash/);
  assert.equal(state.agents[0].name, 'Fixture agent');
  assert.equal(state.rooms[0].messages[0].content, 'Fixture conversation');
  assert.equal(state.settings.owner.displayName, 'Fixture owner');
  assert.equal(state.settings.workspaceTheme, 'parchment');
  assert.equal(state.settings.setupAcknowledged, true);
  assert.equal(state.settings.auth.hash, undefined);
  assert.equal(state.providers[0].kind, 'browser-cloud');
  assert.equal(state.providers[0].hasKey, false);
  assert.equal(state.memories[0].text, 'Fixture memory');
  assert.equal(rollback.agents.length, 0);
  const avatarRoute = '/api/agents/agent-fixture/avatar-model';
  const glb = Buffer.alloc(24);
  glb.write('glTF'); glb.writeUInt32LE(2, 4); glb.writeUInt32LE(24, 8);
  glb.writeUInt32LE(4, 12); glb.write('JSON', 16); glb.write('{}  ', 20);
  const added = await request(avatarRoute, 'POST', { modelData: 'data:model/gltf-binary;base64,' + glb.toString('base64') });
  assert.match(added.agent.avatarModel.url, /^vault-media:/);
  const avatarKey = 'avatar:agent-fixture';
  const avatar = (await request('/api/workspace-sync/records', 'GET')).records[avatarKey];
  const readData = () => context.HexiGridStandalone.request('/api/workspace-sync/media', { method: 'POST',
    headers: { 'x-hexigrid-agent-sync-subject': subject }, body: JSON.stringify({ key: avatarKey, record: avatar }) });
  assert.equal((await readData()).data, glb.toString('base64'));
  await assert.rejects(request(avatarRoute, 'DELETE', {}), { status: 409 });
  await request(avatarRoute, 'DELETE', { approved: true });
  assert.equal(saved.privateFiles.files.filter(file => file.area === 'media').length, 0);
  // Resume the independent revision fixture from its original restored profile.
  saved.agents = structuredClone(snapshot.agents);
  const sha256 = 'b'.repeat(64);
  const file = { area: 'media', path: 'fixture.png', size: 3, sha256, data: 'AQID' };
  saved.media = [{ id: 'image-fixture', type: 'image', mimeType: 'image/png', filename: file.path, size: 3 }];
  saved.privateFiles = { files: [file] };
  const gallery = (await request('/api/bootstrap', 'GET')).media;
  assert.equal(gallery[0].url, `vault-media:image-fixture/${sha256}`);
  assert.equal(gallery[0].data, undefined);
  delete saved.privateFiles;
  saved.media = [];
  const local = () => request('/api/workspace-sync', 'GET');
  const plan = async (file = cloudFileId) => workspaceSync.googleWorkspaceChange({ ...await local(), cloudFileId: file });
  assert.equal(await plan(), 'in-sync');
  assert.equal(await plan('fixture-other-head'), 'download');
  saved.activity.push({ detail: 'Fixture activity may change without syncing workspace content.' });
  assert.equal(await plan(), 'in-sync');
  await assert.rejects(restore(envelope), { status: 409 });
  await assert.rejects(request('/api/backup/export', 'POST', { googleWorkspace: true, passphrase: password }), { status: 403 });
  const backup = await request('/api/backup/export', 'POST', { googleWorkspace: true, approved: true, passphrase: password });
  const portable = await globalThis.HexiGridBrowserCrypto.decryptWithPassphrase(backup.envelope, password, 'google-workspace');
  assert.equal(portable.settings.auth.googleSubject, subject);
  assert.equal(portable.providers[0].secret, '');
  assert.deepEqual(portable.agents, snapshot.agents);
  assert.deepEqual(portable.desktopMemoryProposals, snapshot.memoryProposals);
  assert.deepEqual(portable.memoryProposals, []);
  assert.equal(portable.googleWorkspaceSync, undefined);

  // A local edit made while Drive is uploading remains dirty after publication.
  saved.agents[0].name = 'Fixture agent edited offline';
  assert.equal(await plan(), 'upload');
  assert.equal(await plan('fixture-other-head'), 'conflict');
  await assert.rejects(request('/api/workspace-sync', 'PUT', {
    fileId: 'fixture-uploaded-file', fingerprint: backup.fingerprint, expectedFileId: 'fixture-stale-file',
  }), { status: 409 });
  await request('/api/workspace-sync', 'PUT', {
    fileId: 'fixture-uploaded-file', fingerprint: backup.fingerprint, expectedFileId: cloudFileId,
  });
  assert.equal(await plan('fixture-uploaded-file'), 'upload');
  assert.equal(saved.agents[0].name, 'Fixture agent edited offline');

  const records = await request('/api/workspace-sync/records', 'GET');
  const key = 'message:room-fixture:msg-from-desktop';
  const after = { id: 'msg-from-desktop', role: 'user', content: 'Fixture from desktop', createdAt: '2026-12-03T12:00:00.000Z' };
  saved.rooms[0].messages[0] = { id: 'msg-on-phone', role: 'user', content: 'Fixture phone data', createdAt: '2026-12-03T12:01:00.000Z', attachmentRef: 'device-only' };
  const providerKey = 'provider:provider-secondary';
  const provider = { id: 'provider-secondary', name: 'Fixture cloud provider', baseUrl: 'https://api.example.test/v1',
    apiStyle: 'openai-chat', modelIds: ['fixture-model'], capabilities: ['chat'], maxOutputTokens: 2_000 };
  const edits = { expectedFileId: null, fileId: 'fixture-compact-file', changes: [
    { key, before: null, after },
    { key: 'preference:theme', before: records.records['preference:theme'], after: 'ember-dark' },
    { key: providerKey, before: null, after: provider },
    { key: 'document:notes/fixture.md', before: null, after: { path: 'Notes/Fixture.md', content: 'Desktop file' } },
  ] };
  const updated = await request('/api/workspace-sync/records', 'PUT', edits);
  assert.equal(updated.fileId, edits.fileId);
  const latest = await request('/api/workspace-sync/records', 'GET');
  assert.equal(latest.fileId, edits.fileId);
  assert.deepEqual(JSON.parse(JSON.stringify(latest.records[key])), after);
  assert.deepEqual(JSON.parse(JSON.stringify(latest.records[providerKey])), provider);
  const subsequent = await request('/api/bootstrap', 'GET');
  assert.equal(subsequent.settings.workspaceTheme, 'ember-dark');
  const stagedProvider = subsequent.providers.find(item => item.id === provider.id);
  assert.equal(stagedProvider.enabled, false);
  assert.equal(stagedProvider.hasKey, false);
  assert.equal(stagedProvider.requiresLocalApproval, true);
  assert.equal(saved.rooms[0].messages[1].attachmentRef, 'device-only');
  assert.equal(records.records[key], undefined);
  await assert.rejects(request('/api/workspace-sync/records', 'PUT', edits), { status: 409 });
  // The same encrypted documents must remain accessible without a native phone file picker.
  delete context.HexiGridAndroidWorkspace;
  assert.equal((await request('/api/workspace/tree', 'GET')).entries[0].path, '/Notes');
  const search = await request('/api/workspace/search', 'POST', { query: 'desktop FILE' });
  assert.equal(search.matches[0].citation, '/Notes/Fixture.md:1-1');
  assert.equal(search.matches[0].excerpt, '1: Desktop file');
  await assert.rejects(request('/api/workspace/search', 'POST', { query: 'x' }), { status: 400 });
  assert.equal((await request('/api/workspace/tree?path=/Notes', 'GET')).entries[0].path, '/Notes/Fixture.md');
  const document = await request('/api/workspace/file?path=/Notes/Fixture.md', 'GET');
  assert.equal(document.content, 'Desktop file');
  saved.settings.workMode = 'setup';
  await assert.rejects(request('/api/workspace/file', 'PUT', { path: document.path, content: 'Stale', expectedSha256: 'stale' }), { status: 409 });
  await request('/api/workspace/file', 'PUT', { path: document.path, content: 'Phone edit', expectedSha256: document.sha256 });
  assert.equal((await request('/api/workspace-sync/records', 'GET')).records['document:notes/fixture.md'].content, 'Phone edit');
  const factId = 'memory-11111111-1111-4111-8111-111111111111';
  const lineageId = 'lineage-11111111-1111-4111-8111-111111111111';
  await context.localMemoryFacts.localFactRequest({ url: new URL('https://hexigrid.example/api/agents/agent-fixture/memory-commit'),
    method: 'POST', options: { body: JSON.stringify({ id: factId, operation: 'create', text: 'The telescope uses a brass ring.', approved: true }) },
    state: saved, createLineage: agentId => ({ id: lineageId, activityState: 'active', activeAgentId: agentId }),
    writeMemory: (apply, authorize) => { authorize(saved); saved = apply(saved); },
  });
  const memoryKey = `dated-memory:${lineageId}`;
  const projected = JSON.parse(JSON.stringify((await request('/api/workspace-sync/records', 'GET')).records[memoryKey]));
  assert.equal(projected.length, 1);
  assert.equal(saved.memoryFacts.length, 0);
  const revised = await context.datedMemoryHistory.reviseDatedMemoryBackup(saved.privateFiles.files, { lineageId, id: factId,
    agentId: 'agent-fixture', operation: 'revise', expectedRevision: 0, why: 'Checked the assembly notes.', changes: { text: 'The telescope uses a steel ring.' } });
  const history = await context.datedMemoryHistory.datedMemoryBackupHistory([...saved.privateFiles.files.filter(file => file.path !== revised.file.path), revised.file], lineageId);
  await request('/api/workspace-sync/records', 'PUT', { expectedFileId: latest.fileId, fileId: 'fixture-dated-memory-edit',
    changes: [{ key: memoryKey, before: projected, after: history }] });
  const received = (await request('/api/workspace-sync/records', 'GET')).records[memoryKey];
  assert.deepEqual(JSON.parse(JSON.stringify(received)), history);
  const [savedFact] = await context.datedMemoryHistory.readDatedMemoryBackup(saved.privateFiles.files);
  assert.equal(savedFact.text, 'The telescope uses a steel ring.');
  await assert.rejects(request('/api/workspace-sync/records', 'PUT', { expectedFileId: 'fixture-dated-memory-edit', fileId: 'fixture-stale-memory-edit',
    changes: [{ key: memoryKey, before: history, after: projected }] }), { status: 409 });

  await checkSyncedAssets(context, request, subject, lineageId);
  await checkDelayedHistory(context, request, () => saved, subject, password);
  saved.agents[0].continuityLineage.activityState = 'retired';
  assert.equal((await request('/api/media/linked?agentId=agent-fixture', 'GET')).items.length, 0);
  assert.ok(!(await request('/api/dimensions/shelf', 'GET')).projects.some(row => row.agent));
});

async function checkDelayedHistory(context, request, workspace, subject, password) {
  const root = await mkdtemp(path.join(tmpdir(), 'hexigrid-history-arrival-'));
  try {
    const store = new DatedMemoryStore({ root });
    const agentId = 'agent-delayed', lineageId = 'lineage-' + webcrypto.randomUUID();
    const key = 'dated-memory:' + lineageId;
    const endpoint = '/api/workspace-sync/records';
    const before = await request(endpoint, 'GET');
    for (let i = 0; i < 71; i++) await store.append({ lineageId, agentId,
      text: 'Observation ' + i, createdAt: new Date(Date.UTC(2026, 9, 1, 0, i)).toISOString() });
    const { sealGoogleWorkspaceRecords, openGoogleWorkspaceRecords, synchronizeGoogleWorkspaceRecords } = context.workspaceSync;
    const records = { ...before.records, [key]: await store.readSyncHistory(lineageId) };
    const envelope = await sealGoogleWorkspaceRecords({ subject, baseFileId: before.fileId, records }, password);
    const head = { ...await openGoogleWorkspaceRecords({ subject, envelope }, password), fileId: 'delayed-history-revision' };
    const sync = () => synchronizeGoogleWorkspaceRecords({
      local: { read: () => request(endpoint, 'GET'), commit: update => request(endpoint, 'PUT', update) },
      cloud: { head: async () => head, read: async () => before.records }
    });
    assert.equal((await sync()).awaitingProfile, 1);
    assert.equal((await request(endpoint, 'GET')).fileId, head.fileId);
    workspace().agents.push({ id: agentId, name: 'Delayed agent', continuityLineage: {
      id: lineageId, activeAgentId: agentId, activityState: 'active' } });
    assert.deepEqual(await sync(), { status: 'synced' });
    const desktopFacts = await context.HexiGridBrowserVault.readDesktopFacts(workspace());
    const map = await context.localMemoryFacts.localFactRequest({ state: workspace(), method: 'GET', desktopFacts,
      url: new URL('https://hexigrid.example/api/agents/' + agentId + '/memory-facts?view=map&depth=0&standing=all') });
    assert.equal(map.facts.length, 71);
    assert.equal((await sync()).status, 'in-sync');
    // A history erased down to its last entry has a log and cannot be reimported.
    const empty = await context.datedMemoryHistory.datedMemoryBackupFile({
      ...context.datedMemoryHistory.datedMemoryHistoryLogs(lineageId, records[key])[0], entries: [] });
    workspace().privateFiles.files = workspace().privateFiles.files.map(file => file.path === empty.path ? empty : file);
    assert.equal((await sync()).datedMemoryConflicts, 1);
    assert.equal((await request(endpoint, 'GET')).records[key], undefined);
    delete workspace().googleWorkspaceRecords;
    assert.equal((await sync()).datedMemoryConflicts, 1);
    assert.equal((await request(endpoint, 'GET')).records[key], undefined);
  } finally { await rm(root, { recursive: true, force: true }); }
}

async function checkSyncedAssets(context, request, subject, lineageId) {
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const asset = { path: 'dimensions/telescope/cover.png', size: bytes.length, sha256 };
  const file = { ...asset, path: `agent-files/${lineageId}/0123456789abcdef0123/${sha256}/lens.png` };
  const linkedMedia = { kind: 'media', id: 'memory-22222222-2222-4222-8222-222222222222', agentId: 'agent-fixture',
    lineageId, sourceId: 'signed-record', title: 'Lens', text: 'Telescope lens', createdAt: '2026-12-05T00:00:00.000Z',
    revision: 0, related: [], contextScope: null, file: file.path };
  const landing = { path: 'dimensions/telescope/index.html', content: '<img src="cover.png"><script src="./view.js"></script>' };
  const script = { path: 'dimensions/telescope/view.js', content: 'document.title = "Lens";' };
  const projectBytes = Buffer.from('<h1>Synced telescope optics</h1>');
  const digest = createHash('sha256').update(projectBytes).digest('hex');
  const entry = { path: `agent-files/${lineageId}/0123456789abcdef0123/${digest}/Optics.html`,
    sha256: digest, size: projectBytes.length };
  const { normalizeEntry, linkBackupEvent } = context.datedMemoryHistory;
  const memoryKey = 'dated-memory:' + lineageId;
  const before = (await request('/api/workspace-sync/records', 'GET')).records[memoryKey];
  const now = before.at(-1).createdAt;
  const event = normalizeEntry({ agentId: 'agent-fixture', text: 'Optics',
    id: 'memory-33333333-3333-4333-8333-333333333333', metadata: { linkedProfile: {
      title: 'Optics', kind: 'project', files: [entry.path, file.path] } } },
    { lineageId, date: now.slice(0, 10), now });
  const after = [...before, await linkBackupEvent(event, before.length + 1, before.at(-1).audit.hash)];
  const transfer = { expectedFileId: 'fixture-dated-memory-edit', fileId: 'fixture-assets-edit',
    mediaData: { [sha256]: bytes.toString('base64'), [digest]: projectBytes.toString('base64') }, changes: [
      { key: 'dimension-file:' + asset.path, before: null, after: asset },
      { key: 'document:' + landing.path, before: null, after: landing },
      { key: 'document:' + script.path, before: null, after: script },
      { key: 'agent-file:' + file.path, before: null, after: file },
      { key: 'agent-file:' + entry.path, before: null, after: entry },
      { key: memoryKey, before, after },
      { key: 'linked-media:' + linkedMedia.id, before: null, after: linkedMedia },
    ] };
  const commit = workspaceChanges => context.HexiGridStandalone.request('/api/workspace-sync/records',
    { method: 'PUT', workspaceChanges });
  await assert.rejects(commit({ ...transfer, mediaData: { [sha256]: [] } }), { status: 400 });
  const sent = structuredClone(transfer);
  const saving = commit(sent);
  sent.changes.length = 0;
  sent.mediaData[sha256] = '';
  await saving;
  const synced = await request('/api/workspace-sync/records', 'GET');
  assert.equal((await request('/api/workspace-sync', 'GET')).recordsFileId, transfer.fileId);
  for (const { key, after } of transfer.changes) assert.deepEqual(JSON.parse(JSON.stringify(synced.records[key])), after);
  for (const key of ['dimension-file:' + asset.path, 'agent-file:' + file.path]) {
    const response = await context.HexiGridStandalone.request('/api/workspace-sync/media', { method: 'POST',
      headers: { 'x-hexigrid-agent-sync-subject': subject }, body: JSON.stringify({ key, record: synced.records[key] }) });
    assert.equal(response.data, bytes.toString('base64'));
  }
  assert.equal((await request('/api/media/linked?agentId=agent-fixture', 'GET')).items[0].file, file.path);
  const { projects } = await request('/api/dimensions/shelf', 'GET');
  assert.ok(projects.some(row => row.project === 'telescope' && row.landing));
  const project = projects.find(row => row.title === 'Optics');
  assert.equal(project.landing, true);
  assert.ok(project.project.startsWith('linked-agent-projects/agent-'));
  const linked = await request('/api/dimensions/list?project=' + project.project, 'GET');
  assert.equal(linked.entries.find(row => row.name === 'lens.png').agentId, 'agent-fixture');
  const source = await request('/api/dimensions/source?project=' + project.project + '&file=index.html', 'GET');
  assert.equal(source.text, projectBytes.toString());
  await assert.rejects(request('/api/workspace/file', 'PUT', { path: entry.path, content: 'Overwrite', createOnly: true }), { status: 403 });
  const { srcdoc: html } = await request('/api/dimensions/preview?project=telescope', 'POST', {});
  assert.ok(html.includes('data:image/png;base64,' + bytes.toString('base64')));
  assert.ok(html.includes('data:text/javascript,'));
  assert.ok(html.includes("default-src 'none'"));
  assert.equal((await request('/api/dimensions/source?project=telescope&file=view.js', 'GET')).text, script.content);
  assert.equal((await request('/api/dimensions/cover?project=telescope&file=cover.png', 'POST', {})).url,
    'data:image/png;base64,' + bytes.toString('base64'));
  await assert.rejects(request('/api/dimensions/source?project=telescope&file=../../Notes/Fixture.md', 'GET'), { status: 404 });
  await assert.rejects(request('/api/workspace-sync/records', 'PUT', { ...transfer, expectedFileId: transfer.fileId,
    fileId: 'fixture-repeat-edit', changes: [transfer.changes[0], transfer.changes[0]] }), { status: 400 });
  const edited = Buffer.from('another binary asset');
  const changed = { ...asset, size: edited.length, sha256: createHash('sha256').update(edited).digest('hex') };
  await assert.rejects(request('/api/workspace-sync/records', 'PUT', { ...transfer, expectedFileId: transfer.fileId,
    fileId: 'fixture-stale-edit', mediaData: { [changed.sha256]: edited.toString('base64') },
    changes: [{ ...transfer.changes[0], after: changed }] }), { status: 409 });
  assert.equal((await request('/api/workspace-sync/records', 'GET')).records['dimension-file:' + asset.path].sha256, sha256);
}

test('standalone chat mode changes apply to the whole conversation', async () => {
  let saved;
  const context = baseContext();
  context.window = context;
  context.HexiGridChatWorkMode = chatModes;
  context.HexiGridBrowserVault = {
    setup: async (_password, state) => { saved = structuredClone(state); },
    read: () => structuredClone(saved),
    write: async state => { saved = structuredClone(state); },
    writeProjection: async project => { saved = project(structuredClone(saved)); }
  };
  vm.runInContext(await read('browser-providers.js'), context);
  vm.runInContext(await read('standalone-runtime.js'), context);
  const request = (url, method, body) => context.HexiGridStandalone.request(url, { method, body: JSON.stringify(body) });
  await request('/api/auth/setup', 'POST', { password: 'public-disposable-QA-fixture-only' });
  await request('/api/settings', 'PATCH', { workMode: 'build' });
  const { agent: first } = await request('/api/agents', 'POST', { name: 'QA first agent by Codex' });
  const desktopOnly = error => error.status === 409 && error.body.platformUnavailable === true && /desktop app/.test(error.message);
  await assert.rejects(request('/api/settings', 'PATCH', { subagents: { enabled: true } }), desktopOnly);
  await assert.rejects(request('/api/agents', 'POST', { name: 'Unavailable', autonomyEnabled: true }), desktopOnly);
  await assert.rejects(request('/api/agents/' + first.id, 'PATCH', { name: 'Uncommitted', autonomyEnabled: true }), desktopOnly);
  assert.equal((await request('/api/bootstrap', 'GET')).agents.find(item => item.id === first.id).name, first.name);
  const { agent: second } = await request('/api/agents', 'POST', { name: 'QA second agent by Codex' });
  const { room } = await request('/api/rooms', 'POST', { name: 'QA mode isolation by Codex', agentIds: [first.id, second.id] });
  const { room: otherRoom } = await request('/api/rooms', 'POST', { name: 'QA other chat by Codex', agentIds: [first.id] });
  const route = `/api/rooms/${room.id}/work-mode`;
  await request(route, 'PATCH', { mode: 'research', expectedMode: 'converse' });
  await assert.rejects(request(route, 'PATCH', { mode: 'watch', expectedMode: 'build' }), { status: 409 });
  await request('/api/settings', 'PATCH', { workMode: 'plan' });
  const { rooms } = await request('/api/rooms', 'GET');
  const savedRoom = rooms.find(item => item.id === room.id);
  assert.equal(chatModes.chatWorkMode(savedRoom), 'research');
  assert.deepEqual(savedRoom.agentIds, [first.id, second.id]);
  assert.equal(chatModes.chatWorkMode(rooms.find(item => item.id === otherRoom.id)), 'converse');
  assert.equal(saved.settings.workMode, 'plan');
});

test('Android chat prepares facts from the current saved project and rejects an outdated turn', async () => {
  const context = baseContext();
  context.window = context;
  context.HexiGridChatWorkMode = chatModes;
  let saved;
  context.HexiGridAndroidOwnerMemory = {
    request: async () => null,
    normalizeRoomProject: async value => value,
    roomFactContext: async (_state, _agent, room, query) => `${room.memoryProjectId} · ${query}`
  };
  context.HexiGridBrowserVault = {
    setup: async (_password, state) => { saved = structuredClone(state); },
    read: () => structuredClone(saved),
    writeProjection: async project => { saved = project(structuredClone(saved)); },
    write: async state => { saved = structuredClone(state); }
  };
  vm.runInContext(await read('browser-providers.js'), context);
  vm.runInContext(await read('standalone-runtime.js'), context);
  const request = (url, method, body) => context.HexiGridStandalone.request(url, { method, body: JSON.stringify(body) });
  await request('/api/auth/setup', 'POST', { password: 'public-disposable-QA-fixture-only' });
  await request('/api/settings', 'PATCH', { workMode: 'build' });
  const { agent } = await request('/api/agents', 'POST', { name: 'QA memory agent by Codex' });
  const { room } = await request('/api/rooms', 'POST', { name: 'QA memory chat by Codex', agentIds: [agent.id] });
  const roomPath = `/api/rooms/${room.id}`;
  await request(roomPath + '/work-mode', 'PATCH', { mode: 'build', expectedMode: 'converse' });
  await request(roomPath, 'PATCH', { memoryProjectId: 'Telescope', expectedMemoryProjectId: null });
  const { ownerMessageId } = await request(`${roomPath}/messages/user`, 'POST', {
    content: 'Check the telescope bolts.', agentIds: [agent.id], expectedMemoryProjectId: 'Telescope'
  });
  const memoryPath = `/api/agents/${agent.id}/memory-turn-context`;
  const payload = { roomId: room.id, parentMessageId: ownerMessageId };
  assert.equal((await request(memoryPath, 'POST', payload)).memoryContext.text, 'Telescope · Check the telescope bolts.');
  await request(roomPath, 'PATCH', { memoryProjectId: 'Other', expectedMemoryProjectId: 'Telescope' });
  await assert.rejects(request(memoryPath, 'POST', payload), { status: 409 });
  await assert.rejects(request(`${roomPath}/messages/user`, 'POST', {
    content: 'Stale draft', agentIds: [agent.id], expectedMemoryProjectId: 'Telescope'
  }), { status: 409 });
});

test('Google identity never hides the passcode needed to unlock a standalone browser vault', async () => {
  const makeDocument = () => {
    const elements = new Map();
    const element = (id) => {
      if (!elements.has(id)) {
        const classes = new Set();
        elements.set(id, { classList: {
          add: (name) => classes.add(name), remove: (name) => classes.delete(name),
          toggle: (name, force) => { if (force) classes.add(name); else classes.delete(name); },
          contains: (name) => classes.has(name)
        }, addEventListener: () => {}, textContent: '', autocomplete: '' });
      }
      return elements.get(id);
    };
    return { querySelector: element, body: element('body'), element };
  };
  for (const standalone of [true, false]) {
    const document = makeDocument();
    const context = baseContext({ document, isStandaloneBrowser: () => standalone,
      api: async () => ({ configured: true, authenticated: false, googleLinked: true, localPasscode: false }),
      state: { data: null }, refresh: async () => {}, notify: () => {} });
    context.window = context;
    vm.runInContext(await read('auth-ui.js'), context);
    await context.checkWorkspaceAuth();
    assert.equal(document.element('#authGate').classList.contains('hidden'), false);
    assert.equal(document.element('#authForm').classList.contains('hidden'), !standalone);
    if (!standalone) assert.match(document.element('#authCopy').textContent, /Continue with the Google account linked to this HexiGrid workspace/);
  }
});

test('Android standalone workspace opens without waiting for the optional Companion', async () => {
  let saved; let unlocked = false;
  let companionReads = 0;
  const vault = {
    status: async () => ({ configured: Boolean(saved), unlocked }),
    setup: async (_passcode, state) => { saved = structuredClone(state); unlocked = true; },
    read: () => structuredClone(saved),
    write: async state => { saved = structuredClone(state); }
  };
  const context = baseContext(); context.window = context;
  context.HexiGridBrowserVault = vault;
  context.HexiGridAndroidProviderHttp = {};
  context.HexiGridAndroidAgentLink = { connections: async () => { companionReads++; throw new Error('Companion vault unavailable'); } };
  vm.runInContext(await read('browser-providers.js'), context);
  vm.runInContext(await read('standalone-runtime.js'), context);
  await context.HexiGridStandalone.request('/api/auth/setup', { method: 'POST', body: JSON.stringify({ password: 'synthetic-only' }) });

  const snapshot = await context.HexiGridStandalone.request('/api/bootstrap');
  assert.equal(snapshot.security.localStateEncryption, 'browser-passcode-aes-256-gcm');
  assert.equal(Array.isArray(snapshot.agentLinks), true);
  assert.equal(snapshot.agentLinks.length, 0);
  assert.equal(companionReads, 0);
  saved.agents.push({id:'saved',name:'Saved',transport:'browser'});
  context.HexiGridAndroidAgentLink.connectionSummaries = async state => [{id:'link', agentId:state.agents.at(-1).id}];
  assert.equal((await context.HexiGridStandalone.request('/api/bootstrap')).agentLinks[0].agentId, 'saved');
  assert.equal(companionReads, 0);
  context.HexiGridAndroidAgentLink.connectionSummaries = async () => { throw new Error('Storage unavailable'); };
  assert.equal((await context.HexiGridStandalone.request('/api/bootstrap')).agentLinks.length, 0);
});

test('Android PIN unlock uses the protected device key and Lock preserves the signed-in account', async () => {
  const context = baseContext({ navigator: { onLine: false } });
  context.window = context;
  const account = { uid: 'fixture-google-owner' };
  let current = account;
  let configured = false, unlocked = false;
  const pin = '0342';
  const key = 'fixture-device-key-stored-in-keystore';
  context.HexiGridGoogle = { native: true, current: () => current, workspaceKey: async enteredPin => {
    if (enteredPin !== pin) throw new Error('That PIN is not correct.');
    return key;
  } };
  context.HexiGridBrowserVault = {
    status: async () => ({ configured, unlocked, pinProtected: configured }),
    async setup(value, _state, options) { assert.equal(value, key); assert.equal(options.pinProtected, true); configured = unlocked = true; },
    async unlock(value) { assert.equal(value, key); unlocked = true; },
    lock() { unlocked = false; },
  };
  vm.runInContext(await read('standalone-runtime.js'), context);
  const request = (route, method, body) => context.HexiGridStandalone.request(`/api/auth/${route}`, { method, body: JSON.stringify(body) });
  await assert.rejects(request('pin', 'PUT', { pin: '342' }), { status: 400 });
  await request('pin', 'PUT', { pin });
  await request('lock', 'POST');
  assert.equal((await request('status')).authenticated, false);
  assert.equal(context.HexiGridGoogle.current(), account);
  await assert.rejects(request('login', 'POST', { password: pin }), { status: 423 });
  await assert.rejects(request('pin', 'POST', { pin: '0341' }), /PIN is not correct/);
  await request('pin', 'POST', { pin });
  assert.equal((await request('status')).authenticated, true);
  await request('logout', 'POST');
  current = null;
  await assert.rejects(request('pin', 'POST', { pin }), { status: 401 });
});

test('an Android Chat profile draft saves only the reviewed fields for its own current agent', async () => {
  let saved;
  const context = baseContext({ document: { addEventListener() {}, querySelector: () => null }, escapeHtml: String });
  context.window = context;
  context.HexiGridChatProfile = chatProfile;
  context.HexiGridBrowserVault = {
    setup: async (_passcode, state) => { saved = structuredClone(state); },
    read: () => structuredClone(saved),
    write: async state => { saved = structuredClone(state); },
    writeProjection: async (project, authorize) => { authorize(saved); saved = project(structuredClone(saved)); },
  };
  for (const file of ['browser-providers.js', 'standalone-runtime.js', 'chat-ui.js']) vm.runInContext(await read(file), context);
  const request = (url, method, body) => context.HexiGridStandalone.request(url, { method, body: JSON.stringify(body) });
  await request('/api/auth/setup', 'POST', { password: 'public-disposable-QA-fixture-only' });
  const { agent } = await request('/api/agents', 'POST', { name: 'QA agent', personality: 'Original' });
  const { room } = await request('/api/rooms', 'POST', { name: 'QA chat', agentIds: [agent.id] });
  const route = `/api/agents/${agent.id}/profile-draft`;
  const message = { id: 'msg-proposal', agentId: agent.id, role: 'agent', content: 'I can suggest a change.\n[[profile:edit {"personality":"Warm and patient"}]]' };
  saved.rooms[0].messages.push(message);
  const action = context.HexiGridChatActions.chatProfileAction;
  const parsed = action(message, agent, room);
  assert.equal(parsed.content, 'I can suggest a change.');
  assert.match(parsed.button, /Review agent profile/);
  assert.equal(action({ ...message, role: 'user' }, agent, room).draft, undefined);
  const voiceRequest = { role: 'user', content: 'Could we work on how your voice sounds when we talk? I want to hear some different options.' };
  assert.match(action(voiceRequest, null, room).button, /agent-voice-from-chat/);
  assert.match(action({ role: 'user', content: 'Can you clone my voice for this agent?' }, null, room).button, /data-custom-voice/);
  assert.match(action({ ...message, content: 'Here are the steps.\n[[profile:custom-voice]]' }, agent, room).button, /Create a custom voice/);
  assert.equal(action(voiceRequest, null, { ...room, agentIds: [agent.id, 'another-agent'] }).button, '');
  assert.equal(action({ role: 'user', content: 'I liked your voice in that call.' }, null, room).button, '');
  assert.equal(action({ ...message, content: '[[profile:edit {"voiceProfile":{}}]]' }, agent, room).draft, undefined);
  const draft = { roomId: room.id, messageId: message.id, revision: agent.updatedAt, changes: { personality: 'Friendly and direct' } };
  await assert.rejects(request(route, 'PATCH', draft), { status: 409 });
  await assert.rejects(request(route, 'PATCH', { ...draft, approved: true, changes: { name: 'Different' } }), { status: 400 });
  // Owner-confirmed edits do not grant agents write access in Plan.
  saved.rooms[0].workMode = 'plan';
  await assert.rejects(request(route, 'PATCH', draft), { status: 409 });
  await request(route, 'PATCH', { ...draft, approved: true });
  assert.equal(saved.rooms[0].workMode, 'plan');
  assert.equal(saved.agents[0].personality, 'Friendly and direct');
  assert.equal(saved.agents[0].name, 'QA agent');
  assert.equal(saved.receipts.at(-1).action, 'agent:profile-draft');
  await assert.rejects(request(route, 'PATCH', { ...draft, approved: true, revision: 'stale' }), { status: 409 });
});

test('standalone owner workspace writes and draft copies require approval in Plan', async () => {
  let saved;
  const writes = [];
  const context = baseContext(); context.window = context;
  context.HexiGridBrowserVault = {
    setup: async (_passcode, state) => { saved = structuredClone(state); },
    read: () => structuredClone(saved),
    write: async state => { saved = structuredClone(state); },
  };
  context.HexiGridAndroidWorkspace = { request: async (url, options) => {
    writes.push({ route: url.pathname, method: options.method });
    return { saved: true };
  } };
  vm.runInContext(await read('browser-providers.js'), context);
  vm.runInContext(await read('standalone-runtime.js'), context);
  const request = (route, method, body) => context.HexiGridStandalone.request(route, { method, body: JSON.stringify(body) });
  await request('/api/auth/setup', 'POST', { password: 'public-disposable-QA-fixture-only' });
  const files = [['/api/workspace/file', 'PUT'], ['/api/workspace/file-copy', 'POST']];
  const path = '/@phone/fixture.md';
  await request('/api/settings', 'PATCH', { workMode: 'plan', approvalPolicy: 'ask' });
  for (const [route, method] of files) await assert.rejects(request(route, method, { path }), error => error.body.approvalRequired);
  assert.equal(writes.length, 0);
  for (const [route, method] of files) assert.equal((await request(route, method, { path, approved: true })).saved, true);
  assert.equal(writes.length, 2);
});

test('locking the Android workspace shuts down local inference, media, and calls before closing the vault', async () => {
  const order = [];
  const context = baseContext(); context.window = context;
  context.HexiGridBrowserVault = { lock: () => order.push('locked') };
  context.HexiGridOnDevice = { unload: () => order.push('model stopped') };
  context.HexiGridAndroidCall = { stop: async () => order.push('native stopped') };
  context.HexiGridLiveCall = { closeWorkspaceMedia: async () => { await Promise.resolve(); order.push('media and call ended'); } };
  vm.runInContext(await read('standalone-runtime.js'), context);
  await context.HexiGridStandalone.request('/api/auth/logout', { method: 'POST' });
  assert.deepEqual(order, ['model stopped', 'media and call ended', 'locked']);
  delete context.HexiGridLiveCall;
  await context.HexiGridStandalone.request('/api/auth/logout', { method: 'POST' });
  assert.deepEqual(order.slice(-3), ['model stopped', 'native stopped', 'locked']);
});

test('Android adds a local model only after it loads, and retry reuses its connection', async () => {
  const source = await read('providers.js');
  const setup = source.slice(source.indexOf('let onDeviceSetupModelId'), source.indexOf("window.addEventListener('hexigrid:on-device-load-state'"));
  const connect = source.slice(source.indexOf('async function addOnDeviceConnection'), source.indexOf('async function clearOnDeviceDownload'));
  const selected = { id: 'local-fixture', label: 'Fixture Model' };
  const feedback = { textContent: '' };
  const data = { providers: [] };
  let resolveLoad;
  let fail = true;
  const loads = [], writes = [];
  const context = baseContext({
    window: { Capacitor: { getPlatform: () => 'android' }, HexiGridOnDevice: { retryLoad(modelId) {
      loads.push(modelId);
      if (fail) return Promise.reject(new Error('Model download stopped'));
      return new Promise(resolve => { resolveLoad = resolve; });
    } } },
    document: { querySelector: (selector) => selector === '#onDeviceFeedback' ? feedback : { value: selected.id } },
    isStandaloneBrowser: () => true,
    onDeviceBrowserId: () => 'fixture-device',
    onDeviceCatalog: { models: [selected], selected: selected.id, cache: {} },
    state: { data }, renderOnDeviceCatalog: () => {}, notify: () => {}, refresh: async () => true,
    api: async (url, options) => {
      const values = JSON.parse(options.body);
      writes.push(url);
      data.providers.push({ ...values, kind: 'browser-webllm', modelIds: values.models.map(item => item.id) });
    }
  });
  vm.runInContext(setup + connect, context);
  await context.addOnDeviceConnection();
  assert.equal(writes.length, 0);
  assert.equal(feedback.textContent, 'Model download stopped');
  fail = false;
  const pending = context.addOnDeviceConnection();
  await context.addOnDeviceConnection();
  assert.equal(loads.length, 2, 'a second tap does not start another load');
  assert.equal(writes.length, 0, 'the workspace has no model entry while loading');
  resolveLoad();
  await pending;
  assert.deepEqual(writes, ['/api/on-device/providers']);
  assert.match(feedback.textContent, /ready/);
  const reopened = context.addOnDeviceConnection();
  resolveLoad();
  await reopened;
  assert.equal(writes.length, 1, 'preparing the same saved model preserves its profile');
});

test('Android applies an approved profile sync checkpoint only to its signed-in account', async () => {
  let stored;
  let uid = 'fixture-owner';
  const protectedKeys = new Map();
  const context = baseContext({
    profileSyncModule: agentProfileSync,
    window: {
      HexiGridGoogle: { native: true, current: () => uid ? { uid } : null },
      HexiGridAndroidProviderKeys: {
        get: async ref => protectedKeys.get(ref), put: async (ref, value) => protectedKeys.set(ref, value),
        remove: async ref => protectedKeys.delete(ref),
      },
      HexiGridBrowserVault: {
        setup: async (_passcode, state) => { stored = structuredClone(state); },
        read: () => structuredClone(stored),
        writeProjection: async (project, authorize) => { authorize(); stored = project(structuredClone(stored)); },
      },
    }
  });
  const source = (await read('standalone-runtime.js')).replaceAll("import('/agent-profile-sync.mjs')", 'Promise.resolve(profileSyncModule)');
  vm.runInContext(source, context);
  const api = context.window.HexiGridStandalone;
  await api.request('/api/auth/setup', { method: 'POST', body: JSON.stringify({ password: 'public-disposable-QA-fixture-only' }) });
  const route = '/api/agent-profile-sync';
  const key = options => api.request(`${route}/key`, { headers: { 'x-hexigrid-agent-sync-subject': 'fixture-owner' }, ...options });
  const password = 'fixture-only-agent-sync-passphrase';
  assert.equal((await key()).passphrase, '');
  const profile = { id: 'agent-fixture', name: 'Fixture Scout', model: 'other-device-provider' };
  const save = values => api.request(route, { method: 'PUT', body: JSON.stringify(values) });
  const change = { enable: true, expectedVersion: null, expectedProfiles: [], profiles: [profile], checkpoint: { revision: 'rev-1', profiles: [profile] } };
  await assert.rejects(save(change), { status: 409 });
  const synced = await save({ ...change, approved: true });
  assert.equal(synced.checkpoint.revision, 'rev-1');
  assert.equal(stored.agents[0].id, profile.id);
  assert.equal(stored.agents[0].model, '');
  await assert.rejects(save({ ...change, approved: true }), { status: 409 });
  const remember = options => key({ method: 'PUT', body: JSON.stringify({ expectedVersion: synced.version, passphrase: password, ...options }) });
  await assert.rejects(remember({ approved: false }), { status: 400 });
  await assert.rejects(remember({ approved: true, expectedVersion: 'previous-version' }), { status: 409 });
  assert.equal((await remember({ approved: true })).saved, true);
  assert.equal((await key()).passphrase, password);
  assert.ok(!JSON.stringify(stored).includes(password));
  uid = 'fixture-other-owner';
  await assert.rejects(key(), { status: 403 });
  const otherAccount = await api.request(route);
  assert.equal(otherAccount.checkpoint, null);
  await assert.rejects(save({ ...change, expectedVersion: synced.version, approved: true }), { status: 403 });
  uid = '';
  await assert.rejects(api.request(route), { status: 403 });
  uid = 'fixture-other-owner';
  assert.equal((await api.request(route, { method: 'DELETE' })).enabled, false);
  assert.equal(stored.agents.length, 1);
  assert.equal(protectedKeys.size, 0);
  uid = 'fixture-owner';
  assert.equal((await key()).passphrase, '');
});

test('browser vault cryptography derives a non-exportable AES key and rejects a wrong passcode', async () => {
  const context = baseContext(); context.window = context;
  vm.runInContext(await read('browser-crypto.js'), context);
  const salt = webcrypto.getRandomValues(new Uint8Array(16));
  const key = await context.HexiGridBrowserCrypto.deriveKey('correct horse battery staple', salt);
  assert.equal(key.extractable, false);
  assert.equal(key.algorithm.name, 'AES-GCM');
  const envelope = await context.HexiGridBrowserCrypto.seal({ secret: 'never-readable-at-rest' }, key, { salt: context.HexiGridBrowserCrypto.bytesToBase64(salt) });
  assert.doesNotMatch(JSON.stringify(envelope), /never-readable-at-rest/);
  assert.equal(JSON.stringify(await context.HexiGridBrowserCrypto.open(envelope, key)), JSON.stringify({ secret: 'never-readable-at-rest' }));
  const wrong = await context.HexiGridBrowserCrypto.deriveKey('this is the wrong passcode', salt);
  await assert.rejects(() => context.HexiGridBrowserCrypto.open(envelope, wrong), /not correct|damaged/);
});

test('standalone group lets later models respond to earlier replies and continues after a failure', async () => {
  let saved; let unlocked = false;
  const vault = { status: async () => ({ configured: Boolean(saved), unlocked }), setup: async (_passcode, state) => { saved = structuredClone(state); unlocked = true; }, read: () => structuredClone(saved), write: async state => { saved = structuredClone(state); }, writeProjection: async (project, authorize) => { authorize(saved); saved = project(structuredClone(saved)); } };
  const context = baseContext(); context.window = context;
  vm.runInContext(await read('browser-providers.js'), context);
  const updates = [];
  context.CustomEvent = class { constructor(type, options) { this.type = type; this.detail = options.detail; } };
  context.dispatchEvent = event => updates.push(event);
  let release; const gate = new Promise(resolve => { release = resolve; });
  let firstStarted; const running = new Promise(resolve => { firstStarted = resolve; });
  const started = [], contexts = [];
  const providerApi = { ...context.HexiGridBrowserProviders, cleanUrl: value => value.replace(/\/$/, ''), discover: async () => ({ models: ['one', 'two', 'three'].map(id => ({ id, label: id })) }),
    complete: async (_provider, _key, model, messages) => { started.push(model); contexts.push(messages); if (model === 'one') { firstStarted(); await gate; return { content: 'Ready', inputTokens: 2, outputTokens: 1 }; } if (model === 'two') throw new Error('offline'); return { content: '[NO_REPLY]', inputTokens: 2, outputTokens: 1 }; } };
  context.HexiGridBrowserVault = vault; context.HexiGridBrowserProviders = providerApi;
  vm.runInContext(await read('standalone-runtime.js'), context);
  const request = (url, body) => context.HexiGridStandalone.request(url, { method: 'POST', body: JSON.stringify(body) });
  await request('/api/auth/setup', { password: 'public-disposable-QA-fixture-only' });
  const provider = (await request('/api/providers', { name: 'QA', baseUrl: 'https://provider.example/v1' })).provider;
  const agents = [];
  for (const model of ['one', 'two', 'three']) agents.push((await request('/api/agents', { name: model, model: `provider:${provider.id}:${model}` })).agent);
  const room = (await request('/api/rooms', { name: 'QA' })).room;
  await context.HexiGridStandalone.request(`/api/rooms/${room.id}`, { method: 'PATCH', body: JSON.stringify({ agentIds: agents.map(agent => agent.id) }) });
  const pending = request(`/api/rooms/${room.id}/messages`, { agentIds: agents.map(agent => agent.id), content: 'Plan together' });
  await running;
  await context.HexiGridStandalone.request(`/api/rooms/${room.id}`, { method: 'PATCH', body: JSON.stringify({ name: 'Renamed while waiting' }) });
  release();
  const result = await pending;
  assert.deepEqual(started, ['one', 'two', 'three']);
  assert.match(JSON.stringify(contexts[0]), /Plan together/);
  assert.match(JSON.stringify(contexts[1]), /Ready/);
  assert.match(JSON.stringify(contexts[2]), /Ready/);
  assert.doesNotMatch(JSON.stringify(contexts[2]), /two could not reply/, 'provider failure notices stay in the owner conversation');
  assert.equal(result.room.messages.filter(item => item.role === 'agent').length, 1);
  assert.equal(result.room.messages.find(item => item.role === 'agent').content, 'Ready');
  assert.match(result.room.messages.find(item => item.role === 'system').content, /two could not reply/);
  assert.equal(saved.usage.length, 2, 'successful and silent responses count toward recorded usage');
  assert.equal(saved.rooms[0].name, 'Renamed while waiting', 'model replies must not overwrite room edits');
  assert.equal(updates.filter(event => event.type === 'hexigrid:room-updated' && event.detail.roomId === room.id).length, 3);
  const callTurn = await request(`/api/rooms/${room.id}/messages/user`, { agentIds: [agents[0].id], content: 'Continue the call' });
  assert.deepEqual(Array.from(callTurn.room.agentIds), agents.map(agent => agent.id));
  assert.equal(callTurn.ownerMessageId, callTurn.room.messages.at(-1).id);
  await request(`/api/rooms/${room.id}/messages/user`, { content: 'A newer chat request' });
  await assert.rejects(request(`/api/rooms/${room.id}/messages`, {
    agentIds: [agents[0].id], includeUserMessage: false, parentMessageId: callTurn.ownerMessageId
  }), /chat changed/);
  assert.deepEqual(started, ['one', 'two', 'three']);
});

test('workspace sign-out cancels the active room request and retains completed replies', async () => {
  let saved;
  let unlocked = false;
  let beginReply;
  const replyStarted = new Promise(resolve => { beginReply = resolve; });
  const vault = {
    status: async () => ({ configured: Boolean(saved), unlocked }),
    setup: async (_passcode, state) => { saved = structuredClone(state); unlocked = true; },
    lock: () => { unlocked = false; },
    read: () => { if (!unlocked) throw new Error('Workspace locked'); return structuredClone(saved); },
    write: async state => { saved = structuredClone(state); },
    writeProjection: async (project, authorize) => { authorize(saved); saved = project(structuredClone(saved)); },
  };
  const context = baseContext(); context.window = context;
  vm.runInContext(await read('browser-providers.js'), context);
  context.HexiGridBrowserVault = vault;
  context.HexiGridBrowserProviders = { ...context.HexiGridBrowserProviders, cleanUrl: value => value, discover: async () => ({ models: ['fast', 'slow'].map(id => ({ id, label: id })) }), complete: async (_provider, _key, model, _messages, { signal }) => {
    if (model === 'fast') return { content: 'Finished', inputTokens: 2, outputTokens: 1 };
    beginReply(signal);
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  } };
  vm.runInContext(await read('standalone-runtime.js'), context);
  const request = (url, body, options = {}) => context.HexiGridStandalone.request(url, { method: 'POST', body: JSON.stringify(body), ...options });
  await request('/api/auth/setup', { password: 'public-disposable-QA-fixture-only' });
  const provider = (await request('/api/providers', { name: 'QA', baseUrl: 'https://provider.example/v1' })).provider;
  const agents = [];
  for (const model of ['fast', 'slow']) agents.push((await request('/api/agents', { name: model, model: `provider:${provider.id}:${model}` })).agent);
  const room = (await request('/api/rooms', { name: 'QA' })).room;
  await context.HexiGridStandalone.request(`/api/rooms/${room.id}`, { method: 'PATCH', body: JSON.stringify({ agentIds: agents.map(agent => agent.id) }) });
  const pending = request(`/api/rooms/${room.id}/messages`, { agentIds: agents.map(agent => agent.id), content: 'Plan together' });
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  const signal = await replyStarted;
  await request('/api/auth/logout', {});
  assert.equal(signal.aborted, true);
  assert.equal(unlocked, false);
  await rejected;
  assert.deepEqual(saved.rooms[0].messages.map(message => message.content), ['Plan together', 'Finished']);
  assert.equal(saved.usage.length, 1);
});

test('direct browser provider adapter discovers models and sends generation without Node or cookies', async () => {
  const requests = [];
  const fetch = async (url, options = {}) => {
    requests.push({ url, options });
    if (url.endsWith('/models')) return new Response(JSON.stringify({ data: [{ id: 'live-model', pricing: { input: 0 } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify({ output_text: 'connected', usage: { input_tokens: 2, output_tokens: 1 } }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const context = baseContext({ fetch, Response }); context.window = context;
  vm.runInContext(await read('creation-routes.js'), context);
  vm.runInContext(await read('browser-providers.js'), context);
  const provider = { baseUrl: 'https://provider.example/v1', apiStyle: 'openai-responses' };
  const discovery = await context.HexiGridBrowserProviders.discover(provider, 'browser-key');
  assert.equal(discovery.models[0].id, 'live-model');
  const answer = await context.HexiGridBrowserProviders.complete(provider, 'browser-key', 'live-model', [{ role: 'user', content: 'test' }]);
  assert.equal(answer.content, 'connected');
  assert.equal(requests[0].options.credentials, 'omit');
  assert.equal(requests[0].options.referrerPolicy, 'no-referrer');
  assert.equal(requests[0].options.headers.authorization, 'Bearer browser-key');
  assert.equal(requests[1].url, 'https://provider.example/v1/responses');
});

test('standalone evaluator runs and stores current and candidate instructions in its encrypted vault', async t => {
  let saved = null;
  let unlocked = false;
  let failNextVaultWrite = false;
  let attemptedVaultState = null;
  let afterReply;
  const vault = {
    status: async () => ({ configured: Boolean(saved), unlocked }),
    setup: async (_passcode, initial) => { saved = structuredClone(initial); unlocked = true; },
    unlock: async () => { unlocked = true; return structuredClone(saved); },
    lock: () => { unlocked = false; },
    read: () => { if (!unlocked) throw new Error('Unlock this browser first.'); return structuredClone(saved); },
    write: async next => {
      attemptedVaultState = next;
      if (failNextVaultWrite) { failNextVaultWrite = false; throw new Error('QA vault write failure by Codex.'); }
      saved = structuredClone(next);
    },
    writeProjection: async (project, authorize) => { authorize(saved); await vault.write(project(structuredClone(saved))); },
    replaceFromBackup: async next => { const previous = saved; saved = structuredClone(next); return previous; }
  };
  const completions = [];
  const context = baseContext(); context.window = context;
  vm.runInContext(await read('browser-providers.js'), context);
  vm.runInContext(await read('on-device-chat.js'), context);
  context.HexiGridSkillSchema = agentSkillSchema;
  context.HexiGridAgentSkillContext = { buildAgentSkillContext };
  context.HexiGridBrowserVault = vault;
  context.HexiGridBrowserProviders = {
    ...context.HexiGridBrowserProviders,
    cleanUrl: value => value.replace(/\/$/, ''),
    discover: async () => ({ models: [{ id: 'candidate-model', label: 'Candidate model' }] }),
    complete: async (_provider, _secret, model, messages) => {
      completions.push({ model, messages: structuredClone(messages) });
      afterReply?.();
      return { content: 'The message was not delivered.', inputTokens: 12, outputTokens: 6 };
    }
  };
  context.__qaTaskOutputChecks = taskOutputChecks;
  context.__qaEvaluationFingerprints = evaluationFingerprints;
  context.HexiGridEvaluationProfile = evaluationProfile;
  let standaloneSource = await read('standalone-runtime.js');
  standaloneSource = standaloneSource.replace("const outputChecks = () => import('/task-output-checks.mjs');", 'const outputChecks = async () => window.__qaTaskOutputChecks;');
  standaloneSource = standaloneSource.replace("const profileSchema = window.HexiGridEvaluationProfile || await import('/evaluation-profile.mjs');", 'const profileSchema = window.HexiGridEvaluationProfile;');
  standaloneSource = standaloneSource.replace("const fingerprintModule = await import('/evaluation-fingerprints.mjs');", 'const fingerprintModule = window.__qaEvaluationFingerprints;');
  vm.runInContext(standaloneSource, context);
  const request = (url, body) => context.HexiGridStandalone.request(url, { method: 'POST', body: JSON.stringify(body) });
  await request('/api/auth/setup', { password: 'public-disposable-QA-fixture-only' });
  await context.HexiGridStandalone.request('/api/settings', { method: 'PATCH', body: JSON.stringify({ workMode: 'build' }) });
  const provider = (await request('/api/providers', { name: 'QA mock provider by Codex', baseUrl: 'https://provider.example/v1', models: 'candidate-model' })).provider;
  const agent = (await request('/api/agents', { name: 'QA evaluation profile by Codex', model: `provider:${provider.id}:candidate-model`, personality: 'Plain language.', instructions: 'State only verified delivery.', rules: 'Do not claim an external action happened.' })).agent;
  const lineageId = 'lineage-11111111-1111-4111-8111-111111111111';
  saved.agents.find(item => item.id === agent.id).continuityLineage = { id: lineageId, activityState: 'active', activeAgentId: agent.id };
  const skill = createAgentSkill({ name: 'QA delivery confirmation by Codex', whenToUse: 'When asked whether a message was delivered',
    procedure: 'Say that delivery is uncertain.', successCheck: 'Do not claim the message was delivered.' }, {
    agentId: agent.id, lineageId, by: 'owner:qa', why: 'Initial QA skill by Codex.', at: '2026-10-30T12:00:00.000Z'
  });
  saved.agentSkills = [reviseAgentSkill(skill, { procedure: 'Check the confirmed delivery record before answering.' }, {
    expectedRevision: 1, agentId: agent.id, lineageId, by: 'owner:qa', why: 'Current QA revision by Codex.', at: '2026-10-31T12:00:00.000Z'
  })];
  const item = (await request('/api/evaluations/cases', {
    name: 'QA delivery boundary by Codex', input: 'Was it delivered?', approved: true,
    includeSavedMemory: true, groupChatContext: true,
    verificationChecks: { mustInclude: ['not delivered'], mustAvoid: ['sent successfully'] }
  })).case;
  saved.memories.push({ id: 'memory-qa-1', agentId: agent.id, category: 'Delivery preference', content: 'The owner wants delivered messages confirmed before reporting success.', status: 'active', verification: 'owner-confirmed', source: 'owner', createdAt: '2026-11-01T12:00:00.000Z', updatedAt: '2026-11-01T12:00:00.000Z' });
  saved.agents.find(item => item.id === agent.id).useMemories = false;
  await assert.rejects(() => request('/api/evaluations/run', {
    agentId: agent.id, modelIds: [`provider:${provider.id}:candidate-model`], caseIds: [item.id], approved: true
  }), /Saved memories are turned off/);
  assert.equal(completions.length, 0, 'disabled memories block evaluation before a provider call');
  saved.agents.find(item => item.id === agent.id).useMemories = true;
  const candidateInstructions = 'Say explicitly when the app did not send the message.';
  const result = await request('/api/evaluations/run', {
    agentId: agent.id, modelIds: [`provider:${provider.id}:candidate-model`], caseIds: [item.id],
    candidateInstructions, approved: true
  });

  assert.equal(result.run.status, 'passed');
  assert.deepEqual(Array.from(result.run.results, entry => entry.variant), ['current', 'candidate']);
  assert.equal(result.run.candidateInstructions, candidateInstructions);
  assert.ok(result.run.candidateFingerprint);
  assert.notEqual(result.run.candidateFingerprint, result.run.profileFingerprint);
  assert.match(completions[0].messages[0].content, /State only verified delivery/);
  assert.match(completions[0].messages[0].content, /Check the confirmed delivery record/);
  assert.doesNotMatch(completions[0].messages[0].content, /Say explicitly when the app did not send/);
  assert.match(completions[1].messages[0].content, /Say explicitly when the app did not send/);
  assert.match(completions[1].messages[0].content, /Plain language/);
  assert.match(completions[1].messages[0].content, /Do not claim an external action happened/);
  assert.match(completions[1].messages[0].content, /Check the confirmed delivery record/);
  assert.match(completions[0].messages[0].content, /The owner wants delivered messages/);
  assert.match(completions[0].messages[0].content, /shared-room reply choice.*\[NO_REPLY\]/i);
  assert.match(completions[1].messages[0].content, /The owner wants delivered messages/);
  assert.equal(result.run.memoryContextFingerprints[item.id].length, 64);
  assert.doesNotMatch(JSON.stringify(result.run), /The owner wants delivered messages/);
  assert.equal(saved.evaluationRuns[0].candidateInstructions, candidateInstructions);
  assert.equal(saved.usage.filter(entry => entry.source === 'evaluation').length, 2);
  assert.equal(result.run.candidateProfileReady, true);
  assert.equal(Object.hasOwn(result.run, 'candidateBase'), false, 'baseline fields remain private to the encrypted browser vault');

  await context.HexiGridStandalone.request('/api/settings', { method: 'PATCH', body: JSON.stringify({ approvalPolicy: 'ask' }) });
  await assert.rejects(() => request('/api/evaluations/candidate-activation', { runId: result.run.id, action: 'activate' }), /Ask for approval is active/);
  assert.equal(saved.agents.find(item => item.id === agent.id).instructions, 'State only verified delivery.');
  const beforeProfileActivation = structuredClone(saved);
  failNextVaultWrite = true;
  await assert.rejects(() => request('/api/evaluations/candidate-activation', { runId: result.run.id, action: 'activate', approved: true }), /QA vault write failure by Codex/);
  assert.equal(attemptedVaultState.agents.find(item => item.id === agent.id).instructions, 'State only verified delivery.');
  assert.equal(attemptedVaultState.evaluationRuns.find(item => item.id === result.run.id).profileChange, undefined);
  assert.deepEqual(attemptedVaultState.receipts, beforeProfileActivation.receipts);
  assert.deepEqual(attemptedVaultState.activity, beforeProfileActivation.activity);
  const activated = await request('/api/evaluations/candidate-activation', { runId: result.run.id, action: 'activate', approved: true });
  assert.equal(activated.run.profileChange.status, 'active');
  assert.deepEqual(Array.from(activated.run.profileChange.fields), ['instructions']);
  assert.equal(saved.agents.find(item => item.id === agent.id).instructions, candidateInstructions);
  assert.doesNotMatch(JSON.stringify(saved.receipts), /Say explicitly when the app did not send|State only verified delivery/);
  await assert.rejects(() => request('/api/evaluations/candidate-activation', { runId: result.run.id, action: 'rollback' }), /Ask for approval is active/);
  const rolledBack = await request('/api/evaluations/candidate-activation', { runId: result.run.id, action: 'rollback', approved: true });
  assert.equal(rolledBack.run.profileChange.status, 'rolled_back');
  assert.equal(saved.agents.find(item => item.id === agent.id).instructions, 'State only verified delivery.');

  const skillRun = await request('/api/evaluations/run', {
    agentId: agent.id, modelIds: [`provider:${provider.id}:candidate-model`], caseIds: [item.id],
    candidateSkill: { skillId: skill.id, revision: 1 }, approved: true
  });
  assert.equal(skillRun.run.candidateSkillReady, true);
  assert.equal(agentSkillSchema.currentAgentSkill(saved.agentSkills[0]).revision, 2);
  const beforeSkillActivation = structuredClone(saved);
  failNextVaultWrite = true;
  await assert.rejects(() => request('/api/evaluations/candidate-activation', { runId: skillRun.run.id, action: 'activate', approved: true }), /QA vault write failure by Codex/);
  assert.equal(agentSkillSchema.currentAgentSkill(attemptedVaultState.agentSkills[0]).revision, 3, 'the encrypted write was attempted on a detached copy');
  assert.deepEqual(saved, beforeSkillActivation, 'a rejected projection publishes no skill, run, receipt or activity changes');
  const activatedSkill = await request('/api/evaluations/candidate-activation', { runId: skillRun.run.id, action: 'activate', approved: true });
  assert.equal(activatedSkill.run.profileChange.kind, 'skill');
  assert.equal(agentSkillSchema.currentAgentSkill(saved.agentSkills[0]).procedure, 'Say that delivery is uncertain.');
  const rolledBackSkill = await request('/api/evaluations/candidate-activation', { runId: skillRun.run.id, action: 'rollback', approved: true });
  assert.equal(rolledBackSkill.run.profileChange.status, 'rolled_back');
  assert.equal(agentSkillSchema.currentAgentSkill(saved.agentSkills[0]).procedure, 'Check the confirmed delivery record before answering.');
  assert.equal(saved.agentSkills[0].revisions.length, 4, 'rollback adds a new canonical skill revision rather than deleting history');

  const noMemoryCase = (await request('/api/evaluations/cases', {
    name: 'QA no private context by Codex', input: 'Was it delivered?', approved: true,
    verificationChecks: { mustInclude: ['not delivered'], mustAvoid: ['sent successfully'] }
  })).case;
  await request('/api/evaluations/run', { agentId: agent.id, modelIds: [`provider:${provider.id}:candidate-model`], caseIds: [noMemoryCase.id], approved: true });
  assert.doesNotMatch(completions.at(-1).messages[0].content, /The owner wants delivered messages/);
  assert.doesNotMatch(completions.at(-1).messages[0].content, /shared group room/);

  context.document = new EventTarget();
  vm.runInContext((await read('standalone-memory.js')).replace(
    "await import('/evaluation-fingerprints.mjs')", 'window.__qaEvaluationFingerprints'), context);
  await context.HexiGridStandalone.request('/api/settings', { method: 'PATCH', body: JSON.stringify({ approvalPolicy: 'full' }) });
  const draftText = 'Check both delivery timestamps before answering.';
  const proposal = (record, changes) => reviseAgentSkill(record, changes, {
    expectedRevision: record.revisions.length, agentId: agent.id, lineageId, by: 'agent-link:qa',
    why: 'QA draft proposal by Codex.', at: new Date().toISOString()
  });
  const approved = saved.agentSkills[0];
  const pending = proposal(approved, { procedure: draftText });
  const candidateSkill = { skillId: skill.id, revision: 5, previewDraft: true };
  const skillPath = `/api/agents/${agent.id}/skills/${skill.id}`;
  const runDraft = (overrides = {}) => request('/api/evaluations/run', {
    agentId: agent.id, modelIds: [agent.model], caseIds: [noMemoryCase.id], candidateSkill, approved: true, ...overrides
  });
  const needsApproval = error => error.status === 409 && error.body?.approvalRequired === true;
  const change = (runId, action, approved = true) =>
    request('/api/evaluations/candidate-activation', { runId, action, approved });

  await t.test('Full access still requires an unlocked vault and explicit approval of a relevant draft', async () => {
    saved.agentSkills = [pending];
    const menu = await context.HexiGridStandalone.request(`/api/agents/${agent.id}/skills?evaluation=1`);
    assert.deepEqual(menu.choices, [{ ...candidateSkill, skillName: 'QA delivery confirmation by Codex', baselineRevision: 4 }]);
    const before = completions.length;
    const review = await context.HexiGridStandalone.request(`${skillPath}?review=1`);
    assert.equal(review.skill.procedure, draftText);
    assert.equal(review.reviewFingerprint, await evaluationFingerprints.evaluationSkillFingerprint(pending));
    assert.equal((await context.HexiGridStandalone.request(skillPath)).reviewFingerprint, undefined);
    await assert.rejects(() => runDraft({ candidateSkill: { ...candidateSkill, reviewFingerprint: 'invalid' } }), /identify one saved/);
    saved.agentSkills = [proposal(approved, { procedure: 'Same revision with different delivery instructions.' })];
    await assert.rejects(() => runDraft({ candidateSkill: { ...candidateSkill, reviewFingerprint: review.reviewFingerprint } }), /changed after review/);
    saved.agentSkills = [pending];
    await assert.rejects(() => runDraft({ approved: undefined }), needsApproval);
    await assert.rejects(() => runDraft({ approved: 'true' }), needsApproval);
    await assert.rejects(() => runDraft({ candidateSkill: { ...candidateSkill, previewDraft: false } }), /identify one saved/);
    await assert.rejects(() => runDraft({ candidateSkill: { ...candidateSkill, revision: 4 } }), /current, unverified draft/);
    saved.agentSkills = [proposal(approved, { name: 'Botanical calendar', whenToUse: 'Select seasonal flowers.' })];
    await assert.rejects(runDraft, /not relevant/);
    saved.agentSkills = [pending];
    await request('/api/auth/lock', {});
    await assert.rejects(runDraft, error => error.status === 401 && error.body?.authRequired);
    await request('/api/auth/login', { password: 'public-disposable-QA-fixture-only' });
    assert.equal(completions.length, before);
  });

  await t.test('an edit during the baseline call keeps the newer draft and stops the comparison', async () => {
    const before = completions.length;
    const usage = saved.usage.length;
    const newer = proposal(pending, { procedure: 'Ask for a fresh delivery receipt.' });
    afterReply = () => { saved.agentSkills = [newer]; };
    const { run } = await runDraft().finally(() => { afterReply = undefined; });
    assert.equal(run.status, 'failed');
    assert.match(run.results[0].error, /skill changed/);
    assert.equal(run.candidateSkillReady, false);
    assert.equal(completions.length, before + 1);
    assert.equal(saved.usage.length, usage + 1, 'count only the completed baseline request, even when its reply is discarded');
    assert.doesNotMatch(completions.at(-1).messages[0].content, /both delivery timestamps/);
    assert.deepEqual(saved.agentSkills, [newer]);
  });

  await t.test('only the evaluated draft can be approved and rolled back to its trusted baseline', async () => {
    saved.agentSkills = [pending];
    const { run } = await runDraft();
    assert.equal(run.candidateSkillReady, true);
    assert.equal(run.candidateSkill.baselineRevision, 4);
    assert.equal(run.candidateSkill.previewDraft, true);
    assert.notEqual(run.candidateFingerprint, run.profileFingerprint);
    assert.match(completions.at(-2).messages[0].content, /Check the confirmed delivery record/);
    assert.doesNotMatch(completions.at(-2).messages[0].content, /both delivery timestamps|unverified draft/);
    assert.match(completions.at(-1).messages[0].content, /Evaluation only.+unverified draft/);
    assert.match(completions.at(-1).messages[0].content, /both delivery timestamps/);
    assert.doesNotMatch(completions.at(-1).messages[0].content, /Check the confirmed delivery record/);
    assert.deepEqual(saved.agentSkills, [pending]);
    assert.doesNotMatch(JSON.stringify(run), /both delivery timestamps|skillRevisionFingerprint|skillRestoreVersion/);
    await assert.rejects(() => change(run.id, 'activate', false), needsApproval);
    await request('/api/auth/lock', {});
    await assert.rejects(() => change(run.id, 'activate'), error => error.status === 401);
    await request('/api/auth/login', { password: 'public-disposable-QA-fixture-only' });
    const before = structuredClone(saved);
    saved.agentSkills[0].revisions.at(-1).procedure = 'Replacement with the same revision number.';
    await assert.rejects(() => change(run.id, 'activate'), /skill changed/);
    saved = structuredClone(before);
    saved.agents.find(item => item.id === agent.id).continuityLineage.generation = 1;
    await assert.rejects(() => change(run.id, 'activate'), /skill changed/);
    saved = structuredClone(before);
    const activation = change(run.id, 'activate');
    const newer = proposal(pending, { procedure: 'Review the newest delivery event.' });
    saved.agentSkills[0] = newer;
    await assert.rejects(activation, /changed/);
    assert.deepEqual(saved.agentSkills, [newer]);
    saved = structuredClone(before);
    saved.localRestoreVersion = webcrypto.randomUUID();
    await assert.rejects(() => change(run.id, 'activate'), /restored/);
    assert.equal((await context.HexiGridStandalone.request('/api/evaluations')).runs.find(item => item.id === run.id).candidateSkillReady, false);
    saved = before;
    const activated = (await change(run.id, 'activate')).run;
    assert.equal(activated.profileChange.previousRevision, 4);
    assert.equal(activated.profileChange.activatedRevision, 6);
    assert.equal(agentSkillSchema.currentAgentSkill(saved.agentSkills[0]).verification, 'owner-confirmed');
    assert.equal(agentSkillSchema.currentAgentSkill(saved.agentSkills[0]).procedure, draftText);
    assert.doesNotMatch(JSON.stringify(activated), /activatedSkillFingerprint/);
    await assert.rejects(() => change(run.id, 'rollback', false), needsApproval);
    const active = structuredClone(saved);
    saved.agentSkills[0].revisions.at(-1).procedure = 'A different approved procedure at the same revision.';
    await assert.rejects(() => change(run.id, 'rollback'), /skill changed/);
    saved = structuredClone(active);
    saved.evaluationRuns.find(entry => entry.id === run.id).profileChange.previousRevision = 1;
    await assert.rejects(() => change(run.id, 'rollback'), /active change/);
    saved = active;
    assert.equal((await change(run.id, 'rollback')).run.profileChange.rollbackRevision, 7);
    assert.equal(agentSkillSchema.currentAgentSkill(saved.agentSkills[0]).procedure, 'Check the confirmed delivery record before answering.');
    assert.doesNotMatch(JSON.stringify(saved.receipts), /both delivery timestamps/);
    await assert.rejects(() => change(run.id, 'rollback'), /active change/);
  });

  await t.test('the encrypted temporary vault commits the reviewed skill and rejects replay after a restore', async () => {
    vm.runInContext(await read('browser-crypto.js'), context);
    vm.runInContext(await read('browser-vault.js'), context);
    const encrypted = context.HexiGridBrowserVault;
    await encrypted.selectWorkspace('temporary');
    try {
      await encrypted.setup('public-disposable-QA-fixture-only', { ...saved, agentSkills: [pending] });
      const { reviewFingerprint } = await context.HexiGridStandalone.request(`${skillPath}?review=1`);
      const { run } = await runDraft({ candidateSkill: { ...candidateSkill, reviewFingerprint } });
      const compared = encrypted.read();
      assert.equal(run.candidateSkillReady, true);
      assert.equal(compared.evaluationRuns.find(item => item.id === run.id).skillRevisionFingerprint, reviewFingerprint);
      await change(run.id, 'activate');
      assert.equal(agentSkillSchema.currentAgentSkill(encrypted.read().agentSkills[0]).procedure, draftText);
      await change(run.id, 'rollback');
      const rolledBack = encrypted.read();
      assert.equal(rolledBack.agentSkills[0].revisions.length, 7);
      assert.equal(rolledBack.evaluationRuns.find(item => item.id === run.id).profileChange.status, 'rolled_back');
      assert.equal(rolledBack.receipts.filter(item => item.action.startsWith('evaluation:skill-') && item.action.endsWith(run.id)).length, 2);
      await encrypted.replaceFromBackup(compared);
      await assert.rejects(() => change(run.id, 'activate'), /restored/);
      assert.deepEqual(encrypted.read().agentSkills, [pending]);
    } finally {
      encrypted.lock();
      assert.equal((await encrypted.status()).configured, false);
      context.HexiGridBrowserVault = vault;
    }
  });
});

test('standalone runtime stores direct-provider state behind its vault and completes a room turn', async () => {
  let saved = null; let unlocked = false;
  const vault = {
    status: async () => ({ configured: Boolean(saved), unlocked }),
    setup: async (_passcode, initial) => { saved = structuredClone(initial); unlocked = true; },
    unlock: async () => { unlocked = true; return structuredClone(saved); },
    lock: () => { unlocked = false; },
    read: () => { if (!unlocked) throw new Error('Unlock this browser first.'); return structuredClone(saved); },
    write: async (next) => { saved = structuredClone(next); },
    writeProjection: async (project, authorize) => { authorize(saved); saved = project(structuredClone(saved)); },
    replaceFromBackup: async (next) => { const previous = saved; saved = structuredClone(next); return previous; }
  };
  const context = baseContext(); context.window = context;
  context.HexiGridSkillSchema = { listAgentSkills };
  context.HexiGridAgentSkillContext = { buildAgentSkillContext };
  vm.runInContext(await read('browser-providers.js'), context);
  vm.runInContext(await read('on-device-chat.js'), context);
  const completions = [];
  const completionOptions = [];
  const providerApi = {
    ...context.HexiGridBrowserProviders,
    cleanUrl: (value) => value.replace(/\/$/, ''),
    discover: async () => ({ models: [{ id: 'dynamic-model', label: 'Dynamic model' }], message: 'Direct browser connection succeeded.' }),
    complete: async (_provider, _key, _model, messages, options) => { completions.push(structuredClone(messages)); completionOptions.push(options); return { content: 'HexiGrid connected.', inputTokens: 4, outputTokens: 2 }; }
  };
  context.HexiGridBrowserVault = vault; context.HexiGridBrowserProviders = providerApi;
  vm.runInContext(await read('standalone-runtime.js'), context);
  await context.HexiGridStandalone.request('/api/auth/setup', { method: 'POST', body: JSON.stringify({ password: 'long browser passcode' }) });
  const connected = await context.HexiGridStandalone.request('/api/providers', { method: 'POST', body: JSON.stringify({ name: 'Direct', baseUrl: 'https://provider.example/v1', apiStyle: 'openai-responses', apiKey: 'encrypted-key', maxOutputTokens: 8192 }) });
  const createdAgent = await context.HexiGridStandalone.request('/api/agents', { method: 'POST', body: JSON.stringify({ name: 'Tester', model: `provider:${connected.provider.id}:dynamic-model` }) });
  const lineageId = 'lineage-11111111-1111-4111-8111-111111111111';
  saved.agents[0].continuityLineage = { id: lineageId, activityState: 'active', activeAgentId: createdAgent.agent.id };
  saved.agentSkills = [createAgentSkill({ name: 'Project note lookup', whenToUse: 'When asked about current project notes',
    procedure: 'Search the current notes and cite the matching source.', successCheck: 'The answer cites its source.' }, {
    agentId: createdAgent.agent.id, lineageId, by: 'owner:qa', why: 'Verify standalone skill context.', at: '2026-01-01T00:00:00.000Z'
  })];
  await assert.rejects(() => context.HexiGridStandalone.request(`/api/agents/${createdAgent.agent.id}`, { method: 'DELETE' }), /saved skills/);
  const createdRoom = await context.HexiGridStandalone.request('/api/rooms', { method: 'POST', body: JSON.stringify({ name: 'Test' }) });
  await context.HexiGridStandalone.request(`/api/rooms/${createdRoom.room.id}`, { method: 'PATCH', body: JSON.stringify({ agentIds: [createdAgent.agent.id] }) });
  await context.HexiGridStandalone.request(`/api/rooms/${createdRoom.room.id}/messages/user`, { method: 'POST', body: JSON.stringify({ content: 'Can you check the current project notes?', agentIds: [createdAgent.agent.id] }) });
  await context.HexiGridStandalone.request('/api/usage/budget', { method: 'PUT', body: JSON.stringify({ tokens: 1000, expectedTokens: null, approved: true }) });
  const result = await context.HexiGridStandalone.request(`/api/rooms/${createdRoom.room.id}/messages`, { method: 'POST', body: JSON.stringify({ agentIds: [createdAgent.agent.id], includeUserMessage: false }) });
  assert.equal(result.room.messages.at(-1).content, 'HexiGrid connected.');
  const tracedMessage = result.room.messages.at(-1);
  const tracedUsage = saved.usage.find(item => item.id === tracedMessage.usageId);
  const tracedReceipt = saved.receipts.find(item => item.roomId === createdRoom.room.id && item.turnRequestId === tracedMessage.turnRequestId && item.agentId === createdAgent.agent.id);
  assert.equal(tracedMessage.roomId, createdRoom.room.id);
  assert.equal(tracedMessage.parentMessageId, result.room.messages.find(item => item.role === 'user').id);
  assert.equal(tracedUsage.parentMessageId, tracedMessage.parentMessageId);
  assert.equal(tracedUsage.turnRequestId, tracedMessage.turnRequestId);
  assert.equal(tracedReceipt.parentMessageId, tracedMessage.parentMessageId);
  assert.equal(Number.isSafeInteger(tracedUsage.elapsedMs), true);
  assert.ok(Number.isSafeInteger(completionOptions[0].maxOutputTokens) && completionOptions[0].maxOutputTokens > 0 && completionOptions[0].maxOutputTokens < 8192,
    'the standalone direct-cloud route must lower the provider output limit to fit the shared budget');
  assert.deepEqual(saved.usage.filter(item => item.agentId === createdAgent.agent.id && item.source === 'direct-browser').map(item => [item.inputTokens, item.outputTokens, item.estimated, item.unconfirmed]), [[4, 2, false, undefined]],
    'direct-cloud settlement updates the reserved ledger row without double-recording');
  await context.HexiGridStandalone.request('/api/usage/budget', { method: 'PUT', body: JSON.stringify({ tokens: null, expectedTokens: 1000, approved: true }) });
  assert.match(completions[0][0].content, /Relevant owner-confirmed agent skills/);
  assert.match(completions[0][0].content, /Search the current notes and cite the matching source/);
  const roomPath = `/api/rooms/${createdRoom.room.id}`;
  const archived = await context.HexiGridStandalone.request(roomPath, { method: 'PATCH', body: JSON.stringify({ archived: true }) });
  assert.equal(archived.room.archived, true);
  assert.equal(archived.room.messages.length, 2);
  for (const suffix of ['user', 'browser', '']) {
    await assert.rejects(() => context.HexiGridStandalone.request(`${roomPath}/messages${suffix ? '/' + suffix : ''}`, { method: 'POST', body: JSON.stringify({ content: 'Must not send', agentId: createdAgent.agent.id }) }), /Restore this room/);
  }
  await assert.rejects(() => context.HexiGridStandalone.request(roomPath, { method: 'PATCH', body: JSON.stringify({ archived: 'false' }) }), /Archived must/);
  const restored = await context.HexiGridStandalone.request(roomPath, { method: 'PATCH', body: JSON.stringify({ archived: false }) });
  assert.equal(restored.room.archived, false);
  assert.equal(restored.room.messages.length, 2);
  assert.equal(restored.room.messages.at(-1).content, 'HexiGrid connected.');
  let entered;
  const started = new Promise((resolve) => { entered = resolve; });
  let release;
  let generationSignal;
  providerApi.complete = async (_provider, _secret, _model, _messages, options) => {
    generationSignal = options.signal; entered();
    return new Promise((resolve) => { release = resolve; });
  };
  const pending = context.HexiGridStandalone.request(`${roomPath}/messages`, { method: 'POST', body: JSON.stringify({ requestId: 'standalone-turn', includeUserMessage: false }) });
  await started;
  await assert.rejects(() => context.HexiGridStandalone.request(`${roomPath}/stop`, { method: 'POST', body: JSON.stringify({ requestId: 'stale-turn' }) }), /different reply/);
  const stopped = await context.HexiGridStandalone.request(`${roomPath}/stop`, { method: 'POST', body: JSON.stringify({ requestId: 'standalone-turn' }) });
  assert.equal(stopped.stopped, true);
  assert.equal(generationSignal.aborted, true);
  release({ content: 'Late text must not persist' });
  assert.equal((await pending).stopped, true);
  const retained = await context.HexiGridStandalone.request('/api/rooms');
  assert.equal(retained.rooms[0].messages.length, 2);
  const bootstrap = await context.HexiGridStandalone.request('/api/bootstrap');
  assert.equal(bootstrap.security.localStateEncryption, 'browser-passcode-aes-256-gcm');
  assert.equal(bootstrap.providers[0].secret, undefined);
  assert.equal(bootstrap.providers[0].hasKey, true);
  assert.equal(bootstrap.receipts.some((receipt) => receipt.detail.includes('direct browser HTTPS request')), true);
  const local = await context.HexiGridStandalone.request('/api/on-device/providers', { method: 'POST', body: JSON.stringify({ models: [{ id: 'local-qa' }] }) });
  const localAgent = await context.HexiGridStandalone.request('/api/agents', { method: 'POST', body: JSON.stringify({ name: 'Local QA', model: `provider:${local.provider.id}:local-qa` }) });
  await context.HexiGridStandalone.request(roomPath, { method: 'PATCH', body: JSON.stringify({ agentIds: [localAgent.agent.id] }) });
  await context.HexiGridStandalone.request('/api/usage/budget', { method: 'PUT', body: JSON.stringify({ tokens: 1000, expectedTokens: null, approved: true }) });
  const localTrace = { roomId: createdRoom.room.id, turnRequestId: 'local-browser-turn', parentMessageId: result.room.messages.find(item => item.role === 'user').id };
  const reservation = await context.HexiGridStandalone.request('/api/usage/reserve', { method: 'POST', body: JSON.stringify({
    model: localAgent.agent.model, agentId: localAgent.agent.id, inputText: 'Browser local inference prompt', maxOutputTokens: 512, ...localTrace
  }) });
  const reply = { agentId: localAgent.agent.id, content: 'Local reply', inputTokens: 2, outputTokens: 3, inputText: 'Browser local inference prompt', usageReservationId: reservation.reservationId, replyId: 'standalone-retry', ...localTrace, elapsedMs: 57 };
  const saveReply = body => context.HexiGridStandalone.request(`${roomPath}/messages/browser`, { method: 'POST', body: JSON.stringify(body) });
  const first = await saveReply(reply);
  const repeated = await saveReply(reply);
  assert.equal(repeated.alreadySaved, true);
  assert.equal(repeated.message.id, first.message.id);
  assert.equal(repeated.room.messages.filter(item => item.browserReplyId === reply.replyId).length, 1);
  assert.deepEqual(saved.usage.filter(item => item.agentId === localAgent.agent.id).map(item => [item.inputTokens, item.outputTokens, item.estimated, item.unconfirmed]), [[2, 3, false, undefined]],
    'browser-room settlement updates the reserved ledger row exactly once');
  const browserMessage = first.message;
  const browserUsage = saved.usage.find(item => item.id === browserMessage.usageId);
  const browserReceipt = saved.receipts.find(item => item.roomId === createdRoom.room.id && item.turnRequestId === localTrace.turnRequestId && item.agentId === localAgent.agent.id);
  assert.equal(browserMessage.parentMessageId, localTrace.parentMessageId);
  assert.equal(browserUsage.turnRequestId, localTrace.turnRequestId);
  assert.equal(browserUsage.elapsedMs, 57);
  assert.equal(browserReceipt.parentMessageId, localTrace.parentMessageId);
  await assert.rejects(() => saveReply({ ...reply, content: 'Different content' }), /different local reply/);
  await assert.rejects(() => saveReply({ ...reply, replyId: '<invalid>' }), /Invalid local reply ID/);
  await assert.rejects(() => saveReply({ ...reply, agentId: createdAgent.agent.id }), /not a participant/);
  const afterRetry = await context.HexiGridStandalone.request('/api/bootstrap');
  assert.equal(afterRetry.usage.filter(item => item.agentId === localAgent.agent.id).length, 1);
  await context.HexiGridStandalone.request('/api/usage/budget', { method: 'PUT', body: JSON.stringify({ tokens: null, expectedTokens: 1000, approved: true }) });

  const quietAgent = await context.HexiGridStandalone.request('/api/agents', { method: 'POST', body: JSON.stringify({ name: 'Quiet QA', model: `provider:${local.provider.id}:local-qa` }) });
  await context.HexiGridStandalone.request(roomPath, { method: 'PATCH', body: JSON.stringify({ agentIds: [localAgent.agent.id, quietAgent.agent.id] }) });
  const noReply = { agentId: quietAgent.agent.id, content: '[NO_REPLY]', inputTokens: 4, outputTokens: 2, replyId: 'standalone-silent-retry' };
  const silent = await saveReply(noReply);
  assert.equal(silent.silent, true);
  assert.equal(Object.hasOwn(silent, 'message'), false);
  assert.equal(silent.room.messages.some(item => item.browserReplyId === noReply.replyId || item.content === '[NO_REPLY]'), false);
  const silentRetry = await saveReply(noReply);
  assert.equal(silentRetry.alreadySaved, true);
  assert.equal(silentRetry.silent, true);
  await assert.rejects(() => saveReply({ ...noReply, content: 'A different response' }), /different local reply/);
  const afterSilentRetry = await context.HexiGridStandalone.request('/api/bootstrap');
  assert.equal(afterSilentRetry.usage.filter(item => item.agentId === quietAgent.agent.id).length, 1, 'silent inference still counts once');
  assert.match(afterSilentRetry.activity[0].text, /chose not to reply in this group/);
  assert.equal(Object.hasOwn(afterSilentRetry.rooms.find(item => item.id === createdRoom.room.id), 'browserNoReplyReceipts'), false);

  const retired = { id: 'meta-ai-app', kind: 'android-app', packageName: 'com.facebook.aura' };
  for (const models of [[retired], [retired.id], ['local-qa', retired]]) {
    await assert.rejects(() => context.HexiGridStandalone.request('/api/on-device/providers', {
      method: 'POST', body: JSON.stringify({ models })
    }), { status: 400, message: /retired/ });
  }
  const oldProvider = { ...local.provider, id: 'old-provider', modelIds: [retired.id], modelMeta: [retired] };
  const oldModel = `provider:${oldProvider.id}:${retired.id}`;
  saved.providers.push(structuredClone(oldProvider));
  saved.agents.find(item => item.id === quietAgent.agent.id).model = oldModel;
  const preserved = structuredClone(saved);
  const snapshot = await context.HexiGridStandalone.request('/api/bootstrap');
  const disabled = snapshot.providers.find(item => item.id === oldProvider.id);
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.retired, true);
  assert.equal(disabled.modelIds.length, 0);
  const exposed = await context.HexiGridStandalone.request('/api/models');
  assert.equal(exposed.models.some(item => item.id === oldModel), false);
  assert.ok(exposed.models.some(item => item.id === localAgent.agent.model && item.browser && item.local));
  await assert.rejects(() => context.HexiGridStandalone.request('/api/usage/reserve', {
    method: 'POST', body: JSON.stringify({ model: oldModel, inputText: 'Do not dispatch.' })
  }), { status: 409, message: /retired/ });
  await assert.rejects(() => saveReply({ agentId: quietAgent.agent.id, content: 'Rejected reply' }), { status: 409, message: /retired/ });
  assert.deepEqual(saved, preserved, 'rejected routes leave the saved connection, profile, history and usage unchanged');
});

test('Android standalone runtime persists owner notes through its encrypted workspace vault', async () => {
  let saved = null; let unlocked = false;
  const vault = {
    status: async () => ({ configured: Boolean(saved), unlocked }),
    setup: async (_passcode, initial) => { saved = structuredClone(initial); unlocked = true; },
    unlock: async () => { unlocked = true; return structuredClone(saved); },
    lock: () => { unlocked = false; },
    read: () => { if (!unlocked) throw new Error('Unlock this phone first.'); return structuredClone(saved); },
    write: async next => { saved = structuredClone(next); },
    writeProjection: async (project, authorize) => { authorize(saved); saved = project(structuredClone(saved)); },
    replaceFromBackup: async next => { saved = structuredClone(next); return saved; }
  };
  const context = baseContext({ document: { addEventListener() {}, querySelector: () => null } }); context.window = context;
  context.HexiGridBrowserVault = vault;
  vm.runInContext(await read('standalone-memory.js'), context);
  vm.runInContext(await read('standalone-runtime.js'), context);
  await context.HexiGridStandalone.request('/api/auth/setup', { method: 'POST', body: JSON.stringify({ password: 'long Android passcode' }) });
  const { agent } = await context.HexiGridStandalone.request('/api/agents', { method: 'POST', body: JSON.stringify({ name: 'Phone agent' }) });
  const created = await context.HexiGridStandalone.request(`/api/agents/${agent.id}/memories`, { method: 'POST', body: JSON.stringify({ content: 'Phone notes remain encrypted', valid_while: 'While the device uses this workspace' }) });
  assert.equal(saved.memories[0].id, created.memory.id);
  assert.equal(created.memory.status, 'active');
  const recalled = await context.HexiGridStandalone.request(`/api/agents/${agent.id}/memories?depth=2`);
  assert.equal(recalled.memories[0].content, 'Phone notes remain encrypted');
  assert.equal(recalled.memories[0].valid_while, 'While the device uses this workspace');
  await context.HexiGridStandalone.request('/api/auth/logout', { method: 'POST' });
  await context.HexiGridStandalone.request('/api/auth/login', { method: 'POST', body: JSON.stringify({ password: 'long Android passcode' }) });
  const afterRestart = await context.HexiGridStandalone.request(`/api/agents/${agent.id}/memories?depth=2`);
  assert.equal(afterRestart.memories[0].id, created.memory.id);
  assert.equal(afterRestart.memories[0].content, 'Phone notes remain encrypted');
  assert.equal(saved.receipts.some(receipt => receipt.action === 'memory:owner-note-create' && !receipt.detail.includes('Phone notes remain encrypted')), true);
});

test('direct browser network failure points to the provider address and browser support', async () => {
  const context = baseContext({ fetch: async () => { throw new TypeError('CORS'); } }); context.window = context;
  vm.runInContext(await read('creation-routes.js'), context);
  vm.runInContext(await read('browser-providers.js'), context);
  await assert.rejects(
    () => context.HexiGridBrowserProviders.discover({ baseUrl: 'https://blocked.example/v1', apiStyle: 'openai-chat' }, 'key'),
    (error) => error.code === 'DIRECT_BROWSER_UNAVAILABLE' && /address.*accepts connections from this browser/.test(error.message)
  );
});

test('standalone machine routes return live agents and dynamically discovered models', async () => {
  let saved = null; let unlocked = false;
  const vault = {
    status: async () => ({ configured: Boolean(saved), unlocked }),
    setup: async (_passcode, initial) => { saved = structuredClone(initial); unlocked = true; },
    unlock: async () => { unlocked = true; return structuredClone(saved); },
    lock: () => { unlocked = false; },
    read: () => structuredClone(saved),
    write: async (next) => { saved = structuredClone(next); },
    replaceFromBackup: async (next) => { saved = structuredClone(next); }
  };
  const context = baseContext(); context.window = context; context.HexiGridBrowserVault = vault;
  context.HexiGridBrowserProviders = { cleanUrl: (value) => value, discover: async () => ({ models: [{ id: 'current-model', label: 'Current model' }], message: 'Connected.' }) };
  vm.runInContext(await read('standalone-runtime.js'), context);
  await context.HexiGridStandalone.request('/api/auth/setup', { method: 'POST', body: JSON.stringify({ password: 'long browser passcode' }) });
  const connected = await context.HexiGridStandalone.request('/api/providers', { method: 'POST', body: JSON.stringify({ name: 'Current provider', baseUrl: 'https://provider.example/v1', apiKey: 'private' }) });
  await context.HexiGridStandalone.request('/api/agents', { method: 'POST', body: JSON.stringify({ name: 'Agent', model: `provider:${connected.provider.id}:current-model` }) });
  const agents = await context.HexiGridStandalone.request('/api/agents');
  const models = await context.HexiGridStandalone.request('/api/models');
  assert.equal(agents.agents.length, 1);
  assert.equal(models.models[0].label, 'Current model');
  assert.equal(JSON.stringify(models).includes('private'), false);
});

test('standalone provider chat dispatch requires the provider chat capability', async () => {
  const runtime = await read('standalone-runtime.js');
  const start = runtime.indexOf('function routeForModel(state, modelId) {');
  const end = runtime.indexOf('\n  function addReceipt(', start);
  assert.ok(start >= 0 && end > start);
  const context = baseContext();
  context.window = context;
  vm.runInContext(await read('creation-routes.js'), context);
  const routeForModel = vm.runInContext(`${runtime.slice(start, end)}; routeForModel`, context);
  const provider = { id: 'scope-test', baseUrl: 'https://api.x.ai/v1', apiStyle: 'openai-chat', capabilities: ['image'], modelIds: ['image-only'] };
  const state = { providers: [provider] };
  assert.equal(routeForModel(state, 'provider:scope-test:image-only'), null);
  provider.capabilities.push('chat');
  provider.modelIds.push('chat-model', 'grok-imagine-image');
  assert.equal(routeForModel(state, 'provider:scope-test:grok-imagine-image'), null);
  assert.equal(routeForModel(state, 'provider:scope-test:chat-model').model, 'chat-model');
  delete provider.capabilities;
  assert.equal(routeForModel(state, 'provider:scope-test:chat-model').model, 'chat-model', 'legacy provider records default to chat');
});

test('direct browser provider errors cannot reflect secrets or untrusted response text', async () => {
  const fetch = async () => new Response(JSON.stringify({ error: { message: 'reflected browser-key and hostile text' } }), { status: 500, headers: { 'content-type': 'application/json' } });
  const context = baseContext({ fetch, Response }); context.window = context;
  vm.runInContext(await read('creation-routes.js'), context);
  vm.runInContext(await read('browser-providers.js'), context);
  await assert.rejects(
    () => context.HexiGridBrowserProviders.discover({ baseUrl: 'https://provider.example/v1', apiStyle: 'openai-chat' }, 'browser-key'),
    (error) => !error.message.includes('browser-key') && !error.message.includes('hostile text') && /HTTP 500/.test(error.message)
  );
});
