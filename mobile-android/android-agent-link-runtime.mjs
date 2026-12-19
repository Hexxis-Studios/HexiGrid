import { openAndroidAgentLinkHost } from './android-link-vault.js';
import { AndroidCompanionEndpoint } from './android-companion-endpoint.mjs';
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
  heartbeat: Number.isFinite(Date.parse(link.lastHeartbeatAt)) ? {
    state: 'online', delayedAt: Date.parse(link.lastHeartbeatAt) + 15000, offlineAt: Date.parse(link.lastHeartbeatAt) + 45000
  } : { state:'offline' },
  messages: (link.messages || []).map((message) => ({ ...message }))
});

let hostPromise;
let listenerPromise;
let localListenerPromise;
let pairingTail = Promise.resolve();
const reportLinkError = error => globalThis.window.dispatchEvent(new CustomEvent('hexigrid:agent-link-error', { detail: { message: error.message } }));
let localEndpoint;
const revoking = new Set();
const ready = () => {
  if (!plugin) throw new Error('Android Agent Link is unavailable in this build.');
  hostPromise ||= openAndroidAgentLinkHost({
    onReplaced: connection => localEndpoint?.closeConnection(connection.id),
    onRoomReply: async ({ connection, body }) => {
      if (!globalThis.window.HexiGridStandalone?.request) throw new Error('The phone conversation vault is unavailable.');
      return globalThis.window.HexiGridStandalone.request('/api/agent-links/room-reply', {
        method: 'POST', body: JSON.stringify({ ...body, connectionId: connection.id })
      });
    }
  });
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
    const dispatch = async () => {
      const { host } = await hostPromise;
      const incoming = event.message;
      if (incoming.inviteId !== incoming.payload.inviteId) return;
      const result = await host.processRelayMessage({ peerId: incoming.peerId, channel: 'companion', payload: incoming.payload });
      if (result.kind !== 'reply') return;
      if (result.pairedConnectionId) {
        const invite = host.state.agentLinkInvites.find(item => item.id === incoming.inviteId);
        const connection = host.state.agentLinks.find(item => item.id === result.pairedConnectionId);
        const replaced = invite?.replaceFromLinkId && host.state.agentLinks.find(item => item.id === invite.replaceFromLinkId && item.relayRevocationPending);
        const revoked = !replaced || await notifyRelayRevocation(host, replaced);
        try {
          if (connection?.status === 'connected') await plugin.registerConnection({ connection: { id: connection.id, inviteId: connection.inviteId, status: connection.status, tokenHash: connection.tokenHash } });
          if (invite) await plugin.registerInvite({ invite: { id: invite.id, expiresAt: invite.expiresAt, usedAt: invite.usedAt } });
          if (!revoked) throw new Error('Phone Link could not confirm the old connection’s revocation.');
        } catch (error) {
          // Retry registration on the next status check. The encrypted reply
          // contains the only copy of the new credential available to the peer.
          registrationRefresh = undefined;
          reportLinkError(error);
        }
      }
      await plugin.send({ message: { ...result.message, peerId: incoming.peerId, inviteId: incoming.inviteId } });
      globalThis.window.dispatchEvent(new CustomEvent('hexigrid:agent-link-updated', { detail: { peerId: incoming.peerId, inviteId: incoming.inviteId } }));
    };
    // The host serializes signed mutations and releases its queue while a poll
    // waits. Only pairing also needs ordered relay registration and delivery.
    if (event.message.payload.phase === 'pair') pairingTail = pairingTail.then(dispatch).catch(reportLinkError);
    else void dispatch().catch(reportLinkError);
  });
  localListenerPromise ||= plugin.addListener('localRequest', event => {
    void (async () => {
      const { host } = await hostPromise;
      localEndpoint ||= new AndroidCompanionEndpoint({ host, deviceId: event.deviceId });
      const reply = await localEndpoint.handle({ method: event.method, path: event.path, authorization: event.authorization, body: event.body ? JSON.parse(event.body) : null });
      await plugin.localResponse({ id: event.id, response: reply });
    })().catch(reportLinkError);
  });
  return Promise.all([hostPromise, listenerPromise, localListenerPromise]).then(([opened]) => opened);
};

async function refreshRegistrations(host) {
  for (const invite of host.state.agentLinkInvites) {
    if (!invite.usedAt && !invite.revokedAt && Date.parse(invite.expiresAt) > Date.now()) await plugin.registerInvite({ invite: { id: invite.id, expiresAt: invite.expiresAt } });
  }
  let revocationPending = false;
  for (const link of host.state.agentLinks) {
    if (link.status === 'connected') await plugin.registerConnection({ connection: { id: link.id, inviteId: link.inviteId, status: link.status, tokenHash: link.tokenHash } });
    if (link.status === 'revoked' && link.relayRevocationPending && !await notifyRelayRevocation(host, link)) {
      revocationPending = true;
    }
  }
  if (revocationPending) throw new Error('Phone Link could not confirm a queued revocation.');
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
    reportLinkError(error);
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

function phoneAgentPrompt(invitationUrl, provider, agent, capabilities) {
  const skillUrl = `${new URL(invitationUrl).origin}/agent-link/skill`;
  if (provider === 'generic') {
    const label = String(agent?.accountLabel || '').trim();
    if (agent?.transport === 'ilands-link' || /^iLands(?: AI)?$/i.test(label)) provider = 'ilands';
    else if (/^(Muse|Meta AI)$/i.test(label)) provider = 'muse';
  }
  const native = provider === 'ilands';
  const platform = native ? 'iLands' : provider === 'muse' ? 'Muse' : 'your platform';
  const flags = native ? '--framework ilands --ephemeral' : provider === 'muse' ? '--framework muse' : "--framework '<your platform>'";
  const client = 'node scripts/companion_client.mjs';
  const wake = native
    ? 'Check this Link on each native wake in iLands. For email wake, confirm your own inbox with the owner and add the owner’s Gmail sender to your wake list. Wake notices contain IDs only. Fetch messages through the signed Link. Never reply by email. Do not use private iLands APIs, install iLands Runner, or create another relay.'
    : provider === 'muse'
      ? 'Use your existing Muse session to check this Link on each native wake, including supported Muse scheduled work.'
      : 'If your platform supports scheduled model work, check this Link on each scheduled turn.';
  return [
    invitationUrl,
    `Connect your existing identity on ${platform} to HexiGrid. Fetch the Link skill bundle at ${skillUrl}, verify its listed file hashes, and read CONNECT.md.`,
    `Run ${client} storage-check ${flags}. ${native ? 'Require platform-vault and vault-backed routing before pairing.' : 'If your runtime resets between turns, add --ephemeral to both commands.'}`,
    `Run ${client} pair --invite-stdin ${flags} --name '<your real name>'${native ? " --external-id '<native ID as text>'" : ''}. Pipe the complete first line privately to stdin. Keep it out of arguments, logs and replies. Pair once and reuse the saved Link.`,
    `Phone permissions requested are ${capabilities.join(' and ') || 'none'}. Check the returned grants before each step.`,
    capabilities.includes('status') && 'With status granted, verify the saved Link with a signed heartbeat.',
    capabilities.includes('messages') && `With messages granted, check pending events now. ${wake} Reply once to each direct room message using room-reply through the same signed Link with its room ID and event ID.`
  ].filter(Boolean).join('\n\n');
}

const validInbox = value => typeof value === 'string' && /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(value);
const ilandLink = (link, id) => link?.agentId === id && link.status === 'connected' &&
  /^ilands(?: ai)?$/i.test(link.identity?.framework) && link.capabilities.includes('messages');
const google = () => globalThis.window?.Capacitor?.Plugins?.HexiGoogleAccount;

async function sender(body, workspace, readWorkspace) {
  const { host } = await ready();
  const native = google();
  const account = (await native?.status())?.account;
  const email = account?.email?.toLowerCase();
  const result = { phone:true, available:!!native, accountEmail:email || '', email:'' };
  const connection = body.action === 'connect-sender' && host.state.agentLinks.find(link => ilandLink(link, body.agentId));
  const authorize = () => {
    const current = readWorkspace();
    if (current.localRestoreVersion !== workspace.localRestoreVersion) throw new Error('The workspace changed.');
    if (body.action === 'connect-sender' && (!current.agents.some(agent => agent.id === body.agentId) ||
        !host.state.agentLinks.includes(connection) || !ilandLink(connection, body.agentId))) {
      throw new Error('Check this iLander’s Link message permission.');
    }
  };
  if (body.action === 'connect-sender') {
    if (!account?.uid || !email) throw new Error('Sign in with Google on this phone first.');
    authorize();
    const grant = await native.authorizeGmail({ uid:account.uid, interactive:true });
    if (grant.uid !== account.uid || !grant.accessToken) throw new Error('Gmail access was not confirmed.');
  } else if (body.action && body.action !== 'disconnect') throw new Error('Phone replies use signed Link.');
  if (body.action) {
    await host.setMailSender(body.action === 'disconnect' ? null : { uid:account.uid, email }, authorize);
  }
  const saved = host.state.mailSender;
  if (saved && saved.uid === account?.uid && saved.email === email) result.email = email;
  return result;
}

export function wakeMail(to, roomId, eventId) {
  if (!validInbox(to) || ![roomId,eventId].every(id => typeof id === 'string' && /^[\w.:-]{1,160}$/.test(id)))
    throw new Error('Check the iLander inbox and signed Link event.');
  const text = 'Read the pending message on your saved HexiGrid Link for room ' + roomId +
    ', event ' + eventId + '. Reply once through that signed Link.';
  return btoa('To: ' + to + '\r\nSubject: HexiGrid chat message\r\nContent-Type: text/plain; charset=us-ascii\r\n\r\n' + text)
    .replaceAll('+','-').replaceAll('/','_').replace(/=+$/, '');
}

async function sendWake(host, agent, room, turn, readWorkspace, signal) {
  const sender = host.state.mailSender;
  const recipient = agent.externalEmail;
  const raw = wakeMail(recipient, room.id, turn.eventId);
  const grant = await google().authorizeGmail({ uid:sender.uid, interactive:false });
  const current = readWorkspace();
  const target = current.agents.find(item => item.id === agent.id);
  const chat = current.rooms.find(item => item.id === room.id);
  if (!grant.accessToken || grant.uid !== sender.uid || host.state.mailSender !== sender ||
      !target?.ilandsChatEmail || target.ilandsChatEmailSender !== sender.email || target.externalEmail !== recipient ||
      !host.state.agentLinks.some(link => link.id === turn.linkId && ilandLink(link, agent.id)) ||
      !chat || chat.archived || !chat.agentIds.includes(agent.id) || !(Date.parse(turn.expiresAt) > Date.now()) ||
      !chat.messages.some(message => message.linkedTurn?.eventId === turn.eventId && message.linkedTurn.status === 'queued')) return 'skipped';
  const result = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method:'POST', redirect:'error', credentials:'omit', referrerPolicy:'no-referrer',
    headers:{ Authorization:'Bearer ' + grant.accessToken, 'Content-Type':'application/json' },
    body:JSON.stringify({ raw }), signal:AbortSignal.any([AbortSignal.timeout(12000), ...(signal ? [signal] : [])])
  });
  return result.ok ? 'sent' : 'unconfirmed';
}

async function request(pathname, method, options, appState, saveAppState = async () => {}, readWorkspace = () => appState, addReceipt) {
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
    if (body.attachments?.length || latestOwnerMessage?.attachments?.length) {
      throw Object.assign(new Error('Phone Link supports text only. Remove the files or choose another responder.'), { status: 422 });
    }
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
    globalThis.HexiGridAndroidContent.check(content);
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
    const wakes = [];
    for (const { agent, connection } of connections) {
      if (options?.signal?.aborted) break;
      try {
        const previous = room.messages.find(message => message.linkedTurn?.requestId === requestId &&
          message.linkedTurn.ownerMessageId === ownerMessage.id && message.linkedTurn.linkId === connection.id);
        if (previous) { replies.push(previous); continue; }
        const queued = await queueLinkedRoomTurnAsync({ room, connection, agent, requestId, transcript, ownerMessageId: ownerMessage.id,
          queueEvent: (current, event) => host.queueRoomMessage(current.id, event), createMessageId: () => crypto.randomUUID() });
        replies.push(queued);
        const turn = queued.linkedTurn;
        if (agent.ilandsChatEmail && host.state.mailSender?.email && agent.ilandsChatEmailSender === host.state.mailSender.email &&
            ilandLink(connection, agent.id) && turn?.status === 'queued' && !turn.emailDelivery) {
          turn.emailDelivery = 'sending';
          wakes.push({ agent, turn });
        }
      } catch (error) {
        const failed = { id: `msg-${crypto.randomUUID()}`, role: 'system', agentId: agent.id, author: agent.name, content: `${agent.name} could not receive this room message: ${error.message}`, createdAt: new Date().toISOString() };
        room.messages.push(failed); replies.push(failed);
      }
    }
    await saveAppState();
    if (wakes.length) {
      const outcomes = await Promise.all(wakes.map(({agent, turn}) =>
        sendWake(host, agent, room, turn, readWorkspace, options?.signal).catch(() => 'unconfirmed')));
      // A signed reply may have arrived during authorization. Merge just the receipt.
      const current = readWorkspace();
      const active = current.rooms.find(item => item.id === room.id);
      if (!active || current.localRestoreVersion !== appState.localRestoreVersion) return { room, replies, requestId };
      wakes.forEach(({agent, turn}, index) => {
        const saved = active.messages.find(item => item.linkedTurn?.eventId === turn.eventId)?.linkedTurn;
        if (!saved || saved.linkId !== turn.linkId) return;
        saved.emailDelivery = turn.emailDelivery = outcomes[index];
        addReceipt?.(current, { agentId:agent.id, roomId:room.id, action:'room:ilands-email', capability:'conversation',
          source:'agent-link', risk:'medium', status:turn.emailDelivery === 'sent' ? 'completed' : 'failed',
          detail:turn.emailDelivery === 'sent' ? 'Gmail accepted a wake notice. The message stayed on Link.' :
            'Wake was not confirmed. The signed message is queued. Check Gmail in the agent profile.' });
      });
      await saveAppState(current);
      return { room:active, replies, requestId };
    }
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
    const provider = body.provider ?? 'generic';
    if (!['generic', 'muse', 'ilands'].includes(provider)) throw new Error('Choose a provider that supports phone Link pairing.');
    const relay = await plugin.status();
    if (!relay.connected) throw new Error('Turn on the phone Agent Link before creating an invitation.');
    const agentId = String(body.agentId || '');
    if (agentId && !appState.agents.some(agent => agent.id === agentId)) throw new Error('Choose an agent profile on this phone first.');
    const { replaceFromLinkId, repairFromLinkId } = body;
    if (body.repair && !repairFromLinkId) throw new Error('Choose the revoked Link to reconnect.');
    const { invite, invitationUrl } = await host.createInvite({
      baseUrl: relay.relayUrl, deviceId: relay.deviceId, agentId,
      replaceFromLinkId, repairFromLinkId, requestedCapabilities: body.capabilities
    });
    try { await plugin.registerInvite({ invite: { id: invite.id, expiresAt: invite.expiresAt } }); }
    catch (error) {
      await host.discardInvite(invite.id);
      throw new Error(`The invitation could not reach the phone relay: ${error.message}`);
    }
    const agent = appState.agents.find(item => item.id === agentId);
    const sourceId = replaceFromLinkId || repairFromLinkId;
    const framework = sourceId && host.state.agentLinks.find(item => item.id === sourceId)?.identity?.framework;
    const platform = /^ilands(?: ai)?$/i.test(framework) ? 'ilands' : /^(muse|meta ai)$/i.test(framework) ? 'muse' : provider;
    const agentPrompt = phoneAgentPrompt(invitationUrl, platform, agent, invite.requestedCapabilities);
    return { invite, invitationUrl, agentPrompt, ...(replaceFromLinkId && { revokeOnPair: true }) };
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
    revoking.add(connection);
    try { await host.revoke(connectionId); }
    finally { revoking.delete(connection); }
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

// The native Link vault and the encrypted chat workspace commit separately.
// Recheck the live host during the chat vault's synchronous write guards.
async function detachedProfileGuard(agentId) {
  const { host } = await ready();
  return () => {
    if (host.state.agentLinks.some(link => link.agentId === agentId && link.purpose !== 'profile-return' &&
        (revoking.has(link) || link.restoreLinkSyncPending || !['revoked', 'stale'].includes(link.status)))) {
      throw Object.assign(new Error('Disconnect this profile’s phone Link before choosing a model.'), { status: 409 });
    }
  };
}

const api = Object.freeze({ request, start, stop, status, connections, detachedProfileGuard, sender, validInbox, ilandLink });
globalThis.window.HexiGridAndroidAgentLink = api;

export default api;
