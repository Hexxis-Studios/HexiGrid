import { CredentialVault } from '../../lib/vault.mjs';

// The real Chat path reads its configured credential after building the prompt
// and before checking dispatch authority. Hold only an armed fixture provider.
const get = CredentialVault.prototype.get;
const set = CredentialVault.prototype.set;
const fixtureKeys = new Map();
// Only the isolated IPC test can arm the single in-memory provider below.
// All other registrations still have to pass the actual vault preflight.
const requireForConnection = CredentialVault.prototype.requireForConnection;
let registering = false;
CredentialVault.prototype.requireForConnection = async function () {
  if (!registering) return requireForConnection.call(this);
  registering = false;
};
CredentialVault.prototype.set = async function (id, value) {
  if (value === 'public-disposable-provider-fixture-only') fixtureKeys.set(id, value);
  else await set.call(this, id, value);
};
let held;
process.on('message', message => {
  if (message.type === 'register-chat-fixture' && !fixtureKeys.size && process.env.HEXIGRID_DISABLE_OS_VAULT === '1') {
    registering = true;
    process.send({ type: 'chat-fixture-ready' });
  }
  if (message.type === 'arm-chat-credential') {
    held = { providerId: message.providerId, ...Promise.withResolvers() };
    process.send({ type: 'chat-credential-armed' });
  }
  if (message.type === 'release-chat-credential') held?.resolve();
});
CredentialVault.prototype.get = async function (id) {
  const current = held;
  if (current?.providerId === id) {
    process.send({ type: 'chat-credential-held' });
    await current.promise;
    if (held === current) held = undefined;
  }
  return fixtureKeys.has(id) ? fixtureKeys.get(id) : get.call(this, id);
};
