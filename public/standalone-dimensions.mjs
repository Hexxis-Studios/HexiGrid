import { agentFilePath, decodeWorkspaceAgentFile } from './workspace-agent-files.mjs';
import { workspaceDocument, workspaceDocumentDigest } from './workspace-documents.mjs';
import { decodeWorkspaceDimensionFile, dimensionFileMimeType, projectDimensionFiles,
  storageBridge, dimensionProjectSegment as folderName, dimensionFileSegment as fileName } from './workspace-dimension-files.mjs';

const linked = 'linked-agent-projects';
const coverName = /^cover\.(?:webp|png|jpe?g)$/i;
const unavailable = () => Object.assign(new Error('This Dimension or file is unavailable on this device.'), { status: 404 });

// Keep local Dimensions and linked projects in distinct trees, with the same
// virtual agent folders and HTML entry aliases as the desktop catalogue.
async function catalogue(state, readFacts, includeLinked) {
  const folders = new Map();
  const folder = (path, title) => {
    if (!folders.has(path)) {
      folders.set(path, { entries: new Map(), files: new Map() });
      if (path) {
        const parts = path.split('/');
        const name = parts.pop();
        folder(parts.join('/')).entries.set(name, { name, type: 'directory', ...(title && { title }) });
      }
    }
    return folders.get(path);
  };
  folder('');
  const add = (path, file, extra = {}) => {
    const parts = path.split('/');
    const name = parts.pop();
    if (!parts.length || parts.length > 12 || !parts.every(part => folderName.test(part)) || !fileName.test(name)) return;
    const target = folder(parts.join('/'));
    const mimeType = dimensionFileMimeType(name);
    target.entries.set(name, { name, ...(mimeType ? { type: 'binary-file', mimeType } : { type: 'file' }), ...extra });
    target.files.set(name, file);
  };
  const local = (path, file) => {
    if (path.startsWith('dimensions/') && !path.startsWith('dimensions/' + linked + '/')) add(path.slice(11), file);
  };
  for (const item of state.workspaceDocuments || []) {
    if (item.path?.startsWith('dimensions/') && workspaceDocument(item.path, item.content)) local(item.path, item);
  }
  const files = new Map((state.privateFiles?.files || []).filter(file => file.area === 'workspace').map(file => [file.path, file]));
  for (const { path } of Object.values(projectDimensionFiles(state))) local(path, files.get(path));
  if (!includeLinked) return folders;
  const agents = new Map(state.agents.map(agent => [agent.id, agent]));
  const owners = new Map();
  for (const { continuityLineage: lineage } of agents.values()) {
    if (lineage?.activityState === 'active') owners.set(lineage.id, (owners.get(lineage.id) || 0) + 1);
  }
  const agentFolders = new Map();
  for (const fact of await readFacts()) {
    const profile = fact.metadata?.linkedProfile;
    const agent = agents.get(fact.agentId);
    const lineage = agent?.continuityLineage;
    if (profile?.kind !== 'project' || !['active', 'conditional'].includes(fact.status) ||
        !/^memory-[a-f0-9-]{36}$/.test(fact.id) || lineage?.activityState !== 'active' ||
        lineage.activeAgentId !== agent.id || lineage.id !== fact.lineageId || owners.get(lineage.id) !== 1) continue;
    folder(linked, 'Synced agent projects');
    if (!agentFolders.has(agent.id)) {
      const path = linked + '/agent-' + (await workspaceDocumentDigest(agent.id)).slice(0, 24);
      agentFolders.set(agent.id, path);
      folder(path, agent.name);
    }
    const path = agentFolders.get(agent.id) + '/' + fact.id;
    const project = folder(path, profile.title);
    project.metadata = { title: profile.title, agent: agent.name,
      url: typeof profile.url === 'string' && profile.url.startsWith('https://') ? profile.url : '' };
    for (const attachment of Array.isArray(profile.files) ? profile.files : [profile.file]) {
      const identity = agentFilePath(attachment);
      const file = files.get(attachment);
      if (!identity || identity.lineageId !== lineage.id || file?.sha256 !== identity.sha256) continue;
      add(path + '/' + attachment.split('/').pop(), file, { attachment, agentId: agent.id });
    }
    const pages = [...project.files.keys()].filter(name => /\.html?$/i.test(name));
    const index = pages.find(name => /^index\.html?$/i.test(name)) || (pages.length === 1 && pages[0]);
    if (index && index !== 'index.html') add(path + '/index.html', project.files.get(index));
  }
  return folders;
}

async function contents(file, binary) {
  if (!file) throw unavailable();
  if (typeof file.content === 'string' && file.area === undefined && !binary) return file.content;
  if (!binary && file.size > 4 * 1024 * 1024) throw unavailable();
  const decoded = agentFilePath(file.path)
    ? await decodeWorkspaceAgentFile('agent-file:' + file.path, file, file.data)
    : await decodeWorkspaceDimensionFile('dimension-file:' + file.path.toLowerCase(), file, file.data);
  return binary ? decoded.data : new TextDecoder('utf-8', { fatal: true }).decode(decoded.bytes);
}

// The Android WebView has no local HTTP server. Package only same-project
// resources used by the landing page into the opaque, sandboxed frame.
async function preview(source, find, storageKey) {
  const policy = "default-src 'none'; script-src 'unsafe-inline' data:; style-src 'unsafe-inline' data:; img-src data: blob:; font-src data:; media-src data: blob:; base-uri 'none'; form-action 'none'";
  const resources = new Map();
  let size = source.length;
  for (const match of source.matchAll(/\b(?:src|href)\s*=\s*["']([^"'?#]+)["']/gi)) {
    const raw = match[1];
    const path = raw.replace(/^\.\//, '');
    const file = find(path);
    if (!file) continue;
    const textType = /\.m?js$/i.test(path) ? 'text/javascript' : /\.css$/i.test(path) ? 'text/css' : null;
    const mimeType = textType || dimensionFileMimeType(path);
    if (!mimeType) continue;
    if (!resources.has(raw)) {
      const data = await contents(file, !textType);
      resources.set(raw, 'data:' + mimeType + (textType ? ',' + encodeURIComponent(data).replaceAll("'", '%27') : ';base64,' + data));
    }
    size += resources.get(raw).length;
    if (size > 128 * 1024 * 1024) throw Object.assign(new Error('This Dimension preview is too large for this device.'), { status: 413 });
  }
  const html = source.replace(/(\b(?:src|href)\s*=\s*["'])([^"'?#]+)(["'])/gi,
    (_, start, raw, end) => start + (resources.get(raw) || raw) + end);
  return '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' +
    policy + '">' + storageBridge(storageKey) + html.replace(/^\s*<!doctype\s+html\s*>/i, '');
}

export async function standaloneDimensions(state, url, method, readFacts) {
  const operation = url.pathname.slice('/api/dimensions/'.length);
  const project = url.searchParams.get('project') || '';
  const file = url.searchParams.get('file') || '';
  const folders = await catalogue(state, readFacts, !project || project.split('/')[0] === linked);
  if (method === 'GET' && operation === 'shelf') {
    const projects = [];
    for (const [path, item] of folders) {
      if (!path || !(item.files.size || item.metadata)) continue;
      const names = [...item.files.keys()];
      projects.push({ project: path, ...item.metadata, landing: item.files.has('index.html'),
        cover: names.find(name => coverName.test(name)), files: names.length, coverFiles: names.slice(0, 24) });
    }
    return { projects };
  }
  const folder = folders.get(project);
  if (!folder) throw unavailable();
  if (method === 'GET' && operation === 'list') {
    return { entries: [...folder.entries.values()], ...(folder.metadata && { project: folder.metadata }) };
  }
  if (!project) throw unavailable();
  const find = path => {
    const parts = path.split('/');
    const name = parts.pop();
    if (!parts.every(part => folderName.test(part)) || !fileName.test(name)) return;
    return folders.get([project, ...parts].join('/'))?.files.get(name);
  };
  if (method === 'GET' && operation === 'source' && !dimensionFileMimeType(file)) {
    const text = await contents(find(file), false);
    return { text, sha256: await workspaceDocumentDigest(text) };
  }
  if (method === 'POST' && operation === 'cover' && coverName.test(file)) {
    return { url: 'data:' + dimensionFileMimeType(file) + ';base64,' + await contents(find(file), true) };
  }
  if (method === 'POST' && operation === 'preview') {
    const storageKey = crypto.randomUUID();
    return { storageKey, srcdoc: await preview(await contents(find('index.html'), false), find, storageKey) };
  }
  throw unavailable();
}
