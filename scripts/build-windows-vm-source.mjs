import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { copyFile, link } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

export const windowsVmSourceName = 'HexiGrid-Windows-VM-Corresponding-Source.tar';
// Reviewed archive and extracted inventory recorded in the desktop QA log.
export const windowsVmSourceSha256 = '8f1424eb47fc0a5b6c1f999e309630bfd0b9becd46e0d8fa079c7f783cc427f0';

export async function verifyWindowsVmSource(archive, runtimeHashes, fileSha256) {
  if (!archive) throw new Error('Set HEXIGRID_DESKTOP_QEMU_SOURCE_TAR to the reviewed Windows VM source archive.');
  const file = path.resolve(archive);
  if (await fileSha256(file) !== windowsVmSourceSha256) {
    throw new Error('The Windows VM source archive checksum does not match the reviewed archive.');
  }
  const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  const { stdout } = await promisify(execFile)(tar, ['-xOf', file, 'candidate.json'], {
    windowsHide: true, timeout: 20_000, maxBuffer: 64 * 1024,
  });
  const expected = JSON.parse(stdout).qemuFileHashes;
  for (const name of new Set([...Object.keys(expected), ...Object.keys(runtimeHashes)])) {
    if (Object.hasOwn(expected, name) !== Object.hasOwn(runtimeHashes, name) || expected[name] !== runtimeHashes[name]) {
      throw new Error(`QEMU runtime differs from the reviewed source inventory at ${name}. Use the verified portable runtime.`);
    }
  }
  return file;
}

export async function attachWindowsVmSource(source, artifactsDir, fileSha256) {
  const destination = path.join(artifactsDir, windowsVmSourceName);
  try {
    await link(source, destination);
  } catch (error) {
    if (!['EXDEV', 'ENOTSUP', 'EPERM'].includes(error.code)) throw error;
    await copyFile(source, destination, constants.COPYFILE_EXCL);
  }
  if (await fileSha256(destination) !== windowsVmSourceSha256) {
    throw new Error('The Windows VM source archive changed during packaging.');
  }
  return destination;
}
