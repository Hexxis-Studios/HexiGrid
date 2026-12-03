import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import { ownerAgentAuthorized } from '../lib/owner-agent-access.mjs';

const source = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
const start = source.indexOf('function pinLinkedComputerAccess(');
const end = source.indexOf('\nasync function createMcpRequest(', start);
assert.ok(start >= 0 && end > start);

function fixture(holdStage) {
  const reached = Promise.withResolvers();
  const release = Promise.withResolvers();
  const link = { id: 'link-qa', agentId: 'agent-qa', tokenHash: 'fixture-credential', status: 'connected', capabilities: ['owner-process'] };
  const plugin = { id: 'calculator', name: 'QA calculator', enabled: true, secrets: [], capabilities: [{ id: 'calculate', risk: 'low', label: 'Calculate' }] };
  const state = { agentLinks: [link], plugins: [plugin], settings: { desktopBridge: {
    enabled: true, ownerApproved: true, agentControlActive: true, linkId: link.id, controlLeaseId: 'original-access'
  } } };
  const receipts = [];
  let starts = 0, saves = 0;
  const runPluginRequest = vm.runInNewContext(`${source.slice(start, end)}; runPluginRequest`, {
    state, pluginCredentialEpoch: new WeakMap(), pluginCredentialChanges: new WeakSet(),
    verifyPluginForUse: async () => {
      if (holdStage === 'verification') { reached.resolve(); await release.promise; }
      return { ok: true };
    },
    ownerAgentAuthorized, evaluatePolicy: () => ({ decision: 'allow' }), connectorPolicy: () => null, cleanString: String,
    validateSchemaValue: (_schema, input) => input, AbortController, now: () => 'fixture-time', hexikeysActor: () => ({}),
    async runInstalledPlugin(_plugin, _capability, _input, _signal, _approved, guard) {
      guard(); starts++;
      return { ok: true, result: { answer: 4 }, brokerReceipts: [] };
    },
    addReceipt(data) { const receipt = { ...data, id: `receipt-${receipts.length}` }; receipts.push(receipt); return receipt; },
    addActivity() {},
    async saveState() {
      if (++saves === 1 && holdStage === 'receipt') { reached.resolve(); await release.promise; }
    },
    json(_res, status, body) { return { status, body }; }
  });
  const run = () => runPluginRequest(new EventEmitter(), new EventEmitter(), plugin, { capability: 'calculate', input: { value: 2 } }, link);
  return { run, state, link, receipts, reached: reached.promise, release: release.resolve, starts: () => starts };
}

test('a new computer session cannot revive a signed plugin still verifying its package', async () => {
  const f = fixture('verification');
  const run = f.run();
  await f.reached;
  f.state.settings.desktopBridge.controlLeaseId = 'replacement-access';
  f.release();
  assert.equal((await run).status, 403);
  assert.equal(f.starts(), 0);
  assert.equal((await f.run()).status, 200);
});

test('a revoked signed result is withheld while the receipt is being saved', async () => {
  const f = fixture('receipt');
  const run = f.run();
  await f.reached;
  f.link.capabilities = [];
  f.release();
  const result = await run;
  assert.equal(result.status, 403);
  assert.equal(Object.hasOwn(result.body, 'result'), false);
  assert.equal(f.starts(), 1);
  assert.equal(f.receipts.length, 1);
  assert.equal(f.receipts[0].status, 'failed');
});
