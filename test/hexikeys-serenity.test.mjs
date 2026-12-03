import test from 'node:test';
import assert from 'node:assert/strict';
import { createEmbeddedHexiKeysAddon } from '../lib/hexikeys-addon.mjs';
import { validateHexiKeysCaptureRequest } from '../lib/hexikeys-bridge.mjs';

test('signed agent capture requests queue only bounded metadata for the embedded owner page', async () => {
  const calls = [], receipts = [];
  const connection = { id: 'signed-link-fixture', agentId: 'exampleagent-fixture' };
  const now = Date.now();
  const addon = createEmbeddedHexiKeysAddon({
    vault: { status: async () => ({ unlocked: true }), consumeReference: async () => ({ value: 'never-returned-here' }) },
    authorize: async (operation, context) => { calls.push({ operation, actor: context.connection?.agentId || 'owner' }); },
    recordReceipt: receipt => receipts.push(receipt), now: () => now,
  });
  const request = { requestId: 'a'.repeat(32), title: 'Synthetic API key', category: 'API key', fieldLabel: 'Access token',
    requestedBy: 'Owner agent Link fixture', expiresAt: Math.floor(now / 1000) + 30 };
  assert.equal(Object.isFrozen(validateHexiKeysCaptureRequest(request)), true);
  assert.deepEqual(await addon.requestCapture(request, { connection }), { opened: true });
  const queued = await addon.captureRequests({ connection });
  assert.deepEqual(queued, [request]);
  assert.equal(Object.hasOwn(queued[0], 'value'), false);
  assert.equal(JSON.stringify(queued).includes('never-returned-here'), false);
  assert.deepEqual(calls, [
    { operation: 'use', actor: 'exampleagent-fixture' },
    { operation: 'use', actor: 'exampleagent-fixture' },
    { operation: 'read', actor: 'exampleagent-fixture' },
  ]);
  assert.equal(receipts[0].action, 'capture-request');
  await assert.rejects(Promise.resolve().then(() => validateHexiKeysCaptureRequest({ ...request, value: 'must-not-be-accepted' })));
});

test('embedded owner capture queue expires and disappears when dismissed', async () => {
  let now = Date.now();
  const addon = createEmbeddedHexiKeysAddon({ vault: { status: async () => ({ unlocked: true }), consumeReference: async () => ({}) },
    authorize: async () => {}, now: () => now });
  const request = { requestId: 'b'.repeat(32), title: 'Temporary form', category: 'Password', fieldLabel: 'Password', requestedBy: 'You, on this computer', expiresAt: Math.floor(now / 1000) + 30 };
  await addon.requestCapture(request, {});
  assert.equal((await addon.captureRequests({})).length, 1);
  assert.equal(await addon.dismissCapture(request.requestId, {}), true);
  assert.equal((await addon.captureRequests({})).length, 0);
  await addon.requestCapture({ ...request, requestId: 'c'.repeat(32), expiresAt: Math.floor(now / 1000) + 30 }, {});
  now += 31_000;
  assert.equal((await addon.captureRequests({})).length, 0);
});
