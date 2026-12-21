import test from 'node:test';
import assert from 'node:assert/strict';
import { parseOpenCodeModels, parseOpenCodeV2Models } from '../lib/opencode-models.mjs';

test('OpenCode 2 prices use every reported rate tier and do not expose provider settings', () => {
  const example = { id: 'big-pickle', modelID: 'big-pickle', providerID: 'opencode', name: 'Big Pickle', type: 'chat',
    enabled: true, settings: { apiKey: 'private-fixture-key' }, capabilities: { tools: true, input: ['text'] },
    cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }] };
  const catalog = parseOpenCodeV2Models({ data: [example, { ...example, id: 'metered', cost: [...example.cost, { input: 1, output: 0 }] },
    { ...example, id: 'hidden', enabled: false }, { ...example, id: 'missing-prices', cost: [] }] });
  assert.deepEqual(catalog.map(item => [item.id, item.free]), [['opencode/big-pickle', true], ['opencode/metered', false], ['opencode/missing-prices', false]]);
  assert.doesNotMatch(JSON.stringify(catalog), /private-fixture-key/);
});
import { runHarnessProcess } from '../lib/harnesses.mjs';

test('oversized harness output reports an error instead of returning a partial catalog', async () => {
  await assert.rejects(runHarnessProcess(process.execPath, ['-e', 'process.stdout.write("x".repeat(1024))'], { maxStdoutChars: 64, rejectOversizedStdout: true }), /too much output/);
});

test('OpenCode verbose discovery uses live metadata instead of filename guesses', () => {
  const output = `warning that should be ignored
opencode/free-current
{
  "id": "free-current",
  "providerID": "opencode",
  "name": "Current Free Model",
  "status": "active",
  "cost": { "input": 0, "output": 0 },
  "limit": { "context": 200000 },
  "capabilities": { "reasoning": true, "toolcall": true, "input": { "image": true } }
}
opencode/metered-current
{
  "id": "metered-current",
  "providerID": "opencode",
  "name": "Current Metered Model",
  "status": "active",
  "cost": { "input": 1.5, "output": 7.5 },
  "limit": { "context": 100000 },
  "capabilities": { "reasoning": false, "toolcall": true, "input": { "image": false } }
}`;
  const models = parseOpenCodeModels(output);
  assert.equal(models.length, 2);
  assert.equal(models[0].label, 'Current Free Model');
  assert.equal(models[0].free, true);
  assert.deepEqual(models[0].pricing, { input: 0, output: 0 });
  assert.deepEqual(models[0].capabilities, { reasoning: true, tools: true, images: true });
  assert.equal(models[1].free, false);
  assert.deepEqual(models[1].pricing, { input: 1.5, output: 7.5 });
});

test('malformed OpenCode entries are skipped without creating fake models', () => {
  assert.deepEqual(parseOpenCodeModels('opencode/broken\n{ "cost":'), []);
  assert.deepEqual(parseOpenCodeModels('command failed'), []);
});

test('provider model identifiers can include namespaces and variants', () => {
  const ids = ['io-net/mistralai/Mistral-Nemo-Instruct-2407', 'inco/glm-5.3:fast'];
  const output = ids.map(id => `${id}\n${JSON.stringify({name: id, cost: {input: 0, output: 0}}, null, 2)}`).join('\n');
  assert.deepEqual(parseOpenCodeModels(output).map(model => model.id), ids);
});

test('metadata containing braces and escaped quotes does not end the entry early', () => {
  const metadata = { name: 'Model with {braces} and "quotes"', cost: { input: 0, output: 0 } };
  const [model] = parseOpenCodeModels(`provider/model\n${JSON.stringify(metadata, null, 2)}`);
  assert.equal(model.label, metadata.name);
  assert.equal(model.free, true);
});

test('verbose CLI discovery drops disabled and non-chat models, preserves legacy text and accounts for cache charges', () => {
  const output = [
    ['voice', { type: 'speech' }], ['disabled', { enabled: false }], ['legacy', { name: 'Legacy' }],
    ['tier', { type: 'chat', cost: { input: 0, output: 0, cache_read: 0.01 } }],
  ].map(([id, details]) => 'opencode/' + id + '\n' + JSON.stringify(details, null, 2)).join('\n');
  assert.deepEqual(parseOpenCodeModels(output).map(item => [item.id, item.free]), [['opencode/legacy', false], ['opencode/tier', false]]);
});

test('unknown, coerced and negative prices never qualify a model for free-only routing', () => {
  for (const cost of [{input:null,output:null},{input:'',output:''},{input:false,output:false},
    {input:'0',output:'0'},{input:0},{input:0,output:null},{input:-1,output:0},{}]) {
    const [model] = parseOpenCodeModels(`opencode/unknown\n${JSON.stringify({cost},null,2)}`);
    assert.equal(model.free,false); assert.equal(model.pricing,null);
  }
  const [numeric] = parseOpenCodeModels(`opencode/explicit-zero\n${JSON.stringify({cost:{input:0,output:0}},null,2)}`);
  assert.equal(numeric.free,true); assert.deepEqual(numeric.pricing,{input:0,output:0});
});
