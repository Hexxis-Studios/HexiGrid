import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
const traceStart = source.indexOf('function safeTraceId(');
const receiptStart = source.indexOf('function addReceipt(');
const receiptEnd = source.indexOf('\nfunction safeProviderRecord(', receiptStart);
const usageStart = source.indexOf('function recordUsage(');
const usageEnd = source.indexOf('\nfunction assertUsageBudgetRouteSupported(', usageStart);
assert.ok(traceStart >= 0 && receiptStart > traceStart && receiptEnd > receiptStart);
assert.ok(usageStart >= 0 && usageEnd > usageStart);

function fixture() {
  const state = { settings: { model: 'synthetic-model' }, receipts: [], usage: [] };
  let nextId = 0;
  const context = vm.createContext({
    state,
    id: prefix => `${prefix}-${++nextId}`,
    now: () => '2026-11-18T00:00:00.000Z',
    cleanString: value => String(value ?? '').trim()
  });
  vm.runInContext(`${source.slice(traceStart, receiptEnd)}\n${source.slice(usageStart, usageEnd)}`, context);
  return { state, addReceipt: context.addReceipt, recordUsage: context.recordUsage };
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
