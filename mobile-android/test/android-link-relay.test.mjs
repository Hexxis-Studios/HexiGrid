import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AndroidAgentLinkHost } from '../android-link-core.js';
import { AndroidLinkRelay } from '../android-link-relay.mjs';
import { OutboundCompanionConnection } from '../../lib/companion-client.mjs';

test('existing companion exchanges signed messages through the phone authority and relay', async () => {
  const tunnel = { running: false, status() { return { available: true, running: this.running, url: 'https://relay.example.test' }; }, async start() { this.running = true; }, async stop() { this.running = false; } };
  const state = {};
  const host = new AndroidAgentLinkHost({ state });
  const relay = new AndroidLinkRelay({ host, tunnel });
  let companion;
  try {
    await relay.start();
    const { invite, invitationUrl } = await host.createInvite({ baseUrl: `http://127.0.0.1:${relay.localPort}`, deviceId: relay.deviceId });
    relay.registerInvite(invite, { transport: 'companion' });
    companion = new OutboundCompanionConnection({ inviteUrl: invitationUrl, capabilities: ['messages'], automaticControl: false });
    await companion.connect();
    const paired = await companion.pair({ name: 'QA agent' });
    const queued = await host.queueMessage(paired.connection.id, 'Hello from phone');
    const events = await companion.pollEvents({ waitMs: 0 });
    assert.equal(events.events[0].id, queued.id);
    assert.equal(events.events[0].text, 'Hello from phone');
    const reply = await companion.linkRequest('/agent-link/v1/messages', { method: 'POST', body: { clientMessageId: 'qa-message-123', text: 'Hello from agent' } });
    assert.equal(reply.status, 201);
    assert.equal(state.agentLinks[0].messages[0].text, 'Hello from agent');
    const retry = await companion.linkRequest('/agent-link/v1/messages', { method: 'POST', body: { clientMessageId: 'qa-message-123', text: 'Hello from agent' } });
    assert.equal(retry.body.duplicate, true);
    assert.equal(state.agentLinks[0].messages.length, 1);
  } finally {
    if (companion) await companion.close();
    await relay.stop();
  }
});
