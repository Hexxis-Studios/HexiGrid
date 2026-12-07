import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const transformersDir = path.dirname(fileURLToPath(import.meta.resolve('@huggingface/transformers')));
const requireFromTransformers = createRequire(path.join(transformersDir, 'transformers.node.cjs'));
const ortDir = path.dirname(requireFromTransformers.resolve('onnxruntime-web'));

export const expressiveVoiceAssets = new Map([
  ['transformers.mjs', [path.join(transformersDir, 'transformers.web.min.js'), 'text/javascript; charset=utf-8']],
  ['ort-browser.mjs', [path.join(ortDir, 'ort.wasm.min.mjs'), 'text/javascript; charset=utf-8']],
  ['ort.mjs', [path.join(ortDir, 'ort-wasm-simd-threaded.mjs'), 'text/javascript; charset=utf-8']],
  ['ort.wasm', [path.join(ortDir, 'ort-wasm-simd-threaded.wasm'), 'application/wasm']],
  ['transformers-LICENSE.txt', [path.join(transformersDir, '..', 'LICENSE'), 'text/plain; charset=utf-8']],
]);

export async function readExpressiveVoiceAsset(name) {
  const [file] = expressiveVoiceAssets.get(name);
  const source = await readFile(file);
  if (name !== 'transformers.mjs') return source;
  const js = source.toString('utf8');
  const from = ['"onnxruntime-web/webgpu"', '"onnxruntime-common"'];
  if (!from.every(specifier => js.includes(`from${specifier}`))) throw new Error('Review the expressive voice imports for the installed Transformers version.');
  // The voice worker uses only WASM. Both imports share the same Tensor implementation.
  return Buffer.from(from.reduce((output, specifier) => output.replace(`from${specifier}`, 'from"./ort-browser.mjs"'), js));
}
