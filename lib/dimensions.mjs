import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { listAgentLinkWorkspace, openAgentAttachment, readAgentLinkWorkspaceFile, writeAgentLinkWorkspaceFile } from './agent-link-workspace.mjs';
import { LINKED_DIMENSIONS_ROOT } from './linked-project-dimensions.mjs';

const segment = /^[a-z0-9][a-z0-9_-]{0,79}$/;
const fileSegment = /^[a-z0-9](?:[a-z0-9._ -]{0,118}[a-z0-9_-])?$/i;
const types = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.wasm': 'application/wasm', '.pck': 'application/octet-stream',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif', '.woff2': 'font/woff2',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.bin': 'application/octet-stream',
  '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.mp4': 'video/mp4', '.webm': 'video/webm'
};
const storageBridge = key => `<script>
(() => {
  const key = ${JSON.stringify(key)};
  const channel = key && window !== parent ? new MessageChannel() : null;
  const pending = new Map();
  let sequence = 0;
  if (channel) {
    channel.port1.onmessage = ({ data }) => {
      if (data?.type !== 'hexigrid:dimension-storage-result') return;
      const resolve = pending.get(data.id);
      if (resolve) { pending.delete(data.id); resolve(data); }
    };
    parent.postMessage({ type: 'hexigrid:dimension-storage-connect', key }, '*', [channel.port2]);
  }
  async function request(operation, value) {
    if (!channel) throw new Error('Open the Dimension inside HexiGrid to use its saved data.');
    const id = ++sequence;
    const response = await new Promise((resolve) => {
      const timer = setTimeout(() => { pending.delete(id); resolve({ error: 'Dimension storage is unavailable.' }); }, 1500);
      pending.set(id, (data) => { clearTimeout(timer); resolve(data); });
      channel.port1.postMessage({ id, operation, value });
    });
    if (response.error) throw new Error(response.error);
    return response.value;
  }
  window.dimensionStorage = Object.freeze({
    load: () => request('load'),
    save: value => request('save', value)
  });
})();
</script>`;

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

async function existingFile(root, parts) {
  let target = root;
  for (const part of parts) {
    target = path.join(target, part);
    const info = await fs.lstat(target);
    if (info.isSymbolicLink()) throw failure('Dimension files cannot use symbolic links.', 403);
  }
  const info = await fs.lstat(target);
  if (!info.isFile()) throw failure('Dimension file not found.', 404);
  return { target, info };
}

export function createDimensions(workspace, { linkedProjects } = {}) {
  const tickets = new Map();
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

  async function catalog(project = '', scope) {
    const parts = projectParts(project, { allowRoot: true });
    if (isLinked(parts)) {
      const linked = await linkedProjects(parts, scope);
      if (!linked) throw failure('This synced Dimension is unavailable.', 404);
      return { entries: linked.entries, ...(linked.project && { project: linked.project }) };
    }
    const folder = ['dimensions', ...parts].join('/');
    let entries;
    try { ({ entries } = await listAgentLinkWorkspace(workspace, folder)); }
    catch (error) { if (error.status !== 404 && error.code !== 'ENOENT') throw error; entries = []; }
    entries = entries.filter(item => item.type === 'directory' ? segment.test(item.name) : fileSegment.test(item.name));
    if (linkedProjects && (parts.length === 0 || parts.length === 1 && parts[0] === LINKED_DIMENSIONS_ROOT)) {
      const linked = await linkedProjects([LINKED_DIMENSIONS_ROOT], scope);
      if (linked.entries.length) {
        const additions = parts.length ? linked.entries : [{ name: LINKED_DIMENSIONS_ROOT, title: 'Synced agent projects', type: 'directory' }];
        const names = new Set(entries.map(entry => entry.name));
        entries.push(...additions.filter(entry => !names.has(entry.name)));
      }
    }
    return { entries };
  }

  async function preview(project, origin, active, { storage = false, agentId } = {}) {
    const parts = projectParts(project);
    if (isLinked(parts)) {
      const attachment = await linkedFile(parts, 'index.html', { agentId });
      const { handle } = await openAgentAttachment(workspace, attachment);
      await handle.close();
    } else await existingFile(workspace, relative(project, 'index.html').split('/'));
    if (!active()) throw failure('This Dimension is unavailable.', 404);
    for (const [key, ticket] of tickets) if (expired(ticket)) tickets.delete(key);
    if (tickets.size >= 256) tickets.delete(tickets.keys().next().value);
    const key = randomBytes(32).toString('base64url');
    const storageKey = storage ? randomBytes(32).toString('base64url') : '';
    tickets.set(key, { project, origin, active, agentId, storageKey, expiresAt: Date.now() + 15 * 60 * 1000 });
    return { url: `/dimensions-preview/${key}/index.html`, ...(storageKey && { storageKey }) };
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
      const type = types[path.extname(file).toLowerCase()];
      if (!type) throw failure('This file type cannot be previewed.', 404);
      const parts = projectParts(ticket.project);
      let target, size;
      if (isLinked(parts)) {
        const attachment = await linkedFile(parts, file, { agentId: ticket.agentId });
        ({ handle, size } = await openAgentAttachment(workspace, attachment));
      } else {
        const existing = await existingFile(workspace, relative(ticket.project, file).split('/'));
        target = existing.target;
        size = existing.info.size;
      }
      const scope = `${ticket.origin}/dimensions-preview/${match[1]}/`;
      let document;
      if (type.startsWith('text/html')) {
        if (size > 4 * 1024 * 1024) throw failure('The preview HTML is too large.', 413);
        const source = handle ? await handle.readFile('utf8') : await fs.readFile(target, 'utf8');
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
      else await pipeline(handle ? handle.createReadStream({ autoClose: false }) : createReadStream(target), res);
    } catch (error) {
      if (!res.headersSent) res.writeHead(error.status || 404, { 'cache-control': 'no-store' }).end();
      else res.destroy();
    } finally { await handle?.close(); }
  }

  return {
    catalog, list: async (project, scope) => (await catalog(project, scope)).entries, preview, serve,
    read(project, file, scope) {
      const parts = projectParts(project);
      return isLinked(parts)
        ? linkedFile(parts, file, scope).then(attachment => readAgentLinkWorkspaceFile(workspace, attachment))
        : readAgentLinkWorkspaceFile(workspace, relative(project, file));
    },
    write(project, file, body, assertCurrent) {
      if (isLinked(projectParts(project))) throw failure('Update this project through its agent profile sync.', 403);
      return writeAgentLinkWorkspaceFile(workspace, {
        path: relative(project, file), text: body.text, expectedSha256: body.expectedSha256, createOnly: body.createOnly
      }, { createDirectories: true, ...(assertCurrent ? { assertCurrent } : {}) });
    }
  };
}
