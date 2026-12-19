import test from 'node:test';
import assert from 'node:assert/strict';
import { createModelPool, modelPoolAddress, publicPoolAccounts, publicPoolWorkspaces } from '../lib/model-pool.mjs';

test('browser authorization resumes without starting a device flow and rejects a competing method', async () => {
  let starts = 0, complete = 0;
  const pool = createModelPool({ fetcher: async (url, options) => {
    if (url.endsWith('/api/oauth/start')) {
      starts++;
      assert.equal(JSON.parse(options.body).forceMethod, 'browser');
      return Response.json({ method: 'browser', authorizationUrl: 'https://auth.openai.com/authorize?state=synthetic', flowId: 'browser-1' });
    }
    if (url.includes('/api/oauth/status?')) return Response.json({ status: 'pending' });
    if (url.endsWith('/api/oauth/complete')) { complete++; return Response.json({}); }
    throw new Error('unexpected route');
  } });
  const first = await pool.startSignIn('', 'browser');
  assert.equal(first.method, 'browser');
  assert.equal((await pool.startSignIn('', 'browser')).flowId, first.flowId);
  await assert.rejects(pool.startSignIn('', 'device'), /Finish the current/);
  assert.equal(starts, 1);
  assert.equal(complete, 0);
});

test('browser sign-in transparently handles the pool device fallback', async () => {
  let complete = 0;
  const pool = createModelPool({ fetcher: async url => {
    if (url.endsWith('/api/oauth/start')) return Response.json({ method: 'device', verificationUrl: 'https://auth.openai.com/codex/device', userCode: 'CODE', deviceAuthId: 'device', flowId: 'fallback-1' });
    if (url.endsWith('/api/oauth/complete')) { complete++; return Response.json({ status: 'pending' }); }
    throw new Error('unexpected route');
  } });
  assert.equal((await pool.startSignIn('', 'browser')).method, 'device');
  assert.equal(complete, 1);
});

test('manual browser callback is restricted to the active local flow', async () => {
  let calls = 0;
  const pool = createModelPool({ fetcher: async (url, options) => {
    if (url.endsWith('/api/oauth/start')) return Response.json({ method: 'browser', authorizationUrl: 'https://auth.openai.com/authorize', flowId: 'browser-1' });
    if (url.endsWith('/api/oauth/manual-callback')) { calls++; assert.equal(JSON.parse(options.body).flowId, 'browser-1'); return Response.json({ status: 'success' }); }
    throw new Error('unexpected route');
  } });
  await pool.startSignIn('', 'browser');
  await assert.rejects(pool.submitSignInCallback('other', 'http://localhost:1455/auth/callback?state=x&code=y'));
  await assert.rejects(pool.submitSignInCallback('browser-1', 'https://example.com/auth/callback?state=x&code=y'));
  assert.equal(calls, 0);
  assert.equal((await pool.submitSignInCallback('browser-1', 'http://localhost:1455/auth/callback?state=x&code=y')).status, 'success');
  assert.equal(calls, 1);
});

test('expired browser sign-in stops reporting pending and permits a new flow', async () => {
  let now = 1_000_000, starts = 0;
  const originalNow = Date.now;
  Date.now = () => now;
  try {
    const pool = createModelPool({ fetcher: async url => {
      if (url.endsWith('/api/oauth/start')) return Response.json({ method: 'browser', authorizationUrl: 'https://auth.openai.com/authorize', flowId: `browser-${++starts}` });
      if (url.includes('/api/oauth/status?')) return Response.json({ status: 'pending' });
      throw new Error('unexpected route');
    } });
    const flow = await pool.startSignIn('', 'browser');
    assert.equal(flow.expiresAt, now + 900_000);
    now = flow.expiresAt;
    assert.match((await pool.signInStatus(flow.flowId)).message, /expired/);
    assert.equal((await pool.startSignIn('', 'browser')).flowId, 'browser-2');
  } finally { Date.now = originalNow; }
});

test('device sign-in is shared between windows without superseding an active pool flow', async () => {
  let starts = 0, completes = 0, status = 'pending';
  const pool = createModelPool({ fetcher: async (url) => {
    if (url.endsWith('/api/oauth/start')) {
      starts++;
      return Response.json({ verificationUrl: 'https://auth.openai.com/codex/device', userCode: 'TEST-CODE', deviceAuthId: 'device', flowId: `flow-${starts}`, expiresInSeconds: 600 });
    }
    if (url.endsWith('/api/oauth/complete')) { completes++; return Response.json({ status: 'pending' }); }
    if (url.includes('/api/oauth/status?')) return Response.json({ status });
    throw new Error('unexpected route');
  } });
  const [first, resumed] = await Promise.all([pool.startSignIn('one'), pool.startSignIn('one')]);
  assert.deepEqual(first, resumed);
  assert.equal(starts, 1);
  assert.equal(completes, 1);
  await assert.rejects(pool.startSignIn('two'), /Finish the current/);
  assert.equal(starts, 1, 'another window cannot cancel the existing upstream flow');
  status = 'success';
  const next = await pool.startSignIn('two');
  assert.equal(next.flowId, 'flow-2', 'a completed flow does not block the next account');
  assert.equal(starts, 2);
});

test('concurrent different-account starts cannot replace a still-starting device flow', async () => {
  let releaseStart; let starts = 0;
  const pool = createModelPool({ fetcher: async url => {
    if (url.endsWith('/api/oauth/start')) {
      starts++;
      await new Promise(resolve => { releaseStart = resolve; });
      return Response.json({ verificationUrl: 'https://auth.openai.com/codex/device', userCode: 'TEST-CODE', deviceAuthId: 'device', flowId: 'flow-1' });
    }
    if (url.endsWith('/api/oauth/complete')) return Response.json({ status: 'pending' });
    if (url.includes('/api/oauth/status?')) return Response.json({ status: 'pending' });
    throw new Error('unexpected route');
  } });
  const first = pool.startSignIn('one');
  const second = pool.startSignIn('two');
  releaseStart();
  assert.equal((await first).flowId, 'flow-1');
  await assert.rejects(second, /Finish the current/);
  assert.equal(starts, 1);
});

test('a quickly completed device flow remains returnable during the initial start response', async () => {
  let releaseComplete;
  const pool = createModelPool({ fetcher: async url => {
    if (url.endsWith('/api/oauth/start')) return Response.json({ verificationUrl: 'https://auth.openai.com/codex/device', userCode: 'TEST-CODE', deviceAuthId: 'device', flowId: 'flow-fast' });
    if (url.endsWith('/api/oauth/complete')) { await new Promise(resolve => { releaseComplete = resolve; }); return Response.json({ status: 'pending' }); }
    if (url.includes('/api/oauth/status?')) return Response.json({ status: 'success' });
    throw new Error('unexpected route');
  } });
  const starting = pool.startSignIn('one');
  while (!releaseComplete) await new Promise(resolve => setImmediate(resolve));
  assert.equal((await pool.signInStatus('flow-fast')).status, 'success');
  releaseComplete();
  assert.equal((await starting).flowId, 'flow-fast');
});

test('sign-in status explains a wrong reauthorization account without exposing arbitrary upstream errors', async () => {
  let reason = 'The account you signed in as is not the one being re-authenticated. No changes were made.';
  const pool = createModelPool({ fetcher: async () => Response.json({ status: 'error', errorMessage: reason }) });
  assert.match((await pool.signInStatus('flow-1')).message, /different account/);
  reason = 'Multiple accounts match the authenticated identity. Remove duplicate accounts and retry OAuth.';
  assert.match((await pool.signInStatus('flow-1')).message, /multiple matching accounts/);
  reason = 'private upstream details';
  assert.equal((await pool.signInStatus('flow-1')).message, '');
});

test('pool address is numeric loopback only, never remote or credential-bearing', () => {
  for (const address of ['https://example.com', 'http://localhost:2455', 'http://127.0.0.1@evil.test', 'http://127.0.0.1:2455/foo', 'http://127.0.0.1:2455?token=secret']) assert.throws(() => modelPoolAddress(address));
  assert.equal(modelPoolAddress(), 'http://127.0.0.1:2455');
});
test('workspace results retain only provider plan and allowance metadata', async () => {
  const projected = publicPoolWorkspaces({ status: 'checked', checkedAt: '2026-11-30T00:00:00Z', secret: 'do-not-expose', workspaces: [
    { reference: 'a'.repeat(64), name: 'Personal', plan: 'plus', selected: true, available: true, id: 'private-workspace-id', usage: { plan: 'plus', primary: { remaining: 72, minutes: 300 }, secondary: { remaining: 14, minutes: 10080 }, credits: { balance: 3, available: true }, accessToken: 'do-not-expose' } },
    { name: 'Business', plan: 'team', selected: false, available: true, usage: { plan: 'team', secondary: { remaining: 100, minutes: 10080 }, credits: {} } },
  ] });
  assert.equal(projected.workspaces[0].usage.secondary.remaining, 14);
  assert.equal(projected.workspaces[0].reference, 'a'.repeat(64));
  assert.equal(projected.workspaces[1].usage.secondary.remaining, 100);
  assert.doesNotMatch(JSON.stringify(projected), /do-not-expose|private-workspace-id|accessToken/);
  const calls = [];
  const pool = createModelPool({ fetcher: async (url) => { calls.push(url); return Response.json({ status: 'checked', workspaces: [] }); } });
  assert.equal((await pool.workspaces('account-1')).status, 'checked');
  assert.match(calls[0], /account-1\/workspaces$/);
  const oldPool = createModelPool({ fetcher: async () => new Response('', { status: 404 }) });
  assert.equal((await oldPool.workspaces('account-1')).supported, false);
});
test('agent workspace pins are revalidated and carried only for an account-scoped Codex turn', async () => {
  const reference = 'b'.repeat(64);
  const calls = [];
  const fetcher = async (url, init = {}) => {
    const path = new URL(url).pathname;
    calls.push({ path, method: init.method || 'GET' });
    if (path === '/api/accounts') return Response.json({ accounts: [{ accountId: 'account-1', status: 'active' }] });
    if (path === '/backend-api/codex/models') return Response.json({ data: [{ id: 'gpt-6-luna', metadata: { supported_reasoning_levels: [{ effort: 'low' }] } }] });
    if (path === '/api/hexigrid/accounts/account-1/workspaces') return Response.json({ status: 'checked', routingSupported: true, workspaces: [{ reference, available: true, selected: false }] });
    if (path === '/api/api-keys' && init.method === 'POST') {
      const requested = JSON.parse(init.body);
      return Response.json({ id: 'key-workspace', key: 'temporary-secret', accountAssignmentScopeEnabled: true,
        assignedAccountIds: ['account-1'], allowedModels: ['gpt-6-luna'], enforcedModel: 'gpt-6-luna',
        enforcedReasoningEffort: 'low', expiresAt: requested.expiresAt });
    }
    throw new Error(`Unexpected model pool request: ${path}`);
  };
  const pool = createModelPool({ fetcher });
  const worker = await pool.createWorkerKey({ accountId: 'account-1', workspaceRef: reference, model: 'gpt-6-luna', reasoningEffort: 'low' });
  assert.equal(worker.workspaceRef, reference);
  assert.deepEqual(calls.map(call => call.path), ['/api/accounts', '/backend-api/codex/models', '/api/hexigrid/accounts/account-1/workspaces', '/api/api-keys']);
  const unavailable = createModelPool({ fetcher: async url => {
    const path = new URL(url).pathname;
    if (path === '/api/accounts') return Response.json({ accounts: [{ accountId: 'account-1', status: 'active' }] });
    if (path === '/backend-api/codex/models') return Response.json({ data: [{ id: 'gpt-6-luna', metadata: { supported_reasoning_levels: [{ effort: 'low' }] } }] });
    if (path === '/api/hexigrid/accounts/account-1/workspaces') return Response.json({ status: 'checked', routingSupported: false, workspaces: [{ reference, available: true }] });
    throw new Error(`Unexpected unavailable workspace request: ${path}`);
  } });
  await assert.rejects(unavailable.verifyPinnedTarget({ accountId: 'account-1', workspaceRef: reference, model: 'gpt-6-luna', reasoningEffort: 'low' }), /not currently available/);
});

test('pool account removal deletes only the selected login and retains usage history', async () => {
  const calls = [];
  let removed = false;
  const pool = createModelPool({ fetcher: async (url, init = {}) => {
    calls.push({ path: new URL(url).pathname, search: new URL(url).search, method: init.method || 'GET' });
    if (!init.method) return Response.json({ accounts: removed ? [] : [{ accountId: 'account-1' }] });
    removed = true;
    return Response.json({ status: 'deleted' });
  } });
  assert.deepEqual(await pool.removeAccount('account-1'), { accountId: 'account-1', historyDeleted: false });
  assert.deepEqual(calls, [
    { path: '/api/accounts', search: '', method: 'GET' },
    { path: '/api/accounts/account-1', search: '?delete_history=false', method: 'DELETE' },
  ]);
  await assert.rejects(pool.removeAccount('missing'), /no longer in Codex LB/);
});
test('status explicitly projects metadata and preserves unknown usage without credential leakage', async () => {
  const raw = { accounts: [{ accountId: 'a', email: 'private@example.test', accessToken: 'secret', auth: { token: 'secret' }, status: 'active', usage: { primaryRemainingPercent: 0, secondaryRemainingPercent: null, monthlyRemainingPercent: 101 }, requestUsage: { requestCount: 3 } }] };
  const accounts = publicPoolAccounts(raw);
  assert.deepEqual(accounts[0].remaining, { primary: 0, secondary: null, monthly: null });
  assert.equal(accounts[0].requests, 3);
  assert.equal(accounts[0].tokens, null);
  assert.deepEqual(accounts[0].credits, { available: null, unlimited: null, balance: null, unit: 'provider-credits' });
  assert.equal(publicPoolAccounts({ accounts: [{ creditsHas: false, creditsBalance: 0 }] })[0].credits.balance, 0);
  assert.equal(publicPoolAccounts({ accounts: [{ creditsHas: true, creditsBalance: 500 }] })[0].credits.balance, 500);
  const extras = publicPoolAccounts({ accounts: [{ additionalQuotas: [
    { displayLabel: 'gpt-reserve', primaryWindow: { usedPercent: 0, windowMinutes: 10080, resetAt: Math.floor(Date.now() / 1000) - 86400 } },
    { displayLabel: 'Verified feature quota', primaryWindow: { usedPercent: 40, windowMinutes: 10080, resetAt: Math.floor(Date.now() / 1000) + 86400 } },
    { displayLabel: 'Invalid timestamp', primaryWindow: { usedPercent: 0, windowMinutes: 10080, resetAt: 8_640_000_001 } },
  ] }] })[0].additionalQuotas;
  assert.equal(extras[0].primary, null, 'expired zero-use counters must not become 100% available quota');
  assert.equal(extras[1].primary.remaining, 60, 'current provider-reported quota windows remain visible');
  assert.equal(extras[2].primary, null, 'invalid timestamps must not break the account list');
  assert.doesNotMatch(JSON.stringify(accounts), /secret|private@|accessToken|auth/);
  const pool = createModelPool({ fetcher: async url => {
    const path = new URL(url).pathname;
    if (path === '/api/accounts') return Response.json(raw);
    if (path === '/api/dashboard/overview') return Response.json({ summary: { metrics: { requests: 3 } } });
    assert.equal(path, '/api/settings');
    return Response.json({ routingStrategy: 'capacity_weighted', stickyThreadsEnabled: true, version: 2, apiKey: 'secret' });
  } });
  const result = await pool.status();
  assert.equal(result.accounts.length, 1);
  assert.equal(result.settings.version, 2);
  assert.equal(result.usage.requests, 3);
  assert.doesNotMatch(JSON.stringify(result), /secret/);
});
test('routing changes are narrow, versioned and reauthorized after async read', async () => {
  const calls = [];
  const pool = createModelPool({ fetcher: async (url, init) => { calls.push(init); return Response.json({ routingStrategy: 'capacity_weighted', stickyThreadsEnabled: true, version: 3 }); } });
  const input = { routingStrategy: 'round_robin', stickyThreadsEnabled: true, expectedVersion: 3 };
  await assert.rejects(pool.updateRouting({ ...input, apiKey: 'secret' }), /Only routing/);
  await assert.rejects(pool.updateRouting({ ...input, expectedVersion: 2 }), /changed/);
  calls.length = 0; let checks = 0;
  await assert.rejects(pool.updateRouting(input, () => { if (++checks === 2) throw Error('revoked'); }), /revoked/);
  assert.equal(calls.length, 1);
  calls.length = 0;
  await pool.updateRouting(input);
  assert.equal(calls[1].method, 'PUT');
  assert.deepEqual(JSON.parse(calls[1].body), { routingStrategy: 'round_robin', stickyThreadsEnabled: true, expectedVersion: 3 });
});
test('Codex worker keys pin one active account, model and thinking level and can be revoked', async () => {
  const calls = [];
  const fetcher = async (url, init = {}) => {
    const path = new URL(url).pathname;
    calls.push({ path, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
    if (path === '/api/accounts') return Response.json({ accounts: [{ accountId: 'active-1', status: 'active' }, { accountId: 'inactive-2', status: 'reauth_required' }] });
    if (path === '/backend-api/codex/models') return Response.json({ data: [{ id: 'gpt-6-luna', metadata: { supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }] } }] });
    if (path === '/api/api-keys' && init.method === 'POST') return Response.json({
      id: 'key-1', key: 'temporary-secret', accountAssignmentScopeEnabled: true, assignedAccountIds: ['active-1'],
      allowedModels: ['gpt-6-luna'], enforcedModel: 'gpt-6-luna', enforcedReasoningEffort: 'low', expiresAt: JSON.parse(init.body).expiresAt
    }, { status: 201 });
    if (path === '/api/api-keys/key-1' && init.method === 'DELETE') return new Response(null, { status: 204 });
    throw new Error('Unexpected pool request.');
  };
  const pool = createModelPool({ fetcher });
  const target = { accountId: 'active-1', model: 'gpt-6-luna', reasoningEffort: 'low' };
  assert.deepEqual(await pool.verifyPinnedTarget(target), target);
  const key = await pool.createWorkerKey(target);
  assert.equal(key.id, 'key-1');
  assert.equal(key.key, 'temporary-secret');
  assert.ok(Date.parse(key.expiresAt) > Date.now() + 9 * 60 * 1000);
  const create = calls.find(call => call.path === '/api/api-keys' && call.method === 'POST');
  assert.deepEqual(create.body.assignedAccountIds, ['active-1']);
  assert.deepEqual(create.body.allowedModels, ['gpt-6-luna']);
  assert.equal(create.body.enforcedModel, 'gpt-6-luna');
  assert.equal(create.body.enforcedReasoningEffort, 'low');
  assert.equal(Object.hasOwn(create.body, 'allowedReasoningEfforts'), false);
  await pool.revokeWorkerKey(key.id);
  assert.ok(calls.some(call => call.path === '/api/api-keys/key-1' && call.method === 'DELETE'));
  await assert.rejects(pool.verifyPinnedTarget({ ...target, accountId: 'inactive-2' }, { forAssignment: true }), /unavailable/);
  await assert.rejects(pool.verifyPinnedTarget({ ...target, reasoningEffort: 'max' }), /does not support this thinking level/);
});

test('a pool key without a confirmed short expiry is revoked and never dispatched', async () => {
  let revoked = false;
  const fetcher = async (url, init = {}) => {
    const path = new URL(url).pathname;
    if (path === '/api/accounts') return Response.json({ accounts: [{ accountId: 'active-1', status: 'active' }] });
    if (path === '/backend-api/codex/models') return Response.json({ data: [{ id: 'gpt-6-luna', metadata: { supported_reasoning_levels: [{ effort: 'low' }] } }] });
    if (path === '/api/api-keys' && init.method === 'POST') return Response.json({ id: 'key-1', key: 'temporary-secret', accountAssignmentScopeEnabled: true, assignedAccountIds: ['active-1'], allowedModels: ['gpt-6-luna'], enforcedModel: 'gpt-6-luna', enforcedReasoningEffort: 'low', expiresAt: null });
    if (path === '/api/api-keys/key-1' && init.method === 'DELETE') { revoked = true; return new Response(null, { status: 204 }); }
    throw new Error('Unexpected pool request.');
  };
  await assert.rejects(createModelPool({ fetcher }).createWorkerKey({ accountId: 'active-1', model: 'gpt-6-luna', reasoningEffort: 'low' }), /No model request was sent/);
  assert.equal(revoked, true);
});

test('an uncertain pool key creation reports that cleanup cannot be confirmed', async () => {
  let mode = 'lost-response';
  const fetcher = async (url, init = {}) => {
    const path = new URL(url).pathname;
    if (path === '/api/accounts') return Response.json({ accounts: [{ accountId: 'active-1', status: 'active' }] });
    if (path === '/backend-api/codex/models') return Response.json({ data: [{ id: 'gpt-6-luna', metadata: { supported_reasoning_levels: [{ effort: 'low' }] } }] });
    if (path === '/api/api-keys' && init.method === 'POST') {
      if (mode === 'lost-response') throw new Error('connection lost');
      return Response.json({ key: 'unidentified-key' });
    }
    throw new Error('Unexpected pool request.');
  };
  const pool = createModelPool({ fetcher });
  const target = { accountId: 'active-1', model: 'gpt-6-luna', reasoningEffort: 'low' };
  await assert.rejects(pool.createWorkerKey(target), /Check the pool’s API keys/);
  mode = 'missing-id';
  await assert.rejects(pool.createWorkerKey(target), /cleanup could not be confirmed/);
});

test('quota-limited accounts can be assigned while Codex keys wait for usable quota', async () => {
  const resetAt = new Date(Date.now() + 3600000).toISOString();
  const accounts = [
    { accountId: 'plus', planType: 'plus', status: 'quota_exceeded', windowMinutesPrimary: 300, windowMinutesSecondary: 10080,
      usage: { primaryRemainingPercent: 0, secondaryRemainingPercent: 45 }, resetAtPrimary: resetAt, resetAtSecondary: new Date(Date.now() + 7200000).toISOString() },
    { accountId: 'pro', planType: 'pro', status: 'rate_limited', windowMinutesSecondary: 10080, resetAtSecondary: resetAt },
    { accountId: 'go', planType: 'go', status: 'active', windowMinutesMonthly: 43200 },
    { accountId: 'free', planType: 'free', status: 'reauth_required', windowMinutesMonthly: 43200 },
  ];
  const calls = [];
  const pool = createModelPool({ fetcher: async url => {
    const path = new URL(url).pathname;
    calls.push(path);
    if (path === '/api/accounts') return Response.json({ accounts });
    return Response.json({ data: [{ id: 'codex-model', metadata: { supported_reasoning_levels: [{ effort: 'low' }] } }] });
  } });
  const projected = publicPoolAccounts({ accounts });
  assert.deepEqual(projected.map(account => account.assignable), [true, true, true, false]);
  assert.deepEqual(projected.map(account => account.windowMinutes), [
    { primary: 300, secondary: 10080, monthly: null },
    { primary: null, secondary: 10080, monthly: null },
    { primary: null, secondary: null, monthly: 43200 },
    { primary: null, secondary: null, monthly: 43200 },
  ]);
  for (const accountId of ['plus', 'pro']) {
    const target = { accountId, model: 'codex-model', reasoningEffort: 'low' };
    assert.deepEqual(await pool.verifyPinnedTarget(target, { forAssignment: true }), target);
    await assert.rejects(pool.createWorkerKey(target), error => {
      assert.match(error.message, /usage limit/);
      assert.equal(error.accountLimited, true);
      assert.equal(error.resetAt, accountId === 'plus' ? resetAt : undefined);
      return true;
    });
  }
  assert.ok(!calls.includes('/api/api-keys'));
});
test('pool pinning fails closed when the model catalog omits supported thinking levels', async () => {
  const fetcher = async (url) => new URL(url).pathname === '/api/accounts'
    ? Response.json({ accounts: [{ accountId: 'active-1', status: 'active' }] })
    : Response.json({ data: [{ id: 'gpt-6-luna' }] });
  const pool = createModelPool({ fetcher });
  await assert.rejects(pool.verifyPinnedTarget({ accountId: 'active-1', model: 'gpt-6-luna', reasoningEffort: 'low' }), /does not support this thinking level/);
});
test('locked, redirected, oversized and unreachable services fail without disclosing upstream errors', async () => {
  for (const fetcher of [async () => new Response('private secret', { status: 401 }), async () => { throw Error('secret'); }, async () => new Response('x'.repeat(2 * 1024 * 1024 + 1)), async () => new Response('not JSON')]) {
    await assert.rejects(createModelPool({ fetcher }).status(), error => !error.message.includes('secret'));
  }
});
