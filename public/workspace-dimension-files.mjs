import { assertContinuitySafe } from './continuity-security.mjs';
import { workspaceDocumentPath } from './workspace-documents.mjs';

export const dimensionProjectSegment = /^[a-z0-9][a-z0-9_-]{0,79}$/;
export const dimensionFileSegment = /^[a-z0-9](?:[a-z0-9._ -]{0,118}[a-z0-9_-])?$/i;
export const dimensionFileLimit = 64 * 1024 * 1024;
const assetTypes = Object.freeze({
  '.wasm': 'application/wasm', '.pck': 'application/octet-stream', '.data': 'application/octet-stream',
  '.glb': 'model/gltf-binary', '.bin': 'application/octet-stream', '.ktx2': 'image/ktx2',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.ico': 'image/x-icon',
  '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4',
  '.flac': 'audio/flac', '.opus': 'audio/ogg', '.mp4': 'video/mp4', '.webm': 'video/webm'
});

export const dimensionFileMimeType = path => assetTypes[path.slice(path.lastIndexOf('.')).toLowerCase()];
export const dimensionFileRecordKey = key => typeof key === 'string' && key.startsWith('dimension-file:');
const keyFor = path => 'dimension-file:' + path.toLowerCase();
const failure = (message, status) => Object.assign(new Error(message), { status });

export function dimensionFilePath(path) {
  if (!workspaceDocumentPath(path, { binary: true }) || !dimensionFileMimeType(path)) return false;
  const [root, project, ...parts] = path.split('/');
  if (root !== 'dimensions' || !project || project === 'linked-agent-projects' || !dimensionProjectSegment.test(project)) return false;
  // Up to 12 project segments followed by up to 16 file segments.
  return parts.length > 0 && parts.length <= 27 && parts.every((part, index) =>
    (index < parts.length - 16 ? dimensionProjectSegment : dimensionFileSegment).test(part));
}

export function workspaceDimensionFile(file) {
  if (!dimensionFilePath(file?.path) || !Number.isSafeInteger(file.size) || file.size < 1 ||
      file.size > dimensionFileLimit || typeof file.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(file.sha256)) return null;
  return { path: file.path, size: file.size, sha256: file.sha256 };
}

export function projectDimensionFiles(state, files = state.privateFiles?.files || []) {
  const records = {};
  for (const file of files) {
    if (file?.area !== 'workspace') continue;
    if (file.size > dimensionFileLimit && dimensionFilePath(file.path)) throw failure('Dimension assets over 64 MiB cannot sync.', 413);
    const record = workspaceDimensionFile(file);
    if (!record) continue;
    const key = keyFor(record.path);
    if (records[key]) throw failure('Two Dimension files have the same name on Windows. Rename one before syncing.', 409);
    records[key] = record;
  }
  return records;
}

export function checkWorkspaceDimensionChange(records, key, before, after) {
  const valid = record => workspaceDimensionFile(record) && keyFor(record.path) === key && Object.keys(record).length === 3;
  if (!valid(after) || (before !== null && !valid(before))) throw failure('Invalid synced Dimension file.', 400);
  const local = records[key] ?? null;
  const same = file => local === file || (file && local && file.path === local.path && file.size === local.size && file.sha256 === local.sha256);
  if (same(after)) return false;
  if (!same(before) || (local && local.path !== after.path)) {
    throw failure('The Dimension changed during sync. Its local edits were kept.', 409);
  }
  return true;
}

export function checkDimensionBytes(bytes) {
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return; }
  assertContinuitySafe(text);
}

export async function decodeWorkspaceDimensionFile(key, record, data) {
  const file = workspaceDimensionFile(record);
  if (!file || key !== keyFor(file.path) || typeof data !== 'string' || data.length !== 4 * Math.ceil(file.size / 3)) {
    throw failure('Invalid synced Dimension file.', 400);
  }
  let bytes;
  if (Uint8Array.fromBase64) bytes = Uint8Array.fromBase64(data, { lastChunkHandling: 'strict' });
  else {
    // Avoid a temporary array of boxed numbers in older mobile WebViews.
    const binary = atob(data);
    bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  }
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  if (bytes.length !== file.size || Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('') !== file.sha256) {
    throw failure('The synced Dimension file failed its integrity check.', 400);
  }
  checkDimensionBytes(bytes);
  return { area: 'workspace', ...file, data, bytes };
}

export const storageBridge = key => `<script>
(() => {
  const key = ${JSON.stringify(key)};
  const channel = key && window !== parent ? new MessageChannel() : null;
  const pending = new Map();
  let sequence = 0;
  if (channel) {
    channel.port1.onmessage = ({ data }) => {
      if (data?.type !== 'hexigrid:dimension-storage-result') return;
      const resolve = pending.get(data.id);
      if (resolve) { pending.delete(data.id); resolve(data); }
    };
    parent.postMessage({ type: 'hexigrid:dimension-storage-connect', key }, '*', [channel.port2]);
  }
  async function request(operation, value) {
    if (!channel) throw new Error('Open the Dimension inside HexiGrid to use its saved data.');
    const id = ++sequence;
    const response = await new Promise((resolve) => {
      const timer = setTimeout(() => { pending.delete(id); resolve({ error: 'Dimension storage is unavailable.' }); }, 1500);
      pending.set(id, (data) => { clearTimeout(timer); resolve(data); });
      channel.port1.postMessage({ id, operation, value });
    });
    if (response.error) throw new Error(response.error);
    return response.value;
  }
  window.dimensionStorage = Object.freeze({
    load: () => request('load'),
    save: value => request('save', value)
  });
})();
</script>`;
