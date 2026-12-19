import { normalizeContextScope } from '../public/dated-memory-schema.mjs';
import { memoryLearningReferenceKey } from './memory-learning-worker.mjs';

export const MAX_ROOM_MEMORY_LEARNING_SOURCES = 64;

export function sameMemoryLearningScope(left, right) {
  if (left === null || left === undefined) return right === null || right === undefined;
  if (right === null || right === undefined) return false;
  try {
    const a = normalizeContextScope(left);
    const b = normalizeContextScope(right);
    return a.projectId === b.projectId && (a.topicId || '') === (b.topicId || '');
  } catch { return false; }
}

export function validMemoryLearningMessageReference(reference) {
  if (typeof reference.requestId !== 'string' || !reference.requestId.length ||
      typeof reference.ownerMessageId !== 'string' || !reference.ownerMessageId.length ||
      typeof reference.replyMessageId !== 'string' || !reference.replyMessageId.length ||
      !/^[a-f0-9]{64}$/.test(String(reference.contentDigest || ''))) return false;
  const hasLink = typeof reference.linkId === 'string' || typeof reference.pendingMessageId === 'string';
  if (!hasLink) {
    if (reference.scope === null) return true;
    try { return !normalizeContextScope(reference.scope).topicId; }
    catch { return false; }
  }
  if (typeof reference.linkId !== 'string' || !reference.linkId.length || reference.linkId.length > 160 ||
      typeof reference.pendingMessageId !== 'string' || !reference.pendingMessageId.length || reference.pendingMessageId.length > 160 ||
      reference.scope === null) return false;
  try { return sameMemoryLearningScope(normalizeContextScope(reference.scope), reference.scope); }
  catch { return false; }
}

function jobKeys(jobs) {
  return new Set(Array.isArray(jobs) ? jobs.map(job => job?.key) : []);
}

export function cleanupRoomMemoryLearningReferences(state) {
  let changed = false, keys;
  for (const room of state.rooms || []) {
    if (!room.memoryLearningSources?.length) continue;
    keys ??= jobKeys(state.memoryLearningQueue?.jobs);
    if (pruneRoomMemoryLearningSources(room,keys)) changed = true;
  }
  return changed;
}

export function pruneRoomMemoryLearningSources(room,jobs) {
  const sources = room?.memoryLearningSources;
  if (!Array.isArray(sources) || !sources.length) return false;
  const keys = jobs instanceof Set ? jobs : jobKeys(jobs);
  // Keep the temporary index bounded by references, even for years of chat history.
  const missing = new Set();
  const candidates = sources.filter(ref => {
    if (!ref || !validMemoryLearningMessageReference(ref)) return false;
    if (ref.queueStatus === 'queued') {
      if (!keys.has(memoryLearningReferenceKey(ref))) return false;
    } else if (ref.queueStatus !== 'pending' && ref.queueStatus !== 'skipped') return false;
    missing.add(ref.ownerMessageId);
    missing.add(ref.replyMessageId);
    if (ref.linkId) missing.add(ref.pendingMessageId);
    return true;
  });
  for (let i = (room.messages?.length || 0) - 1; i >= 0 && missing.size; i--) {
    missing.delete(room.messages[i]?.id);
  }
  const retained = missing.size ? candidates.filter(ref =>
    !missing.has(ref.ownerMessageId) && !missing.has(ref.replyMessageId) &&
    (!ref.linkId || !missing.has(ref.pendingMessageId))) : candidates;
  if (retained.length === sources.length && retained.length <= MAX_ROOM_MEMORY_LEARNING_SOURCES) return false;
  room.memoryLearningSources = retained.slice(-MAX_ROOM_MEMORY_LEARNING_SOURCES);
  return true;
}
