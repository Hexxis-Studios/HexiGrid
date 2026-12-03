import { CredentialVault } from '../../lib/vault.mjs';

// The real Chat path reads its configured credential after building the prompt
// and before checking dispatch authority. Hold only an armed fixture provider.
const get = CredentialVault.prototype.get;
const set = CredentialVault.prototype.set;
const fixtureKeys = new Map();
CredentialVault.prototype.set = async function (id, value) {
  if (value === 'public-disposable-provider-fixture-only') fixtureKeys.set(id, value);
  else await set.call(this, id, value);
};
let held;
process.on('message', message => {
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
