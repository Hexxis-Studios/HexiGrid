import test from 'node:test';
import assert from 'node:assert/strict';
import { createModelPool, publicPoolAccounts } from '../lib/model-pool.mjs';
import { dispatchQuota, jobQuotaMessage, withQuotaFallback } from '../lib/model-quota.mjs';
import { completeWithProvider } from '../lib/providers.mjs';

// Uses an already limited local pool account. No worker keys, cloud turns,
// profile edits or attempts to drain an account to manufacture a limit.
test('live pool refusal routes one turn to a local backup and remembers the reset', {
  skip: process.env.HEXIGRID_QA_LIVE_POOL !== '1', timeout: 90000
}, async t => {
  t.diagnostic('test PID ' + process.pid);
  const pool = createModelPool();
  const local = 'http://127.0.0.1:11434';
  const get = async url => {
    const result = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10000) });
    assert.ok(result.ok);
    return result.json();
  };
  const accounts = publicPoolAccounts(await get(pool.baseUrl + '/api/accounts'));
  const account = accounts.find(a => ['rate_limited', 'quota_exceeded'].includes(a.status) &&
    a.remaining.primary === 0 && Date.parse(a.resets.primary) > Date.now());
  if (!account) return t.skip('no existing account with a current primary limit');
  const catalog = await get(pool.baseUrl + '/backend-api/codex/models');
  const model = (catalog.data || catalog.models || catalog).find(m =>
    m.metadata?.supported_reasoning_levels?.some(r => r.effort === 'low'));
  assert.ok(model);
  const backup = process.env.HEXIGRID_QA_OLLAMA_RESUME || 'gemma3:4b';
  assert.ok((await get(local + '/api/tags')).models.some(m => m.name === backup && m.details?.format === 'gguf' && !m.remote_model));
  const primary = 'harness:codex:' + model.id;
  const agent = { model: primary, codexPoolAccountId: account.id };
  const switches = [];
  let checks = 0;
  const turn = word => withQuotaFallback({
    agent, primary, backup, onSwitch: cooling => switches.push(cooling),
    async attempt(id, rejected) {
      if (id === primary) {
        checks++;
        try {
          await pool.verifyPinnedTarget({ accountId: account.id, model: model.id, reasoningEffort: 'low' });
        } catch (error) {
          assert.equal(error.code, 'PROVIDER_RATE_LIMITED');
          error.quota = dispatchQuota(error, { harnessId: 'codex' }, account.id, false);
          assert.ok(error.quota.accountRef === account.accountRef && account.accountRef);
          assert.ok(Date.parse(error.quota.resetAt) >= Date.parse(account.resets.primary));
          const message = jobQuotaMessage(error.quota);
          assert.ok(message.includes(account.accountRef) && message.includes(error.quota.resetAt));
          assert.ok(!message.includes(account.id));
          t.diagnostic('Pool limit confirmed, redacted account reference and reset ' + error.quota.resetAt);
          rejected(error);
          throw error;
        }
        assert.fail('pool limitation changed during the check');
      }
      assert.equal(id, backup);
      return completeWithProvider({ baseUrl: local + '/v1' }, '', id,
        'Return only the following one-word label in uppercase: ' + word, { maxAttempts: 1, maxOutputTokens: 16 });
    }
  });
  for (const word of ['COPPER', 'BRASS']) {
    const answer = await turn(word);
    assert.equal(answer.content.trim(), word);
    assert.ok(answer.inputTokens > 0 && answer.outputTokens > 0);
    t.diagnostic([backup, word, answer.inputTokens, answer.outputTokens].join(' '));
  }
  assert.deepEqual(switches, [false, true]);
  assert.equal(checks, 1);
  assert.equal(agent.model, primary);
});
