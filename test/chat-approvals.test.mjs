import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { on, once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { latestOwnerFolder, roomTurnContext } from '../lib/room-turn-context.mjs';
import { searchAgentLinkWorkspace } from '../lib/agent-link-workspace.mjs';
import { applyAgentChatModeReply, chatWorkMode } from '../public/chat-work-mode.mjs';

test('room context recovers an older owner path and distinguishes expired and declined permissions', () => {
  const folder = 'D:\\Projects\\Snake Breeder';
  const room = { messages: [
    { id: 'path', role: 'user', content: folder },
    { id: 'requirement', role: 'user', content: 'The project folder contains our level prototypes.' },
    ...Array.from({ length: 25 }, () => ({ role: 'agent', content: 'Unrelated earlier reply' })),
    { role: 'system', content: 'Worker requested access.', chatApproval: { status: 'denied', folder: 'picker-only-path' } },
    { role: 'system', content: 'Peer requested access.', chatApproval: { status: 'pending', expiresAt: '2020-01-01T00:00:00Z' } },
    { id: 'question', role: 'user', content: 'Do you have access to the project folder?' }
  ] };
  const context = roomTurnContext(room, { parentId: 'question' });
  assert.ok(context.includes(JSON.stringify(folder)));
  assert.match(context, /declined by the owner/);
  assert.match(context, /Current decision: expired/);
  assert.match(context, /Relevant earlier owner message: The project folder contains our level prototypes/);
  assert.doesNotMatch(context, /picker-only-path/);
  room.messages.push({ role: 'user', content: 'D:\\Projects\\Another Project' });
  assert.equal(latestOwnerFolder(room), '');
});

test('approved Chat work carries the original authority check through a delayed dispatch', async () => {
  const server = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
  const start = server.indexOf('async function finishRoomWorkspaceApproval(');
  const end = server.indexOf('\nconst roomContinuations', start);
  assert.ok(start >= 0 && end > start);
  const originalState = {};
  const agent = { id: 'worker', name: 'QA worker by Codex' };
  const record = { id: 'approval', status: 'allowed-once' };
  const card = { id: record.id, status: record.status };
  const room = { id: 'room', agentIds: [agent.id], messages: [{ chatApproval: card }] };
  const holding = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const runningRoomWorkspace = new Map();
  let scopeChanged = false, effectCount = 0;
  const context = vm.createContext({ AbortController, state: originalState, runningRoomWorkspace, findRoom: () => room,
    applyAgentChatModeReply, chatWorkMode, withChatPolicy: (_room, _agentId, run) => run(),
    roomTurnContext: () => '', id: () => 'qa-response', now: () => 'synthetic', saveState: async () => {},
    roomEvents: { publish() {} }, roomContinuations: { continueAfterApproval: async () => {} },
    respondWithRoomWorkspace: async (_room, _agent, _transcript, options) => {
      holding.resolve();
      await resume.promise;
      options.dispatchGuard('dispatch');
      effectCount++;
      return { ok: true, content: 'Dispatched' };
    },
  });
  vm.runInContext(server.slice(start, end), context);
  const action = context.finishRoomWorkspaceApproval({ room, agent, record, originalState, toolContext: '', options: {}, action: {},
    assertCurrent() { if (scopeChanged) throw new Error('The chat or worker changed. Ask again in chat.'); },
  });
  await Promise.race([holding.promise, action]);
  scopeChanged = true;
  resume.resolve();
  await action;
  assert.equal(effectCount, 0);
  assert.equal(record.status, 'failed');
  assert.equal(card.status, 'failed');
  assert.match(room.messages.at(-1).content, /chat or worker changed/);
  assert.equal(runningRoomWorkspace.size, 0);
});

test('approval cards show the reviewed read range or local edit with its selected scope', async () => {
  const source = await readFile(new URL('../public/chat-ui.js', import.meta.url), 'utf8');
  const start = source.indexOf('const selectedChatApprovalFolders');
  const end = source.indexOf('async function handleChatApproval', start);
  assert.ok(start >= 0 && end > start);
  const context = vm.createContext({ state: { data: { settings: { sync: { workspaceAgentProfilesEnabled: true } } } }, escapeHtml: String });
  vm.runInContext(source.slice(start, end), context);
  const card = { id: 'fixture', kind: 'chat-folder', access: 'read', remote: true, folder: 'C:/project', path: 'main.txt',
    operation: 'read', startLine: 1, endLine: 3, status: 'pending', expiresAt: new Date(Date.now() + 60_000).toISOString() };
  const review = context.renderChatApproval(card);
  assert.match(review, /C:\/project/);
  assert.match(review, /Lines 1–3/);
  assert.match(review, /Approve once/);
  assert.match(review, /Decline/);
  assert.doesNotMatch(review, /Choose folder|Allow in this chat|Revoke access/);
  const queued = context.renderChatApproval({ ...card, decisionRequested: true });
  assert.match(queued, /Decision queued for the host/);
  assert.doesNotMatch(queued, /Approve once/);

  const edit = { ...card, remote: false, access: 'write', operation: 'replace', target: 'C:/old', startLine: undefined };
  vm.runInContext("selectedChatApprovalFolders.set('fixture', 'C:/chosen')", context);
  const awaitingReview = context.renderChatApproval(edit);
  assert.match(awaitingReview, /<strong>C:\/chosen<\/strong>/);
  assert.match(awaitingReview, /Review edit/);
  assert.match(awaitingReview, /read and edit eligible files in this folder/);
  assert.match(awaitingReview, /data-chat-approval-decision="once"[^>]+disabled/);
  vm.runInContext("reviewedChatApprovalDetails.set('fixture', {kind:'replace',oldText:'old',newText:''})", context);
  const reviewedEdit = context.renderChatApproval(edit);
  assert.match(reviewedEdit, /<div>Find<\/div><pre>old<\/pre>/);
  assert.match(reviewedEdit, /Replace with<\/div><pre><em>Empty text<\/em>/);
  assert.doesNotMatch(reviewedEdit, /data-chat-approval-decision="once"[^>]+disabled/);
  assert.doesNotMatch(context.renderChatApproval({ ...edit, status: 'denied' }), /Review edit|Replace with|C:\/chosen/);

  context.remoteEdit = { ...edit, remote: true, reviewId: 'review-fixture', edit: { kind: 'replace', oldText: 'before', newText: 'after' } };
  const awaitingRemoteReview = context.renderChatApproval(context.remoteEdit);
  assert.match(awaitingRemoteReview, /Review edit/);
  assert.match(awaitingRemoteReview, /data-chat-approval-decision="once"[^>]+disabled/);
  assert.doesNotMatch(awaitingRemoteReview, /Replace with|Choose folder|Allow in this chat/);
  vm.runInContext("reviewedChatApprovalDetails.set('fixture', remoteChatEditReview(remoteEdit))", context);
  const reviewedRemoteEdit = context.renderChatApproval(context.remoteEdit);
  assert.match(reviewedRemoteEdit, /Replace with<\/div><pre>after<\/pre>/);
  assert.doesNotMatch(reviewedRemoteEdit, /data-chat-approval-decision="once"[^>]+disabled/);
  assert.match(context.renderChatApproval({ ...context.remoteEdit, path: 'changed.txt' }), /data-chat-approval-decision="once"[^>]+disabled/);
  assert.doesNotMatch(context.renderChatApproval({ ...context.remoteEdit, decisionRequested: true }), /Approve once|Replace with/);
});

test('chat approvals pause only the requesting worker, resume scoped work and can be revoked', async t => {
  const tempRoot = await realpath(os.tmpdir());
  const directory = await mkdtemp(path.join(tempRoot, 'hexigrid-chat-approvals-'));
  const project = path.join(directory, 'project');
  const file = path.join(project, 'notes.txt');
  await mkdir(project);
  await writeFile(file, 'original');
  let child;
  let port;

  let mcpId = '';
  let mcpCalls = 0;
  const recallPrompts = [];
  const resumePrompts = [];
  const rangePrompts = [];
  const projectAccessPrompts = [];
  const staleDraftPrompts = [];
  const excerptDispatches = [];
  let providerRetryHold;
  const projectFacts = ['The telescope uses copper mounting brackets.', 'The telescope uses ceramic mounting brackets.'];
  const tool = { name: 'review_project', description: 'Read one QA project summary.',
    inputSchema: { type: 'object', properties: { project: { type: 'string' } }, required: ['project'], additionalProperties: false } };
  const modelHost = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (!chunks.length) { res.writeHead(404).end(); return; }
    const request = JSON.parse(Buffer.concat(chunks));
    if (req.url === '/mcp') {
      let result;
      if (request.method === 'server/discover') result = { supportedVersions: ['2026-07-28'],
        _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'QA project tools', version: '1' } }, capabilities: {} };
      if (request.method === 'tools/list') result = { tools: [tool] };
      if (request.method === 'tools/call') {
        mcpCalls++;
        result = { content: [{ type: 'text', text: 'QA review result' }], isError: false };
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }));
      return;
    }
    const prompt = request.messages.map(message => message.content).join('\n');
    const latestUserText = prompt.split('You: ').at(-1);
    if (prompt.includes('Stale project draft') || prompt.includes('Stale on-device draft')) staleDraftPrompts.push(prompt);
    const action = (value) => '[HEXIGRID_WORKSPACE] ' + JSON.stringify(value);
    let content;
    if (request.model === 'scope-check') {
      excerptDispatches.push(prompt);
      if (providerRetryHold) {
        const held = providerRetryHold;
        providerRetryHold = undefined;
        held.arrived.resolve();
        await held.release.promise;
        res.writeHead(503).end();
        return;
      }
      content = 'Checked the current project evidence.';
    } else if (prompt.includes('memory-learning-extraction:')) {
      const fact = projectFacts.find(text => prompt.includes(text));
      content = JSON.stringify(fact ? [{ kind: 'fact', text: fact, evidence_excerpt: fact }] : []);
    } else if (request.model === 'projects') {
      if (prompt.includes('QA recall telescope')) recallPrompts.push(prompt);
      if (prompt.includes('You: Please continue.')) resumePrompts.push(prompt);
      content = 'Project reply.';
    } else if (latestUserText.includes('Verify this agent’s chat mode.')) {
      content = prompt.match(/Your work mode in this chat is (\w+)\./)?.[1] || 'Missing chat mode';
      if (latestUserText.includes('Narrow the agent’s chat mode.')) content += '\n[[work-mode:plan]]';
      if (latestUserText.includes('Request a broader chat mode.')) content += '\n[[work-mode:build]]';
    } else if (latestUserText.includes('Attempt the scoped write.')) {
      content = action({ action: 'write', path: 'mode-boundary.txt', text: 'Must stay blocked.', createOnly: true });
    } else if (request.model === 'peer') content = 'Peer work continued.';
    else if (prompt.includes('Write the project access fixture.')) {
      projectAccessPrompts.push(prompt);
      content = prompt.includes('workspace action result') ? 'Project access fixture saved.' : action({
        action: 'write', path: 'access-fixture.txt', text: 'Disposable project access fixture.', createOnly: true
      });
    }
    else if (prompt.includes('Read the cited line only.')) {
      if (prompt.includes('workspace action result')) {
        rangePrompts.push(prompt);
        content = 'Cited line checked.';
      } else content = action({ action: 'read', path: 'cited.txt', startLine: 2, endLine: 2 });
    }
    else if (prompt.includes('Create the group chat named QA headless group')) content =
      prompt.includes('"name":"QA headless group by Codex"') && prompt.includes('workspace action result')
        ? 'Created the QA group chat.' : action({ action: 'hexigrid', tool: 'rooms.create', input: {
          name: 'QA headless group by Codex', agentIds: [worker, peer]
        } });
    else if (prompt.includes('Who is on our team today?')) content = /workspace action result[^\n]*\n[^\n]*"nextOffset":null/.test(prompt)
      ? 'I verified the team roster.' : action({ action: 'hexigrid', tool: 'agents.list', input: {} });
    else if (prompt.includes('Run the reviewed project tool')) content = prompt.includes('"text":"QA review result"')
      ? 'Read the QA review result.' : action({ action: 'mcp', server: mcpId, tool: tool.name, input: { project: 'sample' } });
    else if (prompt.includes('Create the follow-up')) {
      content = prompt.includes('followup.txt') && prompt.includes('workspace action result')
        ? 'Created the follow-up.' : action({ action: 'write', path: 'followup.txt', text: 'follow-up', createOnly: true });
    } else if (prompt.includes('"created":false')) content = 'Saved the edit.';
    else if (prompt.includes('workspace action result')) {
      const digest = prompt.match(/[a-f0-9]{64}/)?.[0];
      content = action({ action: 'replace', path: 'notes.txt', oldText: 'original', newText: 'replacement', expectedSha256: digest });
    } else content = action({ action: 'read', path: 'notes.txt' });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    if (modelHost.listening) {
      const closed = new Promise(resolve => modelHost.close(resolve));
      modelHost.closeAllConnections();
      await closed;
    }
    if (port) await assert.rejects(fetch(`http://127.0.0.1:${port}/api/rooms`));
    const resolved = await realpath(directory);
    assert.equal(path.dirname(resolved), tempRoot);
    assert.ok(path.basename(resolved).startsWith('hexigrid-chat-approvals-'));
    await rm(resolved, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  });
  for (const candidate of [3000, 3001, 8000, 8080, 8787]) {
    modelHost.listen(candidate, '127.0.0.1');
    try { await once(modelHost, 'listening'); break; }
    catch (error) { if (error.code !== 'EADDRINUSE') throw error; }
  }
  assert.ok(modelHost.listening, 'No permitted MCP fixture port is available.');

  const portReservation = http.createServer();
  portReservation.listen(0, '127.0.0.1');
  await once(portReservation, 'listening');
  port = portReservation.address().port;
  await new Promise(resolve => portReservation.close(resolve));
  const holdCredential = new URL('./fixtures/hold-chat-provider-credential.mjs', import.meta.url).href;
  const startEngine = () => spawn(process.execPath, ['--import', holdCredential, 'server.mjs'], {
    windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env: { ...process.env, HEXIGRID_HOST: '127.0.0.1', HEXIGRID_DISABLE_OS_VAULT: '1',
      HEXIGRID_PORT: String(port), HEXIGRID_DATA_DIR: path.join(directory, 'data') }
  });
  child = startEngine();
  t.diagnostic(`isolated QA listener port ${port}, PID ${child.pid}, mock provider port ${modelHost.address().port} (test PID ${process.pid}), data ${directory}`);
  let cookie = '';
  async function request(route, method = 'GET', body, expectedStatus) {
    const response = await fetch(`http://127.0.0.1:${port}${route}`, {
      method, headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const result = await response.json();
    const details = JSON.stringify({ route, status: response.status, result });
    if (expectedStatus === undefined) assert.ok(response.ok, details);
    else assert.equal(response.status, expectedStatus, details);
    return { result, cookie: response.headers.get('set-cookie')?.split(';')[0], cacheControl: response.headers.get('cache-control') };
  }
  async function waitFor(check, attempts = 100) {
    for (let attempt = 0; attempt < attempts; attempt++) {
      const result = await check();
      if (result) return result;
      await delay(60);
    }
    assert.fail('Timed out waiting for the chat state.');
  }
  await waitFor(() => request('/api/auth/status').catch(() => null));
  cookie = (await request('/api/auth/setup', 'POST', { password: 'public-disposable-QA-fixture-only' })).cookie;
  await request('/api/settings', 'PATCH', { approvalPolicy: 'full' });
  const { result: { provider } } = await request('/api/providers', 'POST', {
    name: 'QA model by Codex', baseUrl: `http://127.0.0.1:${modelHost.address().port}/v1`, models: 'worker\npeer\nprojects'
  });
  async function addAgent(name, model) {
    const { result } = await request('/api/agents', 'POST', { name, transport: 'local-opencode', model: `provider:${provider.id}:${model}`, learnFromConversations: false });
    return result.agent.id;
  }
  async function createBuildRoom(body) {
    const created = await request('/api/rooms', 'POST', body);
    const room = created.result.room;
    await request(`/api/rooms/${room.id}/work-mode`, 'PATCH', { mode: 'build', expectedMode: room.workMode });
    return created;
  }
  const worker = await addAgent('QA worker by Codex', 'worker');
  const peer = await addAgent('QA peer by Codex', 'peer');
  const { result: { room } } = await createBuildRoom({ name: 'QA chat approvals by Codex', agentIds: [worker, peer] });
  const roomUrl = `/api/rooms/${room.id}`;
  const messages = async () => (await request('/api/rooms')).result.rooms.find(item => item.id === room.id).messages;
  const decide = (id, decision, folder) => request(`${roomUrl}/approvals/${id}`, 'POST', { decision, folder });
  const send = (content, requestId) => request(`${roomUrl}/turns`, 'POST', { content, requestId, agentIds: [worker, peer] });

  const { result: { room: modeRoom } } = await request('/api/rooms', 'POST',{
    name: 'QA chat modes by Codex', agentIds: [worker, peer]
  });
  const modeUrl = `/api/rooms/${modeRoom.id}`;
  const changeMode = (mode, expectedMode, status) =>
    request(`${modeUrl}/work-mode`, 'PATCH', { mode, expectedMode }, status);
  const modeReply = async (content, agentIds) => (await request(`${modeUrl}/messages`, 'POST', { content, agentIds })).result.replies;
  await changeMode('research', 'converse', 200);
  await changeMode('watch', 'build', 409);
  const groupModes = await modeReply('Verify this agent’s chat mode.', [worker, peer]);
  assert.deepEqual(groupModes.map(reply => reply.content), ['Research', 'Research']);
  const blockedWrite = await modeReply('Attempt the scoped write.', [worker]);
  assert.match(blockedWrite[0].content, /Research mode does not permit write_workspace/);
  const [narrowed] = await modeReply('Verify this agent’s chat mode. Narrow the agent’s chat mode.', [worker]);
  assert.match(narrowed.content, /Requested Plan mode/);
  await changeMode('plan', 'research', 200);
  const [requested] = await modeReply('Verify this agent’s chat mode. Request a broader chat mode.', [worker]);
  assert.match(requested.content, /Plan[\s\S]*Requested Build mode/);
  const { result: { rooms: modeRooms } } = await request('/api/rooms');
  assert.equal(modeRooms.find(item => item.id === modeRoom.id).workMode, 'plan');
  assert.equal(modeRooms.find(item => item.id === room.id).workMode, 'build');
  assert.equal(modeRoom.workMode, 'converse');

  await send('Read the project note and replace it.', 'qa-read-and-edit');
  const first = await waitFor(async () => {
    const current = await messages();
    return current.some(item => item.content === 'Peer work continued.') && current.find(item => item.chatApproval?.access === 'read')?.chatApproval;
  });
  assert.equal(await readFile(file, 'utf8'), 'original');
  assert.equal((await request('/api/approvals')).result.requests[0].roomId, room.id);
  await decide(first.id, 'once', project);
  const write = await waitFor(async () => (await messages()).find(item => item.chatApproval?.access === 'write')?.chatApproval);
  assert.equal(write.operation, 'replace', 'a targeted replacement asks for write access');
  assert.equal(await readFile(file, 'utf8'), 'original');
  const editRoute = `${roomUrl}/approvals/${write.id}`;
  const anonymousPreview = await fetch(`http://127.0.0.1:${port}${editRoute}`);
  assert.equal(anonymousPreview.status, 401);
  assert.doesNotMatch(await anonymousPreview.text(), /replacement|original/);
  const preview = await request(editRoute);
  assert.deepEqual(preview.result, { edit: { kind: 'replace', oldText: 'original', newText: 'replacement' } });
  assert.equal(preview.cacheControl, 'no-store');
  assert.equal(await readFile(file, 'utf8'), 'original');
  await decide(write.id, 'chat', project);
  await waitFor(async () => (await messages()).some(item => item.content === 'Saved the edit.'));
  assert.equal(await readFile(file, 'utf8'), 'replacement');
  await request(editRoute, 'GET', undefined, 409);

  // A read-only profile grant permits the read but must not authorize replace.
  await writeFile(file, 'original');
  await request(`/api/agents/${worker}`, 'PATCH', { projectReadFolder: project, approved: true });
  await request(`/api/agents/${worker}/permissions`, 'PATCH', { capabilities: ['workspace-read'], selfManagementEnabled: false, approved: true });
  const profileRoom = (await createBuildRoom({ name: 'QA profile folder grant by Codex', agentIds: [worker] })).result.room;
  const profileRoute = `/api/rooms/${profileRoom.id}`;
  const profileMessages = async () => (await request('/api/rooms')).result.rooms.find(item => item.id === profileRoom.id).messages;
  await request(profileRoute + '/turns', 'POST', { content: 'Read the project note and replace it.', requestId: 'qa-profile-replace' });
  const profileApproval = await waitFor(async () => (await profileMessages()).find(item => item.chatApproval?.operation === 'replace')?.chatApproval);
  assert.equal(profileApproval.access, 'write');
  assert.equal(await readFile(file, 'utf8'), 'original');
  await request(`${profileRoute}/approvals/${profileApproval.id}`, 'POST', { decision: 'once', folder: project });
  await waitFor(async () => (await profileMessages()).some(item => item.content === 'Saved the edit.'));
  assert.equal(await readFile(file, 'utf8'), 'replacement');
  await writeFile(file, 'original');
  await request(`/api/agents/${worker}/permissions`, 'PATCH', { capabilities: ['workspace-read', 'workspace-write'], selfManagementEnabled: false, approved: true });
  const writableRoom = (await createBuildRoom({ name: 'QA profile write grant by Codex', agentIds: [worker] })).result.room;
  const writableMessages = async () => (await request('/api/rooms')).result.rooms.find(item => item.id === writableRoom.id).messages;
  await request(`/api/rooms/${writableRoom.id}/turns`, 'POST', { content: 'Read the project note and replace it.', requestId: 'qa-granted-replace' });
  await waitFor(async () => (await writableMessages()).some(item => item.content === 'Saved the edit.'));
  assert.equal(await readFile(file, 'utf8'), 'replacement');
  assert.equal((await writableMessages()).some(item => item.chatApproval), false, 'existing profile grants avoid an unnecessary prompt');
  await request(`/api/agents/${worker}`, 'PATCH', { projectReadFolder: '', approved: true });
  await request(`/api/agents/${worker}/permissions`, 'PATCH', { capabilities: [], selfManagementEnabled: false, approved: true });

  const revisedProject = path.join(directory, 'revised-project');
  await mkdir(revisedProject);
  await request(`/api/agents/${worker}`, 'PATCH', { projectReadFolder: project, approved: true });
  const { result: { room: accessRoom } } = await createBuildRoom({
    name: 'QA changed project access by Codex', agentIds: [worker]
  });
  const accessRoute = `/api/rooms/${accessRoom.id}`;
  const accessMessages = async () => (await request('/api/rooms')).result.rooms.find(item => item.id === accessRoom.id).messages;
  await request(`${accessRoute}/turns`, 'POST', { content: 'Write the project access fixture.', requestId: 'qa-project-access-change' });
  const staleApproval = await waitFor(async () => (await accessMessages()).find(item => item.chatApproval?.path === 'access-fixture.txt')?.chatApproval);
  assert.equal(staleApproval.folder, project);
  assert.equal(projectAccessPrompts.length, 1);
  await request(`/api/agents/${worker}`, 'PATCH', { projectReadFolder: revisedProject, approved: true });
  const approvalResponse = await fetch(`http://127.0.0.1:${port}${accessRoute}/approvals/${staleApproval.id}`, {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ decision: 'once', folder: project })
  });
  const approvalResult = await approvalResponse.json();
  assert.equal(approvalResponse.status, 409);
  assert.match(approvalResult.error, /chat or worker changed/i);
  assert.equal(projectAccessPrompts.length, 1, 'stale approval did not dispatch another model request');
  await assert.rejects(readFile(path.join(project, 'access-fixture.txt')), { code: 'ENOENT' });
  await assert.rejects(readFile(path.join(revisedProject, 'access-fixture.txt')), { code: 'ENOENT' });
  const staleReceipts = (await request('/api/agent-action-records')).result.receipts.filter(item => item.roomId === accessRoom.id);
  assert.ok(staleReceipts.every(item => !['workspace:write', 'workspace:chat-approval'].includes(item.action)));
  await request(`${accessRoute}/approvals/${staleApproval.id}`, 'POST', { decision: 'deny' });
  await waitFor(async () => {
    const chain = (await request('/api/rooms')).result.rooms.find(item => item.id === accessRoom.id).replyChain;
    return chain?.status === 'completed' && !chain.approvalPending;
  });
  await request(`${accessRoute}/turns`, 'POST', { content: 'Write the project access fixture.', requestId: 'qa-project-access-current' });
  const freshApproval = await waitFor(async () => (await accessMessages()).find(item =>
    item.chatApproval?.path === 'access-fixture.txt' && item.chatApproval?.status === 'pending')?.chatApproval);
  assert.notEqual(freshApproval.id, staleApproval.id);
  assert.equal(freshApproval.folder, revisedProject);
  await request(`${accessRoute}/approvals/${freshApproval.id}`, 'POST', { decision: 'once' });
  await waitFor(async () => (await accessMessages()).some(item => item.content === 'Project access fixture saved.'));
  assert.equal(await readFile(path.join(revisedProject, 'access-fixture.txt'), 'utf8'), 'Disposable project access fixture.');
  await assert.rejects(readFile(path.join(project, 'access-fixture.txt')), { code: 'ENOENT' });
  const newWrites = (await request('/api/agent-action-records')).result.receipts.filter(item => item.roomId === accessRoom.id && item.action === 'workspace:write');
  assert.equal(newWrites.length, 1);
  assert.equal(newWrites[0].status, 'completed');
  await request(`/api/agents/${worker}`, 'PATCH', { projectReadFolder: '', approved: true });

  await decide(write.id, 'revoke');
  await send('Create the follow-up in the project.', 'qa-revoked');
  const next = await waitFor(async () => (await messages()).find(item => item.chatApproval?.path === 'followup.txt')?.chatApproval);
  assert.equal(next.status, 'pending');
  await assert.rejects(readFile(path.join(project, 'followup.txt')));
  const pausedChain=(await request('/api/rooms')).result.rooms.find(item=>item.id===room.id).replyChain;
  await decide(next.id, 'deny');
  assert.equal((await messages()).find(item => item.chatApproval?.id === next.id).chatApproval.status, 'denied');
  await waitFor(async()=>{
    const current=(await request('/api/rooms')).result.rooms.find(item=>item.id===room.id).replyChain;
    return current?.status==='completed'&&current.requestId===pausedChain.requestId&&current.controlVersion>pausedChain.controlVersion;
  });
  assert.equal((await messages()).filter(item => item.chatApproval?.path === 'followup.txt').length, 1);
  await assert.rejects(readFile(path.join(project, 'followup.txt')), { code: 'ENOENT' });

  const { result: { server: mcp } } = await request('/api/mcp', 'POST', {
    name: 'QA project tools by Codex', transport: 'http', url: `http://127.0.0.1:${modelHost.address().port}/mcp`
  });
  mcpId = mcp.id;
  const { result: discovered } = await request(`/api/mcp/${mcpId}/test`, 'POST', { approved: true });
  await request(`/api/mcp/${mcpId}/enable`, 'PATCH', {
    enabled: true, expectedToolSetDigest: discovered.server.toolSetDigest,
    toolGrants: { [tool.name]: { capability: 'network_read', risk: 'low', approved: true } }
  });
  await send('Run the reviewed project tool.', 'qa-mcp');
  const toolRequest = await waitFor(async () => (await messages()).find(item => item.chatApproval?.kind === 'chat-mcp')?.chatApproval);
  assert.equal(mcpCalls, 0);
  assert.deepEqual((await request(`${roomUrl}/approvals/${toolRequest.id}`)).result.input, { project: 'sample' });
  await decide(toolRequest.id, 'chat');
  await waitFor(async () => (await messages()).some(item => item.content === 'Read the QA review result.'));
  assert.equal(mcpCalls, 1);
  await send('Run the reviewed project tool again.', 'qa-mcp-repeat');
  await waitFor(async () => mcpCalls === 2);
  assert.equal((await messages()).filter(item => item.chatApproval?.kind === 'chat-mcp').length, 1);
  await waitFor(async () => (await request('/api/rooms')).result.rooms.find(item => item.id === room.id).replyChain?.status === 'completed');

  await send('QA worker by Codex can you try requesting read access to it?', 'qa-explicit-folder-request');
  const explicit = await waitFor(async () => (await messages()).find(item =>
    item.chatApproval?.status === 'pending' && item.chatApproval?.operation === 'list'));
  assert.equal(explicit.agentId, worker);
  assert.equal(explicit.chatApproval.folder, '', 'A folder reference must be selected by the owner');
  assert.equal((await messages()).filter(item => item.chatApproval?.status === 'pending').length, 1);
  await decide(explicit.chatApproval.id, 'once', project);
  await waitFor(async () => (await messages()).some(item => item.agentId === worker &&
    item.content === 'Yes, I could list the folder after approval. That one-time approval has been used.'));
  assert.equal((await messages()).find(item => item.chatApproval?.id === explicit.chatApproval.id).chatApproval.status, 'completed');

  await send('Who is on our team today?', 'qa-read-roster');
  const roster = await waitFor(async () => (await messages()).find(item => item.chatApproval?.target === 'HexiGrid · agents.list')?.chatApproval);
  assert.deepEqual((await request(roomUrl + '/approvals/' + roster.id)).result.input, {});
  await decide(roster.id, 'once');
  await waitFor(async () => (await messages()).some(item => item.content === 'I verified the team roster.'));

  await request(roomUrl + '/turns', 'POST', {
    content: 'Create the group chat named QA headless group.', requestId: 'qa-headless-room-create', agentIds: [worker]
  });
  const roomCreate = await waitFor(async () => (await messages()).find(item =>
    item.chatApproval?.kind === 'chat-mcp' && item.chatApproval?.target === 'HexiGrid · rooms.create')?.chatApproval);
  assert.deepEqual((await request(roomUrl + '/approvals/' + roomCreate.id)).result.input, {
    name: 'QA headless group by Codex', agentIds: [worker, peer]
  });
  await decide(roomCreate.id, 'once');
  await waitFor(async () => (await messages()).some(item => item.agentId === worker && item.content === 'Created the QA group chat.'));
  const createdGroup = (await request('/api/rooms')).result.rooms.find(item => item.name === 'QA headless group by Codex');
  assert.ok(createdGroup, 'headless group creation is saved in the same owner-visible room list');
  assert.deepEqual(createdGroup.agentIds, [worker, peer]);
  const actionReceipts = (await request('/api/agent-action-records')).result.receipts;
  const records = actionReceipts.filter(receipt => receipt.agentId === worker && receipt.action === 'workbench:rooms.create' && receipt.status === 'completed');
  assert.equal(records.length, 1, 'the same agent execution has one owner-visible receipt');
  const workbenchMessages = await messages();
  const ownerRequest = workbenchMessages.find(message => message.content === 'Create the group chat named QA headless group.');
  assert.equal(records[0].parentMessageId, ownerRequest.id);
  assert.equal(records[0].turnRequestId, 'qa-headless-room-create');
  const confirmation = workbenchMessages.find(message => message.content === 'Created the QA group chat.');
  assert.equal(confirmation.parentMessageId, ownerRequest.id);
  assert.equal(confirmation.turnRequestId, 'qa-headless-room-create');
  assert.ok(actionReceipts.some(receipt => receipt.action === 'room:approval-requested' && receipt.turnRequestId === 'qa-headless-room-create'));

  const projectAgent = await addAgent('QA project memory by Codex', 'projects');
  await request(`/api/agents/${projectAgent}`, 'PATCH', {
    learnFromConversations: true, memoryLearningModel: `provider:${provider.id}:projects`
  });
  const learnedIds = [];
  const assignRoom = async (project, fact, requestId) => {
    const { result: { room: scoped } } = await createBuildRoom({ name: `QA ${project} by Codex`, agentIds: [projectAgent] });
    const { result } = await request(`/api/rooms/${scoped.id}`, 'PATCH', { memoryProjectId: project });
    const projectId = project.replaceAll(' ', '-');
    assert.equal(result.room.memoryProjectId, projectId);
    const route = `/api/rooms/${scoped.id}/turns`;
    await request(route, 'POST', { content: fact, requestId });
    const savedFact = await waitFor(async () => (await request(`/api/agents/${projectAgent}/memory-facts?limit=100`)).result.facts.find(item => item.text === fact), 200);
    assert.deepEqual(savedFact.contextScope, { projectId });
    learnedIds.push('HG:memory-fact:' + savedFact.id);
  };
  await assignRoom('Copper Observatory', projectFacts[0], 'qa-learn-copper');
  await assignRoom('Ceramic Observatory', projectFacts[1], 'qa-learn-ceramic');
  for (const [index, project] of ['Copper Observatory', 'Ceramic Observatory', null].entries()) {
    const { result: { room: otherChat } } = await createBuildRoom({
      name: `QA recall ${project || 'general'} by Codex`, memoryProjectId: project, agentIds: [projectAgent]
    });
    await request(`/api/rooms/${otherChat.id}/turns`, 'POST', { content: 'QA recall telescope mounting brackets', requestId: `qa-recall-${index}` });
    await waitFor(() => recallPrompts.length === index + 1);
    const activity = (await request('/api/neural-map/activity?agent=' + projectAgent)).result.events.at(-1);
    assert.ok(activity);
    assert.deepEqual(activity.nodes.filter(id => learnedIds.includes(id)), project ? [learnedIds[index]] : []);
  }
  assert.equal(recallPrompts.filter(prompt => prompt.includes(projectFacts[0]) && !prompt.includes(projectFacts[1])).length, 1);
  assert.equal(recallPrompts.filter(prompt => prompt.includes(projectFacts[1]) && !prompt.includes(projectFacts[0])).length, 1);
  assert.ok(projectFacts.every(fact => !recallPrompts[2].includes(fact)));

  await request(`/api/agents/${projectAgent}`, 'PATCH', { learnFromConversations: false });
  await writeFile(path.join(project, 'brass-calibration.txt'), 'The azimuth calibration value is BRASS-EVIDENCE-404.');
  await writeFile(path.join(project, 'ceramic-calibration.txt'), 'The elevation calibration value is CERAMIC-EVIDENCE-902.');
  await writeFile(path.join(project, 'filler.txt'), 'Please continue. RESUME-NOISE-717.');
  const workspaceFiles = ['brass-calibration.txt', 'ceramic-calibration.txt', 'filler.txt'];
  const genericSearch = await searchAgentLinkWorkspace(project, { query: 'Please continue.', allowedPaths: workspaceFiles, mode: 'terms' });
  assert.deepEqual(genericSearch.matches.map(match => match.path), ['/filler.txt'], 'the old query chose unrelated text');
  await request(`/api/agents/${projectAgent}`, 'PATCH', {
    projectReadFolder: project,
    workspaceFiles,
    shareWorkspaceWithModelProvider: true
  });
  await request(`/api/agents/${projectAgent}/permissions`, 'PATCH', {
    capabilities: ['workspace-read'], selfManagementEnabled: false, approved: true
  });

  const waitForEngineMessage = async type => {
    for await (const [message] of on(child, 'message', { signal: AbortSignal.timeout(6_000) })) {
      if (message.type === type) return;
    }
  };
  const fixtureReady = waitForEngineMessage('chat-fixture-ready');
  child.send({ type: 'register-chat-fixture' });
  await fixtureReady;
  const { result: { provider: scopedProvider } } = await request('/api/providers', 'POST', {
    name: 'QA held model by Codex', baseUrl: `http://127.0.0.1:${modelHost.address().port}/v1`,
    models: 'scope-check', apiKey: 'public-disposable-provider-fixture-only'
  });
  const { result: { agent: scopedAgent } } = await request('/api/agents', 'POST', {
    name: 'QA workspace dispatch by Codex', transport: 'local-opencode', model: `provider:${scopedProvider.id}:scope-check`,
    projectReadFolder: project, workspaceFiles: workspaceFiles.slice(0, 2), shareWorkspaceWithModelProvider: true,
    learnFromConversations: false, useMemories: false
  });
  await request(`/api/agents/${scopedAgent.id}/permissions`, 'PATCH', {
    capabilities: ['workspace-read'], selfManagementEnabled: false, approved: true
  });
  const { result: { room: scopedRoom } } = await createBuildRoom({
    name: 'QA held workspace dispatch by Codex', agentIds: [scopedAgent.id]
  });
  const scopePrompt = 'Compare the azimuth and elevation calibration values in brass-calibration.txt and ceramic-calibration.txt.';
  const dispatch = requestId => request(`/api/rooms/${scopedRoom.id}/messages`, 'POST', { content: scopePrompt, requestId });
  const updateScope = allowedFiles => request(`/api/agents/${scopedAgent.id}`, 'PATCH', { workspaceFiles: allowedFiles });
  const armed = waitForEngineMessage('chat-credential-armed');
  child.send({ type: 'arm-chat-credential', providerId: scopedProvider.id });
  await armed;
  const credentialHeld = waitForEngineMessage('chat-credential-held');
  const blockedInitial = dispatch('qa-held-before-dispatch');
  try {
    await credentialHeld;
    await updateScope(['ceramic-calibration.txt']);
  } finally { child.send({ type: 'release-chat-credential' }); }
  const assertScopeRejected = ({ result }) => {
    assert.equal(result.replies.length, 1);
    assert.equal(result.replies[0].role, 'system');
    assert.match(result.replies[0].content, /Workspace file scope changed before model dispatch/);
  };
  assertScopeRejected(await blockedInitial);
  assert.equal(excerptDispatches.length, 0, 'removed evidence never reached the provider before the first send');

  await updateScope(workspaceFiles.slice(0, 2));
  const heldRetry = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
  providerRetryHold = heldRetry;
  const blockedRetry = dispatch('qa-held-before-retry');
  try {
    await Promise.race([heldRetry.arrived.promise, blockedRetry]);
    assert.equal(excerptDispatches.length, 1);
    assert.match(excerptDispatches[0], /BRASS-EVIDENCE-404/);
    await updateScope(['ceramic-calibration.txt']);
  } finally { heldRetry.release.resolve(); }
  const retry = await blockedRetry;
  assert.equal(excerptDispatches.length, 1, 'a retry must not resend removed evidence after the 503');
  assertScopeRejected(retry);

  const freshScope = await dispatch('qa-fresh-workspace-scope');
  assert.equal(freshScope.result.replies[0].content, 'Checked the current project evidence.');
  assert.equal(excerptDispatches.length, 2);
  assert.match(excerptDispatches[1], /Source: \/ceramic-calibration\.txt:1-1[\s\S]*CERAMIC-EVIDENCE-902/);
  assert.doesNotMatch(excerptDispatches[1], /BRASS-EVIDENCE-404/);
  assert.deepEqual(freshScope.result.room.messages.filter(message => message.role === 'user').map(message => message.content), Array(3).fill(scopePrompt));
  assert.equal(await readFile(path.join(project, 'brass-calibration.txt'), 'utf8'), 'The azimuth calibration value is BRASS-EVIDENCE-404.');
  const authorizedRetry = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
  providerRetryHold = authorizedRetry;
  const retried = dispatch('qa-retry-current-scope');
  try { await Promise.race([authorizedRetry.arrived.promise, retried]); }
  finally { authorizedRetry.release.resolve(); }
  assert.equal((await retried).result.replies[0].content, 'Checked the current project evidence.');
  assert.equal(excerptDispatches.length, 4, 'unchanged scope permits one retry');
  assert.equal(excerptDispatches[3], excerptDispatches[2]);
  const scopeReceipts = (await request('/api/agent-action-records')).result.receipts.filter(receipt =>
    receipt.agentId === scopedAgent.id && receipt.action === 'workspace:context-share');
  assert.deepEqual(scopeReceipts.map(receipt => receipt.status).sort(), ['completed', 'completed', 'failed']);
  t.diagnostic('Workspace scope fixture observed zero first sends after revocation, zero retries after revocation, and one retry with unchanged scope.');

  const resumeRoom = (await createBuildRoom({
    name: 'QA project resume by Codex', memoryProjectId: 'Copper-Observatory', agentIds: [projectAgent]
  })).result.room;
  const memoryRoute = `/api/agents/${projectAgent}/memory-commit`;
  for (const [projectId, text] of [
    ['Copper-Observatory', 'Keep the brass fitting on the final drawing.'],
    ['Ceramic-Observatory', 'Use the separate porcelain fitting on the final drawing.']
  ]) {
    const created = (await request(memoryRoute, 'POST', { operation: 'create', text, contextScope: { projectId }, metadata: { category: 'Decision' } })).result;
    await request(memoryRoute, 'POST', { operation: 'confirm', id: created.id, expectedRevision: 0, why: 'Confirm synthetic project decision.', approved: true });
  }
  await request('/api/tasks', 'POST', { kind: 'assignment', name: 'QA verify drawing by Codex', prompt: 'Private task execution instructions.',
    agentId: projectAgent, reviewerAgentId: worker, originRoomId: resumeRoom.id });
  const resumeRoute = `/api/rooms/${resumeRoom.id}`;
  const saveRequest = content => request(resumeRoute + '/messages/user', 'POST', { content });
  const continueProject = async (index, room = resumeRoom) => {
    const requestId = `qa-brief-${index}`;
    await request(`/api/rooms/${room.id}/turns`, 'POST', { content: 'Please continue.', requestId });
    await waitFor(async () => {
      const chain = (await request('/api/rooms')).result.rooms.find(item => item.id === room.id).replyChain;
      return chain?.requestId === requestId && chain.status === 'completed';
    });
  };
  await saveRequest('Check azimuth in brass-calibration.txt.');
  await continueProject(0);
  await request(resumeRoute, 'PATCH', { memoryProjectId: 'Ceramic-Observatory', expectedMemoryProjectId: 'Copper-Observatory' });
  const roomBeforeStaleSend = (await request('/api/rooms')).result.rooms.find(item => item.id === resumeRoom.id);
  for (const [suffix, method, body] of [
    ['', 'PATCH', { memoryProjectId: 'Stale project' }],
    ['/turns', 'POST', { content: 'Stale project draft', requestId: 'qa-stale-project-draft' }],
    ['/messages/user', 'POST', { content: 'Stale on-device draft', agentIds: [peer] }]
  ]) {
    const { result } = await request(resumeRoute + suffix, method, { ...body, expectedMemoryProjectId: 'Copper-Observatory' }, 409);
    assert.equal(result.code, 'CHAT_MEMORY_PROJECT_CHANGED');
  }
  assert.deepEqual((await request('/api/rooms')).result.rooms.find(item => item.id === resumeRoom.id), roomBeforeStaleSend);
  assert.equal(staleDraftPrompts.length, 0, 'stale drafts never reached the project provider');
  await continueProject(1);
  const { result: { room: roomBeforeFork } } = await saveRequest('Check elevation in ceramic-calibration.txt.');
  await continueProject(2);
  const originalRequest = roomBeforeFork.messages.at(-1);
  const organize = body => request(resumeRoute + '/messages/organize', 'POST', body);
  const { result: { createdRoom: fork } } = await organize({
    mode: 'fork', messageIds: [originalRequest.id], name: 'QA project fork by Codex'
  });
  assert.equal(fork.memoryProjectId, 'Ceramic-Observatory');
  assert.equal(fork.messages[0].memoryProjectId, 'Ceramic-Observatory');
  await continueProject(3, fork);
  const { result: { room: generalRoom } } = await createBuildRoom({
    name: 'QA moved project history by Codex', agentIds: [projectAgent]
  });
  const { result: { destinationRoom } } = await organize({ mode: 'move', messageIds: [originalRequest.id], destinationRoomId: generalRoom.id });
  assert.equal(destinationRoom.memoryProjectId, undefined);
  assert.equal(destinationRoom.messages[0].memoryProjectId, 'Ceramic-Observatory');
  await continueProject(4, generalRoom);
  assert.equal(resumePrompts.length, 5, 'one model call per resume turn');
  assert.match(resumePrompts[0], /Project resume brief/);
  assert.match(resumePrompts[0], /Before finalizing, compare each requested outcome with actual action results/);
  assert.match(resumePrompts[0], /QA verify drawing by Codex/);
  assert.match(resumePrompts[0], /Keep the brass fitting/);
  const workspaceExcerpts = resumePrompts.map(prompt => {
    const start = prompt.indexOf('Owner-scoped Workspace excerpts');
    const end = prompt.indexOf('Verified files from the owner-approved project list', start);
    return start < 0 ? '' : prompt.slice(start, end);
  });
  assert.match(workspaceExcerpts[0], /Source: \/brass-calibration\.txt:1-1[\s\S]*BRASS-EVIDENCE-404/);
  assert.doesNotMatch(resumePrompts[0], /porcelain fitting|Private task execution instructions|CERAMIC-EVIDENCE-902|RESUME-NOISE-717/);
  assert.match(resumePrompts[1], /separate porcelain fitting/);
  assert.doesNotMatch(resumePrompts[1], /brass fitting|QA verify drawing|BRASS-EVIDENCE-404|CERAMIC-EVIDENCE-902|RESUME-NOISE-717|Owner-scoped Workspace excerpts/);
  assert.match(workspaceExcerpts[2], /Source: \/ceramic-calibration\.txt:1-1[\s\S]*CERAMIC-EVIDENCE-902/);
  assert.doesNotMatch(resumePrompts[2], /BRASS-EVIDENCE-404|RESUME-NOISE-717/);
  assert.equal(workspaceExcerpts[3], workspaceExcerpts[2], 'the fork resumes with the same cited evidence');
  assert.equal(workspaceExcerpts[4], '', 'moving a project request to a general chat preserves history without treating it as a general retrieval query');
  assert.equal(destinationRoom.messages[0].content, 'Check elevation in ceramic-calibration.txt.');
  assert.match(resumePrompts[4], /You: Please continue\./);
  assert.doesNotMatch(resumePrompts[4], /Check elevation in ceramic-calibration\.txt\.|CERAMIC-EVIDENCE-902/,
    'the moved message stays visible in history but a general follow-up cannot inherit private project context');
  const excerptBytes = workspaceExcerpts.map(excerpt => Buffer.byteLength(excerpt, 'utf8'));
  t.diagnostic(`Project resume Workspace prompts by turn: ${excerptBytes.join(', ')} bytes (including headings); ${resumePrompts.length} model calls total.`);
  t.diagnostic(`Generic-query baseline: scanned ${genericSearch.scannedFiles} files and ${genericSearch.scannedBytes} UTF-8 bytes and returned one unrelated excerpt.`);

  await writeFile(path.join(project, 'cited.txt'), 'OUTSIDE RANGE MARKER\nCHECKED RANGE MARKER\n');
  const rangeRoom = (await createBuildRoom({
    name: 'QA cited workspace read by Codex', agentIds: [worker]
  })).result.room;
  const rangeRoute = `/api/rooms/${rangeRoom.id}`;
  const readRangeRoom = async () => (await request('/api/rooms')).result.rooms.find(item => item.id === rangeRoom.id);
  await request(rangeRoute + '/turns', 'POST', { content: 'Read the cited line only.', requestId: 'qa-cited-range' });
  const rangeApproval = await waitFor(async () => (await readRangeRoom()).messages.find(item => item.chatApproval?.path === 'cited.txt')?.chatApproval);
  assert.equal(rangePrompts.length, 0);
  await request(`${rangeRoute}/approvals/${rangeApproval.id}`, 'POST', { decision: 'once', folder: project });
  await waitFor(async () => (await readRangeRoom()).messages.some(item => item.content === 'Cited line checked.'));
  assert.equal(rangePrompts.length, 1);
  assert.match(rangePrompts[0], /"startLine":2,"endLine":2/);
  assert.match(rangePrompts[0], /CHECKED RANGE MARKER/);
  assert.doesNotMatch(rangePrompts[0], /OUTSIDE RANGE MARKER/);

  const previousPid = child.pid;
  const exited = once(child, 'exit');
  child.kill();
  await exited;
  await assert.rejects(fetch(`http://127.0.0.1:${port}/api/auth/status`));
  cookie = '';
  child = startEngine();
  t.diagnostic(`isolated QA engine restart: PID ${previousPid} exited, replacement PID ${child.pid} on port ${port}`);
  await waitFor(() => request('/api/auth/status').catch(() => null));
  cookie = (await request('/api/auth/login', 'POST', { password: 'public-disposable-QA-fixture-only' })).cookie;
  const persisted = (await request('/api/rooms')).result.rooms;
  assert.equal(persisted.find(item => item.id === modeRoom.id).workMode, 'plan');
  assert.equal(persisted.find(room => room.id === fork.id).memoryProjectId, 'Ceramic-Observatory');
  assert.equal(persisted.find(room => room.id === generalRoom.id).messages[0].memoryProjectId, 'Ceramic-Observatory');
  await continueProject(5, fork);
  await continueProject(6, generalRoom);
  assert.equal(resumePrompts.length, 7, 'each resumed turn after restart still uses one model call');
  assert.ok(resumePrompts[5].includes(workspaceExcerpts[2]), 'the fork retrieves the same evidence after restart');
  assert.doesNotMatch(resumePrompts[6], /Owner-scoped Workspace excerpts|CERAMIC-EVIDENCE-902/);

  const fallbackRoute = `/api/rooms/${fork.id}/messages`;
  const fallbackTurn = { agentIds: [projectAgent], includeUserMessage: false, requestId: 'qa-saved-parent-resume' };
  const savedTurn = (await request(`${fallbackRoute}/user`, 'POST', { content: 'Please continue.' })).result;
  const savedFollowUp = savedTurn.room.messages.at(-1);
  assert.equal(savedTurn.ownerMessageId, savedFollowUp.id);
  const wrongParent = await fetch(`http://127.0.0.1:${port}${fallbackRoute}`, { method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ ...fallbackTurn, parentMessageId: originalRequest.id }) });
  assert.equal(wrongParent.status, 409);
  assert.equal((await wrongParent.json()).code, 'ROOM_PARENT_CHANGED');
  assert.equal(resumePrompts.length, 7, 'a stale saved parent does not reach model dispatch');
  const fallbackReply = await request(fallbackRoute, 'POST', { ...fallbackTurn, parentMessageId: savedFollowUp.id });
  assert.ok(fallbackReply.result.replies.some(reply => reply.content === 'Project reply.'));
  assert.equal(fallbackReply.result.replies[0].parentMessageId, savedFollowUp.id);
  assert.equal(fallbackReply.result.replies[0].turnRequestId, fallbackTurn.requestId);
  assert.equal(resumePrompts.length, 8, 'the saved-message path uses one model call');
  assert.ok(resumePrompts[7].includes(workspaceExcerpts[2]), 'the saved-message path retrieves evidence from the earlier request in this project');
  assert.doesNotMatch(resumePrompts[7], /BRASS-EVIDENCE-404|RESUME-NOISE-717/);

  // Reuse the same saved Chat, project decisions, grant and files for the actual
  // browser prompt builder. Only inference is substituted for a GPU/model.
  const browserModel = 'Phi-3.5-mini-instruct-q4f16_1-MLC';
  const browserProvider = (await request('/api/on-device/providers', 'POST', {
    name: 'QA browser model by Codex', deviceId: 'browser-project-resume-fixture', models: [{ id: browserModel, label: 'Phi mini', lowResource: true }]
  })).result.provider;
  const browserAgent = (await request(`/api/agents/${projectAgent}`, 'PATCH', {
    model: `provider:${browserProvider.id}:${browserModel}`, shareWorkspaceWithModelProvider: false
  })).result.agent;
  await writeFile(path.join(project, 'unapproved-calibration.txt'), 'Ceramic elevation calibration UNAPPROVED-EVIDENCE-283.');

  const browserPrompts = [];
  const context = vm.createContext({
    window: { HexiGridOnDevice: { async complete({ messages }) {
      browserPrompts.push(messages);
      const system = messages[0].content;
      const evidence = system.match(/(?:BRASS|CERAMIC)-EVIDENCE-[0-9]+/)?.[0];
      return { content: evidence || 'No cited calibration in this turn.' };
    } } },
    fetch: (url, options) => fetch(`http://127.0.0.1:${port}${url}`, { ...options, headers: { ...options.headers, cookie } })
  });
  for (const asset of ['browser-providers.js', 'on-device-chat.js']) {
    vm.runInContext(await readFile(new URL(`../public/${asset}`, import.meta.url), 'utf8'), context, { filename: asset });
  }
  const browserChat = context.window.HexiGridBrowserChat;
  const browserRequest = async () => (await saveRequest('Please continue.')).result.room;
  const infer = room => browserChat.completeTurn({ agent: browserAgent, room, settings: { workMode: 'build' },
    modelId: browserModel, parentMessageId: room.messages.findLast(message => message.role === 'user').id });
  const inferAndSave = async (room, expected) => {
    const generated = await infer(room);
    assert.equal(generated.content, expected);
    const stored = await request(resumeRoute + '/messages/browser', 'POST', {
      agentId: projectAgent, content: generated.content, replyId: `qa-browser-resume-${browserPrompts.length}`,
      workspaceContextTag: generated.workspaceContextTag,
      parentMessageId: room.messages.findLast(message => message.role === 'user').id
    });
    assert.equal(stored.result.message.content, expected);
  };
  await request(resumeRoute, 'PATCH', { memoryProjectId: 'Copper-Observatory' });
  const brassRoom = await browserRequest();
  const legacyContext = await browserChat.requestMemoryTurnContext({ agent: browserAgent, latestMessage: 'Please continue.' });
  const baseline = browserChat.browserAgentMessages({ agent: browserAgent, room: brassRoom, settings: { workMode: 'build' }, memoryContext: legacyContext });
  await inferAndSave(brassRoom, 'BRASS-EVIDENCE-404');
  assert.match(browserPrompts[0][0].content, /Source: \/brass-calibration\.txt:1-1[\s\S]*BRASS-EVIDENCE-404/);
  assert.match(browserPrompts[0][0].content, /Keep the brass fitting/);
  assert.match(browserPrompts[0][0].content, /QA verify drawing by Codex/);
  assert.doesNotMatch(browserPrompts[0][0].content, /porcelain fitting|Private task execution instructions|CERAMIC-EVIDENCE-902|RESUME-NOISE-717/);
  await request(resumeRoute, 'PATCH', { memoryProjectId: 'Ceramic-Observatory' });
  await assert.rejects(infer(brassRoom), /chat, project or on-device model changed/i);
  assert.equal(browserPrompts.length, 1, 'a saved request from the former project cannot dispatch');
  await inferAndSave(await browserRequest(), 'No cited calibration in this turn.');
  assert.match(browserPrompts[1][0].content, /separate porcelain fitting/);
  assert.doesNotMatch(browserPrompts[1][0].content, /Owner-scoped Workspace excerpts|brass fitting|QA verify drawing/);
  await saveRequest('Check elevation in ceramic-calibration.txt.');
  const callRoom = (await request('/api/rooms')).result.rooms.find(room => resumeRoute === '/api/rooms/' + room.id);
  const transcript = [];
  Object.assign(context, {
    crypto, AbortController, document: { cookie: '', querySelector: () => null },
    directCall: null, turnController: null, finishTurnVoice: null, pendingFrame: '',
    state: { data: { settings: { workMode: 'build' }, memories: [] } },
    selectedAgent: () => browserAgent, ensureRoom: async () => callRoom,
    modelInfo: () => ({ browser: true, remoteModel: browserModel }),
    api: async (route, options) => (await request(route, options.method, JSON.parse(options.body))).result,
    addEntry: (role, text) => transcript.push({ role, text }), setStatus() {}, clearFrame() {}
  });
  const callSource = await readFile(new URL('../public/live-call.js', import.meta.url), 'utf8');
  vm.runInContext(callSource.slice(callSource.indexOf('  async function sendToAgent('), callSource.indexOf('  function stopListening()')), context);
  await context.sendToAgent('Please continue.');
  assert.deepEqual(transcript, [{ role: 'user', text: 'Please continue.' }, { role: 'agent', text: 'CERAMIC-EVIDENCE-902' }]);
  const savedReply = callRoom.messages.at(-1);
  assert.equal(savedReply.parentMessageId, callRoom.messages.findLast(item => item.role === 'user').id);
  assert.ok(savedReply.turnRequestId);
  assert.match(browserPrompts[2][0].content, /Source: \/ceramic-calibration\.txt:1-1[\s\S]*CERAMIC-EVIDENCE-902/);
  assert.doesNotMatch(browserPrompts[2][0].content, /BRASS-EVIDENCE-404|RESUME-NOISE-717|UNAPPROVED-EVIDENCE-283/);
  await request(`/api/agents/${projectAgent}/permissions`, 'PATCH', {
    capabilities: [], selfManagementEnabled: false, approved: true
  });
  await inferAndSave(await browserRequest(), 'No cited calibration in this turn.');
  assert.match(browserPrompts[3][0].content, /separate porcelain fitting/);
  assert.doesNotMatch(browserPrompts[3][0].content, /Owner-scoped Workspace excerpts/);
  // Replies received earlier in the same chat remain visible as saved history.
  assert.ok(browserPrompts[3].some(message => message.role === 'assistant' && message.content.includes('CERAMIC-EVIDENCE-902')));
  const workspaceBytes = browserPrompts.map(([system]) => Buffer.byteLength(
    system.content.match(/Owner-scoped Workspace excerpts[^]*?(?=\n\nCommunication style:|$)/)?.[0] || '', 'utf8'));
  const promptSize = messages => {
    const text = messages.map(message => message.content).join('\n');
    return `${Buffer.byteLength(text)} UTF-8 bytes, ${context.window.HexiGridBrowserProviders.estimateTextTokens(text)} estimated tokens`;
  };
  t.diagnostic(`Browser prompt before binding: ${promptSize(baseline)}; scoped brass resume: ${promptSize(browserPrompts[0])}.`);
  t.diagnostic(`Browser workspace sections: ${workspaceBytes.join(', ')} UTF-8 bytes; ${browserPrompts.length} fixture inference calls; no provider usage reported.`);

  await request(`/api/agents/${projectAgent}/permissions`, 'PATCH', {
    capabilities: ['workspace-read'], selfManagementEnabled: false, approved: true
  });
  const { result: { room: delayedRoom } } = await request('/api/rooms', 'POST', {
    name: 'QA browser scope change by Codex', agentIds: [projectAgent]
  });
  const delayedPath = `/api/rooms/${delayedRoom.id}/messages`;
  const delayed = (await request(delayedPath + '/user', 'POST', { content: 'Check azimuth in brass-calibration.txt.' })).result;
  const pendingReply = await infer(delayed.room);
  assert.equal(pendingReply.content, 'BRASS-EVIDENCE-404');
  await request(`/api/agents/${projectAgent}`, 'PATCH', { workspaceFiles: ['ceramic-calibration.txt'] });
  const pendingBody = { agentId: projectAgent, content: pendingReply.content, replyId: 'qa-stale-browser-context',
    parentMessageId: delayed.ownerMessageId, workspaceContextTag: pendingReply.workspaceContextTag };
  const reserveScopedBrowser = (room, parentMessageId, workspaceContextTag) => fetch(`http://127.0.0.1:${port}/api/usage/reserve`, {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({
      agentId: projectAgent, model: browserAgent.model, roomId: room.id, parentMessageId, workspaceContextTag,
      inputText: 'Synthetic prompt accounting input', maxOutputTokens: 32
    }) });
  for (const workspaceContextTag of [pendingBody.workspaceContextTag, undefined]) {
    const preparation = await reserveScopedBrowser(delayed.room, delayed.ownerMessageId, workspaceContextTag);
    assert.equal(preparation.status, 409, 'stale Workspace context cannot enter generation after the model loads');
    assert.equal((await preparation.json()).code, 'BROWSER_TURN_CHANGED');
    const rejected = await fetch(`http://127.0.0.1:${port}${delayedPath}/browser`, { method: 'POST',
      headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ ...pendingBody, workspaceContextTag }) });
    assert.equal(rejected.status, 409, 'a delayed reply must not be saved after its Workspace grant changes');
    assert.equal((await rejected.json()).code, 'BROWSER_TURN_CHANGED');
  }
  const retained = (await request('/api/rooms')).result.rooms.find(item => item.id === delayedRoom.id);
  assert.deepEqual(retained.messages.map(message => message.id), [delayed.ownerMessageId]);
  const ready = (await request(delayedPath + '/user', 'POST', { content: 'Check elevation in ceramic-calibration.txt.' })).result;
  const currentReply = await infer(ready.room);
  assert.equal(currentReply.content, 'CERAMIC-EVIDENCE-902');
  assert.doesNotMatch(browserPrompts.at(-1)[0].content, /BRASS-EVIDENCE-404/);
  const currentBody = { agentId: projectAgent, content: currentReply.content, replyId: 'qa-current-browser-context',
    parentMessageId: ready.ownerMessageId, workspaceContextTag: currentReply.workspaceContextTag };
  assert.match(currentBody.workspaceContextTag, /^[\w-]{43}$/);
  const permitted = await reserveScopedBrowser(ready.room, ready.ownerMessageId, currentReply.workspaceContextTag);
  assert.equal(permitted.status, 200);
  assert.deepEqual(await permitted.json(), { reservationId: null, outputTokenLimit: 32 });
  const tampered = await fetch(`http://127.0.0.1:${port}${delayedPath}/browser`, { method: 'POST',
    headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({
      ...currentBody, workspaceContextTag: 'A'.repeat(43)
    }) });
  assert.equal(tampered.status, 409);
  assert.equal((await tampered.json()).code, 'BROWSER_TURN_CHANGED');
  const accepted = (await request(delayedPath + '/browser', 'POST', currentBody)).result;
  assert.equal(accepted.message.content, currentReply.content);
  await request(`/api/agents/${projectAgent}`, 'PATCH', { workspaceFiles });
  const reread = (await request(delayedPath + '/browser', 'POST', currentBody)).result;
  assert.equal(reread.alreadySaved, true);
  assert.equal(reread.message.id, accepted.message.id);
  await request(`/api/agents/${projectAgent}/permissions`, 'PATCH', {
    capabilities: [], selfManagementEnabled: false, approved: true
  });

  // Keep the original wording out of the saved conversation so these assertions
  // can distinguish canonical recall from ordinary, retained message history.
  const revisionProject = 'QA-Ceramic-Lens';
  const otherProject = 'QA-Brass-Anchor';
  const previousFact = 'The ceramic lens cradle tolerance is 2 mm. QA-PREVIOUS-TOLERANCE.';
  const revisedFact = 'The ceramic lens cradle tolerance is 3 mm. QA-CURRENT-TOLERANCE.';
  const otherFact = 'The ceramic lens cradle tolerance is 8 mm. QA-OTHER-PROJECT-TOLERANCE.';
  const previousProcedure = 'Check the ceramic lens cradle with the QA-OLD-GAUGE.';
  const revisedProcedure = 'Check the ceramic lens cradle with the QA-NEW-GAUGE.';
  const createDecision = async (projectId, text) => {
    const { result } = await request(memoryRoute, 'POST', {
      operation: 'create', text, contextScope: { projectId }, metadata: { category: 'Decision' }
    });
    return (await request(memoryRoute, 'POST', { operation: 'confirm', id: result.id, expectedRevision: result.revision,
      why: 'Confirm the fixture tolerance.', approved: true })).result;
  };
  const initialDecision = await createDecision(revisionProject, previousFact);
  await createDecision(otherProject, otherFact);
  const decisionRoom = (await request('/api/rooms', 'POST', { name: 'QA delayed browser decision by Codex',
    memoryProjectId: 'QA-Late-Browser-Decision', agentIds: [projectAgent] })).result.room;
  const oldBrowserDecision = await createDecision(decisionRoom.memoryProjectId, 'Use baseline calibration QA-STALE-BROWSER-DECISION.');
  const decisionPath = `/api/rooms/${decisionRoom.id}/messages`;
  const pendingDecision = (await request(decisionPath + '/user', 'POST', { content: 'Please continue.' })).result;
  const staleDecisionReply = await infer(pendingDecision.room);
  assert.match(browserPrompts.at(-1)[0].content, /QA-STALE-BROWSER-DECISION/);
  const { result: revisedBrowserDecision } = await request(memoryRoute, 'POST', {
    operation: 'revise', id: oldBrowserDecision.id, expectedRevision: oldBrowserDecision.revision,
    changes: { text: 'Use corrected calibration QA-FRESH-BROWSER-DECISION.' }, why: 'Revise during the fixture load.', approved: true
  });
  await request(memoryRoute, 'POST', { operation: 'confirm', id: revisedBrowserDecision.id,
    expectedRevision: revisedBrowserDecision.revision, why: 'Confirm the new fixture decision.', approved: true });
  for (const workspaceContextTag of [staleDecisionReply.workspaceContextTag, undefined]) {
    const denied = await reserveScopedBrowser(pendingDecision.room, pendingDecision.ownerMessageId, workspaceContextTag);
    assert.equal(denied.status, 409, 'a stale or missing decision tag cannot start generation');
    assert.equal((await denied.json()).code, 'BROWSER_TURN_CHANGED');
    const { result } = await request(decisionPath + '/browser', 'POST', { agentId: projectAgent, content: staleDecisionReply.content,
      parentMessageId: pendingDecision.ownerMessageId, workspaceContextTag }, 409);
    assert.equal(result.code, 'BROWSER_TURN_CHANGED');
  }
  const revisedDecisionReply = await infer(pendingDecision.room);
  assert.match(browserPrompts.at(-1)[0].content, /QA-FRESH-BROWSER-DECISION/);
  assert.doesNotMatch(browserPrompts.at(-1)[0].content, /QA-STALE-BROWSER-DECISION/);
  const refreshed = await reserveScopedBrowser(pendingDecision.room, pendingDecision.ownerMessageId, revisedDecisionReply.workspaceContextTag);
  assert.equal(refreshed.status, 200);
  const oldTag = await reserveScopedBrowser(pendingDecision.room, pendingDecision.ownerMessageId, staleDecisionReply.workspaceContextTag);
  assert.equal(oldTag.status, 409, 'refreshing the context must not re-authorize the old prompt');
  const refreshedBody = { agentId: projectAgent, content: revisedDecisionReply.content, replyId: 'qa-current-browser-decision',
    parentMessageId: pendingDecision.ownerMessageId, workspaceContextTag: revisedDecisionReply.workspaceContextTag };
  const concurrentSaves = await Promise.all([
    request(decisionPath + '/browser', 'POST', refreshedBody),
    request(decisionPath + '/browser', 'POST', refreshedBody)
  ]);
  assert.equal(concurrentSaves[0].result.message.id, concurrentSaves[1].result.message.id);
  assert.equal(concurrentSaves.filter(save => save.result.alreadySaved === true).length, 1);
  const skillRoute = `/api/agents/${projectAgent}/skills`;
  const initialSkill = (await request(skillRoute, 'POST', { name: 'Ceramic lens cradle calibration',
    whenToUse: 'When setting the ceramic lens cradle tolerance.',
    procedure: previousProcedure, successCheck: 'Record the measured gap.', why: 'Seed the QA procedure.', approved: true })).result.skill;
  await request(skillRoute, 'POST', { name: 'Brass anchor balancing', whenToUse: 'When balancing brass anchors.',
    procedure: 'Use the QA-OTHER-PROJECT-TOOL.', successCheck: 'The anchor is level.', why: 'Seed a distinct QA procedure.', approved: true });
  await request(`/api/agents/${projectAgent}`, 'PATCH', { model: `provider:${provider.id}:projects` });
  const revisionRoom = (await createBuildRoom({ name: 'QA current record context by Codex',
    memoryProjectId: revisionProject, agentIds: [projectAgent] })).result.room;
  await request(`/api/rooms/${revisionRoom.id}/messages/user`, 'POST', { content: 'How should we check ceramic lens cradle tolerance?' });
  const firstRevisionPrompt = resumePrompts.length;
  await continueProject('revision-baseline', revisionRoom);
  const beforeRevision = resumePrompts[firstRevisionPrompt];
  assert.ok(beforeRevision.includes(previousFact) && beforeRevision.includes(previousProcedure));
  assert.doesNotMatch(beforeRevision, /QA-OTHER-PROJECT-|QA-CURRENT-TOLERANCE|QA-NEW-GAUGE/);

  const { result: correction } = await request(memoryRoute, 'POST', {
    operation: 'revise', id: initialDecision.id, expectedRevision: initialDecision.revision,
    changes: { text: revisedFact }, why: 'Correct the fixture tolerance.', approved: true
  });
  const { result: confirmedCorrection } = await request(memoryRoute, 'POST', {
    operation: 'confirm', id: initialDecision.id, expectedRevision: correction.revision,
    why: 'Confirm the corrected fixture tolerance.', approved: true
  });
  assert.equal(confirmedCorrection.verification, 'owner-confirmed');
  const { result: revisedSkill } = await request(`${skillRoute}/${initialSkill.id}/revise`, 'POST', {
    expectedRevision: initialSkill.revision, changes: { procedure: revisedProcedure },
    why: 'Use the current fixture gauge.', approved: true
  });
  assert.equal(revisedSkill.skill.revision, initialSkill.revision + 1);
  const assertCurrentContext = prompt => {
    assert.equal(prompt.split(revisedFact).length - 1, 1, 'one current memory copy');
    assert.equal(prompt.split(revisedProcedure).length - 1, 1, 'one current skill copy');
    assert.doesNotMatch(prompt, /QA-PREVIOUS-TOLERANCE|QA-OLD-GAUGE|QA-OTHER-PROJECT-/);
  };
  await continueProject('revision-confirmed', revisionRoom);
  assert.equal(resumePrompts.length, firstRevisionPrompt + 2, 'the baseline and current Chat turns each dispatched once');
  const currentChatPrompt = resumePrompts.at(-1);
  assertCurrentContext(currentChatPrompt);
  const currentBrowserAgent = (await request(`/api/agents/${projectAgent}`, 'PATCH', {
    model: browserAgent.model
  })).result.agent;
  const currentCallRoom = (await request('/api/rooms')).result.rooms.find(room => room.id === revisionRoom.id);
  context.selectedAgent = () => currentBrowserAgent;
  context.ensureRoom = async () => currentCallRoom;
  const callCountBeforeRevision = browserPrompts.length;
  await context.sendToAgent('Please continue.');
  assert.equal(browserPrompts.length, callCountBeforeRevision + 1, 'the first Calls turn dispatched once');
  const currentCallPrompt = browserPrompts.at(-1);
  assertCurrentContext(currentCallPrompt[0].content);
  assert.equal(currentCallRoom.messages.at(-1).parentMessageId, currentCallRoom.messages.findLast(message => message.role === 'user').id);

  await request('/api/settings', 'PATCH', { workMode: 'converse' });
  await context.sendToAgent('Please continue.');
  assert.equal(browserPrompts.length, callCountBeforeRevision + 2);
  assertCurrentContext(browserPrompts.at(-1)[0].content);
  const { result: { workMode } } = await request(`/api/rooms/${currentCallRoom.id}/work-mode`, 'PATCH', {
    mode: 'converse', expectedMode: 'build'
  });
  currentCallRoom.workMode = workMode;
  await context.sendToAgent('Please continue.');
  assert.equal(browserPrompts.length, callCountBeforeRevision + 3);
  const conversePrompt = browserPrompts.at(-1)[0].content;
  assert.match(conversePrompt, /Current chat mode: converse/);
  assert.equal(conversePrompt.split(revisedFact).length - 1, 1, 'Converse retains the current project fact as reply context');
  assert.doesNotMatch(conversePrompt, /QA-PREVIOUS-TOLERANCE|QA-(OLD|NEW)-GAUGE|QA-OTHER-PROJECT-/);
  t.diagnostic(`Revised-record Chat prompts: baseline ${promptSize([{ content: beforeRevision }])}; after correction ${promptSize([{ content: currentChatPrompt }])}. First Calls prompt after correction: ${promptSize(currentCallPrompt)}. Fixture calls reported no usage.`);
});
