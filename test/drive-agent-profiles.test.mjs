import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { createDriveAgentProfileStore, downloadDriveWorkspaceFile } from '../lib/drive-agent-profiles.mjs';
import { decryptAgentProfileSnapshot, encryptAgentProfileSnapshot, readAgentProfileSync, synchronizeAgentProfiles, writeAgentProfileSync } from '../public/agent-profile-sync.mjs';

const subject = 'fixture-drive-owner';
const passphrase = 'private fixture sync phrase';
const agent = { id: 'agent-fixture', name: 'Fixture agent profile' };

test('Drive keeps concurrent encrypted revisions and safely retries the same upload ID', async () => {
  const sandbox = { window: {}, crypto: globalThis.crypto, TextEncoder, TextDecoder, Uint8Array, atob, btoa };
  vm.runInNewContext(await readFile(new URL('../public/browser-crypto.js', import.meta.url), 'utf8'), sandbox);
  const crypto = sandbox.window.HexiGridBrowserCrypto;
  const files = new Map();
  let lastId = 0;
  let loseResponse = false;
  const store = createDriveAgentProfileStore(async (address, options, allowed) => {
    const url = new URL(address);
    assert.equal(url.origin, 'https://www.googleapis.com');
    if (url.pathname.endsWith('/generateIds')) {
      assert.equal(url.searchParams.get('space'), 'appDataFolder');
      return Response.json({ ids: [`fixture-drive-revision-${++lastId}`] });
    }
    if (options?.method === 'POST') {
      const [, first, second] = options.body.split(/^--[^\r\n]+\r?$/m);
      const data = part => JSON.parse(part.trim().split('\r\n\r\n', 2)[1]);
      const metadata = data(first);
      assert.deepEqual(metadata.parents, ['appDataFolder']);
      assert.doesNotMatch(options.body, /Fixture agent profile|fixture-drive-owner|fixture sync phrase/);
      assert.equal(options.body.includes('plaintext'), false);
      if (files.has(metadata.id)) {
        assert.deepEqual(allowed, [409]);
        return new Response('', { status: 409 });
      }
      files.set(metadata.id, { name: metadata.name, envelope: data(second) });
      if (loseResponse) { loseResponse = false; throw new Error('simulated lost response'); }
      return Response.json({ id: metadata.id });
    }
    if (url.searchParams.get('alt') === 'media') return Response.json(files.get(url.pathname.split('/').at(-1)).envelope);
    assert.equal(url.searchParams.get('spaces'), 'appDataFolder');
    const list = [...files].map(([id, file]) => ({ id, name: file.name }));
    return url.searchParams.has('pageToken') ? Response.json({ files: list.slice(1) }) :
      Response.json({ files: [...list.slice(0, 1), { id: 'fixture-backup-id', name: 'hexigrid-backup-fixture.json' }], nextPageToken: 'fixture-page-2' });
  });
  const base = await store.reserveRevision();
  const encrypt = (revision, parents, agents) => encryptAgentProfileSnapshot({ subject, revision, parents, agents, passphrase }, crypto);
  await store.publishRevision(base, await encrypt(base, [], [agent]));
  const [android, windows] = await Promise.all([store.reserveRevision(), store.reserveRevision()]);
  const [phoneEdit, pcEdit] = await Promise.all([
    encrypt(android, [base], [{ ...agent, personality: 'Curious' }]),
    encrypt(windows, [base], [{ ...agent, instructions: 'Compare alternatives.' }]),
  ]);
  loseResponse = true;
  await assert.rejects(store.publishRevision(android, { ...phoneEdit, plaintext: agent }), /lost response/);
  await Promise.all([store.publishRevision(android, phoneEdit), store.publishRevision(windows, pcEdit)]);
  assert.deepEqual(await store.listRevisions(), [base, android, windows]);
  const open = async revision => decryptAgentProfileSnapshot({ subject, revision, envelope: await store.readRevision(revision), passphrase }, crypto);
  const [phone, pc] = await Promise.all([open(android), open(windows)]);
  assert.deepEqual(phone.parents, [base]);
  assert.deepEqual(pc.parents, [base]);
  assert.equal(phone.profiles[0].personality, 'Curious');
  assert.equal(pc.profiles[0].instructions, 'Compare alternatives.');
  await assert.rejects(store.publishRevision(android, pcEdit), /different agent profile revision/);
  await assert.rejects(store.publishRevision(android, { profiles: [agent] }), /not a supported encrypted/);
  assert.equal(files.size, 3);
});

test('Drive sync does not treat an incomplete file listing as empty', async () => {
  const store = createDriveAgentProfileStore(async () => Response.json({ incompleteSearch: true }));
  await assert.rejects(store.listRevisions(), /incomplete/);
});

test('the Google workspace sync reads only its profile revisions', async () => {
  const drive = createDriveAgentProfileStore(async address => {
    const query = new URL(address).searchParams.get('q');
    assert.match(query, /hexigrid-workspace-agent-profiles-v1-/);
    return Response.json({ files: [
      { id: 'fixture-legacy', name: 'hexigrid-agent-profiles-v1-fixture-legacy.json' },
      { id: 'fixture-managed', name: 'hexigrid-workspace-agent-profiles-v1-fixture-managed.json' },
    ] });
  }, { managed: true });
  assert.deepEqual(await drive.listRevisions(), ['fixture-managed']);
});

test('incremental workspace records use an encrypted resumable Drive upload', async () => {
  const envelope = { format: 'hexigrid-browser-vault', purpose: 'google-workspace-records-v2', ciphertext: 'fixture-encrypted-content' };
  const calls = [];
  const store = createDriveAgentProfileStore(async (address, options) => {
    const url = new URL(address);
    assert.equal(url.origin, 'https://www.googleapis.com');
    assert.equal(url.pathname, '/upload/drive/v3/files');
    calls.push(options.method);
    if (options.method === 'POST') {
      assert.equal(url.searchParams.get('uploadType'), 'resumable');
      assert.deepEqual(JSON.parse(options.body).parents, ['appDataFolder']);
      assert.doesNotMatch(options.body, /fixture-encrypted-content/);
      return new Response(null, { headers: { Location: `${url.origin}${url.pathname}?upload_id=fixture-session` } });
    }
    assert.equal(url.searchParams.get('upload_id'), 'fixture-session');
    assert.deepEqual(JSON.parse(await options.body.text()), envelope);
    return Response.json({ id: 'fixture-record-file' });
  });
  assert.equal(await store.uploadWorkspaceRecords(envelope), 'fixture-record-file');
  assert.deepEqual(calls, ['POST', 'PUT']);
  const wrongHost = createDriveAgentProfileStore(async () => new Response(null, { headers: { Location: 'https://other.example/upload/drive/v3/files?upload_id=invalid' } }));
  await assert.rejects(wrongHost.uploadWorkspaceRecords(envelope), /invalid workspace upload location/);
});

test('Drive accepts the v23 encrypted workspace revision used for paired-link sync', async () => {
  const envelope = { format: 'hexigrid-browser-vault', purpose: 'google-workspace-records-v23',
    iterations: 250_000, ciphertext: 'fixture-encrypted-agent-link-records' };
  const store = createDriveAgentProfileStore(async (_address, options) => options.method === 'POST'
    ? new Response(null, { headers: { Location: 'https://www.googleapis.com/upload/drive/v3/files?upload_id=fixture-v23' } })
    : Response.json({ id: 'fixture-v23-record-file' }));
  assert.equal(await store.uploadWorkspaceRecords(envelope), 'fixture-v23-record-file');
});

test('two Google workspaces converge after offline edits and an ambiguous Drive upload', async () => {
  const sandbox = { window: {}, crypto: globalThis.crypto, TextEncoder, TextDecoder, Uint8Array, atob, btoa };
  vm.runInNewContext(await readFile(new URL('../public/browser-crypto.js', import.meta.url), 'utf8'), sandbox);
  const crypto = sandbox.window.HexiGridBrowserCrypto;
  const revisions = new Map();
  const attempts = [];
  let nextId = 0;
  let capture;
  let loseResponse = false;
  const cloud = {
    listRevisions: async () => {
      const snapshot = [...revisions.keys()];
      if (capture) await capture();
      return snapshot;
    },
    readRevision: async id => revisions.get(id),
    reserveRevision: async () => `fixture-device-revision-${++nextId}`,
    publishRevision: async (id, envelope) => {
      attempts.push(id);
      if (revisions.has(id)) assert.deepEqual(revisions.get(id), envelope);
      revisions.set(id, structuredClone(envelope));
      if (loseResponse) { loseResponse = false; throw new Error('fixture lost connection after upload'); }
    },
  };
  function device(agents) {
    const legacyEnrollment = { subject, version: 'legacy-fixture', checkpoint: { revision: 'stays-local' } };
    let workspace = { agents, agentProfileSync: legacyEnrollment, settings: { workMode: 'converse', approvalPolicy: 'review' } };
    let version = 0;
    const createAgent = () => ({ model: '', grantedCapabilities: [] });
    const read = async () => structuredClone(readAgentProfileSync(workspace, subject, true));
    const local = {
      read,
      write: async request => {
        const next = structuredClone(workspace);
        writeAgentProfileSync(next, { subject, request, createAgent, version: `fixture-local-${++version}`, at: '2026-12-02T00:00:00Z', managed: true });
        assert.deepEqual(next.agentProfileSync, legacyEnrollment);
        workspace = next;
        return read();
      },
    };
    return {
      local, sync: (enable = false, password = passphrase, reviewConflicts) => synchronizeAgentProfiles({ local, cloud, subject,
        passphrase: password, enable, approved: enable || Boolean(reviewConflicts), reviewConflicts }, crypto),
      edit: patch => Object.assign(workspace.agents[0], patch),
      agents: () => workspace.agents,
    };
  }

  const windows = device([{ ...agent, model: 'private-desktop-model', grantedCapabilities: ['messages'] }]);
  const android = device([]);
  assert.equal((await android.sync()).status, 'disabled');
  assert.equal(revisions.size, 0);
  await windows.sync(true);
  await android.sync(true);
  assert.equal(android.agents()[0].id, windows.agents()[0].id);
  assert.equal(android.agents()[0].model, '');
  assert.deepEqual(android.agents()[0].grantedCapabilities, []);

  android.edit({ personality: 'Curious' });
  windows.edit({ instructions: 'Compare alternatives.' });
  let listed = 0;
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  capture = async () => { if (++listed === 2) { capture = null; release(); } await wait; };
  await Promise.all([android.sync(), windows.sync()]);
  assert.equal(revisions.size, 3, 'both devices published children of the same prior revision');
  await android.sync();
  await windows.sync();
  assert.equal(revisions.size, 4, 'a merge revision connects both branches');
  assert.equal(windows.agents()[0].personality, 'Curious');
  assert.equal(android.agents()[0].instructions, 'Compare alternatives.');
  assert.equal(windows.agents()[0].model, 'private-desktop-model');

  loseResponse = true;
  android.edit({ role: 'Planner' });
  await assert.rejects(android.sync(), /lost connection/);
  const interrupted = await android.local.read();
  assert.ok(interrupted.checkpoint.pending);
  const pendingId = interrupted.checkpoint.revision;
  android.edit({ role: 'Reviewer' });
  await assert.rejects(android.sync(false, 'wrong fixture password'), /not correct/);
  assert.equal(attempts.filter(id => id === pendingId).length, 1);
  await android.sync();
  assert.equal(attempts.filter(id => id === pendingId).length, 2, 'the same sealed revision ID was retried');
  assert.equal((await android.local.read()).checkpoint.pending, undefined);
  await windows.sync();
  assert.equal(windows.agents()[0].role, 'Reviewer');

  android.edit({ name: 'Phone edit' });
  windows.edit({ name: 'PC edit' });
  await android.sync();
  const beforeConflict = revisions.size;
  const conflict = await windows.sync();
  assert.equal(conflict.status, 'conflict');
  assert.deepEqual(conflict.conflicts[0].fields, ['name']);
  assert.equal(conflict.conflicts[0].remote.name, 'Phone edit');
  assert.equal(windows.agents()[0].name, 'PC edit');
  assert.equal(revisions.size, beforeConflict);

  const cancel = await windows.sync(false, passphrase, async () => null);
  assert.equal(cancel.status, 'conflict');
  assert.equal(revisions.size, beforeConflict);
  await assert.rejects(windows.sync(false, passphrase, async conflicts => {
    windows.edit({ name: 'New PC edit while reviewing' });
    return new Map([[conflicts[0].id, { name: 'remote' }]]);
  }), { code: 'AGENT_PROFILE_SYNC_STALE' });
  assert.equal(revisions.size, beforeConflict);
  await windows.sync(false, passphrase, async (conflicts, source) => {
    assert.equal(source, 'device');
    return new Map([[conflicts[0].id, { name: 'local' }]]);
  });
  await android.sync();
  assert.equal(android.agents()[0].name, 'New PC edit while reviewing');
  assert.equal(windows.agents()[0].model, 'private-desktop-model');

  android.edit({ name: 'Offline phone version', role: 'Reviewer on phone' });
  windows.edit({ name: 'Offline PC version', personality: 'Direct' });
  listed = 0;
  const secondWait = new Promise(resolve => { release = resolve; });
  capture = async () => { if (++listed === 2) { capture = null; release(); } await secondWait; };
  await Promise.all([android.sync(), windows.sync()]);
  const branches = await windows.sync();
  assert.equal(branches.status, 'conflict');
  assert.deepEqual(new Set([branches.conflicts[0].local.name, branches.conflicts[0].remote.name]), new Set(['Offline phone version', 'Offline PC version']));
  await windows.sync(false, passphrase, async (conflicts, source) => {
    assert.equal(source, 'drive');
    const choice = conflicts[0].local.name === 'Offline phone version' ? 'local' : 'remote';
    return new Map([[conflicts[0].id, { name: choice }]]);
  });
  assert.equal((await android.sync()).status, 'synced');
  assert.equal(windows.agents()[0].name, 'Offline phone version');
  assert.equal(android.agents()[0].personality, 'Direct');
  assert.equal(windows.agents()[0].role, 'Reviewer on phone');
});


test('Android Drive backup download retries only the failed byte range', async () => {
  const body = Buffer.from(JSON.stringify({ encrypted: 'a'.repeat(4 * 1024 * 1024) + 'é' }));
  const calls = [];
  const progress = [];
  let active = 0, peak = 0, interrupted = false;
  const metadata = () => Response.json({ size: String(body.length), version: '7' });
  const request = async (url, options) => {
    if (url.endsWith('?fields=size,version')) {
      calls.push('metadata');
      return metadata();
    }
    const range = options.headers.Range;
    calls.push(range);
    const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(range);
    active++;
    peak = Math.max(peak, active);
    try {
      await Promise.resolve();
      if (Number(start) > 0 && !interrupted) {
        interrupted = true;
        throw new TypeError('The connection closed');
      }
      return new Response(body.subarray(Number(start), Number(end) + 1), { status: 206 });
    } finally { active--; }
  };
  const decoded = await downloadDriveWorkspaceFile(request, 'fixture-android-backup', {
    useRanges: true, onProgress: ({ received, total }) => { assert.equal(total, body.length); progress.push(received); }
  });
  assert.equal(decoded.encrypted.at(-1), 'é');
  assert.equal(peak, 2);
  assert.deepEqual(progress, [0, 4 * 1024 * 1024, body.length]);
  assert.deepEqual(calls, ['metadata', 'bytes=0-4194303', `bytes=4194304-${body.length - 1}`, `bytes=4194304-${body.length - 1}`, 'metadata']);
});

test('invalid Drive range cancels the other in-flight transfer', async () => {
  let cancelled = false;
  const request = async (url, options) => {
    if (url.endsWith('?fields=size,version')) return Response.json({ size: 12 * 1024 * 1024, version: '1' });
    if (options.headers.Range.startsWith('bytes=0-')) return new Response(new Uint8Array(1), { status: 206 });
    assert.match(options.headers.Range, /^bytes=4194304-/);
    return new Promise((_, reject) => options.signal.addEventListener('abort', () => {
      cancelled = true;
      reject(options.signal.reason);
    }, { once: true }));
  };
  await assert.rejects(downloadDriveWorkspaceFile(request, 'fixture-cancelled-download', { useRanges: true }), /incomplete portion/);
  assert.equal(cancelled, true);
});

test('Android Drive backup download rejects a short range and a changed version', async () => {
  const size = 4 * 1024 * 1024 + 2;
  const short = async (url) => url.endsWith('?fields=size,version')
    ? Response.json({ size, version: '1' }) : new Response(new Uint8Array(1), { status: 206 });
  await assert.rejects(downloadDriveWorkspaceFile(short, 'fixture-short-download', { useRanges: true }), /incomplete portion/);
  let version = 0;
  const changed = async (url, options) => {
    if (url.endsWith('?fields=size,version')) return Response.json({ size, version: String(++version) });
    return new Response(new Uint8Array(options.headers.Range.startsWith('bytes=0-') ? size - 2 : 2), { status: 206 });
  };
  await assert.rejects(downloadDriveWorkspaceFile(changed, 'fixture-changed-version', { useRanges: true }), /changed during download/);
});
