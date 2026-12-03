import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../public/hexikeys-ui.js', import.meta.url), 'utf8');
function mount(status) {
  const handlers = {}, windowHandlers = {}, requests = [];
  const root = { innerHTML: '', addEventListener: (name, handler) => { handlers[name] = handler; },
    closest: () => null, querySelector: () => null, insertAdjacentHTML: () => {} };
  vm.runInNewContext(source, {
    document: { cookie: 'hexigrid_csrf=synthetic-csrf', querySelector: selector => selector === '[data-hexikeys-app]' ? root : null },
    window: { confirm: () => true, addEventListener: (name, handler) => { windowHandlers[name] = handler; } },
    fetch: async (url, options) => { requests.push({ url, options }); return { ok: true, json: async () => typeof status === 'function' ? status() : status }; },
    setTimeout, clearTimeout, URL,
  });
  return { root, handlers, requests, enter: view => windowHandlers['hexigrid:view-change']({ detail: { view } }) };
}

test('embedded UI unlocks the existing vault in place and never launches another window', async () => {
  const f = mount({ vault: { configured: true, unlocked: false } });
  f.enter('tasks');
  assert.equal(f.requests.length, 0);
  f.enter('hexikeys');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.requests[0].url, '/api/addons/hexikeys');
  assert.match(f.root.innerHTML, /Unlock your vault/);
  assert.match(f.root.innerHTML, /data-hk-form="unlock"/);
  assert.doesNotMatch(f.root.innerHTML, /Open vault|Connect HexiKeys/);
  assert.doesNotMatch(source, /window\.open|data-hexikeys-action="open"|launchBundledHexiKeys/);
});

test('unknown vault status shows a retry and keeps setup and unlock hidden', async () => {
  let status = {};
  const f = mount(() => status);
  f.enter('hexikeys');
  await new Promise(setImmediate);
  assert.match(f.root.innerHTML, /Retry vault status/);
  assert.doesNotMatch(f.root.innerHTML, /Unlock your vault|Create your vault/);
  status = { vault: { configured: false, unlocked: false } };
  await f.handlers.click({ target: { closest: selector => selector === '[data-hk]' ? { dataset: { hk: 'retry-status' } } : null } });
  assert.match(f.root.innerHTML, /Create your vault/);
});

test('embedded vault exposes item, scoped-reference, lock, backup and restore actions without placeholder records', () => {
  assert.match(source, /api\('items'\)/);
  assert.match(source, /api\(`items\/\$\{encodeURIComponent\(oldId\)\}`\)/);
  assert.match(source, /api\('references'\)/);
  assert.match(source, /api\('capture-requests'\)/);
  assert.match(source, /api\('lock', \{ method: 'POST'/);
  assert.match(source, /api\('backup', \{ method: 'POST'/);
  assert.match(source, /api\('restore', \{ method: 'POST'/);
  assert.match(source, /No saved items yet/);
  assert.doesNotMatch(source, /twitter|gmail|placeholder bookmark|fake history/i);
  assert.match(source, /x-hexigrid-csrf/);
  assert.equal((source.match(/data-hk-search/g) || []).length, 3, 'one search control and its event-query references');
  assert.doesNotMatch(source.slice(source.indexOf('function renderList()'), source.indexOf('function renderFields(')), /data-hk-search/);
});
