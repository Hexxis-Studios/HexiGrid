import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { assertUsageBudgetAvailable, usageBudgetFeedback } from '../lib/budget-feedback.mjs';
import { createTokenBudgetReservations, estimateTaskInputTokens } from '../lib/task-token-budget.mjs';

const source = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
const start = source.indexOf('async function askModel(');
const end = source.indexOf('\nfunction bridgeStatus()', start);
assert.ok(start >= 0 && end > start);
const reservationStart = source.indexOf('function reserveProviderTokenBudget(');
const reservationEnd = source.indexOf('\nasync function recordUnconfirmedProviderUsage', reservationStart);
assert.ok(reservationStart >= 0 && reservationEnd > reservationStart);
const routeGuardStart = source.indexOf('function assertUsageBudgetRouteSupported(');
const routeGuardEnd = source.indexOf('\nfunction reserveProviderTokenBudget(', routeGuardStart);
assert.ok(routeGuardStart >= 0 && routeGuardEnd > routeGuardStart);
const now = Date.now();
const record = (inputTokens, outputTokens, createdAt = new Date(now).toISOString()) => ({ inputTokens, outputTokens, createdAt });

function fixture(route, { used = 100, limit = 100, fail = false, holdProvider = false, apiStyle = 'openai-chat' } = {}) {
  const state = { settings: { model: 'model', tokenBudget7d: limit }, providers: [{ id: 'p', hasKey: false, apiStyle }], usage: [record(used, 0)], taskRuns: [] };
  let dispatches = 0;
  const outputCaps = [];
  const receipts = [];
  let entered;
  const providerEntered = new Promise(resolve => { entered = resolve; });
  let unblock;
  const providerBlock = new Promise(resolve => { unblock = resolve; });
  const execute = async (...args) => {
    dispatches++;
    outputCaps.push(args[4]?.maxOutputTokens);
    entered();
    if (holdProvider) await providerBlock;
    if (fail) throw Error('synthetic failure');
    return { content: 'answer', inputTokens: 5, outputTokens: 7 };
  };
  const reserve = vm.runInNewContext(`${source.slice(reservationStart, reservationEnd)}; reserveProviderTokenBudget`, {
    state, usageBudgetFeedback, estimateTaskInputTokens, CHATGPT_PLAN_STYLE: 'chatgpt-plan',
    taskTokenReservations: createTokenBudgetReservations(), globalTokenReservations: createTokenBudgetReservations()
  });
  const routeGuard = vm.runInNewContext(`${source.slice(routeGuardStart, routeGuardEnd)}; assertUsageBudgetRouteSupported`, { state });
  const ask = vm.runInNewContext(`${source.slice(start, end)}; askModel`, {
    state, MODEL: 'model', allowedModel: () => route, modelCatalog: [],
    modelProviderSecret: async () => 'unused', assertUsageBudgetAvailable, assertUsageBudgetRouteSupported: routeGuard,
    reserveProviderTokenBudget: reserve,
    recordUnconfirmedProviderUsage: async ({ reservation, model, source }) => {
      if (!reservation) return;
      receipts.push({ model, source, unconfirmed: true });
      state.usage.push({ ...record(reservation.inputTokens, reservation.outputTokenLimit), estimated: true, unconfirmed: true });
      reservation.release();
    },
    completeWithProvider: execute, executeOpenCode: execute, executeTextHarness: execute,
    harnessCommand: () => ({ command: 'synthetic', prefixArgs: [] }), WORKSPACE_DIR: 'synthetic',
    recordUsage(data) { receipts.push(data); state.usage.push(record(data.inputTokens, data.outputTokens)); },
    saveState: async () => {}
  });
  return { state, ask, receipts, dispatches: () => dispatches, outputCaps, providerEntered, unblock: () => unblock() };
}

for (const [name, route] of [
  ['provider', { providerId: 'p', remoteModel: 'synthetic' }],
  ['OpenCode', { harnessId: 'opencode', remoteModel: 'synthetic' }],
  ['text harness', { harnessId: 'codex', remoteModel: 'synthetic' }]
]) test(`exhausted budget blocks actual ${name} askModel dispatch before execution`, async () => {
  const f = fixture(route);
  await assert.rejects(() => f.ask('harmless'), { code: 'LOCAL_TOKEN_BUDGET_EXHAUSTED', status: 429 });
  assert.equal(f.dispatches(), 0);
  assert.equal(f.receipts.length, 0);
});

test('ChatGPT plan respects a configured hard limit before reserving usage or dispatching', async () => {
  const fixtureWithLimit = fixture({ providerId: 'p' }, { used: 0, apiStyle: 'chatgpt-plan' });
  await assert.rejects(fixtureWithLimit.ask('harmless'), { code: 'LOCAL_TOKEN_BUDGET_ROUTE_UNSUPPORTED', status: 422 });
  assert.equal(fixtureWithLimit.dispatches(), 0);
  assert.equal(fixtureWithLimit.receipts.length, 0);
  const unbounded = fixture({ providerId: 'p' }, { limit: null, apiStyle: 'chatgpt-plan' });
  assert.equal(await unbounded.ask('harmless'), 'answer');
  assert.equal(unbounded.dispatches(), 1);
  assert.deepEqual(unbounded.outputCaps, [undefined]);
});

test('crossing response is returned and accounted once; the following preview stops', async () => {
  const f = fixture({ providerId: 'p' }, { used: 95 });
  assert.equal(await f.ask('harmless', 'model', 'communication-preview'), 'answer');
  assert.equal(f.receipts.length, 1);
  assert.equal(f.receipts[0].source, 'communication-preview');
  assert.equal(f.receipts[0].inputTokens, 5);
  assert.equal(f.receipts[0].outputTokens, 7);
  await assert.rejects(() => f.ask('next'), { code: 'LOCAL_TOKEN_BUDGET_EXHAUSTED' });
  assert.equal(f.dispatches(), 1);
});

test('disabled budget preserves local execution; failed dispatch does not invent usage', async () => {
  const f = fixture({ harnessId: 'opencode' }, { limit: null });
  assert.equal(await f.ask('harmless'), 'answer');
  const failed = fixture({ providerId: 'p' }, { used: 0, limit: null, fail: true });
  await assert.rejects(() => failed.ask('harmless'), /synthetic failure/);
  assert.equal(failed.receipts.length, 0);
});

test('a configured global token limit fails closed before an unmetered local model or tool call', async () => {
  const f = fixture({ harnessId: 'opencode', remoteModel: 'synthetic' }, { used: 0, limit: 100 });
  await assert.rejects(() => f.ask('harmless'), { code: 'LOCAL_TOKEN_BUDGET_ROUTE_UNSUPPORTED', status: 422 });
  assert.equal(f.dispatches(), 0);
  assert.equal(f.state.usage.length, 1, 'a rejected call adds no pretend usage');
});

test('unmetered media endpoints use the same global-budget fail-closed guard', () => {
  for (const pathname of ['/api/live/speech', '/api/live/realtime/call', '/api/live/custom-voice', '/api/media/images']) {
    const start = source.indexOf(`if (pathname === '${pathname}'`);
    assert.ok(start >= 0, `missing ${pathname}`);
    const next = source.indexOf('\n  if (pathname ===', start + 1);
    assert.match(source.slice(start, next < 0 ? undefined : next), /assertUsageBudgetRouteSupported\(/, `${pathname} must fail closed when metering is unavailable`);
  }
});

test('concurrent direct provider requests reserve a shared global allowance before dispatch', async () => {
  const f = fixture({ providerId: 'p', remoteModel: 'synthetic' }, { used: 85, limit: 100, holdProvider: true });
  const first = f.ask('12345678');
  await f.providerEntered;
  const second = f.ask('12345678');
  await assert.rejects(second, { code: 'LOCAL_TOKEN_BUDGET_EXHAUSTED', status: 429 });
  assert.equal(f.dispatches(), 1);
  assert.equal(f.outputCaps[0], 13);
  f.unblock();
  assert.equal(await first, 'answer');
});

test('rolling window and malformed counts cannot subtract recorded usage', () => {
  const state = { settings: { tokenBudget7d: 100 }, usage: [
    record(100, 0), record(-10000, -10000), record('100', Infinity),
    record(99999, 99999, new Date(now - 8 * 86400000).toISOString())
  ] };
  assert.equal(usageBudgetFeedback(100, state.usage, now).used, 100);
  assert.throws(() => assertUsageBudgetAvailable(state, now), { code: 'LOCAL_TOKEN_BUDGET_EXHAUSTED' });
  assert.doesNotThrow(() => assertUsageBudgetAvailable(state, now + 8 * 86400000));
});
