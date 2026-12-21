import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { harnessLoginChallenge } from '../lib/harness-login.mjs';

test('OpenCode login only publishes the native Console device authorization', () => {
  const url = 'https://opencode.ai/console/device?user_code=ABCD-EFGH&client_id=opencode-cli';
  assert.deepEqual(harnessLoginChallenge('opencode', `Visit ${url}\n`), { url, code: 'ABCD-EFGH' });
  assert.equal(harnessLoginChallenge('opencode', `Visit ${url}&device_code=private-value\n`), null);
  assert.equal(harnessLoginChallenge('opencode', `Visit ${url.replace('opencode.ai', 'opencode.ai.invalid')}\n`), null);
});
import { runHarnessProcess, parseClaudeOutput, selectCodexDefaultModel } from '../lib/harnesses.mjs';

test('captured harness output remains bounded', async () => {
  const result = await runHarnessProcess(process.execPath, ['-e', 'process.stdout.write("x".repeat(2100000)); process.stderr.write("y".repeat(30000))']);
  assert.equal(result.stdout.length, 2000000);
  assert.equal(result.stderr.length, 20000);
});


test('Codex default uses advertised Luna unless an explicit available override is set', () => {
  const models = [{ id: 'gpt-5.6-terra' }, { id: 'gpt-6-luna' }];
  assert.equal(selectCodexDefaultModel(models, '').id, 'gpt-6-luna');
  assert.equal(selectCodexDefaultModel(models, 'gpt-5.6-terra').id, 'gpt-5.6-terra');
  assert.equal(selectCodexDefaultModel(models, 'unavailable'), null);
  assert.equal(selectCodexDefaultModel([{ id: 'other' }], ''), null);
});

test('Claude structured sign-in errors give actionable guidance without exposing provider output', () => {
  for (const result of ['Invalid OAuth token: private-fixture', 'Authentication failed: private-fixture', 'Credential expired: private-fixture']) {
    assert.throws(() => parseClaudeOutput(JSON.stringify({ is_error: true, result })), error =>
      error.code === 'HARNESS_AUTH_REQUIRED' && /sign in again/i.test(error.message) && !error.message.includes('private-fixture'));
  }
  assert.throws(() => parseClaudeOutput(JSON.stringify({ is_error: true, result: 'other private-fixture' })), error => /reported an error/.test(error.message) && !error.message.includes('private-fixture'));
});

test('only complete, provider-owned sign-in links are exposed', () => {
  const challenge = harnessLoginChallenge('grok', 'Open:\nhttps://accounts.x.ai/oauth2/device?user_code=TEST-1234\nWaiting');
  assert.deepEqual(challenge, { url: 'https://accounts.x.ai/oauth2/device?user_code=TEST-1234', code: 'TEST-1234' });
  assert.equal(harnessLoginChallenge('grok', 'https://accounts.x.ai/oauth2/device?user_code=TEST-1234'), null, 'a partial output chunk is not used');
  assert.equal(harnessLoginChallenge('grok', 'https://accounts.x.ai.evil.test/oauth2/device?user_code=TEST-1234\n'), null);
  assert.equal(harnessLoginChallenge('grok', 'https://accounts.x.ai/unrelated?user_code=TEST-1234\n'), null);
  assert.equal(harnessLoginChallenge('grok', 'http://accounts.x.ai/oauth2/device?user_code=TEST-1234\n'), null);
  assert.equal(harnessLoginChallenge('claude-code', 'https://claude.ai/oauth/authorize?state=fixture\n').url, 'https://claude.ai/oauth/authorize?state=fixture');
});

test('login captures stderr and finishes when the CLI exits even if a child inherited its pipes', async t => {
  let nestedPid;
  t.after(() => { if (nestedPid) { try { process.kill(nestedPid); } catch {} } });
  const source = `const { spawn } = require('node:child_process');
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 12000)'], { stdio: 'inherit', windowsHide: true, detached: true });
    require('node:fs').writeSync(1, String(child.pid) + '\\n');
    require('node:fs').writeSync(2, 'fixture login link\\n');
    child.unref();`;
  let stdout = '', stderr = '';
  await runHarnessProcess(process.execPath, ['-e', source], {
    timeoutMs: 3000, finishOnExit: true,
    onStdout: text => { stdout += text; nestedPid = Number(stdout.trim()) || nestedPid; },
    onStderr: text => { stderr += text; }
  });
  assert.ok(nestedPid > 0);
  assert.match(stderr, /fixture login link/);
  try { process.kill(nestedPid); } catch (error) { if (error.code !== 'ESRCH') throw error; nestedPid = undefined; }
  for (let attempt = 0; attempt < 40; attempt++) {
    if (!nestedPid) break;
    try { process.kill(nestedPid, 0); } catch { nestedPid = undefined; break; }
    await delay(50);
  }
  assert.equal(nestedPid, undefined, 'the task-owned test child should exit');
});
