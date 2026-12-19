import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { createServer } from 'node:net';
import path from 'node:path';
import { createDesktopHost } from '../desktop/host.cjs';
import { assertHostOwner } from '../lib/host-owner.mjs';
import { availablePort, initializeOwner, savedHost, serviceUnit } from '../scripts/workspace-host.mjs';

test('unattended startup requires locally configured encrypted state and a loopback listener', () => {
  const ready = { state: { settings: { auth: { configured: true, googleSubject: 'owner' } } },
    stateStore: { loadedPlaintext: false }, startupReadOnly: false, networkEnabled: false };
  assert.doesNotThrow(() => assertHostOwner(ready));
  for (const patch of [{ state: {} }, { startupReadOnly: true }, { stateStore: { loadedPlaintext: true } },
    { networkEnabled: true }, { state: { settings: { auth: { configured: true } } } }]) {
    assert.throws(() => assertHostOwner({ ...ready, ...patch }), /owner/);
  }
});

test('Linux host starts the same engine and keeps the saved port and private workspace', () => {
  const paths = { executable: '/opt/HexiGrid/resources/runtime/bin/node',
    engine: '/opt/HexiGrid/resources/engine/server.mjs', data: '/home/person A/50%/workspace', port: 4320 };
  const text = serviceUnit(paths);
  assert.match(text, /HEXIGRID_REQUIRE_OWNER=1 HEXIGRID_HOST=127.0.0.1 HEXIGRID_PORT=4320/);
  assert.match(text, /Environment="HEXIGRID_DATA_DIR=\/home\/person A\/50%%\/workspace"/);
  assert.match(text, /Restart=on-failure/);
  assert.ok(text.includes('ExecStart="' + paths.executable + '" "' + paths.engine + '"'));
  assert.throws(() => serviceUnit({ ...paths, port: 0 }));
  assert.throws(() => serviceUnit({ ...paths, engine: '/usr/bin/node\nExecStart=/tmp/other' }));
  assert.throws(() => serviceUnit({ ...paths, data: '/home/owner\nEnvironment=HEXIGRID_HOST=0.0.0.0' }));
  assert.throws(() => serviceUnit({ ...paths, port: 65536 }));
  assert.throws(() => serviceUnit({ ...paths, port: 443 }));
  assert.throws(() => savedHost(text.replace('Managed by HexiGrid', 'Another project')));
  assert.throws(() => savedHost(text.replace('127.0.0.1', '0.0.0.0')));
  assert.throws(() => savedHost(text.replace('HEXIGRID_REQUIRE_OWNER=1', 'HEXIGRID_REQUIRE_OWNER=0')));
  const data = '/home/owner A/%x$HOME/"my workspace"';
  assert.deepEqual(savedHost(serviceUnit({ ...paths, data })), { data, port: paths.port });
});

test('workspace setup never reassigns an occupied loopback port', async t => {
  const listener = createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  t.after(() => new Promise(resolve => listener.close(resolve)));
  const { port } = listener.address();
  await assert.rejects(availablePort(port), /unavailable/);
  assert.equal(listener.address().port, port);
});

test('owner initialization refuses short passcodes and existing content before starting the engine', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'hg-host-refuse-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await assert.rejects(initializeOwner(directory, ''), /10 characters/);
  const nested = await mkdtemp(path.join(directory, 'preserve-'));
  await assert.rejects(initializeOwner(directory, 'public-disposable-QA-fixture-only'), /empty workspace/);
  assert.ok((await stat(nested)).isDirectory());
});

test('desktop preferences survive reopening and roll back login state and power requests on failures', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'hg-host-pref-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let login = false, fail = false;
  const active = new Set();
  const options = { directory, readLogin: async () => login, writeLogin: async next => {
    login = next;
    if (fail && next) throw new Error('Cannot enable');
  }, powerSaveBlocker: {
    start(kind) { assert.equal(kind, 'prevent-app-suspension'); active.add(0); return 0; },
    stop(id) { active.delete(id); }, isStarted(id) { return active.has(id); }
  } };
  let host = await createDesktopHost(options);
  assert.equal((await host.status()).enabled, false);
  fail = true;
  assert.ok((await host.setEnabled(true)).error);
  assert.equal(login, false);
  assert.equal(active.size, 0);
  fail = false;
  assert.deepEqual(await host.setEnabled(true), { enabled: true, loginEnabled: true, awake: true });
  await host.close();
  assert.equal(active.size, 0);
  assert.equal(login, true);
  host = await createDesktopHost(options);
  assert.equal((await host.status()).awake, true);
  await assert.rejects(host.updateLogin(false), /hosting/);
  await host.setEnabled(false);
  assert.equal(login, false);
  assert.equal(active.size, 0);
  login = true;
  await host.setEnabled(true);
  await host.setEnabled(false);
  assert.equal(login, true);
  assert.deepEqual(JSON.parse(await readFile(path.join(directory, 'desktop-host.json'), 'utf8')),
    { enabled: false, previousLogin: true });
  await host.close();
});
