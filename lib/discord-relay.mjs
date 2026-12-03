import crypto from 'node:crypto';

export function receiveDiscordRoomMessage({ room, mapping, event, helperBotId = '', id = () => `msg-${crypto.randomUUID()}`, now = () => new Date().toISOString() }) {
  if (!room || room.archived || room.id !== mapping.roomId) throw new Error('The Discord mapping has no active HexiGrid room.');
  if (event.guildId !== mapping.guildId || event.channelId !== mapping.channelId) return { ignored: true, reason: 'outside-mapping' };
  if (event.authorId === helperBotId || (mapping.outboundMessageIds || []).includes(event.id)) return { ignored: true, reason: 'relay-echo' };
  const prior = room.messages.find(message => message.discord?.messageId === event.id);
  if (prior) return { duplicate: true, message: prior };
  const agent = mapping.agentBots?.[event.authorId];
  const message = {
    id: id(), role: 'user', author: agent?.name || event.displayName || event.username || 'Discord user',
    content: String(event.content || '').slice(0, 12000),
    transport: 'discord-relay', delivery: 'received-discord', createdAt: event.createdAt || now(),
    discord: { guildId: event.guildId, channelId: event.channelId, threadId: event.threadId || '', messageId: event.id, replyToId: event.replyToId || '', authorId: event.authorId, authorIsBot: event.authorIsBot === true, sourceAgentId: agent?.agentId || '' }
  };
  if (!message.content.trim()) return { ignored: true, reason: 'empty-content' };
  room.messages.push(message);
  return { duplicate: false, message };
}

export function discordWebhookDelivery(message, { avatarUrl = '' } = {}) {
  const payload = {
    username: String(message.author || 'HexiGrid').slice(0, 80),
    content: String(message.content || '').slice(0, 2000),
    allowed_mentions: { parse: [] }
  };
  if (/^https:\/\//i.test(avatarUrl)) payload.avatar_url = avatarUrl;
  return { payload, threadId: message.discord?.threadId || '', replyToId: message.discord?.replyToId || '' };
}

export function recordDiscordOutbound(mapping, discordMessageId) {
  if (!discordMessageId) throw new Error('A Discord message ID is required to record an outbound relay.');
  mapping.outboundMessageIds ||= [];
  if (!mapping.outboundMessageIds.includes(discordMessageId)) mapping.outboundMessageIds.push(discordMessageId);
  mapping.outboundMessageIds = mapping.outboundMessageIds.slice(-1000);
}

/** Offline-first fan-out proof for distinct Discord agent profiles. */
export async function runDiscordAgentGroupTurn({ event, profiles, connectors }) {
  if (!event?.guildId || !event?.channelId || !String(event.content || '').trim()) throw new Error('A Discord channel message is required.');
  return Promise.all((profiles || []).map(async profile => {
    const complete = connectors?.[profile.connectorId];
    if (!profile?.id || !profile?.discordBotId || !profile?.name || typeof complete !== 'function') {
      return { profileId: profile?.id || '', discordBotId: profile?.discordBotId || '', status: 'failed', content: '' };
    }
    try {
      const content = String(await complete({ profile, event }) || '').trim();
      if (!content || content === '[NO_REPLY]') return { profileId: profile.id, discordBotId: profile.discordBotId, status: 'abstained', content: '' };
      return { profileId: profile.id, discordBotId: profile.discordBotId, author: profile.name, status: 'replied', content: content.slice(0, 2000) };
    } catch {
      return { profileId: profile.id, discordBotId: profile.discordBotId, status: 'failed', content: '' };
    }
  }));
}
