import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import path from 'node:path';
import { promisify } from 'node:util';
import { openCodeMajorVersion } from './opencode-command.mjs';

const execute = promisify(execFile);
const registry = 'https://registry.npmjs.org';
const stableVersion = /^\d+\.\d+\.\d+$/;
const daily = 24 * 60 * 60_000;
const archiveLimit = 256 * 1024 * 1024;
const executableLimit = 512 * 1024 * 1024;

function boundedBytes(limit, hash) {
  let bytes = 0;
  return new Transform({
    transform(chunk, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > limit) return callback(new Error('The OpenCode download was larger than expected.'));
      hash?.update(chunk);
      callback(null, chunk);
    }
  });
}

export function createOpenCodeUpdater({ directory, fetchImpl = fetch, platform = process.platform, architecture = process.arch,
  systemRoot = process.env.SystemRoot, now = Date.now } = {}) {
  const supported = platform === 'win32' && ['x64', 'arm64'].includes(architecture) && Boolean(systemRoot);
  const packageName = `@opencode/cli-windows-${architecture}`;
  const checkFile = path.join(directory, 'current.json');
  let active;
  let checkedAt = -Infinity;

  async function current() {
    try {
      const saved = JSON.parse(await readFile(checkFile, 'utf8'));
      if (!stableVersion.test(saved.version) || openCodeMajorVersion(saved.version) < 2) return null;
      const command = path.join(directory, saved.version, 'opencode.exe');
      if (!(await stat(command)).isFile()) return null;
      return { command, version: saved.version, checkedAt: Number(saved.checkedAt) || 0 };
    } catch { return null; }
  }

  async function responseFor(url, maxBytes, timeout) {
    const response = await fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(timeout) });
    if (!response.ok || !response.body || Number(response.headers.get('content-length')) > maxBytes) {
      throw new Error('The official OpenCode download is unavailable.');
    }
    const chunks = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > maxBytes) throw new Error('The official OpenCode download was larger than expected.');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  async function download(url, filename) {
    const response = await fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(70000) });
    if (!response.ok || !response.body || Number(response.headers.get('content-length')) > archiveLimit) {
      await response.body?.cancel();
      throw new Error('The official OpenCode package is unavailable.');
    }
    const hash = createHash('sha512');
    await pipeline(response.body, boundedBytes(archiveLimit, hash), createWriteStream(filename, { flags: 'wx' }));
    return `sha512-${hash.digest('base64')}`;
  }

  async function extract(archive, binary) {
    const child = spawn(path.join(systemRoot, 'System32', 'tar.exe'), ['-xOf', archive, 'package/bin/opencode.exe'],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], signal: AbortSignal.timeout(30000) });
    const completed = new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', code => code === 0 ? resolve() : reject(new Error('The official package could not be unpacked.')));
    });
    try {
      await Promise.all([completed, pipeline(child.stdout, boundedBytes(executableLimit), createWriteStream(binary, { flags: 'wx' }))]);
    } catch (error) {
      child.kill();
      await completed.catch(() => {});
      throw error;
    }
  }

  async function update({ force, installed }) {
    const previous = await current();
    if (!force && now() - Math.max(checkedAt, previous?.checkedAt ?? -Infinity) < daily) return previous;
    checkedAt = now();
    try {
      const metadata = JSON.parse(await responseFor(`${registry}/${encodeURIComponent(packageName)}/latest`, 1024 * 1024, 12000));
      const version = String(metadata.version || '');
      const integrity = metadata.dist?.integrity;
      const tarball = `${registry}/${packageName}/-/cli-windows-${architecture}-${version}.tgz`;
      if (metadata.name !== packageName || !stableVersion.test(version) || openCodeMajorVersion(version) < 2 ||
          metadata.dist?.tarball !== tarball || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity || '')) {
        throw new Error('The OpenCode release could not be verified.');
      }
      if (!previous && installed && installed.version === version) return installed;
      if (previous && compareVersions(previous.version, version) > 0) return previous;
      await mkdir(directory, { recursive: true });
      const target = path.join(directory, version);
      const staged = await mkdtemp(path.join(directory, '.update-'));
      try {
        if (previous?.version !== version) {
          const archive = path.join(staged, 'opencode.tgz');
          if (await download(tarball, archive) !== integrity) {
            throw new Error('The OpenCode download did not match the official package checksum.');
          }
          await mkdir(path.join(staged, 'runtime'));
          const binary = path.join(staged, 'runtime', 'opencode.exe');
          await extract(archive, binary);
          const result = await execute(binary, ['--version'], { windowsHide: true, timeout: 8000, maxBuffer: 64 * 1024 });
          if (result.stdout.trim().match(/(?:^|\s|v)(\d+\.\d+\.\d+)$/)?.[1] !== version) {
            throw new Error('The downloaded OpenCode version does not match the official release.');
          }
          try { await rename(path.join(staged, 'runtime'), target); }
          catch (error) { if (!(await stat(path.join(target, 'opencode.exe')).catch(() => null))?.isFile()) throw error; }
        }
        const saved = path.join(staged, 'current.json');
        await writeFile(saved, JSON.stringify({ version, checkedAt }), { flag: 'wx' });
        await rename(saved, checkFile);
      } finally { await rm(staged, { recursive: true, force: true }); }
      return current();
    } catch (error) {
      if (previous) return { ...previous, updateError: error.message };
      throw error;
    }
  }

  return {
    supported,
    current,
    ensure(options = {}) {
      if (!supported) return Promise.resolve(null);
      active ??= update(options).finally(() => { active = undefined; });
      return active;
    },
  };
}

function compareVersions(left, right) {
  const first = left.split('.').map(Number);
  const second = right.split('.').map(Number);
  return first[0] - second[0] || first[1] - second[1] || first[2] - second[2];
}
