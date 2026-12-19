import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { trackWindowsStaging } from '../scripts/build-staging.mjs';

const stamp = '2026-12-12T22-24-52-616Z';
function fixture(t) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'hg-build-test-')));
  console.log(process.pid, root);
  t.after(() => fs.rmSync(root, { recursive: true }));
  const output = path.join(root, 'releases', 'windows-0.1.7-' + stamp);
  const engine = path.join(root, 'releases', 'desktop-engine-win32-' + stamp);
  const build = path.join(output, 'build');
  const artifacts = path.join(output, 'artifacts');
  const report = path.join(output, 'build-report.json');
  for (const dir of [path.join(engine, 'data'), build, path.join(artifacts, 'win-unpacked')]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(path.join(engine, 'server.mjs'), 'export {};');
  fs.writeFileSync(path.join(build, 'installer.nsh'), '');
  const setup = path.join(artifacts, 'setup.exe');
  fs.writeFileSync(setup, 'artifact');
  const sha256 = createHash('sha256').update(fs.readFileSync(setup)).digest('hex');
  const save = () => fs.writeFileSync(report, JSON.stringify({
    version: '0.1.7', platform: 'win32', sourceDigest: sha256, packagedSourceDigest: sha256,
    artifacts: [{ file: path.relative(root, setup), bytes: fs.statSync(setup).size, sha256 }]
  }));
  return { engine, build, report, setup, save, start: () => trackWindowsStaging(root, '0.1.7', stamp) };
}

test('only fresh staging is removed after a successful report', async t => {
  const f = fixture(t);
  const retire = f.start();
  f.save();
  assert.throws(f.start, /existing/);
  await retire();
  for (const dir of [f.build, f.engine]) assert.ok(!fs.existsSync(dir));
  for (const file of [f.report, f.setup, path.join(path.dirname(f.setup), 'win-unpacked')]) assert.ok(fs.existsSync(file));
});

test('no report or missing installer preserves both folders', async t => {
  const f = fixture(t);
  const retire = f.start();
  await assert.rejects(retire, /ENOENT/);
  f.save();
  fs.writeFileSync(f.setup, 'modified');
  await assert.rejects(retire, /checksum/);
  fs.unlinkSync(f.setup);
  await assert.rejects(retire, /ENOENT/);
  assert.ok(fs.existsSync(f.engine) && fs.existsSync(f.build));
});

test('added data and replaced directories survive cleanup', async t => {
  const f = fixture(t);
  const retire = f.start();
  const data = path.join(f.engine, 'data', 'work.txt');
  fs.writeFileSync(data, 'keep');
  fs.renameSync(f.build, f.build + '-original');
  fs.mkdirSync(f.build);
  fs.writeFileSync(path.join(f.build, 'installer.nsh'), '');
  f.save();
  await assert.rejects(retire, AggregateError);
  assert.equal(fs.readFileSync(data, 'utf8'), 'keep');
  assert.ok(fs.existsSync(f.build));
});

test('rejects workspace data and redirected staging', t => {
  const f = fixture(t);
  const file = path.join(f.engine, 'data', 'work.txt');
  fs.writeFileSync(file, 'keep');
  assert.throws(f.start, /Workspace/);
  fs.unlinkSync(file);
  const link = path.join(f.build, 'redirect');
  fs.symlinkSync(f.engine, link, 'junction');
  assert.throws(f.start, /Unexpected/);
  fs.unlinkSync(link);
});
