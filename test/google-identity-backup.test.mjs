import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { portableAgentProfiles, encryptAgentProfileSnapshot, synchronizeAgentProfiles } from '../public/agent-profile-sync.mjs';

const readSource = (relativePath) => readFileSync(new URL(relativePath, import.meta.url), 'utf8');

function between(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start + startMarker.length);
  assert.ok(start >= 0 && end > start, `Expected source section between ${startMarker} and ${endMarker}`);
  return source.slice(start, end);
}

function sourceLine(source, marker) {
  const start = source.indexOf(marker);
  const end = source.indexOf('\n', start);
  assert.ok(start >= 0 && end > start, `Expected source declaration ${marker}`);
  return source.slice(start, end).trimEnd();
}

test('workspace sync labels follow enablement, recovery, and review', () => {
  const source = readSource('../public/google-backup.js');
  const state = { data: { settings: { sync: {} } } };
  const context = { state, agentProfileSyncNeedsReview: false, workspaceRecordsConflict: false };
  const readLabel = runInNewContext(`${between(source, 'function workspaceSyncActionLabel()', 'function renderSync()')}
    workspaceSyncActionLabel`, context);
  assert.equal(readLabel(), 'Enable workspace sync');
  state.data.settings.sync.workspaceAgentProfilesEnabled = true;
  assert.equal(readLabel(), 'Sync workspace now');
  context.agentProfileSyncNeedsReview = true;
  assert.equal(readLabel(), 'Review workspace sync');
  state.data.settings.sync.canRestoreGoogleWorkspace = true;
  assert.equal(readLabel(), 'Open saved workspace');
});

test('saved chat changes bring forward the existing encrypted workspace sync', () => {
  const source = readSource('../public/google-backup.js');
  const state = { data: {
    settings: { auth: { googleLinked: true }, sync: { workspaceAgentProfilesEnabled: true } },
    agents: [], rooms: [{ id: 'saved-chat', name: 'Saved chat', messages: [] }],
  } };
  const timers = new Map();
  let timerId = 0;
  const context = {
    state, navigator: { onLine: true },
    document: { hidden: false, querySelector: () => ({ classList: { contains: () => true } }) },
    setTimeout: (_callback, delay) => { timers.set(++timerId, delay); return timerId; },
    clearTimeout: id => timers.delete(id),
  };
  const { render, inFlight } = runInNewContext(`
    let googleAccount = { uid: 'fixture-subject' };
    let agentProfileSyncNeedsReview = false, workspaceSyncInFlight = false, agentProfileSyncInFlight = false;
    let lastAgentProfileSync, agentProfileSyncTimer, lastRenderedWorkspaceRevision;
    let nextAgentProfileSync = Date.now() + 30_000;
    ${between(source, 'function workspaceCanSyncProfiles(', 'async function reviewGoogleAgentProfiles(')}
    ${between(source, 'function scheduleRenderedWorkspaceSync(', "window.addEventListener('hexigrid:rendered'")}
    ({ render: scheduleRenderedWorkspaceSync, inFlight: () => { agentProfileSyncInFlight = true; } });
  `, context);
  assert.match(source, /addEventListener\('hexigrid:rooms-synced', scheduleRenderedWorkspaceSync\)/);
  render();
  const regular = [...timers.entries()][0];
  assert.ok(regular[1] > 2_000);
  state.data.rooms[0].messages.push({ id: 'saved-message' });
  render();
  assert.deepEqual([...timers.entries()], [[regular[0] + 1, 2_000]]);
  render();
  assert.equal(timerId, regular[0] + 1);
  inFlight();
  state.data.rooms[0].messages.push({ id: 'received-message' });
  render();
  assert.equal(timerId, regular[0] + 1);
  context.document.hidden = true;
  render();
  assert.equal(timers.size, 0);
});

test('temporary Google sign-in stays open when the workspace fails to load and retries without changing the local choice', async () => {
  const source = readSource('../public/auth-ui.js');
  const code = between(source, 'async function submitGoogleAuth', "document.querySelector('#authGoogle').addEventListener");
  const recovery = between(source, 'function retryPendingGoogleWorkspace(options)', 'async function submitAuth');
  const feedback = { textContent: '' };
  const remember = { checked: false, disabled: false };
  const button = { disabled: false };
  const preferences = new Map();
  const calls = [];
  let account = null;
  let load = false;
  let driveAvailable = false;
  const gate = { classList: { contains: () => false } };
  const window = { HexiGridGoogle: { native: true, current: () => account }, HexiGridPreferences: preferences,
    connectHexiGridGoogle: async () => account,
    async finishHexiGridGoogleSetup(_account, options) {
      calls.push(options?.interactive === false ? 'restore-on-reconnect' : 'restore');
      if (!driveAvailable) throw new Error('Google Drive is unavailable.');
    } };
  const submit = runInNewContext(recovery + '\n' + code + '\nsubmitGoogleAuth', {
    desktopGuest: false, authSetupMode: false, googleSetupInProgress: false,
    currentAuthStatus: {}, pendingGoogleWorkspace: null, pendingGoogleWorkspaceAttempt: undefined,
    signOutPreference: 'signed-out', temporaryGooglePreference: 'temporary',
    isStandaloneBrowser: () => true, signedOutHere: () => false,
    document: { querySelector: key => key === '#authFeedback' ? feedback : gate, getElementById: () => remember },
    window, showAuthGate() {}, maybeShowOnboarding: () => calls.push('onboarding'),
    api: async (route, request) => {
      calls.push(route);
      assert.deepEqual(JSON.parse(request.body), { temporary: true });
      return {};
    },
    refresh: async () => load, applyWorkspaceTheme() {}, hideAuthGate: () => calls.push('hide'),
  });
  preferences.setItem = preferences.set.bind(preferences);
  await submit(button);
  assert.equal(feedback.textContent, '');
  assert.equal(preferences.has('temporary'), false);
  assert.deepEqual(calls, []);

  account = { uid: 'fixture-google-owner' };
  await submit(button);
  assert.deepEqual(calls, ['/api/auth/workspace']);
  assert.match(feedback.textContent, /try again/i);
  assert.equal(button.disabled, false);
  assert.equal(remember.disabled, false);
  assert.equal(remember.checked, false);

  load = true;
  await submit(button);
  assert.deepEqual(calls, ['/api/auth/workspace', 'restore']);
  assert.match(feedback.textContent, /Drive is unavailable/);
  driveAvailable = true;
  await window.retryPendingHexiGridGoogleWorkspace({ interactive: false });
  assert.deepEqual(calls, ['/api/auth/workspace', 'restore', 'restore-on-reconnect', 'hide', 'onboarding']);
  assert.equal(feedback.textContent, '');
});

test('an interrupted Android workspace restore retries on reconnect without replacing local work or requesting consent', async () => {
  const source = readSource('../public/google-backup.js');
  const resume = between(source, 'let workspaceRecovery;', 'async function enableGoogleWorkspaceSync')
    .replace("import('/google-workspace-backup.mjs')", 'Promise.resolve(keysModule)');
  const finish = between(source, 'window.finishHexiGridGoogleSetup =', "document.addEventListener('click'");
  assert.match(source, /addEventListener\('online', retryGoogleWorkspaceOnReconnect\)/);
  const account = { uid: 'fixture-owner' };
  let current = account, reads = 0, writes = 0, locked = false, failDrive = false;
  let releaseDrive;
  const driveOptions = [];
  const feedback = { textContent: '' };
  const sync = { canRestoreGoogleWorkspace: true };
  const navigator = { onLine: false };
  const window = { HexiGridGoogle: {
    native: true, current: () => current,
    async downloadBackup(_id, options) {
      driveOptions.push(options.interactive);
      if (failDrive) throw new Error('Google Drive is temporarily unavailable.');
      return new Promise(resolve => { releaseDrive = () => resolve({ format: 'fixture-envelope' }); });
    },
  } };
  const state = { data: { settings: { sync } } };
  const context = { window, state, navigator, googleAccount: account, workspaceSyncInFlight: false, workspaceRecoveryIssue: '',
    renderGoogleSummary() {},
    document: { querySelector: id => id === '#syncFeedback' ? feedback : { classList: { contains: cls => cls === 'hidden' && !locked } } },
    keysModule: { googleWorkspaceKeys: () => ({ read: async () => { reads++; return { fileId: 'fixture-snapshot', key: 'fixture-key' }; } }) },
    async api(route, options) {
      assert.equal(route, '/api/backup/import');
      assert.equal(JSON.parse(options.body).googleWorkspaceFileId, 'fixture-snapshot');
      writes++;
      return { state: { settings: {} } };
    },
    async refresh() { sync.canRestoreGoogleWorkspace = false; },
  };
  const reconnect = runInNewContext(resume + '\n' + finish + '\nretryGoogleWorkspaceOnReconnect', context);
  await assert.rejects(window.finishHexiGridGoogleSetup(account), /Reconnect to the internet/);
  assert.equal(reads, 0);
  assert.match(feedback.textContent, /Reconnect to the internet/);
  navigator.onLine = true;
  locked = true;
  await reconnect();
  assert.equal(reads, 0);
  locked = false;
  failDrive = true;
  await reconnect();
  assert.match(feedback.textContent, /temporarily unavailable/);
  failDrive = false;
  const changedAccount = reconnect();
  await new Promise(resolve => setImmediate(resolve));
  current = { uid: 'different-fixture-owner' };
  releaseDrive();
  await changedAccount;
  assert.equal(writes, 0);
  current = account;
  const recovering = reconnect();
  await new Promise(resolve => setImmediate(resolve));
  await reconnect();
  releaseDrive();
  await recovering;
  assert.equal(feedback.textContent, '');
  assert.equal(writes, 1);
  await reconnect();
  assert.deepEqual(driveOptions, [false, false, false]);
});

test('a signed-in Google account exposes workspace sync when it supports it', () => {
  const source = readSource('../public/google-backup.js');
  const summary = between(source, 'function renderGoogleSummary() {', 'async function connectGoogle(');
  const elements = Object.fromEntries(['#googleSummaryBadge', '#googleSummaryCopy', '#googleSummaryButton'].map(id => [id, { textContent: '', dataset: {}, classList: { toggle() {} } }]));
  const context = { googleAccount: { email: 'owner@example.test' }, state: { data: { settings: { sync: {} } } },
    googleReady: () => true, document: { querySelector: id => elements[id] } };
  runInNewContext(`${summary}\nrenderGoogleSummary();`, context);
  assert.equal(elements['#googleSummaryBadge'].textContent, 'IDENTITY CONNECTED');
  assert.match(elements['#googleSummaryCopy'].textContent, /Enable encrypted sync/);
  assert.equal(elements['#googleSummaryButton'].dataset.googleAction, 'sync-agents');
  context.googleAccount = null;
  runInNewContext('renderGoogleSummary();', context);
  assert.equal(elements['#googleSummaryBadge'].textContent, 'OPTIONAL');
  assert.equal(elements['#googleSummaryButton'].dataset.googleAction, 'connect');
});

test('Google workspace recovery uses its own authenticated record and rejects a stale publish', async () => {
  const { googleWorkspaceKeys } = await import('../public/google-workspace-backup.mjs');
  const uid = 'google-workspace-fixture';
  const token = 'synthetic-firebase-token';
  let selected = uid;
  let stored;
  const version = '2026-12-03T18:00:00.000000Z';
  const google = { current: () => ({ uid: selected }), idToken: async () => token };
  const keys = googleWorkspaceKeys(google, uid, async (input, options) => {
    const url = new URL(input);
    assert.equal(url.origin, 'https://firestore.googleapis.com');
    assert.equal(url.pathname.split('/').at(-1), uid);
    assert.equal(options.headers.authorization, `Bearer ${token}`);
    assert.equal(options.redirect, 'error');
    if (options.method === 'GET' && !stored) return Response.json({ error: { message: `Document /documents/hexigridWorkspaceKeys/${uid} not found.` } }, { status: 404 });
    if (options.method === 'PATCH' && url.searchParams.get('currentDocument.exists') === 'false') {
      assert.equal(stored, undefined);
      stored = { ...JSON.parse(options.body), updateTime: version };
    } else if (options.method === 'PATCH') {
      if (url.searchParams.get('currentDocument.updateTime') !== stored.updateTime) {
        return Response.json({ error: { status: 'FAILED_PRECONDITION' } }, { status: 400 });
      }
      const field = url.searchParams.get('updateMask.fieldPaths');
      assert.ok(['fileId', 'recordsFileId'].includes(field));
      assert.deepEqual(Object.keys(JSON.parse(options.body).fields), [field]);
      Object.assign(stored.fields, JSON.parse(options.body).fields);
      stored.updateTime = field === 'fileId' ? '2026-12-03T18:01:00.000000Z' : '2026-12-03T18:02:00.000000Z';
    }
    return Response.json(stored);
  });
  assert.equal(await keys.read(), null);
  const first = await keys.create();
  assert.match(first.key, /^[a-f0-9]{64}$/);
  assert.equal(first.fileId, '');
  const active = await keys.publish(first, 'fixture-drive-file');
  assert.equal(active.fileId, 'fixture-drive-file');
  assert.equal(active.key, first.key);
  assert.deepEqual(await keys.read(), active);
  await assert.rejects(keys.publish(first, 'stale-drive-file'), { code: 'WORKSPACE_CHANGED' });
  const withRecords = await keys.publishRecords(active, 'fixture-compact-file');
  assert.equal(withRecords.fileId, active.fileId);
  assert.equal(withRecords.recordsFileId, 'fixture-compact-file');
  await assert.rejects(keys.publishRecords(active, 'stale-compact-file'), { code: 'WORKSPACE_CHANGED' });
  selected = 'other-account';
  await assert.rejects(keys.read(), /account changed/);
});

test('encrypted workspace records merge later chats without sharing device state', async () => {
  await import('../public/browser-crypto.js');
  const { applyGoogleWorkspaceRecordChanges, googleWorkspaceRecordChanges, mergeGoogleWorkspaceRecords,
    openGoogleWorkspaceRecords, projectGoogleWorkspaceRecords, sealGoogleWorkspaceRecords } = await import('../public/google-workspace-backup.mjs');
  const room = { id: 'room-qa', name: 'Saved chat', createdAt: '2026-12-03T17:00:00.000Z', agentIds: [], messages: [],
    replyChain: { status: 'running' }, pendingHandoffs: [{ capability: 'private' }] };
  const initial = { settings: { owner: { displayName: 'Owner' }, approvalPolicy: 'ask', auth: { hash: 'local-only' } }, rooms: [room], memories: [] };
  const pc = structuredClone(initial);
  const phone = structuredClone(initial);
  const message = (id, content, minutes) => ({ id, role: 'user', content, createdAt: `2026-12-03T17:0${minutes}:00.000Z`, deviceToken: 'not portable' });
  pc.rooms[0].messages.push(message('msg-pc', 'Saved on desktop', 1));
  phone.rooms[0].messages.push(message('msg-phone', 'Saved offline', 2));
  phone.settings.owner.displayName = 'New display name';
  const base = projectGoogleWorkspaceRecords(initial);
  const local = projectGoogleWorkspaceRecords(pc);
  const remote = projectGoogleWorkspaceRecords(phone);
  const merged = mergeGoogleWorkspaceRecords({ base, local, remote });
  assert.deepEqual(merged.conflicts, []);
  const changes = googleWorkspaceRecordChanges(local, merged.records);
  assert.throws(() => applyGoogleWorkspaceRecordChanges(pc, changes, { busyChat: () => true }), { status: 409 });
  assert.equal(pc.settings.owner.displayName, 'Owner');
  applyGoogleWorkspaceRecordChanges(pc, changes);
  assert.deepEqual(projectGoogleWorkspaceRecords(pc), merged.records);
  assert.equal(pc.settings.auth.hash, 'local-only');
  assert.equal(pc.settings.approvalPolicy, 'ask');
  assert.equal(pc.rooms[0].replyChain.status, 'running');
  assert.equal(pc.rooms[0].messages[0].deviceToken, 'not portable');
  assert.equal(pc.rooms[0].messages[1].deviceToken, undefined);
  assert.throws(() => applyGoogleWorkspaceRecordChanges(pc, changes), { status: 409 });
  assert.equal(mergeGoogleWorkspaceRecords({ base, local: { ...base, 'preference:display-name': 'PC' }, remote }).conflicts[0].key, 'preference:display-name');
  const subject = 'fixture-google-workspace';
  const baseFileId = 'fixture-original-workspace';
  const key = '8'.repeat(64);
  const envelope = await sealGoogleWorkspaceRecords({ subject, baseFileId, records: merged.records }, key);
  assert.doesNotMatch(JSON.stringify(envelope), /Saved offline|New display name|local-only/);
  assert.deepEqual(await openGoogleWorkspaceRecords({ subject, envelope }, key), { subject, baseFileId, records: merged.records });
  await assert.rejects(openGoogleWorkspaceRecords({ subject: 'other-fixture-account', envelope }, key), /signed-in workspace/);
});

test('workspace record sync publishes and receives against the same base without overwriting an offline edit', async () => {
  const { synchronizeGoogleWorkspaceRecords } = await import('../public/google-workspace-backup.mjs');
  const baseFileId = 'fixture-initial-file';
  let fileId = baseFileId;
  const files = new Map([[baseFileId, { 'preference:display-name': 'Owner' }]]);
  const cloud = {
    head: async () => ({ baseFileId, fileId, records: structuredClone(files.get(fileId)) }),
    read: async id => structuredClone(files.get(id)),
    publish: async (head, records) => {
      assert.equal(head.fileId, fileId);
      fileId = `fixture-${files.size}-file`;
      files.set(fileId, structuredClone(records));
      return fileId;
    },
  };
  function device() {
    let revision = baseFileId;
    const records = structuredClone(files.get(baseFileId));
    return { records, sync: () => synchronizeGoogleWorkspaceRecords({ cloud, local: {
      read: async () => ({ records: structuredClone(records), fileId: revision }),
      commit: async update => {
        assert.equal(update.expectedFileId, revision);
        for (const { key, before, after } of update.changes) {
          assert.deepEqual(records[key] ?? null, before);
          records[key] = after;
        }
        revision = update.fileId;
      },
    } }) };
  }
  const desktop = device();
  const android = device();
  desktop.records['message:room:desktop'] = { content: 'Desktop message' };
  android.records['message:room:android'] = { content: 'Offline phone message' };
  assert.equal((await desktop.sync()).status, 'synced');
  assert.equal((await android.sync()).status, 'synced');
  assert.equal((await desktop.sync()).status, 'synced');
  assert.deepEqual(android.records, desktop.records);
  assert.equal((await desktop.sync()).status, 'in-sync');
  assert.equal(files.size, 3);
  desktop.records['preference:display-name'] = 'Desktop edit';
  android.records['preference:display-name'] = 'Phone edit';
  await desktop.sync();
  const stalled = await android.sync();
  assert.equal(stalled.status, 'conflict');
  assert.equal(android.records['preference:display-name'], 'Phone edit');
  assert.equal(files.get(fileId)['preference:display-name'], 'Desktop edit');
});

test('the exact assistant model survives encrypted workspace revisions without replacing the device default', async () => {
  await import('../public/browser-crypto.js');
  const { applyGoogleWorkspaceRecordChanges, googleWorkspaceFingerprint, googleWorkspaceRecordChanges,
    mergeGoogleWorkspaceRecords, openGoogleWorkspaceRecords, projectGoogleWorkspaceRecords,
    sealGoogleWorkspaceRecords } = await import('../public/google-workspace-backup.mjs');
  const subject = 'fixture-workspace-assistant';
  const key = 'a'.repeat(64);
  const baseFileId = 'fixture-assistant-root';
  const preference = 'preference:assistant-model';
  const windows = { settings: { assistantModel: 'harness:codex:model:gpt-5.4', model: 'windows-default' } };
  const android = { rooms: [], memories: [], settings: { model: 'android-default' } };
  const base = projectGoogleWorkspaceRecords(android);
  const records = projectGoogleWorkspaceRecords(windows);
  const envelope = await sealGoogleWorkspaceRecords({ subject, baseFileId, records }, key);
  assert.equal(envelope.purpose, 'google-workspace-records-v10');
  const revision = await openGoogleWorkspaceRecords({ subject, envelope }, key);
  const merged = mergeGoogleWorkspaceRecords({ base, local: base, remote: revision.records });
  assert.deepEqual(merged.conflicts, []);
  applyGoogleWorkspaceRecordChanges(android, googleWorkspaceRecordChanges(base, merged.records));
  assert.equal(android.settings.assistantModel, windows.settings.assistantModel);
  assert.equal(android.settings.model, 'android-default');
  const originalFingerprint = await googleWorkspaceFingerprint(android);
  android.settings.assistantModel = 'provider:existing-provider:vendor/exact-model';
  assert.notEqual(await googleWorkspaceFingerprint(android), originalFingerprint);
  const edited = projectGoogleWorkspaceRecords(android);
  assert.equal(mergeGoogleWorkspaceRecords({ base: records, local: edited, remote: base }).records[preference], android.settings.assistantModel);
  assert.equal(mergeGoogleWorkspaceRecords({ base: records, local: base, remote: edited }).records[preference], android.settings.assistantModel);
  assert.equal(mergeGoogleWorkspaceRecords({ base, local: records, remote: edited }).conflicts[0].key, preference);
  const unsafe = `provider:existing-provider:sk-${'a'.repeat(32)}`;
  assert.equal(projectGoogleWorkspaceRecords({ settings: { assistantModel: unsafe } })[preference], undefined);
  assert.throws(() => applyGoogleWorkspaceRecordChanges(android,
    [{ key: preference, before: android.settings.assistantModel, after: unsafe }]), { status: 400 });
});

test('a moved message keeps one encrypted record and its project context across devices', async () => {
  await import('../public/browser-crypto.js');
  const { applyGoogleWorkspaceRecordChanges, googleWorkspaceRecordChanges, mergeGoogleWorkspaceRecords,
    openGoogleWorkspaceRecords, projectGoogleWorkspaceRecords, sealGoogleWorkspaceRecords } = await import('../public/google-workspace-backup.mjs');
  const createdAt = '2026-12-03T10:00:00Z';
  const sourceMessage = { id: 'saved-message', role: 'user', content: 'Keep this message', createdAt, memoryProjectId: 'First-project' };
  const original = { rooms: ['original-chat', 'next-chat', 'third-chat'].map(id => ({ id, name: id, createdAt,
    messages: id === 'original-chat' ? [sourceMessage] : [] })), memories: [], settings: {} };
  const base = projectGoogleWorkspaceRecords(original);
  const messageKey = 'message:original-chat:saved-message';
  const scopeKey = 'scope:original-chat:saved-message';
  const destination = roomId => ({ ...base, [messageKey]: { ...base[messageKey], movedToRoomId: roomId } });
  const moved = destination('next-chat');
  const subject = 'fixture-moved-message';
  const key = 'd'.repeat(64);
  const envelope = await sealGoogleWorkspaceRecords({ subject, baseFileId: 'fixture-move-root', records: moved }, key);
  assert.equal(envelope.purpose, 'google-workspace-records-v11');
  const revision = await openGoogleWorkspaceRecords({ subject, envelope }, key);
  const changes = googleWorkspaceRecordChanges(base, revision.records);
  assert.deepEqual(changes.map(change => change.key), [messageKey]);
  const phone = structuredClone(original);
  assert.throws(() => applyGoogleWorkspaceRecordChanges(phone, changes, { busyChat: id => id === 'next-chat' }), { status: 409 });
  assert.deepEqual(phone, original);
  assert.throws(() => applyGoogleWorkspaceRecordChanges(phone, googleWorkspaceRecordChanges(base, destination('missing-chat'))), { status: 409 });
  assert.deepEqual(phone, original);
  applyGoogleWorkspaceRecordChanges(phone, changes);
  assert.deepEqual(phone.rooms[0].messages, []);
  assert.equal(phone.rooms[1].messages[0].id, sourceMessage.id);
  assert.equal(phone.rooms[1].messages[0].memoryProjectId, sourceMessage.memoryProjectId);
  assert.deepEqual(projectGoogleWorkspaceRecords(phone), moved);

  const concurrent = destination('third-chat');
  assert.deepEqual(mergeGoogleWorkspaceRecords({ base, local: moved, remote: concurrent }).conflicts.map(conflict => conflict.key), [messageKey]);
  const selected = { ...concurrent, [scopeKey]: { projectId: 'Second-project' } };
  applyGoogleWorkspaceRecordChanges(phone, googleWorkspaceRecordChanges(moved, selected));
  assert.equal(phone.rooms[1].messages.length, 0);
  assert.equal(phone.rooms[2].messages[0].memoryProjectId, 'Second-project');
  assert.deepEqual(projectGoogleWorkspaceRecords(phone), selected);
  applyGoogleWorkspaceRecordChanges(phone, googleWorkspaceRecordChanges(selected, base));
  assert.deepEqual(phone.rooms.map(room => room.messages.length), [1, 0, 0]);
  assert.deepEqual(projectGoogleWorkspaceRecords(phone), base);
});

test('encrypted workspace sync transfers saved calls and preserves an explicit deletion', async () => {
  await import('../public/browser-crypto.js');
  const { applyGoogleWorkspaceRecordChanges, googleWorkspaceRecordChanges, mergeGoogleWorkspaceRecords,
    openGoogleWorkspaceRecords, projectGoogleWorkspaceRecords, sealGoogleWorkspaceRecords } = await import('../public/google-workspace-backup.mjs');
  const subject = 'fixture-saved-calls';
  const key = 'c'.repeat(64);
  const baseFileId = 'fixture-saved-calls-root';
  const createdAt = '2026-12-03T20:00:00Z';
  const entry = { role: 'user', agentId: null, speaker: 'You', text: 'Saved call line', createdAt };
  const transcript = { id: 'transcript-fixture', title: 'Saved call', roomId: 'room-fixture', agentId: 'agent-fixture', createdAt,
    callSessionId: 'local-session-fixture', entries: [entry] };
  const empty = { rooms: [], memories: [], liveTranscripts: [], settings: {} };
  const windows = { ...empty, liveTranscripts: [transcript], activeCall: { entries: [{ ...entry, text: 'Unfiled live audio' }] } };
  const initial = projectGoogleWorkspaceRecords(empty);
  const records = projectGoogleWorkspaceRecords(windows);
  const recordKey = `transcript:${transcript.id}`;
  const envelope = await sealGoogleWorkspaceRecords({ subject, baseFileId, records }, key);
  assert.equal(envelope.purpose, 'google-workspace-records-v12');
  const revision = await openGoogleWorkspaceRecords({ subject, envelope }, key);
  assert.doesNotMatch(JSON.stringify(revision), /local-session-fixture|Unfiled live audio/);
  const android = structuredClone(empty);
  applyGoogleWorkspaceRecordChanges(android, googleWorkspaceRecordChanges(initial, revision.records));
  assert.deepEqual(android.liveTranscripts[0].entries, [entry]);
  assert.equal(android.liveTranscripts[0].roomId, transcript.roomId);

  const deleted = projectGoogleWorkspaceRecords({ ...empty, deletedLiveTranscripts: [{ id: transcript.id }] });
  const merged = mergeGoogleWorkspaceRecords({ base: records, local: records, remote: deleted });
  assert.deepEqual(merged.conflicts, []);
  applyGoogleWorkspaceRecordChanges(android, googleWorkspaceRecordChanges(records, merged.records));
  assert.deepEqual(android.liveTranscripts, []);
  assert.deepEqual(android.deletedLiveTranscripts, [{ id: transcript.id }]);
  assert.deepEqual(mergeGoogleWorkspaceRecords({ base: deleted, local: deleted, remote: initial }).records, deleted);
  const edited = { ...records, [recordKey]: { ...records[recordKey], entries: [entry, { ...entry, text: 'Additional saved line' }] } };
  assert.deepEqual(mergeGoogleWorkspaceRecords({ base: records, local: edited, remote: deleted }).conflicts.map(item => item.key), [recordKey]);
  const invalid = { ...records[recordKey], callSessionId: 'unauthorized-field' };
  assert.throws(() => applyGoogleWorkspaceRecordChanges(android, [{ key: recordKey, before: deleted[recordKey], after: invalid }]), { status: 400 });
});

test('encrypted work mode edits sync once per chat and surface conflicts', async () => {
  await import('../public/browser-crypto.js');
  const { chatApprovalPolicy, chatWorkMode, setChatApprovalPolicy, setChatWorkMode } = await import('../public/chat-work-mode.mjs');
  const { applyGoogleWorkspaceRecordChanges, googleWorkspaceRecordChanges, mergeGoogleWorkspaceRecords,
    openGoogleWorkspaceRecords, projectGoogleWorkspaceRecords, sealGoogleWorkspaceRecords } = await import('../public/google-workspace-backup.mjs');
  const createdAt = '2026-12-03T20:00:00Z';
  const desktop = { settings: { workMode: 'converse', approvalPolicy: 'full' }, memories: [],
    rooms: ['research-chat', 'build-chat'].map(id => ({ id, name: id, createdAt, defaultWorkMode: 'converse', messages: [], agentIds: ['agent-one', 'agent-two'] })) };
  const android = structuredClone(desktop);
  android.settings.approvalPolicy = 'ask';
  setChatApprovalPolicy(desktop.rooms[1], 'review', 'full', desktop.settings.approvalPolicy);
  const base = projectGoogleWorkspaceRecords(desktop);
  setChatWorkMode(desktop.rooms[1], 'build', 'converse');
  setChatWorkMode(android.rooms[0], 'research', 'converse');
  const local = projectGoogleWorkspaceRecords(android);
  const remote = projectGoogleWorkspaceRecords(desktop);
  const { records, conflicts } = mergeGoogleWorkspaceRecords({ base, local, remote });
  assert.deepEqual(conflicts, []);
  const subject = 'fixture-chat-work-modes';
  const key = 'e'.repeat(64);
  const envelope = await sealGoogleWorkspaceRecords({ subject, baseFileId: 'fixture-chat-mode-root', records }, key);
  assert.equal(envelope.purpose, 'google-workspace-records-v13');
  const revision = await openGoogleWorkspaceRecords({ subject, envelope }, key);
  applyGoogleWorkspaceRecordChanges(android, googleWorkspaceRecordChanges(local, revision.records));
  assert.equal(chatWorkMode(android.rooms[0]), 'research');
  assert.equal(chatWorkMode(android.rooms[1]), 'build');
  assert.deepEqual(android.settings, { workMode: 'converse', approvalPolicy: 'ask' });
  assert.equal(chatApprovalPolicy(android.rooms[1], android.settings.approvalPolicy), 'ask', 'approval overrides stay on the device that set them');
  assert.equal(chatApprovalPolicy(desktop.rooms[1], desktop.settings.approvalPolicy), 'review');

  const modeKey = 'work-mode:build-chat';
  const concurrent = { ...local, [modeKey]: { mode: 'goal' } };
  assert.deepEqual(mergeGoogleWorkspaceRecords({ base, local: concurrent, remote }).conflicts.map(item => item.key), [modeKey]);
  assert.throws(() => applyGoogleWorkspaceRecordChanges(android,
    [{ key: modeKey, before: records[modeKey], after: { mode: 'research', approvalPolicy: 'full' } }]), { status: 400 });
  const fresh = { rooms: [], memories: [], settings: {} };
  applyGoogleWorkspaceRecordChanges(fresh, googleWorkspaceRecordChanges({}, revision.records));
  assert.equal(chatWorkMode(fresh.rooms.find(room => room.id === 'build-chat')), 'build');
});

test('workspace sync upgrades the legacy revision and preserves device credentials and connection policy', async () => {
  await import('../public/browser-crypto.js');
  const crypto = globalThis.HexiGridBrowserCrypto;
  const { applyGoogleWorkspaceRecordChanges, googleWorkspaceRecordChanges, googleWorkspaceRecordCloud,
    openGoogleWorkspaceRecords, projectGoogleWorkspaceRecords, synchronizeGoogleWorkspaceRecords } = await import('../public/google-workspace-backup.mjs');
  const subject = 'fixture-google-workspace';
  const key = '8'.repeat(64);
  const baseFileId = 'fixture-initial-file';
  const previousFileId = 'fixture-legacy-file';
  const provider = { id: 'provider-demo', name: 'Demo provider', baseUrl: 'https://api.example.test/v1', apiStyle: 'openai-chat',
    modelIds: ['demo-model'], enabled: true, hasKey: true, secret: 'private-local-key', credentialRef: 'private-vault-ref', maxInputTokens: 1_000 };
  const root = { rooms: [], memories: [], providers: [provider, { ...provider, id: 'provider-local', baseUrl: 'http://localhost:4321', local: true }],
    settings: { auth: { googleSubject: subject }, owner: { displayName: 'Original' }, workspaceTheme: 'aurora-dark', modelPolicy: 'all-models', workMode: 'research' } };
  const desktop = structuredClone(root);
  desktop.settings.owner.displayName = 'Legacy edit';
  delete desktop.settings.workspaceTheme;
  desktop.settings.modelPolicy = 'free-only';
  desktop.providers[0].maxInputTokens = 2_000;
  const legacy = { subject, baseFileId, records: { 'preference:display-name': 'Legacy edit' } };
  const files = new Map([[baseFileId, await crypto.encryptWithPassphrase(root, key, 'google-workspace')],
    [previousFileId, await crypto.encryptWithPassphrase(legacy, key, 'google-workspace-records')]]);
  let headId = previousFileId;
  const drive = {
    downloadWorkspaceBackup: async id => files.get(id),
    uploadWorkspaceRecords: async envelope => {
      assert.equal(envelope.purpose, 'google-workspace-records-v4');
      files.set('fixture-upgraded-file', envelope);
      return 'fixture-upgraded-file';
    },
  };
  const keys = { publishRecords: async (record, next) => { assert.equal(record.recordsFileId, headId); headId = next; } };
  async function sync(workspace, fileId) {
    return synchronizeGoogleWorkspaceRecords({ cloud: googleWorkspaceRecordCloud({ keys, drive, subject,
      record: { fileId: baseFileId, recordsFileId: headId, key }, cache: new Map(), checkAccount() {} }, crypto),
    local: { read: async () => ({ fileId, records: projectGoogleWorkspaceRecords(workspace) }),
      commit: async ({ changes }) => applyGoogleWorkspaceRecordChanges(workspace, changes) } });
  }
  assert.equal((await sync(desktop, previousFileId)).status, 'synced');
  assert.equal(desktop.settings.workspaceTheme, 'aurora-dark');
  const latest = await openGoogleWorkspaceRecords({ subject, envelope: files.get(headId) }, key, crypto);
  assert.equal(latest.records['preference:display-name'], 'Legacy edit');
  assert.equal(latest.records['preference:model-policy'], 'free-only');
  assert.equal(latest.records['provider:provider-demo'].maxInputTokens, 2_000);
  assert.doesNotMatch(JSON.stringify(latest), /provider-local|private-local-key|private-vault-ref|workMode/);
  const phone = structuredClone(root);
  phone.providers[0].secret = 'different-phone-key';
  phone.settings.workMode = 'converse';
  assert.equal((await sync(phone, baseFileId)).status, 'synced');
  assert.equal(phone.settings.workMode, 'converse');
  assert.equal(phone.providers[0].maxInputTokens, 2_000);
  assert.equal(phone.providers[0].secret, 'different-phone-key');
  const withNewProvider = { ...projectGoogleWorkspaceRecords(phone), 'provider:provider-new': {
    ...latest.records['provider:provider-demo'], id: 'provider-new', name: 'New provider',
  } };
  applyGoogleWorkspaceRecordChanges(phone, googleWorkspaceRecordChanges(projectGoogleWorkspaceRecords(phone), withNewProvider));
  assert.deepEqual(phone.providers.at(-1), { ...withNewProvider['provider:provider-new'], kind: 'browser-cloud', enabled: false,
    hasKey: false, requiresLocalApproval: true });
  const before = latest.records['provider:provider-demo'];
  const providerChange = after => [{ key: 'provider:provider-demo', before, after }];
  assert.throws(() => applyGoogleWorkspaceRecordChanges(phone, providerChange({ ...before, secret: 'injected' })), { status: 400 });
  assert.throws(() => applyGoogleWorkspaceRecordChanges(phone, providerChange({ ...before, baseUrl: 'https://other.example.test/v1' })), { status: 409 });
  assert.equal(phone.providers[0].baseUrl, provider.baseUrl);
  assert.equal(phone.providers[0].secret, 'different-phone-key');
});

test('workspace goals travel with later encrypted revisions without sharing device permissions', async () => {
  await import('../public/browser-crypto.js');
  const crypto = globalThis.HexiGridBrowserCrypto;
  const workspace = await import('../public/google-workspace-backup.mjs');
  const subject = 'fixture-workspace-goals';
  const baseFileId = 'fixture-goals-root';
  const oldHead = 'fixture-goals-v4';
  const key = 'w'.repeat(64);
  const timestamp = '2026-12-03T10:00:00Z';
  const root = { rooms: [], memories: [], settings: { auth: { googleSubject: subject }, workMode: 'plan',
    activeGoal: { id: 'old-fixture-goal', title: 'Original workspace goal', status: 'active', createdAt: timestamp, updatedAt: timestamp } } };
  const records = workspace.projectGoogleWorkspaceRecords(root);
  delete records['preference:workspace-goals'];
  const files = new Map([[baseFileId, await crypto.encryptWithPassphrase(root, key, 'google-workspace')],
    [oldHead, await workspace.sealGoogleWorkspaceRecords({ subject, baseFileId, records }, key, crypto)]]);
  assert.equal(files.get(oldHead).purpose, 'google-workspace-records-v4');
  let headId = oldHead;
  const drive = {
    downloadWorkspaceBackup: async id => files.get(id),
    uploadWorkspaceRecords: async envelope => {
      const id = `fixture-goals-version-${files.size}`;
      files.set(id, envelope);
      return id;
    },
  };
  const keys = { publishRecords: async (previous, next) => { assert.equal(previous.recordsFileId, headId); headId = next; } };
  function device(mode, initialFileId) {
    const local = structuredClone(root);
    local.settings.workMode = mode;
    local.settings.approvalPolicy = 'ask';
    let fileId = initialFileId;
    return { local, async sync() {
      const cloud = workspace.googleWorkspaceRecordCloud({ subject, keys, drive, cache: new Map(), checkAccount() {},
        record: { fileId: baseFileId, recordsFileId: headId, key } }, crypto);
      return workspace.synchronizeGoogleWorkspaceRecords({ cloud, local: {
        read: async () => ({ fileId, records: workspace.projectGoogleWorkspaceRecords(local) }),
        commit: async update => { workspace.applyGoogleWorkspaceRecordChanges(local, update.changes); fileId = update.fileId; },
      } });
    } };
  }
  const pc = device('plan', oldHead);
  const phone = device('converse', oldHead);
  pc.local.settings.activeGoal = { id: 'fixture-goal', title: 'Cross-device goal', status: 'active',
    description: 'Carry this goal across devices', createdAt: timestamp, updatedAt: timestamp, privateGrant: 'must stay local' };
  assert.equal((await pc.sync()).status, 'synced');
  assert.equal(files.get(headId).purpose, 'google-workspace-records-v5');
  assert.equal((await phone.sync()).status, 'synced');
  assert.equal(phone.local.settings.activeGoal.title, 'Cross-device goal');
  assert.equal(phone.local.settings.activeGoal.privateGrant, undefined);
  assert.equal(phone.local.settings.workMode, 'converse');
  assert.equal(phone.local.settings.approvalPolicy, 'ask');
  phone.local.settings.goalHistory = [{ ...phone.local.settings.activeGoal, status: 'archived', archivedAt: timestamp, archivedStatus: 'active' }];
  phone.local.settings.activeGoal = null;
  assert.equal((await phone.sync()).status, 'synced');
  assert.equal((await pc.sync()).status, 'synced');
  assert.equal(pc.local.settings.activeGoal.status, 'idle');
  assert.equal(pc.local.settings.goalHistory[0].title, 'Cross-device goal');
  const newDevice = device('converse', null);
  assert.equal((await newDevice.sync()).status, 'synced');
  assert.equal(newDevice.local.settings.goalHistory[0].id, 'fixture-goal');
});

test('workspace record sync keeps Chat Memory projects and their original message scopes across devices', async () => {
  const workspace = await import('../public/google-workspace-backup.mjs');
  await import('../public/browser-crypto.js');
  const key = 'p'.repeat(64);
  const subject = 'fixture-project-owner';
  const baseFileId = 'fixture-project-root';
  const createdAt = '2026-12-03T10:00:00Z';
  const windows = { rooms: [{ id: 'project-room', name: 'Project chat', createdAt, memoryProjectId: 'Selected-project',
    defaultWorkMode: 'plan', messages: [
      { id: 'saved-prompt', role: 'user', content: 'Saved prompt', createdAt, memoryProjectId: 'Earlier-project' },
      { id: 'unscoped-prompt', role: 'user', content: 'Unscoped prompt', createdAt, memoryProjectId: null },
    ] }], memories: [], settings: {} };
  const records = workspace.projectGoogleWorkspaceRecords(windows);
  const legacy = Object.fromEntries(Object.entries(records).filter(([key]) => !key.startsWith('scope:')));
  let published = legacy;
  const cloud = { head: async () => ({ fileId: 'fixture-project-head', baseFileId, records: published }),
    read: async () => legacy, publish: async (_previous, records) => { published = records; return 'fixture-project-new'; } };
  const sync = device => workspace.synchronizeGoogleWorkspaceRecords({ cloud, local: {
    read: async () => ({ fileId: 'fixture-project-head', records: workspace.projectGoogleWorkspaceRecords(device) }),
    commit: async ({ changes }) => workspace.applyGoogleWorkspaceRecordChanges(device, changes),
  } });
  assert.equal((await sync(windows)).status, 'synced');
  const envelope = await workspace.sealGoogleWorkspaceRecords({ subject, baseFileId, records: published }, key);
  assert.equal(envelope.purpose, 'google-workspace-records-v7');
  const opened = await workspace.openGoogleWorkspaceRecords({ subject, envelope }, key);
  const phone = { rooms: [], memories: [], settings: {} };
  workspace.applyGoogleWorkspaceRecordChanges(phone, workspace.googleWorkspaceRecordChanges({}, opened.records));
  assert.equal(phone.rooms[0].memoryProjectId, 'Selected-project');
  assert.equal(phone.rooms[0].messages[0].memoryProjectId, 'Earlier-project');
  assert.equal(phone.rooms[0].messages[1].memoryProjectId ?? null, null);
  assert.equal(phone.rooms[0].defaultWorkMode, 'converse');

  phone.rooms[0].memoryProjectId = null;
  const cleared = workspace.projectGoogleWorkspaceRecords(phone);
  const beforeClear = structuredClone(windows);
  workspace.applyGoogleWorkspaceRecordChanges(windows, workspace.googleWorkspaceRecordChanges(published, cleared));
  assert.equal(windows.rooms[0].memoryProjectId, null);
  assert.equal(windows.rooms[0].messages[0].memoryProjectId, 'Earlier-project');
  assert.equal(windows.rooms[0].defaultWorkMode, 'plan');
  const change = { key: 'scope:project-room', before: { projectId: null }, after: { projectId: 'another-project' } };
  assert.throws(() => workspace.applyGoogleWorkspaceRecordChanges(windows, [change], { busyChat: () => true }), { status: 409 });
  assert.throws(() => workspace.applyGoogleWorkspaceRecordChanges(windows, [{ ...change, after: { projectId: 'owner-notes' } }]), { status: 400 });
  assert.deepEqual(workspace.mergeGoogleWorkspaceRecords({ base: records, local: cleared, remote: legacy }).records, cleared);
  const other = workspace.projectGoogleWorkspaceRecords(beforeClear);
  other['scope:project-room'] = { projectId: 'other-project' };
  assert.equal(workspace.mergeGoogleWorkspaceRecords({ base: records, local: cleared, remote: other }).conflicts[0].key, 'scope:project-room');
});

test('workspace record sync carries selected voices and preserves local calling permission', async () => {
  await import('../public/browser-crypto.js');
  const { applyGoogleWorkspaceRecordChanges, googleWorkspaceRecordChanges, openGoogleWorkspaceRecords,
    mergeGoogleWorkspaceRecords, projectGoogleWorkspaceRecords, sealGoogleWorkspaceRecords,
    synchronizeGoogleWorkspaceRecords } = await import('../public/google-workspace-backup.mjs');
  const provider = { id: 'voice-provider', name: 'Voice provider', baseUrl: 'https://api.example.test/v1', apiStyle: 'openai-chat',
    modelIds: ['speech-model'], capabilities: ['speech'], credentialRef: 'device-secret-reference' };
  const agent = { id: 'agent-voice', model: 'private-device-model', voiceProfile: {
    engine: 'browser', voiceName: 'supertonic-3:m1', rate: 1.25, pitch: 1, volume: 1, callingEnabled: true,
  } };
  const windows = { agents: [agent], providers: [provider], rooms: [], memories: [], settings: {} };
  const phone = structuredClone(windows);
  phone.agents[0].voiceProfile.callingEnabled = false;
  phone.providers[0].credentialRef = 'different-phone-credential';
  const base = projectGoogleWorkspaceRecords(windows);
  const oldRevision = { ...base };
  delete oldRevision['voice:agent-voice'];
  const migrated = mergeGoogleWorkspaceRecords({ base, local: base, remote: oldRevision });
  assert.deepEqual(migrated.conflicts, []);
  assert.equal(migrated.records['voice:agent-voice'].voiceName, 'supertonic-3:m1');
  windows.agents[0].voiceProfile = { ...agent.voiceProfile, engine: 'provider', providerId: provider.id, model: 'speech-model', voiceId: 'custom-voice-id' };
  const fromWindows = projectGoogleWorkspaceRecords(windows);
  const key = 'v'.repeat(64);
  const subject = 'fixture-voice-owner';
  const envelope = await sealGoogleWorkspaceRecords({ subject, baseFileId: 'fixture-voice-root', records: fromWindows }, key);
  assert.equal(envelope.purpose, 'google-workspace-records-v6');
  const opened = await openGoogleWorkspaceRecords({ subject, envelope }, key);
  assert.doesNotMatch(JSON.stringify(opened), /callingEnabled|device-secret-reference|private-device-model/);
  applyGoogleWorkspaceRecordChanges(phone, googleWorkspaceRecordChanges(projectGoogleWorkspaceRecords(phone), opened.records));
  assert.equal(phone.agents[0].voiceProfile.voiceId, 'custom-voice-id');
  assert.equal(phone.agents[0].voiceProfile.callingEnabled, false);
  assert.equal(phone.providers[0].credentialRef, 'different-phone-credential');
  phone.agents[0].voiceProfile = { ...phone.agents[0].voiceProfile, engine: 'browser', voiceName: '', rate: 1 };
  const backToDesktop = googleWorkspaceRecordChanges(fromWindows, projectGoogleWorkspaceRecords(phone));
  applyGoogleWorkspaceRecordChanges(windows, backToDesktop);
  assert.equal(windows.agents[0].voiceProfile.callingEnabled, true);
  assert.equal(windows.agents[0].voiceProfile.voiceName, '');
  assert.equal(windows.agents[0].voiceProfile.providerId, '');
  const clear = backToDesktop[0].after;
  assert.throws(() => applyGoogleWorkspaceRecordChanges(windows, [{
    key: 'voice:agent-voice', before: clear, after: { ...clear, callingEnabled: false },
  }]), { status: 400 });
  assert.equal((await synchronizeGoogleWorkspaceRecords({
    local: { read: async () => ({ records: projectGoogleWorkspaceRecords(windows), fileId: 'fixture-v4-head' }) },
    cloud: {
      head: async () => ({ fileId: 'fixture-v4-head', records: oldRevision }),
      publish: () => assert.fail('Default voices alone do not rewrite a previous-format revision'),
    },
  })).status, 'in-sync');
});

test('Android sign-in sets an offline PIN without opening legacy profile sync', async () => {
  const account = { uid: 'fixture-owner' };
  const password = 'fixture-only-sync-password';
  const pin = '0342';
  const revision = 'fixture-revision-id';
  const elements = new Map();
  const handlers = new Map();
  const element = selector => {
    if (!elements.has(selector)) {
      const classes = new Set();
      elements.set(selector, { classList: {
        add: name => classes.add(name), remove: name => classes.delete(name), contains: name => classes.has(name),
        toggle: (name, enabled) => enabled ? classes.add(name) : classes.delete(name),
      }, setAttribute() {}, addEventListener: (type, listener) => handlers.set(`${selector}:${type}`, listener) });
    }
    return elements.get(selector);
  };
  const cryptoWindow = {};
  runInNewContext(readSource('../public/browser-crypto.js'), { window: cryptoWindow, crypto: globalThis.crypto,
    TextEncoder, TextDecoder, Uint8Array, atob, btoa });
  const crypto = cryptoWindow.HexiGridBrowserCrypto;
  const profiles = portableAgentProfiles([{ id: 'agent-desktop', name: 'Fixture desktop agent' }]);
  const envelope = await encryptAgentProfileSnapshot({ subject: account.uid, revision, agents: profiles, passphrase: password }, crypto);
  const calls = [];
  let configured = false;
  let savedProfiles;
  let approvedPassword = 'wrong-fixture-password';
  const notices = [];
  const window = {
    HexiGridGoogle: { native: true, available: () => true, current: () => account,
      async openAgentProfileDrive({ uid, interactive }) {
        assert.equal(uid, account.uid);
        assert.equal(interactive, true);
        calls.push('approve-drive');
        return {
          listRevisions: async () => [revision],
          readRevision: async id => { assert.equal(id, revision); calls.push('read-encrypted-profiles'); return envelope; },
          reserveRevision: async () => assert.fail('A new device should read the existing revision'),
        };
      },
      listBackups: async () => assert.fail('Google agent setup must never request full backups'),
    },
    connectHexiGridGoogle: async options => { assert.equal(options.openWorkspace, undefined); calls.push('google'); return account; },
    hexigridModal: async () => { calls.push('confirm-agent-sync'); return [approvedPassword]; },
  };
  const context = { window, document: { querySelector: element, body: element('body') }, isStandaloneBrowser: () => true,
    state: { data: { settings: { sync: { canRestoreGoogleWorkspace: true } } } }, googleAccount: account, agentProfileSyncInFlight: false, agentProfileSyncNeedsReview: false,
    workspaceCanSyncProfiles: () => false,
    lastAgentProfileSync: undefined, workspaceRecoveryIssue: '', renderGoogleSummary() {},
    notify: message => notices.push(message), refresh: async () => calls.push('refresh'), applyWorkspaceTheme() {},
    reviewGoogleAgentProfiles: () => assert.fail('Matching profiles need no conflict review'),
    syncModule: { synchronizeAgentProfiles: options => synchronizeAgentProfiles(options, crypto) },
    async api(route, options) {
      if (route === '/api/auth/status' || route === '/api/auth/workspace') return { configured, authenticated: configured, googleWorkspace: route === '/api/auth/workspace' };
      const body = options.body && JSON.parse(options.body);
      if (route === '/api/auth/pin') {
        calls.push('create-offline-vault');
        assert.equal(configured, false);
        assert.equal(options.method, 'PUT');
        assert.equal(body.pin, pin);
        configured = true;
        return { ok: true };
      }
      assert.equal(options.headers['x-hexigrid-agent-sync-subject'], account.uid);
      assert.equal(configured, true);
      if (route === '/api/agent-profile-sync') {
        if (options.method !== 'PUT') return { enabled: false, version: null, profiles: [], checkpoint: null };
        calls.push('save-profiles');
        assert.equal(body.enable, true);
        assert.equal(body.approved, true);
        savedProfiles = body.profiles;
        return { enabled: true, version: 'fixture-local-version', profiles: body.profiles };
      }
      assert.equal(route, '/api/agent-profile-sync/key');
      assert.equal(body.passphrase, password);
      calls.push('protect-sync-password');
    },
  };
  const sync = between(readSource('../public/google-backup.js'), 'async function syncGoogleAgentProfiles(', "document.addEventListener('click'")
    .replace("import('/agent-profile-sync.mjs')", 'Promise.resolve(syncModule)');
  window.resumeHexiGridGoogleWorkspace = async value => {
    assert.equal(value, account);
    assert.equal(element('#authGate').classList.contains('hidden'), false);
    assert.match(element('#authFeedback').textContent, /checking for your saved workspace/i);
    calls.push('recover-workspace');
    return true;
  };
  const runLegacySync = runInNewContext(sync + '\n' + readSource('../public/auth-ui.js') + '\nsyncGoogleAgentProfiles', context);
  assert.equal(await window.checkWorkspaceAuth(), false);
  await handlers.get('#authGoogle:click')();
  assert.deepEqual(calls, ['google']);
  assert.equal(element('#authPasswordLabel').textContent, 'PIN');
  assert.equal(element('#authPassword').minLength, 4);
  assert.equal(element('#authPasswordConfirm').minLength, 4);
  assert.equal(element('#authConfirmWrap').classList.contains('hidden'), false);
  const submit = () => handlers.get('#authForm:submit')({ preventDefault() {} });
  element('#authPassword').value = pin;
  element('#authPasswordConfirm').value = pin;
  await submit();
  assert.equal(configured, true);
  assert.equal(savedProfiles, undefined);
  assert.deepEqual(notices, []);
  assert.deepEqual(calls.splice(1), ['create-offline-vault', 'refresh', 'recover-workspace', 'refresh']);
  await assert.rejects(runLegacySync(true), /passcode is not correct/);
  calls.splice(1);
  approvedPassword = password;
  await runLegacySync(true);
  assert.deepEqual(calls.slice(1), ['confirm-agent-sync', 'approve-drive', 'read-encrypted-profiles', 'save-profiles', 'protect-sync-password', 'refresh']);
  assert.deepEqual(savedProfiles, profiles);
  assert.equal(element('#authGate').classList.contains('hidden'), true);
  assert.equal(element('#authPassword').value, '');
});

const serverSource = readSource('../server.mjs');
const googleRoute = between(
  serverSource,
  "  if (method === 'POST' && pathname === '/api/auth/google/firebase') {",
  "  if (method === 'POST' && pathname === '/api/auth/recover') {",
);

function routeHarness(sync) {
  const state = { settings: { auth: {}, sync } };
  const receipts = [];
  let authenticated = false;
  let saves = 0;
  const context = {
    method: 'POST',
    pathname: '/api/auth/google/firebase',
    req: {},
    res: {},
    state,
    loginLimit: () => ({ blocked: false, retryAfter: 0 }),
    readBody: async () => ({ idToken: 'fixture-firebase-id-token' }),
    verifyFirebaseIdToken: async (idToken) => {
      assert.equal(idToken, 'fixture-firebase-id-token');
      return { subject: 'fixture-google-subject', email: 'owner@example.test', name: 'Fixture Owner' };
    },
    authStatus: () => ({ configured: Boolean(state.settings.auth.configured), authenticated }),
    safeEqual: (left, right) => left === right,
    recordLoginFailure: () => ({ blocked: false, retryAfter: 0 }),
    clearLoginFailures: () => {},
    addReceipt: (receipt) => receipts.push(receipt),
    addActivity: () => {},
    saveState: async () => { saves += 1; },
    startOrRefreshSession: () => { authenticated = true; return 'fixture-session'; },
    json: (_res, status, payload, headers) => ({ status, payload, headers }),
  };
  const invoke = runInNewContext(`(async function invokeGoogleIdentityRoute() {\n${googleRoute}\n})`, context);
  return { invoke, state, receipts, context, get saves() { return saves; } };
}

test('a cryptographically verified linked Google owner can sign in after other failed attempts', async () => {
  const harness = routeHarness({ enabled: false });
  harness.state.settings.auth = { configured: true, googleSubject: 'fixture-google-subject' };
  harness.context.loginLimit = () => ({ blocked: true, retryAfter: 600 });
  let verified = false, cleared = false;
  const verify = harness.context.verifyFirebaseIdToken;
  harness.context.verifyFirebaseIdToken = async token => { verified = true; return verify(token); };
  harness.context.clearLoginFailures = () => { cleared = true; };
  const response = await harness.invoke();
  assert.equal(response.status, 200);
  assert.equal(response.payload.auth.authenticated, true);
  assert.equal(verified, true);
  assert.equal(cleared, true);
});

test('Google lockout still rejects wrong accounts, invalid tokens and unlinked identities', async () => {
  for (const scenario of ['wrong-account', 'invalid-token', 'unlinked']) {
    const harness = routeHarness({ enabled: false });
    harness.state.settings.auth = scenario === 'unlinked' ? {} : { configured: true, googleSubject: 'owner-subject' };
    harness.context.loginLimit = () => ({ blocked: true, retryAfter: 600 });
    harness.context.verifyFirebaseIdToken = async () => {
      if (scenario === 'invalid-token') throw new Error('Invalid signature');
      return { subject: 'different-subject', email: 'other@example.test' };
    };
    let sessionOpened = false, cleared = false;
    harness.context.startOrRefreshSession = () => { sessionOpened = true; };
    harness.context.clearLoginFailures = () => { cleared = true; };
    const response = await harness.invoke();
    assert.equal(response.status, 429, scenario);
    assert.equal(sessionOpened, false, scenario);
    assert.equal(cleared, false, scenario);
    assert.equal(response.payload.retryAfter, 600, scenario);
    assert.equal(harness.receipts.length, 0, scenario);
  }
});

test('first and repeated Google identity login preserve disabled sync and record identity only', async () => {
  const sync = { enabled: false, provider: 'google-drive', status: 'not_configured', encrypted: true, lastSyncAt: null };
  const originalSync = structuredClone(sync);
  const harness = routeHarness(sync);

  const first = await harness.invoke();
  assert.equal(first.status, 200);
  assert.equal(first.payload.auth.authenticated, true);
  assert.strictEqual(harness.state.settings.sync, sync);
  assert.deepEqual(sync, originalSync);
  assert.equal(harness.saves, 1);
  assert.equal(harness.receipts.length, 1);
  assert.match(harness.receipts[0].detail, /Google identity was linked/);
  assert.doesNotMatch(harness.receipts[0].detail, /Drive app-data access.*linked|Drive app-data granted/);

  const repeated = await harness.invoke();
  assert.equal(repeated.status, 200);
  assert.strictEqual(harness.state.settings.sync, sync);
  assert.deepEqual(sync, originalSync);
  assert.equal(harness.saves, 1);
  assert.equal(harness.receipts.length, 1);
});

test('Google identity login leaves an existing Drive backup opt-in intact', async () => {
  const sync = { enabled: true, provider: 'google-drive', status: 'connected', encrypted: true, lastSyncAt: '2026-10-04T12:00:00.000Z' };
  const originalSync = structuredClone(sync);
  const harness = routeHarness(sync);

  const response = await harness.invoke();
  assert.equal(response.status, 200);
  assert.strictEqual(harness.state.settings.sync, sync);
  assert.deepEqual(sync, originalSync);
});

test('identity OAuth token does not satisfy Drive consent; Drive popup token does', async () => {
  const clientSource = readSource('../client/firebase-google.js');
  const clientFunctions = between(clientSource, 'function publicAccount(', 'async function driveRequest(');
  const declarations = [
    sourceLine(clientSource, 'let driveToken ='),
    sourceLine(clientSource, 'let driveAccountUid ='),
    sourceLine(clientSource, 'let connectionPromise ='),
    sourceLine(clientSource, 'let driveConnectionPromise ='),
  ].join('\n');
  const provider = { type: 'identity' };
  const driveProvider = { type: 'drive-consent' };
  const identityUser = { uid: 'fixture-owner', email: 'owner@example.test', displayName: 'Fixture Owner' };
  const identityResult = { user: identityUser, credential: { accessToken: 'identity-only-token' } };
  const driveResult = { user: identityUser, credential: { accessToken: 'drive-appdata-token' } };
  const popupProviders = [];
  const auth = { currentUser: identityUser, authStateReady: async () => {} };
  const context = {
    auth,
    provider,
    driveProvider,
    authPersistence: {},
    setPersistence: async () => {},
    GoogleAuthProvider: { credentialFromResult: (result) => result?.credential || null },
    signInWithPopup: async (receivedAuth, requestedProvider) => {
      popupProviders.push(requestedProvider);
      const result = requestedProvider === driveProvider ? driveResult : identityResult;
      receivedAuth.currentUser = result.user;
      return result;
    },
  };
  const client = runInNewContext(`${declarations}\n${clientFunctions}\n({ prepare, connect, requireDriveToken })`, context);

  const preparedAccount = await client.prepare();
  assert.equal(preparedAccount.email, 'owner@example.test');
  assert.deepEqual(popupProviders, []);

  const account = await client.connect({ force: true });
  assert.equal(account.email, 'owner@example.test');
  assert.deepEqual(popupProviders, [provider]);

  assert.equal(await client.requireDriveToken(), 'drive-appdata-token');
  assert.deepEqual(popupProviders, [provider, driveProvider]);
  assert.equal(await client.requireDriveToken(), 'drive-appdata-token');
  assert.deepEqual(popupProviders, [provider, driveProvider]);
  popupProviders.length = 0;
  assert.equal((await client.connect({ force: true, openWorkspace: true })).uid, identityUser.uid);
  assert.equal(await client.requireDriveToken(), 'drive-appdata-token');
  assert.deepEqual(popupProviders, [driveProvider]);
});

test('Google startup resumes only an identity already linked to this workspace', async () => {
  const source = readSource('../public/google-backup.js');
  const initializer = between(source, 'async function initializeGoogle(', 'let googleRestoration;');

  async function run({ googleLinked, standalone = false }) {
    const calls = [];
    const updates = [];
    const context = {
      AbortSignal,
      googleAccount: null,
      googleReady: () => true,
      renderSync: () => {},
      setGoogleAccount: (value) => { context.googleAccount = value; updates.push(value); },
      isStandaloneBrowser: () => standalone,
      document: { querySelector: () => null },
      api: async (path, options) => {
        calls.push({ path, options });
        return { googleLinked };
      },
      window: { HexiGridGoogle: {
        prepare: async () => { calls.push({ path: 'prepare' }); return { uid: 'ambient-user', email: 'owner@example.test' }; },
        idToken: async () => { calls.push({ path: 'idToken' }); return 'fixture-id-token'; },
      } },
    };
    await runInNewContext(`(async () => { ${initializer}\n return initializeGoogle(${JSON.stringify({ googleLinked })}); })()`, context);
    return { calls, updates, account: context.googleAccount };
  }

  const freshWorkspace = await run({ googleLinked: false });
  assert.deepEqual(freshWorkspace.calls, []);
  assert.deepEqual(freshWorkspace.updates, []);
  assert.equal(freshWorkspace.account, null);

  const linkedWorkspace = await run({ googleLinked: true });
  assert.deepEqual(linkedWorkspace.calls.map(({ path }) => path), ['prepare', 'idToken', '/api/auth/google/firebase']);
  assert.equal(linkedWorkspace.calls[2].options.method, 'POST');
  assert.equal(linkedWorkspace.account.email, 'owner@example.test');

  const standaloneWorkspace = await run({ googleLinked: true, standalone: true });
  assert.deepEqual(standaloneWorkspace.calls, []);
  assert.deepEqual(standaloneWorkspace.updates, []);
  assert.equal(standaloneWorkspace.account, null);
});

function driveHarness() {
  const source = readSource('../client/firebase-google.js');
  const declarations = ['driveToken', 'driveAccountUid', 'connectionPromise', 'driveConnectionPromise']
    .map(name => sourceLine(source, `let ${name} =`)).join('\n');
  const owner = { uid: 'fixture-owner', email: 'owner@example.test' };
  const auth = { currentUser: owner, authStateReady: async () => {} };
  let result = { user: owner, credential: { accessToken: 'drive-owner-token' } };
  let popups = 0;
  let driveRequests = 0;
  const context = { auth, provider: {}, driveProvider: {}, authPersistence: {},
    setPersistence: async () => {}, GoogleAuthProvider: { credentialFromResult: value => value.credential },
    createDriveAgentProfileStore: request => ({ request }),
    fetch: async () => { driveRequests++; return new Response('{}'); },
    signInWithPopup: async () => { popups++; auth.currentUser = result.user; return result; } };
  const client = runInNewContext(`${declarations}\n${between(source, 'function publicAccount(', 'async function listBackups(')}\n({account, requireDriveToken, openAgentProfileDrive})`, context);
  return { client, auth, get popups() { return popups; }, get driveRequests() { return driveRequests; }, setResult(value) { result = value; } };
}

test('agent sync opens Drive only with consent and stops using it when the account changes', async () => {
  const h = driveHarness();
  const uid = 'fixture-owner';
  await assert.rejects(h.client.openAgentProfileDrive({ uid }), /authorization is required/);
  assert.equal(h.popups, 0);
  const store = await h.client.openAgentProfileDrive({ uid, interactive: true });
  await store.request('https://www.googleapis.com/drive/v3/files');
  assert.equal(h.popups, 1);
  assert.equal(h.driveRequests, 1);
  h.auth.currentUser = { uid: 'fixture-other' };
  await assert.rejects(store.request('https://www.googleapis.com/drive/v3/files'), /access is unavailable/);
  assert.equal(h.driveRequests, 1);
});

test('the Agent profiles control waits for the owner before opening Drive', async () => {
  const source = readSource('../public/google-backup.js');
  const action = between(source, 'function workspaceCanSyncProfiles(', "document.addEventListener('click'")
    .replace("import('/agent-profile-sync.mjs')", 'Promise.resolve(syncModule)');
  const account = { uid: 'fixture-owner' };
  const calls = [];
  let answer;
  let enabled = false;
  let protectedPassword;
  const element = { textContent: '', classList: { contains: () => true } };
  const drive = { async listRevisions() { calls.push('list'); return []; } };
  const context = {
    googleAccount: account,
    agentProfileSyncInFlight: false,
    lastAgentProfileSync: undefined,
    agentProfileSyncNeedsReview: false,
    workspaceSyncInFlight: false,
    renderGoogleSummary() {},
    navigator: { onLine: true },
    state: { data: { settings: { workMode: 'converse', sync: { agentProfilesEnabled: true } } } },
    document: { querySelector: () => element },
    api: async (route, options) => {
      assert.equal(options.headers['x-hexigrid-agent-sync-subject'], account.uid);
      if (route === '/api/agent-profile-sync/key') {
        if (options.method !== 'PUT') { calls.push('load-key'); return { passphrase: protectedPassword }; }
        calls.push('save-key');
        const { expectedVersion, approved, passphrase } = JSON.parse(options.body);
        assert.equal(expectedVersion, 'sync-version');
        assert.equal(approved, true);
        protectedPassword = passphrase;
        return { saved: true };
      }
      assert.equal(route, '/api/agent-profile-sync');
      calls.push('local');
      return { enabled, version: enabled ? 'sync-version' : null };
    },
    refresh: async () => calls.push('refresh'),
    syncModule: { synchronizeAgentProfiles: async (options) => {
      assert.equal(options.subject, account.uid);
      assert.equal(options.enable, !enabled);
      assert.equal(options.approved, !enabled);
      assert.equal(options.passphrase, answer[0]);
      calls.push('sync');
      await options.cloud.listRevisions();
      return { status: 'synced', local: { version: 'sync-version' } };
    } },
    window: {
      hexigridModal: async () => { calls.push('approval'); return answer; },
      HexiGridGoogle: { current: () => account, openAgentProfileDrive: async ({ interactive }) => { calls.push(interactive ? 'drive' : 'silent-drive'); return drive; } },
    },
  };
  const run = runInNewContext(action + '\nsyncGoogleAgentProfiles', context);
  await run();
  assert.deepEqual(calls, ['local', 'approval']);
  calls.length = 0;
  answer = ['fixture-only-agent-sync-passphrase'];
  await run();
  assert.deepEqual(calls, ['local', 'approval', 'drive', 'sync', 'list', 'save-key', 'refresh']);
  assert.equal(element.textContent, 'Agent profiles synced.');
  enabled = true;
  calls.length = 0;
  await run(false);
  assert.deepEqual(calls, ['local', 'load-key', 'silent-drive', 'sync', 'list']);
  calls.length = 0;
  context.state.data.settings.approvalPolicy = 'ask';
  await run(false);
  assert.deepEqual(calls, []);
  context.state.data.settings.approvalPolicy = 'review';
  protectedPassword = '';
  await run(false);
  assert.deepEqual(calls, ['local', 'load-key']);
});

test('a saved Google workspace enables managed agent edits without another password or consent prompt', async () => {
  const source = readSource('../public/google-backup.js');
  const action = between(source, 'function workspaceCanSyncProfiles(', "document.addEventListener('click'")
    .replace("import('/agent-profile-sync.mjs')", 'Promise.resolve(syncModule)')
    .replaceAll("import('/google-workspace-backup.mjs')", 'Promise.resolve(workspaceModule)');
  const account = { uid: 'fixture-workspace-owner' };
  const workspaceKey = '7'.repeat(64);
  const calls = [];
  let disabled = false;
  const context = {
    googleAccount: account,
    agentProfileSyncInFlight: false,
    agentProfileSyncNeedsReview: false,
    workspaceSyncInFlight: false,
    workspaceProfileRecord: undefined,
    renderGoogleSummary() {},
    workspaceRecordsCache: new Map(),
    workspaceRecordsConflict: false,
    lastAgentProfileSync: undefined,
    navigator: { onLine: true },
    state: { data: { settings: { workMode: 'converse', approvalPolicy: 'review', sync: { googleWorkspaceRestoreAvailable: true } } } },
    document: { hidden: false, documentElement: { dataset: { theme: 'aurora-light' } },
      querySelector: () => ({ classList: { contains: () => true } }) },
    workspaceModule: {
      googleWorkspaceKeys: () => ({ read: async () => { calls.push('workspace key'); return { key: workspaceKey, fileId: 'fixture-workspace-revision' }; } }),
      googleWorkspaceRecordCloud: ({ subject }) => { assert.equal(subject, account.uid); return {}; },
      synchronizeGoogleWorkspaceRecords: async ({ local }) => { await local.read(); calls.push('sync workspace records'); return { status: 'in-sync' }; },
    },
    window: {
      hexigridModal: () => assert.fail('A synced Google workspace must not require a second password.'),
      HexiGridGoogle: { current: () => account, openAgentProfileDrive: async options => {
        assert.equal(options.managed, true);
        assert.equal(options.interactive, false);
        calls.push('silent Drive');
        return {};
      } },
    },
    api: async (route, options) => {
      if (route === '/api/workspace-sync/records') { calls.push('workspace records'); return { records: {} }; }
      assert.equal(route, '/api/agent-profile-sync');
      assert.equal(options.headers['x-hexigrid-workspace-profile-sync'], '1');
      calls.push('managed checkpoint');
      return { enabled: false, disabled, version: null };
    },
    syncModule: { synchronizeAgentProfiles: async options => {
      assert.equal(options.passphrase, workspaceKey);
      assert.equal(options.enable, true);
      assert.equal(options.approved, true);
      calls.push('sync');
      return { status: 'synced', local: { version: 'fixture-checkpoint' } };
    } },
    refresh: async () => calls.push('refresh'),
  };
  const sync = runInNewContext(action + '\nsyncGoogleAgentProfiles', context);
  await sync(false);
  assert.deepEqual(calls, ['workspace key', 'managed checkpoint', 'silent Drive', 'sync', 'refresh', 'workspace key', 'workspace records', 'sync workspace records']);
  disabled = true;
  calls.length = 0;
  await sync(false);
  assert.deepEqual(calls, ['managed checkpoint']);
});

test('agent profile conflict review shows both versions and asks for an explicit choice', async () => {
  const source = readSource('../public/google-backup.js');
  const action = between(source, 'async function reviewGoogleAgentProfiles(', 'async function syncGoogleAgentProfiles(');
  const context = { document: { querySelector: () => null }, window: {} };
  const review = runInNewContext(`${action}\nreviewGoogleAgentProfiles`, context);
  const changes = [
    { id: 'fixture-scout', fields: ['instructions'], local: { name: 'Scout', instructions: 'Phone\nNotes' }, remote: { name: 'Scout', instructions: 'Computer notes' }, presentOnDevice: true },
    { id: 'fixture-deletion', fields: ['deletion'], local: { name: 'Fixture Planner' }, remote: null, presentOnDevice: true },
  ];
  context.window.hexigridModal = async ({ fields, message }) => {
    assert.equal(fields[0].value, 'Phone\nNotes');
    assert.equal(fields[1].value, 'Computer notes');
    assert.equal(fields[2].required, true);
    assert.deepEqual([...fields[3].options], ['Keep profile']);
    assert.match(message, /remove that agent from Agents/);
    return [fields[0].value, fields[1].value, 'Synced version', 'Keep profile'];
  };
  const choices = await review(changes, 'device');
  assert.equal(choices.get('fixture-scout').instructions, 'remote');
  assert.equal(choices.get('fixture-deletion').deletion, 'local');
  context.window.hexigridModal = async () => null;
  assert.equal(await review(changes, 'device'), null);
});

test('desktop agent sync opens Google consent only for a direct owner action', async () => {
  const source = readSource('../public/google-backup.js');
  const action = between(source, 'async function openDesktopAgentDrive(', 'async function syncGoogleAgentProfiles(');
  const calls = [];
  const address = 'https://accounts.google.com/o/oauth2/v2/auth?state=synthetic';
  const context = {
    URL, setTimeout: callback => queueMicrotask(callback), document: { querySelector: () => null },
    window: { open: url => calls.push(url) },
    api: async (route, options) => {
      assert.equal(route, '/api/agent-profile-sync/drive');
      const body = JSON.parse(options.body);
      calls.push(body.action);
      if (body.action === 'open') throw Object.assign(new Error('Fixture consent required'), { body: { code: 'GOOGLE_DRIVE_CONSENT' } });
      assert.equal(body.approved, true);
      if (body.action === 'begin') return { authorizationUrl: address, challenge: 'synthetic' };
      if (body.action === 'status') return { status: 'ready' };
      return { result: ['fixture-revision'] };
    },
  };
  const open = runInNewContext(`${action}\nopenDesktopAgentDrive`, context);
  await assert.rejects(open({ headers: {}, interactive: false, checkAccount() {} }), /Fixture consent required/);
  assert.deepEqual(calls, ['open']);
  calls.length = 0;
  const drive = await open({ headers: {}, interactive: true, checkAccount() {} });
  assert.deepEqual(await drive.listRevisions(), ['fixture-revision']);
  assert.deepEqual(calls, ['open', 'begin', address, 'status', 'listRevisions']);
});

test('changing Google identity invalidates the previously consented Drive token', async () => {
  const h = driveHarness();
  assert.equal(await h.client.requireDriveToken(), 'drive-owner-token');
  const other = { uid: 'fixture-other', email: 'other@example.test' };
  h.auth.currentUser = other;
  h.client.account(null);
  h.setResult({ user: other, credential: { accessToken: 'drive-other-token' } });
  assert.equal(await h.client.requireDriveToken(), 'drive-other-token');
  assert.equal(h.popups, 2);
});

test('a different-account Drive consent cannot authorize the original identity backup', async () => {
  const h = driveHarness();
  h.setResult({ user: { uid: 'fixture-other' }, credential: { accessToken: 'wrong-account-token' } });
  await assert.rejects(h.client.requireDriveToken(), /same Google account/);
  h.auth.currentUser = null;
  await assert.rejects(h.client.requireDriveToken(), /Sign in to Google/);
  assert.equal(h.popups, 1);
});

test('backup export envelope reaches upload only after the export response', async () => {
  const publicSource = readSource('../public/google-backup.js');
  const backupFunction = between(publicSource, 'async function backupToGoogle() {', 'async function chooseBackup()');
  const envelope = Object.freeze({ salt: 'fixture-salt', iv: 'fixture-iv', ciphertext: 'encrypted-fixture-payload' });
  const calls = [];
  let exportResolved = false;
  const passphrase = 'fixture-local-backup-passphrase';
  const context = {
    state: { data: { settings: {} } },
    document: { querySelector: (selector) => selector === '#googleBackupPassphrase' ? { value: passphrase } : null },
    api: async (path, options) => {
      assert.equal(path, '/api/backup/export');
      assert.equal(options.method, 'POST');
      assert.equal(JSON.parse(options.body).passphrase, passphrase);
      calls.push('export');
      exportResolved = true;
      return { envelope };
    },
    window: { HexiGridGoogle: { uploadBackup: async (receivedEnvelope) => {
      assert.equal(exportResolved, true);
      assert.strictEqual(receivedEnvelope, envelope);
      calls.push('upload');
    } } },
    notify: () => calls.push('notify'),
  };
  const backupToGoogle = runInNewContext(`${backupFunction}\nbackupToGoogle`, context);

  await backupToGoogle();
  assert.deepEqual(calls, ['export', 'upload', 'notify']);
  assert.equal(typeof envelope.ciphertext, 'string');
});

test('new-device sign-in opens the latest backup directly and retries an incorrect password', async () => {
  const clientCode = readSource('../public/google-backup.js');
  const openCode = between(clientCode, 'async function openGoogleWorkspace(', 'async function backupToGoogle()');
  const account = { uid: 'same-google-owner' };
  const envelope = { format: 'hexigrid-backup', data: 'ciphertext' };
  const calls = [];
  const optionsMatch = options => assert.equal(options.uid, account.uid);
  const window = { HexiGridGoogle: {
    current: () => account,
    listBackups: async options => { optionsMatch(options); calls.push('list'); return [{ id: 'latest' }, { id: 'older' }]; },
    downloadBackup: async (id, options) => { optionsMatch(options); calls.push(id); return envelope; },
  }, hexigridModal: async ({ message, fields }) => {
    assert.equal(fields.length, 1);
    assert.equal(fields[0].type, 'password');
    calls.push('prompt');
    return [message === 'Wrong password' ? 'correct-password' : 'incorrect-password'];
  } };
  const api = async (route, options) => {
    assert.equal(route, '/api/backup/import');
    const input = JSON.parse(options.body);
    assert.deepEqual(input.envelope, envelope);
    assert.equal(input.googleWorkspace, true);
    calls.push(input.passphrase);
    if (input.passphrase === 'incorrect-password') throw Object.assign(new Error('Wrong password'), { body: { code: 'GOOGLE_WORKSPACE_PASSWORD' } });
  };
  const open = runInNewContext(`${openCode}\nopenGoogleWorkspace`, { window, api });
  assert.equal(await open(account), true);
  assert.deepEqual(calls, ['list', 'prompt', 'latest', 'incorrect-password', 'prompt', 'correct-password']);
  window.HexiGridGoogle.listBackups = async () => [];
  calls.length = 0;
  assert.equal(await open(account), false);
  assert.deepEqual(calls, []);
});

test('workspace record sync preserves reply failures without importing connector delivery claims', async () => {
  const { applyGoogleWorkspaceRecordChanges, googleWorkspaceRecordChanges,
    projectGoogleWorkspaceRecords } = await import('../public/google-workspace-backup.mjs');
  const at = '2026-12-04T00:00:00.000Z';
  const room = { id: 'notice-room', name: 'QA chat', description: '', createdAt: at, archived: false, agentIds: [], messages: [
    { id: 'failed-reply', role: 'system', author: 'Agent', content: 'Quota unavailable', createdAt: at, delivery: 'failed' },
    { id: 'agent-reply', role: 'agent', author: 'Agent', content: 'Actual reply', createdAt: at, delivery: 'signed-link' },
  ] };
  const phone = projectGoogleWorkspaceRecords({ rooms: [room] });
  assert.equal(phone['message:notice-room:failed-reply'].delivery, 'failed');
  assert.equal(phone['message:notice-room:agent-reply'].delivery, undefined);
  const desktop = { rooms: [], agents: [], memories: [], settings: {} };
  applyGoogleWorkspaceRecordChanges(desktop, googleWorkspaceRecordChanges({}, phone));
  const receipts = desktop.rooms[0].messages;
  assert.equal(receipts.find(message => message.id === 'failed-reply').delivery, 'failed');
  assert.equal(receipts.find(message => message.id === 'agent-reply').delivery, undefined);
});
