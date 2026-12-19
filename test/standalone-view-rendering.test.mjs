import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createContext, runInContext } from 'node:vm';

const read = file => readFileSync(new URL('../public/' + file, import.meta.url), 'utf8');
const app = read('app.js');
const providers = read('providers.js');
function section(source, from, to) {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start + from.length);
  assert.ok(start >= 0 && end > start, from);
  return source.slice(start, end);
}

function workspace() {
  const window = new EventTarget();
  const state = { activeView: 'room', data: { agents: [], providers: [], settings: {} } };
  const context = createContext({ window, globalThis: window, state, CustomEvent, document: new EventTarget(), clearTimeout });
  runInContext(read('standalone-runtime.js'), context);
  runInContext(read('model-cost-policy.js'), context);
  runInContext(read('model-selection.js'), context);
  runInContext(section(app, 'const isStandaloneBrowser =', 'function protectHostOnlyControls') +
    section(app, 'function providerUsesAccountSignIn(', 'function activeRoom(') +
    section(app, 'const pendingPhonePanels', 'let mobileNavigationTrigger'), context);
  return context;
}

test('phone refreshes coalesce hidden panels and use the newest state once on entry', () => {
  const context = workspace();
  context.window.HexiGridStandalone.activate();
  const calls = [];
  const node = { closest: () => node, classList: { toggle() {} }, setAttribute() {} };
  Object.assign(context, { $: () => node, workspaceRefreshInFlight: null });
  for (const name of ['renderRooms', 'renderAgents', 'renderModels', 'renderProviders', 'renderTasks',
    'renderPlugins', 'renderSecurity', 'renderSetup', 'renderCommunication', 'renderSettings', 'renderAccess',
    'renderMemoryLearningNotice', 'renderNetwork', 'syncNeuralMapTypes', 'syncNeuralMapProfiles']) {
    context[name] = () => calls.push([name, context.state.data.version]);
  }
  const refresh = version => {
    context.state.data = { ...context.state.data, version };
    context.renderAll();
  };
  const panels = () => calls.filter(([name]) => !['renderSettings', 'renderAccess', 'renderMemoryLearningNotice',
    'renderNetwork', 'syncNeuralMapTypes', 'syncNeuralMapProfiles'].includes(name));
  refresh(1);
  context.state.activeView = 'agents';
  refresh(2);
  refresh(3);
  assert.deepEqual(panels(), [['renderRooms', 1], ['renderAgents', 2], ['renderAgents', 3]]);
  calls.length = 0;
  for (const view of ['room', 'room', 'tasks', 'settings', 'plugins', 'communication', 'setup']) {
    context.state.activeView = view;
    context.renderPendingPhonePanel(view);
  }
  assert.deepEqual(panels(), ['renderRooms', 'renderTasks', 'renderSecurity', 'renderPlugins',
    'renderCommunication', 'renderSetup'].map(name => [name, 3]));
  calls.length = 0;
  context.state.activeView = 'connect-openai';
  context.renderAll({ preserveCommunication: true });
  context.renderPendingPhonePanel('communication');
  assert.deepEqual(panels(), [['renderProviders', 3]]);
});

test('the desktop pool listener updates the desktop roster but skips standalone view changes', () => {
  const context = workspace();
  const calls = [];
  Object.assign(context, { renderAgents: () => calls.push('agents'), renderOverview: () => calls.push('overview') });
  runInContext('let poolStatusTimer;\n' + section(providers, 'async function refreshSharedPoolStatuses()', 'async function refreshModelPool('), context);
  const change = view => {
    context.state.activeView = view;
    context.window.dispatchEvent(new Event('hexigrid:view-change'));
  };
  change('agents');
  change('overview');
  assert.deepEqual(calls, ['agents', 'overview']);
  context.window.HexiGridStandalone.activate();
  change('agents');
  change('overview');
  assert.deepEqual(calls, ['agents', 'overview']);
});

test('a roster render reads provider models once and releases its catalog even on error', () => {
  const context = workspace();
  let reads = 0;
  const ids = ['one'];
  context.state.data.providers.push({ enabled: true, id: 'local', name: 'Local', local: true,
    get modelIds() { reads++; return ids; } });
  context.withModelCatalog(() => {
    for (let i = 0; i < 64; i++) assert.equal(context.modelInfo('provider:local:one').remoteModel, 'one');
    context.withModelCatalog(() => assert.equal(context.availableModels().length, 1));
  });
  assert.equal(reads, 1);
  ids[0] = 'two';
  assert.throws(() => context.withModelCatalog(() => {
    assert.equal(context.modelInfo('provider:local:two').remoteModel, 'two');
    throw new Error('interrupted render');
  }), /interrupted render/);
  ids[0] = 'three';
  assert.equal(context.availableModels()[0].remoteModel, 'three');
  assert.equal(reads, 3);
});

test('standalone assistant updates its selector without building the agent model catalog', () => {
  const context = workspace();
  context.window.HexiGridStandalone.activate();
  context.state.activeView = 'assistant';
  context.state.data.bridge = { standaloneBrowser: true };
  context.state.data.modelCatalog = [{ id: 'one', label: 'One', free: true }];
  context.state.data.settings.model = 'one';
  context.escapeHtml = String;
  runInContext(read('view-renderers.js'), context);
  const select = { selectedOptions: [], setAttribute() {} };
  context.window.HexiGridViewRenderers.renderModels({
    state: context.state, availableModels: context.availableModels, modelOptions: context.modelOptions,
    modelAllowedByPreference: context.modelAllowedByPreference, selectionPending: { model: 'one' },
    $(selector) { assert.equal(selector, '#globalModelSelect'); return select; }
  });
  assert.match(select.innerHTML, /value="one" selected/);
  assert.equal(select.disabled, true);
});
