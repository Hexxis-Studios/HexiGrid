import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { acceptAgentLinkInvite, authenticateAgentLink, createAgentLinkInvite, PROFILE_RETURN_PURPOSE,
  queueAgentLinkEvent, requireAgentLinkCapability, revokeAgentLink } from '../lib/agent-link.mjs';
import { PROFILE_SYNC_GRANT, syncLinkedProfile } from '../lib/agent-link-profile-sync.mjs';
import { normalizeContinuityLineage } from '../lib/continuity-lineage.mjs';
import { independentModelSelection, linkedMemoryCoverage, reviewedProfileLink, saveIndependentContinuation } from '../lib/agent-independent-continuation.mjs';
import { DatedMemoryStore } from '../lib/dated-memory.mjs';
import { createStateSaveQueue, EncryptedStateStore } from '../lib/local-state.mjs';
import { CredentialVault } from '../lib/vault.mjs';
import { defaultHarnessModel } from '../lib/harnesses.mjs';
import { isLinkedRoomAgent } from '../lib/linked-room-chat-core.mjs';
import { createChatGPTSessions } from '../public/chatgpt-plan.mjs';

function pairedProfile() {
  const agentId = randomUUID();
  const agent = { id: agentId, name: 'QA continuation by Codex', transport: 'agent-link',
    continuityLineage: normalizeContinuityLineage({}, { agentId }), grantedCapabilities: [PROFILE_SYNC_GRANT],
    ilandsChatEmail: true, autonomy: { enabled: true, allowMetered: true, allowWakeEmail: true } };
  const state = { agents: [agent], rooms: [{ id: 'chat', agentIds: [agentId], messages: [{ content: 'Saved chat' }] }],
    memories: [{ agentId, text: 'Saved memory' }], tasks: [{ agentId, status: 'running' }, { agentId: 'other', status: 'running' }] };
  function pair(purpose) {
    const capabilities = ['messages', PROFILE_SYNC_GRANT];
    const invite = createAgentLinkInvite(state, { agentId, purpose, requestedCapabilities: capabilities, baseUrl: 'http://127.0.0.1:4318' });
    return acceptAgentLinkInvite(state, { inviteId: invite.invite.id, capabilities,
      secret: decodeURIComponent(new URL(invite.invitationUrl).hash.slice('#secret='.length)),
      identity: { framework: 'iLands', name: agent.name, externalId: agentId } });
  }
  const { token } = pair();
  const link = state.agentLinks[0];
  agent.bindings = { identities: [{ linkId: link.id, framework: 'iLands' }] };
  const body = { approved: true, model: defaultHarnessModel('codex').id, linkId: link.id };
  return { agent, state, pair, token, link, body };
}

test('only the reviewed chat Link with prior sync can switch, including a partially received library', () => {
  const { agent, state, pair, link, body } = pairedProfile();
  const review = changes => reviewedProfileLink(state, agent, { ...body, ...changes });
  assert.throws(() => review(), /Sync the profile/);
  link.syncedKinds = ['memory'];
  assert.throws(() => review({ approved: false }), /Confirm/);
  assert.throws(() => review({ linkId: 'wrong' }), /Link changed/);
  assert.throws(() => review({ model: '' }), /available chat/);
  link.restoreLinkSyncPending = true;
  assert.throws(() => review(), /restoring/);
  delete link.restoreLinkSyncPending;
  link.syncIssue = { kind: 'project', reason: 'size' };
  assert.throws(() => review(), /transfer failed/);
  assert.equal(review({ acceptPartialSync: true }), link);
  delete link.syncIssue;
  link.lastProfileSyncAt = new Date().toISOString();
  assert.throws(() => review({ reviewedSyncAt: '' }), /New records/);
  const returned = pair(PROFILE_RETURN_PURPOSE);
  assert.throws(() => review({ linkId: returned.connection.id }), /Link changed/);
  assert.equal(review({ reviewedSyncAt: link.lastProfileSyncAt }), link);
  pair();
  assert.throws(() => review(), /Link changed/);
  assert.equal(link.status, 'connected');
});

test('a disconnected review cannot stand in for a paired review, restore, or different profile', () => {
  const { agent, state, pair, link, body } = pairedProfile();
  agent.createdAt = new Date().toISOString();
  const request = { approved: true, disconnected: true, reviewedProfileAt: agent.createdAt, acceptPartialSync: true, model: body.model };
  const review = changes => reviewedProfileLink(state, agent, { ...request, ...changes });
  assert.throws(() => review(), /Link changed/);
  pair();
  const other = state.agentLinks.find(item => item !== link);
  revokeAgentLink(link);
  assert.throws(() => review(), /Link changed/);
  revokeAgentLink(other);
  assert.throws(() => reviewedProfileLink(state, agent, body), /Link changed/);
  other.restoreLinkSyncPending = true;
  assert.throws(() => review(), /restoring/);
  delete other.restoreLinkSyncPending;
  other.status = 'stale';
  assert.equal(review(), null);
  assert.throws(() => review({ approved: false }), /Confirm/);
  assert.throws(() => review({ acceptPartialSync: false }), /records/);
  assert.throws(() => review({ reviewedProfileAt: undefined }), /Review/);
  assert.throws(() => review({ reviewedProfileAt: '' }), /profile changed/);
  assert.throws(() => review({ linkId: link.id }), /Review/);
  assert.throws(() => review({ reviewedSyncAt: '' }), /Review/);
  assert.throws(() => review({ disconnected: false }), /paired profile/);
  assert.throws(() => review({ model: '' }), /available chat/);
  state.agentLinks = [];
  agent.transport = 'ilands-link';
  assert.equal(review(), null);
  agent.updatedAt = new Date(Date.now() + 1000).toISOString();
  assert.throws(() => review(), /profile changed/);
  for (const transport of ['ilands-runner', 'local-opencode', 'browser']) {
    agent.transport = transport;
    assert.throws(() => review({ reviewedProfileAt: agent.updatedAt }), /Link changed/);
  }
});

test('encrypted continuation after revoke or purge preserves identity, records, and unrelated Links',
  { skip: process.platform !== 'win32' && 'Uses a disposable Windows DPAPI vault' }, async t => {
    const directory = await mkdtemp(path.join(tmpdir(), 'hexigrid-detached-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const vault = new CredentialVault(path.join(directory, 'vault'));
    const store = new EncryptedStateStore(path.join(directory, 'state'), vault);
    for (const purge of [false, true]) {
      const { agent, state, pair, link, body } = pairedProfile();
      const saveState = createStateSaveQueue({ getState: () => state, store });
      agent.transport = purge ? 'ilands-link' : 'agent-link';
      agent.updatedAt = new Date().toISOString();
      agent.dotWake = { linkId: link.id };
      agent.personality = 'Saved profile without a transfer receipt';
      queueAgentLinkEvent(link, { type: 'message', text: 'Previous Link history' });
      revokeAgentLink(link);
      if (purge) state.agentLinks = [];
      if (purge) agent.learnFromConversations = false;
      else delete agent.learnFromConversations;
      pair(PROFILE_RETURN_PURPOSE);
      const approval = { disconnected: true, reviewedProfileAt: agent.updatedAt, model: body.model, approved: true, acceptPartialSync: true };
      const check = () => reviewedProfileLink(state, agent, approval);
      const selection = { ...await independentModelSelection(defaultHarnessModel('codex'), null, 'low', vault),
        accountId: '', workspaceRef: '' };
      const request = { state, link: check(), agentId: agent.id, selection, saveState, check };
      const stale = saveIndependentContinuation(request);
      const repair = pair();
      await assert.rejects(stale, /Link changed/);
      assert.equal(agent.transport, purge ? 'ilands-link' : 'agent-link');
      assert.equal(agent.autonomy.enabled, true);
      const replacement = state.agentLinks.find(item => item.id === repair.connection.id);
      revokeAgentLink(replacement);
      if (purge) state.agentLinks = state.agentLinks.filter(item => item !== replacement);
      const original = structuredClone(state);
      assert.equal(await saveIndependentContinuation(request), null);
      assert.equal(agent.id, original.agents[0].id);
      assert.equal(agent.transport, 'local-opencode');
      assert.equal(agent.learnFromConversations, !purge, 'default on unless explicitly off');
      assert.equal(agent.model, body.model);
      assert.equal(agent.bindings.cognition.model, body.model);
      assert.equal(agent.personality, original.agents[0].personality);
      assert.deepEqual(agent.continuityLineage, original.agents[0].continuityLineage);
      assert.deepEqual(agent.bindings.identities, original.agents[0].bindings.identities);
      assert.deepEqual(state.rooms, original.rooms);
      assert.deepEqual(state.memories, original.memories);
      assert.deepEqual(state.agentLinks, original.agentLinks);
      assert.equal(isLinkedRoomAgent(agent, state.agentLinks), false);
      assert.equal(agent.dotWake, null);
      assert.equal(agent.autonomy.enabled || agent.autonomy.allowWakeEmail || agent.autonomy.allowMetered || agent.ilandsChatEmail, false);
      assert.deepEqual(state.tasks.map(task => task.status), ['paused', 'running']);
      assert.deepEqual(await store.read(), JSON.parse(JSON.stringify(state)));
      await assert.rejects(saveIndependentContinuation(request), /Link changed/);
    }
  });

test('review counts current linked memories by original date, not connection time', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'hexigrid-review-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const memory = new DatedMemoryStore({ root });
  const { agent, state, link } = pairedProfile();
  const input = { state, agent, connectionId: link.id, memory, authorize: () => requireAgentLinkCapability(link, PROFILE_SYNC_GRANT) };
  for (const day of ['11', '09', '09']) {
    await syncLinkedProfile(input, { kind: 'memory', sourceId: 'day-' + day, text: 'Shared event ' + day, title: 'Event', createdAt: `2025-12-${day}T12:00:00Z` });
  }
  assert.deepEqual(await linkedMemoryCoverage(memory, agent.continuityLineage.id), { count: 2, first: '2025-12-09', last: '2025-12-11' });
});

test('review separates saved, unconfirmed and failed records and excludes non-host and return-only links', async () => {
  const source = await readFile(new URL('../public/agent-link.js', import.meta.url), 'utf8');
  const fragment = source.slice(source.indexOf('const profileKinds ='), source.indexOf('let switchingLink ='));
  let host = true;
  const { syncReview, canSwitchHere } = runInNewContext(fragment + '\n({syncReview, canSwitchHere})', {
    isHostBrowser: () => host, isStandaloneBrowser: () => false, linkDate: new Intl.DateTimeFormat()
  });
  const { link } = pairedProfile();
  assert.ok(canSwitchHere(link));
  assert.ok(!canSwitchHere({ ...link, purpose: PROFILE_RETURN_PURPOSE }));
  assert.ok(!canSwitchHere({ ...link, pairingSyncPending: true }));
  host = false;
  assert.ok(!canSwitchHere(link));
  const review = syncReview({ syncedKinds: ['profile', 'memory'], syncIssue: { kind: 'project' } });
  assert.match(review, /Received · profile, memories\n/);
  assert.match(review, /No transfer confirmed · rules, goals, skills, projects, media/);
  assert.match(review, /Unresolved sync problem with projects/);
  assert.match(syncReview({ savedProfileOnly: true }), /earlier transfer.*\nReceived · profile\nNo transfer confirmed · memories/);
});

test('unavailable models, invalid thinking levels and browser-only models cannot replace a Link', async () => {
  await assert.rejects(independentModelSelection(null), /available chat/);
  await assert.rejects(independentModelSelection({ browser: true }), /available chat/);
  await assert.rejects(independentModelSelection(defaultHarnessModel('codex'), null, null), /thinking level/);
});

test('encrypted profile switch preserves history, rejects stale review and failed writes, and revokes only incoming chat',
  { skip: process.platform !== 'win32' && 'Uses a disposable Windows DPAPI vault' }, async t => {
    const directory = await mkdtemp(path.join(tmpdir(), 'hexigrid-continue-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const { agent, state, pair, token, link, body } = pairedProfile();
    const vault = new CredentialVault(path.join(directory, 'vault'));
    const store = new EncryptedStateStore(path.join(directory, 'state'), vault);
    const saveState = createStateSaveQueue({ getState: () => state, store });
    const sync = await syncLinkedProfile({ state, agent, saveState, connectionId: link.id,
      authorize: () => requireAgentLinkCapability(link, PROFILE_SYNC_GRANT) }, { kind: 'profile', personality: 'Saved personality' });
    assert.throws(() => reviewedProfileLink(state, agent, body), /previously saved/);
    assert.equal(reviewedProfileLink(state, agent, { ...body, acceptPartialSync: true }), link);
    assert.throws(() => reviewedProfileLink(state, { ...agent, personality: 'Unverified' },
      { ...body, acceptPartialSync: true }), /Sync the profile/);
    link.syncedKinds = [sync.kind];
    link.lastProfileSyncAt = agent.updatedAt;
    queueAgentLinkEvent(link, { type: 'message', text: 'Keep the existing Link history' });
    const returned = pair(PROFILE_RETURN_PURPOSE);
    const original = structuredClone(state);
    await assert.rejects(independentModelSelection({ providerId: 'missing' }, { id: 'missing', hasKey: true }, '', vault), /Reconnect/);
    const sessions = createChatGPTSessions({ read: id => vault.get(id) });
    await assert.rejects(independentModelSelection({ providerId: 'missing' }, { id: 'missing', hasKey: true }, '', vault, sessions), /Reconnect/);
    const selection = { ...await independentModelSelection(defaultHarnessModel('codex'), null, 'low', vault),
      accountId: '', workspaceRef: '' };
    const request = { state, link, selection, saveState, check: () => reviewedProfileLink(state, agent, body) };
    body.reviewedSyncAt = '';
    await assert.rejects(saveIndependentContinuation(request), /New records/);
    body.reviewedSyncAt = link.lastProfileSyncAt;
    const blocked = path.join(directory, 'non-directory');
    await writeFile(blocked, 'block the encrypted write');
    const blockedStore = new EncryptedStateStore(path.join(blocked, 'state'), vault);
    await assert.rejects(saveIndependentContinuation({ ...request,
      saveState: createStateSaveQueue({ getState: () => state, store: blockedStore }) }), /EEXIST|ENOTDIR/);
    assert.deepEqual(state, original);
    const result = await saveIndependentContinuation(request);
    assert.equal(result.authorizationStatus, 'revoked');
    assert.deepEqual(await store.read(), JSON.parse(JSON.stringify(state)));
    assert.throws(() => authenticateAgentLink(state, 'Bearer ' + token), /revoked/);
    assert.equal(state.agentLinks.find(row => row.id === returned.connection.id).status, 'connected');
    assert.equal(isLinkedRoomAgent(agent, state.agentLinks), false);
    assert.equal(agent.bindings.cognition.model, body.model);
    assert.equal(agent.personality, 'Saved personality');
    assert.deepEqual(agent.continuityLineage, original.agents[0].continuityLineage);
    assert.deepEqual(agent.bindings.identities, original.agents[0].bindings.identities);
    assert.deepEqual(state.rooms, original.rooms);
    assert.deepEqual(state.memories, original.memories);
    assert.deepEqual(link.events[0], original.agentLinks[0].events[0]);
    assert.equal(link.events.at(-1).type, 'connection.revoked');
    assert.equal(agent.autonomy.enabled || agent.autonomy.allowWakeEmail || agent.autonomy.allowMetered || agent.ilandsChatEmail, false);
    assert.deepEqual(state.tasks.map(task => task.status), ['paused', 'running']);
    await assert.rejects(saveIndependentContinuation(request), /Link changed/);
  });
