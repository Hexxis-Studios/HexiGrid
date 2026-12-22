import { applyGoogleWorkspaceRecordChanges, datedMemoryRecordKey, googleWorkspaceCheckpoint, googleWorkspaceFingerprint,
  deviceModelAgentIds, projectGoogleWorkspaceRecords, validGoogleWorkspaceFileId, workspaceRecordCheckpoint } from '../public/google-workspace-backup.mjs';
import { mediaRecordKey, projectWorkspaceMedia, checkWorkspaceMediaChange, prepareWorkspaceMedia, applyWorkspaceMedia, workspaceMediaFilename } from '../public/workspace-media.mjs';
import { agentFileRecordKey } from '../public/workspace-agent-files.mjs';
import { dimensionFileRecordKey } from '../public/workspace-dimension-files.mjs';
import { isWorkspaceDocumentKey } from '../public/workspace-documents.mjs';
import { normalizeOwnerMemory } from './owner-memory.mjs';
import { ongoingRoomReply } from './room-continuation.mjs';

// Undo restores workspace content. Preserve explicit security choices made
// after the import, including a disconnect followed by a new Google sign-in.
export function preserveSignInAfterUndo(restored, current) {
  const changes = current.recovery;
  const live = current.settings.auth;
  if (changes?.googleAccountChanged) {
    restored.settings.auth = { ...live };
    restored.settings.sync = { ...current.settings.sync };
    for (const field of ['agentProfileSync', 'workspaceAgentProfileSync', 'googleWorkspaceSync', 'googleWorkspaceRecords']) {
      delete restored[field];
    }
    if (current.workspaceAgentProfileSync?.disabledFor) restored.workspaceAgentProfileSync = current.workspaceAgentProfileSync;
    return;
  }
  const auth = restored.settings.auth;
  if (changes?.localPasscodeChanged) {
    for (const field of ['salt', 'hash', 'recoverySalt', 'recoveryHash']) auth[field] = live[field];
    auth.configured = true;
    auth.provider = auth.googleSubject ? 'google+local' : 'local';
  }
  if (changes?.lockPinChanged && auth.googleSubject && auth.googleSubject === live.googleSubject) auth.lockPin = live.lockPin;
  if (auth.googleSubject && current.workspaceAgentProfileSync?.disabledFor === auth.googleSubject) {
    restored.workspaceAgentProfileSync = current.workspaceAgentProfileSync;
  }
}

// Drive checkpoints belong to the signed-in account. A disabledFor preference
// has no active subject and must survive disconnect and restart.
export function clearForeignWorkspaceSync(workspace) {
  const subject = workspace.settings.auth?.googleSubject;
  let changed = false;
  for (const key of ['workspaceAgentProfileSync', 'googleWorkspaceSync', 'googleWorkspaceRecords']) {
    const saved = workspace[key];
    if (!saved?.subject || saved.subject === subject) continue;
    delete workspace[key];
    changed = true;
  }
  return changed;
}

export async function handleWorkspaceSyncRequest(req, res, {
  pathname, method, json, readBody, getState, authenticatedMemoryOwner, isHostRequest, assertCurrentMemoryOwner,
  workspaceDocumentSync, workspaceMediaStore, workspaceAgentFileSync, workspaceDimensionFileSync, datedMemoryStore, maxBackupBodyBytes,
  pendingRoomWorkspace, runningRoomWorkspace, activeRoomTurns, saveState, applyWorkspaceReplyStops,
  applyWorkspaceFolderDecisions, roomEvents
}) {
  if ((pathname === '/api/workspace-sync/records' && ['GET', 'PUT'].includes(method)) || (pathname === '/api/workspace-sync/media' && method === 'POST')) {
    const headers = { 'cache-control': 'no-store' };
    const owner = authenticatedMemoryOwner(req);
    const workspace = getState();
    const subject = workspace.settings.auth?.googleSubject;
    const revision = current => current.googleWorkspaceRecords?.subject === subject ? current.googleWorkspaceRecords.fileId : null;
    const folderActionForReview = approvalId => {
      const pending = pendingRoomWorkspace.get(approvalId);
      if (workspace.workspaceAgentProfileSync?.subject === subject && pending?.originalState === workspace &&
          pending.record.kind === 'chat-folder' && pending.record.status === 'pending' &&
          !pending.options.signal?.aborted && Date.parse(pending.record.expiresAt) > Date.now()) return pending.action;
    };
    if (!owner || !isHostRequest(req) || !subject) return json(res, 403, { error: 'Open your signed-in Google workspace first.' }, headers);
    const authorize = () => {
      assertCurrentMemoryOwner(req, owner, workspace);
      if (workspace.settings.auth?.googleSubject !== subject) {
        throw Object.assign(new Error('The Google account or workspace mode changed.'), { status: 403 });
      }
    };
    try {
      authorize();
      if (method === 'GET') {
        const lineages = [...new Set(workspace.agents.map(agent => agent.continuityLineage?.id)
          .filter(lineageId => lineageId && datedMemoryRecordKey(`dated-memory:${lineageId}`)))];
        const datedMemoryHistories = new Map();
        const uninitializedMemoryLineages = [];
        const [workspaceDocuments, mediaFiles, agentFiles, dimensionFiles] = await Promise.all([
          workspaceDocumentSync.collect(), workspaceMediaStore.collect(workspace),
          workspaceAgentFileSync.collect(workspace), workspaceDimensionFileSync.collect(workspace),
          (async () => {
            for (const lineageId of lineages) {
              const metadata = { hasLogs: false };
              datedMemoryHistories.set(lineageId, await datedMemoryStore.readSyncHistory(lineageId, metadata));
              if (!metadata.hasLogs) uninitializedMemoryLineages.push(lineageId);
            }
          })()
        ]);
        authorize();
        const records = projectGoogleWorkspaceRecords({ ...workspace, workspaceDocuments, mediaFiles, agentFiles, dimensionFiles, datedMemoryHistories }, { folderActionForReview });
        return json(res, 200, { records, deviceModelIds: deviceModelAgentIds(workspace.agents, records),
          datedMemoryLineages: lineages, uninitializedMemoryLineages,
          pendingAgentLinkIds: workspace.agentLinks.filter(link => link.restoreLinkSyncPending === true).map(link => link.id),
          agentLineages: workspace.agents.map(agent => [agent.id, agent.continuityLineage?.id ?? null]),
          deferredLinkIds: revision(workspace) ? workspace.googleWorkspaceRecords.deferredLinkIds : undefined,
          mediaReady: workspace.googleWorkspaceRecords?.mediaReady === true,
          fileId: revision(workspace), documentsReady: workspace.googleWorkspaceRecords?.documentsReady === true }, headers);
      }
      const body = await readBody(req, maxBackupBodyBytes, { strictJson: true });
      if (pathname.endsWith('/media')) {
        if (req.headers['x-hexigrid-agent-sync-subject'] !== subject) throw Object.assign(new Error('The Google account changed.'), { status: 403 });
        const store = agentFileRecordKey(body.key) ? workspaceAgentFileSync :
          dimensionFileRecordKey(body.key) ? workspaceDimensionFileSync : workspaceMediaStore;
        const data = await store.read(workspace, body.key, body.record);
        authorize();
        return json(res, 200, { data }, headers);
      }
      if (!validGoogleWorkspaceFileId(body.fileId) || !Array.isArray(body.changes) || body.changes.length > 50_000 ||
          new Set(body.changes.map(change => change?.key)).size !== body.changes.length) {
        return json(res, 400, { error: 'Invalid workspace record revision.' }, headers);
      }
      const checkpoint = workspaceRecordCheckpoint(workspace, subject, body);
      const assertRevision = current => {
        if (revision(current) !== body.expectedFileId) {
          throw Object.assign(new Error('The workspace record revision changed. Your local edits were kept.'), { status: 409 });
        }
      };
      const mediaChanges = body.changes.filter(change => mediaRecordKey(change?.key));
      const prepared = await prepareWorkspaceMedia(body.changes, body.mediaData);
      const mediaFiles = mediaChanges.length ? await workspaceMediaStore.collect(workspace) : [];
      const oldFiles = mediaChanges.flatMap(({ key, before }) => {
        const filename = before && workspaceMediaFilename(workspace, key, before);
        return filename ? [{ filename, sha256: before.sha256 }] : [];
      });
      const historyChanges = body.changes.filter(change => datedMemoryRecordKey(change?.key));
      const agentFileChanges = body.changes.filter(change => agentFileRecordKey(change?.key));
      const dimensionFileChanges = body.changes.filter(change => dimensionFileRecordKey(change?.key));
      const edits = body.changes.filter(change => !isWorkspaceDocumentKey(change?.key) && !mediaRecordKey(change?.key) &&
        !datedMemoryRecordKey(change?.key) && !agentFileRecordKey(change?.key) && !dimensionFileRecordKey(change?.key));
      const apply = (current, commitLiveRooms = false) => {
        assertRevision(current);
        const records = mediaChanges.length ? projectWorkspaceMedia(current, mediaFiles) : {};
        const activeRooms = commitLiveRooms ? new Map(current.rooms.filter(room => activeRoomTurns.has(room.id) || ongoingRoomReply(room))
          .map(room => [room.id, room])) : null;
        const next = applyGoogleWorkspaceRecordChanges(current, edits, {
          folderActionForReview,
          busyChat: (id, kind) => {
            const room = current.rooms.find(item => item.id === id);
            return activeRoomTurns.has(id) || ongoingRoomReply(room) ||
              (kind === 'scope' && room?.messages.some(message =>
                runningRoomWorkspace.has(message.chatApproval?.id) || pendingRoomWorkspace.has(message.chatApproval?.id)));
          },
          validateNote: normalizeOwnerMemory,
        });
        if (mediaChanges.length) {
          for (const { key, before } of mediaChanges) {
            checkWorkspaceMediaChange(records, key, before);
            applyWorkspaceMedia(next, key, prepared.get(key));
          }
        }
        // Sync can add a stop or transfer request during a model call. Keep the
        // running worker attached to the same room when committing that update.
        if (activeRooms?.size) next.rooms = next.rooms.map(room => {
          const live = activeRooms.get(room.id);
          return live ? Object.assign(live, room) : room;
        });
        next.googleWorkspaceRecords = checkpoint;
        return next;
      };
      apply({ ...workspace });
      authorize();
      await workspaceMediaStore.commit(workspace, prepared, oldFiles, authorize, async () => {
        await workspaceAgentFileSync.apply(workspace, agentFileChanges, body.mediaData, () => { authorize(); assertRevision(workspace); });
        await workspaceDimensionFileSync.apply(workspace, dimensionFileChanges, body.mediaData, () => { authorize(); assertRevision(workspace); });
        for (const { key, before, after } of historyChanges) {
          const lineageId = key.slice('dated-memory:'.length);
          const assertAuthorized = () => {
            authorize();
            assertRevision(workspace);
            if (!workspace.agents.some(agent => agent.continuityLineage?.id === lineageId)) {
              throw Object.assign(new Error('The synced dated memory belongs to a different agent lineage.'), { status: 409 });
            }
          };
          if ((before !== null && !Array.isArray(before)) || !Array.isArray(after)) {
            throw Object.assign(new Error('Invalid dated memory history.'), { status: 400 });
          }
          await datedMemoryStore.applySyncHistory({ lineageId, before, history: after, assertAuthorized });
        }
        await workspaceDocumentSync.apply(body.changes, () => { authorize(); assertRevision(workspace); });
        await saveState({
          assertAuthorized: () => { authorize(); apply({ ...workspace }); },
          prepareSnapshot: apply,
          commit: () => apply(workspace, true),
        });
      });
      await applyWorkspaceReplyStops(workspace, authorize);
      await applyWorkspaceFolderDecisions(workspace, authorize);
      roomEvents.publish();
      return json(res, 200, { fileId: body.fileId }, headers);
    } catch (error) { return json(res, error.status || 400, { error: error.message }, headers); }
  }
  if (pathname === '/api/workspace-sync' && ['GET', 'PUT'].includes(method)) {
    const headers = { 'cache-control': 'no-store' };
    const owner = authenticatedMemoryOwner(req);
    const workspace = getState();
    const subject = workspace.settings.auth?.googleSubject;
    if (!owner || !isHostRequest(req) || !subject) return json(res, 403, { error: 'Open your signed-in Google workspace first.' }, headers);
    const checkpoint = () => workspace.googleWorkspaceSync?.subject === subject ? workspace.googleWorkspaceSync : null;
    try {
      if (method === 'GET') {
        const savedCheckpoint = checkpoint();
        const fingerprint = await googleWorkspaceFingerprint(workspace);
        assertCurrentMemoryOwner(req, owner, workspace);
        const recordsFileId = workspace.googleWorkspaceRecords?.subject === subject ? workspace.googleWorkspaceRecords.fileId : undefined;
        return json(res, 200, { checkpoint: savedCheckpoint, fingerprint, ...(validGoogleWorkspaceFileId(recordsFileId) && { recordsFileId }) }, headers);
      }
      const body = await readBody(req);
      assertCurrentMemoryOwner(req, owner, workspace);
      if (workspace.settings.auth?.googleSubject !== subject ||
          (checkpoint()?.fileId ?? null) !== body.expectedFileId) {
        return json(res, 409, { error: 'The local workspace revision changed. Your edits were kept.' }, headers);
      }
      const next = googleWorkspaceCheckpoint(subject, body.fileId, body.fingerprint);
      const previous = workspace.googleWorkspaceSync;
      workspace.googleWorkspaceSync = next;
      try { await saveState(); }
      catch (error) { if (workspace.googleWorkspaceSync === next) workspace.googleWorkspaceSync = previous; throw error; }
      return json(res, 200, { checkpoint: next }, headers);
    } catch (error) { return json(res, error.status || 400, { error: error.message }, headers); }
  }
}
