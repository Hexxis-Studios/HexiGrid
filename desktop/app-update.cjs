const { createHash } = require('node:crypto');
const { createWriteStream } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const repository = 'Hexxis-Studios/HexiGrid-Downloads';
const releasesUrl = `https://github.com/${repository}/releases`;
const feedUrl = `https://api.github.com/repos/${repository}/releases?per_page=30`;
const versionPattern = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
const downloadHosts = new Set(['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com']);

function compareVersions(left, right) {
  const a = left.split('.').map(Number);
  const b = right.split('.').map(Number);
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

function selectUpdate(releases, currentVersion) {
  if (!Array.isArray(releases) || !versionPattern.test(currentVersion)) throw new Error('GitHub returned an invalid update list.');
  const published = releases.filter(release => release?.draft === false && typeof release.tag_name === 'string'
    && release.tag_name.startsWith('v') && versionPattern.test(release.tag_name.slice(1)));
  const newest = published.sort((a, b) => compareVersions(b.tag_name.slice(1), a.tag_name.slice(1)))[0];
  if (!newest || compareVersions(newest.tag_name.slice(1), currentVersion) <= 0) return null;
  const version = newest.tag_name.slice(1);
  const name = `HexiGrid-Setup-${version}-x64.exe`;
  const url = `${releasesUrl}/download/${newest.tag_name}/${name}`;
  const asset = newest.assets?.find(item => item.name === name && item.state === 'uploaded'
    && item.browser_download_url === url && Number.isSafeInteger(item.size) && item.size > 0
    && /^sha256:[a-f0-9]{64}$/.test(item.digest));
  if (!asset) throw new Error(`HexiGrid ${version} is listed, but its verified Windows installer is unavailable.`);
  return { version, url, bytes: asset.size, sha256: asset.digest.slice(7) };
}

async function fetchInstaller(fetch, url, signal) {
  for (let redirects = 0; redirects <= 4; redirects++) {
    const target = new URL(url);
    if (target.protocol !== 'https:' || target.port || target.username || target.password || !downloadHosts.has(target.hostname)) break;
    const response = await fetch(target, { signal, redirect: 'manual', credentials: 'omit' });
    if (response.ok && response.body) return response.body;
    const location = response.headers.get('location');
    await response.body?.cancel();
    if (![301, 302, 303, 307, 308].includes(response.status) || !location) break;
    url = new URL(location, target).href;
  }
  throw new Error('GitHub could not deliver the Windows installer.');
}

async function downloadInstaller(update, directory, fetch = globalThis.fetch) {
  await fs.mkdir(directory, { recursive: true });
  const installer = path.join(directory, 'HexiGrid-Update.exe');
  const partial = path.join(directory, 'HexiGrid-Update.part');
  const signal = AbortSignal.timeout(15 * 60 * 1000);
  const hash = createHash('sha256');
  let bytes = 0;
  const verify = new Transform({ transform(chunk, _encoding, done) {
    bytes += chunk.length;
    if (bytes > update.bytes) return done(new Error('The download is larger than the published installer.'));
    hash.update(chunk);
    done(null, chunk);
  } });
  try {
    const body = await fetchInstaller(fetch, update.url, signal);
    await pipeline(Readable.fromWeb(body), verify, createWriteStream(partial, { flags: 'w' }), { signal });
    if (bytes !== update.bytes || hash.digest('hex') !== update.sha256) {
      throw new Error('The installer did not match the published checksum.');
    }
    await fs.rename(partial, installer);
    return installer;
  } finally {
    await fs.rm(partial, { force: true });
  }
}

function createAppUpdate({ currentVersion, directory, launch, fetch = globalThis.fetch }) {
  let available;
  let busy = false;
  return async (action, beforeInstall) => {
    if (busy) throw new Error('An update is already being checked or downloaded.');
    busy = true;
    try {
      if (action === 'check') {
        available = null;
        const response = await fetch(feedUrl, { signal: AbortSignal.timeout(15000), redirect: 'error',
          headers: { Accept: 'application/vnd.github+json' }, credentials: 'omit' });
        if (!response.ok) throw new Error('Could not check GitHub for updates. Try again in a moment.');
        available = selectUpdate(await response.json(), currentVersion);
        return { currentVersion, availableVersion: available?.version };
      }
      if (action !== 'install' || !available) throw new Error('Check for updates first.');
      const installer = await downloadInstaller(available, directory, fetch);
      await beforeInstall();
      await launch(installer);
      return { installing: true };
    } finally {
      busy = false;
    }
  };
}

module.exports = { createAppUpdate, downloadInstaller, selectUpdate };
