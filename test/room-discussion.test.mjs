import test from 'node:test';
import assert from 'node:assert/strict';
import { ROOM_DISCUSSION_GUIDANCE, parseRoomDiscussionDecision } from '../lib/room-discussion.mjs';

test('discussion guidance requires an explicitly assigned first turn before abstaining', () => {
  assert.match(ROOM_DISCUSSION_GUIDANCE, /Answer any direct owner question or assigned turn before considering abstention/);
  assert.match(ROOM_DISCUSSION_GUIDANCE, /Do not use \[NO_REPLY\] to skip an unanswered owner request/);
  assert.match(ROOM_DISCUSSION_GUIDANCE, /Use \[NO_REPLY\] only when the request is already addressed/);
});

test('discussion decisions strip only the final protocol marker', () => {
  assert.deepEqual(parseRoomDiscussionDecision('A tradeoff is review latency. [CONTINUE]'), {
    text: 'A tradeoff is review latency.', decision: 'CONTINUE'
  });
  assert.deepEqual(parseRoomDiscussionDecision('The owner must choose the budget. [INPUT]'), {
    text: 'The owner must choose the budget.', decision: 'INPUT'
  });
  assert.deepEqual(parseRoomDiscussionDecision('[NO_REPLY]'), { text: '', decision: 'NO_REPLY' });
});
