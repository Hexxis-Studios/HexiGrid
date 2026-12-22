import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentLinkSkillBundle } from '../lib/agent-link-skill-bundle.mjs';
import { npmPackFiles } from './helpers/npm-pack-files.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('actual distribution excludes private development material and includes public guides', async () => {
  const files = await npmPackFiles(root);
  for (const file of ['AI-POLICY.md', 'LICENSE.md', 'scripts/check-release-coverage.mjs']) assert.ok(files.includes(file), file);
  const notices = await readFile(path.join(root, 'THIRD-PARTY-NOTICES.md'), 'utf8');
  for (const [, file] of notices.matchAll(/\]\(((?:docs|public)\/licenses\/[^)]+)\)/g)) {
    assert.ok(files.includes(file), 'Missing notice ' + file);
    assert.ok((await readFile(path.join(root, file), 'utf8')).trim());
  }
  assert.ok(files.includes('scripts/build-dependency-notices.mjs'));
  for (const file of ['scripts/build-deskdive.mjs', 'lib/deskdive.mjs', 'docs/licenses/dasp_sample-0.11.0-MIT.txt',
    'docs/licenses/harfrust-0.5.2-MIT.txt', ...['Cargo.toml', 'Cargo.lock', 'LICENSE-MIT', 'build.rs', 'src/main.rs',
      'src/windows.rs', 'src/unix.rs', 'src/focus.c', 'src/focus.m'].map(name => 'integrations/deskdive/' + name)]) {
    assert.ok(files.includes(file), 'Missing desktop source ' + file);
  }
  assert.ok(!files.some(file => /^integrations\/deskdive\/(?:bin|target)\//.test(file)), 'Build each native helper for the target host');
  for (const file of ['scripts/workspace-host.mjs', 'docs/ALWAYS-ON-HOST.md', 'lib/host-owner.mjs', 'lib/provider-model-identity.mjs',
    'lib/agent-skill-workflow.mjs', 'lib/health-diagnostics.mjs']) {
    assert.ok(files.includes(file), 'Missing host or continuity dependency ' + file);
  }
  assert.ok(files.includes('scripts/pool-worker-auth.py'));
  assert.ok(files.includes('scripts/pool_workspaces.py'), 'the pool adapter requires its workspace status module');
  for (const file of ['lib/room-direct-reply.mjs', 'lib/room-turn-context.mjs', 'lib/room-handoff.mjs', 'lib/linked-room-chat-core.mjs', 'lib/media-routes.mjs', 'lib/vm-routes.mjs', 'lib/usage-routes.mjs', 'lib/provider-account-routes.mjs', 'lib/chatgpt-signin-routes.mjs', 'lib/provider-settings-routes.mjs', 'lib/room-management-routes.mjs', 'lib/workspace-search-routes.mjs', 'lib/backup-routes.mjs', 'lib/workspace-sync-routes.mjs']) {
    assert.ok(files.includes(file), `Missing runtime module: ${file}`);
  }
  const bundle = await agentLinkSkillBundle(path.join(root, 'integrations/hexigrid-link'), root);
  for (const file of bundle.files) {
    const packagedPath = file.path.startsWith('lib/') ? file.path : `integrations/hexigrid-link/${file.path}`;
    assert.ok(files.includes(packagedPath), `Missing Link bundle file: ${packagedPath}`);
  }
  const packageJson = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  const publicDocs = new Set(packageJson.files.filter(file => file.startsWith('docs/')));
  for (const file of files) {
    assert.doesNotMatch(file, /(?:^|\/)(?:AGENTS\.md|WORKER_SUMMARY[^/]*|\.git|\.env(?:\..*)?|node_modules)(?:\/|$)/i);
    assert.doesNotMatch(file, /^scripts\/(?:accept-|benchmark-)/);
    assert.doesNotMatch(file, /^integrations\/call-browser\/native\/(?:bin|obj)\//);
    assert.doesNotMatch(file, /^data\/(?!\.gitkeep$)/);
    if (file.startsWith('docs/')) assert.ok(publicDocs.has(file) || file.startsWith('docs/licenses/'), `Unreviewed document included: ${file}`);
  }
  for (const required of ['README.md', 'LICENSE.md', 'docs/HOW-TO-GUIDE.md', 'docs/AGENT-INTEGRATION-PROMPT.md', 'docs/ALPHA-RELEASE-NOTES.md', 'docs/licenses/openai-whisper-MIT.txt', 'config/local-embedding-model.json', 'server.mjs', 'lib/agent-link.mjs', 'public/index.html', 'public/model-selection.js', 'public/workspace-search.js', 'public/agent-records-ui.js', 'public/neural-map-ui.js']) {
    assert.ok(files.includes(required), `Missing public/runtime file: ${required}`);
  }
});

test('npm omits misplaced local artifacts inside its included source trees', async t => {
  const fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'hexigrid-pack-private-'));
  t.after(() => fs.rm(fixture, { recursive: true, force: true }));
  for (const file of ['.gitignore', '.npmignore', 'package.json']) {
    await fs.copyFile(path.join(root, file), path.join(fixture, file));
  }
  const source = ['public/library/index.html', 'public/library/preferences.json', 'lib/mail.mjs'];
  const privateFiles = [
    'public/library/.hexigrid-ui-qa-probe/screen.png', 'public/library/qa-artifacts/screen.png',
    'public/library/fixture.hexigrid-backup.json', 'lib/nested/hexigrid-backup-fixture.json',
    'public/library/fixture.aveniq-backup.json', 'lib/nested/aveniq-backup-fixture.json',
    'public/library/session.tokens.json', 'public/library/credentials.fixture.json',
    'public/library/.env', 'lib/nested/.env.local', 'public/library/fixture.pem',
    'lib/nested/serviceAccount-fixture.json', 'public/library/secrets/export.txt',
    'public/library/control-room.json', 'public/library/workspace.state-key',
    'public/library/debug.log', 'public/library/task.sqlite', 'public/library/fixture.exe'
  ];
  for (const name of [...source, ...privateFiles]) {
    const file = path.join(fixture, name);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, 'Synthetic release fixture.\n');
  }
  const files = await npmPackFiles(fixture);
  for (const file of source) assert.ok(files.includes(file), file);
  for (const file of privateFiles) assert.equal(files.includes(file), false, file);
});

test('push preflight refuses private plans retained in earlier commits after current-file removal', async t => {
  const fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'hexigrid-public-history-'));
  t.after(() => fs.rm(fixture, { recursive: true, force: true }));
  await fs.mkdir(path.join(fixture, 'scripts'));
  await fs.mkdir(path.join(fixture, 'docs'));
  await fs.copyFile(path.join(root, 'scripts/release-preflight.mjs'), path.join(fixture, 'scripts/release-preflight.mjs'));
  // Isolate temporary history from pre-push Git environment variables.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  const git = args => execFileSync('git', args, { cwd: fixture, env, encoding: 'utf8', stdio: 'pipe' }).trim();
  git(['init', '-b', 'main']);
  const commit = message => {
    git(['add', '.']);
    git(['-c', 'user.name=Release test', '-c', 'user.email=release@example.invalid', 'commit', '-m', message]);
  };
  await fs.writeFile(path.join(fixture, 'README.md'), 'Synthetic public application.\n');
  commit('Public source');
  const script = path.join(fixture, 'scripts/release-preflight.mjs');
  assert.doesNotThrow(() => execFileSync(process.execPath, [script, 'HEAD'], { env, encoding: 'utf8', stdio: 'pipe' }));
  const draft = path.join(fixture, 'draft.md');
  await fs.writeFile(draft, ['GOCSPX', 'public-fixture-only-123456'].join('-'));
  commit('Private draft');
  const outgoing = git(['rev-parse', 'HEAD']);
  await fs.unlink(draft);
  commit('Clean working tree');
  assert.throws(() => execFileSync(process.execPath, [script, outgoing, outgoing], { env, stdio: 'pipe' }),
    error => error.status === 1 && String(error.stderr).includes('draft.md: possible Google OAuth'));
  const beforeBackup = git(['rev-parse', 'HEAD']);
  const backup = path.join(fixture, 'local.hexigrid-backup.json');
  await fs.writeFile(backup, '{}');
  commit('Unintended backup');
  await fs.unlink(backup);
  commit('Removed backup');
  assert.throws(() => execFileSync(process.execPath, [script, 'HEAD', beforeBackup], { env, stdio: 'pipe' }),
    error => error.status === 1 && String(error.stderr).includes('history contains a private runtime'));
  for (const name of ['WORKSTREAMS.md', 'DESKTOP-QA-SHIFT-2026-11-18.md', 'PROJECT-STATUS.md']) {
    const base = git(['rev-parse', 'HEAD']);
    const file = path.join(fixture, 'docs', name);
    await fs.writeFile(file, 'Synthetic private planning sentinel.\n');
    commit('Internal development');
    await fs.unlink(file);
    commit('Remove current note');
    assert.throws(() => execFileSync(process.execPath, [script, 'HEAD', base], { env, encoding: 'utf8', stdio: 'pipe' }), error => {
      assert.match(String(error.stderr), /outgoing commit history contains internal/);
      assert.equal(String(error.stderr).includes('Synthetic private planning sentinel'), false);
      return error.status === 1;
    }, name);
  }
});

test('snapshot preflight checks untracked contents without Git metadata', async t => {
  const fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'hexigrid-source-review-'));
  t.after(() => fs.rm(fixture, { recursive: true, force: true }));
  await fs.writeFile(path.join(fixture, 'README.md'), 'Synthetic public source.');
  const scan = () => execFileSync(process.execPath, [path.join(root, 'scripts/release-preflight.mjs'), '--snapshot', fixture],
    { encoding: 'utf8', stdio: 'pipe' });
  assert.match(scan(), /1 candidate files checked/);
  await fs.mkdir(path.join(fixture, 'data'));
  await fs.writeFile(path.join(fixture, 'data', 'export.json'), '{}');
  await fs.writeFile(path.join(fixture, 'setup.ps1'), 'Synthetic local text', 'utf16le');
  await fs.writeFile(path.join(fixture, 'settings.json'), JSON.stringify({ home: ['C:', 'Users', 'example'].join('\\') }));
  await fs.writeFile(path.join(fixture, 'profile.md'), ['C:', 'Users', 'example'].join('/'));
  await fs.writeFile(path.join(fixture, 'service-account.json'), '{}');
  assert.throws(scan, error => {
    const diagnostics = String(error.stderr);
    assert.match(diagnostics, /data\/export.json: internal/);
    assert.match(diagnostics, /setup.ps1: unexpected binary/);
    assert.match(diagnostics, /settings.json: possible machine-specific/);
    assert.match(diagnostics, /profile.md: possible machine-specific/);
    assert.match(diagnostics, /service-account.json: private/);
    return error.status === 1;
  });
  const syntheticKey = ['GOCSPX', 'public-fixture-only-123456'].join('-');
  await fs.writeFile(path.join(fixture, 'settings.js'), syntheticKey);
  await fs.mkdir(path.join(fixture, 'docs'));
  await fs.writeFile(path.join(fixture, 'docs', 'RELEASE-TASKLIST.md'), 'Synthetic internal plan.');
  assert.throws(scan, error => {
    assert.equal(error.status, 1);
    assert.match(String(error.stderr), /possible Google OAuth client secret/);
    assert.match(String(error.stderr), /internal or generated file/);
    assert.equal(String(error.stderr).includes(syntheticKey), false);
    return true;
  });
});
