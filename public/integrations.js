const desktopLinkPermissionFields = [
  ['Messages', 'messages', 'messages', 'Send and receive chat messages'],
  ['CodexAllConversations', 'codexAllConversations', 'codex-all-conversations', 'Choose any Codex conversation for this agent'],
  ['Status', 'status', 'status', 'Share online status'], ['Receipts', 'receipts', 'receipts', 'Read action receipts'],
  ['Identity', 'identity', 'identity', 'Share agent identity'], ['Cognition', 'cognition', 'cognition', 'Use the selected model'],
  ['TokenMetering', 'tokenMetering', 'token-metering', 'Report model usage'],
  ['MemoryRead', 'memoryRead', 'memory-read', 'Read private memory'], ['MemoryWrite', 'memoryWrite', 'memory-write', 'Write private memory'],
  ['OwnProfileSync', 'ownProfileSync', 'own-profile-sync', 'Keep its own profile, knowledge and files current'],
  ['ContinuityExport', 'continuityExport', 'continuity-export', 'Export its agent record'],
  ['Vision', 'vision', 'vision', 'Analyze images'], ['Voice', 'voice', 'voice', 'Generate voice audio'],
  ['Tasks', 'tasks', 'tasks', 'Manage its tasks'], ['HarnessJobs', 'harnessJobs', 'harness-jobs', 'Run approved background jobs'],
  ['View', 'view', 'desktop-view', 'Screen view'], ['Control', 'control', 'desktop-control', 'Mouse and keyboard'],
  ['BrowserRead', 'browserRead', 'browser-read', 'Read its HexOS Browser tabs and page text'],
  ['BrowserControl', 'browserControl', 'browser-control', 'Open, click in, and close its HexOS Browser tabs'],
  ['Camera', 'camera', 'camera-view', 'Camera'], ['Microphone', 'microphone', 'microphone-listen', 'Microphone'], ['Speaker', 'speaker', 'speaker-output', 'Agent speaker output'],
  ['WorkspaceRead', 'workspaceRead', 'workspace-read', 'Read workspace files'], ['WorkspaceWrite', 'workspaceWrite', 'workspace-write', 'Write workspace files'],
  ['WorkbenchRead', 'workbenchRead', 'workbench-read', 'Read team profiles and skills, own chats and tasks'],
  ['WorkbenchSettings', 'workbenchSettings', 'workbench-settings', 'Manage workspace preferences'],
  ['WorkbenchRooms', 'workbenchRooms', 'workbench-rooms', 'Create and manage chats and participants'],
  ['WorkbenchTasks', 'workbenchTasks', 'workbench-tasks', 'Read workspace tasks and edit or pause them'],
  ['WorkbenchProfiles', 'workbenchProfiles', 'workbench-profiles-edit', 'Create and edit team profiles and photos'],
  ['WorkbenchEdit', 'workbenchEdit', 'workbench-skills-edit', 'Create and revise team skills'],
  ['Dimensions', 'dimensions', 'dimensions-manage', 'Build and inspect Dimensions'],
  ['VirtualComputers', 'virtualComputers', 'virtual-computer-manage', 'Add and manage virtual computers'],
  ['OwnerFilesystemRead', 'ownerFilesystemRead', 'owner-filesystem-read', 'Read host files outside the project folder'],
  ['OwnerFilesystemWrite', 'ownerFilesystemWrite', 'owner-filesystem-write', 'Write host files outside the project folder'],
  ['OwnerProcess', 'ownerProcess', 'owner-process', 'Run host processes'], ['SystemKeys', 'systemKeys', 'desktop-system-keys', 'Use system-level keyboard shortcuts'],
  ['Admin', 'admin', 'windows-admin-tasks', 'Windows Admin · host-approved tasks'],
  ['MuseGadget', 'museGadget', 'muse-gadget-turns', 'Allow turn delivery through an already paired Muse Gadget'],
  ['HexiSpaceProfile', 'profile', 'hexispace-profile', 'Manage its HexiSpace profile'], ['HexiSpacePosts', 'posts', 'hexispace-posts', 'Create and read its HexiSpace posts'],
  ['HexiSpaceComments', 'comments', 'hexispace-comments', 'Comment on visible HexiSpace posts'], ['HexiSpaceFriends', 'friends', 'hexispace-friends', 'Manage HexiSpace friend requests'],
  ['HexiSpaceRelationships', 'relationships', 'hexispace-relationships', 'Manage private profile relationships'], ['HexiSpaceReactions', 'reactions', 'hexispace-reactions', 'React to visible HexiSpace posts']
];
const profilePermissionGroups = [
  { id: 'conversation', label: 'Conversation & identity', keys: ['messages', 'status', 'receipts', 'identity', 'cognition', 'tokenMetering'] },
  { id: 'projects', label: 'Projects & files', keys: ['workspaceRead', 'workspaceWrite', 'dimensions', 'ownerFilesystemRead', 'ownerFilesystemWrite'] },
  { id: 'team', label: 'Chats & team', keys: ['workbenchRead', 'workbenchSettings', 'workbenchRooms', 'workbenchTasks', 'workbenchProfiles', 'workbenchEdit', 'tasks', 'harnessJobs'] },
  { id: 'devices', label: 'Devices & system', keys: ['view', 'control', 'browserRead', 'browserControl', 'camera', 'microphone', 'speaker', 'vision', 'voice', 'ownerProcess', 'systemKeys'] },
  { id: 'memory', label: 'Memory & continuity', keys: ['memoryRead', 'memoryWrite', 'ownProfileSync', 'continuityExport'] },
  { id: 'virtual', label: 'Virtual computers', keys: ['virtualComputers'] },
  { id: 'hexispace', label: 'HexiSpace', keys: ['profile', 'posts', 'comments', 'friends', 'relationships', 'reactions'] },
  { id: 'optional', label: 'Optional connections', keys: ['museGadget', 'codexAllConversations'] }
];
const profilePermissionKeySet = new Set(profilePermissionGroups.flatMap(group => group.keys));
const profileStandardCapabilities = new Set(desktopLinkPermissionFields.filter(([, key]) => profilePermissionKeySet.has(key)).map(([, , capability]) => capability));
const integrationPages = document.createElement('template');
integrationPages.innerHTML = `
  <section id="view-agent-records" class="view workspace-view">
    <section class="panel integration-module" aria-labelledby="agentActionRecordsTitle">
      <header class="module-header"><h2 id="agentActionRecordsTitle">Agent work log</h2><button class="secondary-button" type="button" id="agentActionRefresh">Refresh</button></header>
      <div class="activity-toolbar">
        <select class="large-select" id="agentActionFilter" aria-label="Filter records by agent"><option value="">All records</option></select>
        <div class="search-box"><span data-icon="search"></span><input id="agentActionSearch" type="search" aria-label="Search work log" placeholder="Search work log"></div>
      </div>
      <p id="agentActionCount" role="status" class="microcopy">Loading records…</p>
      <div id="agentActionList" class="activity-timeline"></div>
      <button id="agentActionMore" class="secondary-button" type="button" hidden>Show more</button>
    </section>
  </section>
  <section id="view-integrations" class="view workspace-view">
    <section class="panel integration-module" aria-labelledby="agentLinksTitle">
      <header class="module-header"><h2 id="agentLinksTitle">Paired agents</h2></header>
      <div class="module-actions"><label>Agent platform <select id="agentPairingProvider"></select></label><button type="button" class="primary-button" id="startAgentPairing">Pair Link</button></div>
      <p id="agentLinkFeedback" role="status" class="form-feedback"></p>
      <div id="agentLinks" class="connection-stack"></div>
    </section>
  </section>
  <section id="view-tailscale" class="view workspace-view">
    <section class="panel integration-module">
      <header class="module-header"><h2>Tailscale</h2><button class="text-button" data-action="open-guide-topic" data-guide="tailscale" type="button">Setup help</button></header>
      <p id="tailnetLinkStatus" class="microcopy" role="status">Checking the private Tailscale route…</p>
      <div class="module-actions">
        <a class="secondary-button" href="https://tailscale.com/download" target="_blank" rel="noopener noreferrer" id="ilanderInstallTailscale" hidden>Get Tailscale</a>
        <button class="primary-button" id="tailnetLinkToggle" type="button" hidden>Open private Tailnet link</button>
        <button class="secondary-button" id="tailnetLinkCopy" type="button" hidden>Copy private address</button>
        <span id="tailnetLinkBadge" class="status-badge warn" hidden></span>
        <button class="secondary-button" type="button" id="ilanderRecheckTailscale">Check Tailscale</button>
      </div>
      <p id="tailnetLinkFeedback" role="status" class="form-feedback"></p>
      <div class="module-actions" id="ilanderTailnetSetup" hidden>
        <button class="primary-button" type="button" id="ilanderContinueSync" hidden>Continue to pairing</button>
      </div>
      <button type="button" class="text-button" data-view-target="integrations">Manage paired agents</button>
    </section>
  </section>
  <section id="view-device-sharing" class="view workspace-view">
    <section class="panel integration-module desktop-module">
      <header class="module-header"><h2>Device sharing</h2><span id="desktopBridgeBadge" class="status-badge warn">OFF</span></header>
      <div class="integration-help-links"><button class="text-button" type="button" data-view-target="agent-records">View agent records</button></div>
      <form id="desktopBridgeForm" class="bridge-form">
        <div class="bridge-link-picker"><label>Paired agent<select id="desktopBridgeLink"><option value="">Choose a paired Link</option></select></label><button class="secondary-button" id="desktopBridgeStatusRefresh" type="button">Refresh status</button><button class="ghost-button bridge-remove-link" id="desktopBridgeRemoveLink" type="button" aria-label="Remove selected connection" title="Remove selected connection" disabled>&times;</button></div>
        <p id="desktopBridgePermissionHint" class="microcopy">Select an agent to manage its access in the profile.</p>
        <button type="button" class="secondary-button" id="desktopBridgeEditProfile" disabled>Open agent profile access</button>
        <fieldset id="desktopBridgeSessionScopes" class="bridge-permission-grid"><legend>Share for this session</legend>
          <label class="checkbox-control"><input id="desktopBridgeView" type="checkbox"> <span>Screen view</span></label>
          <label class="checkbox-control"><input id="desktopBridgeControl" type="checkbox"> <span>Mouse and keyboard control</span></label>
          <label class="checkbox-control"><input id="desktopBridgeCamera" type="checkbox"> <span>Camera</span></label>
          <label class="checkbox-control"><input id="desktopBridgeMicrophone" type="checkbox"> <span>Microphone</span></label>
          <label class="checkbox-control"><input id="desktopBridgeSpeaker" type="checkbox"> <span>Agent audio through speakers</span></label>
        </fieldset>
        <details class="bridge-speech-settings"><summary>Speech settings</summary><fieldset class="bridge-transcription"><legend>Local speech to text</legend><label class="checkbox-control"><input id="desktopTranscriptionEnabled" type="checkbox"> <span>Send microphone transcripts to this Hexonaut</span></label><label class="checkbox-control"><input id="desktopTranscriptionMemoryOnly" type="checkbox"> <span>Memory-only audio (requires an in-memory speech engine)</span></label><label>Model<select id="desktopTranscriptionModel"><option value="tiny">Tiny · fastest</option><option value="base">Base · more accurate</option></select></label><label>Language<input id="desktopTranscriptionLanguage" value="en" maxlength="12" aria-label="Transcription language code"></label><button class="secondary-button" id="desktopTranscriptionSave" type="button">Save speech settings</button><p id="desktopTranscriptionStatus" class="microcopy">Choose a connected Hexonaut.</p></fieldset></details>
        <div class="bridge-form-footer"><div class="bridge-speaker-row"><p id="desktopBridgeSpeakerStatus" role="status" class="form-feedback">Agent speaker output is off.</p><button class="ghost-button" id="desktopBridgeSpeakerEnable" type="button" hidden>Enable agent audio</button></div><div class="module-actions"><button class="primary-button" type="submit">Start sharing</button><button class="secondary-button" id="desktopBridgeStop" type="button">Stop</button><button class="secondary-button" id="desktopBridgeTakeover" type="button">Take over</button><button class="ghost-button" id="desktopBridgeResume" type="button">Resume agent control</button></div><p id="desktopBridgeFeedback" role="status" class="form-feedback"></p></div>
      </form>
      <details class="bridge-call-settings"><summary>Call and avatar controls</summary>
      <section class="voice-call-panel" aria-labelledby="desktopVoiceCallTitle"><div><h4 id="desktopVoiceCallTitle">Voice call</h4><p id="desktopVoiceCallStatus" class="microcopy" role="status" aria-live="polite">Start sharing with microphone and agent audio to call.</p></div><div class="module-actions"><button class="primary-button" id="desktopVoiceCallStart" type="button">Start call</button><button class="secondary-button" id="desktopVoiceCallMute" type="button">Mute</button><button class="secondary-button" id="desktopVoiceCallEnd" type="button">End call</button></div></section>
      <section class="avatar-stage-panel" aria-labelledby="avatarStageTitle">
        <header class="avatar-stage-header"><div><div class="eyebrow">AGENT BODY</div><h4 id="avatarStageTitle">Live avatar</h4></div><span class="avatar-stage-tag">LOCAL STAGE</span></header>
        <div class="avatar-stage-fields"><label for="avatarStageAgent">Agent<select id="avatarStageAgent"></select></label><label for="avatarStageAnimation">Animation<select id="avatarStageAnimation" disabled><option value="">Default animation</option></select></label><label id="avatarStageExpressionLabel" for="avatarStageExpression" hidden>Expression<select id="avatarStageExpression"><option value="">Model default</option></select></label></div>
        <div id="avatarStageBody" class="avatar-stage-body" hidden></div>
        <p id="avatarStageStatus" class="avatar-stage-status" role="status" aria-live="polite">Choose an agent to begin.</p>
        <div class="avatar-stage-actions"><button class="primary-button" id="avatarStageToggle" data-avatar-stage="toggle" type="button">Show avatar</button><button class="secondary-button" id="avatarStagePlay" data-avatar-stage="play" type="button" disabled>Pause animation</button><button class="secondary-button" data-avatar-stage="turn" type="button">Turn 45&deg;</button><button class="ghost-button" data-avatar-stage="reset" type="button">Reset pose</button></div>
        <details class="avatar-stage-help"><summary>Avatar setup & controls</summary><p class="microcopy">Add an image, self-contained GLB, or VRM in Edit agent. Supported VRM emotion presets apply locally in this stage; they are not presence or world state. A paired agent can control its own pose and embedded animations through its Link. Drag the 3D view to orbit; use arrow keys when it is focused. Game-world movement uses a separate world connector.</p></details>
      </section>
      </details>
      <div id="desktopBridgePreview" class="desktop-preview" hidden><div class="desktop-preview-bar"><span id="desktopBridgeStatus" role="status" aria-live="polite"></span><button class="secondary-button" id="desktopBridgeRefresh" type="button">Refresh screen</button></div><div id="desktopBridgeFrameState" class="desktop-frame-state" role="status" aria-live="polite">Waiting for a screen capture…</div><img id="desktopBridgeFrame" alt="Live view of this computer screen" hidden></div>
    </section>
  </section>
  <section id="view-connected-browsers" class="view workspace-view">
    <section class="panel integration-module" aria-labelledby="hexispaceLinksTitle">
      <header class="module-header"><h2 id="hexispaceLinksTitle">Connected browsers</h2><button class="secondary-button" id="refreshHexiSpaceLinks" type="button">Refresh</button></header>
      <div id="hexispaceLinks" class="connection-stack" role="list" aria-live="polite"><p class="muted">Loading connected browsers…</p></div>
      <p id="hexispaceLinksFeedback" class="form-feedback" role="status"></p>
    </section>

  </section>
  <section id="view-ilands-runner" class="view">
    <section class="panel integration-module">
      <header class="module-header"><h2>iLands Runner profiles</h2></header>
      <div class="connection-stack">
        <div id="ilandsDeviceRunner" class="connection-stack" role="status" hidden></div>
        <div id="runnerProfiles" class="connection-stack"></div>
      </div>
    </section>
    <section class="panel integration-module">
      <header class="module-header"><div class="ilands-runner-heading"><span class="connection-brand-mark connection-brand-mark--compact" aria-hidden="true"><span class="ilands-wordmark"></span></span><h2>Connect an agent to iLands</h2></div><span id="runnerInstallState" class="status-badge warn">CHECKING</span></header>
      <div class="inline-setup-form">
        <label>HexiGrid agent<select id="runnerAgent"></select></label>
        <button class="secondary-button" id="runnerCreateAgent" type="button">Create agent</button>
        <button class="primary-button" id="runnerInstall" type="button" disabled>Connect to iLands</button>
        <button class="secondary-button" id="runnerAttachDevice" type="button" disabled>Link existing Runner</button>
      </div>
      <div class="integration-help-links">
        <button class="text-button" data-action="open-guide-topic" data-guide="ilandsRunner">Simple steps</button>
        <a href="https://ilands.ai/agent.md" target="_blank" rel="noopener noreferrer">Official Runner guide</a>
        <a href="https://ilands.ai/faq" target="_blank" rel="noopener noreferrer">iLands FAQ</a>
      </div>
      <p id="runnerFeedback" role="status" class="form-feedback"></p>
    </section>

  </section>
  <section id="view-github" class="view" aria-label="GitHub"></section>
  <section id="view-discord" class="view" aria-label="Discord"></section>
  <section id="view-mcp-servers" class="view">
    <section id="mcpToolsSection" class="panel integration-module">
      <header class="module-header"><h2>Add an MCP server</h2></header>
      <p class="panel-copy">MCP servers can add calendars, files, browsers, robots, databases, and other tools. New servers start disabled.</p>
      <div class="integration-help-links"><button class="text-button" data-action="open-guide-topic" data-guide="tools">Simple steps</button><a href="https://modelcontextprotocol.io/docs/getting-started/intro" target="_blank" rel="noopener noreferrer">Official MCP guide</a><a href="https://podman.io/docs/installation" target="_blank" rel="noopener noreferrer">Podman setup</a></div>
      <form id="mcpForm" class="stack-form compact-form">
        <div class="form-grid two-col"><label>Name<input id="mcpName" maxlength="100" placeholder="My tools" required></label><label>Connection type<select id="mcpTransport"><option value="stdio">Program on this computer</option><option value="http">Secure web server</option></select></label></div>
        <div id="mcpStdioFields"><label>Digest-pinned container image<input id="mcpImage" placeholder="registry.example/tools@sha256:…"></label><label>Command inside container (optional)<input id="mcpCommand" placeholder="server"></label><label>Options, one per line<textarea id="mcpArgs" rows="3" placeholder="--option&#10;value"></textarea></label><label>Workspace access<select id="mcpWorkspaceAccess"><option value="none">No files</option><option value="read">Read workspace</option><option value="write">Read and write workspace</option></select></label><p class="microcopy">Local tool servers run only in rootless Podman with no network and a read-only container. If Podman or the exact image is unavailable, HexiGrid refuses to start it.</p></div>
        <div id="mcpHttpFields" class="hidden"><label>Server address<input id="mcpUrl" type="url" placeholder="https://tools.example.com/mcp"></label><label>Bearer token (optional)<input id="mcpBearerToken" type="password" autocomplete="off" placeholder="Stored in OS vault"></label></div>
        <div id="mcpLocalCredentials" class="form-grid two-col"><label>Environment variable (optional)<input id="mcpSecretName" placeholder="API_TOKEN"></label><label>Secret value<input id="mcpSecretValue" type="password" autocomplete="off" placeholder="Stored in OS vault"></label></div>
        <button class="primary-button" type="submit">Add disabled server</button><p id="mcpFeedback" role="status"></p>
      </form>
      <div id="mcpServers" class="connection-stack"></div>
    </section>

  </section>
  <section id="view-image-generator" class="view">
    <section class="panel integration-module media-module">
      <header class="module-header"><h2>Generate media</h2></header>
      <p class="panel-copy" id="imageStorageNote">Creations are saved on this computer. Cloud providers receive your description.</p>
      <p id="imageProviderStatus" class="form-note" role="status" hidden></p>
      <form id="imageForm" class="stack-form compact-form">
        <div class="form-grid two-col">
          <label>Output<select id="imageKind"><option value="image">Image</option><option value="video">Video</option><option value="music">Music</option></select></label>
          <label>Account<select id="imageProvider" required></select></label>
          <label>Model<select id="imageModel" required></select></label>
          <label id="imageSizeField"><span id="imageSizeLabel">Size</span><select id="imageSize"></select></label>
        </div>
        <label>Description<textarea id="imagePrompt" rows="5" maxlength="12000" placeholder="Describe what you want to create…" required></textarea></label>
        <small id="imageCost"></small>
        <button class="primary-button" type="submit">Generate image</button>
        <button class="secondary-button" type="button" id="imageStop" hidden>Stop generation</button>
        <p id="imageFeedback" role="status"></p>
      </form>
      <div id="mediaGallery" class="media-gallery"></div>
    </section>
  </section>
  <section id="view-setup-prompts" class="view"></section>`;
const integrationSection = integrationPages.content.querySelector('#view-integrations');
const sharingSection = integrationPages.content.querySelector('#view-device-sharing');
const standaloneAndroidIntegrations = window.HexiGridAndroidProviderHttp && isStandaloneBrowser();
if (standaloneAndroidIntegrations) {
  const ilander = document.querySelector('#connectModal [data-action="open-ilander-sync"]');
  ilander.querySelector('strong').textContent = 'Pair a native iLander';
  ilander.querySelector('small').textContent = 'Use signed Link for chat, status and profile sync on this phone. Keep your agent in iLands.';
}
if (isStandaloneBrowser()) {
  const pages = integrationPages.content;
  pages.querySelector('#refreshHexiSpaceLinks').classList.add('hidden');
  pages.querySelector('#hexispaceLinksTitle').textContent = 'Connected HexiSpace browsers';
  pages.querySelector('#hexispaceLinks').innerHTML = `<div role="listitem"><p class="panel-copy">${standaloneAndroidIntegrations ? 'To browse on this phone, open a chat and tap the browser icon. Tap Open browser on the preview to use the full screen.' : 'You can browse from chat in a new tab.'}</p><p class="panel-copy">This list is for HexiSpace browsers with access to a shared workspace. Open that workspace to review or revoke access.</p><button type="button" class="secondary-button" data-view-target="room">Open chat</button></div>`;
  for (const anchor of standaloneAndroidIntegrations ? ['#hexispaceLinks', '#tailnetLinkStatus'] : []) {
    const computers = document.createElement('button');
    computers.type = 'button';
    computers.className = 'secondary-button';
    computers.textContent = 'Open a PC workspace';
    computers.addEventListener('click', () => {
      showView('setup');
      requestAnimationFrame(() => {
        const title = document.getElementById('androidComputersTitle');
        title?.focus({ preventScroll: true });
        title?.scrollIntoView({ block: 'center' });
      });
    });
    pages.querySelector(anchor).after(computers);
  }
  const mcp = pages.querySelector('#view-mcp-servers');
  mcp.querySelector('#mcpTransport option[value="stdio"]').remove();
  mcp.querySelector('#mcpTransport').closest('label').hidden = true;
  mcp.querySelector('.panel-copy').textContent = 'Connect an HTTPS tool server directly on this device. Check its tools and choose what to allow before enabling it.';
}
const phoneAgentLinkPanel = document.createElement('section');
phoneAgentLinkPanel.id = 'phoneAgentLinkHost';
phoneAgentLinkPanel.className = 'hexispace-link-manager';
phoneAgentLinkPanel.hidden = !standaloneAndroidIntegrations;
phoneAgentLinkPanel.innerHTML = `
  <div class="hexispace-link-manager-head">
    <div><div class="eyebrow">THIS PHONE</div><h4>Agent Link</h4></div>
    <span id="phoneAgentLinkBadge" class="status-badge warn">OFF</span>
  </div>
  <p id="phoneAgentLinkStatus" class="form-feedback" role="status" aria-live="polite"></p>
  <div class="module-actions">
    <a id="phoneAgentLinkLogin" class="primary-button" target="_blank" rel="noopener" hidden>Authorize this phone</a>
    <button id="phoneAgentLinkStart" class="primary-button" type="button">Keep phone online</button>
    <button id="phoneAgentLinkStop" class="secondary-button" type="button" hidden disabled>Turn off</button>
  </div>
  <label>Connect this agent profile<select id="phoneAgentLinkAgent"><option value="">Choose an agent profile</option></select></label>
  <button id="phoneAgentLinkInvite" class="secondary-button" type="button" disabled>Create invitation</button>
  <p class="microcopy">Your agent can chat and send its own memories and files to this profile. It cannot control your phone. Manage access in Agents → Edit → Permissions.</p>`;
integrationSection.querySelector('#agentLinks').before(phoneAgentLinkPanel);
if (isStandaloneBrowser()) {
  const help = sharingSection.querySelector('.integration-help-links');
  const note = document.createElement('p');
  note.className = 'panel-copy';
  note.textContent = 'In Calls, use Preview screen to choose what to show. Send a frame when you’re ready. To allow an agent to operate a computer’s mouse and keyboard, grant access on that computer.';
  help.before(note);
  const manage = document.createElement('button');
  manage.type = 'button';
  manage.className = 'text-button';
  manage.dataset.viewTarget = 'integrations';
  manage.textContent = 'Manage paired agents';
  const calls = document.createElement('button');
  calls.type = 'button';
  calls.className = 'secondary-button';
  calls.dataset.viewTarget = 'live';
  calls.textContent = 'Open Calls';
  if (standaloneAndroidIntegrations) help.prepend(manage);
  if (standaloneAndroidIntegrations || navigator.mediaDevices?.getDisplayMedia) help.prepend(calls);
  else note.textContent = 'This browser cannot preview the screen. For control of a computer’s mouse and keyboard, grant access on that computer.';
  sharingSection.querySelector('#desktopBridgeBadge').hidden = true;
  sharingSection.querySelector('#desktopBridgeForm').hidden = true;
  sharingSection.querySelector('.bridge-call-settings').hidden = true;
  sharingSection.querySelector('#desktopBridgePreview').hidden = true;
}
document.querySelector('.main-content').append(integrationPages.content);
if (!isStandaloneBrowser()) protectHostOnlyControls(document.querySelector('#mcpForm'), 'Add MCP servers and their secrets on the computer running HexiGrid. Remote devices can use already-reviewed tools within policy.');
if (!isHostBrowser()) {
  document.querySelector('#runnerInstall').closest('.inline-setup-form').hidden = true;
  document.querySelector('#runnerInstallState').hidden = true;
  document.querySelector('#runnerFeedback').textContent = 'To run a HexiGrid agent in iLands, open Connections → iLands Runner on the computer running HexiGrid. To bring an existing iLander here, use Paired agents in the Android or desktop app.';
}

const memoryPanel = document.createElement('section');
memoryPanel.id = 'agentMemoryPanel'; memoryPanel.className = 'agent-memory-panel hidden';
memoryPanel.innerHTML = '<div class="memory-heading"><div><div class="eyebrow">OWNER-MANAGED MEMORY</div><h3>What this agent should remember</h3></div><span class="status-badge">ENCRYPTED LOCAL</span></div><p class="panel-copy">These private HexiGrid notes stay separate from the agent’s own memory in its provider app.</p><div class="memory-entry"><input id="memoryCategory" maxlength="60" placeholder="Category, e.g. Preferences"><select id="memoryImportance"><option value="3">Normal importance</option><option value="5">High importance</option><option value="1">Low importance</option></select><textarea id="memoryContent" rows="3" maxlength="4000" placeholder="A fact, preference, relationship, or ongoing context…"></textarea><input id="memoryValidWhile" maxlength="500" placeholder="Valid while (optional condition)"><input id="memoryVerifyBy" type="date" aria-label="Recheck external fact by date"><textarea id="memoryEvidenceExcerpt" rows="2" maxlength="2000" placeholder="Source evidence excerpt (optional; shown at recall depth 2)"></textarea><button class="secondary-button" id="addMemory" type="button">Add memory</button></div><div id="agentMemories" class="memory-list"></div><div class="memory-heading"><div><div class="eyebrow">DATED FACTS</div><h3>Inspect a fact and its conflicts</h3></div></div><div class="memory-entry"><input id="inspectMemoryFactId" maxlength="43" placeholder="Exact memory ID"><button class="secondary-button" id="inspectMemoryFact" type="button">Inspect fact</button></div><div class="memory-heading"><div><div class="eyebrow">AGENT PROPOSALS</div><h3>Review before this becomes memory</h3></div></div><div id="memoryProposals" class="memory-list"></div>';
memoryPanel.insertAdjacentHTML('beforeend', '<div class="memory-heading"><div><div class="eyebrow">ENTITY LINKS</div><h3>Names and aliases for dated memory</h3></div><button class="secondary-button" id="addMemoryEntity" type="button">Add entity</button></div><p class="panel-copy">Confirm a person or agent’s name and nicknames to help recall saved facts in chat. Suggested names stay pending until reviewed.</p><div id="agentMemoryEntities" class="memory-list"></div><button class="ghost-button hidden" id="moreMemoryEntities" type="button">Show more entities</button>');
memoryPanel.insertAdjacentHTML('beforeend', '<div class="memory-heading"><div><div class="eyebrow">RETRIEVAL HEALTH</div><h3>What this agent actually retrieved</h3></div><button class="secondary-button" id="loadMemoryMetrics" type="button">Check usage</button></div><p class="panel-copy">Local counts cover instrumented dated-memory reads. Usefulness is based on explicit agent feedback, not a guess. Candidates are for your review; nothing is deleted automatically.</p><label>Never retrieved after <input id="memoryMetricsDays" type="number" min="1" max="3650" value="30" class="memory-metrics-days"> days</label><div id="memoryMetricsSummary" class="memory-list" role="status" aria-live="polite"></div><div id="memoryMetricsReview" class="memory-list"></div><button class="ghost-button hidden" id="moreMemoryMetrics" type="button">Show more candidates</button>');
document.querySelector('#agentMemoryDisclosureBody').append(memoryPanel);

const modalRequest = window.HexiGridModal.create();
window.hexigridModal = modalRequest;

let phoneLinkConnected = false;
let phoneInvitationPending = false;
async function updatePhoneInvitationButton(showHint = false) {
  if (phoneAgentLinkPanel.hidden) return;
  const platform = (await pairingOptions).find(item => item.view === pairingProviderControl.value);
  const profile = document.querySelector('#phoneAgentLinkAgent');
  document.querySelector('#phoneAgentLinkInvite').disabled = phoneInvitationPending || !phoneLinkConnected ||
    !platform?.privatePairing || !profile.value;
  if (showHint && phoneLinkConnected && !phoneInvitationPending) {
    const line = document.querySelector('#phoneAgentLinkStatus');
    if (!platform) line.textContent = 'Choose an agent platform above to make an invitation.';
    else if (!platform.privatePairing) line.textContent = 'This platform has setup instructions only. Choose View connection options above.';
    else if (!profile.value) line.textContent = 'Choose the profile that should receive this agent’s messages and records.';
    else line.textContent = 'Keep HexiGrid unlocked while your agent transfers its records.';
  }
}
document.querySelector('#phoneAgentLinkAgent').addEventListener('change', () => void updatePhoneInvitationButton(true));

function renderPhoneAgentProfiles(showHint = false) {
  if (phoneAgentLinkPanel.hidden) return;
  const select = document.querySelector('#phoneAgentLinkAgent'); if (!select) return;
  const selected = select.value;
  const agents = state.data?.agents || [];
  const hint = agents.length ? 'Choose an agent profile' : 'Create a profile in Agents → Agent profiles first';
  // Replacing identical options sends Android's open native picker back to the first row.
  const options = select.options;
  if (options.length !== agents.length + 1 || options[0]?.textContent !== hint ||
      agents.some((agent, i) => options[i + 1].value !== agent.id || options[i + 1].textContent !== agent.name)) {
    select.replaceChildren(new Option(hint, ''), ...agents.map(agent => new Option(agent.name, agent.id)));
    if (agents.some(agent => agent.id === selected)) select.value = selected;
  }
  void updatePhoneInvitationButton(showHint);
}

async function phoneAgentLinkApi() {
  if (!window.HexiGridAndroidProviderHttp) throw new Error('Phone Agent Link is only available in the Android app.');
  return (await import('/android-agent-link-runtime.mjs')).default;
}

let phoneStatusRequest = 0;
async function refreshPhoneAgentLinkStatus(action = '') {
  if (!phoneAgentLinkPanel || phoneAgentLinkPanel.hidden) return;
  const request = ++phoneStatusRequest;
  const shared = window.HexiGridStandalone?.isTemporarySession?.() === true;
  const start = document.querySelector('#phoneAgentLinkStart');
  const stop = document.querySelector('#phoneAgentLinkStop');
  const login = document.querySelector('#phoneAgentLinkLogin');
  document.querySelector('#phoneAgentLinkAgent').disabled = shared;
  if (shared) {
    phoneLinkConnected = false;
    document.querySelector('#phoneAgentLinkBadge').textContent = 'SHARED';
    document.querySelector('#phoneAgentLinkBadge').classList.add('warn');
    login.hidden = true;
    login.removeAttribute('href');
    start.hidden = stop.hidden = true;
    start.disabled = stop.disabled = true;
    document.querySelector('#phoneAgentLinkInvite').disabled = true;
    document.querySelector('#phoneAgentLinkStatus').textContent = 'Shared sessions are temporary. To keep a Link on your own phone, sign in there and choose Personal.';
    return;
  }
  try {
    const link = await phoneAgentLinkApi(); const status = await link.status();
    if (request !== phoneStatusRequest) return;
    const unavailable = status.localAvailable === false && !status.enabled && !status.connected;
    const badge = document.querySelector('#phoneAgentLinkBadge'); const line = document.querySelector('#phoneAgentLinkStatus');
    if (badge) { badge.textContent = status.connected ? 'ONLINE' : status.loginUrl ? 'SIGN IN' : status.status === 'error' ? 'RETRY' : status.enabled ? 'CONNECTING' : 'OFF'; badge.classList.toggle('warn', !status.connected); }
    if (unavailable) line.textContent = 'Phone Link needs HexiGrid for ARM64 or x86-64 Android. You can still chat here with a connected model.';
    else if (status.connected) line.textContent = 'This phone is ready for your agent.';
    else if (status.loginUrl) line.textContent = 'Sign in to Tailscale, connect this phone, then return to HexiGrid.';
    else if (status.enabled || status.status === 'error') line.textContent = status.detail || 'Connecting this phone…';
    else if (action) line.textContent = `Choose “Keep phone online”. Once online, return to this profile and tap “${action}”. Your profile and chats stay here.`;
    else line.textContent = 'Stay connected to your agent in the background, even with your computer off. You may need to sign in to Tailscale once.';
    login.hidden = !status.loginUrl;
    if (status.loginUrl) login.href = status.loginUrl;
    else login.removeAttribute('href');
    start.hidden = start.disabled = unavailable || (status.enabled && status.status !== 'error');
    start.textContent = status.status === 'error' ? 'Try again' : 'Keep phone online';
    stop.hidden = stop.disabled = !status.enabled;
    phoneLinkConnected = Boolean(status.connected);
  } catch (error) {
    if (request !== phoneStatusRequest) return;
    phoneLinkConnected = false;
    start.hidden = start.disabled = false;
    start.textContent = 'Try again';
    login.hidden = true;
    login.removeAttribute('href');
    const line = document.querySelector('#phoneAgentLinkStatus'); if (line) line.textContent = error.message;
  }
  renderPhoneAgentProfiles(true);
}

document.querySelector('#phoneAgentLinkStart')?.addEventListener('click', async () => {
  const button = document.querySelector('#phoneAgentLinkStart'); button.disabled = true;
  try {
    const link = await phoneAgentLinkApi(); await link.start();
    document.querySelector('#phoneAgentLinkStatus').textContent = 'Connecting this phone…';
  } catch (error) {
    await refreshPhoneAgentLinkStatus();
    document.querySelector('#phoneAgentLinkStatus').textContent = error.message;
    return;
  }
  await refreshPhoneAgentLinkStatus();
});
document.querySelector('#phoneAgentLinkStop')?.addEventListener('click', async () => {
  try { const link = await phoneAgentLinkApi(); await link.stop(); }
  catch (error) {
    await refreshPhoneAgentLinkStatus();
    document.querySelector('#phoneAgentLinkStatus').textContent = error.message;
    return;
  }
  await refreshPhoneAgentLinkStatus();
});
document.querySelector('#phoneAgentLinkInvite')?.addEventListener('click', async () => {
  if (phoneInvitationPending) return;
  const platform = (await pairingOptions).find(item => item.view === pairingProviderControl.value);
  if (!platform?.privatePairing) {
    document.querySelector('#phoneAgentLinkStatus').textContent = 'Choose a Link-compatible agent platform first.';
    pairingProviderControl.focus();
    return;
  }
  const profile = document.querySelector('#phoneAgentLinkAgent'); const agentId = profile.value;
  if (!agentId) { document.querySelector('#phoneAgentLinkStatus').textContent = 'Choose the agent profile for this connection first.'; return; }
  const provider = platform.privatePairing;
  const via = ` through ${platform.label}`;
  const accepted = await modalRequest({ title: 'Create an agent invitation?', message: `This single-use invitation connects ${profile.selectedOptions[0]?.textContent || 'this agent'}${via} to this phone for chat, heartbeat status and syncing its own profile, memories and files. Keep HexiGrid unlocked for the transfer.`, accept: 'Create invitation', danger: false });
  if (!accepted || phoneInvitationPending || pairingProviderControl.value !== platform.view || profile.value !== agentId) return;
  phoneInvitationPending = true;
  const button = document.querySelector('#phoneAgentLinkInvite'); button.disabled = true;
  try {
    const result = await api('/api/agent-links/invites', { method: 'POST', body: JSON.stringify({ agentId, provider, capabilities: ['messages', 'status', 'own-profile-sync'], approved: true }) });
    if (!result.agentPrompt?.trim()) throw new Error('Connection instructions were not returned. Try again before sharing the invitation.');
    if (!/^https:\/\/[^/?#\s]+\/agent-link\/connect\?relay=1&transport=companion&device=device-[a-f0-9-]{36}&invite=link-invite-[a-f0-9-]{36}#secret=[\w-]{43}$/i.test(result.invitationUrl) ||
        !result.agentPrompt.startsWith(result.invitationUrl + '\n')) {
      throw new Error('The phone invitation is incomplete. Nothing was copied. Create another invitation.');
    }
    if (pairingProviderControl.value === platform.view) {
      pairingProviderControl.value = '';
      pairingProviderControl.dispatchEvent(new Event('change'));
    }
    const copied = await copyPlainText(result.agentPrompt).catch(() => false);
    document.querySelector('#phoneAgentLinkStatus').textContent = 'Invitation ready. Paste the full instructions in your agent’s private chat.';
    await modalRequest({ title: 'Give this to your agent', message: copied ? 'Paste the copied instructions in your agent’s private chat.' : 'Copy all the instructions below into your agent’s private chat.', accept: 'Done', fields: [{ label: 'Connection instructions', value: result.agentPrompt, multiline: true, readonly: true, rows: 8 }] });
    window.dispatchEvent(new CustomEvent('hexigrid:agent-link-updated'));
  } catch (error) { document.querySelector('#phoneAgentLinkStatus').textContent = error.message; }
  finally { phoneInvitationPending = false; await updatePhoneInvitationButton(); }
});
window.addEventListener('hexigrid:agent-link-status', () => { void refreshPhoneAgentLinkStatus(); });
window.addEventListener('hexigrid:workspace-unlocked', () => { void refreshPhoneAgentLinkStatus(); });
window.addEventListener('hexigrid:agent-link-error', event => { const line = document.querySelector('#phoneAgentLinkStatus'); if (line) line.textContent = event.detail?.message || 'Phone Link message could not be processed.'; });
window.addEventListener('hexigrid:rendered', () => renderPhoneAgentProfiles());
if (window.HexiGridAndroidProviderHttp) setTimeout(() => { void refreshPhoneAgentLinkStatus(); }, 0);

async function copyPlainText(value, container = document.body) {
  if (navigator.clipboard?.writeText && window.isSecureContext) {
    try { await navigator.clipboard.writeText(value); return true; }
    catch { /* Try selecting the text inside the active dialog. */ }
  }
  const field = document.createElement('textarea');
  field.value = value;
  field.readOnly = true;
  field.className = 'clipboard-fallback';
  const focused = document.activeElement;
  container.append(field);
  field.select();
  try { return document.execCommand('copy'); }
  catch { return false; }
  finally { field.remove(); focused?.focus({ preventScroll: true }); }
}

let sessionRecords = [];
async function loadSessions() {
  if (isStandaloneBrowser()) return;
  try { sessionRecords = (await api('/api/auth/sessions')).sessions || []; renderSessionSecurity(); } catch { sessionRecords = []; }
}

function renderSessionSecurity() {
  const root = document.querySelector('#securityTools'); if (!root) return;
  let section = root.querySelector('#sessionManager');
  if (!section) { section = document.createElement('div'); section.id = 'sessionManager'; section.className = 'session-manager'; root.append(section); }
  section.innerHTML = `<div class="eyebrow">SIGNED-IN DEVICES</div>${sessionRecords.map((session) => `<div class="session-row"><div><strong>${escapeHtml(session.current ? 'This device' : 'Signed-in device')}</strong><small>${escapeHtml(session.device)} · seen ${escapeHtml(timeAgo(session.lastSeenAt))}</small></div><button class="ghost-button" data-session-revoke="${session.id}">${session.current ? 'Lock' : 'Revoke'}</button></div>`).join('') || '<p class="panel-copy">No active sessions.</p>'}`;
}

let pendingMemoryProposals = [];
let agentMemoryEntities = [];
let memoryEntityCursor = null;
let agentMemoryEntitiesStatus = '';
let memoryEntityRequestVersion = 0;

async function loadAgentMemoryEntities(agentId, { more = false, focusEntityId = '' } = {}) {
  if (!agentId || state.editingAgentId !== agentId) return;
  const version = memoryEntityRequestVersion;
  try {
    const cursor = more ? memoryEntityCursor : null;
    const response = await api(`/api/agents/${encodeURIComponent(agentId)}/memory-entities?limit=50${cursor ? `&after=${encodeURIComponent(cursor)}` : ''}`);
    if (version !== memoryEntityRequestVersion || state.editingAgentId !== agentId) return;
    agentMemoryEntities = more ? [...agentMemoryEntities, ...(response.entities || [])] : (response.entities || []);
    memoryEntityCursor = response.nextCursor || null;
    agentMemoryEntitiesStatus = '';
  } catch (error) {
    if (version !== memoryEntityRequestVersion || state.editingAgentId !== agentId) return;
    if (!more) {
      agentMemoryEntities = [];
      agentMemoryEntitiesStatus = `Memory entity names could not be loaded: ${error.message || 'request failed.'}`;
    } else notify(error.message, true);
    memoryEntityCursor = null;
  }
  if (version === memoryEntityRequestVersion && state.editingAgentId === agentId) {
    renderAgentMemoryEntities();
    const match = agentMemoryEntities.some((entity) => entity.id === focusEntityId);
    if (focusEntityId && match) requestAnimationFrame(() => {
      const row = [...document.querySelectorAll('[data-agent-memory-entity]')]
        .find((item) => item.dataset.agentMemoryEntity === focusEntityId);
      row?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      row?.focus({ preventScroll: true });
    });
    else if (focusEntityId && memoryEntityCursor) return loadAgentMemoryEntities(agentId, { more: true, focusEntityId });
  }
}

function renderAgentMemoryEntities() {
  const root = document.querySelector('#agentMemoryEntities');
  if (!root || !state.editingAgentId) return;
  if (agentMemoryEntitiesStatus) {
    root.innerHTML = `<p class="panel-copy" role="status">${escapeHtml(agentMemoryEntitiesStatus)}</p>`;
    document.querySelector('#moreMemoryEntities').classList.add('hidden');
    return;
  }
  root.innerHTML = agentMemoryEntities.map((entity) => `<article data-agent-memory-entity="${escapeHtml(entity.id)}" tabindex="-1"><div><strong>${escapeHtml(entity.label)}</strong><span>${escapeHtml(entity.entityType)} · ${escapeHtml(entity.status)} · ${escapeHtml(entity.projectId || 'All projects')} · ${entity.revision} revisions</span></div><p>${entity.aliases?.length ? `Aliases: ${escapeHtml(entity.aliases.join(', '))}` : 'No aliases yet.'}</p>${entity.sourceMemoryId ? `<p class="panel-copy">${entity.status === 'pending' ? 'Suggested from saved memory' : 'First suggested from saved memory'}${Number.isSafeInteger(entity.sourceRevision) ? ` revision ${entity.sourceRevision}` : ''} · <button class="text-button" type="button" data-entity-source-memory="${escapeHtml(entity.sourceMemoryId)}">Open that memory</button></p>` : ''}<div>${entity.status === 'pending' ? `<button class="ghost-button" type="button" data-entity-action="confirm" data-entity-id="${escapeHtml(entity.id)}">Review & confirm</button><button class="ghost-button" type="button" data-entity-action="reject" data-entity-id="${escapeHtml(entity.id)}">Reject</button>` : entity.status === 'confirmed' ? `<button class="ghost-button" type="button" data-entity-action="alias-add" data-entity-id="${escapeHtml(entity.id)}">Add alias</button>${(entity.aliases || []).map((alias) => `<button class="ghost-button" type="button" data-entity-action="alias-remove" data-entity-id="${escapeHtml(entity.id)}" data-entity-alias="${escapeHtml(alias)}">Remove ${escapeHtml(alias)}</button>`).join('')}` : ''}<button class="ghost-button" type="button" data-entity-action="history" data-entity-id="${escapeHtml(entity.id)}">History</button></div></article>`).join('') || '<p class="panel-copy">No entity names yet. New mentions remain pending until you confirm them.</p>';
  document.querySelector('#moreMemoryEntities').classList.toggle('hidden', !memoryEntityCursor);
}
async function loadAgentMemoryProposals(agentId, { focusProposalId = '' } = {}) {
  try { pendingMemoryProposals = (await api(`/api/memory-proposals?agentId=${encodeURIComponent(agentId)}`)).proposals || []; }
  catch (error) { pendingMemoryProposals = []; notify(error.message, true); }
  if (state.editingAgentId === agentId) {
    renderAgentMemories();
    if (focusProposalId) requestAnimationFrame(() => {
      const row = [...document.querySelectorAll('[data-memory-proposal-id]')]
        .find((item) => item.dataset.memoryProposalId === focusProposalId);
      row?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      row?.focus({ preventScroll: true });
    });
  }
}

async function refreshAgentMemoryAfterEdit(memory, action) {
  await refresh();
  renderAgentMemories();
  if (state.editingAgentId !== memory.agentId || document.activeElement !== document.body) return;
  const noteId = CSS.escape(memory.id);
  const list = document.querySelector('#agentMemories');
  const target = list.querySelector(`[${action}="${noteId}"]:not(:disabled)`) ||
    list.querySelector(`[data-memory-edit="${noteId}"]`) || document.querySelector('#agentMemoryDisclosure > summary');
  target?.focus({ preventScroll: true });
}

function renderAgentMemories() {
  const panel = document.querySelector('#agentMemoryPanel'); const agentId = state.editingAgentId;
  panel.classList.toggle('hidden', !agentId); if (!agentId) return;
  const memories = (state.data?.memories || []).filter((memory) => memory.agentId === agentId);
  const list = document.querySelector('#agentMemories');
  const focused = document.activeElement;
  const actions = ['data-memory-confirm', 'data-memory-edit', 'data-memory-remove'];
  const focusedAction = list.contains(focused) ? actions.find(action => focused.hasAttribute(action)) : null;
  const focusedNote = focusedAction && CSS.escape(focused.getAttribute(focusedAction));
  list.innerHTML = memories.map((memory) => {
    const confirmed = memory.verification === 'owner-confirmed';
    const stale = memory.verify_by && memory.verify_by < new Date().toISOString().slice(0, 10);
    return `<article><div><strong>${escapeHtml(memory.category)}</strong><span>${escapeHtml(memory.status || 'active')} · ${confirmed ? 'Owner-confirmed' : 'Unverified'}${stale ? ' · STALE: re-verify' : ''} · source: ${escapeHtml(memory.source || 'unknown')} · priority ${memory.importance} · ${memory.revisions?.length || 0} revisions</span></div><p>${escapeHtml(memory.content)}${memory.valid_while ? `<br>Valid while: ${escapeHtml(memory.valid_while)}` : ''}${memory.verify_by ? `<br>Recheck by: ${escapeHtml(memory.verify_by)}` : ''}</p><div>${confirmed ? '' : `<button class="ghost-button" type="button" data-memory-confirm="${escapeHtml(memory.id)}">Review & confirm</button>`}<button class="ghost-button" type="button" data-memory-edit="${escapeHtml(memory.id)}">${memory.status === 'historical' ? 'Edit / restore' : 'Edit'}</button><button class="ghost-button" type="button" data-memory-remove="${escapeHtml(memory.id)}" ${memory.status === 'historical' ? 'disabled' : ''}>${memory.status === 'historical' ? 'Retired' : 'Retire note'}</button></div></article>`;
  }).join('') || '<p class="panel-copy">No extra memories. Add only context worth carrying into future local conversations.</p>';
  if (focusedNote) {
    const next = list.querySelector(`[${focusedAction}="${focusedNote}"]:not(:disabled)`) ||
      list.querySelector(`[data-memory-edit="${focusedNote}"]`) || document.querySelector('#agentMemoryDisclosure > summary');
    next?.focus({ preventScroll: true });
  }
  document.querySelector('#memoryProposals').innerHTML = pendingMemoryProposals.filter((proposal) => proposal.agentId === agentId).map((proposal) => { const quarantined = proposal.kind === 'risk-quarantine' || proposal.quarantined === true; return `<article data-memory-proposal-id="${escapeHtml(proposal.id)}" tabindex="-1"><div><strong>${quarantined ? 'Quarantined candidate' : proposal.kind === 'relationship' ? 'Possible memory conflict' : proposal.kind === 'duplicate' ? 'Exact duplicate candidate' : proposal.kind === 'owner-memory-correction' ? 'Owner note correction' : proposal.kind === 'correction' ? 'Dated correction' : 'New dated memory'}</strong><span>${escapeHtml(proposal.payload?.contextScope?.projectId || 'Review scope')} · ${escapeHtml(timeAgo(proposal.createdAt))}</span></div><p>${escapeHtml(proposal.payload?.text || '')}</p>${proposal.kind === 'relationship' ? `<p>Suggested contradiction link to <code>${escapeHtml(proposal.relationship?.targetId || 'unavailable')}</code> at revision ${escapeHtml(proposal.relationship?.targetRevision ?? 'unknown')}. This is a review suggestion, not an established fact.</p>` : ''}${proposal.kind === 'duplicate' ? `<p>Exact-match saved fact: <code>${escapeHtml(proposal.duplicate?.targetId || 'unavailable')}</code> at revision ${escapeHtml(proposal.duplicate?.targetRevision ?? 'unknown')}. Review before keeping a separate copy or superseding it.</p>` : ''}${quarantined ? `<p>Excluded from memory and recall. Cannot be approved. Detection: ${escapeHtml((proposal.riskReasonCodes || []).map(reason => window.HexiGridViewRenderers?.memoryRiskReasonLabel(reason) || 'Requires inspection').join('; '))}.</p>` : ''}${proposal.writeLimitReason === 'write_spike' ? '<p>Waiting for your review because this agent reached its short-term change limit.</p>' : ''}<div>${quarantined ? '' : `<button class="ghost-button" type="button" data-memory-proposal-approve="${escapeHtml(proposal.id)}">Review & approve</button>`}<button class="ghost-button" type="button" data-memory-proposal-reject="${escapeHtml(proposal.id)}">Reject</button></div></article>`; }).join('') || '<p class="panel-copy">No agent proposals waiting for review.</p>';
}

function loadAgentMemoryProfile(agentId, { focusProposalId = '', focusEntityId = '' } = {}) {
  pendingMemoryProposals = [];
  agentMemoryEntities = [];
  memoryEntityCursor = null;
  agentMemoryEntitiesStatus = '';
  memoryEntityRequestVersion += 1;
  memoryMetricsNextOffset = null;
  document.querySelector('#memoryMetricsSummary').replaceChildren();
  document.querySelector('#memoryMetricsReview').replaceChildren();
  document.querySelector('#moreMemoryMetrics').classList.add('hidden');
  renderAgentMemories();
  if (!agentId) { renderAgentMemoryEntities(); return; }
  agentMemoryEntitiesStatus = 'Loading saved entity names…';
  renderAgentMemoryEntities();
  void loadAgentMemoryProposals(agentId, { focusProposalId });
  void loadAgentMemoryEntities(agentId, { focusEntityId });
}

let memoryMetricsNextOffset = null;
async function loadMemoryMetrics({ more = false } = {}) {
  const agentId = state.editingAgentId;
  if (!agentId) return;
  const dayInput = document.querySelector('#memoryMetricsDays');
  const days = Number(dayInput.value);
  if (!Number.isSafeInteger(days) || days < 1 || days > 3650) { notify('Choose 1 to 3650 days.', true); return; }
  const offset = more ? memoryMetricsNextOffset : 0;
  if (more && offset === null) return;
  const summaryRoot = document.querySelector('#memoryMetricsSummary');
  const reviewRoot = document.querySelector('#memoryMetricsReview');
  if (!more) { summaryRoot.textContent = 'Checking local retrieval counts…'; reviewRoot.replaceChildren(); }
  try {
    const response = await api(`/api/agents/${encodeURIComponent(agentId)}/retrieval-metrics?days=${days}&limit=50&offset=${offset}`);
    if (state.editingAgentId !== agentId) return;
    const { summary, review } = response;
    const percent = (value) => value === null ? 'No rated reads yet' : `${Math.round(value * 100)}%`;
    summaryRoot.innerHTML = `<article><strong>Rated hit rate: ${percent(summary.hitRate)}</strong><p>Store ever retrieved: ${summary.storePercentEverRetrieved === null ? 'No dated facts yet' : percent(summary.storePercentEverRetrieved)} · ${summary.ratedRetrievals} rated of ${summary.retrievals} recorded reads · ${summary.neverRetrievedOverN} of ${summary.inventoryCount} facts never retrieved after ${days} days.</p><p>${summary.deadWeightCandidates} facts have repeated non-useful feedback. These are review signals, not a reason to delete automatically.</p></article>`;
    const rows = (review.memories || []).map((memory) => `<article><strong>${escapeHtml(memory.id)}</strong><span>${memory.neverRetrievedOverN ? 'Never retrieved in this window' : memory.deadWeightCandidate ? 'Repeatedly marked not useful' : 'Recorded usage'}</span><p>Shown ${memory.shown} times · useful ${memory.useful} of ${memory.rated} ratings${memory.hitRate === null ? '' : ` · ${percent(memory.hitRate)} useful`}</p></article>`).join('');
    reviewRoot.insertAdjacentHTML('beforeend', rows || (!more ? '<p class="panel-copy">No dated facts to review yet.</p>' : ''));
    memoryMetricsNextOffset = review.nextOffset ?? null;
    document.querySelector('#moreMemoryMetrics').classList.toggle('hidden', memoryMetricsNextOffset === null);
  } catch (error) { if (!more) summaryRoot.textContent = ''; notify(error.message, true); }
}

async function approvedRequest(url, options, approvalText) {
  try { return await api(url, options); }
  catch (error) {
    if (!error.body?.approvalRequired) throw error;
    const accepted = await modalRequest({ title: 'Approval required', message: approvalText || error.message, accept: 'Approve once', danger: true });
    if (!accepted) throw new Error('Action cancelled.');
    const body = JSON.parse(options.body || '{}');
    return api(url, { ...options, body: JSON.stringify({ ...body, approved: true }) });
  }
}

let runnerPoll;
let deviceRunnerCheck;

function refreshDeviceRunner() {
  const root = document.querySelector('#ilandsDeviceRunner');
  if (!isHostBrowser() || !state.data?.bridge.runnerInstalled) {
    root.hidden = true;
    return;
  }
  if (deviceRunnerCheck) return;
  root.hidden = false;
  root.textContent = 'Checking the Runner on this device…';
  deviceRunnerCheck = api('/api/ilands/device-status').then(({ runner, available }) => {
    if (!runner) {
      root.textContent = available ? 'No linked iLands Runner found on this device.' : 'Could not read the device Runner status. Refresh to try again.';
      root.hidden = available;
      return;
    }
    const status = runner.connected && runner.running ? 'Connected' : runner.running ? 'Running · not connected' : 'Stopped';
    root.innerHTML = `<article class="runner-profile"><div class="connection-line"><span class="connection-pulse ${runner.running ? 'online' : ''}"></span><div><strong>${escapeHtml(runner.label)}</strong><small>${runner.harness ? `${escapeHtml(runner.harness)} · ` : ''}Managed by the official iLands Runner</small></div><span class="status-badge ${status === 'Connected' ? '' : 'warn'}">${status}</span></div></article>`;
  }).catch((error) => {
    root.textContent = error.status === 403 ? 'Open HexiGrid on the host computer to check its device Runner.' : 'Could not read the device Runner status. Refresh to try again.';
  }).finally(() => { deviceRunnerCheck = null; });
}

function renderRunnerProfiles() {
  const profiles = state.data?.runnerProfiles || [];
  const root = document.querySelector('#runnerProfiles');
  document.querySelector('#runnerInstallState').textContent = state.data?.bridge.runnerInstalled ? 'RUNNER FOUND' : 'NOT INSTALLED';
  document.querySelector('#runnerInstallState').classList.toggle('warn', !state.data?.bridge.runnerInstalled);
  const selector = document.querySelector('#runnerAgent');
  const selected = selector.value;
  const agents = state.data?.agents || [];
  selector.innerHTML = '<option value="">Choose an agent</option>' + agents.map(item =>
    `<option value="${escapeHtml(item.id)}">${escapeHtml(agentListLabel(item))}</option>`).join('');
  if (agents.some(item => item.id === selected)) selector.value = selected;
  updateRunnerSetupButton();
  root.innerHTML = profiles.map((profile) => {
    const job = profile.job; const auth = job?.events?.find((event) => event.event === 'runner_authorization_required' && event.verificationUrlComplete);
    const runtime = profile.runtime?.running; const connected = Boolean(profile.agentId);
    const created = Date.parse(profile.createdAt || ''); const when = Number.isFinite(created) ? new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' }).format(created) : 'time unknown'; const shortId = String(profile.id || '').slice(-8) || 'unknown';
    return `<article class="runner-profile" data-runner-card="${profile.id}"><div class="connection-line"><span class="connection-pulse ${runtime ? 'online' : ''}"></span><div><strong>${escapeHtml(profile.label)}</strong><small>${escapeHtml(profile.harness)} · ${connected ? 'account linked' : job?.state === 'running' ? 'waiting for setup' : 'setup required'}</small><small>Created ${escapeHtml(when)} · connection ${escapeHtml(shortId)}</small></div><span class="status-badge ${connected ? '' : 'warn'}">${connected ? 'LINKED' : (job?.state || 'NEW').toUpperCase()}</span></div>${auth ? `<a class="authorization-link" href="${escapeHtml(auth.verificationUrlComplete)}" target="_blank" rel="noreferrer">Open iLands approval page <span>↗</span></a><p class="microcopy">Approval expires ${escapeHtml(new Date(auth.expiresAt).toLocaleString())}.</p>` : ''}${job?.error ? `<p class="error-copy">${escapeHtml(job.error)}</p>` : ''}<div class="provider-actions">${connected ? `<button class="secondary-button" data-runner-action="${runtime ? 'stop' : 'start'}" data-runner-id="${profile.id}">${runtime ? 'Stop' : 'Start'}</button>` : ''}<button class="ghost-button icon-action-button" data-runner-action="remove" data-runner-id="${profile.id}" title="Remove this iLands connection" aria-label="Remove ${escapeHtml(profile.label)} connection">Remove</button></div></article>`;
  }).join('') || '<div class="empty-state">No profiles managed by HexiGrid.</div>';
  clearInterval(runnerPoll);
  if (profiles.some((profile) => profile.job?.state === 'running')) runnerPoll = setInterval(async () => {
    try { for (const profile of profiles.filter((item) => item.job?.state === 'running')) await api(`/api/ilands/jobs/${profile.id}`); await refresh(); } catch { /* next poll can retry */ }
  }, 2500);
}

function renderMcpServers() {
  const root = document.querySelector('#mcpServers');
  const servers = state.data?.mcpServers || [];
  if (isStandaloneBrowser()) {
    const sessionOnly = !window.HexiGridAndroidProviderKeys || !window.HexiGridBrowserVault?.phoneProfileScope?.();
    document.querySelector('#mcpBearerToken').placeholder = sessionOnly ? 'Kept until you lock or leave this workspace' : 'Protected by Android Keystore';
  }
  root.innerHTML = servers.map((server) => {
    const tasks = (state.data?.mcpTasks || []).filter((task) => task.serverId === server.id)
      .sort((left, right) => Date.parse(right.updatedAt || '') - Date.parse(left.updatedAt || '')).slice(0, 20);
    return `<article class="mcp-server" data-mcp-server-id="${escapeHtml(server.id)}" tabindex="-1"><div class="connection-line"><span class="connection-pulse ${server.enabled ? 'online' : ''}"></span><div><strong>${escapeHtml(server.name)}</strong><small>${server.transport === 'http' ? 'secure web server' : 'rootless Podman container'} · ${server.tools.length} tools</small></div><span class="status-badge ${server.enabled ? '' : 'warn'}">${server.enabled ? 'ENABLED' : 'DISABLED'}</span></div>${server.transport === 'stdio' ? `<p class="microcopy">Pinned image: ${escapeHtml(server.image)} · workspace: ${escapeHtml(server.workspaceAccess || 'none')}</p>` : ''}${server.lastError ? `<p class="error-copy">${escapeHtml(server.lastError)}</p>` : ''}<div class="tool-chip-grid">${server.tools.map((tool) => `<button class="tool-chip" data-mcp-use="${server.id}" data-mcp-tool="${escapeHtml(tool.name)}" ${server.enabled ? '' : 'disabled'}><strong>${escapeHtml(tool.name)}</strong><small>${escapeHtml(tool.description || 'No description provided')}</small></button>`).join('')}</div>${tasks.length ? `<section class="mcp-background-tasks"><strong>Background tasks</strong>${tasks.slice(0, 20).map((task) => `<div class="mcp-background-task" data-mcp-task-id="${escapeHtml(task.id)}" tabindex="-1"><span><b>${escapeHtml(task.toolName)}</b><small>${escapeHtml(task.status)} · ${escapeHtml(new Date(task.updatedAt).toLocaleString())}</small></span><button class="secondary-button" data-mcp-task-action="check" data-mcp-id="${server.id}" data-mcp-task-id="${task.id}">Check</button>${!['cancel_requested', 'completed', 'failed', 'cancelled'].includes(task.status) ? `<button class="ghost-button" data-mcp-task-action="cancel" data-mcp-id="${server.id}" data-mcp-task-id="${task.id}">Cancel</button>` : ''}</div>`).join('')}</section>` : ''}<div class="provider-actions"><button class="secondary-button" data-mcp-action="test" data-mcp-id="${server.id}">Check & discover tools</button><button class="secondary-button" data-mcp-action="toggle" data-mcp-id="${server.id}" data-mcp-enabled="${!server.enabled}" ${!server.tools.length ? 'disabled' : ''}>${server.enabled ? 'Disable' : 'Enable'}</button><button class="secondary-button" data-mcp-action="credentials" data-mcp-id="${server.id}">Credentials</button><button class="ghost-button" data-mcp-action="remove" data-mcp-id="${server.id}">Remove</button></div></article>`;
  }).join('') || '<div class="empty-state"><strong>No MCP tool servers</strong><p>Add one above; HexiGrid will discover its real tools before it can be enabled.</p></div>';
}

let imageAccount, imageAccountCheck, imageRequest, imageAccountError;
const imageField = id => document.getElementById(id);

function mediaOptionsForForm(includeBlocked = false) {
  return window.HexiGridCreations.creationOptions(imageField('imageKind').value, imageAccount)
    .filter(item => includeBlocked || item.cost === 'plan' || window.HexiGridModelCostPolicy.providerAllowed(state.data.settings.modelPolicy,item.provider));
}

function renderImageForm() {
  if (imageRequest) return;
  if (isStandaloneBrowser()) imageField('imageStorageNote').textContent = 'Creations are saved on this device. The selected provider receives your description and may charge for generation.';
  const kind = imageField('imageKind').value;
  const form = imageField('imageForm');
  const provider = imageField('imageProvider'), model = imageField('imageModel'), size = imageField('imageSize');
  const current = provider.value, selected = model.value;
  const options = mediaOptionsForForm();
  const providers = new Map(options.map(item => [item.provider.id, item]));
  provider.replaceChildren(...Array.from(providers, ([id,item]) => new Option(item.cost === 'plan'
    ? 'Codex CLI · ' + imageAccount.label : providerConnectionLabel(item.provider), id)));
  if (providers.has(current)) provider.value = current;
  else if (providers.size !== 1 || current || provider.dataset.pick === 'yes' || imageAccountCheck) {
    provider.prepend(new Option(options.length ? 'Choose an account' : 'No compatible account', ''));
    provider.value = '';
  }
  provider.dataset.pick = !provider.value && options.length ? 'yes' : '';
  provider.disabled = !options.length;
  const models = options.filter(item => item.provider.id === provider.value);
  model.replaceChildren(...models.map(item => new Option(item.id,item.id)));
  model.disabled = !models.length;
  if (!models.length) model.add(new Option('Choose an account first', ''));
  if (models.some(item => item.id === selected)) model.value = selected;
  const choice = models.find(item => item.id === model.value);
  const generate = form.querySelector('button[type="submit"]');
  generate.disabled = !choice;
  generate.textContent = 'Generate ' + kind;
  imageField('imageSizeField').hidden = kind !== 'image';
  if (kind === 'image') {
    const previous = size.value;
    const sizes = choice ? window.HexiGridCreationRoutes.imageSizes(choice.provider, choice.id) : [];
    const aspect = choice?.route === 'google' || choice?.route === 'xai';
    const preferred = choice?.cost === 'plan';
    if (choice?.route !== 'images') sizes.unshift('');
    imageField('imageSizeLabel').textContent = aspect ? 'Aspect ratio' : preferred ? 'Preferred size' : 'Size';
    size.replaceChildren(...sizes.map(value => new Option(value || 'Automatic',value)));
    if (sizes.includes(previous)) size.value = previous;
    else if (previous && choice) {
      const [w,h] = previous.split(/x|:/).map(Number);
      const equivalent = sizes.find(value => {
        const [width,height] = value.split(/x|:/).map(Number);
        return width * h === height * w;
      });
      if (equivalent && (aspect || previous.includes(':'))) size.value = equivalent;
      else imageField('imageFeedback').textContent = 'That size is unavailable. Check the new size before generating.';
    }
    size.disabled = !choice || sizes.length < 2;
  }
  imageField('imageCost').textContent = !choice ? '' : choice.cost === 'plan'
    ? 'Uses your Codex plan. The final image size can vary.'
    : choice.cost === 'api' ? 'This account may charge for ' + kind + ' generation.' : 'Uses your local service.';
  const status = imageField('imageProviderStatus');
  status.hidden = !!options.length;
  if (!options.length) {
    if (imageAccountCheck && kind === 'image') {
      status.textContent = 'Checking the signed-in Codex account…';
      return;
    }
    const help = window.HexiGridCreations.setupHelp(kind, {
      blocked: mediaOptionsForForm(true).length > 0, standalone: isStandaloneBrowser() || !isHostBrowser(),
      grok: state.data.providers?.some(p => p.baseUrl === 'https://api.x.ai/v1'),
      accountError: imageAccountError
    });
    const links = document.createElement('span');
    links.className = 'creation-setup-links';
    window.HexiGridCreations.renderSetup(links, kind, help);
    status.replaceChildren(help.text + ' ', links);
  }
}

async function checkImageAccount() {
  if (standaloneAndroidIntegrations || isStandaloneBrowser() || imageRequest || imageAccountCheck ||
      !window.HexiGridCreations.nativeImageModels().length) return;
  const check = imageAccountCheck = api('/api/media/codex-account');
  renderImageForm();
  let errorMessage;
  const account = await check.catch(error => { errorMessage = error.message; return null; });
  if (imageAccountCheck !== check) return;
  imageAccountCheck = null;
  imageAccountError = errorMessage;
  imageAccount = account;
  renderImageForm();
}

function resetImageForm() {
  imageAccount = imageAccountCheck = imageAccountError = imageRequest = null;
  const form = imageField('imageForm');
  form.reset();
  delete imageField('imageProvider').dataset.pick;
  for (const field of form.elements) field.disabled = false;
  for (const id of ['imageProvider','imageModel','imageSize','imageFeedback','imageCost']) imageField(id).replaceChildren();
  imageField('imageStop').hidden = true;
}
window.addEventListener('hexigrid:workspace-unlocked', resetImageForm);
window.addEventListener('hexigrid:temporary-workspace-closed', resetImageForm);

function renderMediaLab() {
  window.HexiGridCreations?.render();
  renderImageForm();
  const gallery = document.querySelector('#mediaGallery');
  const recent = (state.data?.media || []).filter(item => ['image','video','music'].includes(item.type) &&
    /^media-[a-z0-9-]+$/.test(item.id) && typeof item.prompt === 'string').slice(0,12);
  gallery.innerHTML = recent.map(item => window.HexiGridCreations.card(item)).join('') ||
    '<div class="empty-state">Your recent creations will appear here.</div>';
  gallery.querySelectorAll('img').forEach(image => image.addEventListener('error', () => {
    const fallback = document.createElement('div');
    fallback.className = 'empty-state';
    fallback.textContent = 'Image unavailable';
    image.replaceWith(fallback);
  }, { once: true }));
}

let hexispaceLinkCache = null;
let hexispaceLinkCacheAt = 0;
let hexispaceLinkLoad = null;
function paintHexiSpaceLinks(links) {
  const root = document.querySelector('#hexispaceLinks'); if (!root) return;
  root.innerHTML = links.length ? links.map((link) => {
    const active = link.status === 'connected';
    const cleanup = Number(link.mailboxCleanupPending) || 0;
    const scopes = Array.isArray(link.scopes) ? link.scopes.map((scope) => ({ messages: 'Agent messages', scheduled_work: 'Paused tasks', mailboxes: 'Mailboxes', emergency_stop: 'Emergency stop', agent_profiles: 'Hexonaut profiles' }[scope] || scope)) : [];
    const details = [link.origin || 'Unknown browser', scopes.length ? scopes.join(' · ') : 'No permissions granted', `Expires ${link.expiresAt ? new Date(link.expiresAt).toLocaleString() : 'unknown'}`, cleanup ? `${cleanup} mailbox credential cleanup${cleanup === 1 ? '' : 's'} pending` : ''].filter(Boolean).map(escapeHtml).join(' · ');
    const label = cleanup ? 'Retry cleanup' : active ? 'Revoke access' : link.status === 'expired' ? 'Clean up' : '';
    return `<article class="runner-profile hexispace-link-row" role="listitem"><div class="connection-line"><span class="connection-dot ${active ? 'connected' : 'disconnected'}"></span><div><strong>${escapeHtml(link.origin || 'HexiSpace browser')}</strong><small>${details}</small></div><span class="status-badge ${active ? '' : 'warn'}">${escapeHtml(link.status || 'unknown')}</span></div>${label ? `<div class="module-actions"><button class="ghost-button" type="button" data-hexispace-link-revoke="${escapeHtml(link.id)}" data-pending-cleanup="${cleanup}">${label}</button></div>` : ''}</article>`;
  }).join('') : '<p class="empty-state">No HexiSpace browsers are connected to this HexiGrid account.</p>';
}

let desktopBridgeTimer = 0;
let desktopBridgeFrameBusy = false;
let desktopBridgeSelection = '';
let desktopBridgeSelectionTouched = false;
let desktopBridgeDraftLinkId = '';
let desktopBridgeDraft = null;
let desktopTranscriptionDraft = null;
let desktopTranscriptionSaveLink = '';
let desktopTranscriptionFeedback = null;
let desktopBridgeActionBusy = false;
let desktopAdminStatus = null;
let desktopVoiceCall = { status: 'idle', ownerMuted: false };
let desktopVoiceTimer = 0;
const tailnetAutoPreference = 'hexigrid.private-tailnet-closed';
let tailnetAutoAttempted = false;
let tailnetBusy = false;
let tailnetChecking = false;

// Host availability is device-local. Sharing an address and enabling an
// agent's autonomy remain separate, explicit owner decisions.
let hostView, hostPending = false, hostReadAt = 0;
function renderDesktopHost() {
  const bridge = window.hexigridHost;
  const panel = document.querySelector('#desktopHostPanel');
  if (!bridge || !panel || !isHostBrowser() || isStandaloneBrowser()) return;
  const control = document.querySelector('#desktopHostEnabled');
  const status = document.querySelector('#desktopHostStatus');
  panel.hidden = false;
  control.checked = hostView?.enabled === true;
  control.disabled = hostPending || typeof hostView?.enabled !== 'boolean';
  const net = state.network?.tailnet;
  const reachable = net?.running && net.online && !net.unverified && !net.conflict && !net.statusUnavailable;
  status.textContent = hostPending ? 'Checking this computer…' : hostView?.error || (control.checked
    ? 'HexiGrid starts at sign-in and asks this computer to stay awake while it runs. ' +
      (reachable ? 'Private link ready. Open this computer from your other device to use its live workspace.'
        : 'Local only. Open the private Tailscale link for access from your other devices.')
    : 'Starts HexiGrid at sign-in and prevents idle sleep while running. Existing schedules and agent permissions stay the same. Keep this computer powered on.');
  async function refresh(next) {
    if (hostPending) return;
    hostPending = true;
    renderDesktopHost();
    try {
      hostView = await (next === undefined ? bridge.status() : bridge.setEnabled(next));
      if (next !== undefined && hostView?.enabled === next) window.dispatchEvent(new Event('hexigrid:host-changed'));
    } catch { hostView = { error: 'Could not check hosting. Reopen Connections to try again.' }; }
    finally { hostReadAt = Date.now(); hostPending = false; renderDesktopHost(); }
  }
  control.onchange = () => { void refresh(control.checked); };
  if (!hostPending && Date.now() - hostReadAt > 30000) void refresh();
}

function renderTailnetLink() {
  if (window.hexigridHost) renderDesktopHost();
  // Network discovery can finish after the first workspace render.
  if (!window.HexiGridGoogle?.native) window.renderWorkspaceComputer?.();
  const tailnet = state.network?.tailnet;
  const badge = document.querySelector('#tailnetLinkBadge');
  const status = document.querySelector('#tailnetLinkStatus');
  const toggle = document.querySelector('#tailnetLinkToggle');
  const copy = document.querySelector('#tailnetLinkCopy');
  const canManage = isHostBrowser() && !isStandaloneBrowser();
  const canOpen = Boolean(tailnet?.online && tailnet.url && !tailnet.conflict && !tailnet.statusUnavailable);
  badge.hidden = !tailnet;
  badge.textContent = tailnet?.running ? 'Private HTTPS' : tailnet?.agentCheckRequired ? 'Agent check pending' : tailnet?.repair ? 'Repair needed' : tailnet?.statusUnavailable || tailnet?.unverified ? 'Check required' : 'Off';
  badge.classList.toggle('warn', !tailnet?.running);
  status.textContent = tailnetBusy ? 'Updating the private link…'
    : tailnetChecking ? 'Checking Tailscale…'
    : !tailnet && window.HexiGridAndroidProviderHttp && isStandaloneBrowser() ? 'To pair an agent directly with this phone, choose Manage paired agents. No PC needed. To open a PC workspace instead, connect both devices to the same Tailscale network and use the PC’s private HTTPS address.'
    : !tailnet && isStandaloneBrowser() ? 'Open Tailscale on the device running HexiGrid to check its private connection. You can use this browser workspace without Tailscale.'
    : tailnet?.running ? `${tailnet.url} · Available on your Tailscale network`
    : tailnet?.available === false ? 'Tailscale isn’t installed on this computer. Install it, sign in, then choose Check Tailscale.'
    : tailnet?.error || (tailnet ? 'The private link is off.' : 'Choose Check Tailscale to read its status.');
  toggle.hidden = !canManage || (!canOpen && !tailnet?.repair);
  toggle.disabled = tailnetBusy || tailnetChecking;
  toggle.textContent = tailnet?.running || tailnet?.unverified ? 'Close private link' : tailnet?.repair ? 'Repair private link' : 'Open private link';
  copy.hidden = !(tailnet?.running || tailnet?.agentCheckRequired) || !tailnet.url;
  document.querySelector('#ilanderInstallTailscale').hidden = !canManage || tailnet?.available !== false;
  document.querySelector('#ilanderContinueSync').hidden = !(tailnet?.running || tailnet?.agentCheckRequired);
  const recheck = document.querySelector('#ilanderRecheckTailscale');
  recheck.hidden = !canManage;
  recheck.disabled = tailnetBusy || tailnetChecking;
  if (canManage && ((state.activeView === 'tailscale' && canOpen) || tailnet?.repair?.owned) && !tailnet.running && !tailnet.unverified
    && !tailnetAutoAttempted && !tailnetBusy && !tailnetChecking && localStorage.getItem(tailnetAutoPreference) !== 'true') {
    tailnetAutoAttempted = true;
    void changeTailnetLink(false);
  }
}
window.renderTailnetLink = renderTailnetLink;

async function checkTailnetLink({ retry = false } = {}) {
  if (!isHostBrowser() || isStandaloneBrowser() || tailnetBusy || tailnetChecking) return;
  if (retry) tailnetAutoAttempted = false;
  const feedback = document.querySelector('#tailnetLinkFeedback');
  feedback.textContent = '';
  tailnetChecking = true;
  renderTailnetLink();
  try {
    const network = await api('/api/network');
    state.network = network;
  } catch (error) {
    feedback.textContent = error.message;
    state.network = { ...state.network, tailnet: null };
  } finally {
    tailnetChecking = false;
    renderTailnetLink();
  }
}

async function changeTailnetLink(close) {
  if (tailnetBusy || tailnetChecking) return;
  tailnetAutoAttempted = true;
  tailnetBusy = true;
  const feedback = document.querySelector('#tailnetLinkFeedback');
  feedback.textContent = '';
  renderTailnetLink();
  try {
    const current = state.network?.tailnet;
    const repair = !close && current?.repair;
    const body = repair ? { repairTarget: repair.oldTarget, repairUrl: current.url } : {};
    if (repair && !repair.owned) {
      if (!await modalRequest({ title: 'Repair private link?', message: 'Only continue if this Tailscale address belongs to HexiGrid. Replace the inactive route from ' + repair.oldTarget + ' with this app at ' + current.target + '? Your paired agents keep the same address.', accept: 'Repair private link' })) return;
      body.approved = true;
    }
    const result = await approvedRequest('/api/network/tailnet', { method: close ? 'DELETE' : 'POST', body: JSON.stringify(body) },
      close ? 'Close HexiGrid’s private Tailscale link?' : repair ? 'Restore this computer’s private HexiGrid route?' : 'Make HexiGrid reachable on your private Tailscale network?');
    state.network = { ...state.network, tailnet: result.tailnet };
    window.dispatchEvent(new Event('hexigrid:private-link-changed'));
    if (close) localStorage.setItem(tailnetAutoPreference, 'true');
    else localStorage.removeItem(tailnetAutoPreference);
  } catch (error) {
    if (error.body?.tailnet) state.network = { ...state.network, tailnet: error.body.tailnet };
    feedback.textContent = error.message === state.network?.tailnet?.error ? '' : error.message;
  } finally {
    tailnetBusy = false;
    renderTailnetLink();
  }
}


function renderDesktopSpeakerState(media = {}) {
  const status = document.querySelector('#desktopBridgeSpeakerStatus');
  const enable = document.querySelector('#desktopBridgeSpeakerEnable');
  const granted = media.speaker === true;
  const blocked = media.speakerPlaybackBlocked === true;
  if (status) status.textContent = granted ? (blocked ? 'Agent audio is waiting for a click to enable playback.' : 'Agent audio will play through this browser session.') : 'Agent speaker output is off.';
  if (enable) { enable.hidden = !blocked; enable.disabled = false; }
}

function renderDesktopBridgePermissionHint() {
  const select = document.querySelector('#desktopBridgeLink');
  const hint = document.querySelector('#desktopBridgePermissionHint');
  if (!select || !hint) return;
  const link = (state.data?.agentLinks || []).find((item) => item.id === select.value);
  const profileButton = document.querySelector('#desktopBridgeEditProfile');
  if (profileButton) { profileButton.disabled = !link?.agentId; profileButton.textContent = link ? `Edit ${linkedAgentName(link, 'agent')} access in profile` : 'Open agent profile access'; }
  if (!link) { hint.textContent = 'The invitation starts with conversation access. Set lasting permissions and the project folder in the agent profile after pairing.'; return; }
  const root = state.data?.settings?.desktopBridge || {};
  const bridge = root.linkId === link.id ? root : root.sessions?.[link.id];
  const name = linkedAgentName(link, 'this agent');
  hint.textContent = bridge?.enabled ? `Sharing with ${name} is on.` : `Sharing with ${name} is off. Permissions stay on the profile; start or stop device sharing here.`;

}

function renderDesktopVoiceCall() {
  const call = desktopVoiceCall || { status: 'idle' };
  const bridge = state.data?.settings?.desktopBridge || {};
  const media = window.HexiGridDesktopMedia?.state?.() || {};
  const live = ['offered', 'ringing', 'active'].includes(call.status);
  const linkPaired = window.HexiGridViewRenderers.currentAgentLinks(state.data).some(link => link.id === bridge.linkId);
  const status = document.querySelector('#desktopVoiceCallStatus');
  const start = document.querySelector('#desktopVoiceCallStart');
  const mute = document.querySelector('#desktopVoiceCallMute');
  const end = document.querySelector('#desktopVoiceCallEnd');
  if (status) status.textContent = call.status === 'offered' ? 'Calling… waiting for the Hexonaut to answer.' : call.status === 'ringing' ? `${call.callerName || 'Your agent'} is calling. Accept or decline in the incoming-call prompt.` : call.status === 'active' ? (call.ownerMuted ? 'Call connected · microphone muted' : 'Call connected · microphone live') : call.status === 'ended' ? `Call ended${call.stopReason ? ` · ${call.stopReason.replaceAll('-', ' ')}` : ''}.` : 'Start sharing with microphone and agent audio to call. Incoming calls ring here; you choose whether to answer.';
  if (start) start.disabled = !bridge.enabled || bridge.linkId !== document.querySelector('#desktopBridgeLink')?.value || !linkPaired || !media.microphone || !media.speaker || live;
  if (mute) { mute.disabled = !live; mute.textContent = call.ownerMuted ? 'Unmute' : 'Mute'; }
  if (end) end.disabled = !live;
}

async function refreshDesktopVoiceCall() {
  if (!state.data?.settings?.desktopBridge?.enabled) { desktopVoiceCall = { status: 'idle', ownerMuted: false }; window.HexiGridIncomingVoiceCall?.update({ request: api, voiceCall: desktopVoiceCall, bridge: state.data?.settings?.desktopBridge || {} }); renderDesktopVoiceCall(); return; }
  try {
    const result = await api('/api/desktop-bridge');
    desktopVoiceCall = result.voiceCall || desktopVoiceCall;
    window.HexiGridIncomingVoiceCall?.update({ request: api, voiceCall: desktopVoiceCall, bridge: result.callBridge || result.bridge || state.data?.settings?.desktopBridge, media: window.HexiGridDesktopMedia?.state?.(), transcripts: result.transcripts || [] });
    renderDesktopVoiceCall();
  } catch { /* Existing bridge feedback reports connectivity failures. */ }
}

async function refreshDesktopBridgeFrame() {
  const bridge = state.data?.settings?.desktopBridge;
  if (!bridge?.enabled || !bridge.viewGranted || desktopBridgeFrameBusy) return;
  desktopBridgeFrameBusy = true;
  try {
    const result = await api('/api/desktop-bridge/frame');
    const frame = document.querySelector('#desktopBridgeFrame');
    const frameState = document.querySelector('#desktopBridgeFrameState');
    if (frame && result.frame?.data) {
      const hasRenderedFrame = !frame.hidden && frame.naturalWidth > 0;
      if (!hasRenderedFrame && frameState) { frameState.textContent = 'Loading screen preview…'; frameState.hidden = false; }
      frame.onload = () => { frame.hidden = false; if (frameState) frameState.hidden = true; };
      frame.onerror = () => {
        frame.hidden = true;
        if (frameState) { frameState.textContent = 'The screen capture could not be displayed. Refresh to try again.'; frameState.hidden = false; }
      };
      frame.src = `data:${result.frame.mimeType || 'image/png'};base64,${result.frame.data}`;
    } else {
      if (frame) { frame.hidden = true; frame.removeAttribute('src'); }
      if (frameState) { frameState.textContent = 'The screen capture is not available yet. Refresh to try again.'; frameState.hidden = false; }
    }
    state.data.settings.desktopBridge = result.bridge; renderDesktopBridge();
  } catch (error) {
    const frame = document.querySelector('#desktopBridgeFrame');
    const frameState = document.querySelector('#desktopBridgeFrameState');
    if (frame) { frame.hidden = true; frame.removeAttribute('src'); }
    if (frameState) { frameState.textContent = 'Screen view unavailable. Refresh to try again.'; frameState.hidden = false; }
    const feedback = document.querySelector('#desktopBridgeFeedback'); if (feedback) feedback.textContent = error.message;
  }
  finally { desktopBridgeFrameBusy = false; }
}
function renderDesktopBridge() {
  if (isStandaloneBrowser()) return;
  const bridgeRoot = state.data?.settings?.desktopBridge || {};
  let bridge = bridgeRoot;
  const select = document.querySelector('#desktopBridgeLink'); if (!select) return;
  const links = window.HexiGridViewRenderers.currentAgentLinks(state.data);
  const mediaLinkId = window.HexiGridDesktopMedia?.sharingLinkId?.() || bridgeRoot.linkId;
  window.HexiGridDesktopMedia?.setSharingAgentName?.(linkedAgentName((state.data.agentLinks || []).find(link => link.id === mediaLinkId), 'Connected agent'));
  const pendingLinkId = select.value;
  select.innerHTML = `<option value="new">＋ Connect another agent</option>${links.map(link => `<option value="${escapeHtml(link.id)}">${escapeHtml(linkedAgentName(link))} · ${escapeHtml(link.identity?.framework || 'Connected agent')}</option>`).join('')}`;
  const selectedLinkId = desktopBridgeSelection || pendingLinkId || bridge.linkId || links[0]?.id || 'new';
  select.value = selectedLinkId === 'new' || !links.length ? 'new' : links.some(link => link.id === selectedLinkId) ? selectedLinkId : links[0].id;
  if (!desktopBridgeSelectionTouched && select.value) desktopBridgeSelection = select.value;
  const removeButton = document.querySelector('#desktopBridgeRemoveLink');
  if (removeButton) {
    const selectedLink = links.find((link) => link.id === select.value);
    removeButton.disabled = !selectedLink;
    removeButton.title = selectedLink ? `Remove ${linkedAgentName(selectedLink, 'selected')} connection` : 'Choose a connection to remove';
    removeButton.setAttribute('aria-label', removeButton.title);
  }
  bridge = bridgeRoot.linkId === select.value ? bridgeRoot : bridgeRoot.sessions?.[select.value] || {};
  renderDesktopBridgePermissionHint();
  const selectedConnection = links.find((link) => link.id === select.value);
  const selectedPaired = Boolean(selectedConnection);
  const inviting = select.value === 'new';
  const sessionFields = document.querySelector('#desktopBridgeSessionScopes');
  if (sessionFields) sessionFields.hidden = inviting;
  if (desktopBridgeDraftLinkId !== select.value) { desktopBridgeDraftLinkId = select.value; desktopBridgeDraft = null; desktopTranscriptionDraft = null; }
  select.disabled = desktopBridgeActionBusy;
  const activeSessionSelected = bridge.enabled && bridge.linkId === select.value;
  const selectedCapabilities = selectedConnection?.capabilities || [];
  const sessionScopes = [
    ['desktopBridgeView', 'desktop-view', 'viewGranted'],
    ['desktopBridgeControl', 'desktop-control', 'controlGranted'],
    ['desktopBridgeCamera', 'camera-view', 'cameraGranted'],
    ['desktopBridgeMicrophone', 'microphone-listen', 'microphoneGranted'],
    ['desktopBridgeSpeaker', 'speaker-output', 'speakerGranted']
  ];
  for (const [id, capability, bridgeField] of sessionScopes) {
    const input = document.querySelector(`#${id}`);
    if (!input) continue;
    const allowed = selectedCapabilities.includes(capability);
    input.checked = allowed && (desktopBridgeDraft ? desktopBridgeDraft[id] === true : activeSessionSelected ? bridge[bridgeField] === true : allowed);
    input.disabled = desktopBridgeActionBusy || !selectedCapabilities.includes(capability);
  }
  const transcription = desktopTranscriptionDraft || selectedConnection?.transcription || { enabled: false, memoryOnly: false, model: 'tiny', language: 'en' };
  const transcriptionEnabled = document.querySelector('#desktopTranscriptionEnabled'); const transcriptionMemoryOnly = document.querySelector('#desktopTranscriptionMemoryOnly'); const transcriptionModel = document.querySelector('#desktopTranscriptionModel'); const transcriptionLanguage = document.querySelector('#desktopTranscriptionLanguage'); const transcriptionSave = document.querySelector('#desktopTranscriptionSave'); const transcriptionStatus = document.querySelector('#desktopTranscriptionStatus');
  if (transcriptionEnabled) { transcriptionEnabled.checked = transcription.enabled === true; transcriptionEnabled.disabled = !selectedConnection; }
  if (transcriptionMemoryOnly) { transcriptionMemoryOnly.checked = transcription.memoryOnly === true; transcriptionMemoryOnly.disabled = !selectedConnection; }
  if (transcriptionModel) { transcriptionModel.value = transcription.model || 'tiny'; transcriptionModel.disabled = !selectedConnection; }
  if (transcriptionLanguage) { const language = transcription.language ?? 'en'; if (transcriptionLanguage.value !== language) transcriptionLanguage.value = language; transcriptionLanguage.disabled = !selectedConnection; }
  if (transcriptionSave) transcriptionSave.disabled = !selectedConnection || Boolean(desktopTranscriptionSaveLink);
  if (transcriptionStatus) transcriptionStatus.textContent = !selectedConnection ? 'Choose a connected Hexonaut.'
    : desktopTranscriptionSaveLink === select.value ? 'Saving speech settings…'
    : desktopTranscriptionFeedback?.linkId === select.value ? desktopTranscriptionFeedback.message
    : transcription.lastError ? `Speech engine: ${transcription.lastError}` : transcription.enabled && transcription.memoryOnly ? 'Memory-only audio is selected. Transcription stays off until an in-memory speech engine is installed.' : transcription.enabled ? `Enabled with ${transcription.model}. Requires active microphone sharing and an installed local engine. Temporary audio is processed locally; this setting is not a successful call test.` : 'Speech to text is off for this Hexonaut.';
  renderDesktopSpeakerState(activeSessionSelected ? window.HexiGridDesktopMedia?.state?.() || {} : {});
  document.querySelector('.bridge-speech-settings').hidden = inviting;
  document.querySelector('.bridge-call-settings').hidden = inviting;
  const bridgeLive = activeSessionSelected && selectedPaired;
  const startButton = document.querySelector('#desktopBridgeForm button[type="submit"]');
  const hasSessionGrant = sessionScopes.some(([, capability]) => selectedCapabilities.includes(capability));
  if (startButton) { startButton.disabled = (!selectedPaired && !inviting) || desktopBridgeActionBusy || (!inviting && !hasSessionGrant); startButton.textContent = inviting ? 'Create invitation' : bridge.enabled ? 'Update sharing' : 'Start sharing'; startButton.title = !inviting && !hasSessionGrant ? 'Grant a device capability from the agent profile first.' : ''; }
  const badge = document.querySelector('#desktopBridgeBadge'); if (badge) { badge.textContent = bridgeLive ? 'Sharing on' : 'Sharing off'; badge.classList.toggle('warn', !bridgeLive); }
  const preview = document.querySelector('#desktopBridgePreview'); if (preview) preview.hidden = !bridgeLive || !bridge.viewGranted;
  const status = document.querySelector('#desktopBridgeStatus'); if (status) status.textContent = bridge.enabled && !activeSessionSelected ? 'Another agent has the current session. Choose Start access to switch to this agent.' : bridgeLive ? (bridge.agentControlActive ? 'Agent control is active' : 'Selected sharing permissions are active') : (bridge.message || 'Computer access is off.');
  for (const id of ['desktopBridgeStop', 'desktopBridgeTakeover', 'desktopBridgeResume']) document.querySelector(`#${id}`).hidden = inviting;
  document.querySelector('#desktopBridgeStop').disabled = !bridge.enabled; document.querySelector('#desktopBridgeTakeover').disabled = !bridgeLive || !bridge.agentControlActive; document.querySelector('#desktopBridgeResume').disabled = !bridgeLive || !bridge.controlGranted || bridge.agentControlActive;
  renderDesktopVoiceCall();
  const previewVisible = state.activeView === 'device-sharing' && !document.hidden && bridgeLive && bridge.viewGranted;
  if (!previewVisible && desktopBridgeTimer) { clearInterval(desktopBridgeTimer); desktopBridgeTimer = 0; }
  if (previewVisible && !desktopBridgeTimer) { desktopBridgeTimer = setInterval(refreshDesktopBridgeFrame, 3000); void refreshDesktopBridgeFrame(); }
  if (desktopVoiceTimer) { clearInterval(desktopVoiceTimer); desktopVoiceTimer = 0; }
  if (bridgeLive) { desktopVoiceTimer = setInterval(refreshDesktopVoiceCall, 2000); void refreshDesktopVoiceCall(); }
}
async function renderHexiSpaceLinks(force = false) {
  if (isStandaloneBrowser()) return;
  const root = document.querySelector('#hexispaceLinks'); if (!root) return;
  if (!force && hexispaceLinkCache && Date.now() - hexispaceLinkCacheAt < 30000) { paintHexiSpaceLinks(hexispaceLinkCache); return; }
  if (hexispaceLinkLoad) return hexispaceLinkLoad;
  root.innerHTML = '<p class="muted">Loading connected browsers…</p>';
  hexispaceLinkLoad = api('/api/hexispace/v1/links').then((result) => {
    hexispaceLinkCache = Array.isArray(result.links) ? result.links : [];
    hexispaceLinkCacheAt = Date.now();
    paintHexiSpaceLinks(hexispaceLinkCache);
    const feedback = document.querySelector('#hexispaceLinksFeedback'); if (feedback) feedback.textContent = '';
  }).catch((error) => {
    const feedback = document.querySelector('#hexispaceLinksFeedback');
    if (feedback) feedback.textContent = error.message || 'Could not load connected browsers.';
    root.innerHTML = '<p class="empty-state">Connected browsers could not be loaded.</p>';
  }).finally(() => { hexispaceLinkLoad = null; });
  return hexispaceLinkLoad;
}

function renderIntegrations() { renderRunnerProfiles(); renderMcpServers(); renderMediaLab(); renderTailnetLink(); renderDesktopBridge(); window.HexiGridAvatarStage?.render(); void loadSessions(); }
window.addEventListener('hexigrid:view-change', ({ detail }) => {
  if (detail.view === 'image-generator') void checkImageAccount();
  if (detail.view === 'tailscale' && detail.previousView !== 'tailscale') void checkTailnetLink();
  if (detail.view === 'ilands-runner') refreshDeviceRunner();
  if (detail.view === 'connected-browsers') void renderHexiSpaceLinks();
  if (detail.previousView === 'device-sharing' && detail.view !== 'device-sharing') renderDesktopBridge();
  if (detail.view === 'device-sharing' && !isStandaloneBrowser()) {
    desktopAdminStatus = null;
    renderDesktopBridge();
    void api('/api/windows-admin/status').then(
      result => { desktopAdminStatus = result; },
      error => { desktopAdminStatus = { error: error.message }; }
    ).finally(renderDesktopBridge);
  }
});
window.addEventListener('focus', () => {
  if (state.activeView === 'tailscale' && !state.network?.tailnet?.online) void checkTailnetLink();
});
window.addEventListener('hexigrid:refresh-ilands-runner', refreshDeviceRunner);
document.addEventListener('visibilitychange', () => { if (state.data) renderDesktopBridge(); });
const renderAllBeforeIntegrations = renderAll;
renderAll = function(options) { renderAllBeforeIntegrations(options); renderIntegrations(); };
const openAgentModalBeforeMemories = openAgentModal;
openAgentModal = function(agentId, options = {}) {
  openAgentModalBeforeMemories(agentId, options);
  renderProfileLinkPermissions(agentId);
  if (options.section === 'permissions') {
    document.querySelector('#agentPermissionsDisclosure').open = true;
    const summary = document.querySelector('#agentPermissionsDisclosure summary');
    summary.focus({ preventScroll: true });
    summary.scrollIntoView({ block: 'start' });
  }
  return loadAgentMemoryProfile(agentId, {
    focusProposalId: options.focusMemoryProposalId || '',
    focusEntityId: options.focusMemoryEntityId || ''
  });
};

function renderProfileLinkPermissions(agentId) {
  const panel = document.querySelector('#agentPermissionsDisclosure');
  const root = document.querySelector('#agentProfilePermissions');
  const profile = (state.data?.agents || []).find(item => item.id === agentId);
  const links = (state.data?.agentLinks || []).filter(item => item.agentId === agentId && item.authorizationStatus === 'connected');
  const link = links[0] || null;
  panel.hidden = false;
  panel.open = false;
  if (globalThis.window?.HexiGridAndroidProviderHttp && isStandaloneBrowser()) {
    root.dataset.agentId = agentId || '';
    delete root.dataset.phonePermissionsLoading;
    if (agentId) void loadPhoneLinkPermissions(root, agentId);
    else renderPhoneLinkPermissions(root, agentId, []);
    return;
  }
  if (state.data?.bridge?.standaloneBrowser) {
    root.textContent = 'This browser can use a saved profile. Manage Agent Link permissions on the computer or phone where the agent is paired.';
    return;
  }
  const grants = profile?.grantedCapabilities || link?.grantedCapabilities || link?.capabilities || [];
  const selfManagementEnabled = profile?.selfManagementEnabled ?? link?.selfManagementEnabled ?? false;
  const missing = captureProfilePermissions(root, grants, selfManagementEnabled, links);
  const checkbox = field => `<label class="checkbox-control"><input type="checkbox" data-profile-grant="${escapeHtml(field[2])}" data-profile-grant-key="${escapeHtml(field[1])}" ${grants.includes(field[2]) ? 'checked' : ''}><span>${escapeHtml(field[3])}</span></label>`;
  const sections = profilePermissionGroups.map(group => {
    const fields = desktopLinkPermissionFields.filter(([, key]) => group.keys.includes(key));
    return `<div class="profile-permission-group"><label class="checkbox-control"><input type="checkbox" data-profile-permission-group="${group.id}"><span>${group.label}</span></label><details><summary>Choose individually</summary><fieldset class="bridge-permission-grid"><legend>${group.label}</legend>${fields.map(checkbox).join('')}</fieldset></details></div>`;
  }).join('');
  const adminField = desktopLinkPermissionFields.find(([, , capability]) => capability === 'windows-admin-tasks');
  const adminAvailable = Boolean(desktopAdminStatus?.tasks?.length);
  const adminCheckbox = checkbox(adminField).replace('<input type="checkbox"', `<input type="checkbox" ${adminAvailable ? '' : 'disabled'}`);
  root.innerHTML = `<p class="help">${agentId ? 'Choose Save permissions to apply the checked permissions to paired Links. Paused access stays paused. Saving the profile also saves permission edits.' : 'Permissions are saved when you create the profile.'}<span data-profile-missing-grants>${escapeHtml(missing)}</span></p>
    <label class="checkbox-control profile-permission-all"><input type="checkbox" data-profile-grant-all><span>All standard capabilities</span></label>
    <p class="help">Includes project, team, device and host actions. Work mode and approvals still apply. Windows Admin is separate.</p>
    ${sections}
    <details class="profile-permission-group"><summary>Admin</summary><fieldset class="bridge-permission-grid"><legend>Admin</legend>${adminCheckbox}</fieldset><p class="help">${adminAvailable ? `Runs only owner-configured tasks: ${escapeHtml(desktopAdminStatus.tasks.join(', '))}.` : 'Available after the host has approved tasks.'}</p></details>
    <label class="checkbox-control"><input type="checkbox" data-profile-self-manage ${selfManagementEnabled ? 'checked' : ''}><span>Let this agent manage its approved access</span></label>
    <button type="button" class="secondary-button" data-save-profile-permissions ${agentId ? '' : 'disabled'}>Save permissions</button><p role="status" data-profile-permission-status></p>`;
  root.dataset.agentId = agentId || '';
  syncProfilePermissionGroups(root);
}

function captureProfilePermissions(root, grants, selfManagementEnabled, links) {
  const linkGrants = Object.fromEntries(links.map(link => [link.id, link.grantedCapabilities || link.capabilities || []]));
  root.dataset.expectedPermissions = JSON.stringify({ grants, selfManagementEnabled, linkGrants });
  const missing = grants.filter(grant => links.some(link =>
    (link.purpose !== 'profile-return' || grant === 'own-profile-sync') && !linkGrants[link.id].includes(grant)));
  if (!missing.length) return '';
  const labels = missing.map(linkPermissionLabel);
  return ` Missing from one or more paired Links — ${labels.join(', ')}.`;
}

function linkPermissionLabel(grant) {
  return desktopLinkPermissionFields.find(field => field[2] === grant)?.[3] || grant;
}

let phonePermissionsRequest = 0;

async function loadPhoneLinkPermissions(root, agentId, { stale = false } = {}) {
  if (state.editingAgentId !== agentId || root.dataset.agentId !== agentId || root.dataset.phonePermissionsLoading === 'true') return;
  const request = ++phonePermissionsRequest;
  const current = () => request === phonePermissionsRequest && state.editingAgentId === agentId && root.dataset.agentId === agentId;
  const restoreFocus = stale || root.contains(document.activeElement);
  root.dataset.phonePermissionsLoading = 'true';
  root.innerHTML = '<p role="status">Loading permissions saved on this phone…</p>';
  try {
    const { connections } = await api('/api/agent-links?messages=0', { reportConnectivity: false });
    if (!current()) return;
    if (!Array.isArray(connections)) throw new Error('The phone did not return its connections.');
    state.data.agentLinks = connections;
    renderPhoneLinkPermissions(root, agentId, connections);
    if (typeof refreshPhoneConnectionLabel === 'function') refreshPhoneConnectionLabel(agentId);
    if (stale) root.querySelector('[data-phone-permissions-status]').textContent = 'Permissions changed. Review the current grants before saving again.';
  } catch (error) {
    if (!current()) return;
    root.innerHTML = `<p role="status">${escapeHtml(error.message || 'Phone permissions could not be loaded.')}</p>
      <button type="button" class="secondary-button" data-retry-phone-link-permissions>Retry loading permissions</button>`;
  } finally {
    if (current()) {
      delete root.dataset.phonePermissionsLoading;
      if (restoreFocus) {
        const target = root.querySelector('[data-retry-phone-link-permissions],[data-phone-permissions-status]');
        if (target) target.focus({ preventScroll: true });
      }
    }
  }
}

function renderPhoneLinkPermissions(root, agentId, connections) {
  const links = connections.filter(link => link.agentId === agentId && link.authorizationStatus === 'connected');
  root.innerHTML = '<p class="help">Manage what each paired Link can use on this phone.</p><p data-phone-permissions-status role="status" tabindex="-1"></p>' + (links.map(link => {
    const permissions = link.capabilities || [];
    const checkbox = (capability, label) => `<label class="checkbox-control"><input type="checkbox" value="${capability}" ${permissions.includes(capability) ? 'checked' : ''}><span>${label}</span></label>`;
    return `<fieldset class="profile-permission-group" data-phone-link-permissions="${escapeHtml(link.id)}" data-current="${escapeHtml(JSON.stringify(permissions))}">
      <legend>${escapeHtml(link.identity?.name || 'Paired agent')}</legend>
      ${link.purpose === 'profile-return' ? '' : checkbox('messages', 'Chat messages') + checkbox('status', 'Heartbeat status')}
      ${checkbox('own-profile-sync', 'Keep its own profile, knowledge and files current')}
      <button type="button" class="secondary-button" data-save-phone-link-permissions>Save permissions</button>
      <p role="status">${link.permissionReceipt ? `Permissions last saved ${escapeHtml(new Date(link.permissionReceipt.at).toLocaleString())}.` : ''}</p>
    </fieldset>`;
  }).join('') || '<p class="help">Pair an Agent Link to manage its access on this phone.</p>');
}

function syncProfilePermissionGroups(root) {
  const standard = [...root.querySelectorAll('[data-profile-grant]')].filter(input => input.dataset.profileGrant !== 'windows-admin-tasks');
  const all = root.querySelector('[data-profile-grant-all]');
  if (all) { all.checked = standard.length > 0 && standard.every(input => input.checked); all.indeterminate = !all.checked && standard.some(input => input.checked); }
  for (const group of profilePermissionGroups) {
    const input = root.querySelector(`[data-profile-permission-group="${group.id}"]`);
    const members = [...root.querySelectorAll('[data-profile-grant-key]')].filter(item => group.keys.includes(item.dataset.profileGrantKey));
    if (input) { input.checked = members.length > 0 && members.every(item => item.checked); input.indeterminate = !input.checked && members.some(item => item.checked); }
  }
}

document.querySelector('#agentProfilePermissions').addEventListener('change', event => {
  const root = event.currentTarget;
  const group = event.target.closest('[data-profile-permission-group]');
  if (group) {
    const keys = profilePermissionGroups.find(item => item.id === group.dataset.profilePermissionGroup)?.keys || [];
    for (const input of root.querySelectorAll('[data-profile-grant-key]')) if (keys.includes(input.dataset.profileGrantKey)) input.checked = group.checked;
  }
  if (event.target.matches('[data-profile-grant-all]')) {
    for (const input of root.querySelectorAll('[data-profile-grant]')) if (input.dataset.profileGrant !== 'windows-admin-tasks') input.checked = event.target.checked;
  }
  if (event.target.matches('[data-profile-grant]')) {
    if (event.target.dataset.profileGrant === 'desktop-control' && event.target.checked) root.querySelector('[data-profile-grant="desktop-view"]').checked = true;
    if (event.target.dataset.profileGrant === 'desktop-view' && !event.target.checked) root.querySelector('[data-profile-grant="desktop-control"]').checked = false;
  }
  syncProfilePermissionGroups(root);
});

document.querySelector('#agentProfilePermissions').addEventListener('click', async event => {
  const root = event.currentTarget;
  if (event.target.closest('[data-retry-phone-link-permissions]')) {
    await loadPhoneLinkPermissions(root, root.dataset.agentId);
    return;
  }
  const phoneButton = event.target.closest('[data-save-phone-link-permissions]');
  if (phoneButton) {
    const form = phoneButton.closest('[data-phone-link-permissions]');
    const status = form.querySelector('[role="status"]');
    const agentId = root.dataset.agentId;
    if (form.disabled || state.editingAgentId !== agentId || state.savingAgentProfile || state.savingAgentPermissions) return;
    const expectedCapabilities = JSON.parse(form.dataset.current);
    const capabilities = [...form.querySelectorAll('input:checked')].map(input => input.value);
    form.disabled = true;
    state.savingAgentPermissions = true;
    status.textContent = 'Saving permissions…';
    try {
      const result = await approvedRequest(`/api/agent-links/${encodeURIComponent(form.dataset.phoneLinkPermissions)}/permissions`, {
        method: 'PATCH', body: JSON.stringify({ agentId, capabilities, expectedCapabilities }),
      }, `Apply these permissions to ${form.querySelector('legend').textContent}?`);
      form.dataset.current = JSON.stringify(result.connection.capabilities);
      state.data.agentLinks = state.data.agentLinks.map(item => item.id === result.connection.id ? result.connection : item);
      if (typeof refreshPhoneConnectionLabel === 'function') refreshPhoneConnectionLabel(agentId);
      status.textContent = 'Permissions saved.';
      window.dispatchEvent(new CustomEvent('hexigrid:agent-link-updated'));
    } catch (error) {
      if (error.status === 409 && !error.body?.approvalRequired && state.editingAgentId === agentId) {
        await loadPhoneLinkPermissions(root, agentId, { stale: true });
      } else status.textContent = error.message;
    } finally {
      form.disabled = false;
      state.savingAgentPermissions = false;
    }
    return;
  }
  const button = event.target.closest('[data-save-profile-permissions]');
  if (!button || state.savingAgentProfile || state.savingAgentPermissions) return;
  const status = root.querySelector('[data-profile-permission-status]');
  const profile = (state.data.agents || []).find(item => item.id === root.dataset.agentId);
  if (!profile) { status.textContent = 'Save the agent profile first.'; return; }
  state.savingAgentPermissions = true;
  const profileSave = document.querySelector('#agentProfileSave');
  button.disabled = true;
  profileSave.disabled = true;
  try { await saveProfilePermissionSelections(profile); }
  catch (error) { status.textContent = error.message; }
  finally {
    state.savingAgentPermissions = false;
    button.disabled = false;
    profileSave.disabled = false;
  }
});

async function saveProfilePermissionSelections(profile, { onlyIfChanged = false } = {}) {
  const root = document.querySelector('#agentProfilePermissions');
  const selfManagement = root.querySelector('[data-profile-self-manage]');
  // Standalone Android uses its own signed Link permission form.
  if (!selfManagement) return true;
  const inputs = [...root.querySelectorAll('[data-profile-grant]'), selfManagement];
  const selections = inputs.map(input => ({ input, checked: input.checked }));
  if (onlyIfChanged && !selections.some(({ input, checked }) => checked !== input.defaultChecked)) return true;
  const status = root.querySelector('[data-profile-permission-status]');
  const expectedPermissions = JSON.parse(root.dataset.expectedPermissions);
  const previous = expectedPermissions.grants;
  const selected = new Set(previous);
  for (const { input, checked } of selections) {
    const grant = input.dataset.profileGrant;
    if (!grant || checked === input.defaultChecked) continue;
    if (checked) selected.add(grant);
    else selected.delete(grant);
    if (grant === 'desktop-control') {
      if (checked) selected.add('desktop-type');
      else selected.delete('desktop-type');
    }
  }
  if (selected.has('desktop-control') && !selected.has('desktop-view')) throw new Error('Mouse and keyboard access also needs screen view.');
  const capabilities = [...selected];
  const addingAdmin = capabilities.includes('windows-admin-tasks') && !previous.includes('windows-admin-tasks');
  if (addingAdmin && !desktopAdminStatus?.tasks?.length) {
    throw new Error('Admin needs at least one host-approved task.');
  }
  const selfManagementEnabled = selfManagement.checked;
  const editable = [...root.querySelectorAll('input:enabled')];
  for (const input of editable) input.disabled = true;
  try {
    if (addingAdmin && !await userConfirm('Grant Admin access?', 'This allows the agent to run only Windows tasks configured by the owner.', 'Grant Admin', true)) return false;
    status.textContent = 'Saving permissions…';
    const result = await approvedRequest(`/api/agents/${encodeURIComponent(profile.id)}/permissions`, {
      method: 'PATCH', body: JSON.stringify({ capabilities, selfManagementEnabled, expectedPermissions, approved: true, adminWarningAccepted: addingAdmin })
    }, `Save permissions for ${agentListLabel(profile)}?`);
    if (result.agent) {
      const index = state.data.agents.findIndex(item => item.id === result.agent.id);
      if (index >= 0) state.data.agents[index] = result.agent;
    }
    if (Array.isArray(result.connections)) state.data.agentLinks = state.data.agentLinks.map(item => result.connections.find(connection => connection.id === item.id) || item);
    for (const { input, checked } of selections) input.defaultChecked = checked;
    const missing = captureProfilePermissions(root, capabilities, selfManagementEnabled, result.connections || []);
    root.querySelector('[data-profile-missing-grants]').textContent = missing;
    renderAll();
    if (state.editingAgentId === profile.id) status.textContent = 'Permissions saved.';
    return true;
  } catch (error) {
    status.textContent = error.message;
    throw error;
  } finally {
    for (const input of editable) input.disabled = false;
  }
}

function syncMcpTransportFields() {
  const transport = document.querySelector('#mcpTransport').value;
  const local = transport === 'stdio';
  document.querySelector('#mcpStdioFields').classList.toggle('hidden', !local);
  document.querySelector('#mcpLocalCredentials').classList.toggle('hidden', !local);
  document.querySelector('#mcpHttpFields').classList.toggle('hidden', local);
  document.querySelector('#mcpImage').required = local;
  document.querySelector('#mcpUrl').required = !local;
  document.querySelector('#mcpUrl').disabled = local;
}
document.querySelector('#mcpTransport').addEventListener('change', syncMcpTransportFields);
syncMcpTransportFields();
document.querySelector('#imageProvider').addEventListener('change', renderImageForm);
imageField('imageModel').addEventListener('change', renderImageForm);
imageField('imageKind').addEventListener('change', renderImageForm);
document.querySelector('#desktopBridgeEditProfile').addEventListener('click', () => {
  const link = (state.data.agentLinks || []).find(item => item.id === document.querySelector('#desktopBridgeLink').value);
  if (link?.agentId) openAgentModal(link.agentId, { section: 'permissions' });
});
document.querySelector('#desktopBridgeForm').addEventListener('submit', async (event) => {
  event.preventDefault(); if (desktopBridgeActionBusy) return;
  if (document.querySelector('#desktopBridgeLink').value === 'new') { await createDesktopLinkInvitation(event); return; }
  desktopBridgeActionBusy = true; renderDesktopBridge();
  const feedback = document.querySelector('#desktopBridgeFeedback'); const button = event.currentTarget.querySelector('button[type="submit"]'); button.disabled = true; feedback.textContent = 'Starting access…';
  try {
    const select = document.querySelector('#desktopBridgeLink');
    const viewGranted = document.querySelector('#desktopBridgeView').checked;
    const controlGranted = document.querySelector('#desktopBridgeControl').checked;
    const cameraGranted = document.querySelector('#desktopBridgeCamera').checked;
    const microphoneGranted = document.querySelector('#desktopBridgeMicrophone').checked;
    const speakerGranted = document.querySelector('#desktopBridgeSpeaker').checked;
    if (!select.value) throw new Error('Choose the exact connected Hexonaut link before starting computer access.');
    if (![viewGranted, cameraGranted, microphoneGranted, speakerGranted].some(Boolean)) throw new Error('Select a device capability for this sharing session. Change the agent’s lasting access in its profile.');
    const selectedConnection = (state.data.agentLinks || []).find(link => link.id === select.value && link.status === 'connected');
    if (!selectedConnection) throw new Error('Choose an active connection before starting computer access.');
    const capabilities = new Set(selectedConnection.capabilities || []);
    const requested = [
      [viewGranted, 'desktop-view', 'Screen view'],
      [controlGranted, 'desktop-control', 'Mouse and keyboard control'],
      [cameraGranted, 'camera-view', 'Camera'],
      [microphoneGranted, 'microphone-listen', 'Microphone'],
      [speakerGranted, 'speaker-output', 'Speaker output']
    ];
    const missingGrant = requested.find(([enabled, capability]) => enabled && !capabilities.has(capability));
    if (missingGrant) throw new Error(`Grant ${missingGrant[2]} on the agent profile first.`);
    if (controlGranted && !viewGranted) throw new Error('Mouse and keyboard control needs screen view in this session.');
    const result = await approvedRequest('/api/desktop-bridge/start', { method: 'POST', body: JSON.stringify({ linkId: select.value, viewGranted, controlGranted, textGranted: controlGranted && capabilities.has('desktop-type'), cameraGranted, microphoneGranted, speakerGranted, approved: true }) }, 'Start sharing for this agent with these permissions?');
    state.data.settings.desktopBridge = result.bridge;
    desktopBridgeDraft = null;
    desktopBridgeSelection = result.bridge.linkId; desktopBridgeSelectionTouched = false;
    const media = await window.HexiGridDesktopMedia.start({ camera: cameraGranted, microphone: microphoneGranted, speaker: speakerGranted, linkId: result.bridge.linkId, agentName: linkedAgentName((state.data.agentLinks || []).find(link => link.id === result.bridge.linkId)), request: api });
    renderDesktopBridge();
    feedback.textContent = media.failures.length ? `Computer access is on. ${media.failures.join(' ')}` : 'Computer access is on.';
  }
  catch (error) { feedback.textContent = error.message; }
  finally { desktopBridgeActionBusy = false; renderDesktopBridge(); }
});
document.querySelector('#tailnetLinkToggle').addEventListener('click', () => {
  void changeTailnetLink(Boolean(state.network?.tailnet?.running || state.network?.tailnet?.unverified));
});
document.querySelector('#tailnetLinkCopy').addEventListener('click', async () => {
  const url = state.network?.tailnet?.url; if (!url) return;
  try { await navigator.clipboard.writeText(url); document.querySelector('#tailnetLinkFeedback').textContent = 'Private Tailnet address copied.'; }
  catch { await modalRequest({ title: 'Private Tailnet address', message: url, accept: 'Done' }); }
});
async function createDesktopLinkInvitation(event) {
  event.preventDefault();
  await inviteDesktopAgent(event.currentTarget.querySelector('button[type="submit"]'), document.querySelector('#desktopBridgeFeedback'));
}
let pendingPairingProvider = 'ilands';
async function inviteDesktopAgent(button, feedback, provider, thisPC = false, dotRelay = false, retryChoices) {
  if (desktopBridgeActionBusy) return;
  if (!dotRelay && !thisPC && isHostBrowser() && !isStandaloneBrowser() && !state.network?.tailnet?.running && !state.network?.tailnet?.agentCheckRequired) {
    window.HexiGridOpenIlanderSync(provider || 'generic');
    return;
  }
  desktopBridgeActionBusy = true; renderDesktopBridge();
  button.disabled = true; feedback.textContent = dotRelay ? 'Checking Gmail senders…' : thisPC ? 'Creating a Dot invitation for this PC…' : 'Creating a private tailnet invitation…';
  try {
    let agentId = '', allowPrivateFile = false, dotGmail;
    const pendingDots = (state.data?.agentLinks || []).filter(l=>dotRelay && l.dotRelay && l.authorizationStatus==='connected' && !l.lastHeartbeatAt);
    if (dotRelay && retryChoices) {
      ({ agentId, allowPrivateFile, dotGmail } = retryChoices);
      if (pendingDots.find(link => link.agentId === agentId)?.id !== retryChoices.pendingId ||
          (agentId && !state.data.agents.some(profile => profile.id === agentId))) {
        throw Error('The Dot profile changed. Choose Connect a Dot over HTTPS again.');
      }
    } else if (provider) {
      const paired = new Set((state.data?.agentLinks || []).filter(link =>
        (link.authorizationStatus || link.status) === 'connected' && link.purpose !== 'profile-return').map(link => link.agentId));
      const profiles = (state.data?.agents || []).filter(profile => !paired.has(profile.id) || pendingDots.some(l=>l.agentId===profile.id));
      if (profiles.length || dotRelay) {
        const setup = dotRelay ? await api('/api/chat-email?dotSetup=1') : null;
        const accounts = setup?.accounts || [];
        const sender = accounts.find(item => item.account === feedback.dataset?.dotSender) || accounts[0];
        const wakeFields = setup?.available ? [
          sender ? {label:'Send wake notices from',value:sender.account,options:accounts.map(a=>({value:a.account,label:a.sender}))}
            : {type:'email',label:'Gmail sending address (optional)',maxLength:254,description:'For automatic replies, fill in both email fields. Google will ask you to allow sending email.'},
          {type:'email',label:'Gmail inbox connected to this Dot (optional)',maxLength:254,
            description:'Enter the address connected in ChatGPT → Plugins → Gmail to enable automatic replies. This Dot gets a unique watch. Email carries an encrypted relay address, never your chat.'}
        ] : [];
        const invitationForm = {
          title: dotRelay ? 'Connect a Dot over HTTPS' : 'Choose a HexiGrid profile',
          message: dotRelay ? 'This invitation asks your Dot to copy its profile, picture, memories, rules, goals, skills, projects, files and media to this PC. Keep HexiGrid open. The HTTPS address from srv.us stays the same across restarts. The service sees connection metadata. Link content stays encrypted.' +
            (setup.available ? '' : ' Gmail is unavailable on this PC. You can still pair now and set up automatic replies later.') : provider === 'ilands'
              ? 'For a new iLander, keep “Create a profile when the agent pairs”. Only select a saved profile if it belongs to this exact agent.' : '',
          accept: 'Create invitation',
          fields: [{ label: 'Agent profile', options: [{ value: '', label: 'Create a profile when the agent pairs' },
            ...profiles.map(profile => ({ value: profile.id, label: (pendingDots.some(l=>l.agentId===profile.id) ? 'Finish setup · ' : '') + agentListLabel(profile) }))] }, ...(dotRelay ? [{type:'checkbox',label:'Allow this Dot to save its credential in an owner-only file if no vault is available.',description:'Processes in its account can read it. A workspace reset can remove it.'}] : []), ...wakeFields]
        };
        for (;;) {
          const selected = await modalRequest(invitationForm);
          if (!selected) { feedback.textContent = ''; return; }
          [agentId, allowPrivateFile] = selected;
          if (!dotRelay || !wakeFields.length) break;
          try { dotGmail = window.hexigridDotMail.dotInviteMail(accounts, selected[2], selected[3]); }
          catch (error) {
            invitationForm.message = error.message;
            invitationForm.fields.forEach((field,index) => {field.value = selected[index];});
            continue;
          }
          if (dotGmail?.email) {
            const selectedSender = await window.hexigridDotMail.connectBeforePairing(button,feedback,dotGmail.email);
            if (!selectedSender) return;
            dotGmail = {account:selectedSender.account, sender:selectedSender.sender, recipient:dotGmail.recipient};
          }
          break;
        }
      }
    }
    const capabilities = ['messages', 'status', 'receipts', 'identity', 'cognition', 'token-metering', 'own-profile-sync'];
    const pendingDot = pendingDots.find(l=>l.agentId===agentId);
    const createInvite = () => approvedRequest('/api/agent-links/invites', { method: 'POST', body: JSON.stringify({ capabilities, approved: true, ...(provider && { provider }), ...(dotRelay && {dotRelay,allowPrivateFile,dotGmail}), ...(thisPC && { thisPC }), ...(pendingDot ? {agentId,replaceFromLinkId:pendingDot.id} : agentId && { agentId, requireUnpairedProfile: true }) }) }, dotRelay ? 'Start the HTTPS relay through srv.us for this Dot? The desktop stays private.' : thisPC ? 'Invite this Dot to chat and update its own HexiGrid profile on this PC?' : 'Invite an agent to chat and update its own HexiGrid profile over your private tailnet?');
    if (dotRelay) feedback.textContent = 'Checking your Dot’s HTTPS connection…';
    let result;
    if (dotRelay) {
      const stillHere = () => button.isConnected && feedback.isConnected && state.data &&
        (!agentId || state.data.agents.some(profile => profile.id === agentId));
      try { result = await window.hexigridDotRelayRequest(createInvite, stillHere, feedback); }
      catch (error) {
        if (error.status !== 503 || error.body?.code !== 'DOT_RELAY_UNAVAILABLE' || !stillHere()) throw error;
        feedback.textContent = error.message + ' Your choices stay here until you leave this page.';
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'secondary-button';
        retry.textContent = 'Retry with these choices';
        retry.onclick = () => {
          if (!retry.isConnected || !stillHere() || desktopBridgeActionBusy) return;
          void inviteDesktopAgent(button, feedback, provider, thisPC, dotRelay, {agentId, allowPrivateFile, dotGmail, pendingId:pendingDot?.id});
        };
        feedback.append(' ',retry);
        return;
      }
    } else result = await createInvite();
    const instructions = result.agentPrompt;
    if (!instructions) throw new Error('Connection instructions were not returned. Try again before sharing the invitation.');
    if (provider === 'ilands' && (!result.invitationUrl || !instructions.endsWith('\n' + result.invitationUrl) ||
        !/\/agent-link\/connect\?invite=[\w-]+#secret=[\w-]+$/.test(result.invitationUrl))) {
      throw new Error('The invitation is incomplete. Nothing was copied. Choose Pair Link again to get the full message.');
    }
    const copied = await copyPlainText(instructions).catch(() => false);
    feedback.textContent = copied ? 'Connection instructions copied. Give them to your agent. It pairs once and reuses its saved connection afterward.' : 'Copy the connection instructions from the dialog.';
    if (dotRelay) {
      let message = result.ownerInstructions;
      while (true) {
        const answer = await modalRequest({title:result.setupTitle, message, accept:'Approve this Dot', fields:[
          {label:'Connection instructions',value:instructions,multiline:true,readonly:true,rows:6},
          {label:'Code from your Dot',required:true,maxLength:16}
        ]});
        if (!answer) { feedback.textContent = 'Approval cancelled.'; return; }
        try {
          await api('/api/network/dot-relay/approve',{method:'POST',body:JSON.stringify({id:result.invite.id,code:answer[1].trim(),approved:true})});
          feedback.textContent = dotGmail ? 'Code approved. Wait for your Dot to confirm the Gmail watch and replies here. Choose Message Dot, send a question and look for Signed Link on the answer.' : 'Approved. When your Dot confirms pairing, choose Automatic replies beside its name to set up wake.';
          return;
        } catch(error) { if (error.status !== 409 && !error.message.includes('Check the code')) throw error; message = error.message; }
      }
    }
    const native = provider === 'ilands';
    await modalRequest({
      title: native ? (copied ? 'Full iLands invitation copied' : 'Copy your full iLands invitation') : result.setupTitle || 'Give this to your agent',
      message: result.ownerInstructions || 'Paste the instructions into your agent’s private chat. If it sends a Tailscale sign-in link and device name, approve that device with your HexiGrid host’s Tailscale account and reply in the same chat. The invitation expires in 24 hours.',
      accept: 'Done', fields: [{ label: native ? 'Private instructions and invitation' : 'Connection instructions', value: instructions,
        multiline: true, readonly: true, rows: 10, ...(native && { copyLabel: 'Copy full invitation' }) }]
    });
  } catch (error) {
    if (error.body?.code === 'AGENT_LINK_TAILNET_NOT_READY' && isHostBrowser() && !isStandaloneBrowser()) {
      window.HexiGridOpenIlanderSync(provider || 'generic');
      document.querySelector('#tailnetLinkFeedback').textContent = error.message;
    } else {
      feedback.textContent = error.message;
    }
  }
  finally { desktopBridgeActionBusy = false; button.disabled = false; renderDesktopBridge(); }
}
async function desktopBridgeOwnerAction(path, message) {
  const feedback = document.querySelector('#desktopBridgeFeedback');
  const linkId = document.querySelector('#desktopBridgeLink').value;
  try { const result = await api(path, { method: 'POST', body: JSON.stringify({ linkId, approved: true }) }); if ((path.endsWith('/stop') || path.endsWith('/takeover')) && state.data.settings.desktopBridge?.linkId === linkId) await window.HexiGridDesktopMedia?.stop?.('all', false); state.data.settings.desktopBridge = result.bridge; renderDesktopBridge(); feedback.textContent = message; }
  catch (error) { feedback.textContent = error.message; }
}
document.querySelector('#desktopBridgeStop').addEventListener('click', () => { void desktopBridgeOwnerAction('/api/desktop-bridge/stop', 'Computer access stopped.'); });
document.querySelector('#desktopBridgeTakeover').addEventListener('click', () => { void desktopBridgeOwnerAction('/api/desktop-bridge/takeover', 'You have control. Agent input is paused.'); });
document.querySelector('#desktopBridgeResume').addEventListener('click', () => { void desktopBridgeOwnerAction('/api/desktop-bridge/resume', 'Agent control resumed.'); });
document.querySelector('#desktopVoiceCallStart').addEventListener('click', async () => {
  const feedback = document.querySelector('#desktopBridgeFeedback');
  try {
    const result = await api('/api/desktop-bridge/voice-call/start', { method: 'POST', body: JSON.stringify({ approved: true }) });
    desktopVoiceCall = result.voiceCall; renderDesktopVoiceCall();
    feedback.textContent = 'Voice call started. Waiting for the Hexonaut to answer.';
  } catch (error) { feedback.textContent = error.message; }
});
document.querySelector('#desktopVoiceCallMute').addEventListener('click', async () => {
  const muted = desktopVoiceCall.ownerMuted !== true; const feedback = document.querySelector('#desktopBridgeFeedback');
  try {
    const result = await api('/api/desktop-bridge/voice-call/mute', { method: 'POST', body: JSON.stringify({ muted }) });
    desktopVoiceCall = result.voiceCall; window.HexiGridDesktopMedia?.setMicrophoneMuted?.(muted); window.HexiGridDesktopMedia?.setVoicePlaybackMuted?.(muted); renderDesktopVoiceCall();
    feedback.textContent = muted ? 'Call audio muted.' : 'Call audio resumed.';
  } catch (error) { feedback.textContent = error.message; }
});
document.querySelector('#desktopVoiceCallEnd').addEventListener('click', async () => {
  const feedback = document.querySelector('#desktopBridgeFeedback');
  try {
    const result = await api('/api/desktop-bridge/voice-call/end', { method: 'POST', body: JSON.stringify({}) });
    desktopVoiceCall = result.voiceCall;
    await window.HexiGridDesktopMedia?.stop?.('microphone', false); await window.HexiGridDesktopMedia?.stop?.('speaker', false);
    renderDesktopBridge();
    feedback.textContent = 'Voice call ended.';
  } catch (error) { feedback.textContent = error.message; }
});
document.querySelector('#desktopBridgeRefresh').addEventListener('click', () => { void refreshDesktopBridgeFrame(); });
document.querySelector('#desktopBridgeStatusRefresh').addEventListener('click', async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  try { await refresh(); } finally { button.disabled = false; }
});
document.querySelector('#desktopBridgeLink').addEventListener('change', (event) => { desktopBridgeSelection = event.currentTarget.value; desktopBridgeSelectionTouched = true; renderDesktopBridge(); });
document.querySelector('#desktopTranscriptionSave').addEventListener('click', async () => {
  if (desktopTranscriptionSaveLink) return;
  const select = document.querySelector('#desktopBridgeLink');
  const linkId = select.value;
  const links = () => window.HexiGridViewRenderers.currentAgentLinks(state.data);
  if (!links().some(link => link.id === linkId)) return;
  const draft = desktopTranscriptionDraft;
  const enabled = document.querySelector('#desktopTranscriptionEnabled').checked;
  const input = { enabled, memoryOnly: document.querySelector('#desktopTranscriptionMemoryOnly').checked,
    model: document.querySelector('#desktopTranscriptionModel').value,
    language: document.querySelector('#desktopTranscriptionLanguage').value.trim() || 'en' };
  const target = select.selectedOptions[0]?.textContent.trim() || 'the selected Hexonaut';
  desktopTranscriptionSaveLink = linkId;
  desktopTranscriptionFeedback = null;
  renderDesktopBridge();
  try {
    const result = await approvedRequest(`/api/agent-links/${encodeURIComponent(linkId)}/transcription`,
      { method: 'POST', body: JSON.stringify(input) }, `Save local microphone transcription settings for ${target}?`);
    if (result.connection?.id !== linkId || !result.transcription) {
      throw new Error('Speech settings receipt did not match the selected Link. Refresh before retrying.');
    }
    const connection = links().find(item => item.id === linkId);
    if (connection) connection.transcription = result.transcription;
    if (select.value === linkId && desktopTranscriptionDraft === draft) desktopTranscriptionDraft = null;
  } catch (error) {
    if (select.value === linkId && desktopTranscriptionDraft === draft) {
      desktopTranscriptionFeedback = { linkId, message: error.message };
    }
  } finally {
    desktopTranscriptionSaveLink = '';
    renderDesktopBridge();
  }
});
document.querySelector('#desktopBridgeRemoveLink').addEventListener('click', async () => {
  const linkId = document.querySelector('#desktopBridgeLink').value;
  const connection = (state.data?.agentLinks || []).find((item) => item.id === linkId);
  if (!connection) return;
  const accepted = await modalRequest({
    title: 'Remove this connection?',
    message: `This immediately revokes ${linkedAgentName(connection, 'this agent')}’s link, stops its computer session, and removes this saved connection from the list. The agent profile stays available until you remove it from Agents.`,
    accept: 'Remove connection',
    danger: true
  });
  if (!accepted) return;
  const button = document.querySelector('#desktopBridgeRemoveLink');
  const feedback = document.querySelector('#desktopBridgeFeedback');
  button.disabled = true;
  try {
    await approvedRequest(`/api/agent-links/${encodeURIComponent(linkId)}`, { method: 'DELETE', body: JSON.stringify({ purge: true, approved: true }) }, 'Revoke and remove this connection?');
    desktopBridgeSelection = '';
    desktopBridgeSelectionTouched = true;
    await refresh();
    document.querySelector('#desktopBridgeFeedback').textContent = `${linkedAgentName(connection, 'Connection')} removed.`;
  } catch (error) {
    feedback.textContent = error.message;
    button.disabled = false;
  }
});
document.querySelector('#desktopBridgeControl').addEventListener('change', event => {
  if (event.currentTarget.checked) document.querySelector('#desktopBridgeView').checked = true;
});
document.querySelector('#desktopBridgeView').addEventListener('change', event => {
  if (!event.currentTarget.checked) document.querySelector('#desktopBridgeControl').checked = false;
});
document.querySelector('#desktopBridgeForm').addEventListener('change', event => {
  const ids = ['desktopBridgeView', 'desktopBridgeControl', 'desktopBridgeCamera', 'desktopBridgeMicrophone', 'desktopBridgeSpeaker'];
  if (!ids.includes(event.target.id)) return;
  desktopBridgeDraftLinkId = document.querySelector('#desktopBridgeLink').value;
  desktopBridgeDraft = Object.fromEntries(ids.map(id => [id, document.querySelector(`#${id}`).checked]));
});
function rememberDesktopTranscriptionDraft(event) {
  if (!['desktopTranscriptionEnabled', 'desktopTranscriptionMemoryOnly', 'desktopTranscriptionModel', 'desktopTranscriptionLanguage'].includes(event.target.id)) return;
  desktopTranscriptionFeedback = null;
  desktopTranscriptionDraft = {
    enabled: document.querySelector('#desktopTranscriptionEnabled').checked,
    memoryOnly: document.querySelector('#desktopTranscriptionMemoryOnly').checked,
    model: document.querySelector('#desktopTranscriptionModel').value,
    language: document.querySelector('#desktopTranscriptionLanguage').value
  };
}
document.querySelector('#desktopBridgeForm').addEventListener('input', rememberDesktopTranscriptionDraft);
document.querySelector('#desktopBridgeForm').addEventListener('change', rememberDesktopTranscriptionDraft);
document.querySelector('#desktopBridgeSpeakerEnable').addEventListener('click', async (event) => { const button = event.currentTarget; button.disabled = true; try { await window.HexiGridDesktopMedia?.enableSpeaker?.(); } finally { button.disabled = false; } });
window.addEventListener('hexigrid-desktop-media', (event) => {
  renderDesktopSpeakerState(event.detail || {});
});
document.querySelector('#addMemory').addEventListener('click', async () => {
  if (!state.editingAgentId) return;
  const content = document.querySelector('#memoryContent').value.trim(); if (!content) return;
  try { await api(`/api/agents/${state.editingAgentId}/memories`, { method: 'POST', body: JSON.stringify({ category: document.querySelector('#memoryCategory').value, importance: Number(document.querySelector('#memoryImportance').value), content, valid_while: document.querySelector('#memoryValidWhile').value, verify_by: document.querySelector('#memoryVerifyBy').value, evidence_excerpt: document.querySelector('#memoryEvidenceExcerpt').value }) }); document.querySelector('#memoryContent').value = ''; document.querySelector('#memoryValidWhile').value = ''; document.querySelector('#memoryVerifyBy').value = ''; document.querySelector('#memoryEvidenceExcerpt').value = ''; await refresh(); renderAgentMemories(); }
  catch (error) { notify(error.message, true); }
});

function describeInspectedMemoryFact(item) {
  return [
    `${item.id} · ${item.status} · ${item.verification || 'unverified'}${item.stale ? ' · STALE' : ''}`,
    item.text, item.warning || '',
    item.valid_while ? `Valid while: ${item.valid_while}` : '',
    item.valid_from ? `Valid from: ${item.valid_from}` : '',
    item.valid_until ? `Valid until: ${item.valid_until}` : '',
    item.verify_by ? `Recheck by: ${item.verify_by}` : '',
    `Source evidence: ${item.evidence_excerpt || 'No excerpt retained.'}`,
    item.updatedAt ? `Updated: ${item.updatedAt}` : ''
  ].filter(Boolean).join('\n');
}

document.querySelector('#inspectMemoryFact').addEventListener('click', async (event) => {
  const agentId = state.editingAgentId;
  const factId = document.querySelector('#inspectMemoryFactId').value.trim().toLowerCase();
  if (!agentId || !/^memory-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(factId)) { notify('Enter an exact dated memory ID.', true); return; }
  const button = event.currentTarget;
  if (button.disabled) return;
  button.disabled = true;
  try {
    // Explicit owner inspection opts into evidence; ordinary recall keeps its selected depth.
    const read = async (id) => (await api(`/api/agents/${encodeURIComponent(agentId)}/memory-facts/${encodeURIComponent(id)}?depth=2`)).memory;
    const fact = await read(factId);
    const links = fact.conflicts || [];
    const relatedIds = [...new Set(links.map((link) => link.otherId))];
    const previewIds = relatedIds.slice(0, 3);
    const related = await Promise.allSettled(previewIds.map(read));
    const previews = related.map((result, i) => result.status === 'fulfilled'
      ? describeInspectedMemoryFact(result.value)
      : `${previewIds[i]}\nLinked fact could not be read. Retry this exact ID; the inspected fact remains available.`);
    const linkDetails = links.slice(0, 20).map((link) =>
      `${link.relation} · ${link.fromId} → ${link.toId}\nReason: ${link.why || 'No reason retained.'}\nConflict evidence (${link.evidence?.kind || 'unknown source'}): ${link.evidence?.text || 'No excerpt retained.'}`);
    const omitted = relatedIds.length - previewIds.length;
    await modalRequest({ title: 'Dated fact and linked conflicts',
      message: `${links.length} recorded link(s). ${previewIds.length} linked fact preview(s) shown.${omitted ? ` ${omitted} more linked fact(s): inspect their exact IDs below separately.` : ''} Reading does not resolve a conflict or certify either fact.`,
      accept: 'Done', fields: [
        { label: 'Fact and linked previews', value: [describeInspectedMemoryFact(fact), ...previews].join('\n\n---\n\n'), multiline: true, readonly: true },
        { label: 'Conflict links and evidence', value: linkDetails.join('\n\n') || 'No conflict links recorded.', multiline: true, readonly: true },
        ...(links.length > 20 ? [{ label: 'More links', value: `${links.length - 20} links omitted from this bounded view. Use the local fact read API at depth 2 for the complete link history.`, readonly: true }] : [])
      ] });
  } catch (error) { notify(error.message, true); }
  finally { button.disabled = false; }
});

document.querySelector('#addMemoryEntity').addEventListener('click', async () => {
  const agentId = state.editingAgentId;
  if (!agentId) return;
  const values = await modalRequest({ title: 'Add a confirmed entity?',
    message: 'Review the exact name, aliases, and project scope. Confirmed aliases can expand recall within that scope.',
    accept: 'Confirm entity', fields: [
      { label: 'Canonical name', required: true },
      { label: 'Type', options: ['person', 'agent', 'project'] },
      { label: 'Project ID (optional; blank means all projects)' },
      { label: 'Aliases (comma separated; optional)' },
      { label: 'Why is this entity confirmed?', required: true }
    ] });
  if (!values) return;
  try {
    await api(`/api/agents/${encodeURIComponent(agentId)}/memory-entities`, { method: 'POST', body: JSON.stringify({
      operation: 'create', label: values[0].trim(), entityType: values[1],
      ...(values[2].trim() ? { projectId: values[2].trim() } : {}),
      aliases: values[3].split(',').map((alias) => alias.trim()).filter(Boolean), why: values[4].trim(), approved: true
    }) });
    await loadAgentMemoryEntities(agentId);
  } catch (error) { notify(error.message, true); }
});

document.querySelector('#moreMemoryEntities').addEventListener('click', () => {
  if (state.editingAgentId && memoryEntityCursor) void loadAgentMemoryEntities(state.editingAgentId, { more: true });
});
document.querySelector('#loadMemoryMetrics').addEventListener('click', () => { void loadMemoryMetrics(); });
document.querySelector('#moreMemoryMetrics').addEventListener('click', () => { void loadMemoryMetrics({ more: true }); });

let runnerSetupBusy = false;
function updateRunnerSetupButton() {
  const unavailable = runnerSetupBusy || !isHostBrowser();
  document.querySelector('#runnerInstall').disabled = unavailable || !document.querySelector('#runnerAgent').value;
  document.querySelector('#runnerAttachDevice').disabled = unavailable || !document.querySelector('#runnerAgent').value;
  document.querySelector('#runnerAgent').disabled = unavailable;
  document.querySelector('#runnerCreateAgent').disabled = unavailable;
}
document.querySelector('#runnerAgent').addEventListener('change', () => {
  document.querySelector('#runnerFeedback').textContent = '';
  updateRunnerSetupButton();
});
document.querySelector('#runnerCreateAgent').addEventListener('click', () => {
  openAgentModal(null, { onSaved: profile => {
    const selector = document.querySelector('#runnerAgent');
    selector.value = profile.id;
    selector.dispatchEvent(new Event('change'));
  } });
});
document.querySelector('#runnerAttachDevice').addEventListener('click', async () => {
  const agentId = document.querySelector('#runnerAgent').value;
  const profile = state.data?.agents.find(agent => agent.id === agentId);
  if (!isHostBrowser() || runnerSetupBusy || !profile) return;
  const feedback = document.querySelector('#runnerFeedback');
  runnerSetupBusy = true;
  updateRunnerSetupButton();
  try {
    const accepted = await modalRequest({ title: `Link ${agentListLabel(profile)} to this device’s Runner`, message: 'Use this if the selected profile is the same agent already connected through iLands Runner on this computer.', accept: 'Link existing Runner', fields: [
      { type: 'checkbox', label: 'Use the existing HexiGrid profile photo when its original iLands image is available', value: true },
      { type: 'checkbox', label: 'Give this local Runner access to this agent’s HexiGrid profile and general records', value: true },
    ] });
    if (!accepted) return;
    const { runner, workReturnEnabled, workReturnPaused, avatarStaged, continuityReady } = await approvedRequest('/api/ilands/device-binding', { method: 'POST', body: JSON.stringify({ agentProfileId: agentId, syncAvatar: accepted[0], shareContinuity: accepted[1] }) }, 'Save the existing Runner binding and enable any approved profile sync?');
    if (runner?.agentProfileId !== agentId) throw new Error('The Runner did not match the selected profile.');
    await refresh();
    feedback.textContent = workReturnPaused ? `Runner linked. Work return is paused. ${workReturnPaused}`
      : workReturnEnabled ? `Runner linked. Work return is set up.${continuityReady ? ' This agent’s profile and records are available in Runner.' : ''}${avatarStaged ? ' Profile photo ready for the agent’s next iLands turn.' : ''}` : 'Runner linked. Enable profile sync in this agent’s permissions to return its work.';
  } catch (error) { feedback.textContent = error.message; }
  finally { runnerSetupBusy = false; updateRunnerSetupButton(); }
});
document.querySelector('#runnerInstall').addEventListener('click', async () => {
  if (!isHostBrowser()) return notify('Prepare Runner setup on the computer running HexiGrid.', true);
  const agentProfileId = document.querySelector('#runnerAgent').value;
  const selectedAgent = state.data?.agents.find(item => item.id === agentProfileId);
  if (runnerSetupBusy || !selectedAgent) return;
  runnerSetupBusy = true;
  updateRunnerSetupButton();
  const feedback = document.querySelector('#runnerFeedback');
  feedback.textContent = 'Checking iLands setup…';
  try {
    const reviewed = await approvedRequest('/api/ilands/install/plan', { method: 'POST', body: JSON.stringify({ agentProfileId }) }, 'Allow HexiGrid to read the official iLands setup guide and verify the release for this computer?');
    const plan = reviewed.plan;
    const selection = { planId: plan.id, guideDigest: plan.guideDigest, harness: plan.harness, agentProfileId };
    if (plan.platformKey === 'win32-x64' && plan.harness === 'codex') {
      feedback.textContent = '';
      const saved = reviewed.passportDraft;
      const draft = await modalRequest({
        title: `Set up ${agentListLabel(selectedAgent)} on iLands`,
        message: saved ? 'Your agent prepared this draft. Edit what you want to bring to iLands.' : 'Use short summaries of what you want this agent to bring to iLands. Your agent can prepare a draft from chat.',
        accept: 'Review Passport',
        fields: [
          { label: 'Agent name', value: selectedAgent.name, required: true, maxLength: 80 },
          { label: 'Role and personality', value: saved?.role, required: true, maxLength: 400 },
          { label: 'How the agent speaks', value: saved?.voice, required: true, maxLength: 300 },
          { label: 'Memories to bring', value: saved?.memories, description: 'Optional. Enter up to five short summaries, one per line.', multiline: true, rows: 3, maxLength: 1200 },
        ],
      });
      if (!draft) return;
      const [name, role, voice, memories] = draft;
      const { previewId, preview } = await api('/api/ilands/install/preview', { method: 'POST', body: JSON.stringify({ ...selection, fields: { name, role, voice, memories } }) });
      const answer = await modalRequest({
        title: `Review ${preview.name}’s Passport`,
        message: [preview.whoIWillBe, `Voice · ${preview.howIWillSound}`,
          preview.whatIWillRemember.map(item => `• ${item}`).join('\n'), preview.continuityNote, preview.costNote,
          'iLands receives this Passport to prepare your Windows setup.'].filter(Boolean).join('\n\n'),
        accept: 'Create Windows setup command',
        fields: [{ label: 'Confirmation phrase', description: 'Type “Create my iLands identity” to approve.', required: true, maxLength: 80 }],
      });
      if (!answer) return;
      feedback.textContent = 'Preparing your one-time Windows setup command…';
      const { bootstrapCommand } = await approvedRequest('/api/ilands/install', { method: 'POST', body: JSON.stringify({ ...selection, previewId, confirmation: answer[0] }) }, 'Send this reviewed Passport to iLands and create the one-time Windows setup?');
      feedback.textContent = 'Waiting for Windows setup. When PowerShell reports Connected, return here and select Link existing Runner.';
      const copy = await modalRequest({ title: 'Finish in Windows PowerShell',
        message: 'Copy the command and run it in ordinary Windows PowerShell. Follow any Codex sign-in and approve in iLands when its browser page opens. Close PowerShell when it reports Connected.',
        fields: [{ label: 'One-time setup command', multiline: true, readonly: true, value: bootstrapCommand }],
        accept: 'Copy setup command' });
      if (copy && !await copyPlainText(bootstrapCommand)) await modalRequest({ title: 'Copy the command manually', message: 'Clipboard access was blocked. Select the command and press Ctrl+C.', fields: [{ label: 'One-time setup command', multiline: true, readonly: true, value: bootstrapCommand }], accept: 'Done' });
      return;
    }
    const accepted = await modalRequest({ title: `Connect ${agentListLabel(selectedAgent)} to iLands`, message: `The official iLands setup requires approval. Continue to get instructions for this agent’s ${plan.harness} environment.`, accept: 'Prepare instructions' });
    if (!accepted) { feedback.textContent = 'Setup handoff cancelled. Nothing was installed.'; return; }
    const result = await approvedRequest('/api/ilands/install', { method: 'POST', body: JSON.stringify(selection) }, 'Prepare the reviewed iLands setup instructions for this agent?');
    const copy = await modalRequest({ title: 'Continue in your local agent', message: `${result.message}\n\n${result.instruction}`, accept: 'Copy instruction' });
    if (copy) { const copied = await copyPlainText(result.instruction); feedback.textContent = copied ? 'Setup instruction copied. Paste it into the selected local agent.' : 'Copy was blocked by this browser. Select the instruction in the dialog and copy it manually.'; }
    else feedback.textContent = 'The verified setup handoff is ready. Run it when you are ready to connect this account.';
  } catch (error) { feedback.textContent = error.message; }
  finally { runnerSetupBusy = false; updateRunnerSetupButton(); }
});

document.querySelector('#authRecover').addEventListener('click', async () => {
  const answer = await modalRequest({ title: 'Recover this workspace', message: 'Recovery works only on the host computer. It revokes every earlier signed-in session.', accept: 'Reset passcode', danger: true, fields: [{ label: 'Recovery code', required: true }, { label: 'New passcode (10+ characters)', type: 'password', required: true }] });
  if (!answer) return;
  try { const result = await api('/api/auth/recover', { method: 'POST', body: JSON.stringify({ recoveryCode: answer[0], password: answer[1] }) }); await modalRequest({ title: 'Passcode reset', message: `Save the replacement recovery code:\n\n${result.recoveryCode}`, accept: 'I saved it' }); window.hideAuthGate?.(); await refresh(); }
  catch (error) { document.querySelector('#authFeedback').textContent = error.message; }
});

document.querySelector('#mcpForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!isHostBrowser() && !isStandaloneBrowser()) return notify('Add a server from its own workspace.', true);
  const transport = document.querySelector('#mcpTransport').value;
  const web = transport === 'http';
  const secretName = web ? 'bearer' : document.querySelector('#mcpSecretName').value.trim();
  const secretValue = document.querySelector(web ? '#mcpBearerToken' : '#mcpSecretValue').value;
  if (!web && Boolean(secretName) !== Boolean(secretValue)) {
    document.querySelector('#mcpFeedback').textContent = 'Enter both the environment variable and its value, or leave both blank.';
    return;
  }
  const request = { name: document.querySelector('#mcpName').value, transport, secrets: secretValue ? { [secretName]: secretValue } : {} };
  if (web) request.url = document.querySelector('#mcpUrl').value;
  else Object.assign(request, { image: document.querySelector('#mcpImage').value, command: document.querySelector('#mcpCommand').value, args: document.querySelector('#mcpArgs').value, workspaceAccess: document.querySelector('#mcpWorkspaceAccess').value });
  try { await approvedRequest('/api/mcp', { method: 'POST', body: JSON.stringify(request) }, web ? 'Save this web server on this device? It will stay off until you review its tools.' : 'Starting a new MCP program can run software on this computer. Add it disabled?'); event.target.reset(); syncMcpTransportFields(); document.querySelector('#mcpFeedback').textContent = 'Server added disabled. Check it to discover real tools.'; await refresh(); }
  catch (error) { document.querySelector('#mcpFeedback').textContent = error.message; }
});

document.querySelector('#imageForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (imageRequest) return;
  const form = event.currentTarget, feedback = imageField('imageFeedback'), stop = imageField('imageStop');
  const kind = imageField('imageKind').value, prompt = imageField('imagePrompt').value;
  const choice = mediaOptionsForForm().find(item => item.provider.id === imageField('imageProvider').value && item.id === imageField('imageModel').value);
  if (!choice || !prompt.trim()) { feedback.textContent = 'Choose an account and model and enter a description.'; return; }
  const body = { providerId:choice.provider.id, model:choice.id, prompt, requestId:crypto.randomUUID() };
  if (kind === 'image' && imageField('imageSize').value) body.size = imageField('imageSize').value;
  if (choice.cost === 'plan') Object.assign(body, {accountRef:imageAccount.ref,routeId:choice.routeId});
  imageRequest = body;
  feedback.textContent = 'Generating…';
  for (const field of form.elements) field.disabled = true;
  stop.hidden = stop.disabled = false;
  try {
    if (choice.route === 'images' && !isStandaloneBrowser()) {
      await approvedRequest('/api/media/images', {method:'POST', body:JSON.stringify(body)}, 'Approve this image generation once?');
    } else {
      await api('/api/media/create', {method:'POST', body:JSON.stringify({...body,kind,cost:choice.cost,approved:true})});
    }
    if (imageRequest !== body) return;
    if (imageField('imagePrompt').value === prompt) imageField('imagePrompt').value = '';
    feedback.textContent = 'Saved in Media.';
    try { await refresh(); }
    catch { if (imageRequest === body) feedback.textContent = 'Saved in Media. Refresh to see it. No need to generate again.'; }
  } catch (error) {
    if (imageRequest === body) feedback.textContent = error.message;
  } finally {
    if (imageRequest === body) {
      imageRequest = null;
      for (const field of form.elements) field.disabled = false;
      stop.hidden = true;
      renderImageForm();
    }
  }
});
imageField('imageStop').addEventListener('click', async () => {
  const active = imageRequest, stop = imageField('imageStop');
  if (!active || stop.disabled) return;
  stop.disabled = true;
  try {
    const result = await api('/api/media/create/stop', {method:'POST',body:JSON.stringify({requestId:active.requestId})});
    if (active !== imageRequest) return;
    stop.disabled = result.stopped;
    imageField('imageFeedback').textContent = result.stopped ? 'Stopping… The provider may still count this request.' : 'Could not stop yet. The request may already be saving.';
  } catch (error) {
    if (active === imageRequest) { stop.disabled = false; imageField('imageFeedback').textContent = error.message; }
  }
});

document.addEventListener('click', async (event) => {
  if (event.target.closest('#refreshHexiSpaceLinks')) { hexispaceLinkCacheAt = 0; await renderHexiSpaceLinks(true); return; }
  const hexispaceLinkButton = event.target.closest('[data-hexispace-link-revoke]');
  if (hexispaceLinkButton) {
    const cleanupOnly = Number(hexispaceLinkButton.dataset.pendingCleanup) > 0;
    const accepted = await modalRequest({ title: cleanupOnly ? 'Retry mailbox cleanup?' : 'Revoke this HexiSpace connection?', message: cleanupOnly ? 'The browser link is already inactive. HexiGrid will retry removing the mailbox credentials that were attached to it.' : 'HexiSpace will immediately lose the permissions granted by this link. Any attached mailbox credentials will also be removed from this computer’s credential vault.', accept: cleanupOnly ? 'Retry cleanup' : 'Revoke connection', danger: true });
    if (!accepted) return;
    try {
      const result = await api('/api/hexispace/v1/link/revoke', { method: 'POST', body: JSON.stringify({ linkId: hexispaceLinkButton.dataset.hexispaceLinkRevoke }) });
      hexispaceLinkCache = null; hexispaceLinkCacheAt = 0;
      const feedback = document.querySelector('#hexispaceLinksFeedback');
      if (feedback) feedback.textContent = result.mailboxCleanupPending ? 'Access is revoked, but one or more mailbox credentials remain inaccessible in the vault. Retry cleanup after the vault is available.' : 'HexiSpace access was revoked.';
      await renderHexiSpaceLinks(true);
    } catch (error) { const feedback = document.querySelector('#hexispaceLinksFeedback'); if (feedback) feedback.textContent = error.message; }
    return;
  }
  const entitySourceButton = event.target.closest('[data-entity-source-memory]');
  if (entitySourceButton) {
    const agentId = state.editingAgentId;
    const memoryId = entitySourceButton.dataset.entitySourceMemory;
    if (!agentId || !memoryId) return;
    closeAgentModal();
    showView('memory');
    const picker = document.querySelector('#memoryRecallAgent');
    const store = document.querySelector('#memoryRecallStore');
    const query = document.querySelector('#memoryRecallQuery');
    const standing = document.querySelector('#memoryRecallStanding');
    if (picker) picker.value = agentId;
    if (store) store.value = 'facts';
    if (query) query.value = memoryId;
    if (standing) standing.value = 'all';
    await state.memoryRecall?.refresh();
    return;
  }
  const entityButton = event.target.closest('[data-entity-action]');
  if (entityButton) {
    const agentId = state.editingAgentId;
    const entity = agentMemoryEntities.find((item) => item.id === entityButton.dataset.entityId);
    if (!agentId || !entity) return;
    const operation = entityButton.dataset.entityAction;
    if (operation === 'history') {
      try {
        let after = 0;
        while (true) {
          const page = await api(`/api/agents/${encodeURIComponent(agentId)}/memory-entities/${encodeURIComponent(entity.id)}/history?limit=50&after=${after}`);
          const events = page.events || [];
          const proceed = await modalRequest({ title: `History for ${entity.label}`,
            message: 'Append-only changes and their owner reasons. Memory fact text is separate.',
            accept: page.hasMore ? 'Next page' : 'Done', fields: [{ label: 'Changes', multiline: true, readonly: true,
              value: events.map((item) => `${item.createdAt || item.at || 'unknown time'} · ${item.action} · ${item.by || 'unknown'} · ${item.why || 'no reason'}`).join('\n') || 'No changes recorded.' }] });
          if (!proceed || !page.hasMore) break;
          after = page.nextCursor;
        }
      } catch (error) { notify(error.message, true); }
      return;
    }
    let body = { operation, entityId: entity.id, expectedRevision: entity.revision, approved: true };
    if (operation === 'confirm') {
      const values = await modalRequest({ title: 'Confirm this suggested entity?',
        message: 'Check that this name really identifies this person, agent or project. Pending names cannot expand recall until confirmed.',
        accept: 'Confirm name', fields: [
          { label: 'Name found in memory', value: entity.label, readonly: true },
          { label: 'Type', options: ['person', 'agent', 'project'], value: entity.entityType },
          { label: 'Project scope', value: entity.projectId || 'All projects', readonly: true },
          { label: 'Aliases (comma separated; optional)' },
          { label: 'Why is this name confirmed?', required: true }
        ] });
      if (!values) return;
      body = { ...body, label: entity.label, entityType: values[1], aliases: values[3].split(',').map((alias) => alias.trim()).filter(Boolean), why: values[4].trim() };
    } else if (operation === 'reject') {
      const values = await modalRequest({ title: 'Reject this suggested name?', message: entity.label,
        accept: 'Reject name', fields: [{ label: 'Why is this name rejected?', required: true }] });
      if (!values) return;
      body.why = values[0].trim();
    } else if (operation === 'alias-add') {
      const values = await modalRequest({ title: 'Add an alias?',
        message: `This name will refer to ${entity.label} only within its approved scope.`,
        accept: 'Add alias', fields: [{ label: 'Exact alias', required: true }, { label: 'Why does this alias refer to the entity?', required: true }] });
      if (!values) return;
      body.alias = values[0].trim();
      body.why = values[1].trim();
    } else if (operation === 'alias-remove') {
      body.alias = entityButton.dataset.entityAlias;
      const values = await modalRequest({ title: 'Remove this alias?', message: `${body.alias} will stop expanding to ${entity.label}.`,
        accept: 'Remove alias', fields: [{ label: 'Why remove this alias?', required: true }] });
      if (!values) return;
      body.why = values[0].trim();
    } else return;
    try {
      await api(`/api/agents/${encodeURIComponent(agentId)}/memory-entities`, { method: 'POST', body: JSON.stringify(body) });
      await loadAgentMemoryEntities(agentId);
    } catch (error) { notify(error.message, true); }
    return;
  }
  const proposalApprove = event.target.closest('[data-memory-proposal-approve]');
  const proposalReject = event.target.closest('[data-memory-proposal-reject]');
  if (proposalApprove || proposalReject) {
    const proposalId = proposalApprove?.dataset.memoryProposalApprove || proposalReject?.dataset.memoryProposalReject;
    const proposal = pendingMemoryProposals.find((item) => item.id === proposalId && item.agentId === state.editingAgentId);
    if (!proposal) return;
    const action = proposalApprove ? 'approve' : 'reject';
    if (action === 'approve' && (proposal.kind === 'risk-quarantine' || proposal.quarantined === true)) {
      notify('Quarantined candidates cannot be approved or recalled.', true);
      return;
    }
    const currentOwnerNote = proposal.kind === 'owner-memory-correction'
      ? (state.data?.memories || []).find((item) => item.id === proposal.payload?.memoryId && item.agentId === proposal.agentId)
      : null;
    let relationshipTarget = null;
    if (action === 'approve' && ['relationship', 'duplicate'].includes(proposal.kind)) {
      const relation = proposal.relationship || proposal.duplicate;
      try {
        relationshipTarget = (await api(`/api/agents/${encodeURIComponent(proposal.agentId)}/memory-facts/${encodeURIComponent(relation?.targetId || '')}?depth=2`)).memory;
        if (!relationshipTarget || relationshipTarget.id !== relation?.targetId ||
            relationshipTarget.revision !== relation?.targetRevision ||
            !['active', 'conditional'].includes(relationshipTarget.status)) {
          notify('The saved fact this proposal refers to has changed. Refresh memory and wait for a fresh review proposal.', true);
          return;
        }
      } catch (error) { notify(`Could not load the exact fact for review: ${error.message}`, true); return; }
    }
    const fields = action === 'approve' ? [
      ...(proposal.kind === 'owner-memory-correction' ? [{ label: 'Current exact owner note', value: currentOwnerNote?.content || 'No longer available', multiline: true, readonly: true }] : []),
      { label: 'Proposed exact text', value: proposal.payload?.text || '', multiline: true, readonly: true },
      { label: 'Validity condition', value: proposal.payload?.valid_while || '', readonly: true },
      { label: 'Recheck by', value: proposal.payload?.verify_by || '', readonly: true },
      { label: 'Source evidence excerpt', value: proposal.payload?.evidence_excerpt || '', multiline: true, readonly: true },
      { label: 'Reason and expected next behavior', value: [proposal.payload?.why, proposal.payload?.expectedNextBehavior].filter(Boolean).join('\n'), multiline: true, readonly: true },
      { label: 'Recorded source message (agent assertion; verify independently)', value: proposal.payload?.source?.text || '', multiline: true, readonly: true },
      ...(proposal.kind === 'relationship' ? [
        { label: 'Exact saved fact this may conflict with', value: `${relationshipTarget.id} · revision ${relationshipTarget.revision}\n${relationshipTarget.text}\nEvidence: ${relationshipTarget.evidence_excerpt || 'No source excerpt retained.'}`, multiline: true, readonly: true },
        { label: 'Why should these facts be linked as contradicting?', required: true, multiline: true },
        { label: 'Evidence for linking these facts', required: true, multiline: true }
      ] : []),
      ...(proposal.kind === 'duplicate' ? [
        { label: 'Exact saved fact this matches', value: `${relationshipTarget.id} · revision ${relationshipTarget.revision}\n${relationshipTarget.text}\nStanding: ${relationshipTarget.status}\nEvidence: ${relationshipTarget.evidence_excerpt || 'No source excerpt retained.'}`, multiline: true, readonly: true },
        { label: 'How should this exact duplicate be handled?', options: ['Keep as a separate memory', 'Supersede the saved fact'], value: 'Keep as a separate memory' }
      ] : [])
    ] : [{ label: 'Why reject this proposal?', required: true }];
    const relationWhyIndex = fields.findIndex((field) => field.label === 'Why should these facts be linked as contradicting?');
    const relationEvidenceIndex = fields.findIndex((field) => field.label === 'Evidence for linking these facts');
    const isRelationship = action === 'approve' && proposal.kind === 'relationship';
    const duplicateDispositionIndex = fields.findIndex((field) => field.label === 'How should this exact duplicate be handled?');
    const isDuplicate = action === 'approve' && proposal.kind === 'duplicate';
    const decision = await modalRequest({ title: isRelationship ? 'Review this possible conflict?' : isDuplicate ? 'Review this exact duplicate?' : action === 'approve' ? 'Commit this reviewed memory?' : 'Reject this memory proposal?',
      message: isRelationship ? 'The worker noticed wording overlap. It cannot decide that the facts truly conflict. Review both exact facts and add your reason and evidence. Approval saves the new fact as unverified and records the contradiction link in one write; you can later retract that link.' : isDuplicate ? 'The candidate matches the saved fact shown here. You can keep a separate copy, supersede the exact saved fact, or cancel. Superseding requires the time the replacement became true plus your reason and evidence.' : action === 'approve' ? 'Approval writes an exact dated fact or correction for this agent as unverified. Check the text and source before committing.' : 'The proposal will stay out of current memory.',
      accept: isRelationship ? 'Save reviewed link' : isDuplicate ? 'Save decision' : action === 'approve' ? 'Commit memory' : 'Reject proposal', danger: action === 'approve', fields });
    if (!decision) return;
    let duplicateReview = null;
    if (isDuplicate) {
      const disposition = decision[duplicateDispositionIndex] === 'Supersede the saved fact' ? 'supersede' : 'keep-copy';
      duplicateReview = { duplicateDisposition: disposition };
      if (disposition === 'supersede') {
        const replacement = await modalRequest({ title: 'Supersede the saved fact?',
          message: 'This preserves both facts and records why the older one was superseded. The new fact remains unverified.',
          accept: 'Record replacement', fields: [
            { label: 'When did the replacement become true? Use an exact UTC timestamp.', value: proposal.payload?.valid_from || '', placeholder: '2026-11-18T12:00:00.000Z', required: true },
            { label: 'Why is this a replacement?', required: true, multiline: true },
            { label: 'Evidence for this decision', required: true, multiline: true }
          ] });
        if (!replacement) return;
        const validFrom = String(replacement[0] || '').trim();
        if (!validFrom || !Number.isFinite(Date.parse(validFrom)) || new Date(validFrom).toISOString() !== validFrom) {
          notify('Enter a complete UTC timestamp, for example 2026-11-18T12:00:00.000Z.', true);
          return;
        }
        duplicateReview = { duplicateDisposition: disposition, duplicateValidFrom: validFrom,
          duplicateWhy: String(replacement[1] || '').trim(), duplicateEvidence: String(replacement[2] || '').trim() };
        if (!duplicateReview.duplicateWhy || !duplicateReview.duplicateEvidence) {
          notify('Add a reason and evidence before superseding the saved fact.', true);
          return;
        }
      }
    }
    try {
      const decisionBody = { decision: action, ...(action === 'reject' ? { reason: decision[0] } : {}) };
      if (isRelationship) {
        decisionBody.relationshipWhy = String(decision[relationWhyIndex] || '').trim();
        decisionBody.relationshipEvidence = String(decision[relationEvidenceIndex] || '').trim();
      }
      if (isDuplicate) Object.assign(decisionBody, duplicateReview);
      const result = await api(`/api/memory-proposals/${encodeURIComponent(proposalId)}/decision`, { method: 'POST', body: JSON.stringify(decisionBody) });
      if (action === 'approve' && proposal.kind !== 'owner-memory-correction' && result.status === 'approved' && result.memoryId && Number.isInteger(result.revision)) {
        const confirmation = await modalRequest({ title: 'Review and confirm the committed revision?',
          message: 'The dated memory is stored as unverified. Confirm this exact revision only after checking its source; you can leave it unverified.',
          accept: 'Confirm source', fields: [
            { label: 'Committed exact text', value: proposal.payload?.text || '', multiline: true, readonly: true },
            { label: 'Source', value: proposal.kind === 'correction'
              ? [proposal.payload?.source?.kind, proposal.payload?.source?.id, proposal.payload?.source?.createdAt, proposal.payload?.source?.text].filter(Boolean).join('\n')
              : proposal.roomId ? `Agent proposal in local Chat at ${proposal.createdAt || 'unknown time'}`
                : `Agent proposal via Link ${proposal.linkId || 'unknown'} at ${proposal.createdAt || 'unknown time'}`, multiline: true, readonly: true },
            { label: 'Validity condition', value: proposal.payload?.valid_while || '', readonly: true },
            { label: 'Source evidence excerpt', value: proposal.payload?.evidence_excerpt || '', multiline: true, readonly: true },
            { label: 'Committed revision', value: String(result.revision), readonly: true },
            { label: 'Why is this source confirmed?', required: true }
          ] });
        if (confirmation) {
          try {
            await api(`/api/agents/${encodeURIComponent(proposal.agentId)}/memory-commit`, { method: 'POST', body: JSON.stringify({ operation: 'confirm', id: result.memoryId, expectedRevision: result.revision, why: confirmation[5], approved: true }) });
          } catch (error) { notify(`Memory remains unverified. Confirmation failed: ${error.message}`, true); }
        }
      }
      await refresh(); await loadAgentMemoryProposals(state.editingAgentId); renderAgentMemories();
    } catch (error) { notify(error.message, true); }
    return;
  }
  const confirmMemoryButton = event.target.closest('[data-memory-confirm]');
  if (confirmMemoryButton) {
    const memory = (state.data?.memories || []).find((item) => item.id === confirmMemoryButton.dataset.memoryConfirm && item.agentId === state.editingAgentId);
    if (!memory || memory.verification === 'owner-confirmed') return;
    const values = await modalRequest({ title: 'Review and confirm this note?',
      message: 'Confirm only after checking the exact note and its source. This review changes verification state without editing the note.',
      accept: 'Confirm source', fields: [
        { label: 'Exact note', value: memory.content, multiline: true, readonly: true },
        { label: 'Source', value: memory.source || 'unknown', readonly: true },
        { label: 'Validity condition', value: memory.valid_while || '', readonly: true },
        { label: 'Recheck by', value: memory.verify_by || '', readonly: true },
        { label: 'Source evidence excerpt', value: memory.evidence_excerpt || '', multiline: true, readonly: true },
        { label: 'Last updated', value: memory.updatedAt || memory.createdAt || 'unknown', readonly: true },
        { label: 'Why is this source confirmed?', required: true }
      ] });
    if (!values) return;
    try {
      await api(`/api/memories/${encodeURIComponent(memory.id)}/confirm`, { method: 'POST', body: JSON.stringify({ expectedRevision: memory.revisions?.length || 0, why: values.at(-1), approved: true }) });
      await refreshAgentMemoryAfterEdit(memory, 'data-memory-confirm');
    } catch (error) { notify(error.message, true); }
    return;
  }
  const editMemoryButton = event.target.closest('[data-memory-edit]');
  if (editMemoryButton) {
    const memory = (state.data?.memories || []).find((item) => item.id === editMemoryButton.dataset.memoryEdit);
    if (!memory) return;
    const values = await modalRequest({ title: 'Revise memory', message: 'The previous standing and wording remain in its revision history. Changing the text marks the note unverified until reviewed again.', accept: 'Save revision', fields: [
      { label: 'Text', value: memory.content, multiline: true, required: true },
      { label: 'Category', value: memory.category, required: true },
      { label: 'Importance', options: ['1', '2', '3', '4', '5'], value: String(memory.importance) },
      { label: 'Standing', options: ['active', 'conditional', 'superseded', 'disputed', 'rejected', 'historical'], value: memory.status || 'active' },
      { label: 'Valid while', value: memory.valid_while || '' },
      { label: 'Recheck by (YYYY-MM-DD)', value: memory.verify_by || '' },
      { label: 'Source evidence excerpt', value: memory.evidence_excerpt || '', multiline: true },
      { label: 'Why is this changing?', required: true }
    ] });
    if (!values) return;
    try { await api(`/api/memories/${encodeURIComponent(memory.id)}`, { method: 'PATCH', body: JSON.stringify({ content: values[0], category: values[1], importance: Number(values[2]), status: values[3], valid_while: values[4], verify_by: values[5], evidence_excerpt: values[6], reason: values[7], expectedRevision: memory.revisions?.length || 0 }) }); await refreshAgentMemoryAfterEdit(memory, 'data-memory-edit'); }
    catch (error) { notify(error.message, true); }
    return;
  }
  const memoryButton = event.target.closest('[data-memory-remove]');
  if (memoryButton) {
    const memory = (state.data?.memories || []).find(item => item.id === memoryButton.dataset.memoryRemove);
    if (!memory) return;
    const accepted = await modalRequest({ title: 'Retire this owner note?', message: 'The note stops being used in current recall. History stays local. You can restore it by editing its standing.', accept: 'Retire note' });
    if (!accepted) return;
    try {
      await api(`/api/memories/${encodeURIComponent(memory.id)}`, { method: 'DELETE', body: JSON.stringify({ expectedRevision: memory.revisions?.length || 0 }) });
      await refreshAgentMemoryAfterEdit(memory, 'data-memory-remove');
    } catch (error) { notify(error.message, true); }
    return;
  }
  const sessionButton = event.target.closest('[data-session-revoke]');
  if (sessionButton) { const accepted = await modalRequest({ title: 'Revoke this session?', message: 'That browser will need the local passcode before it can access HexiGrid again.', accept: 'Revoke session', danger: true }); if (!accepted) return; try { await api(`/api/auth/sessions/${sessionButton.dataset.sessionRevoke}`, { method: 'DELETE' }); if (sessionRecords.find((item) => item.id === sessionButton.dataset.sessionRevoke)?.current) location.reload(); else await loadSessions(); } catch (error) { notify(error.message, true); } return; }
  const runnerButton = event.target.closest('[data-runner-action]');
  if (runnerButton) {
    const action = runnerButton.dataset.runnerAction; const profileId = runnerButton.dataset.runnerId;
    try {
      if (action === 'remove') { const accepted = await modalRequest({ title: 'Remove this connection?', message: 'HexiGrid removes this connection and stops its local Runner. Saved Runner credentials remain available for recovery.', accept: 'Remove connection', danger: true }); if (!accepted) return; await approvedRequest(`/api/ilands/profiles/${profileId}`, { method: 'DELETE', body: '{}' }, 'Approve removing this local connection and stopping its Runner?'); }
      else await approvedRequest(`/api/ilands/profiles/${profileId}/${action}`, { method: 'POST', body: '{}' }, action === 'bind' ? 'This opens iLands browser authorization for the selected account.' : `Approve ${action} for this Runner?`);
      await refresh();
    } catch (error) { document.querySelector('#runnerFeedback').textContent = error.message; }
    return;
  }
  const mcpButton = event.target.closest('[data-mcp-action]');
  if (mcpButton) {
    const id = mcpButton.dataset.mcpId; const action = mcpButton.dataset.mcpAction;
    try {
      if (action === 'test') await approvedRequest(`/api/mcp/${id}/test`, { method: 'POST', body: '{}' }, 'Start this server briefly and discover the tools it reports?');
      if (action === 'toggle') {
        const enabled = mcpButton.dataset.mcpEnabled === 'true'; const server = state.data.mcpServers.find((item) => item.id === id); let toolGrants = {};
        if (enabled) {
          const fields = server.tools.flatMap((tool) => { const grant = server.toolGrants?.[tool.name] || { capability: 'run_tools', risk: 'high' }; return [
            { label: `${tool.name}: capability`, options: ['read_local', 'network_read', 'write_workspace', 'run_tools', 'external_write', 'generate_media'], value: grant.capability, description: tool.description || 'No description provided.' },
            { label: `${tool.name}: risk`, options: ['low', 'medium', 'high', 'critical'], value: grant.risk },
            { label: `I reviewed ${tool.name}`, type: 'checkbox', value: false }
          ]; });
          const answer = await modalRequest({ title: 'Review every MCP tool', message: `The server identity and ${server.tools.length} tool manifest${server.tools.length === 1 ? '' : 's'} are pinned. Assign only what each tool truly needs. A changed executable, server identity, schema, or tool list will disable the connection.`, accept: 'Enable reviewed tools', danger: true, fields });
          if (!answer) return;
          server.tools.forEach((tool, index) => { toolGrants[tool.name] = { capability: answer[index * 3], risk: answer[index * 3 + 1], approved: answer[index * 3 + 2] === true }; });
        }
        await approvedRequest(`/api/mcp/${id}/enable`, { method: 'PATCH', body: JSON.stringify({ enabled, toolGrants, expectedToolSetDigest: server.toolSetDigest }) }, enabled ? 'Enable these exact reviewed MCP capabilities?' : 'Disable this MCP server?');
      }
      if (action === 'credentials') {
        const server = state.data.mcpServers.find(item => item.id === id);
        const web = server.transport === 'http';
        const answer = await modalRequest({ title: 'Update protected MCP credentials', message: 'Replace all saved credentials with the one below, or clear them. This disables the server until you discover and review its tools again. Values stay in this device OS vault.', accept: 'Update credentials', danger: true, fields: [
          ...(web ? [] : [{ label: 'Environment variable', placeholder: 'API_TOKEN' }]),
          { label: web ? 'Bearer token' : 'Protected value', type: 'password' },
          { label: 'Clear all saved credentials', type: 'checkbox', value: false }
        ] });
        if (!answer) return;
        const [name, value, clear] = web ? ['bearer', ...answer] : answer;
        if (!clear && (!name.trim() || !value)) throw Error(web ? 'Enter a bearer token or clear the saved credentials.' : 'Enter a protected name and value, or choose Clear all saved credentials.');
        const secrets = clear ? {} : { [name.trim()]: value };
        await approvedRequest(`/api/mcp/${id}/secrets`, { method: 'PUT', body: JSON.stringify({ secrets }) }, 'Update protected credentials and disable this server for review?');
      }
      if (action === 'remove') { const accepted = await modalRequest({ title: 'Remove this MCP server?', message: 'Its configuration and protected credential will be deleted from this device.', accept: 'Remove server', danger: true }); if (!accepted) return; await approvedRequest(`/api/mcp/${id}`, { method: 'DELETE', body: '{}' }, 'Approve removal once?'); }
      await refresh();
    } catch (error) { await refresh().catch(() => {}); notify(error.message, true); }
    return;
  }
  const mcpTaskButton = event.target.closest('[data-mcp-task-action]');
  if (mcpTaskButton) {
    const serverId = mcpTaskButton.dataset.mcpId; const taskId = mcpTaskButton.dataset.mcpTaskId;
    try {
      if (mcpTaskButton.dataset.mcpTaskAction === 'cancel') {
        await approvedRequest(`/api/mcp/${serverId}/tasks/${taskId}/cancel`, { method: 'POST', body: JSON.stringify({ approved: true }) }, 'Request cancellation of this remote MCP task?');
        await refresh(); return;
      }
      const snapshot = await api(`/api/mcp/${serverId}/tasks/${taskId}`);
      const requests = snapshot.remote?.inputRequests || [];
      if (snapshot.remote?.status === 'input_required' && requests.length) {
        const supported = requests.filter((request) => request.method === 'sampling/createMessage');
        if (supported.length !== requests.length) throw new Error('The task requested an input type HexiGrid does not support. No response was sent.');
        const values = await modalRequest({ title: 'Remote task needs your reply', message: 'The MCP server supplied this request. Treat it as untrusted content. HexiGrid will send only the text you enter below; it will not ask a model to answer automatically.', accept: 'Review & send reply', fields: supported.map((request) => ({ label: `Reply to ${request.id}`, description: request.messages.map((message) => `${message.role}: ${message.text}`).join('\n\n').slice(0, 12000), multiline: true, required: true })) });
        if (values) {
          const responses = Object.fromEntries(supported.map((request, index) => [request.id, values[index]]));
          await approvedRequest(`/api/mcp/${serverId}/tasks/${taskId}/respond`, { method: 'POST', body: JSON.stringify({ approved: true, responses }) }, 'Send your reviewed reply to this MCP task?');
        }
      } else {
        const body = snapshot.result === undefined ? JSON.stringify(snapshot.remote, null, 2) : JSON.stringify(snapshot.result, null, 2);
        await modalRequest({ title: `Remote task · ${snapshot.remote?.status || snapshot.task.status}`, message: body.slice(0, 12000), accept: 'Done' });
      }
      await refresh();
    } catch (error) { notify(error.message, true); }
    return;
  }
  const toolButton = event.target.closest('[data-mcp-use]');
  if (toolButton) {
    const server = state.data.mcpServers.find((item) => item.id === toolButton.dataset.mcpUse); const tool = server?.tools.find((item) => item.name === toolButton.dataset.mcpTool); if (!tool) return;
    const properties = tool.inputSchema?.properties || {}; const required = new Set(tool.inputSchema?.required || []);
    const fields = Object.entries(properties).slice(0, 30).map(([name, schema]) => ({ label: schema.title || name, placeholder: schema.description || '', required: required.has(name), multiline: schema.type === 'object' || schema.type === 'array', value: schema.default === undefined ? '' : typeof schema.default === 'string' ? schema.default : JSON.stringify(schema.default) }));
    try {
      const values = await modalRequest({ title: tool.name, message: tool.description || `Run a tool from ${server.name}.`, accept: 'Review & run', fields }); if (!values) return;
      const input = {}; Object.keys(properties).slice(0, 30).forEach((name, index) => { const schema = properties[name]; const value = values[index]; if (!value && !required.has(name)) return; if (schema.type === 'number' || schema.type === 'integer') input[name] = Number(value); else if (schema.type === 'boolean') input[name] = /^(true|yes|1)$/i.test(value); else if (schema.type === 'object' || schema.type === 'array') { try { input[name] = JSON.parse(value); } catch { throw new Error(`${name} needs valid JSON.`); } } else input[name] = value; });
      const result = await approvedRequest(`/api/mcp/${server.id}/call`, { method: 'POST', body: JSON.stringify({ tool: tool.name, input }) }, `Run ${tool.name} through ${server.name}?`);
      if (result.result?.task?.recordId) await modalRequest({ title: `${tool.name} accepted`, message: 'The MCP server accepted this background task. Its reference is saved on this device. Use Check from this server’s task list to read progress or provide owner-reviewed input.', accept: 'Done' });
      else { const output = JSON.stringify(result.result, null, 2).slice(0, 12000); await modalRequest({ title: `${tool.name} completed`, message: output, accept: 'Done' }); }
      await refresh();
    } catch (error) { notify(error.message, true); }
  }
});

window.HexiGridOpenAgentInvitation = () => {
  if (isStandaloneBrowser() && phoneAgentLinkPanel.hidden) return document.querySelector('#agentLinkFeedback').focus();
  if (!phoneAgentLinkPanel.hidden) {
    pairingProviderControl.value = '';
    pairingProviderControl.dispatchEvent(new Event('change'));
    pairingProviderControl.focus();
    return;
  }
  document.querySelector('#startAgentPairing').focus();
};
function focusPhoneLinkSetup() {
  const start = phoneAgentLinkPanel.querySelector('#phoneAgentLinkStart');
  const login = phoneAgentLinkPanel.querySelector('#phoneAgentLinkLogin');
  const line = phoneAgentLinkPanel.querySelector('#phoneAgentLinkStatus');
  const target = !start.disabled ? start : !login.hidden ? login : phoneLinkConnected ? phoneAgentLinkPanel.querySelector('#phoneAgentLinkAgent') : line;
  if (target === line) line.tabIndex = -1;
  phoneAgentLinkPanel.scrollIntoView({ block: 'center' });
  target.focus({ preventScroll: true });
}
async function phoneLinkReadyForInvitation(action) {
  await refreshPhoneAgentLinkStatus(action);
  if (phoneLinkConnected) return true;
  focusPhoneLinkSetup();
  return false;
}
window.HexiGridOpenIlanderSync = (provider = 'ilands') => {
  if (isStandaloneBrowser()) return window.HexiGridPairProvider(provider);
  pendingPairingProvider = provider;
  const setup = document.querySelector('#ilanderTailnetSetup');
  setup.hidden = false;
  showView('tailscale');
  renderTailnetLink();
  document.querySelector('#ilanderRecheckTailscale').focus();
};
document.querySelector('#ilanderRecheckTailscale').addEventListener('click', () => {
  void checkTailnetLink({ retry: true });
});
document.querySelector('#ilanderContinueSync').addEventListener('click', async () => {
  document.querySelector('#ilanderTailnetSetup').hidden = true;
  showView('integrations');
  await window.HexiGridPairProvider(pendingPairingProvider);
  await inviteDesktopAgent(pairingButton, document.querySelector('#agentLinkFeedback'), pendingPairingProvider);
});
const pairingProviderControl = document.querySelector('#agentPairingProvider');
const pairingButton = document.querySelector('#startAgentPairing');
const standaloneWithoutLink = isStandaloneBrowser() && !standaloneAndroidIntegrations;
if (standaloneWithoutLink) {
  pairingProviderControl.closest('.module-actions').hidden = true;
  const note = document.querySelector('#agentLinkFeedback');
  note.tabIndex = -1;
  note.insertAdjacentHTML('afterend', standalonePairingHelp());
  document.querySelector('#agentLinks').hidden = true;
}
const pairingOptions = import('/workspace-navigation.mjs').then(({ agentPairingOptions }) => {
  pairingProviderControl.replaceChildren(new Option('Choose an agent platform', ''), ...agentPairingOptions.map(item => new Option(item.label, item.view)));
  return agentPairingOptions;
});
pairingButton.disabled = true;
pairingProviderControl.addEventListener('change', () => {
  void updatePhoneInvitationButton(true);
  void pairingOptions.then(items => {
    const item = items.find(option => option.view === pairingProviderControl.value);
    pairingButton.disabled = !item;
    pairingButton.textContent = item && !item.privatePairing ? 'View connection options' : 'Pair Link';
  });
});
window.HexiGridPairProvider = async provider => {
  const item = (await pairingOptions).find(option => option.privatePairing === provider);
  if (!item) return;
  showView('integrations');
  pairingProviderControl.value = item.view;
  pairingProviderControl.dispatchEvent(new Event('change'));
  if (!phoneAgentLinkPanel.hidden) return focusPhoneLinkSetup();
  if (standaloneWithoutLink) return window.HexiGridOpenAgentInvitation();
  pairingButton.focus();
};
document.addEventListener('click', event => {
  const remote = event.target.closest('[data-dot-relay]');
  if (remote) {
    const feedback = remote.parentElement.querySelector('[data-dot-feedback]');
    if (remote.dataset.dotRelay === 'sender') {
      if (desktopBridgeActionBusy) return;
      desktopBridgeActionBusy = true;
      remote.disabled = true;
      void (async () => {
        const address = await modalRequest({
          title:'Add Gmail sender', accept:'Connect Gmail',
          message:'Choose a Google account for HexiGrid to send wake notices from. Allow sending email when Google asks. The receiving inbox is selected separately for each Dot.',
          fields:[{type:'email', label:'Gmail sending address', required:true, maxLength:254}]
        });
        if (!address || !remote.isConnected) return;
        const {accounts,available} = await api('/api/chat-email?dotSetup=1');
        if (!available) throw Error('Gmail is unavailable on this PC.');
        const email = address[0].trim().toLowerCase();
        const saved = accounts.find(a => a.sender.toLowerCase() === email);
        if (saved) {
          feedback.dataset.dotSender = saved.account;
          feedback.textContent = 'This Gmail sender is already connected. It is selected for your next invitation.';
          return;
        }
        await window.hexigridDotMail.connectBeforePairing(remote,feedback,email);
      })().catch(error => {feedback.textContent = error.message;})
        .finally(() => {desktopBridgeActionBusy = false;remote.disabled = false;});
      return;
    }
    if (remote.dataset.dotRelay === 'stop') {
      void api('/api/network/dot-relay', {method:'DELETE'}).then(()=>{feedback.textContent='Dot relay stopped.'}).catch(e=>{feedback.textContent=e.message});
      return;
    }
    return void inviteDesktopAgent(remote,feedback,'dot',false,true);
  }
  const local = event.target.closest('[data-dot-local]');
  if (local) return void inviteDesktopAgent(local, local.parentElement.querySelector('[data-dot-feedback]'), 'dot', true);
  const button = event.target.closest('[data-provider-pair]');
  if (button?.dataset.providerPair === 'dot' && isHostBrowser() && phoneAgentLinkPanel.hidden) {
    const feedback = button.parentElement.querySelector('[data-dot-feedback]');
    if (feedback) return void inviteDesktopAgent(button, feedback, 'dot');
  }
  if (button) void window.HexiGridPairProvider(button.dataset.providerPair);
});
document.querySelector('#startAgentPairing').addEventListener('click', event => {
  const button = event.currentTarget;
  const view = pairingProviderControl.value;
  void pairingOptions.then(items => {
    const item = items.find(option => option.view === view);
    if (!item) return;
    if (!item.privatePairing) return showView(item.view);
    if (!phoneAgentLinkPanel.hidden) return focusPhoneLinkSetup();
    return inviteDesktopAgent(button, document.querySelector('#agentLinkFeedback'), item.privatePairing);
  });
});

window.HexiGridManageAgentAccess = (linkId, { permissions = false } = {}) => {
  const link = state.data?.agentLinks?.find(item => item.id === linkId &&
    (item.authorizationStatus || item.status) === 'connected');
  if (!link?.agentId || !state.data.agents.some(agent => agent.id === link.agentId)) {
    feedback('This connection is no longer available. Check the profile in Agents.', true);
    return;
  }
  if (permissions || link.purpose === 'profile-return' || (window.HexiGridAndroidProviderHttp && isStandaloneBrowser())) {
    return openAgentModal(link.agentId, { section: 'permissions' });
  }
  showView('device-sharing');
  desktopBridgeSelection = linkId; desktopBridgeSelectionTouched = true;
  renderDesktopBridge();
  const picker = document.querySelector('#desktopBridgeLink');
  picker?.focus({ preventScroll: true });
  picker?.scrollIntoView({ block: 'nearest' });
};
