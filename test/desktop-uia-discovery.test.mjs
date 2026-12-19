import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { actDesktopUia, clearDesktopUiaTargets, inspectDesktopUia } from '../lib/desktop-bridge.mjs';

function uiaSpawn(responses, captured = []) {
  let index = 0;
  return (command, args) => {
    assert.equal(command, 'powershell.exe');
    assert.equal(args.at(-2), '-InputPath');
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => {};
    import('node:fs/promises').then(async ({ readFile }) => {
      captured.push(JSON.parse(await readFile(args.at(-1), 'utf8')));
      child.stdout.emit('data', Buffer.from(JSON.stringify(responses[index++])));
      child.emit('close', 0);
    }).catch((error) => child.emit('error', error));
    return child;
  };
}

const missing = 'The inspected control is missing or ambiguous. Inspect the active window again.';
const checkbox = { runtimeId: [1, 2, 3], name: 'Remember me', automationId: 'remember', controlType: 'CheckBox', bounds: { x: 1, y: 2, width: 20, height: 20 }, enabled: true, supports: { toggle: true } };

test.beforeEach(() => clearDesktopUiaTargets());

const session = { linkId: 'desktop-buttons', bridgeStartedAt: 'buttons-1', platform: 'win32' };
const observation = { window: '1:2:44:4', keyboard: '1:4', inputTick: 12345 };
const button = { ...checkbox, name: 'Save', controlType: 'ControlType.Button', bounds: { ...checkbox.bounds, x: -1200 }, supports: { invoke: true } };
const inspectButtons = (controls, focus = observation) => inspectDesktopUia({ ...session, spawnFn: uiaSpawn([{ ok: true, operation: 'inspect', windowHandle: 44, observation: focus, controls }]) });
const invoked = { ok: true, operation: 'invoke', verified: true, dispatched: true };

test('the inspection byte limit preserves invokable buttons ahead of decorative controls', async () => {
  const labels = Array.from({ length: 127 }, (_, index) => ({
    ...button, name: 'x'.repeat(160), controlType: 'ControlType.Text', runtimeId: [index], supports: {}
  }));
  const result = await inspectButtons([...labels, button]);
  assert.equal(result.truncated, true);
  assert.equal(result.controls[0].name, 'Save');
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 16 * 1024);
});

test('button names bind one inspected foreground target and confirm dispatch only', async () => {
  const { controls } = await inspectButtons([button]);
  assert.equal(controls[0].supports.invoke, true);
  const action = { kind: 'invoke', name: 'Save' };
  const requests = [];
  const options = { ...session, spawnFn: uiaSpawn([invoked], requests) };
  for (const wrong of [{ linkId: 'other' }, { bridgeStartedAt: 'other' }]) {
    assert.equal((await actDesktopUia(action, { ...options, ...wrong })).verified, false);
  }
  assert.equal((await actDesktopUia({ ...action, name: 'save' }, options)).verified, false);
  await assert.rejects(actDesktopUia({ ...action, targetKey: controls[0].targetKey }, options), /one exact/);
  const result = await actDesktopUia(action, options);
  assert.equal(result.dispatched, true);
  assert.equal(result.verified, true);
  assert.equal('changed' in result, false);
  assert.equal(requests[0].requireUniqueName, true);
  assert.deepEqual(requests[0].observation, observation);
  assert.ok(requests[0].expiresAt > Date.now());
  assert.equal(requests[0].fingerprint.bounds.x, -1200);
  assert.deepEqual(requests[0].runtimeId, button.runtimeId);
  assert.equal((await actDesktopUia(action, options)).verified, false);
  assert.equal(requests.length, 1);
});

test('unavailable input state or a mismatched foreground leaves no invokable button', async () => {
  for (const focus of [null, { ...observation, inputTick: -1 }, { ...observation, window: '1:2:55:4' }]) {
    const result = await inspectButtons([button], focus);
    assert.equal(result.fallback, 'screenshot-coordinate');
    assert.match(result.reason, /[Ii]nspect/);
    const retry = await actDesktopUia({ kind: 'invoke', name: 'Save' }, { ...session, spawnFn: assert.fail });
    assert.equal(retry.verified, false);
    assert.equal(retry.mayHaveApplied, undefined);
  }
});

test('revocation before native dispatch blocks a named action without reporting an uncertain result', async () => {
  await inspectButtons([button]);
  const action = { kind: 'invoke', name: 'Save' };
  const denied = Object.assign(new Error('Owner took control.'), { status: 403 });
  await assert.rejects(actDesktopUia(action, {
    ...session, spawnFn: assert.fail, authorize: () => { throw denied; }
  }), error => error === denied && !error.mayHaveApplied);
  const retry = await actDesktopUia(action, { ...session, spawnFn: assert.fail });
  assert.equal(retry.verified, false);
  assert.equal(retry.mayHaveApplied, undefined);
});

test('clipped or normalized labels cannot authorize named invocation', async () => {
  for (const item of [{ ...button, exactName: false }, { ...button, name: ' Save ' }]) {
    await inspectButtons([item]);
    const result = await actDesktopUia({ kind: 'invoke', name: 'Save' }, { ...session, spawnFn: assert.fail });
    assert.equal(result.verified, false);
    assert.equal(result.mayHaveApplied, undefined);
  }
});

test('revoking control interrupts an in-flight helper and leaves the outcome uncertain', async () => {
  await inspectButtons([button]);
  let active = false, killed = false;
  const result = await actDesktopUia({ kind: 'invoke', name: 'Save' }, {
    ...session, authorize() { if (active) throw new Error('revoked'); },
    spawnFn() {
      active = true;
      const child = new EventEmitter();
      child.kill = () => { killed = true; child.emit('close', null); };
      return child;
    }
  });
  assert.equal(killed, true);
  assert.equal(result.mayHaveApplied, true);
  assert.equal(result.verified, false);
});

test('duplicate button names need an explicit key and a newly ambiguous native match never retries', async () => {
  const { controls } = await inspectButtons([button, { ...button, runtimeId: [4] }]);
  const requests = [];
  const options = { ...session, spawnFn: uiaSpawn([invoked, { ok: false, fallback: 'screenshot-coordinate', reason: missing }], requests) };
  const action = { kind: 'invoke', name: 'Save' };
  assert.match((await actDesktopUia(action, options)).reason, /ambiguous/);
  assert.equal(requests.length, 0);
  assert.equal((await actDesktopUia({ kind: 'invoke', targetKey: controls[1].targetKey }, options)).dispatched, true);
  assert.deepEqual(requests[0].runtimeId, [4]);
  assert.equal(requests[0].requireUniqueName, false);
  await inspectButtons([button]);
  assert.equal((await actDesktopUia(action, options)).verified, false);
  assert.equal((await actDesktopUia(action, options)).verified, false);
  assert.equal(requests.length, 2);
});

for (const scenario of ['disappeared control', 'supported child behind omitted Pane']) {
  test(`UIA discovery/action mismatch (${scenario}) preserves bounded fallback without action retry`, async () => {
    const requests = [];
    const targets = await inspectDesktopUia({ linkId: `g8b-${scenario}`, bridgeStartedAt: 'session-g8b', platform: 'win32', spawnFn: uiaSpawn([
      { ok: true, operation: 'inspect', windowHandle: 44, observation, controls: [checkbox], truncated: false },
      { ok: false, fallback: 'screenshot-coordinate', reason: missing }
    ], requests) });
    assert.equal(targets.controls.length, 1);
    const result = await actDesktopUia({ kind: 'toggle', targetKey: targets.controls[0].targetKey, expected: true }, {
      linkId: `g8b-${scenario}`, bridgeStartedAt: 'session-g8b', platform: 'win32', spawnFn: uiaSpawn([
        { ok: false, fallback: 'screenshot-coordinate', reason: missing }
      ], requests)
    });
    assert.equal(result.verified, false);
    assert.equal(result.reason, missing);
    assert.equal(result.fallback, 'screenshot-coordinate');
    const expiresAt = requests[1].expiresAt;
    assert.ok(Number.isSafeInteger(expiresAt) && expiresAt > Date.now());
    assert.deepEqual(requests, [
      { operation: 'inspect' },
      { operation: 'toggle', windowHandle: 44, observation, expiresAt, runtimeId: [1, 2, 3], fingerprint: { name: 'Remember me', automationId: 'remember', controlType: 'CheckBox', bounds: checkbox.bounds }, expected: true }
    ]);
    const retry = await actDesktopUia({ kind: 'toggle', targetKey: targets.controls[0].targetKey, expected: true }, {
      linkId: `g8b-${scenario}`, bridgeStartedAt: 'session-g8b', platform: 'win32', spawnFn: assert.fail
    });
    assert.equal(retry.mayHaveApplied, undefined);
    assert.equal(retry.verified, false);
  });
}
