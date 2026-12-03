import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';

const source = await fs.readFile(new URL('../public/boot-loader.js', import.meta.url), 'utf8');
const index = await fs.readFile(new URL('../public/index.html', import.meta.url), 'utf8');

function boot({ reduced = false, embedded = false } = {}) {
  let now = 100, nextId = 0, removed = false;
  const timers = new Map(), attributes = {}, classes = new Set(['booting']);
  const classList = {
    contains: name => classes.has(name),
    add: name => classes.add(name),
    remove: name => classes.delete(name)
  };
  const loader = {
    classList,
    setAttribute: (name, value) => { attributes[name] = value; },
    remove: () => { removed = true; }
  };
  const window = {};
  const document = {
    documentElement: { classList: { contains: name => embedded && name === 'hexispace-live-embed' } },
    body: { classList },
    querySelector: selector => selector === '#bootLoader' ? loader : null
  };
  const context = vm.createContext({ window, document,
    matchMedia: () => ({ matches: reduced }),
    setTimeout(fn, ms) { const id = ++nextId; timers.set(id, { fn, at: now + ms }); return id; },
    clearTimeout: id => timers.delete(id)
  });
  vm.runInContext(source, context);

  function advance(ms) {
    const until = now + ms;
    while (true) {
      const due = [...timers.entries()].filter(([, value]) => value.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      now = due[1].at;
      timers.delete(due[0]);
      due[1].fn();
    }
    now = until;
  }
  return { advance, api: window.hexigridBoot, classes, attributes, removed: () => removed };
}

test('workspace loader is branded and does not load the OS-style boot animation', () => {
  assert.match(index, /class="boot-card"/);
  assert.match(index, /brand-icosahedron\.svg/);
  assert.doesNotMatch(index, /bootEnvironment|bootHologram|boot-(geometry|particles|veil|environment)\.js/);
});

test('app readiness crossfades to the workspace and removes the loader', () => {
  const page = boot();
  page.api.complete();
  assert.equal(page.attributes['aria-busy'], 'false');
  assert.equal(page.classes.has('leaving'), true);
  assert.equal(page.classes.has('booting'), true);
  page.advance(200);
  assert.equal(page.classes.has('booting'), false);
  page.advance(240);
  assert.equal(page.removed(), true);
});

test('loader has an eight-second fail-safe and auth waits for the screen to be revealed', async () => {
  const stalled = boot();
  stalled.advance(8000);
  assert.equal(stalled.classes.has('leaving'), true);
  stalled.advance(200);
  assert.equal(stalled.classes.has('booting'), false);

  const auth = boot();
  let revealed = false;
  const ready = auth.api.dismissForAuth().then(() => { revealed = true; });
  auth.advance(199);
  await Promise.resolve();
  assert.equal(revealed, false);
  auth.advance(1);
  await ready;
  assert.equal(revealed, true);
  assert.equal(auth.classes.has('booting'), false);
});

test('reduced motion reveals immediately and live embeds skip the loader', () => {
  const reduced = boot({ reduced: true });
  reduced.api.complete();
  assert.equal(reduced.classes.has('booting'), false);
  reduced.advance(40);
  assert.equal(reduced.removed(), true);

  const embedded = boot({ embedded: true });
  assert.equal(embedded.classes.has('booting'), false);
});
