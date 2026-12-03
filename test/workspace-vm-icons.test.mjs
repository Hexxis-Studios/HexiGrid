import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { navigationGroups } from '../public/workspace-navigation.mjs';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('the VM has its own honest page under Work, separate from the file Workspace', async () => {
  const [html, workspaceUi, app, styles, responsiveStyles] = await Promise.all([
    read('public/index.html'), read('public/workspace-ui.js'), read('public/app.js'), read('public/styles.css'), read('public/identity.css')
  ]);
  assert.match(html, /<section id="view-virtual-computer" class="view">[\s\S]*?class="panel vm-integration-panel"[^>]*aria-labelledby="vmIntegrationHeading"/);
  assert.match(html, /id="vmIntegrationHeading">Your shared virtual machine/);
  assert.match(html, /id="vmHostStatus" role="status"/);
  assert.match(html, /<dt>Host-aware resources<\/dt><dd>[^<]*available capacity<\/dd>/);
  assert.deepEqual(navigationGroups.find(group => group.id === 'work')?.views.find(item => item.view === 'virtual-computer'), {
    view: 'virtual-computer', label: 'HexOS', icon: 'vm'
  });
  assert.match(app, /'virtual-computer': 'HexOS'/);
  assert.match(html, /id="hexosResourceForm"[^>]*data-vm-config="hexos"/);
  assert.match(html, /data-resource-range="cpuCount"/);
  assert.match(html, /data-resource-range="memoryGiB"/);
  assert.match(html, /data-resource-range="diskGiB"/);
  assert.match(html, /data-resource-hint="memoryGiB"/);
  assert.doesNotMatch(workspaceUi, /virtual-computer/);
  const workspacePage = html.match(/<section id="view-workspace"[^>]*>([\s\S]*?)<\/section>/)?.[0] || '';
  assert.ok(workspacePage);
  assert.doesNotMatch(workspacePage, /vm-integration-panel|data-workspace-pane="virtual-computer"/);
  assert.match(styles, /\.vm-integration-panel\s*\{[^}]*grid-template-columns:\s*92px\s+minmax\(0,\s*1fr\)/s);
  assert.match(responsiveStyles, /\.workspace-mobile-tabs\{display:grid;grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
  const vmPanel = html.match(/<section class="panel vm-integration-panel"[\s\S]*?<\/section>/)?.[0] || '';
  assert.ok(vmPanel, 'the VM integration panel exists on its own page');
  for (const control of ['startHexos', 'openHexos', 'stopHexos']) {
    assert.match(vmPanel, new RegExp(`<button id="${control}"[^>]*\\bhidden>`), 'VM controls stay hidden until host status is known');
  }
});

test('chat room cards keep their content height instead of stretching to fill the sidebar', async () => {
  const styles = await read('public/identity.css');
  assert.match(styles, /@media\s*\(min-width:\s*651px\)\s*\{\s*#view-room #roomList\s*\{\s*grid-auto-rows:\s*min-content;\s*align-content:\s*start;/s);
});

test('SteamOS has its own page with import and screen controls directly below Games', async () => {
  const html = await read('public/index.html');
  const games = html.slice(html.indexOf('id="view-games"'), html.indexOf('id="view-steamos"'));
  const steamOs = html.slice(html.indexOf('id="view-steamos"'), html.indexOf('id="view-media"'));
  const vmPicker = html.match(/<select id="vmGuestOs">[\s\S]*?<\/select>/)?.[0];
  assert.doesNotMatch(games, /id="steamOsPanel"/);
  assert.match(steamOs, /id="steamOsPanel"[\s\S]*?id="steamOsImageFile"[^>]*accept="\.qcow2"[\s\S]*?id="steamOsGuestLibrary"[\s\S]*?id="steamOsScreenOutlet"/);
  assert.ok(vmPicker);
  assert.doesNotMatch(vmPicker, /value="steamos"/);
});

test('custom HexiGrid icon vectors stay transparent, crisp and distinct at every size', async () => {
  const source = await read('public/icons.js');
  class Element {
    constructor(name) { this.name = name; this.attributes = new Map(); this.children = []; }
    setAttribute(key, value) { this.attributes.set(key, String(value)); }
    append(node) { this.children.push(node); }
  }
  const context = vm.createContext({
    window: {},
    document: {
      createElementNS: (_namespace, name) => new Element(name),
      querySelectorAll: () => [],
      addEventListener: () => {}
    },
    Node: { ELEMENT_NODE: 1 },
    MutationObserver: class { observe() {} }
  });
  vm.runInContext(source, context);
  const api = context.window.HexiIcons;
  assert.ok(api);
  for (const name of ['dashboard', 'agents', 'chat', 'memory', 'neural', 'connections', 'tasks', 'usage', 'call', 'workspace', 'vm']) assert.ok(api.names.includes(name), `${name} icon is required`);
  const glyphs = api.names.map(name => api.make(name));
  assert.ok(glyphs.every(svg => svg.attributes.get('viewBox') === '0 0 24 24'));
  assert.ok(glyphs.every(svg => svg.attributes.get('fill') === 'none' && svg.attributes.get('shape-rendering') === 'geometricPrecision'));
  assert.ok(glyphs.every(svg => svg.children.length > 0));
  const silhouettes = glyphs.map(svg => svg.children[0].attributes.get('d'));
  assert.equal(new Set(silhouettes).size, silhouettes.length, 'every icon starts with its own recognizable shape');

  const markup = await read('public/index.html');
  const references = [...markup.matchAll(/data-icon="([a-z-]+)"/g)].map(match => match[1]);
  for (const name of new Set(references)) assert.ok(api.names.includes(name), `missing icon for data-icon="${name}"`);
});
