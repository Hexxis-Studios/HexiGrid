import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const ZERO_SHA = /^0+$/;
const forbiddenPaths = [
  /(^|\/)\.env(?:\.(?!example$).+)?$/i,
  /(^|\/)(?:data\/vault|data\/runner-profiles|data\/workspace|data\/media|data\/plugins)(?:\/|$)/i,
  /(^|\/)data\/(?:control-room\.json|\.runtime\.json|\.instance\.lock|.*\.state-key)$/i,
  /(^|\/)data\/\.development-fresh-start$/i,
  /(^|\/)(?:credentials|client_secret|token)[^/]*\.json$/i,
  /\.(?:pem|key|p12|pfx|jks|keystore)$/i,
  /(?:^|\/)(?:\.npmrc|\.runtimeconfig\.json|google-services\.json|(?:service-?account|.*-firebase-adminsdk-).*\.json)$/i,
  /(?:^|\/)(?:secrets|\.google|\.openai|\.firebase)(?:\/|$)/i,
  /(?:^|\/)(?:.*\.(?:hexigrid|aveniq)-backup|(?:hexigrid|aveniq)-backup-.*)\.json$/i
];
const secretPatterns = [
  ['OpenAI-style key', /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}\b/g],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{30,}\b/g],
  ['Google OAuth client secret', /\bGOCSPX-[0-9A-Za-z_-]{10,100}\b/g],
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g],
  ['Slack token', /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/g],
  ['Tailscale auth key', /\btskey-(?:auth|api|client|secret)-[A-Za-z0-9_-]{16,}\b/g],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/g],
  ['private key', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g],
  ['authorization bearer value', /\bauthorization\s*[:=]\s*["']?bearer\s+[A-Za-z0-9._~+\/-]{20,}/gi],
  ['machine-specific Windows profile', /[A-Za-z]:[\\/]+Users[\\/]+(?!(?:Public|Default)[\\/])[^\\/\s"']+/gi]
];

function git(args, options = {}) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, ...options });
}

function candidateFiles() {
  return git(['ls-files', '--cached', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean);
}

// Use object IDs so paths containing spaces, colons or newlines stay unambiguous.
function committedFiles(revision) {
  const entries = git(['ls-tree', '-r', '-z', revision]).split('\0').filter(Boolean);
  const objects = entries.map(entry => {
    const tab = entry.indexOf('\t');
    const [mode, type, oid] = entry.slice(0, tab).split(' ');
    if (tab < 0 || type !== 'blob' || !['100644', '100755'].includes(mode)) {
      throw new Error('Review non-regular source before sharing');
    }
    return { file: entry.slice(tab + 1), oid };
  });
  const contents = new Map();
  if (!objects.length) return contents;
  const data = git(['cat-file', '--batch'], {
    // The reviewed Android libraries for ARM and x86 bring the tree above 128 MiB.
    maxBuffer: 256 * 1024 * 1024, encoding: null, input: objects.map(({ oid }) => oid + '\n').join('')
  });
  let offset = 0;
  for (const { file, oid } of objects) {
    const header = data.indexOf(10, offset);
    const [id, type, count] = data.toString('ascii', offset, header).split(' ');
    const size = Number(count);
    const end = header + 1 + size;
    if (header < 0 || id !== oid || type !== 'blob' || !Number.isSafeInteger(size) ||
        size < 0 || data[end] !== 10 || contents.has(file)) throw new Error('Invalid Git object stream');
    contents.set(file, data.subarray(header + 1, end));
    offset = end + 1;
  }
  if (offset !== data.length) throw new Error('Unexpected Git object data');
  return contents;
}

async function snapshotFiles(directory, parent = '') {
  const files = [];
  for (const item of await readdir(directory, { withFileTypes: true })) {
    const relative = parent ? `${parent}/${item.name}` : item.name;
    if (item.isSymbolicLink() || /(?:^|\/)(?:\.git|node_modules|releases|qa-assets)(?:\/|$)/i.test(relative)) {
      throw new Error(`Unexpected snapshot entry: ${relative}`);
    }
    if (item.isDirectory()) files.push(...await snapshotFiles(path.join(directory, item.name), relative));
    else if (item.isFile()) files.push(relative);
    else throw new Error(`Unsupported snapshot entry: ${relative}`);
  }
  return files;
}

function pushedPatch(localSha, remoteSha) {
  if (!localSha) return '';
  if (!remoteSha || ZERO_SHA.test(remoteSha)) return git(['log', '--format=', '--no-ext-diff', '-p', localSha]);
  // Scan additions in every outgoing commit, including material later removed.
  // Deleted lines and context already on the remote are not new disclosures.
  return git(['log', '--format=', '--no-ext-diff', '-U0', `${remoteSha}..${localSha}`])
    .split('\n').filter(line => line.startsWith('+')).join('\n');
}

function privateDevelopmentPath(file) {
  return /^(?:AGENTS\.md|WORKER_SUMMARY[^/]*\.md)$/i.test(file)
    || /^docs\/(?:evidence|qa|legal-review)\//i.test(file)
    || /^docs\/(?:.*[-_])?(?:HANDOFF|PLAN|PLANS|READINESS|ACCEPTANCE|WORKSTREAMS|ROADMAP)(?:[-_.]|$)/i.test(file)
    || /^docs\/(?:BROWSER-ACCESS-DIAGNOSTIC|PROJECT-COMPLETION-BOARD|PROJECT-STATUS|RELEASE-TASKLIST|VISUAL-INTERACTION-LEDGER|DESKTOP-QA-SHIFT(?:-\d{4}-\d{2}-\d{2})?)\.md$/i.test(file);
}

// Pin the reviewed native inputs, Gradle wrapper and public texture fixtures.
const reviewedBinaryHashes = new Map([
  ['mobile-android/android/app/src/main/jniLibs/x86_64/libgojni.so', '2494858f2a2b9170f7d406d11c6f2284627954213396d8556879f488a87a5aee'],
  ['mobile-android/android/app/src/main/jniLibs/x86_64/libtailscale.so', '2b37ce6586baf29dbae2a70fda98b9119515ede36c39f6aaa7691d688035713f'],
  ['mobile-android/android/app/libs/tailsocks-appctr.aar', 'fc24d4114f927aee31c4fd8925d725ce72c4c90a71dc45f73c9352226aa64e83'],
  ['mobile-android/android/app/src/main/jniLibs/arm64-v8a/libtailscale.so', 'eeac8f343cd28558c2d41df03a50a05434c59bf043a5ba28e768226e38fc9a6a'],
  ['mobile-android/android/gradle/wrapper/gradle-wrapper.jar', '7d3a4ac4de1c32b59bc6a4eb8ecb8e612ccd0cf1ae1e99f66902da64df296172'],
  ['test/fixtures/ktx2/2d_etc1s.ktx2', 'e56ddcc757fc73ff06bb0dac2a3533ce79c1e196ad895a3ff7dcc4d9de6b9d5d'],
  ['test/fixtures/ktx2/2d_uastc.ktx2', '21b6912cae1f074ae3eda1b751f43c36eafc7eb83f3af71f85bba2ccbafce125']
]);
function scan(label, bytes, findings) {
  if (reviewedBinaryHashes.has(label)) {
    if (createHash('sha256').update(bytes).digest('hex') !== reviewedBinaryHashes.get(label)) findings.push(label + ': changed binary needs review');
    return;
  }
  const content = bytes.toString('utf8');
  if (content.includes('\0')) {
    if (/\.(?:ico|webp|png|wasm|jpg|jpeg|gif|woff2?|mp3|wav|mp4|glb)$/i.test(label)) return;
    findings.push(label + ': unexpected binary or non-UTF-8 source, review before sharing');
    return;
  }
  for (const [kind, pattern] of secretPatterns) {
    pattern.lastIndex = 0;
    if (kind === 'Google API key' && (['client/firebase-google.js', 'public/vendor/firebase-google.js'].includes(label) || label === 'outgoing commit history')) {
      const publicKeys = [...new Set(content.match(pattern) || [])];
      pattern.lastIndex = 0;
      const isBoundFirebaseConfig = publicKeys.length === 1 && content.includes('hexigrid.firebaseapp.com') && content.includes('1007956777224');
      if (isBoundFirebaseConfig) continue;
    }
    if (pattern.test(content)) findings.push(`${label}: possible ${kind}`);
  }
}

const [option, value, ...extra] = process.argv.slice(2);
const snapshot = option === '--snapshot';
if (snapshot && (!value || extra.length)) throw new Error('Usage: node scripts/release-preflight.mjs --snapshot <folder>');
const localSha = snapshot ? undefined : option;
const remoteSha = snapshot ? undefined : value;
const root = snapshot ? path.resolve(value) : ROOT;
// A manual snapshot or outgoing-range scan may skip npm's release command.
// Never package the private QA log or turn unverified checks into a privacy failure.
if (snapshot || localSha) {
  const { existsSync } = await import('node:fs');
  if (existsSync(path.join(ROOT, 'scripts/check-release-coverage.mjs'))) {
    const { reportCoverage } = await import('./check-release-coverage.mjs');
    reportCoverage();
  }
}
const findings = [];
const committed = localSha ? committedFiles(localSha) : null;
const files = snapshot ? await snapshotFiles(root) : committed ? [...committed.keys()] : candidateFiles();
for (const file of files) {
  const normalized = file.replaceAll('\\', '/');
  if (forbiddenPaths.some((pattern) => pattern.test(normalized))) findings.push(`${file}: private runtime or credential file must not be tracked`);
  if (snapshot && (privateDevelopmentPath(normalized) || /^data\/(?!\.gitkeep$)/i.test(normalized) ||
      /\.(?:log|exe|msi|iso|db|sqlite|zip)$/i.test(normalized))) {
    findings.push(`${file}: internal or generated file in contributor snapshot`);
  }
  if (snapshot) {
    scan(normalized, await readFile(path.join(root, file)), findings);
    continue;
  }
  if (!localSha) {
    try { scan(normalized, await readFile(path.join(root, file)), findings); }
    catch (error) {
      if (error.code !== 'ENOENT') findings.push(file + ': unable to inspect working file');
    }
    continue;
  }
  scan(file, committed.get(file), findings);
}
if (localSha) {
  scan('outgoing commit history', pushedPatch(localSha, remoteSha), findings);
  const range = !remoteSha || ZERO_SHA.test(remoteSha) ? [localSha] : [`${remoteSha}..${localSha}`];
  const historyPaths = git(['log', '--format=', '--name-only', '-z', ...range]).split('\0').filter(Boolean);
  if (historyPaths.some(file => forbiddenPaths.some(pattern => pattern.test(file)))) {
    findings.push('outgoing commit history contains a private runtime or credential file');
  }
  if (historyPaths.some(privateDevelopmentPath)) {
    findings.push('outgoing commit history contains internal plans, handoffs or QA material; use a reviewed clean source snapshot instead of publishing this private working history');
  }
}

if (findings.length) {
  console.error('HexiGrid privacy check failed:');
  for (const finding of [...new Set(findings)]) console.error(`- ${finding}`);
  process.exit(1);
}

console.log(`HexiGrid privacy gate passed: ${files.length} candidate files checked${localSha ? ' plus the outgoing commit range' : ''}.`);
