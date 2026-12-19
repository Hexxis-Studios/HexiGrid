import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

const source = await readFile(new URL('../android-computers.js', import.meta.url), 'utf8');
const pc = { id: 'pc', name: 'Computer', url: 'https://pc.tailnet.ts.net/' };

function launcher() {
  const window = new EventTarget();
  runInNewContext(source, { window, document: null, URL });
  const sync = computers => window.dispatchEvent(new CustomEvent('hexigrid:workspace-computers', { detail: { computers } }));
  return { api: window.HexiGridAndroidComputers, sync };
}

test('a synced computer is available without write access to phone storage and disappears at sign-out', async () => {
  const { api, sync } = launcher();
  await assert.rejects(api.open(pc.url), /not in your workspace/);
  sync([pc]);
  assert.equal(api.list()[0].url, pc.url);
  // Without the Android bridge, valid shortcuts stop before the browser handoff.
  await assert.rejects(api.open(pc.url, { virtualMachines: true }), /browser opening is unavailable/);
  sync([]);
  assert.equal(api.list().length, 0);
  await assert.rejects(api.open(pc.url, { virtualMachines: true }), /not in your workspace/);
});

test('host marker comes from the current encrypted directory only', () => {
  const { api, sync } = launcher();
  sync([{ ...pc, host: true, extra: 'ignored' }]);
  assert.deepEqual({ ...api.list()[0] }, { name: pc.name, url: pc.url, host: true });
  sync([{ ...pc, host: 'true' }]);
  assert.equal(api.list()[0].host, undefined);
  sync([]);
  assert.equal(api.list().length, 0);
});

test('directory updates replace stale addresses, return only names and roots and deduplicate origins', async () => {
  const { api, sync } = launcher();
  sync([pc, { ...pc, url: 'https://PC.tailnet.ts.net:443', other: 'excluded' }]);
  assert.equal(api.list().length, 1);
  assert.deepEqual({ ...api.list()[0] }, { name: pc.name, url: pc.url });
  api.list()[0].url = 'https://unlisted.example/';
  await assert.rejects(api.open('https://unlisted.example/'), /not in your workspace/);
  sync([{ ...pc, url: 'https://replacement.tailnet.ts.net/' }]);
  await assert.rejects(api.open(pc.url), /not in your workspace/);
  assert.equal(api.list()[0].url, 'https://replacement.tailnet.ts.net/');
  sync(null);
  assert.equal(api.list().length, 0);
});

test('reject unsafe bookmarks and omit malformed directory records without losing valid entries', () => {
  const { api, sync } = launcher();
  const invalid = [
    'http://pc/', 'https://user@pc/', 'https://pc/?pair=123', 'https://pc/#', 'https://pc/?',
    'https://pc/pair/..', 'https://pc/%2e', 'https://pc/extra', 'https://pc:0/', 'https://localhost./',
    'https://127.12.3.4/', 'https://127.1/', 'https://[::]/', 'https://[::1]/', 'https://[::ffff:127.0.0.1]/'
  ];
  for (const url of invalid) assert.throws(() => api.normalizeAddress(url), /HTTPS/, url);
  sync([null, ...invalid.map(url => ({ ...pc, url })), { ...pc, id: '', url: 'https://missing-id.example/' }, pc]);
  assert.equal(api.list().length, 1);
  assert.equal(api.list()[0].url, pc.url);
  assert.equal(api.normalizeAddress('https://192.168.1.4:8443'), 'https://192.168.1.4:8443/');
});
