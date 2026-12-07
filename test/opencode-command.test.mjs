import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openCodeCommand, resolveOpenCodeCommand } from '../lib/opencode-command.mjs';
import { executeOpenCode, parseOpenCodeEvents } from '../lib/opencode-runtime.mjs';

test('OpenCode launcher caps captured output and keeps private stderr out of errors', async () => {
  const run = source => executeOpenCode({ command: process.execPath, prefixArgs: ['-e', source, '--'],
    prompt: 'Created by Sol 6.2 (QA)', model: 'qa/model', cwd: process.cwd(), workMode: 'converse', approvalPolicy: 'ask' });
  await assert.rejects(run("process.stderr.write('private diagnostic'); process.exitCode = 1"),
    error => error.message.includes('OpenCode exited') && !error.message.includes('private diagnostic'));
  await assert.rejects(run("process.stdout.write('a'.repeat(2_001_000))"), /too much output/);
});

test('Windows npm launchers resolve to the native OpenCode executable', () => {
  const native = 'C:\\Users\\QA\\AppData\\Roaming\\npm\\node_modules\\opencode-ai\\bin\\opencode.exe';
  for (const extension of ['cmd', 'ps1', 'bat']) {
    assert.deepEqual(openCodeCommand(`C:\\Users\\QA\\AppData\\Roaming\\npm\\opencode.${extension}`, {
      platform: 'win32', exists: (candidate) => candidate === native
    }), { command: native, args: [] });
  }
});

test('unresolvable shell launchers fail with native executable guidance', () => {
  assert.throws(() => openCodeCommand('C:\\QA\\custom.cmd', { platform: 'win32', exists: () => false }), /Set OPENCODE_CLI to opencode.exe/);
  assert.deepEqual(openCodeCommand('/usr/bin/opencode', { platform: 'linux' }), { command: '/usr/bin/opencode', args: [] });
  assert.deepEqual(openCodeCommand('C:\\Program Files\\OpenCode\\opencode.exe', { platform: 'win32' }), { command: 'C:\\Program Files\\OpenCode\\opencode.exe', args: [] });
});

test('OpenCode skips a stale Windows shim and discovers native and PATH installations', () => {
  const appData = 'C:\\Fixture\\Roaming';
  const localData = 'C:\\Fixture\\Local';
  const stale = `${appData}\\npm\\opencode.cmd`;
  const native = `${localData}\\Programs\\opencode\\opencode.exe`;
  const installedOnPath = 'C:\\Fixture Tools\\OpenCode\\opencode.exe';
  const env = { APPDATA: appData, LOCALAPPDATA: localData, PATH: '"C:\\Fixture Tools\\OpenCode"' };
  assert.equal(resolveOpenCodeCommand({ platform: 'win32', env, exists: value => [stale, native].includes(value) }).command, native);
  assert.equal(resolveOpenCodeCommand({ platform: 'win32', env, exists: value => [stale, installedOnPath].includes(value) }).command, installedOnPath);
  assert.throws(() => resolveOpenCodeCommand({ platform: 'win32', env: { ...env, OPENCODE_CLI: stale }, exists: value => value === native }), /native executable/);
});

test('runtime rejects shell execution before any process starts', async () => {
  for (const command of ['cmd.exe', 'C:\\Windows\\System32\\cmd.exe', 'pwsh.exe', 'launch.cmd']) {
    await assert.rejects(executeOpenCode({ command, prompt: 'synthetic', workMode: 'plan', approvalPolicy: 'ask' }), /native executable/);
  }
});

test('an already canceled OpenCode job does not reach command resolution', async () => {
  await assert.rejects(executeOpenCode({
    command: { split() { assert.fail('canceled job inspected the launch command'); } },
    signal: AbortSignal.abort()
  }), { name: 'AbortError', message: 'The agent run was stopped.' });
});

test('native process receives the entire prompt on stdin without placing it in arguments', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'hexigrid-prompt-'));
  try {
    const fixture = path.join(directory, 'echo.mjs');
    await writeFile(fixture, `let p='';process.stdin.setEncoding('utf8');process.stdin.on('data',x=>p+=x);process.stdin.on('end',()=>{if(process.argv.includes(p))process.exit(2);console.log(JSON.stringify({type:'text',part:{text:p}}));});`);
    const prompt = 'Synthetic identity\n\nCurrent task: 2 + 2?\nLiteral "quotes", & | < > %PATH% ^ and Serenity 🌸';
    const reply = await executeOpenCode({ command: process.execPath, prefixArgs: [fixture], prompt, cwd: directory, model: 'synthetic/echo', workMode: 'plan', approvalPolicy: 'ask' });
    assert.equal(reply.content, prompt);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('structured provider failures are actionable without exposing private diagnostics', () => {
  const raw = JSON.stringify({ type: 'error', error: { name: 'APIError', data: {
    message: "OpenCode's free tier can only be used from within OpenCode",
    responseHeaders: { authorization: 'private-fixture-token' }, metadata: { url: 'https://private.invalid' }
  } } });
  const reply = parseOpenCodeEvents(raw);
  assert.match(reply.errorMessage, /another available free or local/);
  assert.doesNotMatch(JSON.stringify(reply), /private-fixture-token|private.invalid/);
  assert.match(parseOpenCodeEvents(JSON.stringify({ type: 'error', error: { data: { message: 'private-fixture-token' } } })).errorMessage, /Check the selected AI connection/);
  const unauthorized = parseOpenCodeEvents(JSON.stringify({ type: 'error', error: { data: { statusCode: 401, message: 'private-fixture-token' } } })).errorMessage;
  assert.match(unauthorized, /Sign in again through OpenCode/);
  assert.doesNotMatch(unauthorized, /private-fixture-token/);
  const unsupported = parseOpenCodeEvents(JSON.stringify({ type: 'error', error: { data: {
    message: 'registry.ollama.ai/library/gemma3:4b does not support tools',
    metadata: { url: 'http://127.0.0.1:11434/v1/chat/completions' }
  } } }));
  assert.match(unsupported.errorMessage, /tool-capable model in Connections/);
  assert.doesNotMatch(unsupported.errorMessage, /ollama|gemma3|127\.0\.0\.1/);
});
