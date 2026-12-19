import { dimensionShelf } from './dimension-shelf.mjs';
import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { attachmentDigest, listAgentLinkWorkspace, openAgentAttachment, readAgentLinkWorkspaceFile, stageAgentAttachment, writeAgentLinkWorkspaceFile } from './agent-link-workspace.mjs';
import { LINKED_DIMENSIONS_ROOT } from './linked-project-dimensions.mjs';
import { storageBridge, dimensionProjectSegment as segment, dimensionFileSegment as fileSegment, dimensionFileMimeType as assetType } from '../public/workspace-dimension-files.mjs';

const coverFile = /^cover\.(?:webp|png|jpe?g)$/i;
const chunkLimit = 1024 * 1024;
const assetLimit = 256 * chunkLimit;
const validDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const types = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.gltf': 'model/gltf+json'
};
function failure(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function projectParts(project, { allowRoot = false } = {}) {
  if (project === '' && allowRoot) return [];
  const parts = typeof project === 'string' ? project.split('/') : [];
  if (!parts.length || parts.length > 12 || !parts.every(part => segment.test(part))) {
    throw failure('Choose a valid Dimension path.');
  }
  return parts;
}

function fileParts(file) {
  const parts = typeof file === 'string' ? file.split('/') : [];
  if (!parts.length || parts.length > 16 || !parts.every(part => fileSegment.test(part))) {
    throw failure('Choose a file inside the Dimension.');
  }
  return parts;
}

async function writeAsset(workspace, target, body, assertCurrent = () => {}, agentId) {
  const { base64, expectedSha256, createOnly } = body;
  if (!assetType(target)) throw failure('Choose a supported binary asset extension. Use text for source files.', 415);
  if (body.text !== undefined || typeof base64 !== 'string' || !base64) throw failure('Supply only base64 bytes for this asset.');
  if (base64.length > 4 * Math.ceil(chunkLimit / 3)) throw failure('Send up to 1 MiB of asset bytes per chunk.', 413);
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length > chunkLimit || bytes.toString('base64') !== base64) throw failure('Supply canonical base64 up to 1 MiB.');
  if (createOnly !== undefined && typeof createOnly !== 'boolean') throw failure('createOnly must be a boolean.');
  if (createOnly ? expectedSha256 !== undefined : !validDigest(expectedSha256)) {
    throw failure('Use createOnly for new assets or supply the current SHA-256 to update.', 409);
  }
  const chunked = body.offset !== undefined || body.size !== undefined || body.sha256 !== undefined;
  const offset = chunked ? body.offset : 0;
  const size = chunked ? body.size : bytes.length;
  const digest = chunked ? body.sha256 : createHash('sha256').update(bytes).digest('hex');
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(size) || offset + bytes.length > size || !validDigest(digest)) {
    throw failure('Each chunk needs a valid byte offset, total size and full-file SHA-256.');
  }
  if (size > assetLimit) throw failure('Dimension assets are limited to 256 MiB.', 413);
  assertCurrent();
  const result = await stageAgentAttachment(workspace, target, {
    uploadKey: JSON.stringify(['dimension', agentId, target]), size, digest, offset, bytes, assertCurrent,
    asset: { expectedSha256, maxBytes: assetLimit }
  });
  const complete = result.offset === size;
  return { path: target, mimeType: assetType(target), size, sha256: digest, offset: result.offset, complete,
    ...(complete && { created: Boolean(createOnly) }) };
}

export function createDimensions(workspace, { linkedProjects } = {}) {
  const tickets = new Map();
  const digests = new Map();
  const expired = ticket => ticket.expiresAt <= Date.now() || !ticket.active();
  const relative = (project, file) => ['dimensions', ...projectParts(project), ...fileParts(file)].join('/');

  const isLinked = parts => linkedProjects && parts[0] === LINKED_DIMENSIONS_ROOT && /^agent-[a-f0-9]{24}$/.test(parts[1] || '');
  async function linkedFile(parts, file, scope) {
    const requested = fileParts(file).join('/');
    const linked = await linkedProjects(parts, scope);
    const attachment = linked?.files?.get(requested);
    if (!attachment) throw failure('Dimension file not found.', 404);
    return attachment;
  }

  async function readAsset(target, { offset = 0, expectedSha256 } = {}) {
    const { handle, size } = await openAgentAttachment(workspace, target);
    try {
      if (size > assetLimit) throw failure('Dimension assets are limited to 256 MiB.', 413);
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > size) throw failure('Choose a valid asset byte offset.');
      // Keep sequential readback linear. Reopen and authorize the path on every call.
      const revision = async () => {
        const stat = await handle.stat({ bigint: true });
        return [target, stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
      };
      const key = await revision();
      const sha256 = digests.get(key) || await attachmentDigest(handle);
      if (expectedSha256 !== undefined && sha256 !== expectedSha256) throw failure('This asset changed. Read it again.', 409);
      const bytes = Buffer.alloc(Math.min(chunkLimit, size - offset));
      let read = 0;
      while (read < bytes.length) {
        const { bytesRead } = await handle.read(bytes, read, bytes.length - read, offset + read);
        if (!bytesRead) throw failure('This asset changed. Read it again.', 409);
        read += bytesRead;
      }
      if (key !== await revision()) throw failure('This asset changed. Read it again.', 409);
      if (digests.size >= 64) digests.delete(digests.keys().next().value);
      digests.set(key, sha256);
      return { path: target, mimeType: assetType(target), size, sha256, base64: bytes.toString('base64'),
        offset: offset + read, complete: offset + read === size };
    } finally { await handle.close(); }
  }

  async function catalog(project = '', scope, revisions = false, after = '') {
    const parts = projectParts(project, { allowRoot: true });
    if (typeof after !== 'string' || (after && (scope || !fileSegment.test(after)))) {
      throw failure('Choose a valid Dimension page.');
    }
    if (isLinked(parts)) {
      const linked = await linkedProjects(parts, scope);
      if (!linked) throw failure('This synced Dimension is unavailable.', 404);
      return { entries: linked.entries, ...(linked.project && { project: linked.project }) };
    }
    const folder = ['dimensions', ...parts].join('/');
    let entries, nextAfter;
    const accept = (name, directory) => (directory ? segment : fileSegment).test(name);
    try { ({ entries, nextAfter } = await listAgentLinkWorkspace(workspace, folder, { revisions,
      ...(!scope && { page: { after, accept } }),
      includeLargeFile: (name, size) => size <= assetLimit && assetType(name) })); }
    catch (error) { if (error.status !== 404 && error.code !== 'ENOENT') throw error; entries = []; }
    entries = entries.filter(item => accept(item.name, item.type === 'directory'));
    for (const entry of entries) if (entry.type !== 'directory' && assetType(entry.name)) {
      entry.type = 'binary-file';
      entry.mimeType = assetType(entry.name);
    }
    if (!nextAfter && linkedProjects && (parts.length === 0 || parts.length === 1 && parts[0] === LINKED_DIMENSIONS_ROOT)) {
      const linked = await linkedProjects([LINKED_DIMENSIONS_ROOT], scope);
      if (linked.entries.length) {
        const additions = parts.length ? linked.entries : [{ name: LINKED_DIMENSIONS_ROOT, title: 'Synced agent projects', type: 'directory' }];
        const names = new Set(entries.map(entry => entry.name));
        entries.push(...additions.filter(entry => !names.has(entry.name)));
      }
    }
    return { entries, ...(nextAfter && { nextAfter }) };
  }

  async function preview(project, origin, active, { storage = false, agentId, cover, thumbnail = false } = {}) {
    const parts = projectParts(project);
    if (cover !== undefined && !coverFile.test(cover)) throw failure('Choose a supported Dimension cover.');
    const entry = cover || 'index.html';
    const target = isLinked(parts) ? await linkedFile(parts, entry, { agentId }) : relative(project, entry);
    const { handle } = await openAgentAttachment(workspace, target).catch(error => {
      // Preserve the missing-entry signal used by the owner viewer.
      if (error.code === 'workspace_path_missing' && !isLinked(parts)) error.code = 'ENOENT';
      throw error;
    });
    await handle.close();
    if (!active()) throw failure('This Dimension is unavailable.', 404);
    for (const [key, ticket] of tickets) if (expired(ticket)) tickets.delete(key);
    if (tickets.size >= 256) {
      const disposable = [...tickets].find(([,ticket]) => ticket.thumbnail);
      if (!disposable && (thumbnail || cover)) throw failure('Open the project to preview it.', 429);
      tickets.delete(disposable?.[0] ?? tickets.keys().next().value);
    }
    const key = randomBytes(32).toString('base64url');
    const storageKey = storage && !cover ? randomBytes(32).toString('base64url') : '';
    tickets.set(key, { project, origin, active, agentId, storageKey, cover, thumbnail: thumbnail || Boolean(cover), expiresAt: Date.now() + 15 * 60 * 1000 });
    return { url: `/dimensions-preview/${key}/${encodeURIComponent(entry)}`, ...(storageKey && { storageKey }) };
  }

  async function serve(req, res, url) {
    const match = /^\/dimensions-preview\/([\w-]{43})\/(.+)$/.exec(url.pathname);
    const ticket = match && tickets.get(match[1]);
    if (!ticket || expired(ticket) || url.origin !== ticket.origin || req.method !== 'GET') {
      res.writeHead(404, { 'cache-control': 'no-store' }).end();
      return;
    }
    let handle;
    try {
      const file = match[2].split('/').map(decodeURIComponent).join('/');
      if (ticket.cover && file !== ticket.cover) throw failure('Dimension cover not found.', 404);
      const type = assetType(file) || types[path.extname(file).toLowerCase()];
      if (!type) throw failure('This file type cannot be previewed.', 404);
      const parts = projectParts(ticket.project);
      const target = isLinked(parts) ? await linkedFile(parts, file, { agentId: ticket.agentId }) : relative(ticket.project, file);
      let size;
      ({ handle, size } = await openAgentAttachment(workspace, target));
      const scope = `${ticket.origin}/dimensions-preview/${match[1]}/`;
      let document;
      if (type.startsWith('text/html')) {
        if (size > 4 * 1024 * 1024) throw failure('The preview HTML is too large.', 413);
        const source = await handle.readFile('utf8');
        const bridge = storageBridge(ticket.storageKey);
        const doctype = /^\uFEFF?\s*<!doctype\s+html\s*>/i.exec(source);
        document = doctype
          ? source.slice(0, doctype[0].length) + bridge + source.slice(doctype[0].length)
          : '<!doctype html>' + bridge + source;
      }
      if (expired(ticket)) throw failure('This Dimension is unavailable.', 404);
      res.writeHead(200, {
        'content-type': type, 'content-length': document === undefined ? size : Buffer.byteLength(document), 'cache-control': 'no-store',
        'access-control-allow-origin': '*', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff',
        'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
        'content-security-policy': [
          "sandbox allow-scripts", "default-src 'none'", `script-src 'unsafe-inline' 'wasm-unsafe-eval' ${scope}`,
          `style-src 'unsafe-inline' ${scope}`, `img-src data: blob: ${scope}`, `font-src data: ${scope}`,
          `media-src blob: ${scope}`, `connect-src ${scope}`, `worker-src blob: ${scope}`,
          "base-uri 'none'", "form-action 'none'", "frame-src 'none'", "object-src 'none'",
          `frame-ancestors ${ticket.origin}`
        ].join('; ')
      });
      if (document !== undefined) res.end(document);
      else await pipeline(handle.createReadStream({ autoClose: false }), res);
    } catch (error) {
      if (!res.headersSent) res.writeHead(error.status || 404, { 'cache-control': 'no-store' }).end();
      else res.destroy();
    } finally { await handle?.close(); }
  }

  return {
    catalog, shelf: scope => dimensionShelf(catalog, coverFile, scope), list: async (project, scope) => (await catalog(project, scope)).entries, preview, serve,
    read(project, file, scope, options) {
      const parts = projectParts(project);
      const read = target => assetType(target) ? readAsset(target, options) : readAgentLinkWorkspaceFile(workspace, target);
      return isLinked(parts)
        ? linkedFile(parts, file, scope).then(read)
        : read(relative(project, file));
    },
    write(project, file, body, assertCurrent, scope) {
      if (isLinked(projectParts(project))) throw failure('Update this project through its agent profile sync.', 403);
      const target = relative(project, file);
      if (body.base64 !== undefined) return writeAsset(workspace, target, body, assertCurrent, scope?.agentId);
      if (body.offset !== undefined || body.size !== undefined || body.sha256 !== undefined) throw failure('Supply base64 for asset chunks.');
      return writeAgentLinkWorkspaceFile(workspace, {
        path: target, text: body.text, expectedSha256: body.expectedSha256, createOnly: body.createOnly
      }, { createDirectories: true, ...(assertCurrent ? { assertCurrent } : {}) });
    }
  };
}
