import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { queueAgentLinkEvent, updateAgentLinkCapabilities } from '../lib/agent-link.mjs';

test('profile permission changes recheck the exact owner session after body read and Admin discovery', async () => {
  const source = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
  const start = source.indexOf("  const agentPermissionsMatch = pathname.match(");
  const end = source.indexOf('    const linkChanges = [];', start);
  assert.ok(start >= 0 && end > start);
  const route = source.slice(start, end);
  let owner = { sessionId: 'original-session' };
  const agent = { id: 'agent', grantedCapabilities: [] };
  const state = { agentLinks: [] };
  const ctx = vm.createContext({ pathname: '/api/agents/agent/permissions', method: 'PATCH', req: {}, res: {},
    state, findAgent: () => agent, isHostRequest: () => true,
    authenticatedMemoryOwner: () => owner, readBody: async () => ({ capabilities: ['admin'], selfManagementEnabled: false, approved: true, adminWarningAccepted: true }),
    AGENT_LINK_CAPABILITIES: ['admin'], WINDOWS_ADMIN_CAPABILITY: 'admin',
    windowsAdmin: { status: async () => { owner = null; return { tasks: [{}] }; } },
    json: (_res, status, body) => ({ status, body }) });
  vm.runInContext(`async function run() { ${route} return { status: 200, links: connected.length }; } }`, ctx);
  assert.equal((await ctx.run()).status, 403);
  const originalReadBody = ctx.readBody;
  owner = { sessionId: 'original-session' };
  ctx.readBody = async () => {
    owner = { sessionId: 'changed-session' };
    return { ...await originalReadBody(), capabilities: [] };
  };
  assert.equal((await ctx.run()).status, 403);
  ctx.readBody = originalReadBody;
  owner = { sessionId: 'original-session' };
  ctx.windowsAdmin.status = async () => { agent.grantedCapabilities = ['changed']; return { tasks: [{}] }; };
  assert.equal((await ctx.run()).status, 409, 'a concurrent permission edit is not overwritten');
  agent.grantedCapabilities = [];
  ctx.windowsAdmin.status = async () => { state.agentLinks.push({ agentId: 'agent', status: 'connected' }); return { tasks: [{}] }; };
  const result = await ctx.run();
  assert.equal(result.status, 200);
  assert.equal(result.links, 1, 'a connection created during discovery receives the update');
});

test('profile and existing Links publish the same permissions before asynchronous revocation cleanup', async () => {
  const source = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
  const start = source.indexOf('  const agentPermissionsMatch = pathname.match(');
  const end = source.indexOf('  const agentMatch = pathname.match(', start);
  assert.ok(start >= 0 && end > start);
  const agent = { id: 'agent', grantedCapabilities: ['messages', 'virtual-computer-manage'],
    activeCapabilities: ['messages', 'virtual-computer-manage'], selfManagementEnabled: false };
  const link = id => ({ id, agentId: agent.id, status: 'connected', capabilities: [...agent.activeCapabilities], events: [] });
  const links = [link('first'), link('second')];
  const state = { agentLinks: links, settings: {}, rooms: [] };
  const held = Promise.withResolvers();
  const cleanupStarted = Promise.withResolvers();
  const context = vm.createContext({ pathname: '/api/agents/agent/permissions', method: 'PATCH', req: {}, res: {},
    state, findAgent: () => agent, isHostRequest: () => true, authenticatedMemoryOwner: () => ({ sessionId:'owner' }),
    readBody: async () => ({ capabilities: ['messages'], selfManagementEnabled: false, approved: true }),
    AGENT_LINK_CAPABILITIES: ['messages', 'virtual-computer-manage'], WINDOWS_ADMIN_CAPABILITY: 'windows-admin-tasks',
    updateAgentLinkCapabilities, queueAgentLinkEvent, now: () => '2026-12-01T00:00:00Z',
    vmRuntime: { stopManagedByLink: async () => { cleanupStarted.resolve(); await held.promise; } },
    addReceipt() {}, addActivity() {}, saveState: async () => {}, roomEvents: { publish() {} },
    publicAgent: item => item, publicAgentLink: item => item,
    json: (_res, status, body) => ({ status, body }) });
  vm.runInContext(`async function run() { ${source.slice(start, end)} }`, context);
  const updating = context.run();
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
