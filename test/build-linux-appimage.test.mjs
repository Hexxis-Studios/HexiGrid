import assert from 'node:assert/strict';
import test from 'node:test';
import { generateAppRunScript } from 'app-builder-lib/out/targets/appimage/appImageUtil.js';
import { sandboxedLauncher } from '../scripts/build-linux-appimage.mjs';

const config = { ExecutableName: 'hexigrid-desktop', ProductName: 'HexiGrid', ProductFilename: 'HexiGrid' };

test('AppImage refuses a missing sandbox and preserves arguments on a supported host', () => {
  const source = generateAppRunScript(config);
  const launcher = sandboxedLauncher(source);
  assert.doesNotMatch(launcher, /trap atexit|NO_SANDBOX/);
  assert.match(launcher, /--no-sandbox\|--no-sandbox=\*\) fail/);
  assert.match(launcher, /exit 1\n}/);
  assert.match(launcher, /! unshare -Ur true [^\n]*\n  fail "[^"]*\.deb[^"]*"\nfi\nexec "\$BIN" "\$@"\n$/);
  assert.equal(launcher.match(/\bexec\s/g)?.length, 1);
});

test('AppImage launcher replacement rejects changed templates and license prompts', () => {
  const source = generateAppRunScript(config);
  assert.throws(() => sandboxedLauncher(source + '\n'), /Unexpected AppImage launcher/);
  assert.throws(() => sandboxedLauncher(generateAppRunScript({ ...config, EulaFile: 'license.txt' })),
    /Unexpected AppImage launcher/);
});
