# Optional local account pool

HexiGrid can connect to a separately running local [codex-lb](https://github.com/Soju06/codex-lb) service. HexiGrid uses the service’s authentication, quota, and routing APIs. Integration reference: MIT, version 1.25.0-beta.9, commit f8ffbac2099a113fba54dfd8d77774f5bca80ffa.

## Use the pool

1. Start the configured local service and open **Connections → Codex CLI**. Use **Refresh pool** to check the connection.
2. Choose **Add account**, or choose an existing account and select **Reauthorize** when offered. Enable device code sign-in in that account’s ChatGPT **Settings → Security**. Open the authorization page in your browser or use **Copy link** to open it elsewhere. **Copy code** copies the device code separately.
3. Review the plan groups and select an account to see its workspaces. The pool adapter checks the provider's workspace list and each accessible workspace's own usage. A personal workspace and a Business workspace can therefore show different weekly allowances for the same sign-in. **Used by pool** marks the workspace represented by that Codex LB account slot; other workspaces are shown for visibility and are not switched automatically. HexiGrid cannot yet turn a second discovered workspace into a separately routed slot from one sign-in. Independent inference routing must be verified before that is offered: a successful request can fall back to the default workspace. Plan names, windows, resets and credits come from provider responses, never from guesses about account type. **Refresh pool** requests fresh workspace details and reloads Codex LB's saved records; HexiGrid also checks every five minutes while the page is visible. Unavailable values remain unreported. Expired additional counters are not treated as available quota.
4. Choose **Assign agent** in the account details to pin a Codex CLI profile to that account. One account can be shared by any number of profiles. Each profile stores its own model and thinking level and may instead use Direct Codex CLI or another supported provider.
5. **Remove from pool** removes that sign-in from Codex LB, leaves its usage history intact, and unpins any affected HexiGrid profiles. Their profiles, rooms, memories, and chats stay; they return to Direct Codex CLI until reassigned. This does not delete an agent profile.

A ChatGPT subscription allowance, purchased credits and API billing are separate balances. HexiGrid can show only what the connected pool actually reports; recorded local usage is not a provider invoice or a promise of model entitlement. Limits and compatible models depend on the account and provider.

Workspace discovery uses the same account-check route used by the [OpenAI Codex client](https://github.com/openai/codex/blob/main/codex-rs/backend-client/src/client.rs), plus Codex LB's existing usage client and per-account routing. The adapter keeps access tokens inside the pool process and returns only workspace and allowance metadata. A pool started before the adapter update must be restarted to expose this information. If the provider cannot return a workspace or allowance, the page marks it unavailable rather than substituting another workspace's data.

## Agent access

Local owner API: GET /api/model-pool; POST /api/model-pool/routing.

Signed owner Link: GET /agent-link/v1/model-pool; POST /agent-link/v1/model-pool/routing. Use the live manifest for exact request fields and required grants. Existing owner trust, active computer session and work-mode policy apply. Ordinary scoped Links cannot administer the account pool.

## Per-agent Codex CLI routing

The installed Codex CLI is a separate local harness. A local Codex profile can use direct CLI sign-in or pin to one Codex LB account. A valid account can stay assigned when its quota is exhausted. Each pinned profile uses its assigned account for turns. The model and thinking level are saved on the profile.

HexiGrid reads model and reasoning choices from the installed Codex CLI catalog, then checks the selected model/effort against Codex LB before saving or dispatching. New local Codex profiles default to GPT-6-Luna/`low` when it is available. For a pooled turn, HexiGrid creates a temporary key limited to that profile's one account, model, and enforced reasoning level, passes it only to the Codex CLI child process, and revokes it after the turn. The key expires within ten minutes if cleanup fails. The profile stores only the pool account ID; no API key is stored in HexiGrid state. Direct Codex CLI remains available when no pool account is selected.

See the [desktop QA log](DESKTOP-QA-SHIFT-2026-11-18.md) for the recorded test results. Use the account status in your installation for its current entitlements and availability.

Pool worker helpers are optional advanced tools. Worker jobs require narrowly scoped assignments and review of outputs. Account keys stay protected and must never enter a prompt, command argument, log or exported job artifact. Never launch duplicate pool engines or copy the account database to bypass its lock. Optional paid use requires the user's authorization; no paid pool is required for core HexiGrid workflows.
