import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

test('library Play starts a new selection and resumes the current one without rebuilding it', async () => {
  const source = await readFile(new URL('../public/host-media.js', import.meta.url), 'utf8');
  const start = source.indexOf("  library.addEventListener('click'");
  const end = source.indexOf("  for (const id of ['hostMediaFilter'", start);
  let click;
  const calls = [];
  const context = vm.createContext({
    routeIsMedia: () => true, library: { addEventListener: (_, handler) => { click = handler; } },
    activeItem: { id: 'a' }, activeMedia: { paused: true, isConnected: true },
    startPlayback: async media => calls.push(media),
    playItem: async (id, options) => calls.push([id, options.autoplay])
  });
  vm.runInContext(source.slice(start, end), context);
  const select = mediaId => click({ target: { closest: () => ({ dataset: { mediaId, mediaAction: 'play' } }) } });
  await select('a');
  context.activeMedia.paused = false;
  await select('a');
  await select('b');
  assert.deepEqual(calls, [context.activeMedia, ['b', true]]);
});

test('a superseded selection cannot start after the audio context resumes', async () => {
  const source = await readFile(new URL('../public/host-media.js', import.meta.url), 'utf8');
  const start = source.indexOf('  async function startPlayback(');
  const end = source.indexOf('  function createPlaybackControls(', start);
  let resume;
  let plays = 0;
  const context = vm.createContext({
    activeMedia: { play: () => { plays++; } },
    activeEngine: { resume: () => new Promise(resolve => { resume = resolve; }) }
  });
  vm.runInContext(source.slice(start, end), context);
  const pending = context.startPlayback(context.activeMedia);
  context.activeMedia = null;
  resume();
  await pending;
  assert.equal(plays, 0);
});

test('a media library read failure preserves the selected player and reports the error', async () => {
  const source = await readFile(new URL('../public/host-media.js', import.meta.url), 'utf8');
  const start = source.indexOf('  async function refresh() {');
  const end = source.indexOf('  function reconcileSelection()', start);
  assert.ok(start >= 0 && end > start);
  const storage = { textContent: '' };
  const status = { textContent: '' };
  const retry = { hidden: true };
  const messages = [];
  const records = [{ id: 'track' }];
  const context = vm.createContext({
    records, selectedId: 'track', activeItem: records[0], libraryReadError: '', libraryGeneration: 0, status, retry,
    store: { list: async () => { throw new Error('Storage unavailable'); } },
    announce: message => { messages.push(message); status.textContent = message; }, byId: () => storage,
    renderLibrary: () => assert.fail('Do not render an empty library on failure'),
    reconcileSelection: () => {},
    disposePlayer: () => assert.fail('Do not stop playback on failure'),
    localStorage: { removeItem: () => assert.fail('Do not clear selection on failure') }
  });
  vm.runInContext(source.slice(start, end), context);
  await context.refresh();
  assert.equal(context.records, records);
  assert.equal(context.selectedId, 'track');
  assert.equal(context.activeItem, records[0]);
  assert.deepEqual(messages, ['Storage unavailable']);
  assert.match(storage.textContent, /Library unavailable/);
  assert.equal(retry.hidden, false);
  context.store.list = async () => records;
  context.renderLibrary = () => {};
  context.updateStorageSummary = async () => { storage.textContent = '1 item saved'; };
  await context.refresh();
  assert.equal(retry.hidden, true);
  assert.equal(status.textContent, '');
  assert.equal(storage.textContent, '1 item saved');
});

test('filtered trash shows the total affected by delete all', async () => {
  const source = await readFile(new URL('../public/host-media.js', import.meta.url), 'utf8');
  const start = source.indexOf('  function renderLibrary() {');
  const end = source.indexOf('  async function updateStorageSummary()', start);
  assert.ok(start >= 0 && end > start);
  const children = [];
  const library = { replaceChildren: () => { children.length = 0; }, append: node => children.push(node) };
  const context = vm.createContext({
    records: [{ removedAt: 'yes' }, { removedAt: 'yes' }, {}], library,
    byId: () => ({ value: 'trash' }), getFilteredItems: () => [],
    document: { createElement: () => ({ dataset: {} }) }
  });
  vm.runInContext(source.slice(start, end) + '\nrenderLibrary();', context);
  assert.equal(children[0].textContent, 'Permanently delete all 2 removed items');
  assert.equal(children[1].textContent, 'No items match the current filters.');
});

test('moving a playing item to trash reconciles the player only after the commit', async () => {
  const source = await readFile(new URL('../public/host-media.js', import.meta.url), 'utf8');
  const start = source.indexOf("  library.addEventListener('click'");
  const end = source.indexOf("  for (const id of ['hostMediaFilter'", start);
  const track = { id: 'track' };
  const button = { dataset: { mediaId: track.id, mediaAction: 'remove' }, disabled: false };
  const event = { target: { closest: () => button } };
  let click, resolve, reject;
  let reconciles = 0;
  const messages = [];
  const context = vm.createContext({
    records: [track],
    library: { addEventListener: (_, handler) => { click = handler; } },
    store: { moveToTrash: () => new Promise((yes, no) => { resolve = yes; reject = no; }) },
    reconcileSelection: () => { reconciles++; },
    renderLibrary: () => {},
    refresh: async () => false,
    announce: text => messages.push(text)
  });
  vm.runInContext(source.slice(start, end), context);
  const failed = click(event);
  assert.equal(button.disabled, true);
  assert.equal(reconciles, 0);
  reject(new Error('Local write failed'));
  await failed;
  assert.equal(reconciles, 0);
  assert.equal(context.records[0], track);
  assert.deepEqual(messages, ['Local write failed']);
  assert.equal(button.disabled, false);

  const moved = click(event);
  assert.equal(reconciles, 0);
  const trashed = { ...track, removedAt: '2026-12-01T00:00:00.000Z' };
  resolve(trashed);
  await moved;
  assert.equal(context.records[0], trashed, 'the committed change remains visible if rereading fails');
  assert.equal(reconciles, 1);
  assert.deepEqual(messages, ['Local write failed'], 'a failed reread is not overwritten by a success announcement');
});

test('a superseded library read cannot replace a newer snapshot', async () => {
  const source = await readFile(new URL('../public/host-media.js', import.meta.url), 'utf8');
  const reads = [];
  const rendered = [];
  const context = vm.createContext({
    records: [], libraryGeneration: 0, libraryReadError: '', activeItem: null, selectedId: '',
    retry: {}, store: { list: () => new Promise(resolve => reads.push(resolve)) },
    reconcileSelection: () => {},
    renderLibrary: () => rendered.push(context.records),
    updateStorageSummary: async () => {},
  });
  vm.runInContext(source.slice(source.indexOf('  async function refresh() {'), source.indexOf('  function reconcileSelection()')), context);
  const first = context.refresh();
  const second = context.refresh();
  const current = [{ id: 'current' }];
  reads[1](current);
  assert.equal(await second, true);
  reads[0]([{ id: 'stale' }]);
  assert.equal(await first, false);
  assert.equal(context.records, current);
  assert.deepEqual(rendered, [current]);
});
