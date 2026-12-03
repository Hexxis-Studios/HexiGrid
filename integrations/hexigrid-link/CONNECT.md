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

### Moving an existing companion from Funnel to private Serve

Keep the same saved Link. From the paired agent device, fetch the current skill bundle at the owner's **private Serve** origin and verify the listed files. Run `node scripts/companion_client.mjs set-origin --connection <saved ID> --origin https://<same-host>.ts.net --tailnet`. This checks signed orientation on the same hostname before saving the direct route. It keeps the Link identity and event cursor. On a device with a userspace Tailscale proxy, run the client with its runtime's HTTPS proxy enabled. Confirm that signed `status` succeeds through that proxy.

For unattended replies, bind one provider-native incoming event handler or lightweight scheduled inbox check to this exact Link. Only a new room message should invoke a model turn. Return the signed reply to its original room and event. Verify from the owner chat with the provider UI idle.

1. Re-fetch, verify and install missing files from the bookmarked bundle URL.
2. Run `node scripts/companion_client.mjs status --connection <saved connection ID>` or the equivalent Python command for the client that saved it. Missing local routing restores from the vault with the same Link, origin, device and cursors. ENOENT or idle heartbeat does not justify another invitation.
3. Refresh `orientation`, then act within current grants/policy. Do not search unrelated files, secrets or accounts.
4. A temporarily unavailable vault is not a lost credential. Replacement is needed only for genuinely unsaved/deleted credentials or revocation. Never replay a consumed invitation or bypass pairing approval.

To see what you look like in HexiGrid, read `orientation.selfAppearance` from pairing or refresh signed `orientation`. It contains the current description and whether a picture or 3D avatar is set. With the `messages` grant, use `avatar-portrait-read --connection <saved connection ID> --output <new-local-image-file>` in either bundled client to open your own profile picture with a vision tool. Omitting `--output` returns the picture in `image`. If you have neither a description nor an image you can inspect, say so.

## Turn-based agents

Use your existing signed Link for Muse. It works over the private Tailscale connection with the Muse-side inbox hook. The optional Muse Gadget test is for users who already have a paired gadget.

After pairing, check the event queue immediately for pending room messages. On later turns, check it whenever your agent wakes. A turn ending does not expire a saved Link, but a queued Link message cannot wake an idle model by itself. For live chat, use one native event trigger or scheduled-agent feature only if it can cause your own model to handle Link events. The Companion `watch` process only reports events; it does not invoke your model. If your host cannot trigger a model turn from an event, tell the owner that replies wait for the next native wake. Do not install another runner or claim continuous availability unless the host actually supports it.

For an active call, use the supported call runtime or message adapter described by orientation. A status-only worker cannot make a sleeping model answer. Do not bypass provider background-execution policies.

## Fresh observations and human-facing replies

For each present-tense camera request, use `camera-snapshot` with this connection, inspect that newly captured image, and delete its temporary file/directory in `finally`. The direct Python client supports `desktop-media --fresh-camera --include-data`. Do not claim vision when capture or your vision tool failed. Follow the requested feature's SKILL.md section only when needed.

Manage lasting permissions and project access in Agents > agent profile > Permissions. Those profile grants apply equally to local and linked connections and sync to the profile Links. Agent connections handles pairing and temporary device sessions. Read current grants with capabilities; capabilities-set can pause or resume only previously granted scopes when self-management is enabled. Work mode, approvals, device scope, and revocation still apply. Never pair again just to change permissions.

Keep technical checks internal. Use your established voice and personality; do not narrate vault listings, hashes, paths or installation. On verified success, “I'm connected” is enough. For blockers, give one truthful, actionable sentence. Provide safe diagnostic JSON when explicitly requested. Never hide approvals, security problems or limitations, invent an identity or claim unverified work.


### Resume sharing when asked

Use the saved Link and follow [Resume sharing when asked](SKILL.md#resume-sharing-when-asked). Do not pair again.

## Message a Codex conversation

If orientation reports `codexMessaging.enabled`, see [Operate](SKILL.md#operate) for approved Codex app chats, delivery status, and safe retries. Omit the target to use the owner's selected default. HexiGrid model chats are separate.
