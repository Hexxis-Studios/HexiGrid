import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import builder from 'electron-builder';
import { DOT_PAIRING_ENABLED } from '../public/workspace-navigation.mjs';
import { extractFile } from '@electron/asar';
import { prepareLocalRelease } from './prepare-local-release.mjs';
import { trackWindowsStaging } from './build-staging.mjs';
import { desktopNotices } from './build-dependency-notices.mjs';
import { buildDeskDive, verifyDeskDive } from './build-deskdive.mjs';
import { BRAND } from '../lib/brand.mjs';
import { runtimeSourceDigest } from '../lib/runtime-source.mjs';
import { agentLinkSkillBundle } from '../lib/agent-link-skill-bundle.mjs';
import { GOOGLE_DESKTOP_CLIENT_ID, publicGoogleDesktopRegistration } from '../lib/google-agent-drive.mjs';
import { attachWindowsVmSource, verifyWindowsVmSource, windowsVmSourceSha256 } from './build-windows-vm-source.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const includeWindowsGuest = process.platform === 'win32' && process.argv.includes('--with-experimental-hexos');
const hexosDirectory = process.env.HEXIGRID_DESKTOP_HEXOS_DIR
  ? path.resolve(process.env.HEXIGRID_DESKTOP_HEXOS_DIR)
  : path.join(root, 'releases', 'hexos');
const hexosImage = path.join(hexosDirectory, 'hexos-amd64.iso');
const hexosStorageSeed = path.join(hexosDirectory, 'hexos-storage.raw.gz');
const hexosImageStat = includeWindowsGuest ? await fs.stat(hexosImage).catch(() => null) : null;
const qemuRoot = process.env.HEXIGRID_DESKTOP_QEMU_DIR
  ? path.resolve(process.env.HEXIGRID_DESKTOP_QEMU_DIR)
  : path.join(process.env.ProgramFiles || 'C:\\Program Files', 'qemu');
const qemuExecutables = ['qemu-system-x86_64.exe', 'qemu-img.exe'];
const qemuRequiredFiles = [...qemuExecutables, 'COPYING', 'COPYING.LIB', 'README.rst',
  'share/edk2-licenses.txt', 'share/edk2-x86_64-code.fd', 'share/edk2-i386-vars.fd'];
const qemuOpenSslLicense = 'OPENSSL-LICENSE.txt';
const qemuOpenSslLicensePath = path.join(root, 'integrations', 'hexos', qemuOpenSslLicense);
const qemuVersions = {};
const qemuInputs = new Map();
const qemuFileHashes = {};
const checkWindowsVmInputs = process.argv.includes('--check-windows-vm-inputs');
if (checkWindowsVmInputs && process.platform !== 'win32') throw new Error('Windows VM input checks require a Windows host.');
let vmSourceArchive;
if (includeWindowsGuest || checkWindowsVmInputs) {
  for (const file of qemuRequiredFiles) {
    try { await fs.access(path.join(qemuRoot, file)); }
    catch (cause) { throw new Error(`QEMU input is missing ${file} in ${qemuRoot}.`, { cause }); }
  }
  const rootEntries = await fs.readdir(qemuRoot, { withFileTypes: true });
  for (const entry of rootEntries) {
    if (entry.isFile() && (qemuRequiredFiles.includes(entry.name) ||
        /^(?:COPYING.*|(?:OPENSSL-)?LICENSE(?:\.txt)?|.*\.dll)$/i.test(entry.name))) {
      qemuInputs.set(entry.name, path.join(qemuRoot, entry.name));
    }
    if (entry.isDirectory() && ['lib', 'share', 'notices'].includes(entry.name)) {
      for (const item of await fs.readdir(path.join(qemuRoot, entry.name), { recursive: true, withFileTypes: true })) {
        if (!item.isFile() && !item.isSymbolicLink()) continue;
        const input = path.join(item.parentPath, item.name);
        qemuInputs.set(path.relative(qemuRoot, input).replaceAll('\\', '/'), input);
      }
    }
  }
  for (const file of qemuRequiredFiles) qemuInputs.set(file, path.join(qemuRoot, file));
  // Keep the old host OpenSSL notice for the legacy bundle that actually used it.
  if (qemuInputs.has('libcrypto-3-x64.dll') && !qemuInputs.has(qemuOpenSslLicense)) {
    qemuInputs.set(qemuOpenSslLicense, qemuOpenSslLicensePath);
  }
  for (const [file, input] of qemuInputs) qemuFileHashes[file] = await fileSha256(input);
  vmSourceArchive = await verifyWindowsVmSource(process.env.HEXIGRID_DESKTOP_QEMU_SOURCE_TAR, qemuFileHashes, fileSha256);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== 'path'));
  env.PATH = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  for (const file of qemuExecutables) {
    try {
      const { stdout } = await promisify(execFile)(path.join(qemuRoot, file), ['--version'],
        { cwd: qemuRoot, env, windowsHide: true, timeout: 10000 });
      qemuVersions[file] = stdout.split(/\r?\n/, 1)[0].trim();
      if (!qemuVersions[file]) throw new Error('No QEMU version was reported.');
    } catch (cause) {
      throw new Error(`QEMU preflight could not launch ${file} in ${qemuRoot}. Check the runtime's bundled DLLs.`, { cause });
    }
  }
  if (checkWindowsVmInputs) {
    console.log(`Verified ${qemuInputs.size} Windows VM runtime files and the matching source archive.`);
    process.exit(0);
  }
}
if (includeWindowsGuest && !hexosImageStat?.isFile()) {
  throw new Error(`Stage the HexOS ISO at ${hexosImage} before packaging Windows.`);
}
if (hexosImageStat && (hexosImageStat.size === 0 || hexosImageStat.size > 0x7fffffff)) {
  throw new Error('The Windows installer needs a nonempty HexOS ISO below 2 GiB for its image size check.');
}
const hexosStorageStat = includeWindowsGuest ? await fs.stat(hexosStorageSeed).catch(() => null) : null;
if (includeWindowsGuest && (!hexosStorageStat?.isFile() || hexosStorageStat.size === 0)) {
  throw new Error('Stage a nonempty HexOS writable storage seed beside the guest ISO before packaging Windows.');
}
const NODE_VERSION = '24.14.0';
const platform = process.platform;
const rid = platform === 'win32' ? 'win-x64' : platform === 'linux' ? 'linux-x64' : null;
if (!rid || process.arch !== 'x64') throw new Error('Desktop packaging currently supports Windows x64 and Linux x64.');

const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
// A clean desktop install must be able to start Gmail authorization.
const registrationFile = process.env.HEXIGRID_GOOGLE_PUBLIC_DESKTOP_REGISTRATION;
let googleRegistration = null;
if (registrationFile) {
  let registration;
  try { registration = JSON.parse(await fs.readFile(registrationFile, 'utf8')); }
  catch { throw new Error('Could not read the dedicated Google Desktop registration JSON.'); }
  googleRegistration = publicGoogleDesktopRegistration(registration);
}
if (process.argv.includes('--for-public-release') && !googleRegistration) {
  throw new Error('Set HEXIGRID_GOOGLE_PUBLIC_DESKTOP_REGISTRATION to the separate public Desktop registration before packaging for release.');
}
const googleDesktopClientId = googleRegistration?.clientId || process.env.HEXIGRID_GOOGLE_DESKTOP_CLIENT_ID || GOOGLE_DESKTOP_CLIENT_ID;
if (!/^[a-zA-Z0-9-]+\.apps\.googleusercontent\.com$/.test(googleDesktopClientId ?? '')) {
  throw new Error('Desktop packaging requires a valid public Google OAuth client ID for Gmail authorization.');
}
const sourceDigest = await runtimeSourceDigest(root);
const hexosImageSha256 = hexosImageStat ? await fileSha256(hexosImage) : null;
const hexosStorageSha256 = hexosStorageStat ? await fileSha256(hexosStorageSeed) : null;
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const output = path.join(root, 'releases', `${platform === 'win32' ? 'windows' : 'linux'}-${pkg.version}-${stamp}`);
await fs.mkdir(path.dirname(output), { recursive: true });
await fs.mkdir(output, { recursive: false });
const stage = path.join(output, 'build');
await fs.mkdir(stage);
const shellRoot = path.join(stage, 'shell');
await fs.mkdir(shellRoot);
const shellFiles = ['entry.cjs', 'main.cjs', 'preload.cjs', 'engine.cjs', 'policy.cjs', 'autostart.cjs', 'host.cjs', 'entertainment-games.cjs', 'embedded-browser.cjs', 'browser-worker.cjs', 'guest-workspace.cjs', 'guest-preload.cjs', 'app-update.cjs', 'package.json'];
const browserFiles = ['browser.html', 'browser.js', 'browser.css', 'preload.cjs'];
const browserSource = 'integrations/hexos/browser';
const browserStage = path.join(stage, 'hexos-browser');
const windowsInputs = ['scripts/Set-HexiGridToastShortcut.ps1', 'scripts/nsis/installer.nsh'];
const shellInputs = new Map(await Promise.all([
  ...shellFiles.map(file => `desktop/${file}`),
  ...browserFiles.map(file => `${browserSource}/${file}`),
  ...(platform === 'win32' ? windowsInputs : [])
].map(async file => [file, await fs.readFile(path.join(root, file))])));
for (const file of shellFiles) {
  await fs.writeFile(path.join(shellRoot, file), shellInputs.get(`desktop/${file}`));
}
await fs.mkdir(browserStage);
for (const file of browserFiles) {
  await fs.writeFile(path.join(browserStage, file), shellInputs.get(`${browserSource}/${file}`));
}
const [toastInput, nsisInput] = windowsInputs.map(file => path.join(stage, path.basename(file)));
if (platform === 'win32') {
  await fs.writeFile(toastInput, shellInputs.get(windowsInputs[0]));
  const guestDefines = includeWindowsGuest ? `!define HEXOS_ISO_BYTES ${hexosImageStat.size}\n` +
    `!define HEXOS_ISO_SHA256 "${hexosImageSha256}"\n` +
    `!define HEXOS_ISO_KIB ${Math.ceil(hexosImageStat.size / 1024)}\n` : '';
  await fs.writeFile(nsisInput, guestDefines + shellInputs.get(windowsInputs[1]));
}
const shellPackage = JSON.parse(await fs.readFile(path.join(shellRoot, 'package.json'), 'utf8'));
shellPackage.version = pkg.version;
shellPackage.productName = BRAND.name;
shellPackage.hexigridAgentDriveClientId = googleDesktopClientId;
if (googleRegistration) shellPackage.hexigridGoogleNativeClientValue = googleRegistration.clientValue;
if (platform === 'linux') {
  shellPackage.desktopName = BRAND.name.toLowerCase();
  shellPackage.homepage = 'https://github.com/Hexxis-Studios/HexiGrid';
}
await fs.writeFile(path.join(shellRoot, 'package.json'), JSON.stringify(shellPackage, null, 2));

console.log('Preparing the allowlisted application with production dependencies.');
const engineId = `desktop-engine-${platform}-${stamp}`;
await prepareLocalRelease({ sourceRoot: root, managerRoot: root, id: engineId, installDependencies: true });
const engineRoot = path.join(root, 'releases', engineId);
async function verifyLinkFiles(directory) {
  const bundle = await agentLinkSkillBundle(path.join(directory, 'integrations/hexigrid-link'), directory);
  const source = await agentLinkSkillBundle(path.join(root, 'integrations/hexigrid-link'), root);
  if (bundle.files.some((file, index) => file.sha256 !== source.files[index].sha256)) {
    throw new Error('Desktop Link files differ from the source bundle.');
  }
}
await verifyLinkFiles(engineRoot);
if (await runtimeSourceDigest(engineRoot) !== sourceDigest) {
  throw new Error('The staged desktop engine differs from the starting source. Rebuild after source edits are complete.');
}

console.log('Building the local DeskDive desktop helper.');
const deskDive = await buildDeskDive(engineRoot);

console.log('Building the self-contained browser-call companion.');
const nativeOutput = path.join(engineRoot, 'integrations/call-browser/native-host');
await promisify(execFile)('dotnet', ['publish', path.join(engineRoot, 'integrations/call-browser/native/CallChatHost.csproj'),
  '-c', 'Release', '-r', rid, '--self-contained', 'true', '-o', nativeOutput,
  '-p:PublishSingleFile=true', '-p:DebugType=None', '-p:DebugSymbols=false',
  '-p:IncludeNativeLibrariesForSelfExtract=true', `-p:BaseIntermediateOutputPath=${path.join(stage, 'host-obj')}${path.sep}`,
  `-p:OutputPath=${path.join(stage, 'host-bin')}${path.sep}`],
{ windowsHide: true, timeout: 180000, maxBuffer: 4 * 1024 * 1024 });
const restore = JSON.parse(await fs.readFile(path.join(stage, 'host-obj/project.assets.json'), 'utf8'));
const runtime = restore.project.frameworks.net9_0 || restore.project.frameworks['net9.0'];
const runtimePackage = `Microsoft.NETCore.App.Runtime.${rid}`;
const runtimeVersion = runtime.downloadDependencies.find(item => item.name.toLowerCase() === runtimePackage.toLowerCase())
  ?.version.replace(/[\[\] ]/g, '').split(',')[0];
if (!runtimeVersion) throw new Error('The native helper runtime package could not be verified.');
const packageCache = Object.keys(restore.packageFolders)[0];
const runtimePackageDir = path.join(packageCache, runtimePackage.toLowerCase(), runtimeVersion);
for (const name of ['LICENSE.TXT', 'THIRD-PARTY-NOTICES.TXT']) {
  const source = path.join(runtimePackageDir, name);
  if (await fs.stat(source).then(item => item.isFile()).catch(() => false)) await fs.copyFile(source, path.join(nativeOutput, name));
}
if (platform === 'linux') await fs.chmod(path.join(nativeOutput, 'HexiGridCallChatHost'), 0o755);

const nodeName = platform === 'win32' ? `node-v${NODE_VERSION}-win-x64.zip` : `node-v${NODE_VERSION}-linux-x64.tar.xz`;
const base = `https://nodejs.org/dist/v${NODE_VERSION}/`;
const cachedNodeArchive = process.env.HEXIGRID_DESKTOP_NODE_ARCHIVE;
console.log(`Verifying ${cachedNodeArchive ? 'the supplied' : 'the downloaded'} Node.js ${NODE_VERSION} archive against nodejs.org.`);
async function download(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(180000), redirect: 'error' });
  if (!response.ok) throw new Error('An official runtime download was unavailable.');
  return Buffer.from(await response.arrayBuffer());
}
const sums = (await download(`${base}SHASUMS256.txt`)).toString('utf8');
const expected = sums.split(/\r?\n/).find(line => line.trim().endsWith(` ${nodeName}`))?.split(/\s+/)[0];
if (!/^[a-f0-9]{64}$/.test(expected || '')) throw new Error('The official Node runtime checksum is missing.');
const bytes = cachedNodeArchive ? await fs.readFile(path.resolve(cachedNodeArchive)) : await download(`${base}${nodeName}`);
if (crypto.createHash('sha256').update(bytes).digest('hex') !== expected) throw new Error('Node runtime checksum mismatch.');
const archive = path.join(stage, nodeName);
await fs.writeFile(archive, bytes, { flag: 'wx' });
const runtimeStage = path.join(stage, 'node');
await fs.mkdir(runtimeStage);
if (platform === 'win32') {
  await promisify(execFile)('tar.exe', ['-xf', archive, '-C', runtimeStage], { windowsHide: true, timeout: 120000 });
} else {
  await promisify(execFile)('tar', ['-xJf', archive, '-C', runtimeStage], { timeout: 120000, maxBuffer: 1024 * 1024 });
}
const runtimeRoot = path.join(runtimeStage, `node-v${NODE_VERSION}-${rid}`);
const runtimeBinary = path.join(runtimeRoot, ...(platform === 'win32' ? ['node.exe'] : ['bin', 'node']));
const version = await promisify(execFile)(runtimeBinary, ['--version'], { windowsHide: true });
if (version.stdout.trim() !== `v${NODE_VERSION}`) throw new Error('Bundled Node runtime identity mismatch.');

process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
const { build, Platform, Arch } = builder;
const target = platform === 'win32' ? Platform.WINDOWS.createTarget(['nsis'], Arch.x64) : Platform.LINUX.createTarget(['AppImage', 'deb'], Arch.x64);
const buildResources = path.join(stage, 'resources');
await fs.mkdir(buildResources);
if (platform === 'linux') {
  const iconDir = path.join(buildResources, 'linux-icons');
  await fs.mkdir(iconDir);
  await fs.copyFile(path.join(root, 'public', 'icon-512.png'), path.join(iconDir, '512x512.png'));
}
const retireStaging = platform === 'win32' && trackWindowsStaging(root, pkg.version, stamp);
console.log(`Building the ${platform === 'win32' ? 'Windows installer' : 'Linux AppImage'}. Publishing is disabled.`);
const artifacts = await build({ projectDir: shellRoot, targets: target, publish: 'never', config: {
  appId: 'Hexxis.Studios.HexiGrid', productName: BRAND.name,
  directories: { app: shellRoot, output: path.join(output, 'artifacts'), buildResources },
  electronVersion: pkg.devDependencies.electron, npmRebuild: false, asar: true,
  files: shellFiles,
  extraResources: [
    ...(includeWindowsGuest ? [
      { from: qemuRoot, to: 'qemu', filter: [...qemuInputs]
        .filter(([, input]) => input !== qemuOpenSslLicensePath).map(([file]) => file) },
      ...(qemuInputs.get(qemuOpenSslLicense) === qemuOpenSslLicensePath
        ? [{ from: qemuOpenSslLicensePath, to: `qemu/${qemuOpenSslLicense}` }] : []),
      { from: hexosStorageSeed, to: 'guests/hexos-storage.raw.gz' }
    ] : []),
    { from: engineRoot, to: 'engine', filter: ['**/*', '!**/__pycache__/**', '!**/*.pyc', '!**/*.pdb',
      '!integrations/call-browser/native/bin/**', '!integrations/call-browser/native/obj/**'] },
    { from: browserStage, to: 'hexos-browser', filter: browserFiles },
    ...(platform === 'win32' ? [{ from: toastInput,
      to: 'notification/Set-HexiGridToastShortcut.ps1' }] : []),
    // electron-builder deliberately excludes a root-level node_modules directory.
    // Map its contents from their own root so the self-contained engine retains its
    // production dependencies without disabling the builder's normal exclusions.
    { from: path.join(engineRoot, 'node_modules'), to: 'engine/node_modules', filter: ['**/*'] },
    ...(platform === 'win32'
      ? [{ from: runtimeRoot, to: 'runtime', filter: ['node.exe', 'LICENSE'] }]
      : [{ from: runtimeRoot, to: 'runtime', filter: ['bin/node', 'LICENSE'] }])
  ],
  ...(platform === 'win32' ? {
    win: { target: ['nsis'], icon: path.join(root, 'public', 'icon-512.png'), signExecutable: false },
    nsis: { oneClick: false, perMachine: false, allowElevation: false, allowToChangeInstallationDirectory: true,
      createDesktopShortcut: true, createStartMenuShortcut: true, deleteAppDataOnUninstall: false,
      include: nsisInput,
      artifactName: '${productName}-Setup-${version}-${arch}.${ext}' }
  } : {
    // Append to electron-builder's native dependencies. The shared library alone lacks secret-tool.
    deb: { fpm: ['-d', 'libsecret-tools', '-d', 'gnome-keyring | org.freedesktop.secrets', '-d', 'libatspi2.0-0 | libatspi2.0-0t64', '-d', 'at-spi2-core'] },
    linux: { target: ['AppImage', 'deb'], icon: path.join(buildResources, 'linux-icons'), category: 'Utility', maintainer: 'Hexxis Studios', syncDesktopName: true,
      artifactName: '${productName}-${version}-${arch}.${ext}' }
  })
} });

if (platform === 'linux') {
  const { secureAppImage } = await import('./build-linux-appimage.mjs');
  await secureAppImage(artifacts.find(file => file.endsWith('.AppImage')), stage);
}
const unpackedDir = path.join(output, 'artifacts', platform === 'win32' ? 'win-unpacked' : 'linux-unpacked');
const packagedEngineRoot = path.join(unpackedDir, 'resources', 'engine');
const packagedNode = path.join(unpackedDir, 'resources', 'runtime', ...(platform === 'win32' ? ['node.exe'] : ['bin', 'node']));
await promisify(execFile)(packagedNode, ['--input-type=module', '-e', "await import('./lib/mcp-http-response.mjs');await import('./lib/dot-stable-relay.mjs')"],
  { cwd: packagedEngineRoot, windowsHide: true, timeout: 30000 });

const packagedSourceDigest = await runtimeSourceDigest(packagedEngineRoot);
await verifyDeskDive(packagedEngineRoot, deskDive);
await verifyLinkFiles(packagedEngineRoot);
const dependencyNotices = await desktopNotices(packagedEngineRoot);
for (const issue of dependencyNotices.review) console.warn('Notice review: ' + issue);
const packagedShell = path.join(unpackedDir, 'resources', 'app.asar');
const desktopInputHashes = {};
for (const [file, bytes] of shellInputs) {
  if (!(await fs.readFile(path.join(root, file))).equals(bytes)) {
    throw new Error(`Desktop build input changed during packaging: ${file}`);
  }
  desktopInputHashes[file] = crypto.createHash('sha256').update(bytes).digest('hex');
  const packaged = file === windowsInputs[0]
    ? await fs.readFile(path.join(unpackedDir, 'resources', 'notification', path.basename(file)))
    : file.startsWith(browserSource + '/')
      ? await fs.readFile(path.join(unpackedDir, 'resources', 'hexos-browser', path.basename(file)))
      : file.startsWith('desktop/') && file !== 'desktop/package.json'
      ? extractFile(packagedShell, path.basename(file))
      : null;
  if (packaged && !packaged.equals(bytes)) throw new Error(`Packaged desktop file differs from its input: ${file}`);
}
const packagedShellPackage = JSON.parse(extractFile(packagedShell, 'package.json'));
if (packagedShellPackage.hexigridAgentDriveClientId !== googleDesktopClientId) {
  throw new Error('The packaged app is missing its configured Google OAuth client ID for Gmail.');
}
if (packagedShellPackage.hexigridGoogleNativeClientValue !== googleRegistration?.clientValue) {
  throw new Error('The packaged desktop registration differs from the intended build configuration.');
}
if (packagedShellPackage.version !== pkg.version || packagedShellPackage.main !== shellPackage.main) {
  throw new Error('Packaged desktop entry point or version differs from the build configuration.');
}
if (packagedSourceDigest !== sourceDigest || await runtimeSourceDigest(root) !== sourceDigest) {
  throw new Error('The packaged desktop engine differs from the working source. Rebuild after source edits are complete.');
}
async function fileSha256(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
const stagedImage = includeWindowsGuest ? path.join(output, 'artifacts', path.basename(hexosImage)) : null;
let vmSourceCompanion;
if (stagedImage) {
  const qemuOutput = path.join(unpackedDir, 'resources', 'qemu');
  const packagedFiles = (await fs.readdir(qemuOutput, { recursive: true, withFileTypes: true }))
    .filter(item => !item.isDirectory())
    .map(item => path.relative(qemuOutput, path.join(item.parentPath, item.name)).replaceAll('\\', '/'));
  if (packagedFiles.length !== qemuInputs.size || packagedFiles.some(file => !qemuInputs.has(file))) {
    throw new Error('Packaged QEMU file list differs from the verified inputs.');
  }
  for (const [file, hash] of Object.entries(qemuFileHashes)) {
    if (await fileSha256(path.join(qemuOutput, file)) !== hash) throw new Error(`Packaged QEMU file differs from its input: ${file}`);
  }
  // Keep the image beside Setup to stay below the NSIS embedded payload limit.
  await fs.copyFile(hexosImage, stagedImage);
  if ((await fs.stat(stagedImage)).size !== hexosImageStat.size || await fileSha256(stagedImage) !== hexosImageSha256) {
    throw new Error('The HexOS image changed during Windows packaging. Rebuild with a stable image.');
  }
  const packagedSeed = path.join(unpackedDir, 'resources', 'guests', path.basename(hexosStorageSeed));
  if ((await fs.stat(packagedSeed)).size !== hexosStorageStat.size ||
      await fileSha256(packagedSeed) !== hexosStorageSha256 || await fileSha256(hexosStorageSeed) !== hexosStorageSha256) {
    throw new Error('The HexOS writable storage seed changed during Windows packaging.');
  }
  artifacts.push(stagedImage);
  const setups = artifacts.filter(file => path.extname(file).toLowerCase() === '.exe');
  if (setups.length !== 1) throw new Error('Expected one Windows Setup to match the VM source archive.');
  const sourceOutput = await attachWindowsVmSource(vmSourceArchive, path.dirname(stagedImage), fileSha256);
  vmSourceCompanion = {
    file: path.basename(sourceOutput), sha256: windowsVmSourceSha256,
    setupSha256: await fileSha256(setups[0]), runtimeFiles: qemuInputs.size,
  };
  const companionOutput = path.join(path.dirname(stagedImage), 'VM-SOURCE-COMPANION.json');
  await fs.writeFile(companionOutput, JSON.stringify(vmSourceCompanion, null, 2), { flag: 'wx' });
  artifacts.push(sourceOutput, companionOutput);
}
const report = { version: pkg.version, platform, arch: 'x64', electron: pkg.devDependencies.electron,
  node: NODE_VERSION, browserHelperRuntime: runtimeVersion, nodeArchive: nodeName, nodeArchiveSha256: expected,
  sourceDigest, packagedSourceDigest, desktopInputHashes, dependencyNotices, deskDive, publicGoogleDesktopRegistration: Boolean(googleRegistration),
  ...(stagedImage ? { qemuVersions, qemuFileHashes, vmSourceCompanion } : {}),
  ...(hexosStorageStat ? { hexosStorageSeed: { file: 'resources/guests/hexos-storage.raw.gz',
    sha256: hexosStorageSha256, bytes: hexosStorageStat.size } } : {}),
  dotPairingEnabled: DOT_PAIRING_ENABLED, signed: false, published: false,
  artifacts: await Promise.all(artifacts.map(async file => {
    const priorHash = file === stagedImage ? hexosImageSha256 :
      path.basename(file) === vmSourceCompanion?.file ? vmSourceCompanion.sha256 : null;
    return { file: path.relative(root, file).replaceAll('\\', '/'),
      sha256: priorHash || await fileSha256(file), bytes: (await fs.stat(file)).size };
  })) };
await fs.writeFile(path.join(output, 'build-report.json'), JSON.stringify(report, null, 2));
if (retireStaging) await retireStaging();
console.log(JSON.stringify(report, null, 2));
