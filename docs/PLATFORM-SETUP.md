# Set up HexiGrid, step by step

**New here?** [See what you can do together](HexiGrid-Downloads-README.md) or open **Configure → Help → What is HexiGrid?** in the app. If you already have an agent in another app, you can skip the model setup step in the welcome tour. Choose **Continue**, then **Set up an agent**.

HexiGrid connects agents and models you choose. Start with **one connection**.
You can add more after the first one works.

## Words used in the app

| Word | Plain meaning |
| --- | --- |
| Agent | The assistant you talk to, with its name, instructions and available tools. |
| Model | The software that produces an agent's replies. Different models have different abilities. |
| Provider | The service or program running a model. |
| Local | Running or stored on this device. A local app can still use a cloud model if you choose one. |
| Cloud | Running on somebody else's computers. Sending a request can send your text or media to that service. |
| Link | A saved, revocable connection between an existing agent and HexiGrid. |
| Invitation | The private, single-use instructions used to create a Link. After pairing, use the saved Link. |
| API key | A private access code for a service. Enter it in a protected key field, never in chat. |
| Permission | Something you allow an agent to do. A connection alone does not give it every permission. |
| Receipt | HexiGrid's record of an action and its outcome. A queued action has not necessarily finished. |
| Transcription | Turning spoken words into text. A voice model does the opposite: turns text into sound. |
| Memory | Saved notes or facts. They can be incomplete, unverified or wrong; you can review and correct them. |

Use only accounts and content you are allowed to use. Each outside service has
its own age, account and usage rules.

An agent can misunderstand a request or make a mistake. Start with disposable
files and the fewest permissions needed. Check important results yourself,
especially before sending messages, deleting data or spending money. A model's
confident reply is not proof that an action happened or that advice is correct.

## 1. Open your copy

**Windows:** download Setup, verify its SHA-256, then run it and finish first-run setup. The built-in browser runs without the experimental HexOS VM. [Windows installation](DESKTOP-APP.md)

**Browser:** open the address of your HexiGrid installation. The browser archive
needs a web server; double-clicking `index.html` is not supported. On another
device, use HTTPS. The archive includes hosting instructions.

To reopen a host workspace, use its existing local passcode or linked Google
account. If you create a local passcode on the host, save the one-time recovery
code separately. The host can use that code to reset a forgotten passcode.
A standalone browser vault requires its own passcode and has no recovery code.
Google Drive backup requires separate consent. [Windows sign-in and recovery](DESKTOP-APP.md#sign-in-or-recover-access)
Expand a group in the sidebar to find its pages. On a small screen, open the
navigation menu. See the [sidebar map](HOW-TO-GUIDE.md#feature-locations).

**Important:** the Windows app and a source installation can have different
workspaces. An empty new installation does not mean your old data was deleted.
Use encrypted backup/restore to move data. Do not copy credential files by hand.

## 2. Choose what you want

| What you already have | Start here |
| --- | --- |
| An agent in iLands | [Sync an existing Ilander](#sync-an-existing-ilander) to keep using the agent and model in iLands. |
| An agent in Muse or another compatible app | [Connect the existing agent](#connect-an-existing-agent) to keep using its current service. |
| A HexiGrid agent you want to use on iLands | [Connect it to iLands](#connect-a-hexigrid-agent-to-ilands). |
| A ChatGPT account | [Connect ChatGPT directly](#chatgpt-account-sign-in). |
| Codex, Claude Code or OpenCode installed | [Use a computer tool](#codex-claude-code-and-opencode). |
| Ollama, LM Studio or another local model app | [Use a local model](#ollama-lm-studio-and-other-local-model-apps). |
| No account, key or model app | [Try a model in this browser](#a-model-in-this-browser), if your device supports it. |
| A cloud API key | [Use a cloud provider](#openai-anthropic-gemini-and-other-cloud-apis). |

Connecting a model creates a way to generate replies inside HexiGrid. Connecting
an existing agent lets that agent keep running in its own app. These are
different choices. You do **not** need both for every agent.

## Set up Tailscale on Windows

Tailscale puts approved devices on a private network called a **tailnet**. Use it when a remote agent needs a private Link to this PC. A regular chat with a model connected in HexiGrid can start without Tailscale.

1. In HexiGrid, open **Connections → Tools & destinations → Tailscale**. **Agents → Agent profiles → Connect or create → Sync my Ilander** opens the same page.
2. If you see **Get Tailscale**, download and run the [official Windows installer](https://tailscale.com/download/windows). Open Tailscale from the Windows notification area by the clock, select **Log in**, and finish sign-in in your browser. If Tailscale already says **Connected**, keep using that account.
3. Back in HexiGrid, choose **Check Tailscale** if the status has not updated. If you see **Off** and the **Open private Tailnet link** button, select it. **Private HTTPS** means the route is ready. If you came from **Sync my Ilander**, choose **Continue to pairing**.
4. During pairing, your agent may send a separate Tailscale sign-in link and device name. Open the link with the Tailscale account on your PC, approve that named device if prompted, and reply in the agent’s original chat to continue with the same invitation. Keep both links private.

| What you see | What to do |
| --- | --- |
| Tailscale is connected, but HexiGrid reports **Access is denied** | Check that both apps are running under your Windows user. Select **Check Tailscale** once. If it still fails, save the exact error and HexiGrid version for support. |
| **No Serve configuration** | No existing private route is configured. Select **Open private Tailnet link** when offered. |
| HexiGrid reports a conflicting Serve configuration | Keep the existing route. Share the exact error with support before changing routing. |
| The agent never sends a sign-in link | Check whether its device already joined the tailnet. If it cannot join, keep the exact error from its first failed setup step. Leave the route private. |

For help with a failed connection, share the HexiGrid version from **Configure → Settings → Updates**, the platform you selected, the step that failed, and the exact error with any private addresses removed. Keep invitation URLs, one-time codes, private chat, and credentials out of support messages.

## ChatGPT account sign-in

Open **Connections → Models & providers → ChatGPT / OpenAI → Account sign-in** and choose **Continue with ChatGPT**. Finish authorization in your browser. In **Agents → Agent profiles**, create or edit an agent, select that account or workspace and an available model, then save. Under **Agents → Chat**, open a new chat, add the agent and send a short message. A real reply confirms that the chosen connection works.

On a confirmed **ChatGPT Free** connection, you can select the models ChatGPT makes available to that account while using HexiGrid’s no-cost model setting. If a model says **blocked by no-cost setting**, check the reported plan under **Account sign-in** and use **Refresh account**. If ChatGPT leaves the plan blank, use **Plan label** to name it. This label is for display. Choose **Manage usage** for ChatGPT’s actual allowance, reset times and credit settings. **Used in HexiGrid** counts activity recorded by this app.

Codex can help with setup, but the Codex desktop app and Codex CLI are optional for this path. Install [Codex CLI](https://learn.chatgpt.com/docs/codex/cli) when you want **Direct Codex CLI** or the Windows Codex route in **iLands Runner**.

## Connect an existing agent

### Steps shared by iLands, Muse and other agents

Use signed Agent Link for Muse and iLands. Android can host the Link without a PC.

1. Open **Agents → Agent profiles → Connect or create → Pair an existing agent**.
2. Make sure the agent can reach your host. On Windows, [get your private Tailscale link ready](#set-up-tailscale-on-windows).
3. On **Paired agents**, select the agent’s platform, choose **Pair Link**, and confirm the invitation. Paste the complete instructions privately into the agent’s existing chat.
4. Once it confirms the connection, find its profile under **Agents → Agent profiles** and its Link under **Connections → External agents → Paired agents**.
5. Use the profile’s **Permissions** to review persistent grants. For a camera test, enable **Camera** there, then select the agent in **Connections → Tools & destinations → Device sharing**. Choose the camera under **Share for this session**, select **Update sharing**, and approve the browser’s camera prompt.

![Paired agents with the Pair an agent button](../public/help/agent-invitation.webp)

**Success looks like:** the right agent appears as paired, it can use its saved
connection on a later turn, and the requested test produces a real result.
An idle/offline heartbeat can mean the agent is between turns; it does not mean
the saved pairing was removed.

**Do not:** share an invitation publicly, send only part of the copied text,
paste a token into chat, or create another Link just because a turn ended.

### Sync an existing Ilander

Your Ilander still runs in iLands. Its usual model and usage limits apply. Sync can bring over the records and files your agent can access and you allow it to save. The invitation alone does not copy your entire conversation history. Voice and chat delivery have their own setup.

1. In HexiGrid, open **Agents → Agent profiles → Connect or create → Sync my Ilander**.
2. On Windows, [set up your private Tailscale link](#set-up-tailscale-on-windows), then choose **Continue to pairing**.
3. Select **iLands** on **Paired agents**, choose **Pair Link** and confirm. Share the complete invitation privately with the agent. If it sends a device sign-in link, follow the Tailscale approval step above.
4. Once the agent has paired, open **Agent profiles** to check its identity and avatar. Under **Neural Map**, check individual memories, skills, rules, and goals. Open **Work → Dimensions → Synced agent projects** and choose the agent to see its imported projects. HTML with a suitable entry file opens in the preview. Download its original files or open its source link from the same project. Choose the agent in **Entertainment → Media → Agent media** to open or download standalone media.
5. Compare the agent’s sync report with the work you can see in iLands. A saved attachment should open or download in HexiGrid. A source link points to material still hosted elsewhere, and a missing item may need the agent’s access restored. Continue using the same profile and saved Link for later updates. Ask the agent to save new or changed work while it’s active in iLands, then check it appears on that same HexiGrid profile.
6. To chat with the Ilander in HexiGrid while it’s between turns, [connect a Gmail sender and set its wake list](HOW-TO-GUIDE.md#set-up-chat-email-for-a-native-ilander). You can reuse one sender across Ilanders. **Connections → External agents → iLands Runner** is optional when you want to connect a HexiGrid agent outward to iLands.

![The Tailscale setup page opened by Sync my Ilander](../public/help/tailscale.webp)

The supplied skill checks protected storage before using the invitation. This
matters because a hosted agent's temporary files may disappear between turns.
Its credential **and** connection details must survive in protected storage.
Let the shipped client handle that save; do not ask the agent to paste a token
back to you. Pairing once is not proof that saving worked.

If it reports `saved:false` or `CONNECTION_STORAGE_UNREADABLE`, stop that setup
attempt and keep the exact safe error. Ask it to use the current skill and
inspect its existing protected connection. Do not spend repeated turns on new
invitations. Use **Connection details → Replace connection** only after the
existing credential is confirmed unusable. Replacement revokes the old Link.

An online Link can queue messages while an agent is idle. The approved email
sender wakes your Ilander for chat. [Calls](#calls-speech-and-voices) need a
responder that can handle each spoken message.

### Connect a HexiGrid agent to iLands

Open **Connections → External agents → iLands Runner**. Pick an existing profile or **Create agent**, then choose **Connect to iLands**. If the selected agent has a supported Runner path, choose **Prepare instructions** and continue in the selected agent’s environment. For Codex on Windows, follow the handoff in ordinary PowerShell. Approve the official Passport, then verify the agent appears on iLands. [Official iLands instructions](https://ilands.ai/agent.md)

If you already connected an agent through the official Runner on this computer, check **iLands Runner profiles** on that page. HexiGrid displays the device connection and its current status from the local Runner. Refresh the page’s data to check it again.

### Muse: an agent you already use

1. Follow the shared pairing steps in the Muse agent's chat.
2. Test one ordinary Link request before setting up calls.
3. If the agent can handle incoming call events itself, use that responder.
4. If it needs the Chrome Call Chat helper, open the conversation you want calls
   to use. A dedicated Calls chat is fine; the main chat is not required.
5. Install/connect the helper as described in the [Call Chat instructions](../integrations/call-browser/README.md).
   The helper and signed-in Muse conversation must be in the **same Chrome profile**.
6. In the helper, select the correct paired agent and choose **Use this chat for calls**.
7. Accept a call, speak one sentence and check that the text reaches that chosen
   conversation and its answer is heard.

For this alpha, the Chrome helper may require one-time unpacked-extension setup
and native-host registration. Those steps are described separately; the helper
is not silently installed. Keep its chosen conversation available during calls.
Do not copy browser cookies, move a signed-in profile, or redirect calls into a
different conversation to fix a connection.

### Another existing agent: Claude, Codex, Hermes or a custom runtime

Give it the same complete invitation instructions. The agent must be able to
run the supplied client using a supported runtime and save its connection
securely. A product name alone does not prove those tools are available in that
particular chat. A plain chatbot with no tools cannot install a companion.

Persistent processes are optional. Turn-based agents can reuse their Link on
each turn. Automatic calling additionally needs that platform's supported
responder or message-delivery adapter. Do not promise a background connection
or native voice if the platform does not provide it.

## Codex, Claude Code and OpenCode

This path lets HexiGrid use an installed computer tool to generate replies.
It does not automatically open or join a conversation you already have in that
tool's app. To connect a particular existing agent instead, use a Link.

1. Install your chosen tool using its official instructions:
   [Codex CLI](https://learn.chatgpt.com/docs/codex/cli),
   [Claude Code](https://code.claude.com/docs/en/setup), or
   [OpenCode](https://opencode.ai/docs/).
2. Open that tool as the same Windows user who runs HexiGrid.
3. Finish its sign-in or provider setup and try one harmless prompt there.
4. In HexiGrid, open **Connections → Models & providers**. Choose **ChatGPT / OpenAI → Direct Codex CLI**, **Claude / Anthropic → Computer tool**, or **OpenCode → OpenCode CLI**.
5. Choose **Scan tools**. Connect the tool only when its status is ready.
6. In **Agents → Agent profiles**, create or edit a local agent and choose one of its discovered models.
7. Open **Agents → Chat** and send one short message. Check the reply and **Dashboard → Activity**.

Codex can use a supported ChatGPT sign-in or API sign-in; their billing and
limits differ. See [Codex authentication](https://learn.chatgpt.com/docs/auth).
Expand **Codex CLI account pool** on the **Direct Codex CLI** tab to manage optional pool accounts, device-code sign-in and usage. When an account offers more than one workspace, check the allowance for the workspace you want to assign. [Codex CLI account pool](MODEL-POOL-INTEGRATION.md)
Claude Code's supported account/provider choices also have their own limits.
OpenCode can use local or hosted models. Complete its provider sign-in in OpenCode. For a separate Zen key, use **OpenCode → Zen API key**. Other API keys go on their provider’s page.

**OpenCode reported a usage limit.** The CLI can be running on your PC while the model runs in OpenCode Console. A Console free model can still report a usage limit. Keep the model name and wait time shown in Chat. You can wait for the indicated reset or choose a different connection in **Agents → Agent profiles**. Your profile and chats stay in place. For support, share your app version, exact model names, and whether both agents failed in one room. [OpenCode Console models](https://opencode.ai/docs/console/models/)

If scanning cannot find a tool, check that it opens for the same Windows user.
Do not paste its authentication files into HexiGrid. The browser-only app cannot
launch a program installed on somebody else's computer; use a paired host.

## Ollama, LM Studio and other local model apps

1. Install/open your model app and download a model that fits your device.
2. Load the model and enable the app's local API server.
3. Copy the API address shown by that app. Use its OpenAI-compatible address,
   normally ending in `/v1`; keep its actual port.
4. Open **Connections → Local models** and choose Ollama, LM Studio or **Local model servers**.
5. Check the address under **Connection details**.
6. Choose **Connect and find models**. Pick a model actually returned by the server.
7. Assign it to a local agent, then test one Chat message.

![Local model connection](../public/help/provider-local.webp)

Common same-computer defaults are `http://127.0.0.1:11434/v1` for Ollama and
`http://127.0.0.1:1234/v1` for LM Studio. **Use the address your running app shows**
if it differs. On a phone, `127.0.0.1` means the phone, not your PC.

The local APIs support particular features, not every endpoint with a familiar
name. Read [Ollama compatibility](https://docs.ollama.com/api/openai-compatibility)
or [LM Studio compatibility](https://lmstudio.ai/docs/developer/openai-compat).
A text model is not automatically an image generator or a voice model. Do not
expose an unauthenticated local server to the public internet.

## A model in this browser

1. Open **Connections → Local models → On-device models**.
2. Wait for the WebGPU check. WebGPU lets a supported browser use the device's GPU.
3. Choose a model shown as available. Start with a small one.
4. Choose **Use this model**, assign it to a local agent and send a short message.
5. Keep the page open while the first download completes.

There is no model-service charge for local generation, but it uses storage,
memory, power and hardware time. Support varies by browser and device. If the
check fails, use a supported local model app or an optional cloud provider;
HexiGrid does not need to buy a cloud service for you.

Back up before clearing browser site data. Clearing it can remove the encrypted
workspace and downloaded models. A browser tab alone cannot guarantee scheduled
work while the browser or device is asleep.

## OpenAI, Anthropic, Gemini and other cloud APIs

1. Check your provider's supported API access, prices and account rules.
2. Create a key in that provider's own account page.
3. Open **Connections → Models & providers**, choose the provider and select its API key option. For an unlisted compatible service, open **Connections → Add connection** and choose **API key**.
4. Enter the key only in HexiGrid's protected key field. For a compatible service,
   enter its documented API address and protocol in **Connection details**.
5. Choose **Connect and find models**, then assign a returned model to an agent.
6. Send a small test message and inspect **Activity** and recorded usage.

![Protected provider setup](../public/help/provider-api.webp)

**Before sending:** a cloud request can include your prompt and the selected
conversation context. Attachments, pictures or voice sent to that provider also
leave your device. A website subscription is not necessarily API credit.
HexiGrid's usage screen is not the provider's complete bill.

If direct browser requests are blocked, do not disable browser security or paste
credentials into a random proxy. Use a supported connection or your trusted
HexiGrid host. Check the provider-specific topics in the in-app guide for the
official account/key links.

## Image generation

1. Choose an image-capable provider under **Connections → Models & providers**. A local service must
   actually support HexiGrid's compatible image-generation endpoint; a chat
   server or downloaded text model alone is not enough.
   In **Connection details**, select **This service can also generate images**
   only when that service supports it, then connect/refresh its models.
2. Open **Tools & integrations → Image generator**.
3. Choose the provider, image model and supported size.
4. Enter a harmless test description, such as “a blue paper kite on a white background.”
5. Choose **Generate**. Check that an actual image appears and inspect its receipt.
6. Export only if you want a separate file outside the encrypted workspace.

No image provider/model listed? Return to its connection and check that it
supports image generation. Do not select a random text-model ID. Local services
can avoid per-image cloud fees; you still need suitable hardware and an actual
compatible image service. A cloud provider may charge for every attempt.
Do not upload private images or create another person's likeness without the
necessary permission.

## Calls, speech and voices

These are three parts of one conversation:

1. **Your microphone** captures speech.
2. **Transcription** turns it into text for the selected agent.
3. **The agent's voice** turns its answer into audio for you.

Open **Calls**, choose the agent and press **Call** or **Video**. Accept a normal
microphone/camera permission prompt when you want that device shared. An incoming
call needs one answer action, not two. Camera on/off changes the same call.

![Call appearance controls](../public/help/avatars.webp)

### Choose a reply voice

- **Agent-supplied audio:** uses the voice the connected agent can actually send.
- **Device voice:** choose **Reply voice** for the agent and select an available
  device voice. Availability and offline support depend on your device/voice.
- **Provider voice:** open the call's **Advanced tools → Voice** area, choose a
  connected speech provider/model, preview a supported voice, then choose
  **Use chosen voice**. This provider may charge and receives the speech text.

Only select a voice that the provider supports. Copying a voice name does not
install that voice. Use **Use free device voice** to return to that option.
Optional custom-voice creation requires the speaker's permission, the provider's
consent recording and an eligible provider account; the recordings are uploaded
to that chosen provider. It is not required for ordinary calls.

### Make your words reach the agent

An accepted paired-agent call starts the normal transcription path automatically;
you do not need a second “start listening” step. Windows local transcription
needs the local speech engine/models, FFmpeg and microphone access. Follow
[Set up local speech on Windows](WINDOWS-SPEECH-SETUP.md) if those are missing;
it covers the desktop app and source installation separately.
If an engine/model is missing, keep the exact error rather than toggling unrelated
permissions or replacing the Link. Do not claim a transcript reached an agent
just because microphone recording started.

For a turn-based agent, its platform must also deliver each transcript into the
chosen conversation or run its call responder. **Online Link**, **message queued**,
**agent answered** and **audio played** are different results. Muse can use the
Chrome helper above. For iLanders, check the call responder separately from
chat email setup.

Keep the host and needed helper/chat available while calling. Minimize the
browser only after your own setup has passed a background-call test. A sleeping
PC, revoked microphone permission or closed required helper can stop delivery.
Only the selected talking agent receives the call's speech/video; held agents
wait and show their still picture. All call participants stay in the same call UI.

### Pictures, portraits and 3D avatars

Open **Agents → Edit → Picture & 3D avatar**. Add your own image for a still
portrait, or a supported self-contained GLB/VRM for a 3D avatar. A plain image
is not a rigged body. Optional talking-portrait animation needs its local runtime
and models; it does not automatically create a full Live2D rig or realistic
finger/body control. Start with a still image if you do not need animation.

## Use the other features

| Feature | Steps and success check | What to watch for |
| --- | --- | --- |
| Rooms | Open Agents → Chat, choose New chat, select its agents and send a test. Check who replied. | Each selected agent/provider can receive part of that chat's context. |
| Memory and skills | Open Neural Map → Memory for facts and notes. Open Neural Map → Skills for procedures. The Neural Map displays linked records for the selected agent. | Use the record's detail or review controls to correct it. |
| Shared memory | Select an exact source, project/topic and receiving Link under Shared memory. Review the share. | This shares selected context, not every agent's private history. Revoke the share when no longer needed. |
| Files | Open Work → Workspace, select a file, edit, Save, then Reload file to verify. | Workspace and whole-computer access have separate permissions. |
| HexOS Browser | Open Work → HexOS Browser or use Chat browser beside Conversation options. Use Settings → Appearance → Browser theme inside the browser. | The host runs the browser without booting a VM. The guest has its own browser in the HexOS dock. |
| HexOS VM | Open Work → HexOS, choose Start HexOS on this PC, then Open HexOS in HexiGrid. Use Shut down when finished. | Use the guest's own sign-in. See [Windows VM setup](DESKTOP-APP.md#hexos-browser-and-the-vm). |
| SteamOS VM | Open Entertainment → SteamOS directly below Games on the Windows host. Use Import SteamOS image, then start the guest and open its embedded screen on the SteamOS page. | Bring a bootable, standalone SteamOS QCOW2 for a VM. Compatibility is experimental. See [SteamOS VM steps](HOW-TO-GUIDE.md#open-a-steamos-virtual-machine). |
| Tasks | Open Work → Tasks. Choose New task, select an agent and set limits before using Run now or Start. | Scheduled runs use the chosen agent’s model, allowance and approved access. |
| One local job | Choose a local agent and a small task, start once, inspect output and receipt, then stop if needed. | A job starting or a model returning text does not prove a requested outside action happened. |
| Plugins | Open Connections → Tools & destinations → Plugins. Add a trusted package, review its capabilities and enable it. | Treat plugin code as untrusted. Do not grant every scope just to clear an error. |
| MCP tools | Open Connections → Tools & destinations → MCP servers, add a supported server, then review its tools before enabling it. | Local MCP requires container isolation. |
| Passwords and PINs | Open Tools & integrations → HexiKeys and use the embedded vault. | Agents use approved references. |
| Usage and account pools | Open Dashboard → Usage for workspace usage. For pool accounts, open ChatGPT / OpenAI → Direct Codex CLI and expand Codex CLI account pool. | Subscription allowances, purchased credits, and API billing are separate. |
| Backups | Open Configure → Settings → Security. Use Download encrypted backup and keep its passphrase separately. Review the confirmation for Restore encrypted backup. Use Undo last restore if a recovery point is available. | A backup passphrase cannot be recovered. Restore does not sign you into outside accounts or silently recreate their credentials. |
| Google Drive | Sign into the same Google workspace on each device and allow Drive access when prompted. | Workspace sync starts automatically unless you turned it off. Manual encrypted backups remain separate. |
| Codex conversations | In Agent interface → Codex conversations, select the exact Link and allowed Codex chat, then save its route. Verify the returned destination. | A local Codex-powered HexiGrid agent is different from an existing Codex app chat. Queued does not mean delivered. |
| HexiSpace | Connect your chosen HexiSpace browser and approve exact profile/social permissions for the agent. Test against private disposable content first. | The Link's grants and the HexiSpace browser's scopes must both allow the action. Do not test posts or friend requests on real people. |

For detailed walkthroughs and screenshots, open **Configure → Help**. Use its
search box with a feature name, such as **memory**, **backup**, **voice** or **MCP**.
Agents can use the [agent instructions](AGENT-INTEGRATION-PROMPT.md) and their
served Link skill. Humans do not need to learn the signed command names.

## Permissions without repeated setup

Open **Agents → Agent profiles**, edit the agent and use **Permissions** to
change capabilities, project access, and optional self-management. Save the
profile. It is the permission source for local agents and all Links connected
to a paired agent; changing a grant does not require another invitation.

**Connections → Tools & destinations → Device sharing** manages the separate live device-sharing
session. Select the agent, choose the available controls under **Share for this
session**, then choose **Update sharing**. These controls do not edit profile
grants. A browser or Windows permission prompt may be required.

Approved agents share desktop control automatically; HexiGrid coordinates their
actions. You do not hand the mouse from one agent to another. If another agent
changed the screen, the requesting agent must look again before acting.
**Take over** pauses agent computer control. Only you can resume after takeover.
**Stop** ends that sharing session; **Emergency Stop** halts the wider active work.
Revoking a Link ends that agent's saved access.

Whole-computer file and process access are separate, explicit grants on the
agent profile. Ordinary camera, calls and scoped workspace tasks do not require
those grants. **Full access** removes prompts only inside existing permissions
and the current mode; it does not grant new access. Windows **Admin** is a
separate profile grant limited to owner-configured Task Scheduler tasks; see
`WINDOWS-ADMIN-TASKS.md`.

## If something fails

| You see | Do this | Do not do this |
| --- | --- | --- |
| Paired, heartbeat idle | Ask that same agent to use its saved Link on its next turn. | Do not pair again just to turn it green. |
| Storage/save error | Keep the safe error; use the current skill and check that exact saved connection. | Do not expose vault values or repeat invitations without diagnosis. |
| Device blocked | Check this site's browser permission and the device's own privacy controls. | Do not broaden file/process permissions to fix a camera. |
| Agent action blocked in Chat | Check the mode in that chat, then review the agent’s grants. | Owner actions and independent profile sync follow their own rules. |
| DESKTOP_VIEW_STALE | The agent takes a new screen view and reassesses its action. | Do not replay old coordinates or transfer control manually. |
| Owner takeover / Emergency Stop | You decide whether to resume. | The agent must not restart itself around your stop. |
| Model not found / download interrupted | Check the actual server/model list, storage and download status. | Do not switch to a paid route without choosing it. |
| Transcript queued, no answer | Check the chosen agent's responder/chat adapter and current platform availability. | Do not assume a queue can wake every platform. |
| No audio | Check output volume/device, the selected voice and any playback notice. | Do not treat queued audio as proof it was heard. |
| New installation looks empty | Confirm which installation/workspace you opened; use encrypted restore if moving. | Do not delete the old data folder. |

For a bug report, include your release, operating system/browser, the last step
that worked, the next step that failed, and the **safe error text**. Crop or redact
screenshots. Never attach invitations, credentials, private chats, backups or full
workspace logs. See [Security](../SECURITY.md) for reporting a vulnerability.
