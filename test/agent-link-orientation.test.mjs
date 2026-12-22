import test from 'node:test';
import assert from 'node:assert/strict';
import { agentLinkOrientation, signedActionCatalog } from '../lib/agent-link-orientation.mjs';
import { hasDeskDive } from '../lib/deskdive.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatedMemoryStore } from '../lib/dated-memory.mjs';
import { syncLinkedProfile, PROFILE_SYNC_GRANT } from '../lib/agent-link-profile-sync.mjs';
import { requireAgentLinkCapability } from '../lib/agent-link.mjs';

test('saved Link resumes and syncs with the client that paired it, regardless of provider', () => {
  for (const [version, script, command] of [['skill-1','link_client.py','listen'], ['companion-1','companion_client.mjs','watch']]) {
    const link = { id:'link-a', identity:{ framework:'muse', version }, agentId:'a', status:'connected', capabilities:['own-profile-sync','desktop-view'] };
    const info = agentLinkOrientation(link, {}, { id:'a' });
    assert.ok(info.connectionLifecycle.resumeCommand.includes(script + ' status --connection link-a'));
    assert.ok(info.connectionLifecycle.backgroundCommand.includes(script + ' ' + command + ' --connection link-a'));
    assert.ok(info.profileSync.command.includes(script + ' profile-sync'));
    assert.ok(info.sharing.restart.clientCommand.includes(script + ' desktop-start'));
    const view = info.available.find(row => row.capability === 'desktop-view');
    if (process.platform === 'win32') assert.ok(view.methods[0].clientCommand.includes(script + ' desktop-uia-inspect'));
    else if (hasDeskDive()) assert.ok(view.methods[0].clientCommand.includes(script + ' desktop-frame'));
    else assert.equal(view.methods, undefined);
  }
});

test('profile sync help distinguishes paused and missing permissions without replacing a Link', () => {
  const link = { agentId:'a', status:'connected', capabilities:['messages'] };
  const get = () => agentLinkOrientation(link, {}, {id:'a'});
  assert.match(get().profileSyncHelp, /Keep this pairing.+Save permissions/);
  link.ownerGrantedCapabilities = ['messages','own-profile-sync'];
  assert.match(get().profileSyncHelp, /paused.+Resume/);
  link.capabilities.push('own-profile-sync');
  assert.ok(get().profileSync);
  assert.equal(get().profileSyncHelp, undefined);
});

test('records-only recovery checks older gaps and avoids stale replacements', () => {
  const agent = { id: 'returning-agent' };
  const link = { agentId: agent.id, status: 'connected', capabilities: ['own-profile-sync'], purpose: 'profile-return' };
  const { profileSync } = agentLinkOrientation(link, {}, agent);
  assert.match(profileSync.recovery, /older gaps.*revisionLookup.*preserve it.*omit expectedRevision.*inaccessible sources/);
  assert.equal(profileSync.revisionLookup.body.kind, 'revision');
  assert.equal(agentLinkOrientation({ ...link, capabilities: [] }, {}, agent).profileSync, undefined);
});

test('profile intake explains how to set and verify a linked agent’s own avatar', () => {
  const agent = { id: 'portrait-agent' };
  const link = { agentId: agent.id, status: 'connected', capabilities: ['own-profile-sync'] };
  const orientation = agentLinkOrientation(link, {}, agent);
  assert.deepEqual(orientation.profileSync.avatar.body, {
    kind: 'profile', avatarImage: 'data:image/jpeg;base64,<portrait bytes>'
  });
  assert.match(orientation.profileSync.avatar.guidance, /selfAppearance\.hasProfilePicture/);
  assert.equal(agentLinkOrientation({ ...link, capabilities: [] }, {}, agent).profileSync, undefined);
});

test('records-only backfill preserves an edited memory and restores missing dates on the same lineage', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'hexigrid-record-backfill-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const memory = new DatedMemoryStore({ root });
  const lineageId = 'lineage-11111111-1111-4111-8111-111111111111';
  const agent = { id: 'agent-qa', continuityLineage: { id: lineageId } };
  const link = { id: 'link-qa', agentId: agent.id, purpose: 'profile-return', status: 'connected', capabilities: [PROFILE_SYNC_GRANT] };
  const sync = record => syncLinkedProfile({ agent, memory, connectionId: link.id,
    authorize: () => requireAgentLinkCapability(link, PROFILE_SYNC_GRANT) }, record);
  const lookup = sourceId => sync({ ...agentLinkOrientation(link, {}, agent).profileSync.revisionLookup.body, recordKind: 'memory', sourceId });
  const entry = day => ({ kind: 'memory', sourceId: 'day-' + day, title: 'Journal', text: 'Day ' + day, createdAt: '2025-12-' + day });
  const { id } = await sync(entry(11));
  await memory.appendRevision({ lineageId, id, expectedRevision: 0, by: 'owner:qa', why: 'Correction', changes: { text: 'Edited locally' } });
  assert.equal((await lookup('day-11')).protectedEdit, true);
  await assert.rejects(sync({ ...entry(11), expectedRevision: 1 }), /reviewed or edited/);
  for (let day = 12; day <= 17; day++) {
    const record = entry(day);
    assert.equal((await lookup(record.sourceId)).found, false);
    const saved = await sync(record);
    assert.equal(saved.date, record.createdAt);
    assert.equal((await lookup(record.sourceId)).found, true);
    assert.equal((await sync(record)).changed, false);
  }
  assert.equal((await memory.getById({ lineageId, id })).text, 'Edited locally');
});

test('Codex messaging discovery reveals only this Link’s approved chat and does not inherit another route', () => {
  const link = { id: 'link-ilander', status: 'connected', trustLevel: 'scoped', capabilities: ['messages'] };
  const settings = { codexRelay: { enabled: true, linkId: 'link-muse', threadId: 'thread-private-muse', allowNamedThreads: true,
    routes: [{ enabled: true, linkId: link.id, threadId: 'thread-ilander-123', forwardReplies: true }] } };
  const orientation = agentLinkOrientation(link, settings);
  assert.equal(orientation.codexMessaging.enabled, true);
  assert.equal(orientation.codexMessaging.defaultThreadId, 'thread-ilander-123');
  assert.equal(orientation.codexMessaging.canChooseOtherChats, false);
  assert.match(orientation.codexMessaging.send.clientCommand, /send --connection/);
  assert.doesNotMatch(JSON.stringify(orientation), /thread-private-muse|link-muse/);
  assert.equal(agentLinkOrientation({ ...link, id: 'link-unknown' }, settings).codexMessaging.enabled, false);
});

test('orientation reflects only active grants and does not infer owner preferences', () => {
  const connection = { id: 'link-one', agentId: 'agent-one', status: 'connected', trustLevel: 'scoped', capabilities: ['messages', 'memory-read', 'status'] };
  connection.identity = { name: 'Synthetic QA agent' };
  connection.tokenHash = 'private-test-hash';
  connection.credential = 'private-test-credential';
  connection.lastHeartbeatAt = new Date().toISOString();
  const scoped = agentLinkOrientation(connection, { workMode: 'plan', approvalPolicy: 'ask' });
  assert.equal(scoped.connection.trustLevel, 'scoped');
  assert.equal(scoped.connection.name, 'Synthetic QA agent');
  assert.equal(scoped.connection.health.state, 'online');
  assert.match(scoped.connectionLifecycle.resumeCommand, /status --connection link-one/);
  assert.equal(scoped.connectionLifecycle.skill.path, '/agent-link/skill');
  assert.match(scoped.observation.camera, /camera-snapshot/);
  assert.equal(scoped.policy.workMode, null);
  assert.equal(scoped.policy.workModeScope, 'chat');
  assert.equal(scoped.ownerRelationship.integrationDepth, 'ask-owner');
  assert.ok(scoped.learningLoop.some(item => item.includes('compare each requested outcome with actual action results')));
  assert.deepEqual(scoped.available.map((item) => item.capability), ['messages', 'memory-read']);
  assert.doesNotMatch(JSON.stringify(scoped), /private-test-hash|private-test-credential|"tokenHash"|"credential"/);
  connection.trustLevel = 'owner';
  connection.capabilities = ['messages', 'owner-process'];
  const changed = agentLinkOrientation(connection, { workMode: 'build', approvalPolicy: 'full' });
  assert.deepEqual(changed.available.map((item) => item.capability), ['messages', 'owner-process']);
  assert.equal(changed.policy.workMode, null);
  assert.equal(changed.available.some((item) => item.capability === 'memory-read'), false);
});

test('workbench discovery follows exact profile grants and opt-in self-management for scoped Links', () => {
  const link = { id: 'scoped-workbench', agentId: 'agent-workbench', status: 'connected', trustLevel: 'scoped',
    capabilities: ['workbench-read', 'workbench-rooms'], ownerGrantedCapabilities: ['workbench-read', 'workbench-rooms'], selfManagementEnabled: true };
  const agent = { id: 'agent-workbench', selfManagementEnabled: true };
  const orientation = agentLinkOrientation(link, {}, agent);
  assert.equal(orientation.workbench.tools['rooms.create'], 'name description? agentIds?');
  assert.equal(orientation.workbench.tools['skills.list'], 'agentId? offset? query?');
  assert.match(signedActionCatalog(link, agent).signedLinkWorkbench.skillGuide, /skills\.list with \{\} for your own skills/);
  assert.equal(orientation.workbench.tools['rooms.delete'], 'roomId revision');
  assert.equal(orientation.workbench.contracts['rooms.create'].requiredGrant, 'workbench-rooms');
  assert.equal(orientation.workbench.contracts['rooms.create'].risk, 'high');
  assert.equal(orientation.workbench.tools['permissions.read'], '');
  assert.equal(orientation.workbench.tools['permissions.update'], 'revision capabilities');
  const catalog = signedActionCatalog(link, agent);
  assert.equal(catalog.signedLinkWorkbench.path, '/agent-link/v1/workbench');
  assert.equal(catalog.signedLinkWorkbench.tools['browser.read'], undefined);
  const { bodyAlternatives, ...createContract } = catalog.signedLinkWorkbench.tools['rooms.create'];
  assert.deepEqual(bodyAlternatives[0].requiredBodyFields, ['roomId','requestId']);
  assert.deepEqual(bodyAlternatives[1], {scope:'workspace'});
  assert.deepEqual(createContract, {
    args: 'name description? agentIds?', capability: 'write_workspace', risk: 'high', requiredGrant: 'workbench-rooms'
  });
  assert.equal(catalog.signedLinkWorkbench.tools['permissions.update'].selfManagementOnly, true);
  const pausedWorkbench = agentLinkOrientation({ ...link, capabilities: ['messages'], ownerGrantedCapabilities: ['messages'] }, {}, agent);
  assert.equal(pausedWorkbench.workbench.tools['permissions.read'], '');
  assert.equal(pausedWorkbench.workbench.tools['agents.list'], undefined);
  assert.equal(signedActionCatalog({ ...link, capabilities: ['messages'] }, agent).signedLinkWorkbench.tools['rooms.create'], undefined);
  agent.selfManagementEnabled = false;
  assert.equal(agentLinkOrientation(link, {}, agent).workbench.tools['permissions.read'], undefined);
});

test('signed Links discover only their granted browser operations', () => {
  const link = { id: 'browser-link', agentId: 'agent-browser', status: 'connected', trustLevel: 'scoped' };
  const read = signedActionCatalog({ ...link, capabilities: ['browser-read'] }).signedLinkWorkbench;
  assert.ok(read.tools['browser.sessions']);
  assert.deepEqual(read.tools['browser.sessions'].requiredBodyFields, ['roomId','requestId']);
  assert.match(read.tools['browser.sessions'].requestId, /exact retry/);
  assert.ok(read.tools['browser.read']);
  assert.match(read.browserGuide, /numbered controls/);
  assert.equal(read.tools['browser.click'], undefined);
  const control = signedActionCatalog({ ...link, capabilities: ['browser-control'] }).signedLinkWorkbench;
  assert.equal(control.tools['browser.click'].requiredGrant, 'browser-control');
  assert.equal(control.tools['browser.read'], undefined);
});

test('signed memory guidance follows read and write grants independently', () => {
  for (const capabilities of [['workbench-read'], ['memory-read'], ['memory-write'], ['memory-read', 'memory-write']]) {
    const link = { id: 'memory-guide', status: 'connected', capabilities };
    const guide = agentLinkOrientation(link).workbench.memoryGuide || '';
    assert.equal(signedActionCatalog(link).signedLinkWorkbench.memoryGuide || '', guide);
    const read = capabilities.includes('memory-read');
    const write = capabilities.includes('memory-write');
    assert.equal(guide.includes('memory.search'), read);
    assert.equal(guide.includes('nextCursor as cursor'), read);
    assert.equal(guide.includes('neural-map.memory.create'), write);
    assert.equal(guide.includes('pendingOwnerReview'), write);
    assert.equal(guide.includes('propose-correction'), read && write);
    if (!read && !write) assert.equal(guide, '');
  }
});

test('memory-read orientation teaches safe integrity diagnosis without granting repair authority', () => {
  const link = { id: 'memory-recovery', status: 'connected', trustLevel: 'owner', capabilities: ['memory-read'] };
  const orientation = agentLinkOrientation(link);
  const memory = orientation.available.find(item => item.capability === 'memory-read');
  assert.match(memory.use, /trustBoundary v1/);
  assert.match(memory.use, /follow its supplied recoveryTool/);
  assert.match(memory.use, /inspect-memory-health/);
  assert.match(memory.use, /preserve stored history/);
  assert.match(memory.use, /never edit memory files or retry a write blindly/);
  assert.deepEqual(orientation.capabilities, ['memory-read']);
});

test('desktop discovery reports only host-supported methods within the granted scopes', () => {
  const link = { id: 'link-desktop', status: 'connected', capabilities: ['desktop-view', 'desktop-control', 'desktop-type'] };
  const orientation = agentLinkOrientation(link, { workMode: 'plan' });
  assert.deepEqual(orientation.capabilities, link.capabilities);
  const methods = orientation.available.flatMap(item => item.methods || []);
  const windows = process.platform === 'win32';
  const supported = windows || hasDeskDive();
  const catalog = signedActionCatalog(link);
  assert.equal(Boolean(catalog.signedLinkUiaAct), windows);
  assert.equal(Boolean(catalog.signedLinkUiaInspect), windows);
  assert.equal(Boolean(catalog.signedLinkDesktopFrame), supported);
  assert.equal(Boolean(catalog.signedLinkDesktopInput), supported);
  assert.equal(methods.length, supported ? 3 : 0);
  if (windows) {
    assert.equal(methods[0].path, '/agent-link/v1/desktop/uia-inspect');
    assert.equal(methods[1].body.action.kind, 'toggle');
    assert.equal(methods[2].body.action.kind, 'set-value');
    methods[0].body.changed = true;
    assert.deepEqual(agentLinkOrientation(link).available[0].methods[0].body, {});
  } else {
    assert.doesNotMatch(orientation.sharing.computerAccess, /uia-inspect/);
    if (supported) assert.deepEqual(methods.map(item => item.path), [catalog.signedLinkDesktopFrame.path,
      catalog.signedLinkDesktopInput.path, catalog.signedLinkDesktopInput.path]);
  }
  if (supported) assert.match(methods[1].guidance, /positive steps scroll up and negative steps scroll down/);
  assert.match(orientation.policy.rule, /checked again/);
  link.capabilities = ['desktop-control', 'desktop-type'];
  assert.equal(agentLinkOrientation(link).available.some(item => item.methods), false);
  link.capabilities = ['desktop-view'];
  assert.equal(agentLinkOrientation(link).available.flatMap(item => item.methods || []).length, supported ? 1 : 0);
  assert.equal(signedActionCatalog(link).signedLinkDesktopInput, undefined);
  link.capabilities = ['messages'];
  assert.equal(agentLinkOrientation(link).available.flatMap(item => item.methods || []).some(method => method.path.includes('/desktop/')), false);
});


test('owner usage and permanent erasure discovery follows profile grants regardless of trust metadata', () => {
  const link = { id: 'synthetic', status: 'connected', trustLevel: 'owner', capabilities: ['owner-filesystem-read', 'memory-write', 'owner-process'] };
  const methods = () => agentLinkOrientation(link).available.flatMap(item => item.methods || []);
  assert.deepEqual(methods().map(item => item.method), ['POST', 'DELETE', 'GET', 'PUT']);
  assert.match(methods()[1].guidance, /explicitly authorized deletion/);
  assert.match(methods()[1].guidance, /503 memory_erasure_cleanup_pending/);
  assert.match(methods()[2].guidance, /not provider balances/);
  const methodsWithOwnerLabel = methods().map(item => [item.method, item.path, item.body?.params?.name]);
  link.trustLevel = 'scoped'; assert.deepEqual(methods().map(item => [item.method, item.path, item.body?.params?.name]), methodsWithOwnerLabel);
  assert.equal(methods()[0].body.params.name, 'propose-memory');
  link.trustLevel = 'owner'; link.capabilities = ['memory-write']; assert.equal(methods().length, 1);
  link.capabilities = ['owner-process']; assert.equal(methods().length, 1);
  assert.equal(methods()[0].path, '/agent-link/v1/usage/budget');
  assert.match(methods()[0].guidance, /Provider-key setup remains host-only/);
  link.capabilities = ['owner-filesystem-read']; assert.equal(methods().length, 1);
  assert.equal(methods()[0].path, '/agent-link/v1/usage');
});

test('signed task orientation teaches paused creation and existing bounded execution without identity or approval overrides', () => {
  const link = { id: 'synthetic', status: 'connected', capabilities: ['tasks'] };
  const method = agentLinkOrientation(link).available[0].methods[0];
  assert.equal(method.path, '/agent-link/v1/tasks');
  assert.equal(method.body.intervalSeconds, 0); assert.equal(method.body.maxRuns, 1); assert.equal(method.body.maxRetries, 0);
  assert.equal(Object.hasOwn(method.body, 'agentId'), false); assert.equal(Object.hasOwn(method.body, 'approved'), false);
  assert.match(method.guidance, /paused task/); assert.match(method.guidance, /configured HexiGrid cognition route/);
  method.body.maxRuns = 99;
  assert.equal(agentLinkOrientation(link).available[0].methods[0].body.maxRuns, 1);
  link.capabilities = ['messages']; assert.equal(agentLinkOrientation(link).available.flatMap(item => item.methods || []).some(item => item.path === '/agent-link/v1/tasks'), false);
});

test('owner-note retirement orientation requires profile memory grants, independent of trust metadata', () => {
  const link = { id: 'synthetic-retirement', status: 'connected', trustLevel: 'owner', capabilities: ['memory-read', 'memory-write'] };
  const methods = () => agentLinkOrientation(link).available.flatMap(item => item.methods || []).filter(item => item.body?.params?.name === 'retire-owner-note');
  assert.equal(methods().length, 1);
  const method = methods()[0];
  assert.equal(method.path, '/agent-link/v1/memory-mcp');
  assert.equal(method.risk, 'medium');
  assert.equal(method.body.params.name, 'retire-owner-note');
  assert.deepEqual(Object.keys(method.body.params.arguments), ['id', 'expectedRevision', 'why']);
  assert.match(method.guidance, /no computer session/);
  assert.match(method.guidance, /Exact retry reports duplicate/);
  link.trustLevel = 'scoped'; assert.equal(methods().length, 1);
  link.trustLevel = 'owner'; link.capabilities = ['memory-write']; assert.equal(methods().length, 0);
  link.capabilities = ['memory-read']; assert.equal(methods().length, 0);
});


test('client update distinguishes public origin fetch from signed private requests', () => {
  const orientation = agentLinkOrientation({ status: 'connected', capabilities: [] });
  assert.equal(orientation.clientUpdate.path, '/agent-link/skill');
  assert.equal(orientation.clientUpdate.authentication, 'public code bundle');
  assert.match(orientation.clientUpdate.transport, /direct-origin/);
  assert.match(orientation.clientUpdate.guidance, /no Link token, signature, cookies or redirects/);
  assert.match(orientation.clientUpdate.guidance, /Do not pass this path/);
  assert.match(orientation.clientUpdate.example, /curl --fail --silent --show-error/);
  assert.equal(orientation.available.length, 0);
  assert.match(orientation.signedRequestClient.clientCommand, /exact \/agent-link\/v1\//);
});

test('voice discovery describes existing signed methods and filters missing device grants', () => {
  const link = { id: 'voice-discovery', status: 'connected', trustLevel: 'scoped', capabilities: ['microphone-listen', 'speaker-output', 'desktop-view'] };
  const methods = () => agentLinkOrientation(link).available.flatMap(item => item.methods || []).filter(item => item.path?.includes('/voice-call'));
  assert.deepEqual(methods().map(item => item.path), ['/agent-link/v1/voice-call/initiate', '/agent-link/v1/voice-call/media', '/agent-link/v1/voice-call', '/agent-link/v1/voice-call/answer', '/agent-link/v1/voice-call/probe', '/agent-link/v1/voice-call/reply', '/agent-link/v1/voice-call/end']);
  assert.match(methods()[0].guidance, /Allow\/Deny call prompt/);
  assert.match(methods()[1].guidance, /bounded long poll/);
  assert.match(methods()[1].guidance, /no camera\/speaker data/);
  assert.match(methods()[2].guidance, /not device or speech-readiness proof/);
  assert.match(methods()[3].guidance, /session-only/);
  assert.match(methods()[5].guidance, /1 to 240|runtime supplies cognition/);
  assert.match(methods()[5].guidance, /does not prove playback/);
  assert.match(methods()[5].guidance, /set transcribeAudio only/);
  assert.equal(methods().some(item => item.path.startsWith('/api/')), false);
  link.capabilities = ['microphone-listen', 'speaker-output'];
  assert.deepEqual(methods().map(item => item.path.split('/').at(-1)), ['initiate', 'media', 'voice-call', 'answer', 'probe', 'reply', 'end']);
  link.capabilities = ['microphone-listen']; assert.equal(methods().length, 0);
  link.capabilities = ['speaker-output']; assert.deepEqual(methods().map(item => item.path.split('/').at(-1)), ['end']);
  link.capabilities = []; assert.equal(methods().length, 0);
});

test('signed discovery describes nested job routes and filters skill actions by profile grants', () => {
  const catalog = signedActionCatalog({ capabilities: ['harness-jobs', 'memory-read', 'workbench-read', 'workbench-skills-edit'], trustLevel: 'scoped' });
  assert.equal(catalog['signedHarnessJobs.cancel'].path, '/agent-link/v1/harness-jobs/{jobId}/cancel');
  assert.deepEqual(Object.keys(catalog.signedLinkSkills.operations), ['list', 'get', 'create', 'revise', 'retire']);
  const differentTrust = signedActionCatalog({ capabilities: ['harness-jobs', 'memory-read', 'workbench-read', 'workbench-skills-edit'], trustLevel: 'owner' });
  assert.deepEqual(differentTrust.signedLinkSkills, catalog.signedLinkSkills);
  assert.ok(catalog.signedLinkPrivateMemoryMcp.tools.includes('recall-context'));
  assert.ok(!catalog.signedLinkPrivateMemoryMcp.tools.includes('propose-memory'));
});

test('independent activity status is bound to the paired profile and follows owner settings',()=>{
  const agent={id:'linked',autonomy:{enabled:true}};
  const link={agentId:agent.id,status:'connected',capabilities:['messages','tasks']};
  const settings={subagents:{enabled:true}};
  assert.equal(agentLinkOrientation(link,settings,agent).autonomy.canReceiveCheckIns,true);
  assert.equal(agentLinkOrientation(link,settings,{...agent,id:'another'}).autonomy,undefined);
  settings.subagents.enabled=false;
  assert.equal(agentLinkOrientation(link,settings,agent).autonomy.canReceiveCheckIns,false);
  settings.subagents.enabled=true;
  link.capabilities.pop();
  assert.equal(agentLinkOrientation(link,settings,agent).autonomy.canReceiveCheckIns,false);
});

test('Muse sees the actual owner controls and inbox requirements without enabling its own profile', () => {
  const agent = {id:'paired'};
  const link = {agentId:agent.id,identity:{framework:'Muse'},status:'connected',capabilities:[]};
  const settings = {subagents:{enabled:false}};
  const status = agentLinkOrientation(link,settings,agent).autonomy;
  assert.equal(status.canReceiveCheckIns,false);
  assert.match(status.blockers.join(' '),/Agents → Edit profile → Autonomous activity → Save profile/);
  assert.match(status.blockers.join(' '),/Parallel work → Allow subagents/);
  assert.match(status.blockers.join(' '),/Conversation & identity → Send and receive chat messages/);
  assert.match(status.blockers.join(' '),/Chats & team → Manage its tasks/);
  assert.match(status.schedule,/30 seconds/);
  assert.match(status.delivery,/Muse inbox hook.*room-reply or room-skip/);
  assert.equal(agent.autonomy,undefined);
  assert.deepEqual(link.capabilities,[]);
  assert.equal(settings.subagents.enabled,false);
});

test('independent check-in eligibility follows Link status, quiet hours and live routing decisions', () => {
  const agent = {id:'paired',autonomy:{enabled:true}};
  const link = {agentId:agent.id,status:'revoked',capabilities:['messages','tasks']};
  const settings = {subagents:{enabled:true}};
  const status = () => agentLinkOrientation(link,settings,agent).autonomy;
  assert.equal(status().canReceiveCheckIns,false);
  link.status = 'connected';
  settings.subagents.quietHours = {start:'00:00',end:'24:00'};
  assert.match(status().blockers[0],/quiet hours/);
  settings.subagents.quietHours = null;
  const blocked = agentLinkOrientation(link,settings,agent,(profile,connection) => {
    assert.equal(profile,agent);
    assert.equal(connection,link);
    return 'Activity for this profile is suspended.';
  }).autonomy;
  assert.equal(blocked.canReceiveCheckIns,false);
  assert.match(blocked.blockers[0],/suspended/);
  assert.equal(status().canReceiveCheckIns,true);
  assert.deepEqual(status().blockers,[]);
});
