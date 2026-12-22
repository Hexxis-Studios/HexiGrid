import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { webcrypto } from 'node:crypto';
import vm from 'node:vm';
import * as chatModes from '../public/chat-work-mode.mjs';
import * as history from '../public/dated-memory-history.mjs';

const source = await readFile(new URL('../public/browser-vault.js', import.meta.url), 'utf8');

function fixture({ readDatedMemoryBackup, verifiedDatedMemoryEvents } = {}) {
  const records = new Map();
  const reads = [];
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
          const transaction = { abort() { transaction.onabort(); }, objectStore() { return {
            get(name) { reads.push(name); const result = {}; queueMicrotask(() => { result.result = structuredClone(records.get(name)); result.onsuccess(); }); return result; },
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
    context.HexiGridChatWorkMode = chatModes;
    context.importPublic = name => import(new URL(`../public/${name}`, import.meta.url));
    for (const file of ['browser-crypto.js', 'browser-providers.js', 'browser-vault.js', 'standalone-runtime.js']) {
      const script = await readFile(new URL(`../public/${file}`, import.meta.url), 'utf8');
      vm.runInNewContext(script.replace(/import\('\/(\w[\w-]*\.mjs)'\)/g, "importPublic('$1')"), context);
    }
    return context;
  }
  const app = async extra => (await appContext(extra)).HexiGridStandalone;
  const context = { window: { HexiGridBrowserCrypto: browserCrypto }, indexedDB, structuredClone, crypto: webcrypto, Uint8Array, URL, Blob };
  context.memoryHistory = { ...history, ...(readDatedMemoryBackup && { readDatedMemoryBackup }),
    ...(verifiedDatedMemoryEvents && { verifiedDatedMemoryEvents }) };
  vm.runInNewContext(source.replace("import('/dated-memory-history.mjs')", 'Promise.resolve(memoryHistory)'), context);
  return { vault: context.window.HexiGridBrowserVault, commits, records, reads, app, appContext, fail: () => { failNext = true; } };
}

test('local passcode change keeps the restore point, rejects stale writers and survives a failed commit', async () => {
  const { appContext, fail, records } = fixture();
  const { HexiGridBrowserVault: vault } = await appContext();
  const old = 'public-disposable-QA-fixture-only', next = 'e2e-changed-passphrase';
  await vault.setup(old, { rooms: [{name:'before'}] });
  await vault.replaceFromBackup({rooms:[{name:'after'}]}, () => {});
  const { HexiGridBrowserVault: stale } = await appContext();
  await stale.unlock(old);
  const original = structuredClone([...records]);
  await assert.rejects(vault.changePasscode('incorrect-current', next, () => {}), /passcode/);
  fail();
  await assert.rejects(vault.changePasscode(old, next, () => {}), /could not save/);
  assert.deepEqual([...records], original);
  await vault.changePasscode(old, next, () => {});
  await assert.rejects(stale.write(stale.read()), /another tab/);
  vault.lock();
  await assert.rejects(vault.unlock(old), /passcode/);
  assert.equal((await vault.unlock(next)).rooms[0].name, 'after');
  await vault.undoBackupRestore(() => {});
  assert.equal(vault.read().rooms[0].name, 'before');
});

test('phone polling is session-bound and profile reads omit media, conversations and provider details', async () => {
  const { vault } = fixture();
  const agent = { id:'alpha', name:'Name', personality:'Voice', avatarImage:'private', model:'device-only', specialties:['music'],
    continuityLineage:{ id:'lineage', activityState:'active', activeAgentId:'alpha' } };
  await vault.setup('fixture', { agents:[agent], localRestoreVersion:'rev', rooms:[{id:'private'}],
    workspaceAgentProfileSync:{version:'v'}, privateFiles:{files:[]}, providers:[{id:'private'}] });
  assert.deepEqual(Object.keys(vault.read('session')), ['localRestoreVersion']);
  const profiles = vault.read('profiles');
  assert.equal(profiles.agents[0].personality, 'Voice');
  assert.equal(profiles.workspaceAgentProfileSync.version, 'v');
  assert.doesNotMatch(JSON.stringify(profiles), /private|device-only|avatarImage|rooms|providers/);
  profiles.agents[0].specialties.push('edited');
  profiles.agents[0].continuityLineage.id = 'edited';
  assert.deepEqual(vault.read().agents[0], agent);
  vault.lock();
  for (const scope of ['session','profiles']) assert.throws(() => vault.read(scope), /Unlock/);
});

test('phone views detach requested fields and retain hidden-record protection without cloning file contents into bootstrap', async () => {
  const { vault } = fixture();
  await vault.setup('fixture', { settings:{owner:{displayName:'QA'},tokenBudget7d:4}, localRestoreVersion:'rev',
    agents:[{id:'alpha',name:'Name',avatarImage:'private'}], rooms:[{id:'chat'}], memoryFacts:[{id:'fact'}],
    privateFiles:{files:[{area:'media',path:'a',data:'AQ=='},{area:'memory',path:'b',data:'Ag=='}]} });
  const page = vault.readView('bootstrap');
  assert.equal(page.hasOtherRecords,true);
  assert.equal(page.privateFiles.files[0].path,'a');
  assert.equal(page.privateFiles.files[0].data,undefined);
  assert.equal(page.memoryFacts,undefined);
  page.agents[0].name = 'other';
  page.settings.owner.displayName = 'other';
  const roster = vault.readView('agents');
  assert.deepEqual(Object.keys(roster).sort(),['agents','localRestoreVersion']);
  assert.equal(roster.agents[0].name,'Name');
  assert.equal(vault.read().settings.owner.displayName,'QA');
  const media = vault.readView('media');
  assert.equal(media.privateFiles.files.length,1);
  assert.equal(media.privateFiles.files[0].data,'AQ==');
  assert.equal(media.rooms,undefined);
  assert.equal(media.agents[0].avatarImage,undefined);
  assert.throws(() => vault.readView('unexpected'), /Unknown/);
  vault.lock();
  assert.throws(() => vault.readView('bootstrap'), /Unlock/);
});

test('phone map revision follows vault writes, rollback, remote projections, lock and reopen', async () => {
  const {vault,fail} = fixture();
  const stamp = () => vault.viewRevision();
  assert.equal(stamp(), null);
  await vault.setup('fixture', {agents:[],rooms:[],settings:{}});
  const opened = stamp();
  vault.read();
  assert.equal(stamp(), opened);
  await vault.write({...vault.read(), test:1});
  const changed = stamp();
  assert.notEqual(changed, opened);
  fail();
  const failed = vault.write({...vault.read(), test:2});
  const optimistic = stamp();
  assert.notEqual(optimistic, changed);
  await assert.rejects(failed);
  assert.notEqual(stamp(), optimistic);
  assert.equal(vault.read().test, 1);
  const restored = stamp();
  await vault.writeProjection(state => ({...state, test:3}));
  const projected = stamp();
  assert.notEqual(projected, restored);
  vault.lock();
  assert.equal(stamp(), null);
  await vault.unlock('fixture');
  assert.notEqual(stamp(), projected);
});

test('phone map pages retain lineage checks and detached records without copying unrelated private content', async () => {
  const { vault } = fixture({ readDatedMemoryBackup: files => files.map(file => ({id:file.path})) });
  const agents = ['alpha','beta'].map(id => ({ id, continuityLineage:{id:'same'}, instructions:'private' }));
  const rows = agents.map(({ id }) => ({ agentId:id, label:'original' }));
  await vault.setup('fixture', { agents, rooms:[{id:'private'}], settings:{ unrelated:1 },
    memoryFacts:rows, agentSkills:rows, memories:rows, privateFiles:{files:[
      {area:'dated-memory', path:'fact', sha256:'hash', data:'AA=='}, {area:'media', path:'portrait'}]} });
  for (const [collection, key] of [['skills','agentSkills'],['memory-facts','memoryFacts'],['memories','memories']]) {
    const page = vault.readAgentRecords('alpha', collection);
    assert.equal(page.agents.length, 2);
    assert.equal(page.agents[1].continuityLineage.id, 'same');
    assert.equal(page.agents[0].instructions, undefined);
    assert.equal(page.rooms, undefined);
    assert.deepEqual(page[key].map(row => row.agentId), ['alpha']);
    page[key][0].label = 'changed';
    assert.equal(vault.read()[key][0].label, 'original');
    if (collection === 'memory-facts') {
      assert.equal(page.privateFiles.files.length, 1);
      assert.equal(page.privateFiles.files[0].data, undefined);
      assert.equal((await vault.readDesktopFacts(page))[0].id, 'fact');
    } else assert.equal(page.privateFiles, undefined);
  }
  assert.throws(() => vault.readAgentRecords('alpha','rooms'), /Unknown/);
  vault.lock();
  assert.throws(() => vault.readAgentRecords('alpha','skills'), /Unlock/);
});

test('phone map pages and sync share only byte-identical verified histories in one unlocked session', async t => {
  const reads = [];
  const { vault } = fixture({ verifiedDatedMemoryEvents(files, id) {
    reads.push(id);
    return history.verifiedDatedMemoryEvents(files, id);
  } });
  const agents = Array.from({ length: 22 }, (_, i) => ({ id: 'agent-' + i, continuityLineage: { id: 'lineage-' + crypto.randomUUID() } }));
  const date = '2026-11-01';
  const makeLog = async ({ id: agentId, continuityLineage: { id: lineageId } }, text = agentId) => {
    const event = history.normalizeEntry({ agentId, text }, { lineageId, date, now: date + 'T00:00:00.000Z' });
    return history.datedMemoryBackupFile({ format: history.DATED_MEMORY_FORMAT, version: 1, lineageId, date,
      entries: [await history.linkBackupEvent(event, 1, history.AUDIT_GENESIS)] });
  };
  const files = await Promise.all(agents.map(agent => makeLog(agent)));
  const snapshot = { agents, privateFiles: { files } };
  await vault.setup('fixture', snapshot);
  const page = () => vault.readAgentRecords('agent-0', 'memory-facts');
  const map = () => vault.readDesktopFacts(page(), 'agent-0');
  const [first, second] = await Promise.all([map(), map()]);
  first[0].text = 'edited';
  assert.equal(second[0].text, 'agent-0');
  assert.equal(second.length, 1);
  assert.deepEqual(reads, [agents[0].continuityLineage.id]);
  const sync = () => history.datedMemoryBackupHistories(snapshot, vault.readDatedEvents);
  const histories = await sync();
  assert.equal(histories.size, 22);
  histories.get(reads[0])[0].text = 'changed';
  assert.equal((await sync()).get(reads[0])[0].text, 'agent-0');
  const stale = page();
  await vault.replaceFromBackup(snapshot);
  await assert.rejects(vault.readDesktopFacts(stale, 'agent-0'), /workspace changed/);
  assert.equal((await map())[0].text, 'agent-0');
  assert.equal(reads.length, 22);
  t.diagnostic('22 lineages, 1 cold map verification, 0 repeated verifications across two sync reads, restore and paging.');
  const state = vault.read();
  const file = state.privateFiles.files[1];
  file.data = 'AAAA' + file.data.slice(4);
  await vault.write(state);
  assert.equal((await map())[0].text, 'agent-0');
  await assert.rejects(vault.readDesktopFacts(vault.read(), 'agent-1'), /integrity/);
  await assert.rejects(vault.readDesktopFacts(vault.read()), /integrity/);
  state.privateFiles.files[0] = await makeLog(agents[0], 'replacement');
  await vault.write(state);
  assert.equal((await map())[0].text, 'replacement');
  const pending = map();
  vault.lock();
  await assert.rejects(pending, /workspace changed/);
  assert.throws(map, /Unlock/);
  const before = reads.length;
  await vault.unlock('fixture');
  assert.equal((await map())[0].text, 'replacement');
  assert.equal(reads.length, before + 1);
});

test('batched verification checks the legacy prefix and predecessor across every hash batch', async () => {
  const date = '2026-12-01', lineageId = 'lineage-' + crypto.randomUUID();
  const fact = i => history.normalizeEntry({ agentId: 'alpha', text: 'Observation ' + i },
    { date, lineageId, now: date + 'T00:00:00.000Z' });
  const entries = [fact(0)];
  const log = { format: history.DATED_MEMORY_FORMAT, version: 1, lineageId, date, entries };
  let { tip } = await history.verifyBackupEvents([log], lineageId);
  for (let i = 1; i <= 70; i++) {
    const linked = await history.linkBackupEvent(fact(i), i + 1, tip);
    entries.push(linked);
    tip = linked.audit.hash;
  }
  assert.equal((await history.verifyBackupEvents([log], lineageId)).tip, tip);
  for (const index of [0, 1, 32, 33, 64, 70]) {
    const changed = structuredClone(log);
    changed.entries[index].text = 'Edited observation';
    await assert.rejects(history.verifyBackupEvents([changed], lineageId), /audit chain/);
  }
  const split = structuredClone(log);
  split.entries.splice(33, Infinity, await history.linkBackupEvent(fact(33), 34, history.AUDIT_GENESIS));
  await assert.rejects(history.verifyBackupEvents([split], lineageId), /audit chain/);
});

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

test('PIN saves detach one snapshot and avoid reading back the encrypted archive until restore', async () => {
  const { appContext, reads, records, fail } = fixture();
  const passcode = 'public-disposable-QA-fixture-only';
  let copies = 0;
  const { HexiGridBrowserVault: vault } = await appContext({
    structuredClone(value) { copies++; return structuredClone(value); }
  });
  const files = Array.from({ length: 200 }, (_, index) => ({
    area: 'workspace', path: String(index), data: 'YQ==', metadata: { index }
  }));
  files.push({ area: 'workspace', path: 'bytes', data: new Uint8Array([3]) });
  await vault.setup(passcode, { rooms: [{ name: 'private chat' }], privateFiles: { files } }, { pinProtected: true });
  const before = records.get('encrypted-state');
  files[0].metadata.index = -1;
  const state = vault.read();
  assert.equal(state.privateFiles.files[0].metadata.index, 0);
  reads.length = copies = 0;
  const first = vault.write(state);
  state.rooms[0].name = 'uncommitted';
  state.privateFiles.files[0].metadata.index = -2;
  state.privateFiles.files.at(-1).data[0] = 7;
  await first;
  assert.equal(copies, 1, 'one structured clone covers all mutable file metadata and state');
  assert.equal(vault.read().privateFiles.files.at(-1).data[0], 3);
  let retainedDraft;
  await vault.writeProjection(current => {
    retainedDraft = current;
    return { ...current, ownerMemoryVersion: 'revision' };
  });
  retainedDraft.rooms[0].name = 'edited after commit';
  await assert.rejects(vault.writeProjection(current => current, previous => {
    previous.rooms[0].name = 'rejected callback';
    throw new Error('authorization changed');
  }), /authorization changed/);
  fail();
  await assert.rejects(vault.write({ ...vault.read(), rooms: [] }), /could not save/);
  retainedDraft.rooms[0].name = 'edited after rollback';
  assert.equal(vault.read().rooms[0].name, 'private chat');
  assert.equal(reads.length, 0);
  const committed = records.get('encrypted-state');
  assert.equal(committed.salt, before.salt);
  assert.equal(committed.pinProtected, true);
  assert.notEqual(committed.iv, before.iv);
  assert.doesNotMatch(JSON.stringify(committed), /private chat/);

  await vault.replaceFromBackup({ rooms: [{ name: 'restored' }] });
  assert.deepEqual(reads, ['encrypted-state']);
  assert.deepEqual(records.get('encrypted-before-restore'), committed);
  await vault.write({ ...vault.read(), rooms: [{ name: 'saved after restore' }] });
  assert.equal(reads.length, 1);
  vault.lock();
  copies = 0;
  await vault.unlock(passcode, { snapshot: false });
  assert.equal(copies, 0, 'unlock exposes no mutable copy unless requested');
  assert.equal(vault.hasRestorePoint(), true);
  assert.equal(vault.read().rooms[0].name, 'saved after restore');
  await vault.undoBackupRestore();
  assert.equal(vault.read().rooms[0].name, 'private chat');
  assert.equal(vault.read().privateFiles.files[0].metadata.index, 0);
  assert.equal(vault.hasRestorePoint(), false);
});

test('Google sync and restore preflight omit chat contents while enforcing local revisions and replace approval', async () => {
  const { appContext, reads } = fixture();
  const preferences = new Map();
  const uid = 'fixture-workspace-owner';
  const context = await appContext({
    HexiGridPreferences: { getItem: key => preferences.get(key), setItem: (key, value) => preferences.set(key, value) },
    HexiGridGoogle: { native: true, current: () => ({ uid }), workspaceKey: async () => 'public-disposable-QA-fixture-only' }
  });
  const { HexiGridBrowserVault: vault, HexiGridStandalone: runtime } = context;
  const send = (url, body, method = 'POST') => runtime.request(url, { method, body: JSON.stringify(body) });
  await send('/api/auth/workspace', {});
  await send('/api/auth/pin', { pin: '703421' }, 'PUT');
  assert.equal(vault.readView('restore').hasOtherRecords, false);
  const base = vault.read();
  base.rooms.push({ id: 'room-private', name: 'private chat', messages: [] });
  base.privateFiles = { files: [{ area: 'media', path: 'private photo', data: 'YQ==' }] };
  await vault.write(base);
  assert.equal(vault.readView('restore').hasOtherRecords, true);
  for (const view of ['syncWrite', 'restore']) assert.doesNotMatch(JSON.stringify(vault.readView(view)), /private chat|private photo/);
  let fullReads = 0;
  context.HexiGridBrowserVault = { ...vault, read(scope) {
    if (scope === undefined) fullReads++;
    return vault.read(scope);
  } };
  reads.length = 0;
  const publish = () => send('/api/workspace-sync/records', { changes: [], expectedFileId: null, fileId: 'fixture-revision' }, 'PUT');
  assert.equal((await publish()).fileId, 'fixture-revision');
  const snapshot = await send('/api/workspace-sync/records', undefined, 'GET');
  assert.equal(snapshot.fileId, 'fixture-revision');
  assert.equal(snapshot.records['chat:room-private'].name, 'private chat');
  assert.equal(vault.readView('syncRead').activity, undefined);
  await assert.rejects(publish(), { status: 409 });
  const checkpoint = () => send('/api/workspace-sync', { fileId: 'fixture-file', expectedFileId: null, fingerprint: 'd'.repeat(64) }, 'PUT');
  assert.equal((await checkpoint()).checkpoint.fileId, 'fixture-file');
  await assert.rejects(checkpoint(), { status: 409 });
  await assert.rejects(send('/api/backup/import', { googleWorkspace: true }), /Confirm restoring/);
  assert.equal(fullReads, 0);
  assert.equal(reads.length, 0);
  assert.equal(vault.read().rooms[0].name, 'private chat');
  assert.equal(vault.read().googleWorkspaceRecords.fileId, 'fixture-revision');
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

test('Personal browser reopens only its own encrypted vault and Shared never replaces that choice', async () => {
  const { app, records } = fixture();
  const preferences = new Map();
  const personal = { uid: 'fixture-registered-browser-owner' };
  let identity = personal;
  const options = {
    HexiGridPreferences: { getItem: key => preferences.get(key), setItem: (key, value) => preferences.set(key, value) },
    HexiGridGoogle: { current: () => identity },
  };
  let runtime = await app(options);
  const send = (path, body) => runtime.request('/api/' + path, { method: 'POST', body: JSON.stringify(body) });
  const status = () => runtime.request('/api/auth/status');
  const resume = () => send('auth/workspace', { personal: true, resume: true });
  const password = 'public-disposable-QA-fixture-only';
  await send('auth/setup', { password });
  await send('agents', { name: 'Local browser' });
  await send('auth/lock', {});
  await send('auth/workspace', { personal: true });
  assert.equal(preferences.has('hexigrid-browser-workspace'), false);
  await send('auth/setup', { password });
  await send('agents', { name: 'Personal browser' });
  const selector = preferences.get('hexigrid-browser-workspace');
  assert.match(selector, /^[a-f0-9]{64}$/);
  assert.ok(records.has('encrypted-state:' + selector));
  runtime = await app(options);
  assert.equal((await status()).googleWorkspace, true);
  assert.equal((await resume()).authenticated, false);
  await assert.rejects(runtime.request('/api/bootstrap'), { status: 401 });
  identity = { uid: 'fixture-visitor' };
  await assert.rejects(resume(), { status: 401 });
  await assert.rejects(send('auth/login', { password }), { status: 401 });
  await send('auth/workspace', { temporary: true });
  await send('agents', { name: 'Shared browser' });
  await send('auth/logout', {});
  assert.equal(preferences.get('hexigrid-browser-workspace'), selector);
  runtime = await app(options);
  identity = personal;
  preferences.set('hexigrid-signed-out', 'yes');
  await assert.rejects(resume(), { status: 401 });
  preferences.set('hexigrid-signed-out', 'no');
  await resume();
  await send('auth/login', { password });
  assert.equal((await runtime.request('/api/bootstrap')).agents[0].name, 'Personal browser');
  await send('auth/lock', {});
  await send('auth/workspace', { local: true });
  runtime = await app(options);
  assert.equal((await status()).googleWorkspace, false);
  await send('auth/login', { password });
  assert.equal((await runtime.request('/api/bootstrap')).agents[0].name, 'Local browser');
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

test('standalone memory checks follow this chat and agent during a pending read', async () => {
  const { appContext } = fixture();
  const context = await appContext({
    document: new EventTarget(),
    HexiGridLocalMemoryFacts: await import('../public/local-memory-facts.mjs'),
    HexiGridSkillSchema: await import('../public/agent-skills.mjs'),
    HexiGridAgentSkillContext: await import('../public/agent-skill-context.mjs')
  });
  vm.runInNewContext(await readFile(new URL('../public/standalone-memory.js', import.meta.url), 'utf8'), context);
  const send = (route, body, method = 'POST') => context.HexiGridStandalone.request(route, { method, body: JSON.stringify(body) });
  await send('/api/auth/setup', { password: 'public-disposable-QA-fixture-only' });
  await assert.rejects(send('/api/agents', { name: 'QA invalid policy', approvalPolicy: 'unrecognized' }), { status: 400 });
  const { agent } = await send('/api/agents', { name: 'QA responder by Codex' });
  const { room } = await send('/api/rooms', { name: 'QA memory by Codex', agentIds: [agent.id] });
  const { room: other } = await send('/api/rooms', { name: 'QA independent by Codex', agentIds: [agent.id] });
  const mode = (id, mode, expectedMode = 'converse') => send(`/api/rooms/${id}/work-mode`, { mode, expectedMode }, 'PATCH');
  await mode(room.id, 'plan');
  const { ownerMessageId } = await send(`/api/rooms/${room.id}/messages/user`, { content: 'Check this project.' });
  const read = () => send(`/api/agents/${agent.id}/memory-turn-context`, { roomId: room.id, parentMessageId: ownerMessageId });
  const vault = context.HexiGridBrowserVault;
  let duringRead = () => mode(other.id, 'build');
  context.HexiGridBrowserVault = { ...vault, async readDesktopFacts(state) {
    await duringRead();
    return vault.readDesktopFacts(state);
  } };
  assert.equal((await read()).memoryContext.status, 'disabled', 'a different chat changing mode leaves this read intact');
  assert.equal(vault.read().rooms.find(item => item.id === other.id).workMode, 'build');
  duringRead = () => send(`/api/agents/${agent.id}`, { name: 'QA renamed by Codex', useMemories: true }, 'PATCH');
  assert.equal((await read()).memoryContext.status, 'disabled', 'saving an unchanged memory preference leaves this read intact');
  const stale = error => error.status === 409 && error.body?.code === 'BROWSER_TURN_CHANGED';
  duringRead = () => mode(room.id, 'build', 'plan');
  await assert.rejects(read(), stale);
  duringRead = () => send(`/api/agents/${agent.id}`, { approvalPolicy: 'ask', expectedApprovalPolicy: '' }, 'PATCH');
  await assert.rejects(read(), stale);
  assert.equal((await read()).memoryContext.status, 'denied');
  const chatAccess = (approvalPolicy, expectedOverride) => send(`/api/rooms/${room.id}/approval-policy`, {
    approvalPolicy, expectedApprovalPolicy: 'review', expectedOverride
  }, 'PATCH');
  await chatAccess('review', '');
  await assert.rejects(chatAccess('full', ''), { status: 409 });
  duringRead = () => send('/api/settings', { approvalPolicy: 'ask' }, 'PATCH');
  assert.equal((await read()).memoryContext.status, 'disabled', 'an explicit chat override still governs the read when the workspace changes');
  await chatAccess('', 'review');
  assert.equal((await read()).memoryContext.status, 'denied', 'clearing the override restores the profile access choice');
});

test('Android backup restore atomically keeps an encrypted undo point across app restarts', async () => {
  const { appContext, records, fail } = fixture();
  let { HexiGridBrowserVault: vault, HexiGridStandalone: runtime, HexiGridBrowserCrypto: encryption } = await appContext();
  const passcode = 'public-disposable-QA-fixture-only';
  const passphrase = 'synthetic-android-backup-passphrase';
  const send = (route, body, method = 'POST') => runtime.request(route, { method, body: JSON.stringify(body) });
  const snapshot = () => runtime.request('/api/bootstrap');
  await send('/api/auth/setup', { password: passcode });
  const { agent } = await send('/api/agents', { name: 'QA Android backup fixture by Codex', approvalPolicy: 'full' });
  const { room } = await send('/api/rooms', { name: 'QA planning chat by Codex', agentIds: [agent.id] });
  const { room: other } = await send('/api/rooms', { name: 'QA other chat by Codex', agentIds: [agent.id] });
  await send(`/api/rooms/${room.id}/work-mode`, { mode: 'plan', expectedMode: 'converse' }, 'PATCH');
  await send(`/api/rooms/${room.id}/approval-policy`, { approvalPolicy: 'full', expectedApprovalPolicy: 'review', expectedOverride: '' }, 'PATCH');
  const link = { id: 'link-return', agentId: agent.id, tokenHash: 'K'.repeat(43), status: 'connected',
    purpose: 'profile-return', capabilities: ['own-profile-sync'], nonces: ['seen'] };
  await vault.writeProjection(state => ({ ...state, agentLinks: [link] }));
  const { envelope } = await send('/api/backup/export', { passphrase });
  const manual = await encryption.decryptWithPassphrase(envelope, passphrase);
  assert.equal('tokenHash' in manual.state.agentLinks[0], false);
  assert.equal(manual.state.agentLinks[0].status, 'revoked');
  await send(`/api/agents/${agent.id}`, { name: 'QA local change before restore by Codex' }, 'PATCH');
  const confirmed = { envelope, passphrase, confirmReplace: true, approved: true };
  await send('/api/settings', { approvalPolicy: 'ask' }, 'PATCH');
  await assert.rejects(send('/api/backup/import', { ...confirmed, confirmReplace: false }), { status: 409 });
  await assert.rejects(send('/api/backup/import', { ...confirmed, approved: false }), { status: 409 });
  await assert.rejects(send('/api/backup/import', { ...confirmed, passphrase: 'wrong fixture password' }), /not correct/);
  fail();
  await assert.rejects(send('/api/backup/import', confirmed), /could not save/);
  assert.equal((await snapshot()).agents[0].name, 'QA local change before restore by Codex');
  assert.equal(records.size, 1);

  await send('/api/backup/import', confirmed);
  const restored = await snapshot();
  assert.equal(vault.read().agentLinks[0].restoreLinkSyncPending, true);
  assert.equal(restored.agents[0].name, 'QA Android backup fixture by Codex');
  assert.equal(restored.backupRecovery.localRollbackAvailable, true);
  const planning = restored.rooms.find(item => item.id === room.id);
  assert.equal(planning.workMode, 'plan', 'a planning chat does not block a confirmed owner restore');
  assert.equal(restored.rooms.find(item => item.id === other.id).workMode, 'converse');
  assert.equal(restored.settings.approvalPolicy, 'ask');
  assert.equal(chatModes.agentApprovalPolicy(restored.agents[0], restored.settings.approvalPolicy), 'ask');
  assert.equal(chatModes.chatApprovalPolicy(planning, restored.settings.approvalPolicy), 'ask', 'backup restore cannot grant full access');
  assert.equal(records.size, 2);
  const recovery = records.get('encrypted-before-restore');
  assert.ok(recovery.ciphertext);
  assert.doesNotMatch(JSON.stringify(recovery), /QA local change/);
  await send(`/api/agents/${agent.id}`, { name: 'QA edit after restore by Codex' }, 'PATCH');
  await send('/api/auth/logout', {});
  ({ HexiGridBrowserVault: vault, HexiGridStandalone: runtime } = await appContext());
  await send('/api/auth/login', { password: passcode });
  assert.equal((await snapshot()).backupRecovery.localRollbackAvailable, true);
  fail();
  await assert.rejects(send('/api/backup/rollback', { approved: true }), /could not save/);
  assert.equal((await snapshot()).agents[0].name, 'QA edit after restore by Codex');
  assert.equal(records.size, 2);

  await send('/api/backup/rollback', { approved: true });
  assert.deepEqual(vault.read().agentLinks, [link], 'a local encrypted Undo recovers the original restricted pairing');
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

test('manual import never enrolls a Drive account and encrypted Undo respects a later opt-out', async () => {
  const { appContext } = fixture();
  const { HexiGridBrowserVault: vault } = await appContext();
  const sync = { subject: 'original', version: 'old', checkpoint: { revision: 'base' } };
  await vault.setup('public-disposable-QA-fixture-only', { agents: [], rooms: [], workspaceAgentProfileSync: sync });
  const restore = () => vault.replaceFromBackup({ agents: [], rooms: [],
    workspaceAgentProfileSync: { subject: 'other', version: 'foreign' } }, () => {});
  await restore();
  assert.equal(vault.read().workspaceAgentProfileSync.subject, null);
  await vault.undoBackupRestore(() => {});
  const restored = vault.read().workspaceAgentProfileSync;
  assert.equal(restored.subject, 'original');
  assert.equal(restored.checkpoint.revision, 'base');
  assert.notEqual(restored.version, sync.version);
  await restore();
  await vault.writeProjection(current => ({ ...current, workspaceAgentProfileSync: { subject: null, disabledFor: 'original' } }));
  await vault.undoBackupRestore(() => {});
  const off = vault.read().workspaceAgentProfileSync;
  assert.equal(off.disabledFor, 'original');
  assert.equal(off.subject, null);
  assert.equal(off.checkpoint, null);
});
