import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { createTokenBudgetReservations, estimateTaskInputTokens } from '../lib/task-token-budget.mjs';
import { usageBudgetFeedback } from '../lib/budget-feedback.mjs';

const source = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
const start = source.indexOf('function pruneBrowserUsageReservations(');
const end = source.indexOf('\nfunction taskTokenBudgetForRun(', start);
assert.ok(start >= 0 && end > start);

function fixture({ limit = 1000, providerKind = 'browser-webllm', saveState = async () => {} } = {}) {
  const state = { settings: { tokenBudget7d: limit }, providers: [{ id: 'device', modelMeta: [{ id: 'small', kind: providerKind }] }],
    agents: [{ id: 'agent-a' }], usage: [] };
  const browserUsageReservations = new Map();
  let usageId = 0;
  function recordUsage(item) {
    const row = { id: `usage-${++usageId}`, createdAt: new Date().toISOString(), ...item };
    state.usage.push(row);
    return row;
  }
  const reserve = vm.runInNewContext(`${source.slice(start, end)}; ({ reserveBrowserUsage, settleBrowserUsage, abandonBrowserUsage })`, {
    state, crypto, browserUsageReservations, BROWSER_USAGE_RESERVATION_TTL_MS: 900_000, MAX_BROWSER_USAGE_RESERVATIONS: 512,
    globalTokenReservations: createTokenBudgetReservations(), usageBudgetFeedback, estimateTaskInputTokens,
    allowedModel: model => model === 'provider:device:small' ? { id: model, providerId: 'device', remoteModel: 'small', browser: true } : null,
    findAgent: id => state.agents.find(agent => agent.id === id), recordUsage, saveState
  });
  return { state, ...reserve };
}

test('browser inference stores a bounded unconfirmed reservation, then settles its existing usage row', async () => {
  const f = fixture();
  const pending = await f.reserveBrowserUsage({ model: 'provider:device:small', agentId: 'agent-a', inputText: '12345678', maxOutputTokens: 512 });
  assert.equal(pending.outputTokenLimit, 512);
  assert.ok(pending.reservationId);
  assert.equal(f.state.usage.length, 1);
  assert.equal(f.state.usage[0].inputTokens, 2);
  assert.equal(f.state.usage[0].outputTokens, 512);
  assert.equal(f.state.usage[0].unconfirmed, true);
  assert.equal(Object.hasOwn(f.state.usage[0], 'inputText'), false);
  f.settleBrowserUsage({ reservationId: pending.reservationId, model: 'provider:device:small', agentId: 'agent-a', inputTokens: 9, outputTokens: 17 });
  assert.equal(f.state.usage.length, 1, 'settlement updates the same usage row instead of adding another');
  assert.equal(f.state.usage[0].inputTokens, 9);
  assert.equal(f.state.usage[0].outputTokens, 17);
  assert.equal(f.state.usage[0].estimated, false);
  assert.equal(f.state.usage[0].unconfirmed, undefined);
  assert.throws(() => f.settleBrowserUsage({ reservationId: pending.reservationId, model: 'provider:device:small', agentId: 'agent-a', inputTokens: 9, outputTokens: 17 }), { code: 'USAGE_RESERVATION_INVALID', status: 409 });
});

test('concurrent browser inferences consume one shared global allowance before they begin', async () => {
  let release;
  const saveGate = new Promise(resolve => { release = resolve; });
  let first = true;
  const f = fixture({ limit: 1500, saveState: async () => { if (first) { first = false; await saveGate; } } });
  const firstReservation = f.reserveBrowserUsage({ model: 'provider:device:small', inputText: 'prompt one', maxOutputTokens: 512 });
  const secondReservation = f.reserveBrowserUsage({ model: 'provider:device:small', inputText: 'prompt two', maxOutputTokens: 512 });
  release();
  const [one, two] = await Promise.all([firstReservation, secondReservation]);
  assert.equal(f.state.usage.length, 2);
  assert.equal(usageBudgetFeedback(1500, f.state.usage).used, 1030);
  assert.equal(one.outputTokenLimit, 512);
  assert.equal(two.outputTokenLimit, 512);
});

test('revoked prepared context does not consume the token budget before inference', async () => {
  const gate = Promise.withResolvers();
  const saving = Promise.withResolvers();
  let revoked = false;
  const saves = [];
  const f = fixture({ saveState: async () => {
    saves.push(f.state.usage.length);
    if (saves.length === 1) {
      saving.resolve();
      await gate.promise;
    }
  } });
  const pending = f.reserveBrowserUsage({ model: 'provider:device:small', inputText: 'prepared prompt' }, async () => {
    if (revoked) throw Object.assign(new Error('The scope changed.'), { code: 'BROWSER_TURN_CHANGED', status: 409 });
  });
  await Promise.race([saving.promise, pending]);
  assert.deepEqual(saves, [1]);
  revoked = true;
  gate.resolve();
  await assert.rejects(pending, { code: 'BROWSER_TURN_CHANGED', status: 409 });
  assert.deepEqual(saves, [1, 0]);
  assert.equal(f.state.usage.length, 0);
});

test('phone-app providers cannot claim a limit they cannot apply', async () => {
  const f = fixture({ providerKind: 'android-app' });
  await assert.rejects(() => f.reserveBrowserUsage({ model: 'provider:device:small', inputText: 'prompt', maxOutputTokens: 512 }), {
    code: 'LOCAL_TOKEN_BUDGET_ROUTE_UNSUPPORTED', status: 422
  });
  assert.equal(f.state.usage.length, 0);
});

test('failed browser inference abandons its one-time token but retains the estimate', async () => {
  const f = fixture();
  const pending = await f.reserveBrowserUsage({ model: 'provider:device:small', inputText: 'prompt', maxOutputTokens: 32 });
  assert.equal(f.abandonBrowserUsage(pending.reservationId), true);
  assert.equal(f.state.usage[0].unconfirmed, true);
  assert.throws(() => f.settleBrowserUsage({ reservationId: pending.reservationId, model: 'provider:device:small', inputTokens: 1, outputTokens: 1 }), { code: 'USAGE_RESERVATION_INVALID' });
});
