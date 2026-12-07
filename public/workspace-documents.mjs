export const workspaceDocumentLimit = 1024 * 1024;
const TEXT_EXTENSIONS = /\.(?:c|cc|cpp|cs|css|csv|go|h|hh|hpp|htm|html|java|js|jsx|json|md|mdx|mjs|py|rst|rs|sh|sql|svg|toml|ts|tsx|txt|xml|yaml|yml)$/i;
const PRIVATE_DIRECTORY = /^(?:@phone|agents|backup|backups|build|cache|coverage|credentials|data|dist|logs|node_modules|runtime|secrets|storage|tmp)$/i;
const PRIVATE_FILE = /(?:secret|credential|private[-_]?key|service[-_]?account|firebase-adminsdk)|^(?:package|npm|pnpm|yarn|bun)[-_.]?lock/i;
const RESERVED_PATH = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
const encoder = new TextEncoder();

export function workspaceDocumentPath(value, { directory = false } = {}) {
  if (typeof value !== 'string' || value.length > 1000 || value !== value.trim()) return false;
  const segments = value.split('/');
  if (segments.some((part, index) => !part || part.startsWith('.') || /[<>:"\\|?*\u0000-\u001f\u007f]|[. ]$/.test(part) ||
      RESERVED_PATH.test(part) || ((directory || index < segments.length - 1) && PRIVATE_DIRECTORY.test(part)))) return false;
  return directory || (!PRIVATE_FILE.test(segments.at(-1)) && TEXT_EXTENSIONS.test(value));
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

export async function workspaceDocumentDigest(content) {
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode(content));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}
