import test from 'node:test';
import assert from 'node:assert/strict';
import { createTaskTokenReservations, createTokenBudgetReservations, estimateTaskInputTokens, normalizeTaskTokenBudget } from '../lib/task-token-budget.mjs';

test('optional task token ceiling accepts only a bounded positive integer', () => {
  assert.equal(normalizeTaskTokenBudget(undefined), null);
  assert.equal(normalizeTaskTokenBudget(null), null);
  assert.equal(normalizeTaskTokenBudget(1), 1);
  assert.equal(normalizeTaskTokenBudget(1_000_000), 1_000_000);
  for (const value of [0, -1, 1.5, NaN, Infinity, 1_000_001, '100']) {
    assert.throws(() => normalizeTaskTokenBudget(value), /integer from 1 to 1000000/);
  }
});

test('synchronous reservations divide a shared task ceiling between concurrent requests', () => {
  const book = createTaskTokenReservations();
  const usage = [], runs = [];
  const first = book.reserve({ limit: 9, groupId: 'run-cycle', inputText: '1234', maxOutputTokens: 6, usage, runs });
  const second = book.reserve({ limit: 9, groupId: 'run-cycle', inputText: '1234', maxOutputTokens: 6, usage, runs });
  assert.equal(first.inputTokens, 1);
  assert.equal(first.outputTokenLimit, 6);
  assert.equal(second.outputTokenLimit, 1);
  assert.throws(() => book.reserve({ limit: 9, groupId: 'run-cycle', inputText: '1234', maxOutputTokens: 1, usage, runs }), {
    code: 'TASK_TOKEN_BUDGET_EXHAUSTED', status: 429
  });
  first.release();
  second.release();
});

test('reported tokens and unconfirmed failed-call reservations reduce future allowance', () => {
  const book = createTaskTokenReservations();
  const runs = [{ tokenBudgetGroupId: 'run-cycle', unconfirmedTokenReservation: 2 }];
  const usage = [{ taskBudgetGroupId: 'run-cycle', inputTokens: 2, outputTokens: 1 }];
  assert.throws(() => book.reserve({ limit: 6, groupId: 'run-cycle', inputText: '1234', maxOutputTokens: 1, usage, runs }), {
    code: 'TASK_TOKEN_BUDGET_EXHAUSTED', status: 429
  });

  const run = { tokenBudgetGroupId: 'run-next' };
  const uncertain = book.reserve({ limit: 5, groupId: 'run-next', inputText: '1234', maxOutputTokens: 3, usage: [], runs: [] });
  uncertain.holdOnUncertainFailure(run);
  assert.equal(run.unconfirmedTokenReservation, 4);
  assert.throws(() => book.reserve({ limit: 5, groupId: 'run-next', inputText: '1234', maxOutputTokens: 1, usage: [], runs: [run] }), {
    code: 'TASK_TOKEN_BUDGET_EXHAUSTED', status: 429
  });
});

test('legacy run usage is included through its run id when a task ceiling is added later', () => {
  const book = createTaskTokenReservations();
  assert.throws(() => book.reserve({ limit: 4, groupId: 'run-legacy', inputText: '1234', maxOutputTokens: 1,
    usage: [{ taskRunId: 'run-legacy', inputTokens: 2, outputTokens: 1 }],
    runs: [{ id: 'run-legacy', taskId: 'task-old' }] }), {
    code: 'TASK_TOKEN_BUDGET_EXHAUSTED', status: 429
  });
});

test('input estimate follows HexiGrid’s UTF-8 byte-based accounting fallback', () => {
  assert.equal(estimateTaskInputTokens('12345678'), 2);
  assert.equal(estimateTaskInputTokens(''), 1);
});

test('shared reservations account for existing rolling usage and reject overlapping global calls', () => {
  const book = createTokenBudgetReservations();
  const first = book.reserve({ limit: 100, groupId: 'global:7d', inputText: '12345678', maxOutputTokens: 4096,
    usedTokens: 85, errorCode: 'LOCAL_TOKEN_BUDGET_EXHAUSTED', errorMessage: 'Global allowance exhausted.' });
  assert.equal(first.inputTokens, 2);
  assert.equal(first.outputTokenLimit, 13);
  assert.throws(() => book.reserve({ limit: 100, groupId: 'global:7d', inputText: '12345678', maxOutputTokens: 4096,
    usedTokens: 85, errorCode: 'LOCAL_TOKEN_BUDGET_EXHAUSTED', errorMessage: 'Global allowance exhausted.' }), {
    code: 'LOCAL_TOKEN_BUDGET_EXHAUSTED', status: 429, message: 'Global allowance exhausted.'
  });
  first.release();
  const afterRelease = book.reserve({ limit: 100, groupId: 'global:7d', inputText: '12345678', maxOutputTokens: 4096,
    usedTokens: 85, errorCode: 'LOCAL_TOKEN_BUDGET_EXHAUSTED' });
  assert.equal(afterRelease.outputTokenLimit, 13);
  afterRelease.release();
});
