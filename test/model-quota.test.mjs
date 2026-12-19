import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchQuota, isModelQuotaError, jobQuotaMessage, modelAttemptLimit, modelRetryDelayMs, providerQuotaTiming, withQuotaFallback } from '../lib/model-quota.mjs';
import { retainedHarnessJobs } from '../lib/harness-job-history.mjs';
import { publicPoolAccounts } from '../lib/model-pool.mjs';
import { parseClaudeOutput, parseCodexOutput } from '../lib/harnesses.mjs';
import { parseOpenCodeEvents } from '../lib/opencode-runtime.mjs';
import { grokRateLimitError } from '../public/grok-oauth.mjs';

test('failed jobs keep a matchable pool reference and reported reset without retaining account details', () => {
  const reset = Math.floor(Date.now() / 1000) + 5 * 86400;
  const accountId = 'private-account-12345';
  const [pool] = publicPoolAccounts({ accounts: [{ accountId, alias: 'private@example.org' }] });
  const failure = JSON.stringify({ type: 'turn.failed', error: {
    message: 'You have hit your usage limit. private@example.org', resets_at: reset
  } });
  assert.throws(() => parseCodexOutput(failure), error => {
    const quota = dispatchQuota(error, { harnessId: 'codex' }, accountId);
    assert.equal(quota.accountRef, pool.accountRef);
    assert.match(quota.accountRef, /^[a-f0-9]{12}$/);
    assert.equal(quota.resetAt, new Date(reset * 1000).toISOString());
    assert.equal(error.retryAfterMs, 86400000);
    const [record] = retainedHarnessJobs([{ id: 'job', agentId: 'agent', status: 'failed', createdAt: new Date().toISOString(),
      error: jobQuotaMessage(quota), quota: { ...quota, secret: 'private', accountId } }], { recover: true });
    assert.deepEqual(record.quota, quota);
    assert.ok(record.error.includes(quota.resetAt) && record.error.includes(pool.accountRef));
    assert.doesNotMatch(JSON.stringify(record), /private|example\.org/);
    return true;
  });
});

test('retry suggestions and default backoff never become reported resets', () => {
  const now = Date.now();
  const retry = providerQuotaTiming({ retryAfter: '22' }, now);
  assert.equal(retry.retryAt, new Date(now + 22000).toISOString());
  assert.equal(retry.resetAt, undefined);
  assert.deepEqual(providerQuotaTiming({ resetAt: now - 1000, retryAt: retry.retryAt }, now), retry);
  assert.equal(modelRetryDelayMs({ resetAt: now - 1000, retryAt: retry.retryAt }, now), 22000);
  assert.equal(providerQuotaTiming({ resetAt: Number.MAX_SAFE_INTEGER, resets_in_seconds: 22 }, now).resetAt, retry.retryAt);
  assert.deepEqual(providerQuotaTiming('Usage limit reached. Try again in 22 seconds. private@example.org', now), retry);
  assert.equal(providerQuotaTiming({ message: 'Quota exhausted. Resets at ' + retry.retryAt }, now).resetAt, retry.retryAt);
  for (const resetAt of [null, 'private@example.org', now - 1000, Infinity]) {
    const timing = providerQuotaTiming({ resetAt }, now);
    assert.deepEqual(timing, { retryAfterMs: 60000 });
    const quota = dispatchQuota(timing, { harnessId: 'claude-code' }, 'unrelated-account');
    assert.equal(quota.accountRef, null);
    assert.match(jobQuotaMessage(quota), /Claude Code.*No reset time was reported/);
  }
});

test('one retry, scoped cooldown and automatic recovery without changing the profile', async () => {
  const agent = {model:'primary'};
  const calls = [], switches = [];
  const run = (target=agent) => withQuotaFallback({agent:target,primary:target.model,backup:'spare',
    onSwitch: cooling => switches.push(cooling),
    attempt: async (id, rejectModel) => {
      calls.push(id);
      if (calls.length === 1) {
        const error = Object.assign(new Error('Rate limit exceeded'), {status:429,retryAfter:1});
        rejectModel(error);
        throw error;
      }
      return id;
    }});
  assert.equal(await run(),'spare');
  assert.equal(await run(),'spare');
  assert.equal(await run({model:'primary'}),'primary');
  assert.equal(agent.model,'primary');
  await new Promise(resolve => setTimeout(resolve,1010));
  assert.equal(await run(),'primary');
  assert.deepEqual(calls,['primary','spare','spare','primary','primary']);
  assert.deepEqual(switches,[false,true]);
});

test('a reported Codex pool reset overrides the CLI parser’s default cooldown', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const agent = { codexPoolAccountId: 'pin' };
  const primary = 'harness:codex:primary';
  const calls = [];
  const run = () => withQuotaFallback({ agent, primary, backup: 'spare', onSwitch() {},
    attempt(id, rejected) {
      calls.push(id);
      if (calls.length > 1) return id;
      try { return parseCodexOutput('{"type":"turn.failed","error":{"message":"Usage limit reached"}}'); }
      catch (error) {
        assert.equal(error.retryAfterMs, 60000);
        // recordModelError adds the exhausted window when the CLI omitted a time.
        error.resetAt = new Date(Date.now() + 90000).toISOString();
        rejected(error);
        throw error;
      }
    }
  });
  assert.equal(await run(), 'spare');
  t.mock.timers.tick(60000);
  assert.equal(await run(), 'spare');
  t.mock.timers.tick(30000);
  assert.equal(await run(), primary);
  assert.deepEqual(calls, [primary, 'spare', 'spare', primary]);
});

test('no replay after tool output, authorization failure, cancellation, or error outside model execution', async () => {
  for (const reason of ['tool','denied','aborted','local','failure']) {
    const controller = new AbortController();
    const calls = [];
    const error = Object.assign(new Error('Failed'), {status:reason==='denied'?403:reason==='failure'?503:429, noModelFallback:reason==='tool'});
    await assert.rejects(withQuotaFallback({agent:{}, primary:'a', backup:'b', signal:controller.signal,
      onSwitch: () => assert.fail('unexpected retry'), attempt: async (id, rejectModel) => {
        calls.push(id);
        if (reason!=='local') rejectModel(error);
        if (reason==='aborted') controller.abort();
        throw error;
      }}), e => e === error);
    assert.deepEqual(calls,['a']);
  }
});

test('an exhausted backup is skipped until its own reset, without a false switch receipt', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const agent = {}, calls = [], switches = [];
  const run = () => withQuotaFallback({agent,primary:'a',backup:'b',onSwitch:cooling => switches.push(cooling),
    attempt: async (id, rejectModel) => {
      calls.push(id);
      if (calls.length > 2) return id;
      const error = Object.assign(new Error('Rate limit reached'), {retryAfter:id === 'a' ? 10 : 2,
        quota: dispatchQuota({}, { harnessId: id === 'a' ? 'codex' : 'claude-code' }, '', id === 'b')});
      rejectModel(error);
      throw error;
    }});
  const quota = dispatchQuota({}, { harnessId: 'claude-code' }, '', true);
  await assert.rejects(run(), {message:/backup could not finish/i, retryAfterMs:2000, quota});
  t.mock.timers.tick(500);
  await assert.rejects(run(), { status:429, code:'PROVIDER_RATE_LIMITED', retryAfterMs:1500, quota });
  assert.deepEqual(calls,['a','b']);
  assert.deepEqual(switches,[false]);
  t.mock.timers.tick(1500);
  assert.equal(await run(),'b');
  assert.deepEqual(switches,[false,true]);
  t.mock.timers.tick(8000);
  assert.equal(await run(),'a');
  assert.deepEqual(calls,['a','b','b','a']);
});

test('primary recovery does not erase an exhausted backup or suppress a replacement route', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const agent = {}, calls = [];
  const run = (backup = 'b') => withQuotaFallback({agent,primary:'a',backup,onSwitch:()=>{},
    attempt: async (id, rejectModel) => {
      calls.push(id);
      if (calls.length === 3 || id === 'c') return id;
      const error = {status:429,retryAfter:id === 'a' ? 1 : 20};
      rejectModel(error);
      throw error;
    }});
  await assert.rejects(run(), /backup could not finish/i);
  t.mock.timers.tick(1000);
  assert.equal(await run(),'a');
  await assert.rejects(run(), {status:429,retryAfterMs:1000});
  assert.equal(await run('c'),'c');
  assert.deepEqual(calls,['a','b','a','a','c']);
});

test('a Codex account or workspace change does not inherit another pin’s limit', async () => {
  const agent = {codexPoolAccountId:'one',codexPoolWorkspaceRef:'personal'};
  const primary = 'harness:codex:default', backup = 'harness:codex:model:b';
  const calls = [];
  const run = () => withQuotaFallback({agent,primary,backup,onSwitch:()=>{},
    attempt: async (id, rejectModel) => {
      calls.push(id);
      if (calls.length > 2) return id;
      const error = Object.assign(new Error('Rate limit reached'), {status:429});
      rejectModel(error);
      throw error;
    }});
  await assert.rejects(run(), /backup could not finish/i);
  agent.codexPoolWorkspaceRef = 'business';
  assert.equal(await run(),primary);
  agent.codexPoolWorkspaceRef = 'personal';
  agent.codexPoolAccountId = 'two';
  assert.equal(await run(),primary);
  agent.codexPoolAccountId = 'one';
  await assert.rejects(run(), {status:429});
  assert.deepEqual(calls,[primary,backup,primary,primary]);
});

test('a local 429 outside backup dispatch does not mark the model exhausted', async () => {
  const agent = {}, calls = [];
  const run = () => withQuotaFallback({agent,primary:'a',backup:'b',onSwitch:()=>{},
    attempt: async (id, rejectModel) => {
      calls.push(id);
      if (calls.length > 2) return id;
      const error = Object.assign(new Error('Rate limit reached'), {status:429});
      if (id === 'a') rejectModel(error);
      throw error;
    }});
  await assert.rejects(run(), /backup could not finish/i);
  assert.equal(await run(),'b');
  assert.deepEqual(calls,['a','b','b']);
});

test('a cooldown follows the connection between profiles even when its backup is disabled', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const connection = {};
  const primary = 'provider:saved:model-a';
  const spare = 'provider:saved:model-b';
  const error = Object.assign(new Error('Rate limit reached'), { status: 429, retryAfter: 7 });
  const calls = [];
  const select = (scope, backup) => withQuotaFallback({
    agent: {}, primary, backup, scopeFor: () => scope, onSwitch: cooling => assert.equal(cooling, true),
    attempt(id, rejected) {
      calls.push(id);
      if (calls.length !== 1) return id;
      rejected(error);
      throw error;
    }
  });
  await assert.rejects(select(connection), e => e === error);
  await assert.rejects(select(connection), { code: 'PROVIDER_RATE_LIMITED', retryAfterMs: 7000 });
  assert.equal(await select(connection, spare), spare);
  assert.equal(await select({}), primary, 'a replacement connection has its own allowance');
  t.mock.timers.tick(7000);
  assert.equal(await select(connection), primary);
  assert.deepEqual(calls, [primary, spare, primary, primary]);
});

test('an exhausted account blocks its other models only on the same workspace pin', async () => {
  const workspace = {};
  const primary = 'harness:codex:primary';
  const backup = 'harness:codex:second';
  const agent = { codexPoolAccountId: 'one', codexPoolWorkspaceRef: 'personal' };
  const calls = [];
  const select = (pin, spare) => withQuotaFallback({
    agent: pin, primary, backup: spare, scopeFor: () => workspace,
    onSwitch: () => assert.equal(spare, 'provider:separate:spare'),
    attempt(id, rejected) {
      calls.push(id);
      if (calls.length > 1) return id;
      const error = Object.assign(new Error('Rate limit reached'), { accountLimited: true,
        quota: dispatchQuota({}, { harnessId: 'codex' }, pin.codexPoolAccountId, false) });
      rejected(error);
      throw error;
    }
  });
  await assert.rejects(select(agent, backup), e => e.status === 429 && e.quota.backup === false);
  await assert.rejects(select({ ...agent }, backup), { status: 429 });
  assert.equal(await select({ ...agent }, 'provider:separate:spare'), 'provider:separate:spare');
  assert.equal(await select({ ...agent, codexPoolWorkspaceRef: 'business' }, backup), primary);
  assert.equal(await select({ ...agent, codexPoolAccountId: 'two' }, backup), primary);
  assert.deepEqual(calls, [primary, 'provider:separate:spare', primary, primary]);
});

test('a provider reset beyond the backoff cap still prevents another dispatch', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const agent = {};
  const day = 86400000;
  const timing = providerQuotaTiming({ resetAt: Date.now() + 5 * day });
  assert.equal(timing.retryAfterMs, day);
  let calls = 0;
  const select = () => withQuotaFallback({ agent, primary: 'provider:saved:primary',
    attempt(id, rejected) {
      if (++calls > 1) return id;
      const error = Object.assign(new Error('Rate limit reached'), timing);
      rejected(error);
      throw error;
    }
  });
  await assert.rejects(select(), /Rate limit/);
  t.mock.timers.tick(day);
  await assert.rejects(select(), { retryAfterMs: 4 * day });
  assert.equal(calls, 1);
  t.mock.timers.tick(4 * day);
  assert.equal(await select(), 'provider:saved:primary');
});

test('a reloaded Codex refusal follows only the pinned account and workspace through its reported reset', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const agent = { codexPoolAccountId: 'private-account', codexPoolWorkspaceRef: 'private-workspace' };
  const primary = 'harness:codex:model:a', other = 'harness:codex:model:b';
  const workspace = { usage: [], receipts: [] };
  const resetAt = new Date(Date.now() + 5 * 86400000).toISOString();
  const quota = dispatchQuota({ resetAt }, { harnessId: 'codex' }, agent.codexPoolAccountId, false);
  const receipt = { action: 'model:quota-wait', source: 'provider', status: 'failed',
    failureKind: 'model limit', createdAt: new Date().toISOString() };
  await assert.rejects(withQuotaFallback({ agent, primary, workspace,
    attempt(id, reject, bindCooldown) {
      const error = Object.assign(new Error('private error'), { code: 'PROVIDER_RATE_LIMITED', accountLimited: true, resetAt, quota });
      reject(error);
      bindCooldown(receipt, modelAttemptLimit(error));
      workspace.receipts.push(receipt);
      throw error;
    }
  }), /private error/);
  assert.deepEqual(Object.keys(receipt.modelCooldown).sort(), ['key', 'reported', 'until']);
  assert.doesNotMatch(JSON.stringify(workspace), /private/);
  const loaded = structuredClone(workspace);
  const pick = (pin, backup, target = loaded) => withQuotaFallback({
    agent: pin, workspace: target, primary: other, backup,
    onSwitch: cooling => assert.equal(cooling, true), attempt: id => id
  });
  await assert.rejects(pick({ ...agent }, primary), { status: 429, quota });
  assert.equal(await pick(agent, 'provider:second:a'), 'provider:second:a');
  assert.equal(await pick({ ...agent, codexPoolAccountId: 'other' }), other);
  assert.equal(await pick({ ...agent, codexPoolWorkspaceRef: 'other' }), other);
  assert.equal(await pick(agent, null, {}), other);
  t.mock.timers.tick(86400000);
  await assert.rejects(pick(agent), { retryAfterMs: 4 * 86400000, quota });
  t.mock.timers.tick(4 * 86400000);
  assert.equal(await pick(agent), other);
});

test('a failed partial attempt can cool future turns without replaying this one or inventing a reset', async () => {
  const primary = 'provider:saved:a', backup = 'provider:saved:b';
  const workspace = { usage: [] };
  const provider = { id: 'saved', createdAt: new Date().toISOString(), chatGPTWorkspaceKey: 'private-workspace' };
  const row = { createdAt: new Date().toISOString(), attemptStatus: 'failed' };
  const failure = Object.assign(new Error('private failure'), { status: 429, outputTokens: 2 });
  await assert.rejects(withQuotaFallback({
    agent: {}, primary, backup, workspace, scopeFor: () => provider,
    onSwitch: () => assert.fail('partial turn must stop'),
    attempt(id, reject, bindCooldown) {
      reject(failure);
      bindCooldown(row, modelAttemptLimit(failure));
      workspace.usage.push(row);
      throw failure;
    }
  }), { noModelFallback: true });
  assert.equal(row.modelCooldown.reported, undefined);
  assert.doesNotMatch(JSON.stringify(row), /private/);
  const loaded = structuredClone(workspace);
  const pick = (target, scope = provider, model = primary) => withQuotaFallback({
    agent: {}, primary: model, workspace: target, scopeFor: () => scope, attempt: id => id
  });
  await assert.rejects(pick(loaded), { status: 429, quota: dispatchQuota({}, { providerId: provider.id }) });
  assert.equal(await pick(loaded, provider, backup), backup);
  assert.equal(await pick(loaded, provider, 'provider:another:a'), 'provider:another:a');
  assert.equal(await pick(loaded, { ...provider, chatGPTWorkspaceKey: 'other' }), primary);
  assert.equal(await pick(loaded, { ...provider, createdAt: 'replacement' }), primary);
  for (const invalid of [
    { ...row, attemptStatus: 'completed' }, { ...row, createdAt: 'invalid' },
    { ...row, modelCooldown: { ...row.modelCooldown, reported: 'private' } },
    { ...row, modelCooldown: { ...row.modelCooldown, until: Date.now() + 86400001 } },
    { ...row, modelCooldown: { ...row.modelCooldown, until: Date.now() - 1 } }
  ]) assert.equal(await pick({ usage: [invalid], receipts: [{ ...row, action: 'unrelated' }] }), primary);
});

test('a failed CLI turn with reported output is metered and cannot be replayed', () => {
  for (const [parse, failure] of [
    [parseCodexOutput, { type: 'turn.failed', error: { message: 'Usage limit reached' } }],
    [parseClaudeOutput, { is_error: true, num_turns: 1, result: 'Usage limit reached' }]
  ]) {
    const raw = JSON.stringify({ ...failure, usage: { input_tokens: 27, output_tokens: 6, note: 'private' } });
    assert.throws(() => parse(raw), error => {
      assert.equal(error.noModelFallback, true);
      assert.equal(error.inputTokens, 27);
      assert.equal(error.outputTokens, 6);
      assert.doesNotMatch(JSON.stringify(error), /private/);
      return true;
    });
  }
});

test('a terminal outage does not promote a partial CLI message to a completed reply', () => {
  const partial = { type: 'item.completed', item: { type: 'agent_message', text: 'private unfinished work' } };
  const failure = { type: 'turn.failed', error: { message: 'private outage' }, usage: { input_tokens: 13, output_tokens: 2 } };
  assert.throws(() => parseCodexOutput([partial, failure].map(item => JSON.stringify(item)).join('\n')), error => {
    assert.equal(error.noModelFallback, true);
    assert.equal(error.inputTokens, 13);
    assert.equal(error.outputTokens, 2);
    assert.equal(isModelQuotaError(error), false);
    assert.doesNotMatch(error.message + JSON.stringify(error), /private/);
    return true;
  });
});

test('model quota evidence survives provider and CLI error formats', () => {
  for (const error of [
    { status: 429 }, { statusCode: 429 }, { code: 'insufficient_quota' },
    { code: 'subscription_sharing_usage_limit_exceeded', status: 200 },
    { type: 'rate_limit_error' }, { code: 'RESOURCE_EXHAUSTED' },
    grokRateLimitError(429, { error: 'Requests per Minute (actual/limit): 0/0' }),
    grokRateLimitError(429, null), new Error('Provider request failed (429).'),
    'You’ve hit your usage limit.', 'Quota exceeded', 'Rate limit reached for this model.',
    'The assigned Codex LB account has reached a usage limit. Try again after its quota resets.'
  ]) assert.equal(isModelQuotaError(error), true, error.message || JSON.stringify(error));
});

test('local limits, cancellations, account failures and context errors never trigger quota fallback', () => {
  for (const error of [
    null, undefined, new Error('The provider could not be reached.'), { status: 503 },
    { code: 'LOCAL_TOKEN_BUDGET_EXHAUSTED', status: 429 },
    { code: 'TASK_TOKEN_BUDGET_EXHAUSTED', status: 429 },
    { code: 'MEMORY_WRITE_RATE_LIMIT', status: 429 }, { code: 'DESKTOP_RATE_LIMIT', status: 429 },
    { name: 'AbortError', message: 'Rate limit exceeded' }, { status: 401, message: 'Rate limit reached' },
    { status: 403, code: 'insufficient_quota' }, { code: 'subscription_sharing_usage_unavailable' },
    { status: 429, message: 'The local 7-day token budget is exhausted.' },
    { status: 429, message: 'Free tier can only be used from within OpenCode' },
    'The model reached its output-token limit.', 'Maximum context length exceeded.',
    'Your rate limit settings could not be read.', 'Please refresh quota information.'
  ]) assert.equal(isModelQuotaError(error), false, error?.message || JSON.stringify(error));
});

test('cooldown uses provider units, rounds up and bounds untrusted delays', () => {
  assert.equal(modelRetryDelayMs({ retryAfter: '120' }), 120_000);
  assert.equal(modelRetryDelayMs({ retryAfterMs: 1500.1, retryAfter: 5 }), 1501);
  assert.equal(modelRetryDelayMs({ retryAfterMs: 0 }), 1000);
  assert.equal(modelRetryDelayMs({ retryAfterMs: Number.MAX_SAFE_INTEGER }), 86_400_000);
  for (const error of [null, {}, { retryAfterMs: -2 }, { retryAfter: '12junk' }, { retryAfterMs: Infinity }]) {
    assert.equal(modelRetryDelayMs(error), 60_000);
  }
});

test('OpenCode retains a numeric cooldown without forwarding private diagnostics', () => {
  const parsed = parseOpenCodeEvents(JSON.stringify({ type: 'error', error: {
    type: 'provider.free-limit', retryAfterMs: 1378 * 60_000, data: { message: 'private diagnostic' }
  } }));
  assert.equal(isModelQuotaError(parsed), true);
  assert.equal(modelRetryDelayMs(parsed), 1378 * 60_000);
  assert.doesNotMatch(JSON.stringify(parsed), /private diagnostic/);
});

test('CLI parsers distinguish a rejected turn from a turn that may already have acted', () => {
  const message = 'You have hit your usage limit. private diagnostic';
  const failure = JSON.stringify({ type: 'turn.failed', error: { message } });
  const tool = JSON.stringify({ type: 'item.started', item: { type: 'command_execution' } });
  for (const [parse, raw, blocked] of [
    [parseCodexOutput, failure, false], [parseCodexOutput, [tool, failure].join('\n'), true],
    [parseClaudeOutput, JSON.stringify({ is_error: true, result: message, num_turns: 1 }), false],
    [parseClaudeOutput, JSON.stringify({ is_error: true, result: message, num_turns: 2 }), true]
  ]) assert.throws(() => parse(raw), error => {
    assert.equal(isModelQuotaError(error), true);
    assert.equal(error.noModelFallback, blocked);
    assert.doesNotMatch(error.message + JSON.stringify(error), /private diagnostic/);
    return true;
  });
  const reply = JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: message } });
  assert.equal(parseCodexOutput(reply).content, message);
  assert.equal(parseClaudeOutput(JSON.stringify({ result: message })).content, message);
});
