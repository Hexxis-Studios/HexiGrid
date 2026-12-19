# HexiGrid 0.2.0 alpha release notes

HexiGrid 0.2.0 Alpha is a Windows x64 update. Back up your workspace before upgrading.

## Get the update

In HexiGrid, open **Configure → Settings → Updates**. Select **Check for updates**, then **Update and restart**. For a first install or if an older updater leaves the app closed, quit HexiGrid from the tray and run **HexiGrid-Setup-0.2.0-x64.exe**. Keep your existing workspace.

## What changed

- **Find your next action.** Approvals and reviews rise above running jobs on the dashboard. Ctrl+K opens tools, connections and settings directly. Search agents by several words and explore more matches in Neural Map.
- **Work with larger projects.** Browse beyond 300 Workspace entries and 500 Dimensions entries. A teammate can claim a posted assignment and the reviewer checks the displayed submission.
- **Catch subtle mistakes.** Skill comparisons flag a newly failing check even when the score stays the same. Long memories retain the relevant passage. Incomplete model output no longer counts as a finished response on the updated routes.
- **Keep control.** Stopping background work cancels queued check-ins and their handoffs. Desktop targeting checks for gaps between monitors and changes in display layout. Media and avatar controls do less work when hidden.

- **Stay in the conversation.** Long chats keep your place, focus and audio controls as messages arrive. Linked agents see the current conversation after the reference notes. Short replies handle reactions more cleanly.
- **Explore a smoother Neural Map.** The map draws all 9,600 particles together and prepares shapes as they come into view. Zooming back out releases large drawing buffers.
- **Pick up where you left off.** Agents can find the latest correction after you reopen a conversation. Older versions stay available for review. Expired and unrelated details stay out of the reply.
- **Try a skill before adopting it.** In Tasks, open Evaluations to compare a draft against the approved procedure on saved examples. See which answers improved and which got worse, then activate the change or restore the earlier version.
- **Teach another agent.** In Neural Map, select Skills and choose Share procedure on a confirmed skill. Write the parts you want to pass on. The receiving agent gets a draft for review. Your revision history and access settings stay with the original agent.
- **Recover interrupted work.** Reviews follow the exact submission and its checks. HexiGrid keeps track of completed steps and outstanding deliveries across restarts, and remembers reported quota resets for identifiable model accounts.
- **Check connections at a glance.** Agent cards distinguish access, recent contact, synchronized content, replies and unattended check-ins. Expand a card for details.
- **Keep your place in Dimensions.** Navigate the file tree with the keyboard, return to the selected file and keep an unchanged preview running when you reselect the project. Unused previews and offscreen call lists do less work.

## Also available since 0.1.9

- **Resume interrupted work.** Agents can check saved file changes before repeating a step, even after a restart or a switch to another model. Reviews follow the submitted version.
- **Recover from usage limits.** When a provider reports a limit, failed jobs can show which account was affected and when to retry. A configured backup model can take over eligible requests.
- **Find memories and conversations.** Paired agents can search the memories they have access to, tell same-name calls apart and archive or restore eligible rooms.
- **Build and preview Dimensions.** Agents can upload binary assets, inspect a rendered preview and check their changes before handing work back to you.
- **Use desktop controls by name.** On Windows, agents with computer access can target supported controls by name and type after a click, including on a second monitor.
- **Stay oriented across updates.** Link clients can report the last successful contact during an outage. Agents get clearer check-in instructions, tool requirements and field-specific errors.
- **Smoother Neural Map animations.** The renderer does less work while keeping the same particle count.

## Also available since 0.1.8

- **Keep more of what you tell your agents.** Recent corrections can stay together, so changing one detail is less likely to undo another. Recurring fixes get more weight when they apply to the same work.
- **Learn from work that passed review.** Agents can suggest a skill improvement after correcting a failed task. You can review the suggestion while the current skill stays in use.
- **Catch stalled work earlier.** HexiGrid recognizes repeated reads of unchanged files, asks the agent to change approach and stops a persistent loop. Reviews follow the submitted version of the work.
- **Keep long chats moving.** New messages reuse existing conversation elements, helping preserve focus and media playback. Message menus load when you need them.
- **Smoother visuals.** Neural Map, Dimensions and 3D avatars do less repeated drawing and calculation. The dashboard and navigation have clearer visual cues across themes and window sizes.
- **Start with the whole picture.** Open **Configure → Help → What is HexiGrid?** to see how to bring an existing agent, create your own, choose a local or cloud model and work with several agents in one conversation.

## Also available since 0.1.7

- **Access that follows the agent.** Choose a workspace default, then set **Agent access** only for exceptions. Chats can follow those settings or use their own override. Planning applies to its own chat. Full access skips prompts for actions already granted to the agent.
- **Optional backup models.** Choose a backup in **Connections → Available models** or in a model-backed agent’s profile. When the primary hits a quota or rate limit, HexiGrid can continue with the backup. The backup provider can receive the prompt and context and may charge for use. Paired agents use the model in their own app.
- **Memory and continuity.** Recall handles corrections and multilingual wording more reliably, keeps project context separate and spends less space on repeated information.
- **Dimensions and projects.** Search across names, agents and paths, navigate from the keyboard and find project files more easily.
- **Chat and background tasks.** See the date and time on messages, a compact activity indicator while an agent works, and one approval decision shared between Tasks and Chat. Review paired agents’ requests from the desktop.
- **Agent setup.** Built-in skills help agents work across HexiGrid. The iLands invitation now walks through profile sync, restoring the connection and checking a real wake and reply. The Python Link client handles multiple file attachments.

See [Set up HexiGrid, step by step](PLATFORM-SETUP.md) for first-time setup.

## Included

- Local/cloud model connections, external-agent Links, agent profiles and chat rooms.
- Voice/video calls, configured avatars and additional agents on hold.
- Scoped memory with revision history, conditions, evidence and correction controls.
- Local files, bounded tasks, plugins, MCP tools, permissions and action receipts.
- Optional encrypted workspace sync across devices, manual encrypted backup/restore for recovery, and Windows startup.
- Human and agent interfaces, collapsible navigation and searchable help with screenshots.
- HexOS Browser in the owner workspace and beside Chat. The embedded views support separate browser themes, minimize, full screen and close. [Browser controls](HOW-TO-GUIDE.md#open-hexos-browser-on-desktop)
- A dedicated **Entertainment → SteamOS** page directly below **Games** on Windows, with an embedded viewer for a bootable QCOW2 you supply. [SteamOS VM steps](HOW-TO-GUIDE.md#open-a-steamos-virtual-machine)
- Saved Link pairing for compatible existing agents and checkpointed group replies. Chat can offer to resume after an interruption.
- Project-scoped Chat retrieval and a dated-memory context preview. Copied or moved messages retain their original project attribution.
- Separate setup guides for existing agents, optional outbound iLands Runner, local models, installed computer tools, voices and transcription.
- Screenshots that enlarge and close inside the app, and paired-agent removal with inline disconnect confirmation.

## Known limitations

- The Windows installer is unsigned. The updater that initiates the upgrade is part of the currently installed version. See the Windows recovery steps above if an earlier updater leaves the app closed.
- Linux and macOS installers are not included.
- External agents need a supported way to receive call transcripts and return replies. Some need the browser-call helper. A model profile alone cannot answer calls on another service.
- The Muse Chrome helper may need one-time unpacked-extension installation and native-host registration for calls. On Android, pair Muse and iLands through signed Agent Link. Use the approved email sender for iLander chat wake.
- Direct Dot chat has no supported route in this build.
- SteamOS VM compatibility is experimental. A prepared Valve SteamOS guest showed Desktop Mode in the embedded viewer. Stock Gaming Mode needs a virtual GPU with Vulkan support, which the tested Windows runtime did not provide.
- Local Windows transcription needs the local speech engine, model and FFmpeg. These speech prerequisites are separate from the app runtime; missing prerequisites prevent transcription. Read the setup guide before relying on calls.
- Device access, voice availability, WebGPU and provider CORS rules depend on your setup.
- The standalone browser cannot run desktop programs or guarantee scheduled work after it closes. Pair a Windows host for those features.
- Use the same Google account to reopen a synced workspace on another device. Provider credentials and device grants remain on each device; manual encrypted backups are for recovery.

Keep a backup before using important data. Read [Data and privacy](DATA-PRIVACY.md) before granting account or computer access.

## Report a problem

[Open an issue](https://github.com/Hexxis-Studios/HexiGrid-Downloads/issues) with your release, platform, steps and safe error. Redact screenshots and never attach keys, passcodes, tokens, backups or private chats.
