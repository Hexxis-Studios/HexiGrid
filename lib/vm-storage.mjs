import path from 'node:path';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, link, rm, stat, truncate } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createGunzip } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { allocatedFileBytes, checkVmHostCapacity } from './vm-capacity.mjs';

export async function prepareHexosDisk(directory, template, memoryMiB, reservations = {}, diskGiB = 4) {
  if (!Number.isSafeInteger(diskGiB) || diskGiB < 4 || diskGiB > 2048) throw new Error('HexOS storage must be between 4 and 2048 GiB.');
  await mkdir(directory, { recursive: true });
  const disk = path.join(directory, 'writable.raw');
  const requestedBytes = diskGiB * 1024 ** 3;
  const existing = await stat(disk).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (existing && (!existing.isFile() || !existing.size)) throw new Error('The existing VM disk needs inspection.');
  const growthMiB = existing ? Math.max(0, Math.ceil((requestedBytes - allocatedFileBytes(existing)) / (1024 ** 2))) : diskGiB * 1024;
  if (existing && requestedBytes < existing.size) throw new Error('HexOS storage cannot be shrunk because it may contain user data.');
  await checkVmHostCapacity(directory, memoryMiB, growthMiB, reservations);
  if (existing) {
    if (requestedBytes > existing.size) await truncate(disk, requestedBytes);
    return disk;
  }
  const temporary = path.join(directory, randomUUID() + '.partial');
  try {
    await pipeline(createReadStream(template), createGunzip(), createWriteStream(temporary, { flags: 'wx' }));
    if ((await stat(temporary)).size !== 4 * 1024 ** 3) throw new Error('Incomplete HexOS storage template.');
    if (requestedBytes > 4 * 1024 ** 3) await truncate(temporary, requestedBytes);
    await link(temporary, disk).catch(error => { if (error.code !== 'EEXIST') throw error; });
  } finally {
    await rm(temporary, { force: true });
  }
  return disk;
}
