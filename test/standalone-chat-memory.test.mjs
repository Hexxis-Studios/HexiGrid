import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import * as HexiGridChatWorkMode from '../public/chat-work-mode.mjs';
import * as HexiGridLocalMemoryFacts from '../public/local-memory-facts.mjs';
import * as HexiGridSkillSchema from '../public/agent-skills.mjs';
import * as HexiGridAgentSkillContext from '../public/agent-skill-context.mjs';

async function standalone(t) {
  const context = vm.createContext({
    crypto: webcrypto, URL, Blob, Uint8Array, atob, btoa, TextEncoder, TextDecoder, structuredClone,
    location: { origin: 'https://localhost' }, document: new EventTarget(), fetch,
    HexiGridChatWorkMode, HexiGridLocalMemoryFacts, HexiGridSkillSchema, HexiGridAgentSkillContext
  });
  context.window = context;
  for (const file of ['public/browser-crypto.js', 'public/browser-vault.js', 'public/browser-providers.js',
    'public/on-device-chat.js', 'public/standalone-memory.js', 'public/standalone-runtime.js']) {
    vm.runInContext(await readFile(new URL('../' + file, import.meta.url), 'utf8'), context, { filename: file });
  }
  const { HexiGridBrowserVault: vault, HexiGridStandalone: runtime, HexiGridBrowserChat: chat } = context;
  await vault.selectWorkspace('temporary');
  t.after(() => vault.lock());
  const request = (url, method, body) => runtime.request(url, { method, body: JSON.stringify(body) });
  await request('/api/auth/setup', 'POST', { password: 'public-disposable-QA-fixture-only' });
  await request('/api/on-device/providers', 'POST', { models: ['Phi-3.5-mini-instruct-q4f16_1-MLC'] });
  const create = async (name, options) => (await request('/api/agents', 'POST', { name, ...options })).agent;
  const agent = await create('QA memory by Codex');
  const peer = await create('QA peer by Codex', { useMemories: false });
  const agentIds = [agent.id, peer.id];
  const { room } = await request('/api/rooms', 'POST', { name: 'QA recall by Codex', agentIds });
  const path = '/api/rooms/' + room.id;
  const edit = changes => request(path, 'PATCH', changes);
  const send = async (content, target = agent) => {
    const { room: current, ownerMessageId } = await request(path + '/messages/user', 'POST', { content, agentIds: [target.id] });
    const parent = { roomId: room.id, parentMessageId: ownerMessageId };
    const memoryContext = await chat.requestMemoryTurnContext({ agent: target, ...parent });
    const prompt = chat.browserAgentMessages({ room: current, agent: target, memoryContext, parentMessageId: ownerMessageId })[0].content;
    const reply = text => request(path + '/messages/browser', 'POST', {
      ...parent, agentId: target.id, replyId: 'reply-' + ownerMessageId, startedWorkMode: current.workMode, content: text
    });
    return { memoryContext, prompt, reply };
  };
  const pending = async () => (await request('/api/memory-proposals', 'GET')).proposals;
  return { vault, request, agent, peer, agentIds, path, edit, send, pending };
}

test('standalone create and edit keep conversation learning independent of saved memory use', async t => {
  const { request, vault } = await standalone(t);
  const create = learnFromConversations => request('/api/agents', 'POST', {
    name: 'QA learning preference by Codex', useMemories: false, learnFromConversations
  });
  await assert.rejects(create('false'), { status: 400 });
  const { agent } = await create(true);
  const saved = () => vault.read().agents.find(row => row.id === agent.id);
  const edit = patch => request('/api/agents/' + agent.id, 'PATCH', patch);
  assert.equal(saved().learnFromConversations, true);
  assert.equal(saved().useMemories, false);
  await edit({ useMemories: true });
  assert.equal(saved().learnFromConversations, true);
  await assert.rejects(edit({ learnFromConversations: 'false' }), { status: 400 });
  await edit({ learnFromConversations: false });
  assert.equal(saved().learnFromConversations, false);
  assert.equal(saved().useMemories, true);
});

test('standalone profile memory opt-out and Plan prevent proposals even for an explicit request', async t => {
  const { peer, path, request, send, pending } = await standalone(t);
  const content = 'Remember this: The notebook is blue.';
  const disabled = await send(content, peer);
  await disabled.reply('Disabling memory prevents saving.');
  assert.equal((await pending()).length, 0);
  assert.equal(peer.useMemories, false);
  await request(path + '/work-mode', 'PATCH', { mode: 'plan', expectedMode: 'converse' });
  const plan = await send(content);
  assert.equal(plan.memoryContext.proposalInstruction, '');
  await plan.reply('[[memory-proposal]] {"text":"The notebook is blue.","evidence_excerpt":"notebook is blue"}');
  assert.equal((await pending()).length, 0);
});

test('a next-chat-only instruction cannot become a permanent phone memory proposal', async t => {
  const { send, pending } = await standalone(t);
  const prompt = await send('Remember this: the lantern is blue for the next chat only.');
  await prompt.reply('OK\n[[memory-proposal]] {"text":"The lantern is blue.","evidence_excerpt":"lantern is blue"}');
  assert.equal((await pending()).length, 0);
});

test('ordinary first-person remember requests reach phone review even when the model only acknowledges them', async t => {
  const { send, pending } = await standalone(t);
  const turn = await send('Please remember that my telescope uses brass fittings.');
  const reply = await turn.reply('OK.');
  assert.ok(reply.message.localMemoryProposalId);
  assert.equal((await pending()).length, 1);
});

test('a delayed reply cannot propose a fact for a profile whose memory was disabled after dispatch', async t => {
  const { agent, vault, request, send } = await standalone(t);
  await send('Remember this: The telescope uses brass fittings.');
  await request('/api/agents/' + agent.id, 'PATCH', { useMemories: false });
  const current = vault.read();
  const room = current.rooms[0];
  const reply = { id: 'late', role: 'agent', agentId: agent.id, parentMessageId: room.messages[0].id, content: 'Understood.' };
  HexiGridLocalMemoryFacts.captureLocalProposal(current, room, agent, reply, 'converse');
  assert.equal(current.memoryProposals.length, 0);
  assert.equal(reply.localMemoryProposalId, undefined);
});

test('standalone review rechecks the profile and chat before later turns receive the approved fact', async t => {
  const { agent, peer, agentIds, vault, request, edit, send, pending } = await standalone(t);
  await edit({ memoryProjectId: 'Optics', expectedMemoryProjectId: null });
  const first = await send('My telescope uses brass fittings. Can you remember that?');
  assert.match(first.prompt, /\[\[memory-proposal\]\]/);
  const response = '[[memory-proposal]] {"text":"The telescope uses brass fittings.","evidence_excerpt":"telescope uses brass fittings"}';
  const { message } = await first.reply(response);
  assert.equal((await first.reply(response)).alreadySaved, true);
  assert.equal((await pending()).length, 1);
  const decision = '/api/memory-proposals/' + message.localMemoryProposalId + '/decision';
  const approve = () => request(decision, 'POST', { decision: 'approve' });
  const query = 'What fittings go with the telescope?';
  assert.equal((await send(query)).memoryContext.text, '');
  const profile = '/api/agents/' + agent.id;
  await request(profile, 'PATCH', { useMemories: false });
  await assert.rejects(approve(), { status: 409 });
  await request(profile, 'PATCH', { useMemories: true });
  await edit({ agentIds: [peer.id] });
  await assert.rejects(approve(), { status: 409 });
  await edit({ agentIds, archived: true });
  await assert.rejects(approve(), { status: 409 });
  await edit({ archived: false });
  await edit({ memoryProjectId: 'Other', expectedMemoryProjectId: 'Optics' });
  await assert.rejects(approve(), { status: 409 });
  assert.equal(vault.read().memoryFacts.length, 0);
  await edit({ memoryProjectId: 'Optics', expectedMemoryProjectId: 'Other' });
  const { memoryId } = await approve();
  assert.equal(vault.read().memoryFacts[0].id, memoryId);
  assert.match((await send(query)).prompt, /The telescope uses brass fittings\./);
  await request(profile, 'PATCH', { approvalPolicy: 'ask' });
  const denied = await send(query);
  assert.equal(denied.memoryContext.status, 'denied');
  assert.doesNotMatch(denied.prompt, /The telescope uses brass fittings\./);
});
