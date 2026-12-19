import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createOpenCodeUpdater } from '../lib/opencode-updates.mjs';

test('the OpenCode update uses the official version record and keeps an installed runtime on failure', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'hexigrid-opencode-updater-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const installed = path.join(directory, '2.5.1');
  await mkdir(installed);
  await writeFile(path.join(installed, 'opencode.exe'), '');
  await writeFile(path.join(directory, 'current.json'), JSON.stringify({ version: '2.5.1', checkedAt: 1000 }));
  const urls = [];
  let currentTime = 1000;
  const updater = createOpenCodeUpdater({ directory, platform: 'win32', architecture: 'x64', systemRoot: 'C:/Windows', now: () => currentTime,
    fetchImpl: async url => { urls.push(url); return Response.json({ name: '@opencode/cli-windows-x64', version: '2.5.2',
      dist: { tarball: 'https://different.invalid/binary' } }); } });
  const initial = await updater.ensure();
  assert.equal(initial.version, '2.5.1');
  assert.deepEqual(urls, []);
  currentTime += 25 * 60 * 60_000;
  const [first, second] = await Promise.all([updater.ensure(), updater.ensure()]);
  assert.deepEqual(first, second);
  assert.equal(first.version, '2.5.1');
  assert.match(first.updateError, /could not be verified/);
  assert.deepEqual(urls, ['https://registry.npmjs.org/%40opencode%2Fcli-windows-x64/latest']);
});
