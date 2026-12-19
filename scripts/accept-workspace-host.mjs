// Linux user manager acceptance. A temporary runtime unit never enables login startup.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { availablePort, initializeOwner, runHost, serviceUnit } from './workspace-host.mjs';

assert.equal(process.platform, 'linux');
const runtime = process.env.XDG_RUNTIME_DIR;
assert.ok(runtime && path.isAbsolute(runtime));
const ctl = (...args) => execFileSync('systemctl', ['--user', '--no-pager', ...args], { encoding: 'utf8' }).trim();
assert.equal(ctl('list-units', '--all', '--no-legend', 'hexigrid-qa-host-*.service'), '');
const data = await mkdtemp(path.join(runtime, 'hexigrid-qa-host-'));
const name = path.basename(data) + '.service';
const file = path.join(runtime, 'systemd/user', name);
const engine = path.resolve(import.meta.dirname, '../server.mjs');
const port = await availablePort();
const origin = 'http://127.0.0.1:' + port;
const unit = serviceUnit({ executable: process.execPath, engine, data, port });
const host = action => runHost(action, action === 'enable' ? data : undefined, name);
const mainPid = () => Number(ctl('show', name, '-p', 'MainPID', '--value'));
const password = 'public-disposable-QA-fixture-only';
const missing = error => { if (error.code !== 'ENOENT') throw error; };
try {
  console.log({ test: process.pid, data, name, port });
  process.env.HEXIGRID_DISABLE_OS_VAULT = '1'; // Never add the fixture's key to a personal keyring.
  const recovery = await initializeOwner(data, password);
  assert.ok(/^[A-Z0-9_-]{27}$/.test(recovery));
  const saved = await readFile(path.join(data, 'control-room.json'), 'utf8');
  assert.equal(JSON.parse(saved).format, 'hexigrid-local-state');
  assert.ok(!saved.includes(password) && !saved.includes(recovery));
  await assert.rejects(initializeOwner(data, password), /empty workspace/);
  assert.ok(saved === await readFile(path.join(data, 'control-room.json'), 'utf8'));
  await writeFile(path.join(data, 'desktop-engine-port'), String(port), { flag: 'wx', mode: 0o600 });
  await host('enable');
  await assert.rejects(availablePort(port), /unavailable/);
  await host('status');
  let priorPid;
  for (const action of ['start','restart','recover']) {
    if (action === 'recover') {
      assert.equal(ctl('show', name, '-p', 'FragmentPath', '--value'), file);
      assert.equal(await readFile(file, 'utf8'), unit);
      assert.equal(mainPid(), priorPid);
      assert.equal((await (await fetch(origin + '/api/system/identity')).json()).pid, priorPid);
      console.log('Checking automatic recovery of', name, priorPid);
      ctl('kill', '--kill-who=main', '--signal=SIGKILL', name);
      const deadline = Date.now() + 50000;
      while (Date.now() < deadline) {
        const current = mainPid();
        if (current > 1 && current !== priorPid) break;
        await delay(500);
      }
      await host('status');
    } else if (action === 'restart') await host('restart');
    const pid = mainPid();
    assert.ok(pid > 1 && pid !== priorPid);
    const auth = await fetch(origin + '/api/auth/login', { method: 'POST', redirect: 'error',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password }) });
    assert.ok(auth.ok);
    const health = origin + '/api/diagnostics/health';
    assert.ok([401, 403].includes((await fetch(health, { redirect: 'error' })).status));
    const report = await fetch(health, {
      headers: { cookie: auth.headers.get('set-cookie').split(';', 1)[0] }, redirect: 'error'
    });
    assert.equal(report.status, 200);
    assert.match(report.headers.get('cache-control'), /no-store/);
    const { checks, checkedAt } = await report.json();
    assert.ok(checks.length > 0 && Number.isFinite(Date.parse(checkedAt)));
    console.log('Owner health checks', checks.length, 'on engine', pid);
    priorPid = pid;
  }
  await host('uninstall');
  assert.equal(await readFile(file).catch(missing), undefined);
  assert.equal(await availablePort(port), port);
  assert.equal(JSON.parse(await readFile(path.join(data, 'control-room.json'), 'utf8')).format, 'hexigrid-local-state');
  console.log('PASS headless owner, saved login, protected Link, restart, crash recovery, uninstall and preserved data');
} finally {
  const installed = await readFile(file, 'utf8').catch(missing);
  if (installed !== undefined) {
    assert.equal(installed, unit);
    await host('uninstall');
  }
  assert.equal(await availablePort(port), port);
  assert.equal(path.dirname(data), path.resolve(runtime));
  assert.match(path.basename(data), /^hexigrid-qa-host-[a-zA-Z0-9]{6}$/);
  await rm(data, { recursive: true, force: true });
  console.log('Removed disposable host and workspace');
}
