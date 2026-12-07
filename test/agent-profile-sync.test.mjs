import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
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

test('managed workspace sync preserves new agents’ exact memory identities through a legacy revision', async () => {
  await import('../public/browser-crypto.js');
  const at = '2026-12-03T12:00:00.000Z';
  const lineageId = 'lineage-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const createMemoryLineage = (agentId, id) => normalizeContinuityLineage({ id }, { agentId, now: at });
  const native = { ...scout, continuityLineage: createMemoryLineage(scout.id, lineageId), model: 'other-device-model',
    grantedCapabilities: ['desktop-control'], projectReadFolder: 'other-device-folder' };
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
  assert.equal(workspace.agents[0].model, '');
  assert.deepEqual(workspace.agents[0].grantedCapabilities, []);
  const opened = await decryptAgentProfileSnapshot({ subject, revision: repaired, envelope: files.get(repaired), passphrase, managed: true });
  assert.equal(opened.profiles[0].memoryLineageId, lineageId);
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
