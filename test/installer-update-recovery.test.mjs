import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (file) => readFile(path.join(root, file), 'utf8');

test('Start Menu installer validates its launcher before requesting Windows registration', async () => {
  const source = await read('scripts/Install-HexiGrid-Launcher.ps1');
  assert.match(source, /Test-Path -LiteralPath \$launcher -PathType Leaf/);
  assert.ok(source.indexOf('Test-Path -LiteralPath $launcher') < source.indexOf('Get-Command powershell.exe'));
  assert.match(source, /CreateShortcut\(\$shortcutPath\)/);
  assert.match(source, /\$shortcut\.Save\(\)/);
  // Registration requires WScript.Shell on Windows; this harness never instantiates COM.
});

test('autostart installer declares a logon task and validates the watchdog before task cmdlets', async () => {
  const source = await read('scripts/Install-HexiGrid-Autostart.ps1');
  assert.match(source, /Test-Path -LiteralPath \$watchdog -PathType Leaf/);
  assert.ok(source.indexOf('Test-Path -LiteralPath $watchdog') < source.indexOf('New-ScheduledTaskAction'));
  assert.match(source, /New-ScheduledTaskTrigger -AtLogOn/);
  assert.match(source, /Register-ScheduledTask[\s\S]*-Force/);
  assert.match(source, /Start-ScheduledTask/);
  // OS task registration and reboot/sign-in behavior are intentionally not invoked.
});

test('Windows uninstall removes only its own sign-in entry and preserves it during upgrades', async () => {
  const source = await read('scripts/nsis/installer.nsh');
  const cleanup = source.match(/!macro customUnInstall[\s\S]*?!macroend/);
  assert.ok(cleanup, 'the NSIS uninstaller must define the startup cleanup hook');
  assert.match(cleanup[0], /\$\{ifNot\} \$\{isUpdated\}/);
  assert.match(cleanup[0], /ReadRegStr \$0 HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "\$\{APP_ID\}"/);
  assert.match(cleanup[0], /\$\{APP_EXECUTABLE_FILENAME\}.*--background/);
  assert.match(cleanup[0], /DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "\$\{APP_ID\}"/);
  assert.match(cleanup[0], /DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run" "\$\{APP_ID\}"/);
});

test('Windows Setup checks the exact installation before replacing or removing files', async () => {
  const source = await read('scripts/nsis/installer.nsh');
  const check = source.match(/!macro customCheckAppRunning\r?\n[\s\S]*?!macroend/)?.[0];
  assert.ok(check);
  assert.match(check, /CreateFileW\(w "\$INSTDIR\\\$\{APP_EXECUTABLE_FILENAME\}", i 0x40000000, i 7, p 0, i 3,/);
  assert.match(check, /SetErrorLevel 1\s+Quit/);
  assert.match(check, /CloseHandle/);
  assert.doesNotMatch(check, /KillProcess|taskkill|TerminateProcess/i);
});

test('compiled Setup guard ignores a same-name process elsewhere and rejects the busy target', {
  skip: process.platform !== 'win32' || !process.env.HEXIGRID_NSIS_QA_COMPILER,
  timeout: 20_000
}, async t => {
  const run = promisify(execFile);
  const temp = await realpath(os.tmpdir());
  const fixture = await mkdtemp(path.join(temp, 'hexigrid-nsis-guard-'));
  assert.equal(path.dirname(await realpath(fixture)), temp);
  const children = [];
  t.after(async () => {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) {
      const closed = once(child, 'close');
      child.kill();
      await closed;
    }
    await rm(fixture, { recursive: true, force: true });
  });
  const compile = async (name, program) => {
    const source = path.join(fixture, `${name}.nsi`);
    await writeFile(source, program);
    await run(process.env.HEXIGRID_NSIS_QA_COMPILER, ['/V2', source], { windowsHide: true });
  };
  const selected = path.join(fixture, 'selected copy');
  const unrelated = path.join(fixture, 'other copy');
  await Promise.all([mkdir(selected), mkdir(unrelated)]);
  const target = path.join(selected, 'HexiGrid.exe');
  const other = path.join(unrelated, 'HexiGrid.exe');
  const setup = path.join(fixture, 'Check.exe');
  const check = (await read('scripts/nsis/installer.nsh')).match(/!macro customCheckAppRunning\r?\n[\s\S]*?!macroend/)[0];
  // Use the same --updated flag implementation as the packaged Electron installer.
  const { NsisScriptGenerator } = await import('app-builder-lib/out/targets/nsis/nsisScriptGenerator.js');
  const generator = new NsisScriptGenerator();
  const plugins = process.env.HEXIGRID_NSIS_QA_PLUGINS || path.resolve(path.dirname(process.env.HEXIGRID_NSIS_QA_COMPILER),
    '..', 'nsis-resources-3.4.1', 'plugins', 'x86-unicode');
  generator.addPluginDir('x86-unicode', plugins);
  generator.include(path.join(root, 'node_modules/app-builder-lib/templates/nsis/include/StdUtils.nsh'));
  generator.flags(['updated']);
  const header = 'Name "HexiGrid installer fixture"\nRequestExecutionLevel user\nSilentInstall silent\n';
  await compile('child', `${header}OutFile "${target}"\nSection\nFileOpen $0 "$EXEDIR\\ready" w\nFileClose $0\nSleep 15000\nSectionEnd\n`);
  await compile('probe', `${header}Unicode true\nOutFile "${setup}"\n!include LogicLib.nsh\n${generator.build()}\n!define APP_EXECUTABLE_FILENAME "HexiGrid.exe"\n${check}\nSection\nStrCpy $INSTDIR "${selected}"\n!insertmacro customCheckAppRunning\nSectionEnd\n`);
  await copyFile(target, other);
  const launch = async executable => {
    const child = spawn(executable, [], { windowsHide: true, stdio: 'ignore' });
    children.push(child);
    await once(child, 'spawn');
    for (let attempt = 0; attempt < 50; attempt++) {
      if (await readFile(path.join(path.dirname(executable), 'ready')).catch(error => { if (error.code !== 'ENOENT') throw error; })) return child;
      await delay(20);
    }
    assert.fail('The disposable app did not reach its ready marker.');
  };
  const otherProcess = await launch(other);
  t.diagnostic(`Disposable unrelated app PID ${otherProcess.pid}, fixture ${fixture}`);
  await run(setup, [], { windowsHide: true });
  assert.equal(otherProcess.exitCode, null);
  const targetProcess = await launch(target);
  t.diagnostic(`Disposable target app PID ${targetProcess.pid}`);
  await assert.rejects(run(setup, [], { windowsHide: true }), error => error.code === 1);
  await assert.rejects(run(setup, ['--updated'], { windowsHide: true }), error => error.code === 1);
  assert.equal(targetProcess.exitCode, null);
  assert.equal(otherProcess.exitCode, null);
  const stopped = once(targetProcess, 'close');
  targetProcess.kill();
  await stopped;
  await run(setup, [], { windowsHide: true });
  assert.equal(otherProcess.exitCode, null);
});

test('Windows startup cleanup identity and command match the packaged app and notification shortcut', async () => {
  const [main, build, installer, launcher] = await Promise.all([
    read('desktop/main.cjs'), read('scripts/build-desktop.mjs'),
    read('scripts/nsis/installer.nsh'), read('scripts/Install-HexiGrid-Launcher.ps1')
  ]);
  const appId = main.match(/app\.setAppUserModelId\('([^']+)'\)/)?.[1];
  assert.ok(appId, 'the Windows shell must set its AppUserModelId');
  assert.equal(build.match(/appId:\s*'([^']+)'/)?.[1], appId, 'installer APP_ID must match the shell AppUserModelId');
  assert.equal(installer.match(/-AppUserModelId "([^"]+)"/)?.[1], appId, 'toast shortcut must use the same AppUserModelId');
  assert.equal(launcher.match(/\$appId\s*=\s*'([^']+)'/)?.[1], appId, 'launcher shortcut must use the same AppUserModelId');
  assert.match(main, /getLoginItemSettings\(\{ path: executable, args: \['--background'\] \}\)/);
  assert.match(main, /setLoginItemSettings\(\{ openAtLogin: enabled, path: executable, args: \['--background'\] \}\)/);
  assert.match(main, /process\.platform === 'win32' \? updateWindowsStartup\(app, process\.execPath, enabled\)/);
  assert.match(installer, /StrCpy \$1 .*APP_EXECUTABLE_FILENAME.*--background/);
});

test('control-room startup guards package, runtime, network TLS, and identity failures before browser launch', async () => {
  const source = await read('Start-Control-Room.ps1');
  assert.match(source, /server\.mjs or package\.json is missing/);
  assert.match(source, /package\.name -ne "hexigrid"/);
  assert.match(source, /Node\.js 22 or newer is required/);
  assert.match(source, /HEXIGRID_PORT must be a whole number/);
  assert.match(source, /if \(-not \$hasPfx -and -not \$hasPemPair\)/);
  assert.match(source, /Port \$port is already used by another or unverifiable program/);
  assert.match(source, /HexiGrid did not pass its startup identity check/);
  assert.match(source, /Stop-Process -Id \$started\.Id/);
  assert.ok(source.indexOf('Confirm-HexiGridIdentity $identity ([int]$listener.OwningProcess)') < source.indexOf('Start-Process "$address/"'));
});

async function runWorker({ cacheName, existing = [], failInstall = false }) {
  const [rawPolicySource, rawWorkerSource] = await Promise.all([read('public/pwa-policy.js'), read('public/sw.js')]);
  const policySource = rawPolicySource.replace(/hexigrid-shell-v\d+/, cacheName);
  const workerSource = rawWorkerSource.replace(/hexigrid-shell-v\d+/, cacheName);
  const entries = new Map(existing.map((name) => [name, new Map([['/', new Response(`old:${name}`)]])]));
  const listeners = new Map();
  const caches = {
    async open(name) {
      if (!entries.has(name)) entries.set(name, new Map());
      const store = entries.get(name);
      return {
        async addAll(paths) {
          for (const asset of paths) {
            if (failInstall && asset === '/app.js') throw new Error('synthetic upgrade fetch failure');
            store.set(asset, new Response(`new:${asset}`));
          }
        },
        async put(request, response) { store.set(new URL(request.url).pathname, response); }
      };
    },
    async keys() { return [...entries.keys()]; },
    async delete(name) { return entries.delete(name); },
    async match(request, { cacheName } = {}) {
      const key = typeof request === 'string' ? request : new URL(request.url).pathname;
      for (const [name, store] of entries) if ((!cacheName || name === cacheName) && store.has(key)) return store.get(key);
      return undefined;
    }
  };
  const self = { location: { origin: 'https://hexigrid.local' }, clients: { async claim() {} }, async skipWaiting() {}, addEventListener(name, fn) { listeners.set(name, fn); } };
  const context = vm.createContext({ self, caches, Response, URL, fetch: async () => { throw new TypeError('offline'); }, importScripts() { vm.runInContext(policySource, context); self.HexiGridPwaPolicy = context.HexiGridPwaPolicy; } });
  context.globalThis = context;
  vm.runInContext(workerSource.replace(/hexigrid-shell-v\d+/, cacheName), context);
  return { listeners, caches, entries };
}

test('service-worker version upgrade failure preserves the previous offline shell', async () => {
  const { listeners, entries } = await runWorker({ cacheName: 'hexigrid-shell-v-next', existing: ['hexigrid-shell-v-old'], failInstall: true });
  let install;
  listeners.get('install')({ waitUntil(promise) { install = promise; } });
  await assert.rejects(install, /synthetic upgrade fetch failure/);
  assert.ok(entries.has('hexigrid-shell-v-old'));
  assert.equal((await entries.get('hexigrid-shell-v-old').get('/').text()), 'old:hexigrid-shell-v-old');
  // Browser lifecycle does not activate a worker whose install promise rejected.
});

test('successful worker activation retires old shell caches after the new version installs', async () => {
  const { listeners, entries } = await runWorker({ cacheName: 'hexigrid-shell-v-new', existing: ['hexigrid-shell-v-old', 'other-app'] });
  let install; listeners.get('install')({ waitUntil(promise) { install = promise; } }); await install;
  assert.ok(entries.has('hexigrid-shell-v-old'));
  let answer;
  listeners.get('fetch')({ request: { method: 'GET', mode: 'navigate', url: 'https://hexigrid.local/' }, respondWith(response) { answer = response; } });
  assert.equal(await (await answer).text(), 'new:/', 'only this worker’s shell can answer during activation');
  let activate; listeners.get('activate')({ waitUntil(promise) { activate = promise; } }); await activate;
  assert.deepEqual([...entries.keys()], ['other-app', 'hexigrid-shell-v-new']);
  assert.ok(entries.get('hexigrid-shell-v-new').has('/app.js'));
});

test('Start Menu registration remains separate from explicit local release rollback', async () => {
  const scripts = await readFile(path.join(root, 'scripts', 'Install-HexiGrid-Launcher.ps1'), 'utf8');
  const packageJson = JSON.parse(await read('package.json'));
  assert.equal(packageJson.name, 'hexigrid');
  assert.doesNotMatch(scripts, /rollback|restore previous/i);
});
