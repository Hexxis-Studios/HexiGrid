import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryLearningReferenceKey } from '../lib/memory-learning-worker.mjs';
import { cleanupRoomMemoryLearningReferences, pruneRoomMemoryLearningSources,
  sameMemoryLearningScope } from '../lib/room-learning-references.mjs';

const messages = ['owner', 'reply', 'pending'].map(id => ({ id }));
const source = { kind: 'room-turn', id: 'room', batchId: 'batch', agentId: 'a', lineageId: 'l',
  requestId: 'r', ownerMessageId: 'owner', replyMessageId: 'reply', scope: null,
  contentDigest: 'a'.repeat(64), queueStatus: 'pending' };
const linked = { ...source, linkId: 'link', pendingMessageId: 'pending', scope: { projectId: 'p', topicId: 't' } };

test('a queued turn requires its own job and lineage, even across rooms', () => {
  const queued = { ...source, queueStatus: 'queued' };
  const rooms = ['room', 'other'].map(id => ({ messages, memoryLearningSources: [
    { ...queued, id }, { ...queued, id, lineageId: 'previous' }] }));
  const state = { rooms, memoryLearningQueue: { jobs: [{ key: memoryLearningReferenceKey(queued) }] } };
  assert.equal(cleanupRoomMemoryLearningReferences(state), true);
  assert.deepEqual(rooms.map(r => r.memoryLearningSources), [[queued], []]);
  const kept = rooms[0].memoryLearningSources;
  assert.equal(cleanupRoomMemoryLearningReferences(state), false);
  assert.equal(rooms[0].memoryLearningSources, kept);
  state.memoryLearningQueue.jobs.length = 0;
  assert.equal(cleanupRoomMemoryLearningReferences(state), true);
  assert.deepEqual(rooms[0].memoryLearningSources, []);
});

test('linked turns require all three messages and a valid scope', () => {
  for (const removed of ['owner', 'reply', 'pending', null]) {
    const room = { messages: messages.filter(m => m.id !== removed),
      memoryLearningSources: [source, linked, { ...linked, scope: null }, { ...source, scope: linked.scope }] };
    pruneRoomMemoryLearningSources(room);
    assert.deepEqual(room.memoryLearningSources, removed === null ? [source, linked] : removed === 'pending' ? [source] : []);
  }
  assert.equal(sameMemoryLearningScope(null, undefined), true);
  assert.equal(sameMemoryLearningScope(linked.scope, { projectId: 'p' }), false);
});

test('filter malformed references before retaining the latest 64 in order', () => {
  const turns = Array.from({ length: 67 }, (_, i) => ({ ...source, batchId: String(i), queueStatus: 'skipped' }));
  const room = { messages, memoryLearningSources: [...turns, null, { ...source, contentDigest: '' },
    { ...source, queueStatus: 'unknown' }] };
  assert.equal(pruneRoomMemoryLearningSources(room), true);
  assert.deepEqual(room.memoryLearningSources, turns.slice(3));
  assert.equal(cleanupRoomMemoryLearningReferences({ rooms: [{}, room] }), false);
});
