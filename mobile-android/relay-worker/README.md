# HexiGrid phone relay

This Worker/Durable Object is the PC-independent carrier for the existing signed Agent Link protocol. It forwards relay messages without decrypting them; the production clients encrypt Link request/response bodies. The Worker checks the outer envelope shape, but cannot verify that an authorized client put only ciphertext inside it. Phone-owned state and Link authorization remain in the Android app. It is not deployed by this repository.

## Wire contract

- `POST /relay/v1/phone/register` — first registration of a random phone `deviceId` and 32-byte base64url `deviceKey`; the relay stores only the SHA-256 digest.
- `POST /relay/v1/phone/invites` — register or remove an invitation (`id`, `expiresAt`, optional `usedAt`/`revokedAt`) with `Authorization: Bearer <deviceKey>`.
- `POST /relay/v1/phone/connections` — register the connection ID, invitation ID, and opaque token hash, or revoke it with the same device authorization. Registration binds the already-open pairing peer; revocation replaces pending data with a revoke event and wakes that peer immediately.
- `POST /relay/v1/phone/socket-ticket` — issue a single-use, 60-second WebSocket ticket using the device bearer key. The ticket is short-lived and is not the device credential.
- `GET /relay/v1/socket?role=device&device=<deviceId>&ticket=<one-time-ticket>` — the phone's outbound WebSocket. It is hibernatable while idle.
- `/relay/v1/companion/{open,send,poll,close}` — existing companion HTTP contract. Peer session IDs route back to the phone Durable Object; per-session bearer tokens are short-lived random values.

The Worker does not decrypt Link secrets, chat text, transcripts, files, or tool payloads. Production clients place Link request/response bodies inside AES-GCM envelopes from `lib/agent-relay-crypto.mjs` / the Android Link protocol. The Worker does see device/invitation/connection routing IDs, message sizes, and timing; a malicious authorized client could still send data outside the protocol, so this is not a content-inspection or DLP boundary.

The first connection uses an unexpired invitation. After pairing consumes it, a client resumes with the connection ID, originating invitation ID and saved Link credential. Revoking the Link removes its relay authorization.

## Local development

Use the root project Node runtime, run `node prepare-assets.mjs`, then `npx wrangler dev --local` with this directory's `wrangler.jsonc`. Local execution does not deploy anything. Do not run `wrangler deploy` until the owner explicitly approves a relay deployment. Workers Free currently has bounded Durable Object quotas; exceeding a free quota fails closed rather than being treated as guaranteed service capacity.

The Android foreground service and invite/connection registration callbacks now use this relay contract. `node prepare-assets.mjs` builds the small public pairing page and versioned Link client bundle into `assets/`; Wrangler serves `/agent-link/connect` and `/agent-link/skill` from those files. The relay remains local-only and undeployed. Its integration test pairs the production Android Link core and companion client through the Worker and checks signed messages and immediate revocation; a real phone run is still required to verify the native foreground service, reconnect behavior and no-PC operation. External provider apps are not implicitly connected by this pairing page.
