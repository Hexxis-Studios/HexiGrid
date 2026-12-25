// Bundle the existing audited scrypt dependency locally for offline Web Crypto vaults.
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';

const license = await readFile('node_modules/@noble/hashes/LICENSE', 'utf8');
const { version } = JSON.parse(await readFile('node_modules/@noble/hashes/package.json', 'utf8'));
await build({
  stdin: { contents: "export { scryptAsync } from '@noble/hashes/scrypt';", resolveDir: process.cwd() },
  outfile: 'public/vendor/hexikeys-scrypt.mjs', bundle: true, minify: true, format: 'esm',
  platform: 'browser', target: 'es2022', legalComments: 'inline',
  banner: { js: `/*! @noble/hashes ${version} · https://github.com/paulmillr/noble-hashes\n${license.trim().replaceAll('\r', '')}\n*/` },
});
