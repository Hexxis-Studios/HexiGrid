import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ollamaOrigin = 'http://127.0.0.1:11434';
const model = process.env.HEXIGRID_ACCEPT_MODEL || 'gemma3:4b';
const qaPrefix = 'QA Desktop agent room by Codex';
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'hexigrid-qa-desktop-room-'));
const results = [];
let port;
let serverProcess;

function record(name, passed, detail = '') {
  results.push({ name, passed, detail });
  process.stdout.write(`${passed ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}\n`);
}

async function findPort() {
  const probe = net.createServer();
  await new Promise((resolve, reject) => probe.listen(0, '127.0.0.1', resolve).once('error', reject));
  const address = probe.address();
  await new Promise((resolve, reject) => probe.close(error => error ? reject(error) : resolve()));
  return address.port;
}

function qaServerEnvironment() {
  const env = {};
  for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  Object.assign(env, {
    HEXIGRID_PORT: String(port),
    HEXIGRID_HOST: '127.0.0.1',
    HEXIGRID_DATA_DIR: dataDir,
    OPENCODE_CLI: 'missing-opencode-for-desktop-room-qa'
  });
  return env;
}

async function startServer() {
  serverProcess = spawn(process.execPath, ['server.mjs'], {
    cwd: root,
    env: qaServerEnvironment(),
    stdio: 'ignore',
    windowsHide: true
  });
  process.stdout.write(`QA isolated HexiGrid server started with PID ${serverProcess.pid}.\n`);
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (serverProcess.exitCode !== null) throw new Error(`Isolated HexiGrid QA server exited with ${serverProcess.exitCode}.`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/bootstrap`, { signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
    } catch { /* Wait for the local-only QA server to start. */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Isolated HexiGrid QA server did not start.');
}

async function stopServer() {
  const child = serverProcess;
  serverProcess = undefined;
  if (!child || child.exitCode !== null) return;
  child.kill();
  const result = await Promise.race([
    once(child, 'exit').then(([code, signal]) => ({ exited: true, code, signal })),
    new Promise(resolve => setTimeout(() => resolve({ exited: false }), 8000))
  ]);
  if (!result.exited) throw new Error(`Task-owned QA server PID ${child.pid} did not exit after termination.`);
  process.stdout.write(`QA isolated HexiGrid server PID ${child.pid} exited (code ${result.code ?? 'null'}, signal ${result.signal ?? 'none'}).\n`);
}

async function request(route, method = 'GET', body) {
  const response = await fetch(`http://127.0.0.1:${port}${route}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(180_000)
  });
  const payload = await response.json().catch(() => ({}));
  return { status: response.status, body: payload };
}

async function createAgent(name, modelId, instructions, specialties = []) {
  const result = await request('/api/agents', 'POST', {
    name,
    accountLabel: 'QA only',
    transport: 'local-opencode',
    model: modelId,
    personality: 'Follow the requested QA role accurately and answer briefly.',
    instructions,
    specialties
  });
  assert.equal(result.status, 201, JSON.stringify(result.body));
  return result.body.agent;
}

async function waitForRoom(roomId) {
  for (let attempt = 0; attempt < 360; attempt += 1) {
    const result = await request('/api/rooms');
    assert.equal(result.status, 200, JSON.stringify(result.body));
    const room = result.body.rooms.find(item => item.id === roomId);
    assert.ok(room, 'QA room must remain present.');
    if (['completed', 'interrupted', 'failed'].includes(room.replyChain?.status)) return room;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error('The local model room turn did not settle within 3 minutes.');
}

async function sendTurn(roomId, agentIds, requestId, content) {
  const accepted = await request(`/api/rooms/${roomId}/turns`, 'POST', { requestId, agentIds, content });
  assert.equal(accepted.status, 202, JSON.stringify(accepted.body));
  return waitForRoom(roomId);
}

try {
  assert.equal(new URL(ollamaOrigin).hostname, '127.0.0.1');
  const localModels = await fetch(`${ollamaOrigin}/api/tags`, { signal: AbortSignal.timeout(5000) });
  assert.equal(localModels.ok, true, 'Start the model service on 127.0.0.1:11434 before running this acceptance.');
  const available = (await localModels.json()).models.map(item => item.name);
  assert.ok(available.includes(model), `Local model ${model} is not available. Choose an installed model with HEXIGRID_ACCEPT_MODEL.`);

  port = await findPort();
  await startServer();
  const providerResult = await request('/api/providers', 'POST', {
    name: `${qaPrefix} local model`,
    baseUrl: `${ollamaOrigin}/v1`,
    models: `${model}\nhexigrid-qa-model-not-installed-by-codex`,
    apiStyle: 'openai-chat',
    maxOutputTokens: 96
  });
  assert.equal(providerResult.status, 201, JSON.stringify(providerResult.body));
  const providerId = providerResult.body.provider.id;
  const modelId = `provider:${providerId}:${model}`;
  const unavailableModelId = `provider:${providerId}:hexigrid-qa-model-not-installed-by-codex`;
  const scout = await createAgent(`${qaPrefix} Handoff Scout`, modelId,
    'For this test, when asked to consult the Reviewer, use the exact HexiGrid handoff block and do not answer the question yourself.');
  const reviewer = await createAgent(`${qaPrefix} Handoff Reviewer`, modelId,
    'For this test, when asked for a short token, return that token exactly without extra words.');

  const handoffRoomResult = await request('/api/rooms', 'POST', { name: `${qaPrefix} Directed conversation` });
  assert.equal(handoffRoomResult.status, 201, JSON.stringify(handoffRoomResult.body));
  const handoffRoom = handoffRoomResult.body.room;
  const handoffTurn = await sendTurn(handoffRoom.id, [scout.id, reviewer.id], `${qaPrefix}-handoff`,
    `This is a local QA conversation. Ask ${reviewer.name} to return the token ORBIT-17 exactly. Do not answer it yourself. End your reply with this exact valid block and no markdown:\n<hexigrid_handoff to="${reviewer.id}">Return exactly ORBIT-17 and nothing else.</hexigrid_handoff>`);
  const handoff = handoffTurn.messages.find(item => item.messageType === 'agent-handoff' && item.handoffFromAgentId === scout.id);
  const handoffAnswer = handoffTurn.messages.find(item => item.role === 'agent' && item.agentId === reviewer.id);
  const twoIdentities = new Set(handoffTurn.messages.filter(item => item.role === 'agent').map(item => item.agentId));
  record('Two agents produced separate saved replies', twoIdentities.has(scout.id) && twoIdentities.has(reviewer.id), 'local model only');
  record('Directed handoff received a reviewer reply', Boolean(handoff && handoff.handoffStatus === 'answered' && handoffAnswer),
    handoff ? `handoff status ${handoff.handoffStatus}` : 'model did not emit the handoff block');

  const quietSpecialist = await createAgent(`${qaPrefix} Quiet Specialist`, modelId,
    'If the room asks about something unrelated to your configured specialty, return exactly [NO_REPLY] with no explanation or other text.',
    ['Plant care']);
  const quietRoomResult = await request('/api/rooms', 'POST', { name: `${qaPrefix} Quiet group participant` });
  assert.equal(quietRoomResult.status, 201, JSON.stringify(quietRoomResult.body));
  const quietRoom = quietRoomResult.body.room;
  const quietTurn = await sendTurn(quietRoom.id, [quietSpecialist.id, reviewer.id], `${qaPrefix}-quiet-participant`,
    `This is a local QA group conversation. The reviewer should return ORBIT-17 exactly. The plant care specialist has no relevant contribution to this model-routing question; follow your profile and the group rule. Do not invent a plant-care answer.`);
  const quietReply = quietTurn.messages.find(item => item.role === 'agent' && item.agentId === quietSpecialist.id);
  const reviewerReply = quietTurn.messages.find(item => item.role === 'agent' && item.agentId === reviewer.id);
  const leakedNoReply = quietTurn.messages.some(item => String(item.content || '').trim() === '[NO_REPLY]');
  record('Irrelevant specialist stayed silent while the other agent replied', !quietReply && Boolean(reviewerReply) && !leakedNoReply,
    `silent transcript entry ${Boolean(quietReply)}; reviewer reply ${Boolean(reviewerReply)}; leaked marker ${leakedNoReply}${quietReply ? `; specialist output: ${String(quietReply.content || '').replace(/\s+/g, ' ').slice(0, 140)}` : ''}`);

  const unavailable = await createAgent(`${qaPrefix} Unavailable Model`, unavailableModelId,
    'This profile intentionally points to a model that is not installed.');
  const outageRoomResult = await request('/api/rooms', 'POST', { name: `${qaPrefix} Failure recovery` });
  assert.equal(outageRoomResult.status, 201, JSON.stringify(outageRoomResult.body));
  const outageRoom = outageRoomResult.body.room;
  const outageTurn = await sendTurn(outageRoom.id, [unavailable.id, reviewer.id], `${qaPrefix}-failure-recovery`,
    'Reply with one short sentence confirming you are the healthy local QA participant.');
  const failedReply = outageTurn.messages.find(item => item.role === 'system' && item.agentId === unavailable.id);
  const recoveredReply = outageTurn.messages.find(item => item.role === 'agent' && item.agentId === reviewer.id);
  record('One model failure did not block another agent', Boolean(failedReply && recoveredReply),
    `failure recorded ${Boolean(failedReply)}; healthy reply saved ${Boolean(recoveredReply)}`);

  const original = handoffTurn.messages.map(({ id, role, agentId, content, messageType, handoffStatus }) =>
    ({ id, role, agentId, content, messageType, handoffStatus }));
  await stopServer();
  await startServer();
  const restoredResult = await request('/api/rooms');
  const restoredRoom = restoredResult.body.rooms.find(item => item.id === handoffRoom.id);
  const restored = restoredRoom?.messages.map(({ id, role, agentId, content, messageType, handoffStatus }) =>
    ({ id, role, agentId, content, messageType, handoffStatus }));
  record('Saved agent conversation and handoff survived app restart', JSON.stringify(restored) === JSON.stringify(original));

  const continued = await sendTurn(handoffRoom.id, [scout.id, reviewer.id], `${qaPrefix}-after-restart`,
    'This is a restart check. Reply with one short sentence as your own profile and do not hand off.');
  const continuedIds = new Set(continued.messages.filter(item => item.role === 'agent').map(item => item.agentId));
  record('Same room accepted new replies after restart', continuedIds.has(scout.id) && continuedIds.has(reviewer.id));
} finally {
  await stopServer();
  const tempRoot = await realpath(os.tmpdir());
  const target = await realpath(dataDir);
  if (!target.startsWith(`${tempRoot}${path.sep}`) || !path.basename(target).startsWith('hexigrid-qa-desktop-room-')) {
    throw new Error('Refusing to remove a QA directory outside its verified task-owned temp path.');
  }
  await rm(target, { recursive: true, force: false });
}

if (results.some(result => !result.passed)) process.exitCode = 1;
else process.stdout.write(`Completed ${results.length} live local desktop acceptance checks. All temporary profile records were removed.\n`);
