// Shared with the desktop vault so item edits and encrypted imports follow the same rules.
export const HEXIKEYS_CATEGORIES = Object.freeze([
  'Password', 'API key', 'Token', 'Recovery phrase', 'Backup codes',
  'License key', 'Secure note', 'Screenshot OCR', 'Other',
]);
export const HEXIKEYS_MAX_VAULT_BYTES = 64 * 1024 * 1024;
export const MAX_FILE_BYTES = HEXIKEYS_MAX_VAULT_BYTES * 4 / 3 + 1024 * 1024;
export const SCRYPT = Object.freeze({ name: 'scrypt', n: 2 ** 15, r: 8, p: 1 });
export const HEXIKEYS_AAD = 'HexiKeys encrypted vault format v2';

export function validatePayload(payload) {
  if (!payload || Array.isArray(payload) || typeof payload !== 'object' || !Array.isArray(payload.entries) || payload.entries.length > 100_000) throw new Error('Vault contents have an unsupported format.');
  for (const entry of payload.entries) {
    if (!entry || Array.isArray(entry) || typeof entry !== 'object' || typeof entry.id !== 'string' || typeof entry.title !== 'string' || !Array.isArray(entry.fields)) throw new Error('Vault contents have an unsupported format.');
    for (const field of entry.fields) if (!field || Array.isArray(field) || typeof field !== 'object' || typeof field.label !== 'string' || typeof field.value !== 'string') throw new Error('Vault contents have an unsupported format.');
  }
  return payload;
}

export function validateSerialized(blob) {
  if (!blob || Array.isArray(blob) || typeof blob !== 'object' || !Number.isInteger(blob.version)) throw new Error('Vault format is invalid.');
  if (blob.version === 1) return blob;
  if (blob.version !== 2 || blob.format !== 'HexiKeysVault' || JSON.stringify(blob.kdf) !== JSON.stringify(SCRYPT) || blob.cipher !== 'AES-256-GCM') throw new Error('Vault format is not supported.');
  return blob;
}

function validateItem(item, current, now, randomId) {
  if (!item || Array.isArray(item) || typeof item !== 'object' || typeof item.title !== 'string' || !item.title.trim() || item.title.trim().length > 120 || !HEXIKEYS_CATEGORIES.includes(item.category)) throw new Error('Enter an item name and category.');
  if (typeof item.purpose !== 'string' || item.purpose.length > 2000 || !Array.isArray(item.fields) || item.fields.length > 1000) throw new Error('Vault item details are invalid.');
  const oldFields = new Map((current?.fields || []).map(field => [field.id, field]));
  const fields = item.fields.map(field => {
    if (!field || Array.isArray(field) || typeof field !== 'object' || typeof field.label !== 'string' || field.label.trim().length > 128 || typeof field.value !== 'string' || new TextEncoder().encode(field.value).length > 1024 * 1024) throw new Error('A vault field is invalid or too large.');
    const previous = oldFields.get(field.id);
    const id = previous && field.value === previous.value ? previous.id : randomId(16);
    return { id, label: field.label.trim() || 'Detail', value: field.value, secret: field.secret === true };
  }).filter(field => field.label || field.value);
  const iso = new Date(now).toISOString().replace(/\.\d{3}Z$/, '');
  return { ...(current || {}), id: current?.id || randomId(8), title: item.title.trim(), category: item.category, purpose: item.purpose.trim(), fields,
    ...(current?.created ? {} : { created: iso }), updated: iso };
}

export function hexikeysList(state) {
  return state.entries.map(entry => ({
    id: entry.id, title: entry.title, category: entry.category || 'Other', purpose: entry.purpose || '',
    created: entry.created || '', updated: entry.updated || '',
    fields: (entry.fields || []).map(field => ({ id: field.id || '', label: field.label, secret: field.secret === true })),
  }));
}

export function saveHexiKeysEntry(state, item, randomId, now = Date.now()) {
  const current = item?.id ? state.entries.find(entry => entry.id === item.id) : null;
  if (item?.id && !current) throw new Error('Vault item not found. Refresh the list and try again.');
  const updated = validateItem(item, current, now, randomId);
  const candidate = structuredClone(state);
  const index = candidate.entries.findIndex(entry => entry.id === updated.id);
  if (index < 0) candidate.entries.push(updated); else candidate.entries[index] = updated;
  const grid = candidate.integrations?.hexigrid;
  if (Array.isArray(grid?.grants)) {
    const liveFieldIds = new Set(updated.fields.map(field => field.id));
    for (const grant of grid.grants) {
      if (grant?.entryId === updated.id && !liveFieldIds.has(grant.fieldId) && grant.revokedAt == null) grant.revokedAt = Math.floor(now / 1000);
    }
  }
  return { candidate, id: updated.id };
}

export function deleteHexiKeysEntry(state, entryId, now = Date.now()) {
  if (!state.entries.some(entry => entry.id === entryId)) throw new Error('Vault item not found.');
  const candidate = structuredClone(state);
  candidate.entries = candidate.entries.filter(entry => entry.id !== entryId);
  const grid = candidate.integrations?.hexigrid;
  if (Array.isArray(grid?.grants)) for (const grant of grid.grants) if (grant?.entryId === entryId && grant.revokedAt == null) grant.revokedAt = Math.floor(now / 1000);
  return candidate;
}

export function makeHexiKeysPassword(randomInt, { length = 24, symbols = true } = {}) {
  if (!Number.isInteger(length) || length < 12 || length > 128 || typeof symbols !== 'boolean') throw new Error('Choose a password length from 12 to 128 characters.');
  const groups = ['abcdefghijklmnopqrstuvwxyz', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', '0123456789'];
  if (symbols) groups.push('!@#$%^&*()-_=+[]{}:,.?');
  const alphabet = groups.join('');
  const chars = groups.map(group => group[randomInt(group.length)]);
  while (chars.length < length) chars.push(alphabet[randomInt(alphabet.length)]);
  for (let index = chars.length - 1; index > 0; index -= 1) { const swap = randomInt(index + 1); [chars[index], chars[swap]] = [chars[swap], chars[index]]; }
  return chars.join('');
}
