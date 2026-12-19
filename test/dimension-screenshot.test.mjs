import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { workbenchTarget } from '../lib/agent-workbench.mjs';

test('Dimension captures require a saved project and a bounded viewport under the tool execution policy', () => {
  const target = input => workbenchTarget({ tool: 'dimensions.screenshot', input: { project: 'games/runner', ...input } });
  const { capability, grant, risk } = target({});
  assert.deepEqual({ capability, grant, risk }, { capability: 'run_tools', grant: 'dimensions-manage', risk: 'medium' });
  for (const input of [{ project: '../other' }, { agentId: 'another' }, { url: 'file:///' }, { width: 1601 },
    { height: 200 }, { waitMs: -1 }, { waitMs: 2501 }, { width: '640' }]) assert.throws(() => target(input), /Invalid/);
});

test('Chromium renders real saved Dimension scripts and releases the ticket and window', {
  skip: process.env.HEXIGRID_NATIVE_BROWSER_TEST !== '1'
}, async t => {
  const temp = await realpath(tmpdir());
  const profile = await mkdtemp(path.join(temp, 'hexigrid-dimension-native-'));
  const electron = fileURLToPath(new URL(process.platform === 'win32'
    ? '../node_modules/electron/dist/electron.exe' : '../node_modules/electron/dist/electron', import.meta.url));
  const fixture = fileURLToPath(new URL('./fixtures/dimension-preview-native.cjs', import.meta.url));
  try {
    const child = spawn(electron, [fixture], { windowsHide: true, timeout: 20000,
      env: { ...process.env, HEXIGRID_BROWSER_TEST_PROFILE: profile } });
    t.diagnostic(`Node PID ${process.pid}, Electron PID ${child.pid}, disposable profile ${profile}`);
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
    const code = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    assert.equal(code, 0, output);
    assert.match(output, /Verified canvas pixels/, output);
  } finally {
    assert.equal(await realpath(profile), profile);
    assert.equal(path.dirname(profile), temp);
    await rm(profile, { recursive: true, maxRetries: 5, retryDelay: 150 });
  }
});
