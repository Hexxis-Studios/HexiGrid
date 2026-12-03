import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import { decryptBackup } from '../lib/backup.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let port, dataDir, child, fixture, ownerCookie = '';
const officialPeerUrl = String(process.env.HEXIGRID_MCP_TASKS_TEST_URL || '').trim();
const tool = { name: 'reviewed_async_tool', description: 'Asynchronous QA action.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } };
const remoteTaskId = 'remote task/qa-1';
let replied = false;

async function request(url, method = 'GET', body, headers = {}) {
  const response = await fetch(`http://127.0.0.1:${port}${url}`, {
    method, headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(ownerCookie ? { cookie: ownerCookie } : {}), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}

async function bindMcpFixture() {
  for (const candidate of [3000, 3001, 8000, 8080, 8787]) {
    const service = http.createServer(async (req, res) => {
      let raw = ''; for await (const chunk of req) raw += chunk;
      const message = JSON.parse(raw); let result;
      if (message.method === 'server/discover') result = {
        supportedVersions: ['2026-07-28'], _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'HexiGrid QA Tasks', version: '1' } },
        capabilities: { extensions: { 'io.modelcontextprotocol/tasks': {} } }
      };
      else if (message.method === 'tools/list') result = { tools: [tool] };
      else if (message.method === 'tools/call') result = { resultType: 'task', taskId: remoteTaskId, status: 'working', createdAt: '2026-11-15T12:00:00.000Z', lastUpdatedAt: '2026-11-15T12:00:00.000Z', ttlMs: 60000, pollIntervalMs: 100 };
      else if (message.method === 'tasks/get') result = replied
        ? { resultType: 'complete', taskId: remoteTaskId, status: 'completed', createdAt: '2026-11-15T12:00:00.000Z', lastUpdatedAt: '2026-11-15T12:01:00.000Z', ttlMs: 60000, result: { content: [{ type: 'text', text: 'Owner-reviewed task complete.' }], isError: false } }
        : { resultType: 'complete', taskId: remoteTaskId, status: 'input_required', createdAt: '2026-11-15T12:00:00.000Z', lastUpdatedAt: '2026-11-15T12:00:30.000Z', ttlMs: 60000, inputRequests: { review_1: { method: 'sampling/createMessage', params: { messages: [{ role: 'user', content: { type: 'text', text: 'Review this external request.' } }], maxTokens: 128 } } } };
      else if (message.method === 'tasks/update') { replied = true; result = { resultType: 'complete', taskId: remoteTaskId }; }
      else { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found.' } })); return; }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
    });
    try { await new Promise((resolve, reject) => { service.once('error', reject); service.listen(candidate, '127.0.0.1', resolve); }); fixture = service; return candidate; }
    catch (error) { if (error.code !== 'EADDRINUSE') throw error; }
  }
  throw new Error('No allowed local MCP fixture port is free.');
}

async function startHexiGrid(testContext) {
  child = spawn(process.execPath, ['server.mjs'], { cwd: root, windowsHide: true, env: { ...process.env, HEXIGRID_PORT: String(port), HEXIGRID_DATA_DIR: dataDir, OPENCODE_CLI: 'missing-opencode-for-mcp-task-test' }, stdio: 'ignore' });
  testContext.diagnostic(`Isolated MCP QA engine PID ${child.pid}, port ${port}, data ${path.basename(dataDir)}`);
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Isolated HexiGrid test server exited (${child.exitCode}).`);
    try { if ((await fetch(`http://127.0.0.1:${port}/api/bootstrap`)).ok) { ready = true; break; } } catch { /* server is starting */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!ready) throw new Error('Isolated HexiGrid test server did not start.');
}

async function stopHexiGrid() {
  if (child && child.exitCode === null) {
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill();
    await exited;
  }
  child = undefined;
}

before(async testContext => {
  replied = false;
  const reservation = http.createServer(); await new Promise((resolve) => reservation.listen(0, '127.0.0.1', resolve));
  port = reservation.address().port; await new Promise((resolve) => reservation.close(resolve));
  dataDir = await mkdtemp(path.join(os.tmpdir(), 'hexigrid-mcp-task-'));
  await startHexiGrid(testContext);
});

after(async () => {
  if (fixture) { fixture.closeAllConnections(); await new Promise((resolve) => fixture.close(resolve)); }
  await stopHexiGrid();
  if (dataDir) await rm(dataDir, { recursive: true, force: true });
});

test('owner MCP API resumes and mediates an HTTP Tasks job without replaying its tool call', async () => {
  const fixturePort = await bindMcpFixture();
  const original = (await request('/api/bootstrap')).body.settings;
  let serverId = '';
  try {
    assert.equal((await request('/api/settings', 'PATCH', { workMode: 'build', approvalPolicy: 'full' })).status, 200);
    const created = await request('/api/mcp', 'POST', { name: 'MCP Tasks QA', transport: 'http', url: `http://127.0.0.1:${fixturePort}/mcp` });
    assert.equal(created.status, 201, JSON.stringify(created.body)); serverId = created.body.server.id;
    const discovered = await request(`/api/mcp/${serverId}/test`, 'POST', { approved: true });
    assert.equal(discovered.status, 200, JSON.stringify(discovered.body));
    const current = discovered.body.server;
    const enabled = await request(`/api/mcp/${serverId}/enable`, 'PATCH', {
      enabled: true, approved: true, expectedToolSetDigest: current.toolSetDigest,
      toolGrants: { [tool.name]: { capability: 'network_read', risk: 'low', approved: true } }
    });
    assert.equal(enabled.status, 200, JSON.stringify(enabled.body));
    const call = await request(`/api/mcp/${serverId}/call`, 'POST', { tool: tool.name, input: {} });
    assert.equal(call.status, 200, JSON.stringify(call.body));
    const recordId = call.body.result.task.recordId;
    assert.match(recordId, /^mcp-task-/);
    assert.equal((await request('/api/bootstrap')).body.mcpTasks[0].status, 'working');

    const pending = await request(`/api/mcp/${serverId}/tasks/${recordId}`);
    assert.equal(pending.status, 200, JSON.stringify(pending.body));
    assert.equal(pending.body.remote.status, 'input_required');
    assert.match(pending.body.remote.inputRequests[0].messages[0].text, /external request/);
    const completed = await request(`/api/mcp/${serverId}/tasks/${recordId}/respond`, 'POST', { approved: true, responses: { review_1: 'I reviewed this text.' } });
    assert.equal(completed.status, 200, JSON.stringify(completed.body));
    assert.equal(completed.body.remote.status, 'completed');
    assert.equal(completed.body.result.content[0].text, 'Owner-reviewed task complete.');

    const exported = await request('/api/backup/export', 'POST', { passphrase: 'fixture-backup-passphrase' });
    assert.equal(exported.status, 200, JSON.stringify(exported.body));
    const payload = decryptBackup(exported.body.envelope, 'fixture-backup-passphrase');
    assert.equal(Object.hasOwn(payload, 'mcpTaskHistory'), false, 'remote task references are excluded from portable backups');
    assert.equal(Object.hasOwn((await request('/api/bootstrap')).body.mcpTasks[0], 'reference'), false);
  } finally {
    if (serverId) await request(`/api/mcp/${serverId}`, 'DELETE', { approved: true }).catch(() => {});
    await request('/api/settings', 'PATCH', { workMode: original.workMode, approvalPolicy: original.approvalPolicy });
  }
});

test('owner MCP API resumes and cancels a task from the official reference peer after app restart', { skip: !officialPeerUrl }, async testContext => {
  const peer = new URL(officialPeerUrl);
  assert.ok(peer.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(peer.hostname), 'The official peer acceptance URL must stay on loopback.');
  const original = (await request('/api/bootstrap')).body.settings;
  let serverId = '';
  try {
    assert.equal((await request('/api/settings', 'PATCH', { workMode: 'build', approvalPolicy: 'full' })).status, 200);
    const created = await request('/api/mcp', 'POST', { name: 'QA MCP reference peer by Codex', transport: 'http', url: peer.href });
    assert.equal(created.status, 201, JSON.stringify(created.body)); serverId = created.body.server.id;
    const discovered = await request(`/api/mcp/${serverId}/test`, 'POST', { approved: true });
    assert.equal(discovered.status, 200, JSON.stringify(discovered.body));
    const current = discovered.body.server;
    const taskTool = current.tools.find(item => item.name === 'simulate-research-query');
    assert.ok(taskTool && /runs as a task/i.test(taskTool.description), 'The peer must publish the official Tasks reference operation.');
    const toolGrants = Object.fromEntries(current.tools.map(item => [item.name, {
      capability: item.name === taskTool.name ? 'network_read' : 'run_tools',
      risk: item.name === taskTool.name ? 'low' : 'high', approved: true
    }]));
    const enabled = await request(`/api/mcp/${serverId}/enable`, 'PATCH', {
      enabled: true, approved: true, expectedToolSetDigest: current.toolSetDigest, toolGrants
    });
    assert.equal(enabled.status, 200, JSON.stringify(enabled.body));

    const topic = 'QA task persistence and resume in HexiGrid';
    const call = await request(`/api/mcp/${serverId}/call`, 'POST', {
      tool: taskTool.name, input: { topic, ambiguous: false }
    });
    assert.equal(call.status, 200, JSON.stringify(call.body));
    const recordId = call.body.result.task.recordId;
    assert.match(recordId, /^mcp-task-/);
    assert.equal((await request('/api/bootstrap')).body.mcpTasks[0].status, 'working');

    await stopHexiGrid();
    await startHexiGrid(testContext);
    const recovered = (await request('/api/bootstrap')).body.mcpTasks.find(item => item.id === recordId);
    assert.equal(recovered?.status, 'working', 'The encrypted local task reference survives restarting HexiGrid.');
    assert.equal(Object.hasOwn(recovered, 'reference'), false, 'The public task summary must not expose the remote reference.');

    let snapshot;
    const deadline = Date.now() + 15000;
    do {
      snapshot = await request(`/api/mcp/${serverId}/tasks/${recordId}`);
      assert.equal(snapshot.status, 200, JSON.stringify(snapshot.body));
      if (snapshot.body.remote.status === 'completed') break;
      assert.equal(snapshot.body.remote.status === 'failed', false, JSON.stringify(snapshot.body));
      await new Promise(resolve => setTimeout(resolve, 250));
    } while (Date.now() < deadline);
    assert.equal(snapshot.body.remote.status, 'completed', 'The reference peer task reaches a terminal completed state after recovery.');
    assert.ok(Array.isArray(snapshot.body.result?.content), 'The completed task result is returned through the existing MCP route.');
    assert.ok(snapshot.body.result.content.some(item => item.type === 'text' && item.text.includes(topic)),
      'The completed result belongs to the original request.');

    const cancelCall = await request(`/api/mcp/${serverId}/call`, 'POST', {
      tool: taskTool.name, input: { topic: 'QA remote task cancellation in HexiGrid', ambiguous: false }
    });
    assert.equal(cancelCall.status, 200, JSON.stringify(cancelCall.body));
    const cancelId = cancelCall.body.result.task.recordId;
    const cancelled = await request(`/api/mcp/${serverId}/tasks/${cancelId}/cancel`, 'POST', { approved: true });
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
    assert.equal(cancelled.body.task.status, 'cancel_requested');
    const cancelDeadline = Date.now() + 5000;
    let confirmed;
    do {
      confirmed = await request(`/api/mcp/${serverId}/tasks/${cancelId}`);
      assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
      if (['cancelled', 'completed', 'failed'].includes(confirmed.body.remote.status)) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    } while (Date.now() < cancelDeadline);
    assert.equal(confirmed.body.remote.status, 'cancelled', 'The peer confirms cancellation of the remote task.');

    assert.equal((await request(`/api/mcp/${serverId}/enable`, 'PATCH', { enabled: false })).status, 200, 'Owner disable revokes the connector grant.');
    const revoked = await request(`/api/mcp/${serverId}/tasks/${cancelId}`);
    assert.equal(revoked.status, 409, 'A revoked peer cannot be polled through the saved task reference.');
  } finally {
    if (serverId) await request(`/api/mcp/${serverId}`, 'DELETE', { approved: true }).catch(() => {});
    await request('/api/settings', 'PATCH', { workMode: original.workMode, approvalPolicy: original.approvalPolicy });
  }
});
