import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

test('submitting a valid HexOS new-tab address leaves the shared search field empty', async () => {
  const source = await readFile(new URL('../integrations/hexos/browser/browser.js', import.meta.url), 'utf8');
  const parser = source.slice(source.indexOf('  function webAddress'), source.indexOf('  function persistTabs'));
  const registration = source.match(/  \$\('#newTabSearch'\)\.addEventListener\('submit',[\s\S]+?\r?\n  \}\);/)?.[0];
  assert.ok(registration);
  const query = { value: 'http://10.0.2.2:4321/alpha' };
  const visited = [];
  let submit;
  vm.runInNewContext(parser + registration, {
    URL, state: { settings: {} }, currentTab: () => ({}), navigate: address => visited.push(address),
    $: selector => selector === '#newTabQuery' ? query : { addEventListener: (_, handler) => { submit = handler; } }
  });

  submit({ preventDefault() {} });
  assert.deepEqual(visited, ['http://10.0.2.2:4321/alpha']);
  assert.equal(query.value, '');
  query.value = 'http://[';
  submit({ preventDefault() {} });
  assert.equal(visited.length, 1);
  assert.equal(query.value, 'http://[');
});

test('embedded HexOS Browser renders native tabs and runs scoped actions through Chromium', {
  skip: process.env.HEXIGRID_NATIVE_BROWSER_TEST !== '1',
}, async t => {
  const temp = await realpath(tmpdir());
  const profile = await mkdtemp(path.join(temp, 'hexigrid-browser-native-'));
  const electron = fileURLToPath(new URL(process.platform === 'win32'
    ? '../node_modules/electron/dist/electron.exe' : '../node_modules/electron/dist/electron', import.meta.url));
  const fixture = fileURLToPath(new URL('./fixtures/embedded-browser-native.cjs', import.meta.url));
  try {
    const child = spawn(electron, [fixture], { windowsHide: true,
      env: { ...process.env, HEXIGRID_BROWSER_TEST_PROFILE: profile } });
    t.diagnostic(`Electron PID ${child.pid}, disposable profile ${profile}`);
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
    const result = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) => resolve({ code, signal }));
    });
    assert.deepEqual(result, { code: 0, signal: null }, output);
    t.diagnostic(output.trim());
  } finally {
    if (path.dirname(await realpath(profile)) === temp) await rm(profile, { recursive: true, maxRetries: 5, retryDelay: 150 });
  }
});
