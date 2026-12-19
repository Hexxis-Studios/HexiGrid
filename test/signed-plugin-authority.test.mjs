import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import { AsyncLocalStorage } from 'node:async_hooks';
import { ownerAgentAuthorized } from '../lib/owner-agent-access.mjs';
import { evaluatePolicy } from '../lib/policy.mjs';
import { agentApprovalPolicy, chatApprovalPolicy } from '../public/chat-work-mode.mjs';

const source = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
const start = source.indexOf('function pinLinkedComputerAccess(');
const end = source.indexOf('\nasync function createMcpRequest(', start);
assert.ok(start >= 0 && end > start);
const policyStart = source.indexOf('function withAgentPolicy(');
const policyEnd = source.indexOf('function ownerReplyMemoryPolicy(', policyStart);
assert.ok(policyStart >= 0 && policyEnd > policyStart);
const policySource = source.slice(policyStart, policyEnd);

function fixture(holdStage) {
  const reached = Promise.withResolvers();
  const release = Promise.withResolvers();
  const link = { id: 'link-qa', agentId: 'agent-qa', tokenHash: 'fixture-credential', status: 'connected', capabilities: ['owner-process'] };
  const plugin = { id: 'calculator', name: 'QA calculator', enabled: true, secrets: [], capabilities: [{ id: 'calculate', risk: 'low', label: 'Calculate' }] };
  const state = { agents: [{ id: link.agentId }], agentLinks: [link], plugins: [plugin], settings: { approvalPolicy: 'review', desktopBridge: {
    enabled: true, ownerApproved: true, agentControlActive: true, linkId: link.id, controlLeaseId: 'original-access'
  } } };
  const receipts = [];
  let starts = 0, saves = 0;
  const { runPluginRequest, withAgentPolicy } = vm.runInNewContext(`${policySource} ${source.slice(start, end)}; ({ runPluginRequest, withAgentPolicy })`, {
    state, pluginCredentialEpoch: new WeakMap(), pluginCredentialChanges: new WeakSet(),
    verifyPluginForUse: async () => {
      if (holdStage === 'verification') { reached.resolve(); await release.promise; }
      return { ok: true };
    },
    ownerAgentAuthorized, activeChatPolicy: new AsyncLocalStorage(), agentApprovalPolicy, chatApprovalPolicy, evaluatePolicy,
    findAgent: id => state.agents.find(agent => agent.id === id), cleanString: String,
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
  const run = () => withAgentPolicy(link.agentId, () =>
    runPluginRequest(new EventEmitter(), new EventEmitter(), plugin, { capability: 'calculate', input: { value: 2 } }, link));
  return { run, state, link, receipts, reached: reached.promise, release: release.resolve, starts: () => starts };
}

test('a signed plugin checks the agent’s approval override before it starts', async () => {
  const f = fixture();
  f.state.agents[0].approvalPolicy = 'ask';
  const blocked = await f.run();
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.approvalRequired, true);
  assert.equal(f.starts(), 0);
  delete f.state.agents[0].approvalPolicy;
  assert.equal((await f.run()).status, 200);
  assert.equal(f.starts(), 1);
});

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
