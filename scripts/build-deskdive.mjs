import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const root = fileURLToPath(new URL('..', import.meta.url));
const host = process.platform + '-' + process.arch;
const executable = 'hexigrid-desktop' + (process.platform === 'win32' ? '.exe' : '');
const relative = path.join('integrations', 'deskdive', 'bin', host);
const platform = { win32: 'windows', linux: 'linux', darwin: 'macos' }[process.platform];
const arch = { x64: 'x86_64', arm64: 'aarch64' }[process.arch];
const run = (command, args, options) => exec(command, args, { windowsHide: true, timeout: 1200000, maxBuffer: 16 * 1024 * 1024, ...options });
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

async function notices(packages) {
  const result = [];
  const extra = new Set(['harfrust-0.5.2', 'dasp_sample-0.11.0']);
  for (const pkg of packages) {
    if (!pkg.source) continue;
    const name = pkg.name + '-' + pkg.version;
    const dir = path.dirname(pkg.manifest_path);
    const entries = await readdir(dir, { withFileTypes: true });
    const files = entries.filter(e => e.isFile() && /^(?:LICEN[CS]E|COPYING|COPYRIGHT|UNLICENSE|NOTICE)(?:[-_.]|$)/i.test(e.name))
      .map(e => path.join(dir, e.name)).sort();
    if (!files.length && extra.has(name)) files.push(path.join(root, 'docs', 'licenses', name + '-MIT.txt'));
    if (!files.length && !pkg.license) throw new Error('Missing license for ' + name);
    result.push([name, pkg.license, pkg.repository || 'https://crates.io/crates/' + pkg.name + '/' + pkg.version,
      ...(await Promise.all(files.map(file => readFile(file, 'utf8'))))].join('\n'));
  }
  return result.join('\n\n');
}

export async function verifyDeskDive(engine, expected) {
  const folder = path.join(engine, relative);
  const bin = path.join(folder, executable);
  const bytes = await readFile(bin);
  if (platform === 'windows' && /\b(?:vcruntime|msvcp)14\d(?:_\d+)?\.dll\x00/i.test(bytes.toString('latin1'))) {
    throw new Error('The desktop helper requires a separate Visual C++ runtime.');
  }
  const { stdout } = await run(bin, ['--version'], { timeout: 10000 });
  if (stdout.trim() !== 'HexiGrid DeskDive 0.4.2 ' + platform + ' ' + arch) throw new Error('Wrong native desktop helper.');
  const result = { version: '0.4.2', host, sha256: hash(bytes),
    noticesSha256: hash(await readFile(path.join(folder, 'NOTICES.txt'))) };
  if (expected && (expected.sha256 !== result.sha256 || expected.noticesSha256 !== result.noticesSha256)) {
    throw new Error('DeskDive package differs from the verified build.');
  }
  return result;
}

export async function buildDeskDive(engine = root) {
  if (!platform || !arch) throw new Error('No DeskDive build for ' + host);
  const cwd = path.join(root, 'integrations', 'deskdive');
  const triple = (await run('rustc', ['-vV'], { cwd })).stdout.match(/^host: (\S+)/m)?.[1];
  if (!triple?.startsWith(arch + '-')) throw new Error('DeskDive requires a native Rust toolchain for ' + host);
  const target = path.resolve(process.env.CARGO_TARGET_DIR || path.join(cwd, 'target'));
  const options = { cwd, env: { ...process.env, CARGO_TARGET_DIR: target } };
  const args = ['build', '--release', '--locked', '--jobs', '4'];
  const msvc = triple.endsWith('-windows-msvc');
  if (msvc) {
    // A clean Windows install need not have the VC++ redistributable.
    // Target only the binary and its dependencies, leaving host macros alone.
    args.push('--target', triple);
    const env = options.env;
    if (env.CARGO_ENCODED_RUSTFLAGS) env.CARGO_ENCODED_RUSTFLAGS += '\x1f-Ctarget-feature=+crt-static';
    else env.RUSTFLAGS = [env.RUSTFLAGS, '-Ctarget-feature=+crt-static'].filter(Boolean).join(' ');
  }
  await run('cargo', args, options);
  const { packages } = JSON.parse((await run('cargo', ['metadata', '--format-version', '1', '--locked', '--filter-platform', triple], options)).stdout);
  const folder = path.join(engine, relative);
  const bin = path.join(folder, executable);
  await mkdir(folder, {recursive:true});
  await writeFile(path.join(folder, 'NOTICES.txt'), await notices(packages));
  await copyFile(path.join(target, msvc ? triple : '', 'release', executable), bin);
  if (platform !== 'windows') await chmod(bin, 0o755);
  return verifyDeskDive(engine);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(await buildDeskDive());
}
