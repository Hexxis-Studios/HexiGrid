import test from 'node:test';
import assert from 'node:assert/strict';
import { ownerQuotedRoomHandoff, parseNaturalRoomHandoff, parseRoomHandoff, roomHandoffPrompt } from '../lib/room-handoff.mjs';

test('verbatim owner relay supports a preface and uses only a uniquely selected next agent', () => {
  const content = 'QA directed handoff. Tracie, ask Aster this exact question: “Which equation was saved?” Aster, answer using the earlier reply.';
  const participants = [{id:'local',name:'Tracie'},{id:'link',name:'Aster Rose'}];
  const options = {senderId:'local',participants,upcomingIds:['link']};
  assert.equal(ownerQuotedRoomHandoff(content, options)?.question, 'Which equation was saved?');
  assert.equal(ownerQuotedRoomHandoff(content, {...options,upcomingIds:[]}), null);
  assert.equal(ownerQuotedRoomHandoff(content, {...options,participants:[...participants,{id:'another',name:'Aster Vale'}]}), null);
  assert.equal(ownerQuotedRoomHandoff(content.replace('QA directed handoff. ', 'Tracie, first verify the source. '), options), null);
});

test('ordinary addressed questions route only to an unambiguous room member', () => {
  const participants = [{id:'a',name:'Tracie'}, {id:'b',name:'Aster Rose'}];
  const parsed = parseNaturalRoomHandoff('Aster, is 11 + 4 = 15?', {senderId:'a',participants});
  assert.equal(parsed.recipientId,'b');
  assert.equal(parsed.question,'is 11 + 4 = 15?');
  assert.equal(parsed.visibleContent,'Aster, is 11 + 4 = 15?');
  assert.equal(parseNaturalRoomHandoff('Aster, thanks for checking.', {senderId:'a',participants}),null);
  assert.equal(parseNaturalRoomHandoff('Tracie, is that right?', {senderId:'a',participants}),null);
  assert.equal(parseNaturalRoomHandoff('Aster, is that right?', {senderId:'a',participants:[...participants,{id:'c',name:'Aster Vale'}]}),null);
});

test('handoff instructions only name other in-room agents and explain decline behavior', () => {
  const prompt = roomHandoffPrompt([{ id: 'aster', name: 'Aster' }, { id: 'atlas', name: 'Atlas' }], 'aster');
  assert.match(prompt, /send that question to them even if you already know the answer/);
  assert.match(prompt, /Put any final discussion marker after the block/);
  assert.match(prompt, /atlas/);
  assert.doesNotMatch(prompt, /Aster \(id/);
  assert.match(prompt, /answer or decline/);
  assert.equal(roomHandoffPrompt([{ id: 'aster', name: 'Aster' }], 'aster'), '');
  assert.equal(roomHandoffPrompt([{ id: 'atlas', name: 'Atlas' }], 'aster', true), '');
});

test('only one exact, non-self handoff to an allowed room participant is accepted', () => {
  const block = '<hexigrid_handoff to="atlas">Please check the evidence.</hexigrid_handoff>';
  assert.deepEqual(parseRoomHandoff(`I found a likely issue.\n${block}`, { senderId: 'aster', participantIds: ['aster', 'atlas'] }), {
    reply: 'I found a likely issue.', recipientId: 'atlas', question: 'Please check the evidence.'
  });
  assert.equal(parseRoomHandoff(block, { senderId: 'atlas', participantIds: ['atlas', 'aster'] }), null);
  assert.equal(parseRoomHandoff(block, { senderId: 'aster', participantIds: ['aster'] }), null);
  assert.equal(parseRoomHandoff(`${block}\n${block}`, { senderId: 'aster', participantIds: ['aster', 'atlas'] }), null);
  assert.equal(parseRoomHandoff('<hexigrid_handoff to="atlas"> </hexigrid_handoff>', { senderId: 'aster', participantIds: ['atlas'] }), null);
});
