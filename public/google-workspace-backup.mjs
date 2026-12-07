import { scanContinuitySecrets, stableContinuityJson } from './continuity-security.mjs';
import { normalizeContextScope } from './dated-memory-schema.mjs';
import { mediaRecordKey, projectWorkspaceMedia } from './workspace-media.mjs';
import { isWorkspaceDocumentKey, restoredWorkspaceDocuments, workspaceDocument, workspaceDocumentKey } from './workspace-documents.mjs';
import { datedMemoryBackupHistories, datedMemoryHistoryExtends } from './dated-memory-history.mjs';
import { isChatWorkMode } from './chat-work-mode.mjs';
import { folderDecisionMatches, localFolderReview, portableFolderDecision, portableFolderReview } from './workspace-folder-review.mjs';
import { portableReplyTransfer, portableReplyTransferRequest, replyTransferExpiryMs } from './workspace-reply-transfer.mjs';
import { isProviderReasoningEffort, isProviderReasoningRoute } from './provider-reasoning.mjs';
import { chatGPTWorkspaceKey } from './chatgpt-plan.mjs';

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
  records.rooms = records.rooms.map(({ replyChain, pendingHandoffs, syncedReplyProgress, syncedReplyStop, ...room }) => room);
  records.providers = records.providers.map(({ apiKey, key, token, secret, credentialRef, hasKey, lastCheckedAt, lastError, ...provider }) => provider);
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
const transcriptRecords = records => Object.fromEntries(Object.entries(records).filter(([key]) => transcriptRecordKey(key)));
const chatModeRecordKey = key => key.startsWith('work-mode:');
const chatModeRecords = records => Object.fromEntries(Object.entries(records).filter(([key]) => chatModeRecordKey(key)));
const codexRouteRecordKey = key => key.startsWith('codex-route:');
const codexRouteRecords = records => Object.fromEntries(Object.entries(records).filter(([key]) => codexRouteRecordKey(key)));
const providerRouteRecordKey = key => key.startsWith('provider-route:');
const providerRouteRecords = records => Object.fromEntries(Object.entries(records).filter(([key]) => providerRouteRecordKey(key)));
const replyProgressRecordKey = key => key.startsWith('reply-progress:');
const replyStopRecordKey = key => key.startsWith('reply-stop:');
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
const datedMemoryRecords = records => Object.fromEntries(Object.entries(records).filter(([key]) => datedMemoryRecordKey(key)));
const hasLegacyBase = key => key === WORKSPACE_GOALS || voiceRecordKey(key) || projectRecordKey(key);
const selectedVoice = voice => voice.engine === 'provider' || Boolean(voice.voiceName) ||
  voice.rate !== 1 || voice.pitch !== 1 || voice.volume !== 1;
const withoutVoiceRecords = records => Object.fromEntries(Object.entries(records).filter(([key]) => !voiceRecordKey(key)));
const RECORD_ID = /^[A-Za-z0-9_-]{1,160}$/;
const plainRecord = value => value && typeof value === 'object' && !Array.isArray(value);
const pick = (record, fields) => Object.fromEntries(fields.filter(key => record[key] !== undefined).map(key => [key, record[key]]));
function portableRoomMessage(message) {
  const portable = pick(message, MESSAGE_FIELDS);
  if (message.role === 'system' && message.delivery === 'failed') portable.delivery = 'failed';
  return portable;
}
const sameRecord = (left, right) => stableContinuityJson(left) === stableContinuityJson(right);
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
    ...(workspaceKey ? { chatGPTWorkspaceKey: workspaceKey } : {}) };
}

function portablePreference(key, value) {
  if (key === 'theme') return validWorkspaceTheme(value) ? value : undefined;
  if (key === 'model-policy') return ['all-models', 'free-only'].includes(value) ? value : undefined;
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
        add(`message:${origin}:${message.id}`, { ...portableRoomMessage(message), ...(origin !== room.id ? { movedToRoomId: room.id } : {}) });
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
  for (const [key, field] of Object.entries(PREFERENCE_FIELDS)) {
    const value = portablePreference(key, workspace.settings?.[field]);
    if (value !== undefined) add(`preference:${key}`, value);
  }
  const goals = portableWorkspaceGoals(workspace.settings);
  if (goals) add(WORKSPACE_GOALS, goals);
  const portableProviders = new Map();
  for (const provider of workspace.providers || []) {
    const definition = portableProvider(provider);
    if (definition) {
      add(`provider:${definition.id}`, definition);
      portableProviders.set(definition.id, definition);
    }
  }
  for (const agent of workspace.agents || []) {
    if (!RECORD_ID.test(agent.id ?? '')) continue;
    const voice = portableVoice(agent.voiceProfile, portableProviders);
    if (voice) add(`voice:${agent.id}`, voice);
    const codexRoute = agent.transport === 'local-opencode' && portableCodexRoute(agent);
    if (codexRoute) add(`codex-route:${agent.id}`, codexRoute);
    const providerRoute = ['browser', 'local-opencode'].includes(agent.transport) && portableProviderRoute(agent.model, portableProviders, agent.modelReasoningEffort);
    if (providerRoute) add(`provider-route:${agent.id}`, providerRoute);
  }
  for (const [lineageId, history] of workspace.datedMemoryHistories || []) if (history.length) add(`dated-memory:${lineageId}`, history);
  for (const item of restoredWorkspaceDocuments(workspace)) {
    const document = workspaceDocument(item?.path, item?.content);
    if (document) add(workspaceDocumentKey(document.path), document);
  }
  return Object.assign(records, projectWorkspaceMedia(workspace, workspace.mediaFiles));
}

export async function projectGoogleWorkspaceBackupRecords(snapshot) {
  let portable = snapshot;
  if (snapshot.memoryFacts?.length) {
    const { prepareLocalFactsForDatedBackup } = await import('./local-memory-facts.mjs');
    portable = { ...snapshot, privateFiles: await prepareLocalFactsForDatedBackup(snapshot.privateFiles, snapshot.memoryFacts) };
  }
  return projectGoogleWorkspaceRecords({ ...portable, datedMemoryHistories: await datedMemoryBackupHistories(portable) });
}

/** Merge by stable record ID without guessing which device’s concurrent edit is newer. */
export function mergeGoogleWorkspaceRecords({ base, local, remote }) {
  const records = {};
  const conflicts = [];
  for (const key of new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)])) {
    const before = Object.hasOwn(base, key) ? base[key] : undefined;
    const here = Object.hasOwn(local, key) ? local[key] : undefined;
    const there = Object.hasOwn(remote, key) ? remote[key] : undefined;
    const alternative = alternativeAgentRoute(key);
    let merged = here;
    if (datedMemoryRecordKey(key) && !sameRecord(here, there)) {
      const localHistory = here || [], remoteHistory = there || [], prior = before || [];
      if (datedMemoryHistoryExtends(prior, localHistory) && datedMemoryHistoryExtends(prior, remoteHistory) &&
          datedMemoryHistoryExtends(localHistory, remoteHistory)) merged = there;
      else if (!datedMemoryHistoryExtends(prior, localHistory) || !datedMemoryHistoryExtends(prior, remoteHistory) ||
          !datedMemoryHistoryExtends(remoteHistory, localHistory)) {
        conflicts.push({ key, local: here ?? null, remote: there ?? null });
      }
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
    else if (folderReviewRecordKey(key) && isEditReview(here) && sameFolderRequest(here, there) &&
        (here.status === 'pending') !== (there.status === 'pending')) merged = here.status === 'pending' ? there : here;
    else if (folderDecisionRecordKey(key) && [here, there, before].filter(Boolean).every(decision =>
        settledFolderEdit(local[folderReviewForDecision(key)], decision) || settledFolderEdit(remote[folderReviewForDecision(key)], decision))) merged = undefined;
    else if (folderDecisionRecordKey(key) && here && there && folderDecisionMatches(here.reviewed, there)) {
      if (here.decision !== there.decision) merged = here.decision === 'deny' ? here : there;
      else merged = Date.parse(here.requestedAt) <= Date.parse(there.requestedAt) ? here : there;
    }
    else if (projectRecordKey(key) && (here === undefined || there === undefined)) merged = here ?? there;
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
    else if (sameRecord(here, there) || sameRecord(there, before)) merged = here;
    else if (sameRecord(here, before) && there !== undefined) merged = there;
    else conflicts.push({ key, local: here ?? null, remote: there ?? null });
    if (merged !== undefined) Object.defineProperty(records, key, { value: merged, enumerable: true, writable: true });
  }
  return { records, conflicts };
}

export function googleWorkspaceRecordChanges(from, to) {
  return [...new Set([...Object.keys(from), ...Object.keys(to)])].flatMap(key => {
    const before = Object.hasOwn(from, key) ? from[key] : null;
    const after = Object.hasOwn(to, key) ? to[key] : null;
    return sameRecord(before, after) ? [] : [{ key, before, after }];
  });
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
export const workspaceMediaPurpose = 'google-workspace-media';
const hasCompleteWorkspaceRecords = purpose => [RECORD_BACKUP, GOAL_RECORD_BACKUP, VOICE_RECORD_BACKUP, PROJECT_RECORD_BACKUP,
  CODEX_ROUTE_RECORD_BACKUP, DATED_MEMORY_RECORD_BACKUP, ASSISTANT_MODEL_RECORD_BACKUP, MESSAGE_MOVE_RECORD_BACKUP,
  TRANSCRIPT_RECORD_BACKUP, CHAT_MODE_RECORD_BACKUP, PROVIDER_ROUTE_RECORD_BACKUP, REPLY_PROGRESS_RECORD_BACKUP,
  REPLY_STOP_RECORD_BACKUP, FOLDER_REVIEW_RECORD_BACKUP, REPLY_TRANSFER_RECORD_BACKUP, DISCUSSION_TRANSFER_RECORD_BACKUP, HF_OAUTH_RECORD_BACKUP, PROVIDER_EFFORT_RECORD_BACKUP, FOLDER_EDIT_RECORD_BACKUP].includes(purpose);
export const isGoogleWorkspaceRecordPurpose = value => hasCompleteWorkspaceRecords(value) ||
  [DOCUMENT_RECORD_BACKUP, PREFERENCES_RECORD_BACKUP, LEGACY_RECORD_BACKUP].includes(value);

export async function sealGoogleWorkspaceRecords({ subject, baseFileId, records, blobs }, key, crypto = globalThis.HexiGridBrowserCrypto) {
  if (!validGoogleWorkspaceFileId(baseFileId) || !plainRecord(records)) throw new Error('Invalid workspace record revision.');
  const purpose = Object.entries(records).some(([key, record]) =>
    folderReviewRecordKey(key) && ['write', 'replace'].includes(record?.operation) ||
    folderDecisionRecordKey(key) && ['write', 'replace'].includes(record?.reviewed?.operation)) ? FOLDER_EDIT_RECORD_BACKUP
    : Object.entries(records).some(([key, record]) => providerRouteRecordKey(key) && record?.modelReasoningEffort) ? PROVIDER_EFFORT_RECORD_BACKUP
    : Object.entries(records).some(([key, record]) => key.startsWith('provider:') && record?.apiStyle === 'huggingface-oauth') ? HF_OAUTH_RECORD_BACKUP
    : Object.entries(records).some(([key, record]) => transferRecordKey(key) && record?.discussion) ? DISCUSSION_TRANSFER_RECORD_BACKUP
    : Object.entries(records).some(([key, record]) =>
      transferRequestKey(key) || transferRecordKey(key) || (replyProgressRecordKey(key) && (record?.canTransfer || record?.status === 'transferred'))) ? REPLY_TRANSFER_RECORD_BACKUP
    : Object.keys(records).some(key => folderReviewRecordKey(key) || folderDecisionRecordKey(key)) ? FOLDER_REVIEW_RECORD_BACKUP
    : Object.keys(records).some(replyStopRecordKey) ? REPLY_STOP_RECORD_BACKUP
    : Object.keys(records).some(replyProgressRecordKey) ? REPLY_PROGRESS_RECORD_BACKUP
    : Object.keys(records).some(providerRouteRecordKey) ? PROVIDER_ROUTE_RECORD_BACKUP
    : Object.keys(records).some(chatModeRecordKey) ? CHAT_MODE_RECORD_BACKUP
    : Object.keys(records).some(transcriptRecordKey) ? TRANSCRIPT_RECORD_BACKUP
    : Object.entries(records).some(([key, item]) => key.startsWith('message:') && item?.movedToRoomId) ? MESSAGE_MOVE_RECORD_BACKUP
    : Object.hasOwn(records, ASSISTANT_MODEL_RECORD) ? ASSISTANT_MODEL_RECORD_BACKUP
    : Object.keys(records).some(datedMemoryRecordKey) ? DATED_MEMORY_RECORD_BACKUP
    : Object.keys(records).some(codexRouteRecordKey) ? CODEX_ROUTE_RECORD_BACKUP
    : Object.keys(records).some(projectRecordKey) ? PROJECT_RECORD_BACKUP
    : Object.keys(records).some(voiceRecordKey) ? VOICE_RECORD_BACKUP
    : Object.hasOwn(records, WORKSPACE_GOALS) ? GOAL_RECORD_BACKUP : RECORD_BACKUP;
  const envelope = await crypto.encryptWithPassphrase({ subject, baseFileId, records, ...(blobs && Object.keys(blobs).length ? { blobs } : {}) }, key, purpose);
  if (envelope.ciphertext?.length > 64 * 1024 * 1024) throw new Error('The encrypted workspace revision is too large. Your local records were kept.');
  return envelope;
}

export async function openGoogleWorkspaceRecords({ subject, envelope }, key, crypto = globalThis.HexiGridBrowserCrypto) {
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

/** Only advance the local base after both the cloud publication and the guarded local write succeed. */
export async function synchronizeGoogleWorkspaceRecords({ local, cloud, review }) {
  const [{ records: projected, fileId, documentsReady, mediaReady, datedMemoryLineages }, head] = await Promise.all([local.read(), cloud.head()]);
  const sharesVoices = Object.keys(head.records).some(voiceRecordKey) ||
    Object.entries(projected).some(([key, voice]) => voiceRecordKey(key) && selectedVoice(voice));
  const here = sharesVoices ? projected : withoutVoiceRecords(projected);
  if (fileId && fileId === head.fileId && documentsReady !== false && mediaReady !== false && !head.migrateDocuments && sameRecord(here, head.records)) return { status: 'in-sync' };
  let base = !fileId || fileId === head.baseFileId ? await cloud.read(head.baseFileId)
    : fileId === head.fileId ? head.records : await cloud.read(fileId);
  if (!plainRecord(base)) throw new Error('The previous workspace revision could not be opened. Your local edits were kept.');
  if (!sharesVoices) base = withoutVoiceRecords(base);
  const missingBases = Object.keys(here).filter(key => hasLegacyBase(key) && !Object.hasOwn(base, key) &&
    Object.hasOwn(head.records, key) && !sameRecord(here[key], head.records[key]));
  if (missingBases.length) {
    const root = await cloud.read(head.baseFileId);
    base = { ...base, ...Object.fromEntries(missingBases.filter(key => root?.[key]).map(key => [key, root[key]])) };
  }
  const current = { ...Object.fromEntries(Object.entries(base).filter(([key]) =>
    (documentsReady === false && isWorkspaceDocumentKey(key)) || (mediaReady === false && mediaRecordKey(key)))), ...here };
  const { records, conflicts } = mergeGoogleWorkspaceRecords({ base, local: current, remote: head.records });
  const historyConflicts = new Set(conflicts.filter(({ key }) => datedMemoryRecordKey(key)).map(({ key }) => key));
  if (Array.isArray(datedMemoryLineages)) {
    const owned = new Set(datedMemoryLineages.map(lineageId => `dated-memory:${lineageId}`));
    for (const key of Object.keys(head.records)) if (datedMemoryRecordKey(key) && !owned.has(key)) historyConflicts.add(key);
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
  const nextFileId = !head.migrateDocuments && sameRecord(records, head.records) ? head.fileId : await cloud.publish(head, records, local.readMedia);
  const changes = googleWorkspaceRecordChanges(here, records).filter(({ key }) => !historyConflicts.has(key));
  const mediaData = {};
  for (const { key, after } of changes) {
    if (mediaRecordKey(key) && after && !Object.hasOwn(mediaData, after.sha256)) mediaData[after.sha256] = await cloud.media(nextFileId, key, after);
  }
  if (nextFileId !== fileId || changes.length || documentsReady === false || mediaReady === false) {
    await local.commit({ expectedFileId: fileId, fileId: nextFileId, changes, ...(Object.keys(mediaData).length ? { mediaData } : {}) });
  }
  return { status: 'synced', ...(historyConflicts.size && { datedMemoryConflicts: historyConflicts.size }) };
}

export function applyGoogleWorkspaceRecordChanges(workspace, changes, { busyChat = () => false, validateNote, folderActionForReview } = {}) {
  const invalid = () => { throw Object.assign(new Error('Invalid synced workspace record.'), { status: 400 }); };
  const conflict = () => { throw Object.assign(new Error('Workspace records changed during sync. Your local edits were kept.'), { status: 409 }); };
  if (!Array.isArray(changes) || changes.length > 50_000 || new Set(changes.map(change => change?.key)).size !== changes.length) invalid();
  const current = projectGoogleWorkspaceRecords(workspace, { folderActionForReview });
  const rooms = new Map(workspace.rooms.map(room => [room.id, room]));
  const notes = new Map(workspace.memories.map(note => [note.id, note]));
  const providers = new Map((workspace.providers || []).map(provider => [provider.id, provider]));
  const agents = new Map((workspace.agents || []).map(agent => [agent.id, agent]));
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
    if (!room) conflict();
    if (!changedMessages.has(id)) {
      room = { ...room, messages: [...room.messages] };
      rooms.set(id, room);
      changedMessages.add(id);
    }
    return room.messages;
  };
  const settings = { ...workspace.settings };
  const changingRoutes = new Map(changes.filter(change => alternativeAgentRoute(String(change?.key))).map(change => [change.key, change.after]));
  const routeOrder = change => alternativeAgentRoute(String(change?.key)) ? (change.after === null ? 1 : 2) : 0;
  const sorted = [...changes].sort((left, right) => routeOrder(left) - routeOrder(right) || String(left?.key).localeCompare(String(right?.key)));
  const setAgentRoute = (agent, route) => {
    const bindings = agent.bindings ? { bindings: { ...agent.bindings, cognition: { ...agent.bindings.cognition, model: route.model } } } : {};
    agents.set(agent.id, { ...agent, ...route, ...bindings });
  };
  for (const change of sorted) {
    if (!plainRecord(change) || typeof change.key !== 'string' || !Object.hasOwn(change, 'before') || !Object.hasOwn(change, 'after')) invalid();
    const { key, before, after } = change;
    if (!sameRecord(Object.hasOwn(current, key) ? current[key] : null, before)) conflict();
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
    if (!RECORD_ID.test(id ?? '') || extra !== undefined || after === null || !plainRecord(after)) invalid();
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
    if (kind === 'codex-route' && messageId === undefined) {
      const route = portableCodexRoute(after);
      if (!route || !sameRecord(route, after)) invalid();
      const agent = agents.get(id);
      if (!agent) continue;
      // A newly synced profile has no model. A device's existing different
      // connection cannot be reassigned by an incoming Codex record.
      if (before === null && (agent.model || !['browser', 'local-opencode'].includes(agent.transport))) conflict();
      setAgentRoute(agent, { ...route, transport: 'local-opencode', harness: 'codex' });
      continue;
    }
    if (kind === 'provider-route' && messageId === undefined) {
      const allowed = new Map([...providers].map(([id, provider]) => [id, portableProvider(provider)]));
      const route = portableProviderRoute(after.model, allowed, after.modelReasoningEffort);
      if (!route || !sameRecord(route, after)) invalid();
      const agent = agents.get(id);
      if (!agent) continue;
      if (!['browser', 'local-opencode'].includes(agent.transport) || (before === null && agent.model && agent.model !== route.model)) conflict();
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
    if (kind === 'provider' && messageId === undefined && id === after.id) {
      const incoming = portableProvider(after);
      if (!incoming || !sameRecord(incoming, after)) invalid();
      const existing = providers.get(id);
      const previous = portableProvider(existing);
      if (existing && (!previous || previous.baseUrl !== incoming.baseUrl || previous.apiStyle !== incoming.apiStyle)) conflict();
      if (previous?.chatGPTWorkspaceKey && incoming.chatGPTWorkspaceKey && previous.chatGPTWorkspaceKey !== incoming.chatGPTWorkspaceKey) conflict();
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
    if (busyChat(id, kind)) conflict();
    if (kind === 'work-mode') {
      if ((messageId !== undefined && !RECORD_ID.test(messageId)) || !isChatWorkMode(after.mode) || !sameRecord(after, { mode: after.mode })) invalid();
      const room = rooms.get(id);
      if (!room) conflict();
      rooms.set(id, messageId === undefined
        ? { ...room, workMode: after.mode }
        : { ...room, agentWorkModes: { ...room.agentWorkModes, [messageId]: after.mode } });
    } else if (kind === 'scope') {
      const project = portableMemoryProject(after.projectId);
      if (!project || !sameRecord(project, after)) invalid();
      if (messageId === undefined) {
        if (!rooms.has(id)) conflict();
        rooms.set(id, { ...rooms.get(id), memoryProjectId: project.projectId });
      } else {
        if (!RECORD_ID.test(messageId) || !project.projectId) invalid();
        const messageKey = `message:${id}:${messageId}`;
        const roomId = messageRooms.get(messageKey) ?? current[messageKey]?.movedToRoomId ?? id;
        if (roomId !== id && busyChat(roomId, kind)) conflict();
        const messages = editMessages(roomId);
        if (!scopedMessageIndexes.has(roomId)) {
          scopedMessageIndexes.set(roomId, new Map(messages.map((message, index) => [message.id, index])));
        }
        const index = scopedMessageIndexes.get(roomId).get(messageId);
        if (index === undefined || messages[index].role !== 'user') conflict();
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
      if (after.movedToRoomId !== undefined && (typeof after.movedToRoomId !== 'string' || !RECORD_ID.test(after.movedToRoomId) ||
          after.movedToRoomId === id || after.role === 'system')) invalid();
      const previousRoomId = before?.movedToRoomId ?? id;
      const targetRoomId = after.movedToRoomId ?? id;
      if ((previousRoomId !== id && busyChat(previousRoomId, kind)) ||
          (targetRoomId !== id && targetRoomId !== previousRoomId && busyChat(targetRoomId, kind))) conflict();
      let previous;
      if (before && previousRoomId !== targetRoomId) {
        const priorMessages = editMessages(previousRoomId);
        const index = priorMessages.findIndex(message => message.id === messageId);
        if (index === -1) conflict();
        [previous] = priorMessages.splice(index, 1);
      }
      const messages = editMessages(targetRoomId);
      const index = messages.findIndex(message => message.id === messageId);
      const portable = portableRoomMessage(after);
      if (targetRoomId !== id) portable.workspaceOriginRoomId = id;
      if (previous) Object.assign(portable, pick(previous, ['delivery', 'transport', 'memoryProjectId']));
      if (index !== -1 && (previous || !before)) conflict();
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

export function cacheImportedGoogleWorkspaceRoot(cache, fileId, records) {
  const blobs = {};
  for (const [key, item] of Object.entries(records)) if (mediaRecordKey(key)) blobs[item.sha256] = [];
  if (cache.size >= 3 && !cache.has(fileId)) cache.delete(cache.keys().next().value);
  cache.set(fileId, { records, blobs, migrateDocuments: Object.keys(records).some(key => mediaRecordKey(key) || isWorkspaceDocumentKey(key)) });
}

export function googleWorkspaceRecordCloud({ keys, record, drive, subject, cache, checkAccount }, crypto = globalThis.HexiGridBrowserCrypto) {
  let rootMedia;
  const cacheRevision = (id, revision) => {
    if (cache.size >= 3 && !cache.has(id)) cache.delete([...cache.keys()].find(key => key !== record.fileId));
    cache.set(id, revision);
  };
  const openRootBackup = async envelope => {
    const snapshot = await crypto.decryptWithPassphrase(envelope, record.key, 'google-workspace');
    checkAccount();
    if (snapshot.settings?.auth?.googleSubject !== subject) throw new Error('The original backup belongs to a different account.');
    // Keep inline media only for this sync, outside the shared revision cache.
    rootMedia = snapshot.privateFiles?.files?.filter(file => file.area === 'media') ?? [];
    return snapshot;
  };
  const load = async id => {
    checkAccount();
    if (cache.has(id)) return cache.get(id);
    const envelope = await drive.downloadWorkspaceBackup(id);
    checkAccount();
    let records, blobs = {};
    if (id === record.fileId) {
      const snapshot = await openRootBackup(envelope);
      records = await projectGoogleWorkspaceBackupRecords(snapshot);
      for (const [key, item] of Object.entries(records)) if (mediaRecordKey(key)) blobs[item.sha256] = [];
    } else {
      const revision = await openGoogleWorkspaceRecords({ subject, envelope }, record.key, crypto);
      if (revision.baseFileId !== record.fileId) throw new Error('The workspace record belongs to another backup.');
      records = revision.records;
      blobs = revision.blobs || {};
      if (!hasCompleteWorkspaceRecords(envelope.purpose)) {
        const { records: root, blobs: rootBlobs } = await load(record.fileId);
        blobs = rootBlobs;
        const addFromRoot = key => mediaRecordKey(key) || (envelope.purpose !== DOCUMENT_RECORD_BACKUP && isWorkspaceDocumentKey(key)) || (envelope.purpose === LEGACY_RECORD_BACKUP && expandedRecord(key));
        records = { ...Object.fromEntries(Object.entries(root).filter(([key]) => addFromRoot(key))), ...records };
      }
      // The authenticated snapshot supplies values omitted from older revisions.
      const { records: root } = await load(record.fileId);
      const rootRoutes = {
        ...(envelope.purpose !== CODEX_ROUTE_RECORD_BACKUP ? codexRouteRecords(root) : {}),
        ...(envelope.purpose !== PROVIDER_ROUTE_RECORD_BACKUP ? providerRouteRecords(root) : {}),
      };
      records = { ...Object.fromEntries(Object.entries(rootRoutes).filter(([key]) => !Object.hasOwn(records, alternativeAgentRoute(key)))), ...records };
      if (envelope.purpose !== DATED_MEMORY_RECORD_BACKUP) records = { ...datedMemoryRecords(root), ...records };
      if (envelope.purpose !== TRANSCRIPT_RECORD_BACKUP) records = { ...transcriptRecords(root), ...records };
      if (envelope.purpose !== CHAT_MODE_RECORD_BACKUP) records = { ...chatModeRecords(root), ...records };
      if (!Object.hasOwn(records, ASSISTANT_MODEL_RECORD) && Object.hasOwn(root, ASSISTANT_MODEL_RECORD)) {
        records = { ...records, [ASSISTANT_MODEL_RECORD]: root[ASSISTANT_MODEL_RECORD] };
      }
    }
    checkAccount();
    const loaded = { records, blobs, migrateDocuments: !hasCompleteWorkspaceRecords(envelope.purpose) && Object.keys(records).some(key =>
      mediaRecordKey(key) || (envelope.purpose !== DOCUMENT_RECORD_BACKUP && isWorkspaceDocumentKey(key))) };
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
      if (!Array.isArray(parts) || parts.length > 8 || !parts.every(validGoogleWorkspaceFileId)) throw new Error('The synced media reference is invalid.');
      if (!parts.length) {
        if (!rootMedia) await openRootBackup(await drive.downloadWorkspaceBackup(record.fileId));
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
        for (const [key, item] of Object.entries(records)) {
          if (!mediaRecordKey(key) || Object.hasOwn(blobs, item.sha256)) continue;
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
        const routes = codexRouteRecords(records);
        const providerRoutes = providerRouteRecords(records);
        const memories = datedMemoryRecords(records);
        const transcripts = transcriptRecords(records);
        const chatModes = chatModeRecords(records);
        const root = Object.keys(routes).length || Object.keys(providerRoutes).length || Object.keys(memories).length || Object.keys(transcripts).length ||
          Object.keys(chatModes).length || Object.hasOwn(records, ASSISTANT_MODEL_RECORD)
          ? (await load(head.baseFileId)).records : {};
        const unchangedRoutes = sameRecord(routes, codexRouteRecords(root));
        const unchangedProviderRoutes = sameRecord(providerRoutes, providerRouteRecords(root));
        const unchangedMemories = sameRecord(memories, datedMemoryRecords(root));
        const unchangedTranscripts = sameRecord(transcripts, transcriptRecords(root));
        const unchangedChatModes = sameRecord(chatModes, chatModeRecords(root));
        const unchangedAssistant = records[ASSISTANT_MODEL_RECORD] === root[ASSISTANT_MODEL_RECORD];
        // Keep old clients compatible when the snapshot already contains the same choices.
        const sealedRecords = Object.fromEntries(Object.entries(records).filter(([key]) =>
          !(unchangedRoutes && codexRouteRecordKey(key)) && !(unchangedProviderRoutes && providerRouteRecordKey(key)) && !(unchangedMemories && datedMemoryRecordKey(key)) &&
          !(unchangedTranscripts && transcriptRecordKey(key)) && !(unchangedChatModes && chatModeRecordKey(key)) &&
          !(unchangedAssistant && key === ASSISTANT_MODEL_RECORD)));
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
