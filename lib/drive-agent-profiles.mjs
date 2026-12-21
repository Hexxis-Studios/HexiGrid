import { isAgentProfileRevisionId, portableAgentProfileEnvelope } from '../public/agent-profile-sync.mjs';
import { computerId, computerPurpose, computerEnvelope } from '../public/workspace-computers.mjs';
import { workspaceMediaPurpose, isGoogleWorkspaceRecordPurpose, uploadGoogleWorkspaceBackup, validGoogleWorkspaceFileId } from '../public/google-workspace-backup.mjs';

const API = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const MAX_ENVELOPE_BYTES = 17 * 1024 * 1024;

// Only a missing grant needs consent. Running out of storage must keep the grant.
export async function driveResponseError(response) {
  if (![401, 403, 507].includes(response.status)) return;
  let error;
  if (response.status !== 401) {
    try { error = (await response.json())?.error; } catch { /* No Drive error details. */ }
  }
  const reasons = [error?.errors, error?.details].filter(Array.isArray).flat().map(item => item?.reason);
  if (reasons.includes('storageQuotaExceeded')) {
    return Object.assign(new Error('Google Drive is full. Free space and retry workspace sync.'), { status: 507, code: 'GOOGLE_DRIVE_FULL' });
  }
  if (response.status === 401 || reasons.includes('ACCESS_TOKEN_SCOPE_INSUFFICIENT') || reasons.includes('insufficientPermissions')) {
    return Object.assign(new Error('Google Drive access is required. Retry and approve Drive access for the linked account.'), { status: 409, code: 'GOOGLE_DRIVE_CONSENT' });
  }
}

function requireRevision(id) {
  if (!isAgentProfileRevisionId(id)) throw new Error('The Drive agent profile revision ID is invalid.');
}

async function readEnvelope(response) {
  if (Number(response.headers.get('content-length')) > MAX_ENVELOPE_BYTES) throw new Error('The Drive agent profile revision is too large.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_ENVELOPE_BYTES) throw new Error('The Drive agent profile revision is too large.');
      chunks.push(decoder.decode(value, { stream: true }));
    }
    return portableAgentProfileEnvelope(JSON.parse(chunks.join('') + decoder.decode()));
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally { reader.releaseLock(); }
}

// Android WebView can drop large Drive responses after receiving HTTP 200.
export async function downloadDriveWorkspaceFile(request, id, { useRanges = false, onProgress } = {}) {
  if (!validGoogleWorkspaceFileId(id)) throw new Error('The Drive workspace file ID is invalid.');
  const file = `${API}/${encodeURIComponent(id)}`;
  const limit = 256 * 1024 * 1024;
  const chunkSize = 4 * 1024 * 1024;
  const media = file + '?alt=media';
  const metadata = () => request(file + '?fields=size,version', { signal: AbortSignal.timeout(15000) }).then(response => response.json());
  const original = useRanges ? await metadata() : null;
  const size = Number(original?.size);
  if (size > limit) throw new Error('The workspace backup is too large.');
  onProgress?.({ received: 0, total: Number.isSafeInteger(size) && size > 0 ? size : null });
  if (!useRanges || size <= chunkSize) {
    const response = await request(media, { signal: AbortSignal.timeout(60000) });
    if (Number(response.headers.get('content-length')) > limit) throw new Error('The workspace backup is too large.');
    return response.json();
  }
  if (!Number.isSafeInteger(size) || !original.version) throw new Error('Google Drive did not confirm the workspace backup size and version.');
  const bytes = new Uint8Array(size);
  const controller = new AbortController();
  let nextOffset = 0;
  let received = 0;
  async function downloadRange(offset) {
    const length = Math.min(chunkSize, size - offset);
    const range = `${offset}-${offset + length - 1}`;
    for (let retry = 0; ; retry++) {
      controller.signal.throwIfAborted();
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]);
        const response = await request(media, { headers: { Range: 'bytes=' + range }, signal });
        if (response.status !== 206) {
          await response.body?.cancel().catch(() => {});
          throw new Error('Google Drive did not return the requested portion of the backup.');
        }
        const returned = response.headers.get('content-range');
        if (returned && returned !== `bytes ${range}/${size}`) {
          await response.body?.cancel().catch(() => {});
          throw new Error('Google Drive returned a different portion of the backup.');
        }
        const chunk = new Uint8Array(await response.arrayBuffer());
        controller.signal.throwIfAborted();
        if (chunk.length !== length) throw new Error('Google Drive returned an incomplete portion of the backup.');
        bytes.set(chunk, offset);
        received += chunk.length;
        onProgress?.({ received, total: size });
        return;
      } catch (error) {
        controller.signal.throwIfAborted();
        if (error.name !== 'TypeError' && error.name !== 'TimeoutError' && error.name !== 'AbortError') throw error;
        if (retry === 2) throw new Error('The Google Drive download was interrupted. Reconnect and try opening your workspace again.', { cause: error });
      }
    }
  }
  async function downloadRanges() {
    while (nextOffset < size) {
      const offset = nextOffset;
      nextOffset += chunkSize;
      await downloadRange(offset);
    }
  }
  const downloads = [downloadRanges(), downloadRanges()];
  try {
    await Promise.all(downloads);
  } catch (error) {
    controller.abort();
    await Promise.allSettled(downloads);
    throw error;
  }
  const latest = await metadata();
  if (Number(latest.size) !== size || latest.version !== original.version) throw new Error('The Google Drive backup changed during download. Try opening it again.');
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}

/** The supplied request is scoped to one authenticated account. */
export function createDriveAgentProfileStore(request, { managed = false, useRanges = false } = {}) {
  const prefix = managed ? 'hexigrid-workspace-agent-profiles-v1-' : 'hexigrid-agent-profiles-v1-';
  const nameFor = id => `${prefix}${id}.json`;
  async function listRevisions() {
    const revisions = new Set();
    const pages = new Set();
    const query = new URLSearchParams({
      spaces: 'appDataFolder',
      q: `name contains '${prefix}' and trashed = false`,
      fields: 'nextPageToken,incompleteSearch,files(id,name)',
      pageSize: '100',
    });
    for (;;) {
      const page = await (await request(`${API}?${query}`)).json();
      if (page.incompleteSearch) throw new Error('Drive returned an incomplete agent profile listing. Try syncing again.');
      for (const { id, name } of page.files || []) {
        if (isAgentProfileRevisionId(id) && name === nameFor(id)) revisions.add(id);
      }
      const next = page.nextPageToken;
      if (!next) return [...revisions].sort();
      if (typeof next !== 'string' || pages.has(next)) throw new Error('Drive could not finish listing agent profile revisions.');
      pages.add(next);
      query.set('pageToken', next);
    }
  }

  async function reserveRevision() {
    const result = await (await request(`${API}/generateIds?count=1&space=appDataFolder&type=files`)).json();
    const [id] = result.ids || [];
    requireRevision(id);
    return id;
  }

  async function readRevision(id) {
    requireRevision(id);
    return readEnvelope(await request(`${API}/${encodeURIComponent(id)}?alt=media`));
  }

  async function publishRevision(id, envelope) {
    requireRevision(id);
    const encrypted = portableAgentProfileEnvelope(envelope);
    const boundary = `hexigrid-${id}`;
    const metadata = JSON.stringify({ id, name: nameFor(id), mimeType: 'application/json', parents: ['appDataFolder'] });
    const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(encrypted)}\r\n--${boundary}--\r\n`;
    const response = await request(`${UPLOAD}?uploadType=multipart&fields=id`, {
      method: 'POST', headers: { 'content-type': `multipart/related; boundary=${boundary}` }, body,
    }, [409]);
    if (response.status === 409) {
      const saved = await readRevision(id);
      if (JSON.stringify(saved) !== JSON.stringify(encrypted)) throw new Error('Drive already contains a different agent profile revision with this ID.');
    } else if ((await response.json()).id !== id) {
      throw new Error('Drive did not confirm the requested agent profile revision.');
    }
    return id;
  }

  const workspaceRecordPrefix = 'hexigrid-workspace-records-';
  const workspaceFile = id => {
    if (!validGoogleWorkspaceFileId(id)) throw new Error('The Drive workspace file ID is invalid.');
    return `${API}/${encodeURIComponent(id)}`;
  };
  const downloadWorkspaceBackup = id => downloadDriveWorkspaceFile(request, id, { useRanges });
  async function uploadWorkspaceRecords(envelope) {
    if (envelope?.format !== 'hexigrid-browser-vault' || (!isGoogleWorkspaceRecordPurpose(envelope.purpose) && envelope.purpose !== workspaceMediaPurpose) ||
        typeof envelope.ciphertext !== 'string' || envelope.ciphertext.length > 64 * 1024 * 1024) {
      throw new Error('Invalid encrypted workspace records.');
    }
    const file = new Blob([JSON.stringify(envelope)], { type: 'application/json' });
    const start = await request(`${UPLOAD}?uploadType=resumable&fields=id`, { method: 'POST',
      headers: { 'content-type': 'application/json', 'x-upload-content-type': file.type, 'x-upload-content-length': String(file.size) },
      body: JSON.stringify({ name: `${workspaceRecordPrefix}${crypto.randomUUID()}.json`, mimeType: file.type, parents: ['appDataFolder'] }),
    });
    const location = new URL(start.headers.get('location') || UPLOAD);
    if (location.origin !== new URL(UPLOAD).origin || location.pathname !== new URL(UPLOAD).pathname || !location.searchParams.get('upload_id')) {
      throw new Error('Drive returned an invalid workspace upload location.');
    }
    const completed = await request(location.href, { method: 'PUT', headers: { 'content-type': file.type }, body: file });
    const { id } = await completed.json();
    if (!validGoogleWorkspaceFileId(id)) throw new Error('Drive did not confirm the workspace record upload.');
    return id;
  }
  async function discardWorkspaceRecords(id) {
    const address = workspaceFile(id);
    const metadata = await (await request(`${address}?fields=name`)).json();
    if (!metadata.name?.startsWith(workspaceRecordPrefix)) throw new Error('The Drive file is not a workspace record upload.');
    await request(address, { method: 'DELETE' });
    return true;
  }

  // Only this prefix in the signed-in user's private appDataFolder is writable.
  // Never accept a Drive file ID or arbitrary path from the renderer.
  async function computerFiles(device = '') {
    if (device && !computerId(device)) throw new Error('Invalid computer ID.');
    const prefix = computerPurpose + '-';
    const query = new URLSearchParams({ spaces: 'appDataFolder',
      q: (device ? `name = '${prefix}${device}.json'` : `name contains '${prefix}'`) + ' and trashed = false',
      fields: 'nextPageToken,incompleteSearch,files(id,name,size)', pageSize: '100' });
    const files = [], pages = new Set();
    for (;;) {
      const page = await (await request(`${API}?${query}`)).json();
      if (page.incompleteSearch) throw new Error('Could not refresh the computer list.');
      for (const file of page.files || []) {
        const id = file.name?.slice(prefix.length, -5);
        if (computerId(id) && (!device || device === id) && file.name === `${prefix}${id}.json` &&
            validGoogleWorkspaceFileId(file.id)) files.push({ id, fileId: file.id, size: Number(file.size) });
      }
      const token = page.nextPageToken;
      if (!token) return files;
      if (typeof token !== 'string' || pages.has(token)) throw new Error('Incomplete computer list.');
      pages.add(token);
      query.set('pageToken', token);
    }
  }
  async function listComputers() {
    const result = [];
    for (const { id, fileId, size } of await computerFiles()) {
      if (!(size > 0 && size <= 8192)) continue;
      const response = await request(`${workspaceFile(fileId)}?alt=media`, {}, [404]);
      if (response.status === 404) continue;
      try { result.push({ id, envelope: computerEnvelope(await response.json()) }); }
      catch { /* An unrelated or damaged file cannot disable other computers. */ }
    }
    return result;
  }
  async function saveComputer(id, envelope) {
    if (!computerId(id)) throw new Error('Invalid computer ID.');
    const encrypted = JSON.stringify(computerEnvelope(envelope));
    const files = await computerFiles(id);
    if (files.length) {
      for (const { fileId } of files) {
        const reply = await request(`${UPLOAD}/${encodeURIComponent(fileId)}?uploadType=media&fields=id`, {
          method: 'PATCH', headers: { 'content-type': 'application/json' }, body: encrypted });
        if ((await reply.json()).id !== fileId) throw new Error('Drive did not update this computer.');
      }
    } else {
      const boundary = 'hexigrid-' + id;
      const metadata = JSON.stringify({ name: `${computerPurpose}-${id}.json`, parents: ['appDataFolder'], mimeType: 'application/json' });
      const body = `--${boundary}\r\nContent-Type: application/json\r\n\r\n${metadata}\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${encrypted}\r\n--${boundary}--\r\n`;
      const reply = await request(`${UPLOAD}?uploadType=multipart&fields=id`, {
        method: 'POST', headers: { 'content-type': `multipart/related; boundary=${boundary}` }, body });
      if (!validGoogleWorkspaceFileId((await reply.json()).id)) throw new Error('Drive did not save this computer.');
    }
    return true;
  }
  return Object.freeze({ listRevisions, reserveRevision, readRevision, publishRevision,
    ...(managed ? { listComputers, saveComputer } : {}),
    uploadWorkspaceBackup: envelope => uploadGoogleWorkspaceBackup(request, envelope),
    downloadWorkspaceBackup, uploadWorkspaceRecords, discardWorkspaceRecords,
  });
}
