import { access, copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { inspectVmImage } from './vm-image.mjs';
import { allocatedFileBytes } from './vm-capacity.mjs';
import { isVmSystem } from './vm-routing.mjs';

export async function importGuest(directory, source, os, authorize, { moveSource = false, filename = source } = {}) {
  if (!isVmSystem(os)) throw new Error('Select a guest operating system.');
  if (os === 'steamos' && path.extname(source).toLowerCase() !== '.qcow2') {
    throw new Error('SteamOS requires a bootable standalone QCOW2 built for a virtual machine. Valve’s recovery image is for compatible PCs.');
  }
  const image = await inspectVmImage(source);
  await mkdir(directory, { recursive: true });
  const storage = await statfs(directory);
  if (storage.bavail * storage.bsize < (moveSource ? 0 : image.bytes) + 1024 ** 3) throw new Error('Insufficient space to import this image.');
  const pending = await mkdtemp(path.join(directory, '.import-'));
  try {
    const id = randomUUID();
    const file = image.media === 'cdrom' ? 'install.iso' : 'disk.qcow2';
    if (moveSource) await rename(source, path.join(pending, file));
    else await copyFile(source, path.join(pending, file));
    await inspectVmImage(path.join(pending, file));
    const guest = { id, os, name: path.basename(filename, path.extname(filename)), file,
      resources: { cpuCount: 2, memoryMiB: os === 'windows' ? 4096 : 2048,
        diskGiB: image.media === 'disk' ? Math.max(1, Math.ceil(image.virtualBytes / 1024 ** 3)) : 64 } };
    await writeFile(path.join(pending, 'guest.json'), JSON.stringify(guest));
    await authorize();
    await rename(pending, path.join(directory, id));
    return guest;
  } finally { await rm(pending, { recursive: true, force: true }); }
}

export async function listGuests(directory) {
  const dirs = await readdir(directory, { withFileTypes:true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  return Promise.all(dirs.filter(dir => dir.isDirectory() && /^[0-9a-f-]{36}$/.test(dir.name))
    .map(async dir => {
      const folder = path.join(directory, dir.name);
      let guest;
      try {
        guest = JSON.parse(await readFile(path.join(folder, 'guest.json'), 'utf8'));
        if (guest?.id !== dir.name || !['install.iso','disk.qcow2'].includes(guest.file) ||
        !isVmSystem(guest.os)) throw new Error('Invalid guest record.');
        return await readGuestStorage(folder, guest);
      } catch {
        return { id:dir.name, name:typeof guest?.name === 'string' ? guest.name : 'Unavailable virtual machine',
          unavailable:true };
      }
    }));
}

async function readGuestStorage(folder, guest) {
  const diskPath = path.join(folder, 'disk.qcow2');
  const diskImage = await inspectVmImage(diskPath).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!diskImage) {
    if (guest.file === 'disk.qcow2') throw new Error('The guest disk is missing.');
    await access(path.join(folder, 'install.iso'));
  }
  const diskFileStat = diskImage ? await stat(diskPath) : null;
  guest.diskCurrentGiB = diskImage ? Math.max(1, Math.ceil(diskImage.virtualBytes / 1024 ** 3)) : 0;
  guest.diskAllocatedBytes = diskFileStat ? allocatedFileBytes(diskFileStat) : 0;
  guest.diskAllocatedGiB = Math.ceil(guest.diskAllocatedBytes / 1024 ** 3);
  if (!guest.resources || !Number.isSafeInteger(guest.resources.diskGiB)) {
    guest.resources = { cpuCount: 2, memoryMiB: guest.os === 'windows' ? 4096 : 2048,
      diskGiB: guest.diskCurrentGiB || 64 };
  }
  if (guest.diskCurrentGiB) guest.resources.diskGiB = Math.max(guest.resources.diskGiB, guest.diskCurrentGiB);
  return guest;
}
