import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const appSource = (await readFile(new URL('../public/app.js', import.meta.url), 'utf8')).replaceAll('\r\n', '\n');
const agentUiSource = await readFile(new URL('../public/agent-ui.js', import.meta.url), 'utf8');
const setStart = appSource.indexOf('let mobileNavigationTrigger = null;');
const setEnd = appSource.indexOf('\nfunction viewFromHash', setStart);

function keyboardHarness({ mobile = true } = {}) {
  const listeners = {};
  const classes = new Set();
  const attributes = new Map();
  const makeElement = () => ({ inert: false, focusCalls: 0, focus() { this.focusCalls++; document.activeElement = this; }, setAttribute(name, value) { attributes.set(name, value); }, removeAttribute(name) { attributes.delete(name); } });
  const sidebar = makeElement();
  const toggle = makeElement();
  const more = { ...makeElement(), setAttribute(name, value) { this[name] = value; } };
  const close = makeElement();
  sidebar.querySelector = (selector) => selector === '.sidebar-close' ? close : null;
  const scrim = makeElement();
  const body = { classList: { toggle(name, value) { value ? classes.add(name) : classes.delete(name); }, contains(name) { return classes.has(name); } } };
  const document = {
    body, activeElement: null,
    querySelector(selector) { return ({ '#workspaceNavigation': sidebar, '.mobile-menu': toggle, '.nav-scrim': scrim })[selector]; },
    querySelectorAll(selector) {
      if (selector === '[data-action="toggle-mobile-nav"]') return [toggle, more];
      return [makeElement(), makeElement(), makeElement()];
    },
    addEventListener(name, callback) { listeners[name] = callback; }
  };
  const windowEvents = {};
  const nativeDrawer = [];
  const window = {
    matchMedia: () => ({ matches: mobile }),
    addEventListener(name, listener) { windowEvents[name] = listener; },
    Capacitor: { Plugins: { HexiNavigation: { async setDrawerOpen({ open }) { nativeDrawer.push(open); } } } },
  };
  const keyStart = appSource.indexOf('document.addEventListener("keydown", (event) => {');
  const keyEnd = appSource.indexOf('\n});', keyStart) + '\n});'.length;
  assert.ok(setStart >= 0 && setEnd > setStart && keyStart >= 0 && keyEnd > keyStart, 'production keyboard code remains extractable');
  const code = `${appSource.slice(setStart, setEnd)}\n${appSource.slice(keyStart, keyEnd)}`;
  const context = vm.createContext({ window, document, closeAgentModal() {}, closeConnectModal() {}, closeGuideTopic() {} });
  vm.runInContext(code, context);
  return { sidebar, toggle, more, close, scrim, document, listeners, classes, attributes, windowEvents, nativeDrawer, context };
}

test('Escape closes the mobile navigation dialog and returns focus to its trigger', () => {
  const ui = keyboardHarness();
  vm.runInContext('setMobileNavigation(true)', ui.context);
  const event = { key: 'Escape', prevented: false, preventDefault() { this.prevented = true; } };
  ui.listeners.keydown(event);
  assert.equal(event.prevented, true);
  assert.equal(ui.classes.has('nav-open'), false);
  assert.equal(ui.attributes.has('role'), false);
  assert.equal(ui.document.activeElement, ui.toggle);
});

test('closing the navigation dialog restores focus to the menu trigger', () => {
  const ui = keyboardHarness();
  vm.runInContext('setMobileNavigation(true); setMobileNavigation(false)', ui.context);
  assert.equal(ui.document.activeElement, ui.toggle);
  assert.equal(ui.toggle.focusCalls, 1);
});

test('mobile navigation is inert when the desktop navigation is active', () => {
  const ui = keyboardHarness({ mobile: false });
  vm.runInContext('setMobileNavigation(true, { restoreFocus: false })', ui.context);
  assert.equal(ui.sidebar.inert, false, 'desktop sidebar stays available');
  assert.equal(ui.classes.has('nav-open'), false);
  assert.equal(ui.attributes.has('role'), false);
});

test('Android Back closes the drawer and restores focus to the bottom More button', () => {
  const ui = keyboardHarness();
  ui.context.more = ui.more;
  vm.runInContext('setMobileNavigation(true, { trigger: more })', ui.context);
  assert.equal(ui.more['aria-expanded'], 'true');
  assert.equal(ui.document.activeElement, ui.close);
  assert.deepEqual(ui.nativeDrawer, [true]);
  ui.windowEvents['hexigrid:android-close-drawer']();
  assert.equal(ui.more['aria-expanded'], 'false');
  assert.equal(ui.document.activeElement, ui.more);
  assert.deepEqual(ui.nativeDrawer, [true, false]);
});


test('the connection chooser owns focus, wraps Tab and handles Android Back', () => {
  const controls = [];
  const listeners = {};
  const scopes = [];
  const native = [];
  const classes = (...names) => {
    const values = new Set(names);
    return { contains: name => values.has(name), add: name => values.add(name), remove: name => values.delete(name),
      toggle: (name, force) => force ? values.add(name) : values.delete(name) };
  };
  const document = { body: { classList: classes() }, querySelector: key => elements[key] };
  const control = () => ({ isConnected: true, getClientRects: () => [{}], focus() { document.activeElement = this; } });
  const [opener, heading, first, last] = Array.from({ length: 4 }, control);
  controls.push(first, last);
  const chooser = { classList: classes('hidden'), querySelectorAll: () => controls,
    addEventListener: (name, listener) => { listeners[name] = listener; } };
  const elements = { '#connectModal': chooser, '#connectTitle': heading, '#onboarding': { classList: classes('hidden') },
    '#hexigridModal': { classList: classes('hidden') } };
  const window = {
    addEventListener: (name, listener) => { listeners[name] = listener; },
    HexiGridInertScopes: { set: (scope, active) => scopes.push([scope, active]) },
    Capacitor: { Plugins: { HexiNavigation: { setModalOpen: async ({ open }) => native.push(open) } } },
  };
  document.activeElement = opener;
  const context = vm.createContext({ window, document, $: document.querySelector, state: {} });
  const start = agentUiSource.indexOf('function openConnectModal(');
  const end = agentUiSource.indexOf('function closeAgentModal()', start);
  assert.ok(start >= 0 && end > start);
  vm.runInContext(agentUiSource.slice(start, end) + '\nopenConnectModal()', context);
  assert.equal(document.activeElement, heading);
  assert.deepEqual(scopes.at(-1), ['connect-agent', true]);
  listeners.keydown({ key: 'Tab', shiftKey: true, currentTarget: chooser, preventDefault() {} });
  assert.equal(document.activeElement, last);
  listeners.keydown({ key: 'Tab', shiftKey: false, currentTarget: chooser, preventDefault() {} });
  assert.equal(document.activeElement, first);
  listeners['hexigrid:android-close-modal']();
  assert.equal(document.activeElement, opener);
  assert.equal(chooser.classList.contains('hidden'), true);
  assert.deepEqual(scopes.at(-1), ['connect-agent', false]);
  assert.deepEqual(native, [true, false]);
});
