import { promises as fs } from 'node:fs';
import path from 'node:path';
import { assertContinuitySafe } from './continuity-security.mjs';
import { isUtf8 } from 'node:buffer';
import { openAgentAttachment, stageAgentAttachment } from './agent-link-workspace.mjs';
import { agentFilePath, decodeWorkspaceAgentFile, projectWorkspaceAgentFiles } from '../public/workspace-agent-files.mjs';

export function createWorkspaceAgentFileSync(root) {
  async function collect(state) {
    const files = [];
    for (const lineageId of new Set(state.agents.map(agent => agent.continuityLineage?.id))) {
      if (!/^lineage-[a-f0-9-]{36}$/.test(lineageId || '')) continue;
      await visit(`agent-files/${lineageId}`, 0);
    }
    return files;

    async function visit(relative, depth) {
      const folder = path.join(root, relative);
      const entry = await fs.lstat(folder).catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
      if (!entry?.isDirectory() || entry.isSymbolicLink()) return;
      for (const item of await fs.readdir(folder, { withFileTypes: true })) {
        const candidate = `${relative}/${item.name}`;
        if (depth < 2 && item.isDirectory()) await visit(candidate, depth + 1);
        else if (depth === 2 && item.isFile()) {
          const identity = agentFilePath(candidate);
          if (!identity) continue;
          const opened = await openAgentAttachment(root, candidate);
          try { files.push({ area: 'workspace', path: candidate, size: opened.size, sha256: identity.sha256 }); }
          finally { await opened.handle.close(); }
        }
      }
    }
  }

  async function read(state, key, record) {
    if (!projectWorkspaceAgentFiles(state, [{ ...record, area: 'workspace' }])[key]) {
      throw Object.assign(new Error('The attachment belongs to a different agent profile.'), { status: 403 });
    }
    const opened = await openAgentAttachment(root, record.path);
    try {
      if (opened.size !== record.size) throw new Error('The saved attachment changed during sync.');
      const bytes = await opened.handle.readFile();
      if (isUtf8(bytes)) assertContinuitySafe(bytes.toString('utf8'));
      const data = bytes.toString('base64');
      await decodeWorkspaceAgentFile(key, record, data);
      return data;
    } finally { await opened.handle.close(); }
  }

  async function apply(state, changes, mediaData, authorize) {
    for (const { key, after } of changes) {
      if (!after || !projectWorkspaceAgentFiles(state, [{ ...after, area: 'workspace' }])[key]) {
        throw Object.assign(new Error('The attachment belongs to a different agent profile.'), { status: 409 });
      }
      const file = await decodeWorkspaceAgentFile(key, after, mediaData?.[after.sha256]);
      const bytes = Buffer.from(file.bytes.buffer, file.bytes.byteOffset, file.bytes.byteLength);
      if (isUtf8(bytes)) assertContinuitySafe(bytes.toString('utf8'));
      const options = { uploadKey: `workspace-sync:${file.path}`, size: file.size, digest: file.sha256, assertCurrent: authorize,
        validateChunk: () => '' };
      const staged = await stageAgentAttachment(root, file.path, { ...options, offset: 0, bytes });
      if (staged.offset !== file.size) {
        await stageAgentAttachment(root, file.path, { ...options, offset: staged.offset, bytes: bytes.subarray(staged.offset) });
      }
      await stageAgentAttachment(root, file.path, options);
    }
  }

  return { collect, read, apply };
}
