import { open } from 'node:fs/promises';
import path from 'node:path';

// Accept standalone disk images only. External backing/data files would let
// an imported image reference host files outside the selected VM storage.
export async function inspectVmImage(filename) {
  const extension = path.extname(filename).toLowerCase();
  if (!['.qcow2', '.iso'].includes(extension)) throw new Error('Choose an ISO or standalone QCOW2 image.');
  const file = await open(filename, 'r');
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error('Select a regular image file.');
    if (extension === '.iso') {
      const descriptor = Buffer.alloc(7);
      await file.read(descriptor, 0, descriptor.length, 32768);
      if (descriptor.toString('ascii', 1, 6) !== 'CD001' || descriptor[6] !== 1)
        throw new Error('The file does not contain an ISO 9660 volume descriptor.');
      return { format: 'raw', media: 'cdrom', bytes: info.size };
    }
    const header = Buffer.alloc(104);
    const { bytesRead } = await file.read(header, 0, header.length, 0);
    const version = header.readUInt32BE(4);
    if (bytesRead < 104 || header.readUInt32BE(0) !== 0x514649fb || ![2, 3].includes(version))
      throw new Error('Invalid QCOW2 header.');
    if (header.readBigUInt64BE(8) || header.readUInt32BE(16) || header.readUInt32BE(32) ||
        (version === 3 && header.readBigUInt64BE(72)))
      throw new Error('Import a clean, unencrypted standalone QCOW2 disk.');
    const virtualBytes = header.readBigUInt64BE(24);
    if (!virtualBytes || virtualBytes > BigInt(2048 * 1024 ** 3)) throw new Error('The QCOW2 virtual disk must not exceed 2048 GiB.');
    return { format: 'qcow2', media: 'disk', bytes: info.size, virtualBytes: Number(virtualBytes) };
  } finally { await file.close(); }
}
