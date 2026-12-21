import { agentFilePath } from './workspace-agent-files.mjs';

export const workspaceDocumentLimit = 1024 * 1024;
const TEXT_EXTENSIONS = /\.(?:c|cc|cpp|cs|css|csv|go|h|hh|hpp|htm|html|java|js|jsx|json|md|mdx|mjs|py|rst|rs|sh|sql|svg|toml|ts|tsx|txt|xml|yaml|yml)$/i;
const PRIVATE_DIRECTORY = /^(?:@phone|agents|backup|backups|build|cache|coverage|credentials|data|dist|logs|node_modules|runtime|secrets|storage|tmp)$/i;
const PRIVATE_FILE = /(?:secret|credential|private[-_]?key|service[-_]?account|firebase-adminsdk)|^(?:package|npm|pnpm|yarn|bun)[-_.]?lock/i;
const RESERVED_PATH = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
const encoder = new TextEncoder();

export function workspaceDocumentPath(value, { directory = false, binary = false } = {}) {
  if (typeof value !== 'string' || value.length > 1000 || value !== value.trim()) return false;
  const segments = value.split('/');
  if (segments.some((part, index) => !part || part.startsWith('.') || /[<>:"\\|?*\u0000-\u001f\u007f]|[. ]$/.test(part) ||
      RESERVED_PATH.test(part) || ((directory || index < segments.length - 1) && PRIVATE_DIRECTORY.test(part)))) return false;
  return directory || (!PRIVATE_FILE.test(segments.at(-1)) && (binary || TEXT_EXTENSIONS.test(value) ||
    (segments[0] === 'dimensions' && /\.gltf$/i.test(value))));
}

export const workspaceDocumentKey = path => `document:${path.toLowerCase()}`;
export const isWorkspaceDocumentKey = key => typeof key === 'string' && key.startsWith('document:');

export function workspaceDocument(path, content) {
  if (!workspaceDocumentPath(path) || typeof content !== 'string' || content.includes('\0') ||
      content.length > workspaceDocumentLimit || encoder.encode(content).byteLength > workspaceDocumentLimit) return null;
  return { path, content };
}

export function restoredWorkspaceDocuments(snapshot) {
  if (Array.isArray(snapshot.workspaceDocuments)) return snapshot.workspaceDocuments
    .map(item => workspaceDocument(item?.path, item?.content)).filter(Boolean);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const documents = [];
  for (const file of snapshot.privateFiles?.files || []) {
    if (file.area !== 'workspace' || !workspaceDocumentPath(file.path) || !Number.isSafeInteger(file.size) || file.size < 0 ||
        file.size > workspaceDocumentLimit || typeof file.data !== 'string' || file.data.length > Math.ceil(workspaceDocumentLimit * 4 / 3) + 4) continue;
    try {
      const bytes = Uint8Array.from(atob(file.data), char => char.charCodeAt(0));
      const value = bytes.length === file.size && workspaceDocument(file.path, decoder.decode(bytes));
      if (value) documents.push(value);
    } catch { /* The editor handles only readable UTF-8 documents. */ }
  }
  return documents;
}

// Older mobile backups could include a second editable copy of an immutable
// attachment. Never let that copy replace the original bytes during restore.
export function restoredEditableWorkspaceDocuments(snapshot) {
  const protectedPaths = new Set();
  for (const file of snapshot.privateFiles?.files || []) {
    if (file.area === 'workspace' && agentFilePath(file.path)) protectedPaths.add(workspaceDocumentKey(file.path));
  }
  return restoredWorkspaceDocuments(snapshot).filter(document => !protectedPaths.has(workspaceDocumentKey(document.path)));
}

export const WORKSPACE_SEARCH_LIMITS = Object.freeze({ directories:80, files:80, bytes:8*1024*1024, results:40, depth:7, fileBytes:512*1024 });

// Both native folders and encrypted workspaces use the same phrase result and citation.
export function workspacePhraseMatches(path, text, foldedPhrase, remaining) {
  const lines = text.split(/\r?\n/);
  const matches = [];
  const preview = value => {
    const clean = value.trim().replace(/\s+/gu, ' ');
    return clean.length > 220 ? clean.slice(0, 217) + '…' : clean;
  };
  for (let index = 0; index < lines.length && matches.length < remaining; index++) {
    if (!lines[index].normalize('NFKC').toLocaleLowerCase().includes(foldedPhrase)) continue;
    const first = Math.max(0, index - 2), end = Math.min(lines.length, index + 3);
    const excerpt = lines.slice(first, end).map((line, offset) => (first + offset + 1) + ': ' + preview(line)).join('\n');
    matches.push({ path, line: index + 1, excerptStart: first + 1, excerptEnd: end,
      citation: path + ':' + (first + 1) + '-' + end, excerpt, snippet: preview(lines[index]) });
  }
  return matches;
}

export function searchWorkspaceDocuments(documents, phrase) {
  const limits = WORKSPACE_SEARCH_LIMITS;
  const folded = phrase.normalize('NFKC').toLocaleLowerCase();
  const matches = [];
  let scannedFiles = 0, scannedBytes = 0, truncated = false;
  for (const doc of documents) {
    if (scannedFiles >= limits.files || matches.length >= limits.results) { truncated = true; break; }
    if (!workspaceDocumentPath(doc?.path) || typeof doc.content !== 'string') continue;
    const bytes = encoder.encode(doc.content).length;
    if (bytes > limits.fileBytes || scannedBytes + bytes > limits.bytes) { truncated = true; continue; }
    scannedFiles++;
    scannedBytes += bytes;
    matches.push(...workspacePhraseMatches('/' + doc.path, doc.content, folded, limits.results - matches.length));
  }
  return { matches, scannedFiles, scannedBytes, truncated: truncated || matches.length >= limits.results };
}

export async function workspaceDocumentDigest(content) {
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode(content));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}
