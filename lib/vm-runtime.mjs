import { constants } from 'node:fs';
import { access, copyFile, mkdir, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { prepareHexosDisk } from './vm-storage.mjs';
import { inspectVmImage } from './vm-image.mjs';
import { listGuests } from './vm-library.mjs';
import { allocatedFileBytes, checkVmHostCapacity } from './vm-capacity.mjs';
import { isVmSystem } from './vm-routing.mjs';

const UUID = /^[a-f0-9-]{36}$/i;
const MiB = 1024 ** 2;
const GiB = 1024 ** 3;

function hostCpuCount() { return Math.max(1,os.availableParallelism?.() || os.cpus().length); }
function recommendedVmCpuCount() { return Math.max(1,Math.floor(hostCpuCount()/2)); }

function defaultResources(vmId, metadata = null) {
  return { cpuCount: Math.min(2,recommendedVmCpuCount()), memoryMiB: metadata?.os === 'windows' ? 4096 : 2048,
    diskGiB: vmId === 'hexos' ? 4 : metadata?.resources?.diskGiB || 64 };
}

function gateResult(value) {
  if (!value) return null;
  return { status:value.denied ? 403 : 409, body:value };
}

export function createVmRuntime({ root, dataDir, resolveQemu, platform = process.platform, spawnProcess = spawn,
  prepareDisk = prepareHexosDisk, now = Date.now,
  exists = async file => access(file).then(() => true, () => false) }) {
  const processes = new Map();
  const shutdownRequests = new Map();
  const shutdownGraceMs = 15_000;
  const hexosBootWindowMs = 45_000;
  const shutdownRetryMs = 5_000;
  const shutdownStatus = vmId => ({
    shutdownRequested: shutdownRequests.has(vmId),
    forceStopAvailable: !processes.get(vmId)?.killed && now() >= (shutdownRequests.get(vmId)?.deadline ?? Infinity)
  });
  const reservations = new Map();
  const screenPorts = new Map();
  const screenWebSocketPort = vmId => {
    const ports = screenPorts.get(vmId);
    return ports?.ready ? ports.webSocketPort : 0;
  };
  const reservedPorts = new Set();
  const managerByLink = new Map();
  const configuring = new Set();
  let starting = false;
  const library = path.join(dataDir,'vms','library');
  const hexosDirectory = path.join(root,'releases','hexos');
  const hexosDataDirectory = path.join(dataDir,'vms','hexos');

  async function loadResources(vmId, metadata = null) {
    const filename = vmId === 'hexos'
      ? path.join(hexosDataDirectory,'resources.json')
      : path.join(library,vmId,'guest.json');
    const record = metadata ?? await readFile(filename,'utf8').then(JSON.parse).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    const source = record;
    const saved = vmId === 'hexos' ? source : source?.resources;
    const defaults = defaultResources(vmId,source);
    if (vmId !== 'hexos' && !saved && source?.file === 'disk.qcow2') {
      const image = await inspectVmImage(path.join(library,vmId,source.file));
      defaults.diskGiB = Math.max(1,Math.ceil(image.virtualBytes/GiB));
    }
    return { ...defaults, ...(saved || {}) };
  }

  async function saveResources(vmId, metadata, resources) {
    const filename = vmId === 'hexos'
      ? path.join(hexosDataDirectory,'resources.json')
      : path.join(library,vmId,'guest.json');
    await mkdir(path.dirname(filename),{recursive:true});
    const value = vmId === 'hexos' ? resources : { ...metadata, resources };
    const temporary = filename + '.' + randomUUID() + '.partial';
    try { await writeFile(temporary,JSON.stringify(value)); await rename(temporary,filename); }
    finally { await rm(temporary,{force:true}); }
  }

  const reserved = () => [...reservations.values()].reduce((total,item) => ({
    cpuCount:total.cpuCount + item.cpuCount,
    memoryMiB:total.memoryMiB + item.memoryMiB,
    diskMiB:total.diskMiB + item.diskMiB
  }),{cpuCount:0,memoryMiB:0,diskMiB:0});

  function checkVmCpuCapacity(cpuCount) {
    if (!Number.isSafeInteger(cpuCount) || cpuCount < 1 || cpuCount > hostCpuCount())
      throw new Error(`Choose 1 to ${hostCpuCount()} virtual CPUs per VM for this host.`);
  }

  async function runImageTool(executable, args, maxOutput = 1024 * 1024) {
    return new Promise((resolve,reject) => {
      const child = spawnProcess(executable,args,{windowsHide:true,stdio:['ignore','pipe','pipe']});
      const out = []; const errors = []; let size = 0;
      const capture = (chunks) => chunk => {
        size += chunk.length;
        if (size > maxOutput) { child.kill(); reject(new Error('The VM image tool returned too much output.')); return; }
        chunks.push(Buffer.from(chunk));
      };
      child.stdout?.on('data',capture(out)); child.stderr?.on('data',capture(errors));
      child.once('error',reject);
      child.once('close',(code,signal) => code === 0
        ? resolve(Buffer.concat(out).toString('utf8'))
        : reject(new Error(`QEMU image operation failed${signal ? ` (${signal})` : ''}.`)));
    });
  }

  async function imageAllocation(qemuImg,disk) {
    const result = JSON.parse(await runImageTool(qemuImg,['info','--output=json',disk]));
    if (result.format !== 'qcow2' || result['backing-filename'] || result['full-backing-filename']) throw new Error('The VM disk must be a standalone QCOW2 image.');
    const virtualBytes = Number(result['virtual-size']);
    const actualBytes = Number(result['actual-size']);
    if (!Number.isSafeInteger(virtualBytes) || virtualBytes <= 0 || !Number.isSafeInteger(actualBytes) || actualBytes < 0) throw new Error('QEMU returned invalid VM disk capacity information.');
    return { virtualBytes, actualBytes, growthMiB:Math.max(0, Math.ceil((virtualBytes - actualBytes) / MiB)) };
  }

  async function availablePort(port = 0) {
    return new Promise(resolve => {
      const probe = net.createServer();
      probe.once('error',() => resolve(false));
      probe.listen(port,'127.0.0.1',() => {
        const selected = probe.address().port;
        probe.close(() => resolve(selected));
      });
    });
  }

  async function allocateScreenPorts() {
    let vncPort = 0;
    for (let port = 5900; port < 6000; port++) {
      if (!reservedPorts.has(port) && await availablePort(port)) { vncPort = port; break; }
    }
    if (!vncPort) throw new Error('No local screen port is available for the VM.');
    reservedPorts.add(vncPort);
    const webSocketPort = await availablePort();
    if (!webSocketPort) { reservedPorts.delete(vncPort); throw new Error('No local screen connection port is available for the VM.'); }
    reservedPorts.add(webSocketPort);
    return {vncPort,webSocketPort};
  }

  function releaseScreen(vmId) {
    const ports = screenPorts.get(vmId);
    if (!ports) return;
    reservedPorts.delete(ports.vncPort);
    reservedPorts.delete(ports.webSocketPort);
    screenPorts.delete(vmId);
  }

  async function waitForScreenPort(port, child) {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      if (child.exitCode !== null || child.signalCode !== null) throw new Error('QEMU stopped before its virtual computer screen was ready.');
      const connected = await new Promise(resolve => {
        const socket = net.createConnection({host:'127.0.0.1',port});
        socket.once('connect',() => { socket.destroy(); resolve(true); });
        socket.once('error',() => resolve(false));
      });
      if (connected) return;
      await new Promise(resolve => setTimeout(resolve,100));
    }
    throw new Error('QEMU did not make its virtual computer screen available.');
  }

  async function status() {
    const executable = resolveQemu();
    const hexosImages = [path.join(hexosDirectory,'hexos-amd64.iso'),path.resolve(root,'../guests/hexos-amd64.iso')];
    const [runtimeInstalled, imageAvailability, guests] = await Promise.all([
      platform === 'win32' && exists(executable),
      Promise.all(hexosImages.map(async image => [await exists(image), await exists(path.join(path.dirname(image),'hexos-storage.raw.gz'))])),
      listGuests(library)
    ]);
    const hexosResources = await loadResources('hexos');
    const hexosDisk = await stat(path.join(hexosDataDirectory,'writable.raw')).catch(() => null);
    const hexosDiskCurrentGiB = hexosDisk ? Math.ceil(hexosDisk.size / GiB) : 0;
    const hexosDiskAllocatedBytes = hexosDisk ? allocatedFileBytes(hexosDisk) : 0;
    const hexosDiskAllocatedGiB = hexosDisk ? Math.ceil(allocatedFileBytes(hexosDisk) / GiB) : 0;
    if (hexosDiskCurrentGiB) hexosResources.diskGiB = Math.max(hexosResources.diskGiB,hexosDiskCurrentGiB);
    const storage = await statfs(dataDir).catch(() => null);
    const allocated = reserved();
    const totalMemoryMiB = Math.floor(os.totalmem()/MiB);
    const freeMemoryMiB = Math.floor(os.freemem()/MiB);
    const hostReserveMiB = Math.max(1024,Math.ceil(totalMemoryMiB * 0.1));
    const freeDiskBytes = storage ? storage.bavail * storage.bsize : 0;
    const availableMemoryMiB = Math.max(0,Math.floor(Math.min(freeMemoryMiB - hostReserveMiB,totalMemoryMiB - hostReserveMiB - allocated.memoryMiB)));
    const availableDiskGrowthGiB = Math.max(0,Math.floor((freeDiskBytes - GiB - allocated.diskMiB * MiB) / GiB));
    return { runtimeInstalled, hexosInstalled:imageAvailability.some(([image,storage]) => image && storage), running:processes.has('hexos'), starting,
      screenAvailable:Boolean(screenWebSocketPort('hexos')), ...shutdownStatus('hexos'), hexosResources,
      hexosDiskCurrentGiB, hexosDiskAllocatedBytes, hexosDiskAllocatedGiB,
      guests:guests.map(guest => ({...guest,resources:{...defaultResources(guest.id,guest),...(guest.resources || {})},running:processes.has(guest.id),screenAvailable:Boolean(screenWebSocketPort(guest.id)),...shutdownStatus(guest.id)})),
      hostResources:{cpuCount:hostCpuCount(),maxVcpusPerVm:hostCpuCount(),recommendedVcpusPerVm:recommendedVmCpuCount(),
        allocatedVcpus:allocated.cpuCount,availableVcpus:Math.max(0,hostCpuCount()-allocated.cpuCount),
        memoryTotalMiB:totalMemoryMiB, memoryAvailableMiB:freeMemoryMiB, hostReserveMiB, reservedMemoryMiB:allocated.memoryMiB, availableMemoryMiB,
        diskAvailableGiB:storage ? Math.floor(freeDiskBytes / GiB) : 0, diskAvailableBytes:freeDiskBytes,
        availableDiskGrowthGiB},hostOs:platform };
  }

  async function configure(vmId, { resources, authorize } = {}) {
    if (typeof authorize !== 'function') return {status:403,body:{error:'The VM management authority is missing.'}};
    const denied = gateResult(authorize());
    if (denied) return denied;
    if (!['hexos'].includes(vmId) && !UUID.test(vmId || '')) return {status:400,body:{error:'Choose HexOS or an imported VM.'}};
    if (starting || processes.has(vmId)) return {status:409,body:{error:'Shut down this VM before changing its resources.'}};
    if (configuring.has(vmId)) return {status:409,body:{error:'A resource change for this VM is already in progress.'}};
    configuring.add(vmId);
    try {
      let metadata = null;
      if (vmId !== 'hexos') {
        const filename = path.join(library,vmId,'guest.json');
        metadata = JSON.parse(await readFile(filename,'utf8'));
        if (metadata.id !== vmId || !isVmSystem(metadata.os)) throw new Error('The VM library record does not match the selected guest.');
      }
      const cpuCount = Number(resources?.cpuCount);
      const memoryMiB = Number(resources?.memoryMiB);
      const diskGiB = Number(resources?.diskGiB);
      const cpuLimit = hostCpuCount();
      checkVmCpuCapacity(cpuCount);
      const memoryTotalMiB = Math.floor(os.totalmem()/MiB);
      const hostReserveMiB = Math.max(1024,Math.ceil(memoryTotalMiB * 0.1));
      if (!Number.isSafeInteger(cpuCount) || cpuCount < 1 || cpuCount > cpuLimit) throw new Error(`Choose 1 to ${cpuLimit} virtual CPUs for this host.`);
      if (!Number.isSafeInteger(memoryMiB) || memoryMiB < 512 || memoryMiB > memoryTotalMiB - hostReserveMiB) throw new Error('Choose at least 512 MiB and leave memory available for the host.');
      const directory = vmId === 'hexos' ? hexosDataDirectory : path.join(library,vmId);
      await mkdir(directory,{recursive:true});
      const diskImagePath = path.join(directory,'disk.qcow2');
      const diskImage = vmId !== 'hexos' && await exists(diskImagePath) ? await inspectVmImage(diskImagePath) : null;
      const diskStat = vmId === 'hexos'
        ? await stat(path.join(directory,'writable.raw')).catch(() => null)
        : diskImage ? await stat(diskImagePath) : null;
      const bytesOnDisk = vmId === 'hexos' ? diskStat?.size || 0 : diskImage?.virtualBytes || 0;
      const allocatedBytes = diskStat ? allocatedFileBytes(diskStat) : 0;
      const minDiskGiB = vmId === 'hexos' ? 4 : diskImage ? Math.max(1,Math.ceil(bytesOnDisk/GiB)) : 8;
      if (!Number.isSafeInteger(diskGiB) || diskGiB < minDiskGiB || diskGiB > 2048) throw new Error(`Storage must be ${minDiskGiB} to 2048 GiB. VM disks cannot be shrunk.`);
      const currentDiskGiB = Math.max(minDiskGiB,Math.ceil(bytesOnDisk/GiB));
      if (diskGiB < currentDiskGiB) throw new Error(`This VM already has ${currentDiskGiB} GiB of storage. VM disks cannot be shrunk.`);
      const diskGrowthMiB = Math.max(0,Math.ceil((diskGiB * GiB - allocatedBytes) / MiB));
      await checkVmHostCapacity(directory,memoryMiB,diskGrowthMiB,reserved());
      const next = {cpuCount,memoryMiB,diskGiB};
      const stillAllowed = gateResult(authorize());
      if (stillAllowed) return stillAllowed;
      await saveResources(vmId,metadata,next);
      return {status:200,body:{resources:next,applies:'next-start'}};
    } catch(error) { return {status:error.status || 400,body:{error:error.message,approvalRequired:error.approvalRequired}}; }
    finally { configuring.delete(vmId); }
  }

  async function start(vmId, { authorize, agentLink = null } = {}) {
    if (typeof authorize !== 'function') return {status:403,body:{error:'The VM management authority is missing.'}};
    const checkAuthority = () => gateResult(authorize());
    const firstDenial = checkAuthority();
    if (firstDenial) return firstDenial;
    if (!['hexos'].includes(vmId) && !UUID.test(vmId || '')) return {status:400,body:{error:'Choose HexOS or an imported VM.'}};
    if (configuring.has(vmId)) return {status:409,body:{error:'Wait for the VM resource settings to finish saving.'}};
    if (starting || processes.has(vmId)) return {status:409,body:{error:'A VM start is in progress or this VM is already running.'}};
    starting = true;
    let guestProcess;
    try {
      if (platform !== 'win32') throw new Error('Windows host required for the bundled QEMU runtime.');
      const executable = resolveQemu();
      await access(executable);
      const qemuImg = path.join(path.dirname(executable),'qemu-img.exe');
      let image = '';
      for (const candidate of [path.join(hexosDirectory,'hexos-amd64.iso'),path.resolve(root,'../guests/hexos-amd64.iso')]) {
        if (await exists(candidate)) { image = candidate; break; }
      }
      let media; let memoryMiB = 2048; let cpuCount = 2; let diskGiB = 4; let displayName = 'HexOS'; let diskGrowthMiB = 0;
      if (vmId === 'hexos') {
        if (!image) throw new Error('The HexOS image is missing.');
        const resources = await loadResources('hexos');
        memoryMiB = resources.memoryMiB; cpuCount = resources.cpuCount; diskGiB = resources.diskGiB;
        checkVmCpuCapacity(cpuCount);
        const storage = await prepareDisk(hexosDataDirectory,path.join(path.dirname(image),'hexos-storage.raw.gz'),memoryMiB,reserved(),diskGiB);
        diskGrowthMiB = Math.max(0,Math.ceil((diskGiB * GiB - allocatedFileBytes(await stat(storage))) / MiB));
        media = ['-boot','d','-cdrom',image,'-drive','format=raw,if=ide,file=' + storage.replaceAll(',',',,')];
      } else {
        const directory = path.join(library,vmId);
        const metadata = JSON.parse(await readFile(path.join(directory,'guest.json'),'utf8'));
        if (metadata.id !== vmId || !isVmSystem(metadata.os)) throw new Error('The VM library record does not match the selected guest.');
        const resources = await loadResources(vmId,metadata);
        memoryMiB = resources.memoryMiB; cpuCount = resources.cpuCount; diskGiB = resources.diskGiB;
        checkVmCpuCapacity(cpuCount);
        displayName = 'HexiGrid ' + String(metadata.name).replace(/[^\p{L}\p{N} ._-]/gu,' ').slice(0,80);
        const iso = path.join(directory,'install.iso');
        const disk = path.join(directory,'disk.qcow2');
        const needsUefi = metadata.os === 'windows' || metadata.os === 'steamos';
        const firmware = path.join(path.dirname(executable),'share');
        const firmwareCode = path.join(firmware,'edk2-x86_64-code.fd');
        const firmwareSeed = path.join(firmware,'edk2-i386-vars.fd');
        if (needsUefi && !(await Promise.all([firmwareCode,firmwareSeed].map(file => exists(file)))).every(Boolean)) {
          throw new Error('This guest requires QEMU UEFI firmware. Repair the QEMU installation before starting it.');
        }
        const currentReservations = reserved();
        const hasInstaller = await exists(iso);
        await checkVmHostCapacity(directory,memoryMiB,hasInstaller && !(await exists(disk)) ? diskGiB * 1024 : 0,currentReservations);
        if (hasInstaller) {
          await inspectVmImage(iso);
          if (!(await exists(disk))) {
            const temporary = path.join(directory,randomUUID()+'.qcow2');
            try {
              await runImageTool(qemuImg,['create','-f','qcow2',temporary,`${diskGiB}G`],4096);
              await access(temporary);
              await rename(temporary,disk);
            } finally { await rm(temporary,{force:true}); }
          }
        }
        await inspectVmImage(disk);
        let allocation = await imageAllocation(qemuImg,disk);
        if (diskGiB * GiB > allocation.virtualBytes) {
          await runImageTool(qemuImg,['resize',disk,`${diskGiB}G`]);
          allocation = await imageAllocation(qemuImg,disk);
        }
        diskGrowthMiB = allocation.growthMiB;
        await checkVmHostCapacity(directory,memoryMiB,diskGrowthMiB,currentReservations);
        media = ['-drive','format=qcow2,if=ide,file=' + disk.replaceAll(',',',,')];
        if (needsUefi) {
          const variables = path.join(directory,'uefi-vars.fd');
          await copyFile(firmwareSeed,variables,constants.COPYFILE_EXCL).catch(error => { if (error.code !== 'EEXIST') throw error; });
          media.push('-drive','if=pflash,format=raw,readonly=on,file=' + firmwareCode.replaceAll(',',',,'),
            '-drive','if=pflash,format=raw,file=' + variables.replaceAll(',',',,'));
        }
        // Keep the installer ISO mounted but prefer the guest disk. A blank disk
        // falls through to the ISO on first boot; an installed OS starts directly
        // from its disk on later boots.
        if (hasInstaller) media.push('-cdrom',iso,'-boot','order=cd');
      }
      const afterPreparationDenial = checkAuthority();
      if (afterPreparationDenial) return afterPreparationDenial;
      const resources = reserved();
      checkVmCpuCapacity(cpuCount);
      const storageDirectory = vmId === 'hexos' ? path.join(dataDir,'vms','hexos') : path.join(library,vmId);
      await checkVmHostCapacity(storageDirectory,memoryMiB,diskGrowthMiB,resources);
      const ports = await allocateScreenPorts();
      screenPorts.set(vmId,ports);
      const beforeSpawnDenial = checkAuthority();
      if (beforeSpawnDenial) {
        releaseScreen(vmId);
        return beforeSpawnDenial;
      }
      guestProcess = spawnProcess(executable,['-name',displayName,'-machine','q35','-accel','whpx','-m',String(memoryMiB),'-smp',String(cpuCount),...media,'-usb','-device','usb-tablet','-nic','user,model=e1000','-display','none','-vnc',`127.0.0.1:${ports.vncPort - 5900},websocket=127.0.0.1:${ports.webSocketPort}`,'-monitor','stdio'],{stdio:['pipe','ignore','ignore'],windowsHide:true});
      guestProcess.stdin?.on('error',() => {});
      processes.set(vmId,guestProcess);
      reservations.set(vmId,{cpuCount,memoryMiB,diskMiB:diskGrowthMiB,startedAt:now()});
      guestProcess.once('close',() => {
        if (processes.get(vmId) !== guestProcess) return;
        processes.delete(vmId);
        clearInterval(shutdownRequests.get(vmId)?.retry);
        shutdownRequests.delete(vmId);
        reservations.delete(vmId);
        managerByLink.delete(vmId);
        releaseScreen(vmId);
      });
      await new Promise((resolve,reject) => { guestProcess.once('spawn',resolve); guestProcess.on('error',reject); });
      await waitForScreenPort(ports.webSocketPort,guestProcess);
      const finalDenial = checkAuthority();
      if (finalDenial) {
        requestShutdown(vmId, guestProcess);
        return finalDenial;
      }
      ports.ready = true;
      if (agentLink) managerByLink.set(vmId,agentLink.id);
      return {status:200,body:{running:true}};
    } catch(error) {
      if (guestProcess && processes.get(vmId) === guestProcess) {
        // Keep the guest, disk reservation, and ports registered until close.
        // A kill request can fail or return before QEMU releases the disk.
        clearInterval(shutdownRequests.get(vmId)?.retry);
        shutdownRequests.set(vmId,{deadline:now()});
        if (guestProcess.pid && guestProcess.exitCode === null && guestProcess.signalCode === null) {
          try { guestProcess.kill(); } catch { /* Leave force-off available for a retry. */ }
        }
      } else releaseScreen(vmId);
      return {status:error.status || 400,body:{error:error.message,approvalRequired:error.approvalRequired}};
    } finally { starting = false; }
  }

  function requestShutdown(vmId, guest) {
    if (shutdownRequests.has(vmId)) return;
    const requestedAt = now();
    const hexosBooting = vmId === 'hexos' && requestedAt - reservations.get(vmId).startedAt < hexosBootWindowMs;
    const request = {deadline:requestedAt + (hexosBooting ? hexosBootWindowMs : shutdownGraceMs)};
    shutdownRequests.set(vmId,request);
    const sendPowerButton = () => {
      if (guest.stdin?.writable) guest.stdin.write('system_powerdown\n', () => {});
    };
    sendPowerButton();
    if (hexosBooting) {
      // The emulator screen can appear before the guest can receive an ACPI power button event.
      request.retry = setInterval(() => {
        if (guest.killed || guest.exitCode !== null || guest.signalCode !== null || now() >= request.deadline) {
          clearInterval(request.retry);
          return;
        }
        sendPowerButton();
      },shutdownRetryMs).unref();
    }
  }

  async function stop(vmId, { authorize, force = false } = {}) {
    if (typeof authorize !== 'function') return {status:403,body:{error:'The VM management authority is missing.'}};
    const denied = gateResult(authorize());
    if (denied) return denied;
    const guest = processes.get(vmId);
    if (!guest?.pid || guest.exitCode !== null || guest.signalCode !== null) return {status:409,body:{error:'That VM is not running under this host session.'}};
    try {
      if (force) {
        if (!shutdownStatus(vmId).forceStopAvailable) return {status:409,body:{error:'Request shutdown and wait until Force power off is available.'}};
        if (!guest.kill()) return {status:409,body:{error:'The host could not stop this VM process.'}};
      } else {
        requestShutdown(vmId, guest);
      }
      return {status:202,body:{requested:true,vmId,forced:force}};
    } catch(error) { return {status:409,body:{error:error.message}}; }
  }

  async function stopManagedByLink(linkId) {
    const stopped = [];
    for (const [vmId,managerId] of managerByLink) {
      if (managerId !== linkId) continue;
      const process = processes.get(vmId);
      if (process) {
        requestShutdown(vmId, process);
        stopped.push(vmId);
      }
    }
    return stopped;
  }

  async function open(vmId, { authorize } = {}) {
    if (typeof authorize !== 'function') return {status:403,body:{error:'VM management authority is missing.'}};
    const denied = gateResult(authorize());
    if (denied) return denied;
    const guest = processes.get(vmId);
    if (!guest?.pid || guest.exitCode !== null) return {status:409,body:{error:'Start this VM before opening its window.'}};
    return screenWebSocketPort(vmId)
      ? {status:200,body:{opened:true,screenAvailable:true}}
      : {status:409,body:{error:'The VM screen is not available on this host.'}};
  }

  return Object.freeze({ status, configure, start, stop, open, stopManagedByLink, screenWebSocketPort, isRunning:vmId => processes.has(vmId), listGuests:() => listGuests(library) });
}
