import assert from 'node:assert/strict';
import test from 'node:test';
import { emojiCatalog } from '../public/chat-emoji-data.mjs';
import { chatWorkModePrompt } from '../public/chat-work-mode.mjs';
import { applyAgentChatReaction, chatEmotes, setChatReaction, validChatReaction } from '../public/chat-reactions.mjs';

test('short names in a final agent reaction resolve once and retain the original reply for retries', () => {
  const parent = { id: 'question', role: 'user' };
  const room = { agentIds: ['a'], messages: [parent] };
  for (const name of ['smile', ' :SMILE: ', '😄']) {
    assert.equal(validChatReaction('smile'), false);
    const content = `MARBLE 😊\r\n[[react:${name}]]`;
    const reply = { role: 'agent', agentId: 'a', parentMessageId: parent.id, browserReplyId: 'retry', content };
    applyAgentChatReaction(room, reply);
    assert.equal(reply.content, 'MARBLE 😊');
    assert.equal(reply.browserReplyOriginalContent, content);
    assert.deepEqual(parent.reactions, [{ actor: 'agent:a', emoji: '😄' }]);
  }
});

test('leave unmatched, unrecordable and quoted reactions intact', () => {
  const parent = { id: 'question', role: 'user' };
  const room = { agentIds: ['a'], messages: [parent] };
  const reply = { role: 'agent', agentId: 'a', parentMessageId: parent.id };
  for (const content of ['Try [[react:smile]]', '[[react:smile]]\nmore', '[[react:unknown]]', '[[react:__proto__]]']) {
    assert.equal(applyAgentChatReaction(room, { ...reply, content }).content, content);
  }
  assert.equal(parent.reactions, undefined);
  const content = '[[react:smile]]';
  assert.equal(applyAgentChatReaction(room, { ...reply, content }, 'gone').content, content);
  parent.reactions = Array.from({length:256}, (_, i) => ({ actor: 'agent:a' + i, emoji:'👍' }));
  assert.equal(applyAgentChatReaction(room, { ...reply, content }).content, content);
  assert.equal(parent.reactions.length, 256);
});

test('a trailing literal emoji is consumed inline while quoted markers and inline examples survive', () => {
  const parent = { id: 'question', role: 'user' };
  const room = { agentIds: ['a'], messages: [parent] };
  const render = content => applyAgentChatReaction(room, { role:'agent', agentId:'a', parentMessageId:parent.id, content }).content;
  for (const text of ['Try `[[react:👍]]`', 'Answer [[react:👍]] now', '[[react:👍]] is the syntax', 'word[[react:👍]]']) {
    assert.equal(render(text), text);
  }
  assert.equal(parent.reactions, undefined);
  assert.equal(render('42 [[react:👍]]'), '42');
  assert.equal(render('The answer is 23. [[react:👍]] \n\nAnother question?'), 'The answer is 23.\n\nAnother question?');
  assert.equal(render('42\r\n    [[react:thumbsup]]  '), '42');
  assert.equal(render('   [[react:thumbsup]]  '), '');
  assert.deepEqual(parent.reactions, [{ actor: 'agent:a', emoji: '👍' }]);
});

test('exact outputs retain only the requested value without triggering a reaction, even if a newer message exists', () => {
  const parent = { id: 'question', role: 'user', content: 'Reply with only the uppercase word COPPER.' };
  const room = { agentIds: ['a'], messages: [parent, {id:'new', role:'user', content:'Hi'}] };
  assert.doesNotMatch(chatWorkModePrompt(room, 'review', { ownerMessageId: parent.id }), /\[\[react:/);
  assert.match(chatWorkModePrompt(room, 'review'), /\[\[react:/);
  const render = content => applyAgentChatReaction(room, { role:'agent', agentId:'a', parentMessageId:parent.id, content }).content;
  assert.equal(render('COPPER[[react:👍]]'), 'COPPER');
  assert.equal(render('COPPER [[react:smile]]'), 'COPPER');
  assert.equal(render('COPPER\n[[react:👍]]'), 'COPPER');
  parent.content = 'Return exactly COPPER[[react:👍]]';
  assert.equal(render('COPPER[[react:👍]]'), 'COPPER[[react:👍]]');
  parent.content = 'Show me an example';
  assert.equal(render('```txt\n[[react:👍]]'), '```txt\n[[react:👍]]');
  assert.equal(parent.reactions, undefined);
});

test('the full picker catalog is accepted by the reaction validator', () => {
  const emoji = emojiCatalog.flatMap(([, value, , , variants]) => [value, ...variants.map(([variant]) => variant)]);
  assert.ok(new Set(emoji).size > 3900);
  assert.ok(chatEmotes.length > 70);
  for (const value of [...emoji, ...chatEmotes.map(([emote]) => emote)]) {
    assert.equal(validChatReaction(value), true, value);
  }
  for (const value of ['hello', 'https://example.com', '<img>', '😀😀']) assert.equal(validChatReaction(value), false);
});

test('owners and agents can use the same emote, including punctuation in a reply marker', () => {
  const target = { id: 'message', role: 'user' };
  const room = { agentIds: ['agent'], messages: [target] };
  const emote = chatEmotes.find(([value]) => value.includes(']'))?.[0] || '(•‿•)';
  setChatReaction(target, 'owner', emote, true);
  const reply = { role: 'agent', agentId: 'agent', parentMessageId: target.id, content: `[[react:${emote}]]` };
  applyAgentChatReaction(room, reply);
  assert.equal(reply.content, '');
  assert.deepEqual(target.reactions, [{ actor: 'owner', emoji: emote }, { actor: 'agent:agent', emoji: emote }]);
  setChatReaction(target, 'owner', emote, false);
  assert.deepEqual(target.reactions, [{ actor: 'agent:agent', emoji: emote }]);
});
