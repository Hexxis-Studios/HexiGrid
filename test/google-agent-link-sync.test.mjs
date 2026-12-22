import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAgentLinks, publicAgentLink, revokeAgentLink, toggleOwnerAgentLinkCapabilities, updateAgentLinkCapabilities } from '../lib/agent-link.mjs';
import {
  applyGoogleWorkspaceRecordChanges, mergeGoogleWorkspaceRecords, portableAgentLink, portableBackupLink, localizeWorkspaceLink,
  backupAgentLinks, restoreBackupAgentLinks, undoBackupAgentLinks,
  googleWorkspaceRecordChanges, openGoogleWorkspaceRecords, projectGoogleWorkspaceRecords, sealGoogleWorkspaceRecords,
} from '../public/google-workspace-backup.mjs';

const agent = { id: 'agent-fixture', grantedCapabilities: ['messages', 'memory-read'], selfManagementEnabled: true };
const link = (change = {}) => ({
  id: 'link-fixture', agentId: agent.id, tokenHash: 'A'.repeat(43), status: 'connected',
  identity: { name: 'QA paired agent', framework: 'fixture', externalId: 'qa-agent', avatarUrl: 'https://example.test/avatar.png' },
  capabilities: ['messages', 'memory-read'], ownerGrantedCapabilities: ['messages', 'memory-read'],
  selfManagementEnabled: true, trustLevel: 'scoped', clientDeviceId: 'fixture-device',
  connectedAt: '2026-12-08T12:00:00.000Z', revokedAt: null, transport: 'https',
  events: [{ id: 'pending-event', text: 'must not sync' }], nonces: ['one-time-nonce'],
  continuitySnapshot: { private: true }, messages: [{ content: 'local link history' }],
  ...change,
});
const workspace = (agentLinks = []) => ({ agents: [agent], agentLinks, rooms: [], memories: [], providers: [],
  liveTranscripts: [], deletedLiveTranscripts: [], settings: { owner: {}, goalHistory: [] },
  workspaceDocuments: [], media: [], mediaFiles: [] });

test('manual recovery and local Undo keep authorization separate from encrypted account sync', () => {
  const original = link();
  const saved = workspace([original]);
  const manual = backupAgentLinks([original]);
  assert.equal('tokenHash' in manual[0], false);
  assert.equal(manual[0].status, 'revoked');
  const imported = restoreBackupAgentLinks([original], [agent]);
  assert.equal(imported[0].restoreLinkSyncPending, true, 'even an older file containing a verifier stays unpaired');
  assert.notEqual(imported[0].tokenHash, original.tokenHash);
  assert.deepEqual(projectGoogleWorkspaceRecords(workspace(imported)), {});
  assert.deepEqual(undoBackupAgentLinks(saved, workspace(imported)), [original]);
  const synced = restoreBackupAgentLinks(backupAgentLinks([original], true), [agent], true);
  assert.equal(synced[0].tokenHash, original.tokenHash);
  assert.deepEqual(synced[0].nonces, []);
  assert.deepEqual(synced[0].events, []);
  assert.equal(synced[0].continuitySnapshot, null);
  for (const change of [{ status: 'revoked' }, { status: 'stale' }, { tokenHash: 'B'.repeat(43) }]) {
    assert.equal(undoBackupAgentLinks(saved, workspace([link(change)]))[0].status, 'revoked');
  }
  const [retained] = undoBackupAgentLinks(saved, workspace([link({ nonces: ['later'], ownerGrantedCapabilities: [],
    capabilities: [], selfManagementEnabled: false })]));
  assert.deepEqual(retained.ownerGrantedCapabilities, []);
  assert.deepEqual(retained.capabilities, []);
  assert.equal(retained.selfManagementEnabled, false);
  assert.deepEqual(retained.nonces, ['one-time-nonce', 'later']);
});

test('Google workspace projects paired links without dispatch secrets or transient queues', () => {
  const record = projectGoogleWorkspaceRecords(workspace([link()]))['agent-link:link-fixture'];
  assert.equal(record.status, 'connected');
  assert.equal(record.tokenHash, 'A'.repeat(43));
  assert.deepEqual(record.capabilities, ['messages', 'memory-read']);
  assert.equal('events' in record, false);
  assert.equal('nonces' in record, false);
  assert.equal('continuitySnapshot' in record, false);
  assert.equal('messages' in record, false);
  assert.equal('restoreLinkSyncPending' in record, false);
});

test('sanitized legacy Google restore links wait for the real link record instead of syncing a false revocation', () => {
  assert.deepEqual(projectGoogleWorkspaceRecords(workspace([link({ restoreLinkSyncPending: true, status: 'revoked' })])), {});
});

test('paired link records merge additions, preserve revocation, and detect concurrent permission edits', () => {
  const active = portableAgentLink(link());
  const revoked = portableAgentLink(link({ status: 'revoked', revokedAt: '2026-12-08T13:00:00.000Z' }));
  const added = mergeGoogleWorkspaceRecords({ base: {}, local: {}, remote: { 'agent-link:link-fixture': active } });
  assert.deepEqual(added.records['agent-link:link-fixture'], active);
  assert.deepEqual(added.conflicts, []);

  const revocation = mergeGoogleWorkspaceRecords({ base: { 'agent-link:link-fixture': active },
    local: { 'agent-link:link-fixture': revoked }, remote: { 'agent-link:link-fixture': active } });
  assert.equal(revocation.records['agent-link:link-fixture'].status, 'revoked');
  assert.deepEqual(revocation.conflicts, []);

  const reconnected = mergeGoogleWorkspaceRecords({ base: { 'agent-link:link-fixture': revoked },
    local: { 'agent-link:link-fixture': active }, remote: { 'agent-link:link-fixture': revoked } });
  assert.equal(reconnected.records['agent-link:link-fixture'].status, 'connected');
  assert.deepEqual(reconnected.conflicts, []);

  const remoteRevocation = mergeGoogleWorkspaceRecords({ base: { 'agent-link:link-fixture': active },
    local: { 'agent-link:link-fixture': active }, remote: { 'agent-link:link-fixture': revoked } });
  assert.equal(remoteRevocation.records['agent-link:link-fixture'].status, 'revoked');
  assert.deepEqual(remoteRevocation.conflicts, []);

  const local = portableAgentLink(link({ capabilities: ['messages'] }));
  const remote = portableAgentLink(link({ capabilities: ['messages', 'memory-read'], ownerGrantedCapabilities: ['messages', 'memory-read'], selfManagementEnabled: false }));
  const concurrent = mergeGoogleWorkspaceRecords({ base: { 'agent-link:link-fixture': active },
    local: { 'agent-link:link-fixture': local }, remote: { 'agent-link:link-fixture': remote } });
  assert.equal(concurrent.conflicts.some(item => item.key === 'agent-link:link-fixture'), true);
});

test('workspace record application restores active links under the profile permission ceiling and supports purge', () => {
  const target = workspace([link({ status: 'revoked', restoreLinkSyncPending: true, tokenHash: 'B'.repeat(43) })]);
  const incoming = portableAgentLink(link({ capabilities: ['messages', 'memory-read'] }));
  applyGoogleWorkspaceRecordChanges(target, [{ key: 'agent-link:link-fixture', before: null, after: incoming }]);
  assert.equal(target.agentLinks[0].status, 'connected');
  assert.equal(target.agentLinks[0].tokenHash, 'A'.repeat(43));
  assert.deepEqual(target.agentLinks[0].capabilities, ['messages', 'memory-read']);
  assert.equal(target.agentLinks[0].restoreLinkSyncPending, undefined);
  assert.deepEqual(target.agentLinks[0].events, []);
  assert.deepEqual(target.agentLinks[0].nonces, []);

  const before = projectGoogleWorkspaceRecords(target)['agent-link:link-fixture'];
  applyGoogleWorkspaceRecordChanges(target, [{ key: 'agent-link:link-fixture', before, after: null }]);
  assert.deepEqual(target.agentLinks, []);
});

for (const framework of ['Muse', 'iLands']) test(`${framework} Link grants survive a round trip through a more limited device`, () => {
  const key = 'agent-link:link-fixture';
  const grants = ['messages', 'memory-read', 'own-profile-sync', 'browser-control', 'workbench-tasks'];
  const source = normalizeAgentLinks(workspace([link({ identity: { name: 'Same name', framework },
    ownerGrantedCapabilities: grants, capabilities: grants.slice(0, -1) })]));
  const original = portableAgentLink(source.agentLinks[0]);
  const limited = workspace();
  limited.agents = [{ ...agent, activeCapabilities: ['messages'] }];
  const project = target => projectGoogleWorkspaceRecords(target)[key];
  applyGoogleWorkspaceRecordChanges(limited, [{ key, before: null, after: original }]);
  const reopened = normalizeAgentLinks(structuredClone(limited));
  const imported = reopened.agentLinks[0];
  const backup = portableBackupLink(imported);
  assert.equal(backup.workspaceLinkGrants, undefined);
  assert.deepEqual(backup.ownerGrantedCapabilities, grants);
  assert.deepEqual(localizeWorkspaceLink(backup, reopened.agents[0]).capabilities, ['messages']);
  assert.deepEqual(localizeWorkspaceLink(backup, { grantedCapabilities:grants }).capabilities, original.capabilities);
  assert.deepEqual(imported.ownerGrantedCapabilities, agent.grantedCapabilities);
  assert.deepEqual(publicAgentLink(imported).capabilities, ['messages']);
  assert.equal(publicAgentLink(imported).workspaceLinkGrants, undefined);
  const base = { [key]: original };
  const merged = mergeGoogleWorkspaceRecords({ base, local: { [key]: project(reopened) }, remote: base });
  assert.deepEqual(merged.conflicts, []);
  assert.deepEqual(merged.records[key], original);
  assert.equal('workspaceLinkGrants' in merged.records[key], false);
  // A local active-scope edit must not drop other devices' grants.
  toggleOwnerAgentLinkCapabilities(imported, []);
  const paused = project(reopened);
  assert.deepEqual(paused.capabilities, ['memory-read', 'own-profile-sync', 'browser-control']);
  assert.deepEqual(paused.ownerGrantedCapabilities, grants);
  // An explicit owner removal must be exported even if its result already matched the local cap.
  updateAgentLinkCapabilities(imported, agent.grantedCapabilities);
  assert.deepEqual(project(reopened).ownerGrantedCapabilities, agent.grantedCapabilities);
  assert.deepEqual(project(reopened).capabilities, []);
});

// Send an encrypted revision between two isolated device states and reopen
// the receiver. A fresh projection must be stable on the next pass.
async function syncLinkRevision(base, sender, receiver) {
  await import('../public/browser-crypto.js');
  const subject = 'fixture-owner';
  const passcode = 'public-disposable-QA-fixture-only';
  const envelope = await sealGoogleWorkspaceRecords({
    subject, baseFileId: 'fixture-base', records: projectGoogleWorkspaceRecords(sender)
  }, passcode);
  const { records: remote } = await openGoogleWorkspaceRecords({ subject, envelope }, passcode);
  const local = projectGoogleWorkspaceRecords(receiver);
  const merged = mergeGoogleWorkspaceRecords({ base, local, remote });
  assert.deepEqual(merged.conflicts, []);
  assert.deepEqual(merged.records, remote);
  applyGoogleWorkspaceRecordChanges(receiver, googleWorkspaceRecordChanges(local, merged.records));
  normalizeAgentLinks(receiver);
  assert.deepEqual(projectGoogleWorkspaceRecords(receiver), remote);
  return remote;
}

test('encrypted Link sync keeps profile sync active when Messages pauses and scopes the saved reply choice to this pairing', async () => {
  const grants = ['messages', 'own-profile-sync'];
  const owner = normalizeAgentLinks(workspace([link({ ownerGrantedCapabilities: grants, capabilities: grants })]));
  const receiver = workspace();
  for (const state of [owner, receiver]) state.agents = [{ ...agent, grantedCapabilities: grants }];
  let base = await syncLinkRevision({}, owner, receiver);
  receiver.agentLinks[0].resumeProfileModel = true;
  owner.agentLinks[0].capabilities = ['own-profile-sync'];
  base = await syncLinkRevision(base, owner, receiver);
  assert.deepEqual(receiver.agentLinks[0].capabilities, ['own-profile-sync']);
  assert.equal(receiver.agentLinks[0].resumeProfileModel, true);
  owner.agentLinks[0].tokenHash = 'B'.repeat(43);
  await syncLinkRevision(base, owner, receiver);
  assert.ok(!receiver.agentLinks[0].resumeProfileModel);
});

for (const activeElsewhere of [false, true]) test(`Link sync cycles preserve a resume then pause after importing a ${activeElsewhere ? 'running' : 'paused'} grant`, async () => {
  const grants = ['messages', 'own-profile-sync', 'memory-read'];
  const owner = normalizeAgentLinks(workspace([link({ ownerGrantedCapabilities: grants,
    capabilities: activeElsewhere ? grants : grants.slice(0, -1) })]));
  owner.agents = [{ ...agent, grantedCapabilities: grants }];
  const limited = workspace();
  limited.agents = [{ ...agent, activeCapabilities: ['messages'] }];
  let base = await syncLinkRevision({}, owner, limited);
  const imported = limited.agentLinks[0];
  assert.deepEqual(imported.capabilities, ['messages']);
  toggleOwnerAgentLinkCapabilities(imported, agent.grantedCapabilities);
  limited.agents[0].activeCapabilities = [...imported.capabilities];
  base = await syncLinkRevision(base, limited, owner);
  assert.deepEqual(owner.agentLinks[0].capabilities, grants);
  toggleOwnerAgentLinkCapabilities(imported, ['messages']);
  limited.agents[0].activeCapabilities = [...imported.capabilities];
  await syncLinkRevision(base, limited, owner);
  assert.deepEqual(owner.agentLinks[0].capabilities, grants.slice(0, -1));
  assert.deepEqual(owner.agentLinks[0].ownerGrantedCapabilities, grants);
  assert.deepEqual(portableBackupLink(imported).capabilities, grants.slice(0, -1));
});

test('Link sync cycles discard stale projections across owner removal, restore and a competing edit', async () => {
  const grants = [...agent.grantedCapabilities, 'own-profile-sync'];
  const owner = normalizeAgentLinks(workspace([link({ ownerGrantedCapabilities: grants, capabilities: grants })]));
  owner.agents = [{ ...agent, grantedCapabilities: grants }];
  const limited = workspace();
  let base = await syncLinkRevision({}, owner, limited);
  const stale = base;
  updateAgentLinkCapabilities(owner.agentLinks[0], agent.grantedCapabilities);
  base = await syncLinkRevision(base, owner, limited);
  assert.equal(limited.agentLinks[0].workspaceLinkGrants, undefined);
  assert.throws(() => applyGoogleWorkspaceRecordChanges(limited, googleWorkspaceRecordChanges(stale, base)), { status: 409 });
  updateAgentLinkCapabilities(owner.agentLinks[0], grants);
  base = await syncLinkRevision(base, owner, limited);
  assert.deepEqual(limited.agentLinks[0].ownerGrantedCapabilities, agent.grantedCapabilities);
  updateAgentLinkCapabilities(limited.agentLinks[0], ['messages']);
  await syncLinkRevision(base, limited, owner);
  assert.deepEqual(owner.agentLinks[0].ownerGrantedCapabilities, ['messages']);
  assert.deepEqual(owner.agentLinks[0].capabilities, ['messages']);
});

test('Link sync restores a pending credential but rejects replay after an explicit revocation', async () => {
  const grants = [...agent.grantedCapabilities, 'own-profile-sync'];
  const owner = normalizeAgentLinks(workspace([link({ ownerGrantedCapabilities: grants, capabilities: grants })]));
  owner.agents = [{ ...agent, grantedCapabilities: grants }];
  const restored = workspace([link({ restoreLinkSyncPending: true, status: 'revoked', tokenHash: 'B'.repeat(43) })]);
  const active = await syncLinkRevision({}, owner, restored);
  assert.deepEqual(restored.agentLinks[0].capabilities, agent.grantedCapabilities);
  revokeAgentLink(owner.agentLinks[0]);
  const revoked = await syncLinkRevision(active, owner, restored);
  assert.throws(() => applyGoogleWorkspaceRecordChanges(restored, googleWorkspaceRecordChanges(revoked, active)), { status: 409 });
  assert.equal(restored.agentLinks[0].status, 'revoked');
  assert.equal(restored.agentLinks[0].workspaceLinkGrants, undefined);
});

test('Link sync honors a saved resume from before the import ceiling tracked toggles', async () => {
  const grants = ['messages', 'own-profile-sync', 'memory-read'];
  const owner = normalizeAgentLinks(workspace([link({ ownerGrantedCapabilities: grants, capabilities: grants.slice(0, -1) })]));
  owner.agents = [{ ...agent, grantedCapabilities: grants }];
  const limited = workspace();
  limited.agents = [{ ...agent, activeCapabilities: ['messages'] }];
  const base = await syncLinkRevision({}, owner, limited);
  // The previous build saved the new active permissions on both objects
  // while leaving workspaceLinkGrants.localActiveCeiling at ['messages'].
  limited.agentLinks[0].capabilities = [...agent.grantedCapabilities];
  limited.agents[0].activeCapabilities = [...agent.grantedCapabilities];
  const reopened = normalizeAgentLinks(structuredClone(limited));
  await syncLinkRevision(base, reopened, owner);
  assert.deepEqual(owner.agentLinks[0].capabilities, grants);
  assert.deepEqual(portableBackupLink(reopened.agentLinks[0]).capabilities, grants);
});

test('a synced grant removal survives validation and commit without changing the live Link during preflight', () => {
  const key = 'agent-link:link-fixture';
  const grants = ['messages', 'own-profile-sync'];
  const target = workspace([link({ ownerGrantedCapabilities: grants, capabilities: grants })]);
  target.agents = [{ ...agent, grantedCapabilities: grants }];
  const before = projectGoogleWorkspaceRecords(target)[key];
  const after = { ...before, ownerGrantedCapabilities: ['messages'], capabilities: ['messages'] };
  const edits = [{ key, before, after }];
  const preview = applyGoogleWorkspaceRecordChanges({ ...target }, edits);
  assert.deepEqual(projectGoogleWorkspaceRecords(preview)[key], after);
  assert.deepEqual(projectGoogleWorkspaceRecords(target)[key], before);
  applyGoogleWorkspaceRecordChanges(target, edits);
  assert.deepEqual(projectGoogleWorkspaceRecords(target)[key], after);
  assert.deepEqual(target.agentLinks[0].nonces, ['one-time-nonce']);
  const revoked = { ...after, status: 'revoked', revokedAt: '2026-12-15T00:00:00.000Z' };
  applyGoogleWorkspaceRecordChanges(target, [{ key, before: after, after: revoked }]);
  assert.deepEqual(projectGoogleWorkspaceRecords(target)[key], revoked);
});

test('agent-link workspace revisions use the current encrypted record format', async () => {
  const crypto = {
    ITERATIONS: 250_000,
    async encryptWithPassphrase(value, _key, purpose) {
      return { format: 'hexigrid-browser-vault', purpose, iterations: this.ITERATIONS, ciphertext: JSON.stringify(value) };
    },
  };
  const active = portableAgentLink(link());
  const sealed = await sealGoogleWorkspaceRecords({ subject: 'fixture-owner', baseFileId: 'fixture-base',
    records: { 'agent-link:link-fixture': active } }, 'fixture-key', crypto);
  assert.equal(sealed.purpose, 'google-workspace-records-v23');
});
