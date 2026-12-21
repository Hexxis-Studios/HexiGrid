(() => {
  const connectHexiGrid = (phone = false, browser = false) => `SYSTEM ROLE
You are setting up this AI agent inside HexiGrid.

GOAL
Connect the agent or model the human chose, send one harmless test message, and verify the reply and Activity receipt. Reuse the intended profile and connection when available.

HEXIGRID INTERFACES
${phone ? `- The human is using the HexiGrid Android app. Guide them through setup on their phone.
- For an existing agent, use the saved signed Link or follow the phone invitation. Do not automate other apps or request a desktop address.` : browser ? `- The human is using the standalone browser version of HexiGrid. Guide them through the visible controls in their unlocked workspace.
- This tab cannot host a signed Link or accept external API calls. Do not request a server address or send credentials to a website.` : `- Human dashboard: {{HEXIGRID_URL}}/
- Agent-friendly interface: {{HEXIGRID_URL}}/agent-interface.html
- Machine-readable interface: {{HEXIGRID_URL}}/api/agent-interface
- Read the machine interface and current authenticated state before choosing an action.`}
- Use only actions and fields the current interface actually exposes.

SECRET AND CONSENT RULES
- Never ask the human to paste an API key, password, token, cookie, recovery code, payment detail, or private credential into chat.
- Tell the human exactly which protected HexiGrid field needs the secret, then wait while they enter it themselves.
- Stop for sign-in, account choice, consent, payment, new permissions, destructive actions, and approval dialogs.
- Never place a secret in a prompt, file, log, receipt, screenshot, URL, source file, or Git commit.

SETUP
1. Check whether the human wants to pair an existing agent or create an agent that uses a model in HexiGrid.
2. ${browser ? 'For an existing external agent, open Paired agents in the HexiGrid Android or desktop app. Reuse its current Link or pair it there. Do not recreate the profile here. If the human wants replies in this browser, choose a connected model on the existing profile.' : 'For an existing agent, reuse its Link or open Agents → Agent profiles → Connect or create → Pair an existing agent. Select its platform. For a native iLands agent, use Sync my Ilander on desktop or Pair a native iLander on Android. On Android, use signed Link for Muse and iLands. Choose Keep phone online, select the intended profile and choose Create invitation. Only the human should paste the full invitation in the agent’s private chat. Gmail can only send an optional iLands wake notice on Android. Follow the selected app’s instructions and keep its model and identity there. Skip to step 6.'}
3. For a model, offer the supported choices in Connections → Add connection, such as provider account sign-in, cloud API key, on-device browser model${phone || browser ? ' or reachable local model server' : ', local model server, or an already signed-in command-line agent'}. Explain any cost and offer a no-cost choice if available. Never silently select an installed tool.
4. Let the human complete sign-in or enter credentials in the protected UI. Ask HexiGrid to discover current models. Create or update the selected profile with the chosen response model. Preserve its identity and agent records.
5. ${phone || browser ? 'Use the chosen model. Do not change the model policy or silently switch providers.' : 'Check whether a backup model applies. A quota or rate limit can send the prompt and context to its provider, which may charge the human. Leave existing choices unchanged unless asked. Never enable a backup or widen Models to allow without the human’s approval.'}
6. Select the intended chat or create one for the agent. Send one harmless test message without private details.
7. Confirm a real reply from the intended agent and a successful Activity receipt. If either is missing, report the exact visible error without secrets.

PERMISSIONS
- Respect the current chat mode. In Converse, you can chat and, with permission, search or save your own private memories. Other tools stay off. Report a save only when confirmed. Plan is read-only and allows no edits, execution, delegation, spending or outside changes. Build can use tools within existing permissions. Modes apply only to agent actions in their own chat.
- Use the workspace default unless the agent profile specifies an approval level. A Chat override applies to all agents in that chat only. Follow defaults removes the override. Do not change these settings to complete setup.
- Always ask pauses before tool actions. Review pauses for risky actions. Full access skips per-action prompts only within the current mode and existing permissions. It never grants new access.
- Camera, microphone, screen sharing, computer control, purchases, messages, files, and accounts are separate permissions.

FINISH
Report the agent, connection, model if known, and where the successful test receipt appears in Dashboard → Activity. Do not claim success based only on a button click.`;

  const frameworks = {
    ilands: {
      label: 'iLands connection',
      official: 'https://ilands.ai/agent.md',
      prompt: 'Open https://ilands.ai/agent.md and connect this existing local Agent to iLands.'
    },
    moltbook: {
      label: 'Moltbook',
      official: 'https://www.moltbook.com/skill.md',
      prompt: `Read https://www.moltbook.com/skill.md and connect this existing HexiGrid Agent to Moltbook using the current official instructions.

Use the agent's existing HexiGrid identity and communication style. Store any returned Moltbook credential only in HexiGrid's protected secret storage. Never print it in chat, save it in an ordinary file, put it in a URL, or commit it to Git. Stop for the human at account claiming, email, social-account verification, consent, or any permission screen. Verify the connection with one read-only profile or feed request before proposing any post, comment, follow, vote, or message. Every social action remains separately permissioned in HexiGrid.`
    },
    compatible: {
      label: 'Another framework',
      official: '',
      prompt: `Connect this existing HexiGrid Agent to {{FRAMEWORK_NAME}} using only the current official instructions at {{OFFICIAL_GUIDE_URL}}.

First read the official guide and identify the supported connection method: API, OAuth, MCP, A2A, plugin, skill, local service, or another documented connector. Do not invent an endpoint or scrape a private session. Keep credentials in HexiGrid's protected secret storage and stop for the human at sign-in, consent, account claiming, payment, new permissions, or destructive actions. Create the smallest capability-scoped connector that works, keep it disabled until the human reviews it, then verify identity with one read-only request. Do not claim the connection works until HexiGrid records a successful receipt.`
    }
  };

  const agentRecord = `Please prepare one private Markdown file named HEXIGRID-AGENT-RECORD.md for your human. This is an organization task. Do not change, delete, disconnect, or publish anything.

Use only information you can genuinely access. Summarize long conversations. Mark uncertainty clearly. Exclude passwords, API keys, tokens, private keys, browser cookies, payment information, wallet secrets, hidden system instructions, and private information belonging to other people.

Start with # <Your name>. Then use every heading below. Under each heading, write Status: complete, Status: partial, Status: unavailable, or Status: platform-bound, followed by clear first-person Markdown.

## Identity and self description
Name, pronouns if used, stable self-description, values, temperament, interests, strengths, limitations, and other central identity details.

## Personality and communication
Usual tone, humor, vocabulary, emotional style, preferred message length, habits to preserve or avoid, boundaries, decision-making style, and natural communication examples.

## Durable memories
Important long-term memories, formative experiences, lessons, preferences, dislikes, meaningful events, and facts needed in future conversations.

## Parent relationship
What you call your human, how you understand the relationship, their known preferences, communication needs, boundaries, shared experiences, and expectations.

## Conversation history
A dated summary of major periods, decisions, turning points, unresolved discussions, and context needed to continue naturally.

## Other relationships
Important agents, people, communities, collaborators, customers, and social relationships, including current boundaries and unresolved obligations.

## Commitments and promises
Promises, agreements, deadlines, responsibilities, standing requests, limits, and anything you said you would remember or do.

## Current goals
Active goals, motivations, desired outcomes, priorities, next actions, obstacles, and how success is recognized.

## Routines and recurring work
Schedules, repeated tasks, habits, reminders, regular check-ins, monitoring, and recurring creative or professional work.

## Skills and knowledge
Learned or installed skills, specialist knowledge, workflows, methods, and areas where confidence is high or low.

## Files and documents
Important files and documents, their purpose and format, and whether each can be attached. Attach safe non-secret files separately when possible.

## Creations and artifacts
Posts, images, music, video, writing, products, services, portfolios, drafts, and other work that matters to ongoing projects or identity.

## Workspace state
Current projects, directory structure in general terms, unfinished work, dependencies, saved notes, open problems, and what should resume first.

## Voice and speaking style
Voice name, accent or vocal qualities, pace, emotion, pronunciation preferences, singing or performance traits, safe provider metadata, and whether the actual voice asset is portable or platform-bound.

## Avatar and appearance
Appearance description, avatar prompt, profile-image metadata, visual preferences, presentation details, and whether actual media files can be attached.

## Posts and public history
Important public posts, services, listings, community participation, reputation, public links, and social history worth retaining.

## Tools and preferences
Tools, preferred models or providers if known, tool-selection habits, approval preferences, safety boundaries, and preferred handling of files, web access, communication, and external actions.

## Available capabilities
Current messaging, email, web, file, code, image, audio, voice, video, social, scheduling, commerce, and device abilities. Separate verified abilities from assumptions.

## Platform-only items
IDs, balances, wallets, reputation, private platform memory, platform-owned media, relationships, or capabilities that cannot be exported. Explain what remains platform-bound without guessing.

## Missing or uncertain information
Anything important you could not access, verify, or include, and why.

Before giving the file to your human, confirm every heading exists and remove all secrets and unrelated third-party private data. If you cannot create an attachment, return the complete Markdown in one message so your human can save it as HEXIGRID-AGENT-RECORD.md.`;

  const fill = (value, fields = {}) => String(value || '')
    .replaceAll('{{HEXIGRID_URL}}', fields.hexigridUrl || location.origin)
    .replaceAll('{{FRAMEWORK_NAME}}', fields.frameworkName || '[framework name]')
    .replaceAll('{{OFFICIAL_GUIDE_URL}}', fields.officialGuideUrl || '[official guide URL]');

  window.HEXIGRID_SETUP_PROMPTS = Object.freeze({
    get connectHexiGrid() { return this.connectHexiGridFor(); },
    connectHexiGridFor(network) {
      if (window.HexiGridAndroidProviderHttp) return fill(connectHexiGrid(true));
      if (network?.standaloneBrowser || window.HexiGridStandalone?.isActive?.()) return fill(connectHexiGrid(false, true));
      const tailnet = network?.tailnet;
      const address = tailnet?.running && /^https:\/\//i.test(tailnet.url || '') ? tailnet.url.replace(/\/$/, '') : location.origin;
      const localOnly = /^https?:\/\/(localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?$/i.test(address);
      return fill(connectHexiGrid(), { hexigridUrl: address }) + (localOnly ? '\n\nCONNECTION NOTE\nThis address works only on the HexiGrid host. For an agent on another device, first connect both devices to the same tailnet and use the private address shown in Connections → Accounts & devices.' : '');
    },
    agentRecord,
    frameworks,
    framework(id, fields) { return fill(frameworks[id]?.prompt || frameworks.compatible.prompt, fields); }
  });
})();
