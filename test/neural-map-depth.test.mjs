import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, realpath, rm } from 'node:fs/promises';
import vm from 'node:vm';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { isGuestShellAsset } from '../lib/static-assets.mjs';

test('the Neural Map loads its particle layer before the renderer, including offline', async () => {
  const [page, policy] = await Promise.all(['neural-map-core/index.html','pwa-policy.js']
    .map(file => readFile(new URL('../public/' + file, import.meta.url), 'utf8')));
  const layer = 'js/particle-layer.js';
  assert.ok(page.includes(layer) && page.indexOf(layer) < page.indexOf('js/slime-render.js'));
  assert.ok(isGuestShellAsset('/neural-map-core/' + layer));
  assert.ok(policy.includes('/neural-map-core/' + layer));
});

test('real Electron canvas draws all Neural Map forms, reuses buffers and clears stale names', {
  skip: process.env.HEXIGRID_NATIVE_BROWSER_TEST !== '1'
}, async t => {
  const temp = await realpath(tmpdir());
  const scratch = await mkdtemp(path.join(temp, 'hexigrid-map-shapes-'));
  const binary = process.platform === 'win32' ? 'electron.exe' : process.platform === 'darwin' ? 'Electron.app/Contents/MacOS/Electron' : 'electron';
  const electron = fileURLToPath(new URL('../node_modules/electron/dist/' + binary, import.meta.url));
  const fixture = fileURLToPath(new URL('./fixtures/neural-map-shapes.cjs', import.meta.url));
  try {
    const runner = promisify(execFile)(electron, [fixture], { windowsHide:true,
      env: { ...process.env, HEXIGRID_MAP_FIXTURE: scratch }, timeout: 40000 });
    t.diagnostic('Electron PID ' + runner.child.pid + ', disposable profile ' + scratch);
    const { stdout } = await runner;
    assert.match(stdout, /All 70 shapes and both display names/);
    t.diagnostic(stdout.trim());
  } finally {
    if (path.dirname(await realpath(scratch)) === temp) await rm(scratch, { recursive: true, maxRetries: 5, retryDelay: 150 });
  }
});

test('Neural Map preserves exact depth and tie order across frames and concentrated shapes', async () => {
  const source = await readFile(new URL('../public/neural-map-core/js/slime-render.js', import.meta.url), 'utf8');
  const { orderByDepth } = vm.runInNewContext(source + '\nSlimeRenderer');
  const ordered = [];
  const offsets = new Uint32Array(4096);
  const check = depths => {
    const visible = depths.map(d => ({ projection: { d } }));
    const expected = visible.slice().sort((a, b) => a.projection.d - b.projection.d);
    orderByDepth(visible, ordered, offsets, Math.min(...depths), Math.max(...depths));
    assert.equal(ordered.length, expected.length);
    for (let i = 0; i < ordered.length; i++) assert.equal(ordered[i], expected[i]);
  };
  check(Array.from({ length: 9600 }, (_, i) => 0.5 + 0.1 * Math.sin(i * 1.731)));
  // Nearly coplanar cells in reverse order force the bounded sort fallback.
  check([1, ...Array.from({ length: 9600 }, (_, i) => 0.5 - Math.floor(i / 2) * 1e-10)]);
  check([0.5, 0.5, 0.5]);
  check([]);
  check([0.5]);
  check([0.5 + Number.EPSILON, 0.5, 0.5, 0.4, 0.5 + Number.EPSILON]);
});
