import { bytesToHex } from '@noble/hashes/utils';
import { sha256 } from '@noble/hashes/sha256';
import { applyLinkedProfile, profileSyncContract, PROFILE_SYNC_GRANT } from '../lib/agent-link-profile-core.mjs';
import { assertContinuitySafe } from '../public/continuity-security.mjs';
import { evaluatePolicy } from '../public/policy.mjs';
import { datedMemoryBackupFile, datedMemoryHistoryLogs, linkBackupEvent, materializeDatedMemory,
  normalizeDatedMemoryRevision, normalizeEntry, verifyBackupEvents, datedMemoryBackupLogs, MAX_ENTRIES_PER_DAY } from '../public/dated-memory-history.mjs';
import { agentFilePath } from '../public/workspace-agent-files.mjs';
import { assertMemoryWriteRiskSafe } from '../public/dated-memory-schema.mjs';

const fail = (message, status = 409) => { throw Object.assign(new Error(message), { status }); };
const hash = value => bytesToHex(sha256(value));
const linkedProjectDimension = (agent, id) => 'linked-agent-projects/agent-' + hash(agent).slice(0, 24) + '/' + id;
const limit = 64 * 1024 * 1024; // Same phone preview and upload budget, never preallocate the declared size.
const activeAgent = (state, id) => {
  const agent = state.agents.find(a => a.id === id), lineage = agent?.continuityLineage;
  if (!lineage?.id || lineage.activityState !== 'active' || lineage.activeAgentId !== id ||
      state.agents.some(a => a !== agent && a.continuityLineage?.id === lineage.id && a.continuityLineage.activityState === 'active')) {
    fail('Open the original active agent profile on this device before syncing.', 403);
  }
  return agent;
};

export function phoneProfileBinding(state, id, scope) {
  if (!scope) fail('Unlock the personal workspace on this device before syncing.', 403);
  return hash(JSON.stringify([scope, id, activeAgent(state, id).continuityLineage.id]));
}

async function historyStore(files, lineageId, agentId, output) {
  const selected = files.filter(f => f.area === 'dated-memory' && f.path.startsWith(lineageId + '/'));
  const logs = (await datedMemoryBackupLogs(selected)).get(lineageId) || [];
  if (logs.length !== selected.length) fail('A saved memory file is unavailable.');
  const { events, tip } = await verifyBackupEvents(logs, lineageId);
  const facts = materializeDatedMemory(events);
  async function append(input) {
    const createdAt = input.createdAt || new Date().toISOString();
    const date = createdAt.slice(0, 10);
    const event = normalizeEntry({ ...input, agentId, createdAt }, { lineageId, date, now: createdAt });
    if (!event.kind) assertMemoryWriteRiskSafe({ text: event.text });
    const linked = await linkBackupEvent(event, events.length + 1, tip);
    // Verify the event against the existing chain, even when backfilling an older day.
    materializeDatedMemory([...events, linked]);
    const day = logs.find(l => l.date === date);
    const log = day ? { ...day, entries: [...day.entries, linked] } : datedMemoryHistoryLogs(lineageId, [linked])[0];
    if (log.entries.length > MAX_ENTRIES_PER_DAY) fail('The memory log for this date is full.');
    output.push(await datedMemoryBackupFile(log));
    return { date };
  }
  return {
    getById: ({ id }) => facts.get(id),
    append,
    appendRevision({ id, by, why, changes, expectedRevision }) {
      const current = facts.get(id);
      if (current?.agentId !== agentId || current.revision !== expectedRevision) fail('The saved record changed.');
      return append({ kind: 'revision', revisionId: 'revision-' + crypto.randomUUID(), id, by, why,
        expectedRevision, changes: normalizeDatedMemoryRevision(current, changes) });
    }
  };
}

// Staging is private to this WebView session. Only a verified attachment
// referenced by a committed record reaches encrypted storage or Drive.
export function phoneProfileStore({ vault, session, save, encode }) {
  const uploads = new Map();
  const clear = id => {
    for (const [key, pending] of uploads) if (!id || pending.id === id) uploads.delete(key);
  };
  function access(link, state, read = false) {
    const agent = activeAgent(state, link.agentId);
    if (link.status !== 'connected' || !link.capabilities.includes(PROFILE_SYNC_GRANT) ||
        link.profileBinding !== phoneProfileBinding(state, agent.id, vault.phoneProfileScope())) {
      fail('Open the original workspace and check this Link’s profile sync permission.', 403);
    }
    const decision = evaluatePolicy({ approvalPolicy: agent.approvalPolicy || state.settings.approvalPolicy,
      capability: read ? 'read_local' : 'write_workspace', risk: read ? 'low' : 'medium', modeScoped: false });
    if (decision.decision !== 'allow') fail(decision.reason, 403);
    return agent;
  }
  function orientation(link) {
    const contract = profileSyncContract(undefined, link.purpose === 'profile-return');
    delete contract.roomMedia;
    contract.mediaLibrary.guidance = 'Find saved media by title in Entertainment → Media → Agent media.';
    contract.attachments = 'Use profile-sync --attachment or --attachments. Send files in chunks. Keep each transfer under 64 MiB. Restart an interrupted upload from byte zero.';
    try {
      if (session() == null) fail('Unlock your personal workspace to receive profile records.');
      const agent = access(link, vault.readView('phoneProfile'));
      contract.availability = { canWrite: true };
      contract.lastReceivedAt = link.lastProfileSyncAt || null;
      contract.lastRecordVerifiedAt = link.lastProfileVerifiedAt || null;
      return { profileSync: contract, selfAppearance: { hasProfilePicture: Boolean(agent.avatarImage) } };
    } catch (error) {
      contract.availability = { canWrite: false, reason: error.message };
      return { profileSync: contract };
    }
  }
  async function receive(link, body, check) {
    const revision = session();
    if (revision == null) fail('Unlock your personal workspace to receive profile records.', 403);
    const state = vault.readView('phoneProfileData');
    const read = ['media-list', 'revision'].includes(body?.kind);
    const agent = access(link, state, read), lineageId = agent.continuityLineage.id;
    const authorize = () => {
      check();
      if (revision !== session()) fail('The workspace changed during transfer. Retry the pending record.');
    };
    authorize();
    const files = state.privateFiles?.files || [], output = [], consumed = [];
    let history;
    const memory = Object.fromEntries(['getById', 'append', 'appendRevision'].map(method =>
      [method, async args => {
        if (state.memoryFacts?.some(item => item.id === args.id)) fail('An existing local memory needs review before sync.');
        history ??= await historyStore(files, lineageId, agent.id, output);
        return history[method](args);
      }]));
    function writeAttachment(file, offset, chunk) {
      const parsed = agentFilePath(file.path);
      if (!parsed || parsed.lineageId !== lineageId) fail('Invalid file for this profile.');
      const key = link.id + '/' + link.profileBinding + '/' + file.path;
      const existing = files.find(f => f.area === 'workspace' && f.path === file.path);
      const size = file.bytes?.length ?? file.size;
      if (size > limit) fail('This file exceeds the phone’s 64 MiB transfer limit.', 413);
      if (existing) {
        if (existing.sha256 !== parsed.sha256 || existing.size !== size) fail('The saved file has changed.');
        return { offset: size };
      }
      const pending = uploads.get(key);
      if (chunk) {
        if (pending && pending.size !== size) fail('The file size changed during upload.');
        const stage = pending || { id: link.id, size, parts: [], length: 0 };
        if (stage.length !== offset) return { offset: stage.length };
        if ([...uploads.values()].reduce((sum, item) => sum + item.length, chunk.length) > limit) {
          fail('Finish the current phone upload before sending more files.', 413);
        }
        stage.parts.push(chunk);
        stage.length += chunk.length;
        uploads.set(key, stage);
        if (stage.length === size) {
          const bytes = new Uint8Array(size);
          let at = 0;
          for (const part of stage.parts) { bytes.set(part, at); at += part.length; }
          uploads.delete(key);
          if (hash(bytes) !== parsed.sha256) fail('The uploaded file changed. Send it again.');
          assertContinuitySafe(new TextDecoder().decode(bytes));
          uploads.set(key, { id: link.id, size, length: size, bytes });
        }
        return { offset: stage.length };
      }
      const bytes = file.bytes || pending?.bytes;
      if (!bytes || bytes.length !== size) fail('Upload the complete attachment before sending its record.');
      output.push({ area: 'workspace', path: file.path, size, sha256: parsed.sha256, data: encode(bytes) });
      consumed.push(key);
    }
    let project;
    const record = await applyLinkedProfile({ agent, state, authorize, memory, writeAttachment, linkedProjectDimension,
      saveState({ assertAuthorized, prepareSnapshot }) {
        assertAuthorized();
        project = prepareSnapshot;
      }
    }, body);
    authorize();
    if (record.kind === 'media-list') for (const item of record.items) delete item.downloadPath;
    if (project || output.length) {
      await save(current => {
        const next = project ? project(current) : current;
        if (output.length) {
          const bundle = next.privateFiles || { files: [] };
          next.privateFiles = { ...bundle, areas: [...new Set([...(bundle.areas || []), ...output.map(f => f.area)])],
            files: [...bundle.files.filter(f => !output.some(item => item.area === f.area && item.path === f.path)), ...output] };
        }
        next.ownerMemoryVersion = crypto.randomUUID();
        return next;
      }, authorize, { agentId: agent.id, action: 'agent-link:profile-sync', capability: 'write_workspace',
        source: 'agent-link', risk: 'medium', detail: 'Saved a linked ' + record.kind + ' record to this profile.' });
      for (const key of consumed) uploads.delete(key);
    }
    return record;
  }
  return { receive, clear, orientation };
}
