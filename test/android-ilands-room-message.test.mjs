import test from 'node:test';
import assert from 'node:assert/strict';

import { ilandsRoomMessage, isIlandsAgent } from '../mobile-android/android-ilands-room.mjs';

test('native iLands message keeps the owner text and routes the reply to the signed room', () => {
  const message = ilandsRoomMessage({
    room: { name: 'Piper Companion QA' },
    content: 'Please answer NORMAL-WAKE-LINK-OK.',
    requestId: 'turn-123'
  });

  assert.match(message, /^\[HexiGrid room turn turn-123\]\nPlease answer NORMAL-WAKE-LINK-OK\./);
  assert.match(message, /Reply in the HexiGrid room "Piper Companion QA" through your existing signed Companion Link\./);
});

test('native DM delivery is limited to iLands-linked agent profiles', () => {
  assert.equal(isIlandsAgent({}, { identity: { framework: 'iLands' } }), true);
  assert.equal(isIlandsAgent({ transport: 'ilands-link' }, {}), true);
  assert.equal(isIlandsAgent({ accountLabel: 'iLands AI' }, {}), true);
  assert.equal(isIlandsAgent({ transport: 'agent-link', accountLabel: 'OpenAI' }, { identity: { framework: 'external-agent' } }), false);
});
