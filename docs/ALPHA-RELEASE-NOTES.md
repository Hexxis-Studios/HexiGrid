# HexiGrid 0.0.1 alpha release notes (draft)

Planned for invited testers using Windows or the browser app. Existing builds are for internal QA. A fresh HexiGrid workspace starts empty so users can connect their own agents or models and choose what each can access.

Start with [Set up HexiGrid, step by step](PLATFORM-SETUP.md). It explains the
basic terms, separate platform paths, image/voice setup and common errors.

## Downloads

The Windows candidate is for private QA. For a supplied build, verify its files against the matching build report before installing.

- **Windows x64** includes the runtime. Keep the Setup executable and its matching `hexos-amd64.iso` together. See [Windows installation](DESKTOP-APP.md).
- **Browser archive:** static files for your own web server. HTTPS is required on another device. Desktop tools require a paired host.
- **Source:** Node.js 22.13 or newer. Follow the [README](../README.md).

## Included

- Local/cloud model connections, external-agent Links, agent profiles and chat rooms.
- Voice/video calls, configured avatars and additional agents on hold.
- Scoped memory with revision history, conditions, evidence and correction controls.
- Local files, bounded tasks, plugins, MCP tools, permissions and action receipts.
- Encrypted backup/restore, optional Drive backup and Windows startup.
- Human and agent interfaces, collapsible navigation and searchable help with screenshots.
- HexOS Browser in the owner workspace, beside Chat and inside the HexOS guest. The embedded views support separate browser themes, minimize, full screen and close. [Browser controls](HOW-TO-GUIDE.md#open-hexos-browser-on-desktop)
- A dedicated **Entertainment → SteamOS** page directly below **Games** on Windows, with an embedded viewer for a bootable QCOW2 you supply. [SteamOS VM steps](HOW-TO-GUIDE.md#open-a-steamos-virtual-machine)
- Saved Link pairing for compatible existing agents and checkpointed group replies. Chat can offer to resume after an interruption.
- Project-scoped Chat retrieval and a dated-memory context preview. Copied or moved messages retain their original project attribution.
- Separate setup guides for existing agents, optional outbound iLands Runner, local models, installed computer tools, voices and transcription.
- Screenshots that enlarge and close inside the app, and paired-agent removal with inline disconnect confirmation.

## Known limitations

- Windows installers are unsigned. Automatic installer updates are not enabled.
- The current Windows candidate passed integrity and startup checks. Fresh install, upgrade, and rollback in an isolated Windows session remain open.
- Linux and macOS installers are not included.
- External agents need a supported way to receive call transcripts and return replies. Some need the browser-call helper. A model profile alone cannot answer calls on another service.
- The Muse Chrome helper may need one-time unpacked-extension installation and native-host registration. The experimental iLands Android adapter requires a configured host; an Android environment is not bundled or installed by pairing.
- Real paired-agent group wake, live Codex workspace attribution, and some provider sign-in and reply combinations remain unverified. Direct Dot chat has no supported route in this build.
- The packaged HexOS guest passed first sign-in, browser navigation, theme persistence and normal shutdown. Early-boot shutdown and imported-disk routing passed against the current source runtime using an isolated guest. A real linked-agent browser handoff in a current installed Windows build remains untested.
- SteamOS VM compatibility is experimental. A prepared Valve SteamOS guest showed Desktop Mode in the embedded viewer. Stock Gaming Mode needs a virtual GPU with Vulkan support, which the tested Windows runtime did not provide.
- Local Windows transcription needs the local speech engine, model and FFmpeg. These speech prerequisites are separate from the app runtime; missing prerequisites prevent transcription. Read the setup guide before relying on calls.
- Device access, voice availability, WebGPU and provider CORS rules depend on your setup.
- The standalone browser cannot run desktop programs or guarantee scheduled work after it closes. Pair a Windows host for those features.
- Desktop and source installations have separate workspaces. Move data with encrypted backup and restore.

Keep a backup before using important data. Read [Data and privacy](DATA-PRIVACY.md) before granting account or computer access.

## Report a problem

[Open an issue](https://github.com/Hexxis-Studios/HexiGrid/issues) with your release, platform, steps and safe error. Redact screenshots and never attach keys, passcodes, tokens, backups or private chats.
