# Trust, modes, and approvals

## Set a default once

Open **Configure → Workspace permissions → Workspace default access**. Each agent follows this setting until you choose a different level under **Agents → Agent profiles → Edit profile → Agent access**. Choosing **Workspace default** there makes the agent follow the workspace again.

In **Agents → Chat**, the menu beside **+** can override access for one conversation. Use **Follow defaults** to remove that override. **Per agent** means members have different defaults. Open the menu to see which level each one uses.

Open **+ → Chat mode** to choose what agents can do in this conversation. New chats start in Converse. Choose Build for project edits and general tool use. Changing the mode in one chat leaves other chats and independent tasks alone. The agent still needs permission for the specific action, connector, plugin and device.

## Approval levels

### Always ask

Pause for permission before each tool action, including a read outside the conversation. Ordinary conversation continues.

### Review

Routine work can proceed. High-risk and critical actions require approval. For example, if a paired agent requests a worker, the host shows the model and request. Choose **Allow once** or **Decline**. A pending worker request expires in five minutes.

### Full access

Skip per-action prompts within the permissions already granted. A Plan chat still allows only reading and planning. The operating system controls administrator access.

## Background tasks

A task follows its agent’s approval level. A delivery chat can show the result and the same approval request as Tasks. **Allow once** permits one action. **Allow for this task** keeps the permission with the task. Other tasks and chats keep their own permissions.

## Work modes

- **Converse** allows conversation. With the relevant permissions, each agent can search or save its own private memories. Other tools stay off.
- Connect: set up models, accounts, devices, and tools while agent work remains paused.
- Plan: read and plan only; no writes, execution, delegation, schedules, purchases, or external changes.
- Goal: pursue a named outcome, checkpoint progress, and delegate within the goal budget.
- Sketch: create local drafts, previews, mockups, and simulations; no connected-service mutations.
- Research: browse/read and create local research notes with provenance.
- Build: change local workspaces and use approved integrations.
- Watch: monitor approved sources and notify on meaningful changes.

The current mode catalog is intentionally fixed so each mode has a clear, testable permission ceiling. Connector-specific grants remain separate from the mode and are intersected at execution time.

## Subagents

Subagents inherit the parent goal, mode ceiling, approval profile ceiling, budget, and connector scopes. A child may be more restricted but never broader than its parent. Parallel writes to the same resource require leases or serialization. The owner can inspect, interrupt, or stop every child from the task graph.

## Non-negotiable controls

- Global pause and per-agent stop.
- Spend limits use prepaid/virtual cards or connector-enforced envelopes, never raw banking credentials in prompts.
- Robot/device motion requires device-specific limits and an emergency stop outside the model path.
- Human-verification challenges are a hard handoff: HexiGrid never claims to be human, ticks an “I am human” box, solves a CAPTCHA, or bypasses a bot/security check. The agent pauses and asks the owner to take over.
- Permanent permission promotion always requires the owner, even when an agent recommends it.
