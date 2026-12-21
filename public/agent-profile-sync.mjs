import { assertContinuitySafe } from './continuity-security.mjs';

const FORMAT = 'hexigrid-agent-profiles';
const VERSION = 1;
const PROFILE_ID = /^[a-z0-9][a-z0-9_-]{0,159}$/i;
const SUBJECT_ID = /^[a-z0-9_-]{1,128}$/i;
const REVISION_ID = /^[a-z0-9_-]{8,200}$/i;
const MEMORY_LINEAGE_ID = /^lineage-[0-9a-f-]{36}$/;
const TEXT_FIELDS = ['name', 'role', 'personality', 'instructions', 'rules', 'appearanceDescription'];
const PROFILE_FIELDS = [...TEXT_FIELDS, 'color', 'specialties'];
const MEMORY_PREFERENCES = ['useMemories', 'learnFromConversations'];
const MAX_CIPHERTEXT_LENGTH = 16 * 1024 * 1024;

function profileFields(profile, managed) {
  const result = { id: profile?.id };
  if (typeof result.id !== 'string' || !PROFILE_ID.test(result.id)) throw new Error('An agent profile has an invalid ID.');
  for (const field of TEXT_FIELDS) {
    const value = profile[field] ?? '';
    if (typeof value !== 'string') throw new Error('An agent profile has an invalid text field.');
    result[field] = value;
  }
  if (!result.name.trim()) throw new Error('An agent profile is missing its name.');
  result.color = /^#[a-f0-9]{6}$/i.test(profile.color) ? profile.color : '';
  const specialties = profile.specialties ?? [];
  if (!Array.isArray(specialties) || specialties.length > 8 ||
      specialties.some(item => typeof item !== 'string' || item.length > 80)) throw new Error('An agent profile has invalid specialties.');
  result.specialties = [...specialties];
  if (managed) for (const key of MEMORY_PREFERENCES) {
    if (profile[key] === undefined) continue;
    if (typeof profile[key] !== 'boolean') throw new Error('An agent memory preference is invalid.');
    result[key] = profile[key];
  }
  if (managed && profile.memoryLineageId !== undefined) {
    if (profile.memoryLineageId !== null && (typeof profile.memoryLineageId !== 'string' || !MEMORY_LINEAGE_ID.test(profile.memoryLineageId))) {
      throw new Error('An agent profile has an invalid memory history ID.');
    }
    result.memoryLineageId = profile.memoryLineageId;
  }
  assertContinuitySafe(result);
  return result;
}

/** Project only fields that can travel without carrying device access or credentials. */
export function portableAgentProfiles(agents, managed = false) {
  if (!Array.isArray(agents)) throw new Error('The agent profile list is invalid.');
  const profiles = new Map();
  for (const agent of agents) {
    const profile = profileFields(agent, managed);
    if (profiles.has(profile.id)) throw new Error('The agent profile list contains a duplicate ID.');
    profiles.set(profile.id, profile);
  }
  return [...profiles.values()].sort((left, right) => left.id < right.id ? -1 : 1);
}

function workspaceProfiles(agents, managed) {
  if (!managed) return portableAgentProfiles(agents);
  return portableAgentProfiles(agents.map(agent => {
    const lineage = agent.continuityLineage;
    const active = lineage?.activityState === 'active' && lineage.activeAgentId === agent.id;
    return { ...agent, memoryLineageId: lineage?.id ? (active ? lineage.id : null) : undefined };
  }), true);
}

const sameValue = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const indexProfiles = (agents, managed) => new Map(portableAgentProfiles(agents, managed).map(profile => [profile.id, profile]));

/**
 * Reconcile against the last agreed snapshot. Keep the local copy on conflict
 * and return both versions for review. An unreviewed remote deletion cannot
 * delete a local agent, room membership or connection.
 */
export function reconcileAgentProfiles({ base, local, remote, alternateBases = [], managed = false, preferCloudLineage = false }) {
  const originalProfiles = [base, ...alternateBases].map(profiles => indexProfiles(profiles, managed));
  const localProfiles = indexProfiles(local, managed);
  const remoteProfiles = indexProfiles(remote, managed);
  const ids = new Set([...localProfiles.keys(), ...remoteProfiles.keys()]);
  const profiles = [];
  const conflicts = [];
  for (const id of ids) {
    const originals = originalProfiles.map(profiles => profiles.get(id));
    const here = localProfiles.get(id);
    const there = remoteProfiles.get(id);
    if (!here || !there) {
      if (!here && !there) continue;
      const existed = originals.some(Boolean);
      if (existed && (here || !originals.every(original => sameValue(there, original)))) {
        conflicts.push({ id, fields: ['deletion'], local: here ?? null, remote: there ?? null });
        if (here) profiles.push(here);
      } else if (!existed) {
        profiles.push(here || there);
      }
      continue;
    }
    const merged = { id };
    const fields = [];
    for (const field of PROFILE_FIELDS) {
      if (sameValue(here[field], there[field]) || originals.every(original => sameValue(there[field], original?.[field]))) merged[field] = here[field];
      else if (originals.every(original => sameValue(here[field], original?.[field]))) merged[field] = there[field];
      else {
        fields.push(field);
        merged[field] = here[field];
      }
    }
    if (managed) {
      // An absent flag on an older device is not an opt-in. Accept a
      // single change from the agreed value. An unresolved split stays off.
      for (const key of MEMORY_PREFERENCES) {
        const old = originals.map(profile => profile?.[key]).filter(value => value !== undefined);
        if (here[key] === undefined || there[key] === undefined) {
          const value = here[key] ?? there[key] ?? (old.length ? old.every(Boolean) : undefined);
          if (value !== undefined) merged[key] = value;
        } else if (here[key] === there[key]) merged[key] = here[key];
        else if (old.length && old.every(value => value === here[key])) merged[key] = there[key];
        else if (old.length && old.every(value => value === there[key])) merged[key] = here[key];
        else merged[key] = false;
      }
      const prior = new Set(originals.map(profile => profile?.memoryLineageId).filter(value => value !== undefined));
      const binding = prior.size === 1 ? prior.values().next().value : undefined;
      const known = new Set([here.memoryLineageId, there.memoryLineageId].filter(value => value !== undefined));
      if (preferCloudLineage && here.memoryLineageId === null) merged.memoryLineageId = null;
      else if (preferCloudLineage && there.memoryLineageId !== undefined) merged.memoryLineageId = there.memoryLineageId;
      else if (preferCloudLineage && binding !== undefined) merged.memoryLineageId = binding;
      else if (known.size === 1) merged.memoryLineageId = known.values().next().value;
      else if (known.size > 1) merged.memoryLineageId = known.has(null) ? null : binding ?? null;
      else if (binding !== undefined) merged.memoryLineageId = binding;
    }
    profiles.push(merged);
    if (fields.length) conflicts.push({ id, fields, local: here, remote: there });
  }
  return { profiles: portableAgentProfiles(profiles, managed), conflicts };
}

async function reviewAgentProfileMerge(result, review, source, deviceProfiles, managed) {
  if (!result.conflicts.length || !review) return result;
  const deviceIds = new Set(deviceProfiles.map(profile => profile.id));
  const conflicts = result.conflicts.map(conflict => ({ ...conflict, presentOnDevice: deviceIds.has(conflict.id) }));
  const decisions = await review(conflicts, source);
  if (!decisions) return result;
  const updated = indexProfiles(result.profiles, managed);
  for (const conflict of conflicts) {
    for (const field of conflict.fields) {
      const choice = decisions.get(conflict.id)?.[field];
      if (choice !== 'local' && choice !== 'remote') return result;
      const profile = conflict[choice];
      if (field !== 'deletion') updated.get(conflict.id)[field] = profile[field];
      else if (profile) updated.set(conflict.id, profile);
      else if (conflict.presentOnDevice) return result;
      else updated.delete(conflict.id);
    }
  }
  return { profiles: portableAgentProfiles([...updated.values()], managed), conflicts: [] };
}

/** Prepare an atomic local update from a reviewed result. Preserve all device fields. */
export function applyAgentProfileSync({ agents, expectedProfiles, profiles, createAgent, createMemoryLineage, managed = false }) {
  const current = indexProfiles(workspaceProfiles(agents, managed), managed);
  const expected = portableAgentProfiles(expectedProfiles, managed);
  if (!sameValue([...current.values()], expected)) {
    throw Object.assign(new Error('Agent profiles changed during sync. Try again with the current profiles.'), { code: 'AGENT_PROFILE_SYNC_STALE' });
  }
  const incoming = indexProfiles(profiles, managed);
  if ([...current.keys()].some(id => !incoming.has(id))) {
    throw Object.assign(new Error('Remove agents on this device before syncing their deletion.'), { code: 'AGENT_PROFILE_SYNC_DELETE_REVIEW' });
  }
  const occupied = new Set(agents.map(agent => agent.continuityLineage?.id).filter(Boolean));
  const owners = new Map();
  for (const { memoryLineageId } of incoming.values()) if (memoryLineageId) owners.set(memoryLineageId, (owners.get(memoryLineageId) || 0) + 1);
  const adopt = (agent, lineageId) => {
    if (!createMemoryLineage || !lineageId || owners.get(lineageId) !== 1 || occupied.has(lineageId)) return agent;
    occupied.add(lineageId);
    return { ...agent, continuityLineage: createMemoryLineage(agent.id, lineageId) };
  };
  const updated = agents.map(agent => {
    const profile = incoming.get(agent.id);
    const previous = current.get(agent.id);
    const changed = PROFILE_FIELDS.filter(field => !sameValue(previous[field], profile[field]));
    if (managed) for (const key of MEMORY_PREFERENCES) {
      if (profile[key] !== undefined && profile[key] !== previous[key]) changed.push(key);
    }
    const next = changed.length ? { ...agent, ...Object.fromEntries(changed.map(field => [field, profile[field]])) } : agent;
    return agent.continuityLineage?.id ? next : adopt(next, profile.memoryLineageId);
  });
  for (const profile of incoming.values()) {
    if (!current.has(profile.id)) {
      const { memoryLineageId, ...fields } = profile;
      updated.push(adopt({ ...createAgent(fields), ...fields }, memoryLineageId));
    }
  }
  return updated;
}

function accountSubject(subject) {
  if (typeof subject !== 'string' || !SUBJECT_ID.test(subject)) throw new Error('A verified account ID is required for agent profile sync.');
  return subject;
}

export const agentProfileSyncField = managed => managed ? 'workspaceAgentProfileSync' : 'agentProfileSync';

function syncEnrollment(workspace, subject, managed) {
  const enrollment = workspace[agentProfileSyncField(managed)];
  const enabled = enrollment?.subject === accountSubject(subject);
  return {
    enabled,
    version: enrollment?.version ?? null,
    checkpoint: enabled ? enrollment.checkpoint : null,
    ...(managed ? { disabled: enrollment?.disabledFor === subject } : {}),
  };
}

export function readAgentProfileSync(workspace, subject, managed = false) {
  return { ...syncEnrollment(workspace, subject, managed), profiles: workspaceProfiles(workspace.agents, managed) };
}

export function agentProfileSyncKeyRef(workspace, subject) {
  const enrollment = workspace.agentProfileSync;
  const keyRef = enrollment?.keyRef ?? enrollment?.version;
  return subject && enrollment?.subject === subject && /^[a-zA-Z0-9-]{8,64}$/.test(keyRef || '')
    ? `agent-sync-${keyRef}` : null;
}

export async function accessAgentProfileSyncKey({ currentWorkspace, subject, vault, request }) {
  const activeRef = () => {
    const workspace = currentWorkspace();
    return agentProfileSyncKeyRef(workspace, subject);
  };
  const ref = activeRef();
  if (!request) {
    const passphrase = ref && vault ? await vault.get(ref) : '';
    return { passphrase: activeRef() === ref ? passphrase || '' : '' };
  }
  if (!ref || currentWorkspace().agentProfileSync.version !== request.expectedVersion) {
    throw Object.assign(new Error('Agent sync changed before the password could be saved. Sync again.'), { status: 409 });
  }
  if (request.approved !== true || typeof request.passphrase !== 'string' ||
      request.passphrase.length < 12 || request.passphrase.length > 400) {
    throw Object.assign(new Error('Approve saving a valid agent sync password.'), { status: 400 });
  }
  if (!vault) throw Object.assign(new Error('Protected password storage is unavailable on this device.'), { status: 503 });
  await vault.set(ref, request.passphrase);
  let stillEnrolled = false;
  try { stillEnrolled = activeRef() === ref; }
  finally { if (!stillEnrolled) await vault.remove(ref); }
  if (!stillEnrolled) throw Object.assign(new Error('Agent sync was turned off before saving the password.'), { status: 409 });
  return { saved: true };
}

export function assertAgentProfileSyncWrite(workspace, { subject, request, managed = false }) {
  const current = syncEnrollment(workspace, subject, managed);
  if (!request || typeof request !== 'object' || Array.isArray(request)) throw new Error('The agent sync request is invalid.');
  if (request.expectedVersion !== current.version) {
    throw Object.assign(new Error('The agent sync checkpoint changed. Refresh before syncing.'), { status: 409, code: 'AGENT_PROFILE_SYNC_STALE' });
  }
  if (request.disable === true) return current;
  if (workspace[agentProfileSyncField(managed)]?.subject && !current.enabled) {
    throw Object.assign(new Error('Turn off sync for the other Google account before enabling it here.'), { status: 403 });
  }
  if (!current.enabled && request.enable !== true) {
    throw Object.assign(new Error('Enable encrypted agent sync on this device first.'), { status: 409, code: 'AGENT_PROFILE_SYNC_DISABLED' });
  }
  // Workspace sign-in authorizes ongoing sync for this account. Standalone
  // profile sharing still follows the owner's separate approval setting.
  if ((!current.enabled || (!managed && workspace.settings.approvalPolicy === 'ask')) && request.approved !== true) {
    throw Object.assign(new Error('Approve encrypted agent profile sync on this device.'), { status: 409, code: 'AGENT_PROFILE_SYNC_APPROVAL_REQUIRED' });
  }
  if (!sameValue(workspaceProfiles(workspace.agents, managed), portableAgentProfiles(request.expectedProfiles, managed))) {
    throw Object.assign(new Error('Agent profiles changed during sync. Try again with the current profiles.'), { status: 409, code: 'AGENT_PROFILE_SYNC_STALE' });
  }
  return current;
}

/** Write both the reviewed profiles and their common base to the same local snapshot. */
export function writeAgentProfileSync(workspace, { subject, request, createAgent, createMemoryLineage, version, at, managed = false }) {
  const field = agentProfileSyncField(managed);
  const current = assertAgentProfileSyncWrite(workspace, { subject, request, managed });
  if (request.disable === true) {
    workspace[field] = { version, subject: null, checkpoint: null, ...(managed ? { disabledFor: subject } : {}) };
    return workspace;
  }
  const { checkpoint } = request;
  if (checkpoint && (typeof checkpoint.revision !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(checkpoint.revision))) {
    throw new Error('The encrypted sync checkpoint has an invalid revision.');
  }
  const nextCheckpoint = checkpoint ? {
    revision: checkpoint.revision,
    profiles: portableAgentProfiles(checkpoint.profiles, managed),
    ...(checkpoint.pending ? { pending: portableAgentProfileEnvelope(checkpoint.pending) } : {}),
  } : null;
  if (current.checkpoint && !nextCheckpoint) throw new Error('The previous sync checkpoint must be retained until sync is disabled.');
  const agents = applyAgentProfileSync({
    agents: workspace.agents, expectedProfiles: request.expectedProfiles, profiles: request.profiles, createAgent, createMemoryLineage, managed,
  });
  const previous = new Map(workspace.agents.map(agent => [agent.id, agent]));
  workspace.agents = agents.map(agent => previous.get(agent.id) === agent ? agent : { ...agent, updatedAt: at });
  const keyRef = current.enabled ? workspace[field].keyRef ?? current.version : version;
  workspace[field] = { version, subject, keyRef, checkpoint: nextCheckpoint };
  return workspace;
}

export function isAgentProfileRevisionId(value) {
  return typeof value === 'string' && REVISION_ID.test(value);
}

function revisionMetadata(revision, parents) {
  if (!isAgentProfileRevisionId(revision) || !Array.isArray(parents) ||
      parents.some(parent => !isAgentProfileRevisionId(parent) || parent === revision) ||
      new Set(parents).size !== parents.length) throw new Error('The agent sync revision has invalid parent IDs.');
  return { revision, parents: [...parents].sort() };
}

export function portableAgentProfileEnvelope(envelope) {
  if (envelope?.format !== 'hexigrid-browser-vault' || envelope.version !== 1 || envelope.purpose !== FORMAT ||
      envelope.cipher !== 'AES-256-GCM' || envelope.kdf !== 'PBKDF2-SHA-256' || envelope.iterations !== 600000 ||
      typeof envelope.ciphertext !== 'string' || !envelope.ciphertext.length || envelope.ciphertext.length > MAX_CIPHERTEXT_LENGTH ||
      envelope.ciphertext.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(envelope.ciphertext) ||
      typeof envelope.salt !== 'string' || !/^[A-Za-z0-9+/]{22}==$/.test(envelope.salt) ||
      typeof envelope.iv !== 'string' || !/^[A-Za-z0-9+/]{16}$/.test(envelope.iv)) {
    throw new Error('This file is not a supported encrypted agent profile snapshot.');
  }
  const { format, version, purpose, cipher, kdf, iterations, salt, iv, ciphertext } = envelope;
  return { format, version, purpose, cipher, kdf, iterations, salt, iv, ciphertext };
}

export async function encryptAgentProfileSnapshot({ subject, revision, parents = [], agents, passphrase, managed = false }, crypto = globalThis.HexiGridBrowserCrypto) {
  const payload = { format: FORMAT, version: VERSION, subject: accountSubject(subject),
    ...revisionMetadata(revision, parents), profiles: portableAgentProfiles(agents, managed) };
  return portableAgentProfileEnvelope(await crypto.encryptWithPassphrase(payload, passphrase, FORMAT));
}

export async function decryptAgentProfileSnapshot({ subject, revision, envelope, passphrase, managed = false }, crypto = globalThis.HexiGridBrowserCrypto) {
  const expectedSubject = accountSubject(subject);
  const payload = await crypto.decryptWithPassphrase(portableAgentProfileEnvelope(envelope), passphrase, FORMAT);
  if (payload?.format !== FORMAT || payload.version !== VERSION) throw new Error('This file does not contain a supported agent profile snapshot.');
  if (payload.subject !== expectedSubject) throw new Error('This encrypted snapshot belongs to a different account.');
  if (payload.revision !== revision) throw new Error('This encrypted snapshot belongs to a different revision.');
  return { ...revisionMetadata(payload.revision, payload.parents), profiles: portableAgentProfiles(payload.profiles, managed) };
}

async function reconcileCloudRevisions(revisions, review, deviceProfiles, managed) {
  if (!revisions.size) return { heads: [], profiles: [], conflicts: [] };
  const referenced = new Set();
  const children = new Map([...revisions.keys()].map(id => [id, []]));
  const waiting = new Map();
  const roots = [];
  for (const { revision, parents } of revisions.values()) {
    waiting.set(revision, parents.length);
    if (!parents.length) roots.push(revision);
    for (const parent of parents) {
      if (!children.has(parent)) throw new Error('Drive agent sync history is incomplete. Try again before syncing.');
      children.get(parent).push(revision);
      referenced.add(parent);
    }
  }
  // Process parent edges in order and reject a broken or cyclic history.
  for (let index = 0; index < roots.length; index++) {
    for (const child of children.get(roots[index])) {
      const remaining = waiting.get(child) - 1;
      waiting.set(child, remaining);
      if (!remaining) roots.push(child);
    }
  }
  if (roots.length !== revisions.size) throw new Error('Drive agent sync history has a circular revision.');
  // Older clients can omit the history ID and memory switches. Recover
  // missing values only from authenticated parents of the same profile.
  let effective = revisions;
  if (managed) {
    effective = new Map();
    for (const id of roots) {
      const revision = revisions.get(id);
      const inherited = new Map();
      for (const parent of revision.parents) for (const profile of effective.get(parent).profiles) {
        if (!inherited.has(profile.id)) inherited.set(profile.id, []);
        inherited.get(profile.id).push(profile);
      }
      effective.set(id, { ...revision, profiles: revision.profiles.map(profile => {
        const parents = inherited.get(profile.id);
        if (!parents) return profile;
        const next = { ...profile };
        for (const key of ['memoryLineageId', ...MEMORY_PREFERENCES]) {
          if (next[key] !== undefined) continue;
          const values = new Set(parents.map(parent => parent[key]).filter(value => value !== undefined));
          if (values.size === 1) next[key] = values.values().next().value;
          if (values.size > 1) next[key] = key === 'memoryLineageId' ? null : false;
        }
        return next;
      }) });
    }
  }
  const heads = [...revisions.keys()].filter(id => !referenced.has(id)).sort();
  const ancestors = head => {
    const visited = new Set();
    const next = [head];
    while (next.length) {
      const id = next.pop();
      if (visited.has(id)) continue;
      visited.add(id);
      next.push(...revisions.get(id).parents);
    }
    return visited;
  };
  let profiles = effective.get(heads[0]).profiles;
  const mergedAncestors = ancestors(heads[0]);
  for (const head of heads.slice(1)) {
    const incomingAncestors = ancestors(head);
    const common = new Set([...incomingAncestors].filter(id => mergedAncestors.has(id)));
    const bases = [...common].filter(id => children.get(id).every(child => !common.has(child)));
    const [base = [], ...alternateBases] = bases.map(id => effective.get(id).profiles);
    const result = await reviewAgentProfileMerge(reconcileAgentProfiles({ base, alternateBases, managed,
      local: profiles, remote: effective.get(head).profiles }), review, 'drive', deviceProfiles, managed);
    if (result.conflicts.length) return { heads, ...result };
    profiles = result.profiles;
    for (const id of incomingAncestors) mergedAncestors.add(id);
  }
  return { heads, profiles, conflicts: [] };
}

/**
 * Run one authorized sync. Save the exact encrypted upload locally before
 * sending it, so retrying can use the same Drive ID even after an app restart.
 */
export async function synchronizeAgentProfiles({ local, cloud, subject, passphrase, enable = false, approved = false, previous,
  reviewConflicts, managed = false, readInitialProfiles }, crypto = globalThis.HexiGridBrowserCrypto) {
  const keyBySalt = new Map();
  let familySalt;
  const keyFor = salt => {
    if (!keyBySalt.has(salt)) keyBySalt.set(salt, crypto.deriveKey(passphrase, crypto.base64ToBytes(salt)));
    return keyBySalt.get(salt);
  };
  const sessionCrypto = {
    async decryptWithPassphrase(envelope) {
      const decoded = await crypto.open(envelope, await keyFor(envelope.salt));
      familySalt ??= envelope.salt;
      return decoded;
    },
    async encryptWithPassphrase(value, password, purpose) {
      // Descendant revisions share a random family salt and a non-extractable
      // key. seal generates a fresh AES-GCM nonce for every revision.
      if (!familySalt) return crypto.encryptWithPassphrase(value, password, purpose);
      return crypto.seal(value, await keyFor(familySalt), { purpose, salt: familySalt });
    },
  };
  const write = (current, profiles, checkpoint) => local.write({
    expectedVersion: current.version, expectedProfiles: current.profiles, enable, approved, profiles, checkpoint,
  });
  const open = (revision, envelope) => decryptAgentProfileSnapshot({ subject, revision, envelope, passphrase, managed }, sessionCrypto);
  const details = profiles => portableAgentProfiles(profiles, managed).map(({ memoryLineageId, ...fields }) => fields);
  const sameDetails = (left, right) => sameValue(details(left), details(right));
  // An older device can retain the exact encrypted revision while omitting
  // its optional flags from the local checkpoint. Compare every field it kept.
  const checkpointMatches = (saved, checkpoint) => {
    if (sameValue(saved, checkpoint)) return true;
    if (!managed || !saved || !Array.isArray(checkpoint)) return false;
    const comparison = saved.map((profile, i) => {
      const copy = { ...profile };
      for (const key of MEMORY_PREFERENCES) if (checkpoint[i]?.[key] === undefined) delete copy[key];
      return copy;
    });
    return sameValue(comparison, checkpoint);
  };
  const finishUpload = async (snapshot) => {
    const { revision, profiles, pending } = snapshot.checkpoint;
    const verifyCurrent = async () => {
      const current = await local.read();
      if (!current.enabled || current.checkpoint?.revision !== revision ||
          !sameValue(current.checkpoint.pending, pending)) throw new Error('Agent sync changed before the upload completed. Refresh and try again.');
      return current;
    };
    await verifyCurrent();
    await cloud.publishRevision(revision, pending);
    const current = await verifyCurrent();
    return write(current, current.profiles, { revision, profiles });
  };

  let current = await local.read();
  if (!current.enabled && (!enable || !approved)) return { status: 'disabled' };
  const revisions = new Map();
  if (current.checkpoint?.pending) {
    const saved = await open(current.checkpoint.revision, current.checkpoint.pending);
    if (!checkpointMatches(saved.profiles, current.checkpoint.profiles)) throw new Error('The pending agent profile revision does not match local sync state.');
    current = await finishUpload(current);
    revisions.set(saved.revision, saved);
  }
  const listing = (await cloud.listRevisions()).slice().sort();
  if (current.enabled && previous?.local && current.version === previous.local.version &&
      sameValue(current.profiles, previous.local.profiles) && sameValue(listing, previous.listing)) return previous;
  const synced = (local, ids = listing) => ({ status: 'synced', local, listing: ids });
  // Overlap a small number of independent Drive reads. A revision can be
  // several MiB. Keep decryption and parent traversal in stable listing order
  // and drain the current batch before exiting on a failed read.
  const missing = listing.filter(id => !revisions.has(id));
  for (let start = 0; start < missing.length; start += 4) {
    const batch = missing.slice(start, start + 4);
    const results = await Promise.allSettled(batch.map(async id => cloud.readRevision(id)));
    for (const [index, result] of results.entries()) {
      if (result.status === 'rejected') throw result.reason;
      const id = batch[index];
      revisions.set(id, await open(id, result.value));
      results[index] = undefined;
    }
  }
  let reviewed = false;
  const review = approved && reviewConflicts ? async (...args) => {
    const answer = await reviewConflicts(...args);
    reviewed ||= Boolean(answer);
    return answer;
  } : undefined;
  const remote = await reconcileCloudRevisions(revisions, review, current.profiles, managed);
  if (remote.conflicts.length) return { status: 'conflict', conflicts: remote.conflicts };
  // An interrupted first sync may have published the workspace backup before
  // its first profile revision. Use the original profiles as the remote copy.
  if (managed && !remote.heads.length && !current.checkpoint && readInitialProfiles) {
    remote.profiles = workspaceProfiles(await readInitialProfiles(), true);
  }
  const base = current.checkpoint?.profiles ?? [];
  if (current.checkpoint && !checkpointMatches(revisions.get(current.checkpoint.revision)?.profiles, base)) {
    throw new Error('The previous agent sync revision was not found in Drive. Your local profiles were kept.');
  }
  const plan = await reviewAgentProfileMerge(reconcileAgentProfiles({ base, local: current.profiles, remote: remote.profiles,
    managed, preferCloudLineage: managed }), review, 'device', current.profiles, managed);
  if (plan.conflicts.length) return { status: 'conflict', conflicts: plan.conflicts };
  if (reviewed && !sameValue((await cloud.listRevisions()).slice().sort(), listing)) {
    throw new Error('Another device synced while you were reviewing. Open agent sync again to review the current versions.');
  }
  if (!remote.heads.length && !plan.profiles.length) {
    return synced(current.enabled ? current : await write(current, [], null));
  }
  if (remote.heads.length === 1 && sameValue(plan.profiles, revisions.get(remote.heads[0]).profiles)) {
    const revision = remote.heads[0];
    // Older devices could save the profile checkpoint without its memory ID.
    // Reapply once the ID is free. Never replace an existing or retired identity.
    const missing = new Set(), occupied = new Set(), unique = new Map();
    if (managed) {
      for (const p of current.profiles) {
        if (p.memoryLineageId === undefined) missing.add(p.id);
        else occupied.add(p.memoryLineageId);
      }
      for (const { id, memoryLineageId } of plan.profiles) {
        if (memoryLineageId) unique.set(memoryLineageId, unique.has(memoryLineageId) ? null : id);
      }
    }
    const canAdopt = [...unique].some(([lineage, id]) => missing.has(id) && !occupied.has(lineage));
    if (!current.enabled || current.checkpoint?.revision !== revision || canAdopt || !sameDetails(current.profiles, plan.profiles)) {
      current = await write(current, plan.profiles, { revision, profiles: plan.profiles });
    }
    return synced(current);
  }
  const revision = await cloud.reserveRevision();
  const pending = await encryptAgentProfileSnapshot({ subject, revision, parents: remote.heads, agents: plan.profiles, passphrase, managed }, sessionCrypto);
  const staged = await write(current, plan.profiles, { revision, profiles: plan.profiles, pending });
  const saved = await finishUpload(staged);
  return sameDetails(saved.profiles, plan.profiles)
    ? synced(saved, [...new Set([...revisions.keys(), revision])].sort())
    : { status: 'local-edits-pending', local: saved };
}
