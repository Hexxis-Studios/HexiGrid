import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

import { agentPairingOptions, connectionProviderGroups, navigationGroups as groups } from '../public/workspace-navigation.mjs';

test('Paired agents offers external agent platforms and only supported paths issue Link invitations', () => {
  assert.deepEqual(agentPairingOptions.map(({ view, privatePairing }) => [view, privatePairing ?? null]), [
    ['connect-muse', 'muse'],
    ['connect-ilanders', 'ilands'],
    ['connect-hermes', 'hermes'],
    ['connect-cursor', 'cursor'],
    ['connect-gemini', null],
    ['other-agent', 'generic']
  ]);
});

test('human sidebar groups related destinations and keeps Chat and Connections easy to find', async () => {
  const [navigation, html] = await Promise.all([read('public/control-shell.js'), read('public/index.html')]);
  assert.deepEqual(groups.map(({ id, label }) => [id, label]), [
    ['dashboard', 'Dashboard'], ['agents', 'Agents'], ['neural', 'Neural Map'],
    ['work', 'Work'], ['entertainment', 'Entertainment'], ['tools', 'Tools & integrations'], ['connections', 'Connections'],
    ['configure', 'Configure']
  ]);
  const byId = new Map(groups.map(group => [group.id, group.views.map(item => item.view)]));
  const views = groups.flatMap(group => group.views.map(item => item.view));
  assert.equal(new Set(views).size, views.length, 'each page appears in only one navigation group');
  assert.deepEqual(byId.get('agents'), ['room', 'live', 'agents', 'agent-records']);
  assert.ok(byId.get('dashboard').includes('usage'), 'usage stays with the dashboard');
  assert.ok(byId.get('neural').includes('neural'));
  for (const view of ['memory', 'skills', 'rules', 'goals']) assert.ok(byId.get('neural').includes(view));
  const work = byId.get('work');
  assert.equal(work[work.indexOf('virtual-computer') - 1], 'browser', 'HexOS Browser sits directly above the VM');
  assert.deepEqual(byId.get('entertainment'), ['games', 'steamos', 'media']);
  assert.ok(byId.get('connections').includes('providers'), 'AI connections and other connections share one category');
  assert.ok(byId.get('connections').includes('integrations'));
  assert.deepEqual(byId.get('tools'), ['image-generator', 'hexikeys']);
  assert.ok(byId.get('connections').includes('mcp-servers'));
  assert.ok(byId.get('connections').includes('plugins'));
  const navMarkup = html.match(/<nav class="primary-nav"[\s\S]*?<\/nav>/)?.[0];
  assert.ok(navMarkup, 'the human interface provides the sidebar that the categories replace');
  assert.match(navigation, /details\.className = 'nav-category'/);
  assert.match(navigation, /items\.className = 'nav-category-items'/);
  assert.match(navigation, /nav\.replaceChildren\(\)/);
  assert.match(html, /src="\/control-shell\.js" defer/);
});

test('every secondary navigation target maps to a source page and retains the existing hash router', async () => {
  const [navigation, html, providers, integrations, shell, liveCall, app] = await Promise.all([
    read('public/control-shell.js'), read('public/index.html'), read('public/providers.js'),
    read('public/integrations.js'), read('public/control-shell.js'), read('public/live-call.js'), read('public/app.js')
  ]);
  const views = groups.flatMap(group => group.views.map(item => item.view));
  assert.equal(new Set(views).size, views.length, 'each route appears once in the consolidated navigation');
  const pageIds = new Set([
    ...[...html.matchAll(/id="view-([a-z-]+)"/g)].map((match) => match[1]),
    ...[providers, integrations, shell, liveCall].flatMap((source) => [...source.matchAll(/id\s*=\s*['"]view-([a-z-]+)['"]/g)].map((match) => match[1])),
    ...connectionProviderGroups.flatMap(group => group.views.map(item => item.view).filter(view => view.startsWith('connect-')))
  ]);
  for (const view of views) assert.ok(pageIds.has(view), `navigation destination #${view} has a page root`);
  const start = app.indexOf('function customMapTypeForView(');
  const end = app.indexOf('\nfunction showView(', start);
  const type = { id:'CUSTOM_0123456789ABCDEF0123456789ABCDEF', label:'Ideas', color:'#123456' };
  const context = vm.createContext({ state:{ data:{ settings:{ neuralMapTypes:{ types:[type] } } } }, document: { getElementById: (id) => pageIds.has(id.replace(/^view-/, '')) ? {} : null } });
  vm.runInContext(app.slice(start, end), context);
  for (const view of views) assert.equal(context.viewFromHash(`#${view}`), view, `hash #${view} still opens its page`);
  assert.match(app, /function viewFromHash\(hash\)/);
  assert.match(app, /document\.getElementById\(`view-\$\{candidate\}`\)/);
  assert.match(app, /history\.pushState\(null, '', `#\$\{navigationView\}`\)/);
  assert.match(app, /HexiGridNavigation\?\.activate\(navigationView\)/);
  assert.equal(context.viewFromHash('#not-a-real-page'), 'room', 'an invalid hash returns to the main Chat page');
  assert.equal(context.viewFromHash('#codex-cli'), 'connect-openai');
  const custom = '#map-type-0123456789abcdef0123456789abcdef';
  assert.equal(context.viewFromHash(custom), custom.slice(1));
  type.archived = true;
  assert.equal(context.viewFromHash(custom), 'memory', 'removed types return to Memory without deleting records');
});

test('page headings are functional names and the navigation has a collapse control', async () => {
  const [html, app, shell, guide] = await Promise.all([
    read('public/index.html'), read('public/app.js'), read('public/control-shell.js'), read('public/guide-ui.js')
  ]);
  assert.match(html, /id="sidebarCollapseToggle"[^>]*data-action="toggle-sidebar-collapse"/);
  assert.doesNotMatch(html, /Everyone, in one place|Bring every AI agent into one place|Your control room is ready|Recall what matters|Make HexiGrid yours/);
  assert.doesNotMatch(app, /viewEyebrow|Shape every identity|Recall and learn|Think together|Call your agents|Create and test locally|Connect what you use|Make HexiGrid yours|AI ready|Models available/);
  assert.doesNotMatch(shell, /Extend the control room/);
  assert.doesNotMatch(guide, /Your control room is taking shape/);
  for (const [view, title] of [['overview', 'Dashboard'], ['agents', 'Agents'], ['room', 'Chat'], ['memory', 'Memory']]) {
    assert.match(app, new RegExp(`${view}: '${title}'`));
  }
});

test('dashboard fills its main column with real controls and leaves Chat as the default page', async () => {
  const [html, app, styles] = await Promise.all([read('public/index.html'), read('public/app.js'), read('public/styles.css')]);
  const dashboardStart = html.indexOf('<section id="view-overview"');
  const dashboardEnd = html.indexOf('<section id="view-neural"', dashboardStart);
  assert.ok(dashboardStart >= 0 && dashboardEnd > dashboardStart, 'Dashboard has a bounded page section');
  const dashboard = html.slice(dashboardStart, dashboardEnd);
  const main = dashboard.indexOf('<div class="home-dashboard-main">');
  const side = dashboard.indexOf('<aside class="home-dashboard-side"');
  const policy = dashboard.indexOf('class="panel posture-panel"');
  assert.ok(main >= 0 && side > main && policy > main && policy < side, 'current work boundaries fill the main Dashboard column');
  assert.match(dashboard, /aria-label="Workspace updates and quick actions"/);
  assert.doesNotMatch(dashboard, /HexiVerse coming soon|COMING SOON/);
  assert.match(html, /Try: “Help me design a research team with one coordinator and three focused subagents\.”/);
  assert.doesNotMatch(html, /coordinator and\r?\n\s*three focused subagents/);
  assert.match(styles, /\.assistant-message\s*\{[^}]*text-align:\s*left/s);
  assert.match(app, /\?\s*candidate\s*:\s*'room'/, 'invalid and missing routes return to Chat');
});

test('Neural Map keeps its agent selector scroll track clear of the map count', async () => {
  const theme = await read('public/neural-map-core/css/hexigrid-theme.css');
  assert.match(theme, /@media\(min-width:701px\)\{[\s\S]*#buddy-chips\{[^}]*overflow-x:auto[^}]*\}[\s\S]*#buddy-chips::-webkit-scrollbar\{height:4px\}[\s\S]*#buddy-sub\{top:62px\}/);
  assert.match(theme, /#buddy-chips\{[^}]*scrollbar-color:#3d6568 transparent/);
  assert.match(theme, /#buddy-chips::-webkit-scrollbar-thumb\{border-radius:999px;background:#3d6568\}/);
});

test('page changes open the current category without changing the saved collapsed-sidebar preference', async () => {
  const source = await read('public/control-shell.js');
  const start = source.indexOf('    function activate(view) {');
  const end = source.indexOf("    nav.dataset.simpleNavigation", start);
  assert.ok(start >= 0 && end > start);
  const attributes = new Map();
  const views = groups.flatMap(group => group.views.map(item => item.view));
  const buttons = [...new Set([...views, 'settings'])].map(view => ({
    dataset: { view },
    classList: { toggle(name, active) { attributes.set(`${view}:${name}`, active); } },
    setAttribute(name, value) { attributes.set(`${view}:${name}`, value); },
    removeAttribute(name) { attributes.delete(`${view}:${name}`); }
  }));
  const categories = groups.map(group => ({ dataset: { navCategory: group.id }, open: false,
    classList: { toggle(name, active) { attributes.set(`${group.id}:${name}`, active); } } }));
  const bodyClasses = new Map();
  const context = vm.createContext({
    navigationGroups: groups,
    settingsViews: new Set(groups.filter(group => ['connections', 'configure', 'help'].includes(group.id)).flatMap(group => group.views.map(item => item.view))),
    document: { body: { classList: { toggle(name, value) { bodyClasses.set(name, value); } } } },
    setSidebarCollapsed() { assert.fail('a page change must not alter the owner’s collapsed navigation preference'); },
    nav: {
      querySelectorAll(selector) { return selector === '.nav-category' ? categories : buttons; },
      querySelector(selector) { const match = selector.match(/data-nav-category="([^"]+)"/); return categories.find(group => group.dataset.navCategory === match?.[1]) || null; }
    }
  });
  vm.runInContext(`${source.slice(start, end)}\nactivate('providers');`, context);
  assert.equal(bodyClasses.get('settings-detail'), true);
  assert.equal(attributes.get('providers:aria-current'), 'page');
  assert.equal(attributes.get('connections:contains-active'), true);
  assert.equal(categories.find(group => group.dataset.navCategory === 'connections').open, true);
  assert.equal(categories.find(group => group.dataset.navCategory === 'configure').open, false);
  vm.runInContext("activate('settings');", context);
  assert.equal(bodyClasses.get('settings-detail'), false);
  assert.equal(categories.find(group => group.dataset.navCategory === 'configure').open, true);
  vm.runInContext("activate('room');", context);
  assert.equal(attributes.get('room:aria-current'), 'page');
  assert.equal(categories.find(group => group.dataset.navCategory === 'agents').open, true);
});
