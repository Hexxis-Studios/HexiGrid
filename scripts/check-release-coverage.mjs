import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const log = path.join(root, 'docs/DESKTOP-QA-SHIFT-2026-11-18.md');
const platforms = ['Windows', 'macOS', 'Linux', 'Chromebook', 'Android', 'Browser'];
const sources = ['public', 'lib', 'client', 'desktop', 'mobile-android', 'integrations', 'config', 'server.mjs',
  'LICENSE.md', 'AI-POLICY.md', 'package.json', 'package-lock.json', 'scripts/build-browser.mjs', 'scripts/build-desktop.mjs', 'scripts/build-deskdive.mjs'];
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 16000000 });
const runtime = file => /^(?:LICENSE|AI-POLICY)\.md$/.test(file)
  || /^integrations\/deskdive\/(?:Cargo\.(?:lock|toml)|build\.rs|src\/.+\.(?:rs|c|m))$/.test(file)
  || /\.(?:[cm]?js|css|html|java|kt|gradle|xml|ps1|py|json|webmanifest)$/.test(file)
  && !/(?:^|\/)(?:test|tests|design-reference[^/]*\.html)(?:\/|$)/.test(file);

// The development checkout has private history. Compare content against the
// recorded sanitized release, without fetching, staging or reading credentials.
function changedInputs(repository, revision) {
  const before = new Map();
  for (const entry of git(repository, 'ls-tree', '-rz', revision, '--', ...sources).split('\0')) {
    const [header, file] = entry.split('\t');
    if (file && runtime(file)) before.set(file, header.split(' ')[2]);
  }
  if (!before.has('server.mjs')) throw new Error('Missing release baseline');
  const current = git(root, '--work-tree=.', 'ls-files', '-co', '--exclude-standard', '-z', '--', ...sources);
  const changes = new Map();
  for (const file of new Set([...before.keys(), ...current.split('\0').filter(runtime)])) {
    const source = path.join(root, file);
    if (!existsSync(source) && !before.has(file)) continue;
    const data = existsSync(source) ? Buffer.from(readFileSync(source, 'utf8').replaceAll('\r\n', '\n')) : null;
    const id = data ? createHash('sha1').update('blob ' + data.length + '\0').update(data).digest('hex') : 'removed';
    if (before.get(file) !== id) changes.set(file, id);
  }
  return changes;
}

export function checkRows(section, changes) {
  const gaps = [], covered = new Set();
  const rows = section.split('\n').filter(line => line.startsWith('| ')).map(line => line.split('|').slice(1, -1).map(s => s.trim()));
  const expected = ['Workflow', 'Changed inputs', 'Revision', ...platforms];
  if (!rows.some(row => row.join('|') === expected.join('|'))) return ['Missing platform coverage table'];
  const evidence = /^(LIVE|REUSE|N\/A) (?!pending\b|unknown\b|open\b|todo\b|tbd\b)\S.+/i;
  for (const [workflow, inputs, revision, ...cells] of rows) {
    if (workflow === 'Workflow' || /^[-:]+$/.test(workflow)) continue;
    if (!workflow || !inputs || cells.length !== platforms.length) { gaps.push('Malformed coverage row'); continue; }
    const files = inputs.split(/\s+/);
    const digest = createHash('sha256');
    for (const file of files.sort()) {
      covered.add(file);
      if (!changes.has(file)) gaps.push(workflow + ' — review outdated input ' + file);
      digest.update(file + '\0' + changes.get(file) + '\0');
    }
    const actual = digest.digest('hex').slice(0, 12);
    if (revision !== actual) gaps.push(workflow + ' — inputs changed, review affected evidence (' + actual + ')');
    const missing = platforms.filter((_, i) => !evidence.test(cells[i]));
    if (missing.length) gaps.push(workflow + ' — open on ' + missing.join(', '));
    if (!cells.some(cell => /^(LIVE|REUSE) \S.+/.test(cell)) && !missing.length) gaps.push(workflow + ' — no live evidence');
  }
  if (!covered.size) gaps.push('Missing workflow evidence');
  for (const file of changes.keys()) if (!covered.has(file)) gaps.push('Unassigned change — ' + file);
  return gaps;
}

export function reportCoverage() {
  try {
    if (!existsSync(log)) throw new Error('Private QA record is absent from this source snapshot. Check coverage in the development checkout.');
    const section = readFileSync(log, 'utf8').split('<!-- release-coverage -->').at(-1).split('<!-- /release-coverage -->')[0];
    const base = section.match(/^Baseline (releases\/[\w.-]+) ([a-f0-9]{40})$/m);
    if (!base) throw new Error('Missing sanitized baseline in the active QA record');
    const changes = changedInputs(path.join(root, base[1]), base[2]);
    const gaps = checkRows(section, changes);
    if (!gaps.length) {
      console.log('Coverage records present for ' + changes.size + ' changed inputs. This checks documentation only.');
      return true;
    }
    console.warn('Platform coverage incomplete. ' + gaps.length + ' findings.\n' + gaps.slice(0, 30).join('\n'));
  } catch (error) { console.warn('Platform coverage unverified. ' + error.message); }
  return false;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!reportCoverage() && process.argv.includes('--strict')) process.exitCode = 1;
}
