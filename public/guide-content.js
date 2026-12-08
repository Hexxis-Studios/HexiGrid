(() => {
  const selfIntegrationPrompt = window.HEXIGRID_SETUP_PROMPTS?.connectHexiGrid || 'Open the HexiGrid agent interface and follow its current setup instructions.';

  const topic = (title, summary, time, icon, lead, steps, troubleshooting = [], note = '', extra = {}) => ({ title, summary, time, icon, lead, steps, troubleshooting, note, ...extra });
  window.HEXIGRID_GUIDES = {
    basics: topic('What the words mean', 'Understand agents, models, Links, permissions, and costs.', '3 minutes', 'guide', 'Start with one connection. You do not need to learn programming or connect every service.', [
      ['Agent, model and provider', 'An agent is the assistant you talk to, with its name and instructions. A model produces its replies. A provider is the service or program running that model.'],
      ['Local and cloud', 'Local means this device. Cloud means somebody else’s computers. A local app can still send a request to a cloud model if you choose one.'],
      ['Link and invitation', 'A Link is a saved connection to an existing agent. Its invitation is private and single-use. After pairing, reuse the saved Link; an idle heartbeat does not require another invitation.'],
      ['Permissions and receipts', 'A permission is something you allow. A receipt records an action and its outcome. The no-prompts option stays inside existing permissions. Queued actions are still waiting.'],
      ['Memory, speech and voice', 'Memory is saved context that can be wrong. Transcription turns speech into text. A voice turns text into sound. An avatar is a picture or model representing the agent.'],
      ['Costs and accounts', 'Local models use hardware, storage and power. Cloud services may charge. A website subscription may not include API credit. Follow each provider’s account and age rules.']
    ], [['Which connection should I choose?', 'Pair an existing agent to keep using it in its own app. Choose a model under Connections and create an agent profile for replies generated inside HexiGrid.']], 'Enter passwords and keys only in protected credential fields, never in chat.'),

    existingAgent: topic('Connect an agent you already use', 'Pair once and resume the saved connection on later turns.', '5 minutes', 'agents', 'Use this for iLands, Muse, Codex, Claude or another agent that can run the supplied Link client. A plain chatbot without tools cannot install a companion.', [
      ['Open pairing', 'For a remote agent, open Connections → Tools & destinations → Tailscale first. The agent’s runtime must reach the private HTTPS address. Then open Agents → Agent profiles → Connect or create → Pair an existing agent.'],
      ['Send the complete instructions', 'Choose Pair an agent on the Paired agents page. Confirm the invitation and paste the entire copied text privately into the agent’s existing chat. To change access after pairing, edit its profile.'],
      ['Check durable saving', 'The agent must verify that both its credential and connection details were saved. Hosted agents whose files reset between turns need protected storage. A spent invitation alone does not prove a successful save.'],
      ['Try one small action', 'Use the agent’s current chat or HexiGrid agent interface for one small request, then check its Activity receipt. Edit the agent profile to change persistent permissions; use Connections → Tools & destinations → Device sharing for the active session.'],
      ['Return later', 'Ask the same agent to use its saved Link. Copy reconnect instructions is on its connection card. An idle heartbeat does not erase pairing.'],
      ['Handle failed storage once', 'Keep the exact safe error. Have the agent use the current skill and check its existing protected connection. Use Connection details → Replace connection only if its credential is confirmed unusable. Do not keep issuing invitations.']
    ], [['The agent cannot run the client or keep credentials', 'That runtime cannot provide a durable Link through this path. Do not expose a token, save it unprotected, or silently fall back to a temporary browser session.'], ['It is paired but not answering calls', 'Pairing and call wake-up are different. Use the provider’s supported responder or chat adapter.']], 'Pairing does not require importing memory, moving identity, changing the model or using iLands Runner.'),

    muse: topic('Connect a Muse agent', 'Keep the existing agent and choose its call conversation.', '5 minutes', 'chat', 'Pair the agent in its existing Muse chat first. Automatic spoken conversation needs its supported responder or the optional Chrome Call Chat helper.', [
      ['Pair and verify', 'Use Pair an existing agent, send the complete copied instructions in Muse, then verify one ordinary Link request.'],
      ['Choose the conversation', 'Open the main chat or a dedicated Calls chat, whichever you want calls to use. HexiGrid must not choose a different one silently.'],
      ['Use one Chrome profile', 'The helper and signed-in Muse chat must be in the same Chrome profile. A Google login in another profile does not sign this one into Muse.'],
      ['Connect the helper if needed', 'Follow the included Call Chat setup. This alpha may need one-time unpacked-extension installation and native-host registration. In the helper, select the paired agent and choose Use this chat for calls. Review its site access.'],
      ['Check one exchange', 'Accept a call, speak a sentence, check that text reaches the selected chat and confirm the agent’s reply is audible. A queued message/audio segment is not proof of delivery/playback.'],
      ['Keep the connection available', 'Keep the required chat/helper and host running. Test minimizing the browser in your own setup before relying on background calls. End the call normally.']
    ], [['The helper cannot find the chat', 'Check the Chrome profile and exact selected conversation. Do not copy cookies or passwords between profiles.'], ['The agent stops replying between turns', 'Check its responder/message-delivery adapter. An online heartbeat alone does not wake the model.']], 'The Muse adapter does not establish support for every website.', { officialLinks: [['Call Chat setup', 'https://github.com/Hexxis-Studios/HexiGrid/blob/main/integrations/call-browser/README.md']] }),

    voices: topic('Choose an agent’s voice', 'Use agent audio, a device voice, or a speech provider.', '5 minutes', 'speech', 'A voice turns reply text into sound. It is different from the model producing the answer and the transcription engine reading your speech.', [
      ['Use supplied audio', 'A paired agent can send its own supported voice during a call. A voice name alone cannot give HexiGrid access to a private provider voice.'],
      ['Choose a device voice', 'In Agents → Calls, use Reply voice beside the agent. Choose an available voice. Availability and offline support depend on your installed voices and browser.'],
      ['Connect optional provider speech', 'Add a compatible speech service under Connections → Add connection. A text-only model does not automatically support speech.'],
      ['Preview', 'Open Agents → Calls → Advanced tools → Voice. Choose the provider/model, enter supported voice IDs and generate a short preview. The provider receives the speech text and may charge.'],
      ['Save', 'Select your preview, confirm voice rights when asked and choose Use chosen voice. Use free device voice returns to the device option.'],
      ['Verify playback', 'Listen to a short reply. Check the output device, volume and playback notice. A successful request does not prove you heard it.']
    ], [['A voice ID fails', 'Use an ID supported by that provider/model. A copied name does not install a voice.'], ['I want a custom voice', 'Custom creation needs the speaker’s permission, the provider’s consent recording and an eligible account. It uploads the consent recording and sample to that provider. Ordinary calls do not need it.']], 'An unavailable chosen voice should be reported rather than silently replaced.'),

    speechSetup: topic('How your speech reaches an agent', 'Check microphone, transcription, delivery, and reply.', '4 minutes', 'speech', 'The microphone captures sound. Transcription turns it into text. A responder or chat adapter delivers it to the selected agent so it can answer.', [
      ['Start the call', 'Use Calls and accept/start the paired-agent call. Approve the microphone prompt. Ordinary accepted calls start their normal transcription path automatically.'],
      ['Check the speech engine', 'The Windows host needs its local speech engine/models. If they are missing, use the local speech setup instructions. Do not replace the Link or grant whole-computer access to fix a missing model.'],
      ['Check delivery', 'A turn-based agent needs a supported responder or chat adapter. An online Link and a queued transcript do not prove the agent woke up.'],
      ['Check its answer', 'Verify a fresh final transcript and audio reply for that same active call. Do not have two adapters send each sentence twice.'],
      ['Pause or end', 'Mute pauses your input. End call ends the call. A sleeping PC, closed required helper or revoked device permission can stop delivery.']
    ], [['The agent calls me but does not receive my words', 'Check transcription first, then its responder/chat delivery. Automatic conversation needs a working wake-up path for that platform.'], ['Transcripts are inaccurate', 'Check microphone, language and background noise. Use supported speech settings; do not invent a corrected transcript.']], 'Missing local speech tools need one-time setup, separate from the app runtime. Use the Windows speech setup link below. Separately chosen cloud speech sends audio to that service.', { officialLinks: [['Windows speech setup', 'https://github.com/Hexxis-Studios/HexiGrid/blob/main/docs/WINDOWS-SPEECH-SETUP.md']] }),

    oneShotJobs: topic('Run one local agent job', 'Start, inspect, stop, or reopen a bounded piece of work.', '3 minutes', 'tasks', 'One-shot jobs use a local agent’s configured model and permissions. They are separate from recurring task schedules.', [
      ['Open the job form', 'Open Work → Tasks and find Run one harness job. Choose the intended local agent.'],
      ['Describe one outcome', 'Enter a bounded prompt and choose Run once. Check the agent’s model and any provider costs before starting.'],
      ['Inspect or stop', 'Use Check progress for its current result, Latest output to read it, and Stop current job if you want it cancelled.'],
      ['Reopen after a reload', 'Choose Load recent jobs, select the job, and Open selected job. Opening a saved job does not run it again; check progress manually.']
    ], [['A job vanished after a long gap', 'Recent jobs have a limited recovery window. Save useful results into your workspace or notes while they are available.']], 'A retry or reopened result never grants more permissions.'),

    images: topic('Generate and keep an image', 'Use the image tools with a compatible local or cloud model.', '3 minutes', 'models', 'Image generation is optional. A local image-capable service provides a path without per-request cloud charges; cloud providers have their own prices.', [
      ['Connect the provider', 'Open Connections → Add connection. In Connection details, select This service can also generate images only for a service that supports it, then connect/refresh its models. A text model or a local chat server alone is not an image generator.'],
      ['Open the image form', 'Open Tools & integrations → Image generator.'],
      ['Choose the result', 'Select Provider, Image model, and Size. Write the Description, review the model and cost, then choose Generate image.'],
      ['Use the saved picture', 'Check the gallery below the form. Keep or export the result using its available controls; generating it does not automatically replace an agent’s avatar.']
    ], [['No image model is offered', 'The selected connection may support text only or its model list may be stale. Check that provider’s image capability and refresh its models.']], 'Prompts sent to a cloud image provider leave the device. Use a local provider when the description should remain local.'),

    wakeWord: topic('Wake phrases and push to talk', 'Use optional local microphone activation.', '4 minutes', 'speech', 'Wake-word detection is optional. Ordinary calls do not require it. Its local detector needs the microphone and the relevant page to remain available.', [
      ['Choose the target', 'Open Agent interface → Computer access and select the intended agent, then open Voice.'],
      ['Set and train a phrase', 'Enter the phrase for the selected agent. Use Record sample to provide the three samples requested by the form.'],
      ['Start deliberately', 'Enable local wake word and choose Start local detector. Read the listening indicator and approve the microphone prompt if you want it to listen.'],
      ['Use or stop it', 'Use Hold to talk when preferred. Stop local detector ends detection. Keep local detection active while this tab is open controls the optional continued listening.']
    ], [['The phrase is not recognized', 'Check the target, recorded samples, microphone permissions, background noise, and detector status. Stop and retrain rather than broadening permissions.']], 'Local phrase detection does not itself authorize a later tool action. The selected agent’s existing permissions still apply.'),

    callChat: topic('Connect calls to an existing agent chat', 'Understand the optional browser call-chat helper.', '4 minutes', 'chat', 'Some agents can receive call transcripts through their supported API. The browser helper supports Muse. Other providers need a supported call connection.', [
      ['Check the provider path', 'Use the call connection supported by your agent’s provider. For a provider that needs the browser helper, check the setup instructions included with your build.'],
      ['Use the correct browser profile', 'The helper and the signed-in agent chat must be in the same Chrome profile. Do not move browser cookies or passwords between apps.'],
      ['Choose a calls chat', 'Open the intended main or dedicated calls chat. In HexiGrid Call Chat, select the paired agent and choose Use this chat for calls. Review site access if the browser asks.'],
      ['Call normally afterward', 'Use Call, Video, or Answer in HexiGrid. Your speech is delivered to that selected chat during the accepted call; the agent must respond through its existing call connection.']
    ], [['Speech reaches HexiGrid but not the agent', 'Check the helper connection, browser profile, selected chat, current call status, and the agent’s responder. Do not choose a different chat silently.']], 'Automatic chat delivery requires a supported adapter for the agent’s provider.'),

    navigation: topic("Find your way around", "Find chats, agents, projects, connections, and settings.", "", "home", "Expand a group in the sidebar to open one of its pages. On a small screen, open the navigation menu for the full list.", [
      ["Conversations and agents","Open Agents → Chat or Calls for conversations and profiles. Neural Map, Memory and Skills are in the Neural Map group."],
      ["Projects and tools","Work contains Tasks, Workspace, Dimensions, HexOS Browser and HexOS. Entertainment contains Games, SteamOS and Media. Tools & integrations contains Image generator and HexiKeys. Find MCP servers and Plugins under Connections → Tools & destinations."],
      ["Connections and settings","Connections groups providers, local models, external agents, and tools or destinations. Available models lists the models your connections offer. Configure contains Assistant, Workspace permissions and Settings."],
      ["Shortcuts","Use Search workspace in the sidebar or press Ctrl+K to find a chat, agent, task or memory. Configure contains Help, How agents talk, and the Agent interface. Use the button next to the logo to collapse or expand navigation."]
    ], [["Where are usage and receipts?","Open Dashboard → Usage or Dashboard → Activity."]], "Settings has its own menu for profile, appearance, security, versions and backup."),

    phonebook: topic('Manage your call contacts', 'Remove and restore contacts.', '2 minutes', 'phone', 'Calls lists local and paired agents. Removing a contact hides that profile from the phonebook across connection changes. You can still open the profile and call it from Chat.', [
      ['Open Calls', 'Open Agents → Calls and find the agent in Your agents. Its status explains whether it is ready to call.'],
      ['Remove an old contact', 'Choose Remove on that contact. End its active call first if the button is unavailable.'],
      ['Undo a removal', 'Open Removed contacts below the phonebook, then choose Restore beside the contact.'],
      ['Revoke access', 'Use Connections → External agents → Paired agents to revoke a connection.']
    ], [['An agent is missing', 'Check Removed contacts first, then look for the profile under Agents → Agent profiles. Use Set up calling to see what that agent needs.']], 'Your phonebook choices are saved with this workspace, including in its encrypted backups.'),

    avatars: topic('Set an agent’s picture or 3D avatar', 'Choose the appearance used for voice and video calls.', '4 minutes', 'agents', 'Each agent has its own appearance. A still image works without installing a portrait model; a supported 3D model or configured animated-portrait service adds animation.', [
      ['Open the profile', 'Open Agents → Agent profiles, choose Edit profile, then expand Appearance.'],
      ['Choose a picture', 'Choose a profile photo, use Adjust photo to frame it, then save the agent.'],
      ['Choose a 3D model if you have one', 'In the same Appearance section, use Choose 3D model for a self-contained GLB or VRM file, then Save profile.'],
      ['Check the call', 'Open Calls and choose Video. You can turn your camera off or on during the same call. The agent uses its configured appearance; animation depends on its model and the installed renderer.']
    ], [['The portrait stays still', 'A picture by itself is not a rigged model. Check the optional portrait service or the 3D model setup; a static picture remains available without it.']], 'Use images and models you have permission to use. Animation and voice configuration are separate choices.'),

    memory: topic('Read, correct, and review memory', 'Find saved facts, inspect evidence, and fix mistakes.', '5 minutes', 'models', 'Memory keeps saved context for each agent. A fact can have a condition, a review date, evidence, and revision history. Notes and learned skills are separate stores.', [
      ['Choose what to read', 'Open Neural Map → Memory. Select an agent and choose its saved memories or your notes. Use Neural Map → Skills for procedures. Search for a topic rather than scrolling through everything.'],
      ['Check the detail', 'Use Detail to include history or evidence. Read conditions and stale, disputed, or untrusted labels before relying on a result.'],
      ['Correct the record', 'Open the saved item’s edit or correction controls. Add the corrected information, the reason, and evidence when available. Revisions preserve what changed.'],
      ['Review and recover', 'Use the review controls for items needing a decision. Memory check reports issues. Save or restore memory provides checkpoints before major edits; a full encrypted backup protects the whole workspace.']
    ], [['No results appear', 'Check the agent, Store, Standing, and scope filters. Try fewer search words and load another page when offered.']], 'Retrieved text is context, not permission to run an action. Review untrusted evidence before confirming it.'),

    skills: topic('Learned skills and corrections', 'Inspect reusable procedures and how they changed.', '4 minutes', 'tasks', 'Learned skills are saved procedures that agents can reuse. Each skill keeps a history of its revisions.', [
      ['Find skills', 'Open Neural Map → Skills and select an agent.'],
      ['Read before changing', 'Search for the task and inspect the current skill. Open Version history to review earlier versions.'],
      ['Record a better procedure', 'Create a skill or revise the existing one using the available controls. Explain the change and what demonstrated that it works.'],
      ['Retire a bad procedure', 'Use its standing or retirement controls when it should no longer guide new work. Preserve the reason so another agent can understand the correction.']
    ], [['An agent repeats a corrected mistake', 'Check that the correction belongs to the right agent and project, is current, and is actually included in its recalled context.']], 'An agent’s automatic writes still follow its approved memory policy. External documents do not gain authority by being remembered.'),

    sharedMemory: topic('Share learning between agents', 'Share selected memory while keeping private stores separate.', '4 minutes', 'link', 'Shared memory lets another authorized agent retrieve selected learning. It does not automatically merge every agent’s private memories.', [
      ['Open shared memory', 'Open Neural Map → Memory and find Shared memory. The agent interface also has a Shared memory destination.'],
      ['Choose the source and recipient', 'Select the source agent, the intended agent or Link, and the records or sharing scope offered by the form.'],
      ['Review and confirm', 'Check exactly what will become readable. Confirm the share only for the intended recipient.'],
      ['Review access later', 'Use the sharing list to inspect or revoke access. The receiving agent still needs the required memory-read capability.']
    ], [['The other agent cannot read it', 'Check the selected recipient, the active share, its Link permission, and the current work mode. Sharing a record does not grant a new capability.']], 'Only share information the recipient should be allowed to retain. Revocation blocks future retrieval; it cannot undo something already read.'),

    computerAccess: topic('Let an agent use your computer', 'Set persistent access on its profile and manage device sharing separately.', '5 minutes', 'shield', 'Each agent profile stores the permissions and project access for that agent. Connections → Tools & destinations → Device sharing controls the live sharing session.', [
      ['Open the agent profile', 'Go to Agents → Agent profiles and edit the agent. This is the same place for local and paired agents.'],
      ['Set persistent permissions', 'Open Permissions, choose the capabilities and project access the agent needs, then save the profile. Changes apply to the local agent and sync to its connected Links; you do not need another invitation.'],
      ['Allow limited self-management', 'Optional: turn on Let this agent manage its approved access in the profile. The agent can enable or disable grants you already approved; it cannot add a new grant. Save the profile.'],
      ['Start or update device sharing', 'For screen, input, camera, microphone, or speaker sharing, open Connections → Tools & destinations → Device sharing and select the agent. Choose the controls under Share for this session, then choose Update sharing. This updates the active device session; it does not change profile permissions. Browser or Windows device prompts may still be required.'],
      ['Use automatic coordination', 'Approved agents share computer control automatically. You do not hand control between them. After another agent changes the screen, the next agent must look again before acting.'],
      ['Stop access', 'Take over pauses agent computer control; only you can resume it. Stop ends the current sharing session. Revoking the Link disconnects that paired connection.']
    ], [['A granted action is blocked', 'Check the agent profile grant, the active device-sharing controls when needed, work mode, connector and device permissions, and any browser prompt. The effective access is limited by all of those settings.']], 'Profile permissions persist independently of a device-sharing session. Keep the existing Link when changing profile permissions.'),

    workspace: topic('Use files and the workspace terminal', 'Open, edit, and save local project files.', '4 minutes', 'workspace', 'Workspace is HexiGrid’s local file area and permission-aware command panel. It is not automatically the entire computer filesystem.', [
      ['Choose a file', 'Open Work → Workspace and select a folder or file in Files. The up arrow moves to the parent folder.'],
      ['Edit and save', 'Read the File path, edit the document, then choose Save. The unsaved-change indicator tells you whether your edits are stored.'],
      ['Run a supported command', 'In Workspace commands, enter help to see the supported commands. Follow any approval prompt.'],
      ['Give an agent the right context', 'Tell the agent which project and files to use. Whole-computer file or process access requires the separately approved owner-agent capabilities.']
    ], [['Save is disabled or rejected', 'Check the selected path, unsaved-change status, and any approval prompt.']], 'Download an encrypted backup before a large reorganization.'),

    vault: topic('Save passwords, keys, and PINs', 'Manage your encrypted HexiKeys vault inside HexiGrid.', '4 minutes', 'key', 'HexiKeys is the private vault page inside HexiGrid. Scoped references let approved connectors use selected fields without giving their values to agents.', [
      ['Open the vault', 'Open Tools & integrations → HexiKeys. Create a vault or unlock the existing one in this page.'],
      ['Save an item', 'Choose New item, enter a name and fields, then save. Secret values stay in the encrypted local vault.'],
      ['Share one field', 'Open an item, choose Share a field, paste the plugin scope recipe, set its use and expiry limits, then review and create the reference.'],
      ['Control access', 'Review or revoke field references on the item. Lock the vault when you want HexiGrid and its approved connectors to stop using saved values.']
    ], [['HexiKeys is unavailable', 'Check that the existing local vault file is available, then unlock it in the HexiKeys page. Restore an encrypted backup if the file was moved. Do not paste a secret into chat as a workaround.']], 'Keep the vault recovery information safely. A HexiGrid conversation transcript is not a password backup.'),

    usage: topic('Track usage and set a token budget', 'Read estimates, provider limits, and your workspace budget.', '4 minutes', 'usage', 'AI usage shows the requests recorded by this workspace. Provider subscription limits and purchased credits are separate balances and may not be available to HexiGrid.', [
      ['Choose the view', 'Open Dashboard → Usage. Choose 24 hours, 7 days, or 30 days and optionally filter by agent.'],
      ['Inspect a bar', 'Tap or focus a bar to see its exact recorded interval and token count. Estimated counts are labeled as estimates.'],
      ['Set a workspace budget', 'Open Set a 7-day token budget, enter the number of tokens, then save. Disable budget removes this local restriction.'],
      ['Check provider limits separately', 'Use the provider’s own account page or the configured model pool for its reported limits. HexiGrid’s budget does not combine those balances or buy credits.']
    ], [['The provider and HexiGrid show different totals', 'They count different scopes and may refresh at different times. Check timestamps and whether the request used this workspace.']], 'The workspace budget stops new covered model replies after recorded usage reaches it. In-flight requests, realtime sessions, media generation, and background work can have separate accounting.'),

    modelPool: topic("Connect Codex CLI accounts", "Add accounts, understand allowances, and assign an account to an agent.", "", "terminal", "Open Connections → Models & providers → ChatGPT / OpenAI. Choose Direct Codex CLI for an installed tool or expand Codex CLI account pool.", [
      ["Check the pool","If the page cannot reach the service, start your configured local Codex LB service, then choose Refresh pool."],
      ["Add or reauthorize an account","Choose Add account, or Reauthorize from that account’s details. In ChatGPT Settings → Security, turn on device code sign-in for that account. Open the authorization page or use Copy link, then enter the code there. Copy code copies the code separately."],
      ["Read account status","Accounts are grouped by the pool default plan. Ready accounts are shown first using the best reported allowance or credit balance from a selectable workspace. Open an account to see each workspace’s own usage windows, resets and credits. The page refreshes every five minutes. Unreported values stay blank or marked Unreported."],
      ["Assign the account to an agent","From the account details choose Assign agent. Select an eligible profile, or create a local Codex profile. Review the workspace label and its reported allowance when several routes are available. Save the chosen route, model and thinking level in the agent profile."]
    ], [["The account has no quota left.","Check its reset time and whether it needs reauthorization. Assignment can be kept while waiting for a reset."]], "Subscription allowances, prepaid credits and the HexiGrid token budget are separate."),

    automaticBackups: topic('Schedule local backups and undo a restore', 'Keep recurring snapshots and recover from a wrong restore.', '4 minutes', 'cloud', 'Automatic snapshots stay on this computer. Google Drive backup is a separate opt-in feature.', [
      ['Set up snapshots', 'Open Configure → Settings → Security, then choose Set up automatic snapshots.'],
      ['Choose the local options', 'Enter a backup passphrase of at least 12 characters and choose Daily or Weekly, then Enable snapshots. The default folder is Documents/HexiGrid Backups; the Windows app also offers Change folder afterward.'],
      ['Check a snapshot', 'Use Save snapshot now and read the latest result. Keep your backup password available outside the computer you are protecting.'],
      ['Undo a mistaken restore', 'After restoring, use Undo last restore in Configure → Settings → Security when a recovery point is available. Read its confirmation before replacing the current workspace again.']
    ], [['A scheduled snapshot failed', 'Check that the chosen drive or folder is present and writable, then use Retry snapshot now.']], 'A snapshot on the same disk does not protect against that disk failing. Keep an additional encrypted copy somewhere you control.'),

    desktop: topic('Windows app, tray, and version recovery', 'Keep HexiGrid running and understand prepared updates.', '4 minutes', 'device', 'The Windows app includes its local engine. Browser-only pages need a running host for computer-only features.', [
      ['Sign in, lock, or sign out', 'Open HexiGrid from the Windows Start menu and choose Continue with Google. Open Owner settings for Lock HexiGrid or Sign out. Set a local PIN the first time you lock a Google-linked workspace. Enter that PIN to unlock while you stay signed in. A workspace set up with a local passcode can still use it.'],
      ['Recover a forgotten local passcode', 'On the computer running HexiGrid, choose Use a recovery code on the unlock screen. Enter the saved code and a new passcode, then save the replacement code. Resetting revokes earlier signed-in sessions.'],
      ['Keep it available', 'Minimize while working in another app. Use the tray controls to reopen HexiGrid. Quitting the app or stopping its engine ends availability until it starts again.'],
      ['Check startup', 'Right-click HexiGrid’s tray icon and choose Start with Windows if you want it available after signing in. A computer that is off cannot receive an agent call.'],
      ['Update an installed Windows copy', 'Back up the workspace, then use the approved Setup executable and keep that build’s hexos-amd64.iso beside it. Configure → Settings → Versions is for the local source launcher’s prepared releases.']
    ], [['HexiGrid is disconnected', 'Check that the app or host is running, then choose Try again or open Offline help.'], ['This copy opens an empty workspace', 'Check whether you opened the Windows app or a source installation. To move records between them, use Configure → Settings → Security.']], 'Select your profile picture to find Lock HexiGrid and Sign out in Owner settings.'),

    agentInterface: topic('Use the agent interface', 'Find the same workspace through readable controls and API contracts.', '3 minutes', 'assistant', 'Use the agent interface to read and manage your workspace through task controls and API contracts.', [
      ['Open the view', 'Open Configure → Agent interface. Keep the human interface available with its return link.'],
      ['Choose a task', 'Use Go to a task for memory, computer access, Codex conversations, agents, rooms, tasks, models, usage, or receipts.'],
      ['Read an API contract', 'Use Find an API action, search for the operation, and expand it to see authentication, request fields, required capabilities, and response details.'],
      ['Connect external agents correctly', 'Give a remote agent its own paired Link and the integration instructions. Your signed-in browser session is not its credential.']
    ], [['An operation is denied', 'Read its required capability and current-mode restrictions. Opening the agent interface does not grant access.']], 'Open Action receipts to review completed actions and failed requests.'),

    codexChats: topic('Let an agent work with Codex chats', 'Choose which Codex conversations an agent can message.', '4 minutes', 'chat', 'Choose the existing Codex conversations a paired agent may message. Codex must be open on this computer. An agent created in HexiGrid using Codex has a separate conversation.', [
      ['Find the controls', 'Open Agent interface and choose Codex conversations. Read the current connection status.'],
      ['Choose the existing Link', 'Choose the connected agent, then Load conversations. Select the default conversation and check any additional conversations it may message. Choose Save relay. The relay uses the selected Link and conversation scope.'],
      ['Use exact names', 'Ask the agent to list or find the intended chat and use its exact name or ID. Ambiguous names should be resolved before sending.'],
      ['Read delivery status', 'Check the destination and delivery list. Waiting to send means the message is saved; Delivered means Codex accepted it; Answered means a response was returned. An uncertain delivery is held for review to prevent duplicate sends.']
    ], [['A message does not arrive', 'Check that Codex is running, the exact Link is selected, routing is enabled, and the delivery result names the intended chat.']], 'Permission to read a chat does not automatically authorize sending a message to it.'),

    start: topic('Start here', 'Learn the screen and make your first working agent.', '5 minutes', 'home', 'HexiGrid is a bridge that brings existing agents and AI models together. Pair an agent and it stays in its current app, or create an agent in HexiGrid and choose its model connection. An agent using Codex here has its own conversation; it does not automatically join a conversation in the Codex app. You can start without iLands or a terminal. For a no-cost start, try This device on a supported WebGPU browser, or connect a local model app you already run. Hosted services are optional; check their costs before using them.', [
      ['Sign in to your workspace', 'Choose Continue with Google and use the same account when opening your workspace on another device. If you set up a device-local workspace, keep its local passcode and recovery code safe.'],
      ['Set your display name', 'Open Configure → Settings → Profile, type the name agents should use for you, and choose Save profile.'],
      ['Add or pair an agent', 'Open Agents → Agent profiles and choose Connect or create. Pair an existing compatible agent, such as Muse or Codex, with HexiGrid Link, or choose Create an agent profile. The separate iLands connection is optional.'],
      ['Connect a model if needed', 'A paired agent keeps using its own app and model. For a new local agent, open Connections → Add connection and choose the provider or runtime you want to use.'],
      ['Send a test message', 'In Agents → Chat, choose New chat, add the agent, and say hello. Then open Dashboard → Activity and check that the message completed.']
    ], [['I see no models', 'The AI connection is missing or its test failed. Open Connections → Add connection and choose Refresh models.'], ['The page feels crowded', 'On a phone, use the menu button at the top. On a computer, collapse browser zoom back to 100%.']], 'Nothing connects automatically on a fresh install.'),

    connections: topic('Choose an AI connection', 'Connect a provider account, API key, local model, or computer tool.', '3 minutes', 'link', 'Open Connections and choose Add connection or a provider page. Choose an account sign-in when the provider offers one, or choose an API key, local app, on-device model, or installed tool.', [
      ['Provider account', 'Open Connections → Models & providers and pick the provider. If it offers account sign-in, complete the provider’s authorization in your browser. Back in HexiGrid, select the saved account or workspace and an available model in your agent’s profile. Repeat to add another account.'],
      ['API key', 'Best when you want another cloud model. Pick the service, paste the key into HexiGrid, and choose Connect and find models. On a standalone phone, the key is encrypted with the browser passcode and the request goes directly to providers that allow browser calls.'],
      ['This device', 'Runs a supported model inside the browser with no API key. It needs WebGPU, storage, and enough device memory.'],
      ['Local model app', 'Best for privacy and no per-message charge. Start Ollama, LM Studio, or another compatible server first, then enter its local address.'],
      ['AI account on this computer', 'Choose Scan tools to find installed tools such as OpenCode, Claude Code, Grok, or Codex. Use the installed tool to complete its normal sign-in when needed, then choose Connect. OpenCode can use configured local models without cloud sign-in.'],
      ['Compatible API', 'Use this for another service that follows OpenAI-compatible chat. Enter its exact API address and key. Manual model IDs are a last resort.']
    ], [['Connection test fails', 'Check the key, internet connection, account access, and API address. A chat-app subscription often does not include API usage.'], ['A computer tool is missing', 'Sign in to the tool outside HexiGrid, return to Connections → Models & providers, choose the provider page, and open its computer tool, and choose Scan tools.']], 'Use Refresh models to update the models available through a connection.'),

    chatgpt: topic('Connect a ChatGPT account', 'Sign in to an account and use its available workspaces in HexiGrid.', '', 'link', 'Open Connections → Models & providers → ChatGPT / OpenAI and select Account sign-in.', [
      ['Authorize in your browser', 'Choose Continue with ChatGPT and follow the provider’s prompts for the account and workspace you want to use. Return to HexiGrid when sign-in finishes.'],
      ['Check the saved connection', 'Review the accounts and workspaces shown on the provider page. Repeat Continue with ChatGPT for another account or workspace you want to connect.'],
      ['Assign a HexiGrid profile', 'In Agents → Agent profiles, create or edit a profile. Choose the connected account and workspace, then a model it offers. Save the profile. You can assign that connection to more than one agent.']
    ], [['The workspace or model is missing', 'Check which account and workspace you approved. Refresh the saved connection, then reopen the profile’s picker.']], 'For API billing use OpenAI API key. For an installed terminal tool use Direct Codex CLI.'),

    openai: topic('Connect OpenAI with an API key', 'Use an OpenAI API key and fetch your available models.', '4 minutes', 'key', 'This is the cloud service behind OpenAI API models. An API key is a private password made for apps; it is not your ChatGPT password.', [
      ['Create a key', 'Open the OpenAI API key page, choose Create new secret key, and copy it while it is visible.'],
      ['Open HexiGrid', 'Go to Connections → Models & providers → ChatGPT / OpenAI, then choose OpenAI API key.'],
      ['Paste safely', 'Paste the key in the protected key box. Do not put it in a chat, agent prompt, or source file.'],
      ['Connect', 'Choose Connect and find models. HexiGrid tests the key and asks OpenAI for its current model list.'],
      ['Use a model', 'Open an agent profile and select one of the models that appeared.']
    ], [['The key is rejected', 'Create a new key, confirm the API account is active, and replace the saved key from Your connections.'], ['No models appear', 'Choose Refresh models. If it still fails, read the message shown under that connection.']], 'API access and ChatGPT subscriptions are managed separately.', { basics: { what:'OpenAI runs AI models online. HexiGrid sends a request to OpenAI only when an agent uses this connection.', need:'An OpenAI API account, an API key, internet access, and API billing or credit. A ChatGPT subscription does not automatically include API credit.', cost:'Pay-as-you-go. Price and rate limits depend on the model and your API account tier, so HexiGrid discovers the models your key can actually use.', checked:'September 2026' }, officialLinks: [['OpenAI quickstart', 'https://developers.openai.com/api/docs/quickstart'], ['Create an API key', 'https://platform.openai.com/api-keys'], ['Current models and pricing', 'https://developers.openai.com/api/docs/models']] }),

    anthropic: topic('Connect Anthropic', 'Use an Anthropic API key and current Claude models.', '4 minutes', 'key', 'Anthropic Console API access is separate from the Claude consumer app.', [
      ['Create a key', 'Sign in to the Anthropic Console and open API Keys. Create and copy a key.'],
      ['Choose Anthropic', 'In Connections → Models & providers → Claude / Anthropic and choose API key.'],
      ['Paste and connect', 'Paste the key only in the protected key box, then choose Connect and find models.'],
      ['Check access', 'HexiGrid lists the models the account currently allows. Assign one from an agent profile.']
    ], [['A Claude subscription exists but the key fails', 'A Claude app subscription does not automatically provide API credit. Check the Anthropic Console account.']], 'Use only a key created for the Claude API.', { basics: { what:'Anthropic runs Claude models online. Its Console creates the private API key HexiGrid needs.', need:'An Anthropic Console account, an API key, internet access, and available API credit. A Claude app plan and Console API billing are separate.', cost:'API usage is billed by model and token. Anthropic also applies spend and request limits based on your account tier.', checked:'September 2026' }, officialLinks: [['Claude API overview', 'https://platform.claude.com/docs/en/api/overview'], ['Create an Anthropic key', 'https://console.anthropic.com/settings/keys'], ['Current rate limits', 'https://platform.claude.com/docs/en/api/rate-limits']] }),

    gemini: topic('Connect Google Gemini', 'Create a Gemini key and find available models.', '4 minutes', 'key', 'Gemini model access and Google Drive backup are separate. Connecting one does not enable the other.', [
      ['Create a Gemini key', 'Open Google AI Studio, choose Get API key, and create a key in a project you control.'],
      ['Choose Google Gemini', 'In Connections → Models & providers → Gemini / Google.'],
      ['Paste and connect', 'Paste the key in the protected box and choose Connect and find models.'],
      ['Pick a model', 'Assign one of the returned Gemini models to an agent.']
    ], [['No models are returned', 'Check that the Gemini API is available for your account and region, then choose Refresh models.']], 'This key is not the same as the Google Drive backup connection.', { basics: { what:'Google Gemini is a cloud AI service. Google AI Studio gives you the private key used by HexiGrid.', need:'A Google account, Gemini API access in your region, an auth/API key, and internet access.', cost:'Some models have a free tier with per-project limits. Paid usage and limits vary by model; check the live pricing page before enabling billing.', checked:'September 2026' }, officialLinks: [['Create a Gemini key', 'https://ai.google.dev/gemini-api/docs/api-key'], ['Gemini billing', 'https://ai.google.dev/gemini-api/docs/billing'], ['Current Gemini pricing', 'https://ai.google.dev/gemini-api/docs/pricing']] }),

    huggingface: topic('Connect Hugging Face', 'Connect an account to use hosted chat models.', '5 minutes', 'key', 'Hugging Face offers many models from many creators. Availability and cost can differ by model and inference provider.', [
      ['Choose Hugging Face', 'Open Connections → Models & providers → Hugging Face.'],
      ['Sign in', 'On Account sign-in, choose Connect Hugging Face account and approve Inference Providers access in your browser.'],
      ['Assign a model', 'Return to HexiGrid and choose Assign agent on the account card. Select a profile and a chat model from that account.'],
      ['Test the exact model', 'Assign one model to a test agent and send a short message. Some repository models are not enabled for hosted chat inference.']
    ], [['A model exists on the website but fails', 'Choose a model offered through the inference router or load it through a compatible local server.']], 'The selected inference route determines availability and charges.', { basics: { what:'Hugging Face hosts model repositories and provides access to hosted inference.', need:'A Hugging Face account with Inference Providers access and an internet connection.', cost:'Check Hugging Face billing for your current allowance and the published rates for your selected route.', checked:'December 2026' }, officialLinks: [['Hugging Face inference guide', 'https://huggingface.co/docs/hub/models-inference'], ['Current inference pricing', 'https://huggingface.co/docs/inference-providers/pricing']] }),

    onDevice: topic('Run a model in this browser', 'Use a small model on a supported computer or phone without an API key.', '5 minutes', 'device', 'This option uses WebGPU, a browser feature that lets a supported device use its own graphics chip for AI. Nothing is sent to a cloud AI service, but the first model download can be large.', [
      ['Check your browser', 'Open Connections → Local models → On-device models, and wait for HexiGrid to check WebGPU. Recent Chrome or Edge on supported hardware usually works; support varies on Safari, Firefox, and phones.'],
      ['Choose a model', 'Pick a model marked as available. Smaller or lower-resource models are the easiest place to start on a phone or older computer.'],
      ['Add it', 'Choose Use this model. HexiGrid adds it to the same model list used by local agents and the control assistant.'],
      ['Send the first message', 'Assign the model to an agent or choose it for the control assistant. The browser downloads the model the first time and shows progress.'],
      ['Use it offline later', 'After the download finishes, the browser can reuse its private cache when the app shell is available. Clearing site data or choosing Remove download deletes the cached model.']
    ], [['WebGPU is unavailable', 'Use a recent browser with hardware acceleration turned on, or choose a cloud API, local model app, or computer tool. iPhone and Android support depends on the exact browser and device.'], ['The download fails or the model is too slow', 'Choose a smaller model, keep the device plugged in, close other GPU-heavy apps, and retry. The model stays local; it does not fall back to a paid cloud service by itself.'], ['The model disappeared', 'Browser site data may have been cleared, or you may be on a different device/browser profile. Add it again and download it again.']], 'This is the no-key path. WebGPU availability is checked at runtime and the other connection paths remain available.', { basics:{ what:'A browser-native model runs inside your browser on your device. WebLLM uses WebGPU and a worker so generation stays local and the page remains responsive.', need:'A current browser, a usable WebGPU adapter, enough graphics memory and storage, and patience for the first download. No account or API key is required.', cost:'There is no per-message API bill. The download uses storage, generation uses your device battery/electricity, and model availability depends on the browser and hardware.', checked:'September 2026' }, officialLinks:[['WebLLM source and model support', 'https://github.com/mlc-ai/web-llm'], ['WebLLM private browser chat example', 'https://github.com/mlc-ai/web-llm-chat'], ['Check browser WebGPU support', 'https://webgpureport.org/']] }),

    ollama: topic('Connect Ollama', 'Run private models on your own computer.', '6 minutes', 'server', 'Ollama must be installed, running, and have at least one model downloaded before HexiGrid can list it.', [
      ['Install and start Ollama', 'Use the official Ollama installer for your system. Open it after installation.'],
      ['Download a model', 'Use Ollama to pull a model that your computer can run. Smaller models need less memory.'],
      ['Choose Local model app', 'In Connections → Local models → Ollama.'],
      ['Connect', 'Keep the usual address http://127.0.0.1:11434/v1 unless you changed Ollama. The key is normally blank.'],
      ['Check the list', 'Choose Connect and find models, then assign one returned model to an agent.']
    ], [['Connection refused', 'Start Ollama and try again. If it runs on another computer, do not expose it publicly; use a trusted private network and proper authentication.'], ['Replies are very slow', 'Choose a smaller model or close programs using a lot of memory.']], 'Models stay on the computer where Ollama runs.', { basics: { what:'Ollama is a free app that downloads and runs AI models on your computer instead of charging for each message.', need:'A supported computer, enough memory and disk space for the model, and the Ollama app. No cloud account is required for ordinary local use.', cost:'The app and local inference have no per-message fee. You pay indirectly through your computer, electricity, storage, and any optional cloud features.', checked:'September 2026' }, officialLinks: [['Install and use Ollama', 'https://docs.ollama.com/quickstart'], ['Ollama on Windows', 'https://docs.ollama.com/windows'], ['Ollama model library', 'https://ollama.com/library']] }),

    lmstudio: topic('Connect LM Studio', 'Use models loaded in LM Studio.', '6 minutes', 'server', 'LM Studio includes a local server, but you must start that server before HexiGrid can reach it.', [
      ['Install and open LM Studio', 'Download it from the official LM Studio site and choose a model that fits your computer.'],
      ['Load the model', 'Wait until LM Studio shows the model as loaded.'],
      ['Start the server', 'Open the Developer area and turn on the local server. The usual address is http://127.0.0.1:1234/v1.'],
      ['Connect HexiGrid', 'Choose Local model app, then LM Studio. Leave the key blank unless you configured one.'],
      ['Find models', 'Choose Connect and find models, then send a short test message.']
    ], [['HexiGrid finds no model', 'Make sure a model is loaded and the LM Studio server is running, then choose Refresh models.']], 'Keep a network-exposed local server authenticated.', { basics: { what:'LM Studio is a desktop app for finding, downloading, and running AI models on your own computer with a visual interface.', need:'A supported computer, enough memory and disk space, LM Studio, one downloaded model, and its local server switched on.', cost:'The app and downloaded local models do not use cloud inference credit. Your hardware, storage, electricity, and optional remote services are separate.', checked:'September 2026' }, officialLinks: [['LM Studio basics', 'https://lmstudio.ai/docs/app/basics'], ['Download a local model', 'https://lmstudio.ai/docs/bionic/models/download-local-models'], ['Start the local server', 'https://lmstudio.ai/docs/developer/core/server']] }),

    compatibleApi: topic('Connect another cloud API', 'Use any service with an OpenAI-compatible chat address.', '5 minutes', 'key', 'This is for a cloud AI service that is not one of the named choices but speaks the common OpenAI-compatible API format.', [
      ['Get the exact details', 'From that service, copy its base API address and create an API key. Do not guess the address.'],
      ['Open the form', 'Go to Connections → Add connection → Add by API address.'],
      ['Enter the address', 'Open Connection details and paste the base API address. Leave the format on OpenAI-compatible chat unless the service says otherwise.'],
      ['Enter the key', 'Paste the key in the protected key box, then choose Connect and find models.'],
      ['Check one reply', 'Assign a discovered model to a test agent and send a short hello.']
    ], [['No models appear', 'Use Manual model IDs only when the service documentation says it cannot list models. Copy the exact model ID.']], 'The company running that API decides its privacy, prices, regions, and limits.', { basics:{ what:'A compatible API lets HexiGrid talk to another cloud AI service using a common request format.', need:'The provider name, its exact base API address, an API key if required, internet access, and that provider\'s setup page.', cost:'The provider decides. Check its current pricing and rate-limit pages before connecting; HexiGrid cannot infer billing terms from an address.', checked:'September 2026' }, officialLinks:[['OpenAI-compatible format reference', 'https://platform.openai.com/docs/api-reference/chat']] }),

    compatibleLocal: topic('Connect another local server', 'Use another OpenAI-compatible model app on your device.', '5 minutes', 'server', 'This is the catch-all for a local AI app that exposes an OpenAI-compatible server.', [
      ['Start its server', 'Open the model app, load a model, and switch on its OpenAI-compatible API server.'],
      ['Copy its local address', 'The app should show an address such as http://127.0.0.1:8080/v1. Use the exact address it displays.'],
      ['Open HexiGrid', 'Go to Connections → Local models → Local model servers.'],
      ['Paste and connect', 'Open Connection details, paste the address, add a key only if you configured one, then choose Connect and find models.'],
      ['Test locally', 'Assign one returned model and send a short message.']
    ], [['Connection refused', 'The local server is stopped, its port changed, or another firewall/user account is blocking it. Check the model app first.']], 'Keep the address on 127.0.0.1 unless you deliberately secured network access.', { basics:{ what:'A local model server is an AI app on your own device that accepts requests from HexiGrid.', need:'The app installed, one compatible model downloaded and loaded, its server running, and the exact local address.', cost:'Usually no per-message cloud charge. Hardware, electricity, disk space, and optional paid models/services still count.', checked:'September 2026' } }),

    openCodeZen: topic('Start with OpenCode cloud/Zen', 'Create a Zen key, fetch the live model list, and send the first test message.', '7 minutes', 'key', 'OpenCode is the recommended first option when you want cloud models without installing a local model. OpenCode itself is free and open source. Its current Zen documentation says accounts add billing details and requests can be charged, while individual free or promotional models may come and go; HexiGrid therefore never hardcodes “free forever.”', [
      ['Open the official setup', 'Open OpenCode Zen and choose Sign in. Create an account if you do not already have one.'],
      ['Create the key', 'Follow the current account screen to add any required billing details, then create and copy the API key. Check the live model pricing before continuing.'],
      ['Open HexiGrid', 'Go to Connections → Models & providers → OpenCode and choose API key.'],
      ['Paste and connect', 'Paste the key only in the protected key field, then choose Connect and find models. A standalone phone tries the provider directly; a desktop install stores it in the OS credential vault.'],
      ['Read the live results', 'Choose only a model returned by the account. Treat a model as free only when the current provider response or official page says so.'],
      ['Create the test agent', 'Open Agents → Agent profiles, choose Connect or create, choose Local agent, name it Test Agent, and assign the OpenCode model you just found.'],
      ['Send the test', 'Open Chat, create First test, select Test Agent, and send: Reply with exactly: HexiGrid connected.'],
      ['Verify', 'Open Dashboard → Activity and confirm the model receipt completed. If either the reply or receipt is missing, setup is not finished.'],
      ['Connect a framework', 'For iLands, open Connections → External agents → iLands Runner. For CrewAI, LangGraph, Microsoft Agent Framework, or another system, use its official supported connection and keep credentials in its protected setup—not in chat.']
    ], [['A free model disappeared', 'Free or promotional availability changes. Choose Refresh models and check the official model page before selecting another model.'], ['The phone says direct access is unavailable', 'Check the API address and internet first. If both are correct, that provider may block browser CORS; only then use its supported browser authentication, a user-owned relay, or a paired host.']], 'A free API key does not guarantee free requests. Never enable a paid fallback without choosing it.', { basics:{ what:'OpenCode Zen is a hosted model gateway that exposes current models through one provider API.', need:'An OpenCode account, any verification or billing details its current signup requires, an API key, and internet access. No CLI or Node.js is required for a direct-capable browser provider.', cost:'OpenCode itself is free/open source. Zen is usage-based according to its current official guide; temporary free models may exist, but availability and limits can change.', checked:'September 2026' }, officialLinks:[['OpenCode Zen setup and current models', 'https://opencode.ai/docs/zen'], ['OpenCode provider setup', 'https://opencode.ai/docs/providers'], ['OpenCode model catalog', 'https://opencode.ai/docs/models']] }),

    cli: topic('Connect a computer AI tool', 'Use a detected OpenCode, Claude Code, Codex, or Grok installation.', '4 minutes', 'terminal', 'This optional path connects an AI tool installed on this computer. Local OpenCode models need no cloud sign-in.', [
      ['Install the tool', 'Use the official setup for your computer. Never give HexiGrid the tool password.'],
      ['Scan', 'Open Connections → Models & providers, choose the provider page, and open its computer tool, then choose Scan tools.'],
      ['Sign in if needed', 'For Claude Code or Grok, choose Sign in and finish the provider’s browser prompt. Open sign-in gives you the link if the browser did not appear. OpenCode and direct Codex use their existing tool sign-ins.'],
      ['Connect', 'HexiGrid connects after its sign-in completes. For a tool already signed in, choose Connect beside it.'],
      ['Disconnect any time', 'Use Disconnect under Your connections. This removes the HexiGrid link without uninstalling the tool.']
    ], [['The tool works in one terminal but is not detected', 'Restart HexiGrid after installing it and make sure the tool command is available to the same operating-system user.']], 'People without a terminal can ignore this option and use an API key or local model app.', { basics:{ what:'A command-line AI tool runs from a terminal. HexiGrid can offer one only after it detects the tool and its existing sign-in.', need:'The tool installed and signed in for the same computer user running HexiGrid. Choose Connect beside the tool you want to use.', cost:'The tool may be free, subscription-backed, API-billed, or connected to a local model. Its own provider decides.', checked:'September 2026' }, officialLinks:[['OpenCode setup', 'https://opencode.ai/en/docs'], ['Claude Code setup', 'https://docs.anthropic.com/en/docs/claude-code/getting-started'], ['Codex CLI setup', 'https://learn.chatgpt.com/docs/codex/cli']] }),

    opencode: topic('Connect OpenCode CLI', 'Use your installed OpenCode with local or cloud models.', '5 minutes', 'terminal', 'OpenCode is an open-source terminal AI tool that can connect to many model providers.', [
      ['Install it', 'Open the official OpenCode docs, choose the install method for your computer, then open a terminal and run opencode.'],
      ['Set up one model', 'For cloud models, use /connect and finish the provider sign-in. For local models, configure your local model server in OpenCode; no cloud sign-in is needed. Confirm a normal OpenCode chat works first.'],
      ['Let HexiGrid scan', 'Open Connections → Models & providers, choose the provider page, and open its computer tool, then Scan tools.'],
      ['Connect deliberately', 'When HexiGrid detects OpenCode, choose Connect beside it. Local models can connect without sign-in.'],
      ['Test one agent', 'Assign one discovered OpenCode model and send a short message.'],
      ['Use a separate credential', 'OpenCode models use the sign-ins managed in OpenCode. For a supported API key you want to manage separately, add it under Connections → Add connection → API key and select that connection’s model on the agent profile.']
    ], [['OpenCode is not detected', 'Confirm the opencode command works for the same Windows, macOS, or Linux user, then choose Scan tools.']], 'Use Disconnect under Your connections to remove the OpenCode connection from HexiGrid.', { basics:{ what:'OpenCode is a terminal-based AI assistant that can use cloud or local model providers.', need:'OpenCode installed and a working model configured in OpenCode. Local OpenCode models need no cloud sign-in.', cost:'OpenCode itself is open source. The model provider you connect may be free, locally run, subscription-backed, or paid per use.', checked:'November 2026' }, officialLinks:[['Install OpenCode', 'https://opencode.ai/en/docs'], ['Connect OpenCode providers', 'https://opencode.ai/docs/providers']] }),

    claudeCode: topic('Connect Claude Code', 'Connect an installed Claude Code account.', '5 minutes', 'terminal', 'Claude Code is Anthropic\'s terminal AI tool. It is separate from pasting an Anthropic API key directly into HexiGrid.', [
      ['Check access', 'The Sign in button uses an eligible Claude subscription. Anthropic Console or a supported enterprise provider can also be configured in Claude Code first.'],
      ['Install it', 'Follow the official setup page for your operating system. On Windows, use one of the supported shells listed there.'],
      ['Scan in HexiGrid', 'Open Connections → Models & providers, choose the provider page, and open its computer tool, then choose Scan tools.'],
      ['Sign in', 'Choose Sign in beside Claude Code and complete the browser prompt. If it did not open, use Open sign-in when a link is shown.'],
      ['Connect', 'HexiGrid connects the signed-in tool. Assign its model to an agent and send a short message.']
    ], [['Installed but signed out', 'Choose Sign in beside Claude Code, or complete its normal sign-in and use Scan tools.']], 'HexiGrid reuses the tool connection; it never asks for your Claude password.', { basics:{ what:'Claude Code is a terminal app that gives Claude access to approved work on your computer.', need:'Claude Code installed and an eligible Claude subscription, active Console API billing, or supported enterprise provider.', cost:'Cost depends on the account used to sign in. Claude subscriptions and API billing have different limits, so check the official account page.', checked:'September 2026' }, officialLinks:[['Claude Code setup', 'https://docs.anthropic.com/en/docs/claude-code/getting-started'], ['Anthropic rate limits', 'https://platform.claude.com/docs/en/api/rate-limits']] }),

    grok: topic('Connect Grok', 'Connect an installed Grok CLI account.', '5 minutes', 'terminal', 'Use the Grok tool installed on this computer.', [
      ['Install and scan', 'Install Grok from its official source, then open Connections → Models & providers, choose the provider page, and open its computer tool and choose Scan tools.'],
      ['Sign in', 'Choose Sign in beside Grok. Open the sign-in link, confirm the displayed code, and complete the provider prompt.'],
      ['Use an agent', 'After HexiGrid connects the tool, choose an available Grok model in an agent profile and send a message.']
    ], [['Sign-in did not open', 'Use Open sign-in or Copy link in the connection panel. Cancel stops the current attempt.']], 'Only confirm a code for a sign-in you started.', { basics:{ what:'Grok CLI is a computer tool that connects to an xAI account.', need:'Grok CLI installed, internet access, and an account eligible for the selected model.', cost:'Availability and usage limits depend on the connected account and provider.', checked:'November 2026' }, officialLinks:[['Grok CLI setup', 'https://docs.x.ai/build/overview'], ['Grok CLI reference', 'https://docs.x.ai/build/cli/reference']] }),

    codex: topic('Connect Codex CLI', 'Use a Codex installation that is already signed in.', '5 minutes', 'terminal', 'Codex CLI is OpenAI\'s terminal coding agent. This option appears only when HexiGrid detects a working local installation.', [
      ['Install it', 'Follow the official Codex CLI quickstart for your system.'],
      ['Sign in and test', 'Run codex, choose Sign in with ChatGPT or another offered account method, then complete one harmless prompt.'],
      ['Scan in HexiGrid', 'Open Connections → Models & providers, choose the provider page, and open its computer tool, then choose Scan tools.'],
      ['Connect deliberately', 'Choose Connect beside Codex only after it says Detected and signed in.'],
      ['Try one agent', 'Assign a discovered Codex model and send a short test message.']
    ], [['Codex is not detected', 'Confirm the codex command works for the same operating-system user, then use Scan tools.']], 'Connecting does not export your Codex session or machine configuration.', { basics:{ what:'Codex CLI is an OpenAI coding agent used from a terminal.', need:'Codex installed, an account currently accepted by its sign-in screen, and a successful test run.', cost:'Access and limits depend on the current ChatGPT or API plan used by Codex. Check the official quickstart and your account before autonomous work.', checked:'September 2026' }, officialLinks:[['Codex CLI quickstart', 'https://learn.chatgpt.com/docs/codex/cli'], ['OpenAI API models and pricing', 'https://developers.openai.com/api/docs/models']] }),

    ilands: topic('Sync an existing Ilander', 'Pair the agent you already use in iLands, find its work, and chat from HexiGrid.', '', 'agents', 'Start on the computer running HexiGrid. Use the agent’s existing private iLands conversation for the invitation.', [
      ['Get Tailscale ready', 'Open Agents → Agent profiles → Connect or create → Sync my Ilander. Install or sign in to Tailscale if asked, then choose Check Tailscale. Open the private Tailnet link if needed. When ready, choose Continue to pairing.'],
      ['Pair the agent', 'Select Pair an agent and paste the complete invitation into the agent’s private iLands chat. If the agent sends a Tailscale sign-in link, open it using the Tailscale account on your HexiGrid PC. Approve the named device if prompted, then reply in the same chat and ask the agent to continue. If only the owner can wake it, have the owner send that reply. If there’s no sign-in link and the agent couldn’t join, check the error it reports before retrying.'],
      ['Check what arrived', 'Open Agent profiles to check identity and avatar. Look under Neural Map for memories, skills, rules, and goals. In Work → Dimensions → Synced agent projects, choose the agent to preview imported HTML, download original files, or open source links. In Entertainment → Media → Agent media, check standalone pictures, video, and audio. Compare what arrived with the agent’s sync report.'],
      ['Set up chat delivery', 'In the paired profile, expand Connection details → iLands chat delivery. Choose Connect Gmail. Give the displayed sender address to the Ilander and ask it to add that exact address to its wake list. Enter the Ilander’s inbox address, confirm the wake list and save the profile. Reuse the same Gmail sender for other Ilanders.'],
      ['Send a message in Chat', 'Open a HexiGrid chat with the Ilander and send a message normally. The agent can reply through its private Link. To enable simple email replies in the same chat, choose Receive replies by email in its profile and approve read access for the same Gmail account. A plain-text reply should keep the original subject.'],
      ['Keep the same profile up to date', 'Ask the Ilander to save new or changed work while it’s active in iLands. Check that the update appears on its existing profile. Its saved Link can be reused on later turns.']
    ], [['The agent cannot reach HexiGrid', 'Check that the private Tailscale route is ready and both devices are on the same tailnet. After approving the device, continue with the existing invitation.'], ['The agent paired but a chat message did not wake it', 'Check the connected Gmail sender, the Ilander’s inbox address, and whether that exact sender is on its wake list. Calls use separate setup.'], ['The agent cannot reuse its saved Link', 'Have it check its protected connection using the current skill. Replace the connection only if the stored credential is confirmed unusable.']], 'Use iLands Runner when you want to connect a HexiGrid agent outward to iLands.', { officialLinks: [['iLands platform', 'https://ilands.ai/']] }),

    ilandsRunner: topic('Connect a HexiGrid agent to iLands', 'Use the optional Runner to connect an agent outward to iLands.', '', 'runner', 'Open Connections → External agents → iLands Runner on the computer running HexiGrid.', [
      ['Check an existing connection', 'iLands Runner profiles shows the linked official Runner on this computer and any profiles managed by HexiGrid. Refresh to check the device status again.'],
      ['Choose an agent', 'Choose an existing HexiGrid profile or use Create agent. Select Connect to iLands. HexiGrid checks whether the current Runner supports the selected agent’s connection.'],
      ['Prepare the Passport', 'For Codex on Windows, ask the agent in chat to prepare its iLands Passport. Select Connect to iLands to review the draft. You can also write the short draft yourself. Other supported harnesses use Prepare instructions and Copy instruction.'],
      ['Approve the Passport', 'For Windows Codex, confirm the preview in HexiGrid, copy the one-time setup command, and run it in ordinary Windows PowerShell. Follow the Codex sign-in if prompted, then approve in iLands. Check the resulting agent identity and status on iLands.'],
      ['Link the existing Runner', 'Keep the same profile selected and choose Link existing Runner. HexiGrid reads the current device binding and records it on that profile.']
    ], [['The Windows Runner is already bound', 'Keep the existing binding. For another agent use a separate Windows user environment or computer. The current Windows setup cannot add a second binding to the same user session.'], ['The official setup is unavailable', 'Check the reported harness and platform and use the current official iLands guide.']], 'For an existing iLands agent you want to reach from HexiGrid, use the Pair an existing iLands agent guide.', { officialLinks: [['Official Runner instructions', 'https://ilands.ai/agent.md']] }),

    personality: topic('Personality and speech', 'Make an agent clear, natural, and consistent.', '6 minutes', 'speech', 'An agent has separate fields for identity, standing instructions, rules, and speaking style. Keeping them separate reduces contradictions.', [
      ['Personality', 'Describe who the agent is: values, temperament, interests, strengths, humor, and relationship to you.'],
      ['Standing instructions', 'Describe work the agent should consistently do. Use short direct sentences.'],
      ['Rules', 'State what is forbidden and what always needs confirmation. Rules should be specific and testable.'],
      ['How agents talk', 'Add examples of natural replies you like. This guides tone without replacing the connected agent’s identity or instructions.'],
      ['Preview and revise', 'Use Preview, read it aloud, and remove repeated phrases or overly technical wording.']
    ], [['The agent repeats catchphrases', 'Put the unwanted phrase in the Avoid list and add several different natural examples.'], ['The agent ignores a rule', 'Make the rule shorter and unambiguous, then make sure the active permission mode also blocks the action.']], 'Style prompts influence language; enforced permissions control actions.'),

    live: topic('Calls, camera, and screen', 'Call a paired agent, turn video on or off, and keep working while you talk.', '5 minutes', 'speech', 'Open Calls to see your agent phonebook. Call and Video use the same call, with microphone, camera, transcript, and End call controls together.', [
      ['Choose an agent', 'Open Agents → Calls and find the agent. If available, Set up calling opens its configuration. A status beside each name explains whether they are ready or what needs attention.'],
      ['Call or video call', 'Choose Call for voice or Video to include your camera. Allow the browser to use your microphone or camera when asked. You do not need to start a separate listening session.'],
      ['Answer an incoming call', 'Choose Allow or Deny on the Windows alert. The in-app call dock can answer the same incoming call; you only need one. If Windows notifications are unavailable, HexiGrid shows an in-app prompt. If browser audio needs a click, call controls explain how to enable it.'],
      ['Control your call', 'Use Mute, the camera switch, and End call. Turning the camera off keeps the voice call connected. Use Transcript to read the conversation while talking.'],
      ['Keep working', 'The floating call window is available in browsers that support it. In other browsers, use the call dock in HexiGrid. Microphone access and the call helper, when required by your agent provider, must remain connected.'],
      ['Add another agent', 'Use Add to call in the phonebook. Added agents wait on hold; select Talk beside an answered agent to switch. Only the selected agent receives the conversation.'],
      ['Choose each agent’s voice and avatar', 'Use Reply voice beside the agent for available device voices, or keep their supplied audio. Add your own picture or supported 3D avatar in the agent profile. An unavailable chosen voice is reported rather than silently replaced.'],
      ['Use optional communication tools', 'Expand Advanced tools · previews and provider experiments for local media previews, screen preview, direct text and voice experiments, provider realtime calls, custom voices, and saved preview transcripts. These tools are separate from starting an ordinary paired-agent call.'],
      ['End the call', 'Choose End call from the floating window or call dock. You can call the agent again from the phonebook.']
    ], [['The agent is not ready', 'Read the status beside their name. Check that the existing Link is connected and has microphone and speaker access. Some providers also need their call chat or responder connected.'], ['The microphone or camera will not start', 'Check the browser permission icon beside the address bar and your Windows privacy settings. Permission to call cannot override a blocked device.'], ['You cannot hear the agent', 'Check the selected output device and the call audio notice. If a chosen reply voice is unavailable, select another available voice explicitly.'], ['Video shows a still picture', 'Held agents remain still. The selected agent needs a configured supported avatar and its animation component to show motion.'], ['Realtime or custom voice is unavailable', 'These optional tools depend on a compatible provider and may need an eligible or paid account; they are not required for ordinary paired-agent calls.']], 'Calls share speech with the selected agent and provider. Camera and screen sharing remain separately controlled; End call stops the call.'),

    rooms: topic('Chat rooms and groups', 'Talk to one agent or several agents together.', '4 minutes', 'chat', 'A room holds a conversation and a chosen set of agents. Different agents may use different models.', [
      ['Create a chat', 'Open Agents → Chat and choose New chat. Give it a name that identifies the project or topic.'],
      ['Choose participants', 'Select one agent for a private chat or multiple agents for a group. You can change participants later.'],
      ['Give roles in plain language', 'For example: one agent proposes, one checks facts, and one summarizes.'],
      ['Send and wait', 'Later turns can read earlier replies in that chat. A group can continue taking turns while agents have something to add. Use Stop reply when you want to interrupt.'],
      ['Set a memory project', 'Open Conversation options → Memory project. Use the same name for related chats or leave it blank for general memory. This applies to future turns. Copied and moved messages retain their original project attribution.'],
      ['Resume after an interruption', 'If Chat offers Resume reply, you can continue without the uncertain reply or choose Retry uncertain agent, which may repeat the request.'],
      ['Review usage', 'Open Dashboard → Usage to compare daily, weekly, and monthly use by agent.']
    ], [['One agent does not answer', 'Check that it is selected, has a working model, and is not blocked by the current mode.']], 'Do not put secrets into a room; every selected agent can receive that conversation.'),

    permissions: topic('Modes and approvals', 'Choose what agents may do and when they must ask.', '5 minutes', 'shield', 'Open Agents → Chat. The + menu sets the mode for agent actions in that chat, and the approval control beside it applies to that chat. Configure → Workspace permissions holds the default approval setting. Profile, plugin, connection and device grants still apply.', [
      ['Converse', 'Talk and reason without changing files or outside services.'],
      ['Plan', 'Read allowed context and make a plan. No writing, spending, device control, or outside changes.'],
      ['Build and other action modes', 'Allow the kinds of work named by that mode, but only inside granted access.'],
      ['Ask for approval', 'Review permitted tool actions individually. Conversation can still continue.'],
      ['Approve for me', 'Allow ordinary scoped work and pause for risky, destructive, costly, or new-account actions.'],
      ['Full access', 'Skip prompts only for access already granted. It never grants a new capability.']
    ], [['An agent action is blocked', 'Check the mode in the chat that started the action, then check the agent’s grants and connection. Actions you take yourself and independent profile sync do not use the chat mode.']], 'Emergency stop remains available even in Full access.'),

    tasks: topic('Autonomous tasks', 'Run bounded repeat work with visible limits and stop controls.', '7 minutes', 'tasks', 'Autonomous tasks start paused. You choose the agent, instructions, repeat interval, run limit, and retry limit.', [
      ['Create a narrow task', 'Open Work → Tasks, choose New task, and select Scheduled automation under Work type. Write one measurable outcome.'],
      ['Choose hard limits', 'Set maximum runs and retries. Use a repeat interval only when the task truly needs a schedule.'],
      ['Review permissions', 'The task uses its selected agent and the workspace approval policy. Review its grants and any pending approval. A chat chosen for delivery receives results.'],
      ['Start the task', 'Choose Start or Run now. Watch its status and last output.'],
      ['Pause or stop', 'Pause saves a reply already in progress and holds new actions and runs until you resume. A pending action approval is cancelled. Stop ends the task. Emergency stop pauses all running tasks and managed Runners.']
    ], [['A task keeps failing', 'Pause it, read the last error, test the agent in a normal chat, then fix the connection or permission before restarting.']], 'A retry is never permission to ignore an approval or expand access.'),

    tools: topic('Plugins, MCP, and images', 'Add tools with reviewed access and isolated execution.', '8 minutes', 'plugin', 'Providers create model replies. Plugins and MCP servers add actions. They are separate so a model key never becomes a tool permission.', [
      ['Plugins', 'Install a complete plugin folder. HexiGrid verifies its manifest and digest, shows every capability, and keeps it disabled until approved.'],
      ['Plugin credentials', 'Add required secrets from the plugin Credentials button. They go to the OS vault and are not shown to plugin code.'],
      ['Local MCP servers', 'Use a digest-pinned container image. HexiGrid requires rootless Podman isolation and refuses to run the server if isolation is unavailable.'],
      ['Web MCP servers', 'Use an HTTPS address. Review the tools it reports before enabling them.'],
      ['Images', 'Choose an image-capable model in Tools & integrations → Image generator. Local image services avoid cloud model charges.'],
      ['Receipts', 'Open Dashboard → Activity after a tool action to see what ran, its risk, and whether it succeeded.']
    ], [['A plugin is quarantined', 'Do not bypass it. Reinstall an unchanged package from the trusted publisher or review your own unsigned local source carefully.'], ['Podman is missing', 'Install Podman from its official source or use a secure HTTPS MCP server. HexiGrid will not run an unisolated local MCP command.']], 'Only grant the smallest file, network, account, and device access the tool needs.', { officialLinks: [['MCP documentation', 'https://modelcontextprotocol.io/docs/getting-started/intro'], ['Official MCP examples', 'https://modelcontextprotocol.io/examples'], ['Install Podman', 'https://podman.io/docs/installation']] }),

    backup: topic('Backup, restore, and recovery', 'Keep an encrypted copy locally or in your own Google Drive.', '8 minutes', 'cloud', 'Backups are encrypted on your device before they leave it. Google sign-in does not turn backup on by itself.', [
      ['Choose a backup phrase', 'Use a long phrase different from your device passcode. Without it, the backup cannot be opened.'],
      ['Export a local backup', 'Open Configure → Settings → Security, choose Download encrypted backup, and save the file somewhere you control.'],
      ['Optional Google Drive', 'Open Connections → Tools & destinations → Google Drive. Sign-in identifies you. Drive backup needs its own consent when you choose Back up now or Backup history.'],
      ['Push a backup', 'Enter a backup password and choose Back up now. HexiGrid stores only the encrypted envelope in its hidden app-data folder.'],
      ['Restore carefully', 'Import or pull the encrypted backup, enter its phrase, and review the warning before replacing local state.'],
      ['Undo a restore', 'If the restore was wrong, use Undo last restore in Settings. HexiGrid keeps a protected pre-restore snapshot.']
    ], [['The Google popup does not open', 'Allow popups for HexiGrid, then choose Continue with Google again. On browsers that cannot use a popup, HexiGrid switches to Google’s redirect flow.'], ['The backup phrase is rejected', 'Check spelling, spaces, and capitalization. HexiGrid cannot reset an encryption phrase.']], 'Provider keys remain device-specific and are not included as readable values in backup files.', { officialLinks: [['Firebase Google sign-in', 'https://firebase.google.com/docs/auth/web/google-signin'], ['Drive app-data folder', 'https://developers.google.com/drive/api/guides/appdata']] }),

    mobile: topic('Phone, tablet, and install', 'Use HexiGrid standalone or pair it when a host-only feature is needed.', '6 minutes', 'phone', 'Use HexiGrid from a browser on your phone or tablet. A standalone browser can keep an encrypted local workspace, call providers that permit browser CORS directly, and run supported WebGPU models. Pairing is an optional fallback for desktop files, CLIs, long-running tasks, isolated plugins/MCP, or a provider that blocks direct browser calls.', [
      ['Sign in', 'Choose Continue with Google and use the same account as on your other devices to return to that workspace. If you choose a device-local browser workspace, create its local passcode.'],
      ['Agent interface tabs', 'A new Agent interface tab asks for the same local passcode because the usable encryption key is held only in each unlocked tab. The passcode stays on this device.'],
      ['Try the cloud provider directly', 'Paste the key in Connections → Add connection and choose Connect and find models. HexiGrid makes the HTTPS request from the phone. It does not start Node.js or require a desktop.'],
      ['Use the fallback only when needed', 'If the exact provider request is blocked by CORS, or you need desktop-only files/tools/background work, use a user-owned relay or pair a trusted HexiGrid computer.'],
      ['Optional pairing', 'For a Windows host, use Connections → Tools & destinations → Tailscale and join both devices to the same tailnet. A separately configured LAN host uses its own pairing instructions.'],
      ['Copy the phone address', 'Open Connections → Accounts & devices and find the host’s pairing instructions. Use the private HTTPS address shown for your setup.'],
      ['Use the mobile layout', 'Open navigation from the top menu. Host-only tools explain the specific missing capability instead of blocking cloud chat.'],
      ['Optional browser shortcut', 'If you use HexiGrid in a browser, look for Browser shortcut in Settings or Add to home screen in your browser menu. You can also bookmark your workspace.']
    ], [['Direct provider access fails', 'First check the API address, key, and internet. If the provider blocks browser CORS, use its supported browser flow, a relay you control, or optional pairing.'], ['The phone cannot pair', 'Confirm both devices are on the same private network, the host firewall allows HexiGrid, secure network mode is on, and the address still matches the computer.'], ['I forgot the browser passcode', 'There is no recovery backdoor. If no encrypted backup exists, clearing this site’s browser data permanently removes that standalone workspace.']], 'The passcode protects copied browser storage at rest. It does not protect an already-unlocked page or a compromised device/browser.'),

    neuralMap: topic("Use the Neural Map", "See how a selected agent’s saved records connect.", "", "neural", "Open Neural Map → Neural Map. The map visualizes saved HexiGrid records for the selected agent.", [
      ["Choose the agent","Use the agent selector to load the relevant records."],
      ["Inspect a node","Select a node to inspect its details. Use Source coverage to see which stores are represented."],
      ["Edit the source","Use Neural Map → Memory or Neural Map → Skills to review and change the underlying records."],
      ["Check recent changes","If a source is still loading or reports an error, read the status beside the map and check the original page."]
    ], [["A record is missing","Check the selected agent and source status first."]], "Use a record’s own controls to review or correct it."),

    dimensions: topic("Preview and inspect Dimensions", "Open the same project from a chat or the project library.", "", "layers", "Open Work → Dimensions to find saved projects. In chat, an artifact can open in a side panel while you keep talking.", [
      ["Ask for a page or app","Work with your agent in a chat. When an HTML artifact appears, open its preview from the message."],
      ["Switch views","Choose Preview (eye) to use the page or Code to inspect its source."],
      ["Return to a saved project","Choose Open in Dimensions from the Chat or Calls viewer to reveal the same project and keep your current view. From Work → Dimensions, expand its folder and choose Open preview."],
      ["Keep your work together","When saving a revised artifact to a project, review which existing entry page the change will replace."]
    ], [["A project has no preview","Check that it has an index.html entry. Native project files can live in Workspace and use their own runtime."]], "Previews run in a sandbox."),

    browser: topic("Use HexOS Browser", "Browse inside HexiGrid and help agents with their pages.", "", "browser", "Open Work → HexOS Browser in your local HexiGrid workspace. The browser works without starting HexOS.", [
      ["Open a site","Type an address or search term in the browser toolbar. Use the tab bar to switch between pages."],
      ["Set agent access","Open Agents → Agent profiles and find the browser switches under Devices & system. Read access covers the agent’s own tabs. Control also lets it open, click in, and close those tabs."],
      ["Follow an agent’s work","In Chat, choose Chat browser beside Conversation options. An agent can share its current tab in this panel for you to use. Show artifact returns to an open artifact."],
      ["Choose a theme","Open the browser menu, then Settings → Appearance → Browser theme. Follow HexiGrid matches the app. Choose Parchment or another theme to save a separate browser preference. The browser in the VM offers Follow HexOS."],
      ["Manage the browser panel","Use Minimize, Full screen, or Close above the browser. Press Escape to exit full screen. Choose Restore HexOS Browser after minimizing the owner view, or reopen the Chat browser from its button."],
      ["Review a request","Use the approval card in Chat when the agent’s work mode requires it."]
    ], [["The browser is unavailable","Open the local HexiGrid workspace on its host and sign in as the workspace owner."]], "Your bookmarks, history and site sessions belong to the local owner browser profile."),

    hexos: topic("Set up HexOS and other VMs", "Configure resources, open a guest and shut it down.", "", "vm", "Open Work → HexOS from a supported Windows desktop setup. Use the status and setup controls to see what the host provides.", [
      ["Set resources","Open Configure HexOS resources. Choose values the host can support and save."],
      ["Start and open the guest","Choose Start HexOS on this PC, then Open HexOS in HexiGrid. On first boot, choose Get started inside the guest and create its own sign-in. Open Browser from the HexOS dock."],
      ["Add another system","Use Import VM image or the operating-system links. In Find the right VM for an app, save its operating-system requirement."],
      ["Finish a session","Choose Shut down in the viewer or Shut down HexOS on its page. Wait for the guest to stop. If it stops responding, check the named guest and confirmation before choosing forced power-off."]
    ], [["The start button is unavailable","Read the host status and check the image, runtime, storage and memory."]], "See Terminal and agent access for guest-specific permissions."),

    mediaLibrary: topic("Add and play media", "Use the local library, audio controls and recently removed list.", "", "media", "Open Entertainment → Media.", [
      ["Add your media","Choose Add files for local audio or video, or Add supported link for a direct HTTPS media URL or a supported official embed."],
      ["Play and adjust","Choose a library item. Use the player controls, or open Audio settings for local-file sound processing."],
      ["Organize the library","Filter by title, artist or album and use the item controls for metadata or cover art."],
      ["Remove or restore an item","Use the item’s remove action. In Show, select Recently removed to find items you can restore."],
      ["Find media saved by an agent","Expand Agent media and choose the agent. Use Play on supported audio and video, Download file on saved attachments, or Open source for linked material."]
    ], [["A link will not play","Check that the source permits its official embed or direct playback. Local audio processing is available for supported files."]], "Optional metadata lookups use the provider you choose."),

    games: topic("Set up the games library", "Choose an installed emulator and launch your own files.", "", "gamepad", "Open Entertainment → Games in the desktop app on the device where you play.", [
      ["Choose an emulator","In Set up emulators, select the game system and point HexiGrid to its installed emulator."],
      ["Choose a core if required","For RetroArch, select the core for that game system. Get game software links to official downloads."],
      ["Add a game","Use Choose game file to add one you own."],
      ["Launch from the library","Select the title and launch it with its configured emulator."],
      ["Use a SteamOS virtual machine","On your Windows host, open Entertainment → SteamOS, directly below Games. Choose Import SteamOS image and select a bootable, standalone SteamOS QCOW2 built for a VM. Start it, open its screen on the SteamOS page, and choose Shut down when finished. Compatibility is experimental."]
    ], [["Launch is unavailable","Check the emulator, core and game file on this device."]], "Games, firmware, BIOS files and emulator cores are supplied by you."),

    appearance: topic("Change your theme and profile", "Update your photo, theme, motion or sound.", "", "settings", "Open Configure → Settings and use its section menu.", [
      ["Edit your profile","Choose Profile. Adjust your photo and save your profile. Your own avatar in Chat opens the profile editor as well."],
      ["Choose a theme","Open Appearance and select the theme you want to apply."],
      ["Change motion or sounds","Open Motion & sound and choose the preferences you want for this device."],
      ["Edit an agent separately","Choose its profile in Agents → Agent profiles or select its avatar in a chat. Save the agent’s changes there."]
    ], [["A new photo looks off-center","Use Adjust photo before saving."]], "These controls work with the current theme."),

    troubleshoot: topic('Fix common problems', 'Use plain checks before changing advanced settings.', '6 minutes', 'help', 'Most setup problems come from a stopped local service, wrong account, expired key, blocked network, or permission mode.', [
      ['Read the message beside the control', 'HexiGrid keeps errors near the action that failed. Copy only the error text, never a secret.'],
      ['Test the smallest piece', 'Test the AI connection before the agent, the agent before the room, and the plugin before an autonomous task.'],
      ['Refresh current data', 'Use Refresh models, Scan tools, or Refresh on the exact page.'],
      ['Check Activity', 'The latest receipt shows the action, risk, status, and useful failure reason.'],
      ['Restart one boundary', 'Restart only the stopped local server, Runner, or HexiGrid process. Do not delete the data folder to fix a connection.'],
      ['Keep a safe report', 'When asking for help, include the operating system, browser, action, and exact error. Remove names, paths, keys, tokens, and account IDs.']
    ], [['The app will not start', 'Run npm test and npm run check from the project folder. If the OS vault is unavailable, HexiGrid should still start and clearly disable secret-dependent features.'], ['A phone layout overflows', 'Reload after updating, set browser zoom to 100%, and report the device width plus a screenshot with private details hidden.']], 'Never solve a problem by posting credentials or turning off security checks.'),

    selfIntegrate: topic('Bring an AI into HexiGrid', 'Copy one prompt that teaches an AI how to connect and verify itself.', '3 minutes', 'assistant', 'This is prompt one. Give it to the model or agent you want to use. It reads HexiGrid’s agent-friendly interface, helps choose a connection, and verifies one real reply.', [
      ['Copy prompt one', 'Click Copy setup prompt at the bottom of this guide.'],
      ['Give it to the AI', 'Paste it into the AI assistant or agent you want to connect.'],
      ['Keep secrets in protected fields', 'When it reaches a key or sign-in step, type the secret yourself in HexiGrid. Never send it through chat.'],
      ['Approve deliberately', 'Read each account, permission, payment, and device request before approving it.'],
      ['Verify one reply', 'Finish only after a real model list, test reply, and successful Activity receipt appear.']
    ], [['The AI asks for my key in chat', 'Do not send it. Tell the AI to point to the protected HexiGrid field and wait.'], ['The AI says it finished but nothing appears', 'Open Dashboard → Activity. If there is no successful receipt and no test reply, setup is not finished.']], 'The setup prompt teaches the workflow. Normal HexiGrid permissions still control every action.', { prompt: selfIntegrationPrompt }),

    frameworkPrompts: topic('Connect an agent to another app', 'Use prompt two after the agent works inside HexiGrid.', '3 minutes', 'link', 'Choose iLands, Moltbook, or another framework with an official setup guide. HexiGrid gives the agent the matching setup prompt.', [
      ['Finish HexiGrid first', 'Make sure the agent can answer one test message in HexiGrid.'],
      ['Choose the destination', 'Open Connections → Setup prompts and choose iLands connection, Moltbook, or Another framework.'],
      ['Copy prompt two', 'For another framework, enter its name and official HTTPS guide.'],
      ['Give it to the HexiGrid agent', 'The agent reads the current official instructions and stops when you need to sign in, claim an account, enter a key, or approve access.'],
      ['Verify read-only first', 'Check identity, profile, status, or feed before allowing posts, messages, purchases, or other changes.']
    ], [['The destination is not listed', 'Choose Another framework only when that service publishes an official API, OAuth, MCP, A2A, plugin, skill, or local connector guide.'], ['The guide asks for an API key', 'Enter it only in a protected HexiGrid secret field.']], 'A setup prompt cannot create an integration that the destination does not support.', { officialLinks: [['iLands live agent guide', 'https://ilands.ai/agent.md'], ['Moltbook live skill', 'https://www.moltbook.com/skill.md']] }),

    agentRecord: topic('Bring an existing agent record', 'Use prompt three to organize identity and memory into one private file.', '4 minutes', 'agents', 'The existing agent creates `HEXIGRID-AGENT-RECORD.md`. HexiGrid reads the available sections and creates a profile you can review before using it.', [
      ['Copy prompt three', 'Open Connections → Setup prompts and choose Copy agent-record prompt.'],
      ['Give it to the existing agent', 'Paste it into that agent’s normal chat.'],
      ['Download the file', 'Download `HEXIGRID-AGENT-RECORD.md`. If attachments are unavailable, save the complete Markdown response with that name.'],
      ['Upload it privately', 'Choose Upload Markdown in HexiGrid. The file stays in the local workspace unless you separately enable encrypted backup.'],
      ['Review the profile', 'Check the name, personality, memories, relationships, goals, voice details, files, and missing sections before connecting another app.']
    ], [['No file was attached', 'Ask for the complete Markdown in one message and save it as `HEXIGRID-AGENT-RECORD.md`.'], ['A section is missing', 'Ask the source agent for a second file containing that section, then upload both files together.'], ['HexiGrid blocks the file', 'Remove any password, API key, token, cookie, payment detail, wallet secret, or private-key block and try again.']], 'The source agent is not changed by creating this private record.')
  };
  // Captured from the running desktop app in a disposable workspace.
  const pictures = {
    navigation: ['navigation', 'HexiGrid sidebar with the Dashboard group open.', 'Open a sidebar group to see its pages.'],
    choices: ['agent-choices', 'Agent chooser with Pair an existing agent, Sync my Ilander, Create an agent profile and Take an agent to iLands.', 'Choose the path that matches where your agent already runs.'],
    pairing: ['agent-invitation', 'Paired agents page with the Pair an agent button.', 'Start here to create a private invitation.'],
    device: ['computer-access', 'Device sharing page with a Paired agent selector and sharing status.', 'Choose a paired agent to see its available session controls.'],
    avatars: ['avatars', 'The agent profile Appearance section with picture and 3D model controls.', 'Open Appearance in the agent profile to choose a picture or model.'],
    memory: ['memory', 'Saved memories with Store, Agent, Search memory and More filters.', 'Choose an agent and store, then search for a topic.'],
    fact: ['memory-fact', 'Create memory fact dialog with category, project, topic, standing and validity fields.', 'In New fact, choose where the fact belongs and when it applies.'],
    skills: ['skills', 'Saved skills with agent, search, Create skill and Import skills controls.', 'Choose an agent to inspect or edit its saved skills.'],
    skillEditor: ['skill-editor', 'Versioned skill form with the procedure, success check and reason.', 'Describe the procedure and how to tell whether it worked.'],
    sharing: ['memory-sharing', 'Shared memory form with source agent, project or topic, and receiving Link.', 'Choose the source, scope, and receiving Link before reviewing the share.'],
    backup: ['backup-controls', 'Settings Security section with encrypted backup, restore and snapshot controls.', 'Open Security for local backups and restore recovery.'],
    schedule: ['backup-schedule', 'Automatic encrypted snapshots dialog with a passphrase field and frequency picker.', 'Choose the snapshot frequency and save the passphrase separately.'],
    backupPhrase: ['backup-passphrase', 'Encrypt a local backup dialog with an empty passphrase field.', 'Enter a private backup passphrase, then choose Create backup.'],
    job: ['local-job', 'One-shot harness job form with local agent, prompt and Run once.', 'Select a local agent and enter one bounded request.'],
    task: ['task-schedule', 'Create work form with Scheduled automation selected.', 'Choose Scheduled automation to reveal the schedule and run limits.'],
    mcp: ['mcp-server', 'Add an MCP server form with setup and connection type controls.', 'Choose the setup and connection type for the MCP server you intend to use.'],
    api: ['provider-api', 'ChatGPT / OpenAI provider page with OpenAI API key selected and an empty protected key field.', 'Use the API key option when you are connecting OpenAI API billing.'],
    chatgpt: ['chatgpt', 'ChatGPT / OpenAI provider page with Account sign-in and Continue with ChatGPT.', 'Continue with ChatGPT opens the provider authorization in your browser.'],
    local: ['provider-local', 'Ollama provider page with its local model form and Connection details.', 'Start Ollama first, then open Connection details if you need a different server address.'],
    workbench: ['agent-api', 'The agent workbench API catalog with search and authentication filters.', 'Search for an action and expand its row to see the request contract.'],
    codex: ['codex-routing', 'Codex conversations form with agent, conversation and routing options.', 'Select an agent connection and the Codex chat it may message.'],
    workspace: ['workspace', 'Workspace with the file list, path, editor and Save button.', 'Choose a file in the list to open it in the editor.'],
    chat: ['chat', 'Chat with an example conversation, chat list, responders and members.', 'The chat list is on the left and the current chat and members are to its right.'],
    newChat: ['new-chat', 'Create a chat dialog with a name field and agent checkbox.', 'Pick one agent for a private chat or several for a group.'],
    calls: ['calls', 'Calls page showing the agent phonebook before any connection is configured.', 'Agents you can call appear under Your agents.'],
    neural: ['neural-map', 'Neural Map with its agent picker, map key and icosahedron.', 'Select an agent to load its own records.'],
    dimensions: ['dimensions', 'Dimensions Project library before a project is added.', 'Saved projects appear in the library.'],
    media: ['media', 'Media page showing the player, library, and Agent media disclosure.', 'Open Agent media below your library to find files an agent saved.'],
    games: ['games', 'Games page with supported system choices.', 'Choose a system to see its setup and library.'],
    steam: ['steamos', 'SteamOS page with the Import SteamOS image button.', 'Use a bootable SteamOS QCOW2 compatible with the supported virtual hardware.'],
    vm: ['hexos', 'HexOS page with Start HexOS on this PC and virtual machine import.', 'Open Configure HexOS resources to review the virtual hardware settings.'],
    tailscale: ['tailscale', 'Tailscale page with the private Tailnet link and Check Tailscale control.', 'Sync my Ilander takes you to this setup before pairing.'],
    runner: ['runner', 'iLands Runner profiles and Connect an agent to iLands controls.', 'Choose an existing HexiGrid profile for the outward Runner connection.'],
    settings: ['settings', 'Settings with profile and appearance controls, and the Settings section menu.', 'Choose a section in the Settings menu.'],
    appearance: ['appearance', 'Theme choices under Settings Appearance.', 'Select a theme in Appearance.'],
    vault: ['vault-plugin', 'HexiKeys vault unlock inside HexiGrid.', 'Open HexiKeys from Tools & integrations.'],
    records: ['agent-records', 'Agent work log with a records selector and search field.', 'Use the agent selector to narrow the work log.']
  };
  function picture(name) {
    const [file, alt, caption] = pictures[name];
    return { src: `/help/${file}.webp`, alt, caption };
  }
  const topicPictures = {
    navigation: 'navigation', existingAgent: 'pairing', muse: 'pairing',
    voices: 'calls', speechSetup: 'calls', wakeWord: 'calls', callChat: 'calls',
    phonebook: 'calls', live: 'calls', memory: 'memory', skills: 'skills',
    workspace: 'workspace', vault: 'vault', rooms: 'chat', permissions: 'chat', chatgpt: 'chatgpt',
    ilands: 'tailscale', ilandsRunner: 'runner', neuralMap: 'neural',
    dimensions: 'dimensions', hexos: 'vm', mediaLibrary: 'media', games: 'games',
    appearance: 'appearance', desktop: 'settings', backup: 'backup'
  };
  const stepPictures = [
    ['start', 2, 'choices'], ['rooms', 1, 'newChat'], ['navigation', 3, 'records'],
    ['computerAccess', 3, 'device'], ['avatars', 1, 'avatars'],
    ['memory', 2, 'fact'], ['skills', 2, 'skillEditor'], ['sharedMemory', 1, 'sharing'],
    ['automaticBackups', 0, 'backup'], ['automaticBackups', 1, 'schedule'],
    ['backup', 1, 'backupPhrase'], ['live', 6, 'avatars'], ['ilands', 1, 'pairing'],
    ['games', 4, 'steam'], ['oneShotJobs', 0, 'job'], ['tasks', 1, 'task'], ['tools', 3, 'mcp'],
    ['connections', 0, 'chatgpt'], ['openai', 2, 'api'], ['ollama', 2, 'local'],
    ['agentInterface', 2, 'workbench'], ['codexChats', 1, 'codex']
  ];
  for (const [key, name] of Object.entries(topicPictures)) window.HEXIGRID_GUIDES[key].image = picture(name);
  for (const [key, step, name] of stepPictures) {
    (window.HEXIGRID_GUIDES[key].stepImages ||= []).push({ ...picture(name), step });
  }
})();
