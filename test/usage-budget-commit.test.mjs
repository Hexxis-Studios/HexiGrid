import test from 'node:test';
import assert from 'node:assert/strict';
import { commitUsageBudget } from '../lib/usage-report.mjs';
import { createStateSaveQueue } from '../lib/local-state.mjs';

function fixture() {
  const state = { settings: {}, receipts: [] };
  let saves = 0;
  const options = { requireExpected: true, authorize() {}, saveState: createStateSaveQueue({ getState: () => state, store: { async write() { saves++; } } }),
    addReceipt(input, target = state) { const receipt = { id: `receipt-${state.receipts.length}`, ...input }; target.receipts.push(receipt); return receipt; } };
  return { state, options, saves: () => saves };
}
test('budget commit sets and reversibly clears only the local budget, retaining receipts', async () => {
  const { state, options, saves } = fixture();
  state.settings.provider = 'unchanged';
  await commitUsageBudget(state, { tokens: 100, expectedTokens: null }, options);
  assert.equal(state.settings.tokenBudget7d, 100);
  await commitUsageBudget(state, { tokens: null, expectedTokens: 100 }, options);
  assert.equal(state.settings.tokenBudget7d, null);
  assert.equal(state.settings.provider, 'unchanged');
  assert.equal(saves(), 2); assert.equal(state.receipts.length, 2);
});
test('stale, invalid, missing expectation and denied budget changes do not mutate or persist', async () => {
  const { state, options, saves } = fixture();
  for (const input of [{ tokens: 0, expectedTokens: null }, { tokens: 10 }, { tokens: 10, expectedTokens: 50 },
    { tokens: 10, expectedTokens: null, providerKey: 'forbidden' }]) await assert.rejects(commitUsageBudget(state, input, options));
  await assert.rejects(commitUsageBudget(state, { tokens: 10, expectedTokens: null }, { ...options,
    authorize() { throw Object.assign(new Error('Plan denies writes'), { status: 403 }); } }));
  assert.deepEqual(state.settings, {}); assert.deepEqual(state.receipts, []); assert.equal(saves(), 0);
});
test('persistence failure restores budget and removes only the failed receipt', async () => {
  const { state, options } = fixture(); state.receipts.push({ id: 'retained' });
  await assert.rejects(commitUsageBudget(state, { tokens: 10, expectedTokens: null }, { ...options,
    async saveState() { state.receipts.push({ id: 'concurrent-unrelated' }); throw new Error('disk unavailable'); } }), /disk unavailable/);
  assert.deepEqual(state.settings, {});
  assert.deepEqual(state.receipts.map(item => item.id), ['retained', 'concurrent-unrelated']);
});
test('shared owner and signed budget writes refuse overlap until persistence completes', async () => {
  const { state, options } = fixture(); let release;
  const first = commitUsageBudget(state, { tokens: 10, expectedTokens: null }, { ...options,
    async saveState(write) { await new Promise(resolve => { release = resolve; }); await options.saveState(write); }
  });
  await assert.rejects(commitUsageBudget(state, { tokens: null, expectedTokens: 10 }, options), error => error.status === 409);
  release(); await first;
  await commitUsageBudget(state, { tokens: null, expectedTokens: 10 }, options);
  assert.equal(state.settings.tokenBudget7d, null);
});

test('a pending budget is private and expires if authority is removed before encrypted publication', async () => {
  const { state, options } = fixture();
  state.settings.tokenBudget7d = 100;
  state.receipts.push({ id: 'retained' });
  let allowed = true, persisted;
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const saveState = createStateSaveQueue({ getState: () => state, store: {
    async write(snapshot, { assertAuthorized }) {
      entered.resolve(snapshot);
      await release.promise;
      assertAuthorized();
      persisted = snapshot;
    }
  } });
  const pending = commitUsageBudget(state, { tokens: null, expectedTokens: 100 }, { ...options, saveState,
    authorize() { if (!allowed) throw Object.assign(new Error('Authority removed'), { status: 403 }); }
  });
  const outcome = pending.then(() => null, error => error);
  const snapshot = await entered.promise;
  const visibleWhilePending = state.settings.tokenBudget7d;
  const receiptsWhilePending = state.receipts.length;
  allowed = false;
  release.resolve();
  assert.equal(snapshot.settings.tokenBudget7d, null);
  assert.equal(visibleWhilePending, 100);
  assert.equal(receiptsWhilePending, 1);
  assert.equal((await outcome)?.status, 403);
  assert.equal(persisted, undefined);
  assert.equal(state.settings.tokenBudget7d, 100);
  assert.deepEqual(state.receipts.map(item => item.id), ['retained']);
});

test('failed commit never displaces existing audit rows', async () => {
  const { state, options } = fixture();
  state.settings.tokenBudget7d = 50;
  state.receipts = [{ id: 'newer' }, { id: 'older' }];
  await assert.rejects(commitUsageBudget(state, { tokens: 100, expectedTokens: 50 }, { ...options,
    addReceipt(input, target) { const receipt = { id: 'failed', ...input }; target.receipts.unshift(receipt); return receipt; },
    async saveState() { throw new Error('disk failure'); }
  }));
  assert.equal(state.settings.tokenBudget7d, 50);
  assert.deepEqual(state.receipts.map(item => item.id), ['newer', 'older']);
});
