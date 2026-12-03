import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { cancelMcpTask, callMcpTool, discoverMcpServer, readMcpTask, updateMcpTask } from '../lib/mcp-client.mjs';

const tool = { name: 'build_report', description: 'Build one report.', inputSchema: {
  type: 'object', properties: { region: { type: 'string', 'x-mcp-header': 'X-Region' } },
  required: ['region'], additionalProperties: false
} };
const serverInfo = { name: 'QA MCP fixture', version: '1' };
const taskId = 'task QA/007';
const completedTask = () => ({ resultType: 'complete', taskId, status: 'completed',
  createdAt: '2026-11-15T12:00:00.000Z', lastUpdatedAt: '2026-11-15T12:00:01.000Z', ttlMs: 60000,
  result: { content: [{ type: 'text', text: 'Report ready.' }], isError: false } });

async function startFixture({ taskSupport = true, onRequest = () => {} } = {}) {
  const tools = [structuredClone(tool)];
  const service = http.createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const message = JSON.parse(body);
    onRequest({ message, headers: request.headers, tools });
    let result;
    if (message.method === 'server/discover') result = {
      supportedVersions: ['2026-07-28'], _meta: { 'io.modelcontextprotocol/serverInfo': serverInfo },
      ...(taskSupport ? { capabilities: { extensions: { 'io.modelcontextprotocol/tasks': {} } } } : {})
    };
    else if (message.method === 'tools/list') result = { tools };
    else if (message.method === 'tools/call') result = taskSupport
      ? { resultType: 'task', taskId, status: 'working', createdAt: '2026-11-15T12:00:00.000Z',
        lastUpdatedAt: '2026-11-15T12:00:00.000Z', ttlMs: 60000, pollIntervalMs: 10 }
      : { content: [{ type: 'text', text: 'Synchronous result.' }] };
    else if (message.method === 'tasks/get') result = completedTask();
    else if (message.method === 'tasks/update') result = { resultType: 'complete', taskId };
    else if (message.method === 'tasks/cancel') result = { resultType: 'complete' };
    else { response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found.' } })); return; }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
  });
  await new Promise((resolve, reject) => { service.once('error', reject); service.listen(0, '127.0.0.1', resolve); });
  const config = { id: 'mcp-task-fixture', transport: 'http', local: true,
    url: `http://127.0.0.1:${service.address().port}/mcp` };
  return { service, config, tools };
}

test('official Tasks adapter accepts, persists, resumes and cancels a remote HTTP tool task', async () => {
  const calls = [];
  const fixture = await startFixture({ onRequest: (item) => calls.push(item) });
  try {
    const discovery = await discoverMcpServer(fixture.config);
    const pinned = { ...fixture.config, serverIdentity: discovery.serverIdentity };
    let saved;
    const accepted = await callMcpTool(pinned, {}, tool.name, { region: 'north' }, {
      expectedToolSetDigest: discovery.toolSetDigest,
      expectedToolDigest: discovery.tools[0].digest,
      onTaskCreated: async (reference) => { saved = reference; }
    });
    assert.equal(accepted.task.taskId, taskId);
    assert.equal(saved.reference.taskId, taskId);
    assert.equal(saved.reference.generation, 'v2');
    const call = calls.find(item => item.message.method === 'tools/call');
    assert.deepEqual(call.message.params._meta['io.modelcontextprotocol/clientCapabilities'].extensions['io.modelcontextprotocol/tasks'], {});
    assert.equal(call.headers['mcp-param-x-region'], 'north');

    const recovered = await readMcpTask(pinned, {}, tool.name, saved.reference, {
      expectedToolSetDigest: discovery.toolSetDigest, expectedToolDigest: discovery.tools[0].digest
    });
    assert.equal(recovered.task.status, 'completed');
    assert.equal(recovered.result.content[0].text, 'Report ready.');
    const poll = calls.find(item => item.message.method === 'tasks/get');
    assert.equal(poll.headers['mcp-method'], 'tasks/get');
    assert.equal(poll.headers['mcp-name'], taskId);

    await updateMcpTask(pinned, {}, tool.name, saved.reference, {
      request_1: { role: 'assistant', model: 'HexiGrid owner', stopReason: 'endTurn', content: [{ type: 'text', text: 'Reviewed reply.' }] }
    }, { expectedToolSetDigest: discovery.toolSetDigest, expectedToolDigest: discovery.tools[0].digest });
    const update = calls.find(item => item.message.method === 'tasks/update');
    assert.equal(update.headers['mcp-name'], taskId);
    assert.equal(update.message.params.inputResponses.request_1.content[0].text, 'Reviewed reply.');

    const cancelled = await cancelMcpTask(pinned, {}, tool.name, saved.reference, {
      expectedToolSetDigest: discovery.toolSetDigest, expectedToolDigest: discovery.tools[0].digest
    });
    assert.deepEqual(cancelled, { taskId, cancellationRequested: true });
  } finally { await new Promise(resolve => fixture.service.close(resolve)); }
});

test('Tasks recovery refuses changed tool manifests before asking the remote server for its task', async () => {
  let changed = false;
  const calls = [];
  const fixture = await startFixture({ onRequest: ({ message, headers, tools }) => {
    calls.push({ message, headers });
    if (changed && message.method === 'tools/list') tools[0].description = 'Changed after review.';
  } });
  try {
    const discovery = await discoverMcpServer(fixture.config);
    const pinned = { ...fixture.config, serverIdentity: discovery.serverIdentity };
    const reference = { endpointId: 'invalid-until-adapter-validated', generation: 'v2', taskId, originalOperation: 'tools/call' };
    changed = true;
    await assert.rejects(readMcpTask(pinned, {}, tool.name, reference, {
      expectedToolSetDigest: discovery.toolSetDigest, expectedToolDigest: discovery.tools[0].digest
    }), error => error.code === 'MCP_TOOL_DRIFT');
    assert.equal(calls.some(item => item.message.method === 'tasks/get'), false);
  } finally { await new Promise(resolve => fixture.service.close(resolve)); }
});

test('MCP Tasks are not advertised to modern servers that do not negotiate the extension', async () => {
  const calls = [];
  const fixture = await startFixture({ taskSupport: false, onRequest: item => calls.push(item) });
  try {
    const discovery = await discoverMcpServer(fixture.config);
    const pinned = { ...fixture.config, serverIdentity: discovery.serverIdentity };
    await callMcpTool(pinned, {}, tool.name, { region: 'west' }, {
      expectedToolSetDigest: discovery.toolSetDigest, expectedToolDigest: discovery.tools[0].digest
    });
    const call = calls.find(item => item.message.method === 'tools/call');
    assert.equal(call.message.params._meta['io.modelcontextprotocol/clientCapabilities']['io.modelcontextprotocol/tasks'], undefined);
    assert.equal(calls.some(item => item.message.method === 'tasks/get'), false);
  } finally { await new Promise(resolve => fixture.service.close(resolve)); }
});
