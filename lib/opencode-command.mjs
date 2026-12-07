import { existsSync } from 'node:fs';
import path from 'node:path';

// npm's Windows shim passes arguments through cmd.exe (%*). Embedded newlines
// are truncated there, and shell metacharacters must never interpret a prompt.
export function openCodeCommand(candidate, { platform = process.platform, exists = existsSync } = {}) {
  if (platform === 'win32' && /\.(cmd|ps1|bat)$/i.test(candidate)) {
    const native = path.win32.join(path.win32.dirname(candidate), 'node_modules', 'opencode-ai', 'bin', 'opencode.exe');
    if (exists(native)) return { command: native, args: [] };
    throw new Error('OpenCode needs its native executable for safe multiline prompts. Set OPENCODE_CLI to opencode.exe or reinstall OpenCode from its official package.');
  }
  return { command: candidate, args: [] };
}

export function resolveOpenCodeCommand({ platform = process.platform, env = process.env, exists = existsSync } = {}) {
  if (env.OPENCODE_CLI) return openCodeCommand(env.OPENCODE_CLI, { platform, exists });
  if (platform !== 'win32') return openCodeCommand('opencode', { platform, exists });
  const npm = env.APPDATA && path.win32.join(env.APPDATA, 'npm');
  const pathFolders = (env.PATH || env.Path || '').split(';').map(folder => folder.trim().replace(/^"|"$/g, '')).filter(Boolean);
  const candidates = [
    ...(npm ? ['opencode.cmd', 'opencode.ps1'].map(name => path.win32.join(npm, name)) : []),
    ...(env.LOCALAPPDATA ? [path.win32.join(env.LOCALAPPDATA, 'Programs', 'opencode', 'opencode.exe')] : []),
    ...pathFolders.flatMap(folder => ['opencode.exe', 'opencode.cmd', 'opencode.ps1'].map(name => path.win32.join(folder, name)))
  ];
  for (const candidate of candidates) {
    if (!exists(candidate)) continue;
    try { return openCodeCommand(candidate, { platform, exists }); }
    catch { /* A stale launcher does not hide another native installation. */ }
  }
  return openCodeCommand('opencode.exe', { platform, exists });
}
