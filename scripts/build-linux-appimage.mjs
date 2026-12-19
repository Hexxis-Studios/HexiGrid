import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, open, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { appendBlockmap } from 'app-builder-lib/out/targets/differentialUpdateInfoBuilder.js';

const run = promisify(execFile);

// electron-builder 26.15.3 (MIT), app-builder-lib/targets/appimage/appImageUtil.
// Preserve its environment setup, but never downgrade Chromium's sandbox.
export function sandboxedLauncher(source) {
  const marker = '\nif [ -z "$APPIMAGE_EXIT_AFTER_INSTALL" ]';
  const split = source.indexOf(marker);
  // A different template (including one with a license prompt) needs its own review.
  if (split < 0 || createHash('sha256').update(source).digest('hex') !==
      '349dc17f3b8d5bc429e194232f24b7537a3579a730b6f84bb3db8edac05c0ee3') {
    throw new Error('Unexpected AppImage launcher. Review the current electron-builder template.');
  }
  return source.slice(0, split) + `
fail() {
  echo "$1" >&2
  if [[ -n "$DISPLAY$WAYLAND_DISPLAY" ]]; then
    if [[ -x /usr/bin/zenity ]]; then
      LD_LIBRARY_PATH="" /usr/bin/zenity --error --text "$1" || true
    elif [[ -x /usr/bin/kdialog ]]; then
      LD_LIBRARY_PATH="" /usr/bin/kdialog --error "$1" || true
    fi
  fi
  exit 1
}
for arg in "$@"; do
  case "$arg" in
    --no-sandbox|--no-sandbox=*) fail "HexiGrid requires the Chromium sandbox." ;;
  esac
done
if [[ "$EUID" == 0 ]] || ! unshare -Ur true 2>/dev/null; then
  fail "HexiGrid cannot start its sandbox here. Run as a regular user. On Debian or Ubuntu, install the HexiGrid .deb package instead."
fi
exec "$BIN" "$@"
`;
}

// Repack only the AppImage. The shared unpacked tree also feeds the Debian target.
export async function secureAppImage(image, stage) {
  const { stdout } = await run(image, ['--appimage-offset']);
  const offset = Number(stdout.trim());
  if (!Number.isSafeInteger(offset) || offset < 1 || offset > 16 * 1024 * 1024) throw new Error('Invalid AppImage runtime size');
  const runtime = Buffer.alloc(offset);
  const input = await open(image, 'r');
  try {
    if ((await input.read(runtime)).bytesRead !== offset) throw new Error('Truncated AppImage runtime');
  } finally { await input.close(); }
  const tree = path.join(stage, 'appimage-tree');
  const output = path.join(stage, path.basename(image));
  const options = ['-offset', String(offset)];
  await run('unsquashfs', ['-no-progress', ...options, '-d', tree, image]);
  const entry = path.join(tree, 'AppRun');
  const launcher = sandboxedLauncher(await readFile(entry, 'utf8'));
  await writeFile(entry, launcher);
  await run('bash', ['-n', entry]);
  await run('mksquashfs', [tree, output, ...options, '-all-root', '-noappend', '-no-progress',
    '-quiet', '-no-xattrs', '-no-fragments', '-processors', '4']);
  const target = await open(output, 'r+');
  try { await target.writeFile(runtime); } finally { await target.close(); }
  await chmod(output, 0o755);
  await appendBlockmap(output);
  const packed = await run('unsquashfs', ['-cat', ...options, output, 'AppRun']);
  if (packed.stdout !== launcher || (await run(output, ['--appimage-offset'])).stdout !== stdout) {
    throw new Error('AppImage launcher verification failed');
  }
  await rename(output, image);
}
