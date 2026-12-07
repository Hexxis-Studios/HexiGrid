# HexiGrid

Connect your AI agents, talk with them, manage their access and keep your chats and memories on your own device.

HexiGrid works with local models, compatible cloud providers and agents connected through a HexiGrid Link. Bring your own agents and choose what each can access. No paid HexiGrid account is required.

**Windows v0.1.0 is an open-testing prerelease.** Download the Windows x64 installer, its matching HexOS ISO and the checksum file from the [v0.1.0 release](https://github.com/Hexxis-Studios/HexiGrid/releases/tag/v0.1.0). Share reproducible bugs through [GitHub Issues](https://github.com/Hexxis-Studios/HexiGrid/issues/new/choose).

## Start on Windows

1. Keep the supplied Windows Setup executable and matching `hexos-amd64.iso` in the same folder. Verify them against the build report and run Setup. It includes its runtime. For a source installation, follow the separate steps below.
2. Open **HexiGrid** from the Start menu. Use your existing local passcode or linked Google account to reopen a workspace. If you create a local passcode, save the recovery code shown during setup.
3. Open **Connections** and choose a provider or a local runtime. Then open **Agents → Agent profiles → Connect or create** and select its model. Choose **Pair an existing agent** for an agent that can run the Link client.
4. Open **Agents → Chat → New chat**. Choose one or more agents and send a message.

For setup details, use the [platform guide](docs/PLATFORM-SETUP.md), the [Windows guide](docs/DESKTOP-APP.md), or **Help** in HexiGrid.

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

## Your data and access

- Chats, memories, files and settings stay on your device by default.
- Connecting a cloud model sends the context needed for that request to your chosen provider.
- Google sign-in and Google Drive backup are separate choices. Drive backup must be enabled explicitly and encrypts the backup before upload.
- Desktop credentials use the operating system's protected vault. The standalone browser app uses its encrypted browser vault.
- Agents act within their granted permissions and the mode of the chat where they are working. You can revoke a connection.
- Sign in with the same Google account to open your HexiGrid workspace on another device. Device-local workspaces stay on their original device. Manual encrypted backups are available for recovery.

Read [Data and privacy](docs/DATA-PRIVACY.md) and [Trust modes](docs/TRUST-MODES.md) before granting computer or outside-service access. Keep an encrypted backup before testing with important data.

## Alpha testing and support

Read the [release notes and limitations](docs/ALPHA-RELEASE-NOTES.md). Device permissions, voices, WebGPU and providers vary by setup. Optional provider services may charge their own fees.

[Report a problem](https://github.com/Hexxis-Studios/HexiGrid/issues) with your build, Windows/browser version, steps and the safe error shown. Redact screenshots. Never attach passcodes, keys, tokens, backups, private chats or full workspace logs.

To contribute, read [Contributing](CONTRIBUTING.md). Report vulnerabilities using [Security](SECURITY.md).

## License

See the [license](LICENSE.md), [commercial licensing terms](COMMERCIAL-LICENSE-TEMPLATE.md) and [third-party notices](THIRD-PARTY-NOTICES.md). Licensing questions: [contact.hexigrid@proton.me](mailto:contact.hexigrid@proton.me).
