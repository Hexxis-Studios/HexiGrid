# HexiGrid for Windows

## Install and open

1. Download Windows x64 Setup and verify the executable against SHA256SUMS.txt with PowerShell’s Get-FileHash -Algorithm SHA256.
2. Run the installer and install for your Windows account.
3. Open **HexiGrid** from the desktop or Start menu.
4. Complete setup, then connect your own agent or model.

The Windows x64 installer includes its runtime. The experimental HexOS VM image and bundled VM runtime are excluded. Open Work → HexOS Browser to browse without a VM. The v0.1.0 open-testing installer is unsigned, so Windows may identify its publisher as unknown.

## Prepare a Windows package from source

The default Windows build does not require a guest image or QEMU. For an experimental local VM build, run `npm run desktop:build -- --with-experimental-hexos`. Set `HEXIGRID_DESKTOP_QEMU_DIR` to the reviewed portable Windows runtime and `HEXIGRID_DESKTOP_QEMU_SOURCE_TAR` to its matching source archive. Run `npm run desktop:build -- --check-windows-vm-inputs` to verify the pair without creating a package. The experimental VM build checks the archive checksum and the complete runtime inventory before launching the QEMU version probes. Keep the generated source archive and `VM-SOURCE-COMPANION.json` with the installer, matching ISO and build report. The receipt identifies the exact installer and source archive by SHA-256.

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

Back up your workspace, then run the newer approved Setup with the ISO from that same build beside it. The QA build uses manual installer updates.

To return to an older build, uninstall HexiGrid through **Windows Settings → Apps → Installed apps**, then run the earlier Setup with its own matching ISO. The regular uninstall preserves workspace data. Do not manually remove the app-data folder unless you intend to erase your workspace.

An in-place upgrade keeps **Start with Windows**. A regular uninstall removes that startup entry.

The source launcher has a separate [prepared version selector](LOCAL-RELEASES.md#settings-controls).

## Support

[Report a problem](https://github.com/Hexxis-Studios/HexiGrid/issues) with the release version, Windows version, steps and safe error shown. Never include credentials, private workspace files or unredacted conversation logs.

Linux and macOS installers are not included in this alpha.
