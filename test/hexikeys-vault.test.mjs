import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { HexiKeysVault, generateHexiKeysPassword } from '../lib/hexikeys-vault.mjs';

const password = 'synthetic-vault-test-passphrase-2026';
async function fixture(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'hexikeys-embedded-test-'));
  const vault = new HexiKeysVault({ file: path.join(dir, 'vault.dat'), idleMs: 60 * 60 * 1000 });
  t.after(async () => { await vault.lock(); await rm(dir, { recursive: true, force: true }); });
  return { dir, vault };
}

test('embedded vault saves encrypted data and never returns values in the item list', async t => {
  const { dir, vault } = await fixture(t);
  await vault.setup(password, password);
  const secret = 'SYNTHETIC-ONLY-secret-9f38d';
  const saved = await vault.save({ title: 'Synthetic test account', category: 'Password', purpose: 'Test only', fields: [
    { label: 'Email', value: 'qa@example.invalid', secret: false }, { label: 'Password', value: secret, secret: true },
  ] });
  const listed = await vault.list();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].title, 'Synthetic test account');
  assert.equal(JSON.stringify(listed).includes(secret), false);
  const disk = await readFile(path.join(dir, 'vault.dat'), 'utf8');
  assert.equal(disk.includes(secret), false);
  assert.equal(disk.includes('HexiKeysVault'), true);
  assert.equal((await vault.get(saved.id)).fields[1].value, secret);
});

test('field references are scoped, use-limited, and revoked when their field changes', async t => {
  const { vault } = await fixture(t);
  await vault.setup(password, password);
  const saved = await vault.save({ title: 'Synthetic API', category: 'API key', purpose: '', fields: [
    { label: 'Token', value: 'SYNTHETIC-ONLY-token-1', secret: true },
  ] });
  const now = Math.floor(Date.now() / 1000);
  const { grantId } = await vault.createReference({ entryId: saved.id, fieldIndex: 0, connectorId: 'qa-plugin', capabilityId: 'upload', taskId: 'plugin-fixture-task',
    origin: 'https://example.invalid', pathPrefix: '/api', methods: ['POST'], header: 'Authorization', prefix: 'Bearer ', expiresAt: now + 3600, maxUses: 1 });
  assert.equal((await vault.references())[0].id, grantId);
  const request = { grantId, requestId: 'a'.repeat(32), connectorId: 'qa-plugin', capabilityId: 'upload', taskId: 'plugin-fixture-task',
    origin: 'https://example.invalid', path: '/api/upload', method: 'POST', header: 'authorization', prefix: 'Bearer ' };
  assert.equal((await vault.consumeReference(request)).value, 'SYNTHETIC-ONLY-token-1');
  await assert.rejects(vault.consumeReference({ ...request, requestId: 'b'.repeat(32) }), /invalid or unavailable/i);
  const item = await vault.get(saved.id);
  item.fields[0].value = 'SYNTHETIC-ONLY-token-2';
  await vault.save(item);
  assert.equal((await vault.references())[0].revoked, true);
  await assert.rejects(vault.consumeReference({ ...request, requestId: 'c'.repeat(32) }), /invalid or unavailable/i);
});

test('vault locking clears access and a second app instance cannot take the active write lock', async t => {
  const { vault, dir } = await fixture(t);
  await vault.setup(password, password);
  const second = new HexiKeysVault({ file: path.join(dir, 'vault.dat'), idleMs: 60 * 60 * 1000 });
  await assert.rejects(second.unlock(password), /another HexiKeys session owns the vault/i);
  await vault.lock();
  assert.equal((await vault.status()).unlocked, false);
  await assert.rejects(vault.list(), /unlock HexiKeys/i);
  await second.unlock(password);
  await second.lock();
});

test('password generator respects configured size and character groups', () => {
  const value = generateHexiKeysPassword({ length: 48, symbols: true });
  assert.equal(value.length, 48);
  assert.match(value, /[a-z]/);
  assert.match(value, /[A-Z]/);
  assert.match(value, /\d/);
  assert.match(value, /[^a-zA-Z0-9]/);
  assert.throws(() => generateHexiKeysPassword({ length: 8 }), /12 to 128/);
});
