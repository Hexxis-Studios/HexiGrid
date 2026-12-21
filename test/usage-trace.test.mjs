import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { failedAttemptUsage, validateProvider } from '../lib/providers.mjs';
import { isOnDeviceProvider } from '../lib/on-device.mjs';
import { CHATGPT_PLAN_STYLE } from '../public/chatgpt-plan.mjs';
import { GROK_OAUTH_STYLE } from '../public/grok-oauth.mjs';
import { HF_OAUTH_STYLE } from '../public/huggingface-oauth.mjs';
import { createStateSaveQueue, EncryptedStateStore } from '../lib/local-state.mjs';
import { directModelQuota, dispatchQuota, modelAttemptLimit, withQuotaFallback } from '../lib/model-quota.mjs';
import { recoverInterruptedTasks } from '../lib/task-recovery.mjs';
import { assertUsageBudgetAvailable } from '../lib/budget-feedback.mjs';
import { handleProviderSettingsRequest } from '../lib/provider-settings-routes.mjs';
import { CredentialVault } from '../lib/vault.mjs';
import { createTokenBudgetReservations } from '../lib/task-token-budget.mjs';
import { localUsageReport } from '../lib/usage-report.mjs';

const source = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
const creationRoutes = await readFile(new URL('../public/creation-routes.js', import.meta.url), 'utf8');
const traceStart = source.indexOf('function addActivity(');
const receiptStart = source.indexOf('function addReceipt(');
const receiptEnd = source.indexOf('\nfunction safeMcpRecord(', receiptStart);
const usageStart = source.indexOf('function recordUsage(');
const usageEnd = source.indexOf('\nfunction assertUsageBudgetRouteSupported(', usageStart);
const failureStart = source.indexOf('async function recordProviderFailure(');
const failureEnd = source.indexOf('\nfunction pruneBrowserUsageReservations(', failureStart);
assert.ok(traceStart >= 0 && receiptStart > traceStart && receiptEnd > receiptStart);
assert.ok(usageStart >= 0 && usageEnd > usageStart);
assert.ok(failureStart >= 0 && failureEnd > failureStart);

function fixture(store) {
  const state = { settings: { model: 'synthetic-model' }, receipts: [], usage: [] };
  let nextId = 0;
  const context = vm.createContext({
    state, APP_VERSION:'0.1.8',
    id: prefix => `${prefix}-${++nextId}`,
    now: () => store ? new Date().toISOString() : '2026-11-18T00:00:00.000Z',
    failedAttemptUsage, validateProvider, isOnDeviceProvider, CHATGPT_PLAN_STYLE, GROK_OAUTH_STYLE, HF_OAUTH_STYLE,
    saveState: store && createStateSaveQueue({ getState: () => state, store }),
    cleanString: value => String(value ?? '').trim()
  });
  vm.runInContext(creationRoutes, context);
  vm.runInContext([source.slice(traceStart, receiptEnd), source.slice(usageStart, usageEnd),
    source.slice(failureStart, failureEnd)].join('\n'), context);
  return context;
}

test('room traces link message, model usage, and action receipt without retaining prompt text', () => {
  const f = fixture();
  const usage = f.recordUsage({ agentId: 'agent-a', model: 'provider-a:model-a', source: 'room',
    inputText: 'private prompt must stay out of the usage ledger', outputText: 'private response must stay out too',
    inputTokens: 21, outputTokens: 8, roomId: 'room-a', turnRequestId: 'turn-123', parentMessageId: 'msg-owner', elapsedMs: 742 });
  const receipt = f.addReceipt({ agentId: 'agent-a', action: 'room:reply', capability: 'conversation', risk: 'low', status: 'completed',
    detail: 'Agent completed a room reply.', source: 'room', roomId: 'room-a', turnRequestId: 'turn-123', parentMessageId: 'msg-owner', elapsedMs: 742 });

  assert.equal(usage.roomId, 'room-a');
  assert.equal(usage.turnRequestId, 'turn-123');
  assert.equal(usage.parentMessageId, 'msg-owner');
  assert.equal(usage.elapsedMs, 742);
  assert.equal(receipt.turnRequestId, usage.turnRequestId);
  assert.equal(receipt.parentMessageId, usage.parentMessageId);
  assert.doesNotMatch(JSON.stringify({ usage, receipt }), /private prompt|private response/);
});

test('failed receipts capture only structured recovery and version metadata', () => {
  const f = fixture();
  const record = f.addReceipt({status:'failed', source:'room', action:'room:reply', elapsedMs:460, failureKind:'model limit', recovery:'backup selected'});
  assert.equal(record.appVersion,'0.1.8');
  assert.equal(record.recovery,'backup selected');
  assert.equal(record.failureKind,'model limit');
  assert.equal(f.addReceipt({status:'failed', recovery:'untrusted text'}).recovery,undefined);
  assert.equal(f.addReceipt({status:'completed', recovery:'retry scheduled'}).recovery,undefined);
});

test('rejection, reported usage and an uncertain retry stay on one room turn and one task ceiling', () => {
  const { state, recordUsage } = fixture();
  const trace = { roomId: 'room-a', parentMessageId: 'msg-a', turnRequestId: 'turn-a',
    taskRunId: 'run-a', taskBudgetGroupId: 'run-group', agentId: 'agent-a', source: 'task' };
  const book = createTokenBudgetReservations();
  const run = { id: trace.taskRunId, tokenBudgetGroupId: trace.taskBudgetGroupId };
  const reserve = () => book.reserve({ limit: 20, groupId: trace.taskBudgetGroupId, inputText: '1234',
    maxOutputTokens: 20, runs: [run], usage: state.usage.filter(item => !item.unconfirmed) });
  const first = reserve();
  const rejected = recordUsage({ ...trace, model: 'primary', ...failedAttemptUsage({
    rejectedBeforeGeneration: true, elapsedMs: 15, message: 'private error' }, first) });
  first.release();
  assert.equal(rejected.attemptStatus, 'rejected');
  assert.equal(rejected.inputTokens, null);
  assert.equal(rejected.outputTokens, null);
  assert.equal(rejected.estimated, null);
  const second = reserve();
  assert.equal(second.outputTokenLimit, 19, 'pre-generation refusal releases the entire ceiling');
  const metered = recordUsage({ ...trace, model: 'eligible', ...failedAttemptUsage({
    inputTokens: 2, outputTokens: 5, elapsedMs: 17, tool: 'private tool' }, second) });
  second.release();
  assert.equal(metered.estimated, false);
  const third = reserve();
  assert.equal(third.outputTokenLimit, 12);
  const uncertain = recordUsage({ ...trace, model: 'eligible', ...failedAttemptUsage({ inputTokens: 1 }, third) });
  third.holdOnUncertainFailure(run, uncertain.inputTokens + uncertain.outputTokens);
  assert.equal(run.unconfirmedTokenReservation, 13);
  assert.throws(reserve, { code: 'TASK_TOKEN_BUDGET_EXHAUSTED' });
  state.settings.tokenBudget7d = 20;
  const { report, budget } = localUsageReport(state, { endAt: Date.parse(uncertain.createdAt) });
  assert.equal(budget.remaining, 0);
  assert.equal(report.requests, 3);
  assert.equal(report.estimatedRequests, 1);
  assert.equal(report.unknownMeteringRequests, 1);
  assert.equal(report.unconfirmedRequests, 1);
  assert.equal(report.inputTokens + report.outputTokens, 20);
  for (const row of state.usage) for (const [key, value] of Object.entries(trace)) assert.equal(row[key], value);
  assert.doesNotMatch(JSON.stringify(state.usage), /private error|private tool/);
});

test('trace records reject malformed identifiers and elapsed values', () => {
  const f = fixture();
  const usage = f.recordUsage({ inputText: 'x', outputText: 'y', roomId: 'room:owner-secret', turnRequestId: ' spaces ', parentMessageId: '<bad>', elapsedMs: -1 });
  const receipt = f.addReceipt({ action: 'room:reply', capability: 'conversation', risk: 'low', status: 'completed',
    roomId: 'room:owner-secret', turnRequestId: ' spaces ', parentMessageId: '<bad>', elapsedMs: Number.MAX_SAFE_INTEGER });
  for (const record of [usage, receipt]) {
    assert.equal(Object.hasOwn(record, 'roomId'), false);
    assert.equal(Object.hasOwn(record, 'turnRequestId'), false);
    assert.equal(Object.hasOwn(record, 'parentMessageId'), false);
    assert.equal(Object.hasOwn(record, 'elapsedMs'), false);
  }
});

test('repeated refusals do not evict spend from a full usage ledger', () => {
  const { state, recordUsage } = fixture();
  const charged = recordUsage({ inputTokens: 8, outputTokens: 2 });
  const rejection = failedAttemptUsage({ rejectedBeforeGeneration: true });
  for (let n = 0; n < 10002; n++) recordUsage(rejection);
  assert.equal(state.usage.length, 10000);
  assert.equal(state.usage[0], charged);
  state.settings.tokenBudget7d = 10;
  assert.equal(localUsageReport(state, { endAt: Date.parse(charged.createdAt) }).budget.remaining, 0);
});

test('a full ledger evicts an expired refusal before a live cooldown', () => {
  const { state, recordUsage } = fixture();
  const refusal = failedAttemptUsage({ rejectedBeforeGeneration: true });
  const active = recordUsage(refusal);
  active.modelCooldown = { until: Date.now() + 60000 };
  const expired = recordUsage(refusal);
  expired.modelCooldown = { until: Date.now() - 1 };
  while (state.usage.length < 10000) recordUsage({ inputTokens: 1, outputTokens: 2 });
  recordUsage({ inputTokens: 2, outputTokens: 2 });
  assert.equal(state.usage.length, 10000);
  assert.ok(state.usage.includes(active));
  assert.ok(!state.usage.includes(expired));
});

async function encryptedFixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'hexigrid-quota-'));
  assert.equal(path.dirname(directory), tmpdir());
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'state.json');
  const vault = new CredentialVault(directory);
  return { directory, file, vault, store: new EncryptedStateStore(file, vault) };
}

test('a local extraction cooldown blocks concurrent dispatch even when the encrypted write fails',
  { skip: process.platform !== 'win32' }, async t => {
    const { file, store, vault } = await encryptedFixture(t);
    await store.write({ version: 2 });
    // A protected state file cannot also be a directory for a second store.
    const failed = fixture(new EncryptedStateStore(path.join(file, 'unwritable.json'), vault));
    const { state, recordProviderFailure } = failed;
    const provider = { id: 'local', local: true, hasKey: false, baseUrl: 'http://127.0.0.1' };
    const model = 'provider:local:extract';
    state.providers = [provider];
    const { bindCooldown } = directModelQuota(state, model, provider);
    const pending = recordProviderFailure({ modelLimit: modelAttemptLimit({ status: 429 }), rejectedBeforeGeneration: true },
      { workspace: state, agentId: 'agent-a', source: 'memory-learning', model, bindCooldown });
    assert.throws(() => directModelQuota(state, model, provider), { status: 429 });
    await assert.rejects(pending, { code: 'USAGE_SAVE_FAILED', noModelFallback: true });
    const start = source.indexOf('assertUsageBudgetAvailable(state);', source.indexOf('extractLocally: async'));
    const end = source.indexOf('recordUsage({ agentId: agent.id, model: selected.route.id', start);
    assert.ok(start >= 0 && end > start);
    const extract = vm.runInNewContext(`async () => { ${source.slice(start, end)} }`, {
      state, selected: { provider, route: { id: model } }, directModelQuota, assertUsageBudgetAvailable
    });
    await assert.rejects(extract(), { status: 429 });
    await assert.rejects(withQuotaFallback({ workspace: state, primary: model, agent: {},
      scopeFor: () => provider, attempt: () => assert.fail('cooling extraction route was dispatched') }), { status: 429 });
    assert.deepEqual(await store.read(), { version: 2 });
  });

test('a saved partial turn pauses only its own interrupted webhook before automatic replay',
  { skip: process.platform !== 'win32' }, async t => {
    const { directory, file, store } = await encryptedFixture(t);
    const { state, recordProviderFailure } = fixture(store);
    const run = { id: 'run-work', taskId: 'work', agentId: 'agent-a', status: 'running',
      trigger: { kind: 'webhook', eventId: 'started' } };
    state.tasks = [{ id: run.taskId, status: 'running', agentId: run.agentId, maxRetries: 2,
      triggerMode: 'webhook', webhook: { enabled: true, pendingEvents: [{ id: 'started' }, { id: 'next' }] } }];
    state.taskRuns = [run];
    const trace = { workspace: state, taskBudget: { run, groupId: run.id }, agentId: run.agentId,
      taskRunId: run.id, source: 'task', model: 'harness:codex:model:a' };
    await recordProviderFailure({ noModelFallback: true }, { ...trace, agentId: 'agent-b' });
    await recordProviderFailure({ noModelFallback: true }, { ...trace, taskRunId: 'run-other' });
    await recordProviderFailure({ rejectedBeforeGeneration: true }, trace);
    assert.equal(run.partialModelTurn, undefined);
    await recordProviderFailure({ noModelFallback: true }, trace);
    const reloaded = await new EncryptedStateStore(file, new CredentialVault(directory)).read();
    assert.equal(reloaded.taskRuns[0].partialModelTurn, true);
    assert.equal(recoverInterruptedTasks(reloaded, new Date().toISOString()), true);
    const [task] = reloaded.tasks;
    assert.equal(task.status, 'paused');
    assert.equal(task.nextRunAt, null);
    assert.match(task.lastError, /partial work/);
    assert.deepEqual(task.webhook.pendingEvents, [{ id: 'next' }]);
    assert.equal(recoverInterruptedTasks(reloaded, new Date().toISOString()), false);
  });

test('encrypted usage and overflow receipts restore cooldowns until a successful Windows key replacement',
  { skip: process.platform !== 'win32' }, async t => {
    const { directory, file, vault, store } = await encryptedFixture(t);
    const { state, recordProviderFailure, recordUsage, addReceipt, addActivity, safeProviderRecord, saveState } = fixture(store);
    const provider = { id: 'provider-qa', name: 'QA', createdAt: new Date().toISOString(),
      baseUrl: 'https://provider.example/v1', modelIds: ['main', 'other', 'partial', 'third'] };
    state.providers = [provider];
    const primary = 'provider:provider-qa:main', other = 'provider:provider-qa:other';
    const retryAt = new Date(Date.now() + 120000).toISOString();
    const quota = dispatchQuota({ retryAt }, { providerId: provider.id });
    const route = (workspace, model, attempt = id => id) => withQuotaFallback({
      workspace, agent: {}, primary: model, scopeFor: () => workspace.providers[0], attempt
    });
    const refuse = (model, outputTokens = 0) => assert.rejects(route(state, model, async (id, reject, bindCooldown) => {
      const error = Object.assign(new Error('private diagnostic'), { status: 429, retryAt, quota, outputTokens });
      reject(error);
      await recordProviderFailure({ rejectedBeforeGeneration: !outputTokens, modelLimit: modelAttemptLimit(error),
        ...(outputTokens && { inputTokens: 3, outputTokens }) },
        { workspace: state, model: id, agentId: 'agent-a', bindCooldown });
      throw error;
    }), /private diagnostic/);
    await refuse(primary);
    const reloaded = await new EncryptedStateStore(file, new CredentialVault(directory)).read();
    assert.match(reloaded.usage[0].modelCooldown.key, /^[0-9a-f]{64}$/);
    assert.doesNotMatch(JSON.stringify(reloaded), /private diagnostic/);
    assert.doesNotMatch(await readFile(file, 'utf8'), /modelCooldown|provider-qa/);
    await assert.rejects(route(reloaded, primary), { status: 429, quota });
    assert.equal(await route(reloaded, other), other);

    // Spend has priority in a bounded ledger. A dropped refusal uses a receipt.
    const partial = 'provider:provider-qa:partial';
    await refuse(partial, 5);
    while (state.usage.length < 10000) recordUsage({ inputTokens: 1, outputTokens: 2 });
    await refuse(other);
    const full = await store.read();
    assert.equal(full.usage.length, 10000);
    assert.equal(full.usage.filter(item => item.inputTokens === 1).length, 9998);
    assert.equal(full.usage[1].outputTokens, 5);
    assert.equal(full.receipts[0].action, 'model:quota-wait');
    assert.match(full.receipts[0].modelCooldown.key, /^[0-9a-f]{64}$/);
    await assert.rejects(route(full, primary), { status: 429, quota });
    await assert.rejects(route(full, other), { status: 429, quota });

    // Fresh usage first displaces the active refusal, then the oldest charged
    // partial attempt. A subsequent refusal has no free rows left at all.
    recordUsage({ inputTokens: 1, outputTokens: 2 });
    recordUsage({ inputTokens: 1, outputTokens: 2 });
    const third = 'provider:provider-qa:third';
    await refuse(third);
    const metered = await store.read();
    assert.equal(metered.usage.filter(item => item.inputTokens === 1).length, 10000);
    assert.equal(metered.receipts.filter(item => item.action === 'model:quota-wait').length, 4);
    for (const model of [primary, other, partial, third]) {
      await assert.rejects(route(metered, model), { status: 429, quota });
    }

    const setKey = apiKey => handleProviderSettingsRequest({ apiKey }, null, {
      method: 'PUT', pathname: '/api/providers/provider-qa/key', readBody: req => req,
      accountSessionsByStyle: new Map(), getState: () => state, credentialVault: vault,
      isHostRequest: () => true, addReceipt, addActivity, saveState, safeProviderRecord, json: (_, status) => status
    });
    await assert.rejects(setKey({}), /Invalid API key/);
    assert.equal(provider.quotaRevision, undefined);
    await assert.rejects(route(state, primary), { status: 429, quota });
    assert.equal(await setKey('public-disposable-key-fixture'), 200);
    const changed = await store.read();
    changed.providers = changed.providers.map(safeProviderRecord);
    assert.equal(changed.providers[0].quotaRevision, 1);
    assert.doesNotMatch(JSON.stringify(changed), /public-disposable-key-fixture/);
    assert.equal(await route(changed, primary), primary);
    assert.equal(await route(state, other), other);
    assert.equal(await setKey(''), 200);
    assert.equal((await store.read()).providers[0].quotaRevision, 2);
    assert.equal(await vault.get(provider.id), '');
  });
