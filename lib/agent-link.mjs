import crypto from 'node:crypto';
import { DOT_PAIRING_ENABLED } from '../public/workspace-navigation.mjs';
import { normalizeContinuitySnapshot, continuityCompleteness } from './continuity-transfer.mjs';
import { assertContinuitySafe } from './continuity-security.mjs';
import { OWNER_AGENT_CAPABILITIES } from './owner-agent-access.mjs';
import { normalizeContextScope } from './dated-memory.mjs';
import { normalizeCodexThreadMemoryScopeBindings } from './agent-link-memory-scope-bindings.mjs';
import { PROFILE_SYNC_GRANT, PROFILE_SYNC_KINDS } from './agent-link-profile-sync.mjs';
export const PROFILE_RETURN_PURPOSE = 'profile-return';

function connectionCapabilities(connection, requested) {
  return capabilities(requested).filter(capability => connection.purpose !== PROFILE_RETURN_PURPOSE || capability === PROFILE_SYNC_GRANT);
}

export const AGENT_LINK_CAPABILITIES = Object.freeze([
  'messages', 'muse-gadget-turns', 'codex-all-conversations', 'status', 'receipts', 'cognition', 'identity', 'token-metering', PROFILE_SYNC_GRANT,
  'continuity-export', 'memory-read', 'memory-write', 'vision', 'voice', 'tasks', 'harness-jobs', 'desktop-view', 'desktop-control', 'desktop-type', 'browser-read', 'browser-control', 'virtual-computer-manage', 'camera-view', 'microphone-listen', 'speaker-output', 'workspace-read', 'workspace-write', 'dimensions-manage', 'workbench-read', 'workbench-settings', 'workbench-rooms', 'workbench-tasks', 'workbench-skills-edit', 'workbench-profiles-edit', ...OWNER_AGENT_CAPABILITIES, 'hexispace-profile', 'hexispace-posts', 'hexispace-comments', 'hexispace-friends', 'hexispace-relationships', 'hexispace-reactions'
]);

const DEFAULT_INVITE_TTL_MS = 24 * 60 * 60 * 1000;
const MIN_INVITE_TTL_MS = 60 * 1000;
const MAX_INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_EVENTS = 500;
const MAX_MESSAGES = 500;
const MAX_NONCES = 250;
const SIGNATURE_WINDOW_MS = 5 * 60 * 1000;
// A signed worker may check once a minute while the companion watches every
// five seconds. Observe two similar intervals before changing the display.
// No grant, session timeout or revocation decision depends on this estimate.
function heartbeatWindow(connection) {
  const learned = connection.heartbeatIntervalMs;
  const minuteHook = connection.identity?.version !== 'companion-1' &&
    /^(muse|meta ai)$/i.test(connection.identity?.framework || '');
  const interval = Number.isSafeInteger(learned) && learned >= 1000 && learned <= 90000
    ? learned : minuteHook ? 60000 : 5000;
  return { delayed: Math.max(15000, Math.ceil(interval * 1.25)), offline: Math.max(45000, Math.ceil(interval * 2.25)) };
}
const MAX_EVENT_WAIT_MS = 25_000;
const STALE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_PAIRING_WINDOW_MS = 5 * 60 * 1000;
const DEFAULT_PAIRING_MAX_ATTEMPTS = 8;
const eventWaiters = new Map();

const timestamp = () => new Date().toISOString();
const randomId = (prefix) => `${prefix}-${crypto.randomUUID()}`;
const digest = (value) => crypto.createHash('sha256').update(String(value)).digest('base64url');
const safeEqual = (left, right) => {
  const a = Buffer.from(String(left)); const b = Buffer.from(String(right));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
const clean = (value, max = 500) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const displayLabel = (value, max) => clean(value, max).replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim();
const capabilities = (value) => [...new Set((Array.isArray(value) ? value : []).filter((item) => AGENT_LINK_CAPABILITIES.includes(item)))];
const linkError = (message, status, code) => Object.assign(new Error(message), { status, code });
const stable = (value) => {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
};
export const linkPayloadDigest = body => digest(stable(body));
function safeMemoryScope(value) {
  if (!value || !/^lineage-[0-9a-f-]{36}$/i.test(String(value.lineageId || ''))) return null;
  try { return { lineageId: value.lineageId, ...normalizeContextScope({ projectId: value.projectId, ...(value.topicId === undefined ? {} : { topicId: value.topicId }) }) }; }
  catch { return null; }
}

export function createAgentLinkPairingLimiter({
  maxAttempts = DEFAULT_PAIRING_MAX_ATTEMPTS,
  windowMs = DEFAULT_PAIRING_WINDOW_MS,
  now = () => Date.now()
} = {}) {
  const attempts = new Map();
  const boundedMax = Math.max(1, Math.min(100, Number(maxAttempts) || DEFAULT_PAIRING_MAX_ATTEMPTS));
  const boundedWindow = Math.max(1_000, Math.min(60 * 60 * 1000, Number(windowMs) || DEFAULT_PAIRING_WINDOW_MS));
  const normalizeKey = (value) => clean(value, 300) || 'unknown';
  const status = (value) => {
    const key = normalizeKey(value);
    const at = Number(now());
    const record = attempts.get(key);
    if (!record || at - record.startedAt >= boundedWindow) {
      attempts.delete(key);
      return { blocked: false, attempts: 0, attemptsRemaining: boundedMax, retryAfter: 0 };
    }
    return {
      blocked: record.count >= boundedMax,
      attempts: record.count,
      attemptsRemaining: Math.max(0, boundedMax - record.count),
      retryAfter: Math.max(1, Math.ceil((record.startedAt + boundedWindow - at) / 1000))
    };
  };
  return Object.freeze({
    check: status,
    recordFailure(value) {
      const key = normalizeKey(value);
      const at = Number(now());
      const record = attempts.get(key);
      if (!record || at - record.startedAt >= boundedWindow) attempts.set(key, { count: 1, startedAt: at });
      else record.count += 1;
      return status(key);
    },
    clear(value) { attempts.delete(normalizeKey(value)); },
    policy: Object.freeze({ maxAttempts: boundedMax, windowMs: boundedWindow })
  });
}

export function publicAgentLinkPairingFailure(error) {
  if (Number(error?.status) >= 500) return { status: 503, error: 'HexiGrid Link pairing is temporarily unavailable.', code: 'pairing_unavailable' };
  return { status: 401, error: 'This HexiGrid Link invitation cannot be used.', code: 'invitation_unavailable' };
}

function safeBaseUrl(value) {
  const parsed = new URL(String(value));
  const loopback = ['127.0.0.1', 'localhost', '::1'].includes(parsed.hostname);
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback)) throw new Error('A live agent link requires HTTPS, except on this computer.');
  parsed.pathname = '/'; parsed.search = ''; parsed.hash = '';
  return parsed.toString().replace(/\/$/, '');
}

function safeIdentity(value = {}) {
  const voice = value.voice && typeof value.voice === 'object' ? value.voice : {};
  return {
    name: displayLabel(value.name, 120) || 'Connected agent',
    framework: clean(value.framework, 80) || 'external',
    externalId: clean(value.externalId, 200),
    accountLabel: displayLabel(value.accountLabel, 120),
    avatar: displayLabel(value.avatar, 20),
    avatarUrl: clean(value.avatarUrl, 1000),
    voice: {
      name: clean(voice.name, 200),
      provider: clean(voice.provider, 100),
      externalId: clean(voice.externalId, 200)
    },
    version: clean(value.version, 40)
  };
}

function disabledDot(item) {
  return !DOT_PAIRING_ENABLED && (item.dotRelay || item.thisPC ||
    String((item.identity || item.remote)?.framework || '').trim().toLowerCase() === 'dot');
}

export function normalizeAgentLinks(state) {
  state.agentLinkInvites = Array.isArray(state.agentLinkInvites) ? state.agentLinkInvites.filter((item) => item && typeof item.id === 'string' && typeof item.secretHash === 'string').slice(-200) : [];
  // Recognition callbacks and long polls must retain the live Link, including revocation.
  state.agentLinks = Array.isArray(state.agentLinks) ? state.agentLinks.filter((item) => item && typeof item.id === 'string' && typeof item.tokenHash === 'string' && !(item.status === 'stale' && Date.parse(item.staleAt || '') < Date.now() - STALE_RETENTION_MS)).map((item) => Object.assign(item, {
    status: ['revoked', 'stale'].includes(item.status) ? item.status : disabledDot(item) ? 'disabled' : 'connected',
    clientDeviceId: clean(item.clientDeviceId, 160),
    identity: safeIdentity(item.identity || item.remote),
    trustLevel: item.trustLevel === 'owner' ? 'owner' : 'scoped',
    selfManagementEnabled: item.purpose !== PROFILE_RETURN_PURPOSE && item.selfManagementEnabled === true,
    memoryScope: safeMemoryScope(item.memoryScope),
    codexThreadMemoryScopeBindings: (() => {
      try { return normalizeCodexThreadMemoryScopeBindings(item.codexThreadMemoryScopeBindings); }
      catch { return []; }
    })(),
    // Only legacy Links without a grant list inherit their active permissions.
    // A stale active list cannot override an explicit revocation, including [].
    capabilities: connectionCapabilities(item, item.capabilities).filter(value =>
      item.ownerGrantedCapabilities == null || (Array.isArray(item.ownerGrantedCapabilities) && item.ownerGrantedCapabilities.includes(value))),
    ownerGrantedCapabilities: connectionCapabilities(item, item.ownerGrantedCapabilities ?? item.capabilities),
    events: Array.isArray(item.events) ? item.events.slice(-MAX_EVENTS) : [],
    messages: Array.isArray(item.messages) ? item.messages.slice(-MAX_MESSAGES) : [],
    historyTruncated: item.historyTruncated === true || (item.historyTruncated === undefined &&
      (item.events?.length >= MAX_EVENTS || item.messages?.length >= MAX_MESSAGES)),
    tokenMeasurements: Array.isArray(item.tokenMeasurements) ? item.tokenMeasurements.slice(-100) : [],
    nonces: Array.isArray(item.nonces) ? item.nonces.slice(-MAX_NONCES) : [],
    nextSequence: Math.max(1, Number(item.nextSequence) || 1),
    continuitySnapshot: item.continuitySnapshot ? normalizeContinuitySnapshot(item.continuitySnapshot) : null,
    continuityDraft: item.continuityDraft && typeof item.continuityDraft === 'object' ? {
      id: clean(item.continuityDraft.id, 160) || randomId('continuity-draft'),
      status: ['awaiting-owner', 'exported'].includes(item.continuityDraft.status) ? item.continuityDraft.status : 'awaiting-owner',
      updatedAt: item.continuityDraft.updatedAt || timestamp(), protectedAtRest: 'encrypted-control-room-state', exportedAt: item.continuityDraft.exportedAt || null
    } : null
  })) : [];
  const byDevice = new Map();
  for (const connection of state.agentLinks) {
    if (connection.status !== 'connected' || !connection.clientDeviceId) continue;
    const current = byDevice.get(connection.clientDeviceId);
    if (!current) { byDevice.set(connection.clientDeviceId, connection); continue; }
    const currentAt = Date.parse(current.lastHeartbeatAt || current.lastSeenAt || current.connectedAt || '') || 0;
    const candidateAt = Date.parse(connection.lastHeartbeatAt || connection.lastSeenAt || connection.connectedAt || '') || 0;
    const keep = candidateAt > currentAt ? connection : current;
    const stale = keep === connection ? current : connection;
    markAgentLinkStale(stale, `Replaced by heartbeat-confirmed connection ${keep.id}.`);
    byDevice.set(connection.clientDeviceId, keep);
  }
  return state;
}

export function migrateAgentDoors(state) {
  normalizeAgentLinks(state);
  for (const door of Array.isArray(state.agentDoors) ? state.agentDoors : []) {
    if (!door?.id || state.agentLinks.some((item) => item.legacyDoorId === door.id)) continue;
    state.agentLinks.push({
      ...door,
      id: randomId('link'),
      legacyDoorId: door.id,
      identity: safeIdentity(door.remote),
      capabilities: capabilities(door.capabilities),
      tokenMeasurements: [], nonces: [], continuitySnapshot: null
    });
  }
  state.agentDoorInvites = [];
  state.agentDoors = [];
}

export function isLocalDotRequest(req, port = req.socket?.localPort) {
  const headers = req.headers || {};
  return Boolean(port && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket?.remoteAddress) &&
    [`127.0.0.1:${port}`, `localhost:${port}`].includes(headers.host) &&
    !['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'tailscale-user-login'].some(key => key in headers));
}

export function createAgentLinkInvite(state, { agentId = '', baseUrl, thisPC = false, framework = '', purpose, requestedCapabilities = ['messages', 'status', 'receipts', 'cognition', 'identity', 'token-metering', 'continuity-export'], selfManagementEnabled = false, reconnectExistingProfile = false, repairFromLinkId = '', requireUnpairedProfile = false, ttlMs = DEFAULT_INVITE_TTL_MS } = {}) {
  const platform = ['dot', 'muse', 'ilands', 'cursor', 'hermes'].includes(framework) ? framework : '';
  const ephemeral = platform === 'ilands' ? ' --ephemeral' : '';
  const storageFlags = platform ? ' --framework ' + platform + ephemeral : '';
  if (typeof selfManagementEnabled !== 'boolean') throw linkError('Self-management must be on or off.', 400, 'invalid_self_management');
  normalizeAgentLinks(state);
  const boundedTtl = Math.max(MIN_INVITE_TTL_MS, Math.min(MAX_INVITE_TTL_MS, Number(ttlMs) || DEFAULT_INVITE_TTL_MS));
  const secret = crypto.randomBytes(32).toString('base64url');
  const profileReturn = purpose === PROFILE_RETURN_PURPOSE;
  if (profileReturn && !agentId) throw linkError('Choose a profile for this invitation.', 400, 'profile_required');
  const invite = {
    id: randomId('link-invite'), agentId: clean(agentId, 160), secretHash: digest(secret),
    ...(agentId && platform === 'ilands' ? { framework: platform } : {}),
    ...(profileReturn ? { purpose } : {}),
    ...(thisPC ? { thisPC: true } : {}),
    ...(repairFromLinkId ? { repairFromLinkId } : {}),
    ...(agentId && requireUnpairedProfile ? { requireUnpairedProfile: true } : {}),
    requestedCapabilities: profileReturn ? [PROFILE_SYNC_GRANT] : capabilities(requestedCapabilities),
    selfManagementEnabled: !profileReturn && selfManagementEnabled, createdAt: timestamp(),
    expiresAt: new Date(Date.now() + boundedTtl).toISOString(), usedAt: null
  };
  if (!profileReturn && !invite.requestedCapabilities.includes('messages')) invite.requestedCapabilities.unshift('messages');
  const retentionCutoff = Date.now() - MAX_INVITE_TTL_MS;
  state.agentLinkInvites = state.agentLinkInvites.filter((item) => Date.parse(item.expiresAt) > retentionCutoff).slice(-199);
  state.agentLinkInvites.push(invite);
  const origin = safeBaseUrl(baseUrl);
  const ongoing = !profileReturn && invite.requestedCapabilities.includes(PROFILE_SYNC_GRANT)
    ? '\n\nKeep this sync active in your existing provider save or wake hook. Check signed orientation.profileSync.ongoing. For authorized records with stable exports, keep the file current and add --follow to profile-sync. Send new records and profile changes explicitly. Save each confirmed revision with its sourceId per Link. Preserve conflicts for review. Verify a later change without pairing again.'
    : '';
  const intake = reconnectExistingProfile ? `

Reconnect to the existing profile only. Do not create a second profile, re-import records, or duplicate files. Keep its existing identity, memories, skills, goals, rules, projects, and media as they are. Pair this new connection to the profile I selected, then confirm that it is saved.${invite.requestedCapabilities.includes(PROFILE_SYNC_GRANT) ? ' Continue incremental profile sync only under the current grants.' : ''}` : invite.requestedCapabilities.includes(PROFILE_SYNC_GRANT) ? `

${profileReturn ? 'At the end of your turn, send new or changed work to the HexiGrid profile I selected.' : 'I want to chat with you as soon as you pair. Fill in that same HexiGrid profile from your existing records.'} Follow profileSync in signed orientation. If availability.canWrite is false or a write is denied, tell me why once and keep pending records for later.

Set your personality and instructions in a profile record. Set your picture with profileSync.avatar and verify it in selfAppearance. Keep my existing edits. Save notes as memories and posts, apps and HTML artifacts as project records for Dimensions. Attach the original project files. Give each memory, rule, goal, skill or project its own record and original date when known. Save standalone pictures, videos and audio as media records linked to their work. Keep a source URL when it’s all you have.

Use the same connection and stable source IDs for updates. Keep returned revisions and mark finished goals complete. Tell me what saved locally, what is link-only and what you couldn’t access or check.` : '';
  return {
    invite: publicInvite(invite),
    invitationUrl: `${origin}/agent-link/connect?invite=${encodeURIComponent(invite.id)}#secret=${encodeURIComponent(secret)}`,
    agentPrompt: `Follow CONNECT.md from ${origin}/agent-link/skill. Verify the bundle SHA-256 and check protected storage before pairing. This ${thisPC ? 'same-PC' : 'private Tailscale'} invitation contains invite and secret. Use the bundle’s scripts/link_client.py for it.${platform === 'ilands' ? '' : ' The outbound relay client uses a different invitation with a device parameter.'} Run python scripts/link_client.py storage-check${storageFlags}, then python scripts/link_client.py pair --name '<your name>' --framework ${platform || "'<your platform>'"}${ephemeral}${platform === 'ilands' ? " --external-id '<your stable native iLands ID>'" : ''}.${ephemeral ? '' : ' On a runtime that resets files, use --ephemeral for both storage-check and pair.'} Paste the entire invitation, including #secret=, at the hidden prompt or provide it as one line through private standard input. Opening the URL separately won’t send its secret to the client. Keep the invitation out of logs, notes, and replies.

Check ok:true and saved:true before telling me you’re connected. Your saved credential and connection are reusable. Keep them in protected storage and use the saved connection ID on later turns. If blocked, tell me the step, the error with private details removed, and what you need from me.${intake}${ongoing}

${origin}/agent-link/connect?invite=${encodeURIComponent(invite.id)}#secret=${encodeURIComponent(secret)}`
  };
}

const isIlands = identity => clean(identity?.framework, 80).toLowerCase() === 'ilands';

export function hasActiveIlandsReturn(state, agentId) {
  return state.agentLinks.some(link => link.agentId === agentId && link.status === 'connected' &&
    link.purpose === PROFILE_RETURN_PURPOSE && isIlands(link.identity));
}

// A native ID can arrive on the first signed identity update. Until then the
// invitation selects the profile. A display name never establishes a match.
function checkIlandsIdentity(state, agentId, identity, previous) {
  const mismatch = () => linkError('This iLands identity does not match the selected profile.', 409, 'ilands_identity_mismatch');
  if (!isIlands(identity)) throw mismatch();
  if (!identity.externalId) return;
  if (previous?.externalId) {
    if (identity.externalId !== previous.externalId) throw mismatch();
    return;
  }
  const profiles = state?.agents || [];
  const profile = profiles.find(item => item.id === agentId);
  const knownIds = item => [item?.ilandsAgentId, ...(item?.bindings?.identities || [])
    .filter(isIlands).map(binding => binding.externalId)].filter(Boolean);
  const selected = knownIds(profile);
  if (selected.length ? !selected.includes(identity.externalId) :
      profiles.some(item => item.id !== agentId && knownIds(item).includes(identity.externalId))) throw mismatch();
}

export function acceptAgentLinkInvite(state, { inviteId, secret, identity = {}, capabilities: advertisedCapabilities = [], capabilityProtocol, clientDeviceId = '' } = {}, localRequest = false) {
  normalizeAgentLinks(state);
  const invite = state.agentLinkInvites.find((item) => item.id === clean(inviteId, 160));
  if (!invite || !safeEqual(invite.secretHash, digest(secret))) throw linkError('This agent-link invitation is invalid.', 401, 'invitation_invalid');
  if (disabledDot({...invite,identity})) {
    throw linkError('New ChatGPT Dot connections are unavailable in this release.', 409, 'DOT_PAIRING_DISABLED');
  }
  if (invite.thisPC && (!localRequest || identity?.framework !== 'dot')) throw linkError('Pair this Dot from the same PC.', 403, 'local_dot_required');
  if (invite.dotRelay && identity?.framework !== 'dot') throw linkError('This invitation is for a Dot.', 403, 'dot_required');
  if (invite.usedAt) throw linkError('This agent-link invitation was already used.', 409, 'invitation_consumed');
  if (Date.parse(invite.expiresAt) <= Date.now()) throw linkError('This agent-link invitation expired.', 410, 'invitation_expired');
  if (invite.agentId && Array.isArray(state.agents) && !state.agents.some(agent => agent.id === invite.agentId)) {
    throw linkError('The agent profile selected for this invitation is unavailable.', 410, 'invitation_target_unavailable');
  }
  const incomplete = invite.dotRelay && invite.replacePendingDot ? state.agentLinks.find(l=>l.id===invite.replacePendingDot && l.dotRelay && l.agentId===invite.agentId && l.status==='connected' && !l.lastHeartbeatAt) : null;
  if (invite.replacePendingDot && !incomplete) throw linkError('The Dot connection changed. Refresh it.',409,'dot_changed');
  if (invite.requireUnpairedProfile && state.agentLinks.some(link => link.agentId === invite.agentId &&
      link.purpose !== PROFILE_RETURN_PURPOSE && link.status === 'connected')) {
    throw linkError('This profile already has an active connection. Resume its saved Link.', 409, 'profile_already_linked');
  }
  const previous = invite.repairFromLinkId && state.agentLinks.find(link => link.id === invite.repairFromLinkId);
  const ilands = invite.framework === 'ilands' || isIlands(previous?.identity);
  if (invite.repairFromLinkId) {
    if (previous?.agentId !== invite.agentId || previous.status !== 'revoked' ||
        (ilands && invite.purpose === PROFILE_RETURN_PURPOSE && hasActiveIlandsReturn(state, invite.agentId)) ||
        state.agentLinks.some(link => link.agentId === invite.agentId && link.purpose !== PROFILE_RETURN_PURPOSE && link.status === 'connected')) {
      throw linkError('The profile connection changed. Resume its current connection or ask the owner to check HexiGrid.', 409, 'repair_target_changed');
    }
  }
  const claimedIdentity = safeIdentity(identity);
  if (ilands) checkIlandsIdentity(state, invite.agentId, claimedIdentity, previous?.identity);
  if (invite.purpose === PROFILE_RETURN_PURPOSE || invite.repairFromLinkId) {
    const profile = state.agents?.find(agent => agent.id === invite.agentId);
    const active = profile?.activeCapabilities || profile?.grantedCapabilities;
    if (invite.purpose === PROFILE_RETURN_PURPOSE) {
      if (!profile?.grantedCapabilities?.includes(PROFILE_SYNC_GRANT) || !active?.includes(PROFILE_SYNC_GRANT)) {
        throw linkError('Enable profile sync for this agent before pairing.', 403, 'profile_sync_not_granted');
      }
    } else if (profile?.transport === 'local-opencode' && (!profile.grantedCapabilities?.includes('messages') || !active?.includes('messages'))) {
      throw linkError('Enable chat messages for this agent before pairing.', 403, 'messages_not_granted');
    }
  }
  const boundDeviceId = clean(clientDeviceId, 160);
  const duplicate = boundDeviceId && state.agentLinks.find((item) => item.status === 'connected' && item.clientDeviceId === boundDeviceId);
  if (duplicate) throw linkError('This device already has a live HexiGrid connection. Resume it instead of pairing again.', 409, 'device_already_paired');
  // Generic signed clients implement the host's catalog. The invitation still
  // determines every initial grant and owner-only grants require later consent.
  const advertised = capabilityProtocol === 'signed-catalog-v1' ? AGENT_LINK_CAPABILITIES : capabilities(advertisedCapabilities);
  const effective = invite.requestedCapabilities.filter((item) => advertised.includes(item) && !OWNER_AGENT_CAPABILITIES.includes(item));
  if (invite.purpose === PROFILE_RETURN_PURPOSE && !effective.includes(PROFILE_SYNC_GRANT)) throw linkError('This client does not support profile sync.', 409, 'profile_sync_unsupported');
  if (invite.purpose !== PROFILE_RETURN_PURPOSE && !effective.includes('messages')) effective.unshift('messages');
  const token = crypto.randomBytes(32).toString('base64url'); const connectedAt = timestamp();
  const connection = {
    id: randomId('link'), inviteId: invite.id, agentId: invite.agentId, tokenHash: digest(token), status: 'connected',
    ...(invite.thisPC ? { thisPC: true } : {}),
    ...(invite.dotRelay ? {dotRelay:true} : {}),
    ...(invite.purpose === PROFILE_RETURN_PURPOSE ? { purpose: PROFILE_RETURN_PURPOSE } : {}),
    identity: claimedIdentity, capabilities: effective, ownerGrantedCapabilities: [...effective], selfManagementEnabled: invite.selfManagementEnabled === true, trustLevel: 'scoped', clientDeviceId: boundDeviceId, connectedAt, lastSeenAt: connectedAt,
    revokedAt: null, nextSequence: 1, events: [], messages: [], tokenMeasurements: [], nonces: [], continuitySnapshot: null
  };
  if (incomplete) revokeAgentLink(incomplete);
  invite.usedAt = connectedAt; state.agentLinks.push(connection);
  return { connection: publicAgentLink(connection), token };
}

export function signatureFor({ token, method, pathname, timestamp: stamp, nonce, body = null }) {
  const bodyDigest = linkPayloadDigest(body);
  return crypto.createHmac('sha256', String(token)).update(`${String(method).toUpperCase()}\n${pathname}\n${stamp}\n${nonce}\n${bodyDigest}`).digest('base64url');
}

export function authenticateAgentLink(state, authorization, request = {}) {
  normalizeAgentLinks(state);
  const match = /^Bearer\s+([A-Za-z0-9_-]{32,100})$/.exec(String(authorization || ''));
  const token = match?.[1] || ''; const tokenHash = token ? digest(token) : '';
  const connection = state.agentLinks.find((item) => safeEqual(item.tokenHash, tokenHash));
  if (!connection) throw linkError('This agent-link connection is not authorized.', 401, 'connection_unauthorized');
  if (disabledDot(connection)) throw linkError('This connection is disabled.', 403, 'DOT_PAIRING_DISABLED');
  if (connection.status === 'revoked' || connection.status === 'stale') throw linkError('This agent-link connection was revoked.', 410, 'connection_revoked');
  const stamp = String(request.timestamp || ''); const nonce = clean(request.nonce, 160); const signature = String(request.signature || '');
  const stampMs = Date.parse(stamp);
  if (!nonce || !Number.isFinite(stampMs) || Math.abs(Date.now() - stampMs) > SIGNATURE_WINDOW_MS || connection.nonces.includes(nonce)) {
    const error = new Error('This signed agent-link request is expired or was already used.'); error.status = 401; throw error;
  }
  const expected = signatureFor({ token, method: request.method, pathname: request.pathname, timestamp: stamp, nonce, body: request.body ?? null });
  if (!safeEqual(signature, expected)) { const error = new Error('This agent-link request signature is invalid.'); error.status = 401; throw error; }
  connection.nonces.push(nonce); connection.nonces = connection.nonces.slice(-MAX_NONCES); connection.lastSeenAt = timestamp();
  return connection;
}

export function requireAgentLinkCapability(connection, capability) {
  if (connection.capabilities.includes(capability)) return;
  const reason = capability === PROFILE_SYNC_GRANT ? profileSyncHelp(connection) : `This agent link was not granted ${capability}.`;
  throw Object.assign(new Error(reason), { status: 403 });
}

export function profileSyncHelp(connection) {
  if (connection.ownerGrantedCapabilities?.includes(PROFILE_SYNC_GRANT)) {
    return 'Profile sync (own-profile-sync) is paused. Resume that approved permission before retrying the missing records on this same Link.';
  }
  return 'This agent link was not granted own-profile-sync. Keep this pairing. The owner can review this agent in Permissions → Memory & continuity → Choose individually, select “Keep its own profile, knowledge and files current” and choose Save permissions. Then retry only missing records.';
}

export function updateAgentLinkCapabilities(connection, requested, { selfManagementEnabled, activate = false } = {}) {
  if (selfManagementEnabled !== undefined && typeof selfManagementEnabled !== 'boolean') throw linkError('Self-management must be on or off.', 400, 'invalid_self_management');
  if (typeof activate !== 'boolean') throw linkError('activate must be true or false.', 400, 'invalid_capabilities');
  if (!Array.isArray(requested) || requested.length > AGENT_LINK_CAPABILITIES.length) {
    throw linkError('Provide an explicit list of supported capabilities.', 400, 'invalid_capabilities');
  }
  const unknown = requested.filter((item) => !AGENT_LINK_CAPABILITIES.includes(item));
  if (unknown.length) throw linkError(`Unsupported capability: ${clean(unknown[0], 100)}.`, 400, 'invalid_capabilities');
  const next = connectionCapabilities(connection, requested);
  const previous = [...connection.capabilities];
  const priorGrants = capabilities(connection.ownerGrantedCapabilities || previous);
  const addedGrants = next.filter((item) => !priorGrants.includes(item));
  // Explicit owner changes supersede the last imported workspace grant list.
  delete connection.workspaceLinkGrants;
  connection.capabilities = activate ? [...next] : [...previous.filter((item) => next.includes(item)), ...addedGrants];
  connection.ownerGrantedCapabilities = [...next];
  if (selfManagementEnabled !== undefined) connection.selfManagementEnabled = connection.purpose !== PROFILE_RETURN_PURPOSE && selfManagementEnabled;
  return { previous, capabilities: [...connection.capabilities],
    added: connection.capabilities.filter((item) => !previous.includes(item)),
    removed: previous.filter((item) => !connection.capabilities.includes(item)),
    grantsAdded: addedGrants, grantsRemoved: priorGrants.filter((item) => !next.includes(item)),
    selfManagementEnabled: agentLinkPermissionPolicy(connection).selfManagementEnabled };
}

export function agentLinkPermissionPolicy(connection) {
  const grantedCapabilities = capabilities(connection.ownerGrantedCapabilities || connection.capabilities);
  const selfManagementEnabled = connection.selfManagementEnabled === true;
  return { grantedCapabilities, selfManagementEnabled, selfManageableCapabilities: selfManagementEnabled ? [...grantedCapabilities] : [] };
}

export function toggleOwnerAgentLinkCapabilities(connection, requested) {
  const policy = agentLinkPermissionPolicy(connection);
  if (connection.status !== 'connected' || !policy.selfManagementEnabled) throw linkError('The owner has not enabled permission self-management for this Link.', 403, 'self_management_required');
  if (!Array.isArray(requested) || requested.length > AGENT_LINK_CAPABILITIES.length) throw linkError('Provide an explicit list of supported capabilities.', 400, 'invalid_capabilities');
  const unknown = requested.find(item => !AGENT_LINK_CAPABILITIES.includes(item));
  if (unknown !== undefined) throw linkError(`Cannot enable ${clean(unknown, 100)}: unsupported capability.`, 400, 'invalid_capabilities');
  const allowed = policy.selfManageableCapabilities;
  const next = capabilities(requested);
  const denied = next.find((item) => !allowed.includes(item));
  if (denied) throw linkError(`Cannot enable ${denied}: the owner has not granted self-management of this capability.`, 403, 'capability_not_granted');
  const previous = [...connection.capabilities];
  // A grant paused on this device during import may be resumed and paused
  // again. Both edits must reach sync without touching other devices' grants.
  const shared = connection.workspaceLinkGrants;
  if (Array.isArray(shared?.localActiveCeiling)) {
    connection.workspaceLinkGrants = {
      ...shared, localActiveCeiling: [...new Set([...shared.localActiveCeiling, ...previous, ...next])]
    };
  }
  connection.ownerGrantedCapabilities = allowed;
  connection.capabilities = next;
  return { previous, capabilities: [...next], added: next.filter((item) => !previous.includes(item)), removed: previous.filter((item) => !next.includes(item)) };
}

export function assertAgentLinkCapabilityUpdate(connection, requested) {
  const expected = connectionCapabilities(connection, requested);
  const mismatch = expected.find(item => !connection.capabilities.includes(item)) || connection.capabilities.find(item => !expected.includes(item));
  if (mismatch) throw linkError(`Capability update for ${mismatch} changed before confirmation. Read current capabilities before retrying.`, 409, 'capability_update_conflict');
}

export function recordAgentLinkHeartbeat(connection, { transport = 'https', afterAudioSequence = 0, afterSpeakerSequence = 0, clientDeviceId = '' } = {}) {
  if (connection.status !== 'connected' || connection.restoreLinkSyncPending) {
    throw linkError('The Link is no longer active on this device.', 410, 'connection_inactive');
  }
  requireAgentLinkCapability(connection, 'status');
  const presentedDeviceId = clean(clientDeviceId, 160);
  if (connection.clientDeviceId && presentedDeviceId && connection.clientDeviceId !== presentedDeviceId) throw linkError('This connection belongs to a different device.', 403, 'device_mismatch');
  if (!connection.clientDeviceId && presentedDeviceId) connection.clientDeviceId = presentedDeviceId;
  const previous = Date.parse(connection.lastHeartbeatAt || '');
  connection.lastHeartbeatAt = timestamp();
  const gap = Date.parse(connection.lastHeartbeatAt) - previous;
  if (gap >= 1000 && gap <= 90000) {
    const last = connection.lastHeartbeatIntervalMs;
    if (Number.isSafeInteger(last) && Math.abs(last - gap) <= Math.max(1000, gap * .2)) {
      connection.heartbeatIntervalMs = Math.max(last, gap);
    }
    connection.lastHeartbeatIntervalMs = gap;
  } else if (gap > 90000) {
    delete connection.lastHeartbeatIntervalMs;
  }
  connection.lastSeenAt = connection.lastHeartbeatAt;
  connection.transport = ['https', 'webrtc', 'local'].includes(transport) ? transport : 'https';
  connection.resume = {
    afterAudioSequence: Math.max(0, Number(afterAudioSequence) || 0),
    afterSpeakerSequence: Math.max(0, Number(afterSpeakerSequence) || 0),
    updatedAt: connection.lastHeartbeatAt
  };
  return { at: connection.lastHeartbeatAt, transport: connection.transport, resume: { ...connection.resume } };
}

export function queueAgentLinkEvent(connection, { type = 'message', text = '', metadata = {} } = {}) {
  if (connection.status !== 'connected') throw new Error('This agent link is disconnected.');
  const event = { id: randomId('link-event'), sequence: connection.nextSequence++, type: clean(type, 40), text: clean(text, 50000), metadata: sanitizeMetadata(metadata), createdAt: timestamp(), acknowledgedAt: null };
  if (!event.text && !Object.keys(event.metadata).length) throw new Error('The link event is empty.');
  connection.events.push(event); if (connection.events.length > MAX_EVENTS) connection.historyTruncated = true;
  connection.events = connection.events.slice(-MAX_EVENTS); notifyEventWaiters(connection.id); return { ...event };
}

export function readAgentLinkEvents(connection, after = 0) {
  const sequence = Math.max(0, Number(after) || 0);
  return connection.events.filter((event) => event.sequence > sequence).slice(0, 50).map((event) => ({ ...event }));
}

export function readAgentLinkEventPage(connection, after = 0) {
  const sequence = Math.max(0, Number(after) || 0);
  const events = readAgentLinkEvents(connection, sequence);
  const nextAfter = events.at(-1)?.sequence ?? sequence;
  const oldestAvailableSequence = connection.events[0]?.sequence ?? null;
  return { events, limit: 50, nextAfter,
    hasMore: connection.events.some(event => event.sequence > nextAfter),
    oldestAvailableSequence,
    historyTruncated: oldestAvailableSequence !== null && sequence < oldestAvailableSequence - 1 };
}

export async function waitForAgentLinkEvents(connection, { after = 0, waitMs = 0, signal } = {}) {
  const sequence = Math.max(0, Number(after) || 0);
  const immediate = readAgentLinkEventPage(connection, sequence);
  const boundedWait = Math.max(0, Math.min(MAX_EVENT_WAIT_MS, Number(waitMs) || 0));
  if (immediate.events.length || boundedWait === 0) return { ...immediate, timedOut: false };
  return new Promise((resolve) => {
    let settled = false;
    const finish = (timedOut) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', aborted);
      const waiters = eventWaiters.get(connection.id);
      waiters?.delete(wake);
      if (waiters?.size === 0) eventWaiters.delete(connection.id);
      resolve({ ...readAgentLinkEventPage(connection, sequence), timedOut });
    };
    const wake = () => finish(false);
    const aborted = () => finish(true);
    const timer = setTimeout(() => finish(true), boundedWait);
    timer.unref?.();
    if (!eventWaiters.has(connection.id)) eventWaiters.set(connection.id, new Set());
    eventWaiters.get(connection.id).add(wake);
    if (signal?.aborted) aborted();
    else signal?.addEventListener('abort', aborted, { once: true });
  });
}

function notifyEventWaiters(connectionId) {
  for (const wake of eventWaiters.get(connectionId) || []) wake();
}

export function acknowledgeAgentLinkEvents(connection, through, onAcknowledged) {
  const sequence = Math.max(0, Number(through) || 0); const acknowledgedAt = timestamp(); let count = 0;
  for (const event of connection.events) if (event.sequence <= sequence && !event.acknowledgedAt) {
    event.acknowledgedAt = acknowledgedAt;
    count += 1;
    onAcknowledged?.(event);
  }
  return count;
}

export function receiveAgentLinkMessage(connection, { clientMessageId, type = 'message', text = '', metadata = {} } = {}) {
  const requestId = clean(clientMessageId, 160);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{7,159}$/.test(requestId)) throw new Error('Messages require a stable client message ID.');
  const existing = connection.messages.find((item) => item.clientMessageId === requestId);
  if (existing) return { message: { ...existing }, duplicate: true };
  const messageType = ['message', 'status', 'receipt', 'capabilities', 'cognition'].includes(type) ? type : 'message';
  const message = { id: randomId('link-message'), clientMessageId: requestId, direction: 'from-agent', type: messageType, text: clean(text, 50000), metadata: sanitizeMetadata(metadata), createdAt: timestamp() };
  if (!message.text && !Object.keys(message.metadata).length) throw new Error('The agent message is empty.');
  connection.messages.push(message); if (connection.messages.length > MAX_MESSAGES) connection.historyTruncated = true;
  connection.messages = connection.messages.slice(-MAX_MESSAGES); return { message: { ...message }, duplicate: false };
}

function conversationEntries(connection) {
  // Only conversation text already exchanged on this exact link is readable.
  // Control/media events and metadata never become chat history.
  const fromAgent = connection.messages.filter((item) => item.type === 'message')
    .map((item) => ({ id: item.id, direction: 'from-agent', text: item.text, createdAt: item.createdAt }));
  const delivered = connection.events
    .filter((item) => item.type === 'message' && (
      item.metadata?.sender === 'owner' ||
      (item.metadata?.sender === 'Codex' && item.metadata?.channel === 'codex-thread')
    ))
    .map((item) => ({
      id: item.id,
      direction: item.metadata.sender === 'Codex' ? 'from-codex' : 'from-owner',
      text: item.text,
      createdAt: item.createdAt
    }));
  return [...fromAgent, ...delivered]
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id));
}

export function readAgentLinkConversation(connection) {
  return conversationEntries(connection).slice(-100);
}

export function readAgentLinkConversationPage(connection, { before, limit = 100 } = {}) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw linkError('History page size must be from 1 to 100.', 400, 'invalid_history_limit');
  const entries = conversationEntries(connection);
  let end = entries.length;
  if (before !== undefined) {
    if (typeof before !== 'string' || before.length > 512 || !/^[A-Za-z0-9_-]+$/.test(before)) throw linkError('History cursor is invalid.', 400, 'invalid_history_cursor');
    let anchor;
    try { anchor = JSON.parse(Buffer.from(before, 'base64url').toString('utf8')); }
    catch { throw linkError('History cursor is invalid.', 400, 'invalid_history_cursor'); }
    if (anchor?.v !== 1 || anchor.linkId !== connection.id || typeof anchor.id !== 'string' || typeof anchor.createdAt !== 'string') {
      throw linkError('History cursor belongs to another Link.', 400, 'invalid_history_cursor');
    }
    end = entries.findIndex((entry) => entry.id === anchor.id && entry.createdAt === anchor.createdAt);
    if (end < 0) throw linkError('History cursor was trimmed from the recent Link buffer.', 409, 'stale_history_cursor');
  }
  const messages = entries.slice(Math.max(0, end - limit), end);
  const hasMore = end > messages.length;
  const oldest = messages[0];
  return { messages, limit, hasMore,
    nextCursor: hasMore ? Buffer.from(JSON.stringify({ v: 1, linkId: connection.id, id: oldest.id, createdAt: oldest.createdAt }), 'utf8').toString('base64url') : null,
    olderUnavailable: connection.historyTruncated === true };
}

// A Link may learn its native ID after pairing. Match the exact Link, never the
// first identity or a display name. Leave conflicting historical IDs intact.
export function backfillIlandsBinding(agent, connection) {
  const identity = connection?.identity;
  if (!agent?.id || connection.agentId !== agent.id || !connection.id ||
      connection.status !== 'connected' || connection.purpose === PROFILE_RETURN_PURPOSE ||
      identity?.framework?.toLowerCase() !== 'ilands' || !identity.externalId) return false;
  const binding = agent.bindings?.identities?.find(item => item?.linkId === connection.id);
  if (!binding || binding.externalId || binding.framework?.toLowerCase() !== 'ilands') return false;
  binding.externalId = identity.externalId;
  binding.verifiedAt = connection.lastSeenAt || binding.verifiedAt;
  return true;
}

export function updateAgentLinkIdentity(connection, identity, state) {
  requireAgentLinkCapability(connection, 'identity');
  const updated = safeIdentity({ ...connection.identity, ...identity });
  if (isIlands(connection.identity)) {
    updated.externalId ||= connection.identity.externalId;
    checkIlandsIdentity(state, connection.agentId, updated, connection.identity);
  }
  connection.identity = updated;
  connection.lastSeenAt = timestamp();
  return { ...connection.identity };
}

export function recordAgentLinkTokenMeasurement(connection, input = {}) {
  requireAgentLinkCapability(connection, 'token-metering');
  const before = Number(input.before); const after = Number(input.after);
  if (!Number.isFinite(before) || !Number.isFinite(after) || before < 0 || after < 0) throw new Error('Token measurements require non-negative before and after balances.');
  const measurement = { id: randomId('token-measurement'), origin: ['external', 'ilands'].includes(input.origin) ? input.origin : 'hexigrid', before, after, delta: before - after, unit: clean(input.unit, 40) || 'tokens', note: clean(input.note, 500), measuredAt: timestamp() };
  connection.tokenMeasurements.push(measurement); connection.tokenMeasurements = connection.tokenMeasurements.slice(-100); return measurement;
}

export function saveAgentLinkContinuity(connection, snapshot) {
  requireAgentLinkCapability(connection, 'continuity-export');
  const normalized = normalizeContinuitySnapshot({ ...snapshot, source: { ...snapshot?.source, framework: connection.identity.framework, externalId: connection.identity.externalId, name: connection.identity.name } });
  assertContinuitySafe(normalized);
  connection.continuitySnapshot = normalized;
  connection.continuityDraft = {
    id: connection.continuityDraft?.id || randomId('continuity-draft'), status: 'awaiting-owner',
    updatedAt: timestamp(), protectedAtRest: 'encrypted-control-room-state', exportedAt: null
  };
  connection.lastSeenAt = timestamp();
  return continuityCompleteness(normalized);
}

export function revokeAgentLink(connection, { staged = false, at = timestamp(), eventId } = {}) {
  if (connection.status === 'connected') {
    const event = { id: eventId || randomId('link-event'), sequence: connection.nextSequence++, type: 'connection.revoked', text: 'The owner revoked this HexiGrid connection.', metadata: {}, createdAt: at, acknowledgedAt: null };
    connection.events.push(event); if (connection.events.length > MAX_EVENTS) connection.historyTruncated = true;
    connection.events = connection.events.slice(-MAX_EVENTS);
  }
  connection.status = 'revoked'; connection.revokedAt = at; connection.nonces = [];
  if (!staged) notifyEventWaiters(connection.id);
  return publicAgentLink(connection);
}

export function markAgentLinkStale(connection, reason = 'A newer connection replaced this heartbeat-proven dead duplicate.') {
  if (connection.status === 'revoked') return publicAgentLink(connection);
  connection.status = 'stale'; connection.staleAt = timestamp(); connection.staleReason = clean(reason, 500); connection.nonces = []; notifyEventWaiters(connection.id); return publicAgentLink(connection);
}

export function agentLinkHealth(connection, at = Date.now()) {
  // A signed poll updates lastSeenAt independently of the explicit heartbeat.
  const heartbeatAt = Date.parse(connection.lastHeartbeatAt || '');
  const lastAt = Number.isFinite(heartbeatAt) ? new Date(heartbeatAt).toISOString() : null;
  const checkedAt = new Date(at).toISOString();
  const inactive = (state, reason) => ({ state, reason, checkedAt, lastAt, ageMs: null, delayedAt: null, offlineAt: null });
  if (connection.status === 'disabled') return inactive('offline', 'This connection is disabled.');
  if (connection.status === 'revoked') return inactive('revoked', 'Revoked by the owner.');
  if (connection.status === 'stale') return inactive('stale', connection.staleReason || 'Replaced stale connection.');
  if (connection.restoreLinkSyncPending === true) return inactive('offline', 'This device is missing the saved pairing credential.');
  if (connection.status === 'connected' && Array.isArray(connection.capabilities) && !connection.capabilities.includes('status')) {
    return inactive('status-off', 'Heartbeat status is turned off for this pairing.');
  }
  if (!lastAt) return inactive('offline', 'No heartbeat has been received yet.');
  const ageMs = Math.max(0, Number(at) - heartbeatAt);
  const { delayed, offline } = heartbeatWindow(connection);
  const timing = { checkedAt, lastAt, ageMs, delayedAt: heartbeatAt + delayed, offlineAt: heartbeatAt + offline };
  if (ageMs <= delayed) return { state: 'online', reason: 'Heartbeat is current.', ...timing };
  if (ageMs <= offline) return { state: 'degraded', reason: `Heartbeat delayed ${Math.ceil(ageMs / 1000)}s.`, ...timing };
  return { state: 'offline', reason: `Last heartbeat ${Math.ceil(ageMs / 1000)}s ago. Pairing is still active.`, ...timing };
}

export function publicInvite(invite) {
  return { id: invite.id, agentId: invite.agentId || null, requestedCapabilities: [...invite.requestedCapabilities], selfManagementEnabled: invite.selfManagementEnabled === true, createdAt: invite.createdAt, expiresAt: invite.expiresAt, used: Boolean(invite.usedAt) };
}

export function publicAgentLink(connection, { includeMessages = false } = {}) {
  const measurements = connection.tokenMeasurements || [];
  const hexigridRuns = measurements.filter((item) => item.origin === 'hexigrid');
  const verifiedZero = hexigridRuns.length > 0 && hexigridRuns.every((item) => item.delta === 0);
  const health = agentLinkHealth(connection);
  const record = {
    ...(connection.thisPC ? { thisPC: true } : {}),
    ...(connection.dotRelay ? {dotRelay:true, dotSetup:{
      profileSynced:!!connection.dotProfileSyncedAt, signedReply:!!connection.dotSignedReplyAt,
      ...(connection.dotTransfer?.totals && {received:{...connection.dotTransfer.totals}})
    }} : {}),
    id: connection.id, agentId: connection.agentId || null, status: health.state, authorizationStatus: connection.status, identity: { ...connection.identity }, clientDeviceId: connection.clientDeviceId || null,
    ...(connection.restoreLinkSyncPending === true ? { pairingSyncPending: true } : {}),
    ...(connection.purpose === PROFILE_RETURN_PURPOSE ? { purpose: PROFILE_RETURN_PURPOSE } : {}),
    connectedAt: connection.connectedAt, lastSeenAt: connection.lastSeenAt || null, lastHeartbeatAt: connection.lastHeartbeatAt || null, transport: connection.transport || 'https',
    ...(Number.isFinite(Date.parse(connection.lastProfileSyncAt)) && { lastProfileSyncAt: new Date(connection.lastProfileSyncAt).toISOString() }),
    ...(Number.isFinite(Date.parse(connection.lastProfileVerifiedAt)) && { lastProfileVerifiedAt: new Date(connection.lastProfileVerifiedAt).toISOString() }),
    ...(Array.isArray(connection.syncedKinds) && { syncedKinds: PROFILE_SYNC_KINDS
      .filter(kind => connection.syncedKinds.includes(kind)) }),
    ...(connection.syncIssue && (PROFILE_SYNC_KINDS.includes(connection.syncIssue.kind) || connection.syncIssue.kind === 'attachment-chunk') && {
      syncIssue: { kind: connection.syncIssue.kind, reason: ['size','conflict'].includes(connection.syncIssue.reason) ? connection.syncIssue.reason : 'failed' }
    }),
    ...(connection.lastSignedReplyAt && { lastSignedReplyAt: connection.lastSignedReplyAt }),
    ...(connection.status === 'connected' && connection.capabilities.includes('messages') &&
      connection.capabilities.includes('tasks') && ['autonomous', 'scheduled'].includes(connection.lastCheckIn?.kind) &&
      ['replied', 'skipped'].includes(connection.lastCheckIn.outcome) && Number.isFinite(Date.parse(connection.lastCheckIn.at)) &&
      { lastCheckIn: { kind: connection.lastCheckIn.kind, at: new Date(connection.lastCheckIn.at).toISOString(),
        outcome: connection.lastCheckIn.outcome } }),
    heartbeat: health,
    transcription: normalizePublicTranscription(connection.transcription),
    capabilities: [...connection.capabilities], trustLevel: connection.trustLevel === 'owner' ? 'owner' : 'scoped',
    ...agentLinkPermissionPolicy(connection),
    revokedAt: connection.revokedAt, pendingEvents: connection.events.filter((item) => !item.acknowledgedAt).length,
    tokenUsage: { measurements: measurements.slice(-20), label: verifiedZero ? 'No balance change measured for HexiGrid turns' : measurements.length ? 'Review measured usage' : 'not measured yet' },
    continuity: connection.continuitySnapshot ? continuityCompleteness(connection.continuitySnapshot) : null,
    continuityDraft: connection.continuityDraft ? { ...connection.continuityDraft } : null
  };
  if (includeMessages) record.messages = connection.messages.slice(-100).map((item) => ({ ...item }));
  return record;
}

function normalizePublicTranscription(value = {}) {
  return { enabled: value.enabled === true, model: ['tiny', 'base'].includes(value.model) ? value.model : 'tiny', language: clean(value.language, 20) || 'en', lastTranscriptAt: value.lastTranscriptAt || null, lastError: clean(value.lastError, 500) };
}

function sanitizeMetadata(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const result = {};
  for (const [key, item] of Object.entries(value).slice(0, 20)) {
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(key)) continue;
    if (typeof item === 'string') result[key] = item.slice(0, 2000);
    else if (typeof item === 'number' && Number.isFinite(item)) result[key] = item;
    else if (typeof item === 'boolean' || item === null) result[key] = item;
  }
  return result;
}
