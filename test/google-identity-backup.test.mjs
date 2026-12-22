import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { driveResponseError } from '../lib/drive-agent-profiles.mjs';
import { portableAgentProfiles, encryptAgentProfileSnapshot, synchronizeAgentProfiles } from '../public/agent-profile-sync.mjs';

const readSource = (relativePath) => readFileSync(new URL(relativePath, import.meta.url), 'utf8');

test('native Google setup opens after a verified import and refresh, tracking reconciliation errors on the same account', async () => {
  const finish = between(readSource('../public/google-backup.js'), 'window.finishHexiGridGoogleSetup =', 'function retryGoogleWorkspaceOnReconnect()')
    .replace("import('/google-workspace-backup.mjs')", 'Promise.resolve(workspaceModule)');
  const account = { uid: 'workspace-owner' };
  const record = { fileId:'file' };
  const pending = Promise.withResolvers();
  const order = [];
  const context = {
    googleAccount:account, state:{data:{settings:{sync:{canRestoreGoogleWorkspace:true}}}},
    window:{HexiGridGoogle:{native:true,current:()=>account}}, document:{querySelector:()=>null},
    workspaceModule:{googleWorkspaceKeys:()=>({read:async()=>{order.push('read');return record;}})},
    resumeGoogleWorkspace:async (owner,opts,key)=>{ assert.equal(key,record); assert.equal(owner,account); order.push('import'); return true; },
    refresh:async()=>{order.push('refresh');return true;},
    workspaceRecoveryIssue:'',workspaceSyncIssue:'',nextAgentProfileSync:0,
    renderGoogleSummary:()=>order.push('notice'),
    startGoogleAgentProfileSync:(interactive,key)=>{assert.equal(key,record);order.push('sync');return pending.promise;},
  };
  const open = runInNewContext(finish + '\nwindow.finishHexiGridGoogleSetup', context);
  assert.equal(await open(account,{reportProgress:()=>{}}),true);
  assert.deepEqual(order,['read','import','refresh','sync']);
  assert.ok(context.nextAgentProfileSync > Date.now());
  pending.reject(new Error('Sync paused'));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(context.workspaceSyncIssue,'Sync paused');
  assert.equal(order.at(-1),'notice');
  context.refresh = async()=>false;
  await assert.rejects(open(account,{reportProgress:()=>{}}),/could not load/);
  assert.equal(order.filter(step=>step==='sync').length,1);
});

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

test('desktop identity alone cannot create a Drive backup, including an interrupted first upload', async () => {
  const source = readSource('../public/google-backup.js');
  const render = between(source, 'function renderSync()', 'function renderGoogleSummary()');
  assert.match(render, /<details><summary>Manual backups<\/summary>[\s\S]*?googleBackupPassphrase[\s\S]*?<\/details>/);
  assert.doesNotMatch(render, /Backup history password/);
  const finish = between(source, 'window.finishHexiGridGoogleSetup = async', 'function retryGoogleWorkspaceOnReconnect()')
    .replace("import('/google-workspace-backup.mjs')", 'Promise.resolve(workspaceModule)');
  const account = { uid: 'fixture-workspace-owner' };
  for (const record of [null, { fileId: '' }]) {
    const signIn = runInNewContext(finish + '\nwindow.finishHexiGridGoogleSetup', {
      googleAccount: account, state: { data: { settings: { auth: { googleLinked: true } } } },
      window: { HexiGridGoogle: { current: () => account } },
      workspaceModule: { googleWorkspaceKeys: () => ({ read: async () => record }) },
      enableGoogleWorkspaceSync: () => assert.fail('A desktop identity must not initiate the first upload'),
    });
    assert.equal(await signIn(account), false);
    assert.equal(await signIn(account, { interactive: false }), false);
  }
});

test('workspace sign-in starts encrypted sync after matching Drive consent and respects sync-off', async () => {
  const source = readSource('../public/google-backup.js');
  const code = (between(source, 'async function enableGoogleWorkspaceSync()', 'async function backupToGoogle()') +
    between(source, 'window.finishHexiGridGoogleSetup = async', 'function retryGoogleWorkspaceOnReconnect()'))
    .replaceAll("import('/google-workspace-backup.mjs')", 'Promise.resolve(workspaceModule)');
  const account = { uid: 'workspace-owner' };
  const sync = { canOpenGoogleWorkspace: true, workspaceSyncTracked: false };
  const calls = [];
  const context = {
    googleAccount: account, workspaceSyncInFlight: false, workspaceRecoveryIssue: '',
    navigator: { onLine: true }, renderGoogleSummary() {}, scheduleAgentProfileSync() {},
    document: { documentElement: { dataset: {} }, querySelector: () => null },
    state: { data: { settings: { auth: { googleLinked: true }, sync } } },
    window: { HexiGridGoogle: { current: () => account, async openAgentProfileDrive({ uid, interactive }) {
      assert.equal(uid, account.uid);
      assert.equal(interactive, true);
      calls.push('Drive grant');
      return { async listRevisions() { calls.push('verify Drive'); return []; }, async uploadWorkspaceBackup(envelope) {
        assert.deepEqual(envelope, { purpose: 'google-workspace' });
        calls.push('upload envelope');
        return 'workspace-file';
      } };
    } } },
    workspaceModule: { googleWorkspaceKeys(google, uid) {
      assert.equal(uid, account.uid);
      return {
        read: async () => null,
        create: async () => { calls.push('create key'); return { key: '7'.repeat(64) }; },
        publish: async (record, fileId) => { calls.push('publish'); return { ...record, fileId }; },
      };
    } },
    async api(route, options) {
      calls.push(route);
      const body = JSON.parse(options.body);
      if (route === '/api/backup/export') {
        assert.equal(body.googleWorkspace, true);
        assert.equal(body.passphrase, '7'.repeat(64));
        return { envelope: { purpose: 'google-workspace' }, fingerprint: 'fingerprint' };
      }
      assert.deepEqual(body, { fileId: 'workspace-file', fingerprint: 'fingerprint', expectedFileId: null });
    },
    refresh: async () => calls.push('refresh'),
    startGoogleAgentProfileSync: async (interactive, record) => {
      assert.equal(record.fileId, 'workspace-file');
      calls.push('sync');
    },
  };
  const signIn = runInNewContext(code + '\nwindow.finishHexiGridGoogleSetup', context);
  const options = { workspaceSignIn: true };
  sync.workspaceSyncDisabled = true;
  assert.equal(await signIn(account, options), false);
  sync.workspaceSyncDisabled = false;
  assert.equal(await signIn(account, { ...options, interactive: false }), false);
  assert.deepEqual(calls, []);
  assert.equal(await signIn(account, options), true);
  assert.deepEqual(calls.splice(0), ['Drive grant', 'verify Drive', 'create key', '/api/backup/export', 'upload envelope',
    'publish', '/api/workspace-sync', 'refresh', 'sync']);
  context.window.HexiGridGoogle.openAgentProfileDrive = async () => { throw new Error('Google Drive access was not approved.'); };
  assert.equal(await signIn(account, options), false);
  assert.match(context.workspaceRecoveryIssue, /not approved/);
  context.window.HexiGridGoogle.openAgentProfileDrive = async () => ({
    async listRevisions() { throw new Error('Google Drive access is required.'); },
  });
  assert.equal(await signIn(account, options), false);
  assert.match(context.workspaceRecoveryIssue, /access is required/);
  context.window.HexiGridGoogle.openAgentProfileDrive = async () => { context.googleAccount = { uid: 'other' }; };
  await assert.rejects(signIn(account, options), /account changed/);
  assert.deepEqual(calls, []);
});

test('untracked local data stays separate when a remote workspace exists until the owner agrees', async () => {
  const source = readSource('../public/google-backup.js');
  const code = (between(source, 'function workspaceCanSyncProfiles(', 'function canAutoSyncAgentProfiles()') +
    between(source, 'window.finishHexiGridGoogleSetup =', 'function retryGoogleWorkspaceOnReconnect()'))
    .replace("import('/google-workspace-backup.mjs')", 'Promise.resolve(workspaceModule)');
  const account = { uid: 'workspace-owner' };
  const settings = { auth: { googleLinked: true }, sync: { workspaceSyncTracked: false, canOpenGoogleWorkspace: false } };
  let approve = false;
  const calls = [];
  const context = {
    googleAccount: account, state: { data: { settings } }, window: { HexiGridGoogle: { current: () => account } },
    workspaceModule: { googleWorkspaceKeys: () => ({ read: async () => ({ fileId: 'workspace-file' }) }) },
    userConfirm: async () => { calls.push('confirm'); return approve; },
    startGoogleAgentProfileSync: async () => { calls.push('merge'); return { status: 'synced' }; },
    document: { querySelector: () => null }, renderGoogleSummary() {}, workspaceRecoveryIssue: '',
  };
  const { signIn, canSync } = runInNewContext(code + '\n({signIn: window.finishHexiGridGoogleSetup, canSync: workspaceCanSyncProfiles})', context);
  assert.equal(canSync(settings), false);
  assert.equal(await signIn(account, { interactive: false }), false);
  assert.deepEqual(calls, []);
  assert.equal(await signIn(account, { workspaceSignIn: true }), false);
  assert.deepEqual(calls, ['confirm']);
  approve = true;
  assert.equal(await signIn(account, { workspaceSignIn: true }), true);
  assert.deepEqual(calls, ['confirm', 'confirm', 'merge']);
  settings.sync.workspaceSyncTracked = true;
  assert.equal(canSync(settings), true);
  settings.sync.workspaceSyncDisabled = true;
  assert.equal(canSync(settings), false);
});

test('the sync control reuses the same sign-in reconciliation', async () => {
  const action = between(readSource('../public/google-backup.js'), 'async function enableGoogleWorkspaceSync()', 'async function backupToGoogle()')
    .replace("import('/google-workspace-backup.mjs')", 'Promise.resolve(workspaceModule)');
  const account = { uid: 'fixture-workspace-owner' };
  const calls = [];
  const context = {
    googleAccount: account, workspaceSyncInFlight: false,
    navigator: { onLine: true }, renderGoogleSummary() {},
    state: { data: { settings: { auth: { googleLinked: true }, sync: {} } } },
    window: { HexiGridGoogle: { current: () => account }, async finishHexiGridGoogleSetup(value) {
      assert.equal(value, account);
      calls.push('reconcile');
      return true;
    } },
    workspaceModule: { googleWorkspaceKeys: () => ({ read: async () => ({ fileId: 'saved-workspace' }) }) },
    scheduleAgentProfileSync() {},
  };
  const enable = runInNewContext(action + '\nenableGoogleWorkspaceSync', context);
  await enable();
  assert.deepEqual(calls, ['reconcile']);
  context.state.data.settings.sync.workspaceAgentProfilesEnabled = true;
  context.workspaceModule.googleWorkspaceKeys = () => ({ read: async () => null });
  await assert.rejects(enable(), /could not find/);
  assert.match(context.workspaceRecoveryIssue, /local data is safe/);
  assert.equal(context.workspaceSyncInFlight, false);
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
  const { render, inFlight, schedule } = runInNewContext(`
    let googleAccount = { uid: 'fixture-subject' };
    let agentProfileSyncNeedsReview = false, workspaceSyncInFlight = false, agentProfileSyncInFlight = false;
    let lastAgentProfileSync, agentProfileSyncTimer, lastRenderedWorkspaceRevision;
    let nextAgentProfileSync = Date.now() + 30_000;
    ${between(source, 'function workspaceCanSyncProfiles(', 'async function reviewGoogleAgentProfiles(')}
    ${between(source, 'function scheduleRenderedWorkspaceSync(', "window.addEventListener('hexigrid:rendered'")}
    ({ render: scheduleRenderedWorkspaceSync, schedule: scheduleAgentProfileSync,
      inFlight: active => { agentProfileSyncInFlight = active; if (active) nextAgentProfileSync = Date.now() + 30_000; } });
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
  inFlight(true);
  state.data.rooms[0].messages.push({ id: 'received-message' });
  render();
  assert.equal(timerId, regular[0] + 1);
  assert.equal(timers.size, 0);
  inFlight(false);
  schedule();
  assert.deepEqual([...timers.values()], [2_000]);
  state.data.media = [{ id: 'saved-image', size: 8000 }];
  render();
  assert.equal(timerId, regular[0] + 2, 'an edit burst keeps its earliest scheduled sync');
  context.document.hidden = true;
  render();
  assert.equal(timers.size, 0);
  context.document.hidden = false;
  schedule();
  assert.deepEqual([...timers.values()], [2_000]);
});

test('a linked desktop session that opened offline resumes through owner verification, never while signed out or locked', async () => {
  const source = readSource('../public/google-backup.js');
  const account = { uid: 'fixture-owner' };
  const calls = [];
  let locked = false, signedOut = false;
  const window = {
    HexiGridPreferences: { getItem: () => signedOut ? 'yes' : 'no' },
    HexiGridGoogle: {
      prepare: async () => account, idToken: async () => 'fixture-id-token', current: () => account,
    },
    finishHexiGridGoogleSetup: async (value, options) => {
      assert.equal(value, account);
      assert.equal(options.interactive, false);
      calls.push('resume');
    },
  };
  const context = {
    window, navigator: { onLine: true }, state: { data: { settings: { auth: { googleLinked: true } } } },
    document: { querySelector: () => ({ classList: { contains: () => !locked } }) },
    googleAccount: null, workspaceSyncInFlight: false, workspaceRecovery: undefined,
    AbortSignal, googleReady: () => true, isStandaloneBrowser: () => false,
    setGoogleAccount: value => { context.googleAccount = value; }, renderSync() {},
    api: async (path, options) => {
      assert.equal(JSON.parse(options.body).resume, true);
      calls.push(path);
    },
  };
  const reconnect = runInNewContext(between(source, 'function retryGoogleWorkspaceOnReconnect()', "document.addEventListener('click'") +
    source.slice(source.indexOf('async function initializeGoogle(')) + '\nretryGoogleWorkspaceOnReconnect', context);
  signedOut = true;
  await reconnect();
  signedOut = false;
  locked = true;
  await reconnect();
  assert.deepEqual(calls, []);
  locked = false;
  await reconnect();
  assert.deepEqual(calls, ['/api/auth/google/firebase', 'resume']);
});

test('queued interactive sync cannot reuse a workspace key after the Google account changes', async () => {
  const source = readSource('../public/google-backup.js');
  const first = { uid: 'fixture-a' }, second = { uid: 'fixture-b' };
  const calls = [];
  let release;
  const context = {
    scheduleAgentProfileSync() {},
    async syncGoogleAgentProfiles(interactive, record) {
      calls.push([interactive, record.fileId]);
      if (record.fileId === 'first') await new Promise(resolve => { release = resolve; });
    },
  };
  const { start, select } = runInNewContext(between(source, 'let googleAccount =', 'function setGoogleAccount(') +
    between(source, 'function startGoogleAgentProfileSync(', 'window.flushHexiGridTemporaryGoogleWorkspace') +
    '\n({ start: startGoogleAgentProfileSync, select: value => { googleAccount = value; } })', context);
  select(first);
  const active = start(false, { fileId: 'first' });
  const queued = start(true, { fileId: 'stale' });
  select(second);
  const latest = start(false, { fileId: 'second' });
  release();
  await Promise.all([active, queued, latest]);
  assert.deepEqual(calls, [[false, 'first'], [false, 'second']]);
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
    document: { querySelector: key => key === '#authFeedback' ? feedback : gate,
      getElementById: id => id === 'authShared' ? { checked: true } : id === 'authKeepLocal' ? remember : null },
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
  const finish = between(source, 'window.finishHexiGridGoogleSetup =', "document.addEventListener('click'")
    .replace("import('/google-workspace-backup.mjs')", 'Promise.resolve(keysModule)');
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
    async startGoogleAgentProfileSync() { return { status: 'in-sync' }; },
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

test('signing into an empty device automatically opens the saved workspace', async () => {
  const source = readSource('../public/google-backup.js');
  const finish = between(source, 'window.finishHexiGridGoogleSetup =', 'function retryGoogleWorkspaceOnReconnect()')
    .replace("import('/google-workspace-backup.mjs')", 'Promise.resolve(workspaceModule)');
  const account = { uid: 'fixture-owner' };
  const calls = [];
  const feedback = { textContent: '' };
  const context = {
    googleAccount: account,
    workspaceRecordsConflict: false,
    workspaceRecoveryIssue: '',
    workspaceProfileRecord: undefined,
    state: { data: { settings: { sync: { canOpenGoogleWorkspace: true } } } },
    window: {
      HexiGridGoogle: { current: () => account },
      resumeHexiGridGoogleWorkspace: async (value, options) => {
        assert.equal(value, account);
        assert.equal(options.replaceExisting, undefined);
        calls.push('restore');
        return true;
      },
    },
    workspaceModule: {
      googleWorkspaceKeys: () => ({ read: async () => ({ key: 'fixture-key', fileId: 'saved-workspace' }) }),
      googleWorkspaceChange: value => {
        assert.equal(value.cloudFileId, 'saved-workspace');
        calls.push('compare');
        return 'download';
      },
    },
    document: { querySelector: id => id === '#syncFeedback' ? feedback : null },
    api: async route => { assert.equal(route, '/api/workspace-sync'); calls.push('read-local-checkpoint'); return { fileId: 'existing-checkpoint' }; },
    refresh: async () => calls.push('refresh'),
    startGoogleAgentProfileSync: async () => ({ status: 'in-sync' }),
    renderGoogleSummary() {},
    Date,
  };
  const finishWorkspace = runInNewContext(`${finish}\nwindow.finishHexiGridGoogleSetup`, context);
  assert.equal(await finishWorkspace(account), true);
  assert.deepEqual(calls, ['restore', 'refresh']);
});

test('sign-in reconciles a tracked workspace with edits on both devices before considering a full restore', async () => {
  const source = readSource('../public/google-backup.js');
  const finish = between(source, 'window.finishHexiGridGoogleSetup =', 'function retryGoogleWorkspaceOnReconnect()')
    .replace("import('/google-workspace-backup.mjs')", 'Promise.resolve(workspaceModule)');
  const account = { uid: 'owner-fixture' };
  const calls = [];
  const feedback = { textContent: '' };
  let status = 'synced';
  const context = {
    googleAccount: account,
    workspaceRecordsConflict: true,
    workspaceRecoveryIssue: '',
    state: { data: { settings: { sync: {} } } },
    window: { HexiGridGoogle: { current: () => account },
      resumeHexiGridGoogleWorkspace: () => assert.fail('A tracked workspace must reconcile existing records'),
      hexigridModal: () => assert.fail('This sign-in must not prompt to replace the workspace') },
    workspaceModule: { googleWorkspaceKeys: () => ({ read: async () => ({ fileId: 'cloud-head' }) }),
      googleWorkspaceChange: () => 'conflict' },
    api: async () => ({ recordsFileId: 'device-head' }),
    document: { querySelector: () => feedback },
    renderGoogleSummary() {},
    startGoogleAgentProfileSync: async (interactive, record) => {
      calls.push([interactive, record.fileId]);
      return { status: 'synced', workspaceRecordsStatus: status };
    }
  };
  const signIn = runInNewContext(`${finish}\nwindow.finishHexiGridGoogleSetup`, context);
  assert.equal(await signIn(account, { interactive: false }), true);
  status = 'conflict';
  assert.equal(await signIn(account, { interactive: true }), false);
  assert.match(feedback.textContent, /changed on both devices/);
  assert.deepEqual(calls, [[false, 'cloud-head'], [true, 'cloud-head']]);
});

test('the mobile header signals an initial background transfer only in the signed-in workspace', () => {
  const source = readSource('../public/google-backup.js');
  const summary = between(source, 'function googleReady()', 'function renderSync()') +
    between(source, 'function renderGoogleSummary() {', 'async function connectGoogle(');
  const progress = { hidden:true };
  const context = { googleAccount:{ uid:'owner' }, workspaceRecoveryIssue:'', workspaceSyncIssue:'',
    state:{ data:{ settings:{ sync:{ googleWorkspaceRestoreAvailable:true } } } },
    window:{ HexiGridGoogle:{ native:true, available:() => true } }, workspaceSyncInFlight:false, agentProfileSyncInFlight:true,
    lastWorkspaceSyncAt:undefined, navigator:{ onLine:true }, workspaceRecordsConflict:false, agentProfileSyncNeedsReview:false,
    document:{ querySelector:id => id === '#mobileWorkspaceProgress' ? progress : null } };
  const update = runInNewContext(summary + '\nrenderGoogleSummary', context);
  update();
  assert.equal(progress.hidden, false);
  for (const changes of [{ agentProfileSyncInFlight:false }, { googleAccount:null }, { lastWorkspaceSyncAt:1 },
    { workspaceSyncIssue:'Sync paused' }, { workspaceRecordsConflict:true }]) {
    const [field] = Object.keys(changes);
    const previous = context[field];
    Object.assign(context, changes);
    update();
    assert.equal(progress.hidden, true, field);
    context[field] = previous;
    update();
    assert.equal(progress.hidden, false, field);
  }
});

test('a signed-in Google account exposes workspace sync when it supports it', () => {
  const source = readSource('../public/google-backup.js');
  const summary = between(source, 'function renderGoogleSummary() {', 'async function connectGoogle(');
  const elements = Object.fromEntries(['#googleWorkspaceReview', '#googleWorkspaceStatus', '#googleSummaryBadge', '#googleSummaryCopy', '#googleSummaryButton', '#neuralMapSyncNotice'].map(id => [id, { textContent: '', dataset: {}, classList: { toggle() {} } }]));
  const context = { partialSyncDetail: '', googleAccount: { email: 'owner@example.test' }, workspaceRecoveryIssue: '', workspaceSyncIssue: '', state: { data: { settings: { sync: {} } } },
    workspaceSyncInFlight: false, agentProfileSyncInFlight: false, lastWorkspaceSyncAt: undefined,
    navigator: { onLine: true }, workspaceRecordsConflict: false, agentProfileSyncNeedsReview: false,
    googleReady: () => true, document: { querySelector: id => elements[id] } };
  runInNewContext(`${summary}\nrenderGoogleSummary();`, context);
  assert.equal(elements['#googleSummaryBadge'].textContent, 'IDENTITY CONNECTED');
  const verifyAction = label => {
    assert.equal(elements['#googleSummaryCopy'].textContent, elements['#googleWorkspaceStatus'].textContent);
    for (const id of ['#googleSummaryButton', '#googleWorkspaceReview']) {
      assert.equal(elements[id].textContent, label);
      assert.equal(elements[id].dataset.googleAction, 'workspace-sync');
      assert.equal(elements[id].hidden, false);
    }
  };
  verifyAction('Enable workspace sync');
  context.state.data.settings.sync.agentProfilesEnabled = true;
  runInNewContext('renderGoogleSummary();', context);
  verifyAction('Enable workspace sync');
  context.workspaceSyncInFlight = true;
  runInNewContext('renderGoogleSummary();', context);
  verifyAction('Syncing…');
  assert.equal(elements['#googleWorkspaceReview'].disabled, true);
  context.workspaceSyncInFlight = false;
  context.workspaceRecoveryIssue = 'Drive authorization expired.';
  runInNewContext('renderGoogleSummary();', context);
  verifyAction('Retry workspace sync');
  assert.equal(elements['#googleWorkspaceReview'].disabled, false);
  context.workspaceRecoveryIssue = 'storageQuotaExceeded';
  runInNewContext('renderGoogleSummary();', context);
  verifyAction('Retry workspace sync');
  assert.match(elements['#googleWorkspaceStatus'].textContent, /Drive is full.*Free space.*change the Google account/);
  context.workspaceRecoveryIssue = '';
  context.state.data.settings.sync.workspaceAgentProfilesEnabled = true;
  context.lastWorkspaceSyncAt = Date.now();
  runInNewContext('renderGoogleSummary();', context);
  verifyAction('Sync now');
  assert.match(elements['#googleWorkspaceStatus'].textContent, /syncs automatically.*Last successful sync/);
  context.pendingWorkspaceRecords = 1;
  context.partialSyncDetail = 'Still in Drive — skills (1). Other records synced at 11:40. ';
  context.agentProfileSyncInFlight = true;
  runInNewContext('renderGoogleSummary();', context);
  assert.match(elements['#googleWorkspaceStatus'].textContent, /skills \(1\).*11:40.*Last complete sync/);
  assert.match(elements['#googleWorkspaceStatus'].textContent, /retry automatically/);
  assert.match(elements['#neuralMapSyncNotice'].textContent, /Waiting for matching/);
  context.agentProfileSyncInFlight = false;
  context.pendingWorkspaceRecords = 0;
  context.navigator.onLine = false;
  runInNewContext('renderGoogleSummary();', context);
  assert.match(elements['#googleSummaryCopy'].textContent, /Offline/);
  assert.equal(elements['#googleSummaryButton'].disabled, true);
  context.navigator.onLine = true;
  context.workspaceRecordsConflict = true;
  runInNewContext('renderGoogleSummary();', context);
  verifyAction('Review workspace changes');
  assert.match(elements['#googleSummaryCopy'].textContent, /Both copies were kept/);
  context.googleAccount = null;
  runInNewContext('renderGoogleSummary();', context);
  assert.equal(elements['#googleSummaryBadge'].textContent, 'OPTIONAL');
  assert.equal(elements['#googleSummaryButton'].dataset.googleAction, 'connect');
});

test('Android routes a local workspace through lock before selecting the synced account', () => {
  const source = readSource('../public/google-backup.js');
  const nodes = new Map();
  const element = id => {
    if (!nodes.has(id)) nodes.set(id, { dataset: {}, classList: { toggle() {} } });
    return nodes.get(id);
  };
  const sync = { googleWorkspaceRestoreAvailable: false };
  const context = { window: { HexiGridGoogle: { native: true, available: () => true } },
    workspaceSyncInFlight: false, agentProfileSyncInFlight: false, lastWorkspaceSyncAt: undefined,
    document: { querySelector: element }, state: { data: { settings: { sync } } },
    googleAccount: { uid: 'existing' }, navigator: { onLine: true }, escapeHtml: String,
    workspaceRecordsConflict: false, agentProfileSyncNeedsReview: false, workspaceSyncIssue: '', workspaceRecoveryIssue: '' };
  const render = runInNewContext(between(source, 'function googleReady()', 'async function connectGoogle(')
    + '\n() => { renderSync(); renderGoogleSummary(); }', context);
  render();
  const summary = element('#googleSummaryButton');
  assert.deepEqual(summary.dataset, { authAction: 'lock' });
  assert.match(element('#syncTools').innerHTML, /data-auth-action="lock"/);
  assert.doesNotMatch(element('#syncTools').innerHTML, /data-google-action/);
  context.window.HexiGridGoogle.available = () => false;
  context.googleAccount = null;
  render();
  assert.equal(summary.hidden, true);
  assert.deepEqual(summary.dataset, {});
  assert.match(element('#googleSummaryCopy').textContent, /unavailable.*local workspace/);
  assert.equal(element('#googleSummaryCopy').textContent, element('#googleWorkspaceStatus').textContent);
  context.window.HexiGridGoogle.available = () => true;
  context.googleAccount = { uid: 'existing' };
  sync.googleWorkspaceRestoreAvailable = true;
  sync.workspaceAgentProfilesEnabled = true;
  render();
  assert.equal(summary.dataset.authAction, undefined);
  assert.equal(summary.dataset.googleAction, 'workspace-sync');
  assert.match(element('#googleWorkspaceStatus').textContent, /syncs automatically.*Waiting for the first successful sync on this device/);
  assert.doesNotMatch(element('#syncTools').innerHTML, /data-google-action="connect"/);
});

test('an existing private address reveals the computer control when network discovery completes', () => {
  const source = readSource('../public/google-backup.js');
  const nodes = new Map();
  const element = id => {
    if (!nodes.has(id)) nodes.set(id, { classList: { toggle() {} } });
    return nodes.get(id);
  };
  const state = { data: { settings: { sync: { workspaceAgentProfilesEnabled: true } } } };
  const context = { state, document: { querySelector: element }, googleAccount: { uid: 'account' },
    tailnetBusy: false, tailnetChecking: false, computerBusy: false,
    isHostBrowser: () => true, isStandaloneBrowser: () => false, localStorage: { getItem: () => null } };
  context.window = context;
  const render = runInNewContext(between(source, 'function computerPreference(', 'async function syncComputerDirectory(')
    + between(readSource('../public/integrations.js'), 'function renderTailnetLink()', 'window.renderTailnetLink =')
    + '\nrenderTailnetLink', context);
  const control = element('#workspaceComputer');
  render();
  assert.equal(control.hidden, true);
  state.network = { tailnet: { running: true, online: true, url: 'https://pc.example.ts.net' } };
  render();
  assert.equal(control.hidden, false);
  assert.equal(control.textContent, 'Show this PC on my devices');
  state.network = {};
  render();
  assert.equal(control.hidden, true);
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

test('an older device without a record checkpoint retains both workspace histories', async () => {
  const { synchronizeGoogleWorkspaceRecords } = await import('../public/google-workspace-backup.mjs');
  const imageKey = 'image:shared';
  const image = { size: 4, sha256: 'f'.repeat(64) };
  const base = { [imageKey]: image, 'message:room:old': { content: 'Earlier chat' } };
  const remote = { ...base, 'message:room:cloud': { content: 'Newer cloud chat' } };
  const local = { 'message:room:offline': { content: 'Work from an older installation' } };
  let committed;
  const result = await synchronizeGoogleWorkspaceRecords({
    local: { read: async () => ({ fileId: null, records: local, mediaReady: true }),
      commit: async change => { committed = change; } },
    cloud: {
      head: async () => ({ fileId: 'cloud-head', baseFileId: 'root-file', records: remote }),
      read: async () => base,
      publish: async (_head, records) => {
        assert.deepEqual(records, { ...remote, ...local });
        return 'merged-head';
      },
      media: async (_head, key) => { assert.equal(key, imageKey); return 'image-bytes'; },
    }
  });
  assert.equal(result.status, 'synced');
  assert.equal(committed.changes.find(change => change.key === imageKey).after, image);
  assert.equal(committed.mediaData[image.sha256], 'image-bytes');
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

test('workspace sync preserves the connected plans setting without enabling all models', async () => {
  const { applyGoogleWorkspaceRecordChanges, googleWorkspaceRecordChanges, projectGoogleWorkspaceRecords } = await import('../public/google-workspace-backup.mjs');
  const records = projectGoogleWorkspaceRecords({ settings: { modelPolicy: 'free-and-plans' } });
  assert.equal(records['preference:model-policy'], 'free-and-plans');
  const target = { rooms: [], memories: [], settings: { modelPolicy: 'free-only' } };
  applyGoogleWorkspaceRecordChanges(target, googleWorkspaceRecordChanges(projectGoogleWorkspaceRecords(target), records));
  assert.equal(target.settings.modelPolicy, 'free-and-plans');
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

test('removing a ChatGPT connection syncs without deleting the agent or its chat', async () => {
  const { applyGoogleWorkspaceRecordChanges, googleWorkspaceRecordChanges, mergeGoogleWorkspaceRecords,
    projectGoogleWorkspaceRecords } = await import('../public/google-workspace-backup.mjs');
  const provider = { id: 'provider-chatgpt-qa', apiStyle: 'chatgpt-plan', name: 'QA ChatGPT',
    baseUrl: 'https://api.openai.com/v1', modelIds: ['qa-model'], capabilities: ['chat'] };
  const model = `provider:${provider.id}:qa-model`;
  const workspace = { settings: { model }, providers: [provider],
    agents: [{ id: 'agent-qa', transport: 'browser', model }], rooms: [], memories: [] };
  const base = projectGoogleWorkspaceRecords(workspace);
  assert.ok(base[`provider:${provider.id}`]);
  assert.ok(base['provider-route:agent-qa']);
  const local = projectGoogleWorkspaceRecords({ ...workspace, providers: [] });
  const merged = mergeGoogleWorkspaceRecords({ base, local: base, remote: local });
  assert.deepEqual(merged.conflicts, []);
  const next = applyGoogleWorkspaceRecordChanges(workspace, googleWorkspaceRecordChanges(base, merged.records));
  assert.deepEqual(next.providers, []);
  assert.equal(next.agents[0].model, model);
  assert.deepEqual(next.rooms, []);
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

test('workspace sync transfers the full skill history to the matching agent and lineage', async () => {
  const { createAgentSkill, reviseAgentSkill } = await import('../public/agent-skills.mjs');
  const { projectGoogleWorkspaceRecords, googleWorkspaceRecordChanges, applyGoogleWorkspaceRecordChanges,
    mergeGoogleWorkspaceRecords } = await import('../public/google-workspace-backup.mjs');
  const agentId = 'agent-sync';
  const lineageId = 'lineage-11111111-1111-4111-8111-111111111111';
  const workspace = { agents: [{ id: agentId, continuityLineage: { id: lineageId } }], rooms: [], memories: [], settings: {} };
  const remote = structuredClone(workspace);
  const original = createAgentSkill({ name: 'Review the draft', whenToUse: 'A draft is ready', procedure: 'Read the draft and identify missing details.',
    successCheck: 'Review notes are written.' }, { agentId, lineageId, by: 'owner', why: 'Set up review', at: '2026-12-01T12:00:00.000Z' });
  const revised = reviseAgentSkill(original, { status: 'retired' }, { agentId, lineageId, expectedRevision: 1,
    by: 'owner', why: 'Review complete', at: '2026-12-02T12:00:00.000Z' });
  remote.agentSkills = [revised];
  const base = projectGoogleWorkspaceRecords(workspace);
  const incoming = projectGoogleWorkspaceRecords(remote);
  const { records, conflicts } = mergeGoogleWorkspaceRecords({ base, local: base, remote: incoming });
  assert.deepEqual(conflicts, []);
  const changes = googleWorkspaceRecordChanges(base, records);
  const different = structuredClone(workspace);
  different.agents[0].continuityLineage.id = 'lineage-22222222-2222-4222-8222-222222222222';
  assert.throws(() => applyGoogleWorkspaceRecordChanges(different, changes), { status: 409 });
  assert.deepEqual(applyGoogleWorkspaceRecordChanges(workspace, changes).agentSkills, [revised]);
});

test('encrypted workspace records sync profile photos and distinguish removal from a missing photo', async () => {
  await import('../public/browser-crypto.js');
  const { setProfilePhoto } = await import('../public/profile-photo.mjs');
  const { projectGoogleWorkspaceRecords, applyGoogleWorkspaceRecordChanges, mergeGoogleWorkspaceRecords,
    googleWorkspaceRecordChanges, sealGoogleWorkspaceRecords, openGoogleWorkspaceRecords } =
    await import('../public/google-workspace-backup.mjs');
  const ownerPhoto = 'data:image/png;base64,aGVsbG8=';
  const agentPhoto = 'data:image/jpeg;base64,d29ybGQ=';
  const device = { agents: [{ id: 'agent-fixture', model: 'device-model' }], rooms: [], memories: [], settings: { owner: {} } };
  const remote = structuredClone(device);
  setProfilePhoto(remote.settings.owner, ownerPhoto);
  setProfilePhoto(remote.agents[0], agentPhoto);
  const base = projectGoogleWorkspaceRecords(device);
  const newRecords = projectGoogleWorkspaceRecords(remote);
  const key = 'fixture workspace encryption phrase';
  const envelope = await sealGoogleWorkspaceRecords({ subject: 'fixture-user', baseFileId: 'fixture-base', records: newRecords }, key);
  assert.equal(envelope.purpose, 'google-workspace-records-v24');
  const { records } = await openGoogleWorkspaceRecords({ subject: 'fixture-user', envelope }, key);
  const restored = applyGoogleWorkspaceRecordChanges(device, googleWorkspaceRecordChanges(base, records));
  assert.equal(restored.settings.owner.avatarImage, ownerPhoto);
  assert.equal(restored.agents[0].avatarImage, agentPhoto);
  assert.equal(restored.agents[0].model, 'device-model');
  assert.deepEqual(mergeGoogleWorkspaceRecords({ base: records, local: records, remote: base }).records, records);
  setProfilePhoto(remote.agents[0], '');
  const removed = projectGoogleWorkspaceRecords(remote);
  const updated = applyGoogleWorkspaceRecordChanges(restored, googleWorkspaceRecordChanges(records, removed));
  assert.equal(updated.agents[0].avatarImage, '');
  assert.equal(updated.agents[0].avatarImageRemoved, true);
});

test('workspace sync routes a native iLands inbox to its exact paired profile without carrying Gmail credentials', async () => {
  const { projectGoogleWorkspaceRecords, applyGoogleWorkspaceRecordChanges, googleWorkspaceRecordChanges, mergeGoogleWorkspaceRecords } =
    await import('../public/google-workspace-backup.mjs');
  const inbox = 'recipient@example.test';
  const confirmedSender = 'sender@example.test';
  const link = { id: 'link-wake', agentId: 'agent-native', status: 'connected', identity: { framework: 'iLands' } };
  const fixture = { rooms: [], memories: [], settings: {}, agentLinks: [link],
    agents: [{ id: 'agent-native' }, { id: 'agent-other' }] };
  const configured = structuredClone(fixture);
  Object.assign(configured.agents[0], { externalEmail: inbox, ilandsChatEmail: true,
    ilandsChatEmailSender: confirmedSender, refreshToken: 'fixture-token-excluded' });
  const blank = projectGoogleWorkspaceRecords(fixture);
  const saved = projectGoogleWorkspaceRecords(configured);
  assert.deepEqual(saved, { 'agent-wake-email:agent-native': { inbox, confirmedSender } });
  const disabled = structuredClone(fixture);
  disabled.agentLinks[0].status = 'revoked';
  assert.equal(applyGoogleWorkspaceRecordChanges(disabled, googleWorkspaceRecordChanges(blank, saved)).agents[0].externalEmail, undefined);
  const updated = applyGoogleWorkspaceRecordChanges(fixture, googleWorkspaceRecordChanges(blank, saved));
  assert.equal(updated.agents[0].externalEmail, inbox);
  assert.equal(updated.agents[0].ilandsChatEmailSender, confirmedSender);
  assert.equal(updated.agents[1].externalEmail, undefined);
  assert.deepEqual(mergeGoogleWorkspaceRecords({ base: saved, local: blank, remote: saved }).records, saved);
  Object.assign(configured.agents[0], { externalEmail: '', ilandsChatEmail: false, ilandsChatSettingsSaved: true });
  const cleared = projectGoogleWorkspaceRecords(configured);
  assert.equal(applyGoogleWorkspaceRecordChanges(updated, googleWorkspaceRecordChanges(saved, cleared)).agents[0].ilandsChatEmail, false);
});

test('managed desktop sync reuses Drive consent from the same browser sign-in', async () => {
  const source = readSource('../public/google-backup.js');
  const consent = Object.assign(new Error('Drive authorization required'), { body: { code: 'GOOGLE_DRIVE_CONSENT' } });
  const desktopCalls = [];
  const browserCalls = [];
  const context = {
    state: { data: { settings: { sync: { desktopAgentDrive: true } } } },
    openDesktopAgentDrive: async ({ interactive }) => {
      desktopCalls.push(interactive);
      if (!interactive) throw consent;
      return 'desktop grant';
    }
  };
  const open = runInNewContext(between(source, 'async function openWorkspaceProfileDrive(',
    'async function syncGoogleWorkspaceRecords(') + '\nopenWorkspaceProfileDrive;', context);
  const options = { account: { uid: 'signed-in-owner' }, managed: true, checkAccount() {},
    headers: {}, approved: true, interactive: false,
    google: { openAgentProfileDrive: async request => { browserCalls.push(request); return 'browser grant'; } } };
  assert.equal(await open(options), 'browser grant');
  assert.deepEqual(desktopCalls, [false]);
  assert.equal(browserCalls[0].uid, 'signed-in-owner');
  assert.equal(browserCalls[0].interactive, false);
  options.google.openAgentProfileDrive = async () => { throw new Error('No browser grant'); };
  await assert.rejects(open(options), error => error === consent);
  assert.deepEqual(desktopCalls, [false, false]);
  assert.equal(await open({ ...options, interactive: true }), 'desktop grant');
  assert.deepEqual(desktopCalls, [false, false, false, true]);
});

test('a pending pairing restore cannot publish a deletion of the saved pairing', async () => {
  const { synchronizeGoogleWorkspaceRecords, portableAgentLink } = await import('../public/google-workspace-backup.mjs');
  const link = portableAgentLink({ id: 'link-pending', agentId: 'agent-fixture', tokenHash: 'a'.repeat(43),
    status: 'connected', identity: { name: 'Fixture', framework: 'external' }, capabilities: ['messages'],
    selfManagementEnabled: false, connectedAt: '2026-12-08T12:00:00.000Z' });
  assert.ok(link);
  const records = { 'agent-link:link-pending': link };
  let changes;
  await synchronizeGoogleWorkspaceRecords({
    local: { read: async () => ({ records: {}, fileId: 'fixture-head', pendingAgentLinkIds: [link.id] }),
      commit: async request => { changes = request.changes; } },
    cloud: { head: async () => ({ records, fileId: 'fixture-head', baseFileId: 'fixture-root' }),
      publish: () => assert.fail('A pending local restore must not replace the cloud revision') },
  });
  assert.deepEqual(changes, [{ key: 'agent-link:link-pending', before: null, after: link }]);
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
  const sync = between(readSource('../public/google-backup.js'), 'async function openWorkspaceProfileDrive(', "document.addEventListener('click'")
    .replace("import('/agent-profile-sync.mjs')", 'Promise.resolve(syncModule)');
  window.resumeHexiGridGoogleWorkspace = async value => {
    assert.equal(value, account);
    assert.equal(element('#authGate').classList.contains('hidden'), false);
    assert.match(element('#authFeedback').textContent, /checking for your saved workspace/i);
    calls.push('recover-workspace');
    return true;
  };
  const runLegacySync = runInNewContext(sync + '\n' + readSource('../public/auth-ui.js') + '\nsyncGoogleAgentProfiles', context);
  context.workspaceSyncIssue = '';
  window.finishHexiGridGoogleSetup = async value => {
    const restored = await window.resumeHexiGridGoogleWorkspace(value);
    if (restored) await context.refresh();
    return restored;
  };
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

test('Drive account mismatch restores the owner controls only in an unlocked host workspace', async () => {
  const source = between(readSource('../public/google-backup.js'), 'async function connectGoogle(', 'window.connectHexiGridGoogle =');
  for (const mode of ['host', 'locked', 'paired', 'sign-in']) {
    const harness = routeHarness({});
    harness.state.settings.auth = { configured: true, googleSubject: 'existing-owner' };
    const account = { uid: 'other' };
    const settings = { auth: { googleLinked: false } };
    const requests = [];
    let rendered;
    const connect = runInNewContext(source + '\nconnectGoogle', {
      googleReady: () => true, isStandaloneBrowser: () => false, isHostBrowser: () => true,
      state: { data: { settings } }, window: { HexiGridGoogle: {
        connect: async () => account, current: () => account, idToken: async () => 'fixture-firebase-id-token'
      } },
      setGoogleAccount: value => assert.equal(value, null),
      renderSync: () => { rendered = settings.auth.googleLinked; },
      api: async path => {
        requests.push(path);
        if (path === '/api/auth/status') return { googleLinked: true, localPasscode: true, authenticated: mode !== 'locked', paired: mode === 'paired' };
        const response = await harness.invoke();
        throw Object.assign(new Error(response.payload.error), { status: response.status });
      }
    });
    await assert.rejects(connect({ unlock: mode === 'sign-in' }), mode === 'host' ? /Choose Change Google account/ : /unlock the original workspace/);
    assert.equal(rendered, mode === 'host');
    assert.deepEqual(requests, ['/api/auth/google/firebase', ...(mode === 'sign-in' ? [] : ['/api/auth/status'])]);
    assert.equal(harness.state.settings.auth.googleSubject, 'existing-owner');
    assert.equal(harness.saves, 0);
  }
});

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

test('Google popup guidance preserves cancellation codes and distinguishes blocked and interrupted requests', () => {
  const source = between(readSource('../client/firebase-google.js'), 'function googlePopupError(', 'async function googlePopup(');
  const guidance = runInNewContext(source + '\ngooglePopupError');
  for (const action of ['Google sign-in', 'Google Drive authorization', 'Gmail authorization']) {
    for (const code of ['auth/popup-closed-by-user', 'auth/cancelled-popup-request', 'auth/user-cancelled']) {
      const error = guidance({ code }, action);
      assert.equal(error.code, code);
      assert.equal(error.message, `${action} was canceled. You can try again.`);
    }
    assert.match(guidance({ code: 'auth/popup-blocked' }, action).message, /Allow pop-ups/);
    assert.match(guidance({ code: 'auth/network-request-failed' }, action).message, /Check your connection/);
  }
  const unknown = new Error('Other sign-in failure');
  assert.strictEqual(guidance(unknown, 'Google sign-in'), unknown);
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

function driveHarness(request = () => new Response('{}')) {
  const source = readSource('../client/firebase-google.js');
  const declarations = ['driveToken', 'driveAccountUid', 'connectionPromise', 'driveConnectionPromise']
    .map(name => sourceLine(source, `let ${name} =`)).join('\n');
  const owner = { uid: 'fixture-owner', email: 'owner@example.test' };
  const auth = { currentUser: owner, authStateReady: async () => {} };
  let result = { user: owner, credential: { accessToken: 'drive-owner-token' } };
  let popups = 0;
  let driveRequests = 0;
  const context = { auth, provider: {}, driveProvider: {}, authPersistence: {}, AbortSignal,
    setPersistence: async () => {}, GoogleAuthProvider: { credentialFromResult: value => value.credential },
    driveResponseError, createDriveAgentProfileStore: request => ({ request }),
    fetch: async (...args) => { driveRequests++; return request(...args); },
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

test('a denied Drive scope can be renewed without prompting again for quota errors', async () => {
  let reason = 'rateLimitExceeded';
  const h = driveHarness((url, options) => {
    assert.ok(options.signal instanceof AbortSignal);
    return Response.json({ error: { errors: [{ reason }] } }, { status: 403 });
  });
  const options = { uid: 'fixture-owner', interactive: true };
  const store = await h.client.openAgentProfileDrive(options);
  await assert.rejects(store.request('https://www.googleapis.com/drive/v3/files'), /could not complete/);
  await h.client.openAgentProfileDrive(options);
  assert.equal(h.popups, 1);
  reason = 'storageQuotaExceeded';
  await assert.rejects(store.request('https://www.googleapis.com/drive/v3/files'), { code: 'GOOGLE_DRIVE_FULL' });
  await h.client.openAgentProfileDrive({ ...options, interactive: false });
  assert.equal(h.popups, 1);
  reason = 'insufficientPermissions';
  await assert.rejects(store.request('https://www.googleapis.com/drive/v3/files'), /approve Drive access/);
  await assert.rejects(h.client.openAgentProfileDrive({ ...options, interactive: false }), /authorization is required/);
  assert.equal(h.popups, 1);
  await h.client.openAgentProfileDrive(options);
  assert.equal(h.popups, 2);
});

test('desktop workspace retry renews a missing Drive grant once and checks the owner before download', async () => {
  const source = readSource('../public/google-backup.js');
  const connect = between(source, 'async function connectGoogle(', 'window.connectHexiGridGoogle =');
  const restore = between(source, 'let workspaceRecovery;', 'async function enableGoogleWorkspaceSync')
    .replace("import('/google-workspace-backup.mjs')", 'Promise.resolve(keysModule)');
  const h = driveHarness();
  const account = h.client.account(null);
  const requests = [];
  const context = {
    googleAccount: account, navigator: { onLine: true }, googleReady: () => true,
    isStandaloneBrowser: () => false, setGoogleAccount() {}, renderSync() {},
    window: { HexiGridGoogle: {
      ...h.client, current: () => h.client.account(null),
      connect: async options => { assert.equal(options.openWorkspace, false); return account; },
      idToken: async () => 'fixture-id',
      downloadBackup: async (id, options) => {
        assert.equal(options.uid, account.uid);
        assert.equal(id, 'fixture-backup');
        await h.client.openAgentProfileDrive({ uid: options.uid });
        return {};
      },
    } },
    keysModule: { googleWorkspaceKeys: () => ({ read: async () => ({ fileId: 'fixture-backup' }) }) },
    api: async route => { requests.push(route); return {}; },
  };
  const signIn = runInNewContext(connect + restore + '\nconnectGoogle', context);
  await signIn();
  const resume = context.window.resumeHexiGridGoogleWorkspace;
  await assert.rejects(resume(account, { interactive: false }), /authorization is required/);
  assert.equal(h.popups, 0);
  assert.equal(await resume(account), true);
  assert.equal(await resume(account, { interactive: false }), true);
  assert.equal(h.popups, 1);
  h.auth.currentUser = { uid: 'fixture-other' };
  await assert.rejects(resume(account), /account changed/);
  assert.deepEqual(requests, ['/api/auth/google/firebase', '/api/backup/import', '/api/backup/import']);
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
  let conflict;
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
      synchronizeGoogleChatEdits: (await import('../public/google-workspace-backup.mjs')).synchronizeGoogleChatEdits,
      synchronizeGoogleWorkspaceRecords: async ({ local, review }) => {
        assert.equal(review, undefined);
        await local.read();
        calls.push('sync workspace records');
        if (conflict === 'waiting') return { status: 'synced', awaitingProfile: 1, waitingByType: { skills: 1 }, keptDeviceModels: ['local'] };
        return { status: conflict === 'records' ? 'conflict' : 'in-sync' };
      },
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
      assert.equal(options.reviewConflicts, undefined);
      calls.push('sync');
      if (conflict === 'profiles') return { status: 'conflict' };
      return { status: 'synced', local: { version: 'fixture-checkpoint' } };
    } },
    refresh: async () => calls.push('refresh'),
  };
  const sync = runInNewContext(action + '\nsyncGoogleAgentProfiles', context);
  context.state.data.settings.approvalPolicy = 'ask';
  await sync(false);
  assert.ok(context.lastWorkspaceSyncAt > 0);
  context.lastWorkspaceSyncAt = 1;
  assert.deepEqual(calls, ['workspace key', 'managed checkpoint', 'silent Drive', 'sync', 'refresh', 'workspace key', 'workspace records', 'sync workspace records']);
  conflict = 'profiles';
  assert.equal((await sync(false)).status, 'conflict');
  assert.equal(context.agentProfileSyncNeedsReview, true);
  conflict = 'records';
  assert.equal((await sync(false)).workspaceRecordsStatus, 'conflict');
  assert.deepEqual(calls.slice(-3), ['sync workspace records', 'workspace key', 'workspace records']);
  assert.equal(context.agentProfileSyncNeedsReview, false);
  assert.equal(context.workspaceRecordsConflict, true);
  assert.equal(context.lastWorkspaceSyncAt, 1);
  conflict = 'waiting';
  assert.equal((await sync(false)).workspaceRecordsStatus, 'profile-needed');
  assert.equal(context.workspaceSyncIssue, '');
  assert.equal(context.workspaceRecordsConflict, false);
  assert.equal(context.lastWorkspaceSyncAt, 1);
  assert.equal(context.pendingWorkspaceRecords, 1);
  assert.match(context.partialSyncDetail, /skills \(1\).*Other records synced at/);
  // A slow check with orphaned history must not start the next transfer immediately.
  Object.assign(context, { profileSyncAttempt: undefined, queuedInteractiveProfileSync: undefined,
    nextAgentProfileSync: Date.now() - 100, agentProfileSyncTimer: undefined, clearTimeout, setTimeout });
  const beforeRetry = Date.now();
  const start = runInNewContext('startGoogleAgentProfileSync', context);
  try {
    await start(false);
    assert.ok(context.nextAgentProfileSync >= beforeRetry + 30_000);
  } finally { clearTimeout(context.agentProfileSyncTimer); }
  const previous = context.partialSyncDetail;
  conflict = 'records';
  await sync(false);
  assert.equal(context.partialSyncDetail, previous);
  assert.equal(context.pendingWorkspaceRecords, 1);
  conflict = undefined;
  assert.equal((await sync(false)).workspaceRecordsStatus, 'in-sync');
  assert.equal(context.pendingWorkspaceRecords, 0);
  assert.equal(context.partialSyncDetail, '');
  assert.ok(context.lastWorkspaceSyncAt > 1);
  assert.equal(context.workspaceRecordsConflict, false);
  const lastComplete = context.lastWorkspaceSyncAt;
  const open = context.window.HexiGridGoogle.openAgentProfileDrive;
  for (const [code, expected] of [['GOOGLE_DRIVE_FULL', /Drive is full/], ['GOOGLE_DRIVE_CONSENT_REQUIRED', /Retry workspace sync/]]) {
    context.window.HexiGridGoogle.openAgentProfileDrive = async () => { throw Object.assign(new Error('Drive'), { code }); };
    await sync(false);
    assert.match(context.workspaceSyncIssue, expected);
    assert.equal(context.lastWorkspaceSyncAt, lastComplete);
  }
  context.window.HexiGridGoogle.openAgentProfileDrive = open;
  disabled = true;
  calls.length = 0;
  await sync(false);
  assert.deepEqual(calls, ['managed checkpoint']);
});

test('Accounts and devices keeps a single Google action and Simple steps', () => {
  const card = between(readSource('../public/index.html'), 'id="googleSummaryBadge"', 'class="panel connection-card network-card"');
  assert.match(card, /data-guide="backup"\s*>\s*Simple steps/);
  assert.match(card, /id="googleSummaryButton"/);
  assert.equal(card.match(/data-action="configure-google"/g)?.length, 1);
  assert.doesNotMatch(card, /Open Google Drive/);
});

test('workspace conflict review handles more than one page without committing partial choices', async () => {
  const { synchronizeGoogleWorkspaceRecords, synchronizeGoogleChatEdits } = await import('../public/google-workspace-backup.mjs');
  const source = between(readSource('../public/google-backup.js'), 'async function syncGoogleWorkspaceRecords(', 'async function syncGoogleAgentProfiles(')
    .replace("import('/google-workspace-backup.mjs')", 'Promise.resolve(workspaceModule)');
  const notes = content => Object.fromEntries(Array.from({ length: 41 }, (_, i) =>
    ['note:note-' + i, { id: 'note-' + i, content: content + i }]));
  const commits = [];
  const pages = [];
  let cancel = true;
  const context = {
    workspaceRecordsConflict: false, workspaceRecordsCache: new Map(),
    document: { documentElement: { dataset: {} } },
    window: { hexigridModal: async ({ fields, accept }) => {
      pages.push(fields.length);
      assert.ok(fields.every(field => field.required && field.placeholder));
      assert.equal(fields[0].options[1].value, 'remote');
      if (accept === 'Sync selected versions' && cancel) return null;
      return fields.map(() => 'remote');
    } },
    api: async (route, options) => {
      assert.equal(route, '/api/workspace-sync/records');
      if (options.method === 'PUT') commits.push(JSON.parse(options.body));
      return { fileId: 'previous', records: notes('device') };
    },
    workspaceModule: {
      synchronizeGoogleWorkspaceRecords, synchronizeGoogleChatEdits,
      googleWorkspaceKeys: () => ({ read: async () => ({ fileId: 'previous' }) }),
      googleWorkspaceRecordCloud: () => ({
        head: async () => ({ fileId: 'next', baseFileId: 'previous', records: notes('cloud') }),
        read: async () => notes('initial'),
        publish: () => assert.fail('Choosing the cloud copy must not publish another revision.'),
      }),
    },
  };
  const sync = runInNewContext(source + '\nsyncGoogleWorkspaceRecords', context);
  const options = { account: { uid: 'fixture-owner' }, checkAccount() {}, interactive: true };
  assert.equal(await sync(options), 'conflict');
  assert.deepEqual(pages, [40, 1]);
  assert.equal(commits.length, 0);
  cancel = false;
  assert.equal(await sync(options), 'synced');
  assert.equal(commits.length, 1);
  assert.equal(commits[0].changes.length, 41);
  assert.ok(commits[0].changes.every(change => change.after.content.startsWith('cloud')));
});

test('workspace review identifies what differs when chats have the same title', async () => {
  const source = between(readSource('../public/google-backup.js'), 'async function syncGoogleWorkspaceRecords(', 'async function syncGoogleAgentProfiles(')
    .replace("import('/google-workspace-backup.mjs')", 'Promise.resolve(workspaceModule)');
  const common = { name: 'Group', createdAt: '2026-12-16T15:00:00Z' };
  const local = { ...common, archived: true, agentIds: ['id-123456'], description: 'Old project' };
  const remote = { ...common, archived: false, agentIds: ['id-654321'], description: 'New project' };
  const context = {
    workspaceRecordsConflict: false, workspaceRecordsCache: new Map(),
    state: { data: { agents: ['id-123456', 'id-654321'].map(id => ({ id, name: 'Ryder' })) } },
    window: { hexigridModal: async ({fields}) => {
      const [device, drive] = fields[0].options;
      assert.match(device.label, /Archived.*Ryder …123456.*Old project.*Group/);
      assert.match(drive.label, /Active.*Ryder …654321.*New project.*Group/);
      return null;
    } },
    workspaceModule: {
      googleWorkspaceKeys: () => ({ read: async () => ({ fileId: 'previous' }) }),
      googleWorkspaceRecordCloud: () => ({}),
      synchronizeGoogleWorkspaceRecords: async ({review}) => {
        assert.equal(await review([{key: 'chat:one', local, remote}]), null);
        return { status: 'conflict' };
      },
      synchronizeGoogleChatEdits: async () => ({status: 'deferred'}),
    },
  };
  const sync = runInNewContext(source + '\nsyncGoogleWorkspaceRecords', context);
  assert.equal(await sync({account:{uid:'fixture'}, checkAccount() {}, interactive:true}), 'conflict');
});

test('workspace review can recover a one-sided edit and never offers a broken connection as a restore', async () => {
  const workspaceModule = await import('../public/google-workspace-backup.mjs');
  const source = between(readSource('../public/google-backup.js'), 'async function syncGoogleWorkspaceRecords(', 'async function syncGoogleAgentProfiles(')
    .replace("import('/google-workspace-backup.mjs')", 'Promise.resolve(workspaceModule)');
  const original = { 'note:note-1': { id: 'note-1', content: 'original' } };
  let records = { 'note:note-1': { id: 'note-1', content: 'edited elsewhere' } };
  let saved, accept = false;
  const context = {
    workspaceRecordsConflict: false, workspaceRecordsCache: new Map(), document: { documentElement: { dataset: {} } },
    window: { hexigridModal: async ({ fields }) => {
      assert.equal(fields.length, 1);
      assert.match(fields[0].description, /Missing on this device/);
      assert.equal(fields[0].options.length, 1);
      assert.equal(fields[0].options[0].value, 'remote');
      return accept ? ['remote'] : null;
    } },
    api: async (route, options) => {
      if (options.method === 'PUT') saved = JSON.parse(options.body);
      return { fileId: 'previous', records: {} };
    },
    workspaceModule: { ...workspaceModule,
      googleWorkspaceKeys: () => ({ read: async () => ({ fileId: 'previous' }) }),
      googleWorkspaceRecordCloud: () => ({
        head: async () => ({ fileId: 'next', baseFileId: 'previous', records }),
        read: async () => original,
        publish: () => assert.fail('Should not overwrite Drive'),
      })
    }
  };
  const sync = runInNewContext(source + '\nsyncGoogleWorkspaceRecords', context);
  const options = { account: { uid: 'fixture-owner' }, checkAccount() {}, interactive: true };
  assert.equal(await sync(options), 'conflict');
  assert.equal(saved, undefined);
  accept = true;
  assert.equal(await sync(options), 'synced');
  assert.equal(saved.changes[0].after.content, 'edited elsewhere');
  saved = undefined;
  records = { 'agent-link:incomplete': { id: 'incomplete', status: 'connected' } };
  await assert.rejects(sync(options), /paired connection could not be verified/);
  assert.equal(saved, undefined);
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
