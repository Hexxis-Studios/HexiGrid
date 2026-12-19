import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

test('removing a Codex pool account requires owner policy and retains all assigned profiles and room data', async () => {
  const source = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
  const handler = source.slice(source.indexOf('async function modelPoolRequest'), source.indexOf('async function disconnectAgentLink'));
  const pinned = { id: 'aria', name: 'Aria', codexPoolAccountId: 'pool-1', model: 'codex' };
  const shared = { id: 'owen', name: 'Owen', codexPoolAccountId: 'pool-1', model: 'codex' };
  const messages = [{ content: 'Keep this chat.' }];
  const room = { id: 'room-1', agentIds: ['aria', 'owen'], messages };
  const state = { agents: [pinned, shared], rooms: [room], agentLinks: [], settings: {}, receipts: [] };
  const calls = [];
  let denied = false;
  const page = vm.createContext({
    state, removingCodexPoolAccounts: new Set(), codexPoolRemovalEpoch: new Map(),
    modelPool: { async removeAccount(accountId) { calls.push(accountId); return { accountId, historyDeleted: false }; } },
    isHostRequest: () => true,
    authenticatedMemoryOwner: () => true,
    requestConnectorPolicy: (_req, capability, risk, approved) => {
      assert.equal(capability, 'external_write');
      assert.equal(risk, 'high');
      assert.equal(approved, true);
      return denied ? { denied: true, error: 'Owner approval required.' } : null;
    },
    addReceipt(receipt) { state.receipts.unshift(receipt); },
    addActivity() {},
    now: () => '2026-11-30T00:00:00.000Z',
    saveState: async () => {},
    json: (_res, status, body) => ({ status, body }),
  });
  vm.runInContext(handler, page);

  const unconfirmed = await page.modelPoolRequest({}, {}, 'remove-account', { confirmed: false, approved: true }, null, 'pool-1');
  assert.equal(unconfirmed.status, 400);
  assert.deepEqual(calls, []);
  denied = true;
  const policyBlocked = await page.modelPoolRequest({}, {}, 'remove-account', { confirmed: true, approved: true }, null, 'pool-1');
  assert.equal(policyBlocked.status, 403);
  assert.deepEqual(calls, []);

  denied = false;
  const removed = await page.modelPoolRequest({}, {}, 'remove-account', { confirmed: true, approved: true }, null, 'pool-1');
  assert.equal(removed.status, 200);
  assert.equal(removed.body.detachedProfiles, 2);
  assert.equal(removed.body.retainedProfiles, true);
  assert.deepEqual(calls, ['pool-1']);
  assert.equal(state.agents.length, 2);
  assert.ok(state.agents.every(agent => agent.codexPoolAccountId === ''));
  assert.ok(state.agents.every(agent => agent.updatedAt === '2026-11-30T00:00:00.000Z'));
  assert.equal(state.agents[0].model, 'codex');
  assert.strictEqual(state.rooms[0].messages, messages);
  assert.deepEqual(Array.from(state.rooms[0].agentIds), ['aria', 'owen']);
  assert.match(state.receipts[0].detail, /Profiles, rooms, and chats were kept/);
});

test('account removal preserves reassignment made while the pool is processing it', async () => {
  const source = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
  const handler = source.slice(source.indexOf('async function modelPoolRequest'), source.indexOf('async function disconnectAgentLink'));
  const reassigned = { id: 'a', codexPoolAccountId: 'old' };
  const newlyAssigned = { id: 'b', codexPoolAccountId: 'other' };
  const state = { agents: [reassigned, newlyAssigned], settings: {}, receipts: [] };
  const page = vm.createContext({ state, removingCodexPoolAccounts: new Set(), codexPoolRemovalEpoch: new Map(),
    modelPool: { async removeAccount() { reassigned.codexPoolAccountId = 'new'; newlyAssigned.codexPoolAccountId = 'old'; return {}; } },
    isHostRequest: () => true, authenticatedMemoryOwner: () => true, requestConnectorPolicy: () => null,
    addReceipt(receipt) { state.receipts.unshift(receipt); }, addActivity() {}, now: () => '2026-11-30T00:00:00.000Z', saveState: async () => {},
    json: (_res, status, body) => ({ status, body }) });
  vm.runInContext(handler, page);
  const result = await page.modelPoolRequest({}, {}, 'remove-account', { confirmed: true, approved: true }, null, 'old');
  assert.equal(result.status, 200);
  assert.equal(result.body.detachedProfiles, 1);
  assert.equal(reassigned.codexPoolAccountId, 'new');
  assert.equal(newlyAssigned.codexPoolAccountId, '');
});

test('an assignment being verified cannot pin an account removed during verification', async () => {
  const source = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
  const code = source.slice(source.indexOf('async function validateCodexPoolAgentSelection'), source.indexOf('async function disconnectAgentLink'));
  let finishVerification;
  const verification = new Promise(resolve => { finishVerification = resolve; });
  const state = { agents: [], settings: {}, receipts: [] };
  const page = vm.createContext({ state, removingCodexPoolAccounts: new Set(), codexPoolRemovalEpoch: new Map(),
    modelPool: { verifyPinnedTarget: () => verification, async removeAccount() { return {}; } },
    allowedModel: () => ({ id: 'codex', harnessId: 'codex' }),
    isHostRequest: () => true, authenticatedMemoryOwner: () => true, requestConnectorPolicy: () => null,
    addReceipt(receipt) { state.receipts.unshift(receipt); }, addActivity() {}, saveState: async () => {},
    json: (_res, status, body) => ({ status, body }) });
  vm.runInContext(code, page);
  const assignment = page.validateCodexPoolAgentSelection({ accountId: 'old', modelId: 'codex', transport: 'local-opencode', harness: 'codex' });
  const result = await page.modelPoolRequest({}, {}, 'remove-account', { confirmed: true, approved: true }, null, 'old');
  assert.equal(result.status, 200);
  finishVerification();
  await assert.rejects(assignment, /account changed while saving/i);
});

test('workspace details require the local owner and recheck the session after the provider read', async () => {
  const source = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
  const handler = source.slice(source.indexOf('async function modelPoolRequest'), source.indexOf('async function disconnectAgentLink'));
  let owner = true;
  let revokeDuringRead = false;
  let calls = 0;
  const page = vm.createContext({
    state: { settings: {}, agentLinks: [] },
    modelPool: { async workspaces(id) { calls++; assert.equal(id, 'pool-1'); if (revokeDuringRead) owner = false; return { supported: true, status: 'checked', workspaces: [] }; } },
    isHostRequest: () => owner,
    authenticatedMemoryOwner: () => owner,
    requestConnectorPolicy: () => ({ denied: true, error: 'Converse mode disallows agent actions.' }),
    json: (_res, status, body) => ({ status, body }),
  });
  vm.runInContext(handler, page);
  owner = false;
  assert.equal((await page.modelPoolRequest({}, {}, 'workspaces', { refresh: true }, null, 'pool-1')).status, 403);
  assert.equal(calls, 0);
  owner = true;
  assert.equal((await page.modelPoolRequest({}, {}, 'workspaces', { refresh: true }, { id: 'link' }, 'pool-1')).status, 403);
  assert.equal(calls, 0);
  assert.equal((await page.modelPoolRequest({}, {}, 'workspaces', {}, null, 'pool-1')).status, 200, 'owner can check account details in Converse mode');
  revokeDuringRead = true;
  const revoked = await page.modelPoolRequest({}, {}, 'workspaces', { refresh: true }, null, 'pool-1');
  assert.equal(calls, 2);
  assert.equal(revoked.status, 403);
  assert.match(revoked.body.error, /authenticated owner session/);
});
