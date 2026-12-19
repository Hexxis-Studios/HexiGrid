import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { signatureFor } from '../lib/agent-link.mjs';
import { OutboundCompanionConnection } from '../lib/companion-client.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const testRootPrefix = 'hexigrid-link-capability-reconnect-';
const ownerPassword = 'synthetic-link-capability-test-passphrase';
const capabilities = ['messages', 'status', 'token-metering', 'own-profile-sync'];
const privateTailnet = new URL('./fixtures/private-tailnet.mjs', import.meta.url).href;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const childExited = (child) => child.exitCode !== null || child.signalCode !== null;

async function freePort() {
  const listener = net.createServer();
  await new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolve);
  });
  const port = listener.address().port;
  await new Promise((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function exitedWithin(child, timeoutMs) {
  if (childExited(child)) return true;
  return new Promise((resolve) => {
    const finish = () => { clearTimeout(timer); resolve(true); };
    const timer = setTimeout(() => {
      child.off('exit', finish);
      resolve(childExited(child));
    }, timeoutMs);
    child.once('exit', finish);
  });
}

async function removeGeneratedTree(candidate, generatedRoot) {
  const absoluteRoot = path.resolve(generatedRoot);
  const absoluteTarget = path.resolve(candidate);
  assert.ok(path.isAbsolute(absoluteRoot) && path.isAbsolute(absoluteTarget), 'cleanup paths must be absolute');
  assert.equal(absoluteTarget, absoluteRoot, 'recursive cleanup is limited to the generated test root');
  assert.ok(path.basename(absoluteRoot).startsWith(testRootPrefix), 'cleanup root must be the test-generated temp directory');
  const realTemp = await fs.realpath(os.tmpdir());
  const realRoot = await fs.realpath(absoluteRoot);
  const relative = path.relative(realTemp, realRoot);
  assert.ok(relative && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative),
    'generated cleanup root must remain inside the operating-system temp directory');
  await fs.rm(realRoot, { recursive: true, force: true });
}

test('scoped Link capabilities pause, resume, and survive owned-server restart and revoke', { timeout: 90_000 }, async t => {
  const generatedRoot = await fs.mkdtemp(path.join(os.tmpdir(), testRootPrefix));
  const dataDir = path.join(generatedRoot, 'local-data');
  const workspaceRoot = path.join(generatedRoot, 'synthetic-workspace');
  const profileRoot = path.join(generatedRoot, 'synthetic-profile');
  await fs.mkdir(profileRoot, { recursive: true });
  await fs.mkdir(workspaceRoot, { recursive: true });
  await fs.writeFile(path.join(workspaceRoot, 'README.md'), 'Synthetic local Link regression fixture.\n', { mode: 0o600 });

  let server = null;
  let companion = null;
  let ownerCookie = '';
  const port = await freePort();
  const origin = 'http://127.0.0.1:' + port;

  async function startOwnedServer() {
    const childEnv = {
      HEXIGRID_HOST: '127.0.0.1',
      HEXIGRID_PORT: String(port),
      HEXIGRID_DATA_DIR: dataDir,
      HEXIGRID_AGENT_LINK_WORKSPACE_ROOT: workspaceRoot,
      HEXIGRID_DISABLE_OS_VAULT: '1',
      HOME: profileRoot, USERPROFILE: profileRoot, APPDATA: profileRoot, LOCALAPPDATA: profileRoot,
      CODEX_HOME: path.join(profileRoot, 'codex'),
      CODEX_CLI: path.join(profileRoot, 'absent-codex'),
      CLAUDE_CLI: path.join(profileRoot, 'absent-claude'),
      OPENCODE_CLI: 'missing-link-capability-regression-model'
    };
    if (process.platform === 'win32' && process.env.SystemRoot) {
      childEnv.SystemRoot = process.env.SystemRoot;
      childEnv.SYSTEMROOT = process.env.SystemRoot;
    }
    const ownedChild = spawn(process.execPath, ['--import', privateTailnet, 'server.mjs'], {
      cwd: root,
      env: childEnv,
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'ignore']
    });
    server = ownedChild;
    t.diagnostic(`Disposable HexiGrid PID ${ownedChild.pid} on ${port}, fixture ${generatedRoot}`);
    for (let attempt = 0; attempt < 120; attempt += 1) {
      if (childExited(ownedChild)) throw new Error('The test-owned server exited before readiness.');
      try {
        const response = await fetch(origin + '/', { signal: AbortSignal.timeout(700) });
        if (response.ok) return;
      } catch { /* bounded readiness poll against the owned loopback server */ }
      await delay(75);
    }
    throw new Error('The test-owned server did not become ready before its bounded deadline.');
  }

  async function stopOwnedServer() {
    const ownedChild = server;
    if (!ownedChild) return;
    if (!childExited(ownedChild)) {
      ownedChild.kill();
      if (!await exitedWithin(ownedChild, 4_000)) {
        ownedChild.kill('SIGKILL');
        if (!await exitedWithin(ownedChild, 2_000)) throw new Error('The exact test-owned server child did not stop.');
      }
    }
    server = null;
  }

  async function ownerCall(pathname, method = 'GET', body) {
    const headers = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (ownerCookie) headers.cookie = ownerCookie;
    const response = await fetch(origin + pathname, {
      method, headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(5_000)
    });
    return {
      status: response.status,
      body: await response.json().catch(() => ({})),
      cookie: response.headers.get('set-cookie')?.split(';', 1)[0] || ''
    };
  }

  function signedSpec(token, pathname, method = 'GET', body, nonce = 'link-' + crypto.randomUUID()) {
    const timestamp = new Date().toISOString();
    return {
      token, pathname, method, body, timestamp, nonce,
      signature: signatureFor({ token, method, pathname, timestamp, nonce, body: body ?? null })
    };
  }

  async function sendSigned(spec) {
    const headers = {
      authorization: 'Bearer ' + spec.token,
      'x-hexigrid-timestamp': spec.timestamp,
      'x-hexigrid-nonce': spec.nonce,
      'x-hexigrid-signature': spec.signature
    };
    if (spec.body !== undefined) headers['content-type'] = 'application/json';
    const response = await fetch(origin + spec.pathname, {
      method: spec.method,
      headers,
      body: spec.body === undefined ? undefined : JSON.stringify(spec.body),
      signal: AbortSignal.timeout(5_000)
    });
    return { status: response.status, body: await response.json().catch(() => ({})) };
  }

  async function ownerSetCapabilities(profileId, connectionId, nextCapabilities) {
    const result = await ownerCall('/api/agents/' + profileId + '/permissions', 'PATCH', {
      capabilities: nextCapabilities, selfManagementEnabled: false, approved: true
    });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.deepEqual(result.body.agent.grantedCapabilities, nextCapabilities);
    const connection = result.body.connections.find(item => item.id === connectionId);
    assert.ok(connection, 'owner update must retain the exact Link');
    assert.equal(connection.authorizationStatus, 'connected', 'capability changes must retain authorization');
    return connection;
  }

  function tokenReport(token) {
    return sendSigned(signedSpec(token, '/agent-link/v1/tokens', 'POST', {
      origin: 'ilands', before: 1000, after: 990, unit: 'synthetic test units', note: 'isolated capability regression'
    }));
  }

  function agentMessage(token, ordinal) {
    return sendSigned(signedSpec(token, '/agent-link/v1/messages', 'POST', {
      clientMessageId: 'capability-reconnect-' + ordinal + '-' + crypto.randomUUID(),
      text: 'Synthetic metadata and message ' + ordinal,
      metadata: { regression: 'capability-reconnect', ordinal }
    }));
  }

  async function ownerLink(connectionId) {
    const result = await ownerCall('/api/agent-links');
    assert.equal(result.status, 200, 'owner Link state should be readable');
    const link = result.body.connections.find((item) => item.id === connectionId);
    assert.ok(link, 'the exact Link should remain in owner state');
    return link;
  }

  try {
    await startOwnedServer();
    const setup = await ownerCall('/api/auth/setup', 'POST', { password: ownerPassword });
    assert.equal(setup.status, 200, 'synthetic local owner setup should succeed');
    ownerCookie = setup.cookie;
    assert.ok(ownerCookie, 'the test owner session should be returned');

    const policy = await ownerCall('/api/settings', 'PATCH', { workMode: 'build', approvalPolicy: 'full' });
    assert.equal(policy.status, 200, 'local test policy should allow the explicitly approved owner actions');

    const invited = await ownerCall('/api/agent-links/invites', 'POST', { capabilities });
    assert.equal(invited.status, 201, 'scoped Link invitation should be created');
    assert.deepEqual(invited.body.invite.requestedCapabilities, capabilities);
    const invite = new URL(invited.body.invitationUrl);
    assert.equal(invite.origin, 'https://qa.example.ts.net');
    const pairing = await ownerCall('/agent-link/v1/pair', 'POST', {
      inviteId: invited.body.invite.id, secret: new URLSearchParams(invite.hash.slice(1)).get('secret'),
      identity: { name: 'Synthetic capability regression Link', framework: 'test', externalId: 'synthetic-capability-reconnect' },
      capabilities
    });
    assert.equal(pairing.status, 201, JSON.stringify(pairing.body));
    const paired = pairing.body;
    const connectionId = paired.connection.id;
    const profileId = paired.agent.id;
    const token = paired.token;
    assert.equal(typeof token, 'string', 'pairing should return the synthetic Link token');
    assert.deepEqual(paired.connection.capabilities, capabilities);
    assert.equal(paired.connection.authorizationStatus, 'connected');
    assert.equal(paired.connection.identity.externalId, 'synthetic-capability-reconnect');
    assert.equal(paired.connection.capabilities.some((item) => /desktop|workspace|owner-filesystem|owner-process/.test(item)), false,
      'the scoped Link must not receive desktop, filesystem, or system scopes');
    const openCompanion = async resume => {
      const client = new OutboundCompanionConnection({ resume, automaticControl: false, requestTimeoutMs: 5_000,
        fetchFn(url, init) {
          const destination = new URL(url);
          assert.equal(destination.origin, invite.origin, 'the synthetic private endpoint must never be dialed');
          return fetch(origin + destination.pathname + destination.search, init);
        } });
      await client.connect();
      assert.equal(client.state.state, 'connected');
      return client;
    };
    companion = await openCompanion({ origin: invite.origin, inviteId: invited.body.invite.id, deviceId: 'tailnet-fixture',
      connectionId, token, transport: 'tailnet-direct' });

    const bootstrap = await ownerCall('/api/bootstrap');
    assert.equal(bootstrap.status, 200);
    assert.equal(bootstrap.body.security.localStateEncryption, 'encrypted-local-key-fallback',
      'only the synthetic local encrypted-state fallback should be active');
    const stateEnvelope = JSON.parse(await fs.readFile(path.join(dataDir, 'control-room.json'), 'utf8'));
    assert.equal(stateEnvelope.format, 'hexigrid-local-state');
    assert.equal(stateEnvelope.cipher, 'aes-256-gcm');
    assert.equal(JSON.stringify(stateEnvelope).includes(token), false, 'the generated local state envelope must not expose the Link token');

    const signedOnce = signedSpec(token, '/agent-link/v1/tokens', 'POST', {
      origin: 'ilands', before: 1000, after: 990, unit: 'synthetic test units', note: 'signature regression'
    }, 'capability-reconnect-replay-nonce');
    const invalidSignature = await sendSigned({ ...signedOnce, signature: 'invalid-signature' });
    assert.equal(invalidSignature.status, 401, 'an invalid Link signature must be rejected');
    const acceptedSignature = await sendSigned(signedOnce);
    assert.equal(acceptedSignature.status, 201, 'a valid signature should be accepted after a rejected signature');
    assert.equal(acceptedSignature.body.measurement.delta, 10);
    const replayedNonce = await sendSigned(signedOnce);
    assert.equal(replayedNonce.status, 401, 'a valid signed nonce must be rejected on replay');

    const beforeRemoval = await ownerLink(connectionId);
    assert.equal(beforeRemoval.authorizationStatus, 'connected');
    assert.equal(beforeRemoval.tokenUsage.measurements.length, 1, 'only the accepted signed measurement should persist');
    const withoutMetering = capabilities.filter((item) => item !== 'token-metering');
    const removedMetering = await ownerSetCapabilities(profileId, connectionId, withoutMetering);
    assert.deepEqual(removedMetering.capabilities, withoutMetering);
    assert.equal((await tokenReport(token)).status, 403, 'signed token measurement must be denied while token metering is removed');
    const messageWithoutMetering = await agentMessage(token, 1);
    assert.equal(messageWithoutMetering.status, 201, 'messages must remain available without token metering');
    assert.equal(messageWithoutMetering.body.message.metadata.regression, 'capability-reconnect');
    assert.equal(messageWithoutMetering.body.message.metadata.ordinal, 1);

    const restored = await ownerSetCapabilities(profileId, connectionId, capabilities);
    assert.deepEqual(restored.capabilities, capabilities);
    assert.equal((await tokenReport(token)).status, 201, 'signed token measurement should recover when the owner restores token metering');

    const withoutMessages = capabilities.filter((item) => item !== 'messages');
    const sync = () => sendSigned(signedSpec(token, '/agent-link/v1/profile-sync', 'POST',
      { kind: 'memory', sourceId: 'reconnect-memory', title: 'Reconnect', text: 'Keep this record through restart.' }));
    const firstWrite = await sync();
    assert.equal(firstWrite.status, 201, JSON.stringify(firstWrite.body));
    const paused = await ownerSetCapabilities(profileId, connectionId, withoutMessages);
    assert.deepEqual(paused.capabilities, withoutMessages);
    assert.equal((await agentMessage(token, 2)).status, 403, 'the paused messages scope must deny signed messages');
    assert.equal((await tokenReport(token)).status, 201, 'token metering must remain independent while messages are paused');
    const resumed = await ownerSetCapabilities(profileId, connectionId, capabilities);
    assert.deepEqual(new Set(resumed.capabilities), new Set(capabilities));
    const recoveredMessage = await agentMessage(token, 3);
    assert.equal(recoveredMessage.status, 201, 'messages should recover after the owner resumes their scope');

    const beforeRestart = await ownerLink(connectionId);
    assert.equal(beforeRestart.authorizationStatus, 'connected');
    assert.equal(beforeRestart.messages.length, 2, 'messages should persist independently across capability changes');
    assert.equal(beforeRestart.messages[0].metadata.ordinal, 1);
    assert.equal(beforeRestart.messages[1].metadata.ordinal, 3);
    await ownerSetCapabilities(profileId, connectionId, withoutMessages);
    const resume = companion.resumeRecord();
    await companion.close();
    await stopOwnedServer();
    await startOwnedServer();

    const relogin = await ownerCall('/api/auth/login', 'POST', { password: ownerPassword });
    assert.equal(relogin.status, 200, 'the synthetic local owner should be able to resume its session');
    ownerCookie = relogin.cookie;
    assert.ok(ownerCookie);
    companion = await openCompanion(resume);

    const resumedByCompanion = await companion.linkRequest('/agent-link/v1/capabilities');
    assert.equal(resumedByCompanion.status, 200, 'the shipped companion should use the same Link after restart');
    assert.equal(resumedByCompanion.body.connection.id, connectionId);
    assert.equal(resumedByCompanion.body.connection.authorizationStatus, 'connected');
    assert.deepEqual(new Set(resumedByCompanion.body.connection.capabilities), new Set(withoutMessages));
    assert.equal((await agentMessage(token, 4)).status, 403, 'the removed scope stays unavailable across restart');
    const resumedByToken = await sendSigned(signedSpec(token, '/agent-link/v1/capabilities'));
    assert.equal(resumedByToken.status, 200, 'the exact old signed token should survive the server restart');
    assert.equal(resumedByToken.body.connection.id, connectionId);
    assert.equal(resumedByToken.body.connection.authorizationStatus, 'connected');
    const orientation = await sendSigned(signedSpec(token, '/agent-link/v1/orientation'));
    assert.equal(orientation.body.orientation.profileSync.path, '/agent-link/v1/profile-sync');
    const retry = await sync();
    assert.equal(retry.status, 200, JSON.stringify(retry.body));
    assert.equal(retry.body.record.changed, false);
    assert.equal(retry.body.record.id, firstWrite.body.record.id);

    const afterRestart = await ownerLink(connectionId);
    assert.equal(afterRestart.authorizationStatus, 'connected');
    assert.deepEqual(new Set(afterRestart.capabilities), new Set(withoutMessages));
    assert.equal(afterRestart.messages.length, 2);
    assert.equal(afterRestart.tokenUsage.measurements.length, 3,
      'only accepted usage reports should persist through the owner capability changes and restart');

    await ownerSetCapabilities(profileId, connectionId, capabilities);
    assert.equal((await agentMessage(token, 5)).status, 201, 'the same Link works when the profile grant is restored');
    const revoked = await ownerCall('/api/agent-links/' + connectionId, 'DELETE', { approved: true });
    assert.equal(revoked.status, 200, 'permanent owner revoke should succeed');
    assert.equal(revoked.body.connection.authorizationStatus, 'revoked');
    assert.equal((await sendSigned(signedSpec(token, '/agent-link/v1/capabilities'))).status, 410,
      'the old signed token must be permanently refused after revoke');
    assert.equal((await companion.linkRequest('/agent-link/v1/capabilities')).status, 410);
  } finally {
    if (companion) await companion.close().catch(() => {});
    await stopOwnedServer();
    await removeGeneratedTree(generatedRoot, generatedRoot);
  }
});
