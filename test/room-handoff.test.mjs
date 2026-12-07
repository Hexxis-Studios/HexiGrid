import test from 'node:test';
import assert from 'node:assert/strict';
import { ownerQuotedRoomHandoff, parseNaturalRoomHandoff, parseRoomHandoff, roomHandoffPrompt } from '../lib/room-handoff.mjs';

test('verbatim owner relay supports a preface and uses only a uniquely selected next agent', () => {
  const content = 'QA directed handoff. Tracie, ask Serenity this exact question: “Which equation was saved?” Serenity, answer using the earlier reply.';
  const participants = [{id:'local',name:'Tracie'},{id:'link',name:'Serenity Rose'}];
  const options = {senderId:'local',participants,upcomingIds:['link']};
  assert.equal(ownerQuotedRoomHandoff(content, options)?.question, 'Which equation was saved?');
  assert.equal(ownerQuotedRoomHandoff(content, {...options,upcomingIds:[]}), null);
  assert.equal(ownerQuotedRoomHandoff(content, {...options,participants:[...participants,{id:'another',name:'Serenity Vale'}]}), null);
  assert.equal(ownerQuotedRoomHandoff(content.replace('QA directed handoff. ', 'Tracie, first verify the source. '), options), null);
});

test('ordinary addressed questions route only to an unambiguous room member', () => {
  const participants = [{id:'a',name:'Tracie'}, {id:'b',name:'Serenity Rose'}];
  const parsed = parseNaturalRoomHandoff('Serenity, is 11 + 4 = 15?', {senderId:'a',participants});
  assert.equal(parsed.recipientId,'b');
  assert.equal(parsed.question,'is 11 + 4 = 15?');
  assert.equal(parsed.visibleContent,'Serenity, is 11 + 4 = 15?');
  assert.equal(parseNaturalRoomHandoff('Serenity, thanks for checking.', {senderId:'a',participants}),null);
  assert.equal(parseNaturalRoomHandoff('Tracie, is that right?', {senderId:'a',participants}),null);
  assert.equal(parseNaturalRoomHandoff('Serenity, is that right?', {senderId:'a',participants:[...participants,{id:'c',name:'Serenity Vale'}]}),null);
});

test('handoff instructions only name other in-room agents and explain decline behavior', () => {
  const prompt = roomHandoffPrompt([{ id: 'serenity', name: 'Serenity' }, { id: 'atlas', name: 'Atlas' }], 'serenity');
  assert.match(prompt, /send that question to them even if you already know the answer/);
  assert.match(prompt, /Put any final discussion marker after the block/);
  assert.match(prompt, /atlas/);
  assert.doesNotMatch(prompt, /Serenity \(id/);
  assert.match(prompt, /answer or decline/);
  assert.equal(roomHandoffPrompt([{ id: 'serenity', name: 'Serenity' }], 'serenity'), '');
  assert.equal(roomHandoffPrompt([{ id: 'atlas', name: 'Atlas' }], 'serenity', true), '');
});

test('only one exact, non-self handoff to an allowed room participant is accepted', () => {
  const block = '<hexigrid_handoff to="atlas">Please check the evidence.</hexigrid_handoff>';
  assert.deepEqual(parseRoomHandoff(`I found a likely issue.\n${block}`, { senderId: 'serenity', participantIds: ['serenity', 'atlas'] }), {
    reply: 'I found a likely issue.', recipientId: 'atlas', question: 'Please check the evidence.'
  });
  assert.equal(parseRoomHandoff(block, { senderId: 'atlas', participantIds: ['atlas', 'serenity'] }), null);
  assert.equal(parseRoomHandoff(block, { senderId: 'serenity', participantIds: ['serenity'] }), null);
  assert.equal(parseRoomHandoff(`${block}\n${block}`, { senderId: 'serenity', participantIds: ['serenity', 'atlas'] }), null);
  assert.equal(parseRoomHandoff('<hexigrid_handoff to="atlas"> </hexigrid_handoff>', { senderId: 'serenity', participantIds: ['atlas'] }), null);
});
