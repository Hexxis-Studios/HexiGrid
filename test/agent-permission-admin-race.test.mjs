import test from 'node:test';
import assert from 'node:assert/strict';
import { saveProfilePermissions } from '../lib/agent-permissions.mjs';
import { WINDOWS_ADMIN_CAPABILITY } from '../lib/windows-admin.mjs';

function run(context) {
  return saveProfilePermissions({ ...context, getState: () => context.state }, {}, {}, 'agent');
}

test('profile permission changes recheck the exact owner session after body read and Admin discovery', async () => {
  let owner = { sessionId: 'original-session' };
  const agent = { id: 'agent', grantedCapabilities: [] };
  const state = { agentLinks: [], rooms: [] };
  const ctx = {
    state, findAgent: () => agent, isHostRequest: () => true,
    now: () => new Date().toISOString(), addReceipt() {}, addActivity() {}, saveState: async () => {}, roomEvents: { publish() {} },
    publicAgent: item => item, publicAgentLink: item => item,
    authenticatedMemoryOwner: () => owner, readBody: async () => ({ capabilities: [WINDOWS_ADMIN_CAPABILITY], selfManagementEnabled: false, approved: true, adminWarningAccepted: true }),
    windowsAdmin: { status: async () => { owner = null; return { tasks: [{}] }; } },
    json: (_res, status, body) => ({ status, body }) };
  assert.equal((await run(ctx)).status, 403);
  const originalReadBody = ctx.readBody;
  owner = { sessionId: 'original-session' };
  ctx.readBody = async () => {
    owner = { sessionId: 'changed-session' };
    return { ...await originalReadBody(), capabilities: [] };
  };
  assert.equal((await run(ctx)).status, 403);
  ctx.readBody = originalReadBody;
  owner = { sessionId: 'original-session' };
  ctx.windowsAdmin.status = async () => { agent.grantedCapabilities = ['changed']; return { tasks: [{}] }; };
  assert.equal((await run(ctx)).status, 409, 'a concurrent permission edit is not overwritten');
  agent.grantedCapabilities = [];
  ctx.windowsAdmin.status = async () => { state.agentLinks.push({ id:'new-link', agentId: 'agent', status: 'connected', capabilities:[], events:[] }); return { tasks: [{}] }; };
  const result = await run(ctx);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.connections[0].capabilities, [WINDOWS_ADMIN_CAPABILITY]);
});

test('profile and existing Links publish the same permissions before asynchronous revocation cleanup', async () => {
  const agent = { id: 'agent', grantedCapabilities: ['messages', 'virtual-computer-manage'],
    activeCapabilities: ['messages', 'virtual-computer-manage'], selfManagementEnabled: false };
  const link = id => ({ id, agentId: agent.id, status: 'connected', capabilities: [...agent.activeCapabilities], events: [] });
  const links = [link('first'), link('second')];
  const state = { agentLinks: links, settings: {}, rooms: [] };
  const held = Promise.withResolvers();
  const cleanupStarted = Promise.withResolvers();
  const context = {
    state, findAgent: () => agent, isHostRequest: () => true, authenticatedMemoryOwner: () => ({ sessionId:'owner' }),
    readBody: async () => ({ capabilities: ['messages'], selfManagementEnabled: false, approved: true }),
    now: () => '2026-12-01T00:00:00Z',
    vmRuntime: { stopManagedByLink: async () => { cleanupStarted.resolve(); await held.promise; } },
    addReceipt() {}, addActivity() {}, saveState: async () => {}, roomEvents: { publish() {} },
    publicAgent: item => item, publicAgentLink: item => item,
    json: (_res, status, body) => ({ status, body }) };
  const updating = run(context);
  await Promise.race([cleanupStarted.promise, updating]);
  try {
    assert.deepEqual([...agent.grantedCapabilities], ['messages']);
    assert.deepEqual([...agent.activeCapabilities], ['messages']);
    for (const current of links) {
      assert.deepEqual([...current.capabilities], ['messages']);
      assert.match(current.events[0].text, /Active: messages\./);
    }
  } finally { held.resolve(); }
  assert.equal((await updating).status, 200);
});

test('desktop permission saves reject stale grants, recover missing Link grants and preserve pauses', async () => {
  const agent = { id: 'agent', grantedCapabilities: ['messages', 'status', 'own-profile-sync', 'memory-read'],
    activeCapabilities: ['messages', 'status', 'own-profile-sync'], selfManagementEnabled: false };
  const link = { id: 'first', agentId: agent.id, status: 'connected', events: [],
    ownerGrantedCapabilities: ['messages', 'status'], capabilities: ['messages'] };
  const state = { agentLinks: [link], settings: {}, rooms: [] };
  const snapshot = () => ({
    grants: [...agent.grantedCapabilities], selfManagementEnabled: agent.selfManagementEnabled,
    linkGrants: { [link.id]: [...link.ownerGrantedCapabilities] }
  });
  const context = {
    state, findAgent: () => agent, isHostRequest: () => true, authenticatedMemoryOwner: () => ({ sessionId: 'owner' }),
    now: () => '2026-12-01T00:00:00Z',
    addReceipt() {}, addActivity() {}, saveState: async () => {}, roomEvents: { publish() {} },
    publicAgent: item => item, publicAgentLink: item => item,
    json: (_res, status, body) => ({ status, body }) };
  const save = (expectedPermissions, changes = {}) => {
    context.readBody = async () => ({ capabilities: expectedPermissions.grants,
      selfManagementEnabled: expectedPermissions.selfManagementEnabled, approved: true, expectedPermissions, ...changes });
    return run(context);
  };
  const opened = snapshot();
  assert.equal((await save({ ...opened, grants: ['messages'] })).status, 409);
  assert.equal((await save({ ...opened, linkGrants: { first: ['messages'] } })).status, 409);
  assert.equal((await save({ ...opened, linkGrants: {} })).status, 409);
  assert.deepEqual(snapshot(), opened);
  assert.equal(link.events.length, 0);
  assert.equal((await save(opened, { selfManagementEnabled: true })).status, 200);
  assert.equal(link.selfManagementEnabled, true);
  assert.deepEqual(link.ownerGrantedCapabilities, ['messages', 'status']);
  assert.deepEqual(link.capabilities, ['messages']);
  assert.equal((await save(opened)).status, 409);
  assert.equal((await save(snapshot())).status, 200);
  assert.deepEqual([...link.ownerGrantedCapabilities], opened.grants);
  assert.deepEqual([...link.capabilities], ['messages', 'own-profile-sync']);
  assert.deepEqual([...agent.activeCapabilities], ['messages', 'status', 'own-profile-sync']);
  const beforePause = snapshot();
  agent.activeCapabilities = ['messages', 'status'];
  link.capabilities = ['messages'];
  assert.equal((await save(beforePause, { capabilities: [...beforePause.grants, 'memory-write'] })).status, 200);
  assert.deepEqual([...link.capabilities], ['messages', 'memory-write']);
  assert.deepEqual([...agent.activeCapabilities], ['messages', 'status', 'memory-write']);
});
