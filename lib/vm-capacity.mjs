import { freemem, totalmem } from 'node:os';
import { statfs } from 'node:fs/promises';

const MiB = 1024 ** 2;

export function allocatedFileBytes(fileStat) {
  const size = Number(fileStat?.size);
  if (!Number.isSafeInteger(size) || size < 0) throw new Error('Invalid VM disk file size.');
  const blocks = Number(fileStat?.blocks);
  return Number.isSafeInteger(blocks) && blocks > 0
    ? Math.min(size, blocks * 512)
    : size;
}

// Keep memory available for the host and space for its filesystem to operate.
export function checkVmCapacity({ memoryMiB, diskGrowthMiB, reservedMemoryMiB = 0, reservedDiskMiB = 0, freeMemory, totalMemory, freeDisk }) {
  for (const [name, value] of Object.entries({ memoryMiB, diskGrowthMiB, reservedMemoryMiB, reservedDiskMiB, freeMemory, totalMemory, freeDisk })) {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid VM capacity value: ' + name);
  }
  if (!memoryMiB) throw new Error('VM memory must be greater than zero.');
  const hostReserve = Math.max(1024 * MiB, Math.ceil(totalMemory * 0.1));
  if (memoryMiB * MiB > freeMemory - hostReserve || (memoryMiB + reservedMemoryMiB) * MiB > totalMemory - hostReserve)
    throw new Error('Too little available memory to start this VM while preserving host memory.');
  if ((diskGrowthMiB + reservedDiskMiB) * MiB > freeDisk - 1024 * MiB) throw new Error('Too little free space on the VM storage drive.');
}

export async function checkVmHostCapacity(storageDirectory, memoryMiB, diskGrowthMiB, reservations = {}) {
  const { bavail, bsize } = await statfs(storageDirectory);
  checkVmCapacity({ memoryMiB, diskGrowthMiB, reservedMemoryMiB: reservations.memoryMiB || 0, reservedDiskMiB: reservations.diskMiB || 0, freeDisk: bavail * bsize,
    freeMemory: freemem(), totalMemory: totalmem() });
}
