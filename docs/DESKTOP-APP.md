# HexiGrid for Windows

To keep tasks running when you close the window, see [Keep a HexiGrid workspace running](ALWAYS-ON-HOST.md).

## Install and open

1. Download Windows x64 Setup and verify the executable against SHA256SUMS.txt with PowerShell’s Get-FileHash -Algorithm SHA256.
2. Run the installer and install for your Windows account.
3. Open **HexiGrid** from the desktop or Start menu.
4. Complete setup, then connect your own agent or model.

The Windows x64 installer includes its runtime. The experimental HexOS VM image and bundled VM runtime are excluded. Open Work → HexOS Browser to browse without a VM. The QA installer is unsigned, so Windows may identify its publisher as unknown.

## Prepare a Windows package from source

For contributors building on Windows x64, install Node.js 22.13 or newer with npm, Git, Windows tar, the .NET 9 SDK and current stable Rust with the MSVC C++ build tools. The SDK builds the self-contained browser call helper. People installing HexiGrid from Setup can skip these tools.

Open PowerShell in the source folder and run each command in order. Stop if a command fails.

```powershell
npm.cmd ci
npm.cmd run check
npm.cmd run desktop:build
```

Allow internet access for dependency downloads and the official Node.js checksum check. When the build finishes, open the newest `releases/windows-*/` folder. Match the installer in `artifacts/` to its SHA-256 in `build-report.json`. The local build creates an unsigned installer and does not publish or install it. The accompanying blockmap is update metadata. Keep it with the installer.

The default Windows build does not require a guest image or QEMU. For an experimental local VM build, run `npm run desktop:build -- --with-experimental-hexos`. Set `HEXIGRID_DESKTOP_QEMU_DIR` to the reviewed portable Windows runtime and `HEXIGRID_DESKTOP_QEMU_SOURCE_TAR` to its matching source archive. Run `npm run desktop:build -- --check-windows-vm-inputs` to verify the pair without creating a package. The experimental VM build checks the archive checksum and the complete runtime inventory before launching the QEMU version probes. Keep the generated source archive and `VM-SOURCE-COMPANION.json` with the installer, matching ISO and build report. The receipt identifies the exact installer and source archive by SHA-256.

The build report lists installed npm packages and the paths to their notices under `dependencyNotices.inventory`. Paths are relative to `resources/engine`. Review `dependencyNotices.review` for packages that need manual attention before distribution.

## Computer access

Use the existing agent profile and Link. Under **Connections → Tools & destinations → Device sharing**, choose the agent, then grant screen viewing, control or typing as needed. **Take over** pauses control. **Stop** ends sharing. Keep this computer awake and its desktop unlocked. An agent connecting from a phone can operate the shared computer only while that computer is available.

HexiGrid starts [DeskDive](https://github.com/lymvista/DeskDive/tree/d05fa9a9a4c071d33da37b86f848d7123b40ce1e) locally on the first native frame and closes it when idle. The desktop package includes the helper. It requires no separate account, model, server or pairing. Camera and microphone access stay separate.

When you only share your screen or choose **Take over**, the agent can still see the shared screen. It cannot click or type. If you resume control for the agent, it needs a new frame before it can act.

- Windows supports frames, pointer and keyboard input, and interacting with named controls through Windows UI Automation.
- Linux needs an X11 display. Under XWayland, access is limited to what that X server exposes. On a Chromebook this does not grant control of ChromeOS outside the Linux environment. Keyboard input requires a focused accessible control and AT-SPI.
- On macOS, check **System Settings → Privacy & Security** for Screen Recording, Accessibility and Input Monitoring. Reopen the app after granting access if macOS requests it.

If the window, monitor, or focus changes, the agent needs a fresh frame. Enter passwords yourself. An agent must check the result of an interrupted action before trying it again.

### Build the helper from source

Run `npm run desktop:driver` in the source folder, then restart the development server. Desktop packaging builds the helper automatically with the pinned Cargo lockfile. Use current stable Rust and the target platform's native build tools. On Debian or Ubuntu, install `build-essential pkg-config libx11-dev libatspi2.0-dev libglib2.0-dev libasound2-dev`. Use Xcode Command Line Tools on macOS. Check the packaged binary and the adjacent dependency notices against the desktop build report.

## Sign in or recover access

- Choose **Continue with Google**. Use the same Google account when you open your workspace on another device. You can sign out from **Owner settings**.
- To use a device-local workspace, choose the local passcode option. Use at least 10 characters and save the recovery code shown during setup.
- If you forget the local passcode, open HexiGrid on the computer hosting the workspace and choose **Use a recovery code** on the unlock screen. Enter the saved code and a new passcode, then save the replacement code. This revokes earlier signed-in sessions. Keep your encrypted backup and its separate passphrase for data recovery.
- If HexiGrid says it is disconnected, check that the app or host is running, then choose **Try again**. **Offline help** has the reconnect steps. If a message or task was interrupted, check **Dashboard → Activity** before retrying it.

## Keep HexiGrid available

Closing the window keeps HexiGrid in the Windows tray. Double-click the tray icon to reopen it. Right-click for **Start with Windows**, **Agent workspace**, **Help** or **Quit HexiGrid**.

Quitting stops an engine started by this desktop app. Closing its window does not.

## Calls

Use **Agents → Calls** to choose an agent, start a voice or video call, or manage an active call. Allow microphone or camera access when requested. Background audio remains enabled when the main window is hidden.

Some external agents require a supported responder or browser helper to receive your speech and return replies. See the [how-to guide](HOW-TO-GUIDE.md) and [browser-call helper](../integrations/call-browser/README.md).

Local transcription also needs its speech engine, model and FFmpeg. If a fresh
installation reports one missing, follow [local speech setup](WINDOWS-SPEECH-SETUP.md).
These optional speech tools are separate from the Node.js runtime included in
the installer; text chat does not require them.

## Your workspace

Desktop data is stored separately from program files in your Windows roaming application-data folder under **HexiGrid/workspace**. Replacing or uninstalling the program preserves this workspace.

The desktop app uses a separate workspace from an installation run from source. It does not automatically copy or stop that installation. To move data:

1. In the original workspace, open **Configure → Settings → Security** and choose **Download encrypted backup**.
2. Open the desktop app, sign in, and choose **Configure → Settings → Security → Restore encrypted backup**. Select the backup file, enter its passphrase, and review the confirmation.
3. Check the restored data before removing the original or its backup.

If you restore the wrong file, use **Undo last restore** in the same section when a recovery point is available. Restored accounts and device connections need review before reuse.

![Local encrypted backup, snapshot, and restore controls under Settings Security](../public/help/backup-controls.webp)

## HexOS Browser and the VM

Open [HexOS Browser](HOW-TO-GUIDE.md#open-hexos-browser-on-desktop) under **Work** to browse without starting a virtual machine. **Work → HexOS** starts the separate guest. Choose **Start HexOS on this PC**, then **Open HexOS in HexiGrid**. On first boot, choose **Get started** inside the guest. Its sign-in belongs to HexOS. Open **Browser** from the guest dock and use **Shut down** in the viewer when finished.

For SteamOS, open **Entertainment → SteamOS**, directly below **Games**. Import a compatible, standalone SteamOS QCOW2, then start the guest and open its screen on that page. The Windows QA runtime has displayed a prepared SteamOS Desktop Mode guest. Stock Gaming Mode could not initialize Vulkan on that runtime. See the [SteamOS setup steps](HOW-TO-GUIDE.md#open-a-steamos-virtual-machine).

## Update or roll back

In the installed Windows app, go to **Configure → Settings → Updates** and choose **Check for updates**. If an update is available, choose **Update and restart**. HexiGrid verifies Windows Setup before closing. After it reopens, check the installed version on the same page.

If the app closes and stays closed, open **HexiGrid** from the Windows Start menu and check its version first. If you are still on the old version, quit HexiGrid from its tray menu, then download the newest `HexiGrid-Setup-…-x64.exe` from [Windows releases](https://github.com/Hexxis-Studios/HexiGrid-Downloads/releases) and install it over the existing copy. The `.blockmap` and source archive are separate files. An in-place update retains your workspace.

To return to an older build, first back up your workspace. Uninstall HexiGrid through **Windows Settings → Apps → Installed apps**, then run the earlier Setup. Only a separately packaged experimental HexOS installer needs its matching ISO. The regular uninstall preserves workspace data. Do not manually remove the app-data folder unless you intend to erase your workspace.

An in-place upgrade keeps **Start with Windows**. A regular uninstall removes that startup entry.

The source launcher has a separate [prepared version selector](LOCAL-RELEASES.md#settings-controls).

## Support

[Report a problem](https://github.com/Hexxis-Studios/HexiGrid-Downloads/issues) with the release version, OS version, steps and safe error shown. Never include credentials, private workspace files or unredacted conversation logs.

For Android, Linux, Chromebook and Mac playtests, see the [platform downloads and installation notes](https://github.com/Hexxis-Studios/HexiGrid-Downloads#choose-your-download). The in-app updater described here applies to Windows x64.

### Chromebook with Linux enabled

Installing over the previous package in the same Chromebook Linux environment and user account should preserve your workspace and passcode. You may need to unlock again. If HexiGrid asks you to create a new passcode instead, close it and check that you opened it in the same Linux environment before continuing.

1. Check `dpkg --print-architecture` in Terminal. For `amd64`, copy the downloaded package into **Linux files**. This avoids sharing your entire Downloads folder. If you prefer to keep the file in Downloads, use **Share with Linux** on its containing folder first.
2. Quit HexiGrid completely before an update. In Terminal, from your Linux home folder run `sudo apt install ./HexiGrid-0.2.1-amd64.deb` for a first install or an upgrade from 0.2.0. Keep your workspace. If the original app is stuck, save your Linux work before using **Shut down Linux**, which stops all Linux apps. Reopen Terminal afterward.
3. In the same Linux environment, sign in to Tailscale. Choose **Sync my Ilander → Check Tailscale**. If Tailscale denies Serve access, have the Linux administrator authorize the account that runs HexiGrid. Keep Serve private to your tailnet.
4. The original 0.2.0 build requires Linux to reach its own private HTTPS address. The revised Linux build can also show **Agent check pending** when it verifies the local app and private route but Linux cannot reach itself. Choose **Continue to pairing**. The agent must check the private health URL from its side before using the invitation. If that check fails, keep the invitation private and report the error with the hostname removed.

To diagnose a timeout without pairing, open the private HTTPS address from another device already on the same tailnet with `/agent-link/v1/health` appended. Expect `{"ok":true,"service":"hexigrid-link"}`. The Linux terminal can separately check the local app with `curl http://127.0.0.1:4320/agent-link/v1/health` when Serve reports port 4320. Use the port shown by `tailscale serve status`. Only the remote test checks another device's access. Neither test requires an invitation, an edit to `/etc/hosts` or a public URL.
