import { execFile as defaultExecFile } from 'node:child_process';
import { existsSync, promises as fs } from 'node:fs';
import { connect } from 'node:net';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(defaultExecFile);

export const linkSetup = Object.freeze({
  method: 'GET', path: '/agent-link/skill', authentication: 'none', entrypoint: 'CONNECT.md',
  instructions: 'On this origin GET /agent-link/skill without credentials. Verify the SHA-256 of each file in the JSON bundle. Read CONNECT.md inside it. Use the invitation only for pairing. The owner creates it with Pair Link in HexiGrid.'
});

function defaultCandidates() {
  const explicit = process.env.HEXIGRID_TAILSCALE || '';
  if (process.platform !== 'win32') return [explicit, 'tailscale'].filter(Boolean);
  return [
    explicit,
    process.env.ProgramW6432 ? path.join(process.env.ProgramW6432, 'Tailscale', 'tailscale.exe') : '',
    process.env.ProgramFiles ? path.join(process.env.ProgramFiles, 'Tailscale', 'tailscale.exe') : '',
    process.env['ProgramFiles(x86)'] ? path.join(process.env['ProgramFiles(x86)'], 'Tailscale', 'tailscale.exe') : '',
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Tailscale', 'tailscale.exe') : '',
    'tailscale.exe'
  ].filter(Boolean);
}

function validDnsName(value) {
  const name = String(value || '').trim().replace(/\.$/, '').toLowerCase();
  return /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(name) && name.endsWith('.ts.net') ? name : '';
}

async function defaultRunner(command, args) {
  const result = await execFileAsync(command, args, { windowsHide: true, timeout: 15000, maxBuffer: 2 * 1024 * 1024 });
  return String(result.stdout || '');
}

// Only a refused loopback connection counts as vacant. A timeout is ambiguous.
function refusedLoopback(port) {
  return new Promise(resolve => {
    const socket = connect({ host: '127.0.0.1', port });
    const finish = refused => { socket.destroy(); resolve(refused); };
    socket.once('error', e => finish(e.code === 'ECONNREFUSED'));
    socket.once('connect', () => finish(false));
    socket.setTimeout(1000, () => finish(false));
  });
}

export function repairCandidate({ serve, listener, httpsPort, target, saved }) {
  const handlers = serve?.Web?.[listener]?.Handlers;
  const root = handlers?.['/'];
  const proxy = root?.Proxy?.replace?.(/\/$/, '');
  const port = Number(/^http:\/\/127\.0\.0\.1:(\d{4,5})$/.exec(proxy)?.[1]);
  const tcp = serve?.TCP?.[httpsPort];
  if (proxy === target || !port || port < 1024 || port > 65535 ||
      Object.keys(handlers).length !== 1 || Object.keys(root).length !== 1 ||
      !tcp?.HTTPS || Object.keys(tcp).length !== 1 || serve.AllowFunnel?.[listener] ||
      Object.keys(serve.Web).some(key => key !== listener && key.endsWith(':' + httpsPort))) return null;
  const owned = saved?.listener === listener && saved?.target === proxy;
  if (!owned && port !== 4318) return null;
  return { oldTarget: proxy, owned, port };
}

function accessHelp() {
  if (process.platform === 'linux') return 'Ask the Linux administrator to allow this user to manage Tailscale Serve. On a Chromebook, use the Linux environment where HexiGrid runs.';
  if (process.platform === 'win32') return 'Open HexiGrid under the same Windows account that runs Tailscale, then check again.';
  return 'Check that this account can manage Tailscale Serve, then try again.';
}

function localRouteFailure(error) {
  return error?.name === 'TimeoutError' || ['ENOTFOUND', 'EAI_AGAIN', 'EAI_FAIL', 'ETIMEDOUT',
    'UND_ERR_CONNECT_TIMEOUT', 'ENETUNREACH', 'EHOSTUNREACH'].includes(error?.cause?.code || error?.code);
}

export function privateServeMatches(serve, listener, port, target) {
  const tcp = serve?.TCP?.[port];
  const handlers = serve?.Web?.[listener]?.Handlers;
  const root = handlers?.['/'];
  return tcp?.HTTPS === true && Object.keys(tcp).length === 1 &&
    root?.Proxy?.replace?.(/\/$/, '') === target && Object.keys(root).length === 1 &&
    Object.keys(handlers).length === 1 && !serve.AllowFunnel?.[listener] &&
    !Object.keys(serve.Web).some(key => key !== listener && key.endsWith(':' + port));
}

export function probeFailure(error, platform = process.platform) {
  const code = error?.cause?.code || error?.code;
  if (['ENOTFOUND', 'EAI_AGAIN', 'EAI_FAIL'].includes(code)) {
    if (platform !== 'win32') return 'This computer could not resolve the private address. Check Tailscale and MagicDNS, then choose Check Tailscale.';
    return 'Windows could not find the private address. Hold Shift and right-click the Tailscale icon near the clock (look under ^). Check Use Tailscale DNS, then choose Check Tailscale here. If already checked, ask the network owner to check MagicDNS in Tailscale’s DNS settings.';
  }
  if (error?.name === 'TimeoutError' || ['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT'].includes(code)) {
    return 'The private link took too long to answer. Check that Tailscale shows Connected on this computer, then choose Check Tailscale.';
  }
  if (code === 'ECONNREFUSED') return 'The private address refused the connection. Check that Tailscale is connected and the private link is open, then choose Check Tailscale.';
  if (/CERT|TLS|SSL/.test(code || '')) return 'The private HTTPS check failed. Check your computer’s date and time and ask the network owner to verify Tailscale HTTPS certificates. Keep certificate checks enabled.';
  return 'Could not verify the private link. Open Setup help and check the Tailscale connection and DNS settings. Keep existing pairings.';
}

export class TailnetLink {
  constructor({ port, httpsPort = 443, candidates = defaultCandidates(), runner = defaultRunner, routeFile, verify = false } = {}) {
    this.routeFile = routeFile;
    this.verify = verify;
    this.pending = new Set();
    this.port = Number(port);
    this.httpsPort = Number(httpsPort);
    if (!Number.isInteger(this.httpsPort) || this.httpsPort < 1 || this.httpsPort > 65535) {
      throw new Error('Tailscale HTTPS port must be an integer from 1 to 65535.');
    }
    this.target = `http://127.0.0.1:${this.port}`;
    this.candidates = candidates;
    this.runner = runner;
    this.command = '';
    this.discoveryError = false;
  }

  async resolveCommand() {
    if (this.command) return this.command;
    this.discoveryError = false;
    for (const candidate of new Set(this.candidates)) {
      if ((path.isAbsolute(candidate) && !existsSync(candidate))) continue;
      try {
        await this.runner(candidate, ['version']);
        this.command = candidate;
        return candidate;
      } catch (error) {
        if (error.code !== 'ENOENT') this.discoveryError = true;
      }
    }
    return '';
  }

  health(req) {
    const nonce = req.headers['x-hexigrid-probe'];
    if (this.pending.has(nonce)) this.pending.delete(nonce);
    return {
      ok: true, service: 'hexigrid-link',
      setup: linkSetup
    };
  }

  async reachesThisEngine(origin) {
    return !(await this.probeError(origin));
  }

  async probeError(origin, diagnostic) {
    const nonce = randomUUID();
    this.pending.add(nonce);
    try {
      const response = await fetch(origin + '/agent-link/v1/health', {
        headers: { 'x-hexigrid-probe': nonce }, redirect: 'error', signal: AbortSignal.timeout(4500)
      });
      await response.body?.cancel();
      if (response.status === 502) return 'The private link returned 502. Keep HexiGrid open and check that only one copy is running. Choose Check Tailscale and use Repair private link if offered. Keep existing pairings.';
      if (!response.ok) return `Private link returned HTTP ${response.status}. Open Setup help and check the private route before pairing.`;
      return this.pending.has(nonce) ? 'The address answered but this copy of HexiGrid could not verify it. Check for another running copy before pairing.' : '';
    } catch (error) {
      if (diagnostic) diagnostic.localRouteFailure = localRouteFailure(error);
      return probeFailure(error);
    }
    finally { this.pending.delete(nonce); }
  }

  async inspect() {
    const command = await this.resolveCommand();
    if (!command) return { available: this.discoveryError, running: false, url: '', dnsName: '', online: false, conflict: false,
      statusUnavailable: this.discoveryError, error: this.discoveryError
        ? 'HexiGrid found Tailscale but couldn’t run it. Check that this user can run the Tailscale command and try again.'
        : 'Tailscale is not installed.' };
    const result = { available: true, running: false, url: '', dnsName: '', online: false, conflict: false, target: this.target };
    let commandLabel = 'connection status';
    try {
      const status = JSON.parse(await this.runner(command, ['status', '--json', '--peers=false']));
      const dnsName = validDnsName(status?.Self?.DNSName);
      const online = status?.BackendState === 'Running' && status?.Self?.Online !== false;
      const host = this.httpsPort === 443 ? dnsName : `${dnsName}:${this.httpsPort}`;
      Object.assign(result, { online, dnsName, url: dnsName ? `https://${host}` : '' });
      if (!online || !dnsName) return { ...result, error: !online
        ? status?.BackendState === 'NeedsLogin' ? 'Sign in to Tailscale, then choose Check Tailscale.'
          : 'Open Tailscale and choose Connect, then choose Check Tailscale.'
        : 'Tailscale is connected but did not report a private DNS name.' };
      commandLabel = 'private link (Serve) status';
      const output = (await this.runner(command, ['serve', 'status', '--json'])).trim();
      const serve = !output || /^no serve config\.?$/i.test(output) ? {} : JSON.parse(output);
      const listener = `${dnsName}:${this.httpsPort}`;
      const handlers = serve?.Web?.[listener]?.Handlers;
      const isPublic = Boolean(serve?.AllowFunnel?.[listener]);
      const running = handlers?.['/']?.Proxy?.replace(/\/$/, '') === this.target && Object.keys(handlers).length === 1 && !isPublic;
      const configured = Boolean(handlers || serve?.TCP?.[this.httpsPort] || isPublic);
      const conflict = configured && !running;
      if (running && this.verify) {
        const diagnostic = {};
        const error = await this.probeError(result.url, diagnostic);
        // Linux containers may serve peers without a route back to their own
        // MagicDNS name. Prove the exact local engine and recheck Serve. This
        // permits an invitation only, never a claim of remote reachability.
        if (error && process.platform === 'linux' && diagnostic.localRouteFailure &&
            privateServeMatches(serve, listener, this.httpsPort, this.target)) {
          if (!await this.reachesThisEngine(this.target)) {
            return { ...result, unverified: true, error: 'The local address did not reach this copy of HexiGrid. Quit extra copies and check the private link again.' };
          }
          commandLabel = 'connection status';
          const latest = JSON.parse(await this.runner(command, ['status', '--json', '--peers=false']));
          commandLabel = 'private link (Serve) status';
          const config = JSON.parse(await this.runner(command, ['serve', 'status', '--json']));
          if (latest?.BackendState === 'Running' && latest.Self?.Online === true &&
              validDnsName(latest.Self.DNSName) === dnsName && privateServeMatches(config, listener, this.httpsPort, this.target)) {
            return { ...result, unverified: true, agentCheckRequired: true,
              error: 'Private HTTPS points to this HexiGrid. Linux could not reach its own private address. Continue to pairing so your agent can check it before using the invitation.' };
          }
          return { ...result, statusUnavailable: true, error: 'The private route changed during verification. Choose Check Tailscale again.' };
        }
        if (error) return { ...result, unverified: true, error };
      }
      if (conflict && this.routeFile) {
        const saved = await fs.readFile(this.routeFile, 'utf8').then(JSON.parse).catch(() => null);
        const repair = repairCandidate({ serve, listener, httpsPort: this.httpsPort, target: this.target, saved });
        if (repair && await refusedLoopback(repair.port)) return { ...result, conflict, repair, error: 'The private link points to an inactive local port. Repair it to receive replies without pairing again.' };
      }
      return {
        ...result,
        running,
        conflict,
        error: conflict ? 'Tailscale Serve already has a different configuration. HexiGrid did not change it.' : ''
      };
    } catch (error) {
      const denied = /access is denied|access denied|permission denied|not authorized|not an operator|requires root/i.test(`${error.message} ${error.stderr || ''}`);
      return { ...result, statusUnavailable: true, accessDenied: denied,
        error: denied
          ? `Tailscale denied HexiGrid access to its ${commandLabel}. ${accessHelp()}`
          : `HexiGrid couldn’t read Tailscale’s ${commandLabel}. Open the Tailscale app to check the connection, then try again.` };
    }
  }

  async start({ repairTarget, repairUrl, confirmed = false } = {}) {
    const before = await this.inspect();
    if (!before.available || !before.online || !before.url || before.statusUnavailable) throw new Error(before.error || 'Tailscale is not ready.');
    if (before.running || before.agentCheckRequired) return before;
    if (before.unverified) throw new Error(before.error);
    if (before.conflict || repairTarget) {
      if (!repairTarget) throw new Error(before.error);
      if (!before.repair || before.repair.oldTarget !== repairTarget || before.url !== repairUrl ||
          (!before.repair.owned && !confirmed)) throw new Error(before.error || 'The route changed. Check Tailscale again.');
      if (!await this.reachesThisEngine(this.target)) throw new Error('The local HexiGrid server did not answer. The route was left unchanged.');
      const latest = await this.inspect();
      if (latest.url !== repairUrl || latest.repair?.oldTarget !== repairTarget || (!confirmed && !latest.repair.owned)) {
        throw new Error('The private route changed. Check Tailscale again.');
      }
    }
    const command = await this.resolveCommand();
    try {
      await this.runner(command, ['serve', '--bg', '--yes', `--https=${this.httpsPort}`, this.target]);
    } catch (error) {
      const details = `${error.message} ${error.stderr || ''}`;
      if (/access is denied|access denied|permission denied|not authorized|not an operator|requires root/i.test(details)) {
        throw new Error('Tailscale denied access to open the private link. ' + accessHelp());
      }
      throw new Error('Tailscale couldn’t open private HTTPS. Check that HTTPS certificates are enabled in your tailnet, then try again.');
    }
    const after = await this.inspect();
    if (!after.running && !after.agentCheckRequired) throw new Error(after.error || 'Tailscale Serve did not expose HexiGrid.');
    if (this.routeFile && after.url === before.url) {
      const record = { listener: after.dnsName + ':' + this.httpsPort, target: this.target };
      await fs.writeFile(this.routeFile, JSON.stringify(record), { mode: 0o600 }).catch(() => {});
    }
    return after;
  }

  async stop() {
    const before = await this.inspect();
    if (before.statusUnavailable) throw new Error(before.error);
    if (!before.running && !before.unverified) return before;
    if (before.conflict) throw new Error('Tailscale Serve changed after HexiGrid opened it. HexiGrid did not remove any routes.');
    const command = await this.resolveCommand();
    await this.runner(command, ['serve', `--https=${this.httpsPort}`, 'off']);
    const after = await this.inspect();
    if (after.running || after.unverified || after.statusUnavailable) throw new Error('Could not verify that the private link closed.');
    if (this.routeFile) await fs.unlink(this.routeFile).catch(() => {});
    return after;
  }
}

export function isPrivateTailnetHost(host = '') {
  const hostname = String(host).trim().toLowerCase().replace(/^\[/, '').replace(/\](:\d+)?$/, '').split(':')[0].replace(/\.$/, '');
  return hostname.endsWith('.ts.net');
}

export function isTailnetServeRequest(req = {}) {
  const address = String(req?.socket?.remoteAddress || '');
  const loopback = address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
  return loopback && isPrivateTailnetHost(req?.headers?.host || '');
}
