import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { acceptAgentLinkInvite, createAgentLinkInvite, PROFILE_RETURN_PURPOSE } from '../lib/agent-link.mjs';

const source = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
const start = source.indexOf("  if (method === 'POST' && pathname === '/api/agent-links/invites')");
const end = source.indexOf('\n  const linkMessageMatch', start);
assert.ok(start >= 0 && end > start);

function fixture({ existingTarget = true } = {}) {
  const target = { id: 'agent-existing', name: 'Synthetic profile', grantedCapabilities: ['messages', 'camera-view'], selfManagementEnabled: true };
  const state = { agentLinkInvites: [], agents: existingTarget ? [target] : [] };
  const reached = Promise.withResolvers(), release = Promise.withResolvers();
  const receipts = [];
  let sessionId = 'owner-fixture', denial, saves = 0;
  const route = vm.runInNewContext(`async req => {${source.slice(start, end)}\n}`, {
    method: 'POST', pathname: '/api/agent-links/invites', state, res: {},
    authStatus: () => ({ configured: true, sessionId }),
    readBody: async req => req.body, cleanString: String,
    findAgent: id => state.agents.find(item => item.id === id),
    ownerPolicy: () => denial, PROFILE_RETURN_PURPOSE,
    tailnetLink: { async inspect() { reached.resolve(); await release.promise; return { running: true, url: 'https://qa.example.ts.net' }; } },
    createAgentLinkInvite, addReceipt: data => receipts.push(data), saveState: async () => { saves++; },
    json: (_response, status, body) => ({ status, body })
  });
  return { state, target, reached: reached.promise, release: release.resolve, receipts, saves: () => saves,
    revoke: () => { sessionId = null; }, changePolicy: value => { denial = value; },
    request: () => route({ body: { agentId: target.id, capabilities: ['messages', 'owner-process'], selfManagementEnabled: false, approved: true } }) };
}

test('a replacement invite stays bound to the existing profile and its current grants', async () => {
  const f = fixture();
  const result = f.request();
  await f.reached;
  f.target.grantedCapabilities = ['messages'];
  f.release();
  const response = await result;
  assert.equal(response.status, 201);
  assert.equal(response.body.invite.agentId, f.target.id);
  assert.deepEqual(response.body.invite.requestedCapabilities, ['messages']);
  assert.equal(response.body.invite.selfManagementEnabled, true);
  assert.equal(new URL(response.body.invitationUrl).origin, 'https://qa.example.ts.net');
  const prompt = response.body.agentPrompt;
  assert.match(prompt, /Make one sign-in attempt.*daemon log \(AuthURL\).*joined, stop/);
  assert.match(prompt, /tell me who must message you to wake you up.*have your owner reply here/);
  assert.match(prompt, /Once reachable, use the same invitation below/);
  assert.match(prompt, /Follow CONNECT\.md from https:\/\/qa\.example\.ts\.net\/agent-link\/skill.*storage-check and pair.*#secret=/);
  assert.ok(prompt.endsWith(response.body.invitationUrl));
  assert.equal(f.receipts[0].agentId, f.target.id);
});

test('a missing profile cannot turn a replacement into an unbound invite', async () => {
  const f = fixture({ existingTarget: false });
  assert.equal((await f.request()).status, 404);
  assert.equal(f.state.agentLinkInvites.length, 0);
  assert.equal(f.saves(), 0);
});

test('a bound invitation cannot pair a new profile after the original profile is removed', async () => {
  const f = fixture();
  const result = f.request();
  f.release();
  const { body } = await result;
  f.state.agents = [];
  const invitation = new URL(body.invitationUrl);
  assert.throws(() => acceptAgentLinkInvite(f.state, { inviteId: body.invite.id, secret: new URLSearchParams(invitation.hash.slice(1)).get('secret') }),
    { code: 'invitation_target_unavailable' });
  assert.equal(f.state.agentLinks.length, 0);
  assert.equal(f.state.agentLinkInvites[0].usedAt, null);
});

for (const [changed, change, status] of [
  ['profile is removed', f => { f.state.agents = []; }, 409],
  ['session is revoked', f => f.revoke(), 403],
  ['mode disallows invitations', f => f.changePolicy({ denied: true }), 403],
  ['policy now requires approval', f => f.changePolicy({ approvalRequired: true }), 409]
]) test(`invitation creation stops when ${changed} during private route lookup`, async () => {
  const f = fixture();
  const result = f.request();
  await f.reached;
  change(f);
  f.release();
  assert.equal((await result).status, status);
  assert.equal(f.state.agentLinkInvites.length, 0);
  assert.equal(f.receipts.length, 0);
  assert.equal(f.saves(), 0);
});
