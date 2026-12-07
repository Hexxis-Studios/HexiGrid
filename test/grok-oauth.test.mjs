import test from 'node:test';
import assert from 'node:assert/strict';
import { createGrokSessions, createGrokSignIn, grokModelMetadata, grokModels } from '../public/grok-oauth.mjs';
import { completeWithProvider } from '../lib/providers.mjs';
import { applyGoogleWorkspaceRecordChanges, googleWorkspaceRecordChanges, mergeGoogleWorkspaceRecords, projectGoogleWorkspaceRecords } from '../public/google-workspace-backup.mjs';

test('Grok device authorization saves only the signed-in account and its available models', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  let ready = false;
  let subject = 'grok-test-alice';
  let saveCount = 0;
  const signin = createGrokSignIn(async (address, options) => {
    assert.equal(options.redirect, 'error');
    const fields = new URLSearchParams(options.body);
    if (address.endsWith('/device/code')) {
      assert.equal(fields.get('referrer'), 'hexigrid');
      return Response.json({ device_code: 'private-device-code', user_code: 'ABC-123', verification_uri: 'https://accounts.x.ai/activate', expires_in: 300, interval: 5 });
    }
    if (address.endsWith('/token')) {
      assert.equal(fields.get('device_code'), 'private-device-code');
      return ready ? Response.json({ access_token: 'access-fixture', refresh_token: 'refresh-fixture', expires_in: 3600, token_type: 'Bearer' })
        : Response.json({ error: 'authorization_pending' }, { status: 400 });
    }
    assert.equal(options.headers.authorization, 'Bearer access-fixture');
    if (address.endsWith('/userinfo')) return Response.json({ sub: subject, email: 'qa@example.test' });
    if (address.endsWith('/language-models')) return new Response(null, { status: 403 });
    assert.equal(address, 'https://api.x.ai/v1/models');
    return Response.json({ data: [{ id: 'grok-test-model', capabilities: { reasoning_effort: ['high', 'low', 'unknown'], default_reasoning_effort: 'high' } }, { id: 'grok-imagine-image' }] });
  });
  const save = (provider, credential, assertActive) => {
    assertActive();
    saveCount++;
    assert.equal(credential.subject, subject);
    assert.equal(credential.refreshToken, 'refresh-fixture');
    assert.doesNotMatch(JSON.stringify(provider), /fixture|private-device-code/);
    return provider;
  };
  const attempt = await signin.start('owner-a');
  assert.equal(attempt.code, 'ABC-123');
  assert.doesNotMatch(JSON.stringify(attempt), /private-device-code/);
  await assert.rejects(signin.poll('other-owner', attempt.id, save), /expired/);
  t.mock.timers.setTime(Date.now() + 5_000);
  assert.deepEqual(await signin.poll('owner-a', attempt.id, save), { pending: true });
  ready = true;
  assert.deepEqual(await signin.poll('owner-a', attempt.id, save), { pending: true });
  t.mock.timers.setTime(Date.now() + 5_000);
  const { provider } = await signin.poll('owner-a', attempt.id, save);
  assert.deepEqual(provider.modelIds, ['grok-test-model']);
  assert.deepEqual(provider.modelMeta[0].supportedReasoningEfforts, ['low', 'high']);
  assert.equal(provider.modelMeta[0].defaultReasoningEffort, 'high');
  const again = await signin.start('owner-a', provider.id);
  t.mock.timers.setTime(Date.now() + 5_000);
  assert.equal((await signin.poll('owner-a', again.id, save)).provider.id, provider.id);
  const wrongAccount = await signin.start('owner-a', provider.id);
  subject = 'grok-test-bob';
  t.mock.timers.setTime(Date.now() + 5_000);
  await assert.rejects(signin.poll('owner-a', wrongAccount.id, save), /same Grok account/);
  assert.equal(saveCount, 2);
});

test('Grok prices apply only to available models and select a model with both lowest text rates', async () => {
  const fetchRates = async outputPrice => {
    const calls = [];
    const result = await grokModels('authorized-grant', async (address, options) => {
      calls.push(address);
      assert.equal(options.headers.authorization, 'Bearer authorized-grant');
      assert.equal(options.redirect, 'error');
      if (address.endsWith('/language-models')) return Response.json({ models: [
        { id: 'grok-standard', prompt_text_token_price: 20_000, completion_text_token_price: 60_000 },
        { id: 'grok-low', aliases: ['grok-low-latest'], prompt_text_token_price: 2_000, completion_text_token_price: outputPrice },
        { id: 'grok-hidden', prompt_text_token_price: 0, completion_text_token_price: 0 }
      ] });
      return Response.json({ data: [{ id: 'grok-standard' }, { id: 'grok-low-latest' }] });
    });
    assert.deepEqual(calls, ['https://api.x.ai/v1/models', 'https://api.x.ai/v1/language-models']);
    return result;
  };
  const priced = await fetchRates(5_000);
  assert.deepEqual(priced, [{ id: 'grok-standard', label: 'grok-standard', pricing: { inputUsdPerMillion: 2, outputUsdPerMillion: 6 } },
    { id: 'grok-low-latest', label: 'grok-low-latest', pricing: { inputUsdPerMillion: .2, outputUsdPerMillion: .5 }, lowestCost: true }]);
  assert.deepEqual(grokModelMetadata(priced, priced.map(model => model.id)), priced);
  assert.equal((await fetchRates(80_000)).some(model => model.lowestCost), false);
  assert.equal((await fetchRates(undefined)).some(model => model.lowestCost), false);
});

test('Grok account credentials stay isolated and direct replies use its OAuth token', async () => {
  const keys = new Map();
  const sessions = createGrokSessions({ read: id => keys.get(id), write: (id, value) => keys.set(id, value), remove: id => keys.delete(id),
    fetcher: async url => {
      assert.match(url, /\/revoke$/);
      return new Response(null, { status: 200 });
    } });
  await sessions.authorize('alice', { subject: 'alice', accessToken: 'a', refreshToken: 'refresh-a', expiresAt: Date.now() + 300_000 });
  await sessions.authorize('bob', { subject: 'bob', accessToken: 'b', refreshToken: 'refresh-b', expiresAt: Date.now() + 300_000 });
  await assert.rejects(sessions.authorize('alice', { subject: 'bob' }), /account changed/);
  const provider = { apiStyle: 'grok-oauth', baseUrl: 'https://api.x.ai/v1', modelMeta: [{ id: 'grok-test-model', supportedReasoningEfforts: ['low', 'high'] }] };
  const result = await completeWithProvider(provider, await sessions.access('alice'), 'grok-test-model', 'test', {
    reasoningEffort: 'low',
    fetcher: async (url, options) => {
      assert.equal(url, 'https://api.x.ai/v1/responses');
      assert.equal(options.headers.authorization, 'Bearer a');
      assert.equal(JSON.parse(options.body).store, false);
      assert.deepEqual(JSON.parse(options.body).reasoning, { effort: 'low' });
      return Response.json({ output_text: 'connected', usage: { input_tokens: 2, output_tokens: 1 } });
    }
  });
  assert.equal(result.content, 'connected');
  await assert.rejects(completeWithProvider(provider, 'a', 'grok-test-model', 'test', {
    reasoningEffort: 'medium', fetcher: () => assert.fail('An unsupported choice must not dispatch')
  }), /no longer lists the saved thinking level/);
  assert.equal(await sessions.disconnect('alice'), true);
  assert.equal(await sessions.access('bob'), 'b');
  await assert.rejects(grokModels('b', async () => new Response(null, { status: 403 })), /did not grant model access/);
});

test('two agents retain the same connection assignment on another device without syncing tokens', () => {
  const provider = { id: 'provider-test', name: 'QA Grok', apiStyle: 'grok-oauth', baseUrl: 'https://api.x.ai/v1',
    modelIds: ['grok-test-model'], hasKey: true, credentialRef: 'private-ref', secret: 'private-token' };
  const model = `provider:${provider.id}:${provider.modelIds[0]}`;
  const target = { rooms: [], memories: [], providers: [], settings: {}, agents: [
    { id: 'agent-1', model: '', transport: 'browser' }, { id: 'agent-2', model: '', transport: 'browser' }
  ] };
  const source = { ...target, providers: [provider], agents: target.agents.map(agent => ({ ...agent, model })) };
  const projected = projectGoogleWorkspaceRecords(source);
  assert.doesNotMatch(JSON.stringify(projected), /private-(?:ref|token)/);
  const changes = googleWorkspaceRecordChanges(projectGoogleWorkspaceRecords(target), projected);
  const restored = applyGoogleWorkspaceRecordChanges(target, changes);
  assert.deepEqual(restored.agents.map(agent => agent.model), [model, model]);
  assert.equal(restored.providers[0].enabled, false);
  assert.equal(restored.providers[0].hasKey, false);
});

test('device sign-out leaves the shared account and the agent assignment intact', () => {
  const model = 'provider:provider-a:grok-test-model';
  const provider = { id: 'provider-a', name: 'Grok test', baseUrl: 'https://api.x.ai/v1', apiStyle: 'grok-oauth', modelIds: ['grok-test-model'] };
  const workspace = { rooms: [], memories: [], settings: {}, providers: [{ ...provider, enabled: true, hasKey: true }],
    agents: [{ id: 'agent-1', transport: 'local-opencode', model }] };
  const signedOut = { ...workspace, providers: [{ ...provider, enabled: false, hasKey: false, requiresLocalApproval: true }] };
  assert.deepEqual(projectGoogleWorkspaceRecords(signedOut), projectGoogleWorkspaceRecords(workspace));
});

test('Grok and Codex reassignments replace one another across devices without resetting a profile', () => {
  const provider = { id: 'provider-a', name: 'QA Grok', baseUrl: 'https://api.x.ai/v1', apiStyle: 'grok-oauth', modelIds: ['grok-test-model'] };
  const grok = 'provider:provider-a:grok-test-model';
  const codex = 'harness:codex:model:test';
  const original = { id: 'agent-1', name: 'QA Profile', transport: 'local-opencode', harness: 'codex', model: codex,
    modelReasoningEffort: 'low', codexPoolAccountId: 'account-a', codexPoolWorkspaceRef: 'a'.repeat(64), bindings: { cognition: { model: codex } } };
  const originalWorkspace = { rooms: [], memories: [], settings: {}, providers: [provider], agents: [original] };
  const base = projectGoogleWorkspaceRecords(originalWorkspace);
  const fromCloud = projectGoogleWorkspaceRecords({ ...originalWorkspace, agents: [{ ...original, model: grok }] });
  const first = mergeGoogleWorkspaceRecords({ base, local: base, remote: fromCloud });
  assert.deepEqual(first.conflicts, []);
  assert.equal(first.records['codex-route:agent-1'], undefined);
  assert.deepEqual(mergeGoogleWorkspaceRecords({ base, local: fromCloud, remote: fromCloud }).records, fromCloud);
  const withGrok = applyGoogleWorkspaceRecordChanges(structuredClone(originalWorkspace), googleWorkspaceRecordChanges(base, first.records));
  assert.equal(withGrok.agents[0].model, grok);
  assert.equal(withGrok.agents[0].bindings.cognition.model, grok);
  assert.equal(withGrok.agents[0].codexPoolAccountId, '');
  assert.equal(withGrok.agents[0].name, 'QA Profile');
  const second = mergeGoogleWorkspaceRecords({ base: first.records, local: first.records, remote: base });
  assert.deepEqual(second.conflicts, []);
  assert.equal(second.records['provider-route:agent-1'], undefined);
  const withCodex = applyGoogleWorkspaceRecordChanges(withGrok, googleWorkspaceRecordChanges(first.records, second.records));
  assert.deepEqual(withCodex.agents[0], original);
});
