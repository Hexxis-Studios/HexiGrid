// A signed worker may check once a minute while the companion watches every
// five seconds. Observe two similar intervals before changing the display.
// No grant, session timeout or revocation decision depends on this estimate.
function heartbeatWindow(connection) {
  const learned = connection.heartbeatIntervalMs;
  const minuteHook = connection.identity?.version !== 'companion-1' &&
    /^(muse|meta ai)$/i.test(connection.identity?.framework || '');
  const interval = Number.isSafeInteger(learned) && learned >= 1000 && learned <= 90000
    ? learned : minuteHook ? 60000 : 5000;
  return { delayed: Math.max(15000, Math.ceil(interval * 1.25)), offline: Math.max(45000, Math.ceil(interval * 2.25)) };
}

export function updateHeartbeatTime(connection, at) {
  const previous = Date.parse(connection.lastHeartbeatAt || '');
  connection.lastHeartbeatAt = at;
  const gap = Date.parse(connection.lastHeartbeatAt) - previous;
  if (gap >= 1000 && gap <= 90000) {
    const last = connection.lastHeartbeatIntervalMs;
    if (Number.isSafeInteger(last) && Math.abs(last - gap) <= Math.max(1000, gap * .2)) {
      connection.heartbeatIntervalMs = Math.max(last, gap);
    }
    connection.lastHeartbeatIntervalMs = gap;
  } else if (gap > 90000) {
    delete connection.lastHeartbeatIntervalMs;
  }
}

export function agentLinkHealth(connection, at = Date.now()) {
  // A signed poll updates lastSeenAt independently of the explicit heartbeat.
  const heartbeatAt = Date.parse(connection.lastHeartbeatAt || '');
  const lastAt = Number.isFinite(heartbeatAt) ? new Date(heartbeatAt).toISOString() : null;
  const checkedAt = new Date(at).toISOString();
  const inactive = (state, reason) => ({ state, reason, checkedAt, lastAt, ageMs: null, delayedAt: null, offlineAt: null });
  if (connection.status === 'disabled') return inactive('offline', 'This connection is disabled.');
  if (connection.status === 'revoked') return inactive('revoked', 'Revoked by the owner.');
  if (connection.status === 'stale') return inactive('stale', connection.staleReason || 'Replaced stale connection.');
  if (connection.restoreLinkSyncPending === true) return inactive('offline', 'This device is missing the saved pairing credential.');
  if (connection.status === 'connected' && Array.isArray(connection.capabilities) && !connection.capabilities.includes('status')) {
    return inactive('status-off', 'Heartbeat status is turned off for this pairing.');
  }
  if (!lastAt) return inactive('offline', 'No heartbeat has been received yet.');
  const ageMs = Math.max(0, Number(at) - heartbeatAt);
  const { delayed, offline } = heartbeatWindow(connection);
  const timing = { checkedAt, lastAt, ageMs, delayedAt: heartbeatAt + delayed, offlineAt: heartbeatAt + offline };
  if (ageMs <= delayed) return { state: 'online', reason: 'Heartbeat is current.', ...timing };
  if (ageMs <= offline) return { state: 'degraded', reason: `Heartbeat delayed ${Math.ceil(ageMs / 1000)}s.`, ...timing };
  return { state: 'offline', reason: `Last heartbeat ${Math.ceil(ageMs / 1000)}s ago. Pairing is still active.`, ...timing };
}
