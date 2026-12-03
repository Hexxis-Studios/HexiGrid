import test from 'node:test';
import assert from 'node:assert/strict';
import { parseNaturalRoomHandoff, parseRoomHandoff, roomHandoffPrompt } from '../lib/room-handoff.mjs';

test('ordinary addressed questions route only to an unambiguous room member', () => {
  const participants = [{id:'a',name:'Tracie'}, {id:'b',name:'ExampleAgent Rose'}];
  const parsed = parseNaturalRoomHandoff('ExampleAgent, is 11 + 4 = 15?', {senderId:'a',participants});
  assert.equal(parsed.recipientId,'b');
  assert.equal(parsed.question,'is 11 + 4 = 15?');
  assert.equal(parsed.visibleContent,'ExampleAgent, is 11 + 4 = 15?');
  assert.equal(parseNaturalRoomHandoff('ExampleAgent, thanks for checking.', {senderId:'a',participants}),null);
  assert.equal(parseNaturalRoomHandoff('Tracie, is that right?', {senderId:'a',participants}),null);
  assert.equal(parseNaturalRoomHandoff('ExampleAgent, is that right?', {senderId:'a',participants:[...participants,{id:'c',name:'ExampleAgent Vale'}]}),null);
});

test('handoff instructions only name other in-room agents and explain decline behavior', () => {
  const prompt = roomHandoffPrompt([{ id: 'exampleagent', name: 'ExampleAgent' }, { id: 'atlas', name: 'Atlas' }], 'exampleagent');
  assert.match(prompt, /atlas/);
  assert.doesNotMatch(prompt, /ExampleAgent \(id/);
  assert.match(prompt, /answer or decline/);
  assert.equal(roomHandoffPrompt([{ id: 'exampleagent', name: 'ExampleAgent' }], 'exampleagent'), '');
  assert.equal(roomHandoffPrompt([{ id: 'atlas', name: 'Atlas' }], 'exampleagent', true), '');
});

test('only one exact, non-self handoff to an allowed room participant is accepted', () => {
  const block = '<hexigrid_handoff to="atlas">Please check the evidence.</hexigrid_handoff>';
  assert.deepEqual(parseRoomHandoff(`I found a likely issue.\n${block}`, { senderId: 'exampleagent', participantIds: ['exampleagent', 'atlas'] }), {
    reply: 'I found a likely issue.', recipientId: 'atlas', question: 'Please check the evidence.'
  });
  assert.equal(parseRoomHandoff(block, { senderId: 'atlas', participantIds: ['atlas', 'exampleagent'] }), null);
  assert.equal(parseRoomHandoff(block, { senderId: 'exampleagent', participantIds: ['exampleagent'] }), null);
  assert.equal(parseRoomHandoff(`${block}\n${block}`, { senderId: 'exampleagent', participantIds: ['exampleagent', 'atlas'] }), null);
  assert.equal(parseRoomHandoff('<hexigrid_handoff to="atlas"> </hexigrid_handoff>', { senderId: 'exampleagent', participantIds: ['atlas'] }), null);
});
