import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkRuntimeIdentity, healthDiagnostics } from '../lib/health-diagnostics.mjs';
import { agentLinkOrientation } from '../lib/agent-link-orientation.mjs';
import { publicAgentLink, recordAgentLinkHeartbeat, updateAgentLinkCapabilities } from '../lib/agent-link.mjs';
import { runWorkbench, workbenchTarget } from '../lib/agent-workbench.mjs';
import { linkedWorkbenchAuthority } from '../lib/linked-workbench-authority.mjs';
import { isLinkedRoomAgent } from '../lib/linked-room-chat-core.mjs';
import { directModelQuota } from '../lib/model-quota.mjs';

test('learning off describes the profile separately from saved memory and workspace pause', () => {
  const input = scope();
  const actor = input.state.agents[0];
  actor.learnFromConversations = false;
  const check = area(healthDiagnostics({ ...input, actor }), 'memory');
  assert.equal(check.status, 'idle');
  assert.match(check.detail, /this agent.*Saved memories remain/);
  assert.match(check.nextStep, /Memory & learning/);
  assert.match(area(healthDiagnostics(input), 'memory').detail, /No agent has/);
  actor.learnFromConversations = true;
  input.state.memoryLearningPaused = true;
  assert.match(area(healthDiagnostics(input), 'memory').detail, /paused/);
});

function scope() {
  const state = {
    settings: {}, agents: [{ id: 'private-actor', transport: 'agent-link', learnFromConversations: true }],
    providers: [], tasks: [], memoryMaintenanceReports: [],
    agentLinks: [{ id: 'private-link', agentId: 'private-actor', status: 'connected', tokenHash: 'private-hash',
      lastHeartbeatAt: new Date().toISOString(), capabilities: ['workbench-read', 'status'], events: [] }]
  };
  return { state, taskTickAt: Date.now(), runtime: 'healthy', vaultReady: true,
    isLinked: agent => isLinkedRoomAgent(agent, state.agentLinks),
    memoryWorker: { started: true, queued: 2 }, memoryAllowed: () => true,
    allowedModel: id => state.providers.find(provider => id === 'provider:' + provider.id + ':private-model') &&
      { id, providerId: 'private-account' } };
}
const area = (report, id) => report.checks.find(item => item.id === id);

test('orientation and diagnostics agree at the same instant and age the same heartbeat independently', () => {
  const input = scope();
  const [link] = input.state.agentLinks;
  input.actor = input.state.agents[0];
  const orientation = agentLinkOrientation(link, {}, input.actor).connection.health;
  const then = Date.parse(orientation.checkedAt);
  const checkAt = at => area(healthDiagnostics(input, at), 'link');
  assert.equal(orientation.lastAt, link.lastHeartbeatAt);
  assert.equal(orientation.ageMs, then - Date.parse(orientation.lastAt));
  assert.deepEqual(checkAt(then).heartbeat, orientation);
  assert.equal(checkAt(orientation.delayedAt).status, 'healthy');
  assert.equal(checkAt(orientation.delayedAt + 1).heartbeat.state, 'degraded');
  assert.equal(checkAt(orientation.offlineAt + 1).heartbeat.state, 'offline');
  assert.equal(checkAt(orientation.offlineAt + 1).status, 'idle');
  assert.equal(link.status, 'connected');
  input.state.agentLinks.push({ ...link, id: 'another-private-link', lastHeartbeatAt: null });
  assert.match(checkAt(then).detail, /1 of 2/);
  assert.equal(checkAt(then).heartbeat, undefined);
});

test('turning off status overrides cached heartbeat success and keeps the pairing', () => {
  const input = scope();
  const [link] = input.state.agentLinks;
  updateAgentLinkCapabilities(link, ['workbench-read']);
  assert.throws(() => recordAgentLinkHeartbeat(link), error => error.status === 403);
  const orientation = agentLinkOrientation(link).connection;
  assert.equal(orientation.status, 'connected');
  assert.equal(orientation.health.state, 'status-off');
  assert.equal(publicAgentLink(link).heartbeat.state, 'status-off');
  const check = area(healthDiagnostics(input), 'link');
  assert.equal(check.status, 'idle');
  assert.equal(check.heartbeat.state, 'status-off');
  assert.match(check.detail, /status is off/);
  assert.equal(check.nextStep, '');
});

test('owner receives redacted local checks without mutating workspace state', () => {
  const input = scope();
  input.state.providers.push({ id: 'private-account', lastError: 'private-reason', baseUrl: 'https://private.example' });
  input.state.tasks.push({ status: 'paused', lastError: 'private-receipt' });
  input.state.agentLinks[0].lastHeartbeatAt = '2000-01-01';
  input.state.memoryLearningPaused = true;
  input.state.memoryLearningPauseReason = 'private-reason';
  input.recoveredAt = Date.now();
  const before = structuredClone(input.state);
  const report = healthDiagnostics(input);
  assert.equal(report.status, 'attention');
  assert.deepEqual(report.checks.map(item => item.status), ['attention', 'idle', 'idle', 'attention', 'healthy']);
  assert.equal(report.recoveries[0].id, 'host');
  assert.doesNotMatch(JSON.stringify(report), /private/);
  assert.deepEqual(input.state, before);
});

test('diagnostics respect current memory lineage, cooldowns, heartbeat and task scheduler state', () => {
  const input = scope();
  assert.equal(area(healthDiagnostics({ ...input, taskTickAt: 0 }), 'workers').status, 'recovering');
  assert.equal(area(healthDiagnostics({ ...input, taskTickAt: 0, readOnly: true }), 'workers').status, 'attention');
  const model = 'provider:private-account:private-model';
  input.state.settings.model = model;
  const provider = { id: 'private-account', modelIds: ['private-model'] };
  input.state.providers.push(provider);
  input.state.agents[0].continuityLineage = { id: 'current' };
  input.state.memoryMaintenanceReports.push({ agentId: 'private-actor', lineageId: 'old', status: 'review-needed' });
  assert.equal(healthDiagnostics(input).status, 'healthy');
  directModelQuota(input.state, model, provider).bindCooldown({}, { until: Date.now() + 60000 });
  assert.equal(area(healthDiagnostics(input), 'providers').status, 'recovering');
  input.state.memoryMaintenanceReports[0].lineageId = 'current';
  input.state.agentLinks[0].restoreLinkSyncPending = true;
  input.taskTickAt -= 20000;
  input.runtime = 'conflict';
  const report = healthDiagnostics(input);
  for (const id of ['link', 'memory', 'workers', 'host']) assert.equal(area(report, id).status, 'attention');
  assert.doesNotMatch(JSON.stringify(report), /private/);
});

test('workbench reads are actor-scoped, reject target overrides and honor grant revocation', () => {
  const input = scope();
  const { state } = input;
  const [profile] = state.agents, [connection] = state.agentLinks;
  const body = { tool: 'diagnostics.health', input: {} };
  const target = workbenchTarget(body);
  assert.deepEqual([target.capability, target.risk, target.grant], ['read_local', 'medium', 'workbench-read']);
  assert.throws(() => workbenchTarget({ ...body, input: { agentId: 'peer' } }), /Unexpected/);
  const authorize = linkedWorkbenchAuthority({ state, profile, connection, findAgent: id => state.agents.find(a => a.id === id), body, target });
  const read = () => runWorkbench(state, profile, body, 'agent-link', null, null, null, authorize, null,
    { healthDiagnostics: actor => healthDiagnostics({ ...input, actor }, input.taskTickAt) });
  const before = read();
  state.agents.push({ id: 'peer', transport: 'local-opencode', model: 'private-unknown', continuityLineage: { id: 'peer' } });
  state.providers.push({ lastError: 'private-error' });
  state.tasks.push({ agentId: 'peer', status: 'failed' });
  state.agentLinks.push({ agentId: 'peer', status: 'connected', restoreLinkSyncPending: true });
  state.memoryMaintenanceReports.push({ agentId: 'peer', lineageId: 'peer', status: 'review-needed' });
  input.memoryWorker.queued += 100;
  input.recoveredAt = Date.now();
  input.runtime = 'conflict';
  assert.deepEqual(read(), before);
  assert.equal(area(before, 'host'), undefined);
  assert.equal(before.recoveries.length, 0);
  connection.capabilities = [];
  assert.throws(read);
  assert.throws(() => healthDiagnostics({ ...input, actor: { ...profile } }), /unavailable/);
});

test('runtime recovery requires the active lock and never replaces foreign or malformed files', t => {
  const dir = mkdtempSync(join(tmpdir(), 'hexigrid-discovery-'));
  const lock = join(dir, '.instance.lock'), runtime = join(dir, '.runtime.json');
  t.after(() => {
    for (const file of [lock, runtime]) {
      try { unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    rmdirSync(dir);
  });
  const identity = { product: 'hexigrid', instanceId: 'session', pid: process.pid, port: 4318, scheme: 'http' };
  const check = () => checkRuntimeIdentity(runtime, lock, identity);
  assert.equal(check(), 'conflict');
  writeFileSync(lock, JSON.stringify({ ...identity, instanceId: 'other' }));
  assert.equal(check(), 'conflict');
  assert.throws(() => readFileSync(runtime), { code: 'ENOENT' });
  writeFileSync(lock, JSON.stringify(identity));
  assert.equal(check(), 'restored');
  assert.deepEqual(JSON.parse(readFileSync(runtime)), identity);
  assert.equal(check(), 'healthy');
  for (const value of ['broken', 'null', JSON.stringify({ ...identity, pid: 1 })]) {
    writeFileSync(runtime, value);
    assert.equal(check(), 'conflict');
    assert.equal(readFileSync(runtime, 'utf8'), value);
  }
});
