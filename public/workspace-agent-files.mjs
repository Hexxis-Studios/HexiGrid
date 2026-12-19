import { scanContinuitySecrets } from './continuity-security.mjs';
import { normalizeContextScope } from './dated-memory-schema.mjs';

const pathPattern = /^agent-files\/(lineage-[a-f0-9-]{36})\/[a-f0-9]{20}\/([a-f0-9]{64})\/([A-Za-z0-9][A-Za-z0-9._ -]{0,118}\.[A-Za-z0-9]{1,10})$/;
const privateName = /secret|credential|private[-_ ]?key|\.(?:key|pem|p12|pfx|env)$/i;

export function agentFilePath(path) {
  const parts = typeof path === 'string' && path.match(pathPattern);
  if (!parts || privateName.test(parts[3])) return null;
  return { lineageId: parts[1], sha256: parts[2] };
}

export const agentFileRecordKey = key => typeof key === 'string' && key.startsWith('agent-file:');

const profileId = /^(memory|agent-skill|lineage)-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const profileText = (value, bytes) => typeof value === 'string' && value.length <= bytes &&
  value.trim() && !value.includes('\0') && new TextEncoder().encode(value).length <= bytes;

// Only carry fields created by signed profile sync. The original bytes travel
// independently as an immutable agent-file record.
export function portableLinkedAgentMedia(item) {
  if (item?.kind !== 'media' || typeof item.id !== 'string' || !item.id.startsWith('memory-') || !profileId.test(item.id) ||
      typeof item.lineageId !== 'string' || !item.lineageId.startsWith('lineage-') || !profileId.test(item.lineageId) ||
      typeof item.agentId !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(item.agentId) ||
      typeof item.sourceId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(item.sourceId) ||
      !profileText(item.title, 160) || !profileText(item.text, 49152) ||
      typeof item.createdAt !== 'string' || item.createdAt.length > 40 || !Number.isFinite(Date.parse(item.createdAt)) ||
      !Number.isSafeInteger(item.revision) || item.revision < 0 || !Array.isArray(item.related) || item.related.length > 50 ||
      (!item.url && !item.file) || (item.file !== undefined && agentFilePath(item.file)?.lineageId !== item.lineageId)) return null;
  const related = [];
  for (const ref of item.related) {
    if (!['memory', 'rule', 'goal', 'skill', 'project', 'media'].includes(ref?.kind) ||
        typeof ref.id !== 'string' || !ref.id.startsWith(ref.kind === 'skill' ? 'agent-skill-' : 'memory-') ||
        !profileId.test(ref.id)) return null;
    related.push({ kind: ref.kind, id: ref.id });
  }
  let contextScope;
  try {
    contextScope = normalizeContextScope(item.contextScope ?? null);
    if (contextScope?.projectId.toLowerCase() === 'owner-notes') return null;
    if (item.url !== undefined) {
      if (typeof item.url !== 'string' || item.url.length > 6000) return null;
      const url = new URL(item.url);
      if (url.protocol !== 'https:' || url.username || url.password || url.href !== item.url) return null;
    }
  } catch { return null; }
  const { id, agentId, lineageId, sourceId, title, text, createdAt, revision } = item;
  const record = { kind: 'media', id, agentId, lineageId, sourceId, title, text, createdAt, revision, related, contextScope,
    ...(item.file && { file: item.file }), ...(item.url && { url: item.url }) };
  return scanContinuitySecrets(record).length ? null : record;
}

export function restoredLinkedAgentMedia(state) {
  const lineages = new Map((state.agents || []).map(agent => [agent.id, agent.continuityLineage?.id]));
  if (!Array.isArray(state.linkedAgentMedia)) return [];
  return state.linkedAgentMedia.map(portableLinkedAgentMedia).filter(item => item && lineages.get(item.agentId) === item.lineageId);
}

export function workspaceAgentFile(file) {
  const path = agentFilePath(file?.path);
  if (!path || file.sha256 !== path.sha256 || !Number.isSafeInteger(file.size) || file.size < 1) return null;
  return { path: file.path, size: file.size, sha256: file.sha256 };
}

export function projectWorkspaceAgentFiles(state, files = state.privateFiles?.files || []) {
  const lineages = new Set((state.agents || []).map(agent => agent.continuityLineage?.id));
  return Object.fromEntries(files.flatMap(file => {
    if (file.area !== 'workspace' || !lineages.has(agentFilePath(file.path)?.lineageId)) return [];
    const record = workspaceAgentFile(file);
    return record ? [[`agent-file:${record.path}`, record]] : [];
  }));
}

export async function decodeWorkspaceAgentFile(key, record, data) {
  const file = workspaceAgentFile(record);
  if (!file || key !== `agent-file:${file.path}` || typeof data !== 'string' ||
      data.length !== 4 * Math.ceil(file.size / 3)) throw new Error('Invalid synced agent attachment.');
  const bytes = Uint8Array.fromBase64 ? Uint8Array.fromBase64(data) : Uint8Array.from(atob(data), char => char.charCodeAt(0));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  if (bytes.length !== file.size || Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('') !== file.sha256) {
    throw new Error('The synced agent attachment failed its integrity check.');
  }
  return { area: 'workspace', ...file, data, bytes };
}
