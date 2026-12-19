import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import '../public/browser-crypto.js';
import '../public/model-cost-policy.js';
import { applyGoogleWorkspaceRecordChanges, googleWorkspaceRecordChanges, mergeGoogleWorkspaceRecords, openGoogleWorkspaceRecords,
  projectGoogleWorkspaceRecords, sealGoogleWorkspaceRecords } from '../public/google-workspace-backup.mjs';

const source = await readFile(new URL('../public/standalone-runtime.js', import.meta.url), 'utf8');
const createdAt = '2026-12-03T00:00:00.000Z';
const model = 'provider:fixture-provider:fixture-model';
const parent = { id: 'msg-owner', role: 'user', author: 'You', content: 'Saved question', createdAt };
const ids = ['agent-first', 'agent-uncertain', 'agent-last'];
const initial = () => ({ settings: { approvalPolicy: 'full', workMode: 'converse', modelPolicy: 'all-models' }, usage: [], receipts: [], activity: [], memories: [],
  agents: ids.map(id => ({ id, name: id, model, transport: 'browser' })),
  providers: [{ id: 'fixture-provider', modelIds: ['fixture-model'], baseUrl: 'https://fixture.example/v1', kind: 'browser-cloud' }],
  rooms: [{ id: 'room-fixture', agentIds: ids, messages: [parent], name: 'QA conversation', createdAt }] });

test('standalone Agent Records returns the saved history after workspace unlock', async () => {
  const storage = { state: initial() };
  storage.state.receipts = Array.from({ length: 120 }, (_, index) => ({ id: `receipt-${index}`, agentId: ids[0], action: 'room:reply', createdAt }));
  const request = runRuntime(storage, () => assert.fail('Reading Agent Records must not contact a provider'), true);
  await assert.rejects(request('/api/agent-action-records'), /unlock|sign in/i);
  await request('/api/auth/workspace', { method: 'POST', body: '{}' });
  await request('/api/auth/pin', { method: 'POST', body: '{"pin":"0123"}' });
  const { receipts } = await request('/api/agent-action-records');
  assert.equal(receipts.length, 120);
  assert.equal(receipts.at(-1).id, 'receipt-119');
});

function runRuntime(storage, complete, google = false) {
  const subject = 'fixture-google-owner';
  const preferences = new Map();
  let unlocked = !google;
  const window = { HexiGridBrowserVault: { read: () => {
    if (!unlocked) throw new Error('Unlock this browser first.');
    return structuredClone(storage.state);
  }, write: async state => { storage.state = structuredClone(state); },
    status: async () => ({ configured: true, unlocked, pinProtected: true }), selectWorkspace: async () => {}, hasLocalWorkspace: async () => false,
    unlock: async () => { unlocked = true; }, writeProjection: async (project, authorize) => {
      const current = structuredClone(storage.state);
      authorize(current);
      storage.state = structuredClone(project(current));
    } },
    HexiGridBrowserProviders: { complete, usageBudgetFeedback: () => ({ limit: null }), estimateTextTokens: () => 1 } };
  if (google) Object.assign(window, { HexiGridGoogle: { native: true, current: () => ({ uid: subject }), workspaceKey: async () => 'synthetic-workspace-key' },
    HexiGridPreferences: { getItem: key => preferences.get(key), setItem: (key, value) => preferences.set(key, value) } });
  window.HexiGridModelCostPolicy = globalThis.HexiGridModelCostPolicy;
  const moduleSource = source.replace(/import\('\/(google-workspace-backup|workspace-media|workspace-agent-files|workspace-folder-review|workspace-reply-transfer|room-discussion)\.mjs'\)/g,
    (_, name) => `import('${new URL(`../public/${name}.mjs`, import.meta.url).href}')`);
  vm.runInNewContext(moduleSource, { window, URL, crypto, structuredClone, AbortController, AbortSignal, TextEncoder, location: { origin: 'https://fixture.example' } },
    { importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER });
  return window.HexiGridStandalone.request;
}

test('standalone reassigns profiles to the same authorized account without keeping a desktop pool pin', async () => {
  const state = initial();
  state.providers[0].enabled = true;
  state.agents[0] = { ...state.agents[0], model: 'harness:codex:model:test', codexPoolAccountId: 'old-pool',
    codexPoolWorkspaceRef: 'old-workspace', modelReasoningEffort: 'high', instructions: 'Keep my task history',
    bindings: { cognition: { model: 'harness:codex:model:test' }, tools: { tool: true } } };
  state.agents[1].model = 'harness:codex:model:test';
  const storage = { state };
  const request = runRuntime(storage, () => assert.fail('Assigning a model does not call it'));
  const setModel = (agentId, modelId) => request(`/api/agents/${agentId}`, { method: 'PATCH', body: JSON.stringify({ model: modelId }) });
  await setModel(ids[0], model);
  await setModel(ids[1], model);
  const saved = storage.state.agents[0];
  assert.equal(saved.model, model);
  assert.equal(storage.state.agents[1].model, model);
  assert.equal(saved.codexPoolAccountId, '');
  assert.equal(saved.codexPoolWorkspaceRef, '');
  assert.equal(saved.modelReasoningEffort, '');
  assert.equal(saved.bindings.cognition.model, model);
  assert.equal(saved.bindings.tools.tool, true);
  assert.equal(saved.instructions, 'Keep my task history');
  assert.equal(storage.state.rooms[0].messages[0].id, parent.id);
  await assert.rejects(setModel(ids[0], 'provider:fixture-provider:missing'), /selected model is unavailable/);
});

async function disconnectedWorkspace(t, transport = 'agent-link') {
  const state = initial();
  Object.assign(state.providers[0], { enabled: true, name: 'QA model', apiStyle: 'openai-chat' });
  if (transport === 'ilands-link') {
    Object.assign(state.providers[0], { kind: 'browser-webllm', local: true, baseUrl: 'browser://webllm', apiStyle: 'browser-webllm' });
    state.settings.modelPolicy = 'free-only';
  }
  Object.assign(state.agents[0], { transport, model: '', createdAt, continuityLineage: { id: 'lineage-origin' },
    instructions: 'Keep these instructions', autonomy: { enabled: true, allowMetered: true, allowWakeEmail: true },
    ilandsChatEmail: true, ilandsChatEmailSender: 'fixture@example.test', dotWake: { enabled: true },
    bindings: { tools: { saved: true } } });
  state.tasks = [{ agentId: ids[0], status: 'running' }, { agentId: ids[1], status: 'running' }];
  state.agentLinks = [{ id: 'link-fixture', agentId: ids[0], tokenHash: 'A'.repeat(43), status: 'connected',
    identity: { name: 'QA paired agent', framework: 'ilands' }, capabilities: ['messages'],
    selfManagementEnabled: false, connectedAt: createdAt }];
  const context = vm.createContext({ URL, crypto, structuredClone, TextEncoder, TextDecoder, atob, btoa,
    location: { origin: 'https://fixture.example' }, HexiGridModelCostPolicy: globalThis.HexiGridModelCostPolicy });
  context.window = context;
  for (const file of ['browser-crypto.js', 'browser-vault.js']) {
    vm.runInContext(await readFile(new URL('../public/' + file, import.meta.url), 'utf8'), context);
  }
  vm.runInContext(source, context);
  const vault = context.HexiGridBrowserVault;
  await vault.selectWorkspace('temporary');
  t.after(async () => { vault.lock(); assert.equal((await vault.status()).configured, false); });
  await vault.setup('public-disposable-QA-fixture-only', state);
  const change = overrides => context.HexiGridStandalone.request('/api/agents/' + ids[0] + '/continue-independently', {
    method: 'POST', body: JSON.stringify({ model, disconnected: true, reviewedProfileAt: createdAt,
      approved: true, acceptPartialSync: true, ...overrides }) });
  return { vault, change };
}

test('standalone keeps the original profile after synced Link revocation or deletion until the owner chooses a model', async t => {
  for (const transport of ['agent-link', 'ilands-link']) {
    const { vault, change } = await disconnectedWorkspace(t, transport);
    const state = vault.read();
    await assert.rejects(change(), /Disconnect the Link on its host/);
    const key = 'agent-link:link-fixture';
    const before = projectGoogleWorkspaceRecords(state)[key];
    const after = transport === 'agent-link' ? { ...before, status: 'revoked', revokedAt: createdAt } : null;
    applyGoogleWorkspaceRecordChanges(state, [{ key, before, after }]);
    assert.equal(state.agents[0].transport, transport);
    assert.equal(state.agents[0].model, '');
    state.agentLinks.push({ id: 'return-only', agentId: ids[0], purpose: 'profile-return', status: 'connected' });
    await vault.write(state);
    const result = await change();
    const reopened = await vault.unlock('public-disposable-QA-fixture-only');
    const saved = reopened.agents[0];
    assert.equal(result.connection, null);
    assert.equal(result.agent.id, ids[0]);
    assert.equal(saved.transport, 'browser');
    assert.equal(saved.status, 'local_ready');
    assert.equal(saved.bindings.cognition.model, model);
    assert.deepEqual(saved.bindings.tools, { saved: true });
    assert.equal(saved.instructions, 'Keep these instructions');
    assert.equal(saved.continuityLineage.id, 'lineage-origin');
    assert.equal(saved.ilandsChatEmail, false);
    assert.equal(saved.dotWake, null);
    assert.equal(saved.autonomy.enabled, false);
    assert.deepEqual(reopened.tasks.map(task => task.status), ['paused', 'running']);
    assert.deepEqual(reopened.rooms, state.rooms);
    assert.deepEqual(reopened.agentLinks, state.agentLinks);
    assert.equal(reopened.receipts[0].action, 'agent:continue-independently');
    const route = projectGoogleWorkspaceRecords(reopened)['provider-route:' + ids[0]];
    assert.equal(route?.model, transport === 'agent-link' ? model : undefined);
    await assert.rejects(change(), /profile changed/);
  }
});

test('standalone continuation rechecks review, policy, credential, restore state and concurrent pairing at the write boundary', async t => {
  const { vault, change } = await disconnectedWorkspace(t);
  const state = vault.read();
  const link = state.agentLinks[0];
  Object.assign(link, { status: 'revoked', restoreLinkSyncPending: true });
  await vault.write(state);
  await assert.rejects(change(), /Finish restoring/);
  delete link.restoreLinkSyncPending;
  await vault.write(state);
  for (const body of [{ approved: false }, { acceptPartialSync: false }, { reviewedProfileAt: 'old' },
    { linkId: link.id }, { disconnected: false }, { model: 'harness:codex:default' }, { model: '' },
    { codexPoolAccountId: 'unrelated' }, { modelReasoningEffort: 2 }]) {
    await assert.rejects(change(body), error => [400, 409].includes(error.status));
  }
  state.settings.modelPolicy = 'free-only';
  await vault.write(state);
  await assert.rejects(change(), /model is unavailable/);
  state.settings.modelPolicy = 'all-models';
  state.providers[0].credentialRef = 'missing';
  await vault.write(state);
  await assert.rejects(change(), /model is unavailable/);
  delete state.providers[0].credentialRef;
  await vault.write(state);
  const changing = change();
  link.status = 'connected';
  await Promise.all([vault.write(state), assert.rejects(changing, /Disconnect the Link on its host/)]);
  const saved = vault.read();
  assert.equal(saved.agents[0].model, '');
  assert.deepEqual(saved.receipts, []);
  assert.equal(saved.tasks[0].status, 'running');
  link.status = 'stale';
  await vault.write(state);
  assert.equal((await change()).agent.model, model);
});

test('a phone finishes its in-flight reply and releases only the remaining responders to the requested desktop', async () => {
  const storage = { state: initial() };
  storage.state.workspaceAgentProfileSync = { subject: 'fixture-google-owner' };
  const firstStarted = Promise.withResolvers();
  const finishFirst = Promise.withResolvers();
  let dispatches = 0;
  const request = runRuntime(storage, async () => {
    dispatches++;
    if (dispatches !== 1) assert.fail('A released responder must not run on the phone');
    firstStarted.resolve();
    await finishFirst.promise;
    return { content: 'Finished phone step.', inputTokens: 2, outputTokens: 1 };
  }, true);
  const post = (path, body) => request(path, { method: 'POST', body: JSON.stringify(body) });
  await post('/api/auth/workspace', {});
  await post('/api/auth/pin', { pin: '0123' });
  const active = post('/api/rooms/room-fixture/messages', { requestId: 'fixture-phone-turn', checkpoint: true,
    includeUserMessage: false, parentMessageId: parent.id });
  active.catch(error => firstStarted.reject(error));
  await firstStarted.promise;
  const progress = projectGoogleWorkspaceRecords(storage.state)['reply-progress:room-fixture'];
  assert.equal(progress.canTransfer, true);
  const requestKey = 'reply-transfer-request:room-fixture';
  const transfer = { requestId: progress.requestId, controlId: progress.controlId, controlVersion: progress.controlVersion,
    transferId: 'fixture-desktop-target', requestedAt: new Date().toISOString() };
  await request('/api/workspace-sync/records', { method: 'PUT', body: JSON.stringify({
    expectedFileId: null, fileId: 'fixture-transfer-request-id', changes: [{ key: requestKey, before: null, after: transfer }]
  }) });
  assert.equal(storage.state.rooms[0].replyChain.status, 'running');
  finishFirst.resolve();
  assert.equal((await active).transferred, true);
  const records = projectGoogleWorkspaceRecords(storage.state);
  const released = records['reply-transfer:room-fixture'];
  assert.equal(dispatches, 1);
  assert.equal(records['reply-progress:room-fixture'].status, 'transferred');
  assert.deepEqual(released.request, transfer);
  assert.deepEqual(released.steps, ids.slice(1).map(agentId => ({ agentId, model })));
  assert.deepEqual(storage.state.rooms[0].messages.map(message => message.content), [parent.content, 'Finished phone step.']);
  await assert.rejects(post('/api/rooms/room-fixture/resume', { requestId: progress.requestId, choice: 'retry' }), /no longer be resumed/);
  await assert.rejects(post('/api/rooms/room-fixture/messages/user', { content: 'Early follow-up' }), /ready for the requested device/);
  const progressKey = 'reply-progress:room-fixture';
  const desktopProgress = { ...records[progressKey], status: 'running', canTransfer: undefined,
    controlId: 'fixture-new-owner', controlVersion: 2, currentAgentId: ids[1] };
  delete desktopProgress.canTransfer;
  const projected = mergeGoogleWorkspaceRecords({ base: records, local: records, remote: { ...records, [progressKey]: desktopProgress } });
  assert.equal(projected.records[progressKey].controlId, 'fixture-new-owner');
  await request('/api/workspace-sync/records', { method: 'PUT', body: JSON.stringify({
    expectedFileId: 'fixture-transfer-request-id', fileId: 'fixture-desktop-progress',
    changes: [{ key: progressKey, before: records[progressKey], after: desktopProgress }]
  }) });
  assert.equal(projectGoogleWorkspaceRecords(storage.state)[progressKey].controlVersion, 2);
  await assert.rejects(post('/api/rooms/room-fixture/messages/user', { content: 'Early follow-up' }), /still replying on another device/);
});

test('Android takes over a Windows discussion at its next responder with the same context and account', async () => {
  const storage = { state: initial() };
  storage.state.workspaceAgentProfileSync = { subject: 'fixture-google-owner' };
  const room = storage.state.rooms[0];
  room.agentIds = ids.slice(0, 2);
  const progress = { requestId: 'desktop-turn', ownerMessageId: parent.id, createdAt, index: 0, status: 'running',
    currentAgentId: ids[0], controlId: 'desktop-attempt', controlVersion: 1, canTransfer: true };
  room.syncedReplyProgress = progress;
  const expectedReplies = ['A new detail. [AGREE]', 'I agree now. [AGREE]', 'Resolved. [AGREE]'];
  const received = [];
  const finish = Promise.withResolvers();
  const began = Promise.withResolvers();
  const request = runRuntime(storage, async (provider, secret, requestedModel, messages) => {
    assert.equal(provider.id, 'fixture-provider');
    assert.equal(requestedModel, 'fixture-model');
    assert.ok(messages.some(item => item.role === 'system' && item.content.includes('[CONTINUE]')));
    assert.ok(messages.some(item => item.content === 'Finished desktop step.'));
    received.push(messages[0].content.match(/^You are ([^.]*)/)[1]);
    if (received.length === 1) { began.resolve(); await finish.promise; }
    return { content: expectedReplies.shift(), inputTokens: 4, outputTokens: 2 };
  }, true);
  const post = (path, body) => request(path, { method: 'POST', body: JSON.stringify(body) });
  await post('/api/auth/workspace', {});
  await post('/api/auth/pin', { pin: '0123' });
  const route = '/api/rooms/room-fixture/reply-transfer';
  const queued = await post(route, { action: 'request', requestId: progress.requestId, controlId: progress.controlId, controlVersion: 1 });
  const intent = queued.room.syncedReplyTransferRequest;
  const continued = { action: 'continue', transferId: intent.transferId };
  await assert.rejects(post(route, continued), /No saved reply/);
  const anchor = { id: 'desktop-reply', role: 'agent', agentId: ids[0], author: 'First', createdAt: new Date().toISOString(),
    parentMessageId: parent.id, turnRequestId: progress.requestId, content: 'Finished desktop step.' };
  const recordsPath = '/api/workspace-sync/records';
  const steps = room.agentIds.map(agentId => ({ agentId, model }));
  const offer = { request: intent, ownerMessageId: parent.id, anchorMessageId: anchor.id,
    memoryProjectId: null, createdAt, releasedAt: new Date().toISOString(), index: 1, steps: steps.slice(1),
    discussion: { participants: steps, round: 1, failedAgentIds: [], followUpRequested: true } };
  const subject = 'fixture-google-owner', key = '8'.repeat(64);
  const recordKey = `reply-transfer:${room.id}`;
  const envelope = await sealGoogleWorkspaceRecords({ subject, baseFileId: 'fixture-desktop-base', records: { [recordKey]: offer } }, key);
  assert.equal(envelope.purpose, 'google-workspace-records-v19');
  const opened = await openGoogleWorkspaceRecords({ subject, envelope }, key);
  assert.deepEqual(opened.records[recordKey], offer);
  await request(recordsPath, { method: 'PUT', body: JSON.stringify({ expectedFileId: null, fileId: 'fixture-host-release', changes: [
    { key: `message:${room.id}:${anchor.id}`, before: null, after: anchor },
    { key: `reply-progress:${room.id}`, before: progress, after: { ...progress, index: 1, status: 'transferred', currentAgentId: null } },
    { key: recordKey, before: null, after: opened.records[recordKey] }
  ] }) });
  const active = post(route, continued);
  await Promise.race([began.promise, active.then(() => assert.fail('The first transferred responder did not dispatch'))]);
  await assert.rejects(post(route, continued), /already replying/);
  finish.resolve();
  const saved = (await active).room;
  assert.deepEqual(received, [ids[1], ...ids.slice(0, 2)]);
  assert.equal(saved.replyChain.requestId, progress.requestId);
  assert.equal(saved.replyChain.controlVersion, 2);
  assert.equal(saved.replyChain.status, 'completed');
  assert.equal(saved.replyChain.discussionRound, 2);
  assert.equal(saved.messages.filter(item => item.role === 'user').length, 1);
  assert.deepEqual([...saved.messages].map(item => item.content), [parent.content, anchor.content, 'A new detail.', 'I agree now.', 'Resolved.']);
  await assert.rejects(post(route, continued), /No saved reply/);
});

test('standalone Chat queues a review of the exact imported folder request for its owner', async () => {
  const storage = { state: initial() };
  storage.state.workspaceAgentProfileSync = { subject: 'fixture-google-owner' };
  const origin = structuredClone(storage.state);
  const path = 'fixture.txt';
  const card = { id: 'approval-folder', reviewId: 'review-folder-a', kind: 'chat-folder', access: 'read', status: 'pending',
    operation: 'read', folder: 'C:\\Projects\\Fixture', path, startLine: 2, endLine: 4, expiresAt: new Date(Date.now() + 300_000).toISOString() };
  origin.rooms[0].messages.push({ id: 'folder-card', agentId: ids[0], role: 'system', author: 'HexiGrid', content: 'Folder review requested', createdAt, chatApproval: {
    ...card, rawInput: 'irrelevant private payload'
  } });
  const editCard = { ...card, id: 'approval-edit', reviewId: 'review-edit-a', access: 'write', operation: 'replace', startLine: undefined, endLine: undefined };
  const editAction = { action: 'replace', oldText: 'Original text', newText: 'Corrected text' };
  origin.rooms[0].messages.push({ id: 'edit-card', agentId: ids[0], role: 'system', author: 'HexiGrid', content: 'Edit review requested', createdAt, chatApproval: editCard });
  const editKey = 'folder-review:room-fixture:edit-card';
  assert.equal(projectGoogleWorkspaceRecords(origin)[editKey].status, 'review-on-host');
  const unsafeAction = { ...editAction, newText: 'Bearer qa-fixture-only' };
  assert.equal(projectGoogleWorkspaceRecords(origin, { folderActionForReview: () => unsafeAction })[editKey].edit, undefined);
  const projected = projectGoogleWorkspaceRecords(origin, { folderActionForReview: id => id === editCard.id ? editAction : undefined });
  assert.doesNotMatch(JSON.stringify(projected), /rawInput|irrelevant private payload|chatApproval/);
  const request = runRuntime(storage, () => assert.fail('Reviewing on a different device cannot call a provider'), true);
  const post = (route, body) => request(route, { method: 'POST', body: JSON.stringify(body) });
  await post('/api/auth/workspace', {});
  await post('/api/auth/pin', { pin: '0123' });
  await request('/api/workspace-sync/records', { method: 'PUT', body: JSON.stringify({
    expectedFileId: null, fileId: 'fixture-folder-preview',
    changes: googleWorkspaceRecordChanges(projectGoogleWorkspaceRecords(storage.state), projected)
  }) });
  const { rooms } = await request('/api/rooms');
  const approval = room => room.messages.find(message => message.id === 'folder-card').chatApproval;
  assert.equal(approval(rooms[0]).remote, true);
  assert.equal(approval(rooms[0]).startLine, 2);
  const route = '/api/rooms/room-fixture/approvals/approval-folder';
  const intent = { onOtherDevice: true, reviewId: card.reviewId, decision: 'once' };
  await assert.rejects(post(route, { ...intent, decision: 'chat' }), /Approve once or Decline/);
  await assert.rejects(post(route, { ...intent, reviewId: 'different' }), /no longer available/);
  const queued = await post(route, { ...intent, folder: 'C:\\Wrong' });
  assert.equal(approval(queued.room).decisionRequested, true);
  assert.equal(approval(queued.room).status, 'pending');
  const records = projectGoogleWorkspaceRecords(storage.state);
  const decision = records['folder-decision:room-fixture:folder-card'];
  assert.equal(decision.reviewed.folder, card.folder);
  assert.equal(decision.reviewed.path, path);
  assert.equal(decision.reviewed.endLine, 4);
  assert.equal((await post(route, intent)).requested, true);
  assert.deepEqual(projectGoogleWorkspaceRecords(storage.state), records);
  const editResult = await post('/api/rooms/room-fixture/approvals/approval-edit', { onOtherDevice: true, reviewId: editCard.reviewId, decision: 'once' });
  const remoteEdit = editResult.room.messages.find(message => message.id === 'edit-card').chatApproval;
  assert.equal(remoteEdit.access, 'write');
  assert.equal(remoteEdit.decisionRequested, true);
  assert.equal(remoteEdit.edit.newText, editAction.newText);
  const editRecords = projectGoogleWorkspaceRecords(storage.state);
  const editDecisionKey = 'folder-decision:room-fixture:edit-card';
  assert.deepEqual(editRecords[editDecisionKey].reviewed, projected[editKey]);
  const subject = 'fixture-google-owner';
  const key = 'synthetic-edit-fixture-key';
  const envelope = await sealGoogleWorkspaceRecords({ subject, baseFileId: 'fixture-folder-preview', records: editRecords }, key);
  assert.equal(envelope.purpose, 'google-workspace-records-v22');
  assert.doesNotMatch(JSON.stringify(envelope), /Original text|Corrected text/);
  assert.deepEqual((await openGoogleWorkspaceRecords({ subject, envelope }, key)).records, editRecords);

  const { edit, ...reviewDetails } = editRecords[editKey];
  const completed = { ...editRecords, [editKey]: { ...reviewDetails, status: 'completed' } };
  delete completed[editDecisionKey];
  const stale = { ...editRecords, [editDecisionKey]: { ...editRecords[editDecisionKey], decision: 'deny' } };
  for (const [local, remote] of [[stale, completed], [completed, stale]]) {
    const merged = mergeGoogleWorkspaceRecords({ base: editRecords, local, remote });
    assert.deepEqual(merged.conflicts, []);
    assert.deepEqual(merged.records, completed);
  }
  assert.throws(() => applyGoogleWorkspaceRecordChanges(structuredClone(storage.state), [{ key: editDecisionKey, before: editRecords[editDecisionKey], after: null }]), /Invalid synced workspace record/);
  await request('/api/workspace-sync/records', { method: 'PUT', body: JSON.stringify({
    expectedFileId: 'fixture-folder-preview', fileId: 'fixture-edit-completed', changes: googleWorkspaceRecordChanges(editRecords, completed)
  }) });
  assert.deepEqual(projectGoogleWorkspaceRecords(storage.state), completed);
  assert.equal(storage.state.syncedFolderDecisions[editDecisionKey], undefined);
  assert.equal(storage.state.syncedFolderDecisions['folder-decision:room-fixture:folder-card'].decision, 'once');
});

test('standalone resume skips an uncertain responder without duplicating the owner message or earlier reply', async () => {
  const storage = { state: initial() };
  let startSecond;
  const waiting = new Promise(resolve => { startSecond = resolve; });
  const sent = [];
  const signal = new AbortController();
  const request = runRuntime(storage, async (_provider, _secret, _model, messages) => {
    const participant = ids.find(id => messages[0].content.includes(id));
    sent.push(participant);
    if (participant === ids[1]) {
      startSecond();
      await new Promise((_, reject) => signal.signal.addEventListener('abort', () => reject(signal.signal.reason), { once: true }));
    }
    return { content: 'First answer', inputTokens: 2, outputTokens: 1 };
  });
  const active = request('/api/rooms/room-fixture/messages', { method: 'POST', signal: signal.signal,
    body: JSON.stringify({ requestId: 'turn-fixture', checkpoint: true, includeUserMessage: false, parentMessageId: parent.id }) });
  active.catch(() => {});
  await waiting;
  assert.deepEqual(sent, ids.slice(0, 2));
  assert.equal(storage.state.rooms[0].replyChain.currentAgentId, ids[1]);
  assert.equal(storage.state.rooms[0].replyChain.index, 1);
  assert.equal(storage.state.rooms[0].messages.at(-1).content, 'First answer');
  signal.abort();
  await assert.rejects(active, { name: 'AbortError' });

  const recovered = runRuntime(storage, async (_provider, _secret, _model, messages) => {
    sent.push(ids.find(id => messages[0].content.includes(id)));
    return { content: 'Last answer', inputTokens: 2, outputTokens: 1 };
  });
  const { rooms } = await recovered('/api/rooms');
  assert.equal(rooms[0].replyChain.status, 'interrupted');
  assert.equal(rooms[0].replyChain.interruptedAgentId, ids[1]);
  const { room } = await recovered('/api/rooms/room-fixture/resume', { method: 'POST', body: JSON.stringify({ requestId: 'turn-fixture', choice: 'continue' }) });
  assert.deepEqual(sent, ids);
  assert.equal(room.replyChain.status, 'completed');
  assert.deepEqual(room.messages.map(message => message.content), ['Saved question', 'First answer', 'Last answer']);
  assert.deepEqual(room.messages.slice(1).map(message => message.turnRequestId), ['turn-fixture', 'turn-fixture']);
});

test('an imported turn shows its progress without becoming a local job', () => {
  const target = initial();
  const origin = initial();
  origin.rooms[0].replyChain = { runner: 'standalone-cloud', requestId: 'turn-fixture', ownerMessageId: parent.id,
    createdAt, index: 1, status: 'running', currentAgentId: ids[1], assignedModels: { private: 'fixture-private-route' } };
  const records = projectGoogleWorkspaceRecords(origin);
  assert.doesNotMatch(JSON.stringify(records), /assignedModels|fixture-private-route/);
  const imported = applyGoogleWorkspaceRecordChanges(target, googleWorkspaceRecordChanges(projectGoogleWorkspaceRecords(target), records));
  assert.equal(imported.rooms[0].replyChain, undefined);
  assert.equal(imported.rooms[0].syncedReplyProgress.currentAgentId, ids[1]);
  assert.equal(imported.rooms[0].syncedReplyProgress.requestId, 'turn-fixture');
  origin.rooms[0].replyChain.status = 'completed';
  origin.rooms[0].replyChain.index = 3;
  const terminal = projectGoogleWorkspaceRecords(origin);
  const merged = mergeGoogleWorkspaceRecords({ base: {}, local: records, remote: terminal });
  assert.equal(merged.records['reply-progress:room-fixture'].status, 'completed');
  assert.deepEqual(merged.conflicts, []);
  const key = 'reply-progress:room-fixture';
  const older = { ...terminal[key], controlId: 'first-attempt', controlVersion: 1 };
  const retry = { ...records[key], controlId: 'new-attempt', controlVersion: 2 };
  const reopened = mergeGoogleWorkspaceRecords({ base: {}, local: { [key]: older }, remote: { [key]: retry } });
  assert.equal(reopened.records[key].controlId, 'new-attempt');
});

test('stopping a saved interrupted cloud reply prevents later resume', async () => {
  const storage = { state: initial() };
  storage.state.rooms[0].replyChain = { runner: 'standalone-cloud', requestId: 'turn-fixture', ownerMessageId: parent.id,
    memoryProjectId: null, agentIds: ids, assignedModels: Object.fromEntries(ids.map(id => [id, model])),
    currentAgentId: ids[0], status: 'running', index: 0, createdAt };
  const request = runRuntime(storage, async () => assert.fail('A stopped request must never contact a provider'));
  await assert.rejects(request('/api/rooms/room-fixture/resume', { method: 'POST', body: JSON.stringify({ requestId: 'other-turn', choice: 'retry' }) }), /no longer be resumed/);
  const stopped = await request('/api/rooms/room-fixture/stop', { method: 'POST', body: JSON.stringify({ requestId: 'turn-fixture' }) });
  assert.equal(stopped.stopped, true);
  assert.equal(storage.state.rooms[0].replyChain.status, 'cancelled');
  await assert.rejects(request('/api/rooms/room-fixture/resume', { method: 'POST', body: JSON.stringify({ requestId: 'turn-fixture', choice: 'retry' }) }), /no longer be resumed/);
  assert.deepEqual(storage.state.rooms[0].messages, [parent]);
});

test('standalone encrypted workspace sync stops only the matching running attempt', async () => {
  const storage = { state: initial() };
  storage.state.workspaceAgentProfileSync = { subject: 'fixture-google-owner' };
  let signal;
  let dispatched;
  const started = new Promise(resolve => { dispatched = resolve; });
  const request = runRuntime(storage, async (_provider, _key, _model, _messages, options) => {
    signal = options.signal;
    return new Promise((_, reject) => { signal.addEventListener('abort', () => reject(signal.reason), { once: true }); dispatched(); });
  }, true);
  await request('/api/auth/workspace', { method: 'POST' });
  await request('/api/auth/pin', { method: 'POST', body: JSON.stringify({ pin: '0123' }) });
  const running = request('/api/rooms/room-fixture/messages', { method: 'POST', body: JSON.stringify({
    checkpoint: true, requestId: 'turn-fixture', includeUserMessage: false, parentMessageId: parent.id
  }) });
  running.catch(() => {});
  await started;
  const chain = storage.state.rooms[0].replyChain;
  const stale = { requestId: chain.requestId, controlId: 'older-attempt', requestedAt: createdAt };
  const stopKey = 'reply-stop:room-fixture';
  const sync = (expectedFileId, fileId, before, after) => request('/api/workspace-sync/records', { method: 'PUT', body: JSON.stringify({
    expectedFileId, fileId, changes: [{ key: stopKey, before, after }]
  }) });
  await sync(null, 'fixture-stale-stop', null, stale);
  assert.equal(signal.aborted, false);
  assert.equal(storage.state.rooms[0].replyChain.status, 'running');
  await sync('fixture-stale-stop', 'fixture-current-stop', stale, { ...stale, controlId: chain.controlId });
  assert.equal(signal.aborted, true);
  assert.equal((await running).stopped, true);
  assert.equal(storage.state.rooms[0].replyChain.status, 'cancelled');
  assert.deepEqual(storage.state.rooms[0].messages, [parent]);
  assert.equal(storage.state.receipts.filter(receipt => receipt.action === 'room:stop').length, 1);
});
