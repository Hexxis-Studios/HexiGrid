import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

test('owner photo framing uses the same bounded square for preview and save', async () => {
  const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const context = vm.createContext({});
  vm.runInContext(source.slice(source.indexOf('function ownerPhotoCrop('), source.indexOf('function ownerPhotoFrame(')), context);
  const crop = (width, height, zoom, horizontal, vertical) => Array.from(
    context.ownerPhotoCrop({ naturalWidth: width, naturalHeight: height }, zoom, horizontal, vertical));
  assert.deepEqual(crop(640, 634, 1, 0.5, 0.5), [3, 0, 634, 634]);
  assert.deepEqual(crop(800, 1200, 2, 1, 0), [400, 0, 400, 400]);
  assert.deepEqual(crop(1200, 800, 2, 0, 1), [0, 400, 400, 400]);
});

test('profile uploads preserve small originals and animation, and resize large stills at high quality', async () => {
  const source = await readFile(new URL('../public/agent-ui.js', import.meta.url), 'utf8');
  const draws = [];
  const encodes = [];
  const drawingContext = { drawImage: (_image, ...frame) => draws.push(frame) };
  const canvas = {
    getContext: () => drawingContext,
    toDataURL: (format, quality) => {
      encodes.push([format, quality]);
      return 'data:image/webp;base64,encoded';
    }
  };
  const context = vm.createContext({
    document: { createElement: () => canvas },
    FileReader: class {
      readAsDataURL(file) { this.result = file.data; this.onload(); }
    },
    Image: class {
      set src(data) {
        this.naturalWidth = data.endsWith('large') ? 1600 : 500;
        this.naturalHeight = data.endsWith('large') ? 1200 : 500;
        this.onload();
      }
    }
  });
  vm.runInContext(source.slice(source.indexOf('async function resizeProfileImage('), source.indexOf('async function saveAgent(')), context);
  const small = { type: 'image/png', size: 24, data: 'data:image/png;base64,small' };
  const animated = { type: 'image/webp', size: 60, data: 'data:image/webp;base64,animated',
    slice: () => ({ arrayBuffer: async () => Uint8Array.of(86, 80, 56, 88, 0, 0, 0, 0, 2).buffer }) };
  assert.equal(await context.resizeProfileImage(small), small.data);
  assert.equal(await context.resizeProfileImage(animated), animated.data);
  assert.equal(await context.resizeProfileImage({ ...small, data: 'data:image/png;base64,large' }), 'data:image/webp;base64,encoded');
  assert.deepEqual(draws, [[0, 0, 768, 576]]);
  assert.deepEqual(encodes, [['image/webp', 0.94]]);
  assert.equal(drawingContext.imageSmoothingQuality, 'high');
});

test('room history follows the current profile by ID and does not reassign removed senders', async () => {
  const source = await readFile(new URL('../public/chat-ui.js', import.meta.url), 'utf8');
  const start = source.indexOf('function messageAgent(');
  const end = source.indexOf('\n}', start) + 2;
  const profiles = [{ id:'a', name:'James', avatarImage:'old' }, { id:'b', name:'Tracie', avatarImage:'separate' }];
  const context = vm.createContext({
    state:{data:{agents:profiles}}, agent:id => profiles.find(profile => profile.id === id), agentListLabel:profile => profile.name
  });
  vm.runInContext(source.slice(start,end),context);
  const message = { role:'agent', agentId:'a', author:'James' };
  profiles[0] = { id:'a', name:'Renamed', avatarImage:'new' };
  assert.deepEqual(context.messageAgent(message), profiles[0]);
  profiles.splice(0,1);
  assert.equal(context.messageAgent({...message, author:'Tracie'}), null);
  assert.deepEqual(context.messageAgent({role:'agent', author:'Tracie'}), profiles[0]);
});

async function createAgentMemoryProfileContext({ workMode = 'converse', api } = {}) {
  const source = await readFile(new URL('../public/integrations.js', import.meta.url), 'utf8');
  const start = source.indexOf('let pendingMemoryProposals = [];');
  const end = source.indexOf('\nasync function loadMemoryMetrics', start);
  const wrapperStart = source.indexOf('const openAgentModalBeforeMemories = openAgentModal;');
  const wrapperEnd = source.indexOf("\ndocument.querySelector('#mcpTransport')", wrapperStart);
  assert.ok(start >= 0 && end > start && wrapperStart >= 0 && wrapperEnd > wrapperStart);

  const elements = new Map();
  const document = { querySelector(selector) {
    if (!elements.has(selector)) elements.set(selector, {
      innerHTML: '', dataset: {}, replaceChildren() { this.innerHTML = ''; },
      addEventListener() {}, contains() { return false; },
      querySelectorAll() { return []; }, querySelector() { return null; },
      classList: { add() {}, remove() {}, toggle() {} }
    });
    return elements.get(selector);
  } };
  const state = { editingAgentId: null, data: {
    settings: { workMode },
    policyCatalog: { workModes: [
      { id: 'converse', label: 'Converse', capabilities: ['conversation'] },
      { id: 'setup', label: 'Connect', capabilities: ['conversation', 'read_local'] },
      { id: 'build', label: 'Build', capabilities: ['conversation', 'read_local'] }
    ] },
    memories: []
  } };
  const calls = [], notifications = [];
  const context = vm.createContext({ state, document, api: async url => { calls.push(url); return api ? api(url) : {}; },
    notify: (...args) => notifications.push(args), escapeHtml: String, timeAgo: () => '', window: { HexiGridViewRenderers: {} },
    profilePermissionGroups: [], desktopLinkPermissionFields: [['Admin', 'admin', 'windows-admin-tasks', 'Windows Admin']], desktopAdminStatus: { tasks: [] },
    openAgentModal(agentId) { state.editingAgentId = agentId; } });
  vm.runInContext(source.slice(start, end), context);
  vm.runInContext(source.slice(wrapperStart, wrapperEnd), context);
  return { context, state, elements, calls, notifications };
}

test('editing a paired profile preserves its Link source, including recovery from an old mislabeled save', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /option value="ilands-link" disabled/);
  const elements = new Map();
  const $ = selector => {
    if (!elements.has(selector)) elements.set(selector, { value: '', dataset: {}, contains() { return false; }, classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } }, addEventListener() {}, insertAdjacentHTML(_position, html) { this.innerHTML = html + (this.innerHTML || ''); }, focus() {}, scrollIntoView() { this.scrolled = true; } });
    return elements.get(selector);
  };
  $('#agentProfilePermissions').querySelector = () => null;
  const item = { id: 'paired', name: 'QA', transport: 'ilands-runner', model:'external-only-model', projectReadFolder:'C:/QA-project', workspaceFiles:['docs/architecture.md'], shareWorkspaceWithModelProvider:true };
  const state = { data: { agents:[item], agentLinks: [{ agentId: item.id, authorizationStatus: 'connected' }], settings: {} } };
  let savedPayload;
  const requestedPaths = [];
  const context = vm.createContext({ $, state, agent: () => item, agentListLabel: x => x.name, isHostBrowser: () => false, escapeHtml: String,
    modelOptions: () => '', availableModels: () => [], modelInfo: () => null,
    saveProfilePermissionSelections(profile, options) {
      assert.equal(profile.id, item.id);
      assert.equal(options.onlyIfChanged, true);
      return true;
    },
    api:async (path,request)=>{
      requestedPaths.push(path);
      assert.equal(path, '/api/agents/paired', 'a paired profile does not need Codex account discovery');
      savedPayload=JSON.parse(request.body);
      return {agent:{...item,...savedPayload}};
    },renderAll(){},notify(message, error){ if (error) assert.fail(message); }, window: {}, document: { addEventListener() {}, body: { classList: { add() {},remove() {} } } } });
  vm.runInContext(await readFile(new URL('../public/agent-ui.js', import.meta.url), 'utf8'), context);
  vm.runInContext('renderAgentPhoto = () => {}', context);
  context.openAgentModal(item.id);
  assert.deepEqual(requestedPaths, [], 'opening a paired profile does not fetch the Codex pool');
  assert.equal($('#transport').value, 'ilands-link');
  assert.equal($('#transport').disabled, true);
  assert.equal($('#agentConnectionSummary').textContent, 'Paired Agent Link');
  assert.equal($('#agentWorkspaceFiles').value,'docs/architecture.md');
  assert.equal($('#agentWorkspaceFiles').disabled, true, 'editing external project context requires the host');
  assert.equal($('#agentShareWorkspaceWithModelProvider').checked,true);
  assert.equal($('#agentMemoryDisclosure').open, false);
  assert.equal($('#agentModel').disabled, true);
  assert.equal($('#agentLocalModelField').hidden, true);
  assert.equal($('#agentProviderModelNote').hidden, false);
  assert.equal($('#agentLearnFromConversations').disabled, false);
  assert.equal($('#agentLearnFromConversations').checked, false, 'paired profiles default to no automatic learning');
  assert.equal($('#agentLearningModel').disabled, false);
  $('#agentName').value = 'QA renamed';
  state.avatarDraft = 'data:image/png;base64,QA';
  $('#agentLearnFromConversations').checked = true;
  $('#agentLearningModel').value = 'local-learning-model';
  await context.saveAgent({preventDefault(){}});
  assert.equal($('#agentProfileSaveStatus').textContent, '');
  assert.equal(Object.hasOwn(savedPayload,'model'),false,'saving paired profile must not send a local model override');
  assert.equal(savedPayload.transport, 'ilands-link', 'reconcile a legacy source label with the connected Link');
  assert.equal(Object.hasOwn(savedPayload, 'workspaceFiles'), false, 'an identity-only save may omit unchanged host-only project settings');
  assert.equal(Object.hasOwn(savedPayload, 'shareWorkspaceWithModelProvider'), false);
  assert.equal(savedPayload.learnFromConversations, true);
  assert.equal(savedPayload.memoryLearningModel, 'local-learning-model');
  assert.equal(Object.hasOwn(savedPayload, 'capabilities'), false);
  assert.equal(Object.hasOwn(savedPayload, 'trustLevel'), false);
  assert.equal(state.data.agents[0].model,'external-only-model');
  assert.equal(state.data.agents[0].name,'QA renamed');
  assert.equal(state.data.agents[0].avatarImage,'data:image/png;base64,QA');
  item.memoryLearningModel = 'provider:removed:model';
  context.openAgentModal(item.id);
  $('#agentLearningModel').value = item.memoryLearningModel;
  await context.saveAgent({preventDefault(){}});
  assert.equal(Object.hasOwn(savedPayload, 'memoryLearningModel'), false, 'an unchanged unavailable learning model is preserved');
  context.openAgentModal(item.id);
  $('#agentLearningModel').value = '';
  await context.saveAgent({preventDefault(){}});
  assert.equal(savedPayload.memoryLearningModel, '', 'the owner can explicitly clear the unavailable selection');
  context.openAgentModal(item.id, { section: 'memory' });
  assert.equal($('#agentMemoryDisclosure').open, true, 'the memory shortcut opens its section');
  assert.equal($('#agentMemoryDisclosure summary').scrolled, true, 'memory shortcut brings its controls into view');
  state.data.agentLinks[0].authorizationStatus = 'revoked';
  item.transport = 'local-opencode';
  context.openAgentModal(item.id);
  assert.equal($('#transport').value, 'local-opencode');
  assert.equal($('#transport').disabled, false);
  assert.equal($('#agentConnectionSummary').textContent, 'Agent created in HexiGrid');
  assert.equal($('#agentModel').disabled, false);
  assert.equal($('#agentLocalModelField').hidden, false);
  assert.equal($('#agentProviderModelNote').hidden, true);
  assert.equal($('#agentMemoryDisclosure').open, false, 'ordinary edit resets previous disclosure state');
  item.transport = 'agent-link';
  context.openAgentModal(item.id);
  assert.equal($('#transport').value,'ilands-link','neutral Link profiles use the existing paired-source option');
  assert.equal($('#agentModel').disabled,true,'inactive neutral Links still use their original provider');
  await context.saveAgent({preventDefault(){}});
  assert.equal(Object.hasOwn(savedPayload, 'transport'), false, 'editing preserves the neutral Link execution path');
  context.openAgentModal(item.id);
  $('#transport').value='local-opencode';
  context.updateAgentConnectionSummary();
  assert.equal($('#agentModel').disabled,false,'a permitted source change updates the local model field');
  item.transport = 'browser';
  context.openAgentModal(item.id);
  assert.equal($('#transport').value, 'local-opencode', 'a browser-created agent uses the local profile controls');
  await context.saveAgent({preventDefault(){}});
  assert.equal(Object.hasOwn(savedPayload, 'transport'), false, 'editing preserves the browser execution path');
  assert.equal(Object.hasOwn(savedPayload, 'workspaceFiles'), false);
  assert.equal(Object.hasOwn(savedPayload, 'shareWorkspaceWithModelProvider'), false);
  item.model = 'provider:qa-account:org/model:host';
  item.modelReasoningEffort = 'low';
  state.data.providers = [{ id: 'qa-account', name: 'QA account', modelIds: ['org/model:host'] }];
  context.modelLabelForSavedProvider = () => 'QA account / org/model:host';
  $('#agentModel').value = item.model;
  context.openAgentModal(item.id);
  assert.match($('#agentModel').innerHTML, /QA account \/ org\/model:host · unavailable on this device/);
  assert.equal($('#agentModelConnection').hidden, false);
  assert.equal($('#agentModelConnection').dataset.providerId, 'qa-account');
  await context.saveAgent({preventDefault(){}});
  assert.equal(Object.hasOwn(savedPayload, 'model'), false);
  assert.equal(Object.hasOwn(savedPayload, 'modelReasoningEffort'), false);
});

test('collapsed appearance does not instantiate a heavy avatar viewer', async () => {
  const elements = new Map(), models = [];
  const $ = selector => { if (!elements.has(selector)) elements.set(selector, { open: false, value: '', addEventListener() {} }); return elements.get(selector); };
  const context = vm.createContext({ $, state: { avatarDraft: '', avatarModelDraft: { url: '/api/media/qa' } },
    document: { addEventListener() {} },
    colorTile: () => '', escapeHtml: String, initials: () => 'Q',
    window: { HexiGridAvatarViewer: { element: source => { models.push(source); return '<model-viewer></model-viewer>'; } } } });
  vm.runInContext(await readFile(new URL('../public/agent-ui.js', import.meta.url), 'utf8'), context);
  context.renderAgentPhoto('QA');
  assert.equal(models.length, 0);
  $('#agentAppearanceDisclosure').open = true;
  context.renderAgentPhoto('QA');
  assert.equal(models.length, 1);
  assert.match($('#agentModelPreview').innerHTML, /model-viewer/);
  $('#agentAppearanceDisclosure').open = false;
  context.renderAgentPhoto('QA');
  assert.equal(models.length, 1);
  assert.doesNotMatch($('#agentModelPreview').innerHTML, /model-viewer/);
});

test('VRM and GLB uploads select the lazy matching viewer without previewing collapsed profiles', async () => {
  const elements = new Map();
  const $ = selector => { if (!elements.has(selector)) elements.set(selector, { open: false, value: '', addEventListener() {} }); return elements.get(selector); };
  const viewerCalls = [];
  const context = vm.createContext({ $, state: { avatarDraft: '', avatarModelFile: null, avatarModelDraft: null, avatarModelObjectUrl: '' },
    document: { addEventListener() {} }, URL: { createObjectURL: file => `blob:${file.name}`, revokeObjectURL() {} },
    colorTile: () => '', escapeHtml: String, initials: () => 'Q',
    window: { HexiGridAvatarViewer: { element: (...args) => { viewerCalls.push(args); return args[3] === 'vrm' ? '<hexi-vrm-viewer></hexi-vrm-viewer>' : '<model-viewer></model-viewer>'; } } } });
  vm.runInContext(await readFile(new URL('../public/agent-ui.js', import.meta.url), 'utf8'), context);
  context.chooseAvatarModel({ name: 'QA.vrm', type: '', size: 128 });
  assert.equal(viewerCalls.length, 0);
  $('#agentAppearanceDisclosure').open = true;
  context.renderAgentPhoto('QA');
  assert.equal(viewerCalls[0][3], 'vrm');
  context.chooseAvatarModel({ name: 'QA.glb', type: 'model/gltf-binary', size: 128 });
  context.renderAgentPhoto('QA');
  assert.equal(viewerCalls[1][3], 'glb');
  assert.throws(() => context.chooseAvatarModel({ name: 'not-model.zip', type: '', size: 128 }), /self-contained GLB or VRM/);
});

test('learning model choices exclude remote, keyed, browser and disabled routes', async () => {
  const providers = [
    { id: 'local', name: 'Local', baseUrl: 'http://127.0.0.1:11434/v1', local: true, enabled: true },
    { id: 'remote', baseUrl: 'https://example.com/v1', local: false, enabled: true },
    { id: 'keyed', baseUrl: 'http://localhost:8001/v1', local: true, enabled: true, hasKey: true },
    { id: 'disabled', baseUrl: 'http://localhost:8002/v1', local: true, enabled: false },
    { id: 'browser', baseUrl: 'browser://webllm', local: true, enabled: true }
  ];
  const context = vm.createContext({ state: { data: { providers } }, URL, escapeHtml: String, $: () => ({ addEventListener() {} }),
    availableModels: () => providers.map(provider => ({ id: provider.id, providerId: provider.id, label: provider.id, browser: provider.id === 'browser' })),
    document: { addEventListener() {} }, window: {} });
  vm.runInContext(await readFile(new URL('../public/agent-ui.js', import.meta.url), 'utf8'), context);
  const options = context.agentLearningModelOptions('local');
  assert.match(options, /value="local" selected/);
  for (const id of ['remote', 'keyed', 'disabled', 'browser']) assert.doesNotMatch(options, new RegExp(`value="${id}"`));
  assert.match(context.agentLearningModelOptions('missing'), /Saved learning model unavailable/);
  assert.match(context.agentLearningModelOptions(), /Use conversation model when local/);
  assert.match(context.agentLearningModelOptions('', true), /Choose a local learning model/);
});

test('the owner can read saved profile entities while agents are in Converse mode', async () => {
  const { context, elements, calls, notifications } = await createAgentMemoryProfileContext({
    api: async url => url.includes('/memory-proposals') ? { proposals: [] } : { entities: [] }
  });
  context.openAgentModal('agent-a');
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(calls.filter(url => url.includes('/memory-entities')).length, 1);
  assert.equal(calls.filter(url => url.includes('/memory-proposals')).length, 1);
  assert.doesNotMatch(elements.get('#agentMemoryEntities').innerHTML, /unavailable in Converse mode/);
  assert.deepEqual(notifications, []);
});

test('profile entity reads work in a capable mode and ignore a stale prior profile response', async () => {
  let resolveOldEntities;
  const { context, state, elements, calls } = await createAgentMemoryProfileContext({
    workMode: 'setup',
    api: async url => {
      if (url.includes('/memory-proposals')) return { proposals: [] };
      if (url.includes('/agent-a/')) return new Promise(resolve => { resolveOldEntities = resolve; });
      return { entities: [{ id: 'entity-b', label: 'Borealis', entityType: 'project', status: 'confirmed', revision: 1, aliases: [] }] };
    }
  });
  context.openAgentModal('agent-a');
  assert.equal(typeof resolveOldEntities, 'function');
  context.openAgentModal('agent-b');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.filter(url => url.includes('/memory-entities')).length, 2);
  assert.match(elements.get('#agentMemoryEntities').innerHTML, /Borealis/);

  resolveOldEntities({ entities: [{ id: 'entity-a', label: 'Stale name', entityType: 'project', status: 'confirmed', revision: 1, aliases: [] }] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.editingAgentId, 'agent-b');
  assert.match(elements.get('#agentMemoryEntities').innerHTML, /Borealis/);
  assert.doesNotMatch(elements.get('#agentMemoryEntities').innerHTML, /Stale name/);
});

test('an owner entity read remains usable when the agent work mode changes mid-request', async () => {
  let release;
  const { context, state, elements, notifications } = await createAgentMemoryProfileContext({
    workMode: 'setup',
    api: async url => url.includes('/memory-proposals') ? { proposals: [] }
      : new Promise(resolve => { release = resolve; })
  });
  context.openAgentModal('agent-a');
  state.data.settings.workMode = 'converse';
  release({ entities: [{ id: 'late', label: 'Late private name', aliases: [] }] });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(elements.get('#agentMemoryEntities').innerHTML, /Late private name/);
  assert.deepEqual(notifications, []);
});
