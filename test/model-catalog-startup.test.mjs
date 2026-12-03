import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
const start = source.indexOf('function availableModels()');
const end = source.indexOf('\nfunction modelInfo', start);
assert.ok(start >= 0 && end > start, 'exercise the production model catalog helper');

function getAvailableModels(data) {
  const helper = vm.runInNewContext(`${source.slice(start, end)}; availableModels`, {
    state: { data }, providerCanAnswer: () => true
  });
  return Array.from(helper());
}

test('model catalog rendering tolerates the UI loading before bootstrap data arrives', () => {
  assert.deepEqual(getAvailableModels(null), []);
  assert.deepEqual(getAvailableModels({ modelCatalog: [], providers: [] }), []);
});
