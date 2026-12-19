import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import updater from '../desktop/app-update.cjs';

const { createAppUpdate, selectUpdate } = updater;
const releaseUrl = 'https://github.com/Hexxis-Studios/HexiGrid-Downloads/releases';
const bytes = Buffer.from('installer bytes for checksum verification');
const checksum = createHash('sha256').update(bytes).digest('hex');

function release(version, properties = {}) {
  const tag_name = `v${version}`;
  const name = `HexiGrid-Setup-${version}-x64.exe`;
  return { draft: false, prerelease: true, tag_name, assets: [
    { name, state: 'uploaded', browser_download_url: `${releaseUrl}/download/${tag_name}/${name}`, size: bytes.length, digest: `sha256:${checksum}` }
  ], ...properties };
}

test('Windows updater finds public alpha releases and offers no downgrade', () => {
  assert.equal(selectUpdate([release('0.1.2'), release('0.1.10'), release('1.0.0', { draft: true })], '0.1.1').version, '0.1.10');
  assert.equal(selectUpdate([release('0.1.0')], '0.1.1'), null);
  const bad = release('0.1.2');
  bad.assets[0].browser_download_url = 'https://example.com/setup.exe';
  assert.throws(() => selectUpdate([bad], '0.1.1'), /verified Windows installer/);
});

test('Windows updater verifies the actual bytes before launch and cleans failed downloads', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'hexigrid-update-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let response = new Response(Buffer.alloc(bytes.length));
  let launched = false;
  let launchError = true;
  const apply = createAppUpdate({ currentVersion: '0.1.1', directory,
    fetch: async url => String(url).startsWith('https://api.github.com/') ? Response.json([release('0.1.2')]) : response,
    launch: async (installer, sha256) => {
      assert.deepEqual(await readFile(installer), bytes);
      assert.equal(sha256, checksum);
      if (launchError) throw new Error('Could not start Windows updater');
      launched = true;
    }
  });
  await assert.rejects(apply('install'), /Check for updates/);
  assert.deepEqual(await apply('check'), { currentVersion: '0.1.1', availableVersion: '0.1.2' });
  await assert.rejects(apply('install', async () => assert.fail('Authorization follows checksum verification.')), /checksum/);
  assert.deepEqual(await readdir(directory), []);
  assert.equal(launched, false);
  response = new Response(bytes);
  await assert.rejects(apply('install', async () => {}), /Could not start Windows updater/);
  launchError = false;
  response = new Response(bytes);
  let authorized = false;
  assert.deepEqual(await apply('install', async () => { authorized = true; }), { installing: true });
  assert.equal(authorized, true);
  assert.equal(launched, true);
  await assert.rejects(apply('check'), /already in progress/);
});
