import assert from 'node:assert/strict';
import { OutboundCompanionConnection } from '../../lib/companion-client.mjs';

export const privateTailnetPreload = new URL('./private-tailnet.mjs', import.meta.url).href;

const initialCapabilities = ['messages', 'desktop-view', 'desktop-control'];

export function fixtureOwnerRequests(origin) {
  let cookie = '';
  return async (route, method = 'GET', body) => {
    const headers = { 'content-type': 'application/json' };
    if (cookie) headers.cookie = cookie;
    const response = await fetch(origin + route, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000)
    });
    if (route === '/api/auth/setup') cookie = response.headers.get('set-cookie')?.split(';', 1)[0] || '';
    return { status: response.status, body: await response.json() };
  };
}

export async function pairPrivateFixtureLink(owner, origin, name) {
  const invited = await owner('/api/agent-links/invites', 'POST', { capabilities: initialCapabilities });
  assert.equal(invited.status, 201, JSON.stringify(invited.body));
  const invitation = new URL(invited.body.invitationUrl);
  assert.equal(invitation.origin, 'https://qa.example.ts.net');
  const pairing = await owner('/agent-link/v1/pair', 'POST', {
    inviteId: invited.body.invite.id, secret: new URLSearchParams(invitation.hash.slice(1)).get('secret'),
    identity: { name, framework: 'test', externalId: 'synthetic-private-link-fixture' },
    capabilities: initialCapabilities
  });
  assert.equal(pairing.status, 201, JSON.stringify(pairing.body));
  const paired = pairing.body;
  const client = new OutboundCompanionConnection({
    resume: { origin: invitation.origin, inviteId: invited.body.invite.id, deviceId: 'tailnet-fixture',
      connectionId: paired.connection.id, token: paired.token, transport: 'tailnet-direct' },
    automaticControl: false, requestTimeoutMs: 15_000,
    fetchFn(url, init) {
      const destination = new URL(url);
      assert.equal(destination.origin, invitation.origin);
      return fetch(origin + destination.pathname + destination.search, init);
    }
  });
  try { await client.connect(); }
  catch (error) { await client.close(); throw error; }
  assert.equal(client.state.state, 'connected');
  return { paired, client };
}

export async function grantFixtureComputerPermissions(owner, paired, extra = ['owner-filesystem-read', 'owner-process']) {
  const result = await owner(`/api/agents/${paired.agent.id}/permissions`, 'PATCH', {
    capabilities: [...initialCapabilities, ...extra],
    selfManagementEnabled: false, approved: true
  });
  assert.equal(result.status, 200, JSON.stringify(result.body));
}
