import { execFile as defaultExecFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(defaultExecFile);

function defaultCandidates() {
  const explicit = process.env.HEXIGRID_TAILSCALE || '';
  if (process.platform !== 'win32') return [explicit, 'tailscale'].filter(Boolean);
  return [
    explicit,
    process.env.ProgramFiles ? path.join(process.env.ProgramFiles, 'Tailscale', 'tailscale.exe') : '',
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

export class TailnetLink {
  constructor({ port, httpsPort = 443, candidates = defaultCandidates(), runner = defaultRunner } = {}) {
    this.port = Number(port);
    this.httpsPort = Number(httpsPort);
    if (!Number.isInteger(this.httpsPort) || this.httpsPort < 1 || this.httpsPort > 65535) {
      throw new Error('Tailscale HTTPS port must be an integer from 1 to 65535.');
    }
    this.target = `http://127.0.0.1:${this.port}`;
    this.candidates = candidates;
    this.runner = runner;
    this.command = '';
  }

  async resolveCommand() {
    if (this.command) return this.command;
    for (const candidate of this.candidates) {
      if ((path.isAbsolute(candidate) && !existsSync(candidate))) continue;
      try {
        await this.runner(candidate, ['version']);
        this.command = candidate;
        return candidate;
      } catch { /* try the next supported installation path */ }
    }
    return '';
  }

  async inspect() {
    const command = await this.resolveCommand();
    if (!command) return { available: false, running: false, url: '', dnsName: '', online: false, conflict: false, error: 'Tailscale is not installed.' };
    const result = { available: true, running: false, url: '', dnsName: '', online: false, conflict: false, target: this.target };
    let commandLabel = 'connection status';
    try {
      const status = JSON.parse(await this.runner(command, ['status', '--json']));
      const dnsName = validDnsName(status?.Self?.DNSName);
      const online = status?.BackendState === 'Running' && status?.Self?.Online !== false;
      const host = this.httpsPort === 443 ? dnsName : `${dnsName}:${this.httpsPort}`;
      Object.assign(result, { online, dnsName, url: dnsName ? `https://${host}` : '' });
      if (!online || !dnsName) return { ...result, error: !online
        ? 'Tailscale is installed but not connected.'
        : 'Tailscale is connected but did not report a private DNS name.' };
      commandLabel = 'private link (Serve) status';
      const output = (await this.runner(command, ['serve', 'status', '--json'])).trim();
      const serve = !output || /^no serve config\.?$/i.test(output) ? {} : JSON.parse(output);
      const listener = `${dnsName}:${this.httpsPort}`;
      const handlers = serve?.Web?.[listener]?.Handlers;
      const isPublic = Boolean(serve?.AllowFunnel?.[listener]);
      const running = handlers?.['/']?.Proxy === this.target && !isPublic;
      const configured = Boolean(handlers || serve?.TCP?.[this.httpsPort] || isPublic);
      const conflict = configured && (!running || Object.keys(handlers).length !== 1);
      return {
        ...result,
        running,
        conflict,
        error: conflict ? 'Tailscale Serve already has a different configuration. HexiGrid did not change it.' : ''
      };
    } catch (error) {
      const denied = /access is denied|access denied|permission denied|not authorized/i.test(`${error.message} ${error.stderr || ''}`);
      return { ...result, statusUnavailable: true,
        error: denied
          ? `Tailscale denied HexiGrid access to its ${commandLabel}. Open HexiGrid from the same Windows account that runs Tailscale, then check again.`
          : `HexiGrid couldn’t read Tailscale’s ${commandLabel}. Open the Tailscale app to check the connection, then try again.` };
    }
  }

  async start() {
    const before = await this.inspect();
    if (!before.available || !before.online || !before.url || before.statusUnavailable) throw new Error(before.error || 'Tailscale is not ready.');
    if (before.running) return before;
    if (before.conflict) throw new Error(before.error);
    const command = await this.resolveCommand();
    await this.runner(command, ['serve', '--bg', '--yes', `--https=${this.httpsPort}`, this.target]);
    const after = await this.inspect();
    if (!after.running) throw new Error(after.error || 'Tailscale Serve did not expose HexiGrid.');
    return after;
  }

  async stop() {
    const before = await this.inspect();
    if (before.statusUnavailable) throw new Error(before.error);
    if (!before.running) return before;
    if (before.conflict) throw new Error('Tailscale Serve changed after HexiGrid opened it. HexiGrid did not remove any routes.');
    const command = await this.resolveCommand();
    await this.runner(command, ['serve', `--https=${this.httpsPort}`, 'off']);
    const after = await this.inspect();
    if (after.running) throw new Error('Tailscale Serve is still routing to HexiGrid.');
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
