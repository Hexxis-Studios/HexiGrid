import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';

const read = (file) => fs.readFile(new URL(`../${file}`, import.meta.url), 'utf8');

test('theme picker offers the current plain names without marketing subtitles', async () => {
  const html = await read('public/index.html');
  const cards = [...html.matchAll(/<button\s+class="theme-card"[\s\S]*?<strong>([^<]+)<\/strong>([\s\S]*?)<\/button\s*>/g)];
  assert.deepEqual(cards.map((match) => match[1]), ['Dark', 'Light', 'Prism', 'Parchment', 'Ember', 'Sakura', 'Moss', 'Storybook', 'Christmas']);
  assert.ok(cards.every((match) => !/<small\b/.test(match[2])));
});

test('settings profile photo picker keeps its chooser readable without a clipped filename', async () => {
  const [index, styles] = await Promise.all([read('public/index.html'), read('public/identity.css')]);
  assert.match(index, /class="editor-label">Profile photo<input id="ownerPicture"/);
  assert.match(styles, /#ownerPicture \{ font-size:0; \}/);
  assert.match(styles, /#ownerPicture::file-selector-button \{[^}]*font:12px system-ui,sans-serif;/);
});

test('button interaction module is optional-audio safe and cached with the app shell', async () => {
  const [html, source, cachePolicy, staticAssets, styles] = await Promise.all([
    read('public/index.html'), read('public/interactions.js'), read('public/pwa-policy.js'), read('lib/static-assets.mjs'), read('public/interactions.css')
  ]);
  assert.match(html, /src="\/interactions\.js"/);
  assert.match(html, /id="buttonSoundsEnabled"[^>]*checked/);
  assert.match(source, /HexiGridPreferences\.getItem\(STORAGE_KEY\) !== 'off'/);
  assert.match(source, /window\.AudioContext \|\| window\.webkitAudioContext/);
  assert.match(source, /audioContext\.resume\(\)\.then/);
  assert.match(source, /catch \{[\s\S]*never interrupt the button action/);
  assert.match(source, /pointerdown/);
  assert.match(styles, /hexButtonRelease/);
  assert.match(styles, /@media\(hover:hover\) and \(pointer:fine\)/);
  assert.match(cachePolicy, /'\/interactions\.js'/);
  assert.match(staticAssets, /'\/interactions\.js'/);
});

test('boot layer, modular features, and guide links are wired together', async () => {
  const [html, bootLayer, brandMotion, guides, guideUi] = await Promise.all([
    read('public/index.html'), read('public/boot-layer.css'), read('public/brand-motion.css'), read('public/guide-content.js'), read('public/guide-ui.js')
  ]);
  for (const module of ['agent-ui', 'chat-ui', 'on-device-chat', 'communication-ui', 'workspace-ui', 'guide-ui', 'providers', 'harnesses', 'control-shell', 'task-ui', 'plugin-ui', 'backup-ui', 'auth-ui', 'google-backup', 'integrations', 'interactions', 'setup-prompts', 'setup-prompt-ui', 'view-renderers']) {
    assert.match(html, new RegExp(`src="/${module}\\.js"`));
  }
  assert.match(bootLayer, /body\.booting>\.app-shell/);
  assert.match(bootLayer, /body\.booting>\.auth-gate/);
  assert.match(brandMotion, /brandSweep/);
  assert.match(brandMotion, /mask:url\("\/brand-icosahedron\.svg"\)/);
  for (const key of [...html.matchAll(/data-guide="([^"]+)"/g)].map((match) => match[1])) {
    assert.match(guides, new RegExp(`\\b${key}: topic\\(`), `missing guide topic: ${key}`);
  }
  for (const topic of ['openai', 'anthropic', 'gemini', 'huggingface', 'ollama', 'lmstudio', 'cli', 'ilands', 'tools', 'backup']) {
    assert.match(guides, new RegExp(`${topic}: topic\\([\\s\\S]*?officialLinks:`), `missing official links for ${topic}`);
  }
  assert.match(guideUi, /Official source/);
});

test('family brand mark uses the shared icosahedron and HexiSpace wordmark motion', async () => {
  const [html, brandMotion, pwaPolicy, staticAssets, mark] = await Promise.all([
    read('public/index.html'), read('public/brand-motion.css'), read('public/pwa-policy.js'), read('lib/static-assets.mjs'), read('public/brand-icosahedron.svg')
  ]);
  assert.match(html, /src="\/brand-icosahedron\.svg"/);
  assert.match(brandMotion, /brand-spectrum 9s ease-in-out infinite alternate/);
  assert.match(brandMotion, /animation-duration:4s/);
  assert.match(brandMotion, /mask:url\("\/brand-icosahedron\.svg"\)/);
  assert.match(brandMotion, /@media\(pointer:coarse\)\{\.brand-name,\.brand-lockup>strong,\.brand-mark\{animation:none!important;background-position:45% 50%\}\}/);
  assert.match(brandMotion, /prefers-reduced-motion:reduce[^}]*\.brand-mark\{animation:none!important/);
  assert.match(pwaPolicy, /'\/brand-icosahedron\.svg'/);
  assert.match(staticAssets, /'\/brand-icosahedron\.svg'/);
  assert.match(mark, /wireframe icosahedron/);
});

test('development browser reset is server-controlled and limited to HexiGrid preferences', async () => {
  const source = await read('public/app.js');
  assert.match(source, /identity\.developmentFreshStart/);
  assert.match(source, /async function prepareDevelopmentSession\(\) \{[\s\S]{0,260}?if \(isStandaloneBrowser\(\)\) return;/);
  assert.match(source, /key\.startsWith\('hexigrid-'\) \|\| key\.startsWith\('aveniq-'\)/);
  assert.doesNotMatch(source, /localStorage\.clear\(\)|sessionStorage\.clear\(\)/);
});

test('model catalog refresh fails with a friendly message if startup data is not ready', async () => {
  const source = await read('public/app.js');
  assert.match(source, /async function refreshModels\(\) \{\s*if \(!state\.data\) \{\s*notify\("HexiGrid is still loading\. Try again when the workspace opens\."/);
  assert.match(source, /const data = state\.data;\s*if \(!data\) \{\s*notify\("HexiGrid is still loading\. Try again when the workspace opens\."/);
  assert.match(source, /if \(data\.bridge\) data\.bridge\.modelCatalogError = response\.error \|\| ''/);
});

test('a truly empty first launch has a usable chat-room empty state', async () => {
  const source = await read('public/chat-ui.js');
  assert.match(source, /No chat yet/);
  assert.match(source, /Create a room first/);
  assert.match(source, /input\.disabled = true/);
  assert.match(source, /input\.disabled = false;\s+const pendingResponders = pendingRoomResponders\.get\(room.id\);\s+send\.disabled = busy \|\| Boolean\(pendingResponders\) \|\| !room\.agentIds\.length/);
});

test('setup keeps the wizard open on a failed save and opens Chat after success', async () => {
  const [app, html] = await Promise.all([read('public/app.js'), read('public/index.html')]);
  const behavior = app.slice(app.indexOf('let onboardingSaving ='), app.indexOf('async function loadNetwork()'));
  const classes = new Set(), buttons = [{ disabled: false }], views = [];
  const wizard = { classList: classes, querySelectorAll: () => buttons, setAttribute() {}, removeAttribute() {} };
  const elements = { '#onboarding': wizard, '#onboardingOwnerName': { value: 'QA setup by Codex' } };
  let settle, saves = 0;
  const context = vm.createContext({ $: key => elements[key], state: { data: { settings: {} } },
    document: { body: { classList: { remove() {} } } }, showView: view => views.push(view),
    setOnboardingVisible: visible => { if (!visible) classes.add('hidden'); },
    updateSettings: () => { saves++; return new Promise(resolve => { settle = resolve; }); } });
  vm.runInContext(behavior, context);
  const first = context.finishOnboarding('room');
  await context.finishOnboarding('guide');
  assert.equal(saves, 1);
  assert.equal(buttons[0].disabled, true);
  settle(false);
  await first;
  assert.equal(classes.has('hidden'), false);
  assert.equal(buttons[0].disabled, false);
  const retry = context.finishOnboarding('room');
  settle(true);
  await retry;
  assert.equal(classes.has('hidden'), true);
  assert.deepEqual(views, ['room']);
  assert.match(app, /action === "finish-onboarding"\) finishOnboarding\("room"\)/);
  assert.match(html, /data-action="finish-onboarding">\s*Open Chat/);
  assert.deepEqual([...html.matchAll(/data-setup-connection-kind="([a-z]+)"/g)].map(match => match[1]), ['device', 'local', 'api', 'harness']);
  assert.match(app, /\['device', 'local', 'api', 'harness'\]\.includes\(setupConnectionKind\)/);
});

test('returning to onboarding preserves the draft display name', async () => {
  const app = await read('public/app.js');
  const behavior = app.slice(app.indexOf('function showOnboarding('), app.indexOf('let onboardingSaving ='));
  const field = { value: '' };
  const overlay = { classList: { add() {}, remove() {} } };
  const state = { data: { settings: { owner: { displayName: 'Saved name' } } } };
  const context = vm.createContext({ state, $: key => key === '#onboardingOwnerName' ? field : overlay,
    renderOnboarding() {}, setOnboardingVisible() {} });
  vm.runInContext(behavior, context);
  context.showOnboarding();
  assert.equal(field.value, 'Saved name');
  field.value = 'Draft name';
  context.showOnboarding(2, { resume: true });
  assert.equal(field.value, 'Draft name');
  context.showOnboarding();
  assert.equal(field.value, 'Saved name');
  assert.match(app, /resume-onboarding"\) showOnboarding\(state\.onboardingReturnStep \?\? 2, \{ resume: true \}\)/);
  assert.match(app, /action === "open-connections-from-onboarding"[\s\S]*?setOnboardingVisible\(false\)[\s\S]*?showView\("providers"\)/);
  assert.match(app, /action === "open-prompt-center"[\s\S]*?setOnboardingVisible\(false\)[\s\S]*?showView\("setup-prompts"\)/);
});

test('refresh keeps the model setup detour and closing the agent form resumes setup once', async () => {
  const [app, agentUi] = await Promise.all([read('public/app.js'), read('public/agent-ui.js')]);
  const refresh = app.slice(app.indexOf('async function refreshWorkspace()'), app.indexOf('document.addEventListener("click", async'));
  const close = agentUi.slice(agentUi.indexOf('function closeAgentModal()')).split('\n}')[0] + '\n}';
  const state = { data: { settings: {}, rooms: [] }, onboardingReturnStep: 2 };
  const wizardCalls = [];
  const hidden = new Set(['#onboarding', '#authGate']);
  const draft = { '#agentName': { value: 'Existing draft' }, '#agentModel': { value: 'provider:fixture:local-model' } };
  const context = vm.createContext({
    state, window: { hexigridAuthInitialized: true, checkWorkspaceAuth: async () => true }, memoryLearningResumePending: true,
    googleSetupInProgress: false,
    document: { body: { classList: { remove() {}, toggle() {} } }, querySelector: () => null },
    $: selector => draft[selector] || ({ classList: { add: () => hidden.add(selector), contains: () => hidden.has(selector) }, focus() {} }),
    api: async () => state.data, loadNetwork: async () => {},
    renderAll() {}, applyWorkspaceTheme() {}, activeRoom: () => true, isStandaloneBrowser: () => false,
    startRoomEvents() {}, startIncomingVoiceCallMonitor() {}, connectDesktopWorkbench() {}, clearAvatarModelDraft() {},
    notify: message => assert.fail(message),
    showOnboarding: (step, options) => wizardCalls.push([step, options?.resume])
  });
  vm.runInContext(refresh + close, context);
  assert.equal(await context.refreshWorkspace(), true);
  assert.deepEqual(wizardCalls, []);
  assert.equal(draft['#agentName'].value, 'Existing draft');
  assert.equal(draft['#agentModel'].value, 'provider:fixture:local-model');
  assert.equal(state.onboardingReturnStep, 2);
  hidden.delete('#authGate');
  context.window.hideAuthGate = () => hidden.add('#authGate');
  context.googleSetupInProgress = true;
  assert.equal(await context.refreshWorkspace(), true);
  assert.equal(hidden.has('#authGate'), false, 'workspace refresh keeps the in-progress Google setup visible');
  context.googleSetupInProgress = false;
  assert.equal(await context.refreshWorkspace(), true);
  assert.equal(hidden.has('#authGate'), true);
  state.onboardingReturnStep = null;
  state.agentOnboardingStep = 3;
  assert.equal(await context.refreshWorkspace(), true);
  assert.deepEqual(wizardCalls, []);
  context.closeAgentModal();
  context.closeAgentModal();
  assert.deepEqual(wizardCalls, [[3, true]]);
});

test('setup prompts save the current step, release scroll lock and offer a return', async () => {
  const [app, prompts] = await Promise.all([read('public/app.js'), read('public/setup-prompt-ui.js')]);
  assert.match(prompts, /id="returnFromSetupPrompts"[^>]*data-action="resume-onboarding"/);
  const start = app.indexOf('  if (action === "open-prompt-center")');
  const end = app.indexOf('  if (action === "close-guide-topic")', start);
  const hidden = new Set(['#returnFromSetupPrompts', 'overlay-open']);
  const classList = key => ({
    contains: () => hidden.has(key),
    add: () => hidden.add(key),
    remove: () => hidden.delete(key),
    toggle: (_, flag) => flag ? hidden.add(key) : hidden.delete(key)
  });
  const state = { onboardingStep: 4, onboardingReturnStep: null };
  const views = [];
  vm.runInNewContext(app.slice(start, end), {
    action: 'open-prompt-center', state, $: key => ({ classList: classList(key) }),
    document: { body: { classList: classList('overlay-open') } },
    setOnboardingVisible: visible => { if (!visible) { hidden.add('#onboarding'); hidden.delete('overlay-open'); } },
    showView: view => views.push(view), setTimeout() {}
  });
  assert.equal(state.onboardingReturnStep, 4);
  assert.equal(hidden.has('#onboarding'), true);
  assert.equal(hidden.has('#returnFromSetupPrompts'), false);
  assert.equal(hidden.has('overlay-open'), false);
  assert.deepEqual(views, ['setup-prompts']);
});

test('passcode setup hides onboarding until local authentication is complete', async () => {
  const [auth, app] = await Promise.all([read('public/auth-ui.js'), read('public/app.js')]);
  assert.match(auth, /querySelector\('#onboarding'\)\?\.classList\.add\('hidden'\)/);
  assert.match(app, /\$\("#authGate"\)\.classList\.contains\("hidden"\)/);
  assert.match(auth, /api\('\/api\/auth\/status'\)[\s\S]*await restoration/);
  assert.match(app, /window\.hexigridAuthInitialized/);
});

test('owner memory review keeps provenance visible and confirmation separate from proposal approval', async () => {
  const integrations = await read('public/integrations.js');
  assert.match(integrations, /Owner-confirmed.*Unverified.*source:/);
  assert.match(integrations, /data-memory-confirm=/);
  const noteReview = integrations.slice(integrations.indexOf("const confirmMemoryButton ="), integrations.indexOf("const editMemoryButton ="));
  assert.match(noteReview, /label: 'Exact note'.*readonly: true/);
  assert.match(noteReview, /label: 'Source'.*readonly: true/);
  assert.match(noteReview, /label: 'Validity condition'.*readonly: true/);
  assert.match(noteReview, /label: 'Why is this source confirmed\?', required: true/);
  assert.match(noteReview, /\/api\/memories\/\$\{encodeURIComponent\(memory\.id\)\}\/confirm/);
  assert.match(noteReview, /expectedRevision: memory\.revisions\?\.length \|\| 0, why: values\.at\(-1\), approved: true/);
  assert.match(integrations, /Approval writes an exact dated fact or correction for this agent as unverified/);
  assert.match(integrations, /The dated memory is stored as unverified/);
  assert.match(integrations, /operation: 'confirm', id: result\.memoryId, expectedRevision: result\.revision, why: confirmation\[5\], approved: true/);
});

test('duplicate agent names are distinguishable and roster search follows its label', async () => {
  const [app, roster, chat, live, tasks, avatarStage, renderers] = await Promise.all([read('public/app.js'), read('public/agent-ui.js'), read('public/chat-ui.js'), read('public/live-call.js'), read('public/task-ui.js'), read('public/avatar-stage.js'), read('public/view-renderers.js')]);
  const agents = [{id:'agent-123456',name:'Mira'}, {id:'agent-987654',name:' MIRa '}, {id:'agent-654321',name:'Nova'}];
  const agentLabel = vm.runInNewContext(app.slice(app.indexOf('function agentListLabel('),app.indexOf('function providerUsesAccountSignIn(')) + '\nagentListLabel', {state:{data:{agents}},Map});
  for (const counts of [undefined, new Map([['mira',2],['nova',1]])]) {
    assert.equal(agentLabel(agents[0], counts),'Mira · 123456');
    assert.equal(agentLabel(agents[2], counts),'Nova');
  }
  assert.match(roster, /agentListLabel\(item\)/);
  assert.match(roster, /agentRosterAccountLabel\(item\)/);
  assert.match(roster, /agentRosterLink\(item\)\?\.id/);
  assert.doesNotMatch(roster, /item\.transport\} \$\{item\.model\}/);
  assert.match(chat, /agentListLabel\(item\)/);
  assert.match(live, /agentListLabel\(item\)/);
  assert.match(tasks, /agentListLabel\(agent\)/);
  assert.match(avatarStage, /agentListLabel\(item, nameCounts\)/);
  assert.match(renderers, /agentListLabel\(item\)/);
});

test('interactive regressions keep previews, activity, and bridge liveness honest', async () => {
  const [communication, app, renderers, integrations, agentInterface, styles, backup] = await Promise.all([
    read('public/communication-ui.js'),
    read('public/app.js'),
    read('public/view-renderers.js'),
    read('public/integrations.js'),
    read('public/agent-interface.js'),
    read('public/styles.css'),
    read('public/google-backup.js')
  ]);
  assert.match(communication, /#communicationExamples \.example-card\[data-example-index\]/);
  assert.match(styles, /\.live-media-empty\[hidden\][^{]*\{[^}]*display: none !important/);
  assert.match(app, /activityVisibleCount: 100/);
  assert.match(renderers, /events\.slice\(0, visibleCount\)/);
  assert.match(renderers, /data-action="show-more-activity"/);
  assert.match(styles, /\.timeline-event \{ display: grid/);
  assert.match(renderers, /aria-labelledby="confirmModalTitle"/);
  assert.doesNotMatch(integrations, /aria-labelledby="confirmModalTitle"/);
  assert.doesNotMatch(renderers, /aria-labelledby="modalTitle"/);
  assert.match(renderers, /runnerProfiles[\s\S]*runtime\?\.running === true/);
  assert.match(integrations, /const bridgeLive = activeSessionSelected && selectedPaired/);
  assert.match(integrations, /desktopBridgeDraftLinkId !== select\.value/);
  assert.match(integrations, /bridgeRoot\.sessions\?\.\[select\.value\]/);
  assert.doesNotMatch(integrations, /const bridgeLive = activeSessionSelected && selectedOnline/);
  assert.match(agentInterface, /HexiGridViewRenderers\.linkPresence\(link\)\.label/);
  assert.match(backup, /Loading backup history/);
});

test('Google setup is one click and never asks an end user for developer credentials', async () => {
  const [html, google, firebaseClient, server] = await Promise.all([read('public/index.html'), read('public/google-backup.js'), read('client/firebase-google.js'), read('server.mjs')]);
  assert.match(html, /Continue with Google/);
  assert.match(html, /src="\/vendor\/firebase-google\.js"/);
  assert.match(google, /HexiGridGoogle\.connect/);
  assert.match(google, /\/api\/auth\/google\/firebase/);
  assert.doesNotMatch(html, /data-action="onboarding-google"/);
  assert.match(html, /id="googleSummaryBadge"/);
  assert.match(google, /function setGoogleAccount/);
  assert.match(firebaseClient, /auth\.currentUser && !force/);
  assert.match(firebaseClient, /const driveProvider = new GoogleAuthProvider\(\)/);
  assert.doesNotMatch(firebaseClient, /signInWithRedirect|redirectSignIn|shouldUseRedirect/);
  assert.doesNotMatch(firebaseClient.slice(0, firebaseClient.indexOf('const driveProvider')), /drive\.appdata/);
  assert.match(firebaseClient, /await auth\.authStateReady\(\)/);
  assert.match(firebaseClient, /idToken\(\)/);
  assert.doesNotMatch(`${html}\n${google}\n${server}`, /googleClientId|Desktop OAuth client|api\/sync\/google/);
});

test('agent-record import is provider-neutral and keeps the optional iLands connector separate', async () => {
  const [integrations, linkUi, identityStyles, server, index] = await Promise.all([read('public/integrations.js'), read('public/agent-link.js'), read('public/identity.css'), read('server.mjs'), read('public/index.html')]);
  assert.match(index, /Import or restore an agent/);
  assert.match(index, /HEXIGRID-AGENT-RECORD\.md/);
  assert.match(index, /source agent stays unchanged and unconnected/);
  assert.doesNotMatch(integrations, /EXISTING ILANDS AGENT/);
  assert.match(integrations, /Connect an agent to iLands/);
  assert.match(integrations, /HexiGrid agent<select id="runnerAgent"/);
  assert.doesNotMatch(integrations, /Existing iLands agents cannot connect directly yet/);
  assert.doesNotMatch(integrations, /Direct connection · Coming soon/);
  assert.doesNotMatch(integrations, /BYOA/);
  assert.match(index, /id="continuityPromptCopy"/);
  assert.match(index, /id="continuityMarkdownFiles"[^>]*multiple/);
  assert.doesNotMatch(integrations, /id="agentLinkCreate"/);
  assert.match(index, /data-guide="agentRecord"/);
  assert.match(linkUi, /\/api\/continuity\/markdown-prompt/);
  assert.match(linkUi, /\/api\/continuity\/import-markdown/);
  assert.match(linkUi, /Profile display name/);
  assert.doesNotMatch(linkUi, /iLands agent|officialByoaStartPrompt/);
  assert.match(linkUi, /connect it through HexiGrid Link/);
  assert.match(index, /id="continuityPackageImport"/);
  assert.match(linkUi, /\/api\/continuity\/import/);
  assert.match(linkUi, /continuity-package/);
  assert.match(linkUi, /Move activity/);
  assert.doesNotMatch(linkUi, /BYOA/);
  const [prompts, promptUi, guides] = await Promise.all([read('public/setup-prompts.js'), read('public/setup-prompt-ui.js'), read('public/guide-content.js')]);
  const recordsView = integrations.slice(integrations.indexOf('<section id="view-agent-records"'), integrations.indexOf('<section id="view-integrations"'));
  const agentProfiles = index.slice(index.indexOf('<section id="view-agents"'), index.indexOf('<section id="view-usage"'));
  const agentConnections = integrations.slice(integrations.indexOf('<section id="view-integrations"'), integrations.indexOf('<section id="view-ilands-runner"'));
  assert.match(recordsView, /Agent work log/);
  assert.doesNotMatch(recordsView, /continuityPromptCopy|agentLinks|hexispaceLinks|Import an existing agent/);
  assert.match(agentProfiles, /continuityPromptCopy/);
  assert.match(agentProfiles, /agentContinuityRecords/);
  assert.match(agentConnections, /id="agentLinks"/);
  assert.match(agentConnections, /id="hexispaceLinks"/);
  assert.match(agentConnections, /View agent records/);
  assert.doesNotMatch(agentConnections, /Connection history &amp; agent records/);
  assert.doesNotMatch(integrations, /detail\.view === 'agent-records'.*renderHexiSpaceLinks/);
  assert.doesNotMatch(index, /Paste after BYOA verification/);
  assert.match(prompts, /label: 'iLands connection'/);
  assert.match(promptUi, /<option value="moltbook">Moltbook<\/option>/);
  assert.doesNotMatch(promptUi, /<option value="ilands"/);
  assert.match(promptUi, /<option value="" disabled selected>Choose a framework<\/option><option value="compatible">Another framework/);
  assert.match(promptUi, /if \(!choice\) return notify\('Choose a destination first\.'/);
  assert.doesNotMatch(promptUi, /iLands BYOA/);
  assert.doesNotMatch(guides, /iLands BYOA|BYOA-ready|BYOA iLander/);
  assert.match(linkUi, /if \(!snapshot \|\| state\.data !== snapshot/);
  assert.match(linkUi, /renderDesktopBridge\(\)/);
  assert.match(linkUi, /if \(!state\.data\) return;\s*appRendered\(\)/);
  assert.match(integrations, /const pendingLinkId = select\.value/);
  assert.match(integrations, /desktopBridgeSelectionTouched/);
  assert.match(integrations, /desktopBridgeSelection \|\| pendingLinkId \|\| bridge\.linkId/);
  assert.match(integrations, /desktopBridgeDraft/);
  assert.match(integrations, /id="desktopBridgeRemoveLink"/);
  assert.match(integrations, /body: JSON\.stringify\(\{ purge: true, approved: true \}\)/);
  assert.match(integrations, /const controlGranted = document\.querySelector\('#desktopBridgeControl'\)\.checked/);
  assert.match(identityStyles, /\.bridge-form\{/);
  assert.match(identityStyles, /\.bridge-permission-grid\{/);
  assert.match(server, /if \(purge\) state\.agentLinks = state\.agentLinks\.filter/);
  assert.match(integrations, /data-runner-action="remove"/);
  assert.match(linkUi, /data-link-disconnect/);
  assert.match(linkUi, /\{ purge: !phone, approved: true \}/);
  assert.match(linkUi, /Connected \$\{escapeHtml\(when\)\} · \$\{escapeHtml\(shortId\)\}/);
  const agents = await read('public/agent-ui.js');
  assert.match(agents, /data-action="remove-agent"/);
  assert.match(agents, /async function removeAgentById/);
});

test('agent-record import keeps the file and display name when the selected model becomes unavailable', async () => {
  const ui = await read('public/agent-link.js');
  const start = ui.indexOf('  let markdownImportInFlight');
  const end = ui.indexOf('  function downloadJson(', start);
  assert.ok(start >= 0 && end > start);
  const selected = 'provider:removed:model';
  const alternative = 'provider:fixture:replacement';
  const contexts = [], requests = [], feedback = [];
  const promptReady = Promise.withResolvers(), answer = Promise.withResolvers();
  let reads = 0, refreshes = 0;
  const context = vm.createContext({
    state: { data: { settings: { model: selected } } },
    availableModels: () => [{ id: selected, allowed: true }, { id: alternative, allowed: true }, { id: 'provider:excluded:model', allowed: false }],
    modelAllowedByPreference: model => model.allowed,
    async modalRequest(value) {
      contexts.push(value);
      if (contexts.length === 1) { promptReady.resolve(); return answer.promise; }
      if (contexts.length === 2) return ['Selected display name', alternative];
    },
    async approvedRequest(route, request) {
      assert.equal(route, '/api/continuity/import-markdown');
      requests.push(JSON.parse(request.body));
      if (requests.length === 1) throw Object.assign(new Error('Unavailable'), { body: { code: 'AGENT_RECORD_MODEL_UNAVAILABLE' } });
      return { agent: { name: 'Selected display name', model: alternative }, completeness: { missingRequired: [] } };
    },
    async refresh() { refreshes++; }, profileFeedback: message => feedback.push(message)
  });
  vm.runInContext(`${ui.slice(start, end)}\nthis.importMarkdown = importMarkdown;`, context);
  const files = [{ name: 'HEXIGRID-AGENT-RECORD.md', async text() { reads++; return '# Synthetic identity'; } }];
  const pending = context.importMarkdown(files);
  await promptReady.promise;
  await context.importMarkdown(files);
  answer.resolve(['Selected display name', selected]);
  await pending;
  assert.equal(reads, 1);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1], { ...requests[0], model: alternative });
  assert.deepEqual(Array.from(contexts[1].fields[1].options), [alternative]);
  assert.equal(contexts[1].fields[0].value, 'Selected display name');
  assert.equal(refreshes, 2);
  assert.match(feedback[0], /was imported as a local profile/);
});

test('onboarding exposes the same three-prompt setup center used by Connections and tools', async () => {
  const [html, promptUi, promptSource, styles] = await Promise.all([read('public/index.html'), read('public/setup-prompt-ui.js'), read('public/setup-prompts.js'), read('public/styles.css')]);
  assert.match(html, /data-setup-prompt="hexigrid"/);
  assert.match(html, /data-action="open-prompt-center"/);
  assert.match(promptUi, /THREE GUIDED PROMPTS/);
  assert.match(promptUi, /data-setup-prompt="record"/);
  assert.match(promptSource, /HEXIGRID-AGENT-RECORD\.md/);
  assert.match(styles, /\.setup-prompt-flow\{[^}]*grid-template-columns:repeat\(3/);
});

test('onboarding has accessible progress and a single-column phone layout', async () => {
  const [html, app, styles] = await Promise.all([read('public/index.html'), read('public/app.js'), read('public/styles.css')]);
  assert.match(html, /class="onboarding-progress" role="progressbar"[^>]*aria-valuemin="0" aria-valuemax="5"/);
  assert.match(app, /setAttribute\("aria-valuetext", step === 0 \? "Welcome"/);
  assert.match(html, /Bring your AI agents into one private workspace/);
  assert.match(html, /Choose how to get answers/);
  assert.match(html, /class="step-visual model-visual"[^>]*>[\s\S]*?class="model-orbit"/);
  assert.match(html, /class="step-visual complete-visual"[^>]*>[\s\S]*?class="completion-check"/);
  assert.match(styles, /@media \(max-width: 700px\)\s*\{[\s\S]*?\.onboarding-step \{[^}]*grid-template-columns:minmax\(0,1fr\)/);
  assert.match(styles, /\.onboarding-actions \{[^}]*env\(safe-area-inset-bottom\)/);
  assert.match(app, /onboarding\.scrollTop = 0;[\s\S]*?shell\.scrollTop = 0;[\s\S]*?document\.scrollingElement\?\.scrollTo\(0, 0\)/);
});

test('onboarding agent chooser can be dismissed without losing setup progress', async () => {
  const [app, agentUi, styles] = await Promise.all([read('public/app.js'), read('public/agent-ui.js'), read('public/styles.css')]);
  assert.match(app, /onboarding-connect-agent"\) openConnectModal\(\{ fromOnboarding: true \}\)/);
  assert.match(agentUi, /function closeConnectModal\(\)[\s\S]*?setOnboardingModalScope\(\)[\s\S]*?wizardVisible\) focusOnboardingStep\(\)/);
  assert.match(app, /function continueConnectAction\(\)[\s\S]*?onboarding-connect-open[\s\S]*?setOnboardingVisible\(false\)[\s\S]*?closeConnectModal\(\)/);
  assert.match(styles, /body\.onboarding-connect-open #connectModal \{ z-index: 90; \}/);
});

test('startup uses the compact HexiGrid workspace loader', async () => {
  const [html, styles, loader, cachePolicy, staticAssets] = await Promise.all([
    read('public/index.html'),
    read('public/boot-loader.css'),
    read('public/boot-loader.js'),
    read('public/pwa-policy.js'),
    read('lib/static-assets.mjs')
  ]);
  assert.match(html, /class="boot-card"/);
  assert.match(html, /brand-icosahedron\.svg/);
  assert.doesNotMatch(html, /bootEnvironment|bootHologram|boot-(geometry|particles|veil|environment)\.js/);
  assert.match(styles, /\.boot-progress/);
  assert.match(styles, /prefers-reduced-motion/);
  assert.match(loader, /window\.hexigridBoot/);
  assert.match(loader, /setTimeout\(finish, 8000\)/);
  for (const obsolete of ['boot-geometry.js', 'boot-particles.js', 'boot-veil.js', 'boot-environment.js']) {
    assert.doesNotMatch(cachePolicy, new RegExp(obsolete));
    assert.doesNotMatch(staticAssets, new RegExp(obsolete));
  }
});
