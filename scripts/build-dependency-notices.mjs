import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';

// Exceptions are tied to the inspected release, including nested dependencies.
const external = new Map([
  ['@lit-labs/ssr-dom-shim@1.6.0', 'docs/licenses/lit-ssr-dom-shim-1.6.0-BSD-3-Clause.txt'],
  ['werift@0.24.4', 'docs/licenses/werift-0.24.4-MIT.txt'],
  ['onnxruntime-node@1.30.0', 'docs/licenses/onnxruntime-MIT.txt'],
  ['onnxruntime-common@1.30.0', 'docs/licenses/onnxruntime-MIT.txt'],
  ['onnxruntime-web@1.31.0-dev.20260914-8d85527a0', 'docs/licenses/onnxruntime-MIT.txt'],
  ['onnxruntime-common@1.31.0-dev.20260911-2a43ec07e', 'docs/licenses/onnxruntime-MIT.txt'],
  ['guid-typescript@1.0.9', 'docs/licenses/ISC-reference.txt'],
  ['growly@1.3.0', 'node_modules/growly/README.md'],
  ['isarray@1.0.0', 'node_modules/isarray/README.md'],
  ['@napi-rs/canvas-win32-x64-msvc@1.1.1', 'node_modules/@napi-rs/canvas/LICENSE']
]);

async function* installed(root, directory = 'node_modules') {
  for (const entry of await readdir(path.join(root, directory), { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const relative = directory + '/' + entry.name;
    if (!entry.isDirectory()) throw new Error('Unexpected package entry: ' + relative);
    if (entry.name.startsWith('@')) {
      yield* installed(root, relative);
      continue;
    }
    yield relative;
    const nested = relative + '/node_modules';
    const info = await stat(path.join(root, nested)).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (info) yield* installed(root, nested);
  }
}

// Inventory evidence only. A file's presence cannot establish legal clearance.
export async function desktopNotices(root) {
  const read = file => readFile(path.join(root, file), 'utf8');
  const { packages } = JSON.parse(await read('package-lock.json'));
  const index = await read('THIRD-PARTY-NOTICES.md');
  const inventory = [];
  const review = [];
  for await (const relative of installed(root)) {
    const { name, version, license } = JSON.parse(await read(relative + '/package.json'));
    const id = name + '@' + version;
    if (packages[relative]?.version !== version || !relative.endsWith('node_modules/' + name)) {
      throw new Error('Packaged dependency differs from lock: ' + relative);
    }
    const entries = await readdir(path.join(root, relative), { withFileTypes: true });
    const files = entries.filter(f => f.isFile() && /^(?:licen[sc]e|copying|notice)(?:$|[. _-])/i.test(f.name))
      .map(f => relative + '/' + f.name).sort();
    if (!files.length && external.has(id)) {
      const file = external.get(id);
      const text = await read(file);
      if (!index.includes(name) || (file.startsWith('docs/') && !index.includes(file)) ||
          (file.endsWith('README.md') && !/permission is hereby granted/i.test(text))) {
        throw new Error('Missing bundled attribution for ' + id);
      }
      files.push(file);
      if (file.endsWith('ISC-reference.txt')) review.push(id + ' declares ISC, only reference text available');
    }
    if (!files.length) review.push(id + ' needs a notice review');
    for (const file of files) {
      if (!(await read(file)).trim()) throw new Error('Empty notice: ' + file);
    }
    inventory.push({ relative, version, license, files });
  }
  if (!inventory.length) throw new Error('No packaged dependencies found');
  return { inventory, review };
}
