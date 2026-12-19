import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { attachmentDigest, openAgentAttachment, stageAgentAttachment } from './agent-link-workspace.mjs';
import { portableFileLimits } from './portable-files.mjs';
import { workspaceDocumentPath } from '../public/workspace-documents.mjs';
import {
  checkDimensionBytes, checkWorkspaceDimensionChange, decodeWorkspaceDimensionFile, dimensionFileLimit,
  dimensionFilePath, dimensionFileSegment, dimensionProjectSegment, projectDimensionFiles
} from '../public/workspace-dimension-files.mjs';

const changed = () => Object.assign(new Error('The Dimension changed during sync. Its local edits were kept.'), { status: 409 });
const revision = stat => [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');

export function createWorkspaceDimensionFileSync(root) {
  let cache = new Map();

  async function collect() {
    const next = new Map();
    async function visit(folder, depth) {
      const directory = path.join(root, folder);
      const stat = await fs.lstat(directory).catch(error => {
        if (depth || error.code !== 'ENOENT') throw error;
      });
      if (!stat?.isDirectory() || stat.isSymbolicLink()) return;
      for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
        const relative = folder + '/' + entry.name;
        if (entry.isDirectory() && depth < 27 && (depth ? dimensionFileSegment : dimensionProjectSegment).test(entry.name) &&
            relative !== 'dimensions/linked-agent-projects' && workspaceDocumentPath(relative, { directory: true })) {
          await visit(relative, depth + 1);
        } else if (entry.isFile() && dimensionFilePath(relative)) {
          const stat = await fs.lstat(path.join(root, relative), { bigint: true });
          if (!stat.isFile() || stat.nlink !== 1n || !stat.size) continue;
          if (stat.size > dimensionFileLimit) throw Object.assign(new Error('Dimension assets over 64 MiB cannot sync.'), { status: 413 });
          const version = revision(stat);
          let item = cache.get(relative);
          if (item?.version !== version) {
            const { handle, size } = await openAgentAttachment(root, relative);
            try {
              const sha256 = await attachmentDigest(handle);
              if (version !== revision(await handle.stat({ bigint: true }))) throw changed();
              item = { version, file: { area: 'workspace', path: relative, size, sha256 } };
            } finally { await handle.close(); }
          }
          next.set(relative, item);
        }
      }
    }
    await visit('dimensions', 0);
    cache = next;
    return [...cache.values()].map(item => item.file);
  }

  async function read(state, key, record) {
    checkWorkspaceDimensionChange({}, key, null, record);
    const { handle, size } = await openAgentAttachment(root, record.path);
    try {
      if (size !== record.size || (await handle.stat()).nlink !== 1) throw changed();
      const bytes = await handle.readFile();
      if (bytes.length !== size || createHash('sha256').update(bytes).digest('hex') !== record.sha256) throw changed();
      checkDimensionBytes(bytes);
      return bytes.toString('base64');
    } finally { await handle.close(); }
  }

  async function apply(state, changes, mediaData, authorize) {
    if (!changes.length) return;
    const records = projectDimensionFiles(state, await collect());
    const writes = [];
    let total = 0;
    for (const { key, before, after } of changes) {
      if (!checkWorkspaceDimensionChange(records, key, before, after)) continue;
      total += after.size;
      if (total > portableFileLimits.maxTotalBytes) throw Object.assign(new Error('The Dimension update exceeds the 128 MiB private-file limit.'), { status: 413 });
      const { bytes } = await decodeWorkspaceDimensionFile(key, after, mediaData?.[after.sha256]);
      writes.push({ before, after, bytes });
    }
    for (const { before, after, bytes } of writes) {
      authorize();
      await stageAgentAttachment(root, after.path, {
        uploadKey: 'workspace-sync:' + after.path, offset: 0, bytes, size: after.size, digest: after.sha256,
        asset: { expectedSha256: before?.sha256, maxBytes: dimensionFileLimit }, assertCurrent: authorize
      });
    }
  }
  return { collect, read, apply };
}
