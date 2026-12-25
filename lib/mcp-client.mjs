import { spawn } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { access, readFile, realpath } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { createMcpClient, plain, MAX_BYTES, RPC_MS, SESSION_MS, LEGACY_PROTOCOL, MODERN_PROTOCOL, CLIENT_INFO,
  safeArg, hash, diagnostic, verifyInit, verifyServerIdentity, serverIdentity, rpcError, modernIdentity, modernMeta, bounded } from './mcp-protocol.mjs';
export { validateMcpValue, validateMcpServer } from './mcp-protocol.mjs';

async function executable(command) {
  const raw = String(command || '').trim(); if (!raw || raw.length > 1000 || /[\0\r\n]/.test(raw) || /\.(cmd|bat|ps1)$/i.test(raw)) throw new Error('MCP programs must be direct executables, not shell scripts.');
  const candidates = path.isAbsolute(raw) ? [raw] : (process.env.PATH || process.env.Path || '').split(path.delimiter).flatMap((folder) => process.platform === 'win32' ? [path.join(folder, raw), path.join(folder, `${raw}.exe`)] : [path.join(folder, raw)]);
  for (const candidate of candidates) try { await access(candidate); const resolved = await realpath(candidate); return { path: resolved, digest: hash(await readFile(resolved)) }; } catch {}
  throw new Error('The MCP server executable could not be resolved to a readable file.');
}

function isolationError(message) { const error = new Error(message); error.code = 'MCP_ISOLATION_UNAVAILABLE'; error.status = 503; return error; }

async function runBounded(command, args, { timeoutMs = 10000, env = {}, signal } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, shell: false, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '', size = 0, settled = false;
    const abort = () => finish(new Error('The MCP request was cancelled.'));
    const finish = (error, value) => { if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener('abort', abort); if (!child.killed) child.kill(); error ? reject(error) : resolve(value); };
    const timer = setTimeout(() => finish(isolationError('Podman did not respond to the isolation check in time.')), timeoutMs);
    if (signal?.aborted) { finish(new Error('The MCP request was cancelled.')); return; }
    signal?.addEventListener('abort', abort, { once: true });
    child.on('error', () => finish(isolationError('Podman is not installed or could not be started. Install rootless Podman before enabling local MCP servers.')));
    child.stdout.on('data', (chunk) => { size += chunk.length; if (size > 65536) return finish(isolationError('Podman returned an oversized isolation response.')); stdout += chunk; });
    child.stderr.on('data', (chunk) => { if (Buffer.byteLength(stderr) < 65536) stderr += chunk.toString().slice(0, 65536 - Buffer.byteLength(stderr)); });
    child.on('close', (code) => code === 0 ? finish(null, stdout.trim()) : finish(isolationError(diagnostic(stderr, {}, 'Podman rejected the isolation request.'))));
  });
}

async function podmanRuntime(server, options = {}) {
  const configured = options.podmanCommand || { command: process.env.HEXIGRID_PODMAN || 'podman', prefixArgs: [] };
  const podman = await executable(configured.command).catch(() => { throw isolationError('Podman is not installed. Install rootless Podman before adding a local MCP server, or use a secure HTTPS MCP server.'); });
  const prefixArgs = Array.isArray(configured.prefixArgs) ? configured.prefixArgs.map(safeArg) : [];
  const cleanEnv = Object.fromEntries(['PATH', 'Path', 'PATHEXT', 'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'LANG'].filter((key) => process.env[key]).map((key) => [key, process.env[key]]));
  const infoText = await runBounded(podman.path, [...prefixArgs, 'info', '--format', 'json'], { env: cleanEnv, signal: options.signal });
  let info; try { info = JSON.parse(infoText); } catch { throw isolationError('Podman returned an unreadable security status.'); }
  const rootless = info?.host?.security?.rootless ?? info?.Host?.Security?.Rootless ?? info?.host?.rootless ?? info?.Host?.Rootless;
  if (rootless !== true) throw isolationError('Podman must run rootless before HexiGrid can start local MCP servers.');
  const inspectedText = await runBounded(podman.path, [...prefixArgs, 'image', 'inspect', server.image, '--format', 'json'], { env: cleanEnv, signal: options.signal });
  let inspected; try { inspected = JSON.parse(inspectedText); } catch { throw isolationError('Podman could not verify the pinned MCP image. Pull the exact digest-pinned image first.'); }
  const records = Array.isArray(inspected) ? inspected : [inspected];
  const digests = records.flatMap((item) => [...(item?.RepoDigests || item?.repoDigests || []), item?.Digest || item?.digest || '']);
  const expectedDigest = server.image.slice(server.image.lastIndexOf('@') + 1);
  if (!digests.some((value) => String(value).endsWith(`@${expectedDigest}`) || String(value) === expectedDigest)) throw isolationError('The local Podman image does not match the reviewed digest. Pull the exact image and re-check it.');
  return { path: podman.path, prefixArgs, digest: hash({ podman: podman.digest, image: server.image, command: server.command || '', args: server.args || [], workspaceAccess: server.workspaceAccess || 'none' }), cleanEnv };
}

function podmanRunArgs(server, runtime, secretNames) {
  const args = [...runtime.prefixArgs, 'run', '--rm', '--interactive', '--pull=never', '--network=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--pids-limit=128', '--memory=512m', '--cpus=1', '--user=65532:65532', '--tmpfs=/tmp:rw,nosuid,nodev,noexec,size=67108864'];
  if (server.workspaceAccess !== 'none') {
    if (!server.workspaceRoot || !path.isAbsolute(server.workspaceRoot)) throw isolationError('HexiGrid could not resolve the private workspace mount safely.');
    args.push(`--volume=${server.workspaceRoot}:/workspace:${server.workspaceAccess === 'write' ? 'rw' : 'ro'}`);
  }
  for (const name of secretNames) if (/^[A-Za-z_][A-Za-z0-9_]{0,79}$/.test(name)) args.push('--env', name);
  args.push(server.image);
  if (server.command) args.push(server.command);
  args.push(...(server.args || []).slice(0, 100).map(safeArg));
  return args;
}
function privateIp(address) { if (net.isIPv4(address)) { const p = address.split('.').map(Number); return p[0] === 0 || p[0] === 10 || p[0] === 127 || p[0] >= 224 || (p[0] === 169 && p[1] === 254) || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168) || (p[0] === 100 && p[1] >= 64 && p[1] <= 127); } const v = address.toLowerCase().split('%')[0]; return v === '::' || v === '::1' || /^(fc|fd|fe8|fe9|fea|feb)/.test(v) || v.startsWith('::ffff:127.') || v.startsWith('::ffff:10.') || v.startsWith('::ffff:192.168.'); }
async function safeDestination(server) { const url = new URL(server.url), local = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(url.hostname); const addresses = await lookup(url.hostname, { all: true, verbatim: true }).catch(() => { throw new Error('The MCP server address could not be resolved safely.'); }); if (!addresses.length) throw new Error('The MCP server address did not resolve.'); if (local && server.local === true) { if (addresses.some(({ address }) => !privateIp(address))) throw new Error('The local MCP name resolved outside this device.'); } else if (addresses.some(({ address }) => privateIp(address))) throw new Error('Remote MCP servers cannot resolve to private, loopback, link-local, or reserved networks.'); return addresses.sort((a, b) => a.family - b.family)[0]; }

function parseRpc(text, id) { let body; try { body = JSON.parse(text); } catch { const data = text.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim()).filter((line) => line && line !== '[DONE]').pop(); try { body = JSON.parse(data); } catch { throw new Error('The MCP server returned invalid JSON-RPC data.'); } } if (!plain(body) || body.jsonrpc !== '2.0' || (id !== undefined && body.id !== id)) throw new Error('The MCP server returned a mismatched JSON-RPC response.'); return body; }

async function post(server, headers, body, requestSignal) {
  const destination = await safeDestination(server);
  const url = new URL(server.url);
  headers['content-length'] = Buffer.byteLength(body);
  return new Promise((resolve, reject) => { const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, { method: 'POST', headers, signal: requestSignal, lookup: (_hostname, _options, callback) => callback(null, destination.address, destination.family), ...(url.protocol === 'https:' ? { servername: url.hostname } : {}) }, resolve); request.on('error', (error) => { if (['AbortError', 'TimeoutError'].includes(error?.name) || requestSignal.aborted) reject(new Error('The MCP server timed out or was cancelled.')); else reject(new Error('The MCP server could not be reached.')); }); request.end(body); });
}

async function useStdio(server, secrets, action, signal, options = {}) {
  const runtime = await podmanRuntime(server, options);
  const launchDigest = runtime.digest; if (server.executableDigest && launchDigest !== server.executableDigest) { const e = new Error('The Podman runtime, image, or container command changed after review. Re-check it before use.'); e.code = 'MCP_IDENTITY_CHANGED'; throw e; }
  return new Promise((resolve, reject) => {
    const child = spawn(runtime.path, podmanRunArgs(server, runtime, Object.keys(secrets || {})), { windowsHide: true, shell: false, env: { ...runtime.cleanEnv, ...secrets }, stdio: ['pipe', 'pipe', 'pipe'] });
    let pending = '', stderr = '', output = 0, nextId = 1, settled = false, identity = ''; const waits = new Map(); const sessionTimer = setTimeout(() => finish(new Error('The MCP server session timed out.')), SESSION_MS); const abort = () => finish(new Error('The MCP request was cancelled.')); signal.addEventListener('abort', abort, { once: true });
    function finish(error, value) { if (settled) return; settled = true; clearTimeout(sessionTimer); signal.removeEventListener('abort', abort); child.kill(); for (const wait of waits.values()) { clearTimeout(wait.timer); wait.reject(error || new Error('The MCP server closed.')); } error ? reject(error) : resolve({ value, serverIdentity: identity, executableDigest: launchDigest, executablePath: runtime.path }); }
    function send(method, params, notification = false, protocol = LEGACY_PROTOCOL) { if (settled) return Promise.reject(new Error('The MCP server is closed.')); const id = notification ? undefined : nextId++, requestParams = protocol === MODERN_PROTOCOL ? { ...(params || {}), _meta: { ...(params?._meta || {}), ...modernMeta() } } : params, text = `${JSON.stringify({ jsonrpc: '2.0', ...(id === undefined ? {} : { id }), method, ...(requestParams ? { params: requestParams } : {}) })}\n`; if (Buffer.byteLength(text) > MAX_BYTES) return Promise.reject(new Error('The MCP request exceeded the safe input limit.')); child.stdin.write(text); if (notification) return Promise.resolve(); return new Promise((accept, deny) => { const timer = setTimeout(() => { waits.delete(id); deny(new Error('The MCP server request timed out.')); }, RPC_MS); waits.set(id, { accept, reject: deny, timer }); }); }
    child.stdout.on('data', (chunk) => { output += chunk.length; if (output > MAX_BYTES * 2) return finish(new Error('The MCP server exceeded the safe output limit.')); pending += chunk; if (Buffer.byteLength(pending) > MAX_BYTES) return finish(new Error('The MCP server sent an oversized message.')); const lines = pending.split(/\r?\n/); pending = lines.pop() || ''; for (const line of lines) { if (!line) continue; let message; try { message = parseRpc(line); } catch (e) { return finish(e); } const wait = waits.get(message.id); if (!wait) continue; waits.delete(message.id); clearTimeout(wait.timer); message.error ? wait.reject(rpcError(message.error, secrets)) : wait.accept(bounded(message.result)); } });
    child.stderr.on('data', (chunk) => { if (Buffer.byteLength(stderr) < 65536) stderr += chunk.toString().slice(0, 65536 - Buffer.byteLength(stderr)); }); child.stdin.on('error', () => { if (!settled) finish(new Error('The MCP server input stream closed unexpectedly.')); }); child.on('error', () => finish(new Error('The MCP server command could not be started.'))); child.on('close', (code) => { if (!settled) finish(new Error(diagnostic(stderr, secrets, `MCP server exited with code ${code}.`))); });
    (async () => {
      try {
        let protocol = MODERN_PROTOCOL;
        try {
          const discovery = await send('server/discover', {}, false, MODERN_PROTOCOL);
          identity = modernIdentity(discovery);
        } catch (error) {
          if (error.rpcCode === -32022) {
            const supported = Array.isArray(error.rpcData?.supported) ? error.rpcData.supported.filter((value) => typeof value === 'string').join(', ') : 'not reported';
            throw new Error(`This modern MCP server does not support ${MODERN_PROTOCOL}. Supported versions: ${supported}.`);
          }
          protocol = LEGACY_PROTOCOL;
          const init = await send('initialize', { protocolVersion: LEGACY_PROTOCOL, capabilities: {}, clientInfo: CLIENT_INFO });
          verifyInit(init);
          identity = serverIdentity(LEGACY_PROTOCOL, init.serverInfo);
          await send('notifications/initialized', undefined, true);
        }
        verifyServerIdentity(server, identity);
        finish(null, await action(async (method, params) => ({ result: await send(method, params, false, protocol) })));
      } catch (e) { finish(e); }
    })();
  });
}

export const { discoverMcpServer, callMcpTool, readMcpTask, updateMcpTask, cancelMcpTask } = createMcpClient({ post, useStdio });
