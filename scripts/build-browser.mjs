import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
const output = path.join(root, 'releases', `browser-${pkg.version}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
const stage = path.join(output, 'web');
await fs.mkdir(stage, { recursive: true });
const { stdout } = await promisify(execFile)('git', ['ls-files', '-z', '--', 'public'], { cwd: root, maxBuffer: 8 * 1024 * 1024 });
const files = [...new Set([...stdout.split('\0').filter(Boolean), 'public/standalone-memory.js'])];
if (!files.includes('public/index.html') || !files.includes('public/sw.js')) throw new Error('The browser source is incomplete.');
for (const file of files) {
  const source = path.join(root, file), target = path.join(stage, file.slice('public/'.length));
  const stat = await fs.lstat(source);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Only regular browser assets can be packaged.');
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.copyFile(source, target);
}
// Standalone browsers have no desktop host or Android bootstrap to supply
// the installed version. Include it in the offline shell and refresh that
// shell even when the release only changes the package version.
const standalone = path.join(stage, 'standalone-runtime.js');
const runtimeSource = await fs.readFile(standalone, 'utf8');
await fs.writeFile(standalone, `window.HexiGridAppVersion = ${JSON.stringify(pkg.version)};\n${runtimeSource}`);
const policy = path.join(stage, 'pwa-policy.js');
const policySource = await fs.readFile(policy, 'utf8');
const versionedPolicy = policySource.replace(/'hexigrid-shell-v\d+'/, name => JSON.stringify(name.slice(1, -1) + '-' + pkg.version));
if (policySource === versionedPolicy) throw new Error('Browser cache version was not found.');
await fs.writeFile(policy, versionedPolicy);
// The static archive has no host to discover. Mark it at build time so a
// cached offline launch can unlock the same vault without probing /api.
const runtime = '<script src="/standalone-runtime.js" defer';
for (const entry of ['index.html', 'agent-interface.html']) {
  const page = path.join(stage, entry);
  const html = await fs.readFile(page, 'utf8');
  if (!html.includes(runtime)) throw new Error('Standalone runtime script was not found in ' + entry);
  await fs.writeFile(page, html.replace(runtime, '<script src="/standalone-memory.js" defer></script>\n    ' + runtime + ' data-standalone'));
}
for (const file of ['LICENSE.md', 'AI-POLICY.md', 'THIRD-PARTY-NOTICES.md', 'CHANGELOG.md', 'SECURITY.md']) await fs.copyFile(path.join(root, file), path.join(stage, file));
await fs.writeFile(path.join(stage, 'README.md'), `# HexiGrid browser app\n\nServe the contents of this folder at the root of your own HTTPS website, then open that address in a modern browser. A localhost web server also works on the same device. Do not open index.html directly from the file manager.\n\nCreate a local browser passcode and connect your own model or agent. Use the browser's Install app or Add to Home Screen option for an app shortcut, where supported. The in-app Help contains setup guides and screenshots.\n\nStandalone browser data stays in its encrypted browser vault. Back it up before clearing site data; a forgotten browser passcode cannot be recovered.\n\nDesktop programs, computer control and scheduled tasks need a connected computer running HexiGrid. Some cloud providers do not allow direct browser requests; use their supported connection or a trusted host.\n\nDownload HexiGrid for other devices at https://github.com/Hexxis-Studios/HexiGrid-Downloads/releases\n`);
const archive = path.join(output, `HexiGrid-Browser-${pkg.version}.zip`);
if (process.platform !== 'win32') throw new Error('Run this archive builder on Windows. The resulting web files can be hosted on any platform.');
// Windows PowerShell's CreateFromDirectory stores backslashes as literal
// filename characters on Linux. Give each entry a portable relative path.
await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
  $ErrorActionPreference = 'Stop'
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $source = $env:HEXIGRID_WEB_ROOT
  $zip = [IO.Compression.ZipFile]::Open($env:HEXIGRID_WEB_ZIP, 'Create')
  try {
    foreach ($file in [IO.Directory]::EnumerateFiles($source, '*', 'AllDirectories')) {
      $entry = $file.Substring($source.Length + 1).Replace([char]92, [char]47)
      [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $file, $entry)
    }
  } finally { $zip.Dispose() }
`], { windowsHide: true, timeout: 120000, env: { ...process.env, HEXIGRID_WEB_ROOT: stage, HEXIGRID_WEB_ZIP: archive } });
console.log(JSON.stringify({ artifact: path.relative(root, archive).replaceAll('\\', '/'), files: files.length, bytes: (await fs.stat(archive)).size }));
