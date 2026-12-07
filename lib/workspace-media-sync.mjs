import { createHash, randomUUID } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import { projectWorkspaceMedia, checkWorkspaceMediaChange } from '../public/workspace-media.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const conflict = () => Object.assign(new Error('Local media changed during sync.'), { status: 409 });

export function createWorkspaceMediaStore(root) {
  const cache = new Map();
  let writing = false;
  function resolve(name) {
    if (typeof name !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,160}$/.test(name)) throw new Error('Unsafe local media filename.');
    return path.join(root, name);
  }
  async function inspect(name, withData = false) {
    const filename = resolve(name);
    const stat = await fs.lstat(filename);
    if (!stat.isFile() || stat.size > 64 * 1024 * 1024) throw new Error('Unsupported local media file.');
    const version = [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
    if (!withData && cache.get(name)?.version === version) return cache.get(name).file;
    const handle = await fs.open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    try {
      const current = await handle.stat();
      if (current.dev !== stat.dev || current.ino !== stat.ino || current.size !== stat.size) throw conflict();
      const bytes = await handle.readFile();
      const after = await handle.stat();
      if (bytes.length !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs) throw conflict();
      const file = { area: 'media', path: name, size: bytes.length, sha256: digest(bytes) };
      cache.set(name, { version, file });
      return withData ? { ...file, data: bytes.toString('base64') } : file;
    } finally { await handle.close(); }
  }
  async function collect(state) {
    const files = [];
    for (const item of state.media || []) {
      if (item.type === 'avatar-model' || item.type === 'image') files.push(await inspect(item.filename));
    }
    return files;
  }
  async function read(state, key, record) {
    const item = state.media?.find(item => item.id === record?.id);
    if (!item) throw conflict();
    const file = await inspect(item.filename, true);
    checkWorkspaceMediaChange(projectWorkspaceMedia(state, [file]), key, record);
    return file.data;
  }
  async function stage(decoded) {
    if (!decoded) return;
    const filename = resolve(decoded.item.filename);
    await fs.mkdir(root, { recursive: true });
    const temporary = path.join(root, '.' + randomUUID() + '.partial');
    try {
      await fs.writeFile(temporary, decoded.bytes, { flag: 'wx', mode: 0o600 });
      try { await fs.link(temporary, filename); return true; }
      catch (error) {
        if (error.code !== 'EEXIST' || (await inspect(decoded.item.filename)).sha256 !== digest(decoded.bytes)) throw error;
        return false;
      }
    } finally { await fs.rm(temporary, { force: true }); }
  }
  async function release(state, filename, sha256) {
    if (!filename || state.media.some(item => item.filename === filename)) return;
    try {
      if ((await inspect(filename)).sha256 === sha256 && !state.media.some(item => item.filename === filename)) {
        await fs.unlink(resolve(filename));
        cache.delete(filename);
      }
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  async function commit(state, prepared, oldFiles, authorize, save) {
    if (!prepared.size) return save();
    if (writing) throw conflict();
    writing = true;
    const created = [];
    try {
      for (const decoded of prepared.values()) {
        authorize();
        if (decoded && await stage(decoded)) created.push(decoded);
      }
      await save();
      for (const file of oldFiles) await release(state, file.filename, file.sha256);
    } finally {
      try {
        for (const decoded of created) {
          if (!state.media.some(row => row.filename === decoded.item.filename)) await release(state, decoded.item.filename, digest(decoded.bytes));
        }
      } finally { writing = false; }
    }
  }
  return { collect, read, stage, commit };
}
