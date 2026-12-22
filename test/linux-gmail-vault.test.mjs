import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { CredentialVault } from '../lib/vault.mjs';
import { createGoogleChatMail, GOOGLE_DESKTOP_CLIENT_ID } from '../lib/google-agent-drive.mjs';

test('provider actions recover after secret-tool returns and report a new interruption', {
  skip: process.platform !== 'linux' || process.env.HEXIGRID_QA_LINUX_KEYRING !== '1'
}, async () => {
  const vault = new CredentialVault();
  const original = process.env.PATH;
  try {
    process.env.PATH = '/nonexistent-' + randomUUID();
    await assert.rejects(vault.requireForConnection(), { code: 'VAULT_UNAVAILABLE', message: /libsecret-tools/ });
    assert.equal(vault.isAvailable(), false);
    process.env.PATH = original;
    await vault.requireForConnection();
    assert.equal(vault.isAvailable(), true);
    assert.equal(vault.missingTool, false);
    process.env.PATH = '/nonexistent-' + randomUUID();
    await assert.rejects(vault.requireForConnection(), { code: 'VAULT_UNAVAILABLE' });
  } finally {
    process.env.PATH = original;
  }
});

// Run in a Linux Secret Service session. This only reads a unique, empty namespace.
test('a missing Linux credential leaves Gmail available for first-time consent', {
  skip: process.platform !== 'linux' || process.env.HEXIGRID_QA_LINUX_KEYRING !== '1'
}, async () => {
  const vault = new CredentialVault();
  const subject = randomUUID();
  assert.equal(await vault.get(subject), '');
  assert.equal(vault.isAvailable(), true);
  const gmail = createGoogleChatMail({
    clientId: process.env.HEXIGRID_GOOGLE_DESKTOP_CLIENT_ID || GOOGLE_DESKTOP_CLIENT_ID, vault,
    redirectUri: 'http://127.0.0.1:4318/oauth/google/agent-sync'
  });
  const scope = { subject, googleId: 'chat-mail', authorize() {} };
  // A previous read failed while the keyring was unavailable. The next wake
  // must recover through Secret Service without opening the sender settings.
  vault.available = false;
  assert.equal(await gmail.sender(scope), '');
  assert.equal(vault.isAvailable(), true);
  const url = new URL(gmail.begin(scope).authorizationUrl);
  assert.equal(url.origin, 'https://accounts.google.com');
  assert.ok(url.searchParams.get('scope').split(' ').includes('https://www.googleapis.com/auth/gmail.send'));
});
