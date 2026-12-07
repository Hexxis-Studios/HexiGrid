import { cacheName, downloadBytes, installedMarker, modelFiles, modelRoot, voicePrefix, voices } from './expressive-voice-model.mjs';

const supported = Boolean(globalThis.caches && globalThis.Worker && globalThis.WebAssembly);
let installed = false;
let download;
let worker;
let pending;
let idleTimer;
let player;
let playback = 0;
let audioContext;

function publish() {
  window.dispatchEvent(new Event('hexigrid:expressive-voices-changed'));
}

async function checkInstalled() {
  installed = supported && Boolean(await caches.match(installedMarker, { cacheName }).catch(() => null));
  publish();
}

async function install(progress) {
  if (!supported || download || installed) return;
  const controller = new AbortController();
  download = controller;
  publish();
  try {
    const cache = await caches.open(cacheName);
    let done = 0;
    for (const [file, size] of modelFiles) {
      controller.signal.throwIfAborted();
      const url = modelRoot + file;
      if (!await cache.match(url)) {
        const response = await fetch(url, { signal: controller.signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
        if (!response.ok || response.type === 'opaque') throw new Error('Could not download the expressive voice files. Check your connection and retry.');
        await cache.put(url, response);
      }
      done += size;
      progress?.(done, downloadBytes);
    }
    controller.signal.throwIfAborted();
    await cache.put(installedMarker, new Response('complete'));
    installed = true;
  } finally {
    download = undefined;
    publish();
  }
}

function releaseWorker() {
  clearTimeout(idleTimer);
  worker?.terminate();
  worker = undefined;
  pending?.reject(new DOMException('Voice synthesis cancelled.', 'AbortError'));
  pending = undefined;
}

function stop() {
  playback++;
  if (pending) releaseWorker();
  player?.stop();
  player?.disconnect();
  player = undefined;
}

async function remove() {
  if (download) return;
  stop();
  releaseWorker();
  await caches.delete(cacheName);
  installed = false;
  publish();
}

function synthesize(text, name, rate) {
  if (!installed || !voices.some(voice => voice.name === name)) return Promise.reject(new Error('Download expressive voices on this device first.'));
  if (pending) return Promise.reject(new Error('Another voice preview is running.'));
  clearTimeout(idleTimer);
  if (!worker) worker = new Worker('/expressive-voice-worker.mjs', { name: 'hexigrid-expressive-voice', type: 'module' });
  return new Promise((resolve, reject) => {
    pending = { reject };
    const task = worker;
    const limit = setTimeout(() => {
      if (worker !== task || !pending) return;
      pending = undefined;
      releaseWorker();
      reject(new Error('Local voice synthesis timed out.'));
    }, 45000);
    const finish = () => {
      clearTimeout(limit);
      pending = undefined;
      idleTimer = setTimeout(releaseWorker, 60000);
    };
    pending.reject = error => { clearTimeout(limit); reject(error); };
    task.onmessage = ({ data }) => {
      if (worker !== task) return;
      finish();
      if (data.error) reject(new Error(data.error));
      else resolve(data);
    };
    task.onerror = () => {
      if (worker !== task) return;
      finish();
      releaseWorker();
      reject(new Error('The expressive voice engine could not start.'));
    };
    const language = (navigator.language || '').split('-')[0].toLowerCase();
    task.postMessage({ text, speaker: name.slice(voicePrefix.length), rate, language: /^(ar|bg|cs|da|de|el|en|es|et|fi|fr|hi|hr|hu|id|it|ja|ko|lt|lv|nl|pl|pt|ro|ru|sk|sl|sv|tr|uk|vi)$/.test(language) ? language : 'na' });
  });
}

function preparePlayback() {
  if (!installed) return;
  audioContext ||= new AudioContext();
  if (audioContext.state !== 'running') void audioContext.resume().catch(() => {});
}

function segments(text) {
  const remaining = String(text).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim().slice(0, 20_000);
  const parts = [];
  let part = '';
  for (const word of remaining.split(' ')) {
    const firstSentence = !parts.length && part.length >= 12 && /[.!?…]$/.test(part);
    if (part && (firstSentence || part.length + word.length + 1 > 180)) { parts.push(part); part = ''; }
    part += (part ? ' ' : '') + word.slice(0, 180);
  }
  if (part) parts.push(part);
  return parts;
}

async function speak(text, { voiceName, rate, volume }, { onStart, onDone, onError, previewExpression } = {}) {
  stop();
  const current = playback;
  try {
    preparePlayback();
    if (!audioContext || audioContext.state !== 'running') await audioContext?.resume();
    let started = false;
    const parts = segments(text);
    const expression = ['breath', 'sigh', 'laugh'].includes(previewExpression) ? `<${previewExpression}> ` : '';
    const prepare = (part, prefix = '') => synthesize(prefix + part, voiceName, rate).then(value => ({ value }), error => ({ error }));
    let upcoming = parts.length ? prepare(parts[0], expression) : null;
    for (let index = 0; index < parts.length; index++) {
      const result = await upcoming;
      if (current !== playback) return;
      if (result.error) throw result.error;
      const { audio } = result.value;
      const buffer = await audioContext.decodeAudioData(await audio.arrayBuffer());
      if (current !== playback) return;
      const source = audioContext.createBufferSource();
      const gain = audioContext.createGain();
      gain.gain.value = Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 1;
      source.buffer = buffer;
      // Use the model for pacing and keep the voice's native pitch.
      source.connect(gain).connect(audioContext.destination);
      player = source;
      upcoming = index + 1 < parts.length ? prepare(parts[index + 1]) : null;
      await new Promise(resolve => {
        source.onended = resolve;
        source.start();
        if (!started) { started = true; onStart?.(); }
      });
      gain.disconnect();
      if (current !== playback) return;
      player = undefined;
    }
    if (current === playback) onDone?.();
  } catch (error) {
    if (current === playback) { stop(); onError?.(error); }
  }
}

window.addEventListener('pagehide', () => { stop(); releaseWorker(); download?.abort(); });
window.HexiGridExpressiveVoice = Object.freeze({
  options: () => installed ? voices : [],
  supported, installed: () => installed, downloading: () => Boolean(download),
  install, cancelDownload: () => download?.abort(), remove, preparePlayback, speak, stop,
});
void checkInstalled();
