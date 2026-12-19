import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

test('avatar attributes survive creation before the model custom element upgrades', async () => {
  const attributes = new Map(), events = new Map();
  let plays = 0, pauses = 0, poll;
  const model = {
    dataset: {}, loaded: false,
    availableAnimations: [], getAttribute: name => attributes.get(name) ?? null,
    setAttribute: (name, value) => attributes.set(name, value), removeAttribute: name => attributes.delete(name),
    addEventListener: (name, callback) => events.set(name, callback), paused: true,
    play() { plays++; this.paused = false; }, pause() { pauses++; this.paused = true; }
  };
  const elements = new Map();
  const element = selector => {
    if (!elements.has(selector)) elements.set(selector, { value: '', innerHTML: '', dataset: {}, style: {}, querySelector: () => model });
    return elements.get(selector);
  };
  const profile = { id: 'qa', name: 'QA', avatarModel: { url: '/api/media/qa' } };
  const avatar = { visible: true, yaw: 45, scale: 1, animation: 'Crouch', playing: true, state: 'idle', revision: 1 };
  element('.bridge-call-settings').open = true;
  const context = vm.createContext({ AbortController, MutationObserver: class { observe() {} disconnect() {} },
    state: { activeView: 'device-sharing', data: { agents: [profile] } },
    document: { querySelector: element, addEventListener() {} },
    window: { addEventListener() {}, HexiGridAvatarViewer: { element: () => '<model-viewer></model-viewer>' } },
    api: async () => ({ avatar }), agent: () => profile, escapeHtml: String, initials: () => 'Q',
    agentListLabel: item => item.name, setInterval: fn => { poll = fn; return 1; }
  });
  vm.runInContext(await readFile(new URL('../public/avatar-stage.js', import.meta.url), 'utf8'), context);
  context.window.HexiGridAvatarStage.render();
  await new Promise(setImmediate);
  assert.equal(attributes.get('orientation'), '0deg 0deg 45deg');
  assert.equal(attributes.get('scale'), '1 1 1');
  for (const name of ['orientation', 'scale', 'animationName']) assert.equal(Object.hasOwn(model, name), false, `${name} must not shadow an upgraded accessor`);
  assert.equal(element('#avatarStageStatus').textContent, 'Loading 3D avatar…');
  model.availableAnimations = ['Idle', 'Crouch'];
  model.availableExpressions = ['happy'];
  model.loaded = true;
  events.get('load')();
  assert.equal(attributes.get('animation-name'), 'Crouch');
  assert.equal(element('#avatarStageAnimation').value, 'Crouch');
  assert.equal(element('#avatarStageExpressionLabel').hidden, false);
  assert.equal(element('#avatarStageExpression').value, '');
  assert.equal(plays, 1);
  poll();
  await new Promise(setImmediate);
  assert.equal(plays, 1, 'an unchanged status poll must not restart a running clip');
  avatar.playing = false;
  poll();
  await new Promise(setImmediate);
  assert.equal(pauses, 1);
  poll();
  await new Promise(setImmediate);
  assert.equal(pauses, 1, 'paused status polls must leave playback alone');
  avatar.playing = true;
  poll();
  await new Promise(setImmediate);
  assert.equal(plays, 2, 'an explicit resume starts playback once');
  events.get('error')();
  const failure = element('#avatarStageStatus').textContent;
  assert.match(failure, /Model could not load/);
  poll();
  await new Promise(setImmediate);
  assert.equal(element('#avatarStageStatus').textContent, failure, 'status refresh must retain actionable model failure');
});

test('2D pose leaves the frame fixed, image failures persist and switching to 3D clears the pose', async () => {
  const events = new Map(), image = { dataset: {}, style: {}, addEventListener: (name, fn) => events.set(name, fn) };
  const model = { dataset: {}, style: {}, paused: true, availableAnimations: [], addEventListener() {}, getAttribute() {}, setAttribute() {}, removeAttribute() {}, play() {} };
  const profile = { id: 'qa', name: 'QA', avatarImage: '/icon-192.png' };
  const avatar = { visible: true, yaw: 45, scale: 1, state: 'idle', revision: 0, playing: true };
  const elements = new Map();
  const element = selector => {
    if (!elements.has(selector)) elements.set(selector, { value: '', innerHTML: '', dataset: {}, style: {}, querySelector: name => name === 'img' && !profile.avatarModel ? image : name === 'model-viewer' && profile.avatarModel ? model : null });
    return elements.get(selector);
  };
  let poll;
  element('.bridge-call-settings').open = true;
  const context = vm.createContext({ AbortController, MutationObserver: class { observe() {} disconnect() {} }, state: { activeView: 'device-sharing', data: { agents: [profile] } }, document: { querySelector: element, addEventListener() {} }, window: { addEventListener() {}, HexiGridAvatarViewer: { element: () => '<model-viewer></model-viewer>' } }, api: async () => ({ avatar }), agent: () => profile, escapeHtml: String, initials: () => 'Q', agentListLabel: item => item.name, setInterval: fn => { poll = fn; return 1; } });
  vm.runInContext(await readFile(new URL('../public/avatar-stage.js', import.meta.url), 'utf8'), context);
  context.window.HexiGridAvatarStage.render();
  await new Promise(setImmediate);
  assert.equal(element('#avatarStageBody').style.transform, '');
  assert.equal(image.style.transform, 'rotateY(45deg) scale(1)');
  events.get('error')();
  poll(); await new Promise(setImmediate);
  assert.match(element('#avatarStageStatus').textContent, /Image could not load/);
  events.get('load')();
  assert.match(element('#avatarStageStatus').textContent, /2D image/);
  profile.avatarModel = { url: '/api/media/qa' };
  poll(); await new Promise(setImmediate);
  assert.equal(element('#avatarStageBody').style.transform, '');
  assert.match(element('#avatarStageStatus').textContent, /Loading 3D avatar/);
});

test('stage only polls while visible and rejects obsolete replies even after reselecting an agent', async () => {
  const elements = new Map(), handlers = {}, pending = [], timers = new Set();
  const element = name => {
    if (!elements.has(name)) elements.set(name, { dataset: {}, style: {}, querySelector: () => null });
    return elements.get(name);
  };
  const listen = (type, callback) => { handlers[type] = callback; };
  const agents = [{ id: 'a' }, { id: 'b' }];
  const context = vm.createContext({
    state: { activeView: 'integrations', data: { agents } },
    document: { querySelector: element, addEventListener: listen },
    window: { addEventListener: listen }, AbortController,
    MutationObserver: class {
      constructor(callback) { handlers.panel = callback; }
      observe() {} disconnect() {}
    },
    agent: id => agents.find(item => item.id === id), agentListLabel: item => item.id,
    escapeHtml: String, initials: () => 'A',
    api: (url, { signal }) => new Promise(resolve => pending.push({ url, signal, resolve })),
    setInterval: fn => { timers.add(fn); return fn; }, clearInterval: fn => timers.delete(fn)
  });
  vm.runInContext(await readFile(new URL('../public/avatar-stage.js', import.meta.url), 'utf8'), context);
  const panel = element('.bridge-call-settings'), select = element('#avatarStageAgent');
  select.id = 'avatarStageAgent';
  panel.open = true;
  context.window.HexiGridAvatarStage.render();
  assert.equal(select.innerHTML, undefined, 'other views do not build the hidden avatar roster');
  panel.open = false;
  context.state.activeView = 'device-sharing';
  handlers['hexigrid:view-change']();
  assert.match(select.innerHTML, /value="a".*value="b"/);
  assert.equal(pending.length, 0);
  panel.open = true;
  handlers.panel();
  for (const id of ['b', 'a']) {
    select.value = id;
    handlers.change({ target: select });
  }
  assert.equal(timers.size, 1);
  assert.equal(pending.length, 3);
  assert.equal(pending[0].signal.aborted, true);
  assert.match(pending[1].url, /agents\/b\//);
  pending[2].resolve({ avatar: { visible: true, revision: 3 } });
  pending[0].resolve({ avatar: { visible: false, revision: 1 } });
  await new Promise(setImmediate);
  const body = element('#avatarStageBody');
  assert.equal(body.hidden, false);
  assert.match(element('#avatarStageStatus').textContent, /revision 3/);
  panel.open = false;
  handlers.panel();
  assert.equal(body.innerHTML, '');
  assert.equal(timers.size, 0);
  panel.open = true;
  handlers.panel();
  context.document.hidden = true;
  handlers.visibilitychange();
  assert.equal(timers.size, 0);
  context.document.hidden = false;
  handlers.visibilitychange();
  assert.equal(timers.size, 1);
  panel.hidden = true;
  handlers.panel();
  assert.equal(timers.size, 0);
  panel.hidden = false;
  handlers.panel();
  context.state.activeView = 'integrations';
  handlers['hexigrid:view-change']();
  assert.equal(timers.size, 0);
});

test('portrait playback follows its canvas and releases the timer when detached', async () => {
  let atlas, tick, delay, draws = 0;
  const canvas = { isConnected: true, ownerDocument: { hidden: true }, dataset: {},
    setAttribute() {}, getContext: () => ({ drawImage() { draws++; } }) };
  const context = vm.createContext({
    document: { createElement: () => canvas }, performance,
    Image: class { constructor() { atlas = this; this.naturalWidth = 288; this.naturalHeight = 144; } },
    window: { setTimeout(fn, ms) { tick = fn; delay = ms; }, clearTimeout() {} }
  });
  vm.runInContext(await readFile(new URL('../public/portrait-avatar.js', import.meta.url), 'utf8'), context);
  context.window.HexiGridPortraitAvatar.mount({ replaceChildren() {} },
    { columns: 6, rows: 3, width: 48, height: 48, url: '/api/media/portrait-a' });
  atlas.onload();
  assert.equal(draws, 0);
  assert.equal(delay, 1000);
  canvas.ownerDocument = { defaultView: {
    setTimeout(fn, ms) { tick = fn; delay = ms; return 42; },
    clearTimeout(id) { assert.equal(id, 42); tick = null; }
  } };
  tick();
  assert.equal(draws, 1);
  assert.equal(delay, 40);
  canvas.isConnected = false;
  tick();
  assert.equal(tick, null);
  assert.equal(atlas.onload, null);
});
