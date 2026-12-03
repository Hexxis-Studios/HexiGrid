import { DurableObject } from 'cloudflare:workers';

const MAX_BODY_BYTES = 96 * 1024;
const MAX_QUEUE_MESSAGES = 64;
const MAX_QUEUE_BYTES = 2 * 1024 * 1024;
const MAX_PEERS = 64;
const MAX_SESSION_AGE_MS = 12 * 60 * 60 * 1000;
const MAX_POLL_MS = 20_000;
const DEVICE_ID = /^device-[a-f0-9-]{36}$/i;
const RANDOM_KEY = /^[A-Za-z0-9_-]{40,100}$/;
const LINK_ID = /^link-[A-Za-z0-9-]{20,120}$/;
const INVITE_ID = /^link-invite-[A-Za-z0-9-]{20,140}$/;
const PROOF_ID = /^[A-Za-z0-9_-]{16}$/;

const headers = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff'
};

function json(status, value) { return new Response(JSON.stringify(value), { status, headers }); }
function safeId(value, pattern) { return typeof value === 'string' && pattern.test(value); }
function bearer(request) { return /^Bearer\s+([A-Za-z0-9_-]{32,120})$/.exec(request.headers.get('authorization') || '')?.[1] || ''; }
function peerRouteId(deviceId, peerId) { return typeof peerId === 'string' && peerId.startsWith(`peer.${deviceId}.`); }
function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
function parsePeerDeviceId(peerId) {
  if (typeof peerId !== 'string' || !peerId.startsWith('peer.')) return '';
  const end = peerId.indexOf('.', 5);
  return end > 5 ? peerId.slice(5, end) : '';
}
function bytesEqual(left, right) {
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let index = 0; index < left.length; index++) diff |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return diff === 0;
}
async function digest(value) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
async function readJson(request) {
  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) throw Object.assign(new Error('Relay message is too large.'), { status: 413 });
  try { return raw ? JSON.parse(raw) : {}; }
  catch { throw Object.assign(new Error('Request JSON is invalid.'), { status: 400 }); }
}

function hasEncryptedRelayEnvelope(payload) {
  const envelope = payload?.envelope;
  return typeof payload?.requestId === 'string' && payload.requestId.length <= 160
    && envelope?.v === 1 && /^[A-Za-z0-9_-]{16}$/.test(envelope.iv || '')
    && /^[A-Za-z0-9_-]+$/.test(envelope.data || '') && /^[A-Za-z0-9_-]{22}$/.test(envelope.tag || '')
    && (!payload.proof || (PROOF_ID.test(payload.proof.keyId || '') && PROOF_ID.test(payload.proof.envelope || '')));
}

function deviceIdFromRequest(request) {
  const url = new URL(request.url);
  if (url.pathname === '/relay/v1/socket') return url.searchParams.get('device') || '';
  if (url.pathname === '/relay/v1/companion/open') return '';
  if (url.pathname === '/relay/v1/companion/poll') return parsePeerDeviceId(url.searchParams.get('peer'));
  return '';
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/healthz') return json(200, { ok: true, service: 'hexigrid-phone-relay' });
    if (request.method === 'GET' && url.pathname === '/agent-link/connect') {
      return secureAsset(env.ASSETS, new URL('/agent-link-connect', url), request, true);
    }
    if (request.method === 'GET' && url.pathname === '/agent-link/skill') {
      return secureAsset(env.ASSETS, new URL('/agent-link-skill.json', url), request, false);
    }

    let deviceId = deviceIdFromRequest(request);
    if (!deviceId && request.method === 'POST') {
      let body;
      try { body = await readJson(request.clone()); } catch (error) { return json(error.status || 400, { error: error.message }); }
      if (url.pathname === '/relay/v1/phone/register' || url.pathname === '/relay/v1/phone/socket-ticket' || url.pathname === '/relay/v1/phone/invites' || url.pathname === '/relay/v1/phone/connections') deviceId = body.deviceId;
      else if (url.pathname === '/relay/v1/companion/open') deviceId = body.deviceId;
      else if (url.pathname === '/relay/v1/companion/send' || url.pathname === '/relay/v1/companion/close') deviceId = parsePeerDeviceId(body.peerId);
    }

    if (!safeId(deviceId, DEVICE_ID)) return json(400, { error: 'A valid phone relay device ID is required.' });
    if (!['/relay/v1/socket', '/relay/v1/phone/register', '/relay/v1/phone/socket-ticket', '/relay/v1/phone/invites', '/relay/v1/phone/connections', '/relay/v1/companion/open', '/relay/v1/companion/send', '/relay/v1/companion/poll', '/relay/v1/companion/close'].includes(url.pathname)) return json(404, { error: 'Route not found.' });

    const id = env.PHONE_RELAYS.idFromName(deviceId);
    return env.PHONE_RELAYS.get(id).fetch(request);
  }
};

async function secureAsset(assets, target, request, html) {
  const asset = await assets.fetch(new Request(target, request));
  const responseHeaders = new Headers(asset.headers);
  responseHeaders.set('cache-control', 'no-store');
  responseHeaders.set('referrer-policy', 'no-referrer');
  responseHeaders.set('x-content-type-options', 'nosniff');
  responseHeaders.set('x-frame-options', 'DENY');
  if (html) {
    responseHeaders.set('content-security-policy', "default-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self' wss:; font-src 'self' data:");
    responseHeaders.set('permissions-policy', 'camera=(), microphone=()');
  }
  return new Response(asset.body, { status: asset.status, headers: responseHeaders });
}

/** One encrypted relay room per phone. It sees routing metadata and ciphertext only. */
export class PhoneRelay extends DurableObject {
  #tail = Promise.resolve();
  #waiters = new Map();

  constructor(ctx, env) {
    super(ctx, env);
    for (const socket of ctx.getWebSockets()) socket.deserializeAttachment();
  }

  #serialize(operation) {
    const result = this.#tail.then(operation);
    this.#tail = result.catch(() => {});
    return result;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/relay/v1/phone/register' && request.method === 'POST') return this.registerDevice(request);
    if (url.pathname === '/relay/v1/phone/socket-ticket' && request.method === 'POST') return this.createSocketTicket(request);
    if (url.pathname === '/relay/v1/phone/invites' && request.method === 'POST') return this.updateInvite(request);
    if (url.pathname === '/relay/v1/phone/connections' && request.method === 'POST') return this.updateConnection(request);
    if (url.pathname === '/relay/v1/socket' && request.method === 'GET') return this.openDeviceSocket(request);
    if (url.pathname === '/relay/v1/companion/open' && request.method === 'POST') return this.openPeer(request);
    if (url.pathname === '/relay/v1/companion/send' && request.method === 'POST') return this.sendPeer(request);
    if (url.pathname === '/relay/v1/companion/poll' && request.method === 'GET') return this.pollPeer(request);
    if (url.pathname === '/relay/v1/companion/close' && request.method === 'POST') return this.closePeer(request);
    return json(404, { error: 'Route not found.' });
  }

  async registerDevice(request) {
    let body;
    try { body = await readJson(request); } catch (error) { return json(error.status || 400, { error: error.message }); }
    if (!safeId(body.deviceId, DEVICE_ID) || !safeId(body.deviceKey, RANDOM_KEY)) return json(400, { error: 'Phone relay identity is invalid.' });
    const keyHash = await digest(body.deviceKey);
    return this.#serialize(async () => {
      const saved = await this.ctx.storage.get('deviceKeyHash');
      if (saved && !bytesEqual(saved, keyHash)) return json(409, { error: 'This phone relay identity is already registered.' });
      await this.ctx.storage.put({ deviceId: body.deviceId, deviceKeyHash: keyHash });
      return json(200, { ok: true });
    });
  }

  async authorized(request) {
    const key = bearer(request);
    if (!key) return false;
    const saved = await this.ctx.storage.get('deviceKeyHash');
    return Boolean(saved && bytesEqual(saved, await digest(key)));
  }

  async createSocketTicket(request) {
    if (!await this.authorized(request)) return json(401, { error: 'Phone relay authorization failed.' });
    let body;
    try { body = await readJson(request); } catch (error) { return json(error.status || 400, { error: error.message }); }
    if (body.deviceId !== await this.ctx.storage.get('deviceId')) return json(403, { error: 'Phone relay identity does not match.' });
    const ticket = randomToken();
    const ticketHash = await digest(ticket);
    await this.#serialize(() => this.ctx.storage.put('deviceSocketTicket', { hash: ticketHash, expiresAt: Date.now() + 60_000 }));
    return json(200, { ticket, expiresInMs: 60_000 });
  }

  async updateInvite(request) {
    if (!await this.authorized(request)) return json(401, { error: 'Phone relay authorization failed.' });
    let body;
    try { body = await readJson(request); } catch (error) { return json(error.status || 400, { error: error.message }); }
    if (!safeId(body.invite?.id, INVITE_ID)) return json(400, { error: 'Invitation ID is invalid.' });
    const expiresAt = Date.parse(body.invite.expiresAt || '');
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now() || expiresAt > Date.now() + 7 * 24 * 60 * 60 * 1000) return json(400, { error: 'Invitation expiry is invalid.' });
    return this.#serialize(async () => {
      const invites = await this.ctx.storage.get('invites') || {};
      if (body.invite.usedAt || body.invite.revokedAt) delete invites[body.invite.id];
      else invites[body.invite.id] = { expiresAt };
      await this.ctx.storage.put('invites', invites);
      return json(200, { ok: true });
    });
  }

  async updateConnection(request) {
    if (!await this.authorized(request)) return json(401, { error: 'Phone relay authorization failed.' });
    let body;
    try { body = await readJson(request); } catch (error) { return json(error.status || 400, { error: error.message }); }
    const connection = body.connection;
    if (!safeId(connection?.id, LINK_ID)) return json(400, { error: 'Connection ID is invalid.' });
    const active = connection.status === 'connected';
    if (active && !safeId(connection.tokenHash, RANDOM_KEY)) return json(400, { error: 'A connected Link needs a valid token hash.' });
    if (active && !safeId(connection.inviteId, INVITE_ID)) return json(400, { error: 'A connected Link needs its invitation ID.' });
    const inviteId = safeId(connection.inviteId, INVITE_ID) ? connection.inviteId : '';
    const result = await this.#serialize(async () => {
      const links = await this.ctx.storage.get('links') || {};
      const nextHash = active ? await digest(connection.tokenHash) : null;
      const previousHash = links[connection.id];
      if (!active) delete links[connection.id];
      else links[connection.id] = nextHash;
      await this.ctx.storage.put('links', links);
      const notifyPeers = !active || (previousHash && !bytesEqual(previousHash, nextHash));
      const wake = [];
      for (const peerId of await this.ctx.storage.get('peerIds') || []) {
        const peer = await this.ctx.storage.get(`peer:${peerId}`);
        if (!peer) continue;
        if (active && peer.inviteId === inviteId && !peer.connectionId) {
          peer.connectionId = connection.id;
          await this.ctx.storage.put(`peer:${peerId}`, peer);
        }
        if (notifyPeers && (peer.connectionId === connection.id || (inviteId && peer.inviteId === inviteId))) {
          const revoked = { type: 'revoked', connectionId: connection.id };
          peer.queue = [revoked];
          peer.queueBytes = new TextEncoder().encode(JSON.stringify(revoked)).byteLength;
          await this.ctx.storage.put(`peer:${peerId}`, peer);
          wake.push(peerId);
        }
      }
      return { response: json(200, { ok: true }), wake };
    });
    for (const peerId of result.wake) this.#finishWaiter(peerId);
    return result.response;
  }

  async openDeviceSocket(request) {
    const url = new URL(request.url);
    const deviceId = url.searchParams.get('device') || '';
    if (!safeId(deviceId, DEVICE_ID)) return json(403, { error: 'Phone relay authorization failed.', code: 'device_id_invalid' });
    if (url.searchParams.get('role') !== 'device') return json(403, { error: 'Phone relay authorization failed.', code: 'device_role_invalid' });
    const ticket = url.searchParams.get('ticket') || '';
    if (!RANDOM_KEY.test(ticket)) return json(403, { error: 'Phone relay authorization failed.', code: 'device_ticket_invalid' });
    const ticketAccepted = await this.#serialize(async () => {
      const stored = await this.ctx.storage.get('deviceSocketTicket');
      if (!stored || stored.expiresAt <= Date.now() || !bytesEqual(stored.hash, await digest(ticket))) return false;
      await this.ctx.storage.delete('deviceSocketTicket');
      return true;
    });
    if (!ticketAccepted) return json(403, { error: 'Phone relay authorization failed.', code: 'device_ticket_expired' });
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return json(426, { error: 'A WebSocket connection is required.' });
    const existing = this.deviceSocket();
    if (existing) existing.close(1012, 'Phone relay reconnected');
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ role: 'device', deviceId });
    server.send(JSON.stringify({ type: 'device-ready' }));
    return new Response(null, { status: 101, webSocket: client });
  }

  deviceSocket() { return this.ctx.getWebSockets().find((socket) => socket.deserializeAttachment()?.role === 'device' && socket.readyState === WebSocket.OPEN) || null; }

  async openPeer(request) {
    let body;
    try { body = await readJson(request); } catch (error) { return json(error.status || 400, { error: error.message }); }
    const deviceId = await this.ctx.storage.get('deviceId');
    if (body.deviceId !== deviceId || !safeId(body.inviteId, INVITE_ID)) return json(403, { error: 'Invitation route is unavailable.', code: 'relay_device_mismatch' });
    const device = this.deviceSocket();
    if (!device) return json(503, { error: 'The phone is offline. Reopen HexiGrid and try again.', code: 'owner_offline' });
    const invites = await this.ctx.storage.get('invites') || {};
    const invite = invites[body.inviteId];
    if (!invite || invite.expiresAt <= Date.now()) return json(401, { error: 'This invitation is invalid, expired, or already used.', code: 'invitation_unavailable' });
    const connectionId = typeof body.connectionId === 'string' ? body.connectionId : '';
    if (connectionId) {
      const links = await this.ctx.storage.get('links') || {};
      if (!safeId(connectionId, LINK_ID) || !links[connectionId] || !body.linkTokenHash || !bytesEqual(links[connectionId], await digest(body.linkTokenHash))) return json(403, { error: 'Saved Link authorization is unavailable.', code: 'connection_unauthorized' });
    }
    const peerId = `peer.${deviceId}.${crypto.randomUUID()}`;
    const token = crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '');
    const peer = { peerId, deviceId, inviteId: body.inviteId, connectionId, clientDeviceId: String(body.clientDeviceId || '').slice(0, 160), tokenHash: await digest(token), queue: [], queueBytes: 0, createdAt: Date.now() };
    await this.#serialize(async () => {
      const activeInvite = (await this.ctx.storage.get('invites') || {})[body.inviteId];
      if (!activeInvite || activeInvite.expiresAt <= Date.now()) throw Object.assign(new Error('This invitation is invalid, expired, or already used.'), { status: 401, code: 'invitation_unavailable' });
      if (connectionId) {
        const activeLink = (await this.ctx.storage.get('links') || {})[connectionId];
        if (!activeLink || !body.linkTokenHash || !bytesEqual(activeLink, await digest(body.linkTokenHash))) throw Object.assign(new Error('Saved Link authorization is unavailable.'), { status: 403, code: 'connection_unauthorized' });
      }
      const active = [];
      for (const currentId of await this.ctx.storage.get('peerIds') || []) {
        const current = await this.ctx.storage.get(`peer:${currentId}`);
        if (!current || Date.now() - current.createdAt > MAX_SESSION_AGE_MS) {
          await this.ctx.storage.delete(`peer:${currentId}`);
          this.#finishWaiter(currentId);
        } else active.push(currentId);
      }
      if (active.length >= MAX_PEERS) throw Object.assign(new Error('The phone relay is busy. Try again shortly.'), { status: 503 });
      await this.ctx.storage.put(`peer:${peerId}`, peer);
      await this.ctx.storage.put('peerIds', [...active, peerId]);
    }).catch((error) => { peer.statusError = error; });
    if (peer.statusError) return json(peer.statusError.status || 503, { error: peer.statusError.message, retryAfter: 15 });
    try { device.send(JSON.stringify({ type: 'companion-joined', peerId, inviteId: body.inviteId })); }
    catch { await this.removePeer(peerId); return json(503, { error: 'The phone is temporarily unavailable.', code: 'owner_offline' }); }
    return json(201, { peerId, token, transport: 'outbound-https', channel: 'companion' });
  }

  async authenticatedPeer(request, peerId) {
    if (!peerRouteId(await this.ctx.storage.get('deviceId'), peerId)) return null;
    const peer = await this.ctx.storage.get(`peer:${peerId}`);
    const token = bearer(request);
    if (!peer || Date.now() - peer.createdAt > MAX_SESSION_AGE_MS || !token || !bytesEqual(peer.tokenHash, await digest(token))) return null;
    return peer;
  }

  async sendPeer(request) {
    let body;
    try { body = await readJson(request); } catch (error) { return json(error.status || 400, { error: error.message }); }
    const peer = await this.authenticatedPeer(request, body.peerId);
    if (!peer) return json(401, { error: 'Relay session unavailable.' });
    if (!['relay', 'chunk', 'signal'].includes(body.message?.type)) return json(400, { error: 'Relay message type is invalid.' });
    if (body.message.type === 'relay' && !hasEncryptedRelayEnvelope(body.message.payload)) return json(400, { error: 'Relay payload must include an Agent Link envelope.', code: 'encrypted_payload_required' });
    const device = this.deviceSocket();
    if (!device) return json(503, { error: 'The phone is temporarily offline. Retry the request.', code: 'owner_offline', retryAfter: 2 });
    if (device.bufferedAmount > MAX_QUEUE_BYTES) {
      if (body.message.queueClass === 'media') return json(202, { ok: true, dropped: true, reason: 'media_backpressure' });
      return json(503, { error: 'The phone relay is applying backpressure.', code: 'relay_backpressure', retryAfter: 2 });
    }
    device.send(JSON.stringify({ ...body.message, peerId: peer.peerId, inviteId: peer.inviteId }));
    return json(202, { ok: true });
  }

  async pollPeer(request) {
    const url = new URL(request.url);
    const peerId = url.searchParams.get('peer') || '';
    let peer = await this.authenticatedPeer(request, peerId);
    if (!peer) return json(401, { error: 'Relay session unavailable.' });
    if (peer.queue.length) return this.drain(peer);
    await new Promise((resolve) => {
      const timer = setTimeout(() => this.#finishWaiter(peerId, true), MAX_POLL_MS);
      this.#waiters.set(peerId, () => { clearTimeout(timer); resolve(); });
    });
    peer = await this.authenticatedPeer(request, peerId);
    if (!peer) return json(401, { error: 'Relay session unavailable.' });
    if (peer.queue.length) return this.drain(peer);
    return json(200, { messages: [] });
  }

  async drain(peer) {
    return this.#serialize(async () => {
      const current = await this.ctx.storage.get(`peer:${peer.peerId}`);
      if (!current) return json(401, { error: 'Relay session unavailable.' });
      const messages = current.queue.splice(0, MAX_QUEUE_MESSAGES);
      current.queueBytes = current.queue.reduce((size, item) => size + new TextEncoder().encode(JSON.stringify(item)).byteLength, 0);
      await this.ctx.storage.put(`peer:${peer.peerId}`, current);
      return json(200, { messages, droppedMedia: 0 });
    });
  }

  async closePeer(request) {
    let body;
    try { body = await readJson(request); } catch (error) { return json(error.status || 400, { error: error.message }); }
    if (!await this.authenticatedPeer(request, body.peerId)) return json(401, { error: 'Relay session unavailable.' });
    await this.removePeer(body.peerId);
    return json(200, { ok: true });
  }

  #finishWaiter(peerId) { const wake = this.#waiters.get(peerId); this.#waiters.delete(peerId); wake?.(); }

  async removePeer(peerId) {
    await this.#serialize(async () => {
      await this.ctx.storage.delete(`peer:${peerId}`);
      const peers = await this.ctx.storage.get('peerIds') || [];
      await this.ctx.storage.put('peerIds', peers.filter((id) => id !== peerId));
    });
    this.#finishWaiter(peerId);
    this.deviceSocket()?.send(JSON.stringify({ type: 'peer-left', peerId }));
  }

  async webSocketMessage(socket, raw) {
    const attachment = socket.deserializeAttachment();
    if (attachment?.role !== 'device' || typeof raw !== 'string' || raw.length > MAX_BODY_BYTES) return socket.close(1008, 'Invalid relay message');
    let message;
    try { message = JSON.parse(raw); } catch { return; }
    if (!['relay', 'chunk', 'signal', 'transport', 'revoked'].includes(message.type)) return;
    if (message.type === 'relay' && !hasEncryptedRelayEnvelope(message.payload)) return socket.close(1008, 'Agent Link envelope required');
    const state = await this.#serialize(async () => {
      const peer = await this.ctx.storage.get(`peer:${message.peerId}`);
      if (!peer || peer.deviceId !== attachment.deviceId || (message.inviteId && peer.inviteId !== message.inviteId)) return { ignored: true };
      if (message.type === 'revoked') {
        if (peer.connectionId && message.connectionId && peer.connectionId !== message.connectionId) return { ignored: true };
        await this.ctx.storage.delete(`peer:${peer.peerId}`);
        const peers = await this.ctx.storage.get('peerIds') || [];
        await this.ctx.storage.put('peerIds', peers.filter((id) => id !== peer.peerId));
        return { removed: peer.peerId };
      }
      const size = new TextEncoder().encode(raw).byteLength;
      if (peer.queue.length >= MAX_QUEUE_MESSAGES || peer.queueBytes + size > MAX_QUEUE_BYTES) {
        if (message.queueClass === 'media') return { ignored: true };
        await this.ctx.storage.delete(`peer:${peer.peerId}`);
        const peers = await this.ctx.storage.get('peerIds') || [];
        await this.ctx.storage.put('peerIds', peers.filter((id) => id !== peer.peerId));
        return { removed: peer.peerId };
      }
      peer.queue.push(message);
      peer.queueBytes += size;
      await this.ctx.storage.put(`peer:${peer.peerId}`, peer);
      return { queued: peer.peerId };
    });
    if (state.queued || state.removed) this.#finishWaiter(state.queued || state.removed);
  }

  webSocketClose(socket) {
    if (socket.deserializeAttachment()?.role !== 'device') return;
    for (const waiterId of this.#waiters.keys()) this.#finishWaiter(waiterId);
  }
}
