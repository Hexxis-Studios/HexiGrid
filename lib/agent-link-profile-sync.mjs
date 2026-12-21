import { assertContinuitySafe } from './continuity-security.mjs';
import { assertAgentActivity } from './continuity-lineage.mjs';
import { writeAgentLinkWorkspaceFile, stageAgentAttachment } from './agent-link-workspace.mjs';
import { linkedProjectDimension } from './linked-project-dimensions.mjs';
import { applyLinkedProfile } from './agent-link-profile-core.mjs';
export { PROFILE_SYNC_PATH, PROFILE_SYNC_GRANT, PROFILE_SYNC_KINDS, hasSavedLinkedProfile, attachmentAttempt, profileSyncContract } from './agent-link-profile-core.mjs';

export async function syncLinkedProfile(context, body) {
  const { agent, connectionId, authorize } = context;
  const agentId = agent.id;
  const lineageId = agent.continuityLineage?.id;
  const assertCurrent = () => {
    authorize();
    assertAgentActivity(agent);
    if (!lineageId || agent.continuityLineage?.id !== lineageId) {
      throw Object.assign(new Error('This profile lineage changed.'), { status: 409 });
    }
  };
  const writeAttachment = (file, offset, bytes) => file.bytes
    ? writeAgentLinkWorkspaceFile(file.root, { path:file.path, createOnly:true }, { binaryContent:Buffer.from(file.bytes), createDirectories:true, assertCurrent })
    // Same-content files share a digest directory but each name needs its own staged upload.
    : stageAgentAttachment(file.root, file.path, { uploadKey:`${connectionId || agentId}/${file.path}`, size:file.size, digest:file.digest, offset, bytes:bytes && Buffer.from(bytes), assertCurrent,
      validateChunk(tail, chunk) {
        const text = tail + chunk.toString('utf8');
        assertContinuitySafe(text);
        return text.slice(-4096);
      } });
  return applyLinkedProfile({ ...context, authorize: assertCurrent, writeAttachment, linkedProjectDimension }, body);
}
