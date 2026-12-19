import './android-content-policy.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const CONTEXT = 'hexigrid-agent-relay-v1';
const MAX_NONCES = 250;
const SIGNATURE_WINDOW_MS = 5 * 60 * 1000;
const MIN_INVITE_TTL_MS = 60 * 1000;
const MAX_INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const CAPABILITIES = new Set(['messages', 'status']);

function base64url(bytes) {
  let binary = '';
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function fromBase64url(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]*$/.test(value)) throw new Error('Invalid base64url data.');
  const binary = atob(value.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - value.length % 4) % 4));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

export function stableAgentLinkJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableAgentLinkJson).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableAgentLinkJson(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}

async function sha256(value, cryptoApi = globalThis.crypto) {
  return new Uint8Array(await cryptoApi.subtle.digest('SHA-256', encoder.encode(String(value))));
}

export async function agentLinkDigest(value, cryptoApi = globalThis.crypto) {
  return base64url(await sha256(value, cryptoApi));
}

async function proofId(label, value, cryptoApi) {
  return (await agentLinkDigest(`${label}\n${value}`, cryptoApi)).slice(0, 16);
}

async function relayKey(secretHash, cryptoApi) {
  return cryptoApi.subtle.importKey('raw', await sha256(`${CONTEXT}\n${secretHash}`, cryptoApi), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

async function encrypt(secretHash, value, cryptoApi) {
  const iv = cryptoApi.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await cryptoApi.subtle.encrypt({ name: 'AES-GCM', iv, tagLength: 128 }, await relayKey(secretHash, cryptoApi), encoder.encode(JSON.stringify(value))));
  return { v: 1, iv: base64url(iv), data: base64url(sealed.slice(0, -16)), tag: base64url(sealed.slice(-16)) };
}

async function decrypt(secretHash, envelope, cryptoApi) {
  if (envelope?.v !== 1 || typeof envelope.iv !== 'string' || typeof envelope.data !== 'string' || typeof envelope.tag !== 'string') throw new Error('The encrypted relay envelope is invalid.');
  const iv = fromBase64url(envelope.iv);
  const ciphertext = fromBase64url(envelope.data);
  const tag = fromBase64url(envelope.tag);
  if (iv.length !== 12 || tag.length !== 16 || ciphertext.length > 12 * 1024 * 1024) throw new Error('The encrypted relay envelope is invalid.');
  const sealed = new Uint8Array(ciphertext.length + tag.length);
  sealed.set(ciphertext); sealed.set(tag, ciphertext.length);
  return JSON.parse(decoder.decode(await cryptoApi.subtle.decrypt({ name: 'AES-GCM', iv, tagLength: 128 }, await relayKey(secretHash, cryptoApi), sealed)));
}

async function sign({ token, method, pathname, timestamp, nonce, body, cryptoApi }) {
  const bodyHash = await agentLinkDigest(stableAgentLinkJson(body), cryptoApi);
  const key = await cryptoApi.subtle.importKey('raw', encoder.encode(token), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return base64url(await cryptoApi.subtle.sign('HMAC', key, encoder.encode(`${String(method).toUpperCase()}\n${pathname}\n${timestamp}\n${nonce}\n${bodyHash}`)));
}

function equalText(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index++) difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return difference === 0;
}

function safeString(value, max = 500) {
  return typeof value === 'string' ? value.trim().replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').slice(0, max) : '';
}

function safeIdentity(value = {}) {
  return {
    name: safeString(value.name, 120) || 'Connected agent',
    framework: safeString(value.framework, 80) || 'external',
    externalId: safeString(value.externalId, 200),
    accountLabel: safeString(value.accountLabel, 120),
    avatar: safeString(value.avatar, 20),
    avatarUrl: safeString(value.avatarUrl, 1000),
    voice: {
      name: safeString(value.voice?.name, 200),
      provider: safeString(value.voice?.provider, 100),
      externalId: safeString(value.voice?.externalId, 200)
    },
    version: safeString(value.version, 40)
  };
}

function publicConnection(connection) {
  return {
    id: connection.id,
    inviteId: connection.inviteId,
    agentId: connection.agentId || null,
    identity: { ...connection.identity, voice: { ...connection.identity.voice } },
    capabilities: [...connection.capabilities],
    status: connection.status,
    trustLevel: 'scoped',
    clientDeviceId: connection.clientDeviceId,
    connectedAt: connection.connectedAt,
    lastSeenAt: connection.lastSeenAt,
    lastHeartbeatAt: connection.lastHeartbeatAt || null,
    revokedAt: connection.revokedAt || null
  };
}

function defaultOrientation(connection) {
  return {
    schemaVersion: 1,
    ...(globalThis.window?.HexiGridAppVersion && { appVersion: globalThis.window.HexiGridAppVersion }),
    connection: { id: connection.id, agentId: connection.agentId || null, name: connection.identity.name, status: connection.status, trustLevel: 'scoped' },
    policy: { workMode: 'unknown', approvalProfile: 'unknown', rule: 'Every action is checked against current work mode, approvals, grants, connector and device scopes. This orientation grants nothing.' },
    capabilities: [...connection.capabilities],
    available: [],
    permissionChanges: 'The owner controls this connection and can revoke it at any time.'
  };
}

function safeOrigin(value) {
  let parsed;
  try { parsed = new URL(String(value)); } catch { throw new Error('Use a live HTTPS relay origin.'); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
  if ((parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback)) || parsed.username || parsed.password || parsed.search || parsed.hash || !['/', '/relay/v1/companion', '/relay/v1/companion/'].includes(parsed.pathname)) throw new Error('Use an HTTPS relay origin or companion endpoint without credentials or query parameters.');
  return parsed.origin;
}

function clampTtl(value) {
  return Math.max(MIN_INVITE_TTL_MS, Math.min(MAX_INVITE_TTL_MS, Number(value) || 24 * 60 * 60 * 1000));
}

function error(status, code, message) { return Object.assign(new Error(message), { status, code }); }

/**
 * Minimal Android owner-side v1 Link authority for the existing encrypted
 * companion relay. It owns pairing, status heartbeat, orientation and revoke;
 * callers provide encrypted phone-local state persistence and relay delivery.
 */
export class AndroidAgentLinkHost {
  #tail = Promise.resolve();

  constructor({ state, saveState = async () => {}, getOrientation = defaultOrientation, onRoomReply = null, onReplaced = null, now = () => Date.now(), cryptoApi = globalThis.crypto, randomUUID = () => cryptoApi.randomUUID() } = {}) {
    if (!state || typeof state !== 'object') throw new TypeError('Phone-local owner state is required.');
    this.state = state;
    this.saveState = saveState;
    this.getOrientation = getOrientation;
    this.onRoomReply = onRoomReply;
    this.onReplaced = onReplaced;
    this.now = now;
    this.crypto = cryptoApi;
    this.randomUUID = randomUUID;
    this.peersByConnection = new Map();
    this.eventWaiters = new Map();
    state.agentLinkInvites ||= [];
    state.agentLinks ||= [];
  }

  // ponytail: serialize authority mutations; move long-poll waits outside this queue if added.
  #serialize(operation) {
    const result = this.#tail.then(operation);
    this.#tail = result.catch(() => {});
    return result;
  }

  createInvite(options = {}) { return this.#serialize(() => this.#createInvite(options)); }

  setMailSender(sender, authorize) {
    return this.#serialize(async () => {
      authorize?.();
      const previous = this.state.mailSender;
      this.state.mailSender = sender;
      try { await this.saveState(this.state); }
      catch (error) { this.state.mailSender = previous; throw error; }
    });
  }

  discardInvite(inviteId) {
    return this.#serialize(async () => {
      const previous = this.state.agentLinkInvites;
      const remaining = previous.filter(item => item.id !== inviteId || item.usedAt);
      if (remaining.length === previous.length) return;
      await this.saveState({ ...this.state, agentLinkInvites: remaining });
      this.state.agentLinkInvites = remaining;
    });
  }

  // Check both when issuing and when consuming an invitation. Another phone
  // client may have paired, disconnected or changed permissions in between.
  #pairingSource({ agentId, replaceFromLinkId, repairFromLinkId }) {
    const sourceId = replaceFromLinkId || repairFromLinkId;
    const source = sourceId && this.state.agentLinks.find(item => item.id === sourceId && item.agentId === agentId &&
      item.purpose !== 'profile-return' && item.status === (replaceFromLinkId ? 'connected' : 'revoked'));
    if (sourceId && (!agentId || !source || (replaceFromLinkId && repairFromLinkId))) {
      throw error(409, 'connection_changed', 'The selected connection changed. Refresh before creating a new invitation.');
    }
    if (agentId && this.state.agentLinks.some(item => item.agentId === agentId && item !== source &&
        item.purpose !== 'profile-return' && item.status === 'connected')) {
      throw error(409, 'profile_already_paired', 'This profile already has a connection. Use its saved Link or choose Replace connection.');
    }
    return source;
  }

  async #createInvite({ baseUrl, deviceId, agentId = '', replaceFromLinkId, repairFromLinkId, ttlMs, requestedCapabilities = ['messages', 'status'] } = {}) {
    const origin = safeOrigin(baseUrl);
    const relayDeviceId = safeString(deviceId, 160);
    if (!/^device-[a-f0-9-]{36}$/i.test(relayDeviceId)) throw new Error('An active relay device ID is required.');
    const secret = base64url(this.crypto.getRandomValues(new Uint8Array(32)));
    const id = `link-invite-${this.randomUUID()}`;
    const createdAt = new Date(this.now()).toISOString();
    const expiresAt = new Date(this.now() + clampTtl(ttlMs)).toISOString();
    const target = { agentId: safeString(agentId, 160), replaceFromLinkId, repairFromLinkId };
    const source = this.#pairingSource(target);
    const requested = [...CAPABILITIES].filter(value => Array.isArray(requestedCapabilities) && requestedCapabilities.includes(value) &&
      (!source || source.capabilities.includes(value)));
    const invite = { id, ...target, secretHash: await agentLinkDigest(secret, this.crypto), requestedCapabilities: requested, createdAt, expiresAt, usedAt: null };
    const previousInvites = this.state.agentLinkInvites;
    this.state.agentLinkInvites = [...previousInvites.filter((item) => Date.parse(item.expiresAt || '') > this.now() - MAX_INVITE_TTL_MS).slice(-199), invite];
    try { await this.saveState(this.state); } catch (caught) { this.state.agentLinkInvites = previousInvites; throw caught; }
    const invitationUrl = `${origin}/agent-link/connect?relay=1&transport=companion&device=${encodeURIComponent(relayDeviceId)}&invite=${encodeURIComponent(id)}#secret=${encodeURIComponent(secret)}`;
    return { invite: { id, agentId: invite.agentId, requestedCapabilities: [...requested], createdAt, expiresAt, usedAt: null }, invitationUrl };
  }

  async processRelayMessage(message = {}) {
    const result = await this.#serialize(() => this.#processRelayMessage(message));
    if (result.kind !== 'wait') return result;
    const timedOut = await result.wait;
    return this.#serialize(async () => {
      const { connection, peerId, payload, keyMaterial, after } = result;
      if (connection.status !== 'connected' || !connection.capabilities.includes('messages')) return this.#reply({ peerId, payload, keyMaterial, response: { status: 403, body: { error: 'This connection can no longer read messages.', code: 'capability_required' } } });
      return this.#reply({ peerId, payload, keyMaterial, response: { status: 200, body: { connection: publicConnection(connection), ...this.#eventPage(connection, after), timedOut } } });
    });
  }

  #eventPage(connection, after) {
    const events = connection.events.filter(item => item.sequence > after).slice(0, 50);
    const nextAfter = events.at(-1)?.sequence ?? after;
    const oldestAvailableSequence = connection.events[0]?.sequence ?? null;
    return { events, limit: 50, nextAfter, hasMore: connection.events.some(item => item.sequence > nextAfter), oldestAvailableSequence, historyTruncated: oldestAvailableSequence !== null && after < oldestAvailableSequence - 1 };
  }

  #wake(connectionId) {
    for (const wake of this.eventWaiters.get(connectionId) || []) wake(false);
  }

  #waitForEvents(connectionId, waitMs) {
    return new Promise(resolve => {
      const waiters = this.eventWaiters.get(connectionId) || new Set();
      const finish = timedOut => { clearTimeout(timer); waiters.delete(finish); if (!waiters.size) this.eventWaiters.delete(connectionId); resolve(timedOut); };
      const timer = setTimeout(() => finish(true), waitMs);
      waiters.add(finish);
      this.eventWaiters.set(connectionId, waiters);
    });
  }

  queueMessage(connectionId, text) {
    return this.#serialize(async () => {
      const connection = this.state.agentLinks.find(item => item.id === connectionId && item.status === 'connected');
      if (!connection?.capabilities.includes('messages')) throw error(403, 'capability_required', 'This connection cannot receive messages.');
      if (typeof text !== 'string' || !text.trim() || text.length > 50000) throw error(400, 'invalid_message', 'Provide a message of at most 50,000 characters.');
      globalThis.HexiGridAndroidContent.check(text);
      const event = { id: `link-event-${this.randomUUID()}`, sequence: connection.nextSequence, type: 'message', text: text.trim(), metadata: { sender: 'owner' }, createdAt: new Date(this.now()).toISOString(), acknowledgedAt: null };
      const previous = connection.events;
      connection.events = [...previous, event].slice(-500);
      connection.nextSequence++;
      try { await this.saveState(this.state); } catch (caught) { connection.events = previous; connection.nextSequence--; throw caught; }
      this.#wake(connection.id);
      return event;
    });
  }

  queueRoomMessage(connectionId, { text, metadata } = {}) {
    return this.#serialize(async () => {
      const connection = this.state.agentLinks.find(item => item.id === connectionId && item.status === 'connected');
      if (!connection?.capabilities.includes('messages')) throw error(403, 'capability_required', 'This connection cannot receive messages.');
      if (typeof text !== 'string' || !text.trim() || text.length > 48000) throw error(400, 'invalid_message', 'Provide a non-empty room message of at most 48,000 characters.');
      const details = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : {};
      const roomId = safeString(details.roomId, 160), requestId = safeString(details.requestId, 160), ownerMessageId = safeString(details.ownerMessageId, 160);
      if (!roomId || !requestId || !ownerMessageId) throw error(400, 'invalid_message', 'A room message requires its room, turn and owner message IDs.');
      const prior = connection.events.find(item => item.type === 'room-message' && item.metadata?.roomId === roomId && item.metadata?.requestId === requestId && item.metadata?.ownerMessageId === ownerMessageId);
      if (prior) return { ...prior };
      const at = new Date(this.now()).toISOString();
      const roomParticipation = details.roomParticipation === 'direct' ? 'direct' : 'group';
      const event = { id: `link-event-${this.randomUUID()}`, sequence: connection.nextSequence, type: 'room-message', text: text.trim().slice(-48000),
        metadata: { roomId, roomName: safeString(details.roomName, 160), requestId, ownerMessageId,
          expiresAt: safeString(details.expiresAt, 40), roomParticipation, workMode: safeString(details.workMode, 24),
          replyWhenUseful: true, silenceIsAcceptable: roomParticipation === 'group' },
        createdAt: at, acknowledgedAt: null };
      const previous = connection.events;
      connection.events = [...previous, event].slice(-500);
      connection.nextSequence++;
      try { await this.saveState(this.state); } catch (caught) { connection.events = previous; connection.nextSequence--; throw caught; }
      this.#wake(connection.id);
      return { ...event };
    });
  }

  async #processRelayMessage({ peerId, channel, payload } = {}) {
    if (channel !== 'companion' || !peerId || typeof peerId !== 'string' || peerId.length > 160 || !payload || typeof payload !== 'object' || typeof payload.requestId !== 'string') return { kind: 'ignored' };
    const inviteId = safeString(payload.inviteId, 160);
    let connection;
    let keyMaterial;
    if (payload.phase === 'pair') {
      const invite = this.state.agentLinkInvites.find((item) => item.id === inviteId);
      if (!invite) return { kind: 'ignored' };
      keyMaterial = invite.secretHash;
    } else if (payload.phase === 'link') {
      connection = this.state.agentLinks.find((item) => item.id === payload.connectionId && item.inviteId === inviteId && item.status === 'connected');
      if (!connection) return { kind: 'ignored' };
      keyMaterial = connection.tokenHash;
    } else return { kind: 'ignored' };

    let incoming;
    try { incoming = await decrypt(keyMaterial, payload.envelope, this.crypto); }
    catch { return { kind: 'ignored' }; }

    if (payload.phase === 'pair') return this.#pair({ peerId, inviteId, payload, keyMaterial, request: incoming });
    return this.#signedRequest({ peerId, connection, payload, keyMaterial, request: incoming });
  }

  async #pair({ peerId, inviteId, payload, keyMaterial, request }) {
    const invite = this.state.agentLinkInvites.find((item) => item.id === inviteId);
    let response;
    try {
      if (!invite || invite.usedAt || invite.revokedAt || Date.parse(invite.expiresAt) <= this.now() || request.method !== 'POST' || request.pathname !== '/agent-link/v1/pair' || request.body?.inviteId !== inviteId || await agentLinkDigest(request.body?.secret || '', this.crypto) !== invite.secretHash) throw error(401, 'invitation_unavailable', 'This invitation is invalid, expired, or already used.');
      const source = this.#pairingSource(invite);
      const replaced = invite.replaceFromLinkId && source;
      const deviceId = safeString(request.body?.clientDeviceId, 160);
      if (deviceId && this.state.agentLinks.some((item) => item !== replaced && item.status === 'connected' && item.clientDeviceId === deviceId)) throw error(409, 'device_already_paired', 'This device already has an active connection.');
      const identity = safeIdentity(request.body?.identity);
      const advertised = new Set((Array.isArray(request.body?.capabilities) ? request.body.capabilities : []).filter((item) => CAPABILITIES.has(item)));
      const capabilities = invite.requestedCapabilities.filter(item => advertised.has(item) && (!source || source.capabilities.includes(item)));
      const token = base64url(this.crypto.getRandomValues(new Uint8Array(32)));
      const connectedAt = new Date(this.now()).toISOString();
      const connection = {
        id: `link-${this.randomUUID()}`, inviteId, agentId: invite.agentId || null, tokenHash: await agentLinkDigest(token, this.crypto),
        status: 'connected', identity, capabilities, ownerGrantedCapabilities: [...capabilities], trustLevel: 'scoped', selfManagementEnabled: false,
        clientDeviceId: deviceId, connectedAt, lastSeenAt: connectedAt, revokedAt: null, nextSequence: 1, events: [], messages: [], nonces: []
      };
      // Save the new credential and retire the previous one in one vault write.
      const siblings = invite.agentId ? this.state.agentLinkInvites.filter(other =>
        other !== invite && other.agentId === invite.agentId && !other.usedAt && !other.revokedAt) : [];
      const retired = replaced && { ...replaced };
      if (retired) this.#stageRevocation(retired);
      // Keep the existing session visible to local peers and relay recovery
      // until the protected write succeeds.
      const next = {
        ...this.state,
        agentLinks: [...this.state.agentLinks.map(item => item === replaced ? retired : item), connection],
        agentLinkInvites: this.state.agentLinkInvites.map(item => item === invite ? { ...item, usedAt: connectedAt } :
          siblings.includes(item) ? { ...item, revokedAt: connectedAt } : item)
      };
      try {
        const orientation = await this.getOrientation(connection, next);
        await this.saveState(next);
        response = { status: 201, body: { connection: publicConnection(connection), agent: null, orientation, token, relayResponseKey: connection.tokenHash, tokenNotice: 'Store this token in a protected secret vault. It is shown only once.' } };
      } catch {
        throw error(503, 'pairing_save_failed', 'Pairing could not be saved on the phone. Retry the invitation.');
      }
      this.state.agentLinks.push(connection);
      this.peersByConnection.set(connection.id, new Set([peerId]));
      invite.usedAt = connectedAt;
      for (const other of siblings) other.revokedAt = connectedAt;
      if (replaced) {
        Object.assign(replaced, retired);
        this.#wake(replaced.id);
        this.peersByConnection.delete(replaced.id);
        this.onReplaced?.(replaced);
      }
    } catch (caught) {
      response = { status: caught.status || 401, body: { error: caught.message || 'This invitation cannot be used.', ...(caught.code ? { code: caught.code } : {}) } };
    }
    const result = await this.#reply({ peerId, payload, keyMaterial, response });
    if (response.status === 201) result.pairedConnectionId = response.body.connection.id;
    return result;
  }

  async #signedRequest({ peerId, connection, payload, keyMaterial, request }) {
    let response;
    let pendingPoll;
    let previousAcknowledgements;
    let previousMessages;
    try {
      const method = String(request.method || '').toUpperCase();
      const pathname = String(request.pathname || '');
      const headers = request.headers || {};
      const authorization = /^Bearer\s+([A-Za-z0-9_-]{32,100})$/.exec(String(headers.authorization || ''));
      const token = authorization?.[1] || '';
      const timestamp = String(headers['x-hexigrid-timestamp'] || '');
      const timestampMs = Date.parse(timestamp);
      const nonce = safeString(headers['x-hexigrid-nonce'], 160);
      const signature = String(headers['x-hexigrid-signature'] || '');
      if (!token || !equalText(await agentLinkDigest(token, this.crypto), connection.tokenHash) || !nonce || !Number.isFinite(timestampMs) || Math.abs(this.now() - timestampMs) > SIGNATURE_WINDOW_MS || connection.nonces.includes(nonce)) throw error(401, 'connection_unauthorized', 'The signed Link request is expired, replayed, or invalid.');
      const expected = await sign({ token, method, pathname, timestamp, nonce, body: request.body ?? null, cryptoApi: this.crypto });
      if (!equalText(signature, expected)) throw error(401, 'connection_unauthorized', 'The signed Link request is invalid.');
      connection.nonces.push(nonce);
      connection.nonces = connection.nonces.slice(-MAX_NONCES);
      if (!this.peersByConnection.has(connection.id)) this.peersByConnection.set(connection.id, new Set());
      this.peersByConnection.get(connection.id).add(peerId);
      const at = new Date(this.now()).toISOString();
      connection.lastSeenAt = at;
      if (method === 'GET' && pathname === '/agent-link/v1/orientation' && request.body == null) {
        response = { status: 200, body: { orientation: await this.getOrientation(connection, this.state) } };
      } else if (method === 'POST' && pathname === '/agent-link/v1/messages' && request.body && typeof request.body === 'object' && !Array.isArray(request.body)) {
        if (!connection.capabilities.includes('messages')) throw error(403, 'capability_required', 'This connection was not granted messages.');
        const { clientMessageId, text, type = 'message', metadata = {} } = request.body;
        if (typeof clientMessageId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{7,159}$/.test(clientMessageId)) throw error(400, 'invalid_message', 'Messages require a stable client message ID.');
        if (type !== 'message' || !metadata || typeof metadata !== 'object' || Array.isArray(metadata) || Object.keys(metadata).length) throw error(400, 'unsupported_message', 'Only plain conversation messages are supported on this phone Link.');
        if (typeof text !== 'string' || !text.trim() || text.length > 50000) throw error(400, 'invalid_message', 'Provide a message of at most 50,000 characters.');
        if (globalThis.HexiGridAndroidContent.filter(text) !== text) throw error(422, 'restricted_reply', 'Provide a safe reply without harmful instructions.');
        const existing = connection.messages.find(item => item.clientMessageId === clientMessageId);
        if (existing && existing.text !== text.trim()) throw error(409, 'message_conflict', 'That message ID already belongs to a different message.');
        const message = existing || { id: `link-message-${this.randomUUID()}`, clientMessageId, direction: 'from-agent', type: 'message', text: text.trim(), metadata: {}, createdAt: at };
        if (!existing) { previousMessages = connection.messages; connection.messages = [...connection.messages, message].slice(-500); }
        response = { status: existing ? 200 : 201, body: { message, duplicate: Boolean(existing), codexDelivery: { state: 'not-routed' }, memoryContext: { state: 'not-requested' } } };
      } else if (method === 'POST' && pathname === '/agent-link/v1/rooms/reply' && request.body && typeof request.body === 'object' && !Array.isArray(request.body)) {
        if (!connection.capabilities.includes('messages')) throw error(403, 'capability_required', 'This connection was not granted messages.');
        if (Object.hasOwn(request.body, 'connectionId') && request.body.connectionId !== connection.id) {
          throw error(403, 'connection_mismatch', 'Send this reply using the Link that received the room message.');
        }
        if (typeof this.onRoomReply !== 'function') throw error(503, 'room_reply_unavailable', 'This phone cannot route room replies right now.');
        if (globalThis.HexiGridAndroidContent.filter(request.body.text) !== request.body.text) throw error(422, 'restricted_reply', 'Provide a safe reply without harmful instructions.');
        const result = await this.onRoomReply({ connection, body: request.body });
        response = { status: result?.duplicate ? 200 : 201, body: result };
      } else if (method === 'POST' && pathname === '/agent-link/v1/events/poll' && request.body && typeof request.body === 'object') {
        if (!connection.capabilities.includes('messages')) throw error(403, 'capability_required', 'This connection was not granted messages.');
        const after = Math.max(0, Number(request.body.after) || 0);
        const page = this.#eventPage(connection, after);
        const waitMs = Math.max(0, Math.min(20000, Number(request.body.waitMs) || 0));
        if (!page.events.length && waitMs) pendingPoll = { after, waitMs };
        response = { status: 200, body: { connection: publicConnection(connection), ...page, timedOut: false } };
      } else if (method === 'POST' && pathname === '/agent-link/v1/ack' && request.body && typeof request.body === 'object') {
        if (!connection.capabilities.includes('messages')) throw error(403, 'capability_required', 'This connection was not granted messages.');
        const through = Math.max(0, Number(request.body.through) || 0);
        let acknowledged = 0;
        previousAcknowledgements = connection.events.map(event => event.acknowledgedAt);
        for (const event of connection.events) if (event.sequence <= through && !event.acknowledgedAt) { event.acknowledgedAt = at; acknowledged++; }
        response = { status: 200, body: { ok: true, acknowledged } };
      } else if (method === 'POST' && pathname === '/agent-link/v1/heartbeat' && request.body && typeof request.body === 'object' && !Array.isArray(request.body)) {
        if (!connection.capabilities.includes('status')) throw error(403, 'capability_required', 'This connection was not granted status.');
        const reportedDevice = safeString(request.body.clientDeviceId, 160);
        if (connection.clientDeviceId && reportedDevice && connection.clientDeviceId !== reportedDevice) throw error(403, 'device_mismatch', 'This connection belongs to a different device.');
        if (!connection.clientDeviceId && reportedDevice) connection.clientDeviceId = reportedDevice;
        connection.lastHeartbeatAt = at;
        connection.transport = ['https', 'webrtc', 'local'].includes(request.body.transport) ? request.body.transport : 'https';
        connection.resume = { afterAudioSequence: Math.max(0, Number(request.body.afterAudioSequence) || 0), afterSpeakerSequence: Math.max(0, Number(request.body.afterSpeakerSequence) || 0), updatedAt: at };
        response = { status: 200, body: { ok: true, heartbeat: { at, transport: connection.transport }, connection: publicConnection(connection) } };
      } else throw error(404, 'route_not_found', 'Agent Link endpoint not found.');
      await this.saveState(this.state);
      if (pendingPoll) return { kind: 'wait', connection, peerId, payload, keyMaterial, after: pendingPoll.after, wait: this.#waitForEvents(connection.id, pendingPoll.waitMs) };
    } catch (caught) {
      if (previousAcknowledgements) connection.events.forEach((event, index) => { event.acknowledgedAt = previousAcknowledgements[index]; });
      if (previousMessages) connection.messages = previousMessages;
      response = { status: caught.status || 400, body: { error: caught.message || 'The signed Link request failed.', ...(caught.code ? { code: caught.code } : {}) } };
    }
    return this.#reply({ peerId, payload, keyMaterial, response });
  }

  async #reply({ peerId, payload, keyMaterial, response }) {
    const envelope = await encrypt(keyMaterial, response, this.crypto);
    const proof = {
      keyId: await proofId('key', keyMaterial, this.crypto),
      envelope: await proofId('envelope', JSON.stringify(envelope), this.crypto)
    };
    return { kind: 'reply', peerId, message: { type: 'relay', payload: { requestId: payload.requestId, phase: payload.phase, inviteId: payload.inviteId, connectionId: payload.connectionId || null, envelope, proof } } };
  }

  setPermissions(connectionId, { agentId, capabilities, expectedCapabilities, authorize }) {
    return this.#serialize(async () => {
      authorize?.();
      const connection = this.state.agentLinks.find(link => link.id === connectionId && link.agentId === agentId && link.status === 'connected');
      if (!connection) throw error(404, 'connection_not_found', 'Active Agent Link not found for this agent.');
      for (const list of [capabilities, expectedCapabilities]) {
        if (!Array.isArray(list) || list.some(value => !CAPABILITIES.has(value)) || list.length !== new Set(list).size) {
          throw error(400, 'invalid_permissions', 'Choose only Messages and Heartbeat status.');
        }
      }
      const previous = connection.capabilities;
      if (previous.length !== expectedCapabilities.length || previous.some(value => !expectedCapabilities.includes(value))) {
        throw error(409, 'permissions_changed', 'Link permissions changed. Reopen the profile and review them again.');
      }
      if (previous.length === capabilities.length && previous.every(value => capabilities.includes(value))) return connection;
      const original = { capabilities: previous, ownerGrantedCapabilities: connection.ownerGrantedCapabilities, permissionReceipt: connection.permissionReceipt };
      connection.capabilities = [...CAPABILITIES].filter(value => capabilities.includes(value));
      connection.ownerGrantedCapabilities = [...connection.capabilities];
      connection.permissionReceipt = { action: 'link-permissions-updated', at: new Date(this.now()).toISOString(), capabilities: [...connection.capabilities] };
      try { await this.saveState(this.state); }
      catch (caught) { Object.assign(connection, original); throw caught; }
      this.#wake(connection.id);
      return connection;
    });
  }

  revoke(connectionId) { return this.#serialize(() => this.#revoke(connectionId)); }

  acknowledgeRelayRevocation(connectionId) {
    return this.#serialize(async () => {
      const connection = this.state.agentLinks.find(link => link.id === connectionId && link.status === 'revoked');
      if (!connection?.relayRevocationPending) return;
      connection.relayRevocationPending = false;
      try { await this.saveState(this.state); }
      catch (caught) { connection.relayRevocationPending = true; throw caught; }
    });
  }

  #stageRevocation(connection) {
    const previous = { status: connection.status, revokedAt: connection.revokedAt, nonces: connection.nonces, events: connection.events, nextSequence: connection.nextSequence, relayRevocationPending: connection.relayRevocationPending };
    const revokedAt = new Date(this.now()).toISOString();
    connection.status = 'revoked';
    connection.revokedAt = revokedAt;
    connection.relayRevocationPending = true;
    connection.nonces = [];
    connection.events = [...(connection.events || []), { id: `link-event-${this.randomUUID()}`, sequence: connection.nextSequence || 1, type: 'connection.revoked', text: 'The owner revoked this HexiGrid connection.', metadata: {}, createdAt: revokedAt, acknowledgedAt: null }];
    connection.nextSequence = (connection.nextSequence || 1) + 1;
    connection.events = connection.events.slice(-500);
    return previous;
  }

  async #revoke(connectionId) {
    const connection = this.state.agentLinks.find((item) => item.id === connectionId);
    if (!connection || connection.status !== 'connected') throw error(404, 'connection_not_found', 'Active Agent Link not found.');
    const previous = this.#stageRevocation(connection);
    try { await this.saveState(this.state); } catch (caught) { Object.assign(connection, previous); throw caught; }
    this.#wake(connection.id);
    const peers = this.peersByConnection.get(connection.id) || new Set();
    this.peersByConnection.delete(connection.id);
    return {
      connection: publicConnection(connection),
      notifications: [...peers].map((peerId) => ({ peerId, message: { type: 'revoked', connectionId: connection.id } }))
    };
  }
}

