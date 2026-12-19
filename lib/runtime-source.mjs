import crypto from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

// Capture once at startup. Reading files after a source edit must not make a
// stale process appear to have loaded the new implementation.
export async function runtimeSourceDigest(root) {
  const files = ['server.mjs', 'package.json', 'package-lock.json'];
  async function collect(directory) {
    for (const entry of await readdir(path.join(root, directory), { withFileTypes: true })) {
      const relative = `${directory}/${entry.name}`;
      if (entry.isDirectory()) await collect(relative);
      else if (entry.isFile() && (/\.(?:mjs|js|html|css)$/.test(entry.name) || directory === 'lib/dot-launcher' || relative === 'public/chatgpt-oauth-client.json')) files.push(relative);
    }
  }
  await collect('lib');
  await collect('public');
  const digest = crypto.createHash('sha256');
  for (const name of files.sort()) {
    digest.update(name).update('\0').update(await readFile(path.join(root, name))).update('\0');
  }
  return digest.digest('hex');
}
