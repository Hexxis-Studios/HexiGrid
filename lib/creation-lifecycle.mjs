import { open, unlink } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const jobs = new WeakMap();
const conflict = message => Object.assign(new Error(message), {status:409});

export function beginCreation(workspace, sessionId, key, requestId) {
  const current = jobs.get(workspace) || new Map();
  if (current.has(key)) throw conflict('A creation is already in progress here.');
  if (requestId && [...current.values()].some(job => job.requestId === requestId))
    throw conflict('This request is already running.');
  const controller = new AbortController();
  const job = {requestId, sessionId, controller, saving:false};
  current.set(key, job);
  jobs.set(workspace,current);
  return {
    signal: controller.signal,
    startSaving() { controller.signal.throwIfAborted(); job.saving = true; },
    finish() { if (current.get(key) === job) current.delete(key); }
  };
}

export function stopCreation(workspace, sessionId, requestId) {
  if (!sessionId || !requestId) return false;
  const job = [...(jobs.get(workspace)?.values() || [])].find(j => j.sessionId === sessionId && j.requestId === requestId);
  if (!job || job.saving) return false;
  job.controller.abort(conflict('Creation stopped. The provider may still count this request.'));
  return true;
}

// Publish the file and its conversation records together. Never delete a pre-existing destination.
export async function saveCreation({workspace, mediaDir, bytes, item, messages, receipt, activity, usage, saveState, check, job}) {
  const file = path.join(mediaDir,item.filename);
  const handle = await open(file,'wx',0o600);
  let committed = false;
  function apply(target) {
    if (messages.length) target.rooms.find(room => room.id === item.roomId).messages.push(...messages);
    target.media.unshift(item);
    target.receipts = [receipt, ...(target.receipts || [])].slice(0,10000);
    target.activity = [activity, ...(target.activity || [])].slice(0,80);
    if (usage) target.usage = [...target.usage,usage].slice(-10000);
    return target;
  }
  try {
    try {
      await handle.writeFile(bytes, {signal:job.signal});
      await handle.sync();
    } finally { await handle.close(); }
    check();
    job.startSaving();
    // Only repeat the guarded local publication. The provider and file write run once.
    for (const wait of [0,250,750]) {
      if (wait) await delay(wait);
      check();
      try {
        await saveState({
          assertAuthorized:check, prepareSnapshot:apply,
          commit() { committed = true; apply(workspace); }
        });
        break;
      } catch (error) {
        if (committed || wait === 750 || error.status ||
            !['EBUSY','EPERM','EACCES','EMFILE','ENFILE'].includes(error.code)) throw error;
      }
    }
  } finally {
    if (!committed) await unlink(file);
  }
}
