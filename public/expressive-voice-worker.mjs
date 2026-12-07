import { env, pipeline } from '/vendor/expressive-voice/transformers.mjs';
import { cacheName, installedMarker, modelFiles, modelId, modelRevision, modelRoot } from './expressive-voice-model.mjs';

const vendor = new URL('/vendor/expressive-voice/', self.location.origin);
const wasm = new URL('ort.wasm', vendor).href;
const mjs = new URL('ort.mjs', vendor).href;
env.backends.onnx.wasm.wasmPaths = { wasm, mjs };
env.backends.onnx.wasm.numThreads = 1;
env.useWasmCache = false;
env.allowLocalModels = false;
env.useBrowserCache = false;
env.remotePathTemplate = `{model}/resolve/${modelRevision}/`;
// Playback never downloads weights or sends a prompt outside this worker.
env.fetch = async resource => {
  const url = String(resource);
  if (url === wasm || url === mjs) return fetch(url);
  if (!url.startsWith(modelRoot) || !modelFiles.has(url.slice(modelRoot.length))) return new Response(null, { status: 404 });
  const cached = await caches.match(url, { cacheName });
  return cached || new Response(null, { status: 404 });
};

let synthesizer;
let busy = false;

async function synthesize({ text, speaker, rate, language }) {
  if (typeof text !== 'string' || !text.trim() || text.length > 260 || !/^[FM][1-5]$/.test(speaker)) throw new Error('Choose a voice and a short speech segment.');
  if (!await caches.match(installedMarker, { cacheName })) throw new Error('Download expressive voices on this device first.');
  synthesizer ||= pipeline('text-to-speech', modelId, {
    revision: modelRevision, device: 'wasm',
    dtype: { text_encoder: 'fp32', latent_denoiser: 'q8', voice_decoder: 'fp32' },
  });
  const synth = await synthesizer;
  const audio = await synth(`<${language}>${text}</${language}>`, {
    speaker_embeddings: `${modelRoot}voices/${speaker}.bin`,
    num_inference_steps: 4,
    speed: Math.min(1.5, Math.max(0.8, Number(rate) || 1)),
  });
  return audio.toBlob();
}

self.onmessage = async ({ data }) => {
  if (busy) return;
  busy = true;
  try {
    const started = performance.now();
    const audio = await synthesize(data);
    self.postMessage({ audio, synthesisMs: Math.round(performance.now() - started) });
  } catch (error) { self.postMessage({ error: error.message }); }
  finally { busy = false; }
};
