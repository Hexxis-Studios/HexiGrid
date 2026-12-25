import { build } from 'esbuild';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Same protocol, pinned manifests and task handles as the desktop client.
const outfile = 'public/vendor/mcp-protocol.mjs';
const result = await build({
  stdin: { contents: `export {createMcpClient, validateMcpServer, validateMcpValue} from './lib/mcp-protocol.mjs';
    export * from './lib/mcp-task-history.mjs';`, resolveDir: process.cwd() },
  outfile, platform: 'browser', target: 'es2022', format: 'esm', bundle: true, minify: true,
  write: false, metafile: true, legalComments: 'inline',
});
const libraries = new Set(Object.keys(result.metafile.outputs[outfile].inputs)
  .map(file => file.match(/^node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0]).filter(Boolean));
const notices = [];
for (const folder of libraries) {
  const { name, version, license } = JSON.parse(await readFile(path.join(folder, 'package.json'), 'utf8'));
  const notice = await readFile(path.join(folder, 'LICENSE'), 'utf8');
  notices.push(`${name} ${version} (${license})\n${notice.trim()}`);
}
await writeFile(outfile, '/*! Bundled by scripts/build-device-mcp.mjs\n' +
  notices.join('\n\n').replaceAll('*/', '* /').replaceAll('\r', '') + '\n*/\n' + result.outputFiles[0].text);
