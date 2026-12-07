import { promises as fs } from 'node:fs';
import path from 'node:path';
import { readAgentLinkWorkspaceFile, writeAgentLinkWorkspaceFile } from './agent-link-workspace.mjs';
import { isWorkspaceDocumentKey, workspaceDocument, workspaceDocumentKey, workspaceDocumentLimit, workspaceDocumentPath } from '../public/workspace-documents.mjs';

const failure = (message, status) => Object.assign(new Error(message), { status });

export function createWorkspaceDocumentSync(root) {
  let cache = new Map();

  async function collect() {
    const next = new Map();
    async function visit(folder = '') {
      const directory = path.join(root, folder);
      const entries = await fs.readdir(directory, { withFileTypes: true });
      for (const entry of entries) {
        const relative = folder ? `${folder}/${entry.name}` : entry.name;
        if (entry.isDirectory() && workspaceDocumentPath(relative, { directory: true })) {
          await visit(relative);
        } else if (entry.isFile() && workspaceDocumentPath(relative)) {
          const stat = await fs.lstat(path.join(root, relative));
          if (!stat.isFile() || stat.size > workspaceDocumentLimit) continue;
          const version = `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
          let previous = cache.get(relative);
          if (previous?.version !== version) {
            try {
              const item = await readAgentLinkWorkspaceFile(root, relative);
              previous = { version, document: workspaceDocument(relative, item.text) };
            } catch (error) {
              if (![403, 413, 415].includes(error.status)) throw error;
              previous = { version, document: null };
            }
          }
          next.set(relative, previous);
        }
      }
    }
    await visit();
    cache = next;
    const documents = [...cache.values()].map(item => item.document).filter(Boolean);
    if (new Set(documents.map(document => workspaceDocumentKey(document.path))).size !== documents.length) {
      throw failure('Two workspace files have the same name on Windows. Rename one to sync both.', 409);
    }
    return documents;
  }

  async function apply(changes, authorize) {
    const fileChanges = changes.filter(change => isWorkspaceDocumentKey(change?.key));
    if (!fileChanges.length) return;
    const current = new Map((await collect()).map(document => [workspaceDocumentKey(document.path), document]));
    const writes = [];
    for (const { key, before, after } of fileChanges) {
      const document = workspaceDocument(after?.path, after?.content);
      if (!document || workspaceDocumentKey(document.path) !== key || Object.keys(after).length !== 2) {
        throw failure('The synced workspace document is invalid.', 400);
      }
      const existing = current.get(key);
      if (existing && existing.path !== document.path) throw failure('The workspace document path changed.', 409);
      if (existing?.content === document.content) continue;
      if (existing ? before?.path !== existing.path || before?.content !== existing.content : before !== null) {
        throw failure('The workspace document changed during sync. Its local edits were kept.', 409);
      }
      let expectedSha256 = '';
      if (existing) {
        const latest = await readAgentLinkWorkspaceFile(root, document.path);
        if (latest.text !== before.content) throw failure('The workspace document changed during sync. Its local edits were kept.', 409);
        expectedSha256 = latest.sha256;
      }
      writes.push({ path: document.path, text: document.content, expectedSha256, createOnly: !existing });
    }
    for (const write of writes) {
      authorize();
      await writeAgentLinkWorkspaceFile(root, write, { assertCurrent: authorize, createDirectories: true });
    }
  }

  return { collect, apply };
}
