import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { clearForeignWorkspaceSync, preserveSignInAfterUndo } from '../lib/workspace-sync-routes.mjs';
import vm from 'node:vm';
import { accessAgentProfileSyncKey, applyAgentProfileSync, decryptAgentProfileSnapshot, encryptAgentProfileSnapshot, portableAgentProfiles,
  readAgentProfileSync, reconcileAgentProfiles, synchronizeAgentProfiles, writeAgentProfileSync } from '../public/agent-profile-sync.mjs';
import { normalizeContinuityLineage } from '../lib/continuity-lineage.mjs';

const scout = { id: 'agent-scout', name: 'Fixture Scout', personality: 'Creative', specialties: ['Planning'] };
const planner = { id: 'agent-planner', name: 'Fixture Planner' };
const reviewer = { id: 'agent-reviewer', name: 'Fixture Reviewer' };
const subject = 'fixture-google-subject';
const passphrase = 'fixture-agent-sync-phrase';

test('only approved portable profile fields reach the sync snapshot', () => {
  const [profile] = portableAgentProfiles([{
    ...scout, role: 'Coordinator', color: '#0a1b2c', password: 'private value',
    workspacePath: 'private-files', runnerHome: 'device-private', avatarModelId: 'device-asset',
    model: 'provider:local-device-id:example', credentials: { key: 'private value' },
    bindings: { tools: { fileAccess: true } }, useMemories: true, externalEmail: 'fixture@example.test'
  }]);
  assert.deepEqual(profile, {
    id: scout.id, name: scout.name, role: 'Coordinator', color: '#0a1b2c', personality: 'Creative',
    instructions: '', rules: '', appearanceDescription: '', specialties: ['Planning']
  });
  assert.throws(() => portableAgentProfiles([scout, scout]), /duplicate ID/);
  assert.throws(() => portableAgentProfiles([{ ...scout, instructions: 'api key: synthetic-local-credential' }]), { code: 'CONTINUITY_SECRET' });
});

test('first sync combines independently created agents without guessing identity from names', () => {
  const { profiles, conflicts } = reconcileAgentProfiles({
    base: [], local: [scout], remote: [{ ...reviewer, name: scout.name }]
  });
  assert.deepEqual(profiles.map(profile => profile.id), [reviewer.id, scout.id]);
  assert.deepEqual(conflicts, []);
});

test('an interrupted first workspace sync restores agents from the encrypted workspace', async () => {
  await import('../public/browser-crypto.js');
  const revision = 'fixture-first-revision';
  const history = normalizeContinuityLineage({}, { agentId: scout.id });
  const revisions = new Map();
  let device = { version: 'first-device-version', enabled: false, profiles: [planner], checkpoint: null };
  const result = await synchronizeAgentProfiles({ subject, passphrase, managed: true, enable: true, approved: true,
    readInitialProfiles: async () => [{ ...scout, continuityLineage: history }],
    local: {
      read: async () => device,
      write: async ({ expectedVersion, profiles, checkpoint }) => {
        assert.equal(expectedVersion, device.version);
        device = { version: device.version + '-next', enabled: true, profiles, checkpoint };
        return device;
      },
    },
    cloud: {
      listRevisions: async () => [...revisions.keys()],
      reserveRevision: async () => revision,
      publishRevision: async (id, envelope) => revisions.set(id, envelope),
    },
  });
  assert.equal(result.status, 'synced');
  assert.deepEqual(device.profiles.map(profile => profile.id), [planner.id, scout.id]);
  assert.equal(device.profiles.find(profile => profile.id === scout.id).memoryLineageId, history.id);
  assert.deepEqual((await decryptAgentProfileSnapshot({ subject, revision, envelope: revisions.get(revision), passphrase, managed: true })).profiles,
    device.profiles);
});

test('independent offline edits combine with the same result from each device', () => {
  const base = [scout];
  const local = [{ ...scout, personality: 'Curious' }, planner];
  const remote = [{ ...scout, instructions: 'Compare available options.' }, reviewer];
  const android = reconcileAgentProfiles({ base, local, remote });
  const desktop = reconcileAgentProfiles({ base, local: remote, remote: local });
  assert.deepEqual(android, desktop);
  assert.deepEqual(android.conflicts, []);
  assert.deepEqual(android.profiles.map(profile => profile.id), [planner.id, reviewer.id, scout.id]);
  const mergedScout = android.profiles.find(profile => profile.id === scout.id);
  assert.equal(mergedScout.personality, 'Curious');
  assert.equal(mergedScout.instructions, 'Compare available options.');
});

test('conflicting edits retain both versions and keep the current local profile', () => {
  const local = { ...scout, name: 'Phone Scout' };
  const remote = { ...scout, name: 'Desktop Scout' };
  const result = reconcileAgentProfiles({ base: [scout], local: [local], remote: [remote] });
  assert.equal(result.profiles[0].name, local.name);
  assert.deepEqual(result.conflicts, [{ id: scout.id, fields: ['name'], local: portableAgentProfiles([local])[0], remote: portableAgentProfiles([remote])[0] }]);
});

test('deletion never silently removes the other device’s profile or revives a locally deleted edit', () => {
  const base = [scout];
  const fromRemote = reconcileAgentProfiles({ base, local: [scout], remote: [] });
  assert.equal(fromRemote.profiles[0].id, scout.id);
  assert.deepEqual(fromRemote.conflicts[0].fields, ['deletion']);
  assert.equal(fromRemote.conflicts[0].remote, null);
  const changedAfterLocalDelete = reconcileAgentProfiles({ base, local: [], remote: [{ ...scout, name: 'Updated Scout' }] });
  assert.equal(changedAfterLocalDelete.profiles.length, 0);
  assert.equal(changedAfterLocalDelete.conflicts[0].remote.name, 'Updated Scout');
  assert.deepEqual(reconcileAgentProfiles({ base, local: [], remote: [scout] }), { profiles: [], conflicts: [] });
});

test('applying a reviewed sync preserves the local model and permissions and rejects stale overwrites', () => {
  const agents = [{ ...scout, model: 'fixture-local-model', grantedCapabilities: ['messages'], workspacePath: 'device workspace' }];
  const expectedProfiles = portableAgentProfiles(agents);
  const profiles = [{ ...scout, personality: 'Curious', model: 'fixture-remote-model', grantedCapabilities: ['desktop-control'] }, planner];
  const createAgent = () => ({ model: '', grantedCapabilities: [] });
  const updated = applyAgentProfileSync({ agents, expectedProfiles, profiles, createAgent });
  assert.equal(updated[0].personality, 'Curious');
  assert.equal(updated[0].model, 'fixture-local-model');
  assert.equal(updated[0].workspacePath, 'device workspace');
  assert.deepEqual(updated[0].grantedCapabilities, ['messages']);
  assert.equal(updated[1].id, planner.id);
  assert.equal(updated[1].model, '');
  assert.deepEqual(updated[1].grantedCapabilities, []);
  assert.equal(agents[0].personality, 'Creative');
  assert.throws(() => applyAgentProfileSync({ agents: updated, expectedProfiles, profiles, createAgent }), { code: 'AGENT_PROFILE_SYNC_STALE' });
  assert.throws(() => applyAgentProfileSync({ agents, expectedProfiles, profiles: [], createAgent }), { code: 'AGENT_PROFILE_SYNC_DELETE_REVIEW' });
});

test('workspace memory choices survive a device change and never carry local connection details', () => {
  const local = { ...scout, model:'local', memoryLearningModel:'private', learnFromConversations:true, useMemories:false };
  const from = (learnFromConversations, useMemories) => [{ ...scout, learnFromConversations, useMemories }];
  const received = portableAgentProfiles([local], true)[0];
  assert.equal(received.useMemories, false);
  assert.equal(received.learnFromConversations, true);
  assert.ok(!Object.hasOwn(received,'memoryLearningModel'));
  assert.ok(!Object.hasOwn(portableAgentProfiles([local])[0], 'learnFromConversations'));
  assert.throws(() => portableAgentProfiles(from('no',false), true), /memory preference/);
  const merge = (base, local, remote) => reconcileAgentProfiles({base, local, remote, managed:true}).profiles[0];
  const split = merge([], from(true,false), from(false,true));
  assert.equal(split.learnFromConversations,false);
  assert.equal(split.useMemories,false);
  const unchanged = from(false,true);
  const edited = merge(unchanged, unchanged, from(true,false));
  assert.deepEqual(edited,received);
  assert.deepEqual(merge([received], [scout], [received]),received);
  const profile = { ...scout, memoryLearningModel:'on-this-device', model:'saved', learnFromConversations:false, useMemories:true };
  const [applied] = applyAgentProfileSync({ agents:[profile], managed:true, profiles:[edited], expectedProfiles:unchanged });
  assert.equal(applied.useMemories, false);
  assert.equal(applied.learnFromConversations, true);
  assert.equal(applied.memoryLearningModel, 'on-this-device');
  assert.equal(applied.model,'saved');
  assert.throws(() => applyAgentProfileSync({agents:[applied], managed:true, expectedProfiles:unchanged, profiles:[edited]}), {code:'AGENT_PROFILE_SYNC_STALE'});
});

test('managed workspace sync preserves new agents’ exact memory identities through a legacy revision', async () => {
  await import('../public/browser-crypto.js');
  const at = '2026-12-03T12:00:00.000Z';
  const lineageId = 'lineage-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const createMemoryLineage = (agentId, id) => normalizeContinuityLineage({ id }, { agentId, now: at });
  const native = { ...scout, continuityLineage: createMemoryLineage(scout.id, lineageId), model: 'other-device-model',
    useMemories: false, learnFromConversations: true, grantedCapabilities: ['desktop-control'], projectReadFolder: 'other-device-folder' };
  const source = { agents: [native] };
  const [portable] = readAgentProfileSync(source, subject, true).profiles;
  assert.equal(portable.memoryLineageId, lineageId);
  assert.equal(portable.model, undefined);
  assert.equal(portable.grantedCapabilities, undefined);
  assert.equal(portable.projectReadFolder, undefined);
  assert.equal(readAgentProfileSync(source, subject).profiles[0].memoryLineageId, undefined);
  const root = 'profile-root-ancestor';
  const legacy = 'profile-legacy-update';
  const repaired = 'profile-lineage-restored';
  const files = new Map([
    [root, await encryptAgentProfileSnapshot({ subject, revision: root, agents: [portable], passphrase, managed: true })],
    [legacy, await encryptAgentProfileSnapshot({ subject, revision: legacy, parents: [root], agents: [{ ...scout, personality: 'Curious' }], passphrase })],
  ]);
  const workspace = { agents: [], settings: { workMode: 'converse', approvalPolicy: 'full' } };
  const read = async () => structuredClone(readAgentProfileSync(workspace, subject, true));
  let version = 0;
  const result = await synchronizeAgentProfiles({ subject, passphrase, managed: true, enable: true, approved: true,
    local: { read, write: async request => {
      writeAgentProfileSync(workspace, { subject, request, createAgent: () => ({ model: '', grantedCapabilities: [] }),
        createMemoryLineage, version: `local-version-${++version}`, at, managed: true });
      return read();
    } },
    cloud: { listRevisions: async () => [...files.keys()], readRevision: async id => files.get(id), reserveRevision: async () => repaired,
      publishRevision: async (id, envelope) => { files.set(id, envelope); } },
  });
  assert.equal(result.status, 'synced');
  assert.equal(workspace.agents[0].continuityLineage.id, lineageId);
  assert.equal(workspace.agents[0].personality, 'Curious');
  assert.equal(workspace.agents[0].useMemories, false);
  assert.equal(workspace.agents[0].learnFromConversations, true);
  assert.equal(workspace.agents[0].model, '');
  assert.deepEqual(workspace.agents[0].grantedCapabilities, []);
  const opened = await decryptAgentProfileSnapshot({ subject, revision: repaired, envelope: files.get(repaired), passphrase, managed: true });
  assert.equal(opened.profiles[0].memoryLineageId, lineageId);
  // Already enrolled, current Drive revision, but an earlier client kept only
  // the visible profile fields. Recover its history even with Ask on for agents.
  delete workspace.agents[0].continuityLineage;
  delete workspace.workspaceAgentProfileSync.checkpoint.profiles[0].useMemories;
  delete workspace.workspaceAgentProfileSync.checkpoint.profiles[0].learnFromConversations;
  workspace.settings.approvalPolicy = 'ask';
  await synchronizeAgentProfiles({ subject, passphrase, managed: true, local: { read, write: async request => {
    assert.equal(request.approved, false);
    writeAgentProfileSync(workspace, { subject, request, createMemoryLineage, version: 'rebound', at, managed: true });
    return read();
  } }, cloud: { listRevisions: async () => [...files.keys()], readRevision: async id => files.get(id) } });
  assert.equal(workspace.agents[0].continuityLineage.id, lineageId);
  const existing = { ...scout, continuityLineage: createMemoryLineage(scout.id, 'lineage-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb') };
  const next = applyAgentProfileSync({ agents: [existing], expectedProfiles: readAgentProfileSync({ agents: [existing] }, subject, true).profiles,
    profiles: [{ ...portable, personality: 'Updated', memoryLineageId: lineageId }, { ...planner, memoryLineageId: existing.continuityLineage.id }],
    createAgent: () => ({}), createMemoryLineage, managed: true });
  assert.equal(next[0].continuityLineage, existing.continuityLineage);
  assert.equal(next[1].continuityLineage, undefined);
});

test('portable snapshots encrypt profile content and reject another account or malformed envelope', async () => {
  const sandbox = { window: {}, crypto: globalThis.crypto, TextEncoder, TextDecoder, Uint8Array, atob, btoa };
  vm.runInNewContext(await readFile(new URL('../public/browser-crypto.js', import.meta.url), 'utf8'), sandbox);
  const crypto = sandbox.window.HexiGridBrowserCrypto;
  const revision = 'fixture-revision';
  const parents = ['fixture-parent'];
  const envelope = await encryptAgentProfileSnapshot({ subject, revision, parents, agents: [scout], passphrase }, crypto);
  const upload = JSON.stringify(envelope);
  assert.ok(!upload.includes(subject) && !upload.includes(scout.name) && !upload.includes(scout.id) && !upload.includes(parents[0]));
  assert.deepEqual(await decryptAgentProfileSnapshot({ subject, revision, envelope, passphrase }, crypto),
    { revision, parents, profiles: portableAgentProfiles([scout]) });
  await assert.rejects(decryptAgentProfileSnapshot({ subject: 'other-google-subject', revision, envelope, passphrase }, crypto), /different account/);
  await assert.rejects(decryptAgentProfileSnapshot({ subject, revision: 'unrelated-revision', envelope, passphrase }, crypto), /different revision/);
  await assert.rejects(decryptAgentProfileSnapshot({ subject, revision, envelope, passphrase: 'wrong fixture phrase' }, crypto), /not correct/);
  await assert.rejects(encryptAgentProfileSnapshot({ subject, revision, parents: [revision], agents: [scout], passphrase }, crypto), /invalid parent/);
  const maliciousEnvelope = { ...envelope, iterations: 2 ** 32 };
  const mustNotDerive = { ...crypto, decryptWithPassphrase: () => assert.fail('An invalid KDF must be rejected before key derivation') };
  await assert.rejects(decryptAgentProfileSnapshot({ subject, revision, envelope: maliciousEnvelope, passphrase }, mustNotDerive), /not a supported/);
});

test('a password write completing after revocation removes only its retired credential', async () => {
  const credentials = new Map();
  const workspace = { settings: { workMode: 'plan' }, agentProfileSync: { subject, version: 'first-enrollment' } };
  const vault = {
    async set(ref, value) {
      credentials.set(ref, value);
      workspace.agentProfileSync = { subject, version: 'next-enrollment' };
      credentials.set('agent-sync-next-enrollment', 'independent-fixture-value');
    },
    async remove(ref) { credentials.delete(ref); },
  };
  await assert.rejects(accessAgentProfileSyncKey({ currentWorkspace: () => workspace, subject, vault,
    request: { approved: true, passphrase, expectedVersion: 'first-enrollment' },
  }), { status: 409 });
  assert.deepEqual([...credentials.keys()], ['agent-sync-next-enrollment']);
});

test('profile history reads overlap in bounded batches and incomplete history never commits', async () => {
  await import('../public/browser-crypto.js');
  const listing = Array.from({ length: 9 }, (_, i) => `account-revision-${i}`);
  const first = listing[0];
  const profiles = portableAgentProfiles([scout]);
  const seed = await encryptAgentProfileSnapshot({ subject, revision: first, agents: [scout], passphrase });
  const crypto = globalThis.HexiGridBrowserCrypto;
  const key = await crypto.deriveKey(passphrase, crypto.base64ToBytes(seed.salt));
  const payload = await crypto.open(seed, key);
  const records = [seed];
  for (const [i, revision] of listing.entries()) if (i) {
    records.push(await crypto.seal({ ...payload, revision, parents: [listing[i-1]] }, key, { purpose: seed.purpose, salt: seed.salt }));
  }
  let concurrent = 0, peak = 0, fail = false, reads = 0;
  const local = { read: async () => ({ enabled:true, profiles, checkpoint:{ revision: listing.at(-1), profiles } }),
    write: async () => assert.fail('An unchanged or incomplete listing must not be written') };
  const cloud = { listRevisions: async () => [...listing].reverse(), async readRevision(id) {
    reads++;
    peak = Math.max(peak, ++concurrent);
    await new Promise(resolve => setImmediate(resolve));
    concurrent--;
    if (fail && id === first) throw new Error('Interrupted revision');
    return records[listing.indexOf(id)];
  } };
  const sync = () => synchronizeAgentProfiles({ subject, passphrase, local, cloud });
  assert.equal((await sync()).status, 'synced');
  assert.equal(peak, 4);
  assert.equal(reads, listing.length);
  reads = 0;
  fail = true;
  await assert.rejects(sync(), /Interrupted revision/);
  assert.equal(reads, 4);
  assert.equal(concurrent, 0);
});

test('an unchanged automatic sync lists Drive without downloading revisions again', async () => {
  const snapshot = { enabled: true, version: 'fixture-version', profiles: portableAgentProfiles([scout]) };
  const previous = { status: 'synced', local: snapshot, listing: ['rev-a', 'rev-b'] };
  const local = { read: async () => structuredClone(snapshot) };
  const cloud = {
    listRevisions: async () => ['rev-b', 'rev-a'],
    readRevision: async () => assert.fail('Downloaded an unchanged revision'),
  };
  assert.equal(await synchronizeAgentProfiles({ local, cloud, subject, passphrase, previous }), previous);
});

test('changing Google owners clears only the former owner’s Drive checkpoints and permits the first managed write', () => {
  const subject = 'new-account';
  const old = { subject: 'prior-account', version: 'previous', checkpoint: null };
  const agents = [];
  const workspace = { settings: { auth: { googleSubject: subject } }, agents, rooms: [{ id: 'kept' }],
    workspaceAgentProfileSync: old, googleWorkspaceRecords: { ...old, mediaReady: true }, googleWorkspaceSync: { ...old, documentsReady: true } };
  const write = () => {
    const { version, profiles } = readAgentProfileSync(workspace, subject, true);
    return writeAgentProfileSync(workspace, { subject, managed: true, version: 'new-version', at: '2026-12-22T09:00:00Z',
      request: { enable: true, approved: true, expectedVersion: version, expectedProfiles: profiles, profiles,
        checkpoint: { profiles, revision: 'first-write' } } });
  };
  assert.throws(write, { status: 403 });
  assert.equal(clearForeignWorkspaceSync(workspace), true);
  assert.equal(workspace.googleWorkspaceRecords, undefined);
  assert.equal(workspace.googleWorkspaceSync, undefined);
  assert.equal(workspace.agents, agents);
  assert.equal(workspace.rooms[0].id, 'kept');
  write();
  assert.equal(clearForeignWorkspaceSync(workspace), false);
  assert.equal(readAgentProfileSync(workspace, subject, true).checkpoint.revision, 'first-write');
  delete workspace.settings.auth.googleSubject;
  assert.equal(clearForeignWorkspaceSync(workspace), true);
  workspace.workspaceAgentProfileSync = { subject: null, disabledFor: subject };
  assert.equal(clearForeignWorkspaceSync(workspace), false);
  assert.equal(readAgentProfileSync(workspace, subject, true).disabled, true);
});

test('Undo retains a later Google disconnect or account switch without reviving old Drive checkpoints', () => {
  const previous = { settings: { auth: { googleSubject: 'before' }, sync: { enabled: true } },
    workspaceAgentProfileSync: { subject: 'before' }, agentProfileSync: { subject: 'before' },
    googleWorkspaceSync: { fileId: 'old' }, googleWorkspaceRecords: { subject: 'before' } };
  const unchanged = structuredClone(previous);
  preserveSignInAfterUndo(unchanged, { settings: { auth: {} }, recovery: {} });
  assert.deepEqual(unchanged, previous);
  for (const auth of [{ provider: 'local' }, { provider: 'google', googleSubject: 'after' }]) {
    const restored = structuredClone(previous);
    const current = { recovery: { googleAccountChanged: true }, settings: { auth, sync: { enabled: false } },
      workspaceAgentProfileSync: { disabledFor: 'before' } };
    preserveSignInAfterUndo(restored, current);
    assert.deepEqual(restored.settings, current.settings);
    assert.deepEqual(restored.workspaceAgentProfileSync, { disabledFor: 'before' });
    for (const field of ['agentProfileSync', 'googleWorkspaceSync', 'googleWorkspaceRecords']) assert.equal(restored[field], undefined);
  }
});

test('Undo retains a new local passcode and keeps a changed PIN scoped to its Google owner', () => {
  const current = { recovery: { localPasscodeChanged: true, lockPinChanged: true },
    settings: { auth: { googleSubject: 'owner', hash: 'updated', salt: 'new', recoverySalt: 'next', recoveryHash: 'changed', lockPin: { hash: 'current' } } } };
  for (const googleSubject of ['owner', 'another', undefined]) {
    const restored = { settings: { auth: { googleSubject, hash: 'old' } } };
    preserveSignInAfterUndo(restored, current);
    const auth = restored.settings.auth;
    assert.equal(auth.googleSubject, googleSubject);
    assert.equal(auth.provider, googleSubject ? 'google+local' : 'local');
    for (const field of ['salt', 'hash', 'recoverySalt', 'recoveryHash']) assert.equal(auth[field], current.settings.auth[field]);
    assert.equal(auth.lockPin?.hash, googleSubject === 'owner' ? 'current' : undefined);
  }
});
