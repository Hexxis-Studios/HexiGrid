import test from 'node:test';
import assert from 'node:assert/strict';
import { respondToDirectRoomRequest } from '../lib/room-direct-reply.mjs';

test('an addressed agent gets one correction when its first reply safely abstains', async () => {
  const calls = [];
  const response = await respondToDirectRoomRequest(async (context, options) => {
    calls.push({context, options});
    return calls.length === 1 ? {ok:true, content:'[NO_REPLY]', retryWithoutSideEffects:true} : {ok:true, content:'ExampleAgent, can you check this?'};
  }, 'conversation', {roomId:'room'}, {addressed:true});
  assert.equal(response.content, 'ExampleAgent, can you check this?');
  assert.equal(calls.length, 2);
  assert.match(calls[1].context, /directly addressed you/);
  assert.equal(calls[1].options.roomId, 'room');
});

test('does not replay actions, approvals, unrelated turns, or aborted turns', async () => {
  for (const [result, config] of [
    [{ok:true, content:'[NO_REPLY]', retryWithoutSideEffects:false}, {addressed:true}],
    [{ok:true, content:'[NO_REPLY]', waitingForChatApproval:true, retryWithoutSideEffects:true}, {addressed:true}],
    [{ok:true, content:'[NO_REPLY]', retryWithoutSideEffects:true}, {addressed:false}],
    [{ok:true, content:'[NO_REPLY]', retryWithoutSideEffects:true}, {addressed:true, signal:AbortSignal.abort()}]
  ]) {
    let calls = 0;
    await respondToDirectRoomRequest(async () => { calls++; return result; }, '', {}, config);
    assert.equal(calls, 1);
  }
});

test('repeated abstention is reported without looping', async () => {
  let calls = 0;
  const result = await respondToDirectRoomRequest(async () => { calls++; return {ok:true, content:'[NO_REPLY]', retryWithoutSideEffects:true}; }, '', {}, {addressed:true});
  assert.equal(calls, 2);
  assert.equal(result.ok, false);
  assert.match(result.error, /without answering/);
});
