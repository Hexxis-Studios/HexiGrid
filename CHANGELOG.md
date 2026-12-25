# Changelog

## 0.2.9 Alpha

- Open **Connections → Tools & destinations → GitHub** to connect a repository. Review files prepared in chat or Workspace, publish to its default branch and open the resulting commit.
- Connect each agent to **your own Discord bot**. Choose direct messages and channels for @mentions, pause replies or disconnect. Replies use the selected chat model and a separate Discord conversation while the workspace is open and unlocked.

- Choose **Christmas** in **Settings → Appearance** for evergreen panels, falling snow and a soft sleigh bell on button presses. The theme stays available year-round. The device’s motion and button sound preferences still apply.
- On Android, open the HexOS browser from chat. A preview stays in the conversation and expands to the full browser on the phone. Return to the same conversation without losing your place.
- Standalone workspaces can schedule tasks, run them now, pause them and review results. Scheduled checks run while the workspace is open and unlocked. HexiKeys and web MCP servers work directly on the device.
- Android can open a selected game file with a compatible installed app. Standalone browsers can organize game lists. The Stop and Remove confirmations now work in the desktop library.
- Fixed mobile Back navigation, keyboard overlap, editing and saving files, interrupted sign-in recovery, sync feedback and missing attachment handling. The Calls and browser shortcuts point to the controls available on this device.

## 0.2.8 Alpha

- Computer access uses a local DeskDive helper for screen capture and input with the existing Link and permissions. Agents get commands for the computer they are using.

- Choose Personal or Shared when opening a workspace. Change a local passcode without starting over.
- Reconnect an existing agent for missing records while keeping the selected chat model. Phone Link accepts profile records and original files.
- Save the encrypted backup from Security even after a settings refresh. Restore and Undo now show the updated workspace immediately.
- Undo restores your previous pairings on this device. Importing a manual backup alone keeps those connections inactive.
- Switching Google accounts clears the previous account’s sync checkpoints on desktop. Undo on the web and Android restores the earlier sync checkpoint and respects a later choice to turn sync off.
- Accounts & devices explains when an agent can reply with the computer off.
- Keep call transcripts separate from the chat you return to. Resume repeating schedules and edit saved goals without losing progress.
- Find compatible models in the image and video tools. OpenCode setup distinguishes a local connection from an API account.
- Reconnecting the same ChatGPT workspace keeps its saved models if the provider temporarily fails to return the model list.
- After reloading HexiGrid during desktop sign-in, you can start again immediately. Closing Google sign-in leaves a clear retry message.
- Linux and Chromebook users can retry a provider connection after unlocking the Linux keyring without restarting HexiGrid. When key storage is unavailable, HexiGrid keeps the connection and explains how to recover.
- Updated in-app help covers browser access, memory permissions, account setup and sync.

## 0.2.7 Alpha

- Android can save a new ChatGPT authorization on a personal device and retain it across restarts. Shared sessions remain temporary.
- Workspace startup reuses the selected account check and waits for saved settings before starting automatic sync.
- Help and agent answers now point to browser permissions, memory and learning, pending records, attachments, media providers and reconnect steps.
- The standalone app explains where scheduled tasks run. On-device chat sends shorter instructions for routine messages.

## 0.2.6 Alpha

- Improved cross-device sync, Google account changes, reconnecting an existing profile, attachments and media generation.

## 0.2.5 Alpha

- Keep the current model while reconnecting a profile for missing records. Chat can send original files and images from the + menu.
- Signed Link reports the host version and when it checked the heartbeat. Agents can use the workspace example directly. Updated clients keep approved sync sources through temporary sign-in problems and discard them on revocation.
- A second Link matching an existing identity stays within its invitation permissions. Your existing grants stay in place.
- More relevant phrase searches, distinct labels for call history and fewer empty call rooms. Windows screen capture does less startup work and transfers smaller lossless frames.

## 0.2.4 Alpha

- Agents on a running HexiGrid host can see which reply checks improved or slipped across attempts, even when the total stayed the same. Repeated fixes help prioritize relevant memories and inform skill drafts for review. These comparisons use saved work without extra model calls.

- Android uses signed Agent Link for Muse and iLands. An optional Gmail notice can wake an iLander. The conversation stays on Link.
- Signing into a Google workspace starts encrypted sync with the matching Drive account. Turning sync off is remembered. Separate local workspaces stay separate.
- Sync keeps independent changes to a chat’s title and description. When both devices change the same chat, review now shows differences in membership, archive status and description.
- An existing device-only model or paired connection can stay in place while the rest of the workspace syncs. Records waiting for a matching agent no longer make a successful sync look like a failure.
- Choose the account, model and size together in Image generator. Video and music remain available.
- Scheduled work starts on its saved schedule and can be switched off. Editing a goal keeps its tasks and progress. Calls ask before adding someone to an existing room.
- If a file changes while you edit it, save your draft as a separate copy. Switching providers clears the previous provider’s settings.

## 0.2.3 Alpha

- Google Drive in Accounts & devices now distinguishes sign-in, encrypted workspace sync and manual backups. When changes conflict, review the available copies before applying a choice.
- Pause autonomous activity from Agent profiles. Automatic iLands check-in emails are off by default, including on upgrade. When enabled, HexiGrid limits attempts to one per agent in six hours across chats. Direct messages remain separate.
- Paired agents now separates repairing a connection, disconnecting it and continuing independently. Review received records before switching a saved profile to another model. The switch keeps the HexiGrid chats, ends the incoming Link and pauses automatic work. It cannot recover data that never transferred.

## 0.2.2 Alpha — Long Conversations and Workspace Hosting

- Keep owner corrections, selected options and recent tool outcomes when a conversation outgrows the model’s input allowance. Return to named topics after long detours on desktop, Link and browser.
- Improve search for exact phrases in large memory collections and prevent later edits from changing what was known at the time of an earlier question.
- Review skill drafts based on repeated, verified workspace actions. The agent keeps its existing permissions.
- Check model connections, Link, memory, tasks and host status from Dashboard → Overview. The engine can restore its own missing discovery record while it still holds the workspace lock.
- Set up a dedicated Linux workspace from the terminal, check its status and recover from an unexpected engine exit. See [hosting](docs/ALWAYS-ON-HOST.md).

## 0.2.1 Alpha — Workspace sync and private connections

- Keep a local workspace when linking Google on desktop. With Drive access, encrypted sync can carry project files, media and Dimension assets across updated devices. Review conflicting edits and resume interrupted transfers.
- Android adds Google workspace access and an optional encrypted offline copy. A phone's local workspace remains separate. Open a connected computer from another device for features that require that computer.
- Paired agents can follow approved source files and attachments for later changes. Last contact and last sync are tracked separately. Muse connection indicators account for its heartbeat interval.
- Windows desktop controls find more named buttons, explain why a click was blocked and keep verified mouse moves valid through unchanged inspections. Scroll instructions show direction.
- Linux and Chromebook users can continue pairing when the app verifies its private Tailscale route locally but cannot reach its own hostname. The agent checks private HTTPS before pairing. Linux also releases the app port when the desktop process exits unexpectedly.

## 0.2.0 Alpha — Smarter Memory, Teamwork and Navigation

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

## 0.1.9 Alpha — Better Agent Tools and Task Recovery

- **Resume interrupted work.** Agents can check saved file changes before repeating a step, even after a restart or a switch to another model. Reviews follow the submitted version.
- **Recover from usage limits.** When a provider reports a limit, failed jobs can show which account was affected and when to retry. A configured backup model can take over eligible requests.
- **Find memories and conversations.** Paired agents can search the memories they have access to, tell same-name calls apart and archive or restore eligible rooms.
- **Build and preview Dimensions.** Agents can upload binary assets, inspect a rendered preview and check their changes before handing work back to you.
- **Use desktop controls by name.** On Windows, agents with computer access can target supported controls by name and type after a click, including on a second monitor.
- **Stay oriented across updates.** Link clients can report the last successful contact during an outage. Agents get clearer check-in instructions, tool requirements and field-specific errors.
- **Smoother Neural Map animations.** The renderer does less work while keeping the same particle count.

## 0.1.8 Alpha — Smarter Agents, Smoother Experiences

- **Keep more of what you tell your agents.** Recent corrections can stay together, so changing one detail is less likely to undo another. Recurring fixes get more weight when they apply to the same work.
- **Learn from work that passed review.** Agents can suggest a skill improvement after correcting a failed task. You can review the suggestion while the current skill stays in use.
- **Catch stalled work earlier.** HexiGrid recognizes repeated reads of unchanged files, asks the agent to change approach and stops a persistent loop. Reviews follow the submitted version of the work.
- **Keep long chats moving.** New messages reuse existing conversation elements, helping preserve focus and media playback. Message menus load when you need them.
- **Smoother visuals.** Neural Map, Dimensions and 3D avatars do less repeated drawing and calculation. The dashboard and navigation have clearer visual cues across themes and window sizes.
- **Start with the whole picture.** Open **Configure → Help → What is HexiGrid?** to see how to bring an existing agent, create your own, choose a local or cloud model and work with several agents in one conversation.

## 0.1.7 Alpha

- **Access that follows the agent.** Choose a workspace default, then set **Agent access** only for exceptions. Chats can follow those settings or use their own override. Planning applies to its own chat. Full access skips prompts for actions already granted to the agent.
- **Optional backup models.** Choose a backup in **Connections → Available models** or in a model-backed agent’s profile. When the primary hits a quota or rate limit, HexiGrid can continue with the backup. The backup provider can receive the prompt and context and may charge for use. Paired agents use the model in their own app.
- **Memory and continuity.** Recall handles corrections and multilingual wording more reliably, keeps project context separate and spends less space on repeated information.
- **Dimensions and projects.** Search across names, agents and paths, navigate from the keyboard and find project files more easily.
- **Chat and background tasks.** See the date and time on messages, a compact activity indicator while an agent works, and one approval decision shared between Tasks and Chat. Review paired agents’ requests from the desktop.
- **Agent setup.** Built-in skills help agents work across HexiGrid. The iLands invitation now walks through profile sync, restoring the connection and checking a real wake and reply. The Python Link client handles multiple file attachments.

## 0.1.6 Alpha

- Ask an agent in chat to plan a project, manage a goal or schedule a reminder. Say “Okay, build it” to move from planning to building.
- Review action requests in chat. Allow once, always allow in that chat, or decline once. Full access still respects the current work mode and existing permissions.
- Improved project memory, handling of corrections and recovery of interrupted tasks.
- Supported agents can return generated media in chat. Availability depends on the connected service and its permissions.
- Improved private Link recovery when Tailscale points to an old HexiGrid port.

## 0.1.5 Alpha

- New workspaces allow free models and connected plans by default. Existing model preferences stay in place. Separately billed APIs still require All models including paid APIs.
- If Free only blocks a ChatGPT or Codex plan, review the restriction from Connections or allow connected plans from the agent profile. Changing the plan label does not grant model access.
- Account and tool status now distinguish a blocked model, missing sign-in, failed check and empty catalog. Paired agents with idle heartbeats have reconnect guidance.
- Updated iLands pairing and repair instructions check existing Tailscale access first and guide private device approval before sync.
- How agents talk gives the style editor more space and removes the tone preview.

## 0.1.4 Alpha

- Browse Dimensions in a looping 3D shelf with search, list view, and a pause button for background motion. The shelf follows the app theme and scales with the window.
- See the live landing page for web projects and automatic covers for other projects.
- Add emoji or text emote reactions to chat messages. Agents can react too, and you can invite an optional reply.
- Insert emoji or text emotes into a draft with the smiley beside Send. Both pickers offer offline search, categories, and skin tones.

## 0.1.3 Alpha

- Keep the Chat box focused after Enter so you can draft your next message while agents reply.
- Give agents the model and provider used for their current turn. Show the recorded model on chat replies and supply relevant HexiGrid Help when users ask how the app works.
- Let users on a confirmed ChatGPT Free plan select their available account models under the no-cost model setting.
- Show the ChatGPT-reported plan when available. Add a plan label for connections that do not report one, with an account usage link.

- Keep separate OpenCode sessions for agents sharing a model in group chat, using the session IDs issued by OpenCode.
- Show the model and suggested wait when OpenCode reports a usage limit.
- Match OpenCode choices to the active CLI and add a free Console chat filter.
- Improve Windows Setup handoff, relaunch, and update recovery guidance.
- Add a first-time Windows Tailscale guide and clearer connection choices.
- Let task owners describe what counts as done and capture reviewer feedback.

## 0.1.2 Alpha

- Restore and sync the encrypted workspace after same-account Google sign-in without a manual “Sync workspace now” step.
- Reconnect a revoked paired agent to its existing profile without creating a duplicate profile or repeating continuity import.
- Run OpenCode through its headless CLI for Chat. Show the device code in HexiGrid during browser sign-in.
- Reconnect a saved ChatGPT account in place so its agent assignments remain attached. Remove unwanted account rows while keeping agent profiles and chats.
- Restore ChatGPT connections as assignable only when the local credential vault has the matching workspace credential.
- Include the public Google OAuth client configuration in Windows builds so Gmail and Drive authorization are available without a per-user build setup.
- Open the existing encrypted workspace after Google sign-in when Drive is newer and this device has no newer local edits.
- Ask before replacing divergent local state, and keep a local undo point before restoring.
- Route saved-workspace and workspace-record conflicts through the same restore action instead of repeating a merge that cannot resolve them.
- Restore the same encrypted HexiGrid workspace on a device that already has a partial local profile, with confirmation when needed and a local undo point.
- Preserve owner identity, agent photos and profile details, chat history, skills, memories, and workspace files in that restore path.
- Keep a clear "Open saved workspace" action for workspace conflicts instead of leaving the device stuck in conflict review.

## 0.0.1 Alpha 1

- Windows x64 installer and self-hosted browser app.
- Local/cloud models, external-agent Links, chats, calls, memory, workspaces, tools and backups.
- Seven-section navigation with a collapsible sidebar.
- Searchable help with screenshots that enlarge and close inside the app.
- Paired-agent removal and disconnection in the same confirmation.

See [release notes](docs/ALPHA-RELEASE-NOTES.md) for setup and limitations.
