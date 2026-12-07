# Optional local account pool

HexiGrid can connect to a separately running local [codex-lb](https://github.com/Soju06/codex-lb) service. HexiGrid uses the service’s authentication, quota, and routing APIs. Integration reference: MIT, version 1.25.0-beta.9, commit f8ffbac2099a113fba54dfd8d77774f5bca80ffa.

## Use the pool

1. Start the configured local service. Open **Connections → Models & providers → ChatGPT / OpenAI → Direct Codex CLI**, then expand **Codex CLI account pool**. Choose **Refresh pool**.
2. Choose **Add account**, or choose an existing account and select **Reauthorize** when offered. Enable device code sign-in in that account’s ChatGPT **Settings → Security**. Open the authorization page in your browser or use **Copy link** to open it elsewhere. **Copy code** copies the device code separately.
3. Open a row under the workspace’s plan. If a login has Personal and Business workspaces, each selectable workspace has its own row, allowance, credits and assigned agents. The account drawer shows all of the login’s workspaces. **Pool default** identifies the route an agent uses without an explicit selection. **Selectable for agents** marks alternate routes. **Allowance only** means usage is visible and the route is unavailable in that pool. Assigning from an alternate row selects that workspace in the profile editor. The page checks every five minutes while visible. Use **Refresh pool** to check sooner.
4. Choose **Assign agent** from the account details and select a profile. In the profile, select the workspace, model and thinking level. Multiple profiles can use the same account and workspace. Each profile can change its route independently.
5. **Remove from pool** removes that sign-in from Codex LB, leaves its usage history intact, and unpins any affected HexiGrid profiles. Their profiles, rooms, memories, and chats stay; they return to Direct Codex CLI until reassigned. This does not delete an agent profile.

A ChatGPT subscription allowance, purchased credits and API billing are separate balances. HexiGrid can show only what the connected pool actually reports; recorded local usage is not a provider invoice or a promise of model entitlement. Limits and compatible models depend on the account and provider.

Workspace discovery uses the same account-check route used by the [OpenAI Codex client](https://github.com/openai/codex/blob/main/codex-rs/backend-client/src/client.rs), plus Codex LB's existing usage client and per-account routing. The adapter keeps access tokens inside the pool process and returns only workspace and allowance metadata. A pool started before the adapter update must be restarted to expose this information. If the provider cannot return a workspace or allowance, the page marks it unavailable rather than substituting another workspace's data.

## Agent access

Local owner API: GET /api/model-pool; POST /api/model-pool/routing.

Signed owner Link: GET /agent-link/v1/model-pool; POST /agent-link/v1/model-pool/routing. Use the live manifest for exact request fields and required grants. Existing owner trust, active computer session and work-mode policy apply. Ordinary scoped Links cannot administer the account pool.

## Per-agent Codex CLI routing

The installed Codex CLI is a separate local harness. A local Codex profile can use direct CLI sign-in or select one Codex LB account and workspace route. You can assign an account even while its usage is exhausted. It can run again when the provider allows requests.

HexiGrid reads model and reasoning choices from the installed Codex catalog, then checks them against the pool before saving or dispatching. New local Codex profiles prefer GPT-6 Luna with Low effort when available. A pooled turn uses a temporary key scoped to its account, model and reasoning level. The selected workspace is carried as an opaque reference, and the service keeps the provider’s workspace ID internal. HexiGrid revokes the key after the turn. It expires within ten minutes if revocation fails. No pool key is saved on the profile. Check the provider’s usage reporting for billing and quota attribution.

Pool worker helpers are optional advanced tools. Worker jobs require narrowly scoped assignments and review of outputs. Account keys stay protected and must never enter a prompt, command argument, log or exported job artifact. Never launch duplicate pool engines or copy the account database to bypass its lock. Optional paid use requires the user's authorization; no paid pool is required for core HexiGrid workflows.
