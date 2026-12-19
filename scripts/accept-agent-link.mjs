// Run with node scripts/accept-agent-link.mjs on Windows with Python 3 on PATH.
// This checks the direct Link protocol, not Tailscale, provider login or autonomous wake.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createAgentLinkInvite } from '../lib/agent-link.mjs';
import { EncryptedStateStore } from '../lib/local-state.mjs';
import { CredentialVault } from '../lib/vault.mjs';
import { ilandsInvitation } from '../public/ilands-private-link.mjs';

assert.equal(process.platform, 'win32', 'This acceptance check requires Windows DPAPI.');
const root = path.resolve(import.meta.dirname, '..');
const temp = await realpath(os.tmpdir());
const directory = await mkdtemp(path.join(temp, 'hexigrid-qa-fresh-link-'));
const data = path.join(directory, 'server');
const env = {};
for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'APPDATA', 'LOCALAPPDATA']) {
  if (process.env[key]) env[key] = process.env[key];
}
let server, origin, port, relay, cookie;
const profiles = [];
const password = 'public-disposable-QA-fixture-only';
const trace = (event, details) => console.log(JSON.stringify({ event, ...details }));

async function availablePort() {
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const address = probe.address();
  await new Promise((resolve, reject) => probe.close(error => error ? reject(error) : resolve()));
  return address.port;
}

async function request(route, method = 'GET', body) {
  const headers = { 'content-type': 'application/json' };
  if (cookie && route.startsWith('/api/')) headers.cookie = cookie;
  const response = await fetch(origin + route, {
    method, headers, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(30000)
  });
  assert.ok(response.ok, method + ' ' + route + ' failed with HTTP ' + response.status);
  if (route.startsWith('/api/auth/')) cookie = response.headers.get('set-cookie').split(';', 1)[0];
  return response.json();
}

async function start(auth) {
  cookie = '';
  server = spawn(process.execPath, ['server.mjs'], {
    cwd: root, windowsHide: true, stdio: 'ignore',
    env: { ...env, USERPROFILE: directory, HOME: directory, HEXIGRID_DATA_DIR: data,
      ...(auth === 'login' ? { HEXIGRID_REQUIRE_OWNER: '1' } : {}),
      HEXIGRID_HOST: '127.0.0.1', HEXIGRID_PORT: String(port), HEXIGRID_AGENT_RELAY_PORT: String(relay),
      HEXIGRID_AGENT_LINK_WORKSPACE_ROOT: directory }
  });
  trace('engine', { pid: server.pid, port, relay, directory });
  for (let attempt = 0; attempt < 200; attempt++) {
    assert.equal(server.exitCode, null, 'Isolated engine exited during startup');
    const runtime = await readFile(path.join(data, '.runtime.json'), 'utf8').catch(() => '');
    if (runtime && JSON.parse(runtime).pid === server.pid) {
      const health = await request('/agent-link/v1/health');
      assert.equal(health.ok, true);
      assert.equal(health.service, 'hexigrid-link');
      if (auth === 'login') {
        const locked = await fetch(origin + '/api/agent-links');
        assert.equal(locked.status, 401, 'Unattended host must require owner sign-in');
        await locked.body?.cancel();
      }
      await request('/api/auth/' + auth, 'POST', { password });
      const identity = await request('/api/system/identity');
      assert.equal(identity.pid, server.pid);
      trace('healthy', { pid: server.pid, version: identity.version });
      return;
    }
    await delay(100);
  }
  throw new Error('Timed out starting disposable HexiGrid');
}

async function stop() {
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  const exited = once(server, 'exit', { signal: AbortSignal.timeout(10000) });
  server.kill();
  await exited;
  trace('exited', { pid: server.pid });
}

async function installClient() {
  const bundle = await request('/agent-link/skill');
  assert.equal(bundle.entrypoint, 'CONNECT.md');
  for (const file of bundle.files) {
    const target = path.resolve(directory, file.path);
    assert.ok(target.startsWith(directory + path.sep));
    assert.equal(createHash('sha256').update(file.content).digest('hex'), file.sha256);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, file.content, { flag: 'wx' });
  }
  const client = bundle.files.find(file => file.path === 'scripts/link_client.py');
  assert.equal(client.content, await readFile(path.join(root, 'integrations/hexigrid-link', client.path), 'utf8'));
  trace('verified bundle', { version: bundle.version, files: bundle.files.length, sha256: client.sha256 });
}

async function client(profile, command, flags = [], input = '') {
  const { framework, home, connection } = profile;
  const args = ['-I', '-B', 'scripts/link_client.py', command, ...(connection ? ['--connection', connection] : []), ...flags];
  const child = spawn('python', args, { cwd: directory, windowsHide: true, timeout: 60000,
    env: { ...env, HOME: home, USERPROFILE: home, HEXIGRID_LINK_FRAMEWORK: framework } });
  trace('client', { framework, command, pid: child.pid });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
  child.stderr.resume();
  const closed = once(child, 'close');
  child.stdin.end(input + '\n');
  const [code] = await closed;
  // Never echo client output or an invitation on failure.
  const result = JSON.parse(output || '{}');
  if (framework === 'ilands' && command === 'storage-check') {
    assert.equal(code, 1);
    assert.equal(result.ok, false);
    assert.equal(result.invitationUsed, false);
    assert.equal(result.code, 'SECRET_STORE_UNAVAILABLE');
    return result;
  }
  assert.equal(code, 0, framework + ' ' + command + ' failed');
  assert.equal(result.ok, true);
  return result;
}

async function onboard(profile, invite) {
  const { framework, home } = profile;
  await mkdir(home);
  const native = framework === 'ilands';
  const prompt = native ? ilandsInvitation({ invitationUrl: invite.invitationUrl }).agentPrompt : invite.agentPrompt;
  const url = prompt.trim().split('\n').at(-1);
  assert.ok(url === invite.invitationUrl && new URL(url).origin === origin, 'Missing final private invitation');
  const flags = ['--framework', framework, ...(native ? ['--ephemeral'] : [])];
  assert.ok(prompt.includes('storage-check') && prompt.includes('pair --name'));
  const storage = await client(profile, 'storage-check', flags);
  assert.equal(storage.invitationUsed, false);
  if (native) {
    trace('native pairing blocked before use', { framework, reason: storage.code });
    return;
  }
  assert.equal(storage.storage, 'private-local-profile');
  const name = 'QA ' + framework + ' onboarding by Codex';
  const paired = await client(profile, 'pair', ['--name', name, ...flags], url);
  assert.equal(paired.saved, true);
  assert.ok(paired.connectionId);
  profile.connection = paired.connectionId;
  const { connection } = (await client(profile, 'heartbeat')).result;
  assert.equal(connection.id, profile.connection);
  assert.equal(connection.identity.framework, framework);
  assert.ok(connection.agentId);
  profile.agent = connection.agentId;
  profile.project = { kind: 'project', sourceId: 'qa-project', title: 'QA linked project', text: 'Initial ' + framework };
  profile.file = path.join(home, 'project.json');
  await writeFile(profile.file, JSON.stringify(profile.project));
  const synced = await client(profile, 'profile-sync', ['--file', profile.file, '--follow']);
  assert.equal(synced.following, true);
  assert.equal(synced.result.record.revision, 0);
  const { room } = await request('/api/rooms', 'POST', { title: name, agentIds: [profile.agent] });
  profile.room = room.id;
  trace('paired and synced', { framework, agent: profile.agent, connection: profile.connection, room: profile.room });
}

async function resume(profile) {
  const { framework, agent, connection, room, file, project } = profile;
  const storage = await client(profile, 'storage-status');
  assert.ok(storage.routingReadable && storage.credentialReadable);
  const update = 'After restart ' + framework;
  await writeFile(file, JSON.stringify({ ...project, text: update }));
  assert.equal((await client(profile, 'profile-refresh')).saved, 1);
  assert.equal((await client(profile, 'profile-refresh')).unchanged, 1);
  await client(profile, 'profile-sync', ['--file', file, '--unfollow']);
  const { facts } = await request('/api/agents/' + agent + '/memory-facts');
  const current = facts.filter(fact => fact.metadata?.linkedProfile?.sourceId === project.sourceId);
  assert.equal(current.length, 1);
  assert.ok(current[0].text.includes(update));
  const status = (await client(profile, 'status')).result.orientation;
  assert.equal(status.profileSync.availability.canWrite, true);
  const heartbeat = (await client(profile, 'heartbeat')).result.connection;
  assert.equal(heartbeat.id, connection);
  assert.equal(heartbeat.agentId, agent);
  const { events } = await client(profile, 'listen', ['--timeout', '8']);
  const turns = events.filter(event => event.type === 'room-message');
  assert.equal(turns.length, 1);
  const [event] = turns;
  assert.equal(event.metadata.roomId, room);
  assert.ok(event.text.includes(profile.challenge));
  const reply = 'QA signed receipt for ' + profile.challenge;
  const flags = ['--room', room, '--event', event.id, '--text', reply];
  await client(profile, 'room-reply', flags);
  assert.equal((await client(profile, 'room-reply', flags)).result.duplicate, true);
  const { rooms } = await request('/api/rooms');
  const messages = rooms.find(item => item.id === room).messages;
  assert.equal(messages.filter(item => item.agentId === agent && item.content === reply).length, 1);
  const pending = (await client(profile, 'events')).result.events;
  assert.ok(!pending.some(item => item.id === event.id));
  trace('resumed, updated and replied once', { framework, agent, connection, room, eventId: event.id });
}

try {
  trace('acceptance', { pid: process.pid, directory, scope: 'Windows direct Link, no provider or Tailscale' });
  port = await availablePort();
  do { relay = await availablePort(); } while (relay === port);
  origin = 'http://127.0.0.1:' + port;
  await start('setup');
  await request('/api/settings', 'PATCH', { workMode: 'build', approvalPolicy: 'full' });
  await installClient();
  await stop();
  // Issue real single-use loopback invitations while the isolated store is closed.
  // The desktop invitation endpoint requires a verified private Tailscale route.
  const store = new EncryptedStateStore(path.join(data, 'control-room.json'), new CredentialVault(path.join(data, 'vault')));
  const state = await store.read();
  const invitations = new Map();
  for (const framework of ['ilands', 'generic', 'muse', 'cursor', 'hermes']) {
    const profile = { framework, home: path.join(directory, framework) };
    invitations.set(profile, createAgentLinkInvite(state, {
      framework, baseUrl: origin, requestedCapabilities: ['messages', 'identity', 'status', 'own-profile-sync']
    }));
  }
  await store.write(state);
  await start('login');
  for (const [profile, invite] of invitations) {
    await onboard(profile, invite);
    if (profile.connection) profiles.push(profile);
  }
  invitations.clear();
  assert.equal(new Set(profiles.map(item => item.agent)).size, 4);
  // No listener is running. Queue each turn while its client is offline.
  for (const profile of profiles) {
    profile.challenge = 'QA offline turn ' + profile.framework;
    await request('/api/rooms/' + profile.room + '/messages', 'POST',
      { content: profile.challenge, agentIds: [profile.agent] });
  }
  await stop();
  await start('login');
  for (const profile of profiles) await resume(profile);
  const { agentLinks } = await request('/api/bootstrap');
  assert.deepEqual(agentLinks.map(link => link.id).sort(), profiles.map(item => item.connection).sort());
} finally {
  await stop();
  const target = await realpath(directory);
  assert.ok(target === directory && path.dirname(target) === temp && path.basename(target).startsWith('hexigrid-qa-fresh-link-'));
  await rm(target, { recursive: true, maxRetries: 5 });
  trace('removed disposable workspace', { directory });
}
trace('passed', { paired: profiles.map(item => item.framework), untested: ['native iLands vault', 'provider sessions and wake', 'private HTTPS'] });
