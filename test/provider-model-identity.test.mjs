import test from 'node:test';
import assert from 'node:assert/strict';
import { completeWithProvider } from '../lib/providers.mjs';
import { compareProviderModel, safeReportedModel } from '../lib/provider-model-identity.mjs';

test('text adapters keep the model from the response separate from the requested ID', async () => {
  const chat = { choices: [{ message: { content: 'ok' } }] };
  for (const [apiStyle, fields] of [
    ['openai-chat', chat],
    ['huggingface-oauth', chat],
    ['openai-responses', { output_text: 'ok' }],
    ['grok-oauth', { output_text: 'ok' }],
    ['anthropic', { content: [{ type: 'text', text: 'ok' }] }],
    ['google-gemini', { candidates: [{ content: { parts: [{ text: 'ok' }] } }] }]
  ]) {
    const provider = { apiStyle, baseUrl: 'https://provider.example/v1' };
    const read = metadata => completeWithProvider(provider, 'fixture-key', 'requested', 'message', {
      fetcher: () => Response.json({ ...fields, ...metadata })
    });
    const result = await read({ model: 'served', modelVersion: 'served-version' });
    assert.equal(result.reportedModel, apiStyle === 'google-gemini' ? 'served-version' : 'served', apiStyle);
    assert.equal('reportedModel' in await read({}), false);
    assert.equal('reportedModel' in await read({ model: 'model/fixture-key', modelVersion: 'fixture-key' }), false);
  }
});

test('ChatGPT stream uses completion metadata before creation metadata and ignores output text', async () => {
  const read = (initial, final) => completeWithProvider({ apiStyle: 'chatgpt-plan' }, 'fixture-token', 'requested', 'message', {
    fetcher: () => new Response([
      { type: 'response.created', response: { model: initial } },
      { type: 'response.output_text.delta', delta: 'I used a different model.' },
      { type: 'response.completed', response: { model: final } }
    ].map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''))
  });
  assert.equal((await read('announced', 'served')).reportedModel, 'served');
  assert.equal((await read('announced')).reportedModel, 'announced');
  assert.equal('reportedModel' in await read('announced', 'fixture-token'), false);
  assert.equal('reportedModel' in await read(), false);
});

test('invalid or sensitive IDs are omitted and never classified as a match', () => {
  for (const value of [null, undefined, {}, [], 3, '', 'bad\nvalue', 'x'.repeat(241), 'https://provider.example',
    'a/../b', '<script>', 'Bearer value', 'key=private', 'account@example.com', 'hf_' + 'a'.repeat(24)]) {
    assert.equal(safeReportedModel(value), '');
    assert.equal(compareProviderModel('x', value), 'unreported');
  }
});

test('model comparison preserves exact variants, namespaces and pinned versions', () => {
  assert.equal(compareProviderModel('org/Model-7B:q4_k', 'org/Model-7B:q4_k'), 'match');
  assert.equal(compareProviderModel('gpt-4o', 'gpt-4o-2024-08-06'), 'alias');
  assert.equal(compareProviderModel('claude-sonnet-4', 'claude-sonnet-4-20250514'), 'alias');
  for (const [requested, actual] of [
    ['gpt-4o', 'gpt-4o-mini-2024-08-06'], ['gpt-4o', 'gpt-4o-2024-02-31'],
    ['gpt-4o-2024-08-06', 'gpt-4o-2024-11-20'], ['gpt-4o-2024-08-06', 'gpt-4o'],
    ['org/model', 'another/model'], ['org/Model', 'org/model'], ['chat:7b', 'chat:70b']
  ]) assert.equal(compareProviderModel(requested, actual), 'mismatch');
});

test('recognized provider route and version conventions do not leak into other connectors', () => {
  for (const [provider, requested, actual] of [
    [{ apiStyle: 'google-gemini' }, 'gemini-2.0-flash', 'models/gemini-2.0-flash-001'],
    [{ baseUrl: 'https://router.huggingface.co/v1' }, 'org/model:route', 'org/model'],
    [{ baseUrl: 'http://127.0.0.1:11434/v1' }, 'local', 'local:latest']
  ]) {
    assert.equal(compareProviderModel(requested, actual, provider), 'alias');
    assert.equal(compareProviderModel(requested, actual), 'mismatch');
  }
});
