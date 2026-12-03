import test from 'node:test';
import assert from 'node:assert/strict';
import { codexPoolBaseUrl, runHarnessProcess } from '../lib/harnesses.mjs';

test('workspace-scoped Codex turns use only the opaque loopback workspace route', () => {
  const reference = 'c'.repeat(64);
  assert.equal(codexPoolBaseUrl('http://127.0.0.1:2455', reference), `http://127.0.0.1:2455/_hexigrid/workspaces/${reference}/backend-api/codex`);
  assert.equal(codexPoolBaseUrl('http://127.0.0.1:2455'), 'http://127.0.0.1:2455/backend-api/codex');
  assert.throws(() => codexPoolBaseUrl('http://127.0.0.1:2455', 'business-workspace-id'), /workspace is unavailable/);
  assert.throws(() => codexPoolBaseUrl('https://example.com', reference), /numeric loopback/);
});

test('a Codex LB worker key reaches only the explicitly allowed child environment', async () => {
  const result = await runHarnessProcess(process.execPath, ['-e', 'process.stdout.write(JSON.stringify({worker:process.env.HEXIGRID_WORKER_KEY||null,other:process.env.HEXIGRID_TEST_SECRET||null}))'], {
    extraEnvKeys: ['HEXIGRID_WORKER_KEY'], envOverrides: { HEXIGRID_WORKER_KEY: 'disposable-test-key' }
  });
  assert.deepEqual(JSON.parse(result.stdout), { worker: 'disposable-test-key', other: null });
});

test('worker environment overrides cannot introduce unapproved variable names', async () => {
  await assert.rejects(runHarnessProcess(process.execPath, ['-e', 'process.exit(0)'], {
    envOverrides: { HEXIGRID_TEST_SECRET: 'must-not-pass' }
  }), /environment is invalid/);
});

test('expired harness credentials prompt a new sign-in without exposing tool output', async () => {
  await assert.rejects(
    runHarnessProcess(process.execPath, ['-e', 'console.error("OAuth access token is invalid. private-output-marker"); process.exit(1)']),
    error => /Sign in again/.test(error.message) && !error.message.includes('private-output-marker')
  );
});
