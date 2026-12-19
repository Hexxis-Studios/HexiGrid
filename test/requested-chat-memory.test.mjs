import test from 'node:test';
import assert from 'node:assert/strict';
import { requestedChatMemory, explicitRecallDigest } from '../lib/requested-chat-memory.mjs';
function caseData(){
  const agent={id:'a',learnFromConversations:true,useMemories:true};
  const owner={role:'user',id:'source',createdAt:'2026-01-01',content:'Remember the Orchard lantern for the next chat only. Correction, saffron 82.'};
  const source={id:'one',agentIds:['a'],messages:[owner]};
  source.messages.push({role:'agent',agentId:agent.id,parentMessageId:owner.id,content:'noted',recallDigest:explicitRecallDigest(source,agent,'l',owner.id)});
  const target={id:'two',agentIds:['a'],messages:[{role:'user',id:'q',createdAt:'2026-01-02',content:'What was the Orchard lantern color?'}]};
  return {rooms:[source,target],target,agent,lineageId:'l',parentId:'q'};
}
test('a named detail can be recalled in the next private chat without a local model',()=>{
  const data=caseData();
  assert.match(requestedChatMemory(data),/saffron 82/);
  data.rooms.push({id:'three',agentIds:['a'],messages:[{...data.target.messages[0],createdAt:'2026-01-03'}]});
  data.target=data.rooms[2];
  assert.equal(requestedChatMemory(data),'');
});
test('recall excludes out-of-scope, unrelated, unrequested and unsafe messages',()=>{
  for(const change of [
    d=>d.rooms[0].archived=true,d=>d.target.agentIds.push('b'),d=>d.rooms[0].agentIds=['b'],
    d=>d.rooms[0].memoryProjectId='elsewhere',d=>d.lineageId='different',
    d=>d.agent.useMemories=false,d=>d.agent.learnFromConversations=false,
    d=>d.rooms[0].messages[1].recallDigest='',
    d=>d.rooms[0].messages[0].content='The Orchard lantern was orange',
    d=>d.rooms[0].messages[0].content='Remember the Orchard lantern password',
    d=>d.target.messages[0].content='What about tomorrow?',
    d=>d.rooms[0].messages[0].role='agent'
  ]){
    const data=caseData();change(data);
    assert.equal(requestedChatMemory(data),'',String(change));
  }
});
test('only explicit, safe owner requests are marked at reply time',()=>{
  const {rooms:[source],agent,lineageId}=caseData();
  for(const text of ['Do not remember this','Can you remember that?', 'Remember the password for the next chat', 'The compass is green']){
    source.messages[0].content=text;
    assert.equal(explicitRecallDigest(source,agent,lineageId,'source'),undefined);
  }
});
test('modifying the source after completion invalidates recall',()=>{
  const data=caseData();
  data.rooms[0].messages[0].content='Remember the Orchard lantern is now grey';
  assert.equal(requestedChatMemory(data),'');
});

function remember(data, content, createdAt, room = data.rooms[0]) {
  const id = 'owner-' + createdAt;
  room.messages.push({role:'user', id, createdAt, content, memoryProjectId:room.memoryProjectId});
  const recallDigest = explicitRecallDigest(room, data.agent, data.lineageId, id);
  room.messages.push({role:'agent', agentId:data.agent.id, parentMessageId:id, content:'Noted.', recallDigest});
  return recallDigest;
}

function invoices() {
  const data = caseData();
  data.rooms[0].messages = [];
  data.target.messages[0].content = 'Which folder does Aster use for monthly invoices?';
  remember(data, 'Remember Aster uses the blue folder for monthly invoices.', '2026-01-01T10:00:00Z');
  return data;
}

test('a verified explicit correction wins over a longer word match across private chats in either room order', () => {
  const data = invoices();
  const other = {id:'other', agentIds:['a'], messages:[]};
  data.rooms.push(other);
  remember(data, 'Remember this correction: Aster uses green for invoices.', '2026-01-01T12:00:00Z', other);
  remember(data, 'Remember this correction: Riley uses the red folder for invoices.', '2026-01-01T13:00:00Z', other);
  for (const rooms of [data.rooms, data.rooms.toReversed()]) {
    const prompt = requestedChatMemory({...data, rooms});
    assert.match(prompt, /green/);
    assert.doesNotMatch(prompt, /blue|red for invoices/);
  }
});

test('an unverified or out-of-scope correction cannot replace a verified request', () => {
  for (const change of [
    room => room.messages[1].recallDigest = '',
    room => room.messages[0].content += ' Extra text.',
    room => room.messages[1].delivery = 'failed',
    room => room.agentIds.push('b'),
    room => room.archived = true,
    room => room.memoryProjectId = 'other',
    room => room.messages[1].agentId = 'b'
  ]) {
    const data = invoices();
    const other = {id:'other', agentIds:['a'], messages:[]};
    data.rooms.push(other);
    remember(data, 'Remember this correction: Aster uses green for invoices.', '2026-01-01T12:00:00Z', other);
    change(other);
    assert.match(requestedChatMemory(data), /blue/, String(change));
  }
});

test('an immediate correction inherits the verified subject, including through a second correction', () => {
  const data = invoices();
  assert.ok(remember(data, 'Correction: use green for invoices from now on.', '2026-01-01T11:00:00Z'));
  assert.ok(remember(data, 'Correction: use amber for invoices.', '2026-01-01T12:00:00Z'));
  data.target.messages[0].content = 'Which folder does Aster use?';
  const prompt = requestedChatMemory(structuredClone(data));
  assert.match(prompt, /amber/);
  assert.doesNotMatch(prompt, /blue|green/);
  data.rooms[0].messages[0].content += ' Edited.';
  assert.equal(requestedChatMemory(data), '');
});

test('a bare correction must be safe, related and directly follow a verified request', () => {
  for (const content of ['Correction: the weather is clear.', 'Correction: the invoices password is green.',
    'Correction: Riley uses red for invoices.',
    'Use green for invoices.', 'Correction: use green for invoices. My personal detail is private.']) {
    assert.equal(remember(invoices(), content, '2026-01-01T11:00:00Z'), undefined, content);
  }
  for (const change of [
    room => room.messages[1].recallDigest = '',
    room => room.messages[1].delivery = 'failed',
    room => room.messages.push({id:'another', role:'user', content:'Let us change the subject.'}),
    room => room.messages[0].memoryProjectId = 'other'
  ]) {
    const data = invoices();
    change(data.rooms[0]);
    assert.equal(remember(data, 'Correction: use green for invoices.', '2026-01-01T11:00:00Z'), undefined);
  }
});

test('later unrelated facts and a correction after the question cannot supersede the best match', () => {
  const data = invoices();
  remember(data, 'Remember Aster reviews invoices on Tuesdays.', '2026-01-01T11:00:00Z');
  remember(data, 'Remember Aster invoices have a correction column.', '2026-01-01T12:00:00Z');
  remember(data, 'Remember this correction: Aster now uses green for invoices.', '2026-01-03');
  assert.match(requestedChatMemory(data), /blue/);
});

test('a correction cannot extend a next-chat-only request', () => {
  const data = caseData();
  assert.ok(remember(data, 'Correction: the lantern is teal.', '2026-01-01T11:00:00Z'));
  assert.match(requestedChatMemory(data), /teal/);
  const later = {id:'third', agentIds:['a'], messages:[{...data.target.messages[0], createdAt:'2026-01-03'}]};
  data.rooms.push(later);
  assert.equal(requestedChatMemory({...data, target:later}), '');
});

test('a later amendment or late completion cannot erase the fact known when an earlier question was dispatched', () => {
  for (const time of ['2026-01-01T15:00:00Z', '2026-01-03']) {
    const data = caseData();
    assert.ok(remember(data, 'Correction: the lantern is teal.', time));
    data.rooms[0].messages.at(-1).createdAt = '2026-01-03';
    assert.match(requestedChatMemory(data), /saffron/);
    data.target.messages[0].createdAt = '2026-01-04';
    assert.match(requestedChatMemory(data), /teal/);
  }
});

test('many next-chat requests skip intervening turns in their own room and expire in other rooms', () => {
  const data = caseData();
  for (let n = 0; n < 600; n++) {
    const at = new Date(Date.UTC(2026,0,1,1,0,n)).toISOString();
    assert.ok(remember(data, 'Remember for the next chat only, the orchard lantern label is choice-' + n, at));
  }
  assert.match(requestedChatMemory(data), /choice-599/);
  const earlier = { id: 'earlier', agentIds:['a'], messages:[{...data.target.messages[0],createdAt:'2026-01-01T12:00:00Z'}] };
  data.rooms.push(earlier);
  assert.equal(requestedChatMemory(data), '');
  assert.match(requestedChatMemory({...data, target:earlier}), /choice-599/);
});
