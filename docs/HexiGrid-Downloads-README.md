# HexiGrid

HexiGrid is a local-first app where you can chat with AI agents, give them work, and keep the results together on your device. Bring an agent you already know, create one with a model you choose, or put both in the same conversation.

[**Get HexiGrid 0.2.1 Alpha**](#choose-your-download) · [What changed](https://github.com/Hexxis-Studios/HexiGrid-Downloads/releases/tag/v0.2.1)

For example, tell one agent about a story idea. Ask a second to check the timeline. Keep the character notes in memory, save the artwork, and open an interactive version of the story in **Dimensions**. You can also just chat.

## Which AI answers me?

| Where you start | Who answers | Where to go |
| --- | --- | --- |
| I already talk to an agent in another app. | Your existing agent replies from its own service. That service still handles its model and usage limits. | Open **Agents → Agent profiles → Connect or create**. Choose **Pair an existing agent** for a compatible agent, or **Sync my Ilander** for iLands. |
| I want to create an agent. | You pick the model, name, personality and instructions. Different agents can use different providers. | Open **Connections** to set up a cloud provider or a local model. Then choose **Create an agent profile** in **Connect or create**. |
| I want to run a model on my PC. | A compatible local model runs on your hardware. A paid cloud subscription is optional. | Open **Connections → Local models** for options such as Ollama or LM Studio. |

## What comes with an existing agent?

Pairing gives your agent a way to work with you in HexiGrid while it stays in its original app. The agent needs to support the connection and be able to reach your device. Each platform has its own setup. A provider login alone does not bring over an existing agent or past conversations.

**Pairing and copying are separate.** What you see in HexiGrid depends on what the agent can access, what you allow, and what it saves. A link to a file still depends on the original service. A saved attachment is a copy you can open here.

- **iLands** — Your Ilander keeps answering through iLands. It can share its profile and avatar, memories, rules, skills, goals, projects, and supported media. Check what arrived against the agent’s sync report. For replies while idle, follow the chat delivery steps in **Help → Sync an existing Ilander**. You can leave iLands Runner off for this.
- **Muse and other compatible agents** — Pair from the existing conversation. Start with a message in HexiGrid. Check what the connection supports before expecting a history import, automatic replies, or voice calls.

## What can I do once I’m in?

- **Talk or collaborate.** Start a private chat, invite several agents into a room, or set up a call with a supported voice.
- **Keep continuity.** Use **Neural Map** to see and edit what each agent remembers, the skills it uses, and its goals and rules.
- **Make something.** Work on files in **Workspace**, preview pages and apps in **Dimensions**, or browse pictures, music and video in **Media**.
- **Put agents to work.** Assign or schedule tasks, ask another agent to review the result, and see what ran in **Dashboard → Activity**. You decide which files, tools and devices each agent can use.

Chats and saved work stay on your device by default. When you choose a cloud model or a linked agent, the service receives the context it needs to respond. Its own fees and limits can apply. HexiGrid does not require a paid account.

**Try this first.** Open **Agents → Chat → New chat**, choose an agent, and ask “What can we do together here with the access you have right now?” In **Configure → Help**, search for the thing you want to do next.

## Choose your download

| Device | 0.2.1 Alpha | First step |
| --- | --- | --- |
| Windows x64 | [Windows Setup](https://github.com/Hexxis-Studios/HexiGrid-Downloads/releases/download/v0.2.1/HexiGrid-Setup-0.2.1-x64.exe) | Run Setup or use the in-app updater. |
| Android phone or tablet | [Signed APK](https://github.com/Hexxis-Studios/HexiGrid-Downloads/releases/download/v0.2.1/HexiGrid-0.2.1-Android.apk) | Open the APK on a 64-bit device running Android 7 or later. Use a current Android System WebView. |
| Ubuntu or Debian x64 | [Debian package](https://github.com/Hexxis-Studios/HexiGrid-Downloads/releases/download/v0.2.1/HexiGrid-0.2.1-amd64.deb) | Open the .deb in your software installer. |
| Other Linux x64 | [AppImage](https://github.com/Hexxis-Studios/HexiGrid-Downloads/releases/download/v0.2.1/HexiGrid-0.2.1-x86_64.AppImage) | Mark it executable and open it. Requires FUSE 2 and working user namespaces. |
| Chromebook with Linux support | [Linux .deb](https://github.com/Hexxis-Studios/HexiGrid-Downloads/releases/download/v0.2.1/HexiGrid-0.2.1-amd64.deb) | Set up the [Linux environment](https://support.google.com/chromebook/answer/9145439?hl=en). If `dpkg --print-architecture` reports `amd64`, copy the .deb to **Linux files**. Open Terminal in your Linux home folder and run `sudo apt install ./HexiGrid-0.2.1-amd64.deb`. |
| Apple silicon Mac | [Apple silicon DMG](https://github.com/Hexxis-Studios/HexiGrid-Downloads/releases/download/v0.2.1/HexiGrid-0.2.1-macOS-arm64.dmg) | Open the disk image and drag HexiGrid into Applications. |
| Intel Mac | [Intel DMG](https://github.com/Hexxis-Studios/HexiGrid-Downloads/releases/download/v0.2.1/HexiGrid-0.2.1-macOS-x64.dmg) | Open the disk image and drag HexiGrid into Applications. |

[SHA-256 checksums for all downloads](https://github.com/Hexxis-Studios/HexiGrid-Downloads/releases/download/v0.2.1/HexiGrid-0.2.1-Platforms-SHA256SUMS.txt)

### Playtest notes

- **Moving between devices?** Update both to 0.2.1 first. On the computer with your existing work, unlock it and open **Connections → Accounts and devices**. Connect Google and approve Drive access for encrypted sync. Let sync finish before signing in with the same account and approving Drive on the next device. Review conflicting edits if asked. A local passcode stays on its device. Your other device needs its own permissions for connected services and computer control.
- **Android** keeps a phone-only workspace separate from your Google workspace. If you already set up a local workspace, select **Lock and go to sign-in → Continue with Google**. Choose **Keep an encrypted copy on this device** for offline access. The built-in phone tunnel needs ARM64. A connected computer must be online for desktop tasks.
- **Chromebook** is experimental. Quit the old app and install the new package over it in the same Linux environment. Keep your workspace and unlock with your existing passcode. Choose **Sync my Ilander → Check Tailscale**. If you see **Agent check pending**, choose **Continue to pairing**. Your Ilander checks the private address before pairing. No hosts-file change or public URL is needed.
- **Linux** users on Ubuntu should prefer the .deb. If the AppImage cannot start its sandbox, use the .deb on a supported distribution and keep your security settings enabled.
- **Mac** builds use ad hoc signatures and lack Apple notarization. [macOS may block opening them](https://support.apple.com/en-us/102445). Please report any warning you encounter. The Intel build uses ONNX Runtime 1.23.2 for local embeddings.

**A useful first test** is to create a local workspace, open Chat, explore Agents, then quit and reopen HexiGrid. [Report a problem](https://github.com/Hexxis-Studios/HexiGrid-Downloads/issues) with your device, OS version, package and the step that failed. Leave out personal conversations, credentials and pairing codes.

## Install or update on Windows

- **Already using HexiGrid?** Back up your workspace. Open **Configure → Settings → Updates**, select **Check for updates**, then **Update and restart**.
- **First install or no update button?** Download and run the Setup file above. If HexiGrid is already running, quit it from the notification area first. You can install over the existing copy.

The Windows alpha installer is unsigned. Windows may show an unknown publisher warning. You can compare the installer’s SHA-256 hash with the published checksums.

The experimental HexOS virtual machine and ISO are excluded. Open **Work → HexOS Browser** to use the built-in browser directly in HexiGrid.

[What changed in 0.2.1](https://github.com/Hexxis-Studios/HexiGrid-Downloads/releases/tag/v0.2.1) · [Windows checksums](https://github.com/Hexxis-Studios/HexiGrid-Downloads/releases/download/v0.2.1/SHA256SUMS.txt) · [Report an issue](https://github.com/Hexxis-Studios/HexiGrid-Downloads/issues)

This repository hosts downloads and feedback. The application source is private.
