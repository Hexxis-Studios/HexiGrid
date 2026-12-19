import { cancelRemovedParticipants } from './room-reply-cancellation.mjs';
import { roomCallStatus } from './voice-call.mjs';
import { transcriptSnapshot } from '../public/call-history.mjs';
import { chatWorkMode, setChatApprovalPolicy, setChatWorkMode } from '../public/chat-work-mode.mjs';

export async function handleRoomManagementRequest(req, res, {
  pathname, method, json, readBody, sendJsonBody, getState, roomSnapshotTag, roomsWithFolderReviews,
  authenticatedMemoryOwner, assertCurrentMemoryOwner, normalizeRoomMemoryProject, roomMemoryProjectConflict,
  activeRoomTurns, ongoingRoomReply, runningRoomWorkspace, pendingRoomWorkspace, roomContinuations,
  revokeInactiveRoomApprovals, findAgent, findRoom, id, now, cleanString, addActivity, saveState,
  roomEvents, linkedRoomWaiters
}) {
  if (pathname === "/api/rooms" && method === "GET") {
    const expected = req.headers['x-hexigrid-room-snapshot'];
    const rooms = roomsWithFolderReviews(getState());
    if (typeof expected !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(expected)) return json(res, 200, { rooms });
    const roomJson = JSON.stringify(rooms);
    if (expected === roomSnapshotTag(roomJson)) return json(res, 200, { unchanged: true });
    return sendJsonBody(res, 200, `{"rooms":${roomJson}}`);
  }
  if (pathname === "/api/rooms" && method === "POST") {
    const body = await readBody(req);
    let memoryProjectId = null;
    if (Object.hasOwn(body, 'memoryProjectId')) {
      if (!authenticatedMemoryOwner(req)) return json(res, 403, { error: 'Only the signed-in workspace owner can assign project memory.' });
      try { memoryProjectId = normalizeRoomMemoryProject(body.memoryProjectId); }
      catch (error) { return json(res, 400, { error: error.message }); }
    }
    const agentIds = body.agentIds === undefined ? [] : body.agentIds;
    if (!Array.isArray(agentIds) || agentIds.some(agentId => !findAgent(agentId))) return json(res, 400, { error: 'A selected agent is no longer available.' });
    const room = { id: id("room"), name: cleanString(body.name, "New room"), description: cleanString(body.description, ""), agentIds: [...new Set(agentIds)], messages: [], createdAt: now(), workMode: 'converse' };
    if (memoryProjectId) room.memoryProjectId = memoryProjectId;
    getState().rooms.push(room);
    addActivity("room", `${room.name} was created.`);
    await saveState();
    roomEvents.publish();
    return json(res, 201, { room });
  }

  const chatModeMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/(work-mode|approval-policy)$/);
  if (chatModeMatch && method === 'PATCH') {
    const owner = authenticatedMemoryOwner(req);
    if (!owner) return json(res, 403, { error: 'Sign in as the workspace owner to change chat permissions.' });
    const workspace = getState();
    const body = await readBody(req);
    const room = findRoom(chatModeMatch[1]);
    try {
      assertCurrentMemoryOwner(req, owner, workspace);
      const field = chatModeMatch[2] === 'work-mode' ? 'workMode' : 'approvalPolicy';
      const previous = room?.[field];
      if (field === 'workMode') setChatWorkMode(room, body?.mode, body?.expectedMode);
      else setChatApprovalPolicy(room, body?.approvalPolicy, body?.expectedApprovalPolicy, workspace.settings.approvalPolicy, body?.expectedOverride);
      const value = room[field];
      try { await saveState(); } catch (error) {
        if (room[field] === value) {
          if (previous === undefined) delete room[field];
          else room[field] = previous;
        }
        throw error;
      }
      roomEvents.publish();
      return json(res, 200, { [field]: value ?? '' });
    } catch (error) { return json(res, error.status || 500, { error: error.message }); }
  }

  const roomMatch = pathname.match(/^\/api\/rooms\/([^/]+)$/);
  if (roomMatch && method === "PATCH") {
    const body = await readBody(req);
    const room = findRoom(roomMatch[1]);
    if (!room) return json(res, 404, { error: "Room not found." });
    if (Object.hasOwn(body, 'archiveTranscript')) {
      if (body.archived !== true || Object.keys(body).length !== 2 || !body.archiveTranscript ||
          transcriptSnapshot(room) !== body.archiveTranscript) {
        return json(res, 409, { error: 'The transcript changed. Review it before archiving.' });
      }
      const status = roomCallStatus(room);
      if ((status && status !== 'ended') || ongoingRoomReply(room) || activeRoomTurns.has(room.id) ||
          room.messages.some(m => runningRoomWorkspace.has(m.chatApproval?.id) || pendingRoomWorkspace.has(m.chatApproval?.id))) {
        return json(res, 409, { error: 'Finish the call, reply or approval before archiving this transcript.' });
      }
    }
    if (body.archived !== undefined && typeof body.archived !== 'boolean') return json(res, 400, { error: 'Archived must be true or false.' });
    if (Object.hasOwn(body, 'memoryProjectId')) {
      if (!authenticatedMemoryOwner(req)) return json(res, 403, { error: 'Only the signed-in workspace owner can assign project memory.' });
      const conflict = roomMemoryProjectConflict(room, body);
      if (conflict) return json(res, 409, conflict);
      if (room.archived || ongoingRoomReply(room) || activeRoomTurns.has(room.id) ||
          room.messages.some(message => runningRoomWorkspace.has(message.chatApproval?.id) ||
            pendingRoomWorkspace.has(message.chatApproval?.id))) {
        return json(res, 409, { error: 'Finish the active reply or pending approval before changing this chat’s memory project.' });
      }
      let projectId;
      try { projectId = normalizeRoomMemoryProject(body.memoryProjectId); }
      catch (error) { return json(res, 400, { error: error.message }); }
      room.memoryProjectId = projectId;
    }
    if (body.name !== undefined) room.name = cleanString(body.name, room.name);
    const members = Array.isArray(body.agentIds) ? body.agentIds.filter(agentId => findAgent(agentId)) : room.agentIds;
    const removed = Array.isArray(body.agentIds) && room.agentIds.some(id => !members.includes(id));
    if (!body.archiveTranscript && (body.archived || removed)) {
      cancelRemovedParticipants(room, members, body.archived);
      await roomContinuations.stop(room, body.archived ? 'Room archived. Remaining responders were not run.' : 'Chat participants changed.');
      activeRoomTurns.get(room.id)?.controller.abort(body.archived ? 'room-archived' : 'room-members-changed');
    }
    if (body.archived !== undefined) {
      room.archived = body.archived;
      addActivity('room', `${room.name} was ${room.archived ? 'archived' : 'restored'}; messages retained.`);
    }
    if (body.description !== undefined) room.description = cleanString(body.description);
    if (Array.isArray(body.agentIds)) room.agentIds = members;
    revokeInactiveRoomApprovals(room);
    await saveState();
    roomEvents.publish();
    linkedRoomWaiters.changed();
    return json(res, 200, { room });
  }

  const organizeMessagesMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/messages\/organize$/);
  if (organizeMessagesMatch && method === 'POST') {
    const source = findRoom(organizeMessagesMatch[1]);
    if (!source) return json(res, 404, { error: 'Source room not found.' });
    const body = await readBody(req);
    const mode = body.mode;
    const requestedIds = body.messageIds;
    if (!['fork', 'move', 'move-new'].includes(mode) || !Array.isArray(requestedIds) || requestedIds.length < 1 || requestedIds.length > 100 || requestedIds.some(value => typeof value !== 'string') || new Set(requestedIds).size !== requestedIds.length) {
      return json(res, 400, { error: 'Choose an organization action and select between 1 and 100 unique messages.' });
    }
    const sourceTurnActive = activeRoomTurns.has(source.id) || ['ready', 'waiting', 'running'].includes(source.replyChain?.status);
    if (source.archived || sourceTurnActive) return json(res, 409, { error: source.archived ? 'Restore this room before organizing messages.' : 'Wait for this room’s active reply to finish before organizing messages.' });
    const selected = source.messages.filter(message => requestedIds.includes(message.id));
    if (selected.length !== requestedIds.length) return json(res, 409, { error: 'Some selected messages changed. Refresh the room and select them again.' });
    if (selected.some(message => !['user', 'agent'].includes(message.role) || message.linkedTurn?.status === 'queued')) {
      return json(res, 400, { error: 'Only saved user and agent messages can be organized. Pending requests and system updates stay in their original room.' });
    }
    const organizedMessages = selected.map(message => ({
      id: mode === 'fork' ? id('msg') : message.id,
      ...(mode !== 'fork' ? { workspaceOriginRoomId: message.workspaceOriginRoomId || source.id } : {}),
      role: message.role, ...(message.agentId ? { agentId: message.agentId } : {}),
      ...(message.author ? { author: message.author } : {}), content: message.content,
      ...(message.reactions?.length ? { reactions: structuredClone(message.reactions) } : {}),
      ...(message.role === 'user' && message.attachments?.length ? { attachments: structuredClone(message.attachments) } : {}),
      ...(message.transport ? { transport: message.transport } : {}),
      ...(Object.hasOwn(message, 'memoryProjectId') ? { memoryProjectId: message.memoryProjectId } : {}),
      ...(message.delivery ? { delivery: message.delivery } : {}), createdAt: message.createdAt
    }));
    let destination;
    let createdRoom = null;
    if (mode === 'fork' || mode === 'move-new') {
      const name = cleanString(body.name, '').trim();
      if (!name) return json(res, 400, { error: 'Name the new conversation.' });
      createdRoom = { id: id('room'), name, description: '', agentIds: [...source.agentIds], messages: organizedMessages, createdAt: now(),
        workMode: chatWorkMode(source) };
      if (source.memoryProjectId && authenticatedMemoryOwner(req)) createdRoom.memoryProjectId = source.memoryProjectId;
      getState().rooms.push(createdRoom);
      destination = createdRoom;
      if (mode === 'move-new') {
        const selectedSet = new Set(requestedIds);
        source.messages = source.messages.filter(message => !selectedSet.has(message.id));
      }
    } else {
      destination = findRoom(cleanString(body.destinationRoomId));
      if (!destination || destination.id === source.id) return json(res, 400, { error: 'Choose a different destination room.' });
      const destinationTurnActive = activeRoomTurns.has(destination.id) || ['ready', 'waiting', 'running'].includes(destination.replyChain?.status);
      if (destination.archived || destinationTurnActive) return json(res, 409, { error: destination.archived ? 'Restore the destination room first.' : 'Wait for the destination room’s active reply to finish.' });
      destination.messages.push(...organizedMessages);
      const selectedSet = new Set(requestedIds);
      source.messages = source.messages.filter(message => !selectedSet.has(message.id));
    }
    addActivity('chat', mode === 'fork' ? `A focused conversation was forked from ${source.name}.` : `Messages were moved from ${source.name} to ${destination.name}.`);
    await saveState();
    roomEvents.publish();
    linkedRoomWaiters.changed();
    return json(res, 200, { sourceRoom: source, destinationRoom: destination, createdRoom, organizedCount: selected.length });
  }
}
