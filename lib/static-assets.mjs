import { promises as fs } from 'node:fs';
import path from 'node:path';
import { expressiveVoiceAssets, readExpressiveVoiceAsset } from './expressive-voice-assets.mjs';

const STATIC_ASSETS = new Map([
  ['/neural-map-core/index.html', ['neural-map-core/index.html', 'text/html; charset=utf-8']],
  ['/neural-map-core/css/style.css', ['neural-map-core/css/style.css', 'text/css; charset=utf-8']],
  ['/neural-map-core/css/hexigrid-theme.css', ['neural-map-core/css/hexigrid-theme.css', 'text/css; charset=utf-8']],
  ['/neural-map-core/js/ti-geometry.js', ['neural-map-core/js/ti-geometry.js', 'text/javascript; charset=utf-8']],
  ['/neural-map-core/js/camera.js', ['neural-map-core/js/camera.js', 'text/javascript; charset=utf-8']],
  ['/neural-map-core/js/sph.js', ['neural-map-core/js/sph.js', 'text/javascript; charset=utf-8']],
  ['/neural-map-core/js/particle-layer.js', ['neural-map-core/js/particle-layer.js', 'text/javascript; charset=utf-8']],
  ['/neural-map-core/js/slime-render.js', ['neural-map-core/js/slime-render.js', 'text/javascript; charset=utf-8']],
  ['/neural-map-core/js/nodes.js', ['neural-map-core/js/nodes.js', 'text/javascript; charset=utf-8']],
  ['/neural-map-core/js/renderer.js', ['neural-map-core/js/renderer.js', 'text/javascript; charset=utf-8']],
  ['/neural-map-core/js/ui.js', ['neural-map-core/js/ui.js', 'text/javascript; charset=utf-8']],
  ['/neural-map-core/js/main.js', ['neural-map-core/js/main.js', 'text/javascript; charset=utf-8']],
  ['/codex-deliveries-ui.js', ['codex-deliveries-ui.js', 'text/javascript; charset=utf-8']],
  ['/model-selection.js', ['model-selection.js', 'text/javascript; charset=utf-8']],
  ['/workspace-search.js', ['workspace-search.js', 'text/javascript; charset=utf-8']],
  ['/agent-records-ui.js', ['agent-records-ui.js', 'text/javascript; charset=utf-8']],
  ['/neural-map-ui.js', ['neural-map-ui.js', 'text/javascript; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/model-cost-policy.js', ['model-cost-policy.js', 'text/javascript; charset=utf-8']],
  ['/creation-routes.js', ['creation-routes.js', 'text/javascript; charset=utf-8']],
  ['/xai-creation.mjs', ['xai-creation.mjs', 'text/javascript; charset=utf-8']],
  ['/creations.js', ['creations.js', 'text/javascript; charset=utf-8']],
  ['/connection-diagnostics.js', ['connection-diagnostics.js', 'text/javascript; charset=utf-8']],
  ['/grok-oauth.mjs', ['grok-oauth.mjs', 'text/javascript; charset=utf-8']],
  ['/oauth-sessions.mjs', ['oauth-sessions.mjs', 'text/javascript; charset=utf-8']],
  ['/device-oauth.mjs', ['device-oauth.mjs', 'text/javascript; charset=utf-8']],
  ['/huggingface-oauth.mjs', ['huggingface-oauth.mjs', 'text/javascript; charset=utf-8']],
  ['/provider-reasoning.mjs', ['provider-reasoning.mjs', 'text/javascript; charset=utf-8']],
  ['/chatgpt-plan.mjs', ['chatgpt-plan.mjs', 'text/javascript; charset=utf-8']],
  ['/device-preferences.js', ['device-preferences.js', 'text/javascript; charset=utf-8']],
  ['/local-release-ui.js', ['local-release-ui.js', 'text/javascript; charset=utf-8']],
  ['/view-renderers.js', ['view-renderers.js', 'text/javascript; charset=utf-8']],
  ['/agent-interface.js', ['agent-interface.js', 'text/javascript; charset=utf-8']],
  ['/agent-interface.css', ['agent-interface.css', 'text/css; charset=utf-8']],
  ['/incoming-voice-call.js', ['incoming-voice-call.js', 'text/javascript; charset=utf-8']],
  ['/incoming-voice-call.css', ['incoming-voice-call.css', 'text/css; charset=utf-8']],
  ['/providers.js', ['providers.js', 'text/javascript; charset=utf-8']],
  ['/provider-marks.js', ['provider-marks.js', 'text/javascript; charset=utf-8']],
  ['/connection-icons/chatgpt.svg', ['connection-icons/chatgpt.svg', 'image/svg+xml']],
  ['/connection-icons/cursor.svg', ['connection-icons/cursor.svg', 'image/svg+xml']],
  ['/connection-icons/deepseek.svg', ['connection-icons/deepseek.svg', 'image/svg+xml']],
  ['/connection-icons/mcp.svg', ['connection-icons/mcp.svg', 'image/svg+xml']],
  ['/connection-icons/muse.svg', ['connection-icons/muse.svg', 'image/svg+xml']],
  ['/connection-icons/tailscale.svg', ['connection-icons/tailscale.svg', 'image/svg+xml']],
  ['/connection-icons/google-drive.png', ['connection-icons/google-drive.png', 'image/png']],
  ['/connection-icons/hermes.png', ['connection-icons/hermes.png', 'image/png']],
  ['/connection-icons/ilands.png', ['connection-icons/ilands.png', 'image/png']],
  ['/connection-icons/z-ai.png', ['connection-icons/z-ai.png', 'image/png']],
  ['/ilands-wordmark.png', ['ilands-wordmark.png', 'image/png']],
  ['/ilands-private-link.mjs', ['ilands-private-link.mjs', 'text/javascript; charset=utf-8']],
  ['/provider-limits.mjs', ['provider-limits.mjs', 'text/javascript; charset=utf-8']],
  ['/policy.mjs', ['policy.mjs', 'text/javascript; charset=utf-8']],
  ['/custom-voice-provider.mjs', ['custom-voice-provider.mjs', 'text/javascript; charset=utf-8']],
  ['/icons.js', ['icons.js', 'text/javascript; charset=utf-8']],
  ['/guide-content.js', ['guide-content.js', 'text/javascript; charset=utf-8']],
  ['/agent-runtime-context.js', ['agent-runtime-context.js', 'text/javascript; charset=utf-8']],
  ['/help/navigation.webp', ['help/navigation.webp', 'image/webp']],
  ['/help/memory.webp', ['help/memory.webp', 'image/webp']],
  ['/help/workspace.webp', ['help/workspace.webp', 'image/webp']],
  ['/help/agent-choices.webp', ['help/agent-choices.webp', 'image/webp']],
  ['/help/agent-invitation.webp', ['help/agent-invitation.webp', 'image/webp']],
  ['/help/avatars.webp', ['help/avatars.webp', 'image/webp']],
  ['/help/backup-controls.webp', ['help/backup-controls.webp', 'image/webp']],
  ['/help/backup-passphrase.webp', ['help/backup-passphrase.webp', 'image/webp']],
  ['/help/backup-schedule.webp', ['help/backup-schedule.webp', 'image/webp']],
  ['/help/codex-routing.webp', ['help/codex-routing.webp', 'image/webp']],
  ['/help/computer-access.webp', ['help/computer-access.webp', 'image/webp']],
  ['/help/local-job.webp', ['help/local-job.webp', 'image/webp']],
  ['/help/mcp-server.webp', ['help/mcp-server.webp', 'image/webp']],
  ['/help/memory-fact.webp', ['help/memory-fact.webp', 'image/webp']],
  ['/help/memory-sharing.webp', ['help/memory-sharing.webp', 'image/webp']],
  ['/help/provider-api.webp', ['help/provider-api.webp', 'image/webp']],
  ['/help/provider-local.webp', ['help/provider-local.webp', 'image/webp']],
  ['/help/skill-editor.webp', ['help/skill-editor.webp', 'image/webp']],
  ['/help/task-schedule.webp', ['help/task-schedule.webp', 'image/webp']],
  ['/help/vault-plugin.webp', ['help/vault-plugin.webp', 'image/webp']],
  ['/help/agent-api.webp', ['help/agent-api.webp', 'image/webp']],
  ...[
    'agent-records', 'appearance', 'calls', 'chat', 'chatgpt', 'dimensions', 'games', 'hexos',
    'media', 'neural-map', 'new-chat', 'runner', 'settings', 'skills', 'steamos', 'tailscale',
  ].map(name => [`/help/${name}.webp`, [`help/${name}.webp`, 'image/webp']]),
  ['/setup-prompts.js', ['setup-prompts.js', 'text/javascript; charset=utf-8']],
  ['/setup-prompt-ui.js', ['setup-prompt-ui.js', 'text/javascript; charset=utf-8']],
  ['/dot-mail.js', ['dot-mail.js', 'text/javascript; charset=utf-8']],
  ['/dot-setup.mjs', ['dot-setup.mjs', 'text/javascript; charset=utf-8']],
  ['/agent-ui.js', ['agent-ui.js', 'text/javascript; charset=utf-8']],
  ['/chat-profile.mjs', ['chat-profile.mjs', 'text/javascript; charset=utf-8']],
  ['/chat-intent.mjs', ['chat-intent.mjs', 'text/javascript; charset=utf-8']],
  ['/chat-work-mode.mjs', ['chat-work-mode.mjs', 'text/javascript; charset=utf-8']],
  ['/call-history.mjs', ['call-history.mjs', 'text/javascript; charset=utf-8']],
  ['/chat-work.js', ['chat-work.js', 'text/javascript; charset=utf-8']],
  ['/chat-ui.js', ['chat-ui.js', 'text/javascript; charset=utf-8']],
  ['/communication-ui.js', ['communication-ui.js', 'text/javascript; charset=utf-8']],
  ['/workspace-ui.js', ['workspace-ui.js', 'text/javascript; charset=utf-8']],
  ['/dimensions-ui.js', ['dimensions-ui.js', 'text/javascript; charset=utf-8']],
  ['/chat-reactions.mjs', ['chat-reactions.mjs', 'text/javascript; charset=utf-8']],
  ['/chat-emoji-data.mjs', ['chat-emoji-data.mjs', 'text/javascript; charset=utf-8']],
  ['/chat-reactions-ui.js', ['chat-reactions-ui.js', 'text/javascript; charset=utf-8']],
  ['/dimension-zone.js', ['dimension-zone.js', 'text/javascript; charset=utf-8']],
  ['/dimension-cover.js', ['dimension-cover.js', 'text/javascript; charset=utf-8']],
  ['/dimension-shelf.js', ['dimension-shelf.js', 'text/javascript; charset=utf-8']],
  ['/embedded-browser.js', ['embedded-browser.js', 'text/javascript; charset=utf-8']],
  ['/entertainment.css', ['entertainment.css', 'text/css; charset=utf-8']],
  ['/dimensions.css', ['dimensions.css', 'text/css; charset=utf-8']],
  ['/vm-ui.js', ['vm-ui.js', 'text/javascript; charset=utf-8']],
  ['/media-library-store.js', ['media-library-store.js', 'text/javascript; charset=utf-8']],
  ['/media-audio-engine.js', ['media-audio-engine.js', 'text/javascript; charset=utf-8']],
  ['/media-visualizer.js', ['media-visualizer.js', 'text/javascript; charset=utf-8']],
  ['/host-media.js', ['host-media.js', 'text/javascript; charset=utf-8']],
  ['/entertainment-transfer.js', ['entertainment-transfer.js', 'text/javascript; charset=utf-8']],
  ['/games-ui.js', ['games-ui.js', 'text/javascript; charset=utf-8']],
  ['/media-metadata.mjs', ['media-metadata.mjs', 'text/javascript; charset=utf-8']],
  ['/media-metadata-ui.js', ['media-metadata-ui.js', 'text/javascript; charset=utf-8']],
  ['/guide-ui.js', ['guide-ui.js', 'text/javascript; charset=utf-8']],
  ['/harnesses.js', ['harnesses.js', 'text/javascript; charset=utf-8']],
  ['/workspace-navigation.mjs', ['workspace-navigation.mjs', 'text/javascript; charset=utf-8']],
  ['/control-shell.js', ['control-shell.js', 'text/javascript; charset=utf-8']],
  ['/task-ui.js', ['task-ui.js', 'text/javascript; charset=utf-8']],
  ['/evaluations-ui.js', ['evaluations-ui.js', 'text/javascript; charset=utf-8']],
  ['/task-output-checks.mjs', ['task-output-checks.mjs', 'text/javascript; charset=utf-8']],
  ['/task-workboard.mjs', ['task-workboard.mjs', 'text/javascript; charset=utf-8']],
  ['/standalone-tasks.mjs', ['standalone-tasks.mjs', 'text/javascript; charset=utf-8']],
  ['/evaluation-fingerprints.mjs', ['evaluation-fingerprints.mjs', 'text/javascript; charset=utf-8']],
  ['/evaluation-profile.mjs', ['evaluation-profile.mjs', 'text/javascript; charset=utf-8']],
  ['/agent-skills.mjs', ['agent-skills.mjs', 'text/javascript; charset=utf-8']],
  ['/profile-photo.mjs', ['profile-photo.mjs', 'text/javascript; charset=utf-8']],
  ['/agent-skill-context.mjs', ['agent-skill-context.mjs', 'text/javascript; charset=utf-8']],
  ['/continuity-security.mjs', ['continuity-security.mjs', 'text/javascript; charset=utf-8']],
  ['/agent-profile-sync.mjs', ['agent-profile-sync.mjs', 'text/javascript; charset=utf-8']],
  ['/google-workspace-backup.mjs', ['google-workspace-backup.mjs', 'text/javascript; charset=utf-8']],
  ['/workspace-computers.mjs', ['workspace-computers.mjs', 'text/javascript; charset=utf-8']],
  ['/neural-map-types.mjs', ['neural-map-types.mjs', 'text/javascript; charset=utf-8']],
  ['/workspace-agent-files.mjs', ['workspace-agent-files.mjs', 'text/javascript; charset=utf-8']],
  ['/workspace-dimension-files.mjs', ['workspace-dimension-files.mjs', 'text/javascript; charset=utf-8']],
  ['/standalone-dimensions.mjs', ['standalone-dimensions.mjs', 'text/javascript; charset=utf-8']],
  ['/workspace-media.mjs', ['workspace-media.mjs', 'text/javascript; charset=utf-8']],
  ['/android-media-creation.mjs', ['android-media-creation.mjs', 'text/javascript; charset=utf-8']],
  ['/chat-attachments.mjs', ['chat-attachments.mjs', 'text/javascript; charset=utf-8']],
  ['/workspace-folder-review.mjs', ['workspace-folder-review.mjs', 'text/javascript; charset=utf-8']],
  ['/workspace-reply-transfer.mjs', ['workspace-reply-transfer.mjs', 'text/javascript; charset=utf-8']],
  ['/room-discussion.mjs', ['room-discussion.mjs', 'text/javascript; charset=utf-8']],
  ['/avatar-model-bytes.mjs', ['avatar-model-bytes.mjs', 'text/javascript; charset=utf-8']],
  ['/workspace-documents.mjs', ['workspace-documents.mjs', 'text/javascript; charset=utf-8']],
  ['/memory-risk.mjs', ['memory-risk.mjs', 'text/javascript; charset=utf-8']],
  ['/dated-memory-schema.mjs', ['dated-memory-schema.mjs', 'text/javascript; charset=utf-8']],
  ['/dated-memory-history.mjs', ['dated-memory-history.mjs', 'text/javascript; charset=utf-8']],
  ['/memory-entities.mjs', ['memory-entities.mjs', 'text/javascript; charset=utf-8']],
  ['/memory-fact-browser.mjs', ['memory-fact-browser.mjs', 'text/javascript; charset=utf-8']],
  ['/local-memory-facts.mjs', ['local-memory-facts.mjs', 'text/javascript; charset=utf-8']],
  ['/harness-job-ui.js', ['harness-job-ui.js', 'text/javascript; charset=utf-8']],
  ['/plugin-ui.js', ['plugin-ui.js', 'text/javascript; charset=utf-8']],
  ['/hexikeys-ui.js', ['hexikeys-ui.js', 'text/javascript; charset=utf-8']],
  ['/hexikeys-schema.mjs', ['hexikeys-schema.mjs', 'text/javascript; charset=utf-8']],
  ['/device-hexikeys.mjs', ['device-hexikeys.mjs', 'text/javascript; charset=utf-8']],
  ['/vendor/hexikeys-scrypt.mjs', ['vendor/hexikeys-scrypt.mjs', 'text/javascript; charset=utf-8']],
  ['/device-mcp.mjs', ['device-mcp.mjs', 'text/javascript; charset=utf-8']],
  ...['agent-destinations.mjs', 'destination-http.mjs', 'github-publish.mjs', 'discord-bot.mjs', 'destinations-ui.js']
    .map(file => ['/' + file, [file, 'text/javascript; charset=utf-8']]),
  ['/vendor/mcp-protocol.mjs', ['vendor/mcp-protocol.mjs', 'text/javascript; charset=utf-8']],
  ['/backup-ui.js', ['backup-ui.js', 'text/javascript; charset=utf-8']],
  ['/auth-ui.js', ['auth-ui.js', 'text/javascript; charset=utf-8']],
  ['/live-voice.js', ['live-voice.js', 'text/javascript; charset=utf-8']],
  ['/live-recording.js', ['live-recording.js', 'text/javascript; charset=utf-8']],
  ['/live-generated-voice.js', ['live-generated-voice.js', 'text/javascript; charset=utf-8']],
  ['/live-call.js', ['live-call.js', 'text/javascript; charset=utf-8']],
  ['/hexispace-embed-mode.js', ['hexispace-embed-mode.js', 'text/javascript; charset=utf-8']],
  ['/hexispace-embed.js', ['hexispace-embed.js', 'text/javascript; charset=utf-8']],
  ['/live-realtime.js', ['live-realtime.js', 'text/javascript; charset=utf-8']],
  ['/agent-mail.js', ['agent-mail.js', 'text/javascript; charset=utf-8']],
  ['/agent-link.js', ['agent-link.js', 'text/javascript; charset=utf-8']],
  ['/agent-link-connect.js', ['agent-link-connect.js', 'text/javascript; charset=utf-8']],
  ['/agent-link-browser-client.js', ['agent-link-browser-client.js', 'text/javascript; charset=utf-8']],
  ['/agent-link-actions.js', ['agent-link-actions.js', 'text/javascript; charset=utf-8']],
  ['/agent-link-relay-client.js', ['agent-link-relay-client.js', 'text/javascript; charset=utf-8']],
  ['/agent-link-connect.css', ['agent-link-connect.css', 'text/css; charset=utf-8']],
  ['/agent-link-media.css', ['agent-link-media.css', 'text/css; charset=utf-8']],
  ['/hexispace-approve.js', ['hexispace-approve.js', 'text/javascript; charset=utf-8']],
  ['/avatar-viewer.js', ['avatar-viewer.js', 'text/javascript; charset=utf-8']],
  ['/avatar-stage.js', ['avatar-stage.js', 'text/javascript; charset=utf-8']],
  ['/portrait-avatar.js', ['portrait-avatar.js', 'text/javascript; charset=utf-8']],
  ['/vendor/vrm-viewer.js', ['vendor/vrm-viewer.js', 'text/javascript; charset=utf-8']],
  ['/vendor/vrm-viewer.css', ['vendor/vrm-viewer.css', 'text/css; charset=utf-8']],
  ['/vendor/model-viewer.js', ['vendor/model-viewer.js', 'text/javascript; charset=utf-8']],
  ['/vendor/draco/draco_decoder.js', ['vendor/draco/draco_decoder.js', 'text/javascript; charset=utf-8']],
  ['/vendor/draco/draco_wasm_wrapper.js', ['vendor/draco/draco_wasm_wrapper.js', 'text/javascript; charset=utf-8']],
  ['/vendor/draco/draco_decoder.wasm', ['vendor/draco/draco_decoder.wasm', 'application/wasm']],
  ['/vendor/basis/basis_transcoder.js', ['vendor/basis/basis_transcoder.js', 'text/javascript; charset=utf-8']],
  ['/vendor/basis/basis_transcoder.wasm', ['vendor/basis/basis_transcoder.wasm', 'application/wasm']],
  ['/vendor/basis/worker.js', ['vendor/basis/worker.js', 'text/javascript; charset=utf-8', {
    // Fixed vendor embind code only. This policy does not apply to the owner UI.
    'content-security-policy': "default-src 'none'; script-src 'unsafe-eval' 'wasm-unsafe-eval'; connect-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
  }]],
  ['/google-backup.js', ['google-backup.js', 'text/javascript; charset=utf-8']],
  ['/boot-loader.js', ['boot-loader.js', 'text/javascript; charset=utf-8']],
  ['/interactions.js', ['interactions.js', 'text/javascript; charset=utf-8']],
  ['/integrations.js', ['integrations.js', 'text/javascript; charset=utf-8']],
  ['/desktop-media.js', ['desktop-media.js', 'text/javascript; charset=utf-8']],
  ['/microphone-activity-worklet.js', ['microphone-activity-worklet.js', 'text/javascript; charset=utf-8']],
  ['/wake-word.js', ['wake-word.js', 'text/javascript; charset=utf-8']],
  ['/wake-word-ui.js', ['wake-word-ui.js', 'text/javascript; charset=utf-8']],
  ['/desktop-screen-capture.js', ['desktop-screen-capture.js', 'text/javascript; charset=utf-8']],
  ['/on-device-inference.js', ['on-device-inference.js', 'text/javascript; charset=utf-8']],
  ['/on-device-chat.js', ['on-device-chat.js', 'text/javascript; charset=utf-8']],
  ['/on-device-worker.js', ['on-device-worker.js', 'text/javascript; charset=utf-8']],
  ['/expressive-voice.mjs', ['expressive-voice.mjs', 'text/javascript; charset=utf-8']],
  ['/expressive-voice-model.mjs', ['expressive-voice-model.mjs', 'text/javascript; charset=utf-8']],
  ['/expressive-voice-worker.mjs', ['expressive-voice-worker.mjs', 'text/javascript; charset=utf-8']],
  ['/expressive-voice-notices.txt', ['expressive-voice-notices.txt', 'text/plain; charset=utf-8']],
  ['/vendor/web-llm.js', ['vendor/web-llm.js', 'text/javascript; charset=utf-8']],
  ['/vendor/firebase-google.js', ['vendor/firebase-google.js', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/themes.css', ['themes.css', 'text/css; charset=utf-8']],
  ['/boot-loader.css', ['boot-loader.css', 'text/css; charset=utf-8']],
  ['/pairing.css', ['pairing.css', 'text/css; charset=utf-8']],
  ['/status.css', ['status.css', 'text/css; charset=utf-8']],
  ['/identity.css', ['identity.css', 'text/css; charset=utf-8']],
  ['/brand-motion.css', ['brand-motion.css', 'text/css; charset=utf-8']],
  ['/workspace-finish.css', ['workspace-finish.css', 'text/css; charset=utf-8']],
  ['/browser-crypto.js', ['browser-crypto.js', 'text/javascript; charset=utf-8']],
  ['/browser-vault.js', ['browser-vault.js', 'text/javascript; charset=utf-8']],
  ['/browser-providers.js', ['browser-providers.js', 'text/javascript; charset=utf-8']],
  ['/standalone-runtime.js', ['standalone-runtime.js', 'text/javascript; charset=utf-8']],
  ['/standalone-memory.js', ['standalone-memory.js', 'text/javascript; charset=utf-8']],
  ['/interactions.css', ['interactions.css', 'text/css; charset=utf-8']],
  ['/live-communication.css', ['live-communication.css', 'text/css; charset=utf-8']],
  ['/hexispace-embed.css', ['hexispace-embed.css', 'text/css; charset=utf-8']],
  ['/boot-layer.css', ['boot-layer.css', 'text/css; charset=utf-8']],
  ['/hexos-assembly.webp', ['hexos-assembly.webp', 'image/webp']],
  ['/hexos-heartbeat.webp', ['hexos-heartbeat.webp', 'image/webp']],
  ['/hexos-rotation.webp', ['hexos-rotation.webp', 'image/webp']],
  ['/manifest.webmanifest', ['manifest.webmanifest', 'application/manifest+json; charset=utf-8']],
  ['/sw.js', ['sw.js', 'text/javascript; charset=utf-8', { 'cache-control': 'no-cache' }]],
  ['/pwa-policy.js', ['pwa-policy.js', 'text/javascript; charset=utf-8', { 'cache-control': 'no-cache' }]],
  ['/pwa-connection.js', ['pwa-connection.js', 'text/javascript; charset=utf-8', { 'cache-control': 'no-cache' }]],
  ['/icon.svg', ['icon.svg', 'image/svg+xml; charset=utf-8']],
  ['/brand-icosahedron.svg', ['brand-icosahedron.svg', 'image/svg+xml; charset=utf-8']]
]);

const PNG_ASSET = /^\/(?:icon-(?:192|512)|icon-maskable-(?:192|512)|apple-touch-icon-180)\.png$/;

export function isGuestShellAsset(pathname) {
  return pathname === '/' || pathname === '/offline-help.html' ||
    STATIC_ASSETS.has(pathname) || PNG_ASSET.test(pathname) ||
    (pathname.startsWith('/vendor/expressive-voice/') && expressiveVoiceAssets.has(pathname.slice('/vendor/expressive-voice/'.length)));
}

async function sendFile({ res, publicDir, filename, contentType, headers, securityHeaders }) {
  const body = await fs.readFile(path.join(publicDir, filename));
  res.writeHead(200, { ...securityHeaders(contentType), ...headers });
  res.end(body);
}

export async function serveStaticAsset({ method, pathname, res, publicDir, securityHeaders, serveHtml }) {
  if (method !== 'GET') return false;
  if (pathname === '/') {
    serveHtml(res, 'index.html');
    return true;
  }
  if (pathname === '/offline-help.html') {
    serveHtml(res, 'offline-help.html');
    return true;
  }
  if (pathname === '/agent' || pathname === '/agent/' || pathname === '/agent-interface.html') {
    serveHtml(res, 'agent-interface.html');
    return true;
  }
  if (pathname === '/agent-link/connect') {
    serveHtml(res, 'agent-link-connect.html');
    return true;
  }

  const asset = STATIC_ASSETS.get(pathname);
  if (asset) {
    const [filename, contentType, headers = {}] = asset;
    await sendFile({ res, publicDir, filename, contentType, headers, securityHeaders });
    return true;
  }

  const voiceFile = pathname.startsWith('/vendor/expressive-voice/') && pathname.slice('/vendor/expressive-voice/'.length);
  const voiceAsset = voiceFile && expressiveVoiceAssets.get(voiceFile);
  if (voiceAsset) {
    const [, contentType] = voiceAsset;
    const body = await readExpressiveVoiceAsset(voiceFile);
    res.writeHead(200, { ...securityHeaders(contentType), 'cache-control': 'no-store' });
    res.end(body);
    return true;
  }

  if (PNG_ASSET.test(pathname)) {
    await sendFile({ res, publicDir, filename: pathname.slice(1), contentType: 'image/png', headers: {}, securityHeaders });
    return true;
  }

  const novncAsset = pathname.match(/^\/vendor\/novnc\/((?:core|vendor\/pako\/lib)\/[a-z0-9_-]+(?:\/[a-z0-9_-]+)*\.js)$/i);
  if (novncAsset) {
    const coreDir = path.resolve(publicDir, '..', 'node_modules', '@novnc', 'novnc');
    const filename = path.resolve(coreDir, novncAsset[1]);
    if (!filename.startsWith(coreDir + path.sep)) return false;
    const body = await fs.readFile(filename);
    res.writeHead(200, { ...securityHeaders('text/javascript; charset=utf-8'), 'cache-control':'no-store' });
    res.end(body);
    return true;
  }

  return false;
}
