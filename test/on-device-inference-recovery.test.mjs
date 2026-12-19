import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

async function harness({ deleteCache, importEngine, checkUsageBudget, markUsageUnconfirmed } = {}) {
  const events = [];
  const workers = [];
  const loads = [];
  const deleted = [];
  const timers = new Set();
  let rejectLoad;
  let resolveLoad;
  const webllm = {
    prebuiltAppConfig: { model_list: [{ model_id: 'test-model', vram_required_MB: 1 }] },
    CreateWebWorkerMLCEngine(worker, modelId, options) {
      return new Promise((resolve, reject) => { workers.push(worker); rejectLoad = reject; resolveLoad = resolve; loads.push({ resolve, reject, options }); });
    },
    async deleteModelAllInfoInCache(modelId) { deleted.push(modelId); await deleteCache?.(); }
  };
  class WorkerStub { constructor() { this.terminated = false; } terminate() { this.terminated = true; } }
  const window = { isSecureContext: true, dispatchEvent: (event) => events.push(event), hexigridCheckUsageBudget: checkUsageBudget,
    hexigridMarkUsageUnconfirmed: markUsageUnconfirmed,
  };
  const context = vm.createContext({ window, AbortController, navigator: { gpu: { requestAdapter: async () => ({}) }, userAgent: 'test' },
    location: { hostname: 'localhost' }, Worker: WorkerStub,
    setTimeout: callback => { timers.add(callback); return callback; }, clearTimeout: callback => timers.delete(callback),
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init.detail; } }, __importEngine: url => importEngine ? importEngine(url, webllm) : Promise.resolve(webllm),
  });
  let source = await readFile(new URL('../public/on-device-inference.js', import.meta.url), 'utf8');
  source = source.replace("import('/vendor/web-llm.js' + (state.moduleAttempt ? `?retry=${state.moduleAttempt}` : ''))", "__importEngine('/vendor/web-llm.js' + (state.moduleAttempt ? `?retry=${state.moduleAttempt}` : ''))");
  vm.runInContext(source, context);
  const api = window.HexiGridOnDevice;
  const request = { modelId: 'test-model', messages: [{ role: 'user', content: 'hello' }] };
  return { api, events, workers, loads, deleted, request, timers, fail: (error) => rejectLoad(error), resolve: (engine) => resolveLoad(engine) };
}

test('a revoked Workspace turn stops after a cold load and a fresh turn reuses the worker', async () => {
  let revoked = false;
  let generated = 0;
  const checks = [];
  const h = await harness({ checkUsageBudget: async details => {
    if (!details) return;
    checks.push(details.workspaceContextTag);
    if (revoked) throw Object.assign(new Error('Workspace access changed before generation began.'), {
      body: { code: 'BROWSER_TURN_CHANGED' }
    });
    return { reservationId: null, outputTokenLimit: 32 };
  } });
  const pending = h.api.complete({ ...h.request, workspaceContextTag: 'old-tag' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.workers.length, 1);
  assert.deepEqual(checks, [], 'the scoped authorization is checked after loading');
  revoked = true;
  h.resolve({ chat: { completions: { async *create({ max_tokens }) {
    generated++;
    assert.equal(max_tokens, 32);
    yield { choices: [{ delta: { content: 'Current response.' } }] };
  } } } });
  await assert.rejects(pending, { code: 'BROWSER_TURN_CHANGED' });
  assert.equal(generated, 0, 'the worker never decoded the stale prompt');
  revoked = false;
  const result = await h.api.complete({ ...h.request, workspaceContextTag: 'current-tag' });
  assert.equal(result.content, 'Current response.');
  assert.equal(generated, 1);
  assert.equal(h.workers.length, 1);
  assert.deepEqual(checks, ['old-tag', 'current-tag']);
});

test('interrupted cold download reports failure state with retry and no cloud fallback', async () => {
  const h = await harness();
  const pending = h.api.complete(h.request);
  await new Promise((resolve) => setImmediate(resolve));
  h.fail(new Error('Failed to fetch model download'));
  await assert.rejects(pending, /connection and available storage/i);
  const failed = h.events.findLast((event) => event.type === 'hexigrid:on-device-load-state' && event.detail.state === 'failed').detail;
  assert.equal(failed.retry, true);
  assert.equal(failed.cancel, false);
  assert.match(failed.message, /will not send your prompt to a cloud model automatically/i);
});

test('local model preparation reports specific compatibility and storage failures without raw details', async () => {
  const h = await harness();
  const failures = [
    ['ShaderF16SupportError: This model requires WebGPU extension shader-f16', /graphics feature unavailable/i],
    ['QuotaExceededError: Failed to write the model download', /ran out of storage/i],
    ['UnsupportedTokenizerFilesError: Cannot handle tokenizer files private-fixture', /could not load the selected model’s files/i],
  ];
  for (const [detail, message] of failures) {
    const pending = h.api.retryLoad('test-model');
    await new Promise(resolve => setImmediate(resolve));
    h.fail(detail);
    await assert.rejects(pending, message);
    const failed = h.events.findLast(event => event.detail.state === 'failed').detail;
    assert.match(failed.message, message);
    assert.doesNotMatch(failed.message, /shader-f16|private-fixture|QuotaExceededError/);
    assert.equal(h.workers.at(-1).terminated, true);
  }
});

test('a short spoken turn gives the usage reservation and model the same output limit', async () => {
  const requested = [];
  const modelLimits = [];
  const h = await harness({ checkUsageBudget: async details => {
    if (details) requested.push(details.maxOutputTokens);
    return { outputTokenLimit: requested.length === 1 ? 256 : 48 };
  } });
  const request = { ...h.request, maxOutputTokens: 96 };
  const first = h.api.complete(request);
  await new Promise(resolve => setImmediate(resolve));
  h.resolve({ chat: { completions: { async *create({ max_tokens }) {
    modelLimits.push(max_tokens);
    yield { choices: [{ delta: { content: 'Hello.' } }] };
  } } } });
  await first;
  await h.api.complete(request);
  await h.api.complete(h.request);
  assert.deepEqual(requested, [96, 96, 512]);
  assert.deepEqual(modelLimits, [96, 48, 48]);
});

test('removing a preparing model cancels its worker before deleting its recoverable cache', { timeout: 1500 }, async () => {
  const h = await harness();
  const first = h.api.retryLoad('test-model');
  const cancelled = assert.rejects(first, /cancelled/i);
  await new Promise(resolve => setImmediate(resolve));
  await h.api.clearCache('test-model');
  assert.equal(h.workers[0].terminated, true);
  await cancelled;
  assert.deepEqual(h.deleted, ['test-model']);
  assert.equal(h.api.activeModel(), '');
  h.loads[0].resolve({});
  h.loads[0].options.initProgressCallback({ text: 'obsolete progress', progress: 1 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.workers[0].terminated, true);
  assert.equal(h.api.activeModel(), '');
  assert.equal(h.events.some(e => e.detail.state === 'ready' || e.detail.text === 'obsolete progress'), false);
});

test('unload cancels pending preparation without installing a late engine', { timeout: 1500 }, async () => {
  const h = await harness();
  const first = h.api.retryLoad('test-model');
  const cancelled = assert.rejects(first, /cancelled/i);
  await new Promise(resolve => setImmediate(resolve));
  await h.api.unload();
  assert.equal(h.workers[0].terminated, true);
  await cancelled;
  h.loads[0].resolve({ unload: async () => {} });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.api.activeModel(), '');
});

test('simultaneous preparation shares one worker and immediate cancel/retry keeps the new load cancellable', async () => {
  const h = await harness();
  const first = h.api.retryLoad('test-model');
  const same = h.api.retryLoad('test-model');
  const firstCancelled = assert.rejects(first, /cancelled/i);
  const sameCancelled = assert.rejects(same, /cancelled/i);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.workers.length, 1);
  assert.equal(h.api.cancelLoad(), true);
  const retry = h.api.retryLoad('test-model');
  const retryCancelled = assert.rejects(retry, /cancelled/i);
  await firstCancelled;
  await sameCancelled;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.workers.length, 2);
  assert.equal(h.workers[1].terminated, false);
  assert.equal(h.api.cancelLoad(), true);
  await retryCancelled;
});

test('cancel terminates an active worker and retry starts a fresh load', async () => {
  const h = await harness();
  const first = h.api.complete(h.request);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.api.cancelLoad(), true);
  assert.equal(h.workers[0].terminated, true);
  await assert.rejects(first, /cancelled/i);
  const second = h.api.retry(h.request);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.workers.length, 2);
  assert.equal(h.workers[1].terminated, false);
  h.fail(new Error('Failed to fetch model download'));
  await assert.rejects(second, /connection and available storage/i);
});

test('retry waits until cache deletion finishes, including an actionable deletion failure', async () => {
  let finish;
  const h = await harness({ deleteCache: () => new Promise(resolve => { finish = resolve; }) });
  const clear = h.api.clearCache('test-model');
  const retry = h.api.retryLoad('test-model');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.workers.length, 0);
  finish();
  await clear;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.workers.length, 1);
  h.fail(new Error('Failed to fetch'));
  await assert.rejects(retry, /connection and available storage/i);

  const denied = await harness({ deleteCache: async () => { throw Error('Synthetic cache unavailable'); } });
  await assert.rejects(denied.api.clearCache('test-model'), /cache unavailable/);
  const later = denied.api.retryLoad('test-model');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(denied.workers.length, 1);
  denied.fail(new Error('Failed to fetch'));
  await assert.rejects(later, /connection and available storage/i);
});

test('a late cancelled worker failure cannot terminate or clear the fresh retry', async () => {
  const h = await harness();
  const first = h.api.retryLoad('test-model');
  const cancelled = assert.rejects(first, /cancelled/i);
  await new Promise(resolve => setImmediate(resolve));
  h.api.cancelLoad();
  const retry = h.api.retryLoad('test-model');
  const retried = assert.rejects(retry, /cancelled/i);
  await cancelled;
  await new Promise(resolve => setImmediate(resolve));
  h.loads[0].reject(Error('old worker failed'));
  h.loads[0].options.initProgressCallback({ text: 'old worker progress', progress: 1 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.workers[1].terminated, false);
  assert.equal(h.events.some(e => e.detail.text === 'old worker progress'), false);
  assert.equal(h.api.cancelLoad(), true);
  await retried;
});

test('cancellation during catalog preparation prevents worker creation', async () => {
  const h = await harness();
  const first = h.api.retryLoad('test-model');
  const cancelled = assert.rejects(first, /cancelled/i);
  assert.equal(h.api.cancelLoad(), true);
  await cancelled;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.workers.length, 0);
});

test('catalog retries a failed module import using a fresh local URL and shares the recovered module', async () => {
  const urls = [];
  const h = await harness({ importEngine: async (url, module) => {
    urls.push(url);
    if (url === '/vendor/web-llm.js') throw Error('Synthetic unavailable engine');
    return module;
  } });
  await assert.rejects(h.api.supportedModels(), /refresh supported models/i);
  const results = await Promise.all([h.api.supportedModels(), h.api.supportedModels()]);
  assert.deepEqual(urls, ['/vendor/web-llm.js', '/vendor/web-llm.js?retry=1']);
  assert.equal(results[0].models.length, 1);
  assert.equal(results[1].models.length, 1);
  assert.equal(h.workers.length, 0);
});

const tick = () => new Promise(resolve => setImmediate(resolve));
const successEngine = { chat: { completions: { async *create() { yield { choices: [{ delta: { content: 'Reply from this device' } }] }; } } } };

test('a queued cancellation leaves the active reply alone and a stalled worker is retired after Stop', async () => {
  const h = await harness();
  const active = new AbortController();
  const queued = new AbortController();
  let interrupts = 0;
  let completeStalled;
  const lateProgress = [];
  const first = h.api.complete({ ...h.request, signal: active.signal, onProgress: value => lateProgress.push(value) });
  await tick();
  h.resolve({ interruptGenerate() { interrupts++; }, chat: { completions: { create: () => new Promise(resolve => { completeStalled = resolve; }) } } });
  await tick();
  const cancelledQueued = h.api.complete({ ...h.request, signal: queued.signal });
  queued.abort();
  await assert.rejects(cancelledQueued, { name: 'AbortError' });
  assert.equal(interrupts, 0);
  const stopped = assert.rejects(first, { name: 'AbortError' });
  active.abort();
  assert.equal(interrupts, 1);
  assert.equal(h.workers[0].terminated, false);
  assert.equal(h.timers.size, 1);
  [...h.timers][0]();
  await stopped;
  assert.equal(h.workers[0].terminated, true);
  assert.equal(h.timers.size, 0);
  const next = h.api.complete(h.request);
  await tick();
  assert.equal(h.workers.length, 2);
  h.resolve(successEngine);
  assert.equal((await next).content, 'Reply from this device');
  const beforeLateReply = lateProgress.slice();
  completeStalled([{ choices: [{ delta: { content: 'late abandoned text' } }] }]);
  await tick();
  assert.deepEqual(lateProgress, beforeLateReply);
  assert.equal(h.workers[1].terminated, false);
  assert.deepEqual(h.deleted, []);
});

test('a responsive interrupt preserves the warm worker and the next turn gets its own stream', async () => {
  const h = await harness();
  const active = new AbortController();
  let finish;
  let calls = 0;
  const first = h.api.complete({ ...h.request, signal: active.signal });
  await tick();
  h.resolve({ interruptGenerate() { finish(); }, chat: { completions: { async *create() {
    if (++calls === 1) await new Promise(resolve => { finish = resolve; });
    yield { choices: [{ delta: { content: 'Complete reply' } }] };
  } } } });
  await tick();
  const next = h.api.complete(h.request);
  active.abort();
  await assert.rejects(first, { name: 'AbortError' });
  assert.equal((await next).content, 'Complete reply');
  assert.equal(calls, 2);
  assert.equal(h.workers.length, 1);
  assert.equal(h.workers[0].terminated, false);
  assert.equal(h.timers.size, 0);
});

test('closing the workspace stops a cold reply and queued work without discarding cached weights', async () => {
  const h = await harness();
  const first = h.api.complete(h.request);
  const second = h.api.complete(h.request);
  const outstanding = [first, second].map(promise => assert.rejects(promise, { name: 'AbortError' }));
  await tick();
  h.api.unload();
  await Promise.all(outstanding);
  assert.equal(h.workers.length, 1);
  assert.equal(h.workers[0].terminated, true);
  assert.deepEqual(h.deleted, []);
  const next = h.api.complete(h.request);
  await tick();
  h.resolve(successEngine);
  assert.equal((await next).content, 'Reply from this device');
});

test('cancelling during authorization never sends the prompt to the worker and handles a late reservation', async () => {
  let finishReservation;
  const unconfirmed = [];
  const h = await harness({
    checkUsageBudget: details => details ? new Promise(resolve => { finishReservation = resolve; }) : null,
    markUsageUnconfirmed: details => unconfirmed.push(details.reservationId),
  });
  const stop = new AbortController();
  const first = h.api.complete({ ...h.request, signal: stop.signal });
  await tick();
  h.resolve({ chat: { completions: { create() { assert.fail('A stopped prompt reached the worker'); } } } });
  await tick();
  stop.abort();
  await assert.rejects(first, { name: 'AbortError' });
  finishReservation({ reservationId: 'synthetic-local-reservation' });
  await tick();
  assert.deepEqual(unconfirmed, ['synthetic-local-reservation']);
  assert.equal(h.workers[0].terminated, false);
});

test('a lost GPU worker is retired so retry can reopen the same cached model', async () => {
  const h = await harness();
  const first = h.api.complete(h.request);
  await tick();
  h.resolve({ chat: { completions: { create() { throw new Error('WebGPU device lost'); } } } });
  await assert.rejects(first, /smaller model/);
  assert.equal(h.workers[0].terminated, true);
  const retry = h.api.retry(h.request);
  await tick();
  h.resolve(successEngine);
  assert.equal((await retry).content, 'Reply from this device');
  assert.deepEqual(h.deleted, []);
});
