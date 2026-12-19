import { createHash } from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import { assertContinuitySafe, stableContinuityJson } from './continuity-security.mjs';
import { createAgentSkill, reviseAgentSkill } from './agent-skills.mjs';
import { assertAgentActivity } from './continuity-lineage.mjs';
import { cleanImageData, MAX_PROFILE_IMAGE_LENGTH } from './profile-image.mjs';
import { MAX_LINK_ATTACHMENT_BYTES, writeAgentLinkWorkspaceFile, stageAgentAttachment } from './agent-link-workspace.mjs';
import { linkedProjectDimension } from './linked-project-dimensions.mjs';

export const PROFILE_SYNC_PATH = '/agent-link/v1/profile-sync';
export const PROFILE_SYNC_GRANT = 'own-profile-sync';
const kinds = ['memory', 'rule', 'goal', 'skill', 'project', 'media'];
export const PROFILE_SYNC_KINDS = Object.freeze(['profile', ...kinds]);
const labels = { memory: 'Memory', rule: 'Agent rule', goal: 'Agent goal', project: 'Agent project', media: 'Agent media' };
const keyPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const sha = value => createHash('sha256').update(value).digest('hex');
const fingerprint = value => sha(stableContinuityJson(value));

// An older or replaced Link can lack its transfer log. Only count profile
// text that still matches the receipt written by syncLinkedProfile.
export function hasSavedLinkedProfile(agent) {
  return ['personality', 'instructions'].some(field => typeof agent?.[field] === 'string' &&
    agent[field].trim() && agent.linkProfileFields?.[field] === fingerprint(agent[field]));
}
const uuid = value => sha(value).slice(0, 32).replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5');
const failure = (message, status = 400) => Object.assign(new Error(message), { status });

// Match failures to the submitted record without storing its private source ID.
export function attachmentAttempt(body) {
  if (body?.kind === 'profile') return sha('profile/');
  if (![...kinds,'attachment-chunk'].includes(body?.kind) ||
      typeof body.sourceId !== 'string' || !keyPattern.test(body.sourceId)) return;
  return sha(body.sourceId);
}

function string(value, limit, label) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0') || Buffer.byteLength(value) > limit) {
    throw failure(`Provide ${label} of at most ${limit} bytes.`);
  }
  return value.trim();
}

function checkFields(value, fields) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !fields.includes(key))) {
    throw failure(`Use these fields: ${fields.join(', ')}.`);
  }
}

function sourceKey(value) {
  if (typeof value !== 'string' || !keyPattern.test(value)) throw failure('Use a stable sourceId with letters, numbers, dots, underscores, colons or hyphens.');
  return value;
}

function originalTime(value) {
  if (value === undefined) return null;
  const time = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}(?:T.+)?$/.test(value) ? Date.parse(value) : NaN;
  if (!Number.isFinite(time) || time > Date.now()) throw failure('Use an original date or timestamp in ISO format.');
  return new Date(time).toISOString();
}

function artifact(workspaceRoot, lineageId, sourceId, file) {
  checkFields(file, ['name', 'data', 'sha256', 'size']);
  const name = string(file.name, 120, 'a file name');
  if (!/^[A-Za-z0-9][A-Za-z0-9._ -]*\.[A-Za-z0-9]{1,10}$/.test(name)) throw failure('Use a file name with an extension and no folders.');
  if (/secret|credential|private[-_ ]?key|\.(?:key|pem|p12|pfx|env)$/i.test(name)) throw failure('Keep credentials and private keys in your vault.');
  if (file.data === undefined) {
    if (!/^[a-f0-9]{64}$/.test(file.sha256 || '') || !Number.isSafeInteger(file.size) || file.size < 1) throw failure('Supply the attachment size and SHA-256.');
    return { path: `agent-files/${lineageId}/${sha(sourceId).slice(0, 20)}/${file.sha256}/${name}`,
      root: workspaceRoot, size: file.size, digest: file.sha256 };
  }
  const data = file.data;
  if (typeof data !== 'string') throw failure('Invalid attachment data. Use base64 text or omit file and files from the record when using --attachment or --attachments.');
  if (data.length > MAX_LINK_ATTACHMENT_BYTES * 4 / 3) throw failure('This inline attachment exceeds 6 MiB. Upload it with --attachment or use --attachments for project files.', 413);
  const bytes = Buffer.from(data, 'base64');
  if (!bytes.length || bytes.toString('base64') !== data) throw failure('Supply the original file bytes as base64.');
  if (isUtf8(bytes)) assertContinuitySafe(bytes.toString('utf8'));
  const digest = sha(bytes);
  const path = `agent-files/${lineageId}/${sha(sourceId).slice(0, 20)}/${digest}/${name}`;
  return { path, root: workspaceRoot, bytes };
}

export function profileSyncContract(client = 'node scripts/companion_client.mjs', recordsOnly = false) {
  return {
    method: 'POST', path: PROFILE_SYNC_PATH,
    ...(recordsOnly && { recovery: 'For missing history, check accessible source records across the requested dates, including older gaps before the last save. Use revisionLookup with each original kind and sourceId. If found, preserve it. A revision proves presence only. Never copy it into expectedRevision to force a replacement. If absent, send the missing record with original createdAt when known and omit expectedRevision. Keep a failed or uncertain item pending and continue with other authorized records. Report confirmed dates, gaps and inaccessible sources separately. Do not claim full history from a successful batch.' }),
    ongoing: 'Keep a private checkpoint for this connection. On each provider save, wake or resume, compare the records you are authorized to share with your last confirmed saves. Send only new, changed and pending items when availability.canWrite permits. Keep each sourceId stable. Advance each checkpoint only after its saved or unchanged result. Keep failures pending separately. Never infer a completed transfer from a heartbeat or repeat a chat reply.',
    revisionLookup: { body: { kind: 'revision', recordKind: 'project', sourceId: '<your stable ID>' },
      guidance: 'After a restart, look up a memory, rule, goal, skill, project or media revision without writing. Compare with your last acknowledged revision. If it differs unexpectedly, preserve both versions and review the conflict. Never force a stale update.' },
    command: `${client} profile-sync --connection <id> --file <record.json>`,
    follow: 'With client 89 or later, add --follow for an authorized stable export of a memory, rule, goal, skill, project or media item. Update that file on provider changes. Reuse this client and its saved workspace. Use --unfollow to stop tracking. Profile fields and newly created records need an explicit send. Reconcile conflicts before resuming.',
    roomMedia: 'For an authorized new image, music or video in Sketch or Build, use the exact room event ID as media sourceId. Upload the original using profile-sync --attachment before room-reply. Confirm saved bytes first.',
    mediaLibrary: { body: { kind: 'media-list', query: '<optional title or words from the description>' },
      guidance: 'Find your saved media here without searching your memories. Share its ownerPath or tell the owner its title in Entertainment → Media → Agent media. Use downloadPath to read your own imported bytes on the signed Link. The media record keeps its description and project context.' },
    records: {
      profile: { kind: 'profile', personality: '<personality>', instructions: '<standing instructions>', avatarImage: '<optional original picture as an image data URL>' },
      memory: { kind: 'memory', sourceId: '<stable ID>', title: '<title>', text: '<one memory>', createdAt: '<optional original ISO date>', projectId: '<optional project key>', related: [{ kind: 'project', sourceId: '<project stable ID>' }] },
      rule: { kind: 'rule', sourceId: '<stable ID>', title: '<title>', text: '<one rule>' },
      goal: { kind: 'goal', sourceId: '<stable ID>', title: '<title>', text: '<goal and completion criteria>', status: 'active' },
      skill: { kind: 'skill', sourceId: '<stable ID>', createdAt: '<optional original ISO date>', skill: { name: '<name>', whenToUse: '<trigger>', procedure: '<steps>', successCheck: '<expected result>' } },
      project: { kind: 'project', sourceId: '<stable ID>', title: '<project or artifact title>', text: '<description>', file: { name: '<file name>', data: '<optional file bytes in base64>' } },
      media: { kind: 'media', sourceId: '<stable ID>', title: '<media title>', text: '<description>', file: { name: '<file name>', data: '<file bytes in base64>' } }
    },
    projects: 'Projects appear in Dimensions → Synced agent projects. Use profile-sync --file record.json with --attachment for one file or --attachments paths.json for the complete set of project files. paths.json contains a JSON array of local paths with distinct filenames. Omit file and files from record.json when using either flag. Use an HTTPS reference if originals are unavailable. One HTML file or index.html can open as a sandboxed preview. Send standalone images, video and audio as separate media records.',
    updates: 'Reuse the same kind and sourceId on later turns. For a deliberate change, send expectedRevision from the previous result. An exact retry returns the current revision. A project keeps its attachments when file and files are omitted on an update. Include only changed profile fields. Use active, paused or complete for goal status. Omit optional fields when unknown.',
    avatar: {
      body: { kind: 'profile', avatarImage: 'data:image/jpeg;base64,<portrait bytes>' },
      maxDataUrlCharacters: MAX_PROFILE_IMAGE_LENGTH,
      guidance: 'To set your own profile picture, use a profile record with avatarImage. A media record saves a photo as an attachment. If the portrait was already attached, use the same original local image bytes in avatarImage. Keep other fields out of this request. Use PNG, JPEG, WebP or GIF with the matching media type. Refresh signed orientation and check selfAppearance.hasProfilePicture. If an owner-set picture is protected, report the conflict.'
    },
    attachments: 'Use profile-sync --file <record.json> --attachment <local file> to upload in chunks without a per-file limit. Media appears in Entertainment → Media → Agent media. Save a short separate memory only when there is something worth recalling about making the media. Reference the media by kind and sourceId. Use url when bytes are unavailable.',
    scope: 'This updates the connected agent and its own records only. All requests use the existing signed connection. Account and permissions cannot be set here.'
  };
}

export async function syncLinkedProfile({ state, agent, workspaceRoot, memory, saveState, authorize, connectionId }, body) {
  const { id: agentId, continuityLineage } = agent;
  const lineageId = continuityLineage?.id;
  const author = 'agent-link:profile-sync';
  const assertCurrent = () => {
    authorize();
    assertAgentActivity(agent);
    if (!lineageId || agent.continuityLineage?.id !== lineageId) throw failure('This profile lineage changed.', 409);
  };
  assertCurrent();
  const kind = body?.kind;
  const recordId = (type, source) => `${type === 'skill' ? 'agent-skill' : 'memory'}-${uuid(`${lineageId}:profile-sync:${type}:${source}`)}`;
  if (kind === 'revision') {
    checkFields(body, ['kind', 'recordKind', 'sourceId']);
    const type = body.recordKind;
    if (!kinds.includes(type)) throw failure('Choose memory, rule, goal, skill, project or media for recordKind.');
    const sourceId = sourceKey(body.sourceId);
    const id = recordId(type, sourceId);
    let item, revision, protectedEdit = false;
    if (type === 'skill') {
      item = state.agentSkills?.find(row => row.id === id && row.agentId === agentId && row.lineageId === lineageId);
      const last = item?.revisions?.at(-1);
      revision = last?.revision;
      protectedEdit = last?.by !== author;
    } else if (type === 'media') {
      item = state.linkedAgentMedia?.find(row => row.id === id && row.agentId === agentId && row.lineageId === lineageId);
      revision = item?.revision;
    } else {
      item = await memory.getById({ lineageId, id, depth: 1 });
      assertCurrent();
      if (item && (item.agentId !== agentId || item.metadata?.linkedProfile?.sourceId !== sourceId ||
          item.metadata?.linkedProfile?.kind !== type)) throw failure('This record is unavailable.', 409);
      revision = item?.revision;
      protectedEdit = item && (!['active', 'conditional'].includes(item.status) || item.revisions.some(row => row.by !== author));
    }
    return { kind, recordKind: type, found: Boolean(item), ...(item && { revision, protectedEdit }) };
  }
  if (kind === 'media-list') {
    checkFields(body, ['kind', 'query', 'offset']);
    const query = typeof body.query === 'string' ? body.query.trim().toLowerCase().slice(0, 200) : '';
    const offset = Number.isSafeInteger(body.offset) && body.offset >= 0 ? body.offset : 0;
    const all = (state.linkedAgentMedia || []).filter(item => item.agentId === agentId && item.lineageId === lineageId &&
      (!query || (item.title + '\n' + item.text).toLowerCase().includes(query)));
    return { kind, items:all.slice(offset, offset + 25).map(item => ({ ...item,
      ownerPath:`/?agentMedia=${encodeURIComponent(agentId)}#media`,
      ...(item.file && { downloadPath:`/agent-link/v1/profile-media/${item.id}` })
    })), nextOffset:offset + 25 < all.length ? offset + 25 : null };
  }
  const writeAttachment = (file, offset, bytes) => file.bytes
    ? writeAgentLinkWorkspaceFile(file.root, { path:file.path, createOnly:true }, { binaryContent:file.bytes, createDirectories:true, assertCurrent })
    // Same-content files share a digest directory but each name needs its own staged upload.
    : stageAgentAttachment(file.root, file.path, { uploadKey:`${connectionId || agentId}/${file.path}`, size:file.size, digest:file.digest, offset, bytes, assertCurrent,
      validateChunk(tail, chunk) {
        const text = tail + chunk.toString('utf8');
        assertContinuitySafe(text);
        return text.slice(-4096);
      } });
  if (kind === 'attachment-chunk') {
    checkFields(body, ['kind', 'sourceId', 'file', 'offset', 'data']);
    const file = artifact(workspaceRoot, lineageId, sourceKey(body.sourceId), body.file);
    if (file.bytes || !Number.isSafeInteger(body.offset) || body.offset < 0 || body.offset > file.size) throw failure('Supply a valid attachment offset.');
    if (typeof body.data !== 'string' || body.data.length > 349528) throw failure('Send at most 256 KiB per chunk.', 413);
    const bytes = Buffer.from(body.data, 'base64');
    if (!bytes.length || bytes.length > 262144 || bytes.toString('base64') !== body.data || bytes.length > file.size - body.offset) throw failure('Supply valid chunk bytes.');
    return writeAttachment(file, body.offset, bytes);
  }
  if (kind === 'profile') {
    checkFields(body, ['kind', 'personality', 'instructions', 'avatarImage']);
    const changes = Object.fromEntries(Object.entries(body).filter(([field]) => field !== 'kind' && field !== 'avatarImage')
      .map(([field, value]) => [field, string(value, 12000, field)]));
    if (!Object.keys(changes).length && body.avatarImage === undefined) throw failure('Include personality, standing instructions or a profile picture.');
    assertContinuitySafe(changes);
    if (body.avatarImage !== undefined) {
      const image = cleanImageData(body.avatarImage);
      if (!image) throw failure('Use a PNG, JPEG, WebP or GIF image data URL for the profile picture.');
      changes.avatarImage = image;
    }
    const baseline = Object.fromEntries(Object.keys(changes).map(field => [field, agent[field] || '']));
    for (const [field, value] of Object.entries(changes)) {
      const current = baseline[field];
      if (current && current !== value && agent.linkProfileFields?.[field] !== fingerprint(current)) {
        throw failure(`The owner already set ${field}. Keep the owner’s value or ask them to edit it.`, 409);
      }
    }
    if (Object.keys(changes).every(field => changes[field] === baseline[field])) return { kind, id: agentId, changed: false };
    const apply = target => {
      Object.assign(target, changes, { updatedAt: new Date().toISOString() });
      target.linkProfileFields = { ...target.linkProfileFields, ...Object.fromEntries(Object.entries(changes).map(([key, value]) => [key, fingerprint(value)])) };
    };
    const guarded = () => {
      assertCurrent();
      if (Object.keys(changes).some(field => (agent[field] || '') !== baseline[field])) throw failure('The profile changed while saving.', 409);
    };
    await saveState({ assertAuthorized: guarded, prepareSnapshot: snapshot => {
      apply(snapshot.agents.find(item => item.id === agentId)); return snapshot;
    }, commit: () => apply(agent) });
    return { kind, id: agentId, changed: true };
  }

  if (!kinds.includes(kind)) throw failure('Choose profile, memory, rule, goal, skill, project or media.');
  const sourceId = sourceKey(body.sourceId);
  const createdAt = originalTime(body.createdAt);
  const id = recordId(kind, sourceId);
  const why = 'Update from the agent’s connected runtime';
  const revisionConflict = revision => Object.assign(failure(`Record revision is ${revision}. Supply that expectedRevision to update it.`, 409), { code: 'PROFILE_SYNC_REVISION_REQUIRED' });
  if (kind === 'skill') {
    checkFields(body, ['kind', 'sourceId', 'createdAt', 'expectedRevision', 'skill']);
    const existing = (state.agentSkills || []).find(item => item.id === id);
    const last = existing?.revisions.at(-1);
    const scope = { agentId, lineageId, by: author, why, at: new Date().toISOString() };
    const draft = createAgentSkill(body.skill, { ...scope, at: createdAt || scope.at });
    if (existing && (existing.agentId !== agentId || existing.lineageId !== lineageId || last.by !== author)) throw failure('The owner or another editor changed this skill.', 409);
    if (last && ['name', 'whenToUse', 'procedure', 'successCheck', 'status'].every(key => last[key] === draft.revisions[0][key])) {
      return { kind, id, revision: last.revision, changed: false };
    }
    if (last && body.expectedRevision !== last.revision) throw revisionConflict(last.revision);
    const next = existing ? reviseAgentSkill(existing, body.skill, { ...scope, expectedRevision: last.revision }) : { ...draft, id };
    const apply = target => { target.agentSkills = [...(target.agentSkills || []).filter(item => item.id !== id), next]; };
    await saveState({ assertAuthorized: () => {
      assertCurrent();
      if ((state.agentSkills || []).find(item => item.id === id) !== existing) throw failure('The skill changed while saving.', 409);
    }, prepareSnapshot: snapshot => { apply(snapshot); return snapshot; }, commit: () => apply(state) });
    return { kind, id, revision: next.revisions.length, changed: true };
  }

  checkFields(body, ['kind', 'sourceId', 'createdAt', 'expectedRevision', 'title', 'text', 'projectId', 'topicId', 'related',
    ...(kind === 'goal' ? ['status'] : []), ...(['project', 'media'].includes(kind) ? ['url', 'file'] : []),
    ...(kind === 'project' ? ['files'] : [])]);
  const title = string(body.title, 160, 'a title');
  const text = string(body.text, 49152, 'record text');
  let contextScope = body.projectId === undefined ? null : {
    projectId: sourceKey(body.projectId), ...(body.topicId === undefined ? {} : { topicId: sourceKey(body.topicId) })
  };
  if (body.topicId !== undefined && !contextScope || contextScope?.projectId.toLowerCase() === 'owner-notes') throw failure('Choose an agent project before adding a topic.');
  const goalStatus = kind === 'goal' ? (body.status ?? 'active') : null;
  if (goalStatus && !['active', 'paused', 'complete'].includes(goalStatus)) throw failure('A goal can be active, paused or complete.');
  if (body.related !== undefined && (!Array.isArray(body.related) || body.related.length > 50)) throw failure('Provide up to 50 related record references.');
  let related = (body.related || []).map(item => {
    checkFields(item, ['kind', 'sourceId']);
    if (!kinds.includes(item.kind)) throw failure('Choose a valid kind for every related record.');
    return { kind: item.kind, id: recordId(item.kind, sourceKey(item.sourceId)) };
  });
  let url = '';
  if (body.url !== undefined) {
    try {
      const parsed = new URL(string(body.url, 2000, 'an HTTPS reference'));
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new Error();
      url = parsed.href;
    } catch { throw failure('Use an HTTPS reference without embedded credentials.'); }
  }
  const file = body.file === undefined ? null : artifact(workspaceRoot, lineageId, sourceId, body.file);
  let files;
  if (body.files !== undefined) {
    if (file || !Array.isArray(body.files) || !body.files.length) throw failure('Provide file or a list of project files.');
    files = body.files.map(item => artifact(workspaceRoot, lineageId, sourceId, item));
    if (new Set(files.map(item => item.path.split('/').at(-1).toLowerCase())).size !== files.length) {
      throw failure('Use distinct names for files in this project.');
    }
  }
  if (kind === 'media' && !file && !url) throw failure('Include media bytes or an HTTPS reference.');
  const previousMemory = kind === 'media' ? null : await memory.getById({ lineageId, id, depth: 1 });
  assertCurrent();
  const previousProject = kind === 'project' && previousMemory?.metadata?.linkedProfile;
  if (previousProject) {
    if (body.url === undefined) url = previousProject.url || '';
    if (body.related === undefined) related = previousProject.related || [];
    if (body.projectId === undefined) contextScope = previousMemory.contextScope || null;
  }
  const savedFile = file?.path || (!files && previousProject?.file);
  const savedFiles = files?.map(item => item.path) || (!file && previousProject?.files);
  const dimension = kind === 'project' ? linkedProjectDimension(agentId, id) : undefined;
  const metadata = { category: labels[kind], linkedProfile: { kind, title, sourceId, related, ...(goalStatus ? { goalStatus } : {}),
    ...(url ? { url } : {}), ...(savedFile ? { file: savedFile } : {}), ...(savedFiles ? { files: savedFiles } : {}) } };
  const content = [title, text, goalStatus && `Goal status: ${goalStatus}`, url && `Source: ${url}`,
    ...[...(savedFile ? [savedFile] : []), ...(savedFiles || [])].map(attachment => `Workspace file: ${attachment}`)].filter(Boolean).join('\n\n');
  assertContinuitySafe({ content, metadata, contextScope });
  if (kind === 'media') {
    const current = () => (state.linkedAgentMedia || []).find(item => item.id === id && item.agentId === agentId && item.lineageId === lineageId);
    const previous = current();
    const record = { id, kind, agentId, lineageId, title, text, ...metadata.linkedProfile, contextScope,
      createdAt: previous?.createdAt || createdAt || new Date().toISOString(), revision: previous ? previous.revision + 1 : 0 };
    if (previous && fingerprint({ ...record, revision: previous.revision }) === fingerprint(previous)) {
      if (file) await writeAttachment(file);
      return { ...previous, changed: false };
    }
    if (previous && body.expectedRevision !== previous.revision) throw revisionConflict(previous.revision);
    if (file) await writeAttachment(file);
    const guard = () => {
      assertCurrent();
      if (current() !== previous) throw failure('The media record changed. Reload it before updating.', 409);
    };
    const apply = target => {
      target.linkedAgentMedia = [...(target.linkedAgentMedia || []).filter(item => item.id !== id), record];
      return target;
    };
    await saveState({ assertAuthorized: guard, prepareSnapshot: apply, commit: () => apply(state) });
    return { ...record, changed: true };
  }
  const previous = previousMemory;
  if (previous && (previous.agentId !== agentId || previous.metadata?.linkedProfile?.sourceId !== sourceId ||
      !['active', 'conditional'].includes(previous.status))) throw failure('This record is unavailable for updates.', 409);
  if (previous && previous.text === content && fingerprint(previous.metadata) === fingerprint(metadata) &&
      fingerprint(previous.contextScope || null) === fingerprint(contextScope)) {
    // A restore can leave the record intact but its files missing or only staged.
    for (const item of files || (file ? [file] : [])) await writeAttachment(item);
    return { kind, id, revision: previous.revision, changed: false,
      ...(savedFile ? { file: savedFile } : {}), ...(savedFiles ? { files: savedFiles } : {}), ...(dimension && { dimension }) };
  }
  if (previous?.revisions.some(revision => revision.by !== author)) {
    throw failure('This record has been reviewed or edited separately. Keep the current value or ask the owner to edit it.', 409);
  }
  if (previous && body.expectedRevision !== previous.revision) throw revisionConflict(previous.revision);
  for (const attachment of files || (file ? [file] : [])) await writeAttachment(attachment);
  const stored = previous
    ? await memory.appendRevision({ lineageId, id, changes: { text: content, metadata, ...(contextScope || previous.contextScope ? { contextScope } : {}) },
      by: author, why, expectedRevision: previous.revision, assertAuthorized: assertCurrent })
    : await memory.append({ lineageId, id, agentId, ...(createdAt ? { createdAt } : {}), text: content, metadata,
      ...(contextScope ? { contextScope } : {}), originKind: 'agent-proposal', assertAuthorized: assertCurrent });
  return { kind, id, revision: previous ? previous.revision + 1 : 0, changed: true, date: stored.entry?.date || stored.date,
    ...(savedFile ? { file: savedFile } : {}), ...(savedFiles ? { files: savedFiles } : {}), ...(dimension && { dimension }) };
}
