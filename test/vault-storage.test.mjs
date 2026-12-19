import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeProtectedCredential } from '../lib/vault-storage.mjs';
import { CredentialVault } from '../lib/vault.mjs';
import { authorizeDeviceAccount } from '../lib/provider-account-routes.mjs';
import { createGrokSessions } from '../public/grok-oauth.mjs';
import { createHuggingFaceSessions } from '../public/huggingface-oauth.mjs';
import { createChatGPTSessions } from '../public/chatgpt-plan.mjs';
import { canRenewAccount, withAccountRecovery } from '../public/oauth-sessions.mjs';

test('only an initial OAuth rejection permits account recovery', () => {
  assert.ok(canRenewAccount({ status: 401, code: 'OAUTH_ACCESS_REJECTED' }));
  for (const status of [200, 403, 429, 500]) assert.equal(canRenewAccount({ status, code: 'OAUTH_ACCESS_REJECTED' }), false);
  for (const code of ['CHATGPT_INVALID_GRANT', 'subscription_sharing_usage_limit_exceeded', 'chatpass_v2_scope_not_authorized']) {
    assert.equal(canRenewAccount({ status: 401, code }), false);
  }
});

test('Windows vault invalidates pending chat access after a replacement or removal', { skip: process.platform !== 'win32' }, async () => isolated(async directory => {
  const vault = new CredentialVault(directory);
  const sessions = createChatGPTSessions({ read: id => vault.get(id), write: (id, value) => vault.set(id, value), remove: id => vault.remove(id) });
  const id = 'qa-recovery';
  const account = { subject: 'qa', workspaceRef: 'first', accessToken: 'public-disposable-first', expiresAt: Date.now() + 600000 };
  await sessions.add(id, account);
  const first = await sessions.forRequest(id);
  first.assertCurrent();
  const stopped = AbortSignal.abort();
  await assert.rejects(withAccountRecovery({ ...first, signal: stopped }, () => assert.fail('cancelled request sent')), { name: 'AbortError' });
  // A parallel renewal updates the vault without changing the signed-in account.
  await vault.set(id, JSON.stringify({ ...account, accessToken: 'public-disposable-rotated' }));
  assert.equal(await first.recover(), 'public-disposable-rotated');
  assert.equal(await sessions.access(id), 'public-disposable-rotated');
  await vault.set(id, JSON.stringify({ ...account, workspaceRef: 'second' }));
  await assert.rejects(first.recover(), /connection changed/);
  await vault.set(id, JSON.stringify({ ...account, accessToken: 'public-disposable-rotated' }));
  await assert.rejects(sessions.authorize(id, { ...account, workspaceRef: 'second' }), /workspace changed/);
  assert.equal(await sessions.access(id), 'public-disposable-rotated');
  const beforeReplacement = await sessions.forRequest(id);
  await sessions.authorize(id, { ...account, accessToken: 'public-disposable-next' });
  assert.throws(beforeReplacement.assertCurrent, /connection changed/);
  await assert.rejects(beforeReplacement.recover(), /connection changed/);
  const active = await sessions.forRequest(id);
  await sessions.forget(id, () => {});
  assert.throws(active.assertCurrent, /connection changed/);
  await assert.rejects(active.recover(), /Connect this ChatGPT account/);
  assert.equal(await vault.get(id), '');
}));

test('device sign-in protects the vault through commit and releases the account on failure', { skip: process.platform !== 'win32' }, async () => isolated(async directory => {
  const vault = new CredentialVault(directory);
  const updates = new Set();
  for (const create of [createGrokSessions, createHuggingFaceSessions]) {
    const sessions = create({ read: key => vault.get(key), write: (key, value) => vault.set(key, value), remove: key => vault.remove(key) });
    const id = 'qa-' + create.name;
    const current = { subject: 'qa', accessToken: 'public-disposable-current' };
    const next = { ...current, accessToken: 'public-disposable-next' };
    await authorizeDeviceAccount(updates, sessions, id, current, async () => {
      assert.ok(updates.has(id));
      await assert.rejects(authorizeDeviceAccount(updates, sessions, id, next), /Wait for the account update/);
      assert.deepEqual(JSON.parse(await vault.get(id)), current);
    });
    assert.equal(updates.size, 0);
    await assert.rejects(authorizeDeviceAccount(updates, sessions, id, next, () => fs.readFile(path.join(directory, 'absent'))), { code: 'ENOENT' });
    assert.equal(updates.size, 0);
    assert.deepEqual(JSON.parse(await vault.get(id)), current);
    await authorizeDeviceAccount(updates, sessions, id, next);
    assert.deepEqual(JSON.parse(await vault.get(id)), next);
  }
}));

async function isolated(run) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'hexigrid-vault-storage-'));
  try { await run(directory); }
  finally {
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('hexigrid-vault-storage-'));
    await fs.rm(directory, { recursive: true, force: true });
  }
}

test('partial protected-file write and sync/rename failures preserve the published credential', async () => isolated(async directory => {
  const target = path.join(directory, 'qa.protected');
  await fs.writeFile(target, 'previous-protected-ciphertext');
  for (const failure of ['write', 'sync', 'rename']) {
    const io = { ...fs,
      async open(...args) {
        const handle = await fs.open(...args);
        return {
          async writeFile(value, encoding) { if (failure === 'write') { await handle.writeFile(value.slice(0, 4), encoding); throw Error('Synthetic partial write'); } await handle.writeFile(value, encoding); },
          async sync() { if (failure === 'sync') throw Error('Synthetic disk sync failure'); await handle.sync(); },
          close: () => handle.close()
        };
      },
      async rename(...args) { if (failure === 'rename') throw Error('Synthetic publication failure'); await fs.rename(...args); }
    };
    await assert.rejects(writeProtectedCredential(target, 'replacement-protected-ciphertext', io), /Synthetic/);
    assert.equal(await fs.readFile(target, 'utf8'), 'previous-protected-ciphertext');
    assert.deepEqual(await fs.readdir(directory), ['qa.protected']);
  }
  await writeProtectedCredential(target, 'complete-protected-ciphertext');
  assert.equal(await fs.readFile(target, 'utf8'), 'complete-protected-ciphertext');
}));

test('actual publication collision preserves destination and ignores older interrupted staging files', async () => isolated(async directory => {
  const target = path.join(directory, 'qa.protected');
  await fs.mkdir(target); await fs.writeFile(path.join(target, 'keep'), 'preserved');
  const interrupted = path.join(directory, 'qa.protected.pending-interrupted');
  await fs.writeFile(interrupted, 'partial-protected-ciphertext');
  await assert.rejects(writeProtectedCredential(target, 'complete-protected-ciphertext'));
  assert.equal(await fs.readFile(path.join(target, 'keep'), 'utf8'), 'preserved');
  assert.equal(await fs.readFile(interrupted, 'utf8'), 'partial-protected-ciphertext');
  assert.deepEqual((await fs.readdir(directory)).sort(), ['qa.protected', 'qa.protected.pending-interrupted']);
}));

test('Windows OS-protected credential replacement survives reopening and ignores interrupted staging', { skip: process.platform !== 'win32' }, async () => isolated(async directory => {
  const vault = new CredentialVault(directory);
  await vault.set('synthetic-roundtrip', 'public-disposable-first');
  const firstBytes = await fs.readFile(vault.file('synthetic-roundtrip'), 'utf8');
  assert.ok(!firstBytes.includes('public-disposable-first'));
  await fs.writeFile(vault.file('synthetic-roundtrip') + '.pending-interrupted', 'partial-ciphertext');
  assert.equal(await new CredentialVault(directory).get('synthetic-roundtrip'), 'public-disposable-first');
  await vault.set('synthetic-roundtrip', 'public-disposable-replacement');
  assert.equal(await new CredentialVault(directory).get('synthetic-roundtrip'), 'public-disposable-replacement');
  assert.equal((await fs.readdir(directory)).filter(name => name.includes('.pending-')).length, 1);
}));
