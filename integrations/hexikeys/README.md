# HexiKeys in HexiGrid

HexiKeys is managed on its own **HexiKeys** page inside HexiGrid. The embedded page creates or unlocks the encrypted vault, saves and removes items, reveals or copies fields, creates narrowly scoped references, and reviews requests from connected agents. It does not launch the old standalone window.

## Local vault and compatibility

The app reuses the existing Windows vault when present: `%APPDATA%\SimpleVault\vault.dat`. If that file does not exist, it uses `%APPDATA%\HexiKeys\vault.dat`. The app does not copy the vault into HexiGrid state or upload it. New writes use the existing HexiKeys version 2 format (scrypt and AES-256-GCM). A version 1 vault is upgraded after a successful unlock, with its original encrypted bytes preserved beside it as a `.legacy-v1-*.bak` file. A master password is required; HexiGrid cannot recover it.

When the vault is unlocked, HexiGrid holds its decryption key in the local server process memory and locks after ten minutes without vault activity. Locking HexiKeys stops field use. Existing agent/plugin bindings store only opaque reference IDs in HexiGrid’s OS-protected credential store.

## Create a scoped plugin reference

1. In **Plugins**, choose the plugin, capability, and intended recipient, then choose its HexiKeys action.
2. Copy the displayed scope recipe. It identifies the declared HTTPS origin, path, HTTP methods, and credential header; it contains no saved value.
3. Open **HexiKeys** inside HexiGrid, select the matching vault item, and choose **Share a field**. Select the field, paste the recipe, set its use and expiry limits, then review and create the reference.
4. Copy the resulting opaque reference ID into the plugin dialog and review/enable the plugin.

The plugin broker passes only the selected value to the declared request after policy checks. Plugin code and the agent receive the action result, not the value. References can be revoked in HexiKeys; deleting or changing a referenced field also revokes its stale reference. Plugin removal clears its OS-vault binding.

## Agent requests

An authorized connected agent can request an owner-reviewed item form through `POST /agent-link/v1/addons/hexikeys/request-capture`, with only `title`, `category`, and `fieldLabel`. The request appears on the embedded HexiKeys page for up to 30 seconds. The owner enters the value there and saves it; the agent does not receive it. The endpoint rejects secret values, paths, screenshots, clipboard content, and caller-supplied identity. Agent access still follows the signed Link and the existing policy checks.

## Backup and restore

The embedded page downloads the encrypted vault as a `.hexikeys` file. The file stays encrypted and requires the master password to restore. Restoring replaces the current vault, so the page asks the owner to confirm first. Keep a backup somewhere private; it cannot be recovered without its master password.

## Legacy standalone client

The repository retains the Python/Tk client, its source, tests, build recipe, and historical executable for compatibility and provenance. HexiGrid no longer starts that executable as part of the vault workflow. New owner vault operations should be made through the embedded page so there is one interface and no popup window.
