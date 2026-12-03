import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAndroidLinkVault, openAndroidAgentLinkHost, STATE_LIMIT_BYTES } from '../android-link-vault.js';

function fixturePlugin() {
  let state = null;
  return {
    async load() { return { state: state ? structuredClone(state) : {} }; },
    async save(input) { state = structuredClone(input.state); },
    async clear() { state = null; }
  };
}

test('phone Link vault composes with the protocol host and restores state after reopening', async () => {
  const plugin = fixturePlugin();
  const vault = createAndroidLinkVault(plugin);
  const first = await openAndroidAgentLinkHost({ vault, randomUUID: () => '00000000-0000-4000-8000-000000000001' });
  const { invite } = await first.host.createInvite({
    baseUrl: 'https://relay.example.test',
    deviceId: 'device-00000000-0000-4000-8000-000000000001',
    requestedCapabilities: ['messages']
  });
  assert.equal(first.state.agentLinkInvites[0].id, invite.id);
  const reopened = await openAndroidAgentLinkHost({ vault });
  assert.equal(reopened.state.agentLinkInvites[0].id, invite.id);
  assert.equal(reopened.state.agentLinks.length, 0);
  await reopened.vault.clear();
  const cleared = await openAndroidAgentLinkHost({ vault });
  assert.deepEqual(cleared.state.agentLinkInvites, []);
  assert.deepEqual(cleared.state.agentLinks, []);
});

test('phone Link vault rejects malformed, oversized or unavailable persistence', async () => {
  assert.throws(() => createAndroidLinkVault({}), /unavailable/);
  const vault = createAndroidLinkVault(fixturePlugin());
  await assert.rejects(vault.save({ agentLinks: 'not-an-array' }), /must be an array/);
  await assert.rejects(vault.save({ large: 'x'.repeat(STATE_LIMIT_BYTES) }), /512 KiB/);
});
