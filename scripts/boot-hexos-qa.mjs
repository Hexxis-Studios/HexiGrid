import path from 'node:path';
import { access, stat } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { prepareHexosDisk } from '../lib/vm-storage.mjs';

// Interactive Windows smoke check. Closing the QEMU window ends the session.
const image = fileURLToPath(new URL('../releases/hexos/hexos-amd64.iso', import.meta.url));
const qemu = path.join(process.env.ProgramFiles, 'qemu', 'qemu-system-x86_64.exe');
await access(qemu);
if (!(await stat(image)).isFile()) throw new Error('Expected the staged HexOS ISO.');
const disk = await prepareHexosDisk(path.resolve(path.dirname(image), '../../qa-artifacts/hexos-vm'),
  path.join(path.dirname(image), 'hexos-storage.raw.gz'), 2048);
const guest = spawn(qemu, [
  '-name', 'QA HexOS boot by Codex', '-machine', 'q35', '-accel', 'whpx',
  '-smp', '2', '-m', '2048', '-boot', 'd', '-cdrom', image,
  '-drive', 'format=raw,if=ide,file=' + disk.replaceAll(',', ',,'),
  '-serial', 'file:' + path.join(path.dirname(image), 'qa-boot.log'), '-nic', 'none', '-no-reboot'
], { stdio: 'inherit' });
guest.once('spawn', () => console.log('HexOS QA QEMU PID', guest.pid));
guest.once('exit', code => { process.exitCode = code ?? 1; });
