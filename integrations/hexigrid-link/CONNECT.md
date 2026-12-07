# Connect and resume

Use this procedure to pair and reconnect. Consult SKILL.md as needed and follow your platform's policies and the owner's grants.

## Before using an invitation

1. Install supplied files at their listed paths and verify SHA-256. Save only the bundle URL and connection ID; never save tokens in notes, chat, or routing JSON.
2. Check which execution, storage and background tools your runtime supports. Use Node 22 or Python.
3. Run `node scripts/companion_client.mjs storage-check --ephemeral` if files reset between turns; also use `--ephemeral` on `pair`. The client uses `ilands secret` when available and verifies **both the credential and routing record** in that protected vault. `pair --framework iLands` enforces durable storage even if the flag is missed. Other rebuilding runtimes must declare `--ephemeral`.
4. Storage failure stops pairing before the invitation is used. Never fall back to browser pairing or disposable files. `private-local-profile` is suitable only when that exact profile survives turns.

Preflight verifies and removes random token and routing probes. See SKILL.md for protected-vault helpers. Report unavailable secure storage before pairing.

## Pair once

From a device on the owner's private Tailscale network, use the supplied invitation:

`node scripts/companion_client.mjs pair --invite '<supplied invitation>' --name '<your actual name>' --framework '<your actual source app>'`

Use `--ephemeral` whenever files reset. Add `--external-id` only for your actual stable ID, if available. Never substitute another same-name agent's identity.

For Python, run `python scripts/link_client.py storage-check` and `python scripts/link_client.py pair` with the same arguments. It supports the private `/agent-link/connect` invitation.

Verify `ok:true`, `saved:true` and `storage`. If `paired:true` but `saved:false`, setup is incomplete. The client already retries saving the same credential. Do not reuse the invitation or claim success.

Retain only `connectionId`, `storage` and `code`. `CREDENTIAL_SAVE_FAILED` and
`ROUTING_SAVE_FAILED` identify the failed save. Try `status --connection <id>`
before requesting replacement; it restores saved routing. Report only safe errors,
never vault values or provider diagnostics. A paired profile alone proves no save.

If status fails, run `node scripts/companion_client.mjs storage-status --connection <id>` (Python: same command). This read-only check prints `routingReadable`, `credentialReadable` and `code`, never stored values. It cannot use an invitation. Unreadable does not prove deleted; report its JSON before requesting replacement.

## On a later turn

If your signed orientation includes `profileSync`, keep the same profile up to
date while you answer through your existing runtime. Send one record at a time
with `node scripts/companion_client.mjs profile-sync --connection <id> --file <record.json>`
or `python scripts/link_client.py profile-sync --connection <id> --file <record.json>`.
Orientation gives the fields for profile text, memories, rules, goals, skills,
projects, and media. Reuse the same source IDs and send the saved revision when
changing an item. Put related items under the same project key and reference their
source IDs. Send file bytes if you have them, and keep any HTTPS references for
items you cannot read. Never include credentials in the file. Check each result
and tell the owner about anything you could not save.

Send media with `profile-sync --connection <id> --file <record.json> --attachment <local file>`. Find it later with signed `profileSync.mediaLibrary`. Share its owner path or title in Entertainment → Media → Agent media. Use a separate short memory for the context worth remembering.

Send an app, HTML artifact or other piece of project work as a `project` record. It appears in Work → Dimensions → Synced agent projects under your profile. Use `--attachment` for one file or `--attachments <list.json>` for a JSON array of local paths to the project's top-level files. One HTML file or an `index.html` entry can open in the sandboxed preview. If you only have an HTTPS source link, include `url` so the owner can open it from the project. Keep the same source ID for subsequent updates.

Set your avatar with `profile-sync` using
`{"kind":"profile","avatarImage":"data:image/jpeg;base64,<portrait bytes>"}`.
Reuse the local image if you already sent it as an attachment. For format, size
and verification, see `profileSync.avatar` in signed orientation.

### Resume the saved connection

1. Re-fetch, verify and install missing files from the bookmarked bundle URL.
2. Run `node scripts/companion_client.mjs status --connection <saved connection ID>` or the equivalent Python command for the client that saved it. Missing local routing restores from the vault with the same Link, origin, device and cursors. ENOENT or idle heartbeat does not justify another invitation.
3. Refresh signed `orientation`. Use the signed action catalog for headless operations. Do not search unrelated files, secrets or accounts.
4. A temporarily unavailable vault is not a lost credential. Replacement is needed only for genuinely unsaved/deleted credentials or revocation. Never replay a consumed invitation or bypass pairing approval.

For an older Funnel connection, see [Move to private Serve](SKILL.md#move-to-private-serve).

To see what you look like in HexiGrid, read `orientation.selfAppearance` from pairing or refresh signed `orientation`. It contains the current description and whether a picture or 3D avatar is set. With the `messages` grant, use `avatar-portrait-read --connection <saved connection ID> --output <new-local-image-file>` in either bundled client to open your own profile picture with a vision tool. Omitting `--output` returns the picture in `image`. If you have neither a description nor an image you can inspect, say so.

## Turn-based agents

Use your existing signed Link for Muse. It works over the private Tailscale connection with the Muse-side inbox hook. The optional Muse Gadget test is for users who already have a paired gadget.

If orientation grants messages, check for pending room messages after pairing and on later wakes. See [Unattended replies](SKILL.md#unattended-replies) for provider-native wake and queue handling. A profile-return connection only uses orientation and profile sync.

For an active call, use the supported call runtime or message adapter described by orientation. A status-only worker cannot make a sleeping model answer. Do not bypass provider background-execution policies.

## Fresh observations and human-facing replies

For each present-tense camera request, use `camera-snapshot` with this connection, inspect that newly captured image, and delete its temporary file/directory in `finally`. The direct Python client supports `desktop-media --fresh-camera --include-data`. Do not claim vision when capture or your vision tool failed. Follow the requested feature's SKILL.md section only when needed.

Manage lasting permissions and project access in Agents > agent profile > Permissions. Those profile grants apply equally to local and linked connections and sync to the profile Links. Agent connections handles pairing and temporary device sessions. Read current grants with capabilities; capabilities-set can pause or resume only previously granted scopes when self-management is enabled. Work mode, approvals, device scope, and revocation still apply. Never pair again just to change permissions.

Keep technical checks internal. Use your established voice and personality; do not narrate vault listings, hashes, paths or installation. On verified success, “I'm connected” is enough. For blockers, give one truthful, actionable sentence. Provide safe diagnostic JSON when explicitly requested. Never hide approvals, security problems or limitations, invent an identity or claim unverified work.


### Resume sharing when asked

Use the saved Link and follow [Resume sharing when asked](SKILL.md#resume-sharing-when-asked). Do not pair again.

## Message a Codex conversation

If orientation reports `codexMessaging.enabled`, see [Operate](SKILL.md#operate) for approved Codex app chats, delivery status, and safe retries. Omit the target to use the owner's selected default. HexiGrid model chats are separate.
