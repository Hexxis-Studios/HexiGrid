import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

test('spectrum clock retains fractional frames and discards long gaps', async () => {
  const source = await readFile(new URL('../public/media-visualizer.js', import.meta.url), 'utf8');
  const { prototype } = vm.runInNewContext(source + '\nwindow.HexiGridMediaVisualizer', { window: {} });
  for (const hz of [30, 60, 75, 90, 120, 144, 165, 240]) {
    const clock = Object.create(prototype);
    clock.lastFrameTime = 0;
    let draws = 0;
    for (let i = 0; i < hz * 10; i++) draws += Number(clock.advanceClock(100 + i * 1000 / hz));
    assert.equal(draws, Math.min(hz, 60) * 10, `${hz} Hz`);
    assert.ok(clock.advanceClock(60_000));
    assert.equal(clock.advanceClock(60_005), false);
  }
});

test('real Web Audio spectrum pauses offscreen and resumes only for active playback', {
  skip: process.env.HEXIGRID_NATIVE_BROWSER_TEST !== '1'
}, async t => {
  const temp = await realpath(tmpdir());
  const scratch = await mkdtemp(path.join(temp, 'hexigrid-visualizer-'));
  try {
    const electron = fileURLToPath(new URL(process.platform === 'win32'
      ? '../node_modules/electron/dist/electron.exe' : '../node_modules/electron/dist/electron', import.meta.url));
    const fixture = fileURLToPath(new URL('./fixtures/media-visualizer.cjs', import.meta.url));
    const child = spawn(electron, [fixture], { windowsHide: true,
      env: { ...process.env, HEXIGRID_VISUALIZER_FIXTURE: scratch } });
    t.diagnostic(`Electron PID ${child.pid}, disposable profile ${scratch}`);
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
    const result = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) => resolve({ code, signal }));
    });
    assert.deepEqual(result, { code: 0, signal: null }, output);
    t.diagnostic(output.trim());
  } finally {
    if (path.dirname(await realpath(scratch)) === temp) await rm(scratch, { recursive: true, maxRetries: 5, retryDelay: 150 });
  }
});
