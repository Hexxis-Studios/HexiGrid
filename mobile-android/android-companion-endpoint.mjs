// The existing Companion HTTP contract, backed directly by the phone Link authority.
// A native loopback listener supplies requests; TailSocks supplies the public route.
const MAX_PEERS = 64;
const MAX_MESSAGES = 64;
const MAX_MESSAGE_BYTES = 96 * 1024;
const SESSION_MS = 12 * 60 * 60 * 1000;
const encoder = new TextEncoder();

function equal(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a.length || a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}

function randomToken(cryptoApi) {
  const bytes = cryptoApi.getRandomValues(new Uint8Array(32));
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

// The signed client frames an encrypted request into 48,000-character pieces.
// Keep the HTTP/Binder limit per piece. Never mix peers, invitations or requests.
export function relayInbox(now = Date.now) {
  const pending = new Map();
  const clear = peerId => {
    for (const [key, entry] of pending) if (!peerId || entry.peerId === peerId) pending.delete(key);
  };
  function receive(peerId, inviteId, message) {
    if (message?.type === 'relay') return message.payload;
    const { id, data, index, total } = message || {};
    if (message?.type !== 'chunk' || !/^chunk-[a-f0-9-]{36}$/i.test(id) || !Number.isInteger(total) ||
        total < 1 || total > 512 || !Number.isInteger(index) || index < 0 || index >= total ||
        typeof data !== 'string' || !data.length || data.length > 48000) return null;
    const key = JSON.stringify([peerId, inviteId, id]), at = now();
    let size = data.length;
    for (const [k, entry] of pending) {
      if (at - entry.start > 60000) pending.delete(k);
      else size += entry.size;
    }
    const entry = pending.get(key) || { peerId, start: at, parts: new Array(total), count: 0, size: 0 };
    if (entry.parts.length !== total || (entry.parts[index] && entry.parts[index] !== data)) {
      pending.delete(key);
      return null;
    }
    if (entry.parts[index]) return undefined;
    if ((!entry.count && pending.size >= MAX_MESSAGES) || size > 512 * 48000) return null;
    entry.parts[index] = data;
    entry.size += data.length;
    if (++entry.count < total) {
      pending.set(key, entry);
      return undefined;
    }
    pending.delete(key);
    try { return JSON.parse(entry.parts.join('')); } catch { return null; }
  }
  return { receive, clear };
}

// Use the same framing as the companion for replies containing originals.
export function relayFrames(message) {
  const raw = JSON.stringify(message.payload);
  if (raw.length <= 48000) return [message];
  const id = 'chunk-' + globalThis.crypto.randomUUID();
  const total = Math.ceil(raw.length / 48000);
  return Array.from({ length: total }, (_, index) => ({
    type: 'chunk', id, index, total, data: raw.slice(index * 48000, (index + 1) * 48000)
  }));
}

export class AndroidCompanionEndpoint {
  constructor({ host, deviceId, cryptoApi = globalThis.crypto, now = () => Date.now() }) {
    if (!host?.processRelayMessage || !/^device-[a-f0-9-]{36}$/i.test(deviceId || '')) throw new Error('An Android Link host and device identity are required.');
    this.host = host;
    this.deviceId = deviceId;
    this.crypto = cryptoApi;
    this.now = now;
    this.peers = new Map();
    this.inbox = relayInbox(now);
  }

  close() {
    for (const peer of this.peers.values()) for (const wake of peer.waiters) wake();
    this.peers.clear();
    this.inbox.clear();
  }

  closeConnection(connectionId) {
    for (const [peerId, peer] of this.peers) {
      if (peer.connectionId !== connectionId) continue;
      this.inbox.clear(peerId);
      this.peers.delete(peerId);
      for (const wake of peer.waiters) wake();
    }
  }

  async handle({ method, path, authorization = '', body = null }) {
    const url = new URL(path, 'http://127.0.0.1');
    const result = (status, value) => ({ status, body: value });
    if (body && encoder.encode(JSON.stringify(body)).length > MAX_MESSAGE_BYTES) return result(413, { error: 'Message too large.' });
    if (method === 'POST' && url.pathname === '/relay/v1/companion/open') {
      if (body?.deviceId !== this.deviceId) return result(403, { error: 'Device unavailable.' });
      const connection = body.connectionId && this.host.state.agentLinks.find(link => link.id === body.connectionId && link.inviteId === body.inviteId && link.status === 'connected');
      if (body.connectionId && (!connection || !equal(connection.tokenHash, body.linkTokenHash))) return result(403, { error: 'Connection unavailable.', code: 'connection_unauthorized' });
      const invite = this.host.state.agentLinkInvites.find(item => item.id === body.inviteId && !item.usedAt && !item.revokedAt && Date.parse(item.expiresAt) > this.now());
      if (!connection && !invite) return result(401, { error: 'Invitation unavailable.' });
      for (const [id, peer] of this.peers) if (this.now() - peer.createdAt > SESSION_MS) { this.inbox.clear(id); this.peers.delete(id); }
      if (this.peers.size >= MAX_PEERS) return result(503, { error: 'Connection capacity reached.' });
      const peerId = `peer.${this.deviceId}.${this.crypto.randomUUID()}`;
      const token = randomToken(this.crypto);
      this.peers.set(peerId, { token, inviteId: body.inviteId, connectionId: connection?.id || '', createdAt: this.now(), queue: [], waiters: new Set() });
      return result(201, { peerId, token, transport: 'outbound-https', channel: 'companion' });
    }
    const peerId = method === 'GET' ? url.searchParams.get('peer') : body?.peerId;
    const peer = this.peers.get(peerId);
    const token = /^Bearer\s+([A-Za-z0-9_-]+)$/.exec(authorization)?.[1];
    if (!peer || this.now() - peer.createdAt > SESSION_MS || !equal(peer.token, token)) return result(401, { error: 'Relay session unavailable.' });
    if (peer.connectionId && !this.host.state.agentLinks.some(link => link.id === peer.connectionId && link.status === 'connected')) {
      this.inbox.clear(peerId);
      this.peers.delete(peerId);
      return result(401, { error: 'Connection revoked.' });
    }
    if (method === 'POST' && url.pathname === '/relay/v1/companion/send') {
      if (body?.message?.type === 'chunk' && !peer.connectionId) return result(403, { error: 'Pair before sending chunks.' });
      const payload = this.inbox.receive(peerId, peer.inviteId, body?.message);
      if (payload === undefined && body?.message?.type === 'chunk') return result(202, { ok: true });
      if (!payload?.envelope || payload.envelope.v !== 1 || !payload.requestId || payload.inviteId !== peer.inviteId) return result(400, { error: 'Encrypted Link message required.' });
      if (payload.phase === 'link' && (!peer.connectionId || payload.connectionId !== peer.connectionId)) return result(403, { error: 'Connection unavailable.' });
      if (peer.queue.length >= MAX_MESSAGES) return result(503, { error: 'Connection queue full.' });
      void this.host.processRelayMessage({ peerId, channel: 'companion', payload }).then(reply => {
        if (reply.kind !== 'reply' || !this.peers.has(peerId)) return;
        const connected = this.host.state.agentLinks.find(link => link.inviteId === peer.inviteId && link.status === 'connected');
        if (connected) peer.connectionId = connected.id;
        const frames = relayFrames(reply.message);
        if (peer.queue.length + frames.length > 512) { this.closeConnection(peer.connectionId); return; }
        peer.queue.push(...frames);
        for (const wake of peer.waiters) wake();
      }).catch(() => {});
      return result(202, { ok: true });
    }
    if (method === 'GET' && url.pathname === '/relay/v1/companion/poll') {
      if (!peer.queue.length) await new Promise(resolve => {
        const finish = () => { clearTimeout(timer); peer.waiters.delete(finish); resolve(); };
        const timer = setTimeout(finish, 15000);
        peer.waiters.add(finish);
      });
      if (!this.peers.has(peerId)) return result(401, { error: 'Relay session unavailable.' });
      return result(200, { messages: peer.queue.splice(0, 10) });
    }
    if (method === 'POST' && url.pathname === '/relay/v1/companion/close') {
      this.inbox.clear(peerId);
      this.peers.delete(peerId);
      for (const wake of peer.waiters) wake();
      return result(200, { ok: true });
    }
    return result(404, { error: 'Route unavailable.' });
  }
}
