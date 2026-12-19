import { emojiCatalog } from './chat-emoji-data.mjs';

const emojiPattern = /^(?:\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3|\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)$/u;

export const quickChatReactions = [['👍', 'Like'], ['❤️', 'Love'], ['😂', 'Laugh'], ['🎉', 'Celebrate'], ['😮', 'Surprised'], ['😢', 'Sad'], ['👀', 'Eyes'], ['🙏', 'Thanks']];
export const chatEmotes = [...new Map([
  ...emojiCatalog.flatMap(([, , label, , , emotes]) => emotes.map(emote => [emote, label])),
  ['¯\\_(ツ)_/¯', 'Shrug'], ['(╯°□°)╯︵ ┻━┻', 'Table flip'], ['┬─┬ ノ( ゜-゜ノ)', 'Table reset'],
  ['(づ｡◕‿‿◕｡)づ', 'Hug'], ['(ﾉ◕ヮ◕)ﾉ*:･ﾟ✧', 'Celebrate'], ['(⌐■_■)', 'Cool'], ['(•‿•)', 'Smile'],
  ['(｡•́︿•̀｡)', 'Sad'], ['(≧▽≦)', 'Laugh'], ['(⁄ ⁄•⁄ω⁄•⁄ ⁄)', 'Blush'], ['(•̀ᴗ•́)و', 'You got this'],
  ['(¬_¬)', 'Side-eye'], ['(^_^)b', 'Thumbs up'], ['<3', 'Love'], ['o7', 'Salute']
]).entries()];
const availableReactions = new Set([
  ...emojiCatalog.flatMap(([, emoji, , , skins]) => [emoji, ...skins.map(([variant]) => variant)]),
  ...chatEmotes.map(([emote]) => emote)
]);
export const validChatReaction = emoji => typeof emoji === 'string' && emoji.length <= 40 &&
  (availableReactions.has(emoji) || emojiPattern.test(emoji));
export const validChatReactionActor = actor => actor === 'owner' || (typeof actor === 'string' && /^agent:[\w-]{1,120}$/.test(actor));
export const chatReactionPrompt = 'Reactions are optional in casual chat. To react, put one emoji or emote on its own final line like [[react:👍]], before any work-mode or discussion marker. A reaction can stand alone. If asked whether to respond to a reaction, return [NO_REPLY] unless you have something to add. Follow any requested reply format exactly.';

// Avoid teaching a model extra output syntax when the owner asked for a
// verbatim result. Use the same parent for prompt assembly and reply handling.
export const exactReplyRequested = text =>
  /\b(?:reply|respond|answer|return|output|print|say|give me)\s+(?:with\s+)?(?:only|just|exactly|verbatim)\b|\b(?:only|just)\s+(?:reply|respond|answer|return|output|print|say)\b|\b(?:json|csv) only\b/i.test(text || '');

// Interpret common short names only inside a final agent marker. The picker,
// persisted reactions and API still accept literal emoji and emotes only.
const reactionNames = new Map([
  ...quickChatReactions.map(([emoji, label]) => [label.toLowerCase(), emoji]),
  ['smile', '😄'], ['blush', '😊'], ['heart', '❤️'], ['thumbsup', '👍'], ['+1', '👍'],
  ['thumbsdown', '👎'], ['-1', '👎'], ['tada', '🎉'], ['joy', '😂'], ['pray', '🙏']
]);

export function validChatReactions(rows) {
  return Array.isArray(rows) && rows.length <= 256 && rows.every(row => row && Object.keys(row).length === 2 &&
    validChatReaction(row.emoji) && validChatReactionActor(row.actor)) &&
    new Set(rows.map(row => `${row.actor}\0${row.emoji}`)).size === rows.length;
}

export function setChatReaction(message, actor, emoji, selected) {
  const before = Array.isArray(message.reactions) ? message.reactions : [];
  const matching = row => row.actor === actor && row.emoji === emoji;
  if (!validChatReaction(emoji) || !validChatReactionActor(actor) ||
      selected === before.some(matching) || (selected && before.length >= 256)) return before;
  const after = before.filter(row => !matching(row));
  if (selected) after.push({ actor, emoji });
  if (after.length || message.reactions) message.reactions = after;
  return after;
}

export function applyAgentChatReaction(room, message, targetId = message?.parentMessageId) {
  if (message?.role !== 'agent' || !room?.agentIds?.includes(message.agentId)) return message;
  const content = String(message.content || '').trimEnd();
  // Smaller models sometimes put a literal reaction after the answer on the
  // same line. Keep examples that mention a short name as ordinary prose.
  // Also recognize a literal reaction after a complete sentence at a
  // paragraph break. Keep any following paragraphs in the delivered reply.
  const match = /\[\[react:([^\r\n]{1,40})\]\]$/u.exec(content) ||
    /(?<=[.!?…][ \t])\[\[react:([^\r\n]{1,40})\]\](?=[ \t]*\r?\n[ \t]*\r?\n)/u.exec(content);
  if (!match) return message;
  const marker = match[1].trim();
  const before = content.slice(0, match.index).trimEnd();
  const after = content.slice(match.index + match[0].length).trimStart();
  const reply = after ? before + '\n\n' + after : before;
  const inline = before && !content.slice(before.length, match.index).includes('\n');
  const target = room.messages.find(row => row.id === targetId && ['user', 'agent'].includes(row.role) && row.agentId !== message.agentId);
  if (!target) return message;
  const exact = exactReplyRequested(target.content);
  const emoji = validChatReaction(marker) ? marker : (!inline || exact) && reactionNames.get(marker.toLowerCase().replace(/^:([^:]+):$/, '$1'));
  if (!emoji || String(target.content || '').includes(match[0]) || (before.match(/^[ \t]*(?:```|~~~)/gm)?.length || 0) % 2) return message;
  if (!exact || !before) {
    if (inline && before.length === match.index) return message;
    const actor = `agent:${message.agentId}`;
    const reactions = setChatReaction(target, actor, emoji, true);
    if (!reactions.some(row => row.actor === actor && row.emoji === emoji)) return message;
  }
  if (message.browserReplyId) message.browserReplyOriginalContent ??= message.content;
  message.content = reply;
  return message;
}

if (typeof window !== 'undefined') {
  window.HexiGridChatReactions = Object.freeze({
    emojiCatalog, chatEmotes, quickChatReactions, validChatReaction, chatReactionPrompt, setChatReaction, applyAgentChatReaction
  });
}
