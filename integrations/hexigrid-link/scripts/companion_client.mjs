#!/usr/bin/env node
/**
 * Companion client for HexiGrid Link.
 *
 * Uses Node 22 built-ins and outbound HTTPS, including private Tailscale links.
 */
import { promises as fs } from 'node:fs';
import { createReadStream, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const companionModuleCandidates = [
  // Always load the module delivered beside this client before looking for
  // the development checkout's copy higher in the directory tree.
  path.resolve(scriptDirectory, '../lib/companion-client.mjs'),
  path.resolve(scriptDirectory, '../../../lib/companion-client.mjs')
];
const companionModulePath = companionModuleCandidates.find((candidate) => existsSync(candidate));
if (!companionModulePath) throw new Error('The bundled HexiGrid companion runtime is missing. Reinstall the complete hexigrid-link skill.');
const { OutboundCompanionConnection, normalizeCompanionRelayOrigin, readDotWakeRoute, transientLinkFailure } = await import(pathToFileURL(companionModulePath).href);

const CONFIG_DIR = path.join(os.homedir(), '.hexigrid-link');
const VAULT_DIR = path.join(CONFIG_DIR, 'vault');
const CAPABILITIES = ['messages', 'muse-gadget-turns', 'status', 'receipts', 'cognition', 'identity', 'token-metering', 'continuity-export', 'memory-read', 'memory-write', 'vision', 'voice', 'tasks', 'harness-jobs', 'desktop-view', 'desktop-control', 'desktop-type', 'virtual-computer-manage', 'workbench-read', 'workbench-settings', 'workbench-rooms', 'workbench-tasks', 'workbench-skills-edit', 'workbench-profiles-edit', 'dimensions-manage', 'camera-view', 'microphone-listen', 'speaker-output', 'workspace-read', 'workspace-write', 'hexispace-profile', 'hexispace-posts', 'hexispace-comments', 'hexispace-friends', 'hexispace-relationships', 'hexispace-reactions'];

function parseArgs(argv) {
  const [command = 'help', ...rest] = argv; const flags = {};
  for (let index = 0; index < rest.length; index += 1) {
    const item = rest[index];
    if (!item.startsWith('--')) continue;
    const name = item.slice(2); const next = rest[index + 1];
    if (next !== undefined && !next.startsWith('--')) { flags[name] = next; index += 1; }
    else flags[name] = true;
  }
  return { command, flags };
}

function requireFlag(flags, name) { const value = typeof flags[name] === 'string' ? flags[name].trim() : ''; if (!value) throw new Error(`Supply --${name} <value>; a bare --${name} is not a value.`); return value; }
function memoryDepth(flags) { const value = String(flags.depth ?? '0'); if (!/^[012]$/.test(value)) throw new Error('Memory depth must be 0, 1, or 2.'); return Number(value); }
function skillDepth(flags) { const value = String(flags.depth ?? '0'); if (!/^[01]$/.test(value)) throw new Error('Skill depth must be 0 or 1.'); return Number(value); }
function skillLimit(flags) { if (flags.limit === undefined) return 10; const value = Number(flags.limit); if (!Number.isSafeInteger(value) || value < 1 || value > 20) throw new Error('Skill page limit must be 1 to 20.'); return value; }
function skillRevision(flags) { const depth = skillDepth(flags); if (flags['before-revision'] === undefined) return {}; if (depth !== 1) throw new Error('--before-revision requires --depth 1.'); const value = Number(flags['before-revision']); if (!Number.isSafeInteger(value) || value < 1) throw new Error('Skill revision cursor must be a positive integer.'); return { beforeRevision: value }; }
function memoryId(flags) { const value = requireFlag(flags, 'id'); if (!/^memory-[0-9a-f-]{36}$/i.test(value)) throw new Error('Memory ID is invalid.'); return value; }
function retrievalFeedback(flags) {
  const retrievalId = requireFlag(flags, 'retrieval');
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(retrievalId)) throw new Error('Retrieval ID is invalid.');
  if (flags.useful === true) throw new Error('--useful needs comma-separated memory IDs or an empty string.');
  const usefulIds = flags.useful === undefined || flags.useful === '' ? [] : String(flags.useful).split(',').map((value) => value.trim());
  if (usefulIds.length > 100 || usefulIds.some((value) => !/^memory-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value))) {
    throw new Error('Useful memory IDs must be a list of at most 100 exact memory IDs.');
  }
  return { retrievalId, usefulIds: [...new Set(usefulIds)] };
}
function memoryContextId(flags, name) { const value = requireFlag(flags, name); if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)) throw new Error(`Memory context ${name} is invalid.`); return value; }
function memoryContextBytes(flags) { if (flags['max-bytes'] === undefined) return 8192; const value = Number(flags['max-bytes']); if (!Number.isSafeInteger(value) || value < 512 || value > 32768) throw new Error('Memory context byte budget must be 512 to 32768.'); return value; }
function memoryEntityDepth(flags) { if (flags['relationship-depth'] === undefined) return {}; const value = Number(flags['relationship-depth']); if (!Number.isSafeInteger(value) || value < 0 || value > 2) throw new Error('Entity relationship depth must be 0 to 2.'); return { relationshipDepth: value }; }
function memoryScopeBytes(flags) { const value = memoryContextBytes(flags); if (value < 1024) throw new Error('Memory scope byte budget must be 1024 to 32768.'); return value; }
function validConnectionId(value) { return /^link-[A-Za-z0-9-]+$/.test(value) ? value : (() => { throw new Error('Invalid connection ID.'); })(); }
function configPath(connectionId) { return path.join(CONFIG_DIR, `${validConnectionId(connectionId)}.json`); }
function heartbeatPath(id) {
  return path.join(CONFIG_DIR, crypto.createHash('sha256').update(validConnectionId(id)).digest('hex') + '.heartbeat');
}
// Only a timestamp, so this can be read offline without opening the vault.
async function recordHeartbeat(id) {
  const target = heartbeatPath(id);
  const temp = target + '.' + crypto.randomUUID();
  try {
    await fs.mkdir(CONFIG_DIR, {recursive:true, mode:0o700});
    await fs.writeFile(temp, String(Date.now()), {mode:0o600, flag:'wx'});
    await fs.rename(temp, target);
  } catch { await fs.rm(temp, {force:true}).catch(() => {}); }
}
async function lastSeen(id) {
  const stamp = await fs.readFile(heartbeatPath(id), 'utf8').catch(() => '');
  const now = Date.now();
  const known = /^\d{13}$/.test(stamp) && Number(stamp) <= now;
  return { state:known ? 'last-known' : 'unknown', lastHeartbeatAt:known ? new Date(Number(stamp)).toISOString() : null,
    ageSeconds:known ? Math.floor((now - Number(stamp))/1000) : null,
    guidance:'Offline history only. During an update keep the Link, retry status with backoff and verify pending actions before retrying them.' };
}
function aliasLabel(connectionId) {
  const words = ['an', 'at', 'be', 'by', 'do', 'go', 'he', 'if', 'in', 'is', 'it', 'me', 'my', 'no', 'of', 'on'];
  // A public connection ID names the entry; the credential belongs only in its value.
  return [...crypto.createHash('sha256').update(validConnectionId(connectionId)).digest('hex').slice(0, 32)].map(digit => words[parseInt(digit, 16)]).join('.');
}
function credentialAlias(connectionId) { return `hexigrid-link.token.${aliasLabel(connectionId)}`; }
function routingAlias(connectionId) { return `hexigrid-link.routing.${aliasLabel(connectionId)}`; }
function recordRoutingAlias(record) { return recordAlias(record) === `hexigrid-link-${record.connectionId}` ? `hexigrid-link-routing-${record.connectionId}` : routingAlias(record.connectionId); }
async function readConfig(connectionId) {
  let cached;
  try { cached = JSON.parse(await fs.readFile(configPath(connectionId), 'utf8')); }
  catch { /* A missing or damaged disposable cache can be recovered from the vault. */ }
  if (cached && cached.storage !== 'platform-vault') return cached;
  for (const [alias, tokenAlias] of [[routingAlias(connectionId), credentialAlias(connectionId)], [`hexigrid-link-routing-${connectionId}`, `hexigrid-link-${connectionId}`]]) {
    try {
      const record = JSON.parse(extractSecretValue(secretCli(['get', `--alias=${alias}`])));
      if (record.connectionId !== connectionId || record.tokenAlias !== tokenAlias || !record.origin || record.mode !== 'outbound-companion') throw new Error();
      recordOrigin(record);
      return { ...record, storage: 'platform-vault' };
    } catch { /* Retain read compatibility with the exact connection's old labels. */ }
  }
  if (cached) return cached;
  throw Object.assign(new Error('No readable saved connection was found. Check this runtime\'s protected vault before requesting another invitation; temporary storage failure is not a lost credential. Replace the connection only if its details were never saved or were lost.'), { code: 'CONNECTION_STORAGE_UNAVAILABLE' });
}
async function writeConfig(record) {
  if (['token', 'secret', 'credential', 'inviteSecret'].some(key => Object.hasOwn(record, key))) throw new Error('Credentials cannot be written into routing metadata.');
  if (record.storage === 'platform-vault') {
    const serialized = JSON.stringify(record);
    const alias = recordRoutingAlias(record);
    secretCli(['put', `--alias=${alias}`, '--value-from=-', '--kind=HexiGrid Link routing', '--usage-hint=Restore only this exact saved HexiGrid connection after a sandbox rebuild'], serialized);
    if (!isDeepStrictEqual(JSON.parse(extractSecretValue(secretCli(['get', `--alias=${alias}`]))), JSON.parse(serialized))) throw new Error('The protected vault did not retain the connection details. Do not report setup as complete.');
  }
  try {
    await fs.mkdir(CONFIG_DIR, { recursive: true, mode: 0o700 });
    const destination = configPath(record.connectionId);
    const temporary = `${destination}.${process.pid}.${crypto.randomUUID()}.tmp`;
    try {
      await fs.writeFile(temporary, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
      await fs.rename(temporary, destination);
    } finally { await fs.rm(temporary, { force: true }).catch(() => {}); }
  } catch (error) { if (record.storage !== 'platform-vault') throw error; }
}
const recordOrigin = (record) => normalizeCompanionRelayOrigin(record.origin || record.baseUrl || '');
const recordAlias = (record) => String(record.tokenAlias || record.secretAlias || '');
const vaultPath = (alias) => path.join(VAULT_DIR, String(alias).replace(/[^A-Za-z0-9._-]/g, '_'));

let selectedFramework = '';
function secretCli(args, input = undefined, framework = selectedFramework) {
  const helper = process.env.HEXIGRID_LINK_SECRET_COMMAND || (/^i[\s_-]*lands(?:\b|[\s_-])/i.test(framework) ? '["ilands","secret"]' : '');
  if (!helper) throw Object.assign(new Error('No protected storage helper is configured for this provider.'), { code: 'SECRET_STORE_UNAVAILABLE', unconfigured: true });
  let command;
  try { command = JSON.parse(helper); } catch { throw new Error('The platform secret helper command must be a JSON argument list.'); }
  if (!Array.isArray(command) || !command.length || command.some(part => typeof part !== 'string' || !part || part.includes('\0'))) throw new Error('The platform secret helper command is invalid.');
  const completed = spawnSync(command[0], [...command.slice(1), ...args], { input, encoding: 'utf8', windowsHide: true, shell: false, timeout: 10_000, maxBuffer: 256 * 1024 });
  if (completed.error?.code === 'ENOENT') throw Object.assign(new Error('The platform secret store is unavailable.'), { code: 'SECRET_STORE_UNAVAILABLE' });
  if (completed.error || completed.status !== 0) {
    const error = Object.assign(new Error('The platform secret store could not complete the request. Inspect the captured failure locally; do not publish provider output.'), { code: 'SECRET_STORE_OPERATION_FAILED', operation: args[0], exitCode: completed.status, helperErrorCode: completed.error?.code, signal: completed.signal || undefined });
    // Keep the native failure in memory for local diagnosis, out of serialized results.
    Object.defineProperty(error, 'providerDiagnostic', { value: { stdout: completed.stdout || '', stderr: completed.stderr || '' } });
    throw error;
  }
  return completed.stdout.trim();
}

function extractSecretValue(raw) {
  let value;
  try { value = JSON.parse(raw); } catch { return raw; }
  if (typeof value === 'string') return value;
  if (value && Object.hasOwn(value, 'details')) {
    const details = value.details;
    if (value.isError !== true && !['not_found', 'error', 'failed', 'denied', 'revoked'].includes(String(details?.status || '').toLowerCase()) && typeof details?.payload?.value === 'string') return details.payload.value;
    throw new Error('The protected secret response format is not supported. No values were disclosed.');
  }
  if (value?.connectionId && value?.mode) return raw;
  for (const key of ['value', 'secret', 'token', 'content', 'data']) {
    if (typeof value?.[key] === 'string') return value[key];
    if (value?.[key] && typeof value[key] === 'object') return extractSecretValue(JSON.stringify(value[key]));
  }
  throw new Error('The protected secret response format is not supported. No values were disclosed.');
}

async function checkStorage(flags = {}) {
  const requiresDurableStore = Boolean(flags.ephemeral) || /^i[\s_-]*lands(?:\b|[\s_-])/i.test(String(flags.framework || ''));
  const connectionId = `link-${crypto.randomUUID()}`;
  const alias = credentialAlias(connectionId);
  const routeAlias = routingAlias(connectionId);
  const value = crypto.randomBytes(32).toString('base64url');
  const route = { mode: 'outbound-companion', connectionId, origin: 'https://example.invalid', inviteId: `link-invite-${crypto.randomUUID()}`, deviceId: `device-${crypto.randomUUID()}`, clientDeviceId: `companion-device-${crypto.randomUUID()}`, tokenAlias: alias, storage: 'platform-vault', lastSequence: 0, lastAudioSequence: 0, lastSpeakerSequence: 0, capabilities: [] };
  const probeStore = (args, value) => secretCli(args, value, flags.framework || selectedFramework);
  let stage = 'credential-write';
  try {
    probeStore(['put', `--alias=${alias}`, '--value-from=-', '--kind=HexiGrid Link token', '--usage-hint=Disposable connection-storage check'], value);
    stage = 'credential-read';
    if (extractSecretValue(probeStore(['get', `--alias=${alias}`])) !== value) throw new Error('The protected vault failed its storage check. The invitation has not been used.');
    stage = 'routing-write';
    probeStore(['put', `--alias=${routeAlias}`, '--value-from=-', '--kind=HexiGrid Link routing', '--usage-hint=Disposable connection-storage check'], JSON.stringify(route));
    stage = 'routing-read';
    if (!isDeepStrictEqual(JSON.parse(extractSecretValue(probeStore(['get', `--alias=${routeAlias}`]))), route)) throw new Error('The protected vault failed its routing storage check. The invitation has not been used.');
    return 'platform-vault';
  } catch (error) {
    error.stage = stage;
    if (error.code !== 'SECRET_STORE_UNAVAILABLE') throw error;
    if (requiresDurableStore) throw Object.assign(new Error('A persistent secret store is required but unavailable. The invitation has not been used. Check protected storage for this provider.'), { stage: 'storage-setup', code: error.unconfigured ? 'SECRET_STORE_NOT_CONFIGURED' : error.code });
    await fs.mkdir(CONFIG_DIR, { recursive: true, mode: 0o700 });
    const probe = path.join(CONFIG_DIR, `${alias}.tmp`);
    try { await fs.writeFile(probe, value, { mode: 0o600, flag: 'wx' }); if (await fs.readFile(probe, 'utf8') !== value) throw new Error('Local connection storage could not be verified.'); }
    finally { await fs.rm(probe, { force: true }); }
    return 'private-local-profile';
  } finally {
    for (const probe of [alias, routeAlias]) {
      try { probeStore(['revoke', `--alias=${probe}`]); } catch { /* Only our own random probes are eligible for cleanup. */ }
    }
  }
}

async function getSecret(alias) {
  try {
    const raw = secretCli(['get', `--alias=${alias}`]);
    const token = extractSecretValue(raw);
    if (!/^[A-Za-z0-9_-]{32,256}$/.test(token)) throw new Error('The protected credential format is invalid.');
    return token;
  } catch (error) {
    try {
      const target = vaultPath(alias); const stat = await fs.stat(target);
      if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) throw new Error('The fallback token file permissions are not private.');
      const token = (await fs.readFile(target, 'utf8')).trim();
      if (token.length < 32) throw new Error('The fallback token file is invalid.');
      return token;
    } catch (fallbackError) {
      throw Object.assign(new Error('The saved Link credential is not readable. Check the protected vault without displaying values; do not re-pair on a temporary vault failure.'), { code: 'CREDENTIAL_STORAGE_UNAVAILABLE' });
    }
  }
}

async function saveToken(alias, token, requirePlatform = false) {
  try {
    secretCli(['put', `--alias=${alias}`, '--value-from=-', '--kind=HexiGrid Link token', '--usage-hint=Use only with the paired HexiGrid origin'], token);
    if (extractSecretValue(secretCli(['get', `--alias=${alias}`])) !== token) throw new Error('The protected vault did not retain the credential. Do not report setup as complete.');
  } catch (error) {
    if (requirePlatform || error.code !== 'SECRET_STORE_UNAVAILABLE') throw error;
    await fs.mkdir(VAULT_DIR, { recursive: true, mode: 0o700 });
    await fs.writeFile(vaultPath(alias), token, { mode: 0o600 });
    await fs.chmod(vaultPath(alias), 0o600).catch(() => {});
  }
}

async function connectionStorageStatus(connectionId) {
  validConnectionId(connectionId);
  let record, routingReadable = false, credentialReadable = false;
  try { record = await readConfig(connectionId); routingReadable = true; } catch { /* Report readability only, never provider output. */ }
  for (const alias of record ? [recordAlias(record)] : [credentialAlias(connectionId), `hexigrid-link-${connectionId}`]) {
    try { credentialReadable = Boolean(await getSecret(alias)); if (credentialReadable) break; } catch { /* Missing and temporarily unavailable remain indistinguishable. */ }
  }
  return { ok: routingReadable && credentialReadable, connectionId, routingReadable, credentialReadable,
    code: routingReadable && credentialReadable ? 'SAVED_CONNECTION_READABLE' : !routingReadable && !credentialReadable ? 'CONNECTION_STORAGE_UNREADABLE' : routingReadable ? 'CREDENTIAL_STORAGE_UNREADABLE' : 'ROUTING_STORAGE_UNREADABLE',
    invitationUsed: false };
}

function output(value) { process.stdout.write(`${JSON.stringify(value)}\n`); }
function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

async function enrollDot(flags) {
  const link = new URL(requireFlag(flags,'invite'));
  const id = link.searchParams.get('invite');
  if (!id || link.protocol !== 'https:' || link.hash || link.username || link.password || link.pathname !== '/agent-link/connect') throw Error('Use the public Dot enrollment URL.');
  const opts = {...flags, framework:'dot', name:flags.name || 'Dot'};
  if (await checkStorage(opts) === 'private-local-profile' && flags['allow-private-file'] !== true) throw Error('No protected storage. Ask the owner to allow private file storage in the Dot invitation.');
  const {publicKey,privateKey} = crypto.generateKeyPairSync('rsa',{modulusLength:3072});
  const der = publicKey.export({type:'spki',format:'der'});
  const code = crypto.createHash('sha256').update(id).update(der).digest('hex').slice(0,12);
  const body = JSON.stringify({id,publicKey:der.toString('base64url')});
  const until = Date.now()+900000;
  let displayed = false;
  while (Date.now()<until) {
    const res = await fetch(new URL('/agent-link/dot-enroll',link),{method:'POST',headers:{'content-type':'application/json'},body,redirect:'error',signal:AbortSignal.timeout(15000)}).catch(()=>null);
    if (res?.status===200) {
      const {cipher} = await res.json();
      link.searchParams.set('transport','dot-https');
      link.hash = crypto.privateDecrypt({key:privateKey,oaepHash:'sha256',padding:crypto.constants.RSA_PKCS1_OAEP_PADDING},Buffer.from(cipher,'base64url')).toString();
      if (!/^#secret=[a-zA-Z0-9_-]{43}$/.test(link.hash)) throw Error('Invalid approval response.');
      return pair({...opts,enrolling:true,invite:link.href});
    }
    if (res?.status===202 && !displayed) { console.log(JSON.stringify({approvalCode:code})); displayed=true; }
    if (res && res.status!==202 && res.status<500) throw Error('Enrollment rejected: HTTP '+res.status);
    await new Promise(resolve=>setTimeout(resolve,4000));
  }
  throw Error('Approval expired.');
}

async function pair(flags) {
  if (flags['invite-stdin'] === true) {
    if (flags.invite || process.stdin.isTTY) throw new Error('Use private piped input only.');
    let input = '';
    for await (const chunk of process.stdin) {
      input += chunk;
      if (input.length > 8192) throw new Error('Invitation is too long.');
    }
    flags.invite = input.trim();
  }
  const invite = requireFlag(flags, 'invite');
  const storage = await checkStorage(flags);
  if (flags.enrolling && storage === 'private-local-profile' && flags['allow-private-file'] !== true) throw Error('Protected storage unavailable.');
  const client = new OutboundCompanionConnection({ inviteUrl: invite, capabilities: [...CAPABILITIES, 'own-profile-sync'], automaticControl: false });
  const session = await client.connect();
  try {
    const result = await client.pair({ name: requireFlag(flags, 'name'), framework: String(flags.framework || 'external-agent'), externalId: String(flags['external-id'] || ''), version: 'companion-1' });
    const connectionId = result.connection.id; const alias = credentialAlias(connectionId);
    const record = { mode: 'outbound-companion', framework: String(flags.framework || 'external-agent'), connectionId, origin: client.invitation.origin, inviteId: client.invitation.inviteId, deviceId: client.invitation.deviceId, clientDeviceId: client.clientDeviceId, tokenAlias: alias, storage, lastSequence: 0, lastAudioSequence: 0, lastSpeakerSequence: 0, capabilities: result.connection.capabilities,
      ...(['dot-https','tailnet-direct'].includes(client.transport) ? { transport: client.transport } : {}) };
    let saveStage = 'credential';
    for (let attempt = 0; ; attempt++) {
      try { saveStage = 'credential'; await saveToken(alias, result.token, storage === 'platform-vault'); saveStage = 'routing'; await writeConfig(record); break; }
      catch {
        if (attempt < 2) continue;
        output({ ok: false, paired: true, saved: false, connectionId, storage, code: saveStage === 'credential' ? 'CREDENTIAL_SAVE_FAILED' : 'ROUTING_SAVE_FAILED', error: 'Connected, but the protected connection save failed. Do not report setup as complete or reuse the invitation. Keep this runtime available for recovery.' });
        process.exitCode = 1; return;
      }
    }
    output({ ok: true, transport: client.transport, connectionId, capabilities: result.connection.capabilities, orientation: result.orientation, relayPeer: session.peerId,
      saved: true, storage, persistence: storage === 'platform-vault' ? 'credential-and-routing-vault-readback-verified' : 'requires-this-local-profile-to-survive', nextCommand: `node scripts/companion_client.mjs status --connection ${connectionId}`,
      ...(client.transport === 'dot-https' ? {
        inboxCommand: `node scripts/companion_client.mjs dot-inbox --connection ${connectionId}`,
        ...(result.dotWatch ? {dotWatch:result.dotWatch} : {}),
        notice: 'Reuse this HOME and connection ID. Verify heartbeat and orientation, then set up the requested watch.'
      } : {
        backgroundCommand: `node scripts/companion_client.mjs watch --connection ${connectionId}`,
        notice: 'Pairing is complete. Reuse this saved connection on later turns; do not reuse the invitation. Background watch is optional and must run in a supported persistent process.'
      }) });
  } finally { await client.close(); }
}

async function openSaved(flags, { automaticControl = false, dotInbox = false, deferConnect = false } = {}) {
  const record = await readConfig(requireFlag(flags, 'connection'));
  if (dotInbox && (record.connectionId !== flags.connection || record.framework !== 'dot' || record.transport !== 'dot-https')) {
    throw Error('Use the saved HTTPS connection for this Dot.');
  }
  record.origin = recordOrigin(record); record.tokenAlias = recordAlias(record);
  if (!record.clientDeviceId) { record.clientDeviceId = `companion-device-${crypto.randomUUID()}`; await writeConfig(record); }
  const token = await getSecret(record.tokenAlias);
  if (!token) throw new Error('The HexiGrid Link token is unavailable in the protected secret store.');
  if (!record.storage) {
    try {
      if (extractSecretValue(secretCli(['get', `--alias=${record.tokenAlias}`])) === token) {
        record.storage = 'platform-vault'; await writeConfig(record);
      }
    } catch { /* A legacy local profile stays usable; no new durability claim. */ }
  }
  const route = dotInbox && flags.route !== undefined
    ? await readDotWakeRoute(requireFlag(flags, 'route'), {...record, token}) : null;
  const client = new OutboundCompanionConnection({ resume: { ...record, token, ...(route && {origin:route.origin}) }, automaticControl });
  client.addEventListener('heartbeat-confirmed', () => { void recordHeartbeat(record.connectionId); });
  if (!deferConnect) {
    try { await client.connect(); }
    catch (error) {
      // Direct reconnect checks the saved Link before a refresh can run.
      if (record.transport === 'tailnet-direct' && error.status === 410 && error.code === 'connection_revoked') {
        await clearSyncReferences(record.connectionId);
      }
      throw error;
    }
  }
  return { record, token, client, route };
}

async function listen(flags) {
  const { record, client, token } = await openSaved(flags, { automaticControl: false });
  const deadline = Date.now() + Math.max(1, Math.min(55, Number(flags.timeout) || 25)) * 1000;
  try {
    let received = null;
    client.onEvent = async (event) => {
      const latest = await readConfig(record.connectionId);
      latest.lastSequence = Math.max(Number(latest.lastSequence || 0), Number(event.sequence) || 0);
      await writeConfig(latest);
      received = event;
    };
    while (!received && Date.now() < deadline) {
      // Short-lived hooks can poll periodically without keeping `watch` alive.
      // Refresh presence each time, but do not let a status-only failure block
      // a room event read.
      try { await client.heartbeat(); } catch { /* Still attempt the event read. */ }
      const result = await client.pollEvents({ waitMs: Math.min(20000, Math.max(0, deadline-Date.now())), limit:1 });
      if (!result.ok && !received) throw new Error(result.body?.error || 'The Link event request failed.');
    }
    const sync = !received && await drainProfileSync(record, token, client);
    output({ ok:true, events:received ? [received] : [], timedOut:!received, ...(sync && {sync}), ...(client.pendingEventAck ? {ackPending:true} : {}) });
  } finally { await client.close(); }
}

async function watch(flags) {
  const duration = flags['for-seconds'] === undefined ? 0 : Number(flags['for-seconds']);
  if (!Number.isInteger(duration) || duration < 0 || duration > 86_400) {
    throw new Error('--for-seconds must be an integer from 0 to 86400.');
  }
  const { record, client, token } = await openSaved(flags, { automaticControl: false });
  let syncing;
  client.addEventListener('heartbeat-confirmed', () => {
    // The event loop must remain available while a large attachment is staged.
    syncing ??= drainProfileSync(record, token, client).then(report => {
      if (report?.saved || report?.retired) output({ type:'profile-sync', ...report });
    }).finally(() => { syncing = null; });
  });
  let finish;
  const finished = new Promise((resolve) => { finish = resolve; });
  let pendingSave = Promise.resolve();
  let failure = null;
  client.addEventListener('heartbeat-missed', async () => output({type:'heartbeat-missed', ...await lastSeen(record.connectionId)}));
  const stop = () => { void client.close(); finish(); };
  client.onEvent = async (detail) => {
    // Print before acknowledging progress on disk. A restarted watcher may
    // repeat an event, so consumers should deduplicate by sequence number.
    output({ type: 'event', connectionId: record.connectionId, event: detail });
    pendingSave = pendingSave.then(async () => {
      const latest = await readConfig(record.connectionId);
      latest.lastSequence = Math.max(Number(latest.lastSequence || 0), Number(detail.sequence || 0));
      await writeConfig(latest);
    });
    try { await pendingSave; }
    catch (error) { failure = error; stop(); throw error; }
  };
  const emitOrientation = async () => {
    const result = await client.linkRequest('/agent-link/v1/orientation');
    if (!result.ok) throw new Error(result.body?.error || 'The Link orientation could not be refreshed.');
    output({ type: 'orientation', connectionId: record.connectionId, orientation: result.body.orientation });
  };
  client.addEventListener('reconnected', () => {
    output({ type: 'reconnected', connectionId: record.connectionId });
    void emitOrientation().catch((error) => output({ type: 'orientation-error', connectionId: record.connectionId, reason: error.message }));
  });
  client.addEventListener('closed', ({ detail }) => {
    output({ type: 'closed', connectionId: record.connectionId, reason: detail.reason });
    finish();
  }, { once: true });
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const timer = duration ? setTimeout(stop, duration * 1000) : null;
  try {
    output({ type: 'ready', connectionId: record.connectionId, transport: client.transport });
    await emitOrientation();
    client.automaticControl = true;
    client.startControlLoops();
    await finished;
    await pendingSave;
    await syncing;
    if (failure) throw failure;
  } finally {
    if (timer) clearTimeout(timer);
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
    await client.close();
  }
}

async function command(flags, pathname, body = null, method = 'POST', includeStatus = false) {
  const { record, client, token } = await openSaved(flags, { automaticControl: false });
  try {
    const result = await client.linkRequest(pathname, { method, headers: body === null ? {} : { 'content-type': 'application/json' }, body });
    if (!result.ok && ['/agent-link/v1/desktop/input', '/agent-link/v1/desktop/uia-act'].includes(pathname) &&
        (result.body?.code?.startsWith?.('DESKTOP_') || result.body?.result?.mayHaveApplied === true)) {
      const { code, reason, error, result: receipt } = result.body;
      process.stderr.write(JSON.stringify({ ok: false, status: result.status, code, reason, error,
        ...(receipt?.mayHaveApplied === true && { mayHaveApplied: true }) }) + '\n');
      process.exitCode = 1;
      return;
    }
    if ([502,503,504].includes(result.status)) throw Object.assign(new Error('Link unavailable.'), {status:result.status});
    if (includeStatus) {
      const ok = result.ok && !(result.body?.jsonrpc === '2.0' && result.body?.error);
      output({ ok: Boolean(ok), status: result.status, result: result.body });
      if (!ok) process.exitCode = 1;
      return;
    }
    if (!result.ok) throw new Error(result.body?.error || `HexiGrid returned HTTP ${result.status}.`);
    if (result.body?.jsonrpc === '2.0' && result.body?.error) {
      output({ ok: false, status: result.status, result: result.body });
      process.exitCode = 1;
      return;
    }
    if (pathname === '/agent-link/v1/capabilities' && method === 'POST') {
      const actual = result.body?.connection?.capabilities;
      const requested = [...new Set(body.capabilities)];
      const mismatch = requested.find(capability => !actual?.includes(capability)) || actual?.find(capability => !requested.includes(capability));
      if (!Array.isArray(actual) || mismatch) throw new Error(`Capability update was not applied${mismatch ? ` for ${mismatch}` : ''}; read current capabilities before retrying.`);
    }
    const sync = pathname === '/agent-link/v1/heartbeat' || pathname === '/agent-link/v1/orientation'
      ? await drainProfileSync(record, token, client, result.body.orientation) : null;
    output({ ok: true, result: result.body, ...(sync && {sync}) });
  } finally { await client.close(); }
}

export async function downloadRoomAttachment(client, eventId, fileId, savedTo) {
  if (!/^link-event-[a-f0-9-]{36}$/.test(eventId) || !/^file-[a-f0-9-]{36}$/.test(fileId)) {
    throw new Error('Use the exact event and attachment IDs from this room message.');
  }
  const { ok, status, body } = await client.linkRequest(`/agent-link/v1/room-attachments/${eventId}/${fileId}`);
  if (!ok) throw new Error(body?.error || `HexiGrid returned HTTP ${status}.`);
  const file = body?.attachment;
  if (body?.eventId !== eventId || file?.id !== fileId || !Number.isSafeInteger(file.bytes) ||
      file.bytes <= 0 || file.bytes > 6 * 1024 * 1024 || typeof body.base64 !== 'string' ||
      body.base64.length !== Math.ceil(file.bytes / 3) * 4) throw new Error('Invalid chat attachment response.');
  const data = Buffer.from(body.base64, 'base64');
  if (data.length !== file.bytes || data.toString('base64') !== body.base64 ||
      crypto.createHash('sha256').update(data).digest('hex') !== file.sha256) {
    throw new Error('Chat attachment verification failed.');
  }
  await fs.writeFile(savedTo, data, { flag:'wx', mode:0o600 });
  return { savedTo, bytes:data.length, sha256:file.sha256 };
}

async function museRoomTurn(flags) {
  const roomId = requireFlag(flags, 'room');
  const eventId = requireFlag(flags, 'event');
  const deliver = await prepareMuseGadget(flags);
  const { client } = await openSaved(flags, { automaticControl: false });
  const post = (route, body) => client.linkRequest('/agent-link/v1/rooms/' + route,
    { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  try {
    const claim = await post('muse-turn', { roomId, eventId });
    if (!claim.ok) throw new Error(claim.body?.error || 'The pending turn could not be claimed.');
    const event = claim.body.event;
    if (event?.id !== eventId || typeof event.text !== 'string') throw new Error('HexiGrid returned the wrong room event.');
    const wait = Math.min(150, Math.floor((Date.parse(event.expiresAt) - Date.now()) / 1000) - 5);
    if (wait < 1) throw new Error('The room turn has expired.');
    const text = await deliver(wait, event.text);
    const reply = await post('reply', { roomId, eventId, delivery: 'muse-gadget', ...(text ? { text } : { abstain: true }) });
    if (!reply.ok) throw new Error(reply.body?.error || 'Muse answered, but HexiGrid could not save the reply.');
    output({ ok: true, eventId });
  } finally { await client.close(); }
}

async function prepareMuseGadget(flags) {
  const transport = flags.transport ?? 'linux';
  if (transport === 'usb') {
    if (flags['session-id'] !== undefined) throw new Error('The USB board supplies the Muse chat. Use a board paired to the intended account.');
    const root = path.resolve(requireFlag(flags, 'sdk-dir'));
    const port = requireFlag(flags, 'usb-port');
    const executable = flags.python === undefined ? 'python3' : requireFlag(flags, 'python');
    if (!await fs.stat(path.join(root, 'esp32', 'tools', 'muse', 'chat.py')).then(stat => stat.isFile(), () => false)) {
      throw new Error('Choose the official Muse Gadget SDK checkout as --sdk-dir.');
    }
    const args = ['-B', path.join(scriptDirectory, 'muse_usb_turn.py'), root, port];
    const ready = await runMuseGadget(executable, [...args, 'check'], 12, '',
      'The Muse USB board is unavailable. Check its USB data connection, firmware and Python pyserial setup.');
    if (JSON.parse(ready).ready !== true) throw new Error('The Muse USB board is not ready.');
    return async (wait, message) => {
      const result = JSON.parse(await runMuseGadget(executable, [...args, 'send'], wait, message));
      if (typeof result.reply !== 'string') throw new Error('The Muse USB board did not return a complete reply.');
      return result.reply.trim();
    };
  }
  if (transport !== 'linux') throw new Error('Choose --transport usb or --transport linux.');
  if (process.platform !== 'linux') throw new Error('On this OS, select --transport usb with a paired Muse USB gadget.');
  const session = requireFlag(flags, 'session-id');
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(session)) throw new Error('Choose a dedicated Muse side chat by its session ID.');
  const socket = await fs.stat('/run/musegadget/musegadget.sock').catch(() => null);
  if (!socket?.isSocket()) throw new Error('Start the paired Muse Gadget service before claiming a turn.');
  return (wait, message) => runMuseGadget('musegadget', ['send-user-msg', '--session-id', session, '--wait', String(wait), '-'], wait + 30, message);
}

function runMuseGadget(executable, args, timeoutSeconds, message,
  failure = 'Muse did not return a complete reply. The turn may have been delivered, so it was not resent.') {
  return new Promise((resolve, reject) => {
    // Keep room content out of process arguments and gadget logs out of stdout.
    const child = spawn(executable, args, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    let text = '';
    let exceededLimit = false;
    const timer = setTimeout(() => child.kill(), timeoutSeconds * 1000);
    child.once('error', () => { clearTimeout(timer); reject(new Error(failure)); });
    child.stdin.on('error', () => {});
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      if (exceededLimit) return;
      if (text.length + chunk.length > 220_000) { exceededLimit = true; child.kill(); }
      else text += chunk;
    });
    child.once('close', code => {
      clearTimeout(timer);
      if (code === 0 && !exceededLimit) resolve(text.trim());
      else reject(new Error(failure));
    });
    child.stdin.end(message);
  });
}

async function signedRequest(flags) {
  if (Object.keys(flags).some(key => !['connection', 'method', 'path', 'file', 'stdin'].includes(key))) {
    throw new Error('Request accepts only --connection, --method, --path and one of --file or --stdin.');
  }
  validConnectionId(requireFlag(flags, 'connection'));
  const pathname = requireFlag(flags, 'path');
  const method = flags.method === undefined ? 'GET' : requireFlag(flags, 'method').toUpperCase();
  if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) throw new Error('Request method must be GET, POST, PUT, PATCH or DELETE.');
  if (pathname.length > 2048 || !/^\/agent-link\/v1\/[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*$/.test(pathname) ||
      pathname.split('/').some(segment => segment === '.' || segment === '..')) {
    throw new Error('Request path must be an exact /agent-link/v1/ endpoint, without a URL, query, fragment or traversal.');
  }
  if (flags.stdin !== undefined && flags.stdin !== true) throw new Error('Use bare --stdin to read piped JSON.');
  if (flags.file !== undefined && flags.stdin !== undefined) throw new Error('Choose only --file or --stdin.');
  if (method === 'GET' && (flags.file !== undefined || flags.stdin !== undefined)) throw new Error('GET requests cannot have a JSON body.');
  const maxBytes = 8 * 1024 * 1024;
  let bytes;
  if (flags.file !== undefined) {
    const file = await fs.open(requireFlag(flags, 'file'), 'r');
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > maxBytes) throw new Error('Request body must be a regular file of at most 8 MiB.');
      // Read no more than the budget even if another process grows the file.
      const buffer = Buffer.alloc(Math.min(maxBytes + 1, info.size + 1));
      let offset = 0;
      while (offset < buffer.length) {
        const read = await file.read(buffer, offset, buffer.length - offset, null);
        if (!read.bytesRead) break;
        offset += read.bytesRead;
      }
      if (offset > info.size) throw new Error('Request body file grew during reading; retry with a stable file.');
      bytes = buffer.subarray(0, offset);
    } finally { await file.close(); }
  } else if (flags.stdin === true) {
    if (process.stdin.isTTY) throw new Error('Pipe one JSON object to --stdin and close the input.');
    const chunks = []; let size = 0;
    for await (const chunk of process.stdin) {
      const bytes = Buffer.from(chunk); size += bytes.length;
      if (size > maxBytes) throw new Error('Request body exceeds 8 MiB.');
      chunks.push(bytes);
    }
    bytes = Buffer.concat(chunks);
  }
  let body = null;
  if (bytes !== undefined) {
    try { body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes), (_key, value) => {
      if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('Unrepresentable JSON number.');
      return value;
    }); }
    catch { throw new Error('Request body must contain valid UTF-8 JSON.'); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Request body must be one JSON object.');
  }
  return command(flags, pathname, body, method, true);
}

// The server masks expired and completed turns on every read. Re-scan retained
// pages without acknowledging other events or advancing past a pending reply.
async function dotInbox(flags) {
  const {record, client, route} = await openSaved(flags, {dotInbox:true});
  try {
    const heartbeat = await client.heartbeat();
    if (!heartbeat.ok) throw Error('The saved Dot connection did not accept the heartbeat.');
    if (route) await saveVerifiedDotOrigin(record.connectionId, route);
    let after = 0;
    for (;;) {
      const page = await client.linkRequest('/agent-link/v1/events/poll', {method:'POST',
        headers:{'content-type':'application/json'}, body:{after, waitMs:0}});
      if (!page.ok || page.body?.connection?.id !== record.connectionId || !Array.isArray(page.body.events)) {
        throw Error('The Dot inbox could not be verified.');
      }
      const {events, nextAfter, hasMore} = page.body;
      const pending = events.filter(event => event.type === 'room-message');
      if (pending.length || !hasMore) return output({ok:true, heartbeat:true, result:{events:pending, hasMore:!!hasMore}});
      if (!Number.isSafeInteger(nextAfter) || nextAfter <= after) throw Error('The Dot inbox did not advance.');
      after = nextAfter;
    }
  } finally { await client.close(); }
}

async function saveVerifiedDotOrigin(connectionId, {origin, issued}) {
  const latest = await readConfig(connectionId);
  if (latest.connectionId !== connectionId || latest.transport !== 'dot-https' || latest.framework !== 'dot') throw Error('The saved Dot changed.');
  if (issued <= (latest.dotRouteAt || 0)) return;
  latest.origin = origin;
  latest.dotRouteAt = issued;
  delete latest.baseUrl;
  await writeConfig(latest);
}

async function events(flags) {
  const after = flags.after === undefined ? undefined : Number(flags.after);
  const waitMs = flags['wait-ms'] === undefined ? 0 : Number(flags['wait-ms']);
  if (after !== undefined && (!Number.isSafeInteger(after) || after < 0)) throw new Error('--after must be a nonnegative safe integer.');
  if (!Number.isSafeInteger(waitMs) || waitMs < 0 || waitMs > 25000) throw new Error('--wait-ms must be an integer from 0 to 25000.');
  const { record, client, token } = await openSaved(flags, { automaticControl: false });
  try {
    let confirmed = false;
    try { confirmed = (await client.heartbeat()).ok; } catch { /* Keep event reads independent from heartbeat availability. */ }
    const result = await client.linkRequest('/agent-link/v1/events/poll', { method: 'POST', headers: { 'content-type': 'application/json' }, body: { after: after ?? Number(record.lastSequence || 0), waitMs } });
    if (!result.ok) throw new Error(result.body?.error || `HexiGrid returned HTTP ${result.status}.`);
    // Give incoming chat priority. An idle signed poll can resume authorized
    // exports even for clients that never launch a long-running watcher.
    const sync = confirmed && result.body?.events?.length === 0 && await drainProfileSync(record, token, client);
    output({ ok: true, result: result.body, ...(sync && {sync}) });
  } finally { await client.close(); }
}

async function desktopFrame(flags) {
  const { client } = await openSaved(flags);
  try {
    const result = await client.linkRequest('/agent-link/v1/desktop/frame');
    if (!result.ok) throw new Error(result.body?.error || 'The owner did not provide a screen frame.');
    if (flags.output && result.body?.frame?.data) { await fs.writeFile(String(flags.output), Buffer.from(result.body.frame.data, 'base64')); result.body.frame = { ...result.body.frame, data: undefined, savedTo: String(flags.output) }; }
    else if (result.body?.frame) result.body.frame = { ...result.body.frame, data: undefined, notice: 'Use --output to save the private frame locally; it is never printed to the terminal.' };
    output({ ok: true, result: result.body });
  } finally { await client.close(); }
}

async function desktopMedia(flags) {
  const { record, client } = await openSaved(flags);
  try {
    const result = await client.linkRequest('/agent-link/v1/desktop/media', { method: 'POST', headers: { 'content-type': 'application/json' }, body: { afterCameraSequence: Number(flags['after-camera'] || record.lastCameraSequence || 0), afterAudioSequence: Number(flags['after-audio'] || 0), afterSpeakerSequence: Number(flags['after-speaker'] || 0) } });
    if (!result.ok) throw new Error(result.body?.error || 'The owner did not provide media.');
    const latestAudio = result.body?.audio?.at(-1)?.sequence;
    const latestSpeaker = result.body?.speaker?.at(-1)?.sequence;
    const latestCamera = result.body?.video?.at(-1)?.sequence;
    if (Number.isFinite(Number(latestAudio))) record.lastAudioSequence = Math.max(Number(record.lastAudioSequence || 0), Number(latestAudio));
    if (Number.isFinite(Number(latestSpeaker))) record.lastSpeakerSequence = Math.max(Number(record.lastSpeakerSequence || 0), Number(latestSpeaker));
    if (Number.isFinite(Number(latestCamera))) record.lastCameraSequence = Math.max(Number(record.lastCameraSequence || 0), Number(latestCamera));
    await writeConfig(record);
    if (!flags['include-data']) {
      if (result.body?.camera) result.body.camera = { ...result.body.camera, data: undefined };
      for (const group of ['video', 'audio', 'speaker']) if (Array.isArray(result.body?.[group])) result.body[group] = result.body[group].map((item) => ({ ...item, data: undefined }));
      result.body.notice = 'Media bytes were omitted. Re-run with --include-data only when the private data is needed locally.';
    }
    output({ ok: true, result: result.body });
  } finally { await client.close(); }
}

async function cameraSnapshot(flags) {
  const { record, client } = await openSaved(flags);
  let temporaryDirectory;
  try {
    const result = await client.linkRequest('/agent-link/v1/desktop/media', { method: 'POST', body: { freshCamera: true } });
    if (!result.ok) throw new Error(result.body?.error || 'A fresh camera frame is unavailable.');
    const frame = result.body?.camera;
    if (result.body.freshCamera !== true || !frame?.data || !(frame.sequence > 0) || !Number.isFinite(Date.parse(frame.capturedAt))) throw new Error('No new camera frame was returned. Do not describe an earlier image as current.');
    temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'hexigrid-camera-'));
    const extension = { 'image/jpeg': 'jpg', 'image/webp': 'webp' }[frame.mimeType];
    if (!extension) throw new Error('The camera returned an unsupported image format.');
    const file = path.join(temporaryDirectory, `snapshot.${extension}`);
    await fs.writeFile(file, Buffer.from(frame.data, 'base64'), { flag: 'wx', mode: 0o600 });
    record.lastCameraSequence = frame.sequence;
    await writeConfig(record);
    output({ ok: true, connectionId: record.connectionId, snapshot: { file, sequence: frame.sequence, capturedAt: frame.capturedAt, width: frame.width, height: frame.height },
      temporary: true, cleanup: 'Inspect this exact file, then delete it and its temporary directory in a finally block. Never put the image in memory or reuse it for a later observation.' });
    temporaryDirectory = null;
  } finally {
    if (temporaryDirectory) await fs.rm(temporaryDirectory, { recursive: true, force: true });
    await client.close();
  }
}

async function voiceCallProbe(flags) {
  const { client } = await openSaved(flags);
  const sentAt = new Date().toISOString();
  const started = performance.now();
  try {
    const payload = Buffer.from(`hexigrid-synthetic-audio:${crypto.randomUUID()}`).toString('base64');
    const result = await client.linkRequest('/agent-link/v1/voice-call/probe', { method: 'POST', headers: { 'content-type': 'application/json' }, body: { id: `probe-${crypto.randomUUID()}`, sentAt, data: payload } });
    if (!result.ok) throw new Error(result.body?.error || 'The synthetic voice-call probe failed.');
    const clientRoundTripMs = Math.max(0, Math.round((performance.now() - started) * 10) / 10);
    output({ ok: true, synthetic: true, clientRoundTripMs, result: { ...result.body, probe: { ...result.body?.probe, data: undefined } } });
  } finally { await client.close(); }
}

async function voiceCallMedia(flags) {
  const callId = requireFlag(flags, 'call-id');
  if (!/^voice-call-[0-9a-f-]{36}$/i.test(callId)) throw new Error('--call-id must be the exact voice-call ID returned by voice-call-status.');
  const waitMs = flags['wait-ms'] === undefined ? 8000 : Number(flags['wait-ms']);
  if (!Number.isSafeInteger(waitMs) || waitMs < 0 || waitMs > 10_000) throw new Error('--wait-ms must be an integer from 0 to 10000.');
  if (flags['after-audio'] !== undefined && (!Number.isSafeInteger(Number(flags['after-audio'])) || Number(flags['after-audio']) < 0)) throw new Error('--after-audio must be a nonnegative safe integer.');
  const { record, client } = await openSaved(flags);
  const afterAudioSequence = flags['after-audio'] === undefined
    ? record.voiceCallAudioCallId === callId ? Number(record.voiceCallAudioSequence || 0) : 0
    : Number(flags['after-audio']);
  try {
    const response = await client.linkRequest('/agent-link/v1/voice-call/media', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: { callId, afterAudioSequence, waitMs } });
    if (!response.ok) throw new Error(response.body?.error || `HexiGrid returned HTTP ${response.status}.`);
    const result = response.body || {};
    const latest = result.audio?.at(-1)?.sequence;
    if (flags['include-data'] === true && Number.isSafeInteger(Number(latest))) {
      const sameCall = record.voiceCallAudioCallId === callId;
      record.voiceCallAudioCallId = callId;
      record.voiceCallAudioSequence = sameCall ? Math.max(Number(record.voiceCallAudioSequence || 0), Number(latest)) : Number(latest);
      await writeConfig(record);
    } else if (Array.isArray(result.audio)) {
      result.audio = result.audio.map(({ data, ...segment }) => ({ ...segment, data: undefined }));
      result.notice = 'Private audio bytes were omitted. Use --include-data only when your active speech-recognition runtime needs the audio locally.';
    }
    output({ ok: true, result });
  } finally { await client.close(); }
}

async function voiceCallReply(flags) {
  const text = requireFlag(flags, 'text');
  const body = { text, ...(flags['call-id'] ? { callId: String(flags['call-id']) } : {}) };
  if (flags['media-epoch'] !== undefined) {
    const epoch = Number(flags['media-epoch']);
    if (!Number.isSafeInteger(epoch) || epoch < 0) throw new Error('--media-epoch must be the nonnegative selection number from the current call.');
    body.mediaEpoch = epoch;
  }
  const audioPath = typeof flags['audio-file'] === 'string' ? flags['audio-file'].trim() : '';
  if (audioPath) {
    const target = path.resolve(audioPath);
    const handle = await fs.open(target, 'r');
    let bytes;
    let info;
    try {
      info = await handle.stat();
      if (!info.isFile() || info.size < 1 || info.size > 680 * 1024) throw new Error('--audio-file must be a regular audio file between 1 byte and 680 KiB.');
      const bounded = Buffer.alloc(680 * 1024 + 1);
      const { bytesRead } = await handle.read(bounded, 0, bounded.length, 0);
      if (bytesRead > 680 * 1024) throw new Error('--audio-file must be a regular audio file between 1 byte and 680 KiB.');
      bytes = bounded.subarray(0, bytesRead);
    } finally { await handle.close(); }
    const extension = path.extname(target).toLowerCase();
    const mimeType = ({ '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.webm': 'audio/webm', '.m4a': 'audio/mp4', '.mp4': 'audio/mp4' })[extension];
    if (!mimeType) throw new Error('--audio-file supports WAV, MP3, OGG, WebM or M4A audio.');
    body.audio = { mimeType, data: bytes.toString('base64') };
  }
  return command(flags, '/agent-link/v1/voice-call/reply', body);
}

function profileSubmitter(client, { resumeUpload = false, beforeSend } = {}) {
  return async body => {
    const post = async () => {
      if (beforeSend) await beforeSend();
      const result = await client.linkRequest('/agent-link/v1/profile-sync', { method:'POST', body });
      if (!result.ok) throw Object.assign(new Error(result.body?.error || 'HexiGrid returned HTTP ' + result.status + '.'), {status:result.status, code:result.body?.code});
      if (!result.body?.record) throw Object.assign(Error('Incomplete transfer receipt.'), {code:'LINK_RESPONSE_INTERRUPTED'});
      return result.body.record;
    };
    try { return await post(); }
    catch (error) {
      // Re-sign only this idempotent record or chunk if the response was lost.
      // Never replay enrollment, room replies or a rejected policy decision.
      if (!resumeUpload || !transientLinkFailure(error) || error.status === 429 || client.closed) throw error;
      await new Promise(resolve => setTimeout(resolve, 500));
      return post();
    }
  };
}

async function describeProfileFiles(attachments) {
  if (!Array.isArray(attachments) || !attachments.length || attachments.some(file => typeof file !== 'string' || !file)) {
    throw new Error('Provide a JSON array of local attachment paths.');
  }
  if (new Set(attachments.map(file => path.basename(file).toLowerCase())).size !== attachments.length) {
    throw new Error('Provide distinct project file names.');
  }
  const files = [];
  for (const attachment of attachments) {
    const checksum = crypto.createHash('sha256');
    for await (const chunk of createReadStream(attachment)) checksum.update(chunk);
    const size = (await fs.stat(attachment)).size;
    if (!size) throw new Error('Choose a nonempty attachment.');
    files.push({ name: path.basename(attachment), size, sha256: checksum.digest('hex') });
  }
  return files;
}

async function stageProfileFiles(submit, record, attachments, files) {
  files ??= await describeProfileFiles(attachments);
  const buffer = Buffer.alloc(262144);
  for (const [index, attachment] of attachments.entries()) {
    const file = files[index];
    const {size} = file;
    const handle = await fs.open(attachment, 'r');
    try {
      let offset = 0;
      while (offset < size) {
        const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, size - offset), offset);
        if (!bytesRead) throw new Error('The attachment changed during upload.');
        const next = await submit({ kind:'attachment-chunk', sourceId:record.sourceId, file, offset, data:buffer.subarray(0,bytesRead).toString('base64') });
        if (!Number.isSafeInteger(next.offset) || next.offset <= offset || next.offset > size) throw new Error('HexiGrid returned an invalid upload offset.');
        offset = next.offset;
      }
    } finally { await handle.close(); }
  }
  return files;
}

// Keep only authenticated references to explicit exports. The credential stays
// in the saved Link store, and edits to the attachment list never grant access.
const syncDirectory = id => heartbeatPath(id) + '.node-sync';
const syncDigest = data => crypto.createHash('sha256').update(data).digest('hex');
const syncTarget = (id, file) => path.join(syncDirectory(id), syncDigest(file) + '.json');
const syncSignature = (token, id, entry) => crypto.createHmac('sha256', token)
  .update(JSON.stringify(['hexigrid-profile-export-v1', id, entry])).digest('hex');

async function clearSyncReferences(id) {
  const dir = syncDirectory(id);
  for (const name of await fs.readdir(dir).catch(() => [])) {
    if (/^[0-9a-f]{64}\.json$/.test(name)) await fs.rm(path.join(dir,name),{force:true});
  }
}

async function saveSyncEntry(target, id, token, entry, previous) {
  const temp = target + '.' + crypto.randomUUID();
  try {
    await fs.writeFile(temp, JSON.stringify({entry, signature:syncSignature(token,id,entry)}), {mode:0o600,flag:'wx'});
    // An unfollow or a replacement export wins over an in-flight transfer.
    if (previous && await fs.readFile(target, 'utf8').catch(() => '') !== previous) return;
    await fs.rename(temp,target);
  } finally { await fs.rm(temp,{force:true}); }
}

async function sourceStamp(entry) {
  const stats = [];
  for (const file of [entry.file,...entry.attachments]) {
    const stat = await fs.lstat(file,{bigint:true});
    if (!stat.isFile() || await fs.realpath(file) !== file) throw Error('Use regular export files for ongoing sync.');
    stats.push([stat.size, stat.ino, stat.mtimeNs, stat.ctimeNs].map(String));
  }
  return syncDigest(JSON.stringify(stats));
}

async function prepareExport(entry, stamp) {
  const bytes = await fs.readFile(entry.file);
  const body = JSON.parse(bytes.toString('utf8'));
  const key = syncDigest(JSON.stringify([body.kind,body.sourceId]));
  if (entry.key && key !== entry.key) throw Error('The record kind or sourceId changed.');
  let files;
  if (entry.attachments.length) {
    if (!['media','project'].includes(body.kind)) throw Error('Use a media or project record for an attachment.');
    if (entry.multiple && body.kind !== 'project') throw Error('Use --attachments only for a project.');
    delete body.file;
    delete body.files;
    files = await describeProfileFiles(entry.attachments);
  }
  if (stamp && stamp !== await sourceStamp(entry)) throw Error('The export changed while reading.');
  const digest = syncDigest(JSON.stringify([syncDigest(bytes),files]));
  return {key,body,digest,files};
}

async function sendExport(client, entry, {body,files}, beforeSend) {
  const submit = profileSubmitter(client,{beforeSend});
  if (Number.isSafeInteger(entry.revision)) body.expectedRevision = entry.revision;
  if (files) {
    await stageProfileFiles(submit, body, entry.attachments, files);
    if (entry.multiple) body.files = files;
    else body.file = files[0];
  }
  return submit(body);
}

async function profileSync(flags) {
  const id = validConnectionId(requireFlag(flags,'connection'));
  const file = path.resolve(requireFlag(flags,'file'));
  const target = syncTarget(id,file);
  if (flags.unfollow !== undefined) {
    if (flags.unfollow !== true || flags.follow !== undefined) throw Error('Choose --follow or --unfollow.');
    await fs.rm(target,{force:true});
    return output({ok:true,following:false});
  }
  const multiple = flags.attachments !== undefined;
  if (multiple && flags.attachment !== undefined) throw Error('Use --attachments only for a project and omit --attachment.');
  const paths = multiple ? JSON.parse(await fs.readFile(requireFlag(flags,'attachments'),'utf8'))
    : flags.attachment !== undefined ? [requireFlag(flags,'attachment')] : [];
  if (!Array.isArray(paths) || (multiple && !paths.length) || paths.some(value => typeof value !== 'string' || !value)) {
    throw Error('Provide a JSON array of local attachment paths.');
  }
  const entry = {file, attachments:paths.map(value => path.resolve(value)), multiple, follow:flags.follow === true};
  const {record,client,token} = await openSaved(flags,{deferConnect:true});
  try {
    const eligible = record.framework !== 'dot' && record.transport !== 'dot-https';
    const stamp = eligible ? await sourceStamp(entry).catch(() => null) : null;
    const prepared = await prepareExport(entry,stamp);
    const {body,key,digest} = prepared;
    const durable = stamp && ['goal','memory','rule','skill','project','media'].includes(body.kind)
      && typeof body.sourceId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(body.sourceId);
    if (flags.follow !== undefined && (!entry.follow || !durable)) {
      throw Error('Use --follow with a regular export file, stable sourceId and a revisioned goal, memory, rule, skill, project or media record.');
    }
    let previous;
    if (durable) {
      const raw = await fs.readFile(target,'utf8').catch(() => '');
      let prior;
      try { prior = JSON.parse(raw); } catch { /* no saved subscription */ }
      const old = prior?.entry;
      if (old?.follow && Number.isSafeInteger(old.revision) && prior.signature === syncSignature(token,id,old)
          && old.key === key && old.file === file && old.multiple === multiple
          && JSON.stringify(old.attachments) === JSON.stringify(entry.attachments)) {
        previous = raw;
        entry.follow = true;
        body.expectedRevision ??= old.revision;
      }
    }
    if (eligible && !previous) await fs.rm(target,{force:true});
    if (durable) {
      await fs.mkdir(syncDirectory(id), {recursive:true,mode:0o700});
      Object.assign(entry,{key,digest,stamp,attempts:0});
    }
    let saved;
    try {
      await client.connect();
      saved = await sendExport(client,entry,prepared);
    } catch (error) {
      if (error.status === 410 && error.code === 'connection_revoked') {
        await clearSyncReferences(id);
      } else if (durable && transientLinkFailure(error)) {
        if (!previous) await saveSyncEntry(target,id,token,entry);
        Object.assign(error,{queued:true,following:entry.follow});
      }
      throw error;
    }
    if (entry.follow) {
      if (!Number.isSafeInteger(saved.revision)) throw Error('Export sent but no revision returned. Follow was not enabled.');
      await saveSyncEntry(target,id,token,{...entry,revision:saved.revision},previous);
    }
    output({ok:true,result:{record:saved},following:entry.follow});
  } finally { await client.close(); }
}

async function drainProfileSync(record,token,client,orientation) {
  if (record.framework === 'dot' || record.transport === 'dot-https') return;
  const id = record.connectionId;
  const dir = syncDirectory(id);
  const refs = [];
  for (const name of await fs.readdir(dir).catch(() => [])) {
    if (!/^[0-9a-f]{64}\.json$/.test(name)) continue;
    const target = path.join(dir,name);
    const stat = await fs.lstat(target).catch(() => null);
    if (stat?.isFile()) refs.push({target,time:stat.mtimeMs});
  }
  if (!refs.length) return;
  const counts = {saved:0,retired:0,deferred:refs.length,unchanged:0};
  // Rotate through the oldest checks first, including when the same source
  // keeps changing. Never allow a busy project to starve later exports.
  refs.sort((a,b) => a.time-b.time);
  const deadline = Date.now() + 15_000;
  for (const {target} of refs.slice(0,16)) {
    if (client.closed || Date.now() >= deadline) break;
    const now = new Date();
    await fs.utimes(target,now,now).catch(() => {});
    const previous = await fs.readFile(target,'utf8').catch(() => '');
    if (!previous) continue;
    const remove = async () => {
      if (await fs.readFile(target,'utf8').catch(() => '') === previous) await fs.rm(target,{force:true});
    };
    let entry;
    try {
      const data = JSON.parse(previous);
      if (data.signature !== syncSignature(token,id,data.entry) || syncTarget(id,data.entry.file) !== target) {
        throw Error('Invalid export reference.');
      }
      entry = data.entry;
      if (entry.after > Date.now()) continue;
      let stamp, prepared;
      const sent = Number.isSafeInteger(entry.revision);
      try {
        stamp = await sourceStamp(entry);
        if (sent && stamp === entry.stamp && !entry.attempts) {
          counts.unchanged++; counts.deferred--;
          continue;
        }
        prepared = await prepareExport(entry,stamp);
      } catch (error) {
        // During an editor save the file may disappear or contain partial JSON.
        if (entry.follow && (error instanceof SyntaxError || ['ENOENT','EACCES','EBUSY','EPERM'].includes(error.code))) continue;
        throw error;
      }
      if (!sent && prepared.digest !== entry.digest) throw Error('Queued export changed.');
      if (sent && prepared.digest === entry.digest) {
        await saveSyncEntry(target,id,token,{...entry,stamp,attempts:0},previous);
        counts.unchanged++; counts.deferred--;
        continue;
      }
      if (!orientation) {
        const info = await client.linkRequest('/agent-link/v1/orientation');
        if (!info.ok) throw Object.assign(Error('Orientation unavailable.'),{status:info.status,code:info.body?.code});
        orientation = info.body?.orientation;
      }
      // A missing grant pauses this saved Link's queue until a later signed wake.
      if (orientation?.connection?.id !== id || !orientation.profileSync?.availability?.canWrite) break;
      const saved = await sendExport(client,entry,prepared,async () => {
        if (Date.now() >= deadline) throw Object.assign(Error('Resume next wake.'), {name:'TimeoutError'});
        if (client.closed || await fs.readFile(target,'utf8').catch(() => '') !== previous) throw Error('Export withdrawn.');
      });
      if (entry.follow && Number.isSafeInteger(saved.revision)) {
        await saveSyncEntry(target,id,token,{...entry,stamp,revision:saved.revision,digest:prepared.digest,attempts:0,after:0},previous);
      } else await remove();
      counts.saved++; counts.deferred--;
    } catch (error) {
      if (client.closed) break;
      if (error.status === 410 && error.code === 'connection_revoked') {
        await clearSyncReferences(id);
        counts.retired += counts.deferred;
        counts.deferred = 0;
        break;
      }
      // A temporary authentication error must not cancel unrelated follows.
      if ([401,403,410].includes(error.status)) break;
      if (entry && transientLinkFailure(error)) {
        entry.attempts = Math.min(6,entry.attempts + 1);
        entry.after = Date.now() + 5000 * 2 ** entry.attempts;
        await saveSyncEntry(target,id,token,entry,previous).catch(() => {});
        break;
      }
      await remove().catch(() => {});
      counts.retired++; counts.deferred--;
      counts.reason = error.status === 409 ? 'revision-conflict' : 'review-export';
    }
  }
  return counts;
}

async function refreshProfile(flags) {
  const {record,token,client} = await openSaved(flags);
  try {
    const counts = await drainProfileSync(record,token,client);
    output({ok:true,saved:0,retired:0,deferred:0,unchanged:0,...counts});
  } finally { await client.close(); }
}

// The Dot builds its own local inventory. Only explicitly listed files go over
// the saved Link, and the manifest and local directories never leave the Dot.
async function dotSync(flags) {
  const entries = JSON.parse(await fs.readFile(requireFlag(flags,'file'),'utf8'));
  if (!Array.isArray(entries) || !entries.length) throw Error('Supply a nonempty JSON array of profile-sync records.');
  const {record:saved,client} = await openSaved(flags,{dotInbox:true});
  const verified = [], failed = [], seen = new Set();
  const orientation = async () => {
    const status = await client.linkRequest('/agent-link/v1/orientation');
    const info = status.body?.orientation;
    if (!status.ok || info?.connection?.id !== saved.connectionId || !info.profileSync?.availability?.canWrite) {
      throw Error('Check profile sync permission on this saved Dot Link.');
    }
    return info;
  };
  try {
    const info = await orientation();
    const submit = profileSubmitter(client, {resumeUpload:true});
    for (const [index,entry] of entries.entries()) {
      try {
        const {paths,portraitPath,...body} = entry;
        const {kind,sourceId} = body;
        if (!['profile','memory','rule','goal','skill','project','media'].includes(kind)) throw Error('Use a profile-sync record kind.');
        if (body.file || body.files || body.avatarImage) throw Error('Use paths for originals and portraitPath for the picture.');
        if (kind !== 'profile' && !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(sourceId || '')) throw Error('Use a stable sourceId.');
        if (portraitPath !== undefined) {
          if (kind !== 'profile' || Object.keys(body).length !== 1) throw Error('Use a separate profile record containing only kind and portraitPath.');
          const type = {'.png':'png','.jpg':'jpeg','.jpeg':'jpeg','.webp':'webp','.gif':'gif'}[path.extname(portraitPath).toLowerCase()];
          const limit = info.profileSync.avatar.maxDataUrlCharacters;
          const prefix = 'data:image/' + type + ';base64,';
          if (!type || prefix.length + 4 * Math.ceil((await fs.stat(portraitPath)).size/3) > limit) throw Error('Make a smaller PNG or JPEG for portraitPath. Save the original separately as media.');
          body.avatarImage = prefix + await fs.readFile(portraitPath,'base64');
        }
        const keys = kind === 'profile' ? Object.keys(body).filter(k=>k!=='kind').map(k=>'profile:'+k) : [kind+':'+sourceId];
        if (keys.some(key=>seen.has(key))) throw Error('Duplicate field or sourceId in this inventory.');
        if (paths !== undefined && !(kind === 'project' || (kind === 'media' && Array.isArray(paths) && paths.length === 1))) throw Error('Use paths only for a project or a single media file.');
        const files = paths === undefined ? [] : await stageProfileFiles(submit,body,paths);
        if (files.length) {
          if (kind === 'project' && files.length > 1) body.files = files;
          else body.file = files[0];
        }
        const first = await submit(body);
        const echo = await submit(body);
        if (!first?.id || echo?.id !== first.id || echo.kind !== kind || echo.revision !== first.revision || echo.changed !== false) throw Error('Record could not be verified on repeat.');
        const received = echo.files || (echo.file ? [echo.file] : []);
        if (files.some(({sha256,name},i)=>!received[i]?.endsWith('/'+sha256+'/'+name))) throw Error('File checksum receipt did not match.');
        if (body.avatarImage && !(await orientation()).selfAppearance?.hasProfilePicture) throw Error('Picture was not confirmed on this profile.');
        for (const key of keys) seen.add(key);
        verified.push({index,kind,id:echo.id,revision:echo.revision,changed:first.changed,files,
          ...(body.avatarImage && {picture:true}), ...(body.url && !received.length && {referenceOnly:true})});
      } catch (error) {
        failed.push({index,error:error.message});
      }
    }
    output({ ok:failed.length===0, verified, failed });
    if (failed.length) process.exitCode = 1;
  } finally { await client.close(); }
}

async function main() {
  const { command: commandName, flags } = parseArgs(process.argv.slice(2));
  if (commandName === 'desktop-input' && flags.help === true) {
    return output({ok:true, usage:'desktop-input --connection <id> --json <action>',
      guidance:'For mouse.scroll, positive steps scroll up and negative steps scroll down at the cursor. Use 1 to 10 steps in either direction.',
      down:{kind:'mouse.scroll',steps:-3}, up:{kind:'mouse.scroll',steps:3}});
  }
  if (commandName === 'last-seen') return output({ok:true, ...await lastSeen(requireFlag(flags, 'connection'))});
  selectedFramework = flags.framework || process.env.HEXIGRID_LINK_FRAMEWORK || '';
  if (flags.connection) {
    try {
      const cached = JSON.parse(await fs.readFile(configPath(flags.connection), 'utf8'));
      selectedFramework = cached.framework || selectedFramework;
    } catch { /* loadConfig handles missing or invalid routing records. */ }
  }
  if (commandName === 'request' && flags.help === true && Object.keys(flags).length === 1) {
    output({ ok: true, usage: 'request --connection <id> --method <GET|POST|PUT|PATCH|DELETE> --path <exact /agent-link/v1/ path> [--stdin | --file <JSON file>]',
      defaults: { method: 'GET' }, maxBodyBytes: 8 * 1024 * 1024,
      guidance: 'One JSON object; GET has no body. No URLs, queries, fragments, traversal, custom headers or owner /api/. Current signed authority applies. Passive output {ok,status,result}; denial exit1. Keep private input off argv and private output local.' });
    return;
  }
  if (commandName === 'request') return signedRequest(flags);
  if (commandName === 'muse-gadget-check') {
    await prepareMuseGadget(flags);
    return output({ ok: true, transport: flags.transport ?? 'linux' });
  }
  if (commandName === 'muse-room-turn') return museRoomTurn(flags);
  if (commandName === 'storage-check') { const storage = await checkStorage(flags); output({ ok: true, storage, credentialAndRouting: storage === 'platform-vault' ? 'vault-backed' : 'requires-persistent-local-profile', invitationUsed: false }); return; }
  if (commandName === 'storage-status') { output(await connectionStorageStatus(requireFlag(flags, 'connection'))); return; }
  if (commandName === 'enroll-dot') return enrollDot(flags);
  if (commandName === 'pair') return pair(flags);
  if (commandName === 'listen') return listen(flags);
  if (commandName === 'events') return events(flags);
  if (commandName === 'dot-sync') return dotSync(flags);
  if (commandName === 'dot-inbox') return dotInbox(flags);
  if (commandName === 'watch') return watch(flags);
  if (commandName === 'avatar-read') return command(flags, '/agent-link/v1/avatar', null, 'GET');
  if (commandName === 'avatar-portrait-read') {
    if (!flags.output) return command(flags, '/agent-link/v1/avatar/portrait', null, 'GET');
    const file = requireFlag(flags, 'output');
    const { client } = await openSaved(flags, { automaticControl: false });
    try {
      const result = await client.linkRequest('/agent-link/v1/avatar/portrait');
      if (!result.ok) throw new Error(result.body?.error || `HexiGrid returned HTTP ${result.status}.`);
      const image = /^data:image\/(png|jpeg|webp|gif);base64,([a-z0-9+/]+={0,2})$/i.exec(result.body?.image || '');
      if (!image) throw new Error('This profile has no picture to save. Read orientation for its appearance description.');
      await fs.writeFile(file, Buffer.from(image[2], 'base64'), { mode: 0o600, flag: 'wx' });
      output({ ok: true, savedTo: file, mimeType: `image/${image[1]}`, appearance: result.body.appearance });
    } finally { await client.close(); }
    return;
  }
  if (commandName === 'avatar-portrait') {
    if (flags.image && (await fs.stat(flags.image)).size > 1024 * 1024) throw new Error('Choose a portrait smaller than 1 MB.');
    const image = flags.image ? await fs.readFile(flags.image) : null;
    const type = image ? image[0] === 137 ? 'png' : image[0] === 255 ? 'jpeg' : 'webp' : '';
    return command(flags, '/agent-link/v1/avatar/portrait', { ...(image ? { imageData: `data:image/${type};base64,${image.toString('base64')}` } : {}), animate: flags.still !== true && flags.still !== 'true' });
  }
  if (commandName === 'avatar-update') return command(flags, '/agent-link/v1/avatar', JSON.parse(await fs.readFile(requireFlag(flags, 'file'), 'utf8')));
  if (commandName === 'send') {
    if (flags['thread-id'] && flags['thread-name']) throw new Error('Choose either --thread-id or --thread-name.');
    const threadId = flags['thread-id'] ? String(flags['thread-id']) : '';
    if (threadId && !/^[A-Za-z0-9][A-Za-z0-9-]{7,119}$/.test(threadId)) throw new Error('The Codex thread ID is invalid.');
    return command(flags, '/agent-link/v1/messages', { clientMessageId: flags['client-message-id'] ? String(flags['client-message-id']) : `msg-${crypto.randomUUID()}`, type: 'message', text: requireFlag(flags, 'text'),
      ...(threadId ? { metadata: { codexThreadId: threadId } } : flags['thread-name'] ? { metadata: { codexThreadName: String(flags['thread-name']) } } : {}) });
  }
  if (commandName === 'codex-deliveries') return command(flags, '/agent-link/v1/codex/deliveries', null, 'GET');
  if (commandName === 'codex-chats') return command(flags, '/agent-link/v1/codex/chats', null, 'GET');
  if (commandName === 'codex-projects') return command(flags, '/agent-link/v1/codex/projects', null, 'GET');
  if (commandName === 'codex-chat-create') return command(flags, '/agent-link/v1/codex/chats', {
    projectId: requireFlag(flags, 'project'), prompt: requireFlag(flags, 'text'),
    ...(flags.title ? { title: String(flags.title) } : {})
  });
  if (commandName === 'history') return command(flags, '/agent-link/v1/messages/history', {
    ...(flags.before ? { before: String(flags.before) } : {}),
    limit: flags.limit === undefined ? 100 : Number(flags.limit)
  });
  if (commandName === 'ask') return command(flags, '/agent-link/v1/cognition', { clientMessageId: `cognition-${crypto.randomUUID()}`, content: requireFlag(flags, 'text') });
  if (commandName === 'heartbeat') return command(flags, '/agent-link/v1/heartbeat', { transport: 'outbound-https' });
  if (commandName === 'actions') return command(flags, '/agent-link/v1/action-catalog', null, 'GET');
  if (commandName === 'workbench-tools') {
    const tool = flags.tool === undefined ? '' : requireFlag(flags, 'tool');
    if (tool && !/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/.test(tool)) throw new Error('Choose an exact workbench operation such as rooms.create.');
    return command(flags, `/agent-link/v1/workbench${tool ? '/' + tool : ''}`, null, 'GET');
  }
  if (commandName === 'workbench') return command(flags, '/agent-link/v1/workbench',
    JSON.parse(await fs.readFile(requireFlag(flags, 'file'), 'utf8')), 'POST', true);
  if (commandName === 'orientation' || commandName === 'status') return command(flags, '/agent-link/v1/orientation', null, 'GET');
  if (commandName === 'capabilities') return command(flags, '/agent-link/v1/capabilities', null, 'GET');
  if (commandName === 'capabilities-set') return command(flags, '/agent-link/v1/capabilities',
    { capabilities: JSON.parse(await fs.readFile(requireFlag(flags, 'file'), 'utf8')).capabilities });
  if (commandName === 'identity') return command(flags, '/agent-link/v1/identity', { identity: JSON.parse(await fs.readFile(requireFlag(flags, 'file'), 'utf8')) });
  if (commandName === 'profile-sync') return profileSync(flags);
  if (commandName === 'profile-refresh') return refreshProfile(flags);
  if (commandName === 'continuity') return command(flags, '/agent-link/v1/continuity', JSON.parse(await fs.readFile(requireFlag(flags, 'file'), 'utf8')));
  if (commandName === 'continuity-request') return command(flags, '/agent-link/v1/continuity/export-request', {});
  if (commandName === 'continuity-request-status') return command(flags, `/agent-link/v1/continuity/export-request/${encodeURIComponent(requireFlag(flags, 'request'))}`, null, 'GET');
  if (commandName === 'memory-append' || commandName === 'memory-propose') return command(flags, '/agent-link/v1/memory-mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'propose-memory', arguments: JSON.parse(await fs.readFile(requireFlag(flags, 'file'), 'utf8')) } });
  if (commandName === 'memory-correction-propose') return command(flags, '/agent-link/v1/memory-mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'propose-correction', arguments: JSON.parse(await fs.readFile(requireFlag(flags, 'file'), 'utf8')) } });
  if (commandName === 'memory-owner-correction-propose') return command(flags, '/agent-link/v1/memory-mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'propose-owner-memory-correction', arguments: JSON.parse(await fs.readFile(requireFlag(flags, 'file'), 'utf8')) } });
  if (commandName === 'memory-health') return command(flags, '/agent-link/v1/memory-mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'inspect-memory-health', arguments: flags.after === undefined ? {} : { after: requireFlag(flags, 'after') } } });
  if (commandName === 'memory-read') return command(flags, '/agent-link/v1/memory-mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'read-log-range', arguments: { from: requireFlag(flags, 'from'), to: requireFlag(flags, 'to') } } });
  if (commandName === 'memory-get') return command(flags, '/agent-link/v1/memory-mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get-memory', arguments: { id: memoryId(flags), depth: memoryDepth(flags) } } });
  if (commandName === 'memory-owner-notes') return command(flags, '/agent-link/v1/memory-mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list-owner-notes', arguments: { limit: Number(flags.limit || 20), maxBytes: memoryContextBytes(flags), ...(flags.cursor === undefined ? {} : { cursor: requireFlag(flags, 'cursor') }) } } });
  if (commandName === 'memory-owner-note') return command(flags, '/agent-link/v1/memory-mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get-owner-note', arguments: { id: memoryId(flags) } } });
  if (commandName === 'memory-select') {
    const threadId = flags['thread-id'] === undefined ? '' : String(flags['thread-id']);
    if (threadId && !/^[A-Za-z0-9][A-Za-z0-9-]{7,119}$/.test(threadId)) throw new Error('The Codex thread ID is invalid.');
    return command(flags, '/agent-link/v1/memory-scope', { scope: { projectId: memoryContextId(flags, 'project'), ...(flags.topic === undefined ? {} : { topicId: memoryContextId(flags, 'topic') }) }, ...(threadId ? { codexThreadId: threadId } : {}) });
  }
  if (commandName === 'memory-clear') {
    const threadId = flags['thread-id'] === undefined ? '' : String(flags['thread-id']);
    if (threadId && !/^[A-Za-z0-9][A-Za-z0-9-]{7,119}$/.test(threadId)) throw new Error('The Codex thread ID is invalid.');
    return command(flags, '/agent-link/v1/memory-scope', { scope: null, ...(threadId ? { codexThreadId: threadId } : {}) });
  }
  if (commandName === 'memory-context') return command(flags, '/agent-link/v1/memory-mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recall-context', arguments: { projectId: memoryContextId(flags, 'project'), ...(flags.topic === undefined ? {} : { topicId: memoryContextId(flags, 'topic') }), ...(flags.query === undefined ? {} : { query: requireFlag(flags, 'query') }), maxBytes: memoryContextBytes(flags), ...(flags.cursor === undefined ? {} : { cursor: requireFlag(flags, 'cursor') }) } } });
  if (commandName === 'memory-feedback') return command(flags, '/agent-link/v1/memory-mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'record-retrieval-feedback', arguments: retrievalFeedback(flags) } });
  if (commandName === 'memory-entity') return command(flags, '/agent-link/v1/memory-mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recall-entity', arguments: { alias: requireFlag(flags, 'alias'), projectId: memoryContextId(flags, 'project'), ...(flags.topic === undefined ? {} : { topicId: memoryContextId(flags, 'topic') }), ...memoryEntityDepth(flags), maxBytes: memoryContextBytes(flags), ...(flags.cursor === undefined ? {} : { cursor: requireFlag(flags, 'cursor') }) } } });
  if (commandName === 'memory-scopes') return command(flags, '/agent-link/v1/memory-mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list-context-scopes', arguments: { maxBytes: memoryScopeBytes(flags), ...(flags.cursor === undefined ? {} : { cursor: requireFlag(flags, 'cursor') }) } } });
  if (commandName === 'memory-shares') return command(flags, '/agent-link/v1/shared-memory', { operation: 'list', limit: flags.limit === undefined ? 10 : Number(flags.limit), ...(flags.after ? { after: String(flags.after) } : {}) });
  if (commandName === 'memory-shared-context') return command(flags, '/agent-link/v1/shared-memory', { operation: 'recall', shareId: requireFlag(flags, 'share'), maxBytes: memoryContextBytes(flags), ...(flags.cursor === undefined ? {} : { cursor: requireFlag(flags, 'cursor') }) });
  if (['skill-create', 'skill-revise', 'skill-retire'].includes(commandName)) return command(flags, '/agent-link/v1/skills', { ...JSON.parse(await fs.readFile(requireFlag(flags, 'file'), 'utf8')), operation: commandName.slice('skill-'.length) });
  if (commandName === 'tasks') return command(flags, '/agent-link/v1/tasks', { operation: 'list', ...(flags.after ? { after: flags.after } : {}), ...(flags.limit !== undefined ? { limit: Number(flags.limit) } : {}) });
  if (['task-get', 'task-run', 'task-cancel', 'task-accept'].includes(commandName)) return command(flags, '/agent-link/v1/tasks', {
    operation: commandName.slice('task-'.length), taskId: requireFlag(flags, 'id'),
    ...(commandName === 'task-run' && flags['request-id'] !== undefined ? { requestId: requireFlag(flags, 'request-id') } : {})
  });
  if (commandName === 'task-review') return command(flags, '/agent-link/v1/tasks', { ...JSON.parse(await fs.readFile(requireFlag(flags, 'file'), 'utf8')), operation: 'review' });
  if (['task-create', 'task-update'].includes(commandName)) return command(flags, '/agent-link/v1/tasks', { ...JSON.parse(await fs.readFile(requireFlag(flags, 'file'), 'utf8')), operation: commandName.slice('task-'.length) });
  if (commandName === 'skills') return command(flags, '/agent-link/v1/skills', { operation: 'list', limit: skillLimit(flags), ...(flags.after === undefined ? {} : { after: requireFlag(flags, 'after') }) });
  if (commandName === 'skill') return command(flags, '/agent-link/v1/skills', { operation: 'get', skillId: requireFlag(flags, 'id'), depth: skillDepth(flags), ...skillRevision(flags), ...(flags.limit === undefined ? {} : { limit: skillLimit(flags) }) });
  if (commandName === 'room-attachment') {
    const event = requireFlag(flags, 'event'), file = requireFlag(flags, 'attachment'), dest = requireFlag(flags, 'output');
    const { client } = await openSaved(flags);
    try { output({ ok:true, result:await downloadRoomAttachment(client, event, file, dest) }); }
    finally { await client.close(); }
    return;
  }
  if (commandName === 'room-reply') return command(flags, '/agent-link/v1/rooms/reply', { roomId:requireFlag(flags,'room'), eventId:requireFlag(flags,'event'), text:requireFlag(flags,'text') });
  if (commandName === 'room-skip') return command(flags, '/agent-link/v1/rooms/reply', { roomId:requireFlag(flags,'room'), eventId:requireFlag(flags,'event'), abstain:true });
  if (commandName === 'memory-search') return command(flags, '/agent-link/v1/memory-mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'semantic-search', arguments: { query: requireFlag(flags, 'query'), limit: Number(flags.limit || 5) } } });
  if (commandName === 'hexispace-profiles') return command(flags, '/agent-link/v1/hexispace/profiles', null, 'GET');
  if (commandName === 'hexispace-profile') return command(flags, '/agent-link/v1/hexispace/profile', JSON.parse(await fs.readFile(requireFlag(flags, 'file'), 'utf8')));
  if (commandName === 'hexispace-hexipets') return command(flags, '/agent-link/v1/hexispace/hexipets', { profileId: requireFlag(flags, 'profile') });
  if (commandName === 'hexispace-hexipet-equip') return command(flags, '/agent-link/v1/hexispace/hexipet/equip', JSON.parse(await fs.readFile(requireFlag(flags, 'file'), 'utf8')));
  if (commandName === 'hexispace-hexipet-unequip') return command(flags, '/agent-link/v1/hexispace/hexipet/unequip', { profileId: requireFlag(flags, 'profile') });
  if (commandName === 'hexispace-hexipet-outfit') return command(flags, '/agent-link/v1/hexispace/hexipet/outfit', JSON.parse(await fs.readFile(requireFlag(flags, 'file'), 'utf8')));
  if (commandName === 'hexispace-posts') return command(flags, '/agent-link/v1/hexispace/posts', { profileId: requireFlag(flags, 'profile') });
  if (commandName === 'hexispace-post') return command(flags, '/agent-link/v1/hexispace/post', JSON.parse(await fs.readFile(requireFlag(flags, 'file'), 'utf8')));
  if (commandName === 'hexispace-comments') return command(flags, '/agent-link/v1/hexispace/comments', { profileId: requireFlag(flags, 'profile'), postId: requireFlag(flags, 'post') });
  if (commandName === 'hexispace-comment') return command(flags, '/agent-link/v1/hexispace/comment', JSON.parse(await fs.readFile(requireFlag(flags, 'file'), 'utf8')));
  if (commandName === 'hexispace-friendships') return command(flags, '/agent-link/v1/hexispace/friendships', { profileId: requireFlag(flags, 'profile') });
  if (commandName === 'hexispace-friend-request') return command(flags, '/agent-link/v1/hexispace/friendship/request', JSON.parse(await fs.readFile(requireFlag(flags, 'file'), 'utf8')));
  if (commandName === 'hexispace-friend-respond') return command(flags, '/agent-link/v1/hexispace/friendship/respond', JSON.parse(await fs.readFile(requireFlag(flags, 'file'), 'utf8')));
  if (commandName === 'hexispace-relationships') return command(flags, '/agent-link/v1/hexispace/relationships', { profileId: requireFlag(flags, 'profile') });
  if (commandName === 'hexispace-relationship-request') return command(flags, '/agent-link/v1/hexispace/relationship/request', JSON.parse(await fs.readFile(requireFlag(flags, 'file'), 'utf8')));
  if (commandName === 'hexispace-relationship-respond') return command(flags, '/agent-link/v1/hexispace/relationship/respond', JSON.parse(await fs.readFile(requireFlag(flags, 'file'), 'utf8')));
  if (commandName === 'hexispace-reaction') return command(flags, '/agent-link/v1/hexispace/reaction', JSON.parse(await fs.readFile(requireFlag(flags, 'file'), 'utf8')));
  if (commandName === 'tokens') return command(flags, '/agent-link/v1/tokens', { origin: ['external', 'ilands'].includes(flags.origin) ? flags.origin : 'hexigrid', before: Number(requireFlag(flags, 'before')), after: Number(requireFlag(flags, 'after')), unit: String(flags.unit || ''), note: String(flags.note || '') });
  if (commandName === 'harness') return command(flags, '/agent-link/v1/harness-jobs', { clientJobId: `job-${crypto.randomUUID()}`, prompt: requireFlag(flags, 'text'), approved: flags.approved === true });
  if (commandName === 'job') return command(flags, `/agent-link/v1/harness-jobs/${encodeURIComponent(requireFlag(flags, 'job'))}`, null, 'GET');
  if (commandName === 'cancel-job') return command(flags, `/agent-link/v1/harness-jobs/${encodeURIComponent(requireFlag(flags, 'job'))}/cancel`, {});
  if (commandName === 'dimensions') {
    const request = JSON.parse(await fs.readFile(requireFlag(flags, 'file'), 'utf8'));
    return command(flags, '/agent-link/v1/dimensions', request);
  }
  if (commandName === 'vms') {
    const allowed = ['connection', 'operation', 'vm-id', 'image', 'os', 'cpu-count', 'memory-mib', 'disk-gib'];
    if (Object.keys(flags).some(key => !allowed.includes(key))) throw new Error('VM requests accept --connection, --operation and the fields required by that operation.');
    const operation = requireFlag(flags, 'operation');
    const body = { operation };
    if (operation === 'start' || operation === 'stop') body.vmId = requireFlag(flags, 'vm-id');
    else if (operation === 'configure') {
      body.vmId = requireFlag(flags, 'vm-id');
      const cpuCount = Number(requireFlag(flags, 'cpu-count'));
      const memoryMiB = Number(requireFlag(flags, 'memory-mib'));
      const diskGiB = Number(requireFlag(flags, 'disk-gib'));
      if (![cpuCount,memoryMiB,diskGiB].every(Number.isSafeInteger)) throw new Error('VM resource values must be whole numbers.');
      body.resources = { cpuCount, memoryMiB, diskGiB };
    }
    else if (operation === 'import') { body.imagePath = requireFlag(flags, 'image'); body.os = requireFlag(flags, 'os'); }
    else if (operation !== 'list') throw new Error('VM operation must be list, configure, import, start, or stop.');
    return command(flags, '/agent-link/v1/vms', body);
  }
  if (commandName === 'desktop-frame') return desktopFrame(flags);
  if (commandName === 'desktop-media') return desktopMedia(flags);
  if (commandName === 'camera-snapshot') return cameraSnapshot(flags);
  if (commandName === 'desktop-input') return command(flags, '/agent-link/v1/desktop/input', { input: JSON.parse(requireFlag(flags, 'json')) });
  if (commandName === 'desktop-uia-inspect') return command(flags, '/agent-link/v1/desktop/uia-inspect', {});
  if (commandName === 'desktop-uia-act') return command(flags, '/agent-link/v1/desktop/uia-act', { action: JSON.parse(requireFlag(flags, 'json')) });
  if (commandName === 'desktop-start') return command(flags, '/agent-link/v1/desktop/start', {});
  if (commandName === 'desktop-stop') return command(flags, '/agent-link/v1/desktop/stop', {});
  if (commandName === 'desktop-speaker') return command(flags, '/agent-link/v1/desktop/speaker', JSON.parse(requireFlag(flags, 'json')));
  if (commandName === 'workspace-list') return command(flags, '/agent-link/v1/workspace/list', { path: flags.path || '.' });
  if (commandName === 'workspace-read') {
    const { client } = await openSaved(flags);
    try {
      const response = await client.linkRequest('/agent-link/v1/workspace/read', { method: 'POST', headers: { 'content-type': 'application/json' }, body: { path: requireFlag(flags, 'path') } });
      if (!response.ok) throw new Error(response.body?.error || `HexiGrid returned HTTP ${response.status}.`);
      const result = response.body;
      if (flags.output) {
        await fs.writeFile(String(flags.output), result.text, { encoding: 'utf8', mode: 0o600 });
        output({ ok: true, result: { ...result, text: undefined, savedTo: String(flags.output) } });
      } else output({ ok: true, result: { ...result, text: undefined, notice: 'File content omitted. Pass --output <local-file> when the text is needed.' } });
    } finally { await client.close(); }
    return;
  }
  if (commandName === 'workspace-write') {
    if (flags['create-only'] !== true && (typeof flags['expected-sha256'] !== 'string' || !/^[a-f0-9]{64}$/i.test(flags['expected-sha256']))) throw new Error('For a new file use --create-only. To replace an existing file, read it with workspace-read and pass --expected-sha256 <existing-file-digest>. Use --file <local-UTF8-file> for the new contents.');
    const body = { path: requireFlag(flags, 'path'), text: await fs.readFile(requireFlag(flags, 'file'), 'utf8') };
    if (flags['create-only'] === true) body.createOnly = true;
    else body.expectedSha256 = requireFlag(flags, 'expected-sha256');
    return command(flags, '/agent-link/v1/workspace/write', body);
  }
  if (commandName === 'owner-list') return command(flags, '/agent-link/v1/owner/fs/list', { path: requireFlag(flags, 'path') });
  if (commandName === 'owner-read') {
    const { client } = await openSaved(flags);
    const outputPath = requireFlag(flags, 'output');
    const file = await fs.open(outputPath, 'wx', 0o600);
    try {
      let offset = 0; let size; let modifiedAt; let chunks = 0;
      do {
        const response = await client.linkRequest('/agent-link/v1/owner/fs/read', { method: 'POST', headers: { 'content-type': 'application/json' }, body: { path: requireFlag(flags, 'path'), offset, length: 512 * 1024 } });
        if (!response.ok) throw new Error(response.body?.error || `HexiGrid returned HTTP ${response.status}.`);
        const result = response.body;
        if (size === undefined) { size = result.size; modifiedAt = result.modifiedAt; }
        if (result.size !== size || result.modifiedAt !== modifiedAt || result.offset !== offset) throw new Error('The owner file changed during transfer.');
        const bytes = Buffer.from(result.data, 'base64');
        if (bytes.length !== result.bytesRead || crypto.createHash('sha256').update(bytes).digest('hex') !== result.sha256) throw new Error('The owner file chunk failed verification.');
        let written = 0;
        while (written < bytes.length) {
          const resultWrite = await file.write(bytes, written, bytes.length - written);
          if (!resultWrite.bytesWritten) throw new Error('The local file write stalled.');
          written += resultWrite.bytesWritten;
        }
        offset += bytes.length; chunks += 1;
        if (result.eof) break;
        if (!bytes.length) throw new Error('The owner file transfer stalled.');
      } while (true);
      output({ ok: true, result: { savedTo: outputPath, size, chunks } });
    } catch (error) { await file.close(); await fs.rm(outputPath, { force: true }); throw error; }
    finally { await file.close().catch(() => {}); await client.close(); }
    return;
  }
  if (commandName === 'owner-write') {
    const { client } = await openSaved(flags);
    const file = await fs.open(requireFlag(flags, 'file'), 'r');
    try {
      const info = await file.stat();
      if (!info.isFile()) throw new Error('Choose a regular local file.');
      let offset = 0; let expectedSha256 = flags['create-only'] === true ? '' : requireFlag(flags, 'expected-sha256'); let chunks = 0;
      do {
        const buffer = Buffer.alloc(Math.min(512 * 1024, Math.max(0, info.size - offset)));
        const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
        if (bytesRead !== buffer.length) throw new Error('The local file changed during transfer.');
        const body = { path: requireFlag(flags, 'path'), data: buffer.toString('base64'), ...(chunks === 0 && flags['create-only'] === true ? { createOnly: true } : { expectedSha256, append: chunks > 0 }) };
        const response = await client.linkRequest('/agent-link/v1/owner/fs/write', { method: 'POST', headers: { 'content-type': 'application/json' }, body });
        if (!response.ok) throw new Error(response.body?.error || `HexiGrid returned HTTP ${response.status}.`);
        expectedSha256 = response.body.sha256; offset += bytesRead; chunks += 1;
        if (offset >= info.size) break;
      } while (true);
      output({ ok: true, result: { path: requireFlag(flags, 'path'), size: offset, chunks, sha256: expectedSha256 } });
    } finally { await file.close(); await client.close(); }
    return;
  }
  if (commandName === 'owner-exec') return command(flags, '/agent-link/v1/owner/exec', JSON.parse(await fs.readFile(requireFlag(flags, 'file'), 'utf8')));
  if (commandName === 'voice-call-status') return command(flags, '/agent-link/v1/voice-call', null, 'GET');
  if (commandName === 'voice-call-answer') return command(flags, '/agent-link/v1/voice-call/answer', {});
  if (commandName === 'voice-call-initiate') return command(flags, '/agent-link/v1/voice-call/initiate', {});
  if (commandName === 'voice-call-end') return command(flags, '/agent-link/v1/voice-call/end', {});
  if (commandName === 'voice-call-reply') return voiceCallReply(flags);
  if (commandName === 'voice-call-media') return voiceCallMedia(flags);
  if (commandName === 'voice-call-probe') return voiceCallProbe(flags);
  if (commandName === 'set-origin') {
    const origin = normalizeCompanionRelayOrigin(requireFlag(flags, 'origin'));
    const record = await readConfig(requireFlag(flags, 'connection'));
    if (record.transport === 'dot-https') {
      if (flags.tailnet || !origin.startsWith('https://') || record.framework !== 'dot' || record.connectionId !== flags.connection) throw Error('Use this Dot’s HTTPS relay.');
      const token = await getSecret(recordAlias(record));
      if (!token) throw Error('Reopen the saved Dot HOME first.');
      const client = new OutboundCompanionConnection({resume:{...record,origin,token}, automaticControl:false});
      try {
        await client.connect();
        const result = await client.heartbeat();
        if (!result.ok) throw Error('This address did not accept the saved Link.');
        await saveVerifiedDotOrigin(record.connectionId, {origin, issued:Date.now()});
        return output({ok:true,connectionId:record.connectionId,origin,transport:record.transport,heartbeat:true});
      } finally { await client.close(); }
    }
    if (flags.tailnet) {
      if (new URL(recordOrigin(record)).hostname !== new URL(origin).hostname) {
        throw new Error('Use the same paired host when moving a saved Link to private Tailscale Serve.');
      }
      const token = await getSecret(recordAlias(record));
      const client = new OutboundCompanionConnection({ resume: { ...record, origin, token, transport: 'tailnet-direct' }, automaticControl: false });
      try { await client.connect(); } finally { await client.close(); }
      record.transport = 'tailnet-direct';
    } else {
      delete record.transport;
    }
    record.origin = origin;
    delete record.baseUrl;
    await writeConfig(record);
    output({ ok: true, connectionId: record.connectionId, origin, transport: record.transport || 'outbound-companion' });
    return;
  }
  if (commandName === 'forget') {
    const record = await readConfig(requireFlag(flags, 'connection'));
    const aliases = record.storage === 'platform-vault' ? [recordAlias(record), recordRoutingAlias(record)] : record.storage ? [] : [recordAlias(record)];
    for (const alias of aliases) {
      try { secretCli(['revoke', `--alias=${alias}`]); }
      catch (error) { if (record.storage === 'platform-vault' || error.code !== 'SECRET_STORE_UNAVAILABLE') throw error; }
    }
    await fs.rm(vaultPath(recordAlias(record)), { force: true });
    await fs.rm(configPath(record.connectionId), { force: true });
    await fs.rm(heartbeatPath(record.connectionId), {force:true});
    await fs.rm(syncDirectory(record.connectionId), {recursive:true, force:true});
    output({ ok: true, forgotten: record.connectionId }); return;
  }
  output({ ok: false, error: 'Commands: actions, request, last-seen, workbench-tools, workbench, storage-check, storage-status, pair, status, orientation, watch, listen, events, avatar-read, avatar-update, avatar-portrait, avatar-portrait-read, send, room-attachment, room-reply, room-skip, codex-chats, codex-projects, codex-chat-create, history, ask, heartbeat, capabilities, capabilities-set, identity, tokens, continuity, continuity-request, continuity-request-status, memory-propose (memory-append legacy alias), memory-correction-propose, memory-owner-correction-propose, memory-read, memory-get, memory-owner-notes, memory-owner-note, memory-scopes, memory-select, memory-clear, memory-context, memory-feedback, memory-entity, memory-shares, memory-shared-context, memory-search, skills, skill, skill-create, skill-revise, skill-retire, tasks, task-get, task-create, task-update, task-run, task-cancel, task-accept, task-review, workspace-list, workspace-read, workspace-write, owner-list, owner-read, owner-write, owner-exec, dimensions, vms, hexispace-profiles, hexispace-profile, hexispace-hexipets, hexispace-hexipet-equip, hexispace-hexipet-unequip, hexispace-hexipet-outfit, hexispace-posts, hexispace-post, hexispace-comments, hexispace-friendships, hexispace-friend-request, hexispace-friend-respond, hexispace-relationships, hexispace-relationship-request, hexispace-relationship-respond, hexispace-reaction, harness, job, cancel-job, desktop-frame, desktop-media, camera-snapshot, desktop-input, desktop-uia-inspect, desktop-uia-act, desktop-start, desktop-stop, desktop-speaker, voice-call-status, voice-call-initiate, voice-call-answer, voice-call-media, voice-call-end, voice-call-reply, voice-call-probe, set-origin, forget.' });
}

export { checkStorage, recordHeartbeat };

if (process.argv[1] && await fs.realpath(process.argv[1]).catch(() => '') === fileURLToPath(import.meta.url)) main().catch(async (error) => {
  const id = process.argv.includes('--connection') ? process.argv[process.argv.indexOf('--connection') + 1] : '';
  if (/^link-[A-Za-z0-9-]+$/.test(id) && transientLinkFailure(error)) {
    process.stderr.write(JSON.stringify({ok:false, code:'LINK_UNAVAILABLE', status:error.status ?? null, ...(error.queued && {queued:true, following:error.following}), ...await lastSeen(id)}) + '\n');
    process.exitCode = 1;
    return;
  }
  if (process.argv[2] === 'storage-check') output({ ok: false, code: error.code || 'STORAGE_CHECK_FAILED', stage: error.stage || 'storage-setup', operation: error.operation, exitCode: error.exitCode, helperErrorCode: error.helperErrorCode, signal: error.signal, error: error.message, invitationUsed: false });
  else process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
