import { stableContinuityJson } from './continuity-security.mjs';
import { validateAvatarModelBytes } from './avatar-model-bytes.mjs';
import { chatAttachmentKind, validChatAttachments } from './chat-attachments.mjs';

const safeId = value => typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,159}$/i.test(value);
const extensions = { 'model/gltf-binary': 'glb', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
Object.assign(extensions, {'video/mp4':'mp4','audio/mpeg':'mp3','audio/wav':'wav'});
export const mediaRecordKey = key => typeof key === 'string' && /^(?:image|music|video|avatar|attachment):/.test(key);

// A fork references the same immutable bytes. Bind each copy to its own message
// and keep the record stable if the device lists conversations in another order.
export function* workspaceChatMedia(state) {
  const originals = new Map();
  for (const room of state.rooms || []) for (const message of room.messages || []) {
    if (message.role !== 'user' || message.linkedTurn?.status === 'queued' ||
        !message.attachments?.length || !validChatAttachments(message.attachments)) continue;
    for (const { id, name, mimeType, bytes, sha256 } of message.attachments) {
      const roomId = message.workspaceOriginRoomId || room.id;
      const item = originals.get(id);
      if (!item) originals.set(id, { id, type: 'attachment', name, mimeType, size: bytes, sha256, roomId, messageId: message.id });
      else {
        if (item.name !== name || item.mimeType !== mimeType || item.size !== bytes || item.sha256 !== sha256) {
          throw new Error('Copies of a chat attachment disagree about the original file.');
        }
        (item.copies ??= []).push('message:' + roomId + ':' + message.id);
      }
    }
  }
  for (const item of originals.values()) {
    if (item.copies) {
      item.copies.push('message:' + item.roomId + ':' + item.messageId);
      const [, roomId, messageId] = item.copies.sort().shift().split(':');
      item.roomId = roomId;
      item.messageId = messageId;
    }
    yield item;
  }
}

export function workspaceMediaFilename(state, key, record) {
  if (!mediaRecordKey(key)) return;
  if (key.startsWith('attachment:')) {
    for (const item of workspaceChatMedia(state)) if (item.id === record?.id) return item.id + '.bin';
    return;
  }
  return state.media?.find(item => item.id === record?.id)?.filename;
}

export function workspaceMediaRecord(item, file, agentId) {
  if (!file || !safeId(item?.id) || !/^[a-f0-9]{64}$/.test(file.sha256) || item.size !== file.size ||
      !Number.isSafeInteger(item.size) || item.size <= 0 || item.size > 64 * 1024 * 1024) return null;
  if (item.type === 'attachment') {
    const { id, name, mimeType, size, sha256, roomId, messageId } = item;
    if (sha256 !== file.sha256 || !safeId(roomId) || !safeId(messageId) ||
        !validChatAttachments([{ id, name, mimeType, bytes: size, sha256 }])) return null;
    const { copies } = item;
    if (copies !== undefined && (!Array.isArray(copies) || !copies.length ||
        copies.some(key => typeof key !== 'string' || !/^message:[a-z0-9][a-z0-9_-]{0,159}:[a-z0-9][a-z0-9_-]{0,159}$/i.test(key)))) return null;
    return { id, type: 'attachment', name, mimeType, size, sha256, roomId, messageId, ...(copies ? { copies } : {}) };
  }
  const avatar = item.type === 'avatar-model' && item.mimeType === 'model/gltf-binary' && safeId(agentId);
  const image = item.type === 'image' && ['image/png','image/jpeg','image/webp'].includes(item.mimeType);
  const clip = (item.type === 'video' && item.mimeType === 'video/mp4') ||
    (item.type === 'music' && ['audio/mpeg','audio/wav'].includes(item.mimeType));
  if (!avatar && !image && !clip) return null;
  const data = { id: item.id, type: item.type, mimeType: item.mimeType, size: item.size, sha256: file.sha256 };
  for (const field of ['createdAt', ...(!avatar ? ['model', 'providerId', 'prompt', 'revisedPrompt','project','dimension'] : [])]) {
    if (typeof item[field] === 'string') data[field] = item[field].slice(0, 12000);
  }
  if (avatar) data.agentId = agentId;
  if (!avatar) for (const field of ['creatorId','roomId','messageId']) if (safeId(item[field])) data[field] = item[field];
  return data;
}

export function projectWorkspaceMedia(state, files = state.privateFiles?.files || []) {
  const lookup = new Map(files.filter(file => file.area === 'media').map(file => [file.path, file]));
  const items = new Map((state.media || []).map(item => [item.id, item]));
  const records = {};
  const add = (item, agentId) => {
    if (!item) return;
    const record = workspaceMediaRecord(item, lookup.get(item.filename), agentId);
    if (record && (!agentId || record.type === 'avatar-model')) records[agentId ? 'avatar:' + agentId : item.type + ':' + item.id] = record;
  };
  for (const agent of state.agents || []) if (agent.avatarModelId) add(items.get(agent.avatarModelId), agent.id);
  for (const item of items.values()) if (['image','video','music'].includes(item.type)) add(item);
  for (const item of workspaceChatMedia(state)) add({ ...item, filename: item.id + '.bin' });
  return records;
}

export async function decodeWorkspaceMedia(key, record, data) {
  const normalized = workspaceMediaRecord(record, record, record?.agentId);
  if (!normalized || key !== (normalized.agentId ? 'avatar:' + normalized.agentId : normalized.type + ':' + normalized.id) ||
      typeof data !== 'string' || data.length !== 4 * Math.ceil(normalized.size / 3)) throw new Error('Invalid workspace media.');
  const bytes = Uint8Array.fromBase64 ? Uint8Array.fromBase64(data) : Uint8Array.from(atob(data), ch => ch.charCodeAt(0));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  if (bytes.length !== normalized.size || Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('') !== normalized.sha256) throw new Error('Workspace media failed its integrity check.');
  if (normalized.type === 'image' || (normalized.type === 'attachment' && chatAttachmentKind(normalized) === 'image')) {
    const prefix = (...values) => values.every((value, i) => bytes[i] === value);
    const valid = normalized.mimeType === 'image/png' ? prefix(137, 80, 78, 71, 13, 10, 26, 10)
      : normalized.mimeType === 'image/jpeg' ? prefix(255, 216, 255)
      : prefix(82, 73, 70, 70) && String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP';
    if (!valid) throw new Error('The synced image format does not match its contents.');
  }
  const tag = (start, value) => String.fromCharCode(...bytes.subarray(start,start+value.length)) === value;
  if (normalized.type === 'video' && !tag(4,'ftyp')) throw new Error('Invalid synced video.');
  if (normalized.type === 'music' && !(normalized.mimeType === 'audio/wav'
    ? tag(0,'RIFF') && tag(8,'WAVE') : tag(0,'ID3') || (bytes[0] === 255 && (bytes[1] & 224) === 224))) throw new Error('Invalid synced music.');
  const { sha256, ...item } = normalized;
  const model = item.type === 'avatar-model' ? validateAvatarModelBytes(bytes) : null;
  if (model) Object.assign(item, { format: model.format, vrmVersion: model.vrmVersion });
  // New immutable names keep an interrupted replacement from overwriting an existing file.
  item.filename = item.type === 'attachment' ? item.id + '.bin'
    : item.id.slice(0, 80) + '-' + sha256 + '.' + (model?.format || extensions[item.mimeType]);
  return { bytes, data, item, sha256, animations: model?.animations || [] };
}

export function applyWorkspaceMedia(state, key, decoded) {
  if (key.startsWith('attachment:')) {
    const { filename, ...expected } = decoded?.item || {};
    for (const item of workspaceChatMedia(state)) {
      if (key !== 'attachment:' + item.id) continue;
      if (decoded && stableContinuityJson({ ...expected, sha256: decoded.sha256 }) === stableContinuityJson(item)) return;
      throw Object.assign(new Error('The attachment does not match its message.'), { status: 409 });
    }
    if (decoded) throw Object.assign(new Error('The attachment needs its original message.'), { status: 409 });
    return;
  }
  const isAvatar = key.startsWith('avatar:');
  const agent = isAvatar && state.agents.find(agent => agent.id === key.slice(7));
  if (isAvatar && !agent) throw Object.assign(new Error('The agent profile must sync before its avatar.'), { status: 409 });
  const previous = isAvatar ? agent.avatarModelId : key.slice(6);
  const collision = decoded && state.media?.find(row => row.id === decoded.item.id && row.id !== previous);
  if (collision && (collision.type !== decoded.item.type || collision.filename !== decoded.item.filename)) throw Object.assign(new Error('The synced asset ID is already in use.'), { status: 409 });
  if (agent) {
    state.agents = state.agents.map(row => row.id === agent.id ? { ...row, avatarModelId: decoded?.item.id || '', avatarAnimationNames: decoded?.animations || [] } : row);
  }
  const priorUsed = state.agents.some(row => row.avatarModelId && row.avatarModelId === previous);
  state.media = (state.media || []).filter(row => (row.id !== previous || priorUsed) && row.id !== decoded?.item.id);
  if (decoded) state.media.unshift(decoded.item);
}

export function checkWorkspaceMediaChange(records, key, expected) {
  if (!mediaRecordKey(key) || stableContinuityJson(records[key] ?? null) !== stableContinuityJson(expected)) {
    throw Object.assign(new Error('Workspace media changed during sync. Your local files were kept.'), { status: 409 });
  }
}

export async function prepareWorkspaceMedia(changes, mediaData) {
  const decoded = new Map();
  for (const { key, after } of changes) {
    if (!mediaRecordKey(key)) continue;
    if (decoded.has(key)) throw new Error('Duplicate workspace media change.');
    const item = after === null ? null : await decodeWorkspaceMedia(key, after, mediaData?.[after?.sha256]);
    decoded.set(key, item);
  }
  // Never introduce a message reference to another chat's private file.
  for (const { key, before, after } of changes) {
    if (!key?.startsWith?.('message:') || before?.attachments || !after?.attachments) continue;
    if (after.role !== 'user' || !validChatAttachments(after.attachments)) throw new Error('Invalid synced attachment metadata.');
    for (const file of after.attachments) {
      const item = decoded.get('attachment:' + file.id)?.item;
      if (!item || (key !== 'message:' + item.roomId + ':' + item.messageId && !item.copies?.includes(key))) {
        throw new Error('The synced message is missing its original attachment.');
      }
    }
  }
  return decoded;
}

export function updateVaultMedia(state, changes, prepared, previous = state) {
  if (!prepared.size) return state;
  const records = projectWorkspaceMedia(previous);
  const previousFiles = new Set();
  const files = new Map((state.privateFiles?.files || []).map(file => [file.area + '/' + file.path, file]));
  for (const { key, before, after } of changes) {
    if (!mediaRecordKey(key)) continue;
    checkWorkspaceMediaChange(records, key, before);
    const old = before && workspaceMediaFilename(previous, key, before);
    if (old) previousFiles.add(old);
    const decoded = prepared.get(key);
    applyWorkspaceMedia(state, key, decoded);
    if (decoded) {
      const file = { area: 'media', path: decoded.item.filename, sha256: after.sha256, size: decoded.bytes.length, data: decoded.data };
      if (key.startsWith('attachment:')) {
        const existing = files.get('media/' + file.path);
        if (existing && existing.data !== file.data) throw Object.assign(new Error('A different chat attachment already exists.'), { status: 409 });
        previousFiles.delete(file.path);
      }
      files.set('media/' + file.path, file);
    }
  }
  for (const filename of previousFiles) if (!state.media.some(item => item.filename === filename)) files.delete('media/' + filename);
  const entries = [...files.values()];
  state.privateFiles = { ...state.privateFiles, areas: [...new Set([...(state.privateFiles?.areas || []), 'media'])], files: entries,
    totals: { files: entries.length, bytes: entries.reduce((sum, file) => sum + file.size, 0) } };
  return state;
}
