import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { webcrypto } from 'node:crypto';
import vm from 'node:vm';

const source = await readFile(new URL('../public/browser-vault.js', import.meta.url), 'utf8');

function fixture({ readDatedMemoryBackup } = {}) {
  const records = new Map();
  let failNext = false;
  const commits = [];
  const indexedDB = { open() {
    const request = {};
    queueMicrotask(() => {
      const db = {
        close() {},
        transaction(_, mode) {
          const writes = [];
          const enqueue = (apply, callback) => {
            if (!writes.length) queueMicrotask(() => {
              if (failNext) { failNext = false; transaction.onabort(); return; }
              for (const write of writes) write();
              callback.onsuccess?.(); transaction.oncomplete();
            });
            writes.push(apply);
            return callback;
          };
          const transaction = { objectStore() { return {
            get(name) { const result = {}; queueMicrotask(() => { result.result = structuredClone(records.get(name)); result.onsuccess(); }); return result; },
            put(value, name) { return enqueue(() => {
              records.set(name, structuredClone(value));
              if (name === 'encrypted-state') commits.push(structuredClone(value.state));
            }, {}); },
            delete(name) { return enqueue(() => records.delete(name), {}); },
          }; } };
          return transaction;
        }
      };
      request.result = db;
      request.onsuccess();
    });
    return request;
  } };
  const browserCrypto = {
    deriveKey: async () => ({}), bytesToBase64: () => 'salt', base64ToBytes: value => new Uint8Array(Buffer.from(value, 'base64')), ITERATIONS: 1,
    seal: async (value, key, options) => ({ ...options, state: structuredClone(value.state) }),
    open: async envelope => ({ marker: 'hexigrid-standalone-state', state: structuredClone(envelope.state) })
  };
  async function appContext(extra = {}) {
    const context = { indexedDB, structuredClone, crypto: webcrypto, Uint8Array, TextEncoder, TextDecoder, atob, btoa, URL, location: { origin: 'http://localhost' }, ...extra };
    context.window = context;
    for (const file of ['browser-crypto.js', 'browser-providers.js', 'browser-vault.js', 'standalone-runtime.js']) {
      vm.runInNewContext(await readFile(new URL(`../public/${file}`, import.meta.url), 'utf8'), context);
    }
    return context;
  }
  const app = async extra => (await appContext(extra)).HexiGridStandalone;
  const context = { window: { HexiGridBrowserCrypto: browserCrypto }, indexedDB, structuredClone, crypto: webcrypto, Uint8Array, URL, Blob };
  if (readDatedMemoryBackup) context.memoryHistory = { readDatedMemoryBackup };
  vm.runInNewContext(readDatedMemoryBackup ? source.replace("import('/dated-memory-history.mjs')", 'Promise.resolve(memoryHistory)') : source, context);
  return { vault: context.window.HexiGridBrowserVault, commits, records, app, appContext, fail: () => { failNext = true; } };
}

test('backup facts are read once in the unlocked workspace and a pending read cannot cross lock', async () => {
  let reads = 0;
  let finish;
  const { vault } = fixture({ readDatedMemoryBackup: () => {
    reads++;
    return new Promise(resolve => { finish = resolve; });
  } });
  await vault.setup('fixture', { localRestoreVersion: 'old-workspace', privateFiles: {
    files: [{ area: 'dated-memory', path: 'fixture.json', data: 'AA==' }],
  } });
  const state = vault.read();
  const first = vault.readDesktopFacts(state);
  const second = vault.readDesktopFacts(state);
  await Promise.resolve();
  assert.equal(reads, 1);
  vault.lock();
  finish([{ id: 'private-fact' }]);
  await assert.rejects(first, /workspace changed/);
  await assert.rejects(second, /workspace changed/);
  await assert.rejects(vault.readDesktopFacts(state), /Unlock/);
});

test('restored media resolves only inside the unlocked vault and releases its URL on lock', async () => {
  const { vault } = fixture();
  const sha256 = 'a'.repeat(64);
  const reference = `vault-media:media-test/${sha256}`;
  const item = { id: 'media-test', filename: 'image.png', size: 3, mimeType: 'image/png', type: 'image' };
  const file = { area: 'media', path: item.filename, size: 3, sha256, data: 'AQID' };
  await vault.setup('fixture', { media: [item], privateFiles: { files: [file] } });
  const detached = vault.read();
  detached.privateFiles.files[0].path = 'renamed.png';
  detached.privateFiles.files[0].data = 'BAUG';
  assert.equal(vault.read().privateFiles.files[0].path, file.path);
  assert.equal(vault.read().privateFiles.files[0].data, file.data);
  assert.equal(vault.mediaUrl(reference.replace(sha256, 'b'.repeat(64))), '');
  const url = vault.mediaUrl(reference);
  assert.equal(vault.mediaUrl(reference), url);
  assert.deepEqual([...new Uint8Array(await (await fetch(url)).arrayBuffer())], [1, 2, 3]);
  vault.lock();
  assert.equal(vault.mediaUrl(reference), '');
  await assert.rejects(fetch(url));
});

test('queued writes persist their own snapshots in order', async () => {
  const { vault, commits } = fixture();
  await vault.setup('fixture', { value: 0 });
  await Promise.all([vault.write({ value: 1 }), vault.write({ value: 2 })]);
  assert.deepEqual(commits, [{ value: 0 }, { value: 1 }, { value: 2 }]);
  vault.lock(); await vault.unlock('fixture');
  assert.equal(vault.read().value, 2);
});

test('a queued reply projection saves against the workspace revision produced by pending sync', async () => {
  const { vault } = fixture();
  await vault.setup('fixture', { fileId: 'previous', messages: ['Question'] });
  const sync = vault.writeProjection(current => ({ ...current, fileId: 'synced', setting: 'preserved' }));
  await assert.rejects(vault.writeProjection(current => current), { status: 409 });
  const saveReply = vault.writeProjection(current => {
    assert.equal(current.fileId, 'synced');
    current.messages.push('Provider reply');
    return current;
  }, undefined, undefined, { queueIfBusy: true });
  await Promise.all([sync, saveReply]);
  assert.deepEqual(vault.read(), { fileId: 'synced', setting: 'preserved', messages: ['Question', 'Provider reply'] });
});

test('standalone Chat keeps the real reply checkpoint and sync edits in one queued commit', async () => {
  const { appContext } = fixture();
  const context = await appContext({ AbortController, AbortSignal });
  const vault = context.HexiGridBrowserVault;
  const providerStarted = Promise.withResolvers();
  const providerReply = Promise.withResolvers();
  let requests = 0;
  context.HexiGridBrowserProviders = { ...context.HexiGridBrowserProviders,
    discover: async () => ({ models: [{ id: 'fixture-model' }] }),
    complete: async () => { requests++; providerStarted.resolve(); return providerReply.promise; } };
  const request = context.HexiGridStandalone.request;
  const post = (path, body) => request(path, { method: 'POST', body: JSON.stringify(body) });
  await post('/api/auth/setup', { password: 'public-disposable-QA-fixture-only' });
  const { provider } = await post('/api/providers', { name: 'Fixture cloud', baseUrl: 'https://provider.example/v1' });
  const { agent } = await post('/api/agents', { name: 'Fixture responder', model: `provider:${provider.id}:fixture-model` });
  const { room } = await post('/api/rooms', { name: 'Fixture chat', agentIds: [agent.id] });
  const roomPath = `/api/rooms/${room.id}`;
  const { ownerMessageId } = await post(`${roomPath}/messages/user`, { content: 'QA question' });
  const pending = post(`${roomPath}/messages`, { includeUserMessage: false, checkpoint: true, parentMessageId: ownerMessageId, requestId: 'fixture-reply' });
  await Promise.race([providerStarted.promise, pending]);

  const syncStarted = Promise.withResolvers();
  const finishSync = Promise.withResolvers();
  const replyQueued = Promise.withResolvers();
  const seal = context.HexiGridBrowserCrypto.seal;
  context.HexiGridBrowserCrypto = { ...context.HexiGridBrowserCrypto, seal: async (...args) => {
    if (args[0].state.rooms[0].name === 'Synced title' && args[0].state.rooms[0].messages.length === 1) {
      syncStarted.resolve();
      await finishSync.promise;
    }
    return seal(...args);
  } };
  context.HexiGridBrowserVault = { ...vault, writeProjection: (...args) => {
    replyQueued.resolve();
    return vault.writeProjection(...args);
  } };
  const sync = vault.writeProjection(current => { current.rooms[0].name = 'Synced title'; return current; });
  await syncStarted.promise;
  providerReply.resolve({ content: 'QA answer', inputTokens: 2, outputTokens: 1 });
  try { await Promise.race([replyQueued.promise, pending]); }
  finally { finishSync.resolve(); }
  const [reply] = await Promise.all([pending, sync]);
  assert.equal(requests, 1);
  assert.equal(reply.room.replyChain.status, 'completed');
  assert.equal(vault.read().rooms[0].name, 'Synced title');
  assert.deepEqual(vault.read().rooms[0].messages.map(item => item.content), ['QA question', 'QA answer']);
});

test('Android opens the selected Google workspace without changing the existing local vault', async () => {
  const { app, records } = fixture();
  const preferences = new Map();
  const account = { uid: 'fixture-google-workspace-owner' };
  let current = account;
  const android = {
    HexiGridPreferences: { getItem: key => preferences.get(key), setItem: (key, value) => preferences.set(key, value) },
    HexiGridGoogle: { native: true, current: () => current, workspaceKey: async pin => {
      assert.equal(pin, '703421');
      return 'fixture-android-encryption-key';
    } },
  };
  let runtime = await app(android);
  const send = (route, body, method = 'POST') => runtime.request(route, { method, body: JSON.stringify(body) });
  const passcode = 'fixture-only-legacy-passcode';
  await send('/api/auth/setup', { password: passcode });
  await send('/api/agents', { name: 'Legacy local fixture' });
  const legacy = structuredClone(records.get('encrypted-state'));
  await assert.rejects(send('/api/auth/workspace', {}), { status: 409 });
  await send('/api/auth/lock', {});
  const workspace = await send('/api/auth/workspace', {});
  assert.equal(workspace.googleWorkspace, true);
  assert.equal(workspace.configured, false);
  assert.equal(workspace.localWorkspaceAvailable, true);
  await assert.rejects(send('/api/auth/setup', { password: passcode }), { status: 423 });
  await send('/api/auth/pin', { pin: '703421' }, 'PUT');
  assert.equal((await runtime.request('/api/bootstrap')).agents.length, 0);
  await send('/api/agents', { name: 'Google workspace fixture' });
  assert.deepEqual(records.get('encrypted-state'), legacy);

  runtime = await app(android);
  assert.equal((await runtime.request('/api/auth/status')).lockPin, true);
  current = { uid: 'fixture-other-account' };
  await assert.rejects(send('/api/auth/pin', { pin: '703421' }), { status: 401 });
  current = account;
  await send('/api/auth/pin', { pin: '703421' });
  assert.equal((await runtime.request('/api/bootstrap')).agents[0].name, 'Google workspace fixture');
  await send('/api/auth/lock', {});
  await send('/api/auth/workspace', { local: true });
  await send('/api/auth/login', { password: passcode });
  assert.equal((await runtime.request('/api/bootstrap')).agents[0].name, 'Legacy local fixture');
});

test('Android temporary Google sessions never retain workspace records or require a device PIN', async () => {
  const { app, records } = fixture();
  const preferences = new Map();
  const android = {
    HexiGridPreferences: { getItem: key => preferences.get(key), setItem: (key, value) => preferences.set(key, value) },
    HexiGridGoogle: {
      native: true, current: () => ({ uid: 'fixture-google-visitor' }),
      workspaceKey() { assert.fail('A temporary session must not create a device key or PIN'); },
    },
  };
  let runtime = await app(android);
  const send = (route, body) => runtime.request(route, { method: 'POST', body: JSON.stringify(body) });
  const password = 'synthetic-shared-device-owner';
  await send('/api/auth/setup', { password });
  await send('/api/agents', { name: 'Device owner fixture' });
  await send('/api/auth/lock', {});
  const before = structuredClone(records);
  const session = await send('/api/auth/workspace', { temporary: true });
  assert.equal(session.authenticated, true);
  assert.equal(session.temporary, true);
  assert.equal(session.lockPin, false);
  assert.equal((await runtime.request('/api/bootstrap')).agents.length, 0);
  await send('/api/agents', { name: 'Temporary visitor fixture' });
  assert.equal((await runtime.request('/api/bootstrap')).agents[0].name, 'Temporary visitor fixture');
  assert.deepEqual(records, before);
  assert.equal(preferences.has('hexigrid-android-workspace'), false);
  await send('/api/auth/logout', {});
  await assert.rejects(runtime.request('/api/bootstrap'), { status: 401 });
  runtime = await app(android);
  await send('/api/auth/login', { password });
  assert.equal((await runtime.request('/api/bootstrap')).agents[0].name, 'Device owner fixture');
  assert.deepEqual(records, before);
});

test('a queued temporary write cannot reopen the session after sign-out', async () => {
  const { vault, records } = fixture();
  await vault.selectWorkspace('temporary');
  await vault.setup('fixture-session-key', { value: 0 });
  const write = vault.write({ value: 1 });
  vault.lock();
  await assert.rejects(write, /temporary workspace closed/i);
  assert.equal((await vault.status()).configured, false);
  assert.equal(records.size, 0);
});

test('the desktop guest activates an isolated temporary workspace without host authentication', async () => {
  const { app, records } = fixture();
  const identity = { uid: 'fixture-desktop-visitor' };
  const runtime = await app({
    hexigridGuest: {},
    HexiGridPreferences: {},
    HexiGridGoogle: { current: () => identity },
  });
  assert.equal(runtime.isActive(), true);
  const select = body => runtime.request('/api/auth/workspace', { method: 'POST', body: JSON.stringify(body) });
  await assert.rejects(select({}), { status: 400 });
  assert.equal((await select({ temporary: true })).authenticated, true);
  assert.equal(runtime.isTemporarySession(), true);
  await runtime.request('/api/agents', { method: 'POST', body: JSON.stringify({ name: 'Guest agent' }) });
  assert.equal((await runtime.request('/api/bootstrap')).agents[0].name, 'Guest agent');
  await runtime.request('/api/auth/logout', { method: 'POST' });
  assert.equal(records.size, 0);
  await assert.rejects(runtime.request('/api/bootstrap'), { status: 401 });
});

test('Android backup restore atomically keeps an encrypted undo point across app restarts', async () => {
  const { app, records, fail } = fixture();
  let runtime = await app();
  const passcode = 'public-disposable-QA-fixture-only';
  const passphrase = 'synthetic-android-backup-passphrase';
  const send = (route, body, method = 'POST') => runtime.request(route, { method, body: JSON.stringify(body) });
  const snapshot = () => runtime.request('/api/bootstrap');
  await send('/api/auth/setup', { password: passcode });
  const { agent } = await send('/api/agents', { name: 'QA Android backup fixture by Codex' });
  const { envelope } = await send('/api/backup/export', { passphrase });
  await send(`/api/agents/${agent.id}`, { name: 'QA local change before restore by Codex' }, 'PATCH');
  const confirmed = { envelope, passphrase, confirmReplace: true, approved: true };
  await send('/api/settings', { workMode: 'plan' }, 'PATCH');
  await assert.rejects(send('/api/backup/import', confirmed), { status: 403 });
  await send('/api/settings', { workMode: 'converse' }, 'PATCH');
  await assert.rejects(send('/api/backup/import', { ...confirmed, confirmReplace: false }), { status: 409 });
  await assert.rejects(send('/api/backup/import', { ...confirmed, approved: false }), { status: 409 });
  await assert.rejects(send('/api/backup/import', { ...confirmed, passphrase: 'wrong fixture password' }), /not correct/);
  fail();
  await assert.rejects(send('/api/backup/import', confirmed), /could not save/);
  assert.equal((await snapshot()).agents[0].name, 'QA local change before restore by Codex');
  assert.equal(records.size, 1);

  await send('/api/backup/import', confirmed);
  assert.equal((await snapshot()).agents[0].name, 'QA Android backup fixture by Codex');
  assert.equal((await snapshot()).backupRecovery.localRollbackAvailable, true);
  assert.equal(records.size, 2);
  const recovery = records.get('encrypted-before-restore');
  assert.ok(recovery.ciphertext);
  assert.doesNotMatch(JSON.stringify(recovery), /QA local change/);
  await send(`/api/agents/${agent.id}`, { name: 'QA edit after restore by Codex' }, 'PATCH');
  await send('/api/auth/logout', {});
  runtime = await app();
  await send('/api/auth/login', { password: passcode });
  assert.equal((await snapshot()).backupRecovery.localRollbackAvailable, true);
  fail();
  await assert.rejects(send('/api/backup/rollback', { approved: true }), /could not save/);
  assert.equal((await snapshot()).agents[0].name, 'QA edit after restore by Codex');
  assert.equal(records.size, 2);

  await send('/api/backup/rollback', { approved: true });
  assert.equal((await snapshot()).agents[0].name, 'QA local change before restore by Codex');
  assert.equal((await snapshot()).backupRecovery.localRollbackAvailable, false);
  assert.equal(records.size, 1);
  await assert.rejects(send('/api/backup/rollback', { approved: true }), { status: 409 });
});

test('a failed write is reported, restores the last committed state, and does not poison future saves', async () => {
  const { vault, fail } = fixture();
  await vault.setup('fixture', { value: 0 });
  fail();
  await assert.rejects(vault.write({ value: 1 }), /could not save/);
  assert.equal(vault.read().value, 0);
  await vault.write({ value: 2 });
  vault.lock(); await vault.unlock('fixture');
  assert.equal(vault.read().value, 2);
});

test('a queued save can recover after the preceding save fails', async () => {
  const { vault, fail } = fixture();
  await vault.setup('fixture', { value: 0 });
  fail();
  const first = vault.write({ value: 1 });
  const second = vault.write({ value: 2 });
  await assert.rejects(first, /could not save/);
  await second;
  assert.equal(vault.read().value, 2);
  vault.lock(); await vault.unlock('fixture');
  assert.equal(vault.read().value, 2);
});

test('projected writes publish only after persistence and reject stale whole-state writes', async () => {
  const { vault, fail } = fixture();
  await vault.setup('fixture', { agents: ['original'] });
  const old = vault.read();
  const project = state => ({ ...state, agents: ['updated'], agentProfileSync: { version: 'rev-one' } });
  fail();
  await assert.rejects(vault.writeProjection(project), /could not save/);
  assert.deepEqual(vault.read(), old);
  await assert.rejects(vault.writeProjection(project, () => { throw new Error('account changed'); }), /account changed/);
  await vault.writeProjection(project);
  await assert.rejects(vault.write({ ...old, receipt: 'outdated' }), /changed/);
  vault.lock();
  await vault.unlock('fixture');
  assert.deepEqual(vault.read(), { agents: ['updated'], agentProfileSync: { version: 'rev-one' } });
});

test('an older chat or settings snapshot cannot overwrite a committed owner note', async () => {
  const { vault } = fixture();
  await vault.setup('fixture', { memories: [], rooms: [] });
  const prior = vault.read();
  await vault.writeProjection(current => ({ ...current, memories: ['new owner note'], ownerMemoryVersion: 'note-revision' }));
  await assert.rejects(vault.write({ ...prior, rooms: ['finished reply'] }), { status: 409 });
  await vault.write({ ...vault.read(), rooms: ['finished reply'] });
  vault.lock();
  await vault.unlock('fixture');
  assert.deepEqual(vault.read().memories, ['new owner note']);
  assert.deepEqual(vault.read().rooms, ['finished reply']);
});

test('an older chat write cannot erase a committed Google workspace revision', async () => {
  const { vault } = fixture();
  await vault.setup('fixture', { rooms: [] });
  const beforePublish = vault.read();
  const googleWorkspaceSync = { subject: 'fixture-subject', fileId: 'fixture-file', fingerprint: 'a'.repeat(64) };
  await vault.writeProjection(current => ({ ...current, googleWorkspaceSync }));
  await assert.rejects(vault.write({ ...beforePublish, rooms: ['late reply'] }), { status: 409 });
  await vault.write({ ...vault.read(), rooms: ['late reply'] });
  vault.lock();
  await vault.unlock('fixture');
  assert.deepEqual(vault.read(), { rooms: ['late reply'], googleWorkspaceSync });
});
