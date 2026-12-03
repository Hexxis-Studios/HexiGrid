import { randomBytes } from 'node:crypto';

const MAX_GRANTS = 1000;
const MAX_TTL = 30 * 24 * 60 * 60;
const MAX_USES = 1000;
const ID = /^[0-9a-f]{32}$/;
const IDENTIFIER = /^[a-z0-9][a-z0-9._-]{1,62}$/;
const TASK_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{1,127}$/;
const HEADER = /^(?:authorization|x-[a-z0-9-]{1,80})$/;
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const REQUEST_FIELDS = ['grantId', 'requestId', 'connectorId', 'capabilityId', 'taskId', 'origin', 'path', 'method', 'header', 'prefix'];

function invalid() { return new Error('Credential request is invalid or unavailable.'); }
function requireId(value, label, pattern = IDENTIFIER) { if (typeof value !== 'string' || !pattern.test(value)) throw new Error(`Invalid ${label}.`); return value; }
export function normalizeHexiKeysOrigin(value) {
  if (typeof value !== 'string' || value.length > 300) throw new Error('Use a valid HTTPS origin.');
  let parsed; try { parsed = new URL(value); } catch { throw new Error('Use a valid HTTPS origin.'); }
  if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password || !['', '/'].includes(parsed.pathname) || parsed.search || parsed.hash) throw new Error('Use an HTTPS origin without a path, credentials, query, or fragment.');
  const hostname = parsed.hostname.toLowerCase();
  const port = parsed.port && parsed.port !== '443' ? `:${parsed.port}` : '';
  return `https://${hostname}${port}`;
}
function validatePathPrefix(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.length > 500 || value.startsWith('//') || /[?#\\]/.test(value) || /[\x00-\x20\x7f]/.test(value) || /%(?![0-9a-f]{2})/i.test(value)) throw new Error('Use a valid absolute path prefix.');
  let decoded; try { decoded = decodeURIComponent(value); } catch { throw new Error('Path prefixes must use valid percent-encoding.'); }
  if (decoded.includes('%') || decoded.includes('\\') || /[\x00-\x1f\x7f]/.test(decoded) || decoded.includes('//') || decoded.split('/').some(part => part === '.' || part === '..')) throw new Error('Path prefixes cannot use ambiguous or encoded control characters.');
  return value;
}
function pathAllowed(prefix, input) {
  if (typeof input !== 'string' || input.length > 2048 || !input.startsWith('/') || /[?#\\]/.test(input) || /[\x00-\x20\x7f]/.test(input) || /%(?![0-9a-f]{2})/i.test(input)) return false;
  let decodedPath, decodedPrefix;
  try { decodedPath = decodeURIComponent(input); decodedPrefix = decodeURIComponent(prefix); } catch { return false; }
  if (decodedPath.includes('%') || decodedPrefix.includes('%') || decodedPath.includes('\\') || decodedPrefix.includes('\\') || decodedPath.includes('//') || decodedPrefix.includes('//') || /[\x00-\x1f\x7f]/.test(decodedPath) || decodedPath.split('/').some(part => part === '.' || part === '..')) return false;
  if (decodedPrefix === '/') return true;
  const base = decodedPrefix.replace(/\/$/, '');
  return decodedPath === base || decodedPath.startsWith(`${base}/`);
}
function bridgeState(vault, create = false) {
  if (!vault || Array.isArray(vault) || typeof vault !== 'object') throw new Error('Vault contents have an unsupported format.');
  if (vault.integrations == null && create) vault.integrations = {};
  if (vault.integrations == null) return { grid: {}, grants: [] };
  if (Array.isArray(vault.integrations) || typeof vault.integrations !== 'object') throw new Error('Vault integration metadata is invalid.');
  if (vault.integrations.hexigrid == null && create) vault.integrations.hexigrid = { grants: [] };
  if (vault.integrations.hexigrid == null) return { grid: {}, grants: [] };
  const grid = vault.integrations.hexigrid;
  if (Array.isArray(grid) || typeof grid !== 'object') throw new Error('HexiGrid integration metadata is invalid.');
  if (grid.grants == null && create) grid.grants = [];
  const grants = grid.grants ?? [];
  if (!Array.isArray(grants) || grants.length > MAX_GRANTS) throw new Error('HexiGrid grant data is invalid.');
  return { grid, grants };
}
function grantValid(grant) {
  try {
    if (!grant || typeof grant !== 'object' || !ID.test(grant.id) || typeof grant.entryId !== 'string' || !grant.entryId || grant.entryId.length > 256 || !ID.test(grant.fieldId)) return false;
    requireId(grant.connectorId, 'connector ID'); requireId(grant.capabilityId, 'capability ID'); requireId(grant.taskId, 'task ID', TASK_ID);
    if (normalizeHexiKeysOrigin(grant.origin) !== grant.origin || validatePathPrefix(grant.pathPrefix) !== grant.pathPrefix || !Array.isArray(grant.methods) || !grant.methods.length || grant.methods.length > METHODS.size || grant.methods.some(method => !METHODS.has(method)) || new Set(grant.methods).size !== grant.methods.length || typeof grant.header !== 'string' || !HEADER.test(grant.header) || typeof grant.prefix !== 'string' || grant.prefix.length > 64 || /[\x00-\x1f\x7f]/.test(grant.prefix)) return false;
    for (const key of ['expiresAt', 'createdAt', 'uses', 'maxUses']) if (!Number.isSafeInteger(grant[key])) return false;
    if (grant.expiresAt <= grant.createdAt || grant.maxUses < 1 || grant.maxUses > MAX_USES || grant.uses < 0 || grant.uses > grant.maxUses || (grant.revokedAt !== null && !Number.isSafeInteger(grant.revokedAt))) return false;
    return Array.isArray(grant.usedRequestIds) && grant.usedRequestIds.length === grant.uses && grant.usedRequestIds.length <= MAX_USES && grant.usedRequestIds.every(id => ID.test(id)) && new Set(grant.usedRequestIds).size === grant.usedRequestIds.length && (grant.lastUsedAt === undefined || Number.isSafeInteger(grant.lastUsedAt));
  } catch { return false; }
}

export function createHexiKeysReference(vault, input, now = Math.floor(Date.now() / 1000)) {
  const connectorId = requireId(input.connectorId, 'connector ID');
  const capabilityId = requireId(input.capabilityId, 'capability ID');
  const taskId = requireId(input.taskId, 'task ID', TASK_ID);
  const origin = normalizeHexiKeysOrigin(input.origin), pathPrefix = validatePathPrefix(input.pathPrefix);
  if (!Number.isSafeInteger(input.fieldIndex) || !Array.isArray(input.methods) || !input.methods.length || !Number.isSafeInteger(now)) throw new Error('Select a valid field and request scope.');
  const methods = [...new Set(input.methods.map(method => typeof method === 'string' ? method.toUpperCase() : ''))];
  if (!methods.length || methods.some(method => !METHODS.has(method))) throw new Error('Choose supported HTTP methods.');
  const header = typeof input.header === 'string' ? input.header.toLowerCase() : '';
  const prefix = input.prefix ?? '';
  const maxUses = input.maxUses ?? 1;
  const expiresAt = input.expiresAt ?? now + 86400;
  if (!HEADER.test(header) || typeof prefix !== 'string' || prefix.length > 64 || /[\x00-\x1f\x7f]/.test(prefix) || !Number.isSafeInteger(maxUses) || maxUses < 1 || maxUses > MAX_USES || !Number.isSafeInteger(expiresAt) || expiresAt <= now || expiresAt > now + MAX_TTL) throw new Error('Review the credential header, use limit, and expiry.');
  const candidate = structuredClone(vault);
  const entries = candidate.entries;
  const matching = entries.filter(entry => entry && entry.id === input.entryId);
  if (matching.length !== 1) throw new Error('The selected vault item is unavailable.');
  const entry = matching[0], fields = entry.fields;
  if (!Array.isArray(fields) || input.fieldIndex < 0 || input.fieldIndex >= fields.length) throw new Error('The selected vault field is unavailable.');
  const field = fields[input.fieldIndex];
  if (!field || typeof field.value !== 'string' || !field.value) throw new Error('The selected field has no value to share.');
  if (!ID.test(field.id) || fields.filter(item => item && item.id === field.id).length !== 1) {
    const used = new Set(fields.map(item => item?.id));
    do { field.id = randomBytes(16).toString('hex'); } while (used.has(field.id));
  }
  const { grants } = bridgeState(candidate, true);
  if (grants.length >= MAX_GRANTS) throw new Error('HexiGrid grant limit reached.');
  let id; do { id = randomBytes(16).toString('hex'); } while (grants.some(grant => grant?.id === id));
  grants.push({ id, entryId: input.entryId, fieldId: field.id, connectorId, capabilityId, taskId, origin, pathPrefix, methods, header, prefix,
    expiresAt, maxUses, uses: 0, usedRequestIds: [], createdAt: now, revokedAt: null });
  return { candidate, grantId: id };
}

export function revokeHexiKeysReference(vault, id, now = Math.floor(Date.now() / 1000)) {
  if (!ID.test(id) || !Number.isSafeInteger(now)) throw new Error('Credential reference is unavailable.');
  const candidate = structuredClone(vault), { grants } = bridgeState(candidate);
  const matches = grants.filter(grant => grant?.id === id);
  if (matches.length !== 1) throw new Error('Credential reference is unavailable.');
  matches[0].revokedAt = now;
  return candidate;
}

export function listHexiKeysReferences(vault) {
  const { grants } = bridgeState(vault);
  const entries = new Map((vault.entries || []).filter(entry => entry && typeof entry.id === 'string').map(entry => [entry.id, entry]));
  return grants.filter(grant => grant && typeof grant === 'object').map(grant => {
    const entry = entries.get(grant.entryId), field = entry?.fields?.find(item => item?.id === grant.fieldId);
    return { id: grant.id, itemName: entry?.title || 'Unavailable', fieldLabel: field?.label || 'Unavailable', connectorId: grant.connectorId,
      capabilityId: grant.capabilityId, taskId: grant.taskId, origin: grant.origin, pathPrefix: grant.pathPrefix,
      methods: Array.isArray(grant.methods) ? [...grant.methods] : [], header: grant.header, prefix: grant.prefix,
      expiresAt: grant.expiresAt, maxUses: grant.maxUses, uses: grant.uses, revoked: Boolean(grant.revokedAt) };
  });
}

export function findHexiKeysReference(vault, id) {
  if (!ID.test(id)) throw invalid();
  const { grants } = bridgeState(vault);
  const items = grants.filter(grant => grant?.id === id);
  if (items.length !== 1) throw invalid();
  const grant = items[0], display = listHexiKeysReferences(vault).find(item => item.id === id);
  if (!grantValid(grant) || !display) throw invalid();
  return display;
}

export function consumeHexiKeysReference(vault, request, now = Math.floor(Date.now() / 1000)) {
  if (!request || Array.isArray(request) || typeof request !== 'object' || Object.keys(request).sort().join(',') !== [...REQUEST_FIELDS].sort().join(',')) throw invalid();
  if (!ID.test(request.grantId) || !ID.test(request.requestId)) throw invalid();
  let origin; try { origin = normalizeHexiKeysOrigin(request.origin); } catch { throw invalid(); }
  if (typeof request.method !== 'string' || typeof request.path !== 'string' || typeof request.header !== 'string' || typeof request.prefix !== 'string' || request.prefix.length > 64 || !Number.isSafeInteger(now)) throw invalid();
  const method = request.method.toUpperCase(), header = request.header.toLowerCase();
  const { grants } = bridgeState(vault);
  const matches = grants.filter(item => item?.id === request.grantId);
  if (matches.length !== 1) throw invalid();
  const grant = matches[0];
  if (!grantValid(grant) || grant.revokedAt !== null || grant.expiresAt <= now || grant.uses >= grant.maxUses || grant.usedRequestIds.includes(request.requestId) ||
      request.connectorId !== grant.connectorId || request.capabilityId !== grant.capabilityId || request.taskId !== grant.taskId || origin !== grant.origin || !METHODS.has(method) || !grant.methods.includes(method) || !pathAllowed(grant.pathPrefix, request.path) || header !== grant.header || request.prefix !== grant.prefix) throw invalid();
  const entries = vault.entries || [], entryMatches = entries.filter(item => item?.id === grant.entryId);
  if (entryMatches.length !== 1) throw invalid();
  const fields = entryMatches[0].fields || [], fieldMatches = fields.filter(item => item?.id === grant.fieldId);
  if (fieldMatches.length !== 1 || typeof fieldMatches[0].value !== 'string' || !fieldMatches[0].value) throw invalid();
  const candidate = structuredClone(vault), { grants: nextGrants } = bridgeState(candidate);
  const nextGrant = nextGrants.find(item => item.id === request.grantId);
  nextGrant.uses += 1; nextGrant.usedRequestIds.push(request.requestId); nextGrant.lastUsedAt = now;
  return { candidate, value: fieldMatches[0].value, receipt: { grantId: grant.id, connectorId: grant.connectorId, capabilityId: grant.capabilityId,
    taskId: grant.taskId, origin, method, requestId: request.requestId, usedAt: now, status: 'authorized' } };
}
