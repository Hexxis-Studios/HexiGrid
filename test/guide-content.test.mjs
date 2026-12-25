import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { serveStaticAsset } from '../lib/static-assets.mjs';
import { connectionProviderGroups, navigationGroups } from '../public/workspace-navigation.mjs';
import { APPROVAL_PROFILES } from '../public/policy.mjs';

async function loadGuides(window = {}) {
  const [prompts, source] = await Promise.all([
    readFile(new URL('../public/setup-prompts.js', import.meta.url), 'utf8'),
    readFile(new URL('../public/guide-content.js', import.meta.url), 'utf8')
  ]);
  const context = { window, location: { origin: 'https://hexigrid.test' } };
  vm.runInNewContext(prompts, context, { filename: 'setup-prompts.js' });
  vm.runInNewContext(source, context, { filename: 'guide-content.js' });
  return context.window.HEXIGRID_GUIDES;
}

test('Help separates account sign-in from a completed sync and shows how to keep an edited draft', async () => {
  const { backup, workspace, tasks } = await loadGuides();
  const sync = backup.steps.flat().join(' ');
  assert.match(sync, /Connections → Google Drive.*Last successful sync on this device/);
  assert.match(sync, /Retry workspace sync.*same account/);
  assert.match(sync, /Manual backups.*Back up now/);
  assert.match(workspace.steps.flat().join(' '), /New workspace file.*Save a copy.*Use text from Workspace files.*Use in chat/);
  assert.match(tasks.steps.flat().join(' '), /one interval after you resume/);
});

test('Ctrl+K reuses Help ranking, exposes active settings and defers project reads', async () => {
  const [guide, search, guideTopics] = await Promise.all([
    readFile(new URL('../public/guide-ui.js',import.meta.url),'utf8'),
    readFile(new URL('../public/workspace-search.js',import.meta.url),'utf8'), loadGuides()
  ]);
  const ctx = { guideTopics, isStandaloneBrowser:()=>false, window:{HexiGridDimensions:{searchLibrary:assert.fail}},
    document:{querySelectorAll:()=>[{textContent:'Motion & sound',dataset:{settingsSection:'settingsFeel'}}]},
    $:()=>true, searchWorkspace:assert.fail };
  vm.runInNewContext(guide.slice(0,guide.indexOf('function renderGuide(')) + search,ctx);
  const hits = ctx.workspaceDestinations('Motion');
  assert.equal(hits[0].id,'settingsFeel');
  assert.deepEqual(Array.from(hits.slice(-2),hit=>hit.kind), ['dimension','file']);
  assert.equal(ctx.workspaceDestinations('What is HexiGrid?')[0].id,'overview');
  ctx.isStandaloneBrowser = () => true;
  assert.ok(ctx.workspaceDestinations('How do I connect an agent?').every(hit=>!['file','dimension'].includes(hit.kind)));
});

test('quick search applies early navigation only to the current query and drops stale selections', async () => {
  const script = await readFile(new URL('../public/workspace-search.js', import.meta.url), 'utf8');
  const input = { value:'Atlas' }, results = { replaceChildren() {}, querySelectorAll: () => [] };
  const ctx = { clearTimeout, window: {setTimeout: () => 1}, document:{querySelectorAll:()=>[]},
    $: name => name === '#globalSearchInput' ? input : name === '#globalSearchResults' ? results : {} };
  vm.runInNewContext(script,ctx);
  ctx.scheduleWorkspaceSearch(input.value);
  const press = key => ctx.workspaceSearchKeys({key,target:input,preventDefault(){}});
  press('ArrowUp'); press('ArrowUp'); press('Enter');
  const read = () => JSON.parse(vm.runInNewContext('JSON.stringify(pendingSearchKeys)',ctx));
  assert.deepEqual(read(), {offset:-2, open:true});
  ctx.scheduleWorkspaceSearch('New query');
  assert.deepEqual(read(), {offset:0, open:false});
  ctx.resetWorkspaceSearch();
  assert.equal(read(), null);
});

test('Help starts with the whole workspace and finds user questions in plain language', async () => {
  const ctx = {};
  const guides = await loadGuides(ctx);
  const source = await readFile(new URL('../public/guide-ui.js',import.meta.url),'utf8');
  vm.runInNewContext(source.slice(0,source.indexOf('function renderGuide(')),ctx);
  const search = phrase => ctx.matchingGuides(guides,phrase).map(row=>row.key);
  const overview = guides.overview;
  assert.equal(search('')[0],'overview');
  const content = overview.steps.flat().join(' ');
  assert.match(content,/local or cloud model/);
  assert.match(content,/own service/);
  assert.match(content,/Dimensions/);
  assert.match(content,/does not automatically copy/);
  assert.match(content,/permissions/);
  for (const [phrase,expected] of [
    ['What is HexiGrid?', 'overview'],['what LLM model does it run on?', 'overview'],
    ['How much does it cost?', 'overview'], ['what comes over', 'overview'],
    ['How do I port my Ilander?', 'ilands'],['start a group chat', 'rooms'],
    ['Connect a Muse agent','muse'],['agent already use', 'existingAgent']
  ]) assert.equal(search(phrase)[0],expected,phrase);
  for (const [phrase, answer] of [
    ['music generator', /Music under Output.*Lyria/],
    ['how do I make a video?', /Video under Output.*Grok Imagine Video/],
    ['image provider', /Image generator.*ChatGPT/],
    ['3 records are waiting for their original agent profiles', /original profile returns/]
  ]) {
    const [match] = ctx.matchingGuides(guides, phrase);
    assert.match(match.answer.answer, answer, phrase);
  }
  for(const topic of Object.values(guides)) {
    for(const key of topic.related || []) assert.ok(Object.hasOwn(guides,key),key);
    assert.equal(search(topic.title)[0],Object.keys(guides).find(key=>guides[key]===topic),topic.title);
  }
  assert.equal(search('🪐').length,Object.keys(guides).length);
  assert.equal(search('zzzz-no-match-zzzz').length,0);
});

test('plain-language guide covers every built-in connection path and recovery area', async () => {
  const guides = await loadGuides();
  for (const key of ['start','connections','openai','anthropic','gemini','huggingface','onDevice','ollama','lmstudio','compatibleApi','compatibleLocal','openCodeZen','cli','opencode','claudeCode','codex','ilands','personality','rooms','permissions','tasks','tools','backup','mobile','troubleshoot','selfIntegrate','frameworkPrompts','agentRecord']) {
    assert.ok(guides[key], `missing guide: ${key}`);
    assert.ok(guides[key].steps.length >= 4, `guide needs complete steps: ${key}`);
    assert.ok(guides[key].troubleshooting.length >= 1, `guide needs failure help: ${key}`);
  }
});

test('current guide destinations follow the workspace sidebar', async () => {
  const guides = await loadGuides();
  const destinations = Object.fromEntries(navigationGroups.flatMap(group =>
    group.views.map(item => [item.view, `${group.label} → ${item.label}`])));
  for (const group of connectionProviderGroups) for (const item of group.views) {
    if (['connect-openai', 'connect-hugging-face', 'ilands-runner'].includes(item.view)) destinations[item.view] = `Connections → ${group.label} → ${item.label}`;
  }
  const sections = {
    rooms: 'room', modelPool: 'connect-openai', huggingface: 'connect-hugging-face', ilandsRunner: 'ilands-runner', phonebook: 'live', memory: 'memory', skills: 'skills',
    neuralMap: 'neural', workspace: 'workspace', dimensions: 'dimensions', browser: 'browser', hexos: 'virtual-computer',
    mediaLibrary: 'media', games: 'games', appearance: 'settings', permissions: 'access',
    tasks: 'tasks', backup: 'settings', agentModels: 'models'
  };
  for (const [key, view] of Object.entries(sections)) {
    const guide = guides[key];
    assert.ok(guide.steps.length >= 4 && guide.troubleshooting.length, key);
    assert.ok([guide.lead, ...guide.steps.flat()].join('\n').includes(destinations[view]), key);
  }
  const titles = Object.values(guides).map(guide => guide.title);
  assert.equal(new Set(titles).size, titles.length);
  assert.doesNotMatch(JSON.stringify(guides), /Settings → (?:Connections|Usage & activity|Agent settings|AI providers|Help)|Open temporary remote link/);
});

test('beginner platform guides separate pairing, models, optional imports and media prerequisites', async () => {
  const guides = await loadGuides();
  for (const key of ['basics', 'tailscale', 'existingAgent', 'muse', 'voices', 'speechSetup']) {
    assert.ok(guides[key].steps.length >= 4, key);
    assert.ok(guides[key].troubleshooting.length, key);
  }
  const nativeSteps = guides.ilands.steps.map(step => step.join(' ')).join('\n');
  assert.match(guides.ilands.lead, /On Android.*Pair a native iLander.*Keep phone online.*Create invitation.*Signed Link.*Gmail notices only wake.*Replies return through Link/);
  assert.match(guides.ilands.lead, /phone Link does not mean memories or files transferred/);
  const pairing = guides.existingAgent.steps.flat().join(' ');
  assert.match(pairing, /computer or Android.*memories and original files.*Permissions.*Keep its own profile, knowledge and files current.*Source coverage/);
  assert.match(pairing, /same Google workspace.*device hosting the Link awake/);
  assert.match(guides.chatgpt.troubleshooting.flat().join(' '), /Sign in again with the same account and workspace/);
  assert.match(guides.modelPool.steps.flat().join(' '), /Sign in to see quota.*Reauthorize/);
  assert.match(guides.muse.steps[0][1], /Muse \/ Meta AI.*On Android.*Keep phone online.*Create invitation.*signed Link/);
  assert.doesNotMatch(nativeSteps, /Choose its thinking model|Upload it|Download the Markdown/);
  assert.match(nativeSteps, /Sync my Ilander.*Agent platform.*Pair Link.*Connect Gmail.*wake list/s);
  assert.match(guides.tailscale.steps.flat().join(' '), /Get Tailscale.*Check Tailscale.*Private HTTPS/);
  assert.match(guides.ilands.troubleshooting.flat().join(' '), /Calls use separate setup/);
  const runnerSteps = guides.ilandsRunner.steps.flat().join(' ');
  assert.match(runnerSteps, /Connect to iLands.*Prepare instructions.*Approve the Passport.*status on iLands/);
  const integrations = await readFile(new URL('../public/integrations.js', import.meta.url), 'utf8');
  assert.match(integrations, /id="view-ilands-runner"[\s\S]*?data-guide="ilandsRunner">Simple steps/);
  assert.match(guides.existingAgent.note, /does not require importing memory/);
  assert.match(guides.computerAccess.steps.flat().join(' '), /without manual handoffs|do not hand control/);
  assert.match(guides.images.steps.flat().join(' '), /This service can also generate images/);
  assert.match(guides.voices.steps.flat().join(' '), /provider receives the speech text and may charge/);
  assert.match(guides.muse.steps.flat().join(' '), /same Chrome profile/);
  assert.doesNotMatch(JSON.stringify(guides), /Hexxis-Studios\/HexiGrid\/blob\//);
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  for (const file of ['docs/WINDOWS-SPEECH-SETUP.md', 'integrations/call-browser/README.md']) {
    assert.ok(pkg.files.includes(file));
    assert.ok(JSON.stringify(guides).includes(file.replaceAll('/', ' → ')));
  }
  const [human, agent] = await Promise.all(['PLATFORM-SETUP.md', 'AGENT-INTEGRATION-PROMPT.md'].map(file => readFile(new URL(`../docs/${file}`, import.meta.url), 'utf8')));
  assert.match(human, /protected storage/);
  assert.match(agent, /Do not replace an existing agent/);
  assert.doesNotMatch(agent, /Present it as Coming soon; do not create a live-link invitation/);
});

test('agent grants live on profiles while device controls manage the current sharing session', async () => {
  const guides = await loadGuides();
  const access = guides.computerAccess;
  const instructions = [access.lead, ...access.steps.flat()].join('\n');
  assert.match(instructions, /Agents → Agent profiles/);
  assert.match(instructions, /local agent and sync to its connected Links/);
  assert.match(instructions, /Share for this session/);
  assert.match(instructions, /Update sharing/);
  assert.doesNotMatch(instructions, /Save permissions|Start sharing/);
});

test('every model connection has the same five-part zero-knowledge guide and current source links where applicable', async () => {
  const guides = await loadGuides();
  for (const key of ['openai','anthropic','gemini','huggingface','onDevice','ollama','lmstudio','compatibleApi','compatibleLocal','openCodeZen','cli','opencode','claudeCode','codex']) {
    const guide = guides[key];
    assert.ok(guide.basics?.what, `${key} must explain what it is`);
    assert.ok(guide.basics?.need, `${key} must explain prerequisites`);
    assert.ok(guide.basics?.cost, `${key} must explain costs and limits`);
    assert.ok(guide.steps.length >= 4, `${key} must explain HexiGrid setup`);
  }
  for (const key of ['openai','anthropic','gemini','huggingface','onDevice','ollama','lmstudio','compatibleApi','openCodeZen','opencode','claudeCode','codex']) {
    assert.ok(guides[key].officialLinks?.length, `${key} needs official current documentation`);
  }
  assert.match(guides.start.lead, /workspace for your agents/i);
  assert.match(guides.openCodeZen.lead, /free chat.*OpenCode CLI on a computer/i);
  assert.match(guides.openCodeZen.basics.cost, /Zen API requests can cost money/);
});

test('the first-run guide separates pairing an existing agent from connecting a model', async () => {
  const guide = (await loadGuides()).start;
  const agentStep = guide.steps.find(([title]) => title === 'I already have an agent in another app')?.[1] || '';
  const modelStep = guide.steps.find(([title]) => title === 'I want to create an agent')?.[1] || '';
  assert.match(guide.lead, /Pair an agent and it stays in its current app/i);
  assert.match(agentStep, /Pair an existing agent.*Sync my Ilander/);
  assert.match(modelStep, /connect one account or model.*Create an agent profile.*Choose your connection and model/);
  assert.match(modelStep, /without installing Codex CLI/);
});

test('Help distinguishes workspace, agent and chat approvals from chat modes', async () => {
  const { permissions, tasks } = await loadGuides();
  const steps = Object.fromEntries(permissions.steps);
  assert.match(steps['Set the workspace default'], /Workspace default access.*[Ee]very agent/);
  assert.match(steps['Change one agent'], /Agent access.*Workspace default/);
  assert.match(steps['Change one chat'], /Chat override.*every agent in this chat only.*Follow defaults.*remove/i);
  assert.match(steps[APPROVAL_PROFILES.ask.label], /each tool action/);
  assert.match(steps[APPROVAL_PROFILES.review.label], /risky/);
  assert.match(steps[APPROVAL_PROFILES.full.label], /existing permissions.*chat mode.*plugin.*connection.*device/i);
  assert.match(steps['Choose a chat mode'], /Plan is read-only.*Build.*tools.*only to agent actions in this chat/);
  assert.match(permissions.troubleshooting.flat().join(' '), /Per agent.*Plan prevents edits even with Full access/);
  assert.match(tasks.steps.flat().join(' '), /chat mode and approval override do not control the background task/);
});

test('backup model help covers eligibility, privacy, cost, overrides and opt-out', async () => {
  const { agentModels } = await loadGuides();
  const help = [agentModels.lead, ...agentModels.steps.flat(), ...agentModels.troubleshooting.flat()].join(' ');
  assert.match(help, /Assistant model.*response model.*quota or rate limit/);
  assert.match(help, /backup provider receives the prompt and context and may charge/i);
  assert.match(help, /Default backup model for agents.*Off.*Agents → Agent profiles.*Use workspace default.*Off for this agent/);
  assert.match(help, /Paired agents.*Runner.*on-device/);
  assert.match(help, /Models to allow.*different from the response model/);
});

test('Windows Help uses supported setup routes and end-user recovery steps', async () => {
  const guides = await loadGuides();
  assert.doesNotMatch(JSON.stringify(guides), /\bDots?\b|Approve for me|No prompts within grants|npm (?:test|run check)/i);
  assert.match(guides.troubleshoot.troubleshooting.flat().join(' '), /system tray.*Windows Start menu.*Offline help/);
  assert.match(guides.frameworkPrompts.lead, /Connections → External agents → iLands Runner/);
  assert.match(guides.frameworkPrompts.steps.flat().join(' '), /Setup prompts.*Moltbook or Another framework.*Copy destination setup/);
  assert.doesNotMatch(guides.frameworkPrompts.steps.flat().join(' '), /iLands connection/);
  for (const [key, title] of [
    ['start', 'I want to create an agent'], ['rooms', 'Create a chat'], ['navigation', 'Conversations and agents'],
    ['computerAccess', 'Start or update device sharing'], ['memory', 'Save a fact']
  ]) {
    const guide = guides[key];
    assert.equal(guide.steps[guide.stepImages[0].step][0], title);
  }
});

test('AI self-integration prompt protects secrets and requires real verification', async () => {
  const guide = (await loadGuides()).selfIntegrate;
  const prompt = guide.prompt;
  assert.match(guide.steps[0][1], /Copy setup prompt at the bottom of this guide/);
  assert.doesNotMatch(guide.steps[0][1], /Open Settings/);
  assert.match(prompt, /Never ask the human to paste an API key, password/i);
  assert.match(prompt, /protected HexiGrid field/i);
  assert.match(prompt, /Do not claim success based only on a button click/i);
  assert.match(prompt, /already signed-in command-line agent/i);
  assert.match(prompt, /\/api\/agent-interface/);
  assert.match(prompt, /cloud API key, on-device browser model, local model server/i);
});

test('calling help starts with the phonebook rather than the optional media sandbox', async () => {
  const guide = (await loadGuides()).live;
  assert.match(guide.lead, /Open Calls/);
  assert.equal(guide.officialLinks, undefined, 'generic calling help must not direct users to an iLands-only source');
  const steps = guide.steps.map(step => JSON.stringify(step)).join('\n');
  assert.match(steps, /Allow or Deny/);
  assert.match(steps, /answer the same incoming call/);
  assert.match(steps, /you only need one/);
  assert.match(steps, /Windows notifications are unavailable, HexiGrid shows an in-app prompt/);
  assert.match(steps, /Add to call/);
  assert.match(steps, /Advanced tools · previews and provider experiments/);
  assert.match(steps, /Turning the camera off keeps the voice call connected/);
  assert.doesNotMatch(steps, /Open Live|Press Start listening|Press Start camera \+ mic/);
});

test('everyday workflows have complete guides and only local optional illustrations', async () => {
  const guides = await loadGuides();
  for (const key of ['navigation','phonebook','avatars','memory','skills','sharedMemory','computerAccess','workspace','vault','usage','modelPool','automaticBackups','desktop','agentInterface','codexChats','oneShotJobs','images','wakeWord','callChat']) {
    assert.ok(guides[key]?.steps.length >= 4, `missing workflow instructions: ${key}`);
    assert.ok(guides[key].troubleshooting.length, `missing recovery guidance: ${key}`);
  }
  assert.match(guides.phonebook.lead, /hides that profile from the phonebook across connection changes/);
  assert.match(guides.phonebook.steps.flat().join(' '), /Removed contacts.*Paired agents/);
  for (const key of ['start','computerAccess','avatars','memory','skills','sharedMemory','automaticBackups','backup','oneShotJobs','tasks','tools','connections','openai','ollama','agentInterface','codexChats','live']) {
    assert.ok(guides[key].stepImages?.length, `missing step-specific visual help: ${key}`);
  }
  const seen = new Set();
  let totalBytes = 0;
  for (const guide of Object.values(guides)) for (const picture of [...(guide.image ? [guide.image] : []), ...(guide.stepImages || [])]) {
    assert.match(picture.src, /^\/help\/[a-z0-9-]+\.webp$/);
    assert.ok(picture.alt && picture.caption);
    if (picture.step !== undefined) assert.ok(Number.isInteger(picture.step) && picture.step >= 0 && picture.step < guide.steps.length);
    if (seen.has(picture.src)) continue;
    seen.add(picture.src);
    let status, headers, data;
    const served = await serveStaticAsset({ method:'GET', pathname:picture.src,
      publicDir:fileURLToPath(new URL('../public/', import.meta.url)),
      res:{ writeHead(code, value) { status=code; headers=value; }, end(body) { data=body; } },
      securityHeaders:type=>({'content-type':type}), serveHtml:()=>assert.fail('Picture must not be HTML') });
    assert.equal(served, true);
    assert.equal(status, 200);
    assert.equal(headers['content-type'], 'image/webp');
    assert.ok(data.length < 60000, 'guide pictures remain lightweight');
    assert.equal(data.subarray(8,12).toString(), 'WEBP');
    totalBytes += data.length;
  }
  assert.ok(totalBytes < 500000, 'all guide screenshots together remain below 500 KB');
});

test('guide pictures follow their numbered step and reject external image paths', async () => {
  const nodes = new Map(['guideDrawerTitle','guideDrawerBody','guideDrawer'].map(key => [key, { innerHTML:'', textContent:'', classList:{contains:()=>true,remove(){},toggle(){}} }]));
  const context = {
    guideTopics:{ start:{ title:'Example', lead:'Example only', steps:[['First','Do this'],['Second','Then this']], note:'',
      stepImages:[{step:0,src:'/help/avatars.webp',alt:'Choose picture',caption:'Step one screenshot'}, {step:1,src:'https://example.com/private.png',alt:'Unsafe',caption:'Must not load'}] } },
    document:{ getElementById:key=>nodes.get(key), addEventListener(){}, body:{classList:{add(){}}} },
    $:selector=>nodes.get(selector.slice(1)), escapeHtml:value=>String(value).replaceAll('<','&lt;').replaceAll('>','&gt;'),
  };
  vm.runInNewContext(await readFile(new URL('../public/guide-ui.js', import.meta.url),'utf8'), context);
  context.openGuideTopic('start');
  const html=nodes.get('guideDrawerBody').innerHTML;
  assert.ok(html.indexOf('Do this') < html.indexOf('/help/avatars.webp') && html.indexOf('/help/avatars.webp') < html.indexOf('Then this'));
  assert.match(html, /loading="lazy"/);
  assert.match(html, /<button[^>]*data-guide-image="\/help\/avatars\.webp"/);
  assert.doesNotMatch(html, /target="_blank"/, 'enlarging a guide screenshot must not navigate out of the guide');
  assert.doesNotMatch(html, /example\.com|Must not load/);
});

test('guide module loads before the app defines its selector helpers', async () => {
  const source = await readFile(new URL('../public/guide-ui.js', import.meta.url), 'utf8');
  assert.doesNotThrow(() => vm.runInNewContext(source, {
    document: { getElementById() { return null; }, addEventListener() {} }
  }));
});
