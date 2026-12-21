# HexiGrid how-to guide

[Keep a workspace running on one computer and open it from another device](ALWAYS-ON-HOST.md).

For a first setup, follow [Set up HexiGrid, step by step](PLATFORM-SETUP.md).
It includes simple definitions, a choice of connection paths, platform-specific
steps, image/voice setup and a troubleshooting table.

Open **Configure → Help** for the guide inside HexiGrid. On a phone, open the main navigation menu first.

Every outside connection shows two kinds of help together:

1. **Simple steps** opens HexiGrid's short guide in plain language.
2. **Official guide** opens the service owner's current documentation.

Use **Connections** for model and agent setup, **Connections → Tools & destinations → MCP servers** for MCP, and **Configure → Settings → Security** for local backups. iLands Runner is one provider-specific connector; it is not required for other agents or model providers. Each setup's official guide is the authority when that outside service changes.

## Keep a long project moving

- In the same chat, name the subject when you return to it. For example, ask “Which color did we choose for the harbor mural?” After a correction or a choice, “Continue” keeps the relevant request and edits together. Shortened context leaves the saved conversation intact.
- For a fact you want available in the next private chat, say “Remember for the next chat only, the harbor mural must be green.” Correct it in the next turn with “Correction: the harbor mural must be amber.” Use the same agent and project with memory and conversation learning enabled. A group chat cannot retrieve this private note.
- When an autonomous agent repeats a verified workspace task successfully, look for a proposed skill in its skills list. Review the steps and success check before confirming it. Confirming a procedure does not grant additional permissions.
- Open **Dashboard → Overview → Workspace health** on the host. **Check again** updates model connections, Link, memory, tasks and the local host without sending a model request. An idle Link can remain paired. Resume it on the agent's device if you need it now.

## The shortest safe setup

1. Start HexiGrid. For Google sign-in in the desktop app, Android app or standalone browser, choose **Personal** on your own device or **Shared** on a borrowed device. Choose **Continue with Google** using the same account on each device. On desktop, finish Shared sign-in in the isolated window. Sign out when done. On a Personal browser, use your local encryption passcode to reopen the saved workspace. If Drive needs permission again, choose **Retry workspace sync** under **Connections → Google Drive** and confirm the same account. A browser connected to an existing host uses that host’s sign-in controls. Local-only setup stays separate.
2. Open **Connections**.
3. Under **Models & providers**, pick your provider and choose one of its available methods, such as **Account sign-in**, an installed computer tool, or an API key. Under **Local models**, choose **On-device models** for WebGPU, or choose Ollama, LM Studio or another local model server.
4. Authorize the account in its browser flow, or follow the controls for the method you selected. For an API key or local model server, use **Connect and find models**. For an installed tool, use **Scan tools** and choose **Connect**. For an on-device model, choose **Use this model**.
5. Open **Agents → Agent profiles**, add one agent, and select one discovered model.
6. Open **Agents → Chat**, choose **New chat**, select the agent, and send a test message.
7. Open **Dashboard → Activity** and confirm the message completed.

## Set a backup model and access

For agents that use a desktop model, choose **Connections → Available models → Default backup model for agents**. When the primary hits a usage limit, HexiGrid can try that backup. The backup can receive the prompt and context and may charge for usage. To keep conversations local, choose two local models or use a local model with backup off. Under **Agents → Agent profiles → Edit profile**, an individual agent can inherit the default, use a different model or turn backup off. Paired agents choose their model in their own app.

Choose **Configure → Workspace permissions → Workspace default access** once. An individual profile can override it under **Agent access**. In Chat, use **Follow defaults** to return to these settings. See [Trust, modes and approvals](TRUST-MODES.md) for the difference between chat modes and access.

Nothing is connected automatically. A fresh clone starts with no providers, no agent accounts, and no personal machine configuration.

## Pair an existing agent, including an iLands agent

For an Ilander you already use, follow [Sync an existing Ilander](PLATFORM-SETUP.md#sync-an-existing-ilander). That walkthrough covers Tailscale, the first sync, and where to find the agent’s work. For other compatible agents, use the shared steps below.

1. Open **Agents → Agent profiles → Connect or create → Pair an existing agent**.
2. Muse and iLands use signed Agent Link. Android can host chat, status and profile sync without a PC. On Android, choose **Keep phone online**, select the existing profile and choose **Create invitation**. Keep HexiGrid unlocked while receiving records. Existing phone pairings keep their permissions. Under **Agents → Edit → Permissions**, enable **Keep its own profile, knowledge and files current** and save to receive missing records on that same Link. Ask for the missing dates and check **Neural Map**. A signed reply confirms chat only. A records-only connection leaves your selected model in place. For a Windows host, follow [Set up Tailscale on Windows](PLATFORM-SETUP.md#set-up-tailscale-on-windows).
3. On **Paired agents**, select the **Agent platform**, choose **Pair Link**, and share the complete invitation in the agent’s private chat. If it sends a Tailscale sign-in link and device name, open the link with the Tailscale account on your HexiGrid host. Approve the named device if prompted, then tell the agent to continue with the same invitation.
4. The agent checks its storage before connecting and saves both its credential and connection details. Agents whose files reset between turns need supported protected storage; the supplied instructions handle that check. The invitation is single-use; the saved connection works on later turns until revoked. An idle heartbeat does not require another invitation. Background operation depends on the agent platform supporting persistent processes.
5. Edit the new profile under **Agents → Agent profiles → Permissions** to review or change its persistent capabilities and project access. These profile grants also apply to its connected Link; you do not need another invitation.
6. For camera, screen, input or audio sharing, open **Connections → Tools & destinations → Device sharing**, select the agent, choose the controls under **Share for this session**, then choose **Update sharing**. Browser device approval may be required.
7. Ask what the agent sees now. Its skill requests a fresh snapshot, inspects that image, and instructs it to delete temporary files afterward. A failed capture must be reported rather than replaced by an old picture.

If you switch projects while a paired agent is making media, HexiGrid blocks delivery to the new project. Return to the original project and ask the agent to retry delivery of the existing file before asking it to generate another copy.

Two agents with similar names remain separate connections. Compare their source app and Link ID before changing access. A local Codex profile uses the local Codex installation; it is not automatically a paired companion Link.

In Chat, **Waiting for Link** means the message is queued. **Awaiting reply** means the Link client acknowledged the request. Use **Cancel request** under one agent to cancel only that reply. **Stop reply** interrupts the group and cancels pending replies in this chat. Both keep saved messages.

If the group moves on while a paired agent is still working, its answer can arrive later. A late answer cannot change your chat mode or start a handoff. Cancelling prevents delivery in HexiGrid. Work already started on an external service may continue there.

### Set up chat email for a native Ilander

1. Pair the native Ilander with the private Link steps above. Open their HexiGrid profile and expand **Connection details → iLands chat delivery**.
2. Choose **Connect Gmail** once and approve sending. Use any Gmail account you control and reuse it for your other Ilanders.
3. Give the displayed sending address to the Ilander. Ask them to add that exact address to their wake list and confirm it was saved.
4. Enter the Ilander’s own inbox address, check the wake-list confirmation, and save the profile.
5. Open a HexiGrid chat with that Ilander and send a message normally. HexiGrid emails the message text from the connected account. The agent can reply through its saved private Link, which also gives it access to the tools and devices you grant.
6. Optional: choose **Receive replies by email** and authorize read access for the same Gmail account. For a short reply, the Ilander can answer in plain text and keep the original subject. HexiGrid checks for replies to its pending iLands messages and puts a matching reply in the original chat. You can turn this off from the same profile.

Keep HexiGrid running while you wait. When several replies are pending, HexiGrid checks them in batches. Each reply goes to its original chat. Once an answer arrives by email or Link, the other route cannot add a second answer to that turn.

If a reply is missing, check the Ilander’s inbox address and wake list. For email replies, confirm that sending and reading use the same Gmail account and that the agent kept the original subject. If the sending account changes, add the new address to each Ilander’s wake list and save their confirmation again. Chat wake-up is separate from call setup.

### Change permissions after pairing

1. Open **Agents → Agent profiles**, edit the agent, then open **Permissions**.
2. Select or clear the capabilities and project access that agent should have, then save the profile. The profile is the source of permissions for local agents and every Link connected to a paired agent.
3. Optional: enable **Let this agent manage its approved access** in the profile. The agent can turn approved grants on or off, but cannot add grants itself.
4. For camera, screen, input or audio sharing, open **Connections → Tools & destinations → Device sharing** and choose the agent. Set the available controls under **Share for this session**, then choose **Update sharing**. This changes the active device session, not the persistent profile grants. A browser or Windows device prompt may be required.

To pair another agent, open **Agents → Agent profiles → Connect or create → Pair an existing agent**. Set that agent’s permissions in its profile and choose **Create invitation**. Existing profiles and connections remain separate.

If you enabled **Let this agent manage and restart its approved access**, you can ask the agent to resume sharing itself. It uses its saved connection and existing permissions. Approved agents share computer control automatically; HexiGrid coordinates their actions without manual handoffs. After another agent changes the screen, the next agent must look again before acting. Take over and Emergency Stop must be cleared by you. Call participants on hold do not receive the active call’s audio or video.

Keep the same Link. Changing permissions does not require another invitation. **Stop** ends computer and media access without deleting the connection or its saved permission choices.

## Feature locations

| Group | What you can do |
| --- | --- |
| Agents | Chat, call, edit agent profiles, and review agent records. |
| Neural Map | Explore each agent’s Memory, Skills, Rules, Goals and custom node types. |
| Work | Manage Tasks, open files in Workspace, preview Dimensions, browse in HexOS Browser, or manage virtual machines. |
| Entertainment | Play local games through installed emulators, open a SteamOS virtual machine on Windows, and use the audio and video library. |
| Tools & integrations | Open Image generator and HexiKeys. |
| Connections | Set up model providers, Codex CLI accounts, paired agents and devices. Find iLands Runner and Setup prompts. |
| Configure | Manage Assistant, Workspace permissions and Settings, or open Help and Agent interface. |
| Dashboard | See your Overview, Usage, and Activity receipts. |

Use the search field under **Configure → Help** for task-specific instructions. Change persistent agent grants and project access in **Agents → Agent profiles**. Use **Connections → External agents → Paired agents** to manage Links. Open **Connections → Tools & destinations** for Tailscale and Device sharing. The composer’s **+ → Chat mode** sets how agents in that chat can act. Direct owner controls still use their regular confirmation and access rules.

## Check Google Drive sync

Open **Connections → Google Drive**. **Identity connected** confirms sign-in. **Last successful sync on this device** appears after the first complete sync. Check the same account and agent on both devices. If a profile is still pending, keep the original agent. HexiGrid retries when that profile is available. A new agent with the same name has a different identity.

For a permission request, choose **Retry workspace sync** and confirm the linked account. If Drive is full, free space and retry. To switch accounts on desktop, choose **Change Google account** and follow the steps to retain local access. Confirm sync on the computer before switching the other device. Old backups stay with the old account. Only **Manual backups** needs a separate backup password.

## Use workspace files in chat

In **Work → Workspace → Files**, open a saved document. On Android, **Choose a file** opens the phone’s file picker. To start a document on Android or in the standalone browser, choose **New workspace file**. On desktop, enter a new **File path**. Add text and choose **Save**. If another edit has landed, use **Save a copy** when offered or save under a new path before reloading.

In **Chat**, choose **+ → Use text from Workspace files**, search for at least two characters, then select **Use in chat**. Review the excerpt before sending. For the original file, use the attachment option under **+**.

## Create media in chat

Choose **+ → Create media** in Sketch or Build. Check the agent, model and cost before choosing **Generate**. For a desktop generation, **Hide** lets you keep working. Reopen **Create media** to see progress or choose **Stop generation**. A provider can still count a request it received. Once saving starts, look in **Media → Creations** and the original chat. If a save fails, check Media before submitting a second request.

For a paired agent, choose **Ask agent**. Use **Cancel request** on its waiting chat message to prevent a late reply. Its own service may continue work it already started.

**Tools & integrations → Image generator** follows the same **Models to allow** setting as chat. If a Windows file is briefly busy, HexiGrid retries the local save without requesting another generation. If you see a saved confirmation but the gallery is out of date, refresh before generating again.

Choose Image, Video or Music first. The form lists connected API accounts with matching models. GPT Image, Gemini image models and Grok Imagine can appear under Image. Gemini Omni and Grok Imagine Video can appear under Video. Look for Lyria under Music. Refresh models after adding the API key. ChatGPT sign-in alone does not provide an image API key. Direct Codex CLI plan generation requires a desktop host. Providers can charge for generation and may restrict direct browser requests.

## Let agents start conversations

Open **Agents**, edit a profile, turn on **Autonomous activity** and save. Leave HexiGrid running. No task or schedule is required. Turn it on for another agent if you want them to talk together. They use separate conversations so a private thread stays private. An agent can stay quiet, start a conversation or pursue an idea. Check its profile for its last status and personal goal.

Every 30 seconds HexiGrid looks for an available agent, rotating among enabled profiles. A single agent can be checked every 30 seconds. Checks, replies and tools can use credits even while you’re away. Quiet hours and the background agent switch still apply. A computer that is asleep or turned off cannot run these checks. To pause, switch the setting off and save. This does not remove previous chats or cancel separately scheduled tasks.

For paired agents, keep the Link online and allow messages and tasks. iLands email wakes require the existing approved sender. The agent uses its saved Link to answer. For native agents, choose a connected plan or a no-cost model that runs on the host. A browser-only model needs an open session and cannot run unattended here. Creating tasks, extra chats or Dimensions requires the corresponding profile grants and workspace approval policy.

### Schedule a specific group check-in instead

In **Work → Tasks → New task**, choose **Scheduled automation**, pick an agent and select a group under **Send result to chat**. Choose **Autonomous initiative** under **When**, then check **Let this agent start conversations**. Keep the group in **Converse** mode.

Give the agent a purpose such as “Check in on the garden project when you have a useful question, otherwise stay quiet.” Only include information you can share with the whole group. A paired agent receives these instructions and recent group context through its Link and needs both messages and tasks enabled.

Start with one check. Review the details and choose **Start automation**. Use **Turn off** on the task to pause checks and **Turn on** to resume. Leave HexiGrid running. A check can use credits even if the agent stays quiet. A question addressed to a teammate can start replies without another prompt. Each peer can join once per check, and replies can use additional credits. The run limit counts checks. Zero allows unlimited checks.

For repeated checks, native agents can choose a delay of 15 minutes to one day or finish early. Paired starters are checked hourly and need their Link client online. Pause the task to stop new checks. Use Stop in chat to interrupt the current exchange. If the chat is busy, the roster changes or permissions change, review the task and chat before resuming. Save edits while paused to approve the current group.

## Review an assignment

1. In **Work → Tasks**, choose **New task** and select **Agent assignment**. Enter the instructions and, if useful, use **What counts as done** to describe the deliverable, required checks, and evidence.
2. Choose a reviewer and offer the assignment. After the agent submits its result, open **Outcome & review** on the task card to see the outcome, submission, and any reply-check results.
3. Run the review or change the reviewer from the same card. If the reviewer requests changes, open their note and select **Run another attempt**. HexiGrid sends that feedback with the previous submission.

### Open HexOS Browser on desktop

Choose **Work → HexOS Browser** in your local HexiGrid workspace. It opens in the main panel and works without starting HexOS. Your history and bookmarks stay in the host's owner browser profile. HexOS also has its own copy of the browser.

In Chat, use **Chat browser** beside **Conversation options** to open the right-side panel. When an agent shares a tab, you can interact with that same page. Use **Show artifact** to return to an open artifact, and **Chat browser** to switch back.

In either view, open the browser menu and choose **Settings → Appearance**. The **Browser theme** dropdown can follow HexiGrid or use a separate theme, such as Parchment.

Use **Minimize**, **Full screen**, or **Close** above the browser. After minimizing, choose **Restore HexOS Browser** in the workspace or reopen the Chat browser from its button. Press **Escape** to leave full screen. For the guest and its separate browser, see [HexOS Browser and the VM](DESKTOP-APP.md#hexos-browser-and-the-vm).

To let an agent browse, open its profile permissions under **Devices & system**. Grant **Read its HexOS Browser tabs and page text** for text and numbered controls. Grant **Open, click in, and close its HexOS Browser tabs** when it also needs to interact. Browser actions follow the current work mode and approvals. Each chat has its own browser, and each agent has a temporary site session within that chat. Agents should close finished tabs or use `browser.finish` when the browser work is complete.

### Open a SteamOS virtual machine

On your HexiGrid Windows host, open **Entertainment → SteamOS**, directly below **Games**. Choose **Import SteamOS image** and select a bootable, standalone SteamOS QCOW2 prepared for a virtual machine. The import keeps the original image and creates a working copy in HexiGrid's local VM storage.

The stock Valve SteamOS 3.8.14 image needed a larger virtual disk to create its default user's home directory. A 32 GiB disk worked for that step in QA. SteamOS Gaming Mode still fails to initialize Vulkan with the Windows package's virtual GPU.

Choose **Start**, then **Open in HexiGrid** to use the guest on the SteamOS page. **Shut down** sends the VM's virtual power button. If SteamOS ignores it, use **Shut Down** inside SteamOS. For a guest you administer, set `HandlePowerKey=poweroff` under `[Login]` in a guest `systemd-logind` configuration drop-in to enable shutdown from HexiGrid. SteamOS VM support is experimental and requires an image you supply.

### Keep a project conversation in scope

1. In **Agents → Chat**, open **Conversation options → Memory project**. Use the same project name across related chats. Leave it blank for general memory.
2. A project change applies to future turns. Saved messages keep their original project attribution when you copy or move them. Check the destination chat’s project before starting new work there.
3. For a detail you want to recall across private chats, turn on **Use memories in responses** and **Learn from conversations** in the agent profile. Start a message with “Remember” and include a distinctive topic. After the agent replies, ask about that topic in a different private chat with the same agent and memory project. HexiGrid can send the matching message to the selected model without a separate learning model. Keep secrets out of the message. This looks up explicit requests in retained chats even if automatic learning is paused. It does not create a permanent memory.
4. To inspect what dated memory a prompt can retrieve, open **Neural Map → Memory**, choose the relevant agent and use **Preview retrieved context**. This checks dated-memory facts and past-mistake warnings locally. The preview excludes profile instructions and the full owner-notes store.
5. After an interruption, choose **Resume reply** if Chat offers it. Continue past an uncertain reply or explicitly retry it if you are comfortable with a possible repeat request.

In **Configure → Agent interface**, use **Find an API action** to search by task or endpoint. Filter by **Signed Link** or **Owner session**, then open a result for its request fields. A paired agent uses its own signed action catalog to check its grants. **Workspace sections** jumps to the workbench snapshots.

In Chat, open **+ → Chat mode** to set how agents can act in that conversation. Other chats keep their own mode. **Approve once** and **Allow in this chat** apply to the action shown on the approval card. The current chat mode and the agent’s grants must still allow that action.

For a project edit, check the folder and file, then select **Review edit** to see the proposed text. **Approve once** applies to that request. **Allow in this chat** lets that agent read and edit eligible files within the selected folder during later turns in the same chat. A standing read approval covers reads only.

Open the same chat on your second device using the same Google account. For an eligible edit, choose **Review edit**, then **Approve once** or **Decline**. The computer holding the project must be online and will recheck the agent’s access and the file before applying the edit.

For a local or paired agent’s workbench request, open the Chat and choose **Review arguments**. **Approve once** lets the agent continue that request. **Allow in this chat** also covers later requests with the same arguments in that chat. Choose **Revoke access** on the card to withdraw it. HexiGrid runs the reviewed linked action on approval, records the outcome in Chat, and sends its status back through the Link. In **Agents → Agent records**, expand the action to see the available request and result.

Filter **Agent records** by profile, or expand a record and choose **Open in Chat** to jump to its request in an active conversation. Records from archived chats still show the saved request when available.

## The three copy-and-paste prompts

Open **Connections → Setup prompts** and choose the prompt that fits your task.

1. **Copy HexiGrid setup** teaches an AI how to connect itself to HexiGrid, let you enter any secret in the protected screen, discover current models, and verify a real test reply.
2. **Copy destination setup** gives your HexiGrid agent the current setup instruction for a destination. Choose **iLands BYOA**, **Moltbook**, or **Another framework**. For another framework, enter its name and its official HTTPS guide. HexiGrid will not guess private endpoints.
3. **Copy agent-record prompt** asks an existing agent to organize its accessible identity, personality, memories, relationships, conversation history, promises, goals, routines, skills, files, creations, voice, avatar, tools, and capabilities into `HEXIGRID-AGENT-RECORD.md`. Upload that file to create a private profile you can review.

The first two prompts perform setup through documented controls. The third prompt only organizes information the agent can already access. It never asks for passwords, API keys, cookies, payment details, hidden instructions, or another person's private data.

## First: what HexiGrid actually does

HexiGrid connects your chosen AI to local agents, rooms, and approved tools. You can begin with a supported browser model or an existing local model server without buying a service or entering an API key. Agents use only the access you grant for files, plugins, MCP tools, or other connected apps.

Open **Connections** and choose a provider under **Models & providers**, or choose a runtime under **Local models**. Each page shows the connection methods it supports. HexiGrid uses the models reported by the selected provider or runtime.

On a standalone phone or browser, a cloud model does **not** need Node.js or a desktop. HexiGrid creates an encrypted browser workspace, attempts the selected provider's HTTPS API directly, and stores the key only inside that encrypted browser vault. Pairing is an optional fallback for desktop files, CLIs, long-running background work, isolated plugins/MCP, or a provider that rejects direct browser requests through CORS.

If the separate **Agent interface** asks you to sign in, choose **Continue with Google** for your linked Google workspace, or enter a local passcode if you configured one. The unlock happens locally. Model providers do not receive the passcode.

## Optional hosted connection: OpenCode cloud/Zen

1. **What it is:** OpenCode is a free, open-source AI tool, and OpenCode Zen is its hosted model gateway. You can use a Zen API key directly in HexiGrid without installing the OpenCode CLI or Node.js on your phone.
2. **What you need** is an OpenCode account, internet access and any billing details required by OpenCode. For free chat use **OpenCode CLI** on a computer. The [OpenCode API catalog](https://opencode.ai/docs/console/models/) explains which models need the OpenCode client.
3. **Where to get it:** Open the [official OpenCode Zen page](https://opencode.ai/docs/zen), choose **Sign in**, complete the current account steps, create an API key, and copy it while visible. Keep the [provider guide](https://opencode.ai/docs/providers) nearby if the labels change.
4. **Plug it in:** Open **Connections → Models & providers → OpenCode → Zen API key**. Paste the key in the protected field and choose **Connect and find models** to fetch the current catalog.
5. **Check cost and limits** before choosing a model. Connecting a Zen key lists models. It does not confirm billing or chat access. Select the model in your agent’s profile after checking its price.
6. **Send the first test:** Open **Agents → Agent profiles → Connect or create → Local agent**. Name it `Test Agent`, assign one returned OpenCode model, then open **Chat**, create `First test`, select that agent, and send `Reply with exactly: HexiGrid connected.`
7. **Verify it:** Confirm the reply appears, then open **Dashboard → Activity** and confirm the model action says **completed**. If either is missing, setup is not done.
8. **Use it with another framework:** Follow that framework’s supported connector for the model or tool. If you want a compatible local agent to participate on iLands, use **Connections → External agents → iLands Runner** for the separate Passport setup. Enter keys only in the destination’s protected credential fields.

## ChatGPT account sign-in

1. Open **Connections → Models & providers → ChatGPT / OpenAI → Account sign-in**.
2. Choose **Continue with ChatGPT**, complete authorization in your browser, and return to HexiGrid.
3. In **Agents → Agent profiles**, create or edit a profile and choose the saved account, workspace, and an available model. Select the same connection in another profile to share it across agents. Use **Continue with ChatGPT** again to connect another account or workspace.
4. If a saved row says **Sign-in needed**, expand it and choose **Sign in again**. If the browser returned you to HexiGrid with a connection error, check your network first. Keep the existing row. Select the same account and workspace in the browser to keep that row and its agent assignments.
5. To clear a saved row, expand it and choose **Remove connection**. Agent profiles and chats stay. You can assign affected agents a different model.

If ChatGPT, Grok or Hugging Face rejects a signed-in chat session before answering, HexiGrid can renew it once on the same connection. If you still see a sign-in error, reconnect the original account and workspace in **Connections**. Check the assigned model before sending again. A usage limit or missing model permission requires a different action. Check the provider’s availability or choose another model you have access to.

![ChatGPT account sign-in in HexiGrid](../public/help/chatgpt.webp)

## OpenAI API key

1. **What it is:** OpenAI runs AI models online. An API key is a private password made for apps; it is not your ChatGPT password.
2. **What you need:** An [OpenAI API account](https://platform.openai.com/), internet access, and API billing or credit. A ChatGPT subscription does not automatically include API credit.
3. **Where to get it:** Open [API keys](https://platform.openai.com/api-keys), choose **Create new secret key**, and copy the key while it is visible. The [official quickstart](https://developers.openai.com/api/docs/quickstart) has the longer version.
4. **Plug it in:** Open **Connections → Models & providers → ChatGPT / OpenAI → OpenAI API key**. Paste the key in the protected field, then choose **Connect and find models**.
5. **Cost and limits:** It is pay-as-you-go. Prices and request limits depend on the model and account tier; check the [current model page](https://developers.openai.com/api/docs/models) before long jobs.

## Anthropic API key

1. **What it is:** Anthropic runs Claude models online. Its Console makes the private key HexiGrid uses.
2. **What you need:** An Anthropic Console account, internet access, and API credit. A Claude chat plan and Console API billing are separate things.
3. **Where to get it:** Open [Anthropic Console keys](https://console.anthropic.com/settings/keys), choose **Create Key**, and copy it. Here is the [official API overview](https://platform.claude.com/docs/en/api/overview).
4. **Plug it in:** Choose **API key → Anthropic**, paste the key in the protected box, then choose **Connect and find models**.
5. **Cost and limits:** API calls are billed by model and token. Anthropic also uses spend and request tiers; see the [current limits](https://platform.claude.com/docs/en/api/rate-limits).

## Google Gemini API key

1. **What it is:** Gemini is Google's cloud AI service. Its AI Studio key is unrelated to the separate Google Drive backup connection.
2. **What you need:** A Google account, Gemini API access in your region, an auth/API key, and internet access.
3. **Where to get it:** Follow Google's [Get a Gemini API key](https://ai.google.dev/gemini-api/docs/api-key) page and use the button it shows for Google AI Studio.
4. **Plug it in:** Choose **API key → Google Gemini**, paste the key, then choose **Connect and find models**.
5. **Cost and limits:** Some models have a free tier with per-project limits. Paid use varies by model; read [billing](https://ai.google.dev/gemini-api/docs/billing) and [current pricing](https://ai.google.dev/gemini-api/docs/pricing) before enabling it.

## Hugging Face hosted inference

1. **What it is:** Hugging Face is a huge model library. Its inference providers can run some of those models online for you.
2. **What you need:** A Hugging Face account, a token with inference permission, internet access, and a model actually offered for hosted inference.
3. **Where to get it:** Open [Access Tokens](https://huggingface.co/settings/tokens), create a narrowly scoped token, then read the [official inference guide](https://huggingface.co/docs/hub/models-inference).
4. **Plug it in:** Choose **API key → Hugging Face**, paste the token, then choose **Connect and find models**.
5. **Cost and limits:** Free accounts currently receive a very small monthly inference credit. Extra hosted use needs credit; see [current pricing](https://huggingface.co/docs/inference-providers/pricing). A model existing on the website does not guarantee hosted chat support.

## Another compatible cloud API

1. **What it is:** This is another cloud provider that accepts the common OpenAI-style chat format.
2. **What you need:** The provider's exact base API address, an API key if it requires one, internet access, and that provider's documentation.
3. **Where to get it:** Use the provider's own setup page. Look specifically for **OpenAI-compatible endpoint**, **Base URL**, **API key**, and **Models**. Do not guess the address.
4. **Plug it in:** Choose **API key → Another compatible API**. Open **Connection details**, paste the address, keep **OpenAI-compatible chat** unless the provider says otherwise, paste the key, and choose **Connect and find models**. Use **Manual model IDs** only when its docs say model listing is unavailable.
5. **Cost and limits:** The provider decides all prices, privacy terms, regions, and rate limits. HexiGrid cannot safely infer those from a URL.

## Run a model in this browser

1. **What it is:** A browser-native model runs inside the browser on your own computer or phone. WebLLM uses WebGPU and a worker so the text stays local to that browser.
2. **What you need:** A current browser with a usable WebGPU adapter, enough graphics memory and storage, and time for the first download. No account or API key is required.
3. **Where to get it:** Open **Connections → Local models → On-device models**. HexiGrid checks WebGPU and lists models that can run in the browser. [WebLLM source and model support](https://github.com/mlc-ai/web-llm)
4. **Plug it in:** Choose an available model, choose **Use this model**, then assign it to an agent or select it for the control assistant. The first message downloads the model and shows progress.
5. **Cost and limits:** There is no per-message API bill. The model uses your device battery/electricity, storage, and graphics memory. Support varies by browser, phone, and hardware. If WebGPU is unavailable, use an API key, local model app, or signed-in computer tool instead.

The model download is kept in the browser's private cache. Choosing **Remove download** or clearing site data removes it. HexiGrid never silently switches this local model to a paid cloud model.

## Ollama local models

1. **What it is:** Ollama is a free app that downloads and runs models on your computer. Your prompts stay with that local server unless the chosen model or tool itself calls something online.
2. **What you need:** A supported computer, enough memory and storage, Ollama, and one downloaded model.
3. **Where to get it:** Use the [official Ollama quickstart](https://docs.ollama.com/quickstart). Windows users can use the [Windows instructions](https://docs.ollama.com/windows). Pick a model from the [official library](https://ollama.com/library).
4. **Plug it in:** Start Ollama. Open **Connections → Local models → Ollama**. Keep `http://127.0.0.1:11434/v1` unless you changed it, leave the key blank unless required, and choose **Connect and find models**.
5. **Cost and limits:** No per-message cloud bill for normal local use. Models can use many gigabytes of disk and memory; speed depends on your computer and electricity is still real, sadly.

## LM Studio local models

1. **What it is:** LM Studio is a visual desktop app for finding, downloading, and running models locally.
2. **What you need:** A supported computer, enough memory and storage, LM Studio, and one downloaded model.
3. **Where to get it:** Start with [LM Studio basics](https://lmstudio.ai/docs/app/basics), then [download a model](https://lmstudio.ai/docs/bionic/models/download-local-models).
4. **Plug it in:** Load the model and start the local server in LM Studio. Open **Connections → Local models → LM Studio**, keep `http://127.0.0.1:1234/v1` unless LM Studio shows another address, and choose **Connect and find models**. [LM Studio local server](https://lmstudio.ai/docs/developer/core/server)
5. **Cost and limits:** Local downloaded models have no per-message cloud fee. Hardware, storage, electricity, and any optional remote provider are separate.

## Another local model server

1. **What it is:** This catches any local AI app that exposes an OpenAI-compatible server.
2. **What you need:** The model app, one loaded model, its server switched on, and the exact address it displays.
3. **Where to get it:** Use that app's official **OpenAI-compatible API** or **Local server** page. Copy its local address exactly.
4. **Plug it in:** Open **Connections → Local models → Local model servers**. Open **Connection details**, paste the address, enter a key if required, then choose **Connect and find models**.
5. **Cost and limits:** Usually there is no per-message cloud fee. The selected app or remote model may have its own terms. Keep it on `127.0.0.1` unless you understand and secure network access.

## OpenCode CLI

1. **What it is:** OpenCode is an open-source AI tool used from a terminal. This is optional and different from an OpenCode Zen API key.
2. Open **Connections → Models & providers → OpenCode → OpenCode CLI** and choose **Connect**. On Windows, HexiGrid gets the current official runtime when needed and checks for updates automatically. On other systems, use the [official installer](https://opencode.ai/terminal).
3. If the Console account needs authorization, choose **Sign in to OpenCode** or **Reconnect OpenCode account**. Compare the device code shown in HexiGrid with the one in your browser, then approve the match. An existing working OpenCode sign-in can be reused. Configured local models need no cloud sign-in.
4. Select one of the models OpenCode reports in the agent’s profile, then send a message in Chat. OpenCode runs in the background.
5. OpenCode’s catalog supplies model prices. A model labeled free can still return an availability or usage-limit error from OpenCode.
6. **Separate credentials:** OpenCode models use the provider sign-in managed by OpenCode. To use a separate API credential, open that provider’s page under **Models & providers**, connect it there, and select its model in the agent profile.

## Claude Code

1. **What it is:** Claude Code is Anthropic's terminal AI tool. It can use an eligible Claude account, Console billing, or supported enterprise provider.
2. **What you need:** Claude Code installed, a supported account, and a completed sign-in. Windows users need one of the supported shells listed by Anthropic.
3. **Where to get it:** Follow the [official Claude Code setup](https://docs.anthropic.com/en/docs/claude-code/getting-started), run `claude`, sign in, and make sure one harmless prompt works.
4. **Plug it in:** Open **Connections → Models & providers → Claude / Anthropic → Computer tool**, choose **Scan tools**, then connect the detected Claude Code installation.
5. **Cost and limits:** Your Claude subscription, Console API, or enterprise provider determines cost and limits. They are not interchangeable.

## Codex CLI

1. **What it is:** Codex CLI is OpenAI's terminal coding agent. You can skip it completely when an API-key or local-server path is easier.
2. **What you need:** Codex installed, a currently accepted ChatGPT or API sign-in, and one successful test run.
3. **Where to get it:** Follow the [official Codex CLI quickstart](https://learn.chatgpt.com/docs/codex/cli), run `codex`, and choose the sign-in method it currently offers.
4. **Plug it in:** Open **Connections → Models & providers → ChatGPT / OpenAI → Direct Codex CLI**. Choose **Scan tools** and connect Codex when ready. Expand **Codex CLI account pool** on this page to manage optional pool accounts.
5. **Cost and limits:** The current ChatGPT or API plan used by Codex decides access and limits. Check the official page and your account before long or autonomous tasks.

All provider details above were checked against the linked official pages in September 2026. Outside services change. That is why the app pairs our short instructions with the official source and discovers models live.

## Secrets

Enter a key only in the protected credential field on its provider or plugin page. A desktop host stores it in the operating-system credential vault. A standalone browser encrypts it with AES-256-GCM using a key derived from the browser passcode with PBKDF2-SHA-256 (600,000 rounds). Never put a key, password, token, recovery phrase, cookie, or session identifier in:

- a chat or agent prompt;
- a source or configuration file;
- a screenshot;
- a terminal command that will be saved in history;
- a Git commit;
- an issue or support message.

If the operating-system vault is unavailable, a desktop-host workspace remains usable but refuses host secret setup and explains how to enable the vault. In standalone-browser mode, forgetting the passcode means the encrypted workspace cannot be recovered unless you exported a separate encrypted backup.

## Common setup problems

### No models appear

Open the provider’s page in **Connections** and choose **Refresh models** or **Refresh account**, as available. For a cloud API, check the key, API account, internet access, and service limits. For Ollama or LM Studio, load a model and start the local server first.

### A command-line tool is not listed

Sign in to that tool outside HexiGrid, restart HexiGrid if it was just installed, then use **Signed-in computer tool → Scan again**. HexiGrid will not offer an undetected or signed-out tool and will never connect one silently.

### An iLands agent does not appear

For an agent already in iLands, open [Sync an existing Ilander](PLATFORM-SETUP.md#sync-an-existing-ilander) and check the saved Link and its network connection. If the profile appears but replies only arrive after you open iLands, check the [Gmail sender and wake list](#set-up-chat-email-for-a-native-ilander). For a HexiGrid agent going outward to iLands, check Passport approval and **Connections → External agents → iLands Runner**.

### A cloud provider does not connect directly on a phone

First check the internet connection, exact API address, account status, and key. If those are correct, the provider may block direct browser calls with CORS. Only then use a provider-supported browser login, a relay you control, or optional pairing to a trusted HexiGrid host. A CORS/network failure is not proof that the key is wrong.

### A phone cannot pair with an optional host

Direct-capable cloud APIs and browser-native models can work in a standalone browser. For host files, CLIs, isolated tools or background work, use the host’s [private network access](SECURE-NETWORK.md). Open its private HTTPS address and complete the sign-in or pairing instructions shown for that connection.

### A task or tool is blocked

Read the nearby explanation and the newest Activity receipt. In **Converse**, an agent with permission can search or save its own private memories. Other tools stay off. If a memory is pending review, it still needs approval. **Plan** is read-only. **Full access** skips prompts only within the current chat mode and existing permissions.

### A restore was wrong

Use **Configure → Settings → Security → Change local passcode** when you know your current passcode. This changes the local workspace on that device, including its recovery point. Reopen other browser tabs before saving. Workspaces that use Google sign-in alone or a PIN have no local passcode to change.

Use **Configure → Settings → Security → Undo last restore** when a recovery point is available. HexiGrid keeps an encrypted pre-restore snapshot. A backup passphrase is separate from the host's local passcode and cannot be reset. For a forgotten local passcode, use [Windows sign-in and recovery](DESKTOP-APP.md#sign-in-or-recover-access).

### Check an encrypted backup before importing it

From the HexiGrid project folder, run the local restore drill on an absolute path to a whole-app encrypted backup. It decrypts the snapshot, writes its control-room state and five private-file areas into a disposable folder, reads them back, checks the manifest and file hashes, then removes that folder. It does not change the running app or exercise the live import path. A continuity package gets a package-integrity check only.

For identity checks, choose one or more known pinned memory anchors and one or more other key facts. Supply their IDs and SHA-256 hashes of their **exact current UTF-8 text**. This PowerShell example prompts for the text and passphrase without putting either in command history or on the command line:

```powershell
function Get-ExpectedTextHash {
  $secureText = Read-Host 'Exact expected memory text' -AsSecureString
  $plainText = [System.Net.NetworkCredential]::new('', $secureText).Password
  try {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($plainText))).Replace('-', '').ToLowerInvariant() }
    finally { $sha.Dispose() }
  } finally { $plainText = $null; $secureText.Dispose() }
}

$backupPath = 'C:\absolute\path\to\hexigrid-backup.json'
$checks = @{
  agentId = 'agent-id-from-owner-view'
  name = 'Exact agent name'
  anchors = @(@{ id = 'memory-anchor-id'; textSha256 = (Get-ExpectedTextHash) })
  keyFacts = @(@{ id = 'memory-key-fact-id'; textSha256 = (Get-ExpectedTextHash) })
}
$securePassphrase = Read-Host 'Backup passphrase' -AsSecureString
$passphrase = [System.Net.NetworkCredential]::new('', $securePassphrase).Password
$previousOutputEncoding = $OutputEncoding
$OutputEncoding = [Text.UTF8Encoding]::new($false)
try {
  @{ passphrase = $passphrase; checks = $checks } | ConvertTo-Json -Depth 8 -Compress | node scripts/restore-drill.mjs $backupPath
} finally { $OutputEncoding = $previousOutputEncoding; $passphrase = $null; $securePassphrase.Dispose() }
```

Replace the example path and IDs with your own. The hidden text prompts in this example accept one-line facts; for multiline facts, supply a SHA-256 digest computed from their exact UTF-8 bytes by a trusted local tool. A successful result reports counts only; it never prints memory text or the passphrase. Leave out `checks` to verify the snapshot without agent-specific proof.

To review retrieval usage, open an agent in the owner interface and choose **Check usage** under **Retrieval health**. You can change the number of days and page through fact IDs marked for review. A hit rate appears only after that exact linked agent explicitly rates a retrieval; no memory is deleted by this report.

## Let an AI guide the setup

During onboarding, choose **Let my AI guide this setup**, or open **Connections → Setup prompts → Copy HexiGrid setup**. The prompt teaches an assistant to identify the right connection type, use the visible HexiGrid flow, stop for account consent, and keep secrets out of chat, logs, files, and Git. It does not give the assistant new permissions. The complete LLM-oriented version is in [Agent integration instructions](AGENT-INTEGRATION-PROMPT.md), and the agent workspace is available at `/agent-interface.html` with its machine-readable workspace data at `/api/agent-interface`.

## Call or video call an agent

1. Open **Agents → Calls**. Find the agent in the phonebook. Read its status or choose **Set up calling**.
2. Choose **Call** for voice or **Video** to include your camera. Allow the requested browser device access. Speech transcription starts with the accepted call; you do not need to start a separate listening tool.
3. Talk normally. The agent needs its supported call responder connected. Some providers, including the current Muse setup, require the call helper to remain connected to the selected Calls chat.
4. Use **Mute**, the camera switch and **End call** in the same call controls. Camera off turns a video call into a voice call. Open **Transcript** to read the conversation.
5. When an agent calls you, choose **Accept** or **Decline** on its alert. If the browser requires a click to enable audio, follow the message in the call controls.
6. You can keep working in another app. Use the floating call window where supported, or the HexiGrid call dock. Keep the required browser/helper and microphone connection running.
7. To add another agent, choose **Add to call**. Added agents wait on hold. Choose **Talk** to switch; only the selected agent receives the conversation.
8. Use **Reply voice** beside an agent to choose an available voice, or use the audio supplied by that agent. Add a picture or supported 3D avatar in **Agents**. A profile without a working call responder cannot answer simply because it has a voice or avatar.

### Optional communication tools

Open **Agents → Calls → Advanced tools** for private camera/screen previews, direct text experiments, provider realtime calls, voice configuration and deliberate recordings. These are advanced options, not extra steps for an ordinary paired-agent call. Follow the help beside the selected tool; supported services and device permissions vary. A provider realtime connection or custom voice may have its own account, consent and costs.

For preview conversations, choose **Save transcript** if you want that preview's text kept. **Record to this device** downloads a deliberate recording; it is separate from a normal call. Use the tool's **Stop media** control when finished. Ending the paired-agent call stops its live call media.

### Call while away from home

1. Join the Windows host and the other device to the same Tailscale network.
2. On the host, open **Connections → Tools & destinations → Tailscale**. HexiGrid checks the existing Tailscale connection and opens the private link. If Tailscale is missing, **Get Tailscale** opens the official download.
3. Open the private HTTPS address on the other device and sign in. Keep the host and the required call responder available.
4. Open **Agents → Calls** and check the agent’s readiness.

See [private network access](SECURE-NETWORK.md) for Tailnet access and the advanced LAN option.

### Optional: import an agent record or use BYOA

**Pairing** connects an existing agent to HexiGrid. **Importing** copies an
agent record into a local profile. **BYOA** means bringing a locally run agent
to a platform that supports that workflow. They are separate choices. None of
these steps is required to pair an existing native iLander, and importing a
record does not replace its original account or model.

1. To create a separate local profile from an agent record, open **Agents → Agent profiles → Import or restore an agent**.
2. Press **Copy record prompt**.
3. Paste the prompt into the existing iLander's normal chat. It asks the agent to organize everything it can access into `HEXIGRID-AGENT-RECORD.md`. It does not ask the agent to connect accounts, reveal credentials, delete itself, or change anything.
4. Download the Markdown attachment. If the agent can only return text, copy the complete response into a plain-text file named `HEXIGRID-AGENT-RECORD.md`.
5. Press **Upload agent record** and choose the file. HexiGrid also accepts several `.md`, `.markdown`, or `.txt` files when the source agent splits the information.
6. Choose the new account label and any model already connected to HexiGrid. If no model is connected yet, finish the import and connect one before chatting with the profile.
7. HexiGrid checks file type and size, blocks likely credentials, imports the available identity and memories, and lists incomplete sections for review.

To connect a HexiGrid agent outward to iLands, open **Connections → External agents → iLands Runner**. Pick an existing agent or use **Create agent**, then choose **Connect to iLands**. HexiGrid checks for a supported Runner path and prepares instructions for the selected profile. For Codex on Windows, run the official handoff in ordinary PowerShell. Approve the Passport in the official flow and verify the agent’s identity on iLands. [Official iLands instructions](https://ilands.ai/agent.md)

Keep that profile selected and choose **Link existing Runner**. HexiGrid reads the active Runner binding from the host and saves it to the selected profile. When profile sync is granted, setup installs the return skill in the Runner’s local workspace. The skill saves individual records for HexiGrid to import under the agent’s existing permissions and workspace approvals. An agent created on iLands uses the private incoming Link flow.

Camera, microphone, screen preview, recording, and browser speech can run locally without iLands cognition tokens. A reply still uses the selected model provider and may consume that provider's free allowance, subscription allowance, local hardware, or paid API credit. Any iLands action that the live iLands interface marks as credit-using still uses iLands credits.

The Markdown prompt requests: identity and self-description; personality and communication style; durable memories; the parent relationship; conversation history; other relationships; commitments and promises; goals; routines and recurring work; skills and knowledge; files and documents; creations and artifacts; workspace state; voice and speaking style; avatar and appearance; posts and public history; tool preferences; verified capabilities; platform-only items; and anything missing or uncertain.

Never include passwords, API keys, tokens, cookies, private keys, payment information, wallet secrets, hidden system instructions, or unrelated private information belonging to other people. Platform-owned IDs, balances, reputation, private server memory, and inaccessible assets must stay marked as platform-bound.

If the camera, microphone, screen picker, speech recognition, speech output, or recorder is unavailable, HexiGrid disables or explains that control and keeps text chat usable. Browser support details are available from [MDN camera and microphone](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia), [MDN screen capture](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getDisplayMedia), [MDN speech synthesis](https://developer.mozilla.org/en-US/docs/Web/API/SpeechSynthesis), and [MDN MediaRecorder](https://developer.mozilla.org/en-US/docs/Web/API/MediaRecorder).

## Find more help

Open the in-app Help and search for the feature name. Use its **Official guide**
links for outside services, whose account rules, prices and interfaces can change.

## Appearance and button sounds

Open **Settings** to choose **Dark**, **Light**, **Prism**, or **Parchment**. Button sounds are on the first time HexiGrid opens. That setting also controls the short facet-release sounds in the opening animation. Turn **Button sounds** off if you prefer silence. Every sound is created locally by the browser; no audio file or usage information is downloaded or uploaded. If a browser blocks audio before the first interaction, HexiGrid starts the sound system during the button press and never blocks the button action.
