import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { generateKeyPairSync, sign, webcrypto } from 'node:crypto';
import vm from 'node:vm';
import '../public/model-cost-policy.js';
import * as chatModes from '../public/chat-work-mode.mjs';
import { applyGoogleWorkspaceRecordChanges, openGoogleWorkspaceRecords, projectGoogleWorkspaceRecords,
  sealGoogleWorkspaceRecords } from '../public/google-workspace-backup.mjs';

const browserChat = await readFile(new URL('../public/on-device-chat.js', import.meta.url), 'utf8');
function loadChatPolicy(window) {
  window.HexiGridModelCostPolicy = globalThis.HexiGridModelCostPolicy;
  window.HexiGridChatWorkMode = chatModes;
  vm.runInNewContext(browserChat, { window, TextEncoder });
}

test('Android connects distinct Hugging Face accounts and keeps profile assignments through reconnect', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  let state, subject = 'first', allowInference = true, failCommit = false, catalogChanged = false;
  let rejectCatalog = false;
  let catalogGate;
  const keys = new Map(), requests = [], revoked = [], thinking = [], access = [];
  const clientId = '10000000-0000-4000-8000-000000000001';
  const window = {
    HexiGridBrowserVault: { setup: async (_, value) => { state = structuredClone(value); }, read: () => structuredClone(state),
      write: async value => { state = structuredClone(value); }, status: async () => ({ configured: true, unlocked: true }),
      writeProjection: async (project, authorize) => {
        authorize?.(state);
        const projected = project(structuredClone(state));
        if (failCommit) throw new Error('Storage failed');
        state = projected;
      }
    },
    HexiGridAndroidProviderKeys: { put: async (id, value) => keys.set(id, value), get: async id => keys.get(id), remove: async id => keys.delete(id) }
  };
  loadChatPolicy(window);
  const callProvider = async (url, options) => {
    requests.push({ url, authorization: options.headers.authorization });
    const fields = new URLSearchParams(options.body);
    if (url === 'https://huggingface.co/oauth/device') {
      assert.equal(fields.get('client_id'), clientId);
      assert.equal(fields.get('scope'), 'openid profile inference-api');
      return Response.json({ device_code: 'private-code', user_code: 'HF89AW', verification_uri: 'https://huggingface.co/oauth/device', expires_in: 300 });
    }
    if (url === 'https://huggingface.co/oauth/token') {
      assert.equal(fields.get('client_id'), clientId);
      assert.equal(fields.get('device_code'), 'private-code');
      return Response.json({ access_token: `${subject}-fixture-secret`, refresh_token: `${subject}-fixture-refresh`, token_type: 'bearer', expires_in: 900,
        scope: allowInference ? 'openid profile inference-api' : 'openid profile' });
    }
    if (url === 'https://huggingface.co/oauth/userinfo') return Response.json({ sub: subject, preferred_username: 'same-display-label' });
    if (url === 'https://router.huggingface.co/v1/models') {
      if (catalogGate) { catalogGate.started(); await catalogGate.pending; }
      if (rejectCatalog) return new Response(null, { status: 503 });
      return Response.json({ data: [{ id: 'org/qa-model', architecture: { output_modalities: ['text'] },
      reasoning: { supported_efforts: ['high', 'low'], default_effort: 'high' },
      providers: [{ provider: 'hosted', status: 'live', supported_parameters: ['reasoning'], pricing: { input: 0.04, output: 0.06 } },
        ...(catalogChanged ? [{ provider: 'second-host', status: 'live', pricing: { input: 0.01, output: 0.02 } }] : [])] }] });
    }
    if (url === 'https://router.huggingface.co/v1/chat/completions') {
      const payload = JSON.parse(options.body);
      assert.equal(payload.model, 'org/qa-model:hosted');
      const prompt = payload.messages.find(message => message.role === 'system')?.content || '';
      access.push([prompt.match(/work mode in this chat is (\w+)/)?.[1], prompt.match(/Approval setting: ([^.]+)/)?.[1]]);
      thinking.push(payload.reasoning_effort);
      return Response.json({ choices: [{ message: { content: `Reply from ${options.headers.authorization.split(' ')[1].split('-')[0]}.` } }],
        usage: { prompt_tokens: 10, completion_tokens: 4 } });
    }
    if (url === 'https://huggingface.co/api/credentials/revoke') {
      revoked.push(JSON.parse(options.body).credentials[0]);
      return new Response(null, { status: 202 });
    }
    assert.fail(`Unexpected test request ${url}`);
  };
  window.HexiGridAndroidProviderHttp = { fetch: callProvider };
  const context = vm.createContext({ window, URL, crypto: webcrypto, structuredClone, AbortController, AbortSignal, Date, TextEncoder, navigator: { onLine: true },
    fetch: async (url, options) => url === '/huggingface-oauth-client.json' ? Response.json({ clientId }) : callProvider(url, options),
    location: { origin: 'https://localhost', protocol: 'https:' } });
  const moduleImports = source => source.replace(/import\('\/(huggingface-oauth|provider-reasoning|oauth-sessions)\.mjs'\)/g,
    (_, module) => `import('${new URL(`../public/${module}.mjs`, import.meta.url).href}')`);
  const vmOptions = { importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER };
  vm.runInContext(moduleImports(await readFile(new URL('../public/browser-providers.js', import.meta.url), 'utf8')), context, vmOptions);
  const source = await readFile(new URL('../public/standalone-runtime.js', import.meta.url), 'utf8');
  vm.runInContext(moduleImports(source), context, vmOptions);
  const request = window.HexiGridStandalone.request;
  const post = (path, body) => request(path, { method: 'POST', body: JSON.stringify(body) });
  await post('/api/auth/setup', { password: 'fixture' });
  const empty = structuredClone(state);
  const route = '/api/providers/huggingface-signin';
  assert.equal((await request(route)).available, true);
  const connect = async (account, providerId) => {
    subject = account;
    const attempt = await post(route, { action: 'start', providerId });
    assert.equal(attempt.code, 'HF89AW');
    assert.doesNotMatch(JSON.stringify(attempt), /private-code/);
    t.mock.timers.setTime(Date.now() + 5_000);
    return (await post(route, { action: 'poll', id: attempt.id })).provider;
  };
  const first = await connect('first');
  allowInference = false;
  await assert.rejects(connect('denied'), /did not grant/);
  allowInference = true;
  const second = await connect('second');
  assert.notEqual(first.id, second.id);
  assert.equal(first.name, second.name);
  const model = `provider:${first.id}:org/qa-model:hosted`;
  const { agent } = await post('/api/agents', { name: 'QA assigned profile', model, modelReasoningEffort: 'high' });
  const { agent: helper } = await post('/api/agents', { name: 'QA second profile', model, approvalPolicy: 'ask' });
  assert.equal(agent.modelReasoningEffort, 'high');
  const setEffort = (profile, modelReasoningEffort) => request(`/api/agents/${profile.id}`, { method: 'PATCH', body: JSON.stringify({ modelReasoningEffort }) });
  await assert.rejects(setEffort(agent, 'medium'), /supported by the selected provider model/);
  assert.equal(keys.size, 2);
  await import('../public/browser-crypto.js');
  const records = projectGoogleWorkspaceRecords(state);
  const account = 'fixture-google-owner', key = '8'.repeat(64);
  const envelope = await sealGoogleWorkspaceRecords({ subject: account, baseFileId: 'fixture-hugging-face-base', records }, key);
  assert.equal(envelope.purpose, 'google-workspace-records-v21');
  const restored = await openGoogleWorkspaceRecords({ subject: account, envelope }, key);
  assert.deepEqual(restored.records[`provider-route:${agent.id}`], { model, modelReasoningEffort: 'high' });
  const changes = Object.entries(restored.records).filter(([id]) => id.startsWith('provider:'))
    .map(([id, after]) => ({ key: id, before: null, after }));
  empty.agents.push({ id: agent.id, transport: 'browser', model: '' });
  const fresh = applyGoogleWorkspaceRecordChanges(empty, [...changes, { key: `provider-route:${agent.id}`, before: null, after: restored.records[`provider-route:${agent.id}`] }]);
  assert.equal(fresh.agents.find(item => item.id === agent.id).modelReasoningEffort, 'high');
  assert.equal(fresh.providers.find(item => item.id === first.id).requiresLocalApproval, true);
  assert.doesNotMatch(JSON.stringify(changes), /fixture-secret|fixture-refresh|credentialRef/);
  await assert.rejects(connect('second', first.id), /same Hugging Face account/);
  failCommit = true;
  await assert.rejects(connect('first', first.id), /Storage failed/);
  failCommit = false;
  assert.equal(keys.size, 2);
  catalogChanged = true;
  const refreshAccount = () => post(`/api/providers/${first.id}/test`, {});
  rejectCatalog = true;
  await assert.rejects(refreshAccount(), error => error.status === 502 && error.body.provider.id === first.id &&
    Boolean(error.body.provider.lastError) && !Object.hasOwn(error.body.provider, 'credentialRef'));
  rejectCatalog = false;
  await refreshAccount();
  const refreshed = state.providers.find(item => item.id === first.id);
  assert.equal(refreshed.lastError, '');
  assert.equal(refreshed.modelMeta.find(item => item.lowestCost).id, 'org/qa-model:second-host');
  assert.ok(refreshed.modelIds.includes('org/qa-model:hosted'));
  const { room } = await post('/api/rooms', { name: 'QA chat by Codex', agentIds: [agent.id, helper.id] });
  const patch = (path, body) => request(path, { method: 'PATCH', body: JSON.stringify(body) });
  await patch(`/api/rooms/${room.id}/work-mode`, { mode: 'plan', expectedMode: 'converse' });
  const denied = await post(`/api/rooms/${room.id}/messages`, { content: 'Check model access.', agentIds: [agent.id] });
  assert.match(denied.room.messages.at(-1).content, /unavailable on this device/);
  assert.equal(thinking.length, 0, 'metered inference requires an explicit model-policy choice');
  await patch('/api/settings', { modelPolicy: 'all-models' });
  const answered = await post(`/api/rooms/${room.id}/messages`, { content: 'Say which account you used.' });
  assert.deepEqual(Array.from(answered.room.messages.filter(message => message.role === 'agent'), message => message.content), ['Reply from first.', 'Reply from first.']);
  assert.deepEqual(requests.filter(row => row.url.endsWith('/chat/completions')).map(row => row.authorization), ['Bearer first-fixture-secret', 'Bearer first-fixture-secret']);
  assert.deepEqual(thinking, ['high', undefined]);
  assert.deepEqual(access, [['Plan', 'Review'], ['Plan', 'Always ask']]);
  await patch(`/api/rooms/${room.id}/approval-policy`, { approvalPolicy: 'full', expectedApprovalPolicy: 'review', expectedOverride: '' });
  assert.equal((await setEffort(agent, 'low')).agent.modelReasoningEffort, 'low');
  await post(`/api/rooms/${room.id}/messages`, { content: 'Check the new setting.', agentIds: [agent.id] });
  assert.equal(thinking.at(-1), 'low');
  assert.deepEqual(access.at(-1), ['Plan', 'Full access'], 'a chat override leaves the work mode alone');
  await patch(`/api/rooms/${room.id}/approval-policy`, { approvalPolicy: '', expectedApprovalPolicy: 'full', expectedOverride: 'full' });
  assert.equal((await setEffort(agent, '')).agent.modelReasoningEffort, '');
  assert.deepEqual(projectGoogleWorkspaceRecords(state)[`provider-route:${agent.id}`], { model });
  const pendingCatalog = Promise.withResolvers();
  const catalogStarted = Promise.withResolvers();
  catalogGate = { started: catalogStarted.resolve, pending: pendingCatalog.promise };
  const staleRefresh = assert.rejects(refreshAccount(), /saved connection changed during the check/);
  await catalogStarted.promise;
  const disconnected = await request(`/api/providers/${first.id}`, { method: 'DELETE' });
  catalogGate = undefined;
  pendingCatalog.resolve();
  await staleRefresh;
  assert.equal(disconnected.provider.hasKey, false);
  assert.deepEqual(revoked, ['first-fixture-refresh']);
  assert.equal(keys.size, 1);
  const renamed = await request(`/api/agents/${agent.id}`, { method: 'PATCH', body: JSON.stringify({ name: 'QA renamed by Codex' }) });
  assert.equal(renamed.agent.model, model);
  const priorDispatches = thinking.length;
  const unavailable = await post(`/api/rooms/${room.id}/messages`, { content: 'Keep using your assigned account.', agentIds: [agent.id] });
  assert.match(unavailable.room.messages.at(-1).content, /Reconnect its account in Connections/);
  assert.equal(thinking.length, priorDispatches);
  const reconnected = await connect('first', first.id);
  assert.equal(reconnected.id, first.id);
  assert.ok(reconnected.modelIds.includes('org/qa-model:hosted'));
  assert.deepEqual(state.agents.filter(item => item.model === model).map(item => item.id), [agent.id, helper.id]);
  assert.equal(keys.size, 2);
  const continued = await post(`/api/rooms/${room.id}/messages`, { content: 'Try the same connection again.', agentIds: [agent.id] });
  assert.equal(continued.room.messages.at(-1).content, 'Reply from first.');
  assert.deepEqual(access.at(-1), ['Plan', 'Review']);

  const beforeChange = thinking.length;
  const readKey = window.HexiGridAndroidProviderKeys.get;
  window.HexiGridAndroidProviderKeys.get = async key => {
    window.HexiGridAndroidProviderKeys.get = readKey;
    await patch(`/api/agents/${agent.id}`, { approvalPolicy: 'ask', expectedApprovalPolicy: '' });
    return readKey(key);
  };
  const changed = await post(`/api/rooms/${room.id}/messages`, { content: 'Check the updated permissions.', agentIds: [agent.id] });
  assert.equal(thinking.length, beforeChange, 'access changed during authorization, so the old request must not reach the provider');
  assert.match(changed.room.messages.at(-1).content, /agent access/);
});

test('Android provider keys migrate, rotate safely, and are omitted from backups', async () => {
  let saved, failWrite = false, backup, usedKey;
  const keys = new Map();
  const vault = {
    setup: async (_, value) => { saved = structuredClone(value); },
    read: () => structuredClone(saved),
    write: async value => { if (failWrite) { failWrite = false; throw new Error('storage failed'); } saved = structuredClone(value); },
    status: async () => ({ configured: true, unlocked: true })
  };
  const context = vm.createContext({ window: {}, crypto: webcrypto, URL, structuredClone, AbortController, AbortSignal,
    location: { origin: 'https://localhost', protocol: 'https:' }, navigator: { onLine: true } });
  context.window = context;
  context.HexiGridBrowserVault = vault;
  context.HexiGridAndroidProviderKeys = {
    put: async (ref, value) => { keys.set(ref, value); }, get: async ref => keys.get(ref), remove: async ref => { keys.delete(ref); }
  };
  context.HexiGridBrowserCrypto = { encryptWithPassphrase: async value => { backup = value; return {}; } };
  context.HexiGridBrowserProviders = { cleanUrl: value => value, usageBudgetFeedback: () => ({}),
    discover: async (_, secret) => { usedKey = secret; return { models: [{ id: 'model' }], message: 'connected' }; } };
  vm.runInContext(await readFile(new URL('../public/standalone-runtime.js', import.meta.url), 'utf8'), context);
  const request = context.HexiGridStandalone.request;
  await request('/api/auth/setup', { method: 'POST', body: JSON.stringify({ password: 'fixture' }) });
  const created = await request('/api/providers', { method: 'POST', body: JSON.stringify({ name: 'Example', baseUrl: 'https://example.test', apiKey: 'first-key', models: 'model' }) });
  const id = created.provider.id;
  assert.equal(created.provider.hasKey, true);
  assert.doesNotMatch(JSON.stringify(saved), /first-key/);
  const originalRef = saved.providers[0].credentialRef;
  assert.equal(keys.get(originalRef), 'first-key');
  await request(`/api/providers/${id}/test`, { method: 'POST' });
  assert.equal(usedKey, 'first-key');
  failWrite = true;
  await assert.rejects(request(`/api/providers/${id}/key`, { method: 'PUT', body: JSON.stringify({ apiKey: 'new-key' }) }), /storage failed/);
  assert.equal(keys.size, 1);
  assert.equal(keys.get(originalRef), 'first-key');
  await request(`/api/providers/${id}/key`, { method: 'PUT', body: JSON.stringify({ apiKey: 'new-key' }) });
  assert.equal(keys.has(originalRef), false);
  assert.equal(keys.get(saved.providers[0].credentialRef), 'new-key');
  const priorRef = saved.providers[0].credentialRef;
  saved.providers[0].secret = 'legacy-key';
  await request('/api/bootstrap');
  assert.equal(saved.providers[0].secret, '');
  assert.equal(keys.get(saved.providers[0].credentialRef), 'legacy-key');
  assert.equal(keys.has(priorRef), false);
  await request('/api/backup/export', { method: 'POST', body: JSON.stringify({ passphrase: 'fixture' }) });
  assert.doesNotMatch(JSON.stringify(backup), /legacy-key|credentialRef/);
});

test('Android ChatGPT authorization keeps separate same-email workspaces and reconnects a saved assignment', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const hostId = `urn:uuid:${crypto.randomUUID()}`;
  const callback = 'http://127.0.0.1:4318/auth/chatgpt/callback';
  const keys = new Map();
  const window = {};
  loadChatPolicy(window);
  let state, url, workspace, issuedClientId;
  let registrations = 0;
  const plans = { personal: 'plus', business: 'business' };
  const refreshedWorkspaces = [];
  const dispatched = [];
  window.HexiGridBrowserVault = {
    setup: async (_, value) => { state = structuredClone(value); },
    read: () => structuredClone(state),
    write: async value => { state = structuredClone(value); },
    writeProjection: async (project, authorize) => {
      authorize(state);
      state = structuredClone(project(structuredClone(state)));
    },
    status: async () => ({ configured: true, unlocked: true })
  };
  window.HexiGridAndroidProviderKeys = {
    get: async id => keys.get(id), put: async (id, value) => keys.set(id, value), remove: async id => keys.delete(id)
  };
  window.HexiGridBrowserProviders = { usageBudgetFeedback: () => ({ limit: null }), estimateTextTokens: () => 5 };
  window.Capacitor = { Plugins: { HexiChatGptSignIn: {
    prepare: async () => ({ callback, hostId }),
    open: async options => {
      url = new URL(options.url);
      const requested = url.searchParams.get('client_id');
      assert.equal(url.searchParams.get('ext_agent_host_id'), hostId);
      if (requested === 'dynamic_agent_client') {
        assert.equal(url.searchParams.get('agent_name_hint'), 'HexiGrid');
        issuedClientId = `oaiapp_hexigrid_fixture_${++registrations}`;
      } else issuedClientId = requested;
    },
    poll: async () => ({ callback: `${callback}?code=fixture-code&state=${url.searchParams.get('state')}&client_id=${issuedClientId}` }),
    cancel: async () => {}
  } } };
  const part = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  window.HexiGridAndroidProviderHttp = { fetch: async (address, options) => {
    if (address.endsWith('/.well-known/jwks.json')) return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'fixture' }] });
    if (address.endsWith('/oauth/token')) {
      const form = new URLSearchParams(options.body);
      const clientId = form.get('client_id');
      assert.match(clientId, /^oaiapp_hexigrid_fixture_\d+$/);
      const refreshing = form.get('grant_type') === 'refresh_token';
      if (!refreshing) assert.equal(clientId, issuedClientId);
      const selectedWorkspace = refreshing ? form.get('refresh_token').replace('fixture-refresh-', '') : workspace;
      if (refreshing) refreshedWorkspaces.push(selectedWorkspace);
      const claims = { iss: 'https://auth.openai.com', aud: clientId, exp: Math.floor(Date.now() / 1000) + 600,
        nonce: url.searchParams.get('nonce'), sub: 'fixture-login', email: 'qa@example.test',
        'https://api.openai.com/auth': { chatgpt_account_id: `fixture-signed-${selectedWorkspace}`, chatgpt_plan_type: plans[selectedWorkspace] } };
      const unsigned = `${part({ alg: 'RS256', kid: 'fixture' })}.${part(claims)}`;
      return Response.json({ access_token: `fixture-access-${selectedWorkspace}`, token_type: 'Bearer', refresh_token: `fixture-refresh-${selectedWorkspace}`,
        expires_in: 900, scope: 'offline_access chatgpt.tokens.use.direct', id_token: `${unsigned}.${sign('sha256', Buffer.from(unsigned), privateKey).toString('base64url')}` });
    }
    if (address.endsWith('/v1/models')) return Response.json({ models: [{ slug: 'listed-model', visibility: 'list' }] });
    if (address.endsWith('/v1/responses')) {
      const request = JSON.parse(options.body);
      assert.equal(request.store, false);
      assert.equal(request.stream, true);
      assert.ok(request.input.some(item => item.role === 'developer'));
      assert.ok(request.input.every(item => item.role !== 'system'));
      assert.equal(Object.hasOwn(request, 'max_output_tokens'), false);
      assert.equal(JSON.parse(options.body).model, 'listed-model');
      const account = options.headers.authorization;
      dispatched.push(account);
      const events = [{ type: 'response.output_text.delta', delta: 'Fixture reply' },
        { type: 'response.completed', response: { usage: { input_tokens: 4, output_tokens: 2 } } }];
      return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''));
    }
    if (address.endsWith('/oauth/revoke')) return Response.json({});
    assert.fail('Unexpected provider request');
  } };
  const runtime = await readFile(new URL('../public/standalone-runtime.js', import.meta.url), 'utf8');
  vm.runInNewContext(runtime.replace(/import\('\/(chatgpt-plan|room-discussion|oauth-sessions)\.mjs'\)/g,
    (_, name) => `import('${new URL(`../public/${name}.mjs`, import.meta.url).href}')`),
    { window, crypto: webcrypto, URL, structuredClone, AbortController, AbortSignal, TextEncoder, navigator: { onLine: true },
      fetch: async () => new Response(null, { status: 404 }), location: { origin: 'https://localhost', protocol: 'https:' } },
    { importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER });
  const request = window.HexiGridStandalone.request;
  const post = (path, body) => request(path, { method: 'POST', body: JSON.stringify(body) });
  await post('/api/auth/setup', { password: 'fixture' });
  const empty = structuredClone(state);
  const connect = async (selection, providerId) => {
    workspace = selection;
    const path = '/api/providers/chatgpt-signin';
    const { id } = await post(path, { action: 'start', providerId });
    return (await post(path, { action: 'poll', id })).provider;
  };
  const personal = await connect('personal');
  const business = await connect('business');
  assert.notEqual(personal.id, business.id);
  assert.equal(personal.name, business.name);
  assert.equal(personal.chatGPTPlanAtSignIn, 'plus');
  assert.equal(business.chatGPTPlanAtSignIn, 'business');
  assert.equal(keys.size, 2);
  for (const ref of keys.keys()) assert.match(ref, /^provider-chatgpt-[a-f0-9-]{36}$/, 'Android protected store requires the provider namespace');
  const model = `provider:${business.id}:listed-model`;
  const { agent } = await post('/api/agents', { name: 'Fixture agent', model });
  const { agent: secondAgent } = await post('/api/agents', { name: 'Second fixture agent', model });
  plans.business = 'enterprise';
  assert.equal((await post(`/api/providers/${business.id}/test`, {})).ok, true);
  assert.deepEqual(refreshedWorkspaces, ['business']);
  assert.equal(state.providers.find(item => item.id === business.id).chatGPTReportedPlan, 'enterprise');
  assert.equal(state.providers.find(item => item.id === personal.id).chatGPTReportedPlan, 'plus');
  assert.deepEqual(state.agents.filter(item => item.model === model).map(item => item.id), [agent.id, secondAgent.id]);
  plans.business = 'business';
  await assert.rejects(connect('personal', business.id), /same ChatGPT account and workspace/);
  const receipt = await request(`/api/providers/${business.id}`, { method: 'DELETE' });
  assert.equal(receipt.provider.hasKey, false);
  const again = await request(`/api/providers/${business.id}`, { method: 'DELETE' });
  assert.equal(again.provider.requiresLocalApproval, true);
  assert.equal(again.remoteRevoked, undefined);
  assert.equal(keys.size, 1);
  const synced = projectGoogleWorkspaceRecords(state);
  assert.doesNotMatch(JSON.stringify(synced), /fixture-login|fixture-signed-|fixture-(access|refresh)-|credentialRef/);
  const changes = [personal.id, business.id].map(id => ({ key: `provider:${id}`, before: null, after: synced[`provider:${id}`] }));
  const fresh = applyGoogleWorkspaceRecordChanges(empty, changes);
  assert.equal(fresh.providers.find(item => item.id === business.id).hasKey, false);
  assert.equal((await connect('business', business.id)).id, business.id);
  assert.equal((await connect('business')).id, business.id);
  assert.equal(state.providers.length, 2);
  assert.deepEqual(state.agents.filter(item => item.model === model).map(item => item.id), [agent.id, secondAgent.id]);
  assert.equal(keys.size, 2);
  const { agent: personalAgent } = await post('/api/agents', { name: 'Personal fixture agent', model: `provider:${personal.id}:listed-model` });
  const { room } = await post('/api/rooms', { name: 'Workspace routing fixture', agentIds: [agent.id, secondAgent.id, personalAgent.id] });
  delete state.providers.find(item => item.id === personal.id).kind;
  const reply = await post(`/api/rooms/${room.id}/messages`, { content: 'Which workspace powers this reply?', checkpoint: true });
  assert.equal(reply.room.replyChain.status, 'completed');
  assert.equal(reply.room.messages.filter(message => message.role === 'agent' && message.content === 'Fixture reply').length, 3);
  assert.deepEqual(dispatched, ['Bearer fixture-access-business', 'Bearer fixture-access-business', 'Bearer fixture-access-personal']);
  state = fresh;
  keys.clear();
  assert.equal((await connect('business', business.id)).id, business.id);
  assert.equal(state.providers.length, 2);
  assert.equal(keys.size, 1);
});
