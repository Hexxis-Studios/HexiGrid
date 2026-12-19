# Keep a HexiGrid workspace running

Choose a computer that can stay powered on. Open that computer's workspace from your phone or another PC to see the same active tasks, messages and files. Your other devices can disconnect while the host continues working.

**Hosting** keeps the workspace engine available. **Autonomy** decides which agents can start work, when they check in and what they can spend. Hosting keeps the existing permissions, quiet hours and spending limits. Agents can use more of their remaining budget if the computer stays awake longer.

## Use the desktop app

1. On the computer with your workspace, sign in as the owner in the installed app. Open **Connections → Open on another device**.
2. Turn on **Keep this computer on as my workspace host**. HexiGrid starts at sign-in and asks the OS to prevent idle sleep. You can close the window and leave HexiGrid running in the tray. **Quit** stops the engine. Turning hosting off restores your previous start-at-login choice.
3. For remote access, use **Manage Tailscale connection** to open the private link. On your other device, join the same private network, open the address and sign in or pair when prompted. With encrypted workspace sync set up, **Show this PC on my devices** also saves an encrypted shortcut. Select **Open** for that host from your other computer or phone.
4. Check the task list on the host. Schedule each job there once. Starting the same job independently on another computer can run it twice. Signing into Google alone does not move running jobs, files or provider logins.

The host label identifies a configured computer. If it doesn't answer, check its power, OS session, private link and keyring. Closing a laptop lid, forcing sleep, signing out, losing power or shutting down a Chromebook's Linux environment can interrupt work. An external agent still needs its own service and working wake connection. Local work can continue without remote access.

## Linux service for a dedicated computer

Use this option if you want the engine running without a desktop window. It needs a persistent Linux installation with a systemd user manager. Desktop interaction still needs an available desktop session. Use the desktop option for features that depend on the Electron window.

1. Choose a stable installation such as the Debian package. If you already use HexiGrid on this computer, disable automatic desktop startup and desktop hosting, then **Quit** the app. Use the same Linux user and workspace directory to keep your existing owner and private route. A new host can start without a desktop window.
2. As that same Linux user, open the installation's resources directory. The usual Debian location is shown below. If yours differs, locate the directory containing both `engine/server.mjs` and `runtime/bin/node`.

   ```sh
   cd /opt/HexiGrid/resources
   ./runtime/bin/node ./engine/scripts/workspace-host.mjs setup
   ./runtime/bin/node ./engine/scripts/workspace-host.mjs status
   ```

   Check the displayed directory and keyring status. The default is `HexiGrid/workspace` under your user configuration directory. For a custom location, append its absolute path to `setup`. If you expected an existing workspace and see a prompt to create an owner, decline and locate the original directory. In an empty location, create a passcode and save the one-time recovery code offline. Without a keyring, the local encryption key may be stored next to the data. Protect the directory and its backups. Provider credentials need a working vault.

   Confirm startup when ready. HexiGrid verifies the running engine, owner gate and local Link before enabling startup. It listens on loopback. Check the private route separately from your second device.
3. Open the printed loopback port on the host or use the existing private address. Check sign-in and the connections you need. A user service normally starts at sign-in. Running after logout or before sign-in requires a persistent user manager and an available keyring. Keep the host awake using its OS power settings. The service limits restarts after repeated failures.
4. To return to desktop operation or move the installation, run the following in the same resources directory. This removes the service and preserves workspace data.

   ```sh
   ./runtime/bin/node ./engine/scripts/workspace-host.mjs uninstall
   ```

If startup fails, check the saved port, unlock the keyring and make sure a second instance isn't using the workspace. Run `./runtime/bin/node ./engine/scripts/workspace-host.mjs restart` to restart an installed service. A successful local check does not prove the computer can be reached from elsewhere.
