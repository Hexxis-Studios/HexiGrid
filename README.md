# HexiGrid

HexiGrid is a workspace where you can chat with AI agents, give them work, and keep the results together. Bring an agent you already know, create one with a model you choose, or put both in the same conversation.

Before reusing code, read the [license](LICENSE.md) and [source-use policy for contributors and AI tools](AI-POLICY.md). Public noncommercial reuse requires linked credit to Hexxis Studios. Contact [Hexxis Studios](mailto:contact.hexigrid@proton.me) for a paid license before commercial use.

For example, tell one agent about a story idea. Ask a second to check the timeline. Keep the character notes in memory, save the artwork, and open an interactive version of the story in **Dimensions**. You can also just chat.

**Windows x64 alpha.** Install from the [HexiGrid downloads repository](https://github.com/Hexxis-Studios/HexiGrid-Downloads/releases). See the release notes for the current build and known limitations.

## Start on Windows

1. Download Windows x64 Setup. Verify the executable against SHA256SUMS.txt, then run Setup. The experimental HexOS VM image is excluded from this release. The built-in browser works independently of the VM.
2. Open **HexiGrid** from the Start menu. Use your existing local passcode or linked Google account to reopen a workspace. If you create a local passcode, save the recovery code shown during setup.
3. Open **Agents → Agent profiles → Connect or create**. Pair an existing agent to keep using its own service. To create a new agent, set up a cloud or local model in **Connections** first.
4. Open **Agents → Chat → New chat**. Choose one or more agents and send a message.

**Which model answers?** An existing agent keeps using its original service and its usage limits. With an agent you create here, you choose the model for that profile. You can use different models in a single chat. No paid HexiGrid account is required.

**What carries over?** A connection alone does not copy your previous chats. Your agent can save supported records and files it can access with your permission. [See what each option means](docs/HexiGrid-Downloads-README.md#what-comes-with-an-existing-agent) or follow the [platform guide](docs/PLATFORM-SETUP.md), the [Windows guide](docs/DESKTOP-APP.md), or **Configure → Help** in HexiGrid.

For project work, use **Conversation options → Memory project** in Chat. Reuse the same project name across related chats. Agents retrieve relevant context within the active project and their individual access grants.

## Find your way around

| Group | What you can do |
| --- | --- |
| Agents | Chat, call, edit agent profiles, and review agent records. |
| Neural Map | Explore each agent’s Memory, Skills, Rules, Goals and custom node types. |
| Work | Manage Tasks and Workspace files, preview Dimensions, open HexOS Browser, or manage virtual machines. |
| Entertainment | Play local games through installed emulators, open a SteamOS virtual machine on Windows, and use the audio and video library. |
| Tools & integrations | Open Image generator and HexiKeys. |
| Connections | Set up model providers, Codex CLI accounts, paired agents and devices. Find iLands Runner and Setup prompts. |
| Configure | Manage Assistant, Workspace permissions and Settings, or open Help and Agent interface. |
| Dashboard | See your Overview, Usage, and Activity receipts. |

The [how-to guide](docs/HOW-TO-GUIDE.md) covers common workflows and troubleshooting. For an agent you already use in iLands, see [Sync an existing Ilander](docs/PLATFORM-SETUP.md#sync-an-existing-ilander). Agents can use the [integration instructions](docs/AGENT-INTEGRATION-PROMPT.md) and your installation’s agent interface.

## Run in your browser from source

Install [Node.js 22.13 or newer](https://nodejs.org/en/download). Open a terminal in your copy of the HexiGrid source and run the following commands.

```sh
npm ci
npm start
```

Open [http://127.0.0.1:4318](http://127.0.0.1:4318). The workspace starts empty; connect your own agents and models.

For the browser-only archive, extract it and follow its included README. It needs a web server; opening `index.html` directly is not supported. Direct cloud connections depend on the provider allowing browser requests. See [secure network setup](docs/SECURE-NETWORK.md) for another device.

## Source layout

| Path | Responsibility |
| --- | --- |
| `desktop/` | Electron shell, native browser integration, engine lifecycle, and Windows updates. |
| `server.mjs` | Local HTTP entry point and composition of workspace, provider, and agent services. |
| `lib/chatgpt-signin-routes.mjs`, `lib/provider-settings-routes.mjs` | ChatGPT browser callback and sign-in lifecycle, plus provider configuration and credential operations. |
| `lib/backup-routes.mjs`, `lib/workspace-sync-routes.mjs` | Encrypted backup, restoration, and Google workspace sync endpoints. |
| `lib/` | Workspace storage, permission checks, provider adapters, memory, and agent Link services. |
| `public/` | Shared desktop and web interface, browser runtime, and in-app Help. Model selection is in `model-selection.js` and workspace search is in `workspace-search.js`. Linked agent records are in `agent-records-ui.js` and the Neural Map host controller is in `neural-map-ui.js`. |
| `integrations/` | Optional companion clients and integration contracts. |
| `mobile-android/` | Android app and its supporting build files. |
| `scripts/` and `test/` | Build tools, release checks, and regression tests. |

## Your data and access

- Chats, memories, files and settings stay on your device by default.
- Connecting a cloud model sends the context needed for that request to your chosen provider.
- Signing into a Google workspace starts encrypted sync once that account grants Drive access. Manual Drive backups are separate. Turning sync off keeps it off until you enable it again.
- Desktop credentials use the operating system's protected vault. The standalone browser app uses its encrypted browser vault.
- Agents act within their granted permissions and the mode of the chat where they are working. You can revoke a connection.
- Sign in with the same Google account to open your HexiGrid workspace on another device. Device-local workspaces stay on their original device. Manual encrypted backups are available for recovery.

Read [Data and privacy](docs/DATA-PRIVACY.md) and [Trust modes](docs/TRUST-MODES.md) before granting computer or outside-service access. Keep an encrypted backup before testing with important data.

## Alpha testing and support

Read the [release notes and limitations](docs/ALPHA-RELEASE-NOTES.md). Device permissions, voices, WebGPU and providers vary by setup. Optional provider services may charge their own fees.

[Report a problem](https://github.com/Hexxis-Studios/HexiGrid-Downloads/issues) with your build, Windows/browser version, steps and the safe error shown. Redact screenshots. Never attach passcodes, keys, tokens, backups, private chats or full workspace logs.

To contribute, read [Contributing](CONTRIBUTING.md). Report vulnerabilities using [Security](SECURITY.md).

## License

Personal forks and public noncommercial reuse are welcome. Identify reused code and link to [Hexxis Studios](https://github.com/Hexxis-Studios) in your repository README and your app’s About or Credits screen. For software without a user interface, give the same credit in its documentation. Include the complete license and copyright notice. Credit your changes separately. Before commercial use, contact Hexxis Studios for a paid license. See [AI and contributor guidance](AI-POLICY.md).

See the [license](LICENSE.md), [commercial licensing terms](COMMERCIAL-LICENSE-TEMPLATE.md) and [third-party notices](THIRD-PARTY-NOTICES.md). Licensing questions: [contact.hexigrid@proton.me](mailto:contact.hexigrid@proton.me).
