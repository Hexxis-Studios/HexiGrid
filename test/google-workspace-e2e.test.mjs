import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { signedLinkRequest } from '../public/agent-link-browser-client.js';
import { createWholeAppManifest } from '../lib/whole-app-backup.mjs';
import '../public/browser-crypto.js';

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

test('the same Google identity opens its encrypted workspace on a fresh device', { timeout: 30_000 }, async t => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'hexigrid-google-workspace-fixture' };
  const intercept = `import { promises as fs } from 'node:fs';
    const originalRead = fs.readFile.bind(fs);
    fs.readFile = (file, ...options) => {
      if (String(file).endsWith('chatgpt-oauth-client.json')) return Promise.resolve(JSON.stringify({ clientId: 'oaiapp_hexigrid_fixture' }));
      if (String(file).endsWith('huggingface-oauth-client.json')) return Promise.resolve(JSON.stringify({ clientId: '10000000-0000-4000-8000-000000000001' }));
      return originalRead(file, ...options);
    };
    const { TailnetLink } = await import(process.env.HEXIGRID_TAILNET_LINK_MODULE);
    TailnetLink.prototype.inspect = async () => ({ running: true, url: 'https://fixture.ts.net' });
    const original = globalThis.fetch;
    globalThis.fetch = (url, init) => {
      if (String(url) === 'https://huggingface.co/oauth/device') {
        const form = new URLSearchParams(init.body);
        if (form.get('client_id') !== '10000000-0000-4000-8000-000000000001' || form.get('scope') !== 'openid profile inference-api') throw Error('Invalid Hugging Face fixture request');
        return Promise.resolve(Response.json({ device_code: 'fixture-hf-device', user_code: 'TEST-5632', verification_uri: 'https://huggingface.co/oauth/device', expires_in: 300 }));
      }
      if (String(url) === 'https://huggingface.co/oauth/token') {
        const form = new URLSearchParams(init.body);
        if (form.get('device_code') !== 'fixture-hf-device' || form.get('grant_type') !== 'urn:ietf:params:oauth:grant-type:device_code') throw Error('Invalid Hugging Face fixture token request');
        return Promise.resolve(Response.json({ access_token: 'fixture-hf-access', refresh_token: 'fixture-hf-refresh', expires_in: 900, token_type: 'Bearer' }));
      }
      if (String(url) === 'https://huggingface.co/oauth/userinfo') {
        if (init.headers.authorization !== 'Bearer fixture-hf-access') throw Error('Wrong Hugging Face session');
        return Promise.resolve(Response.json({ sub: 'fixture-hf-owner', preferred_username: 'qa-account' }));
      }
      if (String(url) === 'https://router.huggingface.co/v1/models') {
        if (init.headers.authorization !== 'Bearer fixture-hf-access') throw Error('Wrong Hugging Face model catalog session');
        return (async () => {
          const marker = process.env.HEXIGRID_DATA_DIR + '/qa-provider-catalog';
          const mode = await originalRead(marker, 'utf8').catch(error => { if (error.code !== 'ENOENT') throw error; });
          if (mode === 'reject') return new Response(null, { status: 503 });
          if (mode === 'hold') {
            await fs.writeFile(marker + '-started', 'ready');
            for (let attempt = 0; attempt < 120; attempt++) {
              if (await originalRead(marker, 'utf8') === 'release') break;
              if (attempt === 119) throw Error('Catalog fixture release did not arrive');
              await new Promise(resolve => setTimeout(resolve, 25));
            }
          }
          return Response.json({ data: [{ id: 'example/qa-fixture', architecture: { output_modalities: ['text'] },
          reasoning: { supported_efforts: ['low', 'high'], default_effort: 'high' },
          providers: [{ provider: 'fixture', status: 'live', supported_parameters: ['reasoning'], pricing: { input: 0.01, output: 0.03 } }] }] });
        })();
      }
      if (String(url) === 'https://router.huggingface.co/v1/chat/completions') {
        const call = JSON.parse(init.body);
        if (init.headers.authorization !== 'Bearer fixture-hf-access' || call.model !== 'example/qa-fixture:fixture' || call.reasoning_effort !== 'low') throw Error('Wrong Hugging Face dispatch route or thinking level');
        return Promise.resolve(Response.json({ choices: [{ message: { content: 'Verified Hugging Face route.' } }], usage: { prompt_tokens: 12, completion_tokens: 3 } }));
      }
      if (String(url) === 'https://huggingface.co/api/credentials/revoke') {
        if (JSON.parse(init.body).credentials[0] !== 'fixture-hf-refresh') throw Error('Wrong Hugging Face revocation');
        return Promise.resolve(new Response(null, { status: 202 }));
      }
      if (String(url) === 'https://auth.openai.com/.well-known/jwks.json') return Promise.resolve(Response.json({ keys: [${JSON.stringify(jwk)}] }));
      if (String(url) === 'https://auth.openai.com/api/accounts/oauth/token') {
        const form = new URLSearchParams(init.body);
        if (form.get('client_id') !== 'oaiapp_hexigrid_fixture' || form.get('code_verifier')?.length !== 43) throw Error('Invalid provider fixture exchange');
        const claims = JSON.parse(Buffer.from(form.get('code').split('.')[1], 'base64url').toString());
        const account = claims['https://api.openai.com/auth'].chatgpt_account_id;
        return Promise.resolve(Response.json({ id_token: form.get('code'), access_token: 'fixture-provider-access-' + account,
          refresh_token: 'fixture-provider-renew', token_type: 'Bearer', scope: 'offline_access chatgpt.tokens.use.direct', expires_in: 900 }));
      }
      if (String(url) === 'https://api.openai.com/v1/models') return Promise.resolve(Response.json({ models: [{ slug: 'fixture-chatgpt-model', visibility: 'list' }] }));
      if (String(url) === 'https://api.openai.com/v1/responses') {
        const account = init.headers.authorization;
        const request = JSON.parse(init.body);
        if (!Array.isArray(request.input) || request.input.some(item => item.role === 'system') || request.store !== false || request.stream !== true || Object.hasOwn(request, 'max_output_tokens')) throw Error('Incorrect ChatGPT plan request contract');
        if (!['Bearer fixture-provider-access-fixture-business', 'Bearer fixture-provider-access-fixture-personal'].includes(account)) {
          throw Error('Unexpected workspace credential');
        }
        const reply = account === 'Bearer fixture-provider-access-fixture-business' ? 'Business fixture reply' : 'Personal fixture reply';
        const events = [{ type: 'response.output_text.delta', delta: reply },
          { type: 'response.completed', response: { usage: { input_tokens: 4, output_tokens: 2 } } }];
        return Promise.resolve(new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\\n\\n').join('')));
      }
      if (String(url) === 'https://auth.openai.com/api/accounts/oauth/revoke') return Promise.resolve(Response.json({}));
      if (String(url) === 'https://fixture-model.invalid/v1/responses') {
        const request = JSON.parse(init.body);
        if (request.model === 'desktop-transfer-test') {
          return (async () => {
            const marker = process.env.HEXIGRID_DATA_DIR + '/qa-release-provider';
            for (let attempt = 0; attempt < 100; attempt++) {
              init.signal.throwIfAborted();
              try {
                await originalRead(marker);
                return Response.json({ output_text: 'Finished desktop step. [CONTINUE]', usage: { input_tokens: 7, output_tokens: 4 } });
              } catch (error) {
                if (error.code !== 'ENOENT') throw error;
                await new Promise(resolve => setTimeout(resolve, 50));
              }
            }
            throw Error('Desktop fixture release did not arrive');
          })();
        }
        if (request.model === 'transfer-test') {
          const transcript = JSON.stringify(request.input);
          const content = transcript.includes('Finished phone step.') ? 'Verified desktop continuation from saved context.' : 'The saved phone reply was missing.';
          return Promise.resolve(Response.json({ output_text: content, usage: { input_tokens: 13, output_tokens: 6 } }));
        }
        if (request.model === 'folder-test') {
          const transcript = JSON.stringify(request.input);
          if (transcript.includes('Replace the fixture text.')) {
            const output = transcript.includes('workspace action result') ? 'Finished the reviewed replacement.' : '[HEXIGRID_WORKSPACE] ' + JSON.stringify({
              action: 'replace', path: 'google-workspace-edit.txt', folder: process.env.HEXIGRID_DATA_DIR + '/workspace',
              oldText: 'QA original edit text', newText: 'QA approved edit text',
              expectedSha256: '${crypto.createHash('sha256').update('QA original edit text').digest('hex')}'
            });
            return Promise.resolve(Response.json({ output_text: output, usage: { input_tokens: 12, output_tokens: 4 } }));
          }
          const output = transcript.includes('workspace action result')
            ? (transcript.includes('QA original workspace file') ? 'Read the approved fixture file.' : 'Approved text was missing.')
            : '[HEXIGRID_WORKSPACE] ' + JSON.stringify({ action: 'read', path: 'google-workspace-test.txt',
                folder: process.env.HEXIGRID_DATA_DIR + '/workspace', startLine: 1, endLine: 1 });
          return Promise.resolve(Response.json({ output_text: output, usage: { input_tokens: 12, output_tokens: 4 } }));
        }
        return new Promise((resolve, reject) => {
          init.signal.throwIfAborted();
          init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
        });
      }
      if (String(url) === 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com') return Promise.resolve(Response.json({ keys: [${JSON.stringify(jwk)}] }));
      if (String(url) === 'https://oauth2.googleapis.com/token') {
        const scope = 'openid https://www.googleapis.com/auth/drive.appdata';
        if (init.body.get('grant_type') === 'refresh_token' && init.body.get('refresh_token') === 'fixture-drive-renewal') {
          return Promise.resolve(Response.json({ access_token: 'fixture-drive-renewed', token_type: 'Bearer', expires_in: 3600, scope }));
        }
        if (init.body.get('code') === 'fixture-drive-code' && init.body.get('code_verifier')?.length === 43) {
          return Promise.resolve(Response.json({ access_token: 'fixture-drive-initial', refresh_token: 'fixture-drive-renewal', token_type: 'Bearer', expires_in: 3600, scope }));
        }
        return Promise.resolve(Response.json({ error: 'invalid_grant' }, { status: 400 }));
      }
      if (String(url) === 'https://openidconnect.googleapis.com/v1/userinfo') return Promise.resolve(Response.json({ sub: '1234567890' }));
      if (String(url).startsWith('https://www.googleapis.com/drive/v3/files?') && init.headers.authorization === 'Bearer fixture-drive-renewed') {
        return Promise.resolve(Response.json({ files: [{ id: 'fixture-drive-rev', name: 'hexigrid-agent-profiles-v1-fixture-drive-rev.json' }] }));
      }
      if (new URL(url).hostname === '127.0.0.1') return original(url, init);
      throw new Error('Unexpected network request outside the workspace fixture');
    };`;
  const preload = `data:text/javascript;base64,${Buffer.from(intercept).toString('base64')}`;
  const root = await mkdtemp(path.join(os.tmpdir(), 'hexigrid-google-workspace-'));
  const backupPassword = 'synthetic cross-device backup password';
  const localPasscode = 'public-disposable-QA-fixture-only';
  const fixtureAvatar = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/5V0AAAAASUVORK5CYII=';
  let child;
  t.after(async () => {
    await stop();
    await rm(root, { force: true, recursive: true });
  });

  function token(subject) {
    const now = Math.floor(Date.now() / 1000);
    const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
    const signed = `${encode({ alg: 'RS256', kid: jwk.kid })}.${encode({
      aud: 'hexigrid', iss: 'https://securetoken.google.com/hexigrid', sub: subject,
      email: 'owner@example.test', email_verified: true, iat: now, exp: now + 300,
      firebase: { sign_in_provider: 'google.com', identities: { 'google.com': ['1234567890'] } },
    })}`;
    return `${signed}.${crypto.sign('RSA-SHA256', Buffer.from(signed), privateKey).toString('base64url')}`;
  }
  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const closed = once(child, 'close');
    child.kill();
    await closed;
  }
  async function launch(name, { google = true } = {}) {
    await stop();
    const port = await freePort();
    const relayPort = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const dataDir = path.join(root, name);
    const offline = `globalThis.fetch = async () => { throw new Error('Network disabled in fixture'); };`;
    child = spawn(process.execPath, ['--import', google ? preload : `data:text/javascript,${encodeURIComponent(offline)}`, 'server.mjs'], {
      windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, HEXIGRID_PORT: String(port),
        HEXIGRID_AGENT_RELAY_PORT: String(relayPort), HEXIGRID_HOST: '127.0.0.1', HEXIGRID_DATA_DIR: dataDir,
        HEXIGRID_DISABLE_OS_VAULT: process.platform === 'win32' && name === 'first' ? '0' : '1',
        HEXIGRID_GOOGLE_DESKTOP_CLIENT_ID: name === 'first' ? '1234-fixture.apps.googleusercontent.com' : '',
        HEXIGRID_GOOGLE_DESKTOP_CLIENT_SECRET: '', HEXIGRID_TAILNET_LINK_MODULE: new URL('../lib/tailnet-link.mjs', import.meta.url).href,
        OPENCODE_CLI: 'missing-google-workspace-fixture' }
    });
    t.diagnostic(`Disposable ${name} engine PID ${child.pid}, app port ${port}, relay port ${relayPort}; data ${dataDir}`);
    let stderr = '';
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
    const cookies = new Map();
    const request = async (route, method = 'GET', body, headers = {}) => {
      const response = await fetch(origin + route, { method, headers: {
        cookie: [...cookies.values()].join('; '), ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers
      }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(5000) });
      for (const setCookie of response.headers.getSetCookie()) {
        const pair = setCookie.split(';')[0];
        cookies.set(pair.split('=')[0], pair);
      }
      return { status: response.status, body: await response.json(), cacheControl: response.headers.get('cache-control') };
    };
    request.oauthCallback = async callback => {
      const response = await fetch(callback, { signal: AbortSignal.timeout(5000) });
      const returned = new URL(response.url);
      return { status: response.status, path: returned.pathname, hasQuery: Boolean(returned.search) };
    };
    request.origin = origin;
    for (let attempt = 0; attempt < 80; attempt++) {
      if (child.exitCode !== null) assert.fail(`Fixture engine exited: ${stderr}`);
      if (await request('/api/system/identity').then(reply => reply.body.pid === child.pid).catch(() => false)) return request;
      await delay(50);
    }
    assert.fail(`Fixture engine did not start: ${stderr}`);
  }

  let first = await launch('first');
  assert.deepEqual(await first.oauthCallback(new URL('/oauth/google/agent-sync?state=mail-old-fixture&code=unused-fixture', first.origin)),
    { status: 200, path: '/oauth/google/agent-sync/received', hasQuery: false });
  assert.equal((await first('/api/auth/google/firebase', 'POST', { idToken: token('fixture-owner') })).status, 200);
  assert.equal((await first('/api/auth/setup', 'POST', { password: localPasscode })).status, 200);
  assert.equal((await first('/api/settings', 'PATCH', { workMode: 'build', approvalPolicy: 'full' })).status, 200);
  await first('/api/settings', 'PATCH', { owner: { displayName: 'QA Owner Profile', avatarImage: fixtureAvatar } });
  const agent = await first('/api/agents', 'POST', { name: 'QA Google workspace agent by Codex',
    accountLabel: 'QA profile details', avatar: 'Q', avatarImage: fixtureAvatar,
    appearanceDescription: 'Synthetic profile picture fixture', personality: 'Careful and concise.',
    instructions: 'Keep this QA profile intact across sign-in.', rules: 'Use the scoped project context.' });
  assert.equal(agent.status, 201, JSON.stringify(agent.body));
  const secondAgent = await first('/api/agents', 'POST', { name: 'QA second paired agent by Codex' });
  assert.equal(secondAgent.status, 201, JSON.stringify(secondAgent.body));
  const thirdAgent = await first('/api/agents', 'POST', { name: 'QA third paired agent by Codex' });
  assert.equal(thirdAgent.status, 201, JSON.stringify(thirdAgent.body));
  const pairProfile = async (profile, name) => {
    const invite = await first('/api/agent-links/invites', 'POST', { agentId: profile.id, approved: true });
    assert.equal(invite.status, 201, JSON.stringify(invite.body));
    const invitation = new URL(invite.body.invitationUrl);
    const secret = new URLSearchParams(invitation.hash.slice(1)).get('secret');
    const paired = await first('/agent-link/v1/pair', 'POST', { inviteId: invite.body.invite.id, secret,
      identity: { name, framework: 'fixture', externalId: `qa-${profile.id}` }, capabilityProtocol: 'signed-catalog-v1' });
    assert.equal(paired.status, 201, JSON.stringify(paired.body));
    return paired.body;
  };
  const primaryPair = await pairProfile(secondAgent.body.agent, 'QA primary linked agent');
  const secondaryPair = await pairProfile(thirdAgent.body.agent, 'QA secondary linked agent');
  const skill = await first(`/api/agents/${agent.body.agent.id}/skills`, 'POST', { name: 'QA workspace recall',
    whenToUse: 'When restoring a synced workspace.', procedure: 'Read the saved project and current memory records.',
    successCheck: 'Return the same agent profile and chat history.', why: 'Verify full workspace continuity.', approved: true });
  assert.equal(skill.status, 201, JSON.stringify(skill.body));
  const chat = await first('/api/rooms', 'POST', { name: 'QA Google workspace chat by Codex', agentIds: [agent.body.agent.id] });
  assert.equal(chat.status, 201, JSON.stringify(chat.body));
  const historyChat = await first('/api/rooms', 'POST', { name: 'QA Google workspace history by Codex', agentIds: [agent.body.agent.id] });
  assert.equal(historyChat.status, 201, JSON.stringify(historyChat.body));
  const chatHistory = await first(`/api/rooms/${historyChat.body.room.id}/messages/user`, 'POST', {
    content: 'QA chat history that must return after sign-in.', agentIds: [agent.body.agent.id]
  });
  assert.equal(chatHistory.status, 200, JSON.stringify(chatHistory.body));
  if (process.platform === 'win32') {
    const signin = '/api/providers/chatgpt-signin';
    const signInWorkspace = async (name, providerId) => {
      const started = await first(signin, 'POST', { action: 'start', providerId });
      assert.equal(started.status, 200, JSON.stringify(started.body));
      const authorization = new URL(started.body.url);
      const part = value => Buffer.from(JSON.stringify(value)).toString('base64url');
      const input = `${part({ alg: 'RS256', kid: jwk.kid })}.${part({
        iss: 'https://auth.openai.com', aud: 'oaiapp_hexigrid_fixture', exp: Math.floor(Date.now() / 1000) + 600,
        nonce: authorization.searchParams.get('nonce'), sub: 'fixture-chatgpt-login', email: 'qa@example.test',
        'https://api.openai.com/auth': { chatgpt_account_id: `fixture-${name}`, chatgpt_plan_type: name === 'personal' ? 'plus' : 'business' }
      })}`;
      const code = `${input}.${crypto.sign('RSA-SHA256', Buffer.from(input), privateKey).toString('base64url')}`;
      const callback = new URL(authorization.searchParams.get('redirect_uri'));
      callback.search = new URLSearchParams({ state: started.body.id, code });
      assert.deepEqual(await first.oauthCallback(callback), { status: 200, path: '/auth/chatgpt/callback/received', hasQuery: false });
      return first(signin, 'POST', { action: 'poll', id: started.body.id });
    };
    const personal = await signInWorkspace('personal');
    const business = await signInWorkspace('business');
    assert.equal(personal.status, 200, JSON.stringify(personal.body));
    assert.equal(business.status, 200, JSON.stringify(business.body));
    assert.notEqual(business.body.provider.id, personal.body.provider.id);
    const businessId = business.body.provider.id;
    const rejected = await signInWorkspace('personal', businessId);
    assert.match(rejected.body.error, /same ChatGPT account and workspace/);
    const detached = await first(`/api/providers/${businessId}`, 'DELETE');
    assert.equal(detached.status, 200);
    assert.equal(detached.body.provider.hasKey, false);
    const reconnected = await signInWorkspace('business', businessId);
    assert.equal(reconnected.status, 200, JSON.stringify(reconnected.body));
    assert.equal(reconnected.body.provider.id, businessId);
    assert.equal((await first('/api/bootstrap')).body.providers.filter(item => item.apiStyle === 'chatgpt-plan').length, 2);
    const model = `provider:${businessId}:fixture-chatgpt-model`;
    const name = agent.body.agent.name;
    const assigned = await first(`/api/agents/${agent.body.agent.id}`, 'PATCH', { model });
    assert.equal(assigned.body.agent.model, model);
    const accountChat = await first('/api/rooms', 'POST', { name: 'QA ChatGPT workspace routing by Codex', agentIds: [agent.body.agent.id] });
    assert.equal(accountChat.status, 201, JSON.stringify(accountChat.body));
    const reply = await first(`/api/rooms/${accountChat.body.room.id}/messages`, 'POST', { content: `${name}, check the assigned account.` });
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    assert.equal(reply.body.room.messages.find(item => item.role === 'agent')?.content, 'Business fixture reply');
    const hfRoute = '/api/providers/huggingface-signin';
    assert.equal((await first(hfRoute)).body.available, true);
    const hfStarted = await first(hfRoute, 'POST', { action: 'start' });
    assert.equal(hfStarted.status, 200, JSON.stringify(hfStarted.body));
    assert.doesNotMatch(JSON.stringify(hfStarted.body), /fixture-hf-device/);
    await delay(5050);
    const hfAuthorized = await first(hfRoute, 'POST', { action: 'poll', id: hfStarted.body.id });
    assert.equal(hfAuthorized.status, 200, JSON.stringify(hfAuthorized.body));
    const hfProvider = hfAuthorized.body.provider;
    assert.equal(hfProvider.apiStyle, 'huggingface-oauth');
    assert.equal(hfProvider.hasKey, true);
    const hfModel = `provider:${hfProvider.id}:${hfProvider.modelMeta.find(model => model.lowestCost).id}`;
    const hfProfile = { name: 'QA Hugging Face model agent by Codex', model: hfModel, modelReasoningEffort: 'high' };
    const restricted = await first('/api/agents', 'POST', hfProfile);
    assert.equal(restricted.status, 400);
    assert.match(restricted.body.error, /selected model is unavailable/);
    assert.equal((await first('/api/settings', 'PATCH', { modelPolicy: 'all-models' })).status, 200);
    const created = await first('/api/agents', 'POST', hfProfile);
    assert.equal(created.status, 201, created.body.error);
    const hfAgent = created.body.agent;
    assert.equal(hfAgent.model, hfModel);
    assert.equal(hfAgent.modelReasoningEffort, 'high');
    const hfProfileRoute = `/api/agents/${hfAgent.id}`;
    assert.equal((await first(hfProfileRoute, 'PATCH', { modelReasoningEffort: 'medium' })).status, 400);
    assert.equal((await first(hfProfileRoute, 'PATCH', { modelReasoningEffort: 'low' })).body.agent.modelReasoningEffort, 'low');
    const hfChat = (await first('/api/rooms', 'POST', { name: 'QA Hugging Face chat by Codex', agentIds: [hfAgent.id] })).body.room;
    const hfReply = await first(`/api/rooms/${hfChat.id}/messages`, 'POST', { content: 'Check this account.' });
    assert.equal(hfReply.status, 200, JSON.stringify(hfReply.body));
    assert.equal(hfReply.body.room.messages.find(item => item.role === 'agent')?.content, 'Verified Hugging Face route.');
    const hfSynced = (await first('/api/workspace-sync/records')).body.records;
    assert.equal(hfSynced[`provider:${hfProvider.id}`].apiStyle, 'huggingface-oauth');
    assert.doesNotMatch(JSON.stringify(hfSynced), /fixture-hf-(access|refresh|owner)|credentialRef/);
    const catalogMarker = path.join(root, 'first', 'qa-provider-catalog');
    const checkCatalog = () => first(`/api/providers/${hfProvider.id}/test`, 'POST', {});
    await writeFile(catalogMarker, 'reject');
    const failedCheck = await checkCatalog();
    assert.equal(failedCheck.status, 502);
    assert.equal(failedCheck.body.provider.id, hfProvider.id);
    assert.match(failedCheck.body.provider.lastError, /503/);
    assert.doesNotMatch(JSON.stringify(failedCheck.body.provider), /fixture-hf-(access|refresh)|credentialRef/);
    await writeFile(catalogMarker, 'hold');
    const lateCatalog = checkCatalog();
    let checkStarted;
    for (let attempt = 0; attempt < 60 && !checkStarted; attempt++) {
      checkStarted = await readFile(`${catalogMarker}-started`, 'utf8').catch(error => { if (error.code !== 'ENOENT') throw error; });
      if (!checkStarted) await delay(25);
    }
    assert.equal(checkStarted, 'ready');
    const busyDisconnect = await first(`/api/providers/${hfProvider.id}`, 'DELETE');
    await writeFile(catalogMarker, 'release');
    const refreshed = await lateCatalog;
    assert.equal(busyDisconnect.status, 409);
    assert.match(busyDisconnect.body.error, /Wait for the account update/);
    assert.equal(refreshed.status, 200, refreshed.body.error);
    assert.equal(refreshed.body.provider.hasKey, true);
    const hfDisconnected = await first(`/api/providers/${hfProvider.id}`, 'DELETE');
    assert.equal(hfDisconnected.status, 200, hfDisconnected.body.error);
    assert.equal(hfDisconnected.body.remoteRevoked, true);
    assert.equal(hfDisconnected.body.provider.hasKey, false);
    assert.equal((await first('/api/agents')).body.agents.find(item => item.id === hfAgent.id).model, hfModel);
    const renamed = await first(hfProfileRoute, 'PATCH', { name: 'QA renamed by Codex' });
    assert.equal(renamed.body.agent.model, hfModel);
    assert.equal(renamed.body.agent.modelReasoningEffort, 'low');
    const unavailable = await first(`/api/rooms/${hfChat.id}/messages`, 'POST', { content: 'Use the saved assignment.' });
    assert.equal(unavailable.status, 200, JSON.stringify(unavailable.body));
    assert.match(unavailable.body.room.messages.at(-1).content, /Reconnect its account in Connections/);
    assert.equal(unavailable.body.room.messages.filter(item => item.role === 'agent').length, 1);
  }
  const file = await first('/api/workspace/file', 'PUT', { path: '/google-workspace-test.txt', content: 'QA original workspace file' });
  assert.equal(file.status, 200);
  const syncPath = '/api/agent-profile-sync';
  const sync = (await first(syncPath)).body;
  assert.equal(sync.enabled, false);
  const syncProfiles = [...sync.profiles, { id: 'qa-synced-agent', name: 'QA synced profile by Codex' }];
  const syncWrite = {
    enable: true, expectedVersion: sync.version, expectedProfiles: sync.profiles, profiles: syncProfiles,
    checkpoint: { revision: 'fixture-remote-revision', profiles: syncProfiles }
  };
  assert.equal((await first(syncPath, 'PUT', syncWrite)).body.code, 'AGENT_PROFILE_SYNC_APPROVAL_REQUIRED');
  const synced = await first(syncPath, 'PUT', { ...syncWrite, approved: true });
  assert.equal(synced.status, 200, JSON.stringify(synced.body));
  assert.equal(synced.body.checkpoint.revision, 'fixture-remote-revision');
  assert.equal((await first(syncPath, 'PUT', { ...syncWrite, approved: true })).status, 409);
  assert.equal((await first('/api/agents')).body.agents.find(item => item.id === 'qa-synced-agent').model, '');
  const keyPath = `${syncPath}/key`;
  const syncHeaders = { 'x-hexigrid-agent-sync-subject': 'fixture-owner' };
  const syncPassword = 'fixture-protected-profile-password';
  assert.equal((await first(keyPath)).status, 403);
  const keyRequest = { expectedVersion: synced.body.version, approved: true, passphrase: syncPassword };
  if (process.platform === 'win32') {
    assert.equal((await first(keyPath, 'PUT', keyRequest, syncHeaders)).status, 200);
    const remembered = await first(keyPath, 'GET', undefined, syncHeaders);
    assert.equal(remembered.cacheControl, 'no-store');
    assert.equal(remembered.body.passphrase === syncPassword, true);

    const drivePath = `${syncPath}/drive`;
    assert.equal((await first(drivePath, 'POST', { action: 'begin' }, syncHeaders)).status, 403);
    assert.equal((await first(drivePath, 'POST', { action: 'open' }, syncHeaders)).body.code, 'GOOGLE_DRIVE_CONSENT');
    const started = await first(drivePath, 'POST', { action: 'begin', approved: true }, syncHeaders);
    assert.equal(started.status, 200, JSON.stringify(started.body));
    const authorization = new URL(started.body.authorizationUrl);
    assert.equal(authorization.origin, 'https://accounts.google.com');
    assert.equal(authorization.searchParams.get('code_challenge_method'), 'S256');
    const redirect = new URL(authorization.searchParams.get('redirect_uri'));
    redirect.search = new URLSearchParams({ state: 'unrelated-fixture-state', code: 'fixture-drive-code' });
    const invalidCallback = await fetch(redirect, { redirect: 'manual' });
    assert.equal(invalidCallback.status, 303);
    assert.equal(invalidCallback.headers.get('location'), '/oauth/google/agent-sync/received');
    assert.equal((await first(drivePath, 'POST', { action: 'status', challenge: started.body.challenge }, syncHeaders)).body.status, 'waiting');
    redirect.searchParams.set('state', started.body.challenge);
    const callback = await fetch(redirect);
    assert.equal(callback.status, 200);
    assert.equal(callback.headers.get('cache-control'), 'no-store');
    assert.equal(new URL(callback.url).search, '');
    assert.equal((await first(drivePath, 'POST', { action: 'status', challenge: started.body.challenge }, syncHeaders)).body.status, 'ready');
    assert.equal((await fetch(redirect, { redirect: 'manual' })).headers.get('location'), '/oauth/google/agent-sync/received');
    first = await launch('first');
    assert.equal((await first('/api/auth/google/firebase', 'POST', { idToken: token('fixture-owner') })).status, 200);
    const resumed = await first(drivePath, 'POST', { action: 'listRevisions' }, syncHeaders);
    assert.deepEqual(resumed.body, { result: ['fixture-drive-rev'] });
    assert.equal((await first(drivePath, 'POST', { action: 'publishRevision', id: 'unapproved-fixture-rev' }, syncHeaders)).status, 409);
  } else {
    assert.equal((await first(keyPath, 'PUT', keyRequest, syncHeaders)).status, 503);
  }
  const backup = await first('/api/backup/export', 'POST', { passphrase: backupPassword });
  assert.equal(backup.status, 200);
  assert.doesNotMatch(JSON.stringify(backup.body.envelope), /QA Google workspace|QA original workspace/);
  const googleWorkspacePassphrase = 'f'.repeat(64);
  const googleBackup = await first('/api/backup/export', 'POST', { passphrase: googleWorkspacePassphrase, googleWorkspace: true, approved: true });
  assert.equal(googleBackup.status, 200, JSON.stringify(googleBackup.body));
  const workspaceCrypto = globalThis.HexiGridBrowserCrypto;
  const payload = await workspaceCrypto.decryptWithPassphrase(googleBackup.body.envelope, googleWorkspacePassphrase, 'google-workspace');
  const pendingLinkId = 'link-pending-restore-fixture';
  payload.agentLinks.push({ ...payload.agentLinks[0], id: pendingLinkId, status: 'revoked', revokedAt: new Date().toISOString(),
    tokenHash: 'a'.repeat(43), restoreLinkSyncPending: true });
  payload.backup.manifest = createWholeAppManifest(payload);
  const envelope = await workspaceCrypto.encryptWithPassphrase(payload, googleWorkspacePassphrase, 'google-workspace');
  assert.equal(envelope.purpose, 'google-workspace');
  assert.doesNotMatch(JSON.stringify(envelope), /QA Google workspace|QA original workspace|fixture\.ts\.net/);
  const liveLinkRecords = (await first('/api/workspace-sync/records')).body.records;
  assert.equal(liveLinkRecords[`agent-link:${primaryPair.connection.id}`].status, 'connected');
  assert.equal(liveLinkRecords[`agent-link:${secondaryPair.connection.id}`].status, 'connected');
  assert.equal((await first(syncPath, 'DELETE')).body.enabled, false);
  if (process.platform === 'win32') assert.equal((await first(`${syncPath}/drive`, 'POST', { action: 'open', approved: true }, syncHeaders)).body.code, 'GOOGLE_DRIVE_CONSENT');
  assert.equal((await first(keyPath, 'GET', undefined, syncHeaders)).body.passphrase, '');
  assert.ok((await first('/api/agents')).body.agents.some(item => item.id === 'qa-synced-agent'));

  let second = await launch('second');
  assert.equal((await second('/api/auth/google/firebase', 'POST', { idToken: token('fixture-owner') })).status, 200);
  assert.deepEqual((await second('/api/bootstrap')).body.agents, []);
  const cloudRequest = { envelope, passphrase: googleWorkspacePassphrase, googleWorkspace: true };
  const wrongPassword = await second('/api/backup/import', 'POST', { ...cloudRequest, passphrase: 'incorrect backup password' });
  assert.equal(wrongPassword.body.code, 'GOOGLE_WORKSPACE_PASSWORD');
  const existingFile = path.join(root, 'second', 'workspace', 'existing-file.txt');
  await writeFile(existingFile, 'Local file to keep');
  assert.equal((await second('/api/backup/import', 'POST', cloudRequest)).status, 409);
  assert.equal(await readFile(existingFile, 'utf8'), 'Local file to keep');
  await unlink(existingFile);
  assert.equal((await second('/api/auth/logout', 'POST')).status, 200);

  const manual = await launch('manual', { google: false });
  assert.equal((await manual('/api/auth/setup', 'POST', { password: localPasscode })).status, 200);
  assert.equal((await manual('/api/settings', 'PATCH', { workMode: 'build', approvalPolicy: 'full' })).status, 200);
  const manualImport = await manual('/api/backup/import', 'POST', { envelope: backup.body.envelope,
    passphrase: backupPassword, confirmReplace: true, approved: true });
  assert.equal(manualImport.status, 200, JSON.stringify(manualImport.body));
  const manualLinks = (await manual('/api/bootstrap')).body.agentLinks;
  assert.equal(manualLinks.length, 2);
  assert.ok(manualLinks.every(item => item.authorizationStatus === 'revoked'));

  second = await launch('second');
  const browserSource = await readFile(new URL('../public/google-backup.js', import.meta.url), 'utf8');
  const authSource = await readFile(new URL('../public/auth-ui.js', import.meta.url), 'utf8');
  const action = browserSource.slice(browserSource.indexOf('async function openGoogleWorkspace('), browserSource.indexOf('async function backupToGoogle()'));
  const browserEvents = [];
  const account = { uid: 'fixture-owner' };
  const elements = new Map();
  const handlers = new Map();
  const element = selector => {
    if (!elements.has(selector)) elements.set(selector, {
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } }, setAttribute() {},
      addEventListener(type, handler) { handlers.set(`${selector}:${type}`, handler); }
    });
    return elements.get(selector);
  };
  const window = {
    HexiGridGoogle: { current: () => account, listBackups: async () => { browserEvents.push('find'); return [{ id: 'latest' }]; },
      downloadBackup: async id => { assert.equal(id, 'latest'); browserEvents.push('download'); return envelope; } },
    hexigridModal: async ({ title }) => { assert.equal(title, 'Open your workspace'); browserEvents.push('unlock'); return [googleWorkspacePassphrase]; },
    connectHexiGridGoogle: async options => {
      assert.equal(options.openWorkspace, true);
      const reply = await second('/api/auth/google/firebase', 'POST', { idToken: token('fixture-owner') });
      assert.equal(reply.status, 200);
      browserEvents.push('sign-in');
      return account;
    }
  };
  const api = async (route, options) => {
    const response = await second(route, options?.method, options?.body && JSON.parse(options.body));
    assert.equal(response.status, 200, JSON.stringify(response.body));
    if (route === '/api/backup/import') browserEvents.push('open');
    return response.body;
  };
  runInNewContext(`${action}\n${authSource}`, { window, api,
    document: { querySelector: element, body: element('body') }, isStandaloneBrowser: () => false,
    notify: message => assert.fail(message), refresh: async () => { browserEvents.push('workspace'); } });
  assert.equal(await window.checkWorkspaceAuth(), false);
  await handlers.get('#authGoogleRestore:click')();
  assert.deepEqual(browserEvents, ['sign-in', 'find', 'unlock', 'download', 'open', 'workspace']);
  const restored = (await second('/api/bootstrap')).body;
  assert.equal(restored.agentLinks.filter(item => item.authorizationStatus === 'connected').length, 2);
  assert.deepEqual(new Set(restored.agentLinks.map(item => item.agentId)), new Set([secondAgent.body.agent.id, thirdAgent.body.agent.id]));
  const linkedReply = await signedLinkRequest('/agent-link/v1/messages', { token: primaryPair.token,
    fetchFn: (route, init) => fetch(second.origin + route, init) });
  assert.deepEqual(linkedReply.messages, []);
  assert.equal(restored.agents[0].id, agent.body.agent.id);
  assert.equal(restored.rooms[0].id, chat.body.room.id);
  assert.equal((await second(syncPath)).body.enabled, false);
  assert.equal(restored.agents.some(item => item.id === 'qa-synced-agent'), true);
  assert.equal(restored.settings.workMode, undefined);
  assert.equal(restored.rooms[0].workMode, 'converse');
  assert.equal((await second('/api/auth/status')).body.localPasscode, false);
  const recordsPath = '/api/workspace-sync/records';
  const beforeProviderSync = (await second(recordsPath)).body;
  assert.equal(beforeProviderSync.records[`agent-link:${pendingLinkId}`], undefined);
  const restoredBackup = await second('/api/backup/export', 'POST', {
    passphrase: googleWorkspacePassphrase, googleWorkspace: true, approved: true,
  });
  assert.equal(restoredBackup.status, 200);
  const restoredPayload = await workspaceCrypto.decryptWithPassphrase(restoredBackup.body.envelope, googleWorkspacePassphrase, 'google-workspace');
  const pendingLink = restoredPayload.agentLinks.find(link => link.id === pendingLinkId);
  assert.equal(pendingLink.restoreLinkSyncPending, true);
  assert.equal(pendingLink.tokenHash, undefined);
  const syncedProvider = { id: 'provider-fixture-grok', name: 'QA Grok', baseUrl: 'https://api.x.ai/v1', apiStyle: 'grok-oauth', modelIds: ['grok-fixture-model'], capabilities: ['chat'] };
  const selectedModel = `provider:${syncedProvider.id}:${syncedProvider.modelIds[0]}`;
  const agentIds = [agent.body.agent.id, 'qa-synced-agent'];
  const addProvider = await second(recordsPath, 'PUT', { expectedFileId: beforeProviderSync.fileId, fileId: 'fixture-grok-sync', changes: [
    ...agentIds.map(id => ({ key: `provider-route:${id}`, before: beforeProviderSync.records[`provider-route:${id}`] || null, after: { model: selectedModel } })),
    { key: `provider:${syncedProvider.id}`, before: null, after: syncedProvider }
  ] });
  assert.equal(addProvider.status, 200, JSON.stringify(addProvider.body));
  const afterProviderSync = (await second('/api/bootstrap')).body;
  assert.equal(afterProviderSync.agents.filter(item => item.model === selectedModel).length, 2);
  assert.equal(afterProviderSync.providers.find(item => item.id === syncedProvider.id).hasKey, false);
  assert.equal((await second(`/api/providers/${syncedProvider.id}/test`, 'POST')).status, 409);
  const alreadyDisconnected = await second(`/api/providers/${syncedProvider.id}`, 'DELETE');
  assert.equal(alreadyDisconnected.status, 200);
  assert.equal(alreadyDisconnected.body.provider.requiresLocalApproval, true);
  assert.equal(alreadyDisconnected.body.remoteRevoked, undefined);
  const afterDeviceDisconnect = (await second(recordsPath)).body.records;
  assert.deepEqual(afterDeviceDisconnect[`provider:${syncedProvider.id}`], syncedProvider);
  for (const id of agentIds) assert.deepEqual(afterDeviceDisconnect[`provider-route:${id}`], { model: selectedModel });
  const roomId = chat.body.room.id;
  const syncedUserMessage = { id: 'fixture-turn-parent', role: 'user', author: 'You', content: 'Saved on the first device', createdAt: '2026-12-03T00:00:00.000Z' };
  const replyProgress = { requestId: 'fixture-turn', ownerMessageId: syncedUserMessage.id, createdAt: syncedUserMessage.createdAt,
    index: 0, status: 'running', currentAgentId: agentIds[0], controlId: 'fixture-attempt', controlVersion: 1 };
  const progressKey = `reply-progress:${roomId}`;
  const publishProgress = await second(recordsPath, 'PUT', { expectedFileId: 'fixture-grok-sync', fileId: 'fixture-reply-progress', changes: [
    { key: progressKey, before: null, after: replyProgress },
    { key: `message:${roomId}:${syncedUserMessage.id}`, before: null, after: syncedUserMessage }
  ] });
  assert.equal(publishProgress.status, 200, JSON.stringify(publishProgress.body));
  const observedRoom = (await second('/api/rooms')).body.rooms.find(item => item.id === roomId);
  assert.deepEqual(observedRoom.syncedReplyProgress, replyProgress);
  assert.equal(Boolean(observedRoom.replyChain), false);
  assert.equal(observedRoom.messages.at(-1).id, syncedUserMessage.id);
  const remoteStopPath = `/api/rooms/${roomId}/stop`;
  const remoteStop = { requestId: replyProgress.requestId, controlId: replyProgress.controlId, onOtherDevice: true };
  assert.equal((await second(remoteStopPath, 'POST', remoteStop)).status, 403);
  const managedHeaders = { ...syncHeaders, 'x-hexigrid-workspace-profile-sync': '1' };
  const managed = (await second(syncPath, 'GET', undefined, managedHeaders)).body;
  assert.equal((await second(syncPath, 'PUT', { enable: true, approved: true, expectedVersion: managed.version,
    expectedProfiles: managed.profiles, profiles: managed.profiles }, managedHeaders)).status, 200);
  assert.equal((await second(remoteStopPath, 'POST', { ...remoteStop, controlId: 'different-attempt' })).status, 409);
  const requested = await second(remoteStopPath, 'POST', remoteStop);
  assert.equal(requested.status, 202);
  assert.equal(requested.body.requested, true);
  assert.equal(requested.body.stopped, undefined);
  assert.equal((await second(recordsPath)).body.records[`reply-stop:${roomId}`].controlId, replyProgress.controlId);
  const terminalProgress = { ...replyProgress, status: 'completed', index: 1, currentAgentId: null };
  assert.equal((await second(recordsPath, 'PUT', { expectedFileId: 'fixture-reply-progress', fileId: 'fixture-reply-complete', changes: [
    { key: progressKey, before: replyProgress, after: terminalProgress }
  ] })).status, 200);
  assert.deepEqual((await second(recordsPath)).body.records[progressKey], terminalProgress);

  assert.equal((await second('/api/settings', 'PATCH', { modelPolicy: 'all-models' })).status, 200);
  const fixtureProvider = await second('/api/providers', 'POST', { name: 'QA hold model', baseUrl: 'https://fixture-model.invalid/v1', apiStyle: 'openai-responses', models: 'held-model,folder-test,transfer-test,desktop-transfer-test' });
  assert.equal(fixtureProvider.status, 201);
  const heldModel = `provider:${fixtureProvider.body.provider.id}:held-model`;
  assert.equal((await second(`/api/agents/${agentIds[0]}`, 'PATCH', { model: heldModel })).status, 200);
  const heldRoom = await second('/api/rooms', 'POST', { name: 'QA stop-in-flight by Codex', agentIds: [agentIds[0]] });
  assert.equal(heldRoom.status, 201);
  const heldRoomId = heldRoom.body.room.id;
  const heldTurn = await second(`/api/rooms/${heldRoomId}/turns`, 'POST', { requestId: 'fixture-held-turn', content: 'Disposable model stop test', agentIds: [agentIds[0]] });
  assert.equal(heldTurn.status, 202);
  let running;
  for (let attempt = 0; attempt < 30; attempt++) {
    running = (await second('/api/rooms')).body.rooms.find(item => item.id === heldRoomId).replyChain;
    if (running?.status === 'running' && running.currentAgentId) break;
    await delay(50);
  }
  assert.equal(running?.status, 'running');
  assert.ok(running.controlId);
  const heldStopKey = `reply-stop:${heldRoomId}`;
  const staleStop = { requestId: running.requestId, controlId: 'old-attempt', requestedAt: syncedUserMessage.createdAt };
  assert.equal((await second(recordsPath, 'PUT', { expectedFileId: 'fixture-reply-complete', fileId: 'fixture-stale-stop', changes: [
    { key: heldStopKey, before: null, after: staleStop }
  ] })).status, 200);
  assert.equal((await second('/api/rooms')).body.rooms.find(item => item.id === heldRoomId).replyChain.status, 'running');
  assert.equal((await second(recordsPath, 'PUT', { expectedFileId: 'fixture-stale-stop', fileId: 'fixture-matching-stop', changes: [
    { key: heldStopKey, before: staleStop, after: { ...staleStop, controlId: running.controlId } }
  ] })).status, 200);
  const stoppedRoom = (await second('/api/rooms')).body.rooms.find(item => item.id === heldRoomId);
  assert.equal(stoppedRoom.replyChain.status, 'cancelled');
  assert.deepEqual(stoppedRoom.messages.map(message => message.role), ['user']);
  const readerModel = `provider:${fixtureProvider.body.provider.id}:folder-test`;
  const reader = await second(`/api/agents/${agentIds[0]}`, 'PATCH', { model: readerModel });
  assert.equal(reader.status, 200);
  const folderRoom = (await second('/api/rooms', 'POST', { name: 'QA folder review by Codex', agentIds: [agentIds[0]] })).body.room;
  assert.equal((await second(`/api/rooms/${folderRoom.id}/work-mode`, 'PATCH', { mode: 'build', expectedMode: 'converse' })).status, 200);
  const folderRoomPath = `/api/rooms/${folderRoom.id}`;
  const folderTurn = await second(`${folderRoomPath}/turns`, 'POST', { requestId: 'fixture-folder-turn', content: 'Read the approved first line.' });
  assert.equal(folderTurn.status, 202);
  let requestMessage;
  for (let attempt = 0; attempt < 40 && !requestMessage; attempt++) {
    requestMessage = (await second('/api/rooms')).body.rooms.find(item => item.id === folderRoom.id).messages.find(item => item.chatApproval?.reviewId);
    if (!requestMessage) await delay(50);
  }
  assert.equal(requestMessage?.chatApproval?.status, 'pending');
  const folderRecords = (await second(recordsPath)).body.records;
  const preview = folderRecords[`folder-review:${folderRoom.id}:${requestMessage.id}`];
  assert.equal(preview?.startLine, 1);
  const decisionKey = `folder-decision:${folderRoom.id}:${requestMessage.id}`;
  const decision = { reviewed: preview, decision: 'once', requestedAt: new Date().toISOString() };
  const altered = { ...decision, reviewed: { ...preview, path: 'unreviewed.txt' } };
  const incomingDecision = (expectedFileId, fileId, before, after) => second(recordsPath, 'PUT', { expectedFileId, fileId,
    changes: [{ key: decisionKey, before, after }] });
  assert.equal((await incomingDecision('fixture-matching-stop', 'fixture-wrong-folder-review', null, altered)).status, 200);
  const getFolderRoom = async () => (await second('/api/rooms')).body.rooms.find(item => item.id === folderRoom.id);
  assert.equal((await getFolderRoom()).messages.find(item => item.id === requestMessage.id).chatApproval.status, 'pending');
  assert.equal((await incomingDecision('fixture-wrong-folder-review', 'fixture-valid-folder-review', altered, decision)).status, 200);
  let folderResult;
  for (let attempt = 0; attempt < 40; attempt++) {
    folderResult = await getFolderRoom();
    if (folderResult.messages.some(item => item.content === 'Read the approved fixture file.')) break;
    await delay(50);
  }
  assert.equal(folderResult.messages.find(item => item.id === requestMessage.id).chatApproval.status, 'completed');
  assert.equal(folderResult.messages.filter(item => item.content === 'Read the approved fixture file.').length, 1);
  assert.equal((await second(recordsPath, 'PUT', { expectedFileId: 'fixture-valid-folder-review', fileId: 'fixture-review-replay', changes: [] })).status, 200);
  assert.equal((await getFolderRoom()).messages.filter(item => item.content === 'Read the approved fixture file.').length, 1);
  const changedRoom = (await second('/api/rooms', 'POST', { name: 'QA changed folder permission by Codex', agentIds: [agentIds[0]] })).body.room;
  assert.equal((await second(`/api/rooms/${changedRoom.id}/work-mode`, 'PATCH', { mode: 'build', expectedMode: 'converse' })).status, 200);
  assert.equal((await second(`/api/rooms/${changedRoom.id}/turns`, 'POST', { requestId: 'fixture-changed-folder-turn', content: 'Read the first line again.' })).status, 202);
  let changedRequest;
  for (let attempt = 0; attempt < 40 && !changedRequest; attempt++) {
    changedRequest = (await second('/api/rooms')).body.rooms.find(item => item.id === changedRoom.id).messages.find(item => item.chatApproval?.reviewId);
    if (!changedRequest) await delay(50);
  }
  assert.equal(changedRequest?.chatApproval?.status, 'pending');
  assert.equal((await second(`/api/rooms/${changedRoom.id}/work-mode`, 'PATCH', { mode: 'converse', expectedMode: 'build' })).status, 200);
  const changedKey = `folder-review:${changedRoom.id}:${changedRequest.id}`;
  const changedPreview = (await second(recordsPath)).body.records[changedKey];
  assert.equal((await second(recordsPath, 'PUT', { expectedFileId: 'fixture-review-replay', fileId: 'fixture-review-blocked', changes: [{
    key: `folder-decision:${changedRoom.id}:${changedRequest.id}`, before: null, after: { ...decision, reviewed: changedPreview }
  }] })).status, 200);
  const blockedRecords = (await second(recordsPath)).body.records;
  assert.equal(blockedRecords[changedKey].status, 'review-on-host');
  assert.equal((await second('/api/rooms')).body.rooms.find(item => item.id === changedRoom.id).messages.some(item => item.role === 'agent'), false);
  const editedFile = path.join(root, 'second', 'workspace', 'google-workspace-edit.txt');
  await writeFile(editedFile, 'QA original edit text');
  const editRoom = (await second('/api/rooms', 'POST', { name: 'QA remote file edit by Codex', agentIds: [agentIds[0]] })).body.room;
  assert.equal((await second(`/api/rooms/${editRoom.id}/work-mode`, 'PATCH', { mode: 'build', expectedMode: 'converse' })).status, 200);
  assert.equal((await second(`/api/rooms/${editRoom.id}/turns`, 'POST', { requestId: 'fixture-folder-edit-turn', content: 'Replace the fixture text.' })).status, 202);
  const getEditRoom = async () => (await second('/api/rooms')).body.rooms.find(item => item.id === editRoom.id);
  let editRequest;
  for (let attempt = 0; attempt < 40 && !editRequest; attempt++) {
    editRequest = (await getEditRoom()).messages.find(item => item.chatApproval?.access === 'write');
    if (!editRequest) await delay(50);
  }
  assert.equal(editRequest?.chatApproval?.status, 'pending');
  assert.equal(editRequest.chatApproval.edit, undefined);
  const editKey = `folder-review:${editRoom.id}:${editRequest.id}`;
  const editPreview = (await second(recordsPath)).body.records[editKey];
  assert.deepEqual(editPreview?.edit, { kind: 'replace', oldText: 'QA original edit text', newText: 'QA approved edit text' });
  const editDecisionKey = `folder-decision:${editRoom.id}:${editRequest.id}`;
  const editDecision = { ...decision, reviewed: editPreview };
  const tamperedEdit = { ...editDecision, reviewed: { ...editPreview, edit: { ...editPreview.edit, newText: 'Different edit text' } } };
  const applyEditDecision = (expectedFileId, fileId, before, after) => second(recordsPath, 'PUT', { expectedFileId, fileId,
    changes: [{ key: editDecisionKey, before, after }] });
  assert.equal((await applyEditDecision('fixture-review-blocked', 'fixture-wrong-edit', null, tamperedEdit)).status, 200);
  assert.equal(await readFile(editedFile, 'utf8'), 'QA original edit text');
  assert.equal((await applyEditDecision('fixture-wrong-edit', 'fixture-approved-edit', tamperedEdit, editDecision)).status, 200);
  let editResult;
  for (let attempt = 0; attempt < 40; attempt++) {
    editResult = await getEditRoom();
    if (editResult.messages.some(item => item.content === 'Finished the reviewed replacement.')) break;
    await delay(50);
  }
  assert.equal(editResult.messages.find(item => item.id === editRequest.id).chatApproval.status, 'completed');
  assert.equal(await readFile(editedFile, 'utf8'), 'QA approved edit text');
  const afterEdit = (await second(recordsPath)).body.records;
  assert.equal(afterEdit[editKey].edit, undefined);
  assert.equal(afterEdit[editDecisionKey], undefined);
  assert.equal((await second(recordsPath, 'PUT', { expectedFileId: 'fixture-approved-edit', fileId: 'fixture-edit-replay', changes: [] })).status, 200);
  assert.equal((await getEditRoom()).messages.filter(item => item.content === 'Finished the reviewed replacement.').length, 1);
  const transferModel = `provider:${fixtureProvider.body.provider.id}:transfer-test`;
  assert.equal((await second(`/api/agents/${agentIds[1]}`, 'PATCH', { model: transferModel })).status, 200);
  const transferRoom = (await second('/api/rooms', 'POST', { name: 'QA phone handoff by Codex', agentIds })).body.room;
  const transferRoute = `/api/rooms/${transferRoom.id}/reply-transfer`;
  const transferProgressKey = `reply-progress:${transferRoom.id}`;
  const phoneOwner = { id: 'fixture-phone-owner', role: 'user', author: 'You', content: 'Continue the same conversation.', createdAt: new Date().toISOString() };
  const phoneProgress = { requestId: 'fixture-phone-turn', ownerMessageId: phoneOwner.id, createdAt: phoneOwner.createdAt,
    index: 0, status: 'running', currentAgentId: agentIds[0], controlId: 'fixture-phone-attempt', controlVersion: 1, canTransfer: true };
  assert.equal((await second(recordsPath, 'PUT', { expectedFileId: 'fixture-edit-replay', fileId: 'fixture-phone-progress', changes: [
    { key: `message:${transferRoom.id}:${phoneOwner.id}`, before: null, after: phoneOwner },
    { key: transferProgressKey, before: null, after: phoneProgress }
  ] })).status, 200);
  assert.equal((await second(`/api/rooms/${transferRoom.id}/turns`, 'POST', { content: 'Premature follow-up', requestId: 'duplicate-desktop-turn' })).status, 409);
  const { requestId, controlId, controlVersion } = phoneProgress;
  const requestedTransfer = await second(transferRoute, 'POST', { action: 'request', requestId, controlId, controlVersion });
  assert.equal(requestedTransfer.status, 202, JSON.stringify(requestedTransfer.body));
  const intent = requestedTransfer.body.room.syncedReplyTransferRequest;
  assert.equal((await second(transferRoute, 'POST', { action: 'continue', transferId: intent.transferId })).status, 409);
  const phoneAgent = { id: 'fixture-phone-reply', role: 'agent', agentId: agentIds[0], author: 'Phone fixture', content: 'Finished phone step.',
    createdAt: new Date(Date.parse(phoneOwner.createdAt) + 1).toISOString(), turnRequestId: requestId, parentMessageId: phoneOwner.id };
  const released = { ...phoneProgress, status: 'transferred', index: 1, currentAgentId: null };
  const offer = { request: intent, ownerMessageId: phoneOwner.id, anchorMessageId: phoneAgent.id, memoryProjectId: null, createdAt: phoneOwner.createdAt,
    releasedAt: new Date().toISOString(), index: 1, steps: [{ agentId: agentIds[1], model: transferModel }] };
  assert.equal((await second(recordsPath, 'PUT', { expectedFileId: 'fixture-phone-progress', fileId: 'fixture-phone-release', changes: [
    { key: transferProgressKey, before: phoneProgress, after: released },
    { key: `reply-transfer:${transferRoom.id}`, before: null, after: offer }
  ] })).status, 200);
  assert.equal((await second(transferRoute, 'POST', { action: 'continue', transferId: intent.transferId })).status, 409);
  assert.equal((await second(recordsPath, 'PUT', { expectedFileId: 'fixture-phone-release', fileId: 'fixture-phone-history', changes: [
    { key: `message:${transferRoom.id}:${phoneAgent.id}`, before: null, after: phoneAgent }
  ] })).status, 200);
  assert.equal((await second(transferRoute, 'POST', { action: 'continue', transferId: 'different-target' })).status, 409);
  const continued = await second(transferRoute, 'POST', { action: 'continue', transferId: intent.transferId });
  assert.equal(continued.status, 202, JSON.stringify(continued.body));
  let continuedRoom;
  for (let attempt = 0; attempt < 40; attempt++) {
    continuedRoom = (await second('/api/rooms')).body.rooms.find(item => item.id === transferRoom.id);
    if (continuedRoom.replyChain.status === 'completed') break;
    await delay(50);
  }
  assert.equal(continuedRoom.replyChain.status, 'completed');
  assert.equal(continuedRoom.replyChain.requestId, requestId);
  assert.equal(continuedRoom.replyChain.controlVersion, 2);
  assert.deepEqual(continuedRoom.messages.map(message => message.content),
    [phoneOwner.content, phoneAgent.content, 'Verified desktop continuation from saved context.']);
  assert.equal((await second(transferRoute, 'POST', { action: 'continue', transferId: intent.transferId })).status, 409);
  assert.equal((await second(recordsPath)).body.records[transferProgressKey].controlVersion, 2);
  const desktopModel = `provider:${fixtureProvider.body.provider.id}:desktop-transfer-test`;
  assert.equal((await second(`/api/agents/${agentIds[0]}`, 'PATCH', { model: desktopModel })).status, 200);
  const desktopRoom = (await second('/api/rooms', 'POST', { name: 'QA desktop handoff by Codex', agentIds })).body.room;
  const desktopTurn = await second(`/api/rooms/${desktopRoom.id}/turns`, 'POST', { requestId: 'fixture-desktop-turn', content: 'Work through this together.' });
  assert.equal(desktopTurn.status, 202, JSON.stringify(desktopTurn.body));
  const desktopProgressKey = `reply-progress:${desktopRoom.id}`;
  let desktopProgress;
  for (let attempt = 0; attempt < 50; attempt++) {
    desktopProgress = (await second(recordsPath)).body.records[desktopProgressKey];
    if (desktopProgress?.currentAgentId === agentIds[0]) break;
    await delay(50);
  }
  assert.equal(desktopProgress?.canTransfer, true);
  assert.equal(desktopProgress.currentAgentId, agentIds[0]);
  const desktopTransfer = { requestId: desktopProgress.requestId, controlId: desktopProgress.controlId,
    controlVersion: desktopProgress.controlVersion, transferId: 'target-phone', requestedAt: new Date().toISOString() };
  assert.equal((await second(recordsPath, 'PUT', { expectedFileId: 'fixture-phone-history', fileId: 'fixture-desktop-move', changes: [
    { key: `reply-transfer-request:${desktopRoom.id}`, before: null, after: desktopTransfer }
  ] })).status, 200);
  await writeFile(path.join(root, 'second', 'qa-release-provider'), 'release');
  let savedDiscussion;
  let desktopOffer;
  for (let attempt = 0; attempt < 50; attempt++) {
    savedDiscussion = (await second(recordsPath)).body.records;
    desktopOffer = savedDiscussion[`reply-transfer:${desktopRoom.id}`];
    if (desktopOffer) break;
    await delay(50);
  }
  const savedDesktopRoom = (await second('/api/rooms')).body.rooms.find(item => item.id === desktopRoom.id);
  assert.equal(savedDiscussion[desktopProgressKey].status, 'transferred', JSON.stringify({ chain: savedDesktopRoom.replyChain,
    request: savedDesktopRoom.syncedReplyTransferRequest, messages: savedDesktopRoom.messages.map(item => item.content) }));
  assert.deepEqual(desktopOffer.steps, [{ agentId: agentIds[1], model: transferModel }]);
  assert.deepEqual(desktopOffer.discussion, { round: 1, followUpRequested: true, failedAgentIds: [],
    participants: [{ agentId: agentIds[0], model: desktopModel }, { agentId: agentIds[1], model: transferModel }] });
  assert.equal(savedDiscussion[`message:${desktopRoom.id}:${desktopOffer.anchorMessageId}`].content, 'Finished desktop step.');
  assert.equal((await second('/api/rooms')).body.rooms.find(item => item.id === desktopRoom.id).messages.filter(message => message.role === 'agent').length, 1);
  assert.equal(await readFile(path.join(root, 'second', 'workspace', 'google-workspace-test.txt'), 'utf8'), 'QA original workspace file');
  assert.equal((await second('/api/backup/import', 'POST', cloudRequest)).status, 409);

  const pin = '0342';
  const priorSession = (await second('/api/auth/status')).body.sessionId;
  assert.equal((await second('/api/auth/pin', 'PUT', { pin: '342' })).status, 400);
  assert.equal((await second('/api/auth/pin', 'PUT', { pin })).status, 200);
  assert.equal((await second('/api/auth/lock', 'POST')).status, 200);
  assert.equal((await second('/api/auth/status')).body.locked, true);
  assert.equal((await second('/api/bootstrap')).status, 401);
  assert.equal((await second('/api/auth/google/firebase', 'POST', { idToken: token('fixture-owner') })).status, 423);
  assert.equal((await second('/api/auth/pin', 'POST', { pin: '0341' })).status, 401);
  assert.equal((await second('/api/auth/pin', 'POST', { pin })).status, 200);
  assert.equal((await second('/api/auth/status')).body.sessionId, priorSession);
  assert.equal((await second('/api/auth/logout', 'POST')).status, 200);
  const signedOut = (await second('/api/auth/status')).body;
  assert.equal(signedOut.authenticated, false);
  assert.equal(signedOut.googleLinked, true);
  assert.equal((await second('/api/auth/pin', 'POST', { pin })).status, 401);
  assert.equal((await second('/api/auth/google/firebase', 'POST', { idToken: token('fixture-owner'), resume: true })).body.auth.locked, true);
  assert.equal((await second('/api/auth/pin', 'POST', { pin })).status, 200);
  assert.equal((await second('/api/auth/setup', 'POST', { password: localPasscode })).status, 200);

  const offline = await launch('second', { google: false });
  assert.equal((await offline('/api/auth/login', 'POST', { password: localPasscode })).status, 200);
  assert.equal((await offline('/api/bootstrap')).body.agents[0].id, agent.body.agent.id);

  const syncRoute = '/api/workspace-sync/records';
  const sourceAgent = (await offline('/api/bootstrap')).body.agents.find(item => item.id === agent.body.agent.id);
  const lineage = sourceAgent.continuityLineage.id;
  const attachment = Buffer.from([0xff, 0xd8, 0xff, 0x82, 0x00, 0xff, 0xd9]);
  const hash = crypto.createHash('sha256').update(attachment).digest('hex');
  const attachmentPath = `agent-files/${lineage}/${'f'.repeat(20)}/${hash}/QA portrait.jpg`;
  const sourcePath = path.join(root, 'second', 'workspace', attachmentPath);
  await mkdir(path.dirname(sourcePath), { recursive: true });
  await writeFile(sourcePath, attachment);
  const map = { id: `CUSTOM_${'A'.repeat(32)}`, label: 'QA saved project', color: '#458abe', archived: false };
  const currentMap = (await offline('/api/bootstrap')).body.settings.neuralMapTypes;
  assert.equal((await offline('/api/settings', 'PATCH', { neuralMapTypes: { revision: currentMap.revision, types: [...currentMap.types, map] } })).status, 200);
  const fileKey = `agent-file:${attachmentPath}`;
  const mapKey = `map-type:${map.id}`;
  const sourceRecords = (await offline(syncRoute)).body.records;
  const attachmentRecord = sourceRecords[fileKey];
  assert.deepEqual(attachmentRecord, { path: attachmentPath, size: attachment.length, sha256: hash });
  assert.deepEqual(sourceRecords[mapKey], map);
  const readAttachment = await offline('/api/workspace-sync/media', 'POST', { key: fileKey, record: attachmentRecord }, syncHeaders);
  assert.equal(readAttachment.body.data, attachment.toString('base64'));

  const replacement = await launch('replacement');
  assert.equal((await replacement('/api/auth/google/firebase', 'POST', { idToken: token('fixture-owner') })).status, 200);
  await replacement('/api/settings', 'PATCH', { owner: { displayName: 'QA Partial Device', avatarImage: '' } });
  const partial = await replacement('/api/agents', 'POST', { name: 'QA partial device profile' });
  assert.equal(partial.status, 201, JSON.stringify(partial.body));
  const opened = await replacement('/api/backup/import', 'POST', { ...cloudRequest, confirmReplace: true, approved: true });
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  const replaced = (await replacement('/api/bootstrap')).body;
  assert.equal(replaced.agents.some(item => item.id === 'qa-synced-agent'), true);
  assert.equal(replaced.agents.some(item => item.id === partial.body.agent.id), false);
  assert.equal(replaced.settings.owner.displayName, 'QA Owner Profile');
  assert.equal(replaced.settings.owner.avatarImage, fixtureAvatar);
  const restoredAgent = replaced.agents.find(item => item.id === agent.body.agent.id);
  assert.equal(restoredAgent.name, 'QA Google workspace agent by Codex');
  assert.equal(restoredAgent.avatarImage, fixtureAvatar);
  assert.equal(restoredAgent.personality, 'Careful and concise.');
  assert.equal(restoredAgent.instructions, 'Keep this QA profile intact across sign-in.');
  const restoredHistory = (await replacement('/api/rooms')).body.rooms.find(item => item.id === historyChat.body.room.id);
  assert.equal(restoredHistory.messages.some(item => item.content === 'QA chat history that must return after sign-in.'), true);
  const restoredSkills = await replacement(`/api/agents/${agent.body.agent.id}/skills`);
  assert.equal(restoredSkills.body.skills.some(item => item.name === 'QA workspace recall'), true);
  assert.equal(await readFile(path.join(root, 'replacement', 'workspace', 'google-workspace-test.txt'), 'utf8'), 'QA original workspace file');
  const undo = await replacement('/api/backup/rollback', 'POST', { approved: true });
  assert.equal(undo.status, 200, JSON.stringify(undo.body));
  const rolledBack = (await replacement('/api/bootstrap')).body;
  assert.equal(rolledBack.agents.some(item => item.id === partial.body.agent.id), true);
  assert.equal(rolledBack.agents.some(item => item.id === 'qa-synced-agent'), false);
  assert.equal(rolledBack.settings.owner.displayName, 'QA Partial Device');
  assert.equal(rolledBack.settings.owner.avatarImage, '');
  await assert.rejects(readFile(path.join(root, 'replacement', 'workspace', 'google-workspace-test.txt')), { code: 'ENOENT' });

  const reimported = await replacement('/api/backup/import', 'POST', { ...cloudRequest, confirmReplace: true, approved: true });
  assert.equal(reimported.status, 200, JSON.stringify(reimported.body));
  const target = (await replacement(syncRoute)).body;
  const synchronizeAttachments = data => replacement(syncRoute, 'PUT', { expectedFileId: target.fileId, fileId: 'fixture-attachment-head',
    changes: [{ key: fileKey, before: null, after: attachmentRecord }, { key: mapKey, before: null, after: map }], mediaData: { [hash]: data } });
  const targetPath = path.join(root, 'replacement', 'workspace', attachmentPath);
  assert.notEqual((await synchronizeAttachments(Buffer.alloc(attachment.length).toString('base64'))).status, 200);
  await assert.rejects(readFile(targetPath), { code: 'ENOENT' });
  const attachmentUpdate = await synchronizeAttachments(readAttachment.body.data);
  assert.equal(attachmentUpdate.status, 200, JSON.stringify(attachmentUpdate.body));
  assert.deepEqual(await readFile(targetPath), attachment);
  assert.deepEqual((await replacement('/api/bootstrap')).body.settings.neuralMapTypes.types.find(item => item.id === map.id), map);

  const different = await launch('different');
  assert.equal((await different('/api/auth/google/firebase', 'POST', { idToken: token('fixture-other-owner') })).status, 200);
  assert.equal((await different('/api/backup/import', 'POST', cloudRequest)).status, 403);
  assert.deepEqual((await different('/api/bootstrap')).body.agents, []);
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/5V0AAAAASUVORK5CYII=', 'base64');
  const { createHash } = await import('node:crypto');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const image = { id: 'media-fixture', type: 'image', mimeType: 'image/png', size: bytes.length, sha256 };
  const mediaKey = 'image:' + image.id;
  const mediaRoute = '/api/workspace-sync/records';
  const initial = (await different(mediaRoute)).body;
  const publish = (changes, expectedFileId, fileId, mediaData) => different(mediaRoute, 'PUT', { changes, expectedFileId, fileId, mediaData });
  const addition = [{ key: mediaKey, before: null, after: image }];
  assert.equal((await publish(addition, initial.fileId, 'fixture-new-image', { [sha256]: bytes.toString('base64') })).status, 200);
  assert.deepEqual((await different(mediaRoute)).body.records[mediaKey], image);
  assert.equal((await different('/api/workspace-sync/media', 'POST', { key: mediaKey, record: image }, syncHeaders)).status, 403);
  const readMedia = await different('/api/workspace-sync/media', 'POST', { key: mediaKey, record: image }, { 'x-hexigrid-agent-sync-subject': 'fixture-other-owner' });
  assert.equal(readMedia.body.data, bytes.toString('base64'));
  assert.equal((await publish(addition, null, 'fixture-wrong-head', {})).status, 400);
  assert.equal((await publish([{ key: mediaKey, before: image, after: null }], 'fixture-new-image', 'fixture-removed-image')).status, 200);
  assert.equal((await different(mediaRoute)).body.records[mediaKey], undefined);
  await assert.rejects(readFile(path.join(root, 'different', 'media', image.id + '-' + sha256 + '.png')), { code: 'ENOENT' });

});
