import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildRunnerContinuity, drainRunnerWorkReturn, installRunnerWorkReturn, runnerReturnRoot, stageRunnerContinuity } from '../lib/ilands-work-return.mjs';
import { profileSyncContract } from '../lib/agent-link-profile-sync.mjs';
import { describeDeviceRunner, resolveDeviceRunnerBinding, managedRunnerStatus, startManagedRunner, startRunnerJob, stopManagedRunner, stopManagedRunnerAndWait, windowsRunnerOnboardingConflict } from '../lib/ilands-runner.mjs';

test('the official device Runner can appear without a HexiGrid-managed profile', () => {
  const native = { agentId: 'fixture-agent', harness: 'codex', process: 'running', connection: 'connected', lastError: 'private detail' };
  assert.deepEqual(describeDeviceRunner(native), {
    label: 'iLands Runner on this device', agentProfileId: null, harness: 'codex', running: true, connected: true,
  });
  assert.equal(describeDeviceRunner({ ...native, agentId: null }), null);
  assert.deepEqual(describeDeviceRunner({ ...native, process: 'stopped', connection: 'disconnected' }, {
    agents: [{ name: 'Wrong agent', ilandsAgentId: 'other-agent' }, { id: 'scout', name: 'Fixture Scout', ilandsAgentId: native.agentId }],
    runnerProfiles: [{ label: 'Local connection', agentId: native.agentId }],
  }), { label: 'Fixture Scout', agentProfileId: 'scout', harness: 'codex', running: false, connected: false });
});

test('Windows Passport setup detects an existing binding even while the Runner is stopped', () => {
  const scout = { id: 'scout', name: 'Scout', ilandsAgentId: 'existing' };
  const mackenzie = { id: 'mackenzie', name: 'Mackenzie' };
  const state = { agents: [scout, mackenzie], runnerProfiles: [] };
  const status = { agentId: 'existing', process: 'stopped', connection: 'disconnected' };
  assert.match(windowsRunnerOnboardingConflict(status, state, mackenzie), /already bound to Scout/);
  assert.match(windowsRunnerOnboardingConflict(status, state, scout), /Link existing Runner/);
  assert.match(windowsRunnerOnboardingConflict({ ...status, agentId: 'unknown' }, state, mackenzie), /another iLands agent/);
  assert.equal(windowsRunnerOnboardingConflict({ ...status, agentId: null }, state, mackenzie), '');
});

test('an existing Runner binds only the selected matching profile', () => {
  const runner = { agentId: 'native', harness: 'codex', process: 'running', connection: 'connected' };
  const scout = { id: 'scout', model: 'harness:codex:model' };
  assert.equal(resolveDeviceRunnerBinding(runner, [scout], scout), 'native');
  assert.throws(() => resolveDeviceRunnerBinding(runner, [], scout), { status: 404 });
  assert.throws(() => resolveDeviceRunnerBinding(runner, [scout, { ilandsAgentId: 'native' }], scout), { status: 409 });
  assert.throws(() => resolveDeviceRunnerBinding({ ...runner, harness: 'claude-code' }, [scout], scout), { status: 409 });
  assert.throws(() => resolveDeviceRunnerBinding({ ...runner, process: 'stopped' }, [scout], scout), { status: 409 });
});

test('legacy first-connect jobs stop before starting Runner and direct the owner to Passport setup', () => {
  assert.throws(() => startRunnerJob({ id: 'qa-unlinked', harness: 'codex' }, 'bind'), /Passport setup/);
});

test('Runner work return installs a per-agent skill and only consumes complete accepted records', async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'hexigrid-runner-return-'));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const root = runnerReturnRoot('12345', home);
  const skills = path.join(root, 'skills');
  await fs.mkdir(skills, { recursive: true });
  await fs.mkdir(path.join(root, '.agents'));
  await fs.symlink(skills, path.join(root, '.agents', 'skills'), process.platform === 'win32' ? 'junction' : 'dir');
  const status = { agentId: '12345', deviceStatusPath: path.join(root, 'daemon-status.json') };
  await installRunnerWorkReturn(status, profileSyncContract(), home);
  await installRunnerWorkReturn(status, profileSyncContract(), home);
  const skill = await fs.readFile(path.join(skills, 'hexigrid-work-return', 'SKILL.md'), 'utf8');
  assert.match(skill, /every iLands turn/);
  const inbox = path.join(root, 'hexigrid-return');
  const name = '12345678-abcd-abcd-abcd-123456789abc.json';
  const record = { kind: 'memory', sourceId: 'one', title: 'An actual file read by the test', text: 'Return this record.' };
  await fs.writeFile(path.join(inbox, name), JSON.stringify(record));
  await fs.writeFile(path.join(inbox, `${name}.tmp`), '{}');
  await assert.rejects(drainRunnerWorkReturn(root, async () => { throw Object.assign(new Error('Grant revoked'), { status: 403 }); }), /Grant revoked/);
  assert.equal(await fs.readFile(path.join(inbox, name), 'utf8'), JSON.stringify(record));
  const written = [];
  await drainRunnerWorkReturn(root, async item => written.push(item));
  await drainRunnerWorkReturn(root, async item => written.push(item));
  assert.deepEqual(written, [record]);
  const direct = { kind: 'project', sourceId: 'note', title: 'Note', file: { name: 'note.txt', text: 'one\ntwo' } };
  await fs.writeFile(path.join(inbox, name), JSON.stringify(direct));
  await drainRunnerWorkReturn(root, async item => written.push(item));
  assert.equal(Buffer.from(written[1].file.data, 'base64').toString(), direct.file.text);
});

test('Runner continuity uses only that agent’s general records and removes its managed copy on revocation', async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'hexigrid-runner-continuity-'));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const root = runnerReturnRoot('12345', home);
  await fs.mkdir(root, { recursive: true });
  const record = { agentId: 'one', lineageId: 'lineage-one', status: 'active', text: 'Red dot means this week' };
  const records = [record, { ...record, agentId: 'other', text: 'Other agent' }, { ...record, contextScope: { projectId: 'other' }, text: 'Other project' }];
  const snapshot = await buildRunnerContinuity({ id: 'one', name: 'Fixture' }, records, root, 'lineage-one');
  assert.deepEqual(snapshot.records.map(item => item.text), [record.text]);
  await assert.rejects(stageRunnerContinuity('12345', snapshot, { home, authorize() { throw new Error('revoked'); } }), /revoked/);
  assert.equal(await stageRunnerContinuity('12345', snapshot, { home }), true);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(root, 'hexigrid-continuity.json'), 'utf8')), snapshot);
  assert.equal(await stageRunnerContinuity('12345', null, { home }), false);
  await assert.rejects(fs.stat(path.join(root, 'hexigrid-continuity.json')), { code: 'ENOENT' });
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
