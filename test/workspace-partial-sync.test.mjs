import test from 'node:test';
import assert from 'node:assert/strict';
import '../public/browser-crypto.js';
import { createAgentSkill } from '../public/agent-skills.mjs';
import {
  applyGoogleWorkspaceRecordChanges, googleWorkspaceRecordCloud, openGoogleWorkspaceRecords,
  projectGoogleWorkspaceRecords, synchronizeGoogleChatEdits, synchronizeGoogleWorkspaceRecords,
  portableAgentLink, workspaceRecordCheckpoint, mergeGoogleWorkspaceRecords, deviceModelAgentIds,
} from '../public/google-workspace-backup.mjs';

const fileId = 'previous-revision';
const headId = 'current-revision';
const ready = { fileId, documentsReady: true, mediaReady: true };
const workspace = () => ({
  rooms: ['one', 'two'].map(id => ({
    id, name: id, description: '', archived: false, createdAt: '2026-12-06T12:00:00Z',
    messages: [], agentIds: ['retained'],
  })),
  settings: { owner: { displayName: 'Original' } }, memories: [],
});
const base = projectGoogleWorkspaceRecords(workspace());

test('a local model or Link keeps its connection without blocking other records or removing the Drive choice', async () => {
  const state = workspace();
  const agents = state.agents = [
    { id: 'retained', transport: 'local-opencode', model: 'local-only-model' },
    { id: 'linked', transport: 'ilands-link', model: '' },
    { id: 'empty', transport: 'browser', model: '' },
  ];
  const original = structuredClone(agents);
  const model = 'provider:example:cloud';
  const head = { fileId: headId, baseFileId: fileId, records: { ...structuredClone(base),
    'provider-route:retained': { model },
    'codex-route:linked': { model: 'harness:codex:default' },
  }};
  head.records['chat:two'].name = 'Updated on computer';
  const commits = [];
  let published = 0;
  const sync = () => synchronizeGoogleWorkspaceRecords({
    local: { read: () => {
      const records = projectGoogleWorkspaceRecords(state);
      const deviceModelIds = deviceModelAgentIds(state.agents, records);
      assert.deepEqual(deviceModelIds, ['retained', 'linked']);
      return { ...ready, ...state.googleWorkspaceRecords, records, deviceModelIds };
    }, commit: update => {
      commits.push(update);
      applyGoogleWorkspaceRecordChanges(state, update.changes);
      state.googleWorkspaceRecords = workspaceRecordCheckpoint(state, 'owner', update);
    } },
    cloud: { head: () => head, read: () => base, publish: (_, records) => {
      assert.deepEqual(records['provider-route:retained'], { model });
      assert.deepEqual(records['codex-route:linked'], head.records['codex-route:linked']);
      assert.ok(!JSON.stringify(records).includes('local-only-model'));
      head.records = records;
      return head.fileId = 'next-' + ++published;
    } },
  });
  const first = await sync();
  assert.equal(first.status, 'synced');
  assert.deepEqual(first.keptDeviceModels, ['retained', 'linked']);
  assert.equal(state.rooms[1].name, 'Updated on computer');
  state.rooms[0].name = 'Updated on phone';
  await sync();
  assert.equal(head.records['chat:one'].name, 'Updated on phone');
  await sync();
  assert.equal(commits.length, 2);
  assert.equal(published, 1);
  assert.deepEqual(state.agents, original);
  assert.deepEqual(deviceModelAgentIds(agents, head.records), []);
});

test('ordinary workspace sync keeps both independent chat edits in either direction', () => {
  const phone = structuredClone(base), pc = structuredClone(base);
  phone['chat:one'].name = 'Phone title';
  pc['chat:one'].description = 'Computer description';
  for (const [local, remote] of [[pc, phone], [phone, pc]]) {
    const result = mergeGoogleWorkspaceRecords({ base, local, remote });
    assert.deepEqual(result.conflicts, []);
    assert.deepEqual(result.records['chat:one'], { ...phone['chat:one'], description: 'Computer description' });
  }
  for (const change of [{ name: 'Different title' }, { archived: true }, { agentIds: [] }, { id: 'two' }]) {
    const remote = structuredClone(pc);
    Object.assign(remote['chat:one'], change);
    assert.deepEqual(mergeGoogleWorkspaceRecords({ base, local: phone, remote }).conflicts.map(x => x.key), ['chat:one']);
  }
});

test('an unrelated profile with the same ID cannot inherit a historical skill or block the inbox', async () => {
  const agentId = 'later', lineageId = 'lineage-11111111-1111-4111-8111-111111111111';
  const skill = createAgentSkill({ name: 'Verify files', whenToUse: 'At the end of a project',
    procedure: 'Check the document against the project notes.', successCheck: 'The contents match.' },
    { agentId, lineageId, by: 'owner', why: 'Save a reusable procedure', at: '2026-01-01T00:00:00.000Z' });
  const head = { fileId: headId, baseFileId: fileId, records: { ...structuredClone(base), ['agent-skill:' + skill.id]: skill } };
  head.records['chat:two'].name = 'Updated';
  const state = { ...workspace(), agents: [{ id: agentId, continuityLineage: { id: 'lineage-22222222-2222-4222-8222-222222222222' } }] };
  const sync = () => synchronizeGoogleWorkspaceRecords({
    local: {
      read: async () => ({ ...state.googleWorkspaceRecords, records: projectGoogleWorkspaceRecords(state),
        agentLineages: [[agentId, state.agents[0].continuityLineage.id]] }),
      commit: async body => {
        applyGoogleWorkspaceRecordChanges(state, body.changes);
        state.googleWorkspaceRecords = workspaceRecordCheckpoint(state, 'owner', body);
      },
    },
    cloud: { head: async () => head, read: async () => base, publish: () => assert.fail('No cloud change') },
  });
  assert.equal((await sync()).awaitingProfile, 1);
  assert.equal(state.rooms[1].name, 'Updated');
  assert.equal(state.agentSkills, undefined);
  state.agents[0].continuityLineage.id = lineageId;
  assert.deepEqual(await sync(), { status: 'synced' });
  assert.deepEqual(state.agentSkills, [skill]);
});

test('missing profiles defer only their Links, including across a restart and unrelated edits', async () => {
  const state = { ...workspace(), agents: [], agentLinks: [] };
  const link = portableAgentLink({ id: 'historic', agentId: 'later', tokenHash: 'a'.repeat(43),
    status: 'connected', identity: { name: 'Same name', framework: 'external' }, capabilities: ['messages'],
    selfManagementEnabled: false, connectedAt: '2026-12-08T12:00:00.000Z' });
  const key = 'agent-link:historic';
  const head = { fileId: headId, baseFileId: fileId, records: { ...structuredClone(base), [key]: link } };
  head.records['chat:one'].name = 'Desktop';
  const sync = () => synchronizeGoogleWorkspaceRecords({
    local: {
      read: async () => ({ ...state.googleWorkspaceRecords, records: projectGoogleWorkspaceRecords(state),
        agentLineages: state.agents.map(agent => [agent.id, agent.continuityLineage?.id ?? null]) }),
      commit: async body => {
        assert.equal(body.expectedFileId, state.googleWorkspaceRecords?.fileId);
        applyGoogleWorkspaceRecordChanges(state, body.changes);
        state.googleWorkspaceRecords = workspaceRecordCheckpoint(state, 'owner', body);
      },
    },
    cloud: { head: async () => head, read: async () => base,
      publish: async (_, records) => {
        assert.deepEqual(records[key], link);
        head.records = records;
        return head.fileId = 'updated-file-id';
      } },
  });
  assert.equal((await sync()).awaitingProfile, 1);
  assert.equal(state.rooms[0].name, 'Desktop');
  assert.deepEqual(state.googleWorkspaceRecords.deferredLinkIds, ['historic']);
  assert.equal(JSON.stringify(state.googleWorkspaceRecords).includes(link.tokenHash), false);
  state.googleWorkspaceRecords = JSON.parse(JSON.stringify(state.googleWorkspaceRecords));
  state.agents.push({ id: 'unrelated', name: 'Same name' });
  state.rooms[0].name = 'Phone';
  assert.equal((await sync()).awaitingProfile, 1);
  assert.equal(head.records['chat:one'].name, 'Phone');
  assert.deepEqual(state.agentLinks, []);
  state.agents.push({ id: 'later', name: 'Renamed' });
  assert.deepEqual(await sync(), { status: 'synced' });
  assert.equal(state.agentLinks[0].agentId, 'later');
  assert.equal(state.googleWorkspaceRecords.deferredLinkIds, undefined);
  assert.equal((await sync()).status, 'in-sync');
});

test('partial sync exchanges only chat text, preserves encrypted cloud records and leaves the old checkpoint usable', async () => {
  const subject = 'fixture-subject', key = '4'.repeat(64), baseFileId = 'original-backup';
  const device = workspace();
  device.rooms[0].name = 'Phone edit';
  device.settings.owner.displayName = 'Local edit';
  const remote = structuredClone(base);
  remote['chat:one'].description = 'Desktop description';
  remote['chat:two'].name = 'Desktop edit';
  remote['agent-photo:removed'] = { removed: true };
  const cache = new Map([[baseFileId, { records: base }], [fileId, { records: base }], [headId, { records: remote }]]);
  let uploaded, published;
  const cloud = googleWorkspaceRecordCloud({
    subject, record: { key, fileId: baseFileId, recordsFileId: headId }, cache, checkAccount() {},
    keys: { async publishRecords(record, id) { assert.equal(record.recordsFileId, headId); published = id; } },
    drive: { async uploadWorkspaceRecords(envelope) { uploaded = envelope; return 'next-revision'; } },
  });
  const local = {
    read: async () => ({ ...ready, records: projectGoogleWorkspaceRecords(device) }),
    async commit(update) {
      assert.equal(update.expectedFileId, fileId);
      assert.equal(update.fileId, fileId);
      assert.deepEqual(update.changes.map(change => change.key), ['chat:one', 'chat:two']);
      applyGoogleWorkspaceRecordChanges(device, update.changes);
    },
  };
  assert.deepEqual(await synchronizeGoogleChatEdits({ local, cloud }), { status: 'partial', applied: 2, published: true });
  assert.equal(published, 'next-revision');
  assert.equal(device.rooms[0].description, 'Desktop description');
  assert.equal(device.rooms[1].name, 'Desktop edit');
  assert.equal(device.settings.owner.displayName, 'Local edit');
  const { records } = await openGoogleWorkspaceRecords({ subject, envelope: uploaded }, key);
  assert.deepEqual(records, { ...remote, 'chat:one': { ...remote['chat:one'], name: 'Phone edit' } });
  assert.equal(remote['chat:one'].name, 'one');
  const latest = { head: async () => ({ fileId: published, baseFileId, records }),
    read: async id => { assert.equal(id, fileId); return base; } };
  assert.deepEqual(await synchronizeGoogleChatEdits({ local, cloud: latest }), { status: 'deferred' });
  // The ordinary sync must still see outstanding work against the original base.
  let full;
  await synchronizeGoogleWorkspaceRecords({
    local: { ...local, commit: update => { full = update; } },
    cloud: { ...latest, publish: async (_, merged) => {
      assert.equal(merged['preference:display-name'], 'Local edit');
      return 'full-revision';
    } },
  });
  assert.equal(full.expectedFileId, fileId);
  assert.equal(full.fileId, 'full-revision');
  assert.ok(full.changes.some(change => change.key === 'agent-photo:removed'));
});

test('skip additions, removals, conflicts, changed membership and non-text edits while exchanging an unrelated title', async () => {
  for (const edit of [
    chat => ({ ...chat, name: 'Conflicting rename' }),
    chat => ({ ...chat, agentIds: [] }),
    chat => ({ ...chat, archived: true }),
    chat => ({ ...chat, createdAt: '2026-12-07T12:00:00Z' }),
    chat => ({ ...chat, permission: true }),
    () => undefined,
  ]) {
    const here = structuredClone(base);
    here['chat:one'].name = 'Local rename';
    here['chat:new'] = { ...here['chat:two'], id: 'new' };
    const remote = structuredClone(base);
    remote['chat:one'] = edit(remote['chat:one']);
    if (!remote['chat:one']) delete remote['chat:one'];
    remote['chat:two'].name = 'Remote rename';
    const result = await synchronizeGoogleChatEdits({
      local: { read: () => ({ ...ready, records: here }), commit: update => {
        assert.deepEqual(update.changes, [{ key: 'chat:two', before: here['chat:two'], after: remote['chat:two'] }]);
      } },
      cloud: { head: () => ({ fileId: headId, records: remote }), read: () => base },
    });
    assert.deepEqual(result, { status: 'partial', applied: 1, published: false });
  }
});

test('defer missing checkpoints, incomplete migrations and identical copies without a write', async () => {
  for (const options of [{ fileId: null }, { documentsReady: false }, { mediaReady: false }, { mediaReady: undefined },
    { migrateDocuments: true }, { missingBase: true }, { identical: true }]) {
    const here = structuredClone(base);
    if (!options.identical) here['chat:one'].name = 'Local rename';
    const result = await synchronizeGoogleChatEdits({
      local: { read: () => ({ ...ready, ...options, records: here }) },
      cloud: { head: () => ({ fileId: headId, records: base, migrateDocuments: options.migrateDocuments }),
        read: () => options.missingBase ? null : base },
    });
    assert.deepEqual(result, { status: 'deferred' });
  }
});

test('the guarded write rejects a concurrent edit without replacing it', async () => {
  const device = workspace();
  const remote = structuredClone(base);
  remote['chat:one'].name = 'Desktop edit';
  await assert.rejects(synchronizeGoogleChatEdits({
    local: { read: () => ({ ...ready, records: projectGoogleWorkspaceRecords(device) }), commit: update => {
      device.rooms[0].name = 'Newer phone edit';
      applyGoogleWorkspaceRecordChanges(device, update.changes);
    } },
    cloud: { head: () => ({ fileId: headId, records: remote }), read: () => base },
  }), { status: 409 });
  assert.equal(device.rooms[0].name, 'Newer phone edit');
});

test('an outgoing title alone leaves the checkpoint and unrelated agent links untouched on repeated sync', async () => {
  const here = structuredClone(base);
  here['chat:one'].name = 'Phone edit';
  here['chat:two'].agentIds = [];
  here['chat:two'].description = 'Depends on new membership';
  const linked = { ...base, 'agent-link:paired': { id: 'paired', agentId: 'retained' } };
  let published;
  const local = { read: () => ({ ...ready, records: here }) };
  const cloud = {
    head: () => published ? { fileId: headId, records: published } : { fileId, records: linked },
    read: () => linked,
    publish: (_, records) => {
      assert.equal(published, undefined);
      published = records;
      return headId;
    },
  };
  assert.deepEqual(await synchronizeGoogleChatEdits({ local, cloud }), { status: 'partial', applied: 0, published: true });
  assert.deepEqual(published, { ...linked, 'chat:one': here['chat:one'] });
  assert.deepEqual(await synchronizeGoogleChatEdits({ local, cloud }), { status: 'deferred' });
});

test('a rejected publication cannot commit remote chat edits or move the checkpoint', async () => {
  const here = structuredClone(base), remote = structuredClone(base);
  here['chat:one'].name = 'Phone edit';
  remote['chat:two'].name = 'Desktop edit';
  await assert.rejects(synchronizeGoogleChatEdits({
    local: { read: () => ({ ...ready, records: here }), commit: () => assert.fail('Unexpected local write') },
    cloud: { head: () => ({ fileId: headId, records: remote }), read: () => base,
      publish: head => {
        assert.equal(head.fileId, headId);
        throw Object.assign(new Error('Stale head'), { code: 'WORKSPACE_CHANGED' });
      } },
  }), { code: 'WORKSPACE_CHANGED' });
});
