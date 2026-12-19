import test from 'node:test';
import assert from 'node:assert/strict';
import '../public/browser-crypto.js';
import { privateComputerUrl, discoverComputers, computerEnvelope, publishComputer } from '../public/workspace-computers.mjs';
import { createDriveAgentProfileStore } from '../lib/drive-agent-profiles.mjs';

test('computer discovery never accepts credentials, shared paths, public hosts or query parameters', () => {
  assert.equal(privateComputerUrl('https://workstation.example.ts.net:8443/'), 'https://workstation.example.ts.net:8443');
  for (const value of ['http://pc.network.ts.net', 'https://pc.example.net', 'https://pc.network.ts.net.evil',
    'https://user@pc.network.ts.net', 'https://pc.network.ts.net/?pair=secret', 'https://pc.network.ts.net/../',
    'https://pc.network.ts.net:65536', 'https://pc.network.ts.net/#code', 'https://pc.network.ts.net\n', null]) {
    assert.equal(privateComputerUrl(value), '');
  }
  assert.equal(createDriveAgentProfileStore().saveComputer, undefined);
  assert.equal(createDriveAgentProfileStore().listComputers, undefined);
});

test('encrypted computer invitations bind account, workspace and device, reject stale data, and support withdrawal', async () => {
  const record = { key: crypto.randomUUID(), fileId: 'initial-revision' };
  const subject = 'test-subject', id = crypto.randomUUID(), url = 'https://workstation.network.ts.net';
  const files = [];
  const options = { subject, record, id, url, checkAccount() {}, drive: {
    async saveComputer(id, envelope) { files.push({ id, envelope }); },
    async listComputers() { return files; }
  } };
  await publishComputer(options);
  assert.ok(!JSON.stringify(files).includes('workstation'));
  const { envelope } = files[0];
  for (const key of ['purpose', 'iterations', 'salt', 'iv', 'ciphertext']) {
    assert.throws(() => computerEnvelope({ ...envelope, [key]: null }));
  }
  assert.deepEqual(computerEnvelope({ ...envelope, url, secret: 'forbidden' }), envelope);
  files.push({ id: crypto.randomUUID(), envelope }, { id, envelope: {} });
  assert.deepEqual(await discoverComputers(options), [{ id, name: 'workstation', url }]);
  assert.deepEqual(await discoverComputers({ ...options, localId: id }), []);
  assert.deepEqual(await discoverComputers({ ...options, localUrl: url + '/' }), []);
  await publishComputer({ ...options, host: true });
  assert.deepEqual(await discoverComputers(options), [{ id, name: 'workstation', url, host: true }]);
  assert.ok(!JSON.stringify(files).includes('"host"'));
  assert.deepEqual(await discoverComputers({ ...options, subject: 'different' }), []);
  assert.deepEqual(await discoverComputers({ ...options, record: { ...record, fileId: 'different' } }), []);
  await publishComputer({ ...options, url: '' });
  assert.deepEqual(await discoverComputers(options), []);
  let checks = 0;
  await assert.rejects(publishComputer({ ...options, checkAccount() { if (++checks === 2) throw new Error('signed out'); } }), /signed out/);
  assert.equal(files.length, 5);
});
