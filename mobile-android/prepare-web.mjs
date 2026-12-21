import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';
import { expressiveVoiceAssets, readExpressiveVoiceAsset } from '../lib/expressive-voice-assets.mjs';
import { CHATGPT_CLIENT_CONFIG, registeredChatGPTClientId } from '../public/chatgpt-plan.mjs';
import { HF_CLIENT_CONFIG, registeredHuggingFaceClientId } from '../public/huggingface-oauth.mjs';
import '../public/pwa-policy.js';
// Direct Android builds must package the same Link instructions as cap sync.
import './relay-worker/prepare-assets.mjs';

const mobile = import.meta.dirname;
const root = path.resolve(mobile, '..');
const { version: appVersion } = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
const output = path.join(mobile, 'www');
const { stdout } = await promisify(execFile)('git', ['ls-files', '-z', '--', 'public'], { cwd: root });
const files = [...new Set([
  ...stdout.split('\0').filter(Boolean),
  // Lazy VM artwork and redistribution notices are outside the offline shell.
  'public/hexos-assembly.webp', 'public/hexos-heartbeat.webp', 'public/hexos-rotation.webp',
  'public/licenses/emojibase.txt', 'public/vendor/three-LICENSE.txt', 'public/vendor/web-llm-LICENSE.txt',
  ...[...globalThis.HexiGridPwaPolicy.SHELL_ASSETS, ...globalThis.HexiGridPwaPolicy.LAZY_STATIC_ASSETS]
    .map(url => url === '/' ? 'public/index.html' : 'public' + url)
])];
if (!files.includes('public/index.html')) throw new Error('HexiGrid browser assets are missing.');
await fs.rm(output, { recursive: true, force: true });
const voiceVendor = path.join(output, 'vendor', 'expressive-voice');
await fs.mkdir(voiceVendor, { recursive: true });
for (const file of ['LICENSE.md', 'AI-POLICY.md']) await fs.copyFile(path.join(root, file), path.join(output, file));
await Promise.all([...expressiveVoiceAssets.keys()].map(async file => fs.writeFile(path.join(voiceVendor, file), await readExpressiveVoiceAsset(file))));
for (const file of files) {
  const source = path.join(root, file);
  let stat;
  try { stat = await fs.lstat(source); }
  catch (error) { if (error.code === 'ENOENT') continue; throw error; }
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`Invalid browser asset: ${file}`);
  const target = path.join(output, file.slice('public/'.length));
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.copyFile(source, target);
}
// The shared scorer is a new source file and may not yet appear in git ls-files.
await fs.copyFile(path.join(root, 'public', 'task-output-checks.mjs'), path.join(output, 'task-output-checks.mjs'));
await fs.copyFile(path.join(root, 'public', 'evaluation-fingerprints.mjs'), path.join(output, 'evaluation-fingerprints.mjs'));
for (const file of ['agent-skills.mjs', 'agent-skill-context.mjs', 'evaluation-profile.mjs', 'continuity-security.mjs', 'agent-profile-sync.mjs', 'memory-risk.mjs']) await fs.copyFile(path.join(root, 'public', file), path.join(output, file));
for (const file of ['dated-memory-history.mjs', 'memory-entities.mjs']) await fs.copyFile(path.join(root, 'public', file), path.join(output, file));
await fs.copyFile(path.join(root, 'public', 'chatgpt-plan.mjs'), path.join(output, 'chatgpt-plan.mjs'));
await fs.copyFile(path.join(root, 'public', 'grok-oauth.mjs'), path.join(output, 'grok-oauth.mjs'));
for (const [filename, validate] of [[CHATGPT_CLIENT_CONFIG, registeredChatGPTClientId], [HF_CLIENT_CONFIG, registeredHuggingFaceClientId]]) {
  const config = await fs.readFile(path.join(root, 'public', filename), 'utf8')
    .catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  if (config === null) continue;
  const clientId = validate(JSON.parse(config));
  if (!clientId) throw new Error(`${filename} has an invalid public client ID.`);
  await fs.writeFile(path.join(output, filename), JSON.stringify({ clientId }));
}
await fs.copyFile(path.join(root, 'public', 'evaluations-ui.js'), path.join(output, 'evaluations-ui.js'));
// The APK contains no desktop server. Select the existing standalone runtime
// explicitly rather than probing Android's unrelated localhost services.
const index = path.join(output, 'index.html');
const html = await fs.readFile(index, 'utf8');
const runtime = '<script src="/standalone-runtime.js" defer></script>';
if (!html.includes(runtime)) throw new Error('Standalone runtime script was not found.');
await fs.copyFile(path.join(mobile, 'android-content-policy.js'), path.join(output, 'android-content-policy.js'));
await fs.writeFile(index, html.replace(runtime, '<script src="/android-content-policy.js" defer></script>\n    <script src="/standalone-memory.js" defer></script>\n    ' + `${runtime}\n    <script src="/android-start.js" defer></script>`));
await fs.writeFile(path.join(output, 'android-start.js'), `
window.HexiGridAppVersion = ${JSON.stringify(appVersion)};
window.HexiGridStandalone.activate();
window.HexiGridConnectivity?.markOnline();
// The APK supplies its own assets. Retire the older browser shell worker.
navigator.serviceWorker?.getRegistration('/').then(registration => {
  const worker = registration?.active || registration?.waiting || registration?.installing;
  if (worker?.scriptURL === new URL('/sw.js', location.origin).href) return registration.unregister();
}).catch(() => {});
`);
const workspaceScript = '<script src="/workspace-ui.js" defer></script>';
const withWorkspace = await fs.readFile(index, 'utf8');
if (!withWorkspace.includes(workspaceScript)) throw new Error('Workspace script was not found.');
await fs.writeFile(index, withWorkspace.replace(workspaceScript, `<script src="/android-workspace.js" defer></script>\n    ${workspaceScript}`));
await fs.copyFile(path.join(mobile, 'android-workspace.js'), path.join(output, 'android-workspace.js'));
const vmScript = '<script src="/vm-ui.js" defer></script>';
const withVmPcShortcut = await fs.readFile(index, 'utf8');
if (!withVmPcShortcut.includes(vmScript)) throw new Error('VM script was not found.');
await fs.copyFile(path.join(mobile, 'android-computers.js'), path.join(output, 'android-computers.js'));
await fs.copyFile(path.join(root, 'public', 'vm-ui.js'), path.join(output, 'vm-ui.js'));
await fs.writeFile(index, withVmPcShortcut.replace(vmScript, `<script src="/android-computers.js" defer></script>\n    ${vmScript}`));
const hashLicense = await fs.readFile(new URL('../LICENSE', import.meta.resolve('@noble/hashes/sha256')), 'utf8');
await build({
  entryPoints: [path.join(mobile, 'android-link-core.js')],
  banner: { js: `/*! @noble/hashes 1.8.0\n${hashLicense}*/` },
  outfile: path.join(output, 'android-link-core.js'),
  bundle: true, format: 'esm', platform: 'browser', external: ['./android-content-policy.js'],
});
await fs.copyFile(path.join(mobile, 'android-companion-endpoint.mjs'), path.join(output, 'android-companion-endpoint.mjs'));
await fs.copyFile(path.join(mobile, 'android-link-vault.js'), path.join(output, 'android-link-vault.js'));
await fs.copyFile(path.join(mobile, 'android-agent-link-runtime.mjs'), path.join(output, 'android-agent-link-runtime.mjs'));
await build({
  entryPoints: [path.join(root, 'lib', 'linked-room-chat-core.mjs')],
  outfile: path.join(output, 'linked-room-chat-core.mjs'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  banner: { js: `/*! @noble/hashes 1.8.0\n${hashLicense}*/` },
});
const companionAssets = path.join(mobile, 'android', 'app', 'src', 'main', 'assets', 'companion');
await fs.mkdir(companionAssets, { recursive: true });
for (const file of await fs.readdir(path.join(mobile, 'relay-worker', 'assets'))) await fs.copyFile(path.join(mobile, 'relay-worker', 'assets', file), path.join(companionAssets, file));
await fs.copyFile(path.join(mobile, 'android-share.js'), path.join(output, 'android-share.js'));
await fs.copyFile(path.join(mobile, 'android-chat-sharing.js'), path.join(output, 'android-chat-sharing.js'));
await fs.copyFile(path.join(mobile, 'android-privacy.js'), path.join(output, 'android-privacy.js'));
await fs.copyFile(path.join(mobile, 'privacy.html'), path.join(output, 'privacy.html'));
const chatScript = '<script src="/chat-ui.js" defer></script>';
const withAndroidShare = await fs.readFile(index, 'utf8');
if (!withAndroidShare.includes(chatScript)) throw new Error('Chat script was not found.');
await fs.writeFile(index, withAndroidShare.replace(chatScript, `<script src="/android-share.js" defer></script>\n    <script src="/android-chat-sharing.js" defer></script>\n    <script src="/android-privacy.js" defer></script>\n    ${chatScript}`));
const callScript = '<script src="/live-call.js" defer></script>';
const withSpeech = await fs.readFile(index, 'utf8');
if (!withSpeech.includes(callScript)) throw new Error('Live call script was not found.');
await fs.writeFile(index, withSpeech.replace(callScript, `<script src="/android-call-session.js" defer></script>\n    <script src="/android-screen-preview.js" defer></script>\n    <script src="/android-speech.js" defer></script>\n    ${callScript}`));
await fs.copyFile(path.join(mobile, 'android-speech.js'), path.join(output, 'android-speech.js'));
await fs.copyFile(path.join(mobile, 'android-call-session.js'), path.join(output, 'android-call-session.js'));
await fs.copyFile(path.join(mobile, 'android-screen-preview.js'), path.join(output, 'android-screen-preview.js'));
const voiceScript = '<script src="/live-voice.js" defer></script>';
const withVoice = await fs.readFile(index, 'utf8');
if (!withVoice.includes(voiceScript)) throw new Error('Live voice script was not found.');
await fs.writeFile(index, withVoice.replace(voiceScript, `<script src="/android-voice.js" defer></script>\n    ${voiceScript}`));
await fs.copyFile(path.join(mobile, 'android-voice.js'), path.join(output, 'android-voice.js'));
const voicePath = path.join(output, 'live-voice.js');
const voiceSource = await fs.readFile(voicePath, 'utf8');
await fs.writeFile(voicePath, voiceSource.replace('const speech = () => window.speechSynthesis;', 'const speech = () => window.HexiGridAndroidVoice?.engine || window.speechSynthesis;').replace("typeof window.SpeechSynthesisUtterance === 'function'", "typeof (window.HexiGridAndroidVoice?.Utterance || window.SpeechSynthesisUtterance) === 'function'").replace('new SpeechSynthesisUtterance(', 'new (window.HexiGridAndroidVoice?.Utterance || window.SpeechSynthesisUtterance)('));
const providerScript = '<script src="/browser-providers.js" defer></script>';
const withProvider = await fs.readFile(index, 'utf8');
if (!withProvider.includes(providerScript)) throw new Error('Browser provider script was not found.');
await fs.writeFile(index, withProvider.replace(providerScript, `<script src="/android-provider-keys.js" defer></script>\n    <script src="/android-provider-http.js" defer></script>\n    ${providerScript}`));
await fs.copyFile(path.join(mobile, 'android-provider-http.js'), path.join(output, 'android-provider-http.js'));
await fs.copyFile(path.join(mobile, 'android-provider-keys.js'), path.join(output, 'android-provider-keys.js'));
const providerPath = path.join(output, 'browser-providers.js');
const providerSource = await fs.readFile(providerPath, 'utf8');
const fetchCall = 'response = await fetch(url, { ...options, mode:';
if (!providerSource.includes(fetchCall)) throw new Error('Provider request implementation changed; review Android integration.');
const speechFetch = "response = await fetch(`${baseUrl}/audio/speech`, { method: 'POST',";
if (!providerSource.includes(speechFetch)) throw new Error('Provider speech request changed; review Android integration.');
const localRule = "loopback && location.protocol === 'http:'";
if (!providerSource.includes(localRule)) throw new Error('Provider address policy changed; review Android integration.');
await fs.writeFile(providerPath, providerSource.replace(localRule, "loopback && (location.protocol === 'http:' || (window.HexiGridAndroidProviderHttp && url.hostname === '127.0.0.1'))").replace(fetchCall, 'response = await window.HexiGridAndroidProviderHttp.fetch(url, { ...options, mode:').replace(speechFetch, "response = await window.HexiGridAndroidProviderHttp.fetch(`${baseUrl}/audio/speech`, { audio: true, method: 'POST',"));
await fs.copyFile(path.join(mobile, 'android-backup.js'), path.join(output, 'android-backup.js'));
const backupScript = '<script src="/backup-ui.js" defer></script>';
const withBackup = await fs.readFile(index, 'utf8');
if (!withBackup.includes(backupScript)) throw new Error('Backup script was not found.');
await fs.writeFile(index, withBackup.replace(backupScript, `<script src="/android-backup.js" defer></script>\n    ${backupScript}`));
// Android shares the GPU with the compositor. Bound outstanding text prefill
// work so cancelling a long turn does not leave seconds of queued GPU work.
const inferencePath = path.join(output, 'vendor', 'web-llm.js');
const inference = await fs.readFile(inferencePath, 'utf8');
const chunkCall = 'getChunkedPrefillInputData(inputData, this.prefillChunkSize, getEmbedSize)';
const forward = 'logits = this.tvm.detachFromCurrentScope(yield this.embedAndForward(chunk, chunkLen));';
if (![chunkCall, forward].every(marker => inference.includes(marker))) throw new Error('Review Android WebLLM prefill integration.');
await fs.writeFile(inferencePath, inference
  .replace(chunkCall, 'getChunkedPrefillInputData(inputData, inputData.every(Array.isArray) ? Math.min(64, this.prefillChunkSize) : this.prefillChunkSize, getEmbedSize)')
  .replace(forward, forward + `
                if (i + 1 < chunks.length) {
                    yield this.device.sync();
                    logits.dispose();
                }`));
console.log(`Prepared ${files.length} browser asset entries for Android.`);
