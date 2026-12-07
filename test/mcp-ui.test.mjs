import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

async function loadIntegrationClickHandler(context) {
  const source = await readFile(new URL('../public/integrations.js', import.meta.url), 'utf8');
  const start = source.indexOf("document.addEventListener('click'");
  const end = source.indexOf('window.HexiGridOpenAgentInvitation =', start);
  assert.ok(start >= 0 && end > start, 'integration click handler is present');
  vm.runInContext(source.slice(start, end), context);
}

async function run(values, fail = false, action = null) {
  const calls = [], notifications = [], dialogs = []; let handler, refreshed = 0;
  const context = vm.createContext({
    window: {},
    document: { addEventListener(type, listener) { handler = listener; } },
    state: { data: { mcpServers: [{ id: 'synthetic', name: 'QA', tools: [{ name: 'echo', inputSchema: { properties: { text: { type: 'string' }, payload: { type: 'object' } }, required: ['text'] } }] }] } },
    async modalRequest(options) { dialogs.push(options); return ['echo', 'Update protected MCP credentials'].includes(options.title) ? values : true; },
    async approvedRequest(url, options) { calls.push(JSON.parse(options.body)); if (fail) throw Error('Synthetic MCP failure'); return { result: { text: 'echoed' } }; },
    notify(message, error) { notifications.push({ message, error }); },
    async refresh() { refreshed++; }
  });
  await loadIntegrationClickHandler(context);
  await handler({ target: { closest(selector) { if (action) return selector === '[data-mcp-action]' ? { dataset: { mcpId: 'synthetic', mcpAction: action } } : null; return selector === '[data-mcp-use]' ? { dataset: { mcpUse: 'synthetic', mcpTool: 'echo' } } : null; } } });
  return { calls, notifications, dialogs, refreshed };
}

async function runTaskAction({ action = 'check', snapshot, values = ['QA owner reply by Codex'], cancelReply = false } = {}) {
  const calls = [], approvals = [], notifications = [], dialogs = [];
  let handler, refreshed = 0;
  const context = vm.createContext({
    window: {},
    document: { addEventListener(type, listener) { handler = listener; } },
    state: { data: { mcpServers: [], mcpTasks: [] } },
    async api(url) { calls.push({ type: 'read', url }); return snapshot; },
    async modalRequest(options) {
      dialogs.push(options);
      if (options.title === 'Remote task needs your reply') return cancelReply ? null : values;
      return true;
    },
    async approvedRequest(url, options, confirmation) {
      approvals.push({ url, body: JSON.parse(options.body), confirmation });
      return { ok: true };
    },
    notify(message, error) { notifications.push({ message, error }); },
    async refresh() { refreshed++; }
  });
  await loadIntegrationClickHandler(context);
  await handler({ target: { closest(selector) {
    return selector === '[data-mcp-task-action]' ? { dataset: { mcpId: 'synthetic', mcpTaskId: 'mcp-task-qa', mcpTaskAction: action } } : null;
  } } });
  return { calls, approvals, notifications, dialogs, refreshed };
}

test('malformed MCP JSON reports its field without dispatch or unhandled rejection', async () => {
  const result = await run(['harmless', '{']);
  assert.deepEqual(result.notifications, [{ message: 'payload needs valid JSON.', error: true }]);
  assert.equal(result.calls.length, 0); assert.equal(result.refreshed, 0);
});
test('valid MCP structured input reaches execution and result dialog', async () => {
  const result = await run(['harmless', '{"note":"synthetic"}']);
  assert.deepEqual(result.calls, [{ tool: 'echo', input: { text: 'harmless', payload: { note: 'synthetic' } } }]);
  assert.equal(result.dialogs.at(-1).title, 'echo completed'); assert.equal(result.refreshed, 1);
});
test('MCP execution failure remains actionable without false success', async () => {
  const result = await run(['harmless', ''], true);
  assert.deepEqual(result.notifications, [{ message: 'Synthetic MCP failure', error: true }]);
  assert.equal(result.refreshed, 0); assert.equal(result.dialogs.length, 1);
});


test('MCP removal failure refreshes disabled standing and preserves actionable error', async () => {
  const result = await run([], true, 'remove');
  assert.deepEqual(result.notifications, [{ message: 'Synthetic MCP failure', error: true }]);
  assert.equal(result.refreshed, 1);
  assert.equal(result.dialogs[0].title, 'Remove this MCP server?');
});


test('MCP credential dialog masks the value and sends a complete replacement map', async () => {
  const result = await run(['bearer', 'synthetic-protected-value', false], false, 'credentials');
  assert.equal(result.dialogs[0].fields[1].type, 'password');
  assert.deepEqual(result.calls, [{ secrets: { bearer: 'synthetic-protected-value' } }]);
  assert.equal(result.refreshed, 1);
});
test('MCP credential cancel and empty input do not write; clear is explicit', async () => {
  assert.equal((await run(null, false, 'credentials')).calls.length, 0);
  const empty = await run(['', '', false], false, 'credentials');
  assert.equal(empty.calls.length, 0); assert.match(empty.notifications[0].message, /Enter a protected name/);
  assert.deepEqual((await run(['', '', true], false, 'credentials')).calls, [{ secrets: {} }]);
});

test('MCP input-required UI treats the peer request as untrusted and sends only owner-entered text after confirmation', async () => {
  const result = await runTaskAction({ snapshot: {
    task: { status: 'input_required' },
    remote: { status: 'input_required', inputRequests: [{
      id: 'review_1', method: 'sampling/createMessage',
      messages: [{ role: 'user', text: 'QA peer request by Codex: review this external text.' }]
    }] }
  }, values: ['QA owner-reviewed response by Codex'] });

  assert.equal(result.calls.length, 1);
  assert.equal(result.calls[0].url, '/api/mcp/synthetic/tasks/mcp-task-qa');
  assert.match(result.dialogs[0].message, /untrusted content/i);
  assert.match(result.dialogs[0].message, /will not ask a model to answer automatically/i);
  assert.match(result.dialogs[0].fields[0].description, /QA peer request by Codex/);
  assert.deepEqual(result.approvals, [{
    url: '/api/mcp/synthetic/tasks/mcp-task-qa/respond',
    body: { approved: true, responses: { review_1: 'QA owner-reviewed response by Codex' } },
    confirmation: 'Send your reviewed reply to this MCP task?'
  }]);
  assert.deepEqual(result.notifications, []);
  assert.equal(result.refreshed, 1);
});

test('canceling or receiving an unsupported MCP task input sends no reply', async () => {
  const pending = requestMethod => ({ task: { status: 'input_required' }, remote: { status: 'input_required', inputRequests: [{
    id: 'review_1', method: requestMethod, messages: [{ role: 'user', text: 'QA peer request by Codex.' }]
  }] } });
  const canceled = await runTaskAction({ snapshot: pending('sampling/createMessage'), cancelReply: true });
  assert.equal(canceled.approvals.length, 0);
  assert.equal(canceled.refreshed, 1);

  const unsupported = await runTaskAction({ snapshot: pending('sampling/selectResource') });
  assert.equal(unsupported.approvals.length, 0);
  assert.equal(unsupported.dialogs.length, 0);
  assert.deepEqual(unsupported.notifications, [{ message: 'The task requested an input type HexiGrid does not support. No response was sent.', error: true }]);
});
