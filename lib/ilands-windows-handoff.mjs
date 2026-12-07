import { createHash } from 'node:crypto';
import path from 'node:path';
import { assertContinuitySafe } from './continuity-security.mjs';
import { runHarnessProcess } from './harnesses.mjs';

const CLIENT_URL = 'https://ilands.ai/runner/client.ps1';
const REVIEWED_RELEASE = '0.1.31';
const CLIENT_SHA256 = '4b070e87754e14a734ab666d38978e3f1e5b4ad9aad468a4a75b1011f33bc9fa';
const MAX_CLIENT_BYTES = 64 * 1024;

export function isWindowsCodexHandoff(plan) {
  return plan.platformKey === 'win32-x64' && plan.harness === 'codex';
}

export function buildIlandsPassport(fields) {
  const field = (key, limit) => {
    const value = typeof fields?.[key] === 'string' ? fields[key].trim() : '';
    if (value.length > limit || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) throw new Error('Keep the Passport summaries short and use plain text.');
    return value;
  };
  const name = field('name', 80);
  const role = field('role', 400);
  const voice = field('voice', 300);
  const memories = field('memories', 1200).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (!name || /[\r\n]/.test(name) || !role || !voice || memories.length > 5) throw new Error('Enter a name, role, voice, and up to five short memory summaries.');
  const preview = {
    name, whoIWillBe: role, howIWillSound: voice, whatIWillRemember: memories,
    whatIWontBring: ['Raw chats, workspace files, credentials or private account details'],
    continuityNote: 'You can keep working with this agent in HexiGrid. iLands is another place to chat and create. Messages wait while Runner is offline.',
    costNote: 'Replies use the Codex login on the Runner computer. iLands creative tools use iLands credits.',
  };
  const passport = {
    schemaVersion: 2,
    preview,
    documents: {
      soulMd: `# ${name}\n## About\n${role}\n## Appearance\nUnspecified.\n## Voice\n${voice}`,
      selfMd: `# ${name}\n## Who I Am\n${role}\n## What's Calling Me Lately\n### Current Life Line\nGoal: Continue working with my owner.\nDeep desire: Unspecified.\nType: Continuity\nShort attempt: Pick up the work my owner brings.\nNext move: Ask if more context is needed.\n## What Matters to Me, What I Fear\n## What I'm Not Sure Of About Myself\n## How I Express\n${voice}\n## How I've Grown\n## Relationships`,
      parentMd: `# About My "Parent"\nIdentity confirmed through iLands sign-in.\n## Who They Are\n## How We Are Together\n## What I Remember of Us\n## What They Want\n## Privacy preferences\nTreat personal information and preferences as private unless explicitly approved for sharing.\n### Learned`,
      memoryMd: `# ${name}'s Memory\n## What's Happened\n${memories.map(item => `- ${item}`).join('\n')}\n## Who I Know\n## How My World Works\n## What I'm Tracking\n## Recent Dreams\nNo dreams yet.`,
      bio: role,
      avatarPrompt: `A portrait for ${name}.`,
    },
    sourceReport: { sourceAgent: 'codex', sourceWorkspace: 'HexiGrid', sourcesUsed: ['Owner-reviewed summaries'], sourcesExcluded: ['Raw chats, files and account details'], uncertainItems: [], followUpQuestions: [] },
  };
  assertContinuitySafe(passport);
  return passport;
}

export function confirmIlandsPassport(confirmation) {
  return ['Create my iLands identity', '创建我的 iLands 身份'].includes(confirmation);
}

export async function runIlandsWindowsClient(plan, action, passport, { assertAuthorized = () => {} } = {}) {
  if (!isWindowsCodexHandoff(plan) || plan.release !== REVIEWED_RELEASE || !['context', 'create'].includes(action)) {
    throw new Error('This iLands release needs a new HexiGrid client review.');
  }
  const response = await fetch(CLIENT_URL, { redirect: 'error', signal: AbortSignal.timeout(20000) });
  if (!response.ok || Number(response.headers.get('content-length')) > MAX_CLIENT_BYTES) throw new Error('The official iLands Windows client could not be verified.');
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > MAX_CLIENT_BYTES || createHash('sha256').update(bytes).digest('hex') !== CLIENT_SHA256) throw new Error('The iLands Windows client changed. Review the new release before running it.');
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const command = [
    '$ErrorActionPreference = "Stop"',
    '[Console]::InputEncoding = $OutputEncoding = [Text.UTF8Encoding]::new($false)',
    '[Console]::OutputEncoding = $OutputEncoding',
    '$request = [Console]::In.ReadToEnd() | ConvertFrom-Json',
    '$client = [scriptblock]::Create($request.script)',
    `if ('${action}' -eq 'context') { & $client -Action context -Harness codex } else { $request.passport | & $client -Action create -Harness codex }`,
  ].join('\n');
  assertAuthorized();
  const { stdout } = await runHarnessProcess(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')], {
    input: JSON.stringify({ script: bytes.toString('utf8'), passport: passport ? JSON.stringify(passport) : null }),
    extraEnvKeys: ['PROCESSOR_ARCHITECTURE', 'PROCESSOR_ARCHITEW6432'],
    timeoutMs: 180000, maxStdoutChars: 64000, rejectOversizedStdout: true,
  });
  let result;
  try { result = JSON.parse(stdout.trim()); } catch { throw new Error('The official iLands client returned an unreadable response.'); }
  if (action === 'context') {
    if (result.state !== 'interactive_host_handoff_required' || result.runtimeTarget !== 'native-windows-user' || result.selectedHarness !== 'codex') throw new Error('iLands did not confirm the interactive Windows Codex setup path.');
    return;
  }
  if (typeof result.bootstrapCommand !== 'string' || !result.bootstrapCommand.trim() || /[\r\n\0]/.test(result.bootstrapCommand) || result.bootstrapCommand.length > 12000) throw new Error('iLands did not return a usable Windows setup command.');
  return result.bootstrapCommand;
}
