import test from 'node:test';
import assert from 'node:assert/strict';
import { completeWithProvider } from '../lib/providers.mjs';
import { canRenewAccount } from '../public/oauth-sessions.mjs';

const provider = { baseUrl: 'https://provider.example/v1', apiStyle: 'openai-chat' };
const ok = () => ({ ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) });
const failed = status => ({ ok: false, status });

test('incomplete and malformed replies never complete a turn or allow replay', async () => {
  for (const [apiStyle, body] of [
    ['openai-chat', { choices: [{ finish_reason: 'length', message: { content: 'private' } }] }],
    ['anthropic', { stop_reason: 'max_tokens', content: [{ type: 'text', text: 'private' }] }],
    ['google-gemini', { candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: 'private' }] } }] }],
    ['openai-responses', { output_text: 'private', status: 'incomplete' }],
    ['openai-responses', { output: { private: true }, usage: { output_tokens: 5 } }],
    ['openai-chat', null]
  ]) {
    const failures = [];
    await assert.rejects(completeWithProvider({ ...provider, apiStyle }, '', 'm', 'p', {
      fetcher: () => Response.json(body), onAttemptFailure: failure => failures.push(failure)
    }), { noModelFallback: true });
    assert.equal(failures.length, 1);
    assert.equal(failures[0].noModelFallback, true);
    assert.equal(failures[0].outputTokens, body?.usage?.output_tokens ?? null);
    assert.doesNotMatch(JSON.stringify(failures), /private/);
  }
});

test('ChatGPT quota resets survive without a retry header and partial streams block replay', async t => {
  const now = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now });
  const plan = { ...provider, apiStyle: 'chatgpt-plan' };
  const error = { code: 'usage_limit_reached', resets_in_seconds: 172800 };
  const resetAt = new Date(now + 172800000).toISOString();
  await assert.rejects(completeWithProvider(plan, '', 'm', 'p', {
    fetcher: () => Response.json({ error }, { status: 429 })
  }), { resetAt, rejectedBeforeGeneration: true });
  const delta = 'data: {"type":"response.output_text.delta","delta":"private"}\n\n';
  const done = 'data: {"type":"response.completed","response":{}}\n\n';
  for (const tail of ['data: {"type":"response.completed","response":true}\n\n', done + 'data: {',
    'data: {"type":"response.output_text.delta","delta":3}\n\n' + done,
    'data: ' + JSON.stringify({ type: 'response.failed', response: { error } }) + '\n\n']) {
    await assert.rejects(completeWithProvider(plan, '', 'm', 'p', {
      fetcher: () => new Response(delta + tail)
    }), { noModelFallback: true, rejectedBeforeGeneration: false });
  }
});

test('429, 5xx, and network failures retry with capped exponential backoff', async () => {
  for (const failure of [() => failed(429), () => failed(503), () => { throw new TypeError('network'); }]) {
    let calls = 0; const delays = [], attempts = [];
    await assert.rejects(completeWithProvider(provider, '', 'm', 'p', {
      onAttemptFailure: attempt => attempts.push(attempt),
      maxAttempts: 4, fetcher: async () => { calls++; return failure(); }, sleep: async ms => delays.push(ms)
    }));
    assert.equal(calls, 4);
    assert.equal(attempts.length, calls);
    assert.ok(attempts.slice(0, -1).every(item => item.modelLimit === null));
    assert.equal(Boolean(attempts.at(-1).modelLimit), attempts.at(-1).rejectedBeforeGeneration);
    assert.ok(attempts.every(item => item.inputTokens === null && item.outputTokens === null));
    assert.doesNotMatch(JSON.stringify(attempts), /network|provider.example/);
    assert.deepEqual(delays, [250, 500, 1000]);
  }
  let calls = 0; const delays = [], attempts = [];
  const result = await completeWithProvider(provider, '', 'm', 'p', {
    onAttemptFailure: attempt => attempts.push(attempt),
    maxAttempts: 4, fetcher: async () => ++calls < 3 ? failed(503) : ok(), sleep: async ms => delays.push(ms)
  });
  assert.equal(result.content, 'ok'); assert.equal(calls, 3); assert.deepEqual(delays, [250, 500]);
  assert.equal(attempts.length, 2, 'success is already recorded by the caller');
});

test('401, 403, and invalid request statuses fail immediately', async () => {
  for (const status of [400, 401, 403, 422]) {
    let calls = 0;
    await assert.rejects(completeWithProvider(provider, '', 'm', 'p', { fetcher: async () => { calls++; return failed(status); }, sleep: async () => {} }));
    assert.equal(calls, 1);
  }
});

test('explicit provider retry windows prevent rapid repeat requests without a backup', async () => {
  let calls = 0;
  const failures = [];
  await assert.rejects(completeWithProvider(provider, '', 'm', 'p', {
    onAttemptFailure: failure => failures.push(failure),
    fetcher: async () => {
      calls++;
      return new Response(null, { status: 429, headers: { 'Retry-After': '90' } });
    },
    sleep: async () => {}
  }), error => {
    assert.equal(error.code, 'PROVIDER_RATE_LIMITED');
    assert.equal(error.rejectedBeforeGeneration, true);
    assert.equal(error.retryAfterMs, 90000);
    assert.deepEqual(failures[0].modelLimit, { account: false, until: Date.parse(error.retryAt), reported: 'retryAt' });
    return true;
  });
  assert.equal(calls, 1);
});

test('partial response text prevents replay even when the error omits token counts', async () => {
  let calls = 0;
  const failures = [];
  await assert.rejects(completeWithProvider({ ...provider, apiStyle: 'openai-responses' }, '', 'm', 'p', {
    onAttemptFailure: failure => failures.push(failure),
    fetcher: async () => {
      calls++;
      return Response.json({ output_text: 'private partial response', error: { type: 'insufficient_quota' } }, { status: 429 });
    }
  }), { noModelFallback: true, rejectedBeforeGeneration: false });
  assert.equal(calls, 1);
  assert.equal(failures[0].modelLimit.account, true);
  assert.equal(failures[0].noModelFallback, true);
  assert.doesNotMatch(JSON.stringify(failures), /private partial response/);
});

test('an OAuth refusal permits account recovery only before generation', async () => {
  for (const apiStyle of ['chatgpt-plan', 'grok-oauth', 'huggingface-oauth']) {
    for (const partial of [false, true]) {
      const failures = [];
      const usage = apiStyle === 'huggingface-oauth' ? { completion_tokens: 2 } : { output_tokens: 2 };
      await assert.rejects(completeWithProvider({ ...provider, apiStyle }, '', 'm', 'p', {
        onAttemptFailure: failure => failures.push(failure),
        fetcher: async () => Response.json({ error: { code: 'invalid_token' }, ...(partial && { usage }) }, { status: 401 })
      }), error => {
        assert.equal(canRenewAccount(error), !partial);
        assert.equal(Boolean(error.noModelFallback), partial);
        return true;
      });
      assert.equal(failures.length, 1);
      assert.equal(failures[0].modelLimit, null);
      assert.equal(failures[0].rejectedBeforeGeneration, !partial);
      assert.equal(failures[0].outputTokens, partial ? 2 : null);
    }
  }
});

test('Grok reports zero account-model quota without retrying or exposing the team identifier', async () => {
  const grok = { baseUrl: 'https://api.x.ai/v1', apiStyle: 'grok-oauth' };
  let calls = 0;
  await assert.rejects(completeWithProvider(grok, 'fixture', 'grok-test', 'Reply READY', {
    fetcher: async () => {
      calls++;
      return Response.json({ error: 'Too many requests for team fixture-team. Requests per Minute (actual/limit): 0/0.' }, { status: 429 });
    },
    sleep: async () => { assert.fail('Zero quota should not retry'); }
  }), error => error.code === 'PROVIDER_MODEL_NO_QUOTA' && /0 requests per minute/.test(error.message) && !error.message.includes('fixture-team'));
  assert.equal(calls, 1);
});

test('abort during backoff cancels before another attempt', async () => {
  const controller = new AbortController(); let calls = 0;
  await assert.rejects(completeWithProvider(provider, '', 'm', 'p', {
    signal: controller.signal,
    fetcher: async () => { calls++; return failed(429); },
    sleep: async (_ms, signal) => { controller.abort(); assert.equal(signal, controller.signal); }
  }), { name: 'AbortError' });
  assert.equal(calls, 1);
});

test('abort interrupts the default provider retry wait instead of waiting out backoff', async () => {
  const controller = new AbortController(); let calls = 0;
  const pending = completeWithProvider(provider, '', 'm', 'p', {
    signal: controller.signal,
    fetcher: async () => {
      calls++;
      setTimeout(() => controller.abort(), 10);
      return failed(503);
    }
  });
  const settledPromptly = await Promise.race([
    pending.then(() => true, () => true),
    new Promise(resolve => setTimeout(() => resolve(false), 100))
  ]);
  assert.equal(settledPromptly, true, 'the cancelled request should not wait for the 250 ms retry backoff');
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(calls, 1);
});
