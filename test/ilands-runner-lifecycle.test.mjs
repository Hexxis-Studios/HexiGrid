import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { describeDeviceRunner, managedRunnerStatus, startManagedRunner, startRunnerJob, stopManagedRunner, stopManagedRunnerAndWait } from '../lib/ilands-runner.mjs';

test('the official device Runner can appear without a HexiGrid-managed profile', () => {
  const native = { agentId: 'fixture-agent', harness: 'codex', process: 'running', connection: 'connected', lastError: 'private detail' };
  assert.deepEqual(describeDeviceRunner(native), {
    label: 'iLands Runner on this device', harness: 'codex', running: true, connected: true,
  });
  assert.equal(describeDeviceRunner({ ...native, agentId: null }), null);
  assert.deepEqual(describeDeviceRunner({ ...native, process: 'stopped', connection: 'disconnected' }, {
    agents: [{ name: 'Wrong agent', ilandsAgentId: 'other-agent' }, { name: 'Fixture Scout', ilandsAgentId: native.agentId }],
    runnerProfiles: [{ label: 'Local connection', agentId: native.agentId }],
  }), { label: 'Fixture Scout', harness: 'codex', running: false, connected: false });
});

test('legacy first-connect jobs stop before starting Runner and direct the owner to Passport setup', () => {
  assert.throws(() => startRunnerJob({ id: 'qa-unlinked', harness: 'codex' }, 'bind'), /Passport setup/);
});

test('stopping a managed Runner leaves other profiles running and blocks a duplicate until close', async () => {
  const children = [];
  const options = {
    resolveRunner: () => process.execPath,
    spawnProcess: () => {
      const child = new EventEmitter();
      child.stderr = new EventEmitter();
      child.pid = children.length + 1;
      child.killed = false;
      child.killCalls = 0;
      child.kill = () => { child.killCalls += 1; child.killed = true; return true; };
      children.push(child);
      return child;
    }
  };
  const profile = id => ({ id, agentId: id, harness: 'codex', home: '.' });
  startManagedRunner(profile('qa-first'), options);
  startManagedRunner(profile('qa-second'), options);
  assert.equal(stopManagedRunner('qa-first').stopping, true);
  assert.equal(stopManagedRunner('qa-first').running, true);
  assert.equal(startManagedRunner(profile('qa-first'), options).pid, children[0].pid);
  assert.equal(children.length, 2);
  assert.equal(children[0].killCalls, 1);
  assert.equal(children[1].killCalls, 0);
  assert.equal(await stopManagedRunnerAndWait('qa-first', 1), false);
  const removal = stopManagedRunnerAndWait('qa-first');
  children[0].emit('close');
  assert.equal(await removal, true);
  assert.equal(managedRunnerStatus('qa-first').running, false);
  assert.equal(managedRunnerStatus('qa-second').running, true);
  assert.equal(startManagedRunner(profile('qa-first'), options).pid, 3);
  children[1].emit('close');
  children[2].emit('close');
});
