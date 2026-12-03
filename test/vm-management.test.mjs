import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import net from 'node:net';
import test from 'node:test';
import { createVmRuntime } from '../lib/vm-runtime.mjs';
import { allocatedFileBytes, checkVmCapacity } from '../lib/vm-capacity.mjs';
import { importGuest, listGuests } from '../lib/vm-library.mjs';
import { routeVmRequirement } from '../lib/vm-routing.mjs';

test('VM power requires live authority even before looking for the runtime or guest', async () => {
  const runtime = createVmRuntime({root:'.',dataDir:'.',resolveQemu:() => assert.fail('accessed runtime before grant')});
  for (const action of ['start','stop','open']) {
    assert.equal((await runtime[action]('hexos')).status,403);
    assert.equal((await runtime[action]('hexos',{authorize:() => ({denied:true,error:'revoked'})})).status,403);
    assert.equal((await runtime[action]('hexos',{authorize:() => ({approvalRequired:true,error:'approval needed'})})).status,409);
  }
});

test('opening an app reuses a running guest that matches its OS', () => {
  const idle = { id: 'idle', os: 'linux', running: false };
  const running = { id: 'active', os: 'linux', running: true };
  const windows = { id: 'other', os: 'windows', running: true };
  assert.equal(routeVmRequirement({ os: 'linux' }, [windows, idle, running]).guest, running);
  assert.equal(routeVmRequirement({ os: 'linux' }, [windows, idle]).guest, idle);
});

test('a UEFI guest reports missing QEMU firmware before creating a disk', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(),'hexigrid-vm-uefi-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const id = randomUUID();
  const directory = path.join(root,'vms','library',id);
  await mkdir(directory,{recursive:true});
  await writeFile(path.join(directory,'guest.json'),JSON.stringify({id,os:'steamos',name:'SteamOS QA'}));
  const executable = path.join(root,'qemu-system-x86_64.exe');
  await writeFile(executable,'QA fixture');
  const runtime = createVmRuntime({root,dataDir:root,platform:'win32',
    resolveQemu:() => executable,
    spawnProcess:() => assert.fail('started QEMU without firmware')});
  const result = await runtime.start(id,{authorize:() => null});
  assert.equal(result.status,400);
  assert.match(result.body.error,/requires QEMU UEFI firmware/);
  assert.deepEqual(await readdir(directory),['guest.json']);
});

test('an early HexOS shutdown retries before offering force-off and preserves host authority', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(),'hexigrid-vm-shutdown-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const disk = path.join(root,'qa.raw');
  await writeFile(disk,'temporary fixture');
  const guest = new EventEmitter();
  const commands = [];
  let forced = 0;
  let now = 1000;
  guest.pid = 1;
  guest.exitCode = guest.signalCode = null;
  // Simulate a monitor that accepts data but never calls the write callback.
  guest.stdin = Object.assign(new EventEmitter(),{
    writable:true,
    write:command => commands.push(command)
  });
  const listener = net.createServer(socket => socket.end());
  t.after(() => { if (listener.listening) listener.close(); });
  guest.kill = () => {
    guest.killed = true;
    forced++;
    return true;
  };
  const runtime = createVmRuntime({
    root,dataDir:root,platform:'win32',resolveQemu:() => disk,prepareDisk:async () => disk,now:() => now,
    exists:async () => true,
    spawnProcess:(_executable,args) => {
      const port = Number(/websocket=127\.0\.0\.1:(\d+)/.exec(args[args.indexOf('-vnc') + 1])[1]);
      listener.listen(port,'127.0.0.1',() => guest.emit('spawn'));
      listener.once('error',error => guest.emit('error',error));
      return guest;
    }
  });
  const authorize = () => null;
  t.mock.timers.enable({apis:['setInterval']});
  const advance = milliseconds => {
    now += milliseconds;
    t.mock.timers.tick(milliseconds);
  };
  // Report the small fixture as fully allocated inside the VM budget.
  await mkdir(path.join(root,'vms','hexos'),{recursive:true});
  await writeFile(path.join(root,'vms','hexos','resources.json'),JSON.stringify({cpuCount:1,memoryMiB:256,diskGiB:0}));
  assert.equal((await runtime.start('hexos',{authorize,agentLink:{id:'qa-vm-manager'}})).status,200);
  assert.deepEqual(await runtime.stopManagedByLink('other-link'),[]);
  assert.deepEqual(commands,[]);
  assert.deepEqual(await runtime.stopManagedByLink('qa-vm-manager'),['hexos']);
  assert.equal((await runtime.open('hexos',{authorize:() => ({denied:true,error:'Grant revoked'})})).status,403);
  assert.equal((await runtime.stop('hexos',{authorize})).status,202);
  assert.deepEqual(commands,['system_powerdown\n']);
  assert.equal((await runtime.status()).shutdownRequested,true);
  assert.equal((await runtime.stop('hexos',{authorize,force:true})).status,409);
  advance(5_000);
  assert.deepEqual(commands,['system_powerdown\n','system_powerdown\n']);
  advance(10_000);
  assert.equal((await runtime.status()).forceStopAvailable,false);
  assert.equal((await runtime.stop('hexos',{authorize,force:true})).status,409);
  advance(30_000);
  assert.equal((await runtime.status()).forceStopAvailable,true);
  assert.equal((await runtime.stop('hexos',{force:true})).status,403);
  assert.equal((await runtime.stop('hexos',{authorize,force:true})).status,202);
  assert.equal(forced,1);
  guest.emit('close');
  assert.equal((await runtime.status()).shutdownRequested,false);
  assert.equal(runtime.isRunning('hexos'),false);
  const sent = commands.length;
  advance(5_000);
  assert.equal(commands.length,sent);
});

test('a guest without a working screen stays tracked until QEMU closes', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(),'hexigrid-vm-screen-failure-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const disk = path.join(root,'qa.raw');
  await writeFile(disk,'temporary fixture');
  await mkdir(path.join(root,'vms','hexos'),{recursive:true});
  await writeFile(path.join(root,'vms','hexos','resources.json'),JSON.stringify({cpuCount:1,memoryMiB:256,diskGiB:0}));
  const guest = Object.assign(new EventEmitter(),{pid:1,exitCode:null,signalCode:null,killed:false});
  let killAttempts = 0;
  guest.kill = () => {
    killAttempts++;
    if (killAttempts === 1) return false;
    guest.killed = true;
    return true;
  };
  let spawnAttempts = 0;
  const runtime = createVmRuntime({ root,dataDir:root,platform:'win32',resolveQemu:() => disk,
    exists:async () => true,prepareDisk:async () => disk,
    spawnProcess:() => {
      spawnAttempts++;
      queueMicrotask(() => guest.emit('spawn'));
      return guest;
    }
  });
  const authorize = () => null;
  const result = await runtime.start('hexos',{authorize});
  assert.equal(result.status,400);
  assert.match(result.body.error,/did not make its virtual computer screen available/);
  const recovering = await runtime.status();
  assert.equal(recovering.running,true);
  assert.equal(recovering.screenAvailable,false);
  assert.equal(recovering.hostResources.reservedMemoryMiB,256);
  assert.equal(recovering.forceStopAvailable,true);
  assert.equal(runtime.screenWebSocketPort('hexos'),0);
  assert.equal((await runtime.open('hexos',{authorize})).status,409);
  assert.equal((await runtime.start('hexos',{authorize})).status,409);
  assert.equal(spawnAttempts,1);
  assert.equal((await runtime.stop('hexos',{authorize,force:true})).status,202);
  assert.equal(killAttempts,2);
  assert.equal(runtime.isRunning('hexos'),true);
  guest.emit('close');
  assert.equal(runtime.isRunning('hexos'),false);
  assert.equal((await runtime.status()).hostResources.reservedMemoryMiB,0);
});

test('VM resource checks reserve host memory and disk for concurrent guests', () => {
  const MiB = 1024 ** 2;
  const capacity = {memoryMiB:2048,diskGrowthMiB:2048,freeDisk:4096*MiB,freeMemory:4096*MiB,totalMemory:8192*MiB};
  checkVmCapacity(capacity);
  assert.throws(() => checkVmCapacity({...capacity,reservedMemoryMiB:5121}),/memory/);
  assert.throws(() => checkVmCapacity({...capacity,reservedDiskMiB:1536}),/space/);
});

test('VM disk headroom uses allocated file blocks instead of virtual disk capacity', () => {
  const GiB = 1024 ** 3;
  assert.equal(allocatedFileBytes({size:64*GiB,blocks:5*GiB/512}),5*GiB);
  assert.equal(allocatedFileBytes({size:4*GiB,blocks:0}),4*GiB);
});

test('VM status reports this host’s live CPU, memory, and disk limits', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(),'hexigrid-vm-capacity-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const runtime = createVmRuntime({root,dataDir:root,resolveQemu:() => '',platform:'win32',exists:async () => false});
  const {hostResources} = await runtime.status();
  assert.equal(hostResources.cpuCount,os.availableParallelism?.() || os.cpus().length);
  assert.ok(hostResources.maxVcpusPerVm >= 1);
  assert.ok(hostResources.availableMemoryMiB <= hostResources.memoryAvailableMiB);
  assert.ok(hostResources.availableMemoryMiB <= hostResources.memoryTotalMiB - hostResources.hostReserveMiB);
  assert.ok(hostResources.availableDiskGrowthGiB <= hostResources.diskAvailableGiB);
});

test('HexOS resource settings persist per instance and reject disk shrink', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(),'hexigrid-vm-resources-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const runtime = createVmRuntime({root,dataDir:root,resolveQemu:() => '',platform:'win32',exists:async () => false});
  const resources = {cpuCount:1,memoryMiB:512,diskGiB:4};
  const saving = runtime.configure('hexos',{resources,authorize:() => null});
  const startWhileSaving = await runtime.start('hexos',{authorize:() => null});
  assert.equal(startWhileSaving.status,409);
  assert.match(startWhileSaving.body.error,/finish saving/);
  const saved = await saving;
  assert.equal(saved.status,200);
  assert.deepEqual(saved.body.resources,resources);
  assert.deepEqual((await runtime.status()).hexosResources,resources);
  const shrink = await runtime.configure('hexos',{resources:{...resources,diskGiB:3},authorize:() => null});
  assert.equal(shrink.status,400);
  assert.match(shrink.body.error,/4 to 2048 GiB|cannot be shrunk/i);
  const revoked = await runtime.configure('hexos',{resources,authorize:() => ({denied:true,error:'revoked'})});
  assert.equal(revoked.status,403);
});

test('OS routing and import preserve source media and discard staging when a grant is revoked', async t => {
  const base = await mkdtemp(path.join(os.tmpdir(),'hexigrid-vm-import-'));
  t.after(() => rm(base,{recursive:true,force:true}));
  const library = path.join(base,'library');
  const source = path.join(base,'QA installer by Codex.iso');
  const iso = Buffer.alloc(34816);
  iso.write('\x01CD001\x01',32768,'latin1');
  await writeFile(source,iso);
  await mkdir(library);
  assert.equal(routeVmRequirement({os:'linux'},[]).status,'setup-required');
  await assert.rejects(importGuest(library,source,'steamos',() => assert.fail('recovery media reached import approval')),
    /bootable standalone QCOW2/);
  assert.deepEqual(await readdir(library),[]);
  await assert.rejects(importGuest(library,source,'linux',() => {throw new Error('revoked');}),/revoked/);
  assert.deepEqual(await readdir(library),[]);
  assert.deepEqual(await readFile(source),iso);
  const guest = await importGuest(library,source,'linux',() => {});
  const listed = routeVmRequirement({os:'linux'},await listGuests(library)).guest;
  assert.equal(listed.id,guest.id);
  assert.equal(listed.os,guest.os);
  assert.equal(listed.name,guest.name);
  assert.deepEqual(listed.resources,guest.resources);
  assert.equal(routeVmRequirement({os:'windows'},[guest]).status,'setup-required');
  const upload = path.join(base,'upload.iso');
  await writeFile(upload,iso);
  const uploaded = await importGuest(library,upload,'custom',() => {},{moveSource:true,filename:'My guest.iso'});
  assert.equal(uploaded.name,'My guest');
  const brokenId = randomUUID();
  const brokenFolder = path.join(library, brokenId);
  await mkdir(brokenFolder);
  const broken = JSON.stringify({id:brokenId, name:'Missing disk', os:'linux', file:'disk.qcow2'});
  await writeFile(path.join(brokenFolder, 'guest.json'), broken);
  const guestsWithMissingImage = await listGuests(library);
  assert.equal(guestsWithMissingImage.find(item => item.id === brokenId).unavailable, true);
  assert.equal(routeVmRequirement({os:'linux'}, guestsWithMissingImage).guest.id, guest.id);
  assert.equal(await readFile(path.join(brokenFolder, 'guest.json'), 'utf8'), broken);
});
