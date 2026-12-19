import crypto from 'node:crypto';
import { PROFILE_RETURN_PURPOSE } from './agent-link.mjs';
import { acceptLinkedRoomReply } from './linked-room-chat.mjs';
import { autonomousWakeAllowed, linkedSyncReminder } from './linked-room-chat-core.mjs';
import { agentApprovalPolicy, chatApprovalPolicy } from '../public/chat-work-mode.mjs';
import { createIlandsReplySchedule } from './ilands-reply-schedule.mjs';

const ILANDS_AUTONOMY_WAIT_MS = 6 * 60 * 60 * 1000;

export function ilandsSkipCoolingDown(agent, connection, now = Date.now()) {
  // Before the per-profile hold, the last signed decision lived only on the Link.
  const prior = connection?.lastCheckIn;
  const skippedAt = agent.autonomy?.lastSkippedAt ??
    (prior?.kind === 'autonomous' && prior.outcome === 'skipped' ? Date.parse(prior.at) : undefined);
  return Number.isFinite(skippedAt) && now - skippedAt < ILANDS_AUTONOMY_WAIT_MS;
}

export function ilandsAutonomousEmailAllowed(agent, connection, now = Date.now()) {
  const profile = agent.autonomy;
  return agent.ilandsChatEmail === true && profile?.enabled === true && profile.allowWakeEmail === true &&
    now - (profile.lastWakeEmailAt ?? 0) >= ILANDS_AUTONOMY_WAIT_MS &&
    !ilandsSkipCoolingDown(agent, connection, now);
}

export function cleanEmail(value) {
  const email = (typeof value === 'string' ? value.trim().slice(0, 12000) : '').toLowerCase().slice(0, 320);
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : '';
}

export function chatMailScope(workspace, authorize) {
  return { subject: workspace.settings.auth?.googleSubject || workspace.settings.auth?.hash || '', googleId: 'chat-mail', authorize };
}

export function isNativeIlandsLink(connection) {
  return connection?.status === 'connected' && connection.purpose !== PROFILE_RETURN_PURPOSE &&
    connection.identity?.framework?.toLowerCase() === 'ilands';
}

export function ilandsInbox(value) {
  const email = cleanEmail(value);
  return /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email) ? email : '';
}

function activeDelivery(workspace, room, message, turn, agent, connection) {
  return workspace.rooms.includes(room) && !room.archived && room.messages.lastIndexOf(message) !== -1 &&
    message.linkedTurn === turn && turn.status === 'queued' && Date.parse(turn.expiresAt) > Date.now() &&
    agent?.ilandsChatEmail && workspace.agents.includes(agent) && room.agentIds.includes(agent.id) &&
    message.agentId === agent.id && isNativeIlandsLink(connection) && connection.agentId === agent.id &&
    workspace.agentLinks.includes(connection) && connection.id === turn.linkId && connection.capabilities.includes('messages');
}

export function bindIlandsReply(workspace, { room, message, turn }, sender) {
  const agent = workspace.agents.find(item => item.id === message.agentId);
  const connection = workspace.agentLinks.find(item => item.id === turn.linkId);
  const target = turn.emailReply;
  const { reference, recipient, sentAt } = target;
  const { eventId, linkId } = turn;
  const roomId = room.id;
  const agentId = message.agentId;
  function authorize() {
    if (!activeDelivery(workspace, room, message, turn, agent, connection) ||
        room.id !== roomId || message.agentId !== agentId || turn.linkId !== linkId ||
        turn.eventId !== eventId || turn.emailReply !== target || target.sender !== sender ||
        target.reference !== reference || target.sentAt !== sentAt || target.recipient !== recipient ||
        !sender || agent.ilandsChatEmailSender !== sender || !recipient || ilandsInbox(agent.externalEmail) !== recipient ||
        !/^[a-f0-9]{32}$/.test(reference) || !Number.isFinite(sentAt)) {
      throw new Error('This email reply is no longer active.');
    }
  }
  authorize();
  return {
    authorize, query: { sender: recipient, reference, after: sentAt },
    accept(text) {
      authorize();
      return acceptLinkedRoomReply({ rooms: workspace.rooms, connection, agent, email: true,
        body: { roomId, eventId, text } });
    }
  };
}

export function createIlandsRoomMail({ current, googleChatMail, googleChatMailReader,
  connectorPolicy, addReceipt, saveState, roomEvents, linkedRoomWaiters }) {
  const schedule = createIlandsReplySchedule();
  let checking = false;

  async function checkIlandsEmailReplies() {
    if (checking || !googleChatMailReader.available) return;
    checking = true;
    try {
      const workspace = current();
      const due = schedule.due(workspace.rooms);
      if (!due.length) return;
      const sharedScope = chatMailScope(workspace, () => {
        if (workspace !== current() || sharedScope.subject !== chatMailScope(workspace).subject) {
          throw new Error('The workspace changed.');
        }
      });
      if (!sharedScope.subject) return;
      const sender = await googleChatMailReader.sender(sharedScope);
      if (!sender || sender !== await googleChatMail.sender(sharedScope)) return;
      await Promise.all(due.map(async item => {
        const { room, message, turn } = item;
        schedule.checked(turn);
        try {
          sharedScope.authorize();
          const reply = bindIlandsReply(workspace, item, sender);
          const authorize = () => {
            sharedScope.authorize();
            reply.authorize();
            if (connectorPolicy('conversation', 'low', false, { external: true })) throw new Error('Chat delivery blocked.');
          };
          authorize();
          const text = await googleChatMailReader.find({ ...sharedScope, authorize, expectedSender: sender }, reply.query);
          if (!text) return;
          authorize();
          if (reply.accept(text).duplicate) return;
          addReceipt({ roomId: room.id, agentId: message.agentId, action: 'room:ilands-email-reply',
            capability: 'conversation', risk: 'low', status: 'completed', source: 'agent-link',
            detail: 'Received an email reply for this exact chat turn.' });
          await saveState();
          if (current() !== workspace) return;
          roomEvents.publish();
          linkedRoomWaiters.changed();
        } catch {
          schedule.failed(turn);
        }
      }));
    } finally {
      checking = false;
    }
  }

  async function sendIlandsRoomEmail(room, connection, agent, notice) {
    const turn = notice.linkedTurn;
    const initiative = turn.initiativeTaskId?.startsWith('autonomy-');
    const ownerMessage = initiative ? notice : room.messages.findLast(message => message.id === turn.ownerMessageId && message.role === 'user');
    const recipient = ilandsInbox(agent.externalEmail);
    if (!agent.ilandsChatEmail || !isNativeIlandsLink(connection) || !ownerMessage || turn.emailDelivery) return;
    const workspace = current();
    if (initiative) {
      const now = Date.now();
      if (!ilandsAutonomousEmailAllowed(agent, connection, now) ||
          !autonomousWakeAllowed(workspace, connection, room, turn)) return;
      // Reserve before the first await. Save alongside "sending" so concurrent
      // rooms and restarts cannot retry an uncertain delivery on a fresh turn.
      agent.autonomy.lastWakeEmailAt = now;
    }
    let expectedSender = '';
    const authorize = () => {
      if (current() !== workspace || scope.subject !== chatMailScope(workspace).subject ||
          (initiative && (agent.autonomy?.allowWakeEmail !== true || ilandsSkipCoolingDown(agent, connection) ||
            !autonomousWakeAllowed(workspace, connection, room, turn))) ||
          !activeDelivery(workspace, room, notice, turn, agent, connection) || room.messages.lastIndexOf(ownerMessage) === -1 ||
          ilandsInbox(agent.externalEmail) !== recipient || (expectedSender && agent.ilandsChatEmailSender !== expectedSender) ||
          connectorPolicy('conversation', 'low', false, { external: true })) {
        throw new Error('This chat delivery changed.');
      }
    };
    const scope = chatMailScope(workspace, authorize);
    turn.emailDelivery = 'sending';
    try {
      await saveState();
      authorize();
      const sender = await googleChatMail.sender(scope);
      if (!recipient || !scope.subject || !sender || sender !== agent.ilandsChatEmailSender) throw new Error('Confirm the connected sender on this agent’s iLands wake list.');
      expectedSender = sender;
      authorize();
      const readsReplies = (await googleChatMailReader.sender(scope))?.toLowerCase() === sender.toLowerCase();
      authorize();
      const reference = !initiative && readsReplies ? crypto.randomBytes(16).toString('hex') : '';
      if (reference) {
        turn.emailReply = { reference, recipient, sender, sentAt: Date.now() };
        await saveState();
      }
      const linkInstruction = `If you need HexiGrid tools, devices, or more context, set HEXIGRID_LINK_FRAMEWORK=ilands and use your saved private Link for room ${room.id}, event ${turn.eventId}.`;
      const message = initiative ? 'Optional autonomous check-in. Read the pending event using your saved private Link. You may abstain. '+linkInstruction : reference
        ? `${ownerMessage.content}\n\n---\nFor a simple chat reply, reply by email in plain text and keep the subject unchanged. Use one reply route for this turn. ${linkInstruction} If you use the Link for the reply, do not send a duplicate email.`
        : `${ownerMessage.content}\n\n---\nUse your saved Link to reply to room ${room.id}, event ${turn.eventId}. Set HEXIGRID_LINK_FRAMEWORK=ilands. Resume the existing Tailscale session with your saved wake.sh launch settings and use its private route, including the saved port and userspace proxy if needed. Use the saved connection ID with room-reply, never the invitation. On HTTP 502 preserve the pairing and report the error once. Ask the owner to check Tailscale in HexiGrid.`;
      const subject = reference ? `HexiGrid reply ${reference}` : 'HexiGrid chat message';
      const reminder = linkedSyncReminder(room, connection, turn.startedWorkMode,
        chatApprovalPolicy(room, agentApprovalPolicy(agent, workspace.settings.approvalPolicy)));
      const raw = Buffer.from(`To: ${recipient}\r\nSubject: ${subject}\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from(message + reminder).toString('base64').match(/.{1,76}/g).join('\r\n')}`).toString('base64url');
      await googleChatMail.send({ ...scope, expectedSender: sender }, raw);
      turn.emailDelivery = 'sent';
      if (turn.status === 'queued') notice.content = reference ? 'Sent to the iLands inbox. Waiting for a reply.' : 'Sent to the iLands inbox. Waiting for a signed reply in this chat.';
    } catch {
      turn.emailDelivery = 'unconfirmed';
      if (turn.status === 'queued') notice.content = 'iLands email delivery was not confirmed. The message remains queued on the Link.';
    }
    if (current() === workspace) {
      addReceipt({ agentId: agent.id, roomId: room.id, action: 'room:ilands-email', capability: 'conversation', risk: 'medium',
        status: turn.emailDelivery === 'sent' ? 'completed' : 'failed',
        detail: turn.emailDelivery === 'sent' ? 'Gmail accepted the chat message for the configured iLands inbox.' : 'Email delivery was not confirmed. The existing Link request was kept.',
        source: 'agent-link' });
      await saveState();
      roomEvents.publish();
    }
  }

  return { sendIlandsRoomEmail, checkIlandsEmailReplies };
}

