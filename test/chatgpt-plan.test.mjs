import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { request as httpsRequest } from 'node:https';
import { authorizedChatGPTConnection, chatGPTRegistrationMatches, readChatGPTPlanModels, refreshChatGPTSession } from '../public/chatgpt-plan.mjs';
import { beginChatGPTAuthorization, finishChatGPTAuthorization, chatGPTConnectionForAuthorization, chatGPTConnectionRecord, chatGPTModelMetadata, chatGPTRegistrationKey, createChatGPTSessions, completeWithChatGPTPlan, registeredChatGPTClientId, restoreSavedChatGPTProviderStatus } from '../public/chatgpt-plan.mjs';

const callback = 'http://127.0.0.1:4318/auth/chatgpt/callback';
const hostId = `urn:uuid:${crypto.randomUUID()}`;

test('a reset retries the ChatGPT catalog once, never token exchange or inference', async () => {
  const requests = [];
  const disconnect = (url, options) => new Promise((resolve, reject) => {
    requests.push([options.method || 'GET', new URL(url).pathname]);
    // Close the real request before sending any data. Node reports ECONNRESET.
    const request = httpsRequest(url, { method: options.method, agent: false });
    request.once('error', reject);
    request.destroy();
  });
  await assert.rejects(readChatGPTPlanModels('', disconnect), { code: 'PROVIDER_NETWORK_INTERRUPTED', message: /loading ChatGPT models/ });
  await assert.rejects(refreshChatGPTSession({}, disconnect), { code: 'ECONNRESET' });
  await assert.rejects(completeWithChatGPTPlan('', { input: [], fetcher: disconnect }), { code: 'ECONNRESET' });
  assert.deepEqual(requests, [['GET', '/v1/models'], ['GET', '/v1/models'], ['POST', '/api/accounts/oauth/token'], ['POST', '/v1/responses']]);

  requests.length = 0;
  const connection = await authorizedChatGPTConnection('same-account', {}, new Date().toISOString(), disconnect);
  assert.equal(connection.id, 'same-account');
  assert.deepEqual(connection.modelIds, []);
  assert.deepEqual(connection.modelMeta, []);
  assert.match(connection.lastError, /sign-in succeeded.*Refresh account/);
  assert.deepEqual(requests, [['GET', '/v1/models'], ['GET', '/v1/models']]);

  const session = { workspaceRef: 'provider-chatgpt-' + 'b'.repeat(32), chatGPTWorkspaceKey: 'c'.repeat(32) };
  const saved = chatGPTConnectionRecord('same-account', session, [{ id: 'existing-model', label: 'Selected model' }], new Date().toISOString());
  const reconnect = previous => authorizedChatGPTConnection(saved.id, session, new Date().toISOString(), disconnect, previous);
  const recovered = await reconnect(saved);
  assert.deepEqual(recovered.modelIds, saved.modelIds);
  assert.deepEqual(recovered.modelMeta, saved.modelMeta);
  assert.match(recovered.lastError, /last saved model list/);
  const other = await reconnect({ ...saved, chatGPTWorkspaceKey: 'd'.repeat(32) });
  assert.deepEqual(other.modelIds, []);
  assert.deepEqual(other.modelMeta, []);
});

test('an invalid first authorization code can be replaced under its issued client', async () => {
  const first = await beginChatGPTAuthorization({ callback, hostId });
  const returned = new URL(callback);
  returned.search = new URLSearchParams({ state: first.pending.state, code: 'rejected-once', client_id: 'oaiapp_retry' });
  let issued;
  await assert.rejects(finishChatGPTAuthorization(first.pending, returned, async () =>
    Response.json({ error: 'invalid_grant' }, { status: 400 })), error => {
    issued = error.retryClientId;
    return error.code === 'CHATGPT_INVALID_GRANT' && issued === 'oaiapp_retry';
  });
  const next = await beginChatGPTAuthorization({ callback, hostId, retryClientId: issued });
  const params = new URL(next.url).searchParams;
  assert.equal(params.get('client_id'), issued);
  assert.equal(params.get('ext_agent_host_id'), hostId);
  assert.equal(params.has('agent_name_hint'), false);
  assert.notEqual(next.pending.state, first.pending.state);
  assert.notEqual(next.pending.verifier, first.pending.verifier);
  await assert.rejects(finishChatGPTAuthorization(next.pending, returned, () => assert.fail('old callback must not be exchanged')), /expired or did not match/);
});

test('workspace-less reconnect uses the exact dynamic registration, even when emails match', async () => {
  const personal = { clientId: 'oaiapp_personal', subject: 'owner', useInstallationId: true };
  const business = { ...personal, clientId: 'oaiapp_business' };
  const key = await chatGPTRegistrationKey(personal);
  assert.notEqual(key, await chatGPTRegistrationKey(business));
  assert.equal(await chatGPTRegistrationKey({ ...personal, useInstallationId: false }), '');
  const first = { id: `provider-chatgpt-registration-${key}`, apiStyle: 'chatgpt-plan', enabled: false, requiresLocalApproval: true };
  const second = { ...first, id: `provider-chatgpt-registration-${await chatGPTRegistrationKey(business)}` };
  const sessions = createChatGPTSessions({ read: () => JSON.stringify(personal) });
  assert.equal(await restoreSavedChatGPTProviderStatus([first, second], sessions), true);
  assert.equal(first.hasKey, true);
  assert.equal(first.enabled, true);
  assert.equal(second.hasKey, undefined);
  const rows = [first, second];
  const { registrationId, matches } = await chatGPTRegistrationMatches(rows, personal, async () => undefined);
  assert.equal(registrationId, first.id);
  assert.deepEqual([...matches], [first]);
  assert.equal(chatGPTConnectionForAuthorization(rows, personal, undefined, matches), first);
  const legacy = { ...first, id: 'provider-legacy', credentialRef: 'local-device' };
  const existing = await chatGPTRegistrationMatches([legacy], personal, item => sessions.registration(item.credentialRef));
  assert.equal(chatGPTConnectionForAuthorization([legacy], personal, undefined, existing.matches), legacy);
  const other = await chatGPTRegistrationMatches([legacy], business, item => sessions.registration(item.credentialRef));
  assert.equal(other.matches.size, 0);
});

test('restores assignable status only when this device vault has the matching ChatGPT workspace', async () => {
  const values = new Map([['saved', JSON.stringify({ clientId: 'oaiapp_saved', subject: 'saved-subject', workspaceRef: 'provider-chatgpt-0123456789abcdef0123456789abcdef' })]]);
  const sessions = createChatGPTSessions({ read: id => values.get(id), write: async () => {}, remove: async () => {} });
  const matching = { id: 'saved', apiStyle: 'chatgpt-plan', chatGPTWorkspaceRef: 'provider-chatgpt-0123456789abcdef0123456789abcdef', hasKey: false, requiresLocalApproval: true };
  const noCredential = { id: 'missing', apiStyle: 'chatgpt-plan', chatGPTWorkspaceRef: matching.chatGPTWorkspaceRef, hasKey: false, requiresLocalApproval: true };
  const mismatched = { id: 'saved', apiStyle: 'chatgpt-plan', chatGPTWorkspaceRef: 'provider-chatgpt-abcdef0123456789abcdef0123456789', hasKey: false };
  assert.equal(await restoreSavedChatGPTProviderStatus([matching, noCredential, mismatched], sessions), true);
  assert.equal(matching.hasKey, true);
  assert.equal(matching.requiresLocalApproval, undefined);
  assert.equal(noCredential.hasKey, false);
  assert.equal(noCredential.requiresLocalApproval, true);
  assert.equal(mismatched.hasKey, false);
});

test('a workspace reauthorized under a new OAuth client keeps its saved assignment ID', async () => {
  const id = 'provider-chatgpt-' + 'a'.repeat(32);
  const workspaceRef = 'provider-chatgpt-' + 'b'.repeat(32);
  const chatGPTWorkspaceKey = 'c'.repeat(32);
  const session = { clientId: 'oaiapp_current', subject: 'owner', workspaceRef, chatGPTWorkspaceKey };
  const existing = { id, apiStyle: 'chatgpt-plan', chatGPTWorkspaceKey };
  assert.equal(chatGPTConnectionForAuthorization([existing], session), existing);

  const saved = { ...chatGPTConnectionRecord(id, session, [], new Date().toISOString()), hasKey: false };
  const sessions = createChatGPTSessions({ read: key => key === id ? JSON.stringify(session) : undefined });
  assert.equal(await restoreSavedChatGPTProviderStatus([saved], sessions), true);
  assert.equal(saved.id, id);
  assert.equal(saved.hasKey, true);
  assert.equal(chatGPTConnectionForAuthorization([saved], session), saved);
  const synced = { ...existing, enabled: false, hasKey: false, requiresLocalApproval: true };
  assert.equal(await restoreSavedChatGPTProviderStatus([synced], sessions), true);
  assert.equal(synced.enabled, true);
  assert.equal(synced.chatGPTWorkspaceRef, workspaceRef);
  const different = { ...saved, chatGPTWorkspaceKey: 'd'.repeat(32) };
  assert.equal(chatGPTConnectionForAuthorization([different], session), undefined);
});

test('explicit reconnect can recover a legacy row after local credential loss without guessing a workspace', () => {
  const saved = { id: 'provider-legacy', apiStyle: 'chatgpt-plan', name: 'owner@example.com', hasKey: false };
  const session = { email: 'Owner@example.com', emailVerified: true };
  assert.throws(() => chatGPTConnectionForAuthorization([saved], session), /choose Sign in again or Reconnect/);
  assert.equal(chatGPTConnectionForAuthorization([saved], session, saved.id), saved);
  assert.throws(() => chatGPTConnectionForAuthorization([saved], { ...session, emailVerified: false }, saved.id), /same ChatGPT account/);
  assert.throws(() => chatGPTConnectionForAuthorization([saved], { ...session, email: 'other@example.com' }, saved.id), /same ChatGPT account/);
  const bound = { ...saved, chatGPTWorkspaceKey: 'a'.repeat(32) };
  assert.throws(() => chatGPTConnectionForAuthorization([bound], { ...session, chatGPTWorkspaceKey: 'b'.repeat(32) }, bound.id), /same ChatGPT account/);
});

test('forget removes the protected session only when the saved connection removal succeeds', async () => {
  const credentials = new Map([['existing', JSON.stringify({ refreshToken: 'synthetic' })]]);
  const sessions = createChatGPTSessions({
    read: id => credentials.get(id), write: (id, value) => credentials.set(id, value), remove: id => credentials.delete(id),
    fetcher: () => assert.fail('Removing a local connection must not revoke another provider registration')
  });
  await assert.rejects(sessions.forget('existing', () => { throw new Error('Write failed'); }), /Write failed/);
  assert.ok(credentials.has('existing'));
  assert.equal(await sessions.forget('existing', () => 'removed'), 'removed');
  assert.equal(credentials.has('existing'), false);
  assert.equal(await sessions.forget('missing', () => 'removed stale row'), 'removed stale row');
});

test('ChatGPT credit references pick the cheapest available model without adding models or inventing rates', () => {
  const models = chatGPTModelMetadata([{ id: 'gpt-6.2-sol', label: 'Sol' }, { id: 'gpt-6-luna', label: 'Luna' }],
    ['gpt-6.2-sol', 'provider-preview', 'gpt-6-luna']);
  assert.deepEqual(models.map(model => model.id), ['gpt-6.2-sol', 'provider-preview', 'gpt-6-luna']);
  assert.equal(models[0].planCreditReference.multiplier, 20);
  assert.equal(models[1].planCreditReference, undefined);
  assert.equal(models[2].planCreditReference.multiplier, 1);
  assert.equal(models.find(model => model.lowestCost)?.id, 'gpt-6-luna');
  assert.equal(chatGPTModelMetadata([], ['provider-preview']).some(model => model.lowestCost), false);
  assert.equal(chatGPTModelMetadata([], ['gpt-6.2-sol', 'gpt-6.1-terra']).find(model => model.lowestCost)?.id, 'gpt-6.1-terra');
});

test('ChatGPT OAuth reports provider error details without exposing callback credentials', async () => {
  const { pending } = await beginChatGPTAuthorization({ callback, hostId });
  const url = new URL(callback);
  url.search = new URLSearchParams({ state: pending.state, error: 'access_denied',
    error_code: '3p_delegated_access_policy_denied', error_description: 'Your organization restricts access to this app.' });
  const noExchange = () => assert.fail('A rejected callback must never exchange a token.');
  await assert.rejects(finishChatGPTAuthorization(pending, url.href, noExchange),
    /access_denied.*3p_delegated_access_policy_denied.*Your organization restricts access to this app/);
  const secret = 'ab12cd34ef56gh78ij90kl12mn34op56qr';
  url.searchParams.set('code', secret);
  url.searchParams.set('error_description', `Provider echoed the code ${secret}`);
  await assert.rejects(finishChatGPTAuthorization(pending, url.href, noExchange), error => {
    assert.match(error.message, /access_denied/);
    assert.doesNotMatch(error.message, new RegExp(secret));
    return true;
  });
  url.searchParams.set('state', 'different');
  await assert.rejects(finishChatGPTAuthorization(pending, url.href, noExchange), /expired or did not match/);
});

test('ChatGPT OAuth validates state, nonce, signature and granted plan scope before returning credentials', async () => {
  await assert.rejects(beginChatGPTAuthorization({ callback }), /installation ID/);
  const { pending, url } = await beginChatGPTAuthorization({ callback, hostId, previous: { clientId: 'oaiapp_test', subject: 'test-subject' } });
  const query = new URL(url).searchParams;
  assert.equal(query.get('client_id'), 'oaiapp_test');
  assert.equal(query.has('agent_name_hint'), false);
  assert.equal(query.get('redirect_uri'), callback);
  assert.equal(query.get('code_challenge_method'), 'S256');
  assert.equal(query.get('code_challenge').length, 43);
  const responseUrl = `${callback}?code=example&client_id=oaiapp_test&state=${pending.state}`;
  await assert.rejects(finishChatGPTAuthorization(pending, `${responseUrl}&state=changed`, () => assert.fail('Unexpected token request')), /did not match/);
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const part = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const header = part({ alg: 'RS256', kid: 'test-jwk' });
  let allowed = true;
  let nonce = pending.nonce;
  const fetcher = async (url, options) => {
    if (url.endsWith('/oauth/token')) {
      assert.equal(new URLSearchParams(options.body).get('code_verifier'), pending.verifier);
      const unsigned = `${header}.${part({ iss: 'https://auth.openai.com', aud: 'oaiapp_test', exp: Math.floor(Date.now() / 1000) + 600, nonce, sub: 'test-subject' })}`;
      return Response.json({ access_token: 'test-access', token_type: 'Bearer', refresh_token: 'test-refresh', expires_in: 900,
        scope: allowed ? 'offline_access chatgpt.tokens.use.direct' : 'offline_access', id_token: `${unsigned}.${sign('sha256', Buffer.from(unsigned), privateKey).toString('base64url')}` });
    }
    assert.equal(url, 'https://auth.openai.com/.well-known/jwks.json');
    return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'test-jwk' }] });
  };
  assert.equal((await finishChatGPTAuthorization(pending, responseUrl, fetcher)).subject, 'test-subject');
  allowed = false;
  await assert.rejects(finishChatGPTAuthorization(pending, responseUrl, fetcher), /did not grant plan usage/);
  nonce = 'other-attempt';
  await assert.rejects(finishChatGPTAuthorization(pending, responseUrl, fetcher), /did not verify/);
});

test('first sign-in opens provider registration and saves the issued client for the selected workspace', async () => {
  const { pending, url } = await beginChatGPTAuthorization({ callback, hostId });
  assert.ok(pending.expiresAt - Date.now() >= 14 * 60_000, 'the browser authorization flow has time to complete');
  const query = new URL(url).searchParams;
  assert.equal(query.get('client_id'), 'dynamic_agent_client');
  assert.equal(query.get('agent_name_hint'), 'HexiGrid');
  assert.equal(query.get('ext_agent_host_id'), hostId);
  assert.equal(query.has('id_token_hint'), false);
  assert.equal(query.has('login_hint'), false);
  const clientId = 'oaiapp_fixture_registration';
  const returned = `${callback}?state=${pending.state}&code=fixture`;
  await assert.rejects(finishChatGPTAuthorization(pending, returned, () => assert.fail('Missing issued client reached token exchange')), /complete account authorization/);
  await assert.rejects(finishChatGPTAuthorization(pending, `${returned}&client_id=${clientId}&client_id=oaiapp_other`,
    () => assert.fail('Ambiguous client reached token exchange')), /complete account authorization/);
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const part = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const unsigned = `${part({ alg: 'RS256', kid: 'fixture' })}.${part({ iss: 'https://auth.openai.com', aud: clientId,
    exp: Math.floor(Date.now() / 1000) + 600, nonce: pending.nonce, sub: 'owner-subject',
    email: 'qa@example.test', 'https://api.openai.com/auth': { chatgpt_account_id: 'business-fixture', chatgpt_plan_type: 'business' } })}`;
  const session = await finishChatGPTAuthorization(pending, `${returned}&client_id=${clientId}`, async (address, options) => {
    if (address.endsWith('/.well-known/jwks.json')) return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'fixture' }] });
    const request = new URLSearchParams(options.body);
    assert.equal(request.get('client_id'), clientId);
    assert.equal(request.get('code_verifier'), pending.verifier);
    return Response.json({ access_token: 'test-access', token_type: 'Bearer', refresh_token: 'test-refresh', expires_in: 900,
      scope: 'offline_access chatgpt.tokens.use.direct', id_token: `${unsigned}.${sign('sha256', Buffer.from(unsigned), privateKey).toString('base64url')}` });
  });
  assert.equal(session.clientId, clientId);
  assert.equal(session.plan, 'business');
  const reconnect = new URL((await beginChatGPTAuthorization({ callback, hostId, previous: session })).url);
  assert.equal(reconnect.searchParams.get('client_id'), clientId);
  assert.equal(reconnect.searchParams.get('ext_agent_host_id'), hostId);
  assert.equal(reconnect.searchParams.has('agent_name_hint'), false);
  assert.equal(reconnect.searchParams.has('id_token_hint'), false);
});

test('a registered HexiGrid client can add separate accounts without provider-side agent registration', async () => {
  assert.equal(registeredChatGPTClientId({ clientId: 'sk-not-a-client' }), '');
  const clientId = registeredChatGPTClientId({ clientId: 'oaiapp_hexigrid_test' });
  const { pending, url } = await beginChatGPTAuthorization({ callback, registeredClientId: clientId });
  const query = new URL(url).searchParams;
  assert.equal(query.get('client_id'), clientId);
  assert.equal(query.get('prompt'), 'select_account');
  assert.equal(query.has('ext_agent_host_id'), false);
  assert.equal(query.has('agent_name_hint'), false);
  const returned = `${callback}?state=${pending.state}&code=first-authorization`;
  await assert.rejects(finishChatGPTAuthorization(pending, `${returned}&client_id=oaiapp_other`, () => assert.fail('Unexpected token request')), /complete account authorization/);
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const part = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const claims = { iss: 'https://auth.openai.com', aud: clientId, exp: Math.floor(Date.now() / 1000) + 600,
    nonce: pending.nonce, sub: 'account-a', email: 'qa@example.test' };
  const unsigned = `${part({ alg: 'RS256', kid: 'fixture' })}.${part(claims)}`;
  const session = await finishChatGPTAuthorization(pending, returned, async (address, options) => {
    if (address.endsWith('/.well-known/jwks.json')) return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'fixture' }] });
    const request = new URLSearchParams(options.body);
    assert.equal(request.get('client_id'), clientId);
    assert.equal(request.get('code_verifier'), pending.verifier);
    return Response.json({ access_token: 'test-access', token_type: 'Bearer', refresh_token: 'test-refresh', expires_in: 900,
      scope: 'offline_access chatgpt.tokens.use.direct', id_token: `${unsigned}.${sign('sha256', Buffer.from(unsigned), privateKey).toString('base64url')}` });
  });
  const vault = new Map();
  const manager = createChatGPTSessions({ read: key => vault.get(key), write: (key, value) => vault.set(key, value), remove: key => vault.delete(key) });
  const first = chatGPTConnectionRecord('provider-a', session, [{ id: 'model-a', label: 'Model A' }], new Date().toISOString());
  assert.equal(first.name, claims.email);
  assert.deepEqual(first.modelIds, ['model-a']);
  assert.doesNotMatch(JSON.stringify(first), /test-access|test-refresh/);
  await manager.add(first.id, session);
  await manager.add('provider-b', { ...session, accessToken: 'other-workspace-token' });
  await assert.rejects(manager.add(first.id, session), /already exists/);
  const previous = await manager.registration(first.id);
  const reconnect = new URL((await beginChatGPTAuthorization({ callback, previous })).url);
  assert.equal(reconnect.searchParams.has('ext_agent_host_id'), false);
  assert.equal(await manager.access(first.id), 'test-access');
  await manager.discard(first.id);
  assert.equal(await manager.access('provider-b'), 'other-workspace-token');
});

test('separate ChatGPT connections keep separate tokens, and overlapping uses refresh once', async () => {
  const saved = new Map(Object.entries({
    a: JSON.stringify({ clientId: 'oaiapp_a', subject: 'subject-a', expiresAt: 0, refreshToken: 'old-refresh', scopes: ['chatgpt.tokens.use.direct'] }),
    b: JSON.stringify({ clientId: 'oaiapp_b', subject: 'subject-b', expiresAt: Date.now() + 600_000, accessToken: 'token-b' })
  }));
  let refreshes = 0;
  const manager = createChatGPTSessions({ read: key => saved.get(key), write: (key, value) => saved.set(key, value), remove: key => saved.delete(key),
    fetcher: async (_url, options) => {
      assert.equal(new URLSearchParams(options.body).get('client_id'), 'oaiapp_a');
      refreshes++;
      return Response.json({ access_token: 'updated-a', refresh_token: 'updated-refresh', expires_in: 900, token_type: 'Bearer' });
    } });
  assert.deepEqual(await Promise.all([manager.access('a'), manager.access('a'), manager.access('b')]), ['updated-a', 'updated-a', 'token-b']);
  assert.equal(refreshes, 1);
  assert.equal(JSON.parse(saved.get('a')).refreshToken, 'updated-refresh');
  const registration = await manager.registration('a');
  const { url } = await beginChatGPTAuthorization({ callback, hostId, previous: registration });
  assert.equal(new URL(url).searchParams.get('client_id'), 'oaiapp_a');
  await assert.rejects(manager.replace('b', { clientId: 'oaiapp_a', subject: 'different' }), /saved ChatGPT connection changed/);
  assert.equal(await manager.access('b'), 'token-b');
});

test('account refresh reports a newer signed plan for the same workspace and keeps token rotation scoped', async () => {
  const clientId = 'oaiapp_fixture';
  const { pending } = await beginChatGPTAuthorization({ callback, registeredClientId: clientId });
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwtPart = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  let plan = 'plus', workspace = 'workspace-a', issuedAt = now - 120, renewals = 0, returnIdentity = true;
  let catalogBody = { models: [{ slug: 'available-model', visibility: 'list', display_name: 'Available model' }] };
  const vault = new Map();
  const fetcher = async (url, options) => {
    if (url.endsWith('/jwks.json')) return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'fixture' }] });
    if (url.endsWith('/models')) {
      assert.match(options.headers.authorization, /^Bearer fixture-access-\d+$/);
      return Response.json(catalogBody);
    }
    assert.equal(url, 'https://auth.openai.com/api/accounts/oauth/token');
    const form = new URLSearchParams(options.body);
    if (form.get('grant_type') === 'refresh_token') {
      assert.equal(form.get('refresh_token'), `fixture-refresh-${renewals}`);
      renewals++;
    }
    const payload = `${jwtPart({ alg: 'RS256', kid: 'fixture' })}.${jwtPart({ iss: 'https://auth.openai.com', aud: clientId,
      nonce: pending.nonce, sub: 'same-user', iat: issuedAt, exp: now + 900,
      'https://api.openai.com/auth': { chatgpt_account_id: workspace, chatgpt_plan_type: plan } })}`;
    return Response.json({ access_token: `fixture-access-${renewals}`, refresh_token: `fixture-refresh-${renewals}`, token_type: 'Bearer', expires_in: 900,
      scope: 'offline_access chatgpt.tokens.use.direct', ...(returnIdentity ? { id_token: `${payload}.${sign('sha256', Buffer.from(payload), privateKey).toString('base64url')}` } : {}) });
  };
  const first = await finishChatGPTAuthorization(pending, `${callback}?state=${pending.state}&code=fixture`, fetcher);
  const manager = createChatGPTSessions({ read: id => vault.get(id), write: (id, value) => vault.set(id, value), remove: id => vault.delete(id), fetcher });
  await manager.add(first.workspaceRef, first);
  const initial = await manager.catalog(first.workspaceRef);
  assert.equal(initial.planReport.chatGPTReportedPlan, 'plus');
  assert.equal(renewals, 0);
  plan = 'business'; issuedAt = now - 5;
  const refreshed = await manager.catalog(first.workspaceRef, { force: true });
  assert.deepEqual(refreshed.planReport, { chatGPTReportedPlan: 'business', chatGPTPlanReportedAt: new Date(issuedAt * 1000).toISOString() });
  assert.equal(refreshed.models[0].id, 'available-model');
  assert.doesNotMatch(JSON.stringify(refreshed), /fixture-(access|refresh)-/);
  returnIdentity = false;
  const withoutIdentity = await manager.catalog(first.workspaceRef, { force: true });
  assert.deepEqual(withoutIdentity.planReport, refreshed.planReport);
  catalogBody = { models: [] };
  assert.deepEqual((await manager.catalog(first.workspaceRef, { force: true })).models, []);
  catalogBody = {};
  await assert.rejects(manager.catalog(first.workspaceRef, { force: true }), /did not return a model list/);
  const stored = vault.get(first.workspaceRef);
  returnIdentity = true; workspace = 'workspace-b';
  await assert.rejects(manager.catalog(first.workspaceRef, { force: true }), /different workspace during renewal/);
  assert.equal(vault.get(first.workspaceRef), stored);
});

test('uses the published account inference endpoint and requires a completed stream', async () => {
  const events = [{ type: 'response.output_text.delta', delta: 'Hello' }, { type: 'response.completed', response: { usage: { input_tokens: 4, output_tokens: 1 } } }];
  const fetcher = async (url, options) => {
    assert.equal(url, 'https://api.openai.com/v1/responses');
    assert.deepEqual(JSON.parse(options.body), { model: 'listed-model', input: [{ role: 'user', content: 'Hello' }], store: false, stream: true });
    return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''));
  };
  const config = { model: 'listed-model', input: 'Hello', fetcher };
  assert.deepEqual(await completeWithChatGPTPlan('test-access', config), { content: 'Hello', inputTokens: 4, outputTokens: 1 });
  await assert.rejects(completeWithChatGPTPlan('test-access', { ...config, maxOutputTokens: 100, fetcher: () => assert.fail('Hard cap must block dispatch') }), /cannot enforce an output-token limit/);
  events.pop();
  await assert.rejects(completeWithChatGPTPlan('test-access', config), /did not complete/);
});

test('ChatGPT plan preserves history and translates browser media without sending unsupported fields', async () => {
  await completeWithChatGPTPlan('fixture', { model: 'listed-model', input: [
    { role: 'system', content: 'Agent context' }, { role: 'assistant', content: 'Prior reply' },
    { role: 'user', content: [{ type: 'text', text: 'Look' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,Zml4dHVyZQ==' } }] }
  ], fetcher: async (_url, { body }) => {
    assert.deepEqual(JSON.parse(body), { model: 'listed-model', store: false, stream: true, input: [
      { role: 'developer', content: 'Agent context' }, { role: 'assistant', content: 'Prior reply' },
      { role: 'user', content: [{ type: 'input_text', text: 'Look' }, { type: 'input_image', image_url: 'data:image/png;base64,Zml4dHVyZQ==' }] }
    ] });
    return new Response('data: {"type":"response.output_text.delta","delta":"OK"}\n\ndata: {"type":"response.completed","response":{}}\n\n');
  } });
});

test('ChatGPT plan distinguishes usage denial before and during the response without exposing private diagnostics', async () => {
  const error = { code: 'subscription_sharing_usage_limit_exceeded', message: 'private fixture body' };
  for (const response of [Response.json({ error }, { status: 429, headers: { 'x-request-id': 'req-fixture' } }),
    new Response(`data: {"type":"response.output_text.delta","delta":"unfinished"}\n\ndata: ${JSON.stringify({ type: 'response.failed', response: { error } })}\n\n`, { headers: { 'x-request-id': 'req-fixture' } })]) {
    await assert.rejects(completeWithChatGPTPlan('fixture', { model: 'listed-model', input: 'hello', fetcher: () => response }), actual => {
      assert.equal(actual.code, error.code);
      assert.equal(actual.status, response.status);
      assert.equal(actual.requestId, 'req-fixture');
      assert.match(actual.message, /reached its ChatGPT plan usage limit/);
      assert.doesNotMatch(actual.message, /private fixture/);
      return true;
    });
  }
});
