const batchSize = 8;

// Room histories append in place. Edits that remove or move messages replace
// the array. Keep queued turns while send is still attaching the email reference.
export function createIlandsReplySchedule() {
  const histories = new WeakMap();
  const deadlines = new WeakMap();

  function due(rooms, now = Date.now()) {
    const batch = [];
    for (const room of rooms) {
      if (room.archived || !Array.isArray(room.messages)) continue;
      const messages = room.messages;
      let index = histories.get(room);
      if (!index || index.messages !== messages || index.length > messages.length ||
          (index.length && messages[index.length - 1] !== index.last)) {
        index = { messages, length: 0, pending: new Set() };
        histories.set(room, index);
      }
      for (let i = index.length; i < messages.length; i++) {
        const message = messages[i];
        if (message?.linkedTurn?.status === 'queued') index.pending.add(message);
      }
      index.length = messages.length;
      index.last = messages.at(-1);
      for (const message of index.pending) {
        const turn = message.linkedTurn;
        if (turn?.status !== 'queued' || !(Date.parse(turn.expiresAt) > now)) {
          index.pending.delete(message);
          continue;
        }
        if (!turn.emailReply) continue;
        if (!deadlines.has(turn)) deadlines.set(turn, now);
        const deadline = deadlines.get(turn);
        if (deadline > now) continue;
        // Keep only the oldest eight. New arrivals cannot jump older retries.
        let slot = batch.length;
        while (slot && batch[slot - 1].deadline > deadline) slot--;
        if (slot >= batchSize) continue;
        batch.splice(slot, 0, { room, message, turn, deadline });
        if (batch.length > batchSize) batch.pop();
      }
    }
    return batch;
  }

  return {
    due,
    checked(turn, now = Date.now()) { deadlines.set(turn, now + 8_000); },
    failed(turn, now = Date.now()) { deadlines.set(turn, now + 30_000); }
  };
}
