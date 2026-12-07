import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../android-speech.js', import.meta.url), 'utf8');

test('Android speech forwards final results and respects the local setting', async () => {
  let listener, options;
  const plugin = { addListener: async (_, fn) => { listener = fn; return { remove() {} }; }, start: async value => { options = value; }, stop: async () => {} };
  const context = { window: { webkitSpeechRecognition: function BrowserSpeech() {}, Capacitor: { Plugins: { HexiSpeech: plugin } } }, navigator: { language: 'en-US' } };
  vm.runInNewContext(source, context);
  const recognition = new context.window.SpeechRecognition();
  let transcript = '', ended = false;
  recognition.onresult = event => { if (event.results[0].isFinal) transcript = event.results[0][0].transcript; };
  recognition.onend = () => { ended = true; };
  await recognition.start();
  listener({ type: 'final', text: 'hello' });
  assert.equal(options.remote, false);
  assert.equal(transcript, 'hello');
  assert.equal(ended, true);
});

test('Android silence and no-match errors end a segment without turning a call into a microphone failure', async () => {
  for (const code of ['6', '7']) {
    let listener;
    const plugin = {
      addListener: async (_, fn) => { listener = fn; return { remove() {} }; },
      start: async () => {},
      stop: async () => {}
    };
    const context = { window: { Capacitor: { Plugins: { HexiSpeech: plugin } } }, navigator: { language: 'en-US' } };
    vm.runInNewContext(source, context);
    const recognition = new context.window.SpeechRecognition();
    let errors = 0, ended = 0;
    recognition.onerror = () => { errors++; };
    recognition.onend = () => { ended++; };
    await recognition.start();
    listener({ type: 'error', text: code });
    assert.equal(errors, 0, `Android speech error ${code} is a normal pause`);
    assert.equal(ended, 1, `Android speech error ${code} must permit the call loop to restart`);
  }
});

test('Android speech still reports real recognizer failures', async () => {
  let listener;
  const plugin = {
    addListener: async (_, fn) => { listener = fn; return { remove() {} }; },
    start: async () => {},
    stop: async () => {}
  };
  const context = { window: { Capacitor: { Plugins: { HexiSpeech: plugin } } }, navigator: { language: 'en-US' } };
  vm.runInNewContext(source, context);
  const recognition = new context.window.SpeechRecognition();
  let error;
  recognition.onerror = event => { error = event.error; };
  await recognition.start();
  listener({ type: 'error', text: '9' });
  assert.equal(error, 'Android speech error 9');
});

test('aborting while listener setup is pending does not start the microphone', async () => {
  let resolveListener, started = false;
  const plugin = { addListener: () => new Promise(resolve => { resolveListener = resolve; }), start: async () => { started = true; }, stop: async () => {} };
  const context = { window: { Capacitor: { Plugins: { HexiSpeech: plugin } } }, navigator: { language: 'en-US' } };
  vm.runInNewContext(source, context);
  const recognition = new context.window.SpeechRecognition();
  const starting = recognition.start();
  await Promise.resolve();
  recognition.abort();
  resolveListener({ remove() {} });
  await starting;
  assert.equal(started, false);
});

test('an old listener cannot start or receive results after a quick restart', async () => {
  const pending = [], listeners = []; let starts = 0, results = 0, removed = 0;
  const plugin = { addListener: (_, fn) => { listeners.push(fn); return new Promise(resolve => pending.push(resolve)); }, start: async () => { starts++; }, stop: async () => {} };
  const context = { window: { Capacitor: { Plugins: { HexiSpeech: plugin } } }, navigator: { language: 'en-US' } };
  vm.runInNewContext(source, context);
  const recognition = new context.window.SpeechRecognition();
  recognition.onresult = () => { results++; };
  const first = recognition.start();
  await Promise.resolve();
  recognition.abort();
  const second = recognition.start();
  await Promise.resolve(); await Promise.resolve();
  pending[0]({ remove() { removed++; } });
  await first;
  pending[1]({ remove() {} });
  await second;
  listeners[0]({ type: 'final', text: 'stale' });
  assert.equal(starts, 1);
  assert.equal(removed, 1);
  assert.equal(results, 0);
  listeners[1]({ type: 'final', text: 'current' });
  assert.equal(results, 1);
});

test('an Android call starts the visible call session after mic permission and keeps it while recognition restarts', async () => {
  const sequence = [], listeners = [], sessions = [];
  const speech = {
    addListener: (_, callback) => { listeners.push(callback); return { remove() {} }; },
    start: async ({ requireActiveCall }) => { sequence.push('speech'); sessions.push(requireActiveCall); },
    stop: async () => { sequence.push('speech-stop'); }
  };
  let active = false;
  const call = {
    isActive: id => active && id === 'fixture-session-a',
    start: async ({ agentName, sessionId }) => { active = true; sequence.push(`call:${agentName}`); return { active, sessionId }; },
    stop: async () => { sequence.push('call-stop'); }
  };
  const context = { window: { Capacitor: { Plugins: { HexiSpeech: speech } }, HexiGridAndroidCall: call }, navigator: { language: 'en-US' } };
  vm.runInNewContext(source, context);
  const recognition = new context.window.SpeechRecognition();
  recognition.hexigridCallAgent = 'Fixture Agent';
  recognition.hexigridCallSessionId = 'fixture-session-a';
  await recognition.start();
  assert.deepEqual(sequence, ['speech', 'call:Fixture Agent']);
  listeners[0]({ type: 'final', text: 'Hello' });
  await recognition.start();
  assert.deepEqual(sequence, ['speech', 'call:Fixture Agent', 'speech']);
  assert.deepEqual(sessions, [false, true]);
  recognition.abort();
  await Promise.resolve();
  assert.equal(sequence.includes('call-stop'), false);
});

test('a late permission acknowledgement from an ended recognizer cannot stop the next recognizer', async () => {
  let releaseStop, releaseFirstStart, stops = 0, starts = 0;
  const speech = {
    addListener: async () => ({ remove() {} }),
    start: async () => { if (++starts === 1) await new Promise(resolve => { releaseFirstStart = resolve; }); },
    stop: async () => { stops++; await new Promise(resolve => { releaseStop = resolve; }); },
  };
  const context = { window: { Capacitor: { Plugins: { HexiSpeech: speech } } }, navigator: { language: 'en-US' } };
  vm.runInNewContext(source, context);
  const first = new context.window.SpeechRecognition();
  const next = new context.window.SpeechRecognition();
  const oldStart = first.start();
  await new Promise(resolve => setImmediate(resolve));
  first.abort();
  const nextStart = next.start();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(starts, 1);
  releaseStop();
  await nextStart;
  releaseFirstStart();
  await oldStart;
  assert.equal(starts, 2);
  assert.equal(stops, 1);
});
