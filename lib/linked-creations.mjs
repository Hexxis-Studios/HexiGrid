import { createHash } from 'node:crypto';
import { openAgentAttachment } from './agent-link-workspace.mjs';
import { agentFilePath } from '../public/workspace-agent-files.mjs';
import { identifyOutput } from './media-output.mjs';
import { agentApprovalPolicy, chatWorkMode, chatApprovalPolicy } from '../public/chat-work-mode.mjs';

const denied = message => { throw Object.assign(new Error(message),{status:403}); };
const formats = {png:'image',jpg:'image',jpeg:'image',webp:'image',mp4:'video',mp3:'music',wav:'music'};
export async function readLinkedCreation(root, agent, file) {
  const path = agentFilePath(file);
  const lineage = agent?.continuityLineage;
  if (!path || path.lineageId !== lineage?.id || lineage.activityState !== 'active' ||
      lineage.activeAgentId !== agent.id) denied('The media belongs to a different agent or lineage.');
  const kind = formats[file.split('.').pop().toLowerCase()];
  if (!kind) denied('Use a PNG, JPEG, WebP, MP4, MP3 or WAV attachment.');
  const {handle,size} = await openAgentAttachment(root,file);
  try {
    if (size > 64*1024*1024) denied('Chat previews support files up to 64 MB.');
    const bytes = await handle.readFile();
    if (createHash('sha256').update(bytes).digest('hex') !== path.sha256) denied('The media changed after upload.');
    const [mimeType] = identifyOutput(bytes,kind);
    return {bytes,mimeType,kind};
  } finally { await handle.close(); }
}

export function checkLinkedMediaTurn(ctx,connection,eventId,scope) {
  if (typeof eventId!=='string' || !eventId.startsWith('link-event-')) return;
  const {state,connectorPolicy}=ctx;
  const room=state.rooms.find(r=>r.messages.some(m=>m.linkedTurn?.eventId===eventId && m.linkedTurn.linkId===connection.id));
  const turn=room?.messages.find(m=>m.linkedTurn?.eventId===eventId && m.linkedTurn.linkId===connection.id)?.linkedTurn;
  if (!turn || room.archived || !room.agentIds.includes(connection.agentId) ||
      !connection.capabilities.includes('messages') || turn.status!=='queued' || !(Date.parse(turn.expiresAt)>Date.now()) ||
      !['build','sketch'].includes(turn.startedWorkMode)) denied('This chat cannot receive generated media for that turn.');
  // Older saved turns kept the original project only on the outgoing event.
  const original = Object.hasOwn(turn,'startedProjectId') ? turn.startedProjectId :
    connection.events?.find(event=>event.id===eventId)?.metadata?.memoryProjectId;
  if ((original || null) !== (room.memoryProjectId || null) ||
      (scope?.projectId && scope.projectId !== original)) denied('The project changed. Request the media again in the intended project.');
  const policy=connectorPolicy('generate_media','medium',false,{external:true,chatMode:chatWorkMode(room),
    chatApproval:chatApprovalPolicy(room,agentApprovalPolicy(ctx.findAgent(connection.agentId),state.settings.approvalPolicy))});
  if (policy) denied(policy.error);
  return room;
}

export async function linkedCreationForReply(ctx,connection,body) {
  const {state,findAgent} = ctx;
  if (body.abstain || !body.eventId || !connection.capabilities.includes('own-profile-sync')) return;
  const agent = findAgent(connection.agentId);
  const record = state.linkedAgentMedia?.find(row=>row.agentId===agent?.id && row.lineageId===agent?.continuityLineage?.id &&
    row.sourceId===body.eventId && row.file);
  if (!record) return;
  const room = state.rooms.find(r=>r.id===body.roomId);
  const pending = room?.messages.find(m=>m.linkedTurn?.linkId===connection.id && m.linkedTurn.eventId===body.eventId);
  if (!pending || pending.linkedTurn.status!=='queued') return;
  const token = connection.tokenHash;
  const check = ()=>{
    ctx.assertUsageBudgetWorkspace(state);
    if (!state.agentLinks.includes(connection) || connection.status!=='connected' || connection.tokenHash!==token ||
      !connection.capabilities.includes('own-profile-sync') || !state.linkedAgentMedia.includes(record) ||
      agent!==findAgent(agent.id) || agent.continuityLineage?.id!==record.lineageId ||
      !['build','sketch'].includes(pending.linkedTurn.startedWorkMode)) denied('Media permission changed.');
    checkLinkedMediaTurn(ctx,connection,body.eventId,record.contextScope);
  };
  check();
  const {kind}=await readLinkedCreation(ctx.workspaceWorkbench.profileSyncWorkspaceRoot,agent,record.file);
  check();
  return {file:record.file,kind,title:record.title,project:record.contextScope?.projectId || room.memoryProjectId || '',recordId:record.id};
}

export function linkedCreationIndex(workspace) {
  const items=[];
  for (const room of workspace.rooms) for (const msg of room.messages || []) {
    const media=msg.linkedCreation;
    if (msg.role!=='agent' || !media || !agentFilePath(media.file) || !/^msg-[a-z0-9-]+$/.test(msg.id)) continue;
    items.push({id:'media-'+msg.id, type:media.kind, filename:media.file.split('/').pop(), prompt:media.title,
      linkedRecordId:media.recordId,model:'Agent Link', creatorId:msg.agentId, roomId:room.id, messageId:msg.id, project:media.project,
      createdAt:msg.createdAt, url:'/api/media/linked-output/'+msg.id});
  }
  return items;
}
