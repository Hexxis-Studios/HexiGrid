import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../public/agent-interface.js', import.meta.url), 'utf8');
const html = await readFile(new URL('../public/agent-interface.html', import.meta.url), 'utf8');

test('standalone workbench uses the device session without a second standing-grant editor', async () => {
  assert.match(html, /id="desktopDoorAccessStatus"/);
  assert.doesNotMatch(html, /id="desktopLinkPermissions"/);
  assert.doesNotMatch(source, /\/api\/agents\/[^'"\x60]*\/permissions|\/api\/agent-links\/[^'"\x60]*\/permissions/);

  const start = source.indexOf("  document.querySelector('#desktopBridgeForm')?.addEventListener('submit'");
  const end = source.indexOf('  async function desktopAction(', start);
  assert.ok(start >= 0 && end > start);
  const button = { disabled: false };
  const controls = new Map([
    ['#desktopBridgeLink', { value: 'qa-link' }],
    ['#desktopBridgeView', { checked: true }],
    ['#desktopBridgeMicrophone', { checked: true }],
    ['#desktopBridgeCamera', { checked: false }],
    ['#desktopBridgeSpeaker', { checked: false }],
    ['#desktopBridgeControl', { checked: false }],
    ['#desktopBridgeText', { checked: false }],
    ['#desktopBridgeMicrophoneDevice', { value: '' }],
    ['#desktopBridgeFeedback', { textContent: '' }]
  ]);
  let submit;
  let attemptedCapture = false;
  const calls = [];
  const context = {
    document: { querySelector: selector => selector === '#desktopBridgeForm'
      ? { addEventListener(_name, handler) { submit = handler; } }
      : controls.get(selector) },
    window: {
      HexiGridDesktopMedia: { start() { attemptedCapture = true; } },
      HexiGridDesktopScreen: { start() { attemptedCapture = true; }, stop() {} }
    },
    request: async (route, options) => {
      calls.push([route, JSON.parse(options.body)]);
      throw new Error('The Link does not have microphone permission.');
    }
  };
  vm.runInNewContext(source.slice(start, end), context);
  await submit({ preventDefault() {}, currentTarget: { querySelector: () => button } });
  assert.deepEqual(calls, [['/api/desktop-bridge/start', {
    linkId: 'qa-link', viewGranted: true, controlGranted: false, textGranted: false,
    cameraGranted: false, microphoneGranted: true, speakerGranted: false, approved: true
  }]]);
  assert.equal(attemptedCapture, false);
  assert.match(controls.get('#desktopBridgeFeedback').textContent, /does not have microphone permission/);
  assert.equal(button.disabled, false);
});
