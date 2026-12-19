import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { completeWithProvider, testProviderConnection, validateProvider } from '../lib/providers.mjs';
import { respondToDirectRoomRequest } from '../lib/room-direct-reply.mjs';
import { roomTurnContext } from '../lib/room-turn-context.mjs';
import { applyAgentChatModeReply, chatWorkModePrompt } from '../public/chat-work-mode.mjs';
import { evaluatePolicy } from '../public/policy.mjs';
import { acceptAgentLinkInvite, authenticateAgentLink, createAgentLinkInvite,
  readAgentLinkEventPage, requireAgentLinkCapability } from '../lib/agent-link.mjs';
import { signatureFor } from '../lib/companion-client.mjs';
import { queueLinkedRoomTurn, acceptLinkedRoomReply } from '../lib/linked-room-chat.mjs';
import { prepareLinkedRoomEventPage,
  selectLinkedRoomConnection } from '../lib/linked-room-chat-core.mjs';

// Only Ollama receives HTTP requests. The Link protocol runs in memory with
// the installed model as responder. No host, UI, persistence or wake latency.
const host = 'http://127.0.0.1:11434';
const model = 'gemma3:4b';
const mode = process.env.HEXIGRID_QA_FIRST_REPLY;
const exact = process.env.HEXIGRID_QA_FIRST_REPLY_EXACT === '1';
const ms = (start, end) => +(end - start).toFixed(2);
function firstQuestion(agentId, content) {
  const owner = { id: randomUUID(), role: 'user', author: 'Owner', content };
  return { id: randomUUID(), name: 'QA first reply by Codex', workMode: 'converse',
    agentIds: [agentId], messages: [owner] };
}
async function models(path) {
  const response = await fetch(host + path, { redirect: 'error', signal: AbortSignal.timeout(5000) });
  assert.ok(response.ok);
  return (await response.json()).models;
}

test('first local completion and first signed in-memory room reply with installed Gemma', {
  skip: !['1', 'warm'].includes(mode), timeout: 150000
}, async t => {
  t.diagnostic('HexiGrid first reply PID ' + process.pid);
  const cached = (await models('/api/tags')).find(entry => entry.name === model);
  assert.ok(cached && cached.details.format === 'gguf' && !cached.remote_model && !cached.remote_host);
  const before = await models('/api/ps');
  if (mode === 'warm') assert.ok(before.length === 1 && before[0].digest === cached.digest);
  else if (before.length) return t.skip('Ollama already has a loaded model');
  if (!before.length) t.after(async () => {
    const loaded = await models('/api/ps');
    if (loaded.length !== 1 || loaded[0].digest !== cached.digest) return;
    const response = await fetch(host + '/api/generate', { method: 'POST', redirect: 'error',
      body: JSON.stringify({ model, keep_alive: 0 }), signal: AbortSignal.timeout(10000) });
    assert.ok(response.ok);
    await response.text();
  });
  t.diagnostic(model + (before.length ? ' loaded' : ' unloaded') + ', local digest ' + cached.digest);

  const start = performance.now();
  const provider = validateProvider({ name: 'Ollama', baseUrl: host + '/v1' });
  const catalog = await testProviderConnection(provider, '');
  assert.ok(provider.local && catalog.catalogReported && catalog.models.includes(model));
  const discovered = performance.now();
  const complete = (room, prompt) => {
    assert.equal(evaluatePolicy({ workMode: room.workMode, approvalPolicy: 'review',
      capability: 'conversation', risk: 'low' }).decision, 'allow');
    return completeWithProvider(provider, '', model, prompt, { maxAttempts: 1, maxOutputTokens: 128 });
  };
  const localRoom = firstQuestion(randomUUID(), exact ? 'Reply with only the uppercase word COPPER.' : 'What is 19 + 23?');
  const localStart = performance.now();
  const direct = await respondToDirectRoomRequest(async text => ({ ...await complete(localRoom, text), ok: true }),
    [chatWorkModePrompt(localRoom, 'review'), 'Conversation:\n' + roomTurnContext(localRoom),
      'Reply as this agent only.'].join('\n\n'));
  const answer = applyAgentChatModeReply(localRoom, { role: 'agent', agentId: localRoom.agentIds[0],
    content: direct.content, parentMessageId: localRoom.messages[0].id }, localRoom.workMode);
  const localEnd = performance.now();
  t.diagnostic(JSON.stringify({ discoveryMs: ms(start, discovered), directMs: ms(localStart, localEnd),
    discoveryToCompletionMs: ms(start, localEnd), input: direct.inputTokens, output: direct.outputTokens,
    correct: (exact ? /^COPPER$/ : /\b42\b/).test(answer.content.trim()), marker: answer.content.includes('[[react:') }));

  const loaded = await models('/api/ps');
  assert.ok(loaded.length === 1 && loaded[0].digest === cached.digest);
  const agent = { id: randomUUID(), name: 'QA Gemma by Codex', transport: 'agent-link' };
  const room = firstQuestion(agent.id, exact ? 'Reply with only the uppercase word MARBLE.' : 'What is 15 + 8?');
  const [owner] = room.messages;
  const state = { agents: [agent], rooms: [room] };
  const linkStart = performance.now();
  const invite = createAgentLinkInvite(state, { agentId: agent.id, baseUrl: 'http://127.0.0.1',
    requestedCapabilities: ['messages'] });
  const secret = new URLSearchParams(new URL(invite.invitationUrl).hash.slice(1)).get('secret');
  const { token } = acceptAgentLinkInvite(state, { inviteId: invite.invite.id, secret,
    identity: { name: agent.name, framework: 'Ollama', externalId: model }, capabilities: ['messages'] });
  const signed = (method, pathname, body = null) => {
    const request = { method, pathname, body, timestamp: new Date().toISOString(), nonce: randomUUID() };
    const connection = authenticateAgentLink(state, 'Bearer ' + token, {
      ...request, signature: signatureFor({ token, ...request }) });
    requireAgentLinkCapability(connection, 'messages');
    return connection;
  };
  const paired = performance.now();
  const pending = queueLinkedRoomTurn({ room, agent, connection: selectLinkedRoomConnection(agent, state.agentLinks),
    requestId: randomUUID(), ownerMessageId: owner.id,
    transcript: roomTurnContext(room, { parentId: owner.id, linked: true }) });
  const reader = signed('GET', '/agent-link/v1/events');
  let saved;
  const page = await prepareLinkedRoomEventPage({ result: readAgentLinkEventPage(reader),
    connection: reader, rooms: state.rooms, save: () => { saved = structuredClone(state.rooms); } });
  assert.ok(saved[0].messages.at(-1).linkedTurn.offeredAt);
  const event = page.events[0];
  assert.equal(event.id, pending.linkedTurn.eventId);
  assert.ok(event.text.includes(owner.content));
  const inference = performance.now();
  const reply = await complete(room, event.text);
  const generated = performance.now();
  const body = { roomId: event.metadata.roomId, eventId: event.id, text: reply.content };
  const connection = signed('POST', '/agent-link/v1/rooms/reply', body);
  const result = acceptLinkedRoomReply({ rooms: state.rooms, connection, agent, body });
  const accepted = performance.now();
  assert.equal(result.message.delivery, 'signed-link');
  assert.equal(result.message.parentMessageId, owner.id);
  assert.equal(result.message.agentId, agent.id);
  assert.equal(pending.linkedTurn.status, 'completed');
  t.diagnostic(JSON.stringify({ pairMs: ms(linkStart, paired), queueAndReadMs: ms(paired, inference),
    inferenceMs: ms(inference, generated), signedAcceptanceMs: ms(generated, accepted),
    inviteToReplyMs: ms(linkStart, accepted), input: reply.inputTokens, output: reply.outputTokens,
    correct: (exact ? /^MARBLE$/ : /\b23\b/).test(result.message.content.trim()), marker: result.message.content.includes('[[react:') }));
  assert.ok(direct.inputTokens > 0 && direct.outputTokens > 0 && reply.inputTokens > 0 && reply.outputTokens > 0);
  assert.match(answer.content.trim(), exact ? /^COPPER$/ : /\b42\b/);
  assert.doesNotMatch(answer.content, /\[\[react:/);
  assert.equal(room.messages.at(-1).id, result.message.id);
  assert.match(result.message.content.trim(), exact ? /^MARBLE$/ : /\b23\b/);
  assert.doesNotMatch(result.message.content, /\[\[react:/);
});
