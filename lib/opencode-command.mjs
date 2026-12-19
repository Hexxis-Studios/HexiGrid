import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

// OpenCode stores its saved provider sign-ins under XDG_DATA_HOME when set.
// Keep discovery and dispatch on the same store without passing API keys.
export const openCodeDataEnvKeys = ['XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME', 'OPENCODE_DB'];

export function openCodeMajorVersion(line) {
  return Number(String(line || '').trim().match(/^(?:opencode\s+)?v?(\d+)\.\d+\.\d+/i)?.[1] || 0);
}

export function managedOpenCodeDirectory(env = process.env) {
  return env.LOCALAPPDATA ? path.win32.join(env.LOCALAPPDATA, 'HexiGrid', 'runtime', 'opencode') : '';
}

// npm's Windows shim passes arguments through cmd.exe (%*). Embedded newlines
// are truncated there, and shell metacharacters must never interpret a prompt.
export function openCodeCommand(candidate, { platform = process.platform, exists = existsSync } = {}) {
  if (platform === 'win32' && /\.(cmd|ps1|bat)$/i.test(candidate)) {
    const dependencies = path.win32.join(path.win32.dirname(candidate), 'node_modules');
    for (const name of ['@opencode/cli', ...(path.win32.basename(candidate).startsWith('opencode2.') ? [] : ['opencode-ai'])]) {
      const native = path.win32.join(dependencies, name, 'bin', 'opencode.exe');
      if (exists(native)) return { command: native, args: [] };
    }
    throw new Error('OpenCode needs its native executable for safe multiline prompts. Set OPENCODE_CLI to opencode.exe or reinstall OpenCode from its official package.');
  }
  return { command: candidate, args: [] };
}

export function resolveOpenCodeCommand({ platform = process.platform, env = process.env, exists = existsSync } = {}) {
  if (env.OPENCODE_CLI) return openCodeCommand(env.OPENCODE_CLI, { platform, exists });
  if (platform !== 'win32') return openCodeCommand('opencode', { platform, exists });
  const managedDirectory = managedOpenCodeDirectory(env);
  if (managedDirectory) {
    try {
      const current = JSON.parse(readFileSync(path.win32.join(managedDirectory, 'current.json'), 'utf8'));
      if (/^\d+\.\d+\.\d+$/.test(current.version) && openCodeMajorVersion(current.version) >= 2) {
        const command = path.win32.join(managedDirectory, current.version, 'opencode.exe');
        if (exists(command)) return { command, args: [] };
      }
    } catch { /* An interrupted install should leave other runtimes discoverable. */ }
  }
  const npm = env.APPDATA && path.win32.join(env.APPDATA, 'npm');
  const pathFolders = (env.PATH || env.Path || '').split(';').map(folder => folder.trim().replace(/^"|"$/g, '')).filter(Boolean);
  const candidates = [
    ...(npm ? ['opencode2.cmd', 'opencode.cmd', 'opencode.ps1'].map(name => path.win32.join(npm, name)) : []),
    ...(env.LOCALAPPDATA ? [path.win32.join(env.LOCALAPPDATA, 'Programs', 'opencode', 'opencode.exe')] : []),
    ...pathFolders.flatMap(folder => ['opencode.exe', 'opencode2.cmd', 'opencode.cmd', 'opencode.ps1'].map(name => path.win32.join(folder, name)))
  ];
  for (const candidate of candidates) {
    if (!exists(candidate)) continue;
    try { return openCodeCommand(candidate, { platform, exists }); }
    catch { /* A stale launcher does not hide another native installation. */ }
  }
  return openCodeCommand('opencode.exe', { platform, exists });
}
