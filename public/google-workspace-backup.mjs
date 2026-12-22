import './creation-routes.js';
import { scanContinuitySecrets, stableContinuityJson } from './continuity-security.mjs';
import { normalizeContextScope } from './dated-memory-schema.mjs';
import { mediaRecordKey, projectWorkspaceMedia } from './workspace-media.mjs';
import { portableChatRooms, validChatAttachments } from './chat-attachments.mjs';
import { isWorkspaceDocumentKey, restoredWorkspaceDocuments, workspaceDocument, workspaceDocumentDigest, workspaceDocumentKey } from './workspace-documents.mjs';
import { datedMemoryBackupHistories, datedMemoryHistoryExtends } from './dated-memory-history.mjs';
import { isChatWorkMode } from './chat-work-mode.mjs';
import { validChatReactions } from './chat-reactions.mjs';
import { folderDecisionMatches, localFolderReview, portableFolderDecision, portableFolderReview } from './workspace-folder-review.mjs';
import { portableReplyTransfer, portableReplyTransferRequest, replyTransferExpiryMs } from './workspace-reply-transfer.mjs';
import { isProviderReasoningEffort, isProviderReasoningRoute } from './provider-reasoning.mjs';
import { chatGPTWorkspaceKey } from './chatgpt-plan.mjs';
import { normalizeAgentSkill } from './agent-skills.mjs';
import { cleanImageData } from './profile-photo.mjs';
import { currentNeuralMapTypes, validateNeuralMapTypes } from './neural-map-types.mjs';
import { agentFilePath, agentFileRecordKey, portableLinkedAgentMedia, projectWorkspaceAgentFiles, restoredLinkedAgentMedia } from './workspace-agent-files.mjs';
import { dimensionFileRecordKey, projectDimensionFiles, workspaceDimensionFile } from './workspace-dimension-files.mjs';

const binaryRecordKey = key => mediaRecordKey(key) || agentFileRecordKey(key) || dimensionFileRecordKey(key);
const linkedMediaRecordKey = key => key.startsWith('linked-media:');

const API = 'https://www.googleapis.com/drive/v3/files';
const KEYS = 'https://firestore.googleapis.com/v1/projects/hexigrid/databases/(default)/documents/hexigridWorkspaceKeys';
export const validGoogleWorkspaceFileId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{8,200}$/.test(value);
const validFingerprint = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

const WORKSPACE_RECORDS = ['agents', 'rooms', 'providers', 'memories', 'memoryFacts', 'memoryProposals',
  'desktopMemoryProposals', 'agentSkills', 'liveTranscripts', 'evaluationCases', 'evaluationRuns'];
const WORKSPACE_SETTINGS = ['owner', 'model', 'modelPolicy', 'communicationGuide', 'neuralMapTypes', 'activeGoal', 'goalHistory'];

export async function googleWorkspaceFingerprint(workspace) {
  const records = Object.fromEntries(WORKSPACE_RECORDS.map(key => [key, workspace[key] || []]));
  records.agents = records.agents.map(({ lastSeenAt, status, lastError, ...agent }) => agent);
  records.rooms = portableChatRooms(records.rooms).map(({ replyChain, pendingHandoffs, syncedReplyProgress, syncedReplyStop, ...room }) => room);
  records.providers = records.providers.map(({ apiKey, key, token, secret, credentialRef, hasKey, lastCheckedAt, lastError, ...provider }) => provider);
  records.agentLinks = (workspace.agentLinks || []).map(projectedAgentLink).filter(Boolean);
  const linkedMedia = restoredLinkedAgentMedia(workspace);
  if (linkedMedia.length) records.linkedAgentMedia = linkedMedia;
  const deletedTranscripts = workspaceTranscriptDeletes(workspace.deletedLiveTranscripts);
  if (deletedTranscripts.length) records.deletedLiveTranscripts = deletedTranscripts;
  const settings = Object.fromEntries(WORKSPACE_SETTINGS.map(key => [key, workspace.settings?.[key] ?? null]));
  const assistantModel = portablePreference('assistant-model', workspace.settings?.assistantModel);
  if (assistantModel !== undefined) settings.assistantModel = assistantModel;
  const bytes = new TextEncoder().encode(stableContinuityJson({ records, settings }));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function googleWorkspaceCheckpoint(subject, fileId, fingerprint) {
  if (!subject || !validGoogleWorkspaceFileId(fileId) || !validFingerprint(fingerprint)) {
    throw Object.assign(new Error('The Google workspace revision is invalid.'), { status: 400 });
  }
  return { subject, fileId, fingerprint };
}

export function googleWorkspaceChange({ checkpoint, fingerprint, cloudFileId }) {
  if (!checkpoint) return 'untracked';
  if (!validGoogleWorkspaceFileId(cloudFileId)) return 'cloud-unavailable';
  const localEdited = checkpoint.fingerprint !== fingerprint;
  const cloudEdited = checkpoint.fileId !== cloudFileId;
  if (localEdited && cloudEdited) return 'conflict';
  if (localEdited) return 'upload';
  if (cloudEdited) return 'download';
  return 'in-sync';
}

const CHAT_FIELDS = ['id', 'name', 'description', 'createdAt', 'archived', 'agentIds'];
const MESSAGE_FIELDS = ['id', 'role', 'author', 'agentId', 'content', 'createdAt', 'parentMessageId', 'turnRequestId'];
const NOTE_FIELDS = ['id', 'agentId', 'category', 'content', 'importance', 'source', 'status', 'verification', 'valid_while', 'verify_by',
  'evidence_excerpt', 'createdAt', 'updatedAt', 'revisions', 'audit'];
const PROVIDER_FIELDS = ['id', 'name', 'baseUrl', 'apiStyle', 'modelIds', 'capabilities', 'maxInputTokens', 'maxOutputTokens'];
const PROVIDER_STYLES = ['openai-chat', 'openai-responses', 'anthropic', 'google-gemini', 'grok-oauth', 'chatgpt-plan', 'huggingface-oauth'];
const PREFERENCE_FIELDS = { 'model-policy': 'modelPolicy', 'assistant-model': 'assistantModel',
  'communication-guide': 'communicationGuide', theme: 'workspaceTheme' };
const WORKSPACE_GOALS = 'preference:workspace-goals';
const ASSISTANT_MODEL_RECORD = 'preference:assistant-model';
const voiceRecordKey = key => key.startsWith('voice:');
const projectRecordKey = key => key.startsWith('scope:');
const transcriptRecordKey = key => key.startsWith('transcript:');
const chatModeRecordKey = key => key.startsWith('work-mode:');
const codexRouteRecordKey = key => key.startsWith('codex-route:');
const providerRouteRecordKey = key => key.startsWith('provider-route:');
const replyProgressRecordKey = key => key.startsWith('reply-progress:');
const replyStopRecordKey = key => key.startsWith('reply-stop:');
const agentLinkRecordKey = key => key.startsWith('agent-link:');
const skillRecordKey = key => key.startsWith('agent-skill:');
const photoRecordKey = key => key === 'profile-photo:owner' || key.startsWith('agent-photo:');
const wakeEmailRecordKey = key => key.startsWith('agent-wake-email:');
const mapTypeRecordKey = key => key.startsWith('map-type:');
const isNativeWakeLink = link => link?.status === 'connected' && link.purpose !== 'profile-return' &&
  typeof link.identity?.framework === 'string' && link.identity.framework.toLowerCase() === 'ilands';
const portableEmail = value => typeof value === 'string' && value.length <= 254 &&
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(value) ? value : '';
function portableWakeEmail(agent) {
  const inbox = portableEmail(agent.externalEmail);
  if (!inbox && agent.ilandsChatSettingsSaved !== true) return;
  return { inbox, confirmedSender: inbox && agent.ilandsChatEmail === true ? portableEmail(agent.ilandsChatEmailSender) : '' };
}
function profilePhotoRecord(profile) {
  const image = cleanImageData(profile?.avatarImage);
  if (image) return { image };
  if (profile?.avatarImageRemoved === true) return { image: '' };
}
const transferRequestKey = key => key.startsWith('reply-transfer-request:');
const transferRecordKey = key => key.startsWith('reply-transfer:');
const folderReviewRecordKey = key => key.startsWith('folder-review:');
const folderDecisionRecordKey = key => key.startsWith('folder-decision:');
const folderReviewForDecision = key => key.replace(/^folder-decision:/, 'folder-review:');
const isEditReview = review => ['write', 'replace'].includes(review?.operation);
const sameFolderRequest = (left, right) => left && right && left.id === right.id && left.reviewId === right.reviewId;
const settledFolderEdit = (review, decision) => isEditReview(review) && review.status !== 'pending' &&
  sameFolderRequest(review, decision?.reviewed);
function alternativeAgentRoute(key) {
  if (codexRouteRecordKey(key)) return `provider-route:${key.slice('codex-route:'.length)}`;
  if (providerRouteRecordKey(key)) return `codex-route:${key.slice('provider-route:'.length)}`;
  return '';
}
export const datedMemoryRecordKey = key => /^dated-memory:lineage-[0-9a-f-]{36}$/i.test(key || '');
const hasLegacyBase = key => key === WORKSPACE_GOALS || voiceRecordKey(key) || projectRecordKey(key);
const selectedVoice = voice => voice.engine === 'provider' || Boolean(voice.voiceName) ||
  voice.rate !== 1 || voice.pitch !== 1 || voice.volume !== 1;
function withoutVoiceRecords(records, keys = Object.keys(records)) {
  const voices = keys.filter(voiceRecordKey);
  if (!voices.length) return records;
  const copy = { ...records };
  for (const key of voices) delete copy[key];
  return copy;
}
const RECORD_ID = /^[A-Za-z0-9_-]{1,160}$/;
const plainRecord = value => value && typeof value === 'object' && !Array.isArray(value);
function pick(record, fields) {
  const result = {};
  for (const key of fields) if (record[key] !== undefined) result[key] = record[key];
  return result;
}
const LINK_TOKEN_HASH = /^[A-Za-z0-9_-]{43}$/;
const LINK_STATUSES = new Set(['connected', 'revoked', 'stale']);
const linkCapabilities = value => Array.isArray(value) && value.length <= 256 &&
  value.every(item => typeof item === 'string' && /^[a-z0-9][a-z0-9-]{0,79}$/.test(item)) && new Set(value).size === value.length;

/** Encrypted workspace sync carries reusable Link authorization, but never its pending dispatch state. */
export function portableAgentLink(value) {
  if (!plainRecord(value) || !RECORD_ID.test(value.id ?? '') || !LINK_TOKEN_HASH.test(value.tokenHash ?? '') ||
      !LINK_STATUSES.has(value.status) || (value.agentId != null && !RECORD_ID.test(value.agentId)) ||
      !validDate(value.connectedAt) || !linkCapabilities(value.capabilities) ||
      !linkCapabilities(value.ownerGrantedCapabilities || value.capabilities) || typeof value.selfManagementEnabled !== 'boolean') return null;
  const source = plainRecord(value.identity) ? value.identity : {};
  const identity = {};
  for (const [key, limit] of [['name', 120], ['framework', 80], ['externalId', 200], ['accountLabel', 120], ['avatar', 20], ['avatarUrl', 1000], ['version', 40]]) {
    if (typeof source[key] === 'string') identity[key] = source[key].slice(0, limit);
  }
  if (!identity.name || !identity.framework) return null;
  if (plainRecord(source.voice)) {
    identity.voice = Object.fromEntries(['name', 'provider', 'externalId'].filter(key => typeof source.voice[key] === 'string')
      .map(key => [key, source.voice[key].slice(0, 200)]));
  }
  const record = {
    id: value.id,
    agentId: value.agentId || null,
    tokenHash: value.tokenHash,
    status: value.status,
    identity,
    capabilities: [...value.capabilities],
    ownerGrantedCapabilities: [...(value.ownerGrantedCapabilities || value.capabilities)],
    selfManagementEnabled: value.selfManagementEnabled,
    trustLevel: value.trustLevel === 'owner' ? 'owner' : 'scoped',
    clientDeviceId: typeof value.clientDeviceId === 'string' ? value.clientDeviceId.slice(0, 160) : '',
    connectedAt: value.connectedAt,
    revokedAt: validDate(value.revokedAt) ? value.revokedAt : null,
    transport: typeof value.transport === 'string' ? value.transport.slice(0, 40) : 'https',
  };
  if (value.purpose === 'profile-return') record.purpose = 'profile-return';
  if (value.status === 'stale') {
    record.staleAt = validDate(value.staleAt) ? value.staleAt : value.connectedAt;
    record.staleReason = typeof value.staleReason === 'string' ? value.staleReason.slice(0, 500) : '';
  }
  return record;
}
// A local profile can restrict a shared Link. Those restrictions are not an
// owner edit. Preserve the shared grants on export only, never for dispatch.
function projectedAgentLink(value) {
  const record = portableAgentLink(value);
  const shared = value?.workspaceLinkGrants;
  if (!shared || record?.status !== 'connected' ||
      !linkCapabilities(shared.ownerGrantedCapabilities) || !linkCapabilities(shared.capabilities) ||
      !sameRecord(record.ownerGrantedCapabilities, shared.localGrants)) return record;
  const local = new Set(shared.localActiveCeiling);
  const active = new Set(record.capabilities);
  const original = new Set(shared.capabilities);
  record.ownerGrantedCapabilities = [...shared.ownerGrantedCapabilities];
  record.capabilities = shared.capabilities.filter(item => !local.has(item) || active.has(item));
  // A saved resume can postdate the active ceiling captured on import.
  for (const item of active) {
    if (!original.has(item) && shared.localGrants.includes(item) && shared.ownerGrantedCapabilities.includes(item)) {
      record.capabilities.push(item);
    }
  }
  return record;
}
export function portableBackupLink(value) {
  const { workspaceLinkGrants, ...link } = value;
  const shared = workspaceLinkGrants && projectedAgentLink(value);
  if (shared) {
    link.capabilities = shared.capabilities;
    link.ownerGrantedCapabilities = shared.ownerGrantedCapabilities;
  }
  return link;
}

// A manual file contains history, never a working pairing. Only encrypted
// account sync can carry a Link verifier. Neither path replays queued work.
export function backupAgentLinks(links, googleWorkspace = false) {
  return (Array.isArray(links) ? links : []).map(portableBackupLink).map(({ tokenHash, nonces, events, continuitySnapshot, ...link }) => {
    const paired = googleWorkspace && !link.restoreLinkSyncPending && typeof tokenHash === 'string' && LINK_TOKEN_HASH.test(tokenHash) && LINK_STATUSES.has(link.status);
    return {
      ...link, ...(paired && { tokenHash }), status: paired ? link.status : 'revoked',
      revokedAt: paired ? link.revokedAt || null : new Date().toISOString(),
      events: [], nonces: [], continuitySnapshot: null,
      pendingEventCount: Array.isArray(events) ? events.filter(item => !item.acknowledgedAt).length : 0
    };
  });
}

export function restoreBackupAgentLinks(links, agents, googleWorkspace = false) {
  const profiles = new Map(agents.map(agent => [agent.id, agent]));
  return backupAgentLinks(links, googleWorkspace).map(link => {
    delete link.pendingEventCount;
    if (!link.tokenHash) {
      link.tokenHash = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
        .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
      link.restoreLinkSyncPending = true;
    }
    link.messages = Array.isArray(link.messages) ? link.messages.slice(-500) : [];
    link.nextSequence = Math.max(1, Number(link.nextSequence) || 1);
    return localizeWorkspaceLink(link, profiles.get(link.agentId));
  });
}

// Only the authenticated local recovery point supplies these credentials.
// A manual import's inactive placeholders are not owner revocations.
export function undoBackupAgentLinks(saved, current) {
  const latest = new Map((current.agentLinks || []).map(link => [link.id, link]));
  const removed = new Set(current.recovery?.disconnectedLinkIds || []);
  const profiles = new Set(saved.agents.map(agent => agent.id));
  return (saved.agentLinks || []).map(link => {
    if (link.status !== 'connected') return link;
    const later = latest.get(link.id);
    if (removed.has(link.id) || !profiles.has(link.agentId) ||
        (later && !later.restoreLinkSyncPending &&
          (later.status !== 'connected' || later.agentId !== link.agentId || later.tokenHash !== link.tokenHash))) {
      return { ...link, status: 'revoked', revokedAt: later?.revokedAt || new Date().toISOString(), nonces: [], events: [] };
    }
    if (!later || later.restoreLinkSyncPending) return link;
    // The same live credential may have accepted requests after the restore.
    const grants = later.ownerGrantedCapabilities ?? later.capabilities ?? [];
    return { ...link, nonces: [...new Set([...(link.nonces || []), ...(later.nonces || [])])],
      nextSequence: Math.max(link.nextSequence || 1, later.nextSequence || 1),
      ownerGrantedCapabilities: (link.ownerGrantedCapabilities ?? link.capabilities ?? []).filter(item => grants.includes(item)),
      capabilities: (link.capabilities || []).filter(item => grants.includes(item) && later.capabilities?.includes(item)),
      selfManagementEnabled: link.selfManagementEnabled === true && later.selfManagementEnabled === true };
  });
}

// Only local execution is clipped. Preserve the owner's shared record separately.
export function localizeWorkspaceLink(value, profile) {
  const { workspaceLinkGrants, ...next } = value;
  if (next.status !== 'connected' || !Array.isArray(next.capabilities)) return next;
  const grants = Array.isArray(next.ownerGrantedCapabilities) ? next.ownerGrantedCapabilities : next.capabilities;
  const local = Array.isArray(profile?.grantedCapabilities) ? grants.filter(item => profile.grantedCapabilities.includes(item)) : grants;
  const ceiling = Array.isArray(profile?.activeCapabilities) ? local.filter(item => profile.activeCapabilities.includes(item)) : local;
  if (ceiling.length < grants.length) {
    next.workspaceLinkGrants = {
      localGrants: [...local], localActiveCeiling: [...ceiling],
      ownerGrantedCapabilities: [...grants], capabilities: next.capabilities.filter(item => grants.includes(item))
    };
  }
  next.ownerGrantedCapabilities = [...local];
  next.capabilities = next.capabilities.filter(item => ceiling.includes(item));
  return next;
}

function portableRoomMessage(message) {
  const portable = pick(message, MESSAGE_FIELDS);
  if (message.role === 'user' && validChatAttachments(message.attachments)) {
    portable.attachments = message.attachments.map(file => pick(file, ['id', 'name', 'mimeType', 'bytes', 'sha256']));
  }
  const creation = message.linkedCreation;
  if (message.role==='agent' && creation && agentFilePath(creation.file) &&
      ['image','video','music'].includes(creation.kind) && typeof creation.title==='string' && creation.title.length<=160 &&
      typeof creation.project==='string' && creation.project.length<=128 && /^memory-[a-f0-9-]{36}$/.test(creation.recordId))
    portable.linkedCreation=pick(creation,['file','kind','title','project','recordId']);
  if (validChatReactions(message.reactions)) portable.reactions = message.reactions;
  if (message.role === 'system' && message.delivery === 'failed') portable.delivery = 'failed';
  return portable;
}
// Compare portable JSON directly. Repeatedly serializing both full histories
// (including every inline photo) can stall a phone during background sync.
function sameRecord(left, right) {
  if (left === right) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
  if (Array.isArray(left)) {
    return Array.isArray(right) && left.length === right.length &&
      left.every((item, i) => sameRecord(item, right[i]));
  }
  if (Array.isArray(right)) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length &&
    keys.every(key => Object.hasOwn(right, key) && sameRecord(left[key], right[key]));
}
const validDate = value => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));

export function workspaceTranscriptDeletes(value) {
  return Array.isArray(value) ? [...new Set(value.map(item => item?.id).filter(id => typeof id === 'string' && RECORD_ID.test(id)))].sort().map(id => ({ id })) : [];
}

function portableLiveTranscript(value) {
  if (!plainRecord(value) || typeof value.id !== 'string' || !RECORD_ID.test(value.id)) return undefined;
  if (value.deleted === true) return { id: value.id, deleted: true };
  const optionalId = id => id == null || (typeof id === 'string' && RECORD_ID.test(id));
  if (typeof value.title !== 'string' || !value.title.trim() || value.title.length > 160 || !validDate(value.createdAt) ||
      !optionalId(value.agentId) || !optionalId(value.roomId) || !Array.isArray(value.entries) || !value.entries.length || value.entries.length > 600) return undefined;
  const entries = [];
  for (const entry of value.entries) {
    if (!plainRecord(entry) || !['user', 'agent', 'system'].includes(entry.role) || !optionalId(entry.agentId) ||
        typeof entry.speaker !== 'string' || entry.speaker.length > 120 || typeof entry.text !== 'string' || !entry.text.trim() ||
        entry.text.length > 12_000 || !validDate(entry.createdAt)) return undefined;
    entries.push({ ...pick(entry, ['role', 'agentId', 'speaker', 'text', 'createdAt']),
      ...(typeof entry.entryId === 'string' && /^[a-f0-9-]{36}$/.test(entry.entryId) ? { entryId: entry.entryId } : {}) });
  }
  return { ...pick(value, ['id', 'title', 'agentId', 'roomId', 'createdAt']), entries };
}

function portableMemoryProject(projectId) {
  if (projectId === null) return { projectId };
  if (typeof projectId !== 'string' || projectId.toLowerCase() === 'owner-notes') return undefined;
  try { return normalizeContextScope({ projectId }); }
  catch { return undefined; }
}

export const validWorkspaceTheme = value => typeof value === 'string' && /^[a-z-]{1,40}$/.test(value);

function portableProvider(provider) {
  if (!provider || provider.local || provider.browser || provider.kind === 'browser-webllm' || provider.invalid) return null;
  let url;
  try { url = new URL(provider.baseUrl); } catch { return null; }
  if (provider.apiStyle === 'grok-oauth' && url.href !== 'https://api.x.ai/v1') return null;
  if (provider.apiStyle === 'huggingface-oauth' && url.href !== 'https://router.huggingface.co/v1') return null;
  if (provider.apiStyle === 'chatgpt-plan' && url.href !== 'https://api.openai.com/v1') return null;
  if (url.protocol !== 'https:' || url.username || url.password || /[?#]/.test(url.href) ||
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || !RECORD_ID.test(provider.id ?? '') ||
      typeof provider.name !== 'string' || !provider.name.trim() || provider.name.length > 80 ||
      !PROVIDER_STYLES.includes(provider.apiStyle) || !Array.isArray(provider.modelIds) || provider.modelIds.length > 300 ||
      provider.modelIds.some(model => typeof model !== 'string' || !model.trim() || model.length > 240)) return null;
  for (const [field, maximum] of [['maxInputTokens', 1_000_000], ['maxOutputTokens', 32_768]]) {
    if (provider[field] !== undefined && (!Number.isSafeInteger(provider[field]) || provider[field] < 1 || provider[field] > maximum)) return null;
  }
  const capabilities = [...new Set((Array.isArray(provider.capabilities) ? provider.capabilities : ['chat'])
    .filter(capability => ['chat', 'image', 'speech', 'realtime'].includes(capability)))];
  const workspaceKey = provider.apiStyle === 'chatgpt-plan' && chatGPTWorkspaceKey(provider);
  return { ...pick(provider, PROVIDER_FIELDS), baseUrl: url.href.replace(/\/$/, ''), capabilities,
    ...globalThis.HexiGridCreationRoutes.savedKinds(provider, provider.modelIds),
    ...(workspaceKey ? { chatGPTWorkspaceKey: workspaceKey } : {}) };
}

function portablePreference(key, value) {
  if (key === 'theme') return validWorkspaceTheme(value) ? value : undefined;
  if (key === 'model-policy') return ['all-models', 'free-only', 'free-and-plans'].includes(value) ? value : undefined;
  if (key === 'assistant-model') {
    return typeof value === 'string' && value.length > 0 && value.length <= 320 && value === value.trim() &&
      !/[\x00-\x1f\x7f-\x9f]/.test(value) && !scanContinuitySecrets(value).length ? value : undefined;
  }
  if (!plainRecord(value) || typeof value.instructions !== 'string' || value.instructions.length > 12_000 ||
      !Array.isArray(value.examples) || value.examples.length > 30) return undefined;
  const examples = [];
  for (const example of value.examples) {
    if (!plainRecord(example) || !['situation', 'avoid', 'prefer'].every(field => typeof example[field] === 'string') ||
        example.situation.length > 160 || example.avoid.length > 1_000 || example.prefer.length > 1_000) return undefined;
    examples.push(pick(example, ['situation', 'avoid', 'prefer']));
  }
  return { enabled: value.enabled !== false, applyToAll: value.applyToAll !== false, instructions: value.instructions,
    examples, updatedAt: validDate(value.updatedAt) ? value.updatedAt : null };
}

function portableWorkspaceGoal(goal, archived = false) {
  if (!plainRecord(goal) || typeof goal.title !== 'string' || !goal.title.trim() || goal.title.length > 240 ||
      !['active', 'paused', 'complete', ...(archived ? ['archived'] : [])].includes(goal.status)) return undefined;
  const entry = { id: typeof goal.id === 'string' && RECORD_ID.test(goal.id) ? goal.id : 'active-goal',
    title: goal.title, status: goal.status, description: typeof goal.description === 'string' ? goal.description.slice(0, 4000) : '' };
  for (const field of ['createdAt', 'updatedAt', 'completedAt']) entry[field] = validDate(goal[field]) ? goal[field] : null;
  if (archived) {
    entry.archivedAt = validDate(goal.archivedAt) ? goal.archivedAt : null;
    if (['active', 'paused'].includes(goal.archivedStatus)) entry.archivedStatus = goal.archivedStatus;
  }
  return entry;
}

function portableWorkspaceGoals(settings) {
  const activeGoal = portableWorkspaceGoal(settings?.activeGoal) || null;
  const goalHistory = (Array.isArray(settings?.goalHistory) ? settings.goalHistory : [])
    .map(goal => portableWorkspaceGoal(goal, true)).filter(Boolean);
  return activeGoal || goalHistory.length ? { activeGoal, goalHistory } : undefined;
}

function portableVoice(value, providers) {
  if (!plainRecord(value)) return undefined;
  const text = (key, max) => typeof value[key] === 'string' ? value[key].trim().slice(0, max) : '';
  const bound = (key, min, max) => Number.isFinite(value[key]) ? Math.max(min, Math.min(max, value[key])) : 1;
  const voiceName = text('voiceName', 200);
  const playback = { rate: bound('rate', .5, 2), pitch: bound('pitch', 0, 2), volume: bound('volume', 0, 1) };
  if (value.engine === 'provider') {
    const providerId = text('providerId', 120);
    const model = text('model', 240);
    const voiceId = text('voiceId', 200);
    if (!model || !voiceId || !RECORD_ID.test(providerId) || !providers.has(providerId)) return undefined;
    return { engine: 'provider', voiceName, providerId, model, voiceId, ...playback };
  }
  if (value.engine === 'agent') return undefined;
  return { engine: 'browser', voiceName, providerId: '', model: '', voiceId: '', ...playback };
}

function portableCodexRoute(value) {
  const { model, modelReasoningEffort = '', codexPoolAccountId = '', codexPoolWorkspaceRef = '' } = value;
  if (typeof model !== 'string' || !/^harness:codex:(?:default|model:[A-Za-z0-9][A-Za-z0-9._:-]{0,119})$/.test(model) ||
      !['', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'].includes(modelReasoningEffort) ||
      typeof codexPoolAccountId !== 'string' || !/^[A-Za-z0-9_-]{0,120}$/.test(codexPoolAccountId) ||
      typeof codexPoolWorkspaceRef !== 'string' || (codexPoolWorkspaceRef &&
        (!codexPoolAccountId || !/^[a-f0-9]{64}$/.test(codexPoolWorkspaceRef)))) return undefined;
  return { model, modelReasoningEffort, codexPoolAccountId, codexPoolWorkspaceRef };
}

function portableProviderRoute(model, providers, effort) {
  const match = typeof model === 'string' && /^provider:([A-Za-z0-9_-]{1,120}):([^\s]{1,240})$/.exec(model);
  const provider = match && providers.get(match[1]);
  if (!provider?.modelIds.includes(match[2])) return undefined;
  return { model, ...(isProviderReasoningRoute(provider) && isProviderReasoningEffort(effort) ? { modelReasoningEffort: effort } : {}) };
}

function portableReplyProgress(value) {
  if (!value || !RECORD_ID.test(value.requestId ?? '') || !RECORD_ID.test(value.ownerMessageId ?? '') || !validDate(value.createdAt) ||
      !['ready', 'running', 'waiting', 'completed', 'cancelled', 'interrupted', 'blocked', 'transferred'].includes(value.status) ||
      !Number.isSafeInteger(value.index) || value.index < 0) return undefined;
  const currentAgentId = value.currentAgentId ?? null;
  if (currentAgentId !== null && !RECORD_ID.test(currentAgentId)) return undefined;
  if (value.controlId !== undefined && (typeof value.controlId !== 'string' || !RECORD_ID.test(value.controlId))) return undefined;
  if (value.controlVersion !== undefined && (!value.controlId || !Number.isSafeInteger(value.controlVersion) || value.controlVersion < 1)) return undefined;
  return { requestId: value.requestId, ownerMessageId: value.ownerMessageId, createdAt: value.createdAt,
    index: value.index, status: value.status, currentAgentId, ...(value.controlId && { controlId: value.controlId }),
    ...(value.controlVersion && { controlVersion: value.controlVersion }),
    ...(value.canTransfer === true && value.controlId && value.controlVersion ? { canTransfer: true } : {}) };
}

function portableReplyStop(value) {
  if (typeof value?.requestId !== 'string' || !RECORD_ID.test(value.requestId) || typeof value.controlId !== 'string' ||
      !RECORD_ID.test(value.controlId) || !validDate(value.requestedAt)) return undefined;
  return { requestId: value.requestId, controlId: value.controlId, requestedAt: value.requestedAt };
}

export function workspaceReplyStopMatches(reply, stop) {
  return Boolean(reply?.controlId && stop && reply.requestId === stop.requestId && reply.controlId === stop.controlId &&
    ['ready', 'running', 'waiting', 'interrupted'].includes(reply.status));
}

export function queueWorkspaceReplyStop(room, requestId, controlId, requestedAt) {
  const stop = portableReplyStop({ requestId, controlId, requestedAt });
  const progress = room?.syncedReplyProgress;
  if (!stop || !room || room.archived || !workspaceReplyStopMatches(progress, stop) || progress.status === 'interrupted' ||
      !room.messages.some(message => message.id === progress.ownerMessageId && message.role === 'user')) {
    throw Object.assign(new Error('That synced reply is no longer available to stop.'), { status: 409 });
  }
  if (!workspaceReplyStopMatches(progress, room.syncedReplyStop)) room.syncedReplyStop = stop;
  return room.syncedReplyStop;
}

function latestReplyProgress(left, right) {
  if (!left || !right) return left ?? right;
  if (left.requestId !== right.requestId) return Date.parse(left.createdAt) >= Date.parse(right.createdAt) ? left : right;
  if ((left.controlVersion ?? 0) !== (right.controlVersion ?? 0)) return (left.controlVersion ?? 0) > (right.controlVersion ?? 0) ? left : right;
  const active = item => ['ready', 'running', 'waiting'].includes(item.status);
  if (active(left) !== active(right)) return active(left) ? right : left;
  if (left.index !== right.index) return left.index > right.index ? left : right;
  return left.status === 'ready' ? right : left;
}

const expandedRecord = key => key.startsWith('provider:') ||
  (key.startsWith('preference:') && Object.hasOwn(PREFERENCE_FIELDS, key.slice('preference:'.length)));

/** Stable, portable records. Active dispatch state, grants and attachments stay in their existing stores. */
export function projectGoogleWorkspaceRecords(workspace, { folderActionForReview } = {}) {
  const records = {};
  const add = (key, record) => { records[key] = record; };
  for (const room of workspace.rooms || []) {
    add(`chat:${room.id}`, { ...pick(room, CHAT_FIELDS), archived: room.archived === true, description: room.description || '', agentIds: room.agentIds || [] });
    const localReply = portableReplyProgress(room.replyChain);
    const syncedReply = portableReplyProgress(room.syncedReplyProgress);
    const reply = localReply && localReply.requestId === syncedReply?.requestId &&
      (localReply.controlVersion || 0) >= (syncedReply.controlVersion || 0) ? localReply : latestReplyProgress(localReply, syncedReply);
    if (reply) add(`reply-progress:${room.id}`, reply);
    const stop = portableReplyStop(room.syncedReplyStop);
    if (stop) add(`reply-stop:${room.id}`, stop);
    const request = portableReplyTransferRequest(room.syncedReplyTransferRequest);
    if (request) add(`reply-transfer-request:${room.id}`, request);
    const transfer = portableReplyTransfer(room.syncedReplyTransfer);
    if (transfer) add(`reply-transfer:${room.id}`, transfer);
    for (const [agentId, mode] of Object.entries(room.agentWorkModes || {})) {
      if (RECORD_ID.test(agentId) && isChatWorkMode(mode)) add(`work-mode:${room.id}:${agentId}`, { mode });
    }
    if (isChatWorkMode(room.workMode)) add(`work-mode:${room.id}`, { mode: room.workMode });
    const roomProject = portableMemoryProject(room.memoryProjectId);
    if (roomProject) add(`scope:${room.id}`, roomProject);
    for (const message of room.messages || []) {
      if (['user', 'agent', 'system'].includes(message.role) && typeof message.content === 'string' && message.linkedTurn?.status !== 'queued') {
        const origin = typeof message.workspaceOriginRoomId === 'string' && RECORD_ID.test(message.workspaceOriginRoomId)
          ? message.workspaceOriginRoomId : room.id;
        const portable = portableRoomMessage(message);
        if (origin !== room.id) portable.movedToRoomId = room.id;
        add(`message:${origin}:${message.id}`, portable);
        if (message.role === 'system' && origin === room.id) {
          const reviewKey = `folder-review:${room.id}:${message.id}`;
          const review = localFolderReview(message, folderActionForReview?.(message.chatApproval?.id)) || portableFolderReview(workspace.syncedFolderReviews?.[reviewKey]);
          if (review && review.agentId === message.agentId) {
            add(reviewKey, review);
            const decisionKey = `folder-decision:${room.id}:${message.id}`;
            const decision = portableFolderDecision(workspace.syncedFolderDecisions?.[decisionKey]);
            if (sameFolderRequest(review, decision?.reviewed) && !settledFolderEdit(review, decision)) add(decisionKey, decision);
          }
        }
        const messageProject = message.role === 'user' && portableMemoryProject(message.memoryProjectId);
        if (messageProject?.projectId) add(`scope:${origin}:${message.id}`, messageProject);
      }
    }
  }
  for (const memory of workspace.memories || []) add(`note:${memory.id}`, pick(memory, NOTE_FIELDS));
  for (const transcript of workspace.liveTranscripts || []) {
    const portable = portableLiveTranscript(transcript);
    if (portable) add(`transcript:${portable.id}`, portable);
  }
  for (const { id } of workspaceTranscriptDeletes(workspace.deletedLiveTranscripts)) add(`transcript:${id}`, { id, deleted: true });
  const label = workspace.settings?.owner?.displayName;
  if (typeof label === 'string') add('preference:display-name', label);
  const ownerPhoto = profilePhotoRecord(workspace.settings?.owner);
  if (ownerPhoto) add('profile-photo:owner', ownerPhoto);
  for (const [key, field] of Object.entries(PREFERENCE_FIELDS)) {
    const value = portablePreference(key, workspace.settings?.[field]);
    if (value !== undefined) add(`preference:${key}`, value);
  }
  const goals = portableWorkspaceGoals(workspace.settings);
  if (goals) add(WORKSPACE_GOALS, goals);
  for (const item of validateNeuralMapTypes(currentNeuralMapTypes(workspace.settings).types)) {
    add(`map-type:${item.id}`, item);
  }
  const portableProviders = new Map();
  const nativeIlanders = new Set((workspace.agentLinks || []).filter(isNativeWakeLink).map(link => link.agentId));
  for (const provider of workspace.providers || []) {
    const definition = portableProvider(provider);
    if (definition) {
      add(`provider:${definition.id}`, definition);
      portableProviders.set(definition.id, definition);
    }
  }
  for (const agent of workspace.agents || []) {
    if (!RECORD_ID.test(agent.id ?? '')) continue;
    const photo = profilePhotoRecord(agent);
    if (photo) add(`agent-photo:${agent.id}`, photo);
    const wake = nativeIlanders.has(agent.id) && portableWakeEmail(agent);
    if (wake) add(`agent-wake-email:${agent.id}`, wake);
    const voice = portableVoice(agent.voiceProfile, portableProviders);
    if (voice) add(`voice:${agent.id}`, voice);
    const codexRoute = agent.transport === 'local-opencode' && portableCodexRoute(agent);
    if (codexRoute) add(`codex-route:${agent.id}`, codexRoute);
    const providerRoute = ['browser', 'local-opencode'].includes(agent.transport) && portableProviderRoute(agent.model, portableProviders, agent.modelReasoningEffort);
    if (providerRoute) add(`provider-route:${agent.id}`, providerRoute);
  }
  for (const link of workspace.agentLinks || []) {
    if (link?.restoreLinkSyncPending === true) continue;
    const portable = projectedAgentLink(link);
    if (portable) add(`agent-link:${portable.id}`, portable);
  }
  for (const skill of workspace.agentSkills || []) {
    const record = normalizeAgentSkill(skill);
    add(`agent-skill:${record.id}`, record);
  }
  for (const item of restoredLinkedAgentMedia(workspace)) add(`linked-media:${item.id}`, item);
  for (const [lineageId, history] of workspace.datedMemoryHistories || []) if (history.length) add(`dated-memory:${lineageId}`, history);
  const attachments = projectWorkspaceAgentFiles(workspace, workspace.agentFiles);
  for (const item of restoredWorkspaceDocuments(workspace)) {
    // A linked project's HTML or script is immutable at this digest. Sending it
    // as a second, editable document could overwrite the verified original.
    if (Object.hasOwn(attachments, 'agent-file:' + item.path)) continue;
    const document = workspaceDocument(item?.path, item?.content);
    if (document) add(workspaceDocumentKey(document.path), document);
  }
  return Object.assign(records, projectWorkspaceMedia(workspace, workspace.mediaFiles),
    attachments, projectDimensionFiles(workspace, workspace.dimensionFiles));
}

// These agents already have a device-specific connection that is absent
// from the portable records. Its absence is neither a reset nor an empty slot.
export function deviceModelAgentIds(agents, records) {
  return agents.filter(agent => (agent.model || !['browser', 'local-opencode'].includes(agent.transport)) &&
    !Object.hasOwn(records, 'provider-route:' + agent.id) && !Object.hasOwn(records, 'codex-route:' + agent.id))
    .map(agent => agent.id);
}

export async function projectGoogleWorkspaceBackupRecords(snapshot, readEvents) {
  let portable = snapshot;
  if (snapshot.memoryFacts?.length) {
    const { prepareLocalFactsForDatedBackup } = await import('./local-memory-facts.mjs');
    portable = { ...snapshot, privateFiles: await prepareLocalFactsForDatedBackup(snapshot.privateFiles, snapshot.memoryFacts) };
  }
  return projectGoogleWorkspaceRecords({ ...portable, datedMemoryHistories: await datedMemoryBackupHistories(portable, readEvents) });
}

/** Merge by stable record ID without guessing which device’s concurrent edit is newer. */
export function mergeGoogleWorkspaceRecords({ base, local, remote }) {
  const records = {};
  const conflicts = [];
  let removedPlans;
  function planRemoved(model) {
    removedPlans ??= Object.keys(base).filter(key => key.startsWith('provider:') &&
      base[key].apiStyle === 'chatgpt-plan' && (!Object.hasOwn(local, key) || !Object.hasOwn(remote, key)));
    return removedPlans.some(key => model?.startsWith(`${key}:`));
  }
  const keys = Object.keys(base);
  for (const key of Object.keys(local)) if (!Object.hasOwn(base, key)) keys.push(key);
  if (remote !== base) for (const key of Object.keys(remote)) {
    if (!Object.hasOwn(base, key) && !Object.hasOwn(local, key)) keys.push(key);
  }
  for (const key of keys) {
    const before = Object.hasOwn(base, key) ? base[key] : undefined;
    const here = Object.hasOwn(local, key) ? local[key] : undefined;
    const there = Object.hasOwn(remote, key) ? remote[key] : undefined;
    const alternative = alternativeAgentRoute(key);
    let merged = here;
    if (datedMemoryRecordKey(key) && !sameRecord(here, there)) {
      const localHistory = here || [], remoteHistory = there || [], prior = before || [];
      const bothExtendBase = datedMemoryHistoryExtends(prior, localHistory) && datedMemoryHistoryExtends(prior, remoteHistory);
      if (bothExtendBase && datedMemoryHistoryExtends(localHistory, remoteHistory)) merged = there;
      else if (!bothExtendBase || !datedMemoryHistoryExtends(remoteHistory, localHistory)) {
        conflicts.push({ key, local: here ?? null, remote: there ?? null });
      }
    }
    else if (skillRecordKey(key) || photoRecordKey(key) || wakeEmailRecordKey(key) || mapTypeRecordKey(key) ||
        agentFileRecordKey(key) || linkedMediaRecordKey(key) || dimensionFileRecordKey(key)) {
      // Only explicit removal takes effect when older versions omitted this record.
      if (here === undefined || there === undefined) merged = here ?? there;
      else if (sameRecord(here, before)) merged = there;
      else if (!sameRecord(here, there) && !sameRecord(there, before)) conflicts.push({ key, local: here, remote: there });
    }
    else if (mediaRecordKey(key) && sameRecord(here, before)) merged = there;
    else if (replyProgressRecordKey(key)) {
      if (sameRecord(here, before)) merged = there ?? here;
      else if (sameRecord(there, before)) merged = here ?? there;
      else merged = latestReplyProgress(portableReplyProgress(here), portableReplyProgress(there));
    }
    else if (replyStopRecordKey(key)) {
      if (!there || sameRecord(there, before)) merged = here ?? there;
      else if (!here || sameRecord(here, before)) merged = there;
      else merged = Date.parse(here.requestedAt) >= Date.parse(there.requestedAt) ? here : there;
    }
    else if (transferRequestKey(key)) {
      if (!here || !there) merged = here ?? there;
      else if (here.requestId === there.requestId && here.controlVersion === there.controlVersion) {
        const first = Date.parse(here.requestedAt) - Date.parse(there.requestedAt);
        if (Math.abs(first) >= replyTransferExpiryMs) merged = first > 0 ? here : there;
        else merged = first < 0 || (first === 0 && here.transferId < there.transferId) ? here : there;
      } else merged = sameRecord(here, before) ? there : sameRecord(there, before) ? here :
        Date.parse(here.requestedAt) >= Date.parse(there.requestedAt) ? here : there;
    }
    else if (transferRecordKey(key)) {
      if (!here || !there) merged = here ?? there;
      else if (sameRecord(here, there) || sameRecord(there, before)) merged = here;
      else if (sameRecord(here, before)) merged = there;
      else conflicts.push({ key, local: here, remote: there });
    }
    else if (agentLinkRecordKey(key)) {
      const localLink = here === undefined ? null : portableAgentLink(here);
      const remoteLink = there === undefined ? null : portableAgentLink(there);
      const baseLink = before === undefined ? null : portableAgentLink(before);
      if (here !== undefined && !localLink || there !== undefined && !remoteLink || before !== undefined && !baseLink) {
        conflicts.push({ key, local: here ?? null, remote: there ?? null });
      } else if (sameRecord(here, there)) merged = here;
      else if (here === undefined || there === undefined) {
        if (before === undefined) merged = here ?? there;
        else {
          // A deliberate removal is terminal for this connection ID.
          merged = undefined;
        }
      } else if (sameRecord(here, before)) merged = there;
      else if (sameRecord(there, before)) merged = here;
      else if (localLink.status !== 'connected' && remoteLink.status === 'connected') merged = here;
      else if (remoteLink.status !== 'connected' && localLink.status === 'connected') merged = there;
      else if (localLink.status === 'revoked' && remoteLink.status === 'stale') merged = here;
      else if (remoteLink.status === 'revoked' && localLink.status === 'stale') merged = there;
      else conflicts.push({ key, local: here, remote: there });
    }
    else if (folderReviewRecordKey(key) && isEditReview(here) && sameFolderRequest(here, there) &&
        (here.status === 'pending') !== (there.status === 'pending')) merged = here.status === 'pending' ? there : here;
    else if (folderDecisionRecordKey(key) && [here, there, before].filter(Boolean).every(decision =>
        settledFolderEdit(local[folderReviewForDecision(key)], decision) || settledFolderEdit(remote[folderReviewForDecision(key)], decision))) merged = undefined;
    else if (folderDecisionRecordKey(key) && here && there && folderDecisionMatches(here.reviewed, there)) {
      if (here.decision !== there.decision) merged = here.decision === 'deny' ? here : there;
      else merged = Date.parse(here.requestedAt) <= Date.parse(there.requestedAt) ? here : there;
    }
    else if (projectRecordKey(key) && (here === undefined || there === undefined)) merged = here ?? there;
    else if (key.startsWith('provider:') && before?.apiStyle === 'chatgpt-plan' &&
        (here === undefined || there === undefined) && (here === undefined || sameRecord(here, before)) &&
        (there === undefined || sameRecord(there, before))) merged = undefined;
    else if (providerRouteRecordKey(key) && before &&
        (here === undefined || there === undefined) &&
        [here, there].every(route => route === undefined || sameRecord(route, before)) &&
        planRemoved(before.model)) merged = undefined;
    else if (alternative && before !== undefined && ((here === undefined && Object.hasOwn(local, alternative) && (there === undefined || sameRecord(there, before))) ||
        (there === undefined && Object.hasOwn(remote, alternative) && (here === undefined || sameRecord(here, before))))) merged = undefined;
    else if ((alternative || transcriptRecordKey(key) || chatModeRecordKey(key) || key === ASSISTANT_MODEL_RECORD) &&
        (here === undefined || there === undefined)) merged = here ?? there ?? before;
    else if (voiceRecordKey(key) && here === undefined) merged = there ?? before;
    else if (hasLegacyBase(key) && there === undefined) merged = here ?? before;
    else if (here === undefined && key === 'preference:theme') merged = there;
    else if (isWorkspaceDocumentKey(key) && ((before !== undefined && here === undefined) || (before !== undefined && there === undefined))) {
      if (here !== undefined || there !== undefined) conflicts.push({ key, local: here ?? null, remote: there ?? null });
    }
    else if (there === before || sameRecord(here, there) || sameRecord(there, before)) merged = here;
    else if (sameRecord(here, before) && there !== undefined) merged = there;
    else if (key.startsWith('chat:')) {
      const chat = mergeChatText(key, before, here, there);
      if (chat) merged = chat;
      else conflicts.push({ key, local: here ?? null, remote: there ?? null });
    }
    else conflicts.push({ key, local: here ?? null, remote: there ?? null });
    if (merged !== undefined) Object.defineProperty(records, key, { value: merged, enumerable: true, writable: true, configurable: true });
  }
  return { records, conflicts };
}

export function googleWorkspaceRecordChanges(from, to) {
  const changes = [];
  for (const key of Object.keys(from)) {
    const before = from[key];
    const after = Object.hasOwn(to, key) ? to[key] : null;
    if (!sameRecord(before, after)) changes.push({ key, before, after });
  }
  for (const key of Object.keys(to)) {
    if (!Object.hasOwn(from, key) && to[key] !== null) changes.push({ key, before: null, after: to[key] });
  }
  return changes;
}

const LEGACY_RECORD_BACKUP = 'google-workspace-records';
const PREFERENCES_RECORD_BACKUP = 'google-workspace-records-v2';
const DOCUMENT_RECORD_BACKUP = 'google-workspace-records-v3';
const RECORD_BACKUP = 'google-workspace-records-v4';
const GOAL_RECORD_BACKUP = 'google-workspace-records-v5';
const VOICE_RECORD_BACKUP = 'google-workspace-records-v6';
const PROJECT_RECORD_BACKUP = 'google-workspace-records-v7';
const CODEX_ROUTE_RECORD_BACKUP = 'google-workspace-records-v8';
const DATED_MEMORY_RECORD_BACKUP = 'google-workspace-records-v9';
const ASSISTANT_MODEL_RECORD_BACKUP = 'google-workspace-records-v10';
const MESSAGE_MOVE_RECORD_BACKUP = 'google-workspace-records-v11';
const TRANSCRIPT_RECORD_BACKUP = 'google-workspace-records-v12';
const CHAT_MODE_RECORD_BACKUP = 'google-workspace-records-v13';
const PROVIDER_ROUTE_RECORD_BACKUP = 'google-workspace-records-v14';
const REPLY_PROGRESS_RECORD_BACKUP = 'google-workspace-records-v15';
const REPLY_STOP_RECORD_BACKUP = 'google-workspace-records-v16';
const FOLDER_REVIEW_RECORD_BACKUP = 'google-workspace-records-v17';
const REPLY_TRANSFER_RECORD_BACKUP = 'google-workspace-records-v18';
const DISCUSSION_TRANSFER_RECORD_BACKUP = 'google-workspace-records-v19';
const HF_OAUTH_RECORD_BACKUP = 'google-workspace-records-v20';
const PROVIDER_EFFORT_RECORD_BACKUP = 'google-workspace-records-v21';
const FOLDER_EDIT_RECORD_BACKUP = 'google-workspace-records-v22';
const AGENT_LINK_RECORD_BACKUP = 'google-workspace-records-v23';
const PROFILE_CONTENT_RECORD_BACKUP = 'google-workspace-records-v24';
const WAKE_EMAIL_RECORD_BACKUP = 'google-workspace-records-v25';
const MAP_TYPE_RECORD_BACKUP = 'google-workspace-records-v26';
const AGENT_FILE_RECORD_BACKUP = 'google-workspace-records-v27';
const LIBRARY_RECORD_BACKUP = 'google-workspace-records-v28';
const libraryRecordKey = key => linkedMediaRecordKey(key) || dimensionFileRecordKey(key) ||
  (isWorkspaceDocumentKey(key) && key.endsWith('.gltf'));

// Older revisions inherit whole groups from the encrypted root. Index those
// groups in one pass without allocating a [key, value] pair for every message.
function revisionGroups(records, keys) {
  const routes = {}, providerRoutes = {}, memories = {}, transcripts = {}, chatModes = {}, library = {};
  for (const key of keys) {
    if (key.startsWith('message:')) continue;
    if (codexRouteRecordKey(key)) routes[key] = records[key];
    else if (providerRouteRecordKey(key)) providerRoutes[key] = records[key];
    else if (datedMemoryRecordKey(key)) memories[key] = records[key];
    else if (transcriptRecordKey(key)) transcripts[key] = records[key];
    else if (chatModeRecordKey(key)) chatModes[key] = records[key];
    else if (libraryRecordKey(key)) library[key] = records[key];
  }
  return { routes, providerRoutes, memories, transcripts, chatModes, library };
}

export const workspaceMediaPurpose = 'google-workspace-media';
const hasCompleteWorkspaceRecords = purpose => [RECORD_BACKUP, GOAL_RECORD_BACKUP, VOICE_RECORD_BACKUP, PROJECT_RECORD_BACKUP,
  CODEX_ROUTE_RECORD_BACKUP, DATED_MEMORY_RECORD_BACKUP, ASSISTANT_MODEL_RECORD_BACKUP, MESSAGE_MOVE_RECORD_BACKUP,
  TRANSCRIPT_RECORD_BACKUP, CHAT_MODE_RECORD_BACKUP, PROVIDER_ROUTE_RECORD_BACKUP, REPLY_PROGRESS_RECORD_BACKUP,
  REPLY_STOP_RECORD_BACKUP, FOLDER_REVIEW_RECORD_BACKUP, REPLY_TRANSFER_RECORD_BACKUP, DISCUSSION_TRANSFER_RECORD_BACKUP, HF_OAUTH_RECORD_BACKUP, PROVIDER_EFFORT_RECORD_BACKUP, FOLDER_EDIT_RECORD_BACKUP, AGENT_LINK_RECORD_BACKUP, PROFILE_CONTENT_RECORD_BACKUP, WAKE_EMAIL_RECORD_BACKUP, MAP_TYPE_RECORD_BACKUP, AGENT_FILE_RECORD_BACKUP, LIBRARY_RECORD_BACKUP].includes(purpose);
export const isGoogleWorkspaceRecordPurpose = value => hasCompleteWorkspaceRecords(value) ||
  [DOCUMENT_RECORD_BACKUP, PREFERENCES_RECORD_BACKUP, LEGACY_RECORD_BACKUP].includes(value);

export async function sealGoogleWorkspaceRecords({ subject, baseFileId, records, blobs }, key, crypto = globalThis.HexiGridBrowserCrypto) {
  if (!validGoogleWorkspaceFileId(baseFileId) || !plainRecord(records)) throw new Error('Invalid workspace record revision.');
  const keys = Object.keys(records);
  const purpose = keys.some(libraryRecordKey) ? LIBRARY_RECORD_BACKUP
    : keys.some(agentFileRecordKey) ? AGENT_FILE_RECORD_BACKUP
    : keys.some(mapTypeRecordKey) ? MAP_TYPE_RECORD_BACKUP
    : keys.some(wakeEmailRecordKey) ? WAKE_EMAIL_RECORD_BACKUP
    : keys.some(key => skillRecordKey(key) || photoRecordKey(key)) ? PROFILE_CONTENT_RECORD_BACKUP
    : keys.some(agentLinkRecordKey) ? AGENT_LINK_RECORD_BACKUP
    : keys.some(key =>
      folderReviewRecordKey(key) && ['write', 'replace'].includes(records[key]?.operation) ||
      folderDecisionRecordKey(key) && ['write', 'replace'].includes(records[key]?.reviewed?.operation)) ? FOLDER_EDIT_RECORD_BACKUP
    : keys.some(key => providerRouteRecordKey(key) && records[key]?.modelReasoningEffort) ? PROVIDER_EFFORT_RECORD_BACKUP
    : keys.some(key => key.startsWith('provider:') && records[key]?.apiStyle === 'huggingface-oauth') ? HF_OAUTH_RECORD_BACKUP
    : keys.some(key => transferRecordKey(key) && records[key]?.discussion) ? DISCUSSION_TRANSFER_RECORD_BACKUP
    : keys.some(key =>
      transferRequestKey(key) || transferRecordKey(key) || (replyProgressRecordKey(key) && (records[key]?.canTransfer || records[key]?.status === 'transferred'))) ? REPLY_TRANSFER_RECORD_BACKUP
    : keys.some(key => folderReviewRecordKey(key) || folderDecisionRecordKey(key)) ? FOLDER_REVIEW_RECORD_BACKUP
    : keys.some(replyStopRecordKey) ? REPLY_STOP_RECORD_BACKUP
    : keys.some(replyProgressRecordKey) ? REPLY_PROGRESS_RECORD_BACKUP
    : keys.some(providerRouteRecordKey) ? PROVIDER_ROUTE_RECORD_BACKUP
    : keys.some(chatModeRecordKey) ? CHAT_MODE_RECORD_BACKUP
    : keys.some(transcriptRecordKey) ? TRANSCRIPT_RECORD_BACKUP
    : keys.some(key => key.startsWith('message:') && records[key]?.movedToRoomId) ? MESSAGE_MOVE_RECORD_BACKUP
    : Object.hasOwn(records, ASSISTANT_MODEL_RECORD) ? ASSISTANT_MODEL_RECORD_BACKUP
    : keys.some(datedMemoryRecordKey) ? DATED_MEMORY_RECORD_BACKUP
    : keys.some(codexRouteRecordKey) ? CODEX_ROUTE_RECORD_BACKUP
    : keys.some(projectRecordKey) ? PROJECT_RECORD_BACKUP
    : keys.some(voiceRecordKey) ? VOICE_RECORD_BACKUP
    : Object.hasOwn(records, WORKSPACE_GOALS) ? GOAL_RECORD_BACKUP : RECORD_BACKUP;
  const envelope = await crypto.encryptWithPassphrase({ subject, baseFileId, records, ...(blobs && Object.keys(blobs).length ? { blobs } : {}) }, key, purpose);
  if (envelope.ciphertext?.length > 64 * 1024 * 1024) throw new Error('The encrypted workspace revision is too large. Your local records were kept.');
  return envelope;
}

export async function openGoogleWorkspaceRecords({ subject, envelope }, key, crypto = globalThis.HexiGridBrowserCrypto) {
  if (!isGoogleWorkspaceRecordPurpose(envelope?.purpose) && /^google-workspace-records-v\d+$/.test(envelope?.purpose)) {
    throw new Error('Update HexiGrid on this device to sync this workspace. Your local data was kept.');
  }
  if (!isGoogleWorkspaceRecordPurpose(envelope?.purpose) || envelope.iterations !== crypto.ITERATIONS ||
      typeof envelope.ciphertext !== 'string' || envelope.ciphertext.length > 64 * 1024 * 1024) {
    throw new Error('Invalid encrypted workspace record revision.');
  }
  const records = await crypto.decryptWithPassphrase(envelope, key, envelope.purpose);
  if (records?.subject !== subject || !validGoogleWorkspaceFileId(records.baseFileId) || !plainRecord(records.records)) {
    throw new Error('This record revision does not belong to the signed-in workspace.');
  }
  return records;
}

// Share the same decision in full sync and partial sync. Distinct edits to a
// chat title and description need no choice. Membership and archiving still do.
function mergeChatText(key, original, device, remote) {
  const id = key.slice(5);
  if (!RECORD_ID.test(id) || ![original, device, remote].every(chat =>
    plainRecord(chat) && chat.id === id && typeof chat.name === 'string' && chat.name.length <= 1_000 &&
    typeof chat.description === 'string' && chat.description.length <= 40_000 &&
    typeof chat.archived === 'boolean' && validDate(chat.createdAt) &&
    Array.isArray(chat.agentIds) && chat.agentIds.every(value => typeof value === 'string' && RECORD_ID.test(value)) &&
    Object.keys(chat).every(field => CHAT_FIELDS.includes(field)) &&
    sameRecord({ ...chat, name: original.name, description: original.description }, original))) return;
  const merged = { ...remote };
  for (const field of ['name', 'description']) {
    if (device[field] === original[field]) continue;
    if (remote[field] !== original[field] && device[field] !== remote[field]) return;
    merged[field] = device[field];
  }
  return merged;
}

// During a blocked full sync, only exchange text on existing, otherwise unchanged
// chats. Advancing the shared checkpoint would acknowledge unrelated edits.
export async function synchronizeGoogleChatEdits({ local, cloud }) {
  const { records: here, fileId, documentsReady, mediaReady } = await local.read();
  if (!validGoogleWorkspaceFileId(fileId) || documentsReady !== true || mediaReady !== true ||
      !plainRecord(here)) return { status: 'deferred' };
  const head = await cloud.head();
  if (!validGoogleWorkspaceFileId(head?.fileId) || head.migrateDocuments || !plainRecord(head.records)) {
    return { status: 'deferred' };
  }
  const base = fileId === head.fileId ? head.records : await cloud.read(fileId);
  if (!plainRecord(base)) return { status: 'deferred' };
  let records;
  const changes = [];
  for (const key of Object.keys(base)) {
    if (!key.startsWith('chat:')) continue;
    const device = here[key], remote = head.records[key];
    const merged = mergeChatText(key, base[key], device, remote);
    if (!merged) continue;
    if (!sameRecord(merged, remote)) {
      records ??= { ...head.records };
      records[key] = merged;
    }
    if (!sameRecord(merged, device)) changes.push({ key, before: device, after: merged });
  }
  if (!records && !changes.length) return { status: 'deferred' };
  if (records) await cloud.publish(head, records, () => {
    throw new Error('Chat edits cannot upload missing workspace attachments.');
  });
  if (changes.length) await local.commit({ expectedFileId: fileId, fileId, changes });
  return { status: 'partial', applied: changes.length, published: Boolean(records) };
}

/** Only advance the local base after both the cloud publication and the guarded local write succeed. */
export async function synchronizeGoogleWorkspaceRecords({ local, cloud, review }) {
  const [{ records: projected, fileId, documentsReady, mediaReady, datedMemoryLineages, uninitializedMemoryLineages,
    pendingAgentLinkIds, agentLineages, deferredLinkIds, deviceModelIds }, head] = await Promise.all([local.read(), cloud.head()]);
  const headKeys = Object.keys(head.records);
  const projectedKeys = Object.keys(projected);
  const sharesVoices = headKeys.some(voiceRecordKey) ||
    projectedKeys.some(key => voiceRecordKey(key) && selectedVoice(projected[key]));
  const here = sharesVoices ? projected : withoutVoiceRecords(projected, projectedKeys);
  const hereKeys = here === projected ? projectedKeys : Object.keys(here);
  if (fileId && fileId === head.fileId && documentsReady !== false && mediaReady !== false && !head.migrateDocuments &&
      hereKeys.length === headKeys.length && hereKeys.every(key => Object.hasOwn(head.records, key) &&
        sameRecord(here[key], head.records[key]))) return { status: 'in-sync' };
  let base = !fileId || fileId === head.baseFileId ? await cloud.read(head.baseFileId)
    : fileId === head.fileId ? head.records : await cloud.read(fileId);
  if (!plainRecord(base)) throw new Error('The previous workspace revision could not be opened. Your local edits were kept.');
  if (!sharesVoices && base !== head.records) base = withoutVoiceRecords(base);
  const missingBases = base === head.records ? [] : hereKeys.filter(key => hasLegacyBase(key) && !Object.hasOwn(base, key) &&
    Object.hasOwn(head.records, key) && !sameRecord(here[key], head.records[key]));
  if (missingBases.length) {
    const root = await cloud.read(head.baseFileId);
    base = { ...base, ...Object.fromEntries(missingBases.filter(key => root?.[key]).map(key => [key, root[key]])) };
  }
  // A restored placeholder has no authoritative credential. Keep its base in
  // the merge so a missing local record cannot publish a cloud deletion.
  const pendingLinks = new Set([...(pendingAgentLinkIds || []), ...(deferredLinkIds || [])].map(id => `agent-link:${id}`));
  let current = here;
  if (!fileId) current = { ...base, ...here };
  else if (documentsReady === false || mediaReady === false || pendingLinks.size) {
    const candidates = documentsReady === false || mediaReady === false ? Object.keys(base) : pendingLinks;
    for (const key of candidates) {
      if (Object.hasOwn(here, key) || !Object.hasOwn(base, key)) continue;
      if (!(documentsReady === false && isWorkspaceDocumentKey(key)) &&
          !(mediaReady === false && mediaRecordKey(key)) && !pendingLinks.has(key)) continue;
      if (current === here) current = { ...here };
      current[key] = base[key];
    }
  }
  // Keep the remote choice intact across repeated syncs without applying it
  // over this device's Link or local model. Never upload device-only settings.
  const keptModels = new Set();
  for (const id of deviceModelIds || []) {
    const routes = ['provider-route:' + id, 'codex-route:' + id];
    if (routes.some(key => Object.hasOwn(here, key))) continue;
    for (const key of routes) {
      if (!Object.hasOwn(current, key) && !Object.hasOwn(head.records, key)) continue;
      if (current === here) current = { ...here };
      if (Object.hasOwn(head.records, key)) {
        current[key] = head.records[key];
        keptModels.add(key);
      } else delete current[key];
    }
  }
  // Profiles and records arrive independently. A device can already be at the
  // latest Drive revision when it first acquires the matching profile. Only
  // bootstrap histories with no local logs. Erasure leaves an empty dated log.
  const profiles = Array.isArray(agentLineages) ? new Map(agentLineages) : null;
  if (profiles && uninitializedMemoryLineages?.length) {
    const owners = new Map();
    for (const [agentId, lineage] of profiles) {
      if (lineage) owners.set(lineage, owners.has(lineage) ? null : agentId);
    }
    for (const lineage of uninitializedMemoryLineages) {
      const key = 'dated-memory:' + lineage;
      const agentId = owners.get(lineage);
      const history = head.records[key];
      if (!agentId || !datedMemoryRecordKey(key) || Object.hasOwn(here, key) ||
          !Array.isArray(history) || !history.length || !Array.isArray(base[key]) ||
          !history.some(event => event?.agentId === agentId) ||
          history.some(event => event?.agentId && event.agentId !== agentId) ||
          !datedMemoryHistoryExtends(base[key], history)) continue;
      if (current === here) current = { ...here };
      current[key] = base[key];
    }
  }
  const { records, conflicts } = mergeGoogleWorkspaceRecords({ base, local: current, remote: head.records });
  const historyConflicts = new Set(conflicts.filter(({ key }) => datedMemoryRecordKey(key)).map(({ key }) => key));
  const waitingHistories = new Set();
  if (Array.isArray(datedMemoryLineages)) {
    const owned = new Set(datedMemoryLineages.map(lineageId => `dated-memory:${lineageId}`));
    const fresh = Array.isArray(uninitializedMemoryLineages) &&
      new Set(uninitializedMemoryLineages.map(id => 'dated-memory:' + id));
    for (const key of headKeys) if (datedMemoryRecordKey(key)) {
      if (!owned.has(key)) {
        waitingHistories.add(key);
        historyConflicts.add(key);
      } else if (fresh && !fresh.has(key) && !Object.hasOwn(here, key)) {
        // An empty log records an erasure even on first sync or after a
        // checkpoint reset. Never repopulate it from the Drive baseline.
        historyConflicts.add(key);
      }
    }
  }
  const recordConflicts = conflicts.filter(({ key }) => !historyConflicts.has(key));
  if (recordConflicts.length) {
    const selected = review && await review(recordConflicts);
    if (!selected || recordConflicts.some(({ key, local, remote }) => !(selected.get(key) === 'local' ? local : selected.get(key) === 'remote' ? remote : null))) {
      return { status: 'conflict', conflicts: recordConflicts };
    }
    for (const conflict of recordConflicts) records[conflict.key] = conflict[selected.get(conflict.key)];
  }
  for (const key of historyConflicts) {
    if (Object.hasOwn(head.records, key)) records[key] = head.records[key];
    else delete records[key];
  }
  // Profile sync and record sync have independent revisions. A historic pairing
  // can outlive its profile. Keep only its ID in the local checkpoint, never
  // install credentials without an owner, and retry when the matching ID arrives.
  const lineages = profiles && new Set([...profiles.values()].filter(Boolean));
  const unbound = new Set();
  const deferred = new Set();
  let awaitingProfile = 0;
  if (profiles) for (const key of Object.keys(records)) {
    if (Object.hasOwn(here, key)) continue;
    const value = records[key];
    // Historical skill, library and file records are merge-preserved even
    // when omitted locally. Import them only for the original lineage.
    if (skillRecordKey(key) || linkedMediaRecordKey(key)) {
      if (value?.lineageId && profiles.get(value.agentId) !== value.lineageId) unbound.add(key);
      continue;
    }
    if (agentFileRecordKey(key)) {
      const file = agentFilePath(value?.path);
      if (file && !lineages.has(file.lineageId)) unbound.add(key);
      continue;
    }
    if (!agentLinkRecordKey(key)) continue;
    const link = portableAgentLink(value);
    if (!link?.agentId || profiles.has(link.agentId) || key !== 'agent-link:' + link.id || !sameRecord(link, value)) continue;
    deferred.add(link.id);
    if (link.status === 'connected') awaitingProfile++;
  }
  const nextFileId = !head.migrateDocuments && sameRecord(records, head.records) ? head.fileId : await cloud.publish(head, records, local.readMedia);
  const changes = googleWorkspaceRecordChanges(here, records).filter(({ key }) => !keptModels.has(key) && !historyConflicts.has(key) && !unbound.has(key) &&
    !(agentLinkRecordKey(key) && deferred.has(key.slice('agent-link:'.length))));
  const mediaData = {};
  const pending = new Map();
  for (const { key, after } of changes) {
    if (binaryRecordKey(key) && after && !pending.has(after.sha256)) pending.set(after.sha256, { key, after });
  }
  // Each small attachment otherwise pays for a metadata request, a download
  // and decryption in series. Keep large files sequential on memory-limited phones.
  const batch = [];
  const receive = async () => {
    const results = await Promise.allSettled(batch.map(({ key, after }) =>
      Promise.resolve().then(() => cloud.media(nextFileId, key, after))));
    for (const [index, result] of results.entries()) {
      if (result.status === 'rejected') throw result.reason;
      mediaData[batch[index].after.sha256] = result.value;
    }
    batch.length = 0;
  };
  for (const item of pending.values()) {
    const small = item.after.size <= 512 * 1024;
    if (!small && batch.length) await receive();
    batch.push(item);
    if (!small || batch.length === 3) await receive();
  }
  if (batch.length) await receive();
  const waiting = [...deferred].sort();
  if (nextFileId !== fileId || changes.length || documentsReady === false || mediaReady === false || !sameRecord(deferredLinkIds || [], waiting)) {
    await local.commit({ expectedFileId: fileId, fileId: nextFileId, changes, ...(Object.keys(mediaData).length ? { mediaData } : {}),
      ...(waiting.length || deferredLinkIds?.length ? { deferredLinkIds: waiting } : {}) });
  }
  return { status: 'synced', ...(keptModels.size && { keptDeviceModels: [...new Set([...keptModels].map(key => key.split(':')[1]))] }),
    ...(historyConflicts.size > waitingHistories.size && { datedMemoryConflicts: historyConflicts.size - waitingHistories.size }),
    ...(awaitingProfile + unbound.size + waitingHistories.size > 0 && {
      awaitingProfile: awaitingProfile + unbound.size + waitingHistories.size,
      waitingByType: {
        'agent links': awaitingProfile,
        'memory histories': waitingHistories.size,
        skills: [...unbound].filter(key => skillRecordKey(key)).length,
        media: [...unbound].filter(key => linkedMediaRecordKey(key)).length,
        files: [...unbound].filter(key => agentFileRecordKey(key)).length
      }
    }) };
}

export function workspaceRecordCheckpoint(current, subject, body) {
  const previous = current.googleWorkspaceRecords;
  const pending = body.deferredLinkIds === undefined
    ? (previous?.subject === subject ? previous.deferredLinkIds || [] : []) : body.deferredLinkIds;
  if (!Array.isArray(pending) || pending.length > 50_000 || pending.some(id => typeof id !== 'string' || !RECORD_ID.test(id))) {
    throw Object.assign(new Error('Invalid pending connection identifiers.'), { status: 400 });
  }
  return { subject, fileId: body.fileId, documentsReady: true, mediaReady: true,
    ...(pending.length ? { deferredLinkIds: [...new Set(pending)].sort() } : {}) };
}

export function applyGoogleWorkspaceRecordChanges(workspace, changes, { busyChat = () => false, validateNote, folderActionForReview } = {}) {
  const invalid = () => { throw Object.assign(new Error('Invalid synced workspace record.'), { status: 400 }); };
  const conflict = reason => { throw Object.assign(new Error(`${reason} Your local edits were kept.`), { status: 409 }); };
  if (!Array.isArray(changes) || changes.length > 50_000 || new Set(changes.map(change => change?.key)).size !== changes.length) invalid();
  const current = projectGoogleWorkspaceRecords(workspace, { folderActionForReview });
  const rooms = new Map(workspace.rooms.map(room => [room.id, room]));
  const notes = new Map(workspace.memories.map(note => [note.id, note]));
  const providers = new Map((workspace.providers || []).map(provider => [provider.id, provider]));
  const agents = new Map((workspace.agents || []).map(agent => [agent.id, agent]));
  const skills = new Map((workspace.agentSkills || []).map(skill => [skill.id, skill]));
  let skillsChanged = false;
  let linkedMedia;
  let transcripts;
  let deletedTranscripts;
  let folderReviews;
  let folderDecisions;
  const removedFolderDecisions = new Map();
  const documents = new Map((workspace.workspaceDocuments || []).map(document => [workspaceDocumentKey(document.path), document]));
  const changedMessages = new Set();
  const scopedMessageIndexes = new Map();
  const messageRooms = new Map();
  const editMessages = id => {
    let room = rooms.get(id);
    if (!room) conflict('A chat is missing on this device.');
    if (!changedMessages.has(id)) {
      room = { ...room, messages: [...room.messages] };
      rooms.set(id, room);
      changedMessages.add(id);
    }
    return room.messages;
  };
  const settings = { ...workspace.settings };
  const mapTypes = currentNeuralMapTypes(settings);
  let changedMapTypes;
  const changingRoutes = new Map(changes.filter(change => alternativeAgentRoute(String(change?.key))).map(change => [change.key, change.after]));
  const routeOrder = change => wakeEmailRecordKey(String(change?.key)) ? 3
    : alternativeAgentRoute(String(change?.key)) ? (change.after === null ? 1 : 2) : 0;
  const sorted = [...changes].sort((left, right) => routeOrder(left) - routeOrder(right) || String(left?.key).localeCompare(String(right?.key)));
  const setAgentRoute = (agent, route) => {
    const bindings = agent.bindings ? { bindings: { ...agent.bindings, cognition: { ...agent.bindings.cognition, model: route.model } } } : {};
    agents.set(agent.id, { ...agent, ...route, ...bindings });
  };
  for (const change of sorted) {
    if (!plainRecord(change) || typeof change.key !== 'string' || !Object.hasOwn(change, 'before') || !Object.hasOwn(change, 'after')) invalid();
    const { key, before, after } = change;
    if (!sameRecord(Object.hasOwn(current, key) ? current[key] : null, before)) conflict('A record was edited while syncing.');
    if (isWorkspaceDocumentKey(key)) {
      const document = workspaceDocument(after?.path, after?.content);
      if (!document || key !== workspaceDocumentKey(document.path) || !sameRecord(document, after)) invalid();
      documents.set(key, document);
      continue;
    }
    if (key === 'preference:display-name') {
      if (typeof after !== 'string' || !after.trim() || after.length > 120) invalid();
      settings.owner = { ...settings.owner, displayName: after };
      continue;
    }
    if (mapTypeRecordKey(key)) {
      let item;
      try { [item] = validateNeuralMapTypes([after]); }
      catch { invalid(); }
      if (key !== `map-type:${item.id}` || !sameRecord(item, after)) invalid();
      changedMapTypes ??= new Map(mapTypes.types.map(type => [type.id, type]));
      changedMapTypes.set(item.id, item);
      continue;
    }
    if (photoRecordKey(key)) {
      if (!plainRecord(after) || (after.image !== '' && !cleanImageData(after.image)) ||
          !sameRecord(after, { image: after.image })) invalid();
      const fields = { avatarImage: after.image, avatarImageRemoved: after.image === '' };
      if (key === 'profile-photo:owner') settings.owner = { ...settings.owner, ...fields };
      else {
        const id = key.slice('agent-photo:'.length);
        const profile = agents.get(id);
        if (!RECORD_ID.test(id)) invalid();
        if (profile) agents.set(id, { ...profile, ...fields });
      }
      continue;
    }
    if (key === WORKSPACE_GOALS) {
      const goals = portableWorkspaceGoals(after);
      if (!goals || !sameRecord(goals, after)) invalid();
      settings.activeGoal = goals.activeGoal || { id: null, title: '', status: 'idle', createdAt: null, updatedAt: null, completedAt: null };
      settings.goalHistory = goals.goalHistory;
      continue;
    }
    const [kind, id, messageId, extra] = key.split(':');
    if (kind === 'preference' && messageId === undefined && Object.hasOwn(PREFERENCE_FIELDS, id)) {
      const value = portablePreference(id, after);
      if (value === undefined || !sameRecord(value, after)) invalid();
      settings[PREFERENCE_FIELDS[id]] = value;
      continue;
    }
    if (after === null && alternativeAgentRoute(key) && RECORD_ID.test(id ?? '') && messageId === undefined) {
      if (kind === 'provider-route' && before?.model &&
          changes.some(change => change.key.startsWith('provider:') && change.before?.apiStyle === 'chatgpt-plan' &&
            change.after === null && before.model.startsWith(`${change.key}:`))) continue;
      if (!before || !changingRoutes.get(alternativeAgentRoute(key))) invalid();
      const agent = agents.get(id);
      if (agent?.model === before.model) setAgentRoute(agent, { model: '', modelReasoningEffort: '', codexPoolAccountId: '', codexPoolWorkspaceRef: '' });
      continue;
    }
    if (kind === 'folder-decision' && after === null && RECORD_ID.test(id ?? '') && RECORD_ID.test(messageId ?? '') && extra === undefined && rooms.has(id)) {
      const decision = portableFolderDecision(before);
      if (!isEditReview(decision?.reviewed)) invalid();
      removedFolderDecisions.set(key, decision);
      continue;
    }
    if (kind === 'agent-link' && after === null && messageId === undefined && RECORD_ID.test(id ?? '')) {
      const prior = portableAgentLink(before);
      if (!prior || prior.id !== id || !sameRecord(prior, before)) invalid();
      workspace.agentLinks = (workspace.agentLinks || []).filter(link => link.id !== id);
      continue;
    }
    if (after === null && messageId === undefined && RECORD_ID.test(id ?? '')) {
      if (kind === 'provider' && before?.id === id && before.apiStyle === 'chatgpt-plan') {
        providers.delete(id);
        if (settings.model?.startsWith(`provider:${id}:`)) settings.model = '';
        continue;
      }
    }
    if (!RECORD_ID.test(id ?? '') || extra !== undefined || after === null || !plainRecord(after)) invalid();
    if (kind === 'agent-wake-email' && messageId === undefined) {
      const { inbox, confirmedSender } = after;
      if (inbox !== portableEmail(inbox) || confirmedSender !== portableEmail(confirmedSender) ||
          (!inbox && confirmedSender) || !sameRecord(after, { inbox, confirmedSender })) invalid();
      const agent = agents.get(id);
      if (agent && (workspace.agentLinks || []).some(link => link?.agentId === id && isNativeWakeLink(link))) {
        agents.set(id, { ...agent, externalEmail: inbox, ilandsChatEmail: Boolean(confirmedSender),
          ilandsChatEmailSender: confirmedSender, ilandsChatSettingsSaved: true });
      }
      continue;
    }
    if (kind === 'linked-media' && messageId === undefined) {
      const item = portableLinkedAgentMedia(after);
      if (!item || item.id !== id || !sameRecord(item, after)) invalid();
      linkedMedia ??= new Map((workspace.linkedAgentMedia || []).map(row => [row.id, row]));
      const previous = linkedMedia.get(id);
      if (agents.get(item.agentId)?.continuityLineage?.id !== item.lineageId ||
          (previous && (previous.agentId !== item.agentId || previous.lineageId !== item.lineageId ||
            previous.sourceId !== item.sourceId || previous.createdAt !== item.createdAt || previous.revision > item.revision))) conflict('Linked media belongs to a different agent or revision.');
      linkedMedia.set(id, item);
      continue;
    }
    if (kind === 'agent-skill' && messageId === undefined) {
      let skill;
      try { skill = normalizeAgentSkill(after); } catch { invalid(); }
      const profile = agents.get(skill.agentId);
      if (skill.id !== id || !sameRecord(skill, after)) invalid();
      if (!profile || profile.continuityLineage?.id !== skill.lineageId) conflict('A skill needs its matching agent profile.');
      if (before && (before.agentId !== skill.agentId || before.lineageId !== skill.lineageId ||
          !sameRecord(before.revisions, skill.revisions.slice(0, before.revisions.length)))) conflict('The skill histories differ.');
      skills.set(id, skill);
      skillsChanged = true;
      continue;
    }
    if (kind === 'transcript' && messageId === undefined) {
      const transcript = portableLiveTranscript(after);
      if (transcript?.id !== id || !sameRecord(after, transcript)) invalid();
      transcripts ??= new Map((workspace.liveTranscripts || []).map(record => [record.id, record]));
      deletedTranscripts ??= new Set(workspaceTranscriptDeletes(workspace.deletedLiveTranscripts).map(record => record.id));
      if (transcript.deleted) {
        transcripts.delete(id);
        deletedTranscripts.add(id);
      } else {
        transcripts.set(id, { ...transcripts.get(id), ...transcript });
        deletedTranscripts.delete(id);
      }
      continue;
    }
    if (kind === 'agent-link' && messageId === undefined) {
      const link = portableAgentLink(after);
      if (!link || link.id !== id || !sameRecord(link, after)) invalid();
      const profile = link.agentId ? agents.get(link.agentId) : null;
      if (link.agentId && !profile) conflict('A paired connection needs its matching agent profile.');
      const existingIndex = (workspace.agentLinks || []).findIndex(item => item.id === id);
      const existing = existingIndex >= 0 ? workspace.agentLinks[existingIndex] : null;
      if (existing && ['revoked', 'stale'].includes(existing.status) && link.status === 'connected' &&
          existing.restoreLinkSyncPending !== true) conflict('This device has a disconnected agent. Review its pairing before reconnecting.');
      const next = localizeWorkspaceLink({
        ...existing,
        ...link,
        events: existing?.restoreLinkSyncPending ? [] : Array.isArray(existing?.events) ? existing.events : [],
        messages: Array.isArray(existing?.messages) ? existing.messages : [],
        tokenMeasurements: Array.isArray(existing?.tokenMeasurements) ? existing.tokenMeasurements : [],
        nonces: existing?.tokenHash === link.tokenHash && Array.isArray(existing?.nonces) ? existing.nonces : [],
        nextSequence: Math.max(1, Number(existing?.nextSequence) || 1),
        continuitySnapshot: existing?.continuitySnapshot || null,
        continuityDraft: existing?.continuityDraft || null,
        revokedAt: link.status === 'connected' ? null : link.revokedAt,
      }, profile);
      delete next.restoreLinkSyncPending;
      // The saved reply route belongs to this device's original chat pairing.
      if (existing?.tokenHash !== link.tokenHash || existing?.agentId !== link.agentId ||
          link.status !== 'connected' || link.purpose === 'profile-return') delete next.resumeProfileModel;
      // Preflight and commit run separately. Never edit a live array through a shallow preflight copy.
      if (existingIndex >= 0) workspace.agentLinks = workspace.agentLinks.map((item, i) => i === existingIndex ? next : item);
      else workspace.agentLinks = [...(workspace.agentLinks || []), next];
      continue;
    }
    if (kind === 'codex-route' && messageId === undefined) {
      const route = portableCodexRoute(after);
      if (!route || !sameRecord(route, after)) invalid();
      const agent = agents.get(id);
      if (!agent) continue;
      // A newly synced profile has no model. A device's existing different
      // connection cannot be reassigned by an incoming Codex record.
      if (before === null && (agent.model || !['browser', 'local-opencode'].includes(agent.transport))) conflict('A Codex model would replace a different connection. Review the agent model.');
      setAgentRoute(agent, { ...route, transport: 'local-opencode', harness: 'codex' });
      continue;
    }
    if (kind === 'provider-route' && messageId === undefined) {
      const allowed = new Map([...providers].map(([id, provider]) => [id, portableProvider(provider)]));
      const route = portableProviderRoute(after.model, allowed, after.modelReasoningEffort);
      if (!route || !sameRecord(route, after)) invalid();
      const agent = agents.get(id);
      if (!agent) continue;
      if (!['browser', 'local-opencode'].includes(agent.transport) || (before === null && agent.model && agent.model !== route.model)) conflict('The model differs from this device’s connection. Review the agent model.');
      setAgentRoute(agent, { model: route.model, modelReasoningEffort: route.modelReasoningEffort || '', codexPoolAccountId: '', codexPoolWorkspaceRef: '' });
      continue;
    }
    if (kind === 'voice' && messageId === undefined) {
      const provider = providers.get(after.providerId);
      const voice = portableVoice(after, new Set(portableProvider(provider) ? [provider.id] : []));
      if (!voice || !sameRecord(voice, after)) invalid();
      const agent = agents.get(id);
      if (agent) agents.set(id, { ...agent, voiceProfile: { ...agent.voiceProfile, ...voice } });
      continue;
    }
    if (kind === 'provider' && messageId === undefined && id === after?.id) {
      const incoming = portableProvider(after);
      if (!incoming || !sameRecord(incoming, after)) invalid();
      const existing = providers.get(id);
      const previous = portableProvider(existing);
      if (existing && (!previous || previous.baseUrl !== incoming.baseUrl || previous.apiStyle !== incoming.apiStyle)) conflict('A provider address differs between devices.');
      if (previous?.chatGPTWorkspaceKey && incoming.chatGPTWorkspaceKey && previous.chatGPTWorkspaceKey !== incoming.chatGPTWorkspaceKey) conflict('The selected ChatGPT workspaces differ.');
      const next = { ...existing, ...incoming };
      for (const limit of ['maxInputTokens', 'maxOutputTokens']) if (incoming[limit] === undefined) delete next[limit];
      if (!existing) Object.assign(next, { kind: 'browser-cloud', enabled: false, hasKey: false, requiresLocalApproval: true });
      providers.set(id, next);
      continue;
    }
    if (kind === 'reply-progress' && messageId === undefined) {
      const progress = portableReplyProgress(after);
      const room = rooms.get(id);
      if (!progress || !sameRecord(progress, after)) invalid();
      if (room) rooms.set(id, { ...room, syncedReplyProgress: progress });
      continue;
    }
    if (kind === 'reply-stop' && messageId === undefined) {
      const stop = portableReplyStop(after);
      const room = rooms.get(id);
      if (!stop || !sameRecord(stop, after)) invalid();
      if (room) rooms.set(id, { ...room, syncedReplyStop: stop });
      continue;
    }
    if (['reply-transfer-request', 'reply-transfer'].includes(kind) && messageId === undefined) {
      const request = kind === 'reply-transfer-request';
      const value = request ? portableReplyTransferRequest(after) : portableReplyTransfer(after);
      const room = rooms.get(id);
      if (!value || !sameRecord(value, after)) invalid();
      if (room) rooms.set(id, { ...room, [request ? 'syncedReplyTransferRequest' : 'syncedReplyTransfer']: value });
      continue;
    }
    if (['folder-review', 'folder-decision'].includes(kind) && RECORD_ID.test(messageId ?? '') && extra === undefined && rooms.has(id)) {
      const value = kind === 'folder-review' ? portableFolderReview(after) : portableFolderDecision(after);
      if (!value || !sameRecord(value, after)) invalid();
      if (kind === 'folder-review') {
        folderReviews ??= { ...workspace.syncedFolderReviews };
        folderReviews[key] = value;
      } else {
        folderDecisions ??= { ...workspace.syncedFolderDecisions };
        folderDecisions[key] = value;
      }
      continue;
    }
    if (kind === 'note' && messageId === undefined && after.id === id) {
      const validated = validateNote?.(pick(after, NOTE_FIELDS));
      if (!validated || typeof validated.content !== 'string' || !validDate(validated.createdAt)) invalid();
      notes.set(id, { ...notes.get(id), ...validated });
      continue;
    }
    if (busyChat(id, kind)) conflict('A chat is still active.');
    if (kind === 'work-mode') {
      if ((messageId !== undefined && !RECORD_ID.test(messageId)) || !isChatWorkMode(after.mode) || !sameRecord(after, { mode: after.mode })) invalid();
      const room = rooms.get(id);
      if (!room) conflict('A work mode needs its original chat.');
      rooms.set(id, messageId === undefined
        ? { ...room, workMode: after.mode }
        : { ...room, agentWorkModes: { ...room.agentWorkModes, [messageId]: after.mode } });
    } else if (kind === 'scope') {
      const project = portableMemoryProject(after.projectId);
      if (!project || !sameRecord(project, after)) invalid();
      if (messageId === undefined) {
        if (!rooms.has(id)) conflict('A project needs its original chat.');
        rooms.set(id, { ...rooms.get(id), memoryProjectId: project.projectId });
      } else {
        if (!RECORD_ID.test(messageId) || !project.projectId) invalid();
        const messageKey = `message:${id}:${messageId}`;
        const roomId = messageRooms.get(messageKey) ?? current[messageKey]?.movedToRoomId ?? id;
        if (roomId !== id && busyChat(roomId, kind)) conflict('A moved chat is still active.');
        const messages = editMessages(roomId);
        if (!scopedMessageIndexes.has(roomId)) {
          scopedMessageIndexes.set(roomId, new Map(messages.map((message, index) => [message.id, index])));
        }
        const index = scopedMessageIndexes.get(roomId).get(messageId);
        if (index === undefined || messages[index].role !== 'user') conflict('A project needs its original message.');
        messages[index] = { ...messages[index], memoryProjectId: project.projectId };
      }
    } else if (kind === 'chat' && messageId === undefined && after.id === id &&
        typeof after.name === 'string' && after.name.length <= 1_000 && typeof after.description === 'string' && after.description.length <= 40_000 &&
        typeof after.archived === 'boolean' && validDate(after.createdAt) && Array.isArray(after.agentIds) &&
        after.agentIds.every(agentId => typeof agentId === 'string' && RECORD_ID.test(agentId))) {
      rooms.set(id, { ...(rooms.get(id) || { messages: [], defaultWorkMode: 'converse' }), ...pick(after, CHAT_FIELDS) });
    } else if (kind === 'message' && RECORD_ID.test(messageId ?? '') && after.id === messageId &&
        ['user', 'agent', 'system'].includes(after.role) && typeof after.content === 'string' && after.content.length <= 1_000_000 && validDate(after.createdAt) &&
        ['author', 'agentId', 'parentMessageId', 'turnRequestId'].every(field => after[field] == null || (typeof after[field] === 'string' && after[field].length <= 160))) {
      if (after.reactions !== undefined && !validChatReactions(after.reactions)) invalid();
      if (after.movedToRoomId !== undefined && (typeof after.movedToRoomId !== 'string' || !RECORD_ID.test(after.movedToRoomId) ||
          after.movedToRoomId === id || after.role === 'system')) invalid();
      const previousRoomId = before?.movedToRoomId ?? id;
      const targetRoomId = after.movedToRoomId ?? id;
      if ((previousRoomId !== id && busyChat(previousRoomId, kind)) ||
          (targetRoomId !== id && targetRoomId !== previousRoomId && busyChat(targetRoomId, kind))) conflict('A message is moving between active chats.');
      let previous;
      if (before && previousRoomId !== targetRoomId) {
        const priorMessages = editMessages(previousRoomId);
        const index = priorMessages.findIndex(message => message.id === messageId);
        if (index === -1) conflict('A moved message is missing from its original chat.');
        [previous] = priorMessages.splice(index, 1);
      }
      const messages = editMessages(targetRoomId);
      const index = messages.findIndex(message => message.id === messageId);
      const portable = portableRoomMessage(after);
      if (!sameRecord(after.attachments, portable.attachments)) invalid();
      if (before?.attachments && !sameRecord(before.attachments, portable.attachments)) conflict('Original message attachments cannot be replaced.');
      if (after.linkedCreation && !sameRecord(after.linkedCreation,portable.linkedCreation)) invalid();
      if (targetRoomId !== id) portable.workspaceOriginRoomId = id;
      if (previous) Object.assign(portable, pick(previous, ['delivery', 'transport', 'memoryProjectId', 'attachmentRecipients']));
      if (index !== -1 && (previous || !before)) conflict('A message is already in the destination chat.');
      if (index === -1) messages.push(portable);
      else messages[index] = { ...messages[index], ...portable };
      messageRooms.set(key, targetRoomId);
    } else invalid();
  }
  for (const id of changedMessages) {
    rooms.get(id).messages.sort((left, right) => String(left.createdAt).localeCompare(String(right.createdAt)) || left.id.localeCompare(right.id));
  }
  for (const [key, decision] of removedFolderDecisions) {
    const reviewKey = folderReviewForDecision(key);
    if (!settledFolderEdit(folderReviews?.[reviewKey] ?? current[reviewKey], decision)) invalid();
    folderDecisions ??= { ...workspace.syncedFolderDecisions };
    delete folderDecisions[key];
  }
  if (changedMapTypes) settings.neuralMapTypes = { revision: mapTypes.revision + 1, types: [...changedMapTypes.values()] };
  workspace.rooms = [...rooms.values()];
  workspace.memories = [...notes.values()];
  workspace.providers = [...providers.values()];
  if (folderReviews) {
    workspace.syncedFolderReviews = folderReviews;
    for (const [key, decision] of Object.entries(folderDecisions ?? workspace.syncedFolderDecisions ?? {})) {
      if (settledFolderEdit(folderReviews[folderReviewForDecision(key)], decision)) {
        folderDecisions ??= { ...workspace.syncedFolderDecisions };
        delete folderDecisions[key];
      }
    }
  }
  if (folderDecisions) workspace.syncedFolderDecisions = folderDecisions;
  if (transcripts) {
    workspace.liveTranscripts = [...transcripts.values()].sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)));
    workspace.deletedLiveTranscripts = [...deletedTranscripts].sort().map(id => ({ id }));
  }
  if (Array.isArray(workspace.agents)) workspace.agents = [...agents.values()];
  if (skillsChanged) workspace.agentSkills = [...skills.values()];
  if (linkedMedia) workspace.linkedAgentMedia = [...linkedMedia.values()];
  if (documents.size || Array.isArray(workspace.workspaceDocuments)) workspace.workspaceDocuments = [...documents.values()];
  workspace.settings = settings;
  return workspace;
}

export function googleWorkspaceKeys(google, uid, fetchImpl = fetch) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(uid)) throw new Error('Invalid Google account for workspace sync.');
  const assertAccount = () => {
    if (google.current()?.uid !== uid) throw new Error('The Google account changed.');
  };
  async function request(method = 'GET', query = '', fields) {
    assertAccount();
    const token = await google.idToken();
    assertAccount();
    if (!token) throw new Error('Sign in to Google before syncing your workspace.');
    const response = await fetchImpl(`${KEYS}/${encodeURIComponent(uid)}${query}`, {
      method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(12_000),
      ...(fields ? { body: JSON.stringify({ fields }) } : {}),
    });
    assertAccount();
    if (method === 'GET' && response.status === 404) {
      const error = await response.json();
      if (error.error?.message?.includes(`/documents/hexigridWorkspaceKeys/${uid}`)) return null;
    }
    if (!response.ok) {
      if (response.status === 409 || response.status === 412 || response.status === 400) {
        const error = await response.json().catch(() => null);
        if (['ALREADY_EXISTS', 'FAILED_PRECONDITION', 'ABORTED'].includes(error?.error?.status)) {
          throw Object.assign(new Error('The Google workspace changed on another device.'), { code: 'WORKSPACE_CHANGED' });
        }
      }
      throw new Error('Google workspace sync is unavailable. Your local workspace is safe.');
    }
    const record = await response.json();
    assertAccount();
    const key = record.fields?.key?.stringValue;
    const fileId = record.fields?.fileId?.stringValue;
    const recordsFileId = record.fields?.recordsFileId?.stringValue;
    if (!/^[a-f0-9]{64}$/.test(key) || (fileId !== '' && !validGoogleWorkspaceFileId(fileId)) || typeof record.updateTime !== 'string') {
      throw new Error('Google returned an invalid workspace sync record.');
    }
    if (record.fields?.recordsFileId && (!fileId || !validGoogleWorkspaceFileId(recordsFileId))) {
      throw new Error('Google returned an invalid workspace record revision.');
    }
    return { key, fileId, version: record.updateTime, ...(recordsFileId ? { recordsFileId } : {}) };
  }
  return {
    read: () => request(),
    create() {
      const key = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('');
      return request('PATCH', '?currentDocument.exists=false', { key: { stringValue: key }, fileId: { stringValue: '' } });
    },
    publish(record, fileId) {
      if (!validGoogleWorkspaceFileId(fileId)) throw new Error('Google Drive did not return a valid workspace file.');
      return request('PATCH', `?updateMask.fieldPaths=fileId&currentDocument.updateTime=${encodeURIComponent(record.version)}`,
        { fileId: { stringValue: fileId } });
    },
    publishRecords(record, fileId) {
      if (!record.fileId || !validGoogleWorkspaceFileId(fileId)) throw new Error('The workspace record file is invalid.');
      return request('PATCH', `?updateMask.fieldPaths=recordsFileId&currentDocument.updateTime=${encodeURIComponent(record.version)}`,
        { recordsFileId: { stringValue: fileId } });
    },
  };
}

function rootWorkspaceRevision(records) {
  const blobs = {};
  let migrateDocuments = false;
  for (const key of Object.keys(records)) {
    if (binaryRecordKey(key)) blobs[records[key].sha256] = [];
    if (mediaRecordKey(key) || isWorkspaceDocumentKey(key)) migrateDocuments = true;
  }
  return { records, blobs, migrateDocuments };
}

export function cacheImportedGoogleWorkspaceRoot(cache, fileId, records) {
  const revision = rootWorkspaceRevision(records);
  if (cache.size >= 3 && !cache.has(fileId)) cache.delete(cache.keys().next().value);
  cache.set(fileId, revision);
}

export function googleWorkspaceRecordCloud({ keys, record, drive, subject, cache, checkAccount }, crypto = globalThis.HexiGridBrowserCrypto) {
  let rootMedia;
  let loadingMedia;
  const cacheRevision = (id, revision) => {
    if (cache.size >= 3 && !cache.has(id)) cache.delete([...cache.keys()].find(key => key !== record.fileId));
    cache.set(id, revision);
  };
  const openRootBackup = async envelope => {
    const snapshot = await crypto.decryptWithPassphrase(envelope, record.key, 'google-workspace');
    checkAccount();
    if (snapshot.settings?.auth?.googleSubject !== subject) throw new Error('The original backup belongs to a different account.');
    // Keep inline file contents outside the shared revision cache.
    rootMedia = snapshot.privateFiles?.files?.filter(file => file.area === 'media' ||
      (file.area === 'workspace' && (agentFilePath(file.path) || workspaceDimensionFile(file)))) ?? [];
    return snapshot;
  };
  const load = async id => {
    checkAccount();
    if (cache.has(id)) return cache.get(id);
    const envelope = await drive.downloadWorkspaceBackup(id);
    checkAccount();
    let loaded;
    if (id === record.fileId) {
      const snapshot = await openRootBackup(envelope);
      loaded = rootWorkspaceRevision(await projectGoogleWorkspaceBackupRecords(snapshot));
    } else {
      const revision = await openGoogleWorkspaceRecords({ subject, envelope }, record.key, crypto);
      if (revision.baseFileId !== record.fileId) throw new Error('The workspace record belongs to another backup.');
      let records = revision.records;
      // The authenticated snapshot supplies values omitted from older revisions.
      const { records: root, blobs: rootBlobs } = await load(record.fileId);
      const { purpose } = envelope;
      const rootKeys = Object.keys(root);
      const groups = revisionGroups(root, rootKeys);
      const legacy = {}, attachments = {}, mapTypes = {}, inheritedBlobs = Object.create(null);
      const providers = [];
      const incomplete = !hasCompleteWorkspaceRecords(purpose);
      for (const key of rootKeys) {
        if (key.startsWith('message:')) continue;
        if (key.startsWith('provider:')) providers.push(key);
        if (incomplete && (mediaRecordKey(key) || (purpose !== DOCUMENT_RECORD_BACKUP && isWorkspaceDocumentKey(key)) ||
            (purpose === LEGACY_RECORD_BACKUP && expandedRecord(key)))) legacy[key] = root[key];
        if (purpose !== MAP_TYPE_RECORD_BACKUP && mapTypeRecordKey(key)) mapTypes[key] = root[key];
        if (purpose !== AGENT_FILE_RECORD_BACKUP && agentFileRecordKey(key)) {
          attachments[key] = root[key];
          inheritedBlobs[root[key].sha256] = rootBlobs[root[key].sha256];
        }
      }
      const rootRoutes = {
        ...(purpose !== CODEX_ROUTE_RECORD_BACKUP && groups.routes),
        ...(purpose !== PROVIDER_ROUTE_RECORD_BACKUP && groups.providerRoutes),
      };
      for (const [key, route] of Object.entries(rootRoutes)) {
        const providerKey = providers.find(item => route.model?.startsWith(`${item}:`));
        if (Object.hasOwn(records, alternativeAgentRoute(key)) ||
            (providerKey && root[providerKey].apiStyle === 'chatgpt-plan' &&
              !Object.hasOwn(records, providerKey) && !Object.hasOwn(legacy, providerKey))) delete rootRoutes[key];
      }
      // Preserve the old precedence and insertion order in one copy of the revision.
      const library = purpose === LIBRARY_RECORD_BACKUP ? {} : groups.library;
      for (const key of Object.keys(library)) if (dimensionFileRecordKey(key)) {
        inheritedBlobs[library[key].sha256] = rootBlobs[library[key].sha256];
      }
      const blobs = { ...inheritedBlobs, ...(incomplete ? rootBlobs : revision.blobs) };
      records = { ...library, ...attachments, ...mapTypes,
        ...(purpose !== CHAT_MODE_RECORD_BACKUP && groups.chatModes),
        ...(purpose !== TRANSCRIPT_RECORD_BACKUP && groups.transcripts),
        ...(purpose !== DATED_MEMORY_RECORD_BACKUP && groups.memories),
        ...rootRoutes, ...legacy, ...records };
      for (const key of Object.keys(records)) {
        if (!isWorkspaceDocumentKey(key)) continue;
        const document = records[key];
        if (!agentFilePath(document?.path)) continue;
        const file = records['agent-file:' + document.path];
        if (file && key === workspaceDocumentKey(document.path) && typeof document.content === 'string' &&
            await workspaceDocumentDigest(document.content) === file.sha256) delete records[key];
      }
      if (!Object.hasOwn(records, ASSISTANT_MODEL_RECORD) && Object.hasOwn(root, ASSISTANT_MODEL_RECORD)) {
        records[ASSISTANT_MODEL_RECORD] = root[ASSISTANT_MODEL_RECORD];
      }
      loaded = { records, blobs, migrateDocuments: incomplete && Object.keys(records).some(key =>
        mediaRecordKey(key) || (purpose !== DOCUMENT_RECORD_BACKUP && isWorkspaceDocumentKey(key))) };
    }
    checkAccount();
    cacheRevision(id, loaded);
    return loaded;
  };
  return {
    async read(id) { return (await load(id)).records; },
    async head() {
      const fileId = record.recordsFileId || record.fileId;
      return { fileId, baseFileId: record.fileId, ...await load(fileId) };
    },
    async media(id, key, item) {
      const { blobs } = await load(id);
      const parts = blobs[item.sha256];
      const expectedParts = Math.ceil(4 * Math.ceil(item.size / 3) / (12 * 1024 * 1024));
      if (!Array.isArray(parts) || (parts.length && parts.length !== expectedParts) || !parts.every(validGoogleWorkspaceFileId)) throw new Error('The synced media reference is invalid.');
      if (!parts.length) {
        if (!rootMedia) {
          loadingMedia ??= (async () => {
            const envelope = await drive.downloadWorkspaceBackup(record.fileId);
            checkAccount();
            await openRootBackup(envelope);
          })().finally(() => { loadingMedia = undefined; });
          await loadingMedia;
        }
        checkAccount();
        const file = rootMedia.find(file => file.sha256 === item.sha256 && file.size === item.size);
        if (!file) throw new Error('The workspace backup is missing this media file.');
        return file.data;
      }
      const chunks = [];
      for (const [index, part] of parts.entries()) {
        checkAccount();
        const envelope = await drive.downloadWorkspaceBackup(part);
        if (envelope?.purpose !== workspaceMediaPurpose || envelope.iterations !== crypto.ITERATIONS || envelope.ciphertext?.length > 20 * 1024 * 1024) throw new Error('Invalid encrypted media.');
        const chunk = await crypto.decryptWithPassphrase(envelope, record.key, workspaceMediaPurpose);
        if (chunk.subject !== subject || chunk.sha256 !== item.sha256 || chunk.index !== index || typeof chunk.data !== 'string' || chunk.data.length > 12 * 1024 * 1024) throw new Error('The workspace media chunk does not match the file.');
        chunks.push(chunk.data);
      }
      checkAccount();
      return chunks.join('');
    },
    async publish(head, records, readMedia) {
      checkAccount();
      const blobs = {};
      const uploads = [];
      const discard = async () => {
        for (const id of uploads) await drive.discardWorkspaceRecords(id).catch(() => {});
      };
      let fileId;
      try {
        const recordKeys = Object.keys(records);
        for (const key of recordKeys) {
          if (!binaryRecordKey(key)) continue;
          const item = records[key];
          if (Object.hasOwn(blobs, item.sha256)) continue;
          const existing = head.blobs?.[item.sha256];
          if (existing) { blobs[item.sha256] = existing; continue; }
          const data = await readMedia(key, item);
          if (typeof data !== 'string' || data.length !== Math.ceil(item.size / 3) * 4) throw new Error('Local media changed during sync.');
          const parts = [];
          for (let offset = 0; offset < data.length; offset += 12 * 1024 * 1024) {
            checkAccount();
            const chunk = await crypto.encryptWithPassphrase({ subject, sha256: item.sha256, index: parts.length, data: data.slice(offset, offset + 12 * 1024 * 1024) }, record.key, workspaceMediaPurpose);
            checkAccount();
            const id = await drive.uploadWorkspaceRecords(chunk);
            parts.push(id);
            uploads.push(id);
          }
          blobs[item.sha256] = parts;
        }
        const groups = revisionGroups(records, recordKeys);
        const needsRoot = Object.hasOwn(records, ASSISTANT_MODEL_RECORD) ||
          Object.values(groups).some(group => Object.keys(group).length);
        let sealedRecords = records;
        if (needsRoot) {
          const root = (await load(head.baseFileId)).records;
          const original = revisionGroups(root, Object.keys(root));
          // Older clients can read a revision with unchanged groups omitted.
          // The library may also contain files absent on the current device.
          const omit = [];
          for (const [name, group] of Object.entries(groups)) {
            const keys = Object.keys(group);
            const unchanged = name === 'library'
              ? keys.every(key => sameRecord(group[key], root[key]))
              : sameRecord(group, original[name]);
            if (unchanged) for (const key of keys) omit.push(key);
          }
          if (Object.hasOwn(records, ASSISTANT_MODEL_RECORD) && records[ASSISTANT_MODEL_RECORD] === root[ASSISTANT_MODEL_RECORD]) {
            omit.push(ASSISTANT_MODEL_RECORD);
          }
          if (omit.length) {
            sealedRecords = { ...records };
            for (const key of omit) delete sealedRecords[key];
          }
        }
        const envelope = await sealGoogleWorkspaceRecords({ subject, baseFileId: head.baseFileId, records: sealedRecords, blobs }, record.key, crypto);
        checkAccount();
        fileId = await drive.uploadWorkspaceRecords(envelope);
        uploads.push(fileId);
        checkAccount();
      } catch (error) { await discard(); throw error; }
      try { await keys.publishRecords(record, fileId); }
      catch (error) {
        // Only discard a file whose publication was definitively rejected.
        if (error.code === 'WORKSPACE_CHANGED') await discard();
        throw error;
      }
      cacheRevision(fileId, { records, blobs, migrateDocuments: false });
      return fileId;
    },
  };
}

export async function uploadGoogleWorkspaceBackup(request, envelope) {
  const boundary = `hexigrid-${crypto.randomUUID()}`;
  const name = `hexigrid-workspace-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  const metadata = JSON.stringify({ name, mimeType: 'application/json', parents: ['appDataFolder'] });
  const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(envelope)}\r\n--${boundary}--\r\n`;
  const response = await request('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', {
    method: 'POST', headers: { 'content-type': `multipart/related; boundary=${boundary}` }, body,
  });
  const { id } = await response.json();
  if (!validGoogleWorkspaceFileId(id)) throw new Error('Drive did not confirm workspace sync.');
  return id;
}
