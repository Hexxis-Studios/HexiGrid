(function installHexiGridPwaPolicy(scope) {
  const CACHE_NAME = 'hexigrid-shell-v676';
  const SHELL_ASSETS = Object.freeze([
    '/workspace-computers.mjs', '/standalone-memory.js',
    '/device-hexikeys.mjs', '/hexikeys-schema.mjs', '/vendor/hexikeys-scrypt.mjs',
    '/device-mcp.mjs', '/vendor/mcp-protocol.mjs',
    '/agent-destinations.mjs', '/destination-http.mjs', '/github-publish.mjs', '/discord-bot.mjs', '/destinations-ui.js',
    '/xai-creation.mjs',
    '/', '/agent-interface.html', '/offline-help.html', '/brand.js', '/themes.css', '/styles.css', '/identity.css', '/entertainment.css',
    '/neural-map-core/index.html', '/neural-map-core/css/style.css', '/neural-map-core/css/hexigrid-theme.css',
    '/neural-map-core/js/ti-geometry.js', '/neural-map-core/js/camera.js', '/neural-map-core/js/sph.js',
    '/neural-map-core/js/particle-layer.js',
    '/neural-map-core/js/slime-render.js', '/neural-map-core/js/nodes.js', '/neural-map-core/js/renderer.js',
    '/neural-map-core/js/ui.js', '/neural-map-core/js/main.js',
    '/brand-motion.css', '/workspace-finish.css', '/interactions.css', '/boot-layer.css', '/boot-loader.css', '/boot-loader.js',
    '/device-preferences.js', '/interactions.js', '/browser-crypto.js', '/browser-vault.js', '/browser-providers.js',
    '/standalone-runtime.js', '/ilands-private-link.mjs', '/provider-limits.mjs', '/agent-skills.mjs', '/agent-skill-context.mjs', '/evaluation-profile.mjs', '/continuity-security.mjs', '/memory-risk.mjs', '/agent-interface.css', '/agent-interface.js', '/desktop-media.js', '/microphone-activity-worklet.js', '/incoming-voice-call.js', '/incoming-voice-call.css',
    '/on-device-inference.js', '/on-device-chat.js', '/icons.js', '/setup-prompts.js',
    '/guide-content.js', '/agent-runtime-context.js', '/agent-ui.js', '/chat-profile.mjs', '/chat-ui.js', '/communication-ui.js', '/codex-deliveries-ui.js',
    '/android-media-creation.mjs',
    '/workspace-ui.js', '/workspace-documents.mjs', '/avatar-model-bytes.mjs', '/workspace-media.mjs', '/chat-attachments.mjs', '/dimension-zone.js', '/dimension-shelf.js', '/dimensions-ui.js', '/embedded-browser.js', '/dimensions.css', '/guide-ui.js', '/brand-icosahedron.svg', '/ilands-wordmark.png', '/view-renderers.js', '/vm-ui.js',
    '/media-library-store.js', '/media-audio-engine.js', '/media-visualizer.js', '/host-media.js',
    '/entertainment-transfer.js', '/games-ui.js', '/media-metadata.mjs', '/media-metadata-ui.js',
    '/app.js', '/neural-map-ui.js', '/agent-records-ui.js', '/workspace-search.js', '/model-selection.js', '/model-cost-policy.js', '/creation-routes.js', '/creations.js', '/connection-diagnostics.js', '/provider-marks.js', '/providers.js', '/harnesses.js', '/control-shell.js', '/workspace-navigation.mjs', '/task-ui.js', '/evaluations-ui.js', '/harness-job-ui.js',
    '/connection-icons/chatgpt.svg', '/connection-icons/cursor.svg', '/connection-icons/deepseek.svg', '/connection-icons/tailscale.svg', '/connection-icons/mcp.svg', '/connection-icons/muse.svg',
    '/connection-icons/hermes.png', '/connection-icons/ilands.png', '/connection-icons/z-ai.png', '/connection-icons/google-drive.png',
    '/plugin-ui.js', '/hexikeys-ui.js', '/backup-ui.js', '/local-release-ui.js', '/google-backup.js', '/google-workspace-backup.mjs', '/profile-photo.mjs', '/workspace-folder-review.mjs', '/workspace-reply-transfer.mjs', '/room-discussion.mjs', '/integrations.js',
    '/neural-map-types.mjs', '/workspace-agent-files.mjs', '/workspace-dimension-files.mjs', '/standalone-dimensions.mjs',
    '/setup-prompt-ui.js', '/auth-ui.js', '/live-voice.js', '/live-recording.js',
    '/expressive-voice.mjs', '/expressive-voice-model.mjs', '/expressive-voice-worker.mjs', '/expressive-voice-notices.txt',
    '/chat-work.js', '/chat-intent.mjs', '/task-output-checks.mjs', '/task-workboard.mjs', '/standalone-tasks.mjs', '/evaluation-fingerprints.mjs',
    '/policy.mjs', '/chat-work-mode.mjs', '/call-history.mjs', '/chat-reactions.mjs', '/chat-emoji-data.mjs', '/chat-reactions-ui.js', '/dimension-cover.js', '/custom-voice-provider.mjs',
    '/dated-memory-schema.mjs', '/dated-memory-history.mjs', '/memory-entities.mjs', '/memory-fact-browser.mjs', '/local-memory-facts.mjs',
    '/live-call.js', '/agent-link.js', '/agent-link-browser-client.js',
    '/agent-link-relay-client.js', '/agent-link-connect.js', '/agent-link-connect.css',
    '/agent-link-media.css', '/live-communication.css', '/manifest.webmanifest', '/icon.svg',
    '/icon-192.png', '/icon-512.png', '/icon-maskable-192.png', '/icon-maskable-512.png',
    '/apple-touch-icon-180.png',
    '/live-generated-voice.js', '/live-realtime.js', '/agent-mail.js', '/avatar-viewer.js', '/avatar-stage.js', '/portrait-avatar.js',
    '/hexispace-embed-mode.js', '/hexispace-embed.js', '/hexispace-embed.css',
    '/desktop-screen-capture.js', '/wake-word.js', '/wake-word-ui.js', '/vendor/firebase-google.js', '/pwa-policy.js', '/pwa-connection.js'
  ]);
  const LAZY_STATIC_ASSETS = Object.freeze([
    '/oauth-sessions.mjs',
    '/grok-oauth.mjs', '/device-oauth.mjs', '/huggingface-oauth.mjs', '/provider-reasoning.mjs', '/chatgpt-plan.mjs',
    '/agent-profile-sync.mjs',
    '/help/navigation.webp', '/help/memory.webp', '/help/workspace.webp',
    '/help/agent-choices.webp',
    '/help/agent-invitation.webp',
    '/help/avatars.webp',
    '/help/backup-controls.webp',
    '/help/backup-passphrase.webp',
    '/help/backup-schedule.webp',
    '/help/codex-routing.webp',
    '/help/computer-access.webp',
    '/help/local-job.webp',
    '/help/mcp-server.webp',
    '/help/memory-fact.webp',
    '/help/memory-sharing.webp',
    '/help/provider-api.webp',
    '/help/provider-local.webp',
    '/help/skill-editor.webp',
    '/help/task-schedule.webp',
    '/help/vault-plugin.webp',
    '/help/agent-api.webp',
    '/help/agent-records.webp', '/help/appearance.webp', '/help/calls.webp', '/help/chat.webp',
    '/help/chatgpt.webp', '/help/dimensions.webp', '/help/games.webp', '/help/hexos.webp',
    '/help/media.webp', '/help/neural-map.webp', '/help/new-chat.webp', '/help/runner.webp',
    '/help/settings.webp', '/help/skills.webp', '/help/steamos.webp', '/help/tailscale.webp',
    '/on-device-worker.js', '/vendor/web-llm.js',
    '/vendor/model-viewer.js'
  ]);
  const safePaths = new Set([...SHELL_ASSETS, ...LAZY_STATIC_ASSETS]);
  const forbiddenFragments = Object.freeze([
    '/api/', '/agent-link/connect', '/relay/', '/media/', '/audio/', '/video/',
    '/logs/', '/memory/', '/continuity/', '/draft', '/token', '/credential', '/auth/'
  ]);

  function isSafeCacheRequest(request, origin) {
    if (!request || request.method !== 'GET') return false;
    let url;
    try { url = new URL(request.url, origin); } catch { return false; }
    if (url.origin !== origin || url.search || url.hash) return false;
    const lowerPath = url.pathname.toLowerCase();
    if (forbiddenFragments.some((fragment) => lowerPath.includes(fragment))) return false;
    return safePaths.has(url.pathname);
  }

  scope.HexiGridPwaPolicy = Object.freeze({
    CACHE_NAME,
    SHELL_ASSETS,
    LAZY_STATIC_ASSETS,
    FORBIDDEN_FRAGMENTS: forbiddenFragments,
    isSafeCacheRequest
  });
})(globalThis);
