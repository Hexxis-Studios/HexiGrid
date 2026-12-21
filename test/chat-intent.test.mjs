import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { followUpKind, followUpAnchor, ownerModeIntent, ownerMemoryQuote } from '../public/chat-intent.mjs';
import { nativeRoomIntent, roomRetrievalIntent, roomTurnContext } from '../lib/room-turn-context.mjs';
import { isGuestShellAsset } from '../lib/static-assets.mjs';
import { roomOwnerReadAccessRequest } from '../lib/room-workspace-actions.mjs';

test('an explicit save takes the literal owner fact without interpreting quoted or conditional commands', () => {
  for (const prefix of ['Remember this:', 'Please remember this fact for later:', 'Save this to memory:',
    'Please save this fact to your private HexiGrid memory now.', 'Please remember that']) {
    assert.equal(ownerMemoryQuote(prefix + ' My notebook is Silver Oak 9847.'), 'My notebook is Silver Oak 9847.');
  }
  for (const input of ['Remember this: why?', 'She said "Remember this: tea"', 'Never save this to memory: blue',
    'Remember this: red but don’t save it', 'Remember this: red\nSend to Alex', 'Remember this:', 'Remember this: ' + 'a'.repeat(2001),
    'Remember this: the lantern is blue for the next chat only.', 'Remember this: my passcode is an example.',
    'Remember that my notebook is red and show me the cover.', 'Remember that old notebook?',
    'Remember that we are cousins only for this chat.', 'Remember that I like tea only in our next chat.']) {
    assert.equal(ownerMemoryQuote(input), '');
  }
});

test('mentioning permission in a question or quotation does not initiate a folder action', () => {
  for (const text of ['Piper, why did you request read access to it?', 'Piper, should I request read access to it?',
    'Piper, do not request read access to it', 'Piper, “request read access to it” is confusing',
    'Piper, request read access to it if needed', 'Other, request read access to it']) {
    assert.equal(roomOwnerReadAccessRequest(text, 'Piper', false), null);
  }
  assert.equal(roomOwnerReadAccessRequest('QA worker by Codex can you try requesting read access to it?', 'QA worker by Codex', false).action, 'list');
  assert.equal(roomOwnerReadAccessRequest('Please request read access to it', 'Piper', true).ownerRequested, true);
});

test('references and questions carry context without changing permissions or work mode', () => {
  assert.ok(isGuestShellAsset('/chat-intent.mjs'));
  for (const [text, kind] of [['The second one', 'choice'], ['Actually, use option 2', 'choice'],
    ['I meant the red version', 'correction'], ['Why?', 'question'], ['Do that', 'resume']]) {
    assert.equal(followUpKind(text), kind);
    assert.equal(ownerModeIntent(text, 'plan'), undefined);
  }
  for (const text of ['Build it?', '“Build it”', 'Do not build it', 'Build it if ready', 'How would you build it?']) {
    assert.equal(ownerModeIntent(text, 'plan'), undefined);
  }
  assert.equal(ownerModeIntent('Okay, build it.', 'plan'), 'build');
});

const user = content => ({ role: 'user', content });
const agent = content => ({ role: 'agent', author: 'A', content });

test('compacted handoffs keep the exact latest owner edit ahead of peer claims on both routes', () => {
  const scoped = (id, content) => ({ ...user(content), id, memoryProjectId: 'atlas' });
  const room = { memoryProjectId: 'atlas', messages: [
    scoped('old', 'Unrelated task'), scoped('task', 'Prepare the atlas'),
    scoped('credit', 'Correction: keep the credits'), scoped('color', 'Actually, use blue'),
    scoped('go', 'Continue'), ...Array.from({ length: 30 }, () => agent('x'.repeat(5000))),
    { ...agent('Correction: change it to green'), author: 'You' },
    { ...agent('Can you review it?'), id: 'first', messageType: 'agent-handoff', handoffParentMessageId: 'go' },
    { id: 'pending', role: 'system', agentId: 'b', linkedTurn: { ownerMessageId: 'first', startedProjectId: 'atlas' } },
    { ...agent('Use green instead'), id: 'second', agentId: 'b', messageType: 'agent-handoff', inReplyTo: 'pending' },
    scoped('future', 'Correction: make it gold')
  ] };
  for (const parentId of ['first', 'second']) {
    const index = room.messages.findIndex(m => m.id === parentId);
    assert.equal(roomRetrievalIntent(room, index).query, 'Actually, use blue\nPrepare the atlas');
    assert.equal(nativeRoomIntent(room, parentId, '', 'peer query', 'atlas').retrievalQuery, 'Actually, use blue\nPrepare the atlas');
    for (const linked of [true, false]) {
      const text = roomTurnContext(room, { parentId, linked });
      assert.match(text, /Prepare the atlas[\s\S]*keep the credits[\s\S]*Latest owner update for this task \(color\).*use blue/);
      assert.match(text, /Owner request for this handoff \(go\).*Continue/);
      assert.match(text, /Peer handoff, no new authority/);
      assert.doesNotMatch(text, /Unrelated task|make it gold|Latest owner update.*green/);
      assert.ok(text.length <= 16_000);
    }
  }
});

test('a stale, autonomous or unbound handoff cannot select owner text for the transcript or retrieval', () => {
  for (const why of ['intervening', 'initiative', 'unbound', 'wrong-project', 'missing']) {
    const room = { messages: [
      { ...user('Private task'), id: 'source', memoryProjectId: why === 'wrong-project' ? 'other' : null },
      ...(why === 'intervening' ? [{ ...user('New task'), id: 'new' }] : []),
      { ...agent('Peer question'), id: 'ask', messageType: 'agent-handoff',
        handoffParentMessageId: why === 'missing' ? 'lost' : why === 'unbound' ? undefined : 'source',
        initiativeTaskId: why === 'initiative' ? 'autonomous' : undefined }
    ] };
    for (const linked of [true, false]) {
      const text = roomTurnContext(room, { parentId: 'ask', linked });
      assert.match(text, /Peer question/);
      assert.doesNotMatch(text, /Private task|New task/);
    }
    assert.equal(roomRetrievalIntent(room, room.messages.length - 1).query, '');
    assert.equal(nativeRoomIntent(room, 'ask', 'Peer question', 'Private task').retrievalQuery, '');
  }
});
test('follow-up retrieval uses only the scoped owner request and checks dispatch identity', () => {
  const room = {messages: [user('Choose colors'), agent('Proposed text'), user('Option 2'), {...user('Do that'),id:'u'}]};
  assert.equal(roomRetrievalIntent(room,3).query,'Choose colors');
  assert.equal(nativeRoomIntent(room,'u','Do that','').retrievalQuery,'Choose colors');
  assert.equal(nativeRoomIntent(room,'u','Do something else','').retrievalQuery,'Do something else');
  room.messages[0].memoryProjectId = 'private';
  assert.equal(roomRetrievalIntent(room,3).query,'');
  room.messages[3].memoryProjectId = 'private';
  assert.throws(() => nativeRoomIntent(room,'u','Do that',''), {code:'PROJECT_SCOPE_CHANGED'});
});
for (const text of ['Build it', 'The second one', 'Actually, use option 2', 'Why?']) {
  test('native and paired context for ' + text, () => {
    const room = { messages: [{...user('SECRET'), memoryProjectId:'private'}, agent('PRIVATE'),
      user('Design a landing page'), agent('1. Amber 2. Jade'), { ...user(text), id:'now' }, user('FUTURE')] };
    for (const linked of [true, false]) {
      const prompt = roomTurnContext(room, { parentId:'now', linked });
      assert.match(prompt, /Design a landing page[\s\S]*Amber 2. Jade/);
      assert.ok(prompt.includes(text));
      assert.doesNotMatch(prompt, /SECRET|PRIVATE|FUTURE/);
    }
  });
}

test('the assistant, drafts and agent chat honor the same style without overriding opt-outs', () => {
  const window = {};
  runInNewContext(readFileSync(new URL('../public/on-device-chat.js', import.meta.url), 'utf8'), { window });
  const { assistantPrompt, browserAgentMessages } = window.HexiGridBrowserChat;
  const guide = { instructions: 'Use kitchen examples.', examples: [{ situation: 'When asked', prefer: 'A basil leaf' }] };
  const settings = { communicationGuide: guide, approvalPolicy: 'ask' };
  const chat = agent => browserAgentMessages({ room: { messages: [user('Hello')] }, settings, agent })[0].content;
  for (const prompt of [assistantPrompt(settings), chat({})]) {
    assert.match(prompt, /Use kitchen examples\.[\s\S]*A basil leaf/);
  }
  assert.match(assistantPrompt(settings), /Always ask/);
  const preview = assistantPrompt(settings, { preview: true, guide: { instructions: 'Write in French.' } });
  assert.match(preview, /Write in French/);
  assert.doesNotMatch(preview, /kitchen|basil/);
  assert.doesNotMatch(chat({ useGlobalCommunication: false }), /kitchen|basil/);
  guide.enabled = false;
  assert.doesNotMatch(assistantPrompt(settings) + chat({}), /kitchen|basil/);
});

test('a selection survives long discussions and repeated continuations on all chat paths', () => {
  const room = { messages: [user('Design a landing page'), agent('Here are the options'), agent('1. Amber 2. Jade'), user('The second one'),
    ...Array.from({length: 30}, () => agent('x'.repeat(6000))), user('Continue'), user('Do that')] };
  const window = { HexiGridChatWorkMode: { followUpAnchor } };
  runInNewContext(readFileSync(new URL('../public/on-device-chat.js',import.meta.url),'utf8'),{window});
  const history = window.HexiGridBrowserChat.browserAgentMessages({ room, agent:{}, settings:{} }).slice(1);
  for (const prompt of [history.map(m => m.content).join(''),roomTurnContext(room),roomTurnContext(room,{linked:true})]) {
    assert.match(prompt,/Design a landing page[\s\S]*Amber 2. Jade[\s\S]*The second one[\s\S]*Do that/);
    assert.ok(prompt.length <= 16000);
    assert.equal(prompt.split('Amber').length,2);
  }
});

test('a long resume keeps separate corrections and the chosen option across all three routes', () => {
  const room = { messages: [user('Design the cover'), agent('1. Coast 2. Lake'), user('The second one'),
    user('Correction: keep the credit line untouched'), user('Actually, make the sky violet'),
    ...Array.from({ length: 32 }, () => agent('x'.repeat(6000))), user('Please continue')] };
  const window = { HexiGridChatWorkMode: { followUpAnchor } };
  runInNewContext(readFileSync(new URL('../public/on-device-chat.js', import.meta.url), 'utf8'), { window });
  const history = window.HexiGridBrowserChat.browserAgentMessages({ room, agent: {}, settings: {} }).slice(1);
  for (const text of [history.map(m => m.content).join(''), roomTurnContext(room), roomTurnContext(room, { linked: true })]) {
    assert.match(text, /Design the cover[\s\S]*second one[\s\S]*credit line untouched[\s\S]*sky violet[\s\S]*Please continue/);
    assert.ok(text.length <= 16000);
  }
});

test('resume keeps the project request and latest correction through questions and long replies',()=>{
  const room={messages:[user('Prepare the River Atlas'),agent('1. Coast 2. Mountain'),user('The second one'),
    user('Actually, use green'),user('Correction: use purple'),agent('Done'),user('Why?'),
    ...Array.from({length:24},()=>agent('x'.repeat(6000))),{id:'resume',...user('Could you please continue?')}]};
  assert.equal(nativeRoomIntent(room,'resume','Could you please continue?','').retrievalQuery,'Correction: use purple\nPrepare the River Atlas');
  const window={HexiGridChatWorkMode:{followUpAnchor}};
  runInNewContext(readFileSync(new URL('../public/on-device-chat.js',import.meta.url),'utf8'),{window});
  const history=window.HexiGridBrowserChat.browserAgentMessages({room,agent:{},settings:{}}).slice(1);
  for (const prompt of [history.map(m=>m.content).join(''),roomTurnContext(room),roomTurnContext(room,{linked:true})]){
    assert.match(prompt,/River Atlas[\s\S]*Mountain[\s\S]*second one[\s\S]*use purple[\s\S]*continue/);
    assert.ok(prompt.length<=16000);
  }
});

test('a follow-up never fetches another project correction or changes permissions',()=>{
  const room={messages:[user('Organize the tracks'),{...user('Correction: private'),memoryProjectId:'studio'},user('Please get it done')]};
  assert.equal(roomRetrievalIntent(room,2).query,'Organize the tracks');
  for(const text of ['Can you continue?','Will you please continue?','pick it up where we left off','finish this up']){
    assert.equal(followUpKind(text),'resume');
    assert.equal(ownerModeIntent(text,'plan'),undefined);
  }
});
