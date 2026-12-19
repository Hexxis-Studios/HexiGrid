import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeMcpTaskHistory, publicMcpTaskRecord, updateMcpTaskHistory } from '../lib/mcp-task-history.mjs';

const digest = 'a'.repeat(64);
const task = (overrides = {}) => ({
  id: 'mcp-task-12345678-abcd', serverId: 'mcp-qa-12345678', serverIdentity: digest,
  toolSetDigest: digest, toolDigest: digest, toolName: 'build_report',
  reference: { endpointId: 'mcp-task-session/fixture', generation: 'v2', originalOperation: 'tools/call', taskId: 'opaque task/42' },
  status: 'working', createdAt: '2026-11-15T12:00:00.000Z', updatedAt: '2026-11-15T12:00:00.000Z', ...overrides
});

test('MCP task history retains opaque references locally and exposes only safe summaries', () => {
  const [saved] = normalizeMcpTaskHistory([task()], { timestamp: Date.parse('2026-11-15T12:01:00.000Z') });
  assert.equal(saved.reference.taskId, 'opaque task/42');
  assert.equal(saved.status, 'working');
  assert.deepEqual(publicMcpTaskRecord(saved), {
    id: saved.id, serverId: saved.serverId, toolName: 'build_report', status: 'working',
    createdAt: saved.createdAt, updatedAt: saved.updatedAt
  });
  assert.equal(Object.hasOwn(publicMcpTaskRecord(saved), 'reference'), false);
});

test('MCP task history drops malformed, oversized, and expired references', () => {
  const timestamp = Date.parse('2026-11-15T12:00:00.000Z');
  const expired = task({ updatedAt: '2026-10-01T00:00:00.000Z' });
  const invalidId = task({ id: 'not-local-task-id' });
  const oversized = task({ reference: { ...task().reference, extra: 'x'.repeat(9000) } });
  const injected = task({ reference: { ...task().reference, taskId: 'bad\r\nheader' } });
  assert.deepEqual(normalizeMcpTaskHistory([expired, invalidId, oversized, injected], { timestamp }), []);
});

test('MCP task history is bounded, refreshable, and sanitizes public statuses', () => {
  const records = Array.from({ length: 505 }, (_, index) => task({ id: `mcp-task-${String(index).padStart(8, '0')}` }));
  const normalized = normalizeMcpTaskHistory(records, { timestamp: Date.parse('2026-11-15T12:01:00.000Z') });
  assert.equal(normalized.length, 500);
  const refreshed = updateMcpTaskHistory(normalized, { ...normalized.at(-1), status: 'input_required' }, { timestamp: '2026-11-15T12:02:00.000Z' });
  assert.equal(refreshed.length, 500);
  assert.equal(refreshed.at(-1).status, 'input_required');
  assert.equal(normalizeMcpTaskHistory([{ ...task(), status: 'unknown-from-peer' }], { timestamp: Date.parse('2026-11-15T12:02:00Z') })[0].status, 'working');
});
