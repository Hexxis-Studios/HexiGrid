import { openAndroidAgentLinkHost } from './android-link-vault.js';
import { AndroidCompanionEndpoint } from './android-companion-endpoint.mjs';
import { ilandsRoomMessage, isIlandsAgent } from './android-ilands-room.mjs';
import { acceptLinkedRoomReply, isLinkedRoomAgent, queueLinkedRoomTurnAsync, selectLinkedRoomConnection } from './linked-room-chat-core.mjs';

const plugin = globalThis.window?.Capacitor?.Plugins?.HexiAgentLinkRelay;
const publicConnection = (link) => ({
  id: link.id, inviteId: link.inviteId, agentId: link.agentId || null,
  identity: link.identity, capabilities: [...(link.capabilities || [])], status: link.status,
  authorizationStatus: link.status, grantedCapabilities: [...(link.ownerGrantedCapabilities || link.capabilities || [])],
  permissionReceipt: link.permissionReceipt || null,
  trustLevel: 'scoped', clientDeviceId: link.clientDeviceId,
  connectedAt: link.connectedAt, lastSeenAt: link.lastSeenAt,
  lastHeartbeatAt: link.lastHeartbeatAt || null, revokedAt: link.revokedAt || null,
  messages: (link.messages || []).map((message) => ({ ...message }))
});

let hostPromise;
let listenerPromise;
let localListenerPromise;
let eventTail = Promise.resolve();
let localEndpoint;
const ready = () => {
  if (!plugin) throw new Error('Android Agent Link is unavailable in this build.');
  hostPromise ||= openAndroidAgentLinkHost({ onRoomReply: async ({ connection, body }) => {
    if (!globalThis.window.HexiGridStandalone?.request) throw new Error('The phone conversation vault is unavailable.');
    return globalThis.window.HexiGridStandalone.request('/api/agent-links/room-reply', {
      method: 'POST', body: JSON.stringify({ connectionId: connection.id, ...body })
    });
  } });
  listenerPromise ||= plugin.addListener('relayEvent', event => {
    if (event.kind !== 'relay' || !event.message) {
      if (event.kind === 'status' && event.status === 'stopped') {
        localEndpoint?.close();
        localEndpoint = null;
      }
      if (event.kind === 'status') recoverRelayRegistrations(event);
      globalThis.window.dispatchEvent(new CustomEvent('hexigrid:agent-link-status', { detail: event }));
      return;
    }
    if (event.message.type !== 'relay' || !event.message.peerId || !event.message.payload) return;
    eventTail = eventTail.then(async () => {
      const { host } = await hostPromise;
      const incoming = event.message;
      const result = await host.processRelayMessage({ peerId: incoming.peerId, channel: 'companion', payload: incoming.payload });
      if (result.kind !== 'reply') return;
      if (incoming.payload?.phase === 'pair') {
        const invite = host.state.agentLinkInvites.find(item => item.id === incoming.inviteId);
        const connection = host.state.agentLinks.find(item => item.inviteId === incoming.inviteId && item.status === 'connected');
        if (connection) {
          if (invite) await plugin.registerInvite({ invite: { id: invite.id, expiresAt: invite.expiresAt, usedAt: invite.usedAt } });
          await plugin.registerConnection({ connection: { id: connection.id, inviteId: connection.inviteId, status: connection.status, tokenHash: connection.tokenHash } });
        }
      }
      await plugin.send({ message: { ...result.message, peerId: incoming.peerId, inviteId: incoming.inviteId } });
      globalThis.window.dispatchEvent(new CustomEvent('hexigrid:agent-link-updated', { detail: { peerId: incoming.peerId, inviteId: incoming.inviteId } }));
    }).catch(error => globalThis.window.dispatchEvent(new CustomEvent('hexigrid:agent-link-error', { detail: { message: error.message } })));
  });
  localListenerPromise ||= plugin.addListener('localRequest', event => {
    void (async () => {
      const { host } = await hostPromise;
      localEndpoint ||= new AndroidCompanionEndpoint({ host, deviceId: event.deviceId });
      const reply = await localEndpoint.handle({ method: event.method, path: event.path, authorization: event.authorization, body: event.body ? JSON.parse(event.body) : null });
      await plugin.localResponse({ id: event.id, response: reply });
    })().catch(error => globalThis.window.dispatchEvent(new CustomEvent('hexigrid:agent-link-error', { detail: { message: error.message } })));
  });
  return Promise.all([hostPromise, listenerPromise, localListenerPromise]).then(([opened]) => opened);
};

async function refreshRegistrations(host) {
  for (const invite of host.state.agentLinkInvites) {
    if (!invite.usedAt && !invite.revokedAt && Date.parse(invite.expiresAt) > Date.now()) await plugin.registerInvite({ invite: { id: invite.id, expiresAt: invite.expiresAt } });
  }
  for (const link of host.state.agentLinks) {
    if (link.status === 'connected') await plugin.registerConnection({ connection: { id: link.id, inviteId: link.inviteId, status: link.status, tokenHash: link.tokenHash } });
    if (link.status === 'revoked' && link.relayRevocationPending && !await notifyRelayRevocation(host, link)) {
      throw new Error('Phone Link could not confirm a queued revocation.');
    }
  }
}

let registrationRefresh;

function recoverRelayRegistrations(status) {
  if (status.status !== 'connected' || status.mode === 'local') {
    registrationRefresh = undefined;
    return;
  }
  // The service may have connected before the WebView loaded. Both status
  // snapshots and native events can recover the same saved registrations.
  if (registrationRefresh) return registrationRefresh;
  const pending = ready().then(({ host }) => refreshRegistrations(host)).catch(error => {
    if (registrationRefresh !== pending) return;
    registrationRefresh = undefined;
    globalThis.window.dispatchEvent(new CustomEvent('hexigrid:agent-link-error', { detail: { message: error.message } }));
  });
  registrationRefresh = pending;
  return pending;
}

async function notifyRelayRevocation(host, connection) {
  try {
    const relay = await plugin.status();
    if (relay.mode === 'local') return true;
    await plugin.registerConnection({ connection: { id: connection.id, inviteId: connection.inviteId, status: 'revoked' } });
    await host.acknowledgeRelayRevocation(connection.id);
    return true;
  } catch { return false; }
}

async function request(pathname, method, options, appState, saveAppState = async () => {}, readWorkspace = () => appState) {
  const body = options?.body ? JSON.parse(options.body) : {};
  const roomTurnRoute = pathname.match(/^\/api\/rooms\/([^/]+)\/turns$/);
  const roomStopRoute = pathname.match(/^\/api\/rooms\/([^/]+)\/stop$/);
  const roomReplyRoute = pathname === '/api/agent-links/room-reply';
  const permissionsRoute = pathname.match(/^\/api\/agent-links\/([^/]+)\/permissions$/);
  if (method !== 'GET' && !roomTurnRoute && !roomStopRoute && !roomReplyRoute && !permissionsRoute) {
    if (appState.settings?.workMode === 'plan') throw new Error('Planning mode cannot change phone connections.');
    if (appState.settings?.approvalPolicy !== 'full' && body.approved !== true) throw new Error('Approve this phone connection change first.');
  }
  const { host } = await ready();
  if (permissionsRoute && method === 'PATCH') {
    if (!body || typeof body.agentId !== 'string' || !body.agentId) throw Object.assign(new Error('Choose the agent for these permissions.'), { status: 400 });
    const authorize = () => {
      const current = readWorkspace();
      if (current.localRestoreVersion !== appState.localRestoreVersion || current.settings.workMode === 'plan' ||
          !current.agents.some(agent => agent.id === body.agentId)) {
        throw Object.assign(new Error('The workspace, mode, or agent changed. Reopen the profile to review permissions.'), { status: 403 });
      }
      if (body.approved !== true) throw Object.assign(new Error('Confirm the selected Link permissions.'), { status: 409, body: { approvalRequired: true } });
    };
    const connectionId = decodeURIComponent(permissionsRoute[1]);
    const previousReceipt = host.state.agentLinks.find(link => link.id === connectionId)?.permissionReceipt;
    const connection = await host.setPermissions(connectionId, {
      agentId: body.agentId, capabilities: body.capabilities, expectedCapabilities: body.expectedCapabilities, authorize,
    });
    if (connection.permissionReceipt !== previousReceipt) localEndpoint?.closeConnection(connectionId);
    return { connection: publicConnection(connection) };
  }
  if (roomTurnRoute && method === 'POST') {
    const room = appState.rooms.find(item => item.id === decodeURIComponent(roomTurnRoute[1]));
    if (!room) throw new Error('Room not found.');
    if (room.archived) throw new Error('Restore this room before sending.');
    if (Object.hasOwn(body, 'expectedMemoryProjectId') && body.expectedMemoryProjectId !== (room.memoryProjectId || null)) {
      throw Object.assign(new Error('This chat’s Memory project changed. Review the project before sending.'), {
        status: 409, body: { code: 'CHAT_MEMORY_PROJECT_CHANGED' }
      });
    }
    const existingMessage = body.includeUserMessage === false;
    const latestOwnerMessage = existingMessage ? room.messages.findLast(message => message.role === 'user') : null;
    if (existingMessage && (!latestOwnerMessage?.id || latestOwnerMessage.id !== body.parentMessageId)) {
      throw Object.assign(new Error('The chat changed before this reply started.'), { status: 409 });
    }
    const content = String((existingMessage ? latestOwnerMessage.content : body.content) || '').trim();
    const requestId = String(body.requestId || '').trim();
    if (!content || content.length > 12000) throw new Error('Write a message of at most 12,000 characters.');
    if (!requestId || requestId.length > 100) throw new Error('A stable room request ID is required.');
    const selectedIds = [...new Set((Array.isArray(body.agentIds) ? body.agentIds : room.agentIds).filter(agentId => appState.agents.some(agent => agent.id === agentId)))];
    if (!selectedIds.length) throw new Error('Select at least one agent first.');
    const selected = selectedIds.map(agentId => appState.agents.find(agent => agent.id === agentId));
    const connections = selected.map(agent => ({ agent, connection: selectLinkedRoomConnection(agent, host.state.agentLinks) }));
    if (connections.some(({ agent, connection }) => !isLinkedRoomAgent(agent, connection ? [connection] : []))) return null;
    if (!existingMessage && room.messages.some(message => message.role === 'user' && message.roomTurnRequestId === requestId)) return { room, requestId, duplicate: true };
    const unavailable = connections.find(item => !item.connection);
    if (unavailable) {
      throw Object.assign(new Error(`${unavailable.agent.name} has no active Link with message permission on this device.`), { status: 409 });
    }
    options?.signal?.throwIfAborted();
    if (existingMessage && selectedIds.some(id => !room.agentIds.includes(id))) {
      throw Object.assign(new Error('This agent is no longer a responder in this room.'), { status: 409 });
    }
    const ownerMessage = latestOwnerMessage || { id: `msg-${crypto.randomUUID()}`, role: 'user', author: 'You', content, roomTurnRequestId: requestId,
      createdAt: new Date().toISOString(), memoryProjectId: room.memoryProjectId || null };
    if (!existingMessage) {
      room.agentIds = [...new Set([...room.agentIds, ...selectedIds])];
      room.messages.push(ownerMessage);
      await saveAppState();
    }
    const transcript = room.messages.slice(-18).map(message => `${message.author || message.role}: ${message.content}`).join('\n');
    const replies = [];
    for (const { agent, connection } of connections) {
      if (options?.signal?.aborted) break;
      try {
        const previous = room.messages.find(message => message.linkedTurn?.requestId === requestId &&
          message.linkedTurn.ownerMessageId === ownerMessage.id && message.linkedTurn.linkId === connection.id);
        if (previous) { replies.push(previous); continue; }
        const queued = await queueLinkedRoomTurnAsync({ room, connection, agent, requestId, transcript, ownerMessageId: ownerMessage.id,
          queueEvent: (current, event) => host.queueRoomMessage(current.id, event), createMessageId: () => crypto.randomUUID() });
        if (isIlandsAgent(agent, connection)) {
          try {
            const bridge = globalThis.window.HexiGridAndroidAgentApps;
            if (typeof bridge?.sendIlandsMessage !== 'function') throw new Error('The Android iLands chat bridge is unavailable.');
            await bridge.sendIlandsMessage({ requestId, agentName: connection.identity?.name || agent.name,
              message: ilandsRoomMessage({ room, content, requestId }) });
            queued.nativeDelivery = 'confirmed';
            queued.content = 'Message queued on the signed Companion Link and sent to the linked iLands chat; waiting for the signed reply.';
          } catch (error) {
            queued.nativeDelivery = 'failed';
            queued.content = `Message remains queued on the signed Companion Link, but iLands chat delivery failed: ${String(error?.message || 'Android could not send the native chat message.').slice(0, 240)}`;
          }
        }
        replies.push(queued);
      } catch (error) {
        const failed = { id: `msg-${crypto.randomUUID()}`, role: 'system', agentId: agent.id, author: agent.name, content: `${agent.name} could not receive this room message: ${error.message}`, createdAt: new Date().toISOString() };
        room.messages.push(failed); replies.push(failed);
      }
    }
    await saveAppState();
    return { room, replies, requestId };
  }
  if (roomStopRoute && method === 'POST') {
    const room = appState.rooms.find(item => item.id === decodeURIComponent(roomStopRoute[1]));
    if (!room) throw new Error('Room not found.');
    const requestId = String(body.requestId || '').trim();
    if (!requestId) throw new Error('Specify the reply request ID.');
    const pending = room.messages.filter(message => message.linkedTurn?.requestId === requestId && message.linkedTurn.status === 'queued');
    if (!pending.length) return null;
    for (const message of pending) {
      message.linkedTurn.status = 'cancelled';
      message.delivery = 'cancelled-link';
      message.content = 'The owner cancelled this external reply request. Saved messages were retained.';
    }
    await saveAppState();
    return { room, stopped: true };
  }
  if (roomReplyRoute && method === 'POST') {
    const connection = host.state.agentLinks.find(link => link.id === body.connectionId && link.status === 'connected');
    const agent = connection && appState.agents.find(item => item.id === connection.agentId);
    const { connectionId, ...replyBody } = body;
    const result = acceptLinkedRoomReply({ rooms: appState.rooms, connection, agent, body: replyBody });
    if (!result.duplicate) {
      await saveAppState();
      globalThis.window.dispatchEvent(new CustomEvent('hexigrid:agent-link-updated', { detail: { connectionId, roomId: replyBody.roomId } }));
    }
    return result;
  }
  if (pathname === '/api/agent-links' && method === 'GET') return { connections: host.state.agentLinks.map(publicConnection), transfers: [], approvals: [] };
  if (pathname === '/api/agent-links/invites' && method === 'POST') {
    const relay = await plugin.status();
    if (!relay.connected) throw new Error('Turn on the phone Agent Link before creating an invitation.');
    const agentId = String(body.agentId || '');
    if (agentId && !appState.agents.some(agent => agent.id === agentId)) throw new Error('Choose an agent profile on this phone first.');
    const created = await host.createInvite({ baseUrl: relay.relayUrl, deviceId: relay.deviceId, agentId, requestedCapabilities: ['messages', 'status'] });
    const invite = host.state.agentLinkInvites.find(item => item.id === created.invite.id);
    try { await plugin.registerInvite({ invite: { id: invite.id, expiresAt: invite.expiresAt } }); }
    catch (error) {
      host.state.agentLinkInvites = host.state.agentLinkInvites.filter(item => item.id !== invite.id);
      await host.vault.save(host.state);
      throw new Error(`The invitation could not reach the phone relay: ${error.message}`);
    }
    const skillUrl = `${new URL(created.invitationUrl).origin}/agent-link/skill`;
    const agent = appState.agents.find(item => item.id === agentId);
    const isIlandsAgent = agent?.transport === 'ilands-link' || /^iLands(?: AI)?$/i.test(String(agent?.accountLabel || '').trim());
    const ilandsInstructions = isIlandsAgent
      ? `\n\nFor this native iLands agent, use your existing iLands recurring activity to check this Link on each wake, with the most responsive cadence your current settings and limits allow. Reply to direct HexiGrid room messages over this same signed Link. HexiGrid may also deliver the owner's room text into this existing iLands DM as a wake; treat that as the same turn, and put the answer only in the HexiGrid room through the signed Link. Do not send a second answer in this iLands DM. Do not call undocumented/private iLands APIs, install iLands Runner, or create another relay.`
      : '';
    const agentPrompt = `${created.invitationUrl}\n\nConnect your existing agent identity to HexiGrid through its Companion Link client. Keep your own voice, memory and skills. Fetch the Link skill bundle at ${skillUrl}, verify its listed file hashes, and follow CONNECT.md using your platform's protected credential vault. Pair this invitation once; use your existing agent runtime without installing another runner.\n\nFor HexiGrid chats, follow the room-message instructions in SKILL.md. After pairing, check for pending messages immediately. On each normal agent wake, check the saved Link's pending events and reply to direct room messages through that same Link in your own voice. A queued message cannot wake an idle model by itself. For live chat, use a native event-trigger or scheduled-agent feature only if it can cause your own model to handle Link events; the Link watcher alone reports events and cannot wake cognition. If your runtime cannot do that, explain that replies wait until its next native wake. The phone grants conversation messages and connection status only.${ilandsInstructions}`;
    return { invite: created.invite, invitationUrl: created.invitationUrl, agentPrompt };
  }
  const messageRoute = pathname.match(/^\/api\/agent-links\/([^/]+)\/messages$/);
  if (messageRoute && method === 'POST') {
    const text = String(body.text || '').trim();
    const event = await host.queueMessage(decodeURIComponent(messageRoute[1]), text);
    return { event };
  }
  const connectionRoute = pathname.match(/^\/api\/agent-links\/([^/]+)$/);
  if (connectionRoute && method === 'DELETE') {
    const connectionId = decodeURIComponent(connectionRoute[1]);
    const connection = host.state.agentLinks.find(item => item.id === connectionId && item.status === 'connected');
    if (!connection) throw new Error('Active phone connection not found.');
    await host.revoke(connectionId);
    localEndpoint?.closeConnection(connectionId);
    const relayNotified = await notifyRelayRevocation(host, connection);
    return { connection: publicConnection(connection), revoked: true, relayNotified };
  }
  return null;
}

async function start() {
  await ready();
  const result = await plugin.startLocal();
  localEndpoint = null;
  return result;
}

async function stop() { await ready(); await plugin.stop(); return plugin.status(); }
async function status() {
  await ready();
  const current = await plugin.status();
  recoverRelayRegistrations(current);
  return current;
}
async function connections() { const { host } = await ready(); return host.state.agentLinks.map(publicConnection); }

const api = Object.freeze({ request, start, stop, status, connections });
globalThis.window.HexiGridAndroidAgentLink = api;

export default api;
