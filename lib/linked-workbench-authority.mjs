import { workbenchTarget } from './agent-workbench.mjs';
import { agentLinkPermissionPolicy, queueAgentLinkEvent, requireAgentLinkCapability } from './agent-link.mjs';
import { assertAgentActivity } from './continuity-lineage.mjs';
import { desktopBridgeAuthorized } from './desktop-bridge.mjs';

// A pending approval may outlive changes made in place to the Link record.
export function linkedWorkbenchAuthority({ state, connection, profile, findAgent, body, target }) {
  const { id, agentId, tokenHash } = connection;
  return ({ beforeSession = false } = {}) => {
    const current = state.agentLinks.find(link => link.id === id);
    if (!current || current.status !== 'connected' || current.tokenHash !== tokenHash ||
        current.agentId !== agentId || !profile || profile.id !== agentId || findAgent(agentId) !== profile) {
      throw Object.assign(new Error('Link changed. Ask again in chat.'), { status: 403 });
    }
    assertAgentActivity(profile);
    const action = workbenchTarget(body, state);
    if (action.capability !== target.capability || action.scope !== target.scope) {
      throw Object.assign(new Error('The workbench action changed.'), { status: 409 });
    }
    if (target.grant) requireAgentLinkCapability(current, target.grant);
    if (target.selfManagementOnly && (profile.selfManagementEnabled !== true || !agentLinkPermissionPolicy(current).selfManagementEnabled)) {
      throw Object.assign(new Error('The owner has not enabled permission self-management for this profile and Link.'), { status: 403 });
    }
    if (!beforeSession && body.tool.startsWith('device.')) desktopBridgeAuthorized(state.settings.desktopBridge,
      { linkId: id, capability: target.grant, action: body.tool });
  };
}

const signedWorkbenchResults = new WeakMap();

export async function prepareSignedWorkbenchApproval(ctx, connection, body, target, blocked, checkLink, dispatch) {
  const { getWorkspace, findAgent, findRoom, pendingRoomWorkspace, roomWorkspaceLifetime,
    withChatPolicy, saveState, id, now, roomEvents } = ctx;
  const { tokenHash } = connection;
  const { roomId, requestId } = body;
  const workspace = getWorkspace();
  const room = findRoom(roomId);
  const agent = findAgent(connection.agentId);
  const privateMemory = target.capability === 'read_own_memory' || target.capability === 'write_own_memory';
  const memoryProject = room?.memoryProjectId ?? null;
  const checkScope = () => {
    if (getWorkspace() !== workspace || !room || room !== findRoom(roomId) || room.archived || !agent ||
        agent !== findAgent(connection.agentId) || !room.agentIds.includes(agent.id)) {
      throw Object.assign(new Error('This Link is not a participant in the active chat.'), { status: 403 });
    }
    if (privateMemory && (room.memoryProjectId ?? null) !== memoryProject) {
      throw Object.assign(new Error('The chat’s Memory project changed. Review the current project before trying again.'), { status: 409 });
    }
    checkLink();
  };
  checkScope();
  const scoped = workspace.approvalRequests.filter(item => item.kind === 'chat-workbench' && item.linkId === connection.id);
  const sameAction = item => item.roomId === room.id && item.agentId === agent.id && item.toolScope === target.scope &&
    (!privateMemory || (item.memoryProjectId ?? null) === memoryProject) &&
    item.capability === target.capability && item.risk === target.risk && item.grant === (target.grant || '');
  let record = scoped.find(item => item.requestId === requestId);
  const response = (item, status, error, result) => ({ status, payload: {
    ...(error ? { error } : {}), ...(status === 202 ? { approvalRequired: true } : {}),
    ...(result === undefined ? {} : { result }),
    request: { id: item.id, status: item.execution || item.status, expiresAt: item.expiresAt }
  } });
  const currentTime = Date.now();
  if (record && !sameAction(record)) throw Object.assign(new Error('That request ID already belongs to a different workbench action or chat.'), { status: 409 });
  if (record?.status === 'denied' || record?.status === 'revoked') return response(record, 403, 'The owner declined or revoked this action.');
  if (record?.execution === 'completed') {
    const cached = signedWorkbenchResults.get(record);
    return response(record, 200, null, cached?.tokenHash === tokenHash ? cached?.result : undefined);
  }
  if (record?.execution) return response(record, 409, 'This request has already been dispatched. Check the chat or target before trying a new request.');
  if (record && record.status !== 'pending' && pendingRoomWorkspace.has(record.id)) {
    return response({ ...record, status: 'executing' }, 409, 'HexiGrid is processing this Chat approval.');
  }
  if (record?.status === 'pending') {
    if (Date.parse(record.expiresAt) > currentTime && pendingRoomWorkspace.has(record.id)) return response(record, 202);
    return response({ ...record, status: 'expired' }, 409, 'This request expired. Start a new approval request.');
  }
  if (record?.status === 'allowed-once' && Date.parse(record.expiresAt) <= currentTime) {
    return response({ ...record, status: 'expired' }, 409, 'This one-time approval expired. Start a new approval request.');
  }
  const standing = !record && blocked && scoped.find(item => item.status === 'allowed-in-chat' && sameAction(item));
  const ownerMessageId = room.messages.findLast(message => message.role === 'user')?.id;
  if (!record && blocked && !standing) {
    const declined = scoped.findLast(item => sameAction(item) && Date.parse(item.expiresAt) > currentTime &&
      (item.status === 'revoked' || (item.status === 'denied' && item.ownerMessageId === ownerMessageId)));
    if (declined) return response(declined, 403, 'The owner declined or revoked this exact action.');
    if (pendingRoomWorkspace.size >= 100 || scoped.filter(item => pendingRoomWorkspace.has(item.id)).length >= 8) {
      throw Object.assign(new Error('Review existing action approvals before requesting another.'), { status: 429 });
    }
  }
  if (!record) {
    record = { id: id('approval'), kind: 'chat-workbench', status: blocked && !standing ? 'pending' : 'authorized',
      ...(privateMemory && { memoryProjectId: memoryProject }),
      roomId, ownerMessageId, agentId: agent.id, linkId: connection.id, requestId, toolScope: target.scope, capability: target.capability,
      risk: target.risk, grant: target.grant || '', context: `HexiGrid · ${body.tool}`,
      createdAt: now(), expiresAt: new Date(currentTime + roomWorkspaceLifetime).toISOString() };
    workspace.approvalRequests.push(record);
  }
  if (record.status === 'pending') {
    const message = { id: id('msg'), role: 'system', author: 'HexiGrid', agentId: agent.id, createdAt: now(),
      content: `${agent.name} requested a workbench action.`, chatApproval: {
        id: record.id, kind: record.kind, status: record.status, expiresAt: record.expiresAt, target: record.context
      } };
    room.messages.push(message);
    pendingRoomWorkspace.set(record.id, { record, room, originalState: workspace, action: { input: body.input }, checkScope, options: {},
      resume: () => withChatPolicy(room, agent.id, async () => dispatch(await start(true))) });
    try { await saveState(); }
    catch (error) {
      pendingRoomWorkspace.delete(record.id);
      workspace.approvalRequests = workspace.approvalRequests.filter(item => item !== record);
      room.messages = room.messages.filter(item => item !== message);
      throw error;
    }
    setTimeout(() => pendingRoomWorkspace.delete(record.id), roomWorkspaceLifetime).unref();
    roomEvents.publish();
    return response(record, 202);
  }

  return start(false);

  async function start(fromReview) {
    const grant = standing || (['allowed-once', 'allowed-in-chat'].includes(record.status) ? record : null);
    const check = () => {
      checkScope();
      if (!workspace.approvalRequests.includes(record) || (grant && (!workspace.approvalRequests.includes(grant) ||
          !['allowed-once', 'allowed-in-chat'].includes(grant.status) ||
          (grant.status === 'allowed-once' && Date.parse(grant.expiresAt) <= Date.now())))) {
        throw Object.assign(new Error('The Chat approval is no longer active.'), { status: 403 });
      }
    };
    check();
    if (record.execution || (fromReview && !grant)) {
      throw Object.assign(new Error('This Chat approval is no longer available to run.'), { status: 409 });
    }
    record.execution = 'executing';
    await saveState();
    return { check, approved: Boolean(grant), roomId, async finish(execution, result) {
      record.execution = execution;
      if (record.status === 'allowed-once') {
        record.status = execution;
        const card = room.messages.find(message => message.chatApproval?.id === record.id)?.chatApproval;
        if (card) card.status = execution;
      }
      if (getWorkspace() === workspace) {
        if (fromReview && execution === 'completed' && result !== undefined) {
          const json = JSON.stringify(result);
          if (json && Buffer.byteLength(json) <= 256 * 1024) {
            signedWorkbenchResults.set(record, { tokenHash, result: JSON.parse(json) });
            setTimeout(() => signedWorkbenchResults.delete(record), roomWorkspaceLifetime).unref();
          }
        }
        if (fromReview && record.status !== 'revoked') {
          const detail = execution === 'completed' ? 'The approved workbench action completed.' : 'The approved workbench action failed.';
          room.messages.push({ id: id('msg'), role: 'system', author: 'HexiGrid', agentId: agent.id,
            content: `${record.context}: ${detail}`, createdAt: now() });
          const link = workspace.agentLinks.find(item => item.id === record.linkId && item.status === 'connected' &&
            item.agentId === agent.id && item.tokenHash === tokenHash);
          if (link && !room.archived && room.agentIds.includes(agent.id)) {
            queueAgentLinkEvent(link, { type: 'workbench-approval', text: detail,
              metadata: { roomId, requestId, approvalId: record.id, status: execution } });
          }
        }
        await saveState();
        roomEvents.publish();
      }
      return response(record, 200).payload.request;
    } };
  }
}
