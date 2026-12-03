import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../android-voice.js', import.meta.url), 'utf8');

test('device speech speaks long responses in order and stops on cancellation', async () => {
  const events = {}, spoken = [];
  const plugin = {
    addListener: (name, callback) => { events[name] = callback; return { remove() {} }; },
    voices: async () => ({ voices: [{ name: 'local', localService: true }] }),
    speak: async request => { spoken.push(request); },
    stop: async () => {}
  };
  const context = { window: { Capacitor: { Plugins: { HexiVoice: plugin } } } };
  vm.runInNewContext(source, context);
  await new Promise(resolve => setImmediate(resolve));
  const { engine, Utterance } = context.window.HexiGridAndroidVoice;
  assert.equal(engine.getVoices()[0].name, 'local');
  const utterance = new Utterance('a'.repeat(3500));
  utterance.voice = engine.getVoices()[0];
  let ended = false;
  utterance.onend = () => { ended = true; };
  engine.speak(utterance);
  assert.equal(spoken[0].text.length, 3000);
  events.playback({ type: 'end', id: spoken[0].id });
  assert.equal(spoken[1].text.length, 500);
  events.playback({ type: 'end', id: spoken[0].id });
  assert.equal(ended, false);
  events.playback({ type: 'end', id: spoken[1].id });
  assert.equal(ended, true);
  engine.speak(utterance);
  const id = spoken[2].id;
  engine.cancel();
  events.playback({ type: 'end', id });
  assert.equal(spoken.length, 3);
});

test('long speech preserves words and surrogate pairs across chunks', async () => {
  const events = {}, spoken = [];
  const plugin = { addListener: (name, callback) => { events[name] = callback; return { remove() {} }; }, voices: async () => ({ voices: [{ name: 'local', localService: true }] }), speak: async request => { spoken.push(request); }, stop: async () => {} };
  const context = { window: { Capacitor: { Plugins: { HexiVoice: plugin } } } };
  vm.runInNewContext(source, context);
  await new Promise(resolve => setImmediate(resolve));
  const { engine, Utterance } = context.window.HexiGridAndroidVoice;
  const text = 'a'.repeat(2999) + '😀' + 'b'.repeat(3000);
  const utterance = new Utterance(text); utterance.voice = engine.getVoices()[0];
  engine.speak(utterance);
  while (spoken.map(part => part.text).join('').length < text.length) events.playback({ type: 'end', id: spoken.at(-1).id });
  assert.equal(spoken.map(part => part.text).join(''), text);
  assert.ok(spoken.every(part => !/[\uD800-\uDBFF]$/.test(part.text) && !/^[\uDC00-\uDFFF]/.test(part.text)));
});
