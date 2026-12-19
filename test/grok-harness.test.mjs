import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { detectHarnesses, discoverGrokModels, executeTextHarness } from '../lib/harnesses.mjs';

const compiler = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');

test('Grok and Claude connections deliver replies through an isolated room', { skip: process.platform !== 'win32' || !existsSync(compiler) }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'hexigrid-grok-test-'));
  const originalCommand = process.env.GROK_CLI;
  let server;
  t.after(async () => {
    if (server && server.exitCode === null && server.signalCode === null) {
      const exited = once(server, 'exit');
      server.kill();
      await exited;
    }
    if (originalCommand === undefined) delete process.env.GROK_CLI;
    else process.env.GROK_CLI = originalCommand;
    await rm(directory, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  });
  const source = path.join(directory, 'fixture.cs');
  const executable = path.join(directory, 'fixture.exe');
  await writeFile(source, `using System;
using System.IO;
class Fixture {
  static void Main(string[] args) {
    string marker = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "signed-in");
    if (args.Length > 0 && args[0] == "--version") { Console.WriteLine("grok fixture"); return; }
    if (args.Length > 1 && args[0] == "auth" && args[1] == "status") { Console.WriteLine("{\\\"loggedIn\\\":true}"); return; }
    if (Array.IndexOf(args, "--print") >= 0) {
      if (Array.Exists(args, arg => arg.Contains("claude fixture"))) Environment.Exit(2);
      string input = Console.In.ReadToEnd();
      if (input.Contains("long context:") && (!input.Contains("& shell characters") || !input.EndsWith(new string('x', 40000)))) Environment.Exit(3);
      if (input.Contains("claude fixture error")) { Console.WriteLine("{\\\"is_error\\\":true,\\\"result\\\":\\\"private provider error\\\"}"); return; }
      if (input.Contains("claude fixture prompt")) { Console.WriteLine("{\\\"result\\\":\\\"claude fixture reply\\\"}"); return; }
    }
    if (args.Length > 0 && args[0] == "exec") {
      string input = Console.In.ReadToEnd();
      if (input.Contains("long context:") && (!input.Contains("& shell characters") || !input.EndsWith(new string('x', 40000)))) Environment.Exit(3);
      if (Array.IndexOf(args, "-") >= 0 && !Array.Exists(args, arg => arg.Contains("codex fixture prompt")) && input.Contains("codex fixture prompt")) {
        Console.WriteLine("{\\\"type\\\":\\\"item.completed\\\",\\\"item\\\":{\\\"type\\\":\\\"agent_message\\\",\\\"text\\\":\\\"codex fixture reply\\\"}}"); return;
      }
    }
    if (Array.IndexOf(args, "login") >= 0 && Array.IndexOf(args, "--device-auth") >= 0) { Console.Error.WriteLine("https://accounts.x.ai/oauth2/device?user_code=TEST-1234"); System.Threading.Thread.Sleep(800); File.WriteAllText(marker, "fixture"); return; }
    if (Array.IndexOf(args, "agent") >= 0 && Array.IndexOf(args, "--no-auto-update") >= 0) {
      Console.ReadLine();
      if (!File.Exists(marker)) { Console.WriteLine("{\\\"jsonrpc\\\":\\\"2.0\\\",\\\"id\\\":1,\\\"result\\\":{\\\"_meta\\\":{\\\"defaultAuthMethodId\\\":null}}}"); return; }
      Console.WriteLine("{\\"jsonrpc\\":\\"2.0\\",\\"id\\":1,\\"result\\":{\\"_meta\\":{\\"defaultAuthMethodId\\":\\"cached_token\\",\\"modelState\\":{\\"currentModelId\\":\\"grok-test\\",\\"availableModels\\":[{\\"modelId\\":\\"grok-test\\",\\"name\\":\\"Test model\\",\\"_meta\\":{\\"supportsReasoningEffort\\":true,\\"reasoningEffort\\":\\"high\\",\\"reasoningEfforts\\":[{\\"id\\":\\"high\\",\\"value\\":\\"high\\",\\"label\\":\\"High\\",\\"description\\":\\"Thorough\\",\\"default\\":true},{\\"id\\":\\"low\\",\\"value\\":\\"low\\",\\"label\\":\\"Low\\",\\"description\\":\\"Faster\\",\\"default\\":false}]}}]}}}}");
      return;
    }
    if (Array.IndexOf(args, "-p") >= 0 && Array.IndexOf(args, "-") >= 0) {
      string input = Console.In.ReadToEnd();
      if (Array.Exists(args, arg => arg.Contains("fixture prompt"))) Environment.Exit(4);
      if (input.Contains("long context:") && (!input.Contains("& shell characters") || !input.EndsWith(new string('x', 40000)))) Environment.Exit(3);
      int effortIndex = Array.IndexOf(args, "--reasoning-effort");
      string effort = effortIndex >= 0 && effortIndex + 1 < args.Length ? args[effortIndex + 1] : "default";
      if (Array.IndexOf(args, "--model") >= 0 && Array.IndexOf(args, "grok-test") >= 0 && input.Contains("fixture prompt") && Array.IndexOf(args, "MCPTool") >= 0 && Array.IndexOf(args, "search_tool,use_tool") >= 0 && Array.IndexOf(args, "--no-auto-update") >= 0) { Console.WriteLine("fixture reply " + effort); return; }
    }
    Environment.Exit(1);
  }
}`);
  const compilation = spawnSync(compiler, ['/nologo', `/out:${executable}`, source], { windowsHide: true, encoding: 'utf8' });
  assert.equal(compilation.status, 0, compilation.stderr || compilation.stdout);
  process.env.GROK_CLI = executable;
  const marker = path.join(directory, 'signed-in');
  await writeFile(marker, 'fixture');
  const status = (await detectHarnesses()).find(item => item.id === 'grok');
  assert.equal(status.installed, true);
  assert.equal(status.authenticated, true);
  assert.deepEqual(await discoverGrokModels(), [{ id: 'grok-test', label: 'Test model', isCurrent: true, defaultReasoningEffort: 'high', supportedReasoningEfforts: [
    { reasoningEffort: 'high', label: 'High', description: 'Thorough' }, { reasoningEffort: 'low', label: 'Low', description: 'Faster' }
  ] }]);
  const reply = await executeTextHarness({ id: 'grok', prompt: 'fixture prompt', model: 'grok-test', reasoningEffort: 'high' });
  assert.equal(reply.content, 'fixture reply high');
  assert.equal((await executeTextHarness({ id: 'grok', prompt: 'fixture prompt\nquotes, & shell characters, and long context: ' + 'x'.repeat(40000), model: 'grok-test', reasoningEffort: 'low' })).content, 'fixture reply low');
  const originalClaude = process.env.CLAUDE_CLI;
  const originalCodex = process.env.CODEX_CLI;
  process.env.CLAUDE_CLI = executable;
  process.env.CODEX_CLI = executable;
  try {
    const suffix = '\nquotes, & shell characters, and long context: ' + 'x'.repeat(40000);
    assert.equal((await executeTextHarness({ id: 'claude-code', prompt: 'claude fixture prompt' + suffix })).content, 'claude fixture reply');
    assert.equal((await executeTextHarness({ id: 'codex', prompt: 'codex fixture prompt' + suffix })).content, 'codex fixture reply');
  } finally {
    if (originalClaude === undefined) delete process.env.CLAUDE_CLI; else process.env.CLAUDE_CLI = originalClaude;
    if (originalCodex === undefined) delete process.env.CODEX_CLI; else process.env.CODEX_CLI = originalCodex;
  }
  await rm(marker);

  const reservation = net.createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const missing = path.join(directory, 'missing');
  server = spawn(process.execPath, ['server.mjs'], {
    cwd: path.resolve(import.meta.dirname, '..'), windowsHide: true, stdio: 'ignore',
    env: { ...process.env, HEXIGRID_PORT: String(port), HEXIGRID_DATA_DIR: path.join(directory, 'data'), OPENCODE_CLI: missing, CODEX_CLI: missing, CLAUDE_CLI: executable }
  });
  t.diagnostic(`Disposable Grok fixture on port ${port}, server PID ${server.pid}`);
  let cookie = '';
  async function request(route, method = 'GET', body) {
    const response = await fetch(`http://127.0.0.1:${port}${route}`, {
      method, headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const result = await response.json();
    assert.ok(response.ok, JSON.stringify({ route, status: response.status, result }));
    return { result, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }
  let ready = false;
  for (let attempt = 0; attempt < 100 && !ready; attempt++) {
    try { await request('/api/bootstrap'); ready = true; } catch { await delay(60); }
  }
  assert.ok(ready, 'Fixture server did not start');
  cookie = (await request('/api/auth/setup', 'POST', { password: 'public-disposable-QA-fixture-only' })).cookie;
  const unauthorized = await fetch(`http://127.0.0.1:${port}/api/harnesses/grok/login`, { method: 'POST' });
  assert.ok([401, 403].includes(unauthorized.status));
  const unauthorizedProgress = await fetch(`http://127.0.0.1:${port}/api/harnesses/grok/login`);
  assert.ok([401, 403].includes(unauthorizedProgress.status));
  assert.equal(existsSync(marker), false);
  await request('/api/settings', 'PATCH', { workMode: 'build', approvalPolicy: 'full', modelPolicy: 'all-models' });
  assert.equal((await request('/api/harnesses')).result.harnesses.find(item => item.id === 'grok').authenticated, false);
  const abort = new AbortController();
  const canceled = fetch(`http://127.0.0.1:${port}/api/harnesses/grok/login`, { method: 'POST', headers: { cookie }, signal: abort.signal })
    .then(() => false, error => error.name === 'AbortError');
  let canceledProgress;
  for (let attempt = 0; attempt < 30; attempt++) {
    canceledProgress = (await request('/api/harnesses/grok/login')).result;
    if (canceledProgress.url) break;
    await delay(50);
  }
  assert.ok(canceledProgress.url);
  abort.abort();
  assert.equal(await canceled, true);
  for (let attempt = 0; attempt < 30; attempt++) {
    canceledProgress = (await request('/api/harnesses/grok/login')).result;
    if (!canceledProgress.active) break;
    await delay(50);
  }
  assert.equal(canceledProgress.active, false, 'canceling the request ends the active login');
  await delay(900);
  assert.equal(existsSync(marker), false, 'the canceled CLI did not complete sign-in later');
  const initialLoginRequest = request('/api/harnesses/grok/login', 'POST');
  let progress;
  for (let attempt = 0; attempt < 30; attempt++) {
    progress = (await request('/api/harnesses/grok/login')).result;
    if (progress.url) break;
    await delay(50);
  }
  assert.equal(progress.url, 'https://accounts.x.ai/oauth2/device?user_code=TEST-1234');
  assert.equal(progress.code, 'TEST-1234');
  const initialLogin = (await initialLoginRequest).result;
  assert.equal(initialLogin.ok, true);
  assert.equal((await request('/api/harnesses/grok/login')).result.active, false);
  assert.equal((await request('/api/harnesses')).result.harnesses.find(item => item.id === 'grok').authenticated, true);
  const disconnect = await fetch(`http://127.0.0.1:${port}/api/harnesses/grok`, { method: 'DELETE', headers: { cookie } });
  assert.equal(disconnect.status, 404);
  const staleConnect = await fetch(`http://127.0.0.1:${port}/api/harnesses/grok`, {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ connectionVersion: initialLogin.connectionVersion })
  });
  assert.equal(staleConnect.status, 409);
  const login = (await request('/api/harnesses/grok/login', 'POST')).result;
  const connected = (await request('/api/harnesses/grok', 'POST', { connectionVersion: login.connectionVersion })).result;
  const connectedModel = connected.models.find(model => model.id === 'harness:grok:model:grok-test');
  assert.deepEqual(connectedModel.supportedReasoningEfforts.map(choice => choice.reasoningEffort), ['high', 'low']);
  const agent = (await request('/api/agents', 'POST', { name: 'QA Grok agent by Codex', transport: 'local-opencode', model: 'harness:grok:model:grok-test', learnFromConversations: false })).result.agent;
  assert.equal(agent.modelReasoningEffort, 'high');
  const updated = (await request(`/api/agents/${agent.id}`, 'PATCH', { modelReasoningEffort: 'low' })).result.agent;
  assert.equal(updated.modelReasoningEffort, 'low');
  const rejected = await fetch(`http://127.0.0.1:${port}/api/agents/${agent.id}`, { method: 'PATCH', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ modelReasoningEffort: 'unsupported' }) });
  assert.equal(rejected.status, 400);
  const room = (await request('/api/rooms', 'POST', { name: 'QA Grok chat by Codex', agentIds: [agent.id] })).result.room;
  await request(`/api/rooms/${room.id}/turns`, 'POST', { content: 'fixture prompt', requestId: 'qa-grok-turn', agentIds: [agent.id] });
  let messages = [];
  for (let attempt = 0; attempt < 100; attempt++) {
    messages = (await request('/api/rooms')).result.rooms.find(item => item.id === room.id).messages;
    if (messages.some(message => message.content === 'fixture reply low')) break;
    await delay(100);
  }
  assert.ok(messages.some(message => message.content === 'fixture reply low'), 'The room did not receive the Grok CLI reply with the saved thinking level');
  const claudeConnection = (await request('/api/harnesses/claude-code', 'POST')).result;
  assert.ok(claudeConnection.models.some(model => model.id === 'harness:claude-code:default'));
  const priorClaude = process.env.CLAUDE_CLI;
  process.env.CLAUDE_CLI = executable;
  try {
    await assert.rejects(executeTextHarness({ id: 'claude-code', prompt: 'claude fixture error' }), /Claude Code reported an error/);
  } finally {
    if (priorClaude === undefined) delete process.env.CLAUDE_CLI;
    else process.env.CLAUDE_CLI = priorClaude;
  }
  const claudeAgent = (await request('/api/agents', 'POST', { name: 'QA Claude agent by Codex', transport: 'local-opencode', model: 'harness:claude-code:default', learnFromConversations: false })).result.agent;
  const claudeRoom = (await request('/api/rooms', 'POST', { name: 'QA Claude chat by Codex', agentIds: [claudeAgent.id] })).result.room;
  await request(`/api/rooms/${claudeRoom.id}/turns`, 'POST', { content: 'claude fixture prompt', requestId: 'qa-claude-turn', agentIds: [claudeAgent.id] });
  let claudeMessages = [];
  for (let attempt = 0; attempt < 100; attempt++) {
    claudeMessages = (await request('/api/rooms')).result.rooms.find(item => item.id === claudeRoom.id).messages;
    if (claudeMessages.some(message => message.content === 'claude fixture reply')) break;
    await delay(100);
  }
  assert.ok(claudeMessages.some(message => message.content === 'claude fixture reply'), 'The room did not receive the Claude CLI reply');
});
