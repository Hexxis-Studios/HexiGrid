import test from 'node:test';
import assert from 'node:assert/strict';
import { receiveDiscordRoomMessage, discordWebhookDelivery, recordDiscordOutbound, runDiscordAgentGroupTurn } from '../lib/discord-relay.mjs';
import { queueLinkedRoomTurn, acceptLinkedRoomReply } from '../lib/linked-room-chat.mjs';
import { createRoomContinuations } from '../lib/room-continuation.mjs';

test('synthetic Discord-to-room-to-signed-Link-to-Discord round trip preserves persona, thread, and dedupes echoes', async () => {
  const agent = { id: 'muse-profile', name: 'Muse' };
  const connection = { id: 'muse-link', agentId: agent.id, status: 'connected', capabilities: ['messages'], events: [], nextSequence: 1 };
  const room = { id: 'group-room', name: 'Project group', agentIds: [agent.id], messages: [] };
  const mapping = { roomId: room.id, guildId: 'guild-fixture', channelId: 'channel-fixture', agentBots: { 'agent-bot-fixture': { agentId: agent.id, name: agent.name } } };
  const event = { id: 'discord-in-1', guildId: mapping.guildId, channelId: mapping.channelId, threadId: 'thread-fixture', replyToId: 'discord-parent-1', authorId: 'agent-bot-fixture', username: 'MuseBot', authorIsBot: true, content: 'Review the proposal?', createdAt: '2026-11-13T12:00:00.000Z' };

  const received = receiveDiscordRoomMessage({ room, mapping, event, helperBotId: 'helper-bot-fixture', id: () => 'room-in-1' });
  assert.equal(received.message.author, 'Muse');
  assert.equal(received.message.discord.threadId, 'thread-fixture');
  assert.equal(received.message.discord.sourceAgentId, agent.id);
  assert.equal(receiveDiscordRoomMessage({ room, mapping, event, helperBotId: 'helper-bot-fixture' }).duplicate, true);

  room.replyChain = { requestId: 'turn-1', ownerMessageId: received.message.id, agentIds: [agent.id], index: 0, status: 'ready' };
  const continuations = createRoomContinuations({ rooms: () => [room], save: async () => {}, publish() {}, turns: new Map(),
    findAgent: id => id === agent.id ? agent : null, isBrowser: () => false,
    validate() {},
    queue: (currentRoom, currentAgent, chain, transcript) => queueLinkedRoomTurn({ room: currentRoom, connection, agent: currentAgent, requestId: chain.requestId, transcript, ownerMessageId: chain.ownerMessageId }),
    wait: async () => {}, respond: async () => { throw new Error('The signed Link path should not invoke a local model.'); },
    message: () => { throw new Error('The signed Link response is delivered separately.'); } });
  await continuations.kick(room);
  const pending = room.messages.find(message => message.linkedTurn)?.linkedTurn;
  assert.equal(connection.events[0].type, 'room-message');
  assert.equal(connection.events[0].text.split('\n')[0], 'Current request — Muse: Review the proposal?');

  const reply = acceptLinkedRoomReply({ rooms: [room], connection, agent, body: { roomId: room.id, eventId: pending.eventId, text: 'I will compare the options.' } });
  assert.equal(reply.message.author, 'Muse');
  const discord = discordWebhookDelivery({ ...reply.message, discord: { threadId: event.threadId, replyToId: event.id } }, { avatarUrl: 'https://example.invalid/muse.png' });
  assert.equal(discord.payload.username, 'Muse');
  assert.equal(discord.payload.avatar_url, 'https://example.invalid/muse.png');
  assert.equal(discord.threadId, event.threadId);
  assert.equal(discord.replyToId, event.id);

  recordDiscordOutbound(mapping, 'discord-out-1');
  const echo = receiveDiscordRoomMessage({ room, mapping, helperBotId: 'helper-bot-fixture', event: { ...event, id: 'discord-out-1', authorId: 'helper-bot-fixture' } });
  assert.deepEqual(echo, { ignored: true, reason: 'relay-echo' });
  assert.equal(room.messages.filter(message => message.discord?.messageId === event.id).length, 1);
});

test('Discord relay ignores events outside its mapped channel and empty messages', () => {
  const room = { id: 'room', messages: [] };
  const mapping = { roomId: 'room', guildId: 'guild', channelId: 'channel' };
  assert.deepEqual(receiveDiscordRoomMessage({ room, mapping, event: { id: 'x', guildId: 'other', channelId: 'channel' } }), { ignored: true, reason: 'outside-mapping' });
  assert.deepEqual(receiveDiscordRoomMessage({ room, mapping, event: { id: 'x', guildId: 'guild', channelId: 'channel', content: '   ' } }), { ignored: true, reason: 'empty-content' });
  assert.equal(room.messages.length, 0);
});

test('Discord agent group fans one message to two provider routes and preserves each bot identity', async () => {
  const seen = [];
  const profiles = [
    { id: 'codex-agent', discordBotId: 'bot-codex', name: 'Codex', connectorId: 'codex' },
    { id: 'claude-agent', discordBotId: 'bot-claude', name: 'Claude', connectorId: 'claude' }
  ];
  const deliveries = await runDiscordAgentGroupTurn({
    event: { guildId: 'guild-fixture', channelId: 'channel-fixture', id: 'human-1', content: 'Compare the options.' },
    profiles,
    connectors: {
      codex: async ({ event }) => { seen.push(['codex', event.id]); return 'Codex recommends option A.'; },
      claude: async ({ event }) => { seen.push(['claude', event.id]); return '[NO_REPLY]'; }
    }
  });
  assert.deepEqual(seen.sort(), [['claude', 'human-1'], ['codex', 'human-1']]);
  assert.deepEqual(deliveries, [
    { profileId: 'codex-agent', discordBotId: 'bot-codex', author: 'Codex', status: 'replied', content: 'Codex recommends option A.' },
    { profileId: 'claude-agent', discordBotId: 'bot-claude', status: 'abstained', content: '' }
  ]);
});
