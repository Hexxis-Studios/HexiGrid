import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

test('game status refresh resumes after a failed action', async () => {
  const source = await readFile(new URL('../public/games-ui.js', import.meta.url), 'utf8');
  const start = source.indexOf('  async function run(name, input, message) {');
  const end = source.indexOf('  note.textContent =', start);
  assert.ok(start >= 0 && end > start);
  const button = { disabled: false };
  const status = { textContent: '' };
  let refreshed = 0, cleared = 0;
  const context = vm.createContext({ busy: false, refreshVersion: 0, timer: 1,
    clearTimeout: () => { cleared++; }, addForm: { querySelector: () => button }, status, retry: {}, readFailed: false,
    games: async () => { throw new Error('Could not start'); }, render() {},
    refresh: () => { refreshed++; } });
  vm.runInContext(source.slice(start, end), context);
  await context.run('play', {}, 'Started');
  assert.equal(status.textContent, 'Could not start');
  assert.equal(context.busy, false);
  assert.equal(button.disabled, false);
  assert.equal(cleared, 1);
  assert.equal(refreshed, 1);
});

test('an active game retries a failed status read without updating another page', async () => {
  const source = await readFile(new URL('../public/games-ui.js', import.meta.url), 'utf8');
  const start = source.indexOf('  async function refresh() {');
  const end = source.indexOf('  async function run(', start);
  assert.ok(start >= 0 && end > start);
  let scheduled = 0;
  const retry = { hidden: true };
  const context = vm.createContext({ games: async () => { throw new Error('Unavailable'); }, busy: false,
    location: { hash: '#games' }, document: { hidden: false }, refreshVersion: 0, gameActive: true,
    readingVersion: 0, readFailed: false, renderedLibrary: 'cached', retry,
    timer: 0, status: { textContent: '' }, clearTimeout() {}, setTimeout: () => { scheduled++; return 1; } });
  vm.runInContext(source.slice(start, end), context);
  await context.refresh();
  assert.equal(context.status.textContent, 'Unavailable');
  assert.equal(retry.hidden, false);
  assert.equal(scheduled, 1);
  context.location.hash = '#media';
  await context.refresh();
  assert.equal(scheduled, 1);
});

test('native game setup shows the relevant emulator action after the library loads', async () => {
  const source = await readFile(new URL('../public/games-ui.js', import.meta.url), 'utf8');
  function element(tag = 'div') {
    return { tag, textContent: '', dataset: {}, hidden: true, children: [], listeners: {},
      setAttribute() {}, addEventListener(event, handler) { this.listeners[event] = handler; },
      append(child) { this.children.push(child); }, replaceChildren() { this.children = []; },
      querySelector(tag) { return this.querySelectorAll(tag)[0]; },
      querySelectorAll(tag) { return this.children.flatMap(child => child.tag === tag ? [child] : child.querySelectorAll(tag)); },
      focus() { this.focused = true; } };
  }
  const elements = new Map();
  const byId = id => elements.get(id) || [...elements.values()].flatMap(el => el.querySelectorAll('article')).find(el => el.id === id)
    || elements.set(id, element()).get(id);
  let resolveRead;
  const reading = new Promise(resolve => { resolveRead = resolve; });
  let reads = 0;
  const context = vm.createContext({
    document: { getElementById: byId, createElement: element, addEventListener() {} },
    window: { hexigridDesktop: { games: () => { reads++; return reading; } }, addEventListener() {} },
    location: { hash: '#games' }, clearTimeout() {}
  });
  vm.runInContext(source, context);
  assert.equal(byId('gamesStatus').textContent, 'Loading game library…');
  assert.equal(byId('gamesLibraryRows').children.length, 0);
  resolveRead({ games: [{ id: 'game', title: 'Example', attached: true, system: 'gba' }], engines: {}, active: null });
  await new Promise(setImmediate);
  const setup = byId('gamesLibraryRows').querySelectorAll('button').find(button => button.dataset.gameAction === 'show-engine');
  assert.equal(setup.dataset.gameValue, 'gba');
  assert.equal(reads, 1);
  await byId('view-games').listeners.click({ target: { closest: () => setup } });
  assert.equal(byId('game-engine-gba').focused, true);
});
