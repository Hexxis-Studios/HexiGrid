import { createHash, createHmac, randomUUID } from 'node:crypto';
import { autonomousTurnAllowed, autonomousWakeAllowed } from './linked-room-chat-core.mjs';
import { PROFILE_RETURN_PURPOSE } from './agent-link.mjs';
import { encryptRelayEnvelope } from './agent-relay-crypto.mjs';

export function dotLink(link) {
  return link?.status === 'connected' && link.purpose !== PROFILE_RETURN_PURPOSE &&
    link.identity?.framework?.toLowerCase() === 'dot' && link.capabilities?.includes('messages');
}

export function dotInbox(value) {
  const address = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return /^(?!\.)(?!.*\.\.)(?![^@]*\.@)[a-z0-9.-]{1,30}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)?dotmail\.com$/.test(address) ? address : '';
}

const hash = value => createHash('sha256').update(value).digest('hex');
export const dotSubject = id => 'HexiGrid wake ' + hash(id).slice(0, 24);
export const dotAccount = email => 'dot-mail-' + hash(email.trim().toLowerCase());

// The Gmail trigger sees the whole From header. Each wake can arrive in a
// new thread. Keep both expressions specific to this sender and this Link.
export function dotWatchFilters(sender, subject) {
  const literal = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const address = literal(sender);
  return {
    from_match: '(?i)^(?:'+address+'|[^<>\\r\\n]*[ \\t]+'+address+'|[^<>\\r\\n]*<'+address+'>)$',
    subject_match: '^'+literal(subject)+'$'
  };
}

// The approval binds one owner workspace to one Link. Use a per-Link
// pseudonym so no Google account or cross-Dot identifier is disclosed.
export function dotOwnerId(link) {
  if (!link?.dotRelay || !dotLink(link) || !link.id || !link.tokenHash) return;
  return 'owner-' + createHmac('sha256', link.tokenHash).update('dot-owner-v1\n' + link.id).digest('hex').slice(0,32);
}

const roomAddress = /^room-[a-f0-9]{8}(?:-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})?$/i;
// Match Message Dot's choice of direct chat. A room ID is an address, never
// evidence of authorship. Do not disclose room titles, call or group IDs.
function directChatId(agentId, rooms) {
  if (!agentId || !Array.isArray(rooms)) return;
  const room = rooms.filter(r => !r.archived && !r.callId && !r.memoryProjectId && Array.isArray(r.agentIds) &&
    r.agentIds.length === 1 && r.agentIds[0] === agentId)
    .sort((a,b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')))[0];
  if (roomAddress.test(room?.id || '')) return room.id;
}

export function dotDirectRoomId(link, rooms) {
  if (link?.dotRelay && dotLink(link)) return directChatId(link.agentId, rooms);
}

// Only the host reserves an address. An abandoned invitation never creates a
// chat. Associate the address with the profile only after a successful pair.
export function reserveDotChat(invite, rooms) {
  if (!invite.dotRelay || invite.dotWake?.method !== 'gmail' || invite.usedAt) return;
  const existing = directChatId(invite.agentId, rooms);
  invite.dotRoomId = existing || 'room-' + randomUUID();
  invite.dotCreateRoom = !existing;
  return invite.dotRoomId;
}

// Check both at notification time and when a pending event is read.
export function dotInitiativeAllowed(workspace, link, room, turn) {
  return Boolean(link?.dotRelay && dotLink(link) && autonomousTurnAllowed(workspace, link, room, turn));
}

// The signed inbox contains room context as well as the exact saved author
// text. Never infer the author from transcript labels, agent text or mail.
export function dotInboxPage(page, link, rooms, initiativeProof) {
  const ownerId = dotOwnerId(link);
  if (!ownerId) return page;
  const events = page.events.filter(event => event.type !== 'room-message-inactive').map(event => {
    if (event.type !== 'room-message') return event;
    const room = rooms.find(r => r.id === event.metadata?.roomId && !r.archived && r.agentIds.includes(link.agentId));
    const turn = room?.messages.find(m => m.linkedTurn?.eventId === event.id && m.linkedTurn.linkId === link.id)?.linkedTurn;
    if (turn?.initiativeTaskId) {
      const proof = initiativeProof?.(room, turn, event);
      return proof ? {...event, ownerId, initiativeProof:proof} : null;
    }
    if (turn?.status !== 'queued' || turn.dotOwnerId !== ownerId || turn.ownerMessageId !== event.metadata.ownerMessageId ||
        (turn.startedProjectId || null) !== (room.memoryProjectId || null)) return event;
    const parent = room.messages.find(m => m.id === turn.ownerMessageId && m.role === 'user');
    if (typeof parent?.content !== 'string' || parent.content.length > 12000 ||
        (parent.memoryProjectId || null) !== (room.memoryProjectId || null)) return event;
    return {...event, ownerId, ownerMessage:parent.content,
      ...(turn.dotOwnerProof && {ownerProof:turn.dotOwnerProof})};
  });
  return {...page, events:events.filter(Boolean)};
}

export function savedDotWatch(link, agent) {
  const wake = agent?.dotWake;
  if (!link?.dotRelay || !dotLink(link) || agent?.id !== link.agentId || wake?.linkId !== link.id ||
      wake.method !== 'gmail' || !dotRecipient(wake) || !wake.sender) return;
  return {sender:wake.sender, recipient:wake.recipient, subject:dotSubject(link.id)};
}

// A delayed send must still be for the watch selected when the user sent it.
export function dotWatchRevision(link, agent) {
  const watch = savedDotWatch(link, agent);
  return watch && agent.dotWake.routeVersion === 1
    ? hash(JSON.stringify([link.id, agent.id, agent.dotWake.account, watch]))
    : '';
}

// Only the local owner's choice is transferred. Agent-supplied mail settings
// in an enrollment request are never used.
export function finishDotWake(invite, link, agent, rooms) {
  const selected = invite?.dotWake;
  if (!selected || !invite.dotRelay || !link?.dotRelay || !dotLink(link) ||
      link.agentId !== agent.id || link.inviteId !== invite.id || !invite.usedAt ||
      selected.method !== 'gmail' || !dotRecipient(selected)) return;
  const {account, sender, recipient} = selected;
  if (invite.dotCreateRoom && roomAddress.test(invite.dotRoomId) && Array.isArray(rooms) &&
      !rooms.some(room => room.id === invite.dotRoomId) && !directChatId(agent.id, rooms)) {
    rooms.push({id:invite.dotRoomId, name:agent.name, description:`Direct chat with ${agent.name}.`,
      agentIds:[agent.id], messages:[], createdAt:link.connectedAt, workMode:'converse'});
  }
  agent.dotWake = {account, sender, recipient, method:'gmail', linkId:link.id, routeVersion:1};
  delete invite.dotWake;
  return {sender, recipient, subject:dotSubject(link.id)};
}
export function dotRecipient({ method, recipient, sender, ownerEmail }) {
  if (method === 'dotmail') return sender && ownerEmail?.trim().toLowerCase() === sender.toLowerCase() ? dotInbox(recipient) : '';
  if (method !== 'gmail' || typeof recipient !== 'string') return '';
  const address = recipient.trim().toLowerCase();
  return address.length <= 254 && /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(address) && !/@(?:.*\.)?dotmail\.com$/.test(address) ? address : '';
}
// A wake can change a saved address, never the paired identity or credential.
// Use a separate key domain so a mail envelope cannot be a Link request.
export function dotWakeRoute(link, origin, issued = Date.now()) {
  if (!dotLink(link) || !link.dotRelay || !/^[\w-]{43}$/.test(link.tokenHash || '') ||
      !/^https:\/\/[a-z2-7]{25}[aeimquy4]\.srv\.us$/.test(origin)) {
    throw new Error('Start the Dot relay first.');
  }
  const {iv, data, tag} = encryptRelayEnvelope(`dot-route-v1\n${link.id}\n${link.tokenHash}`, {origin, issued});
  return 'HG1_' + Buffer.concat([iv, data, tag].map(part => Buffer.from(part, 'base64url'))).toString('base64url');
}

export function dotNotification(config, route = '') {
  const recipient = dotRecipient(config);
  if (!recipient) throw new Error('Check the Dot inbox and sender.');
  if (route && (config.method !== 'gmail' || !/^HG1_[\w-]{80,480}$/.test(route))) throw Error('Invalid Dot notification.');
  const text = route ? 'HexiGrid wake\r\n' + route :
    'Check your saved HexiGrid Link now. Resume your private connection, read pending room-message events and send signed room-reply answers in the original rooms. Keep answers in HexiGrid. No email reply is needed.';
  return Buffer.from(['To: ' + recipient, 'Subject: ' + dotSubject(config.linkId), 'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8', '', text].join('\r\n')).toString('base64url');
}

export function createDotWake({ current, googleChatMail, chatMailScope, connectorPolicy, saveState, addReceipt, roomEvents, relayOrigin, resumeRelay }) {
  return async function wake(room, link, agent, notice) {
    const workspace = current();
    const turn = notice.linkedTurn;
    const config = agent.dotWake;
    if (!config || !dotLink(link) || !turn || turn.dotWakeStatus) return;
    const revision = dotWatchRevision(link, agent);
    const credential = link.tokenHash;
    const authorize = () => {
      if (current() !== workspace || !scope.subject || scope.subject !== chatMailScope(workspace).subject ||
          credential !== link.tokenHash || revision !== dotWatchRevision(link, agent) ||
          !workspace.agentLinks.includes(link) || !dotLink(link) || link.id !== config.linkId || link.id !== turn.linkId ||
          !workspace.agents.includes(agent) || agent.dotWake !== config || !config.sender || link.agentId !== agent.id ||
          !workspace.rooms.includes(room) || room.archived || !room.agentIds.includes(agent.id) ||
          !room.messages.includes(notice) || notice.agentId !== agent.id || notice.linkedTurn !== turn ||
          (turn.initiativeTaskId ? !link.dotRelay || !autonomousWakeAllowed(workspace,link,room,turn) :
            !room.messages.some(m => m.id === turn.ownerMessageId && m.role === 'user')) ||
          turn.status !== 'queued' || !(Date.parse(turn.expiresAt) > Date.now()) ||
          connectorPolicy('conversation', 'low', false, { external: true })) throw new Error('Dot wake is unavailable.');
    };
    const scope = { ...chatMailScope(workspace, authorize), googleId: config.account };
    const checkSender = async () => {
      authorize();
      if (await googleChatMail.sender(scope) !== config.sender) throw new Error('The connected sender changed.');
    };
    turn.dotWakeStatus = 'sending';
    try {
      await saveState();
      await checkSender();
      authorize();
      let route = '';
      if (link.dotRelay && config.method === 'gmail' && config.routeVersion === 1) {
        let origin = relayOrigin(workspace);
        // Only repair an existing session before dispatch. A failed Gmail
        // response cannot tell us whether the notification was delivered.
        if (!origin && resumeRelay) {
          await resumeRelay(workspace);
          await checkSender();
          authorize();
          origin = relayOrigin(workspace);
        }
        route = dotWakeRoute(link, origin);
      }
      await googleChatMail.send({ ...scope, expectedSender: config.sender }, dotNotification(config, route));
      turn.dotWakeStatus = 'sent';
    } catch {
      turn.dotWakeStatus = 'unconfirmed';
    }
    if (workspace !== current()) return;
    const sent = turn.dotWakeStatus === 'sent';
    addReceipt({ agentId: agent.id, roomId: room.id, action: 'room:dot-wake', capability: 'conversation',
      source: 'agent-link', risk: 'medium', status: sent ? 'completed' : 'failed',
      detail: sent ? 'Gmail accepted a Dot wake notice. The private Link carries the conversation.' : 'Dot wake was not confirmed. Check the sending account and Dot settings.' });
    await saveState();
    roomEvents.publish();
  };
}
