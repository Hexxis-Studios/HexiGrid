export const APPROVAL_PROFILES = Object.freeze({
  ask: {
    id: "ask",
    label: "Always ask",
    shortLabel: "Always ask",
    description: "Pause before every agent tool action, including reads outside the conversation."
  },
  review: {
    id: "review",
    label: "Review",
    shortLabel: "Review",
    description: "Allow routine work. Ask before high-risk actions."
  },
  full: {
    id: "full",
    label: "Full access",
    shortLabel: "Full access",
    description: "Skip approval prompts within existing permissions and the active chat mode."
  }
});

export const WORK_MODES = Object.freeze({
  converse: {
    id: "converse",
    label: "Converse",
    description: "Converse lets agents chat and use their own private memories with your permission. Other tools stay off.",
    capabilities: ["conversation"]
  },
  setup: {
    id: "setup",
    label: "Connect",
    description: "Set up accounts, models, plugins, and devices. Agent work remains paused.",
    capabilities: ["conversation", "read_local", "network_read", "write_workspace", "run_tools", "external_write"]
  },
  plan: {
    id: "plan",
    label: "Plan",
    description: "Inspect allowed information and produce a plan. No writes, execution, delegation, or external changes.",
    capabilities: ["conversation", "read_local", "network_read"]
  },
  goal: {
    id: "goal",
    label: "Goal",
    description: "Pursue a named outcome persistently, including parallel delegation when enabled.",
    capabilities: ["conversation", "read_local", "network_read", "write_workspace", "run_tools", "external_write", "spawn_subagents", "schedule"]
  },
  sketch: {
    id: "sketch",
    label: "Sketch",
    description: "Create drafts, simulations, mockups, and previews without changing connected services.",
    capabilities: ["conversation", "read_local", "network_read", "write_drafts", "generate_media"]
  },
  research: {
    id: "research",
    label: "Research",
    description: "Gather and compare information, preserve citations, and write local research notes only.",
    capabilities: ["conversation", "read_local", "network_read", "write_notes", "spawn_subagents"]
  },
  build: {
    id: "build",
    label: "Build",
    description: "Create and change local projects, run tools, and use approved integrations.",
    capabilities: ["conversation", "read_local", "network_read", "write_workspace", "run_tools", "external_write", "generate_media", "spawn_subagents", "self_modify", "schedule"]
  },
  watch: {
    id: "watch",
    label: "Watch",
    description: "Monitor approved sources or devices and notify on meaningful changes.",
    capabilities: ["conversation", "read_local", "network_read", "schedule", "notify", "spawn_subagents"]
  }
});

// These are private to the acting profile. They never grant workspace or connector access.
for (const mode of Object.values(WORK_MODES)) {
  mode.capabilities.push('read_own_memory');
  if (mode.id !== 'plan') mode.capabilities.push('write_own_memory');
}

export const RISK_LEVELS = Object.freeze(["none", "low", "medium", "high", "critical"]);

export function detectHumanVerificationChallenge(value = "") {
  return /(?:captcha|reCAPTCHA|hCaptcha|cloudflare turnstile|verify you(?:'re| are) human|prove you(?:'re| are) human|i am human|robot check|bot check)/i.test(String(value));
}

export function evaluatePolicy({ approvalPolicy, workMode, capability, risk = "medium", humanVerification = false, ownerAction = false, modeScoped = !ownerAction }) {
  const profile = typeof approvalPolicy === 'string' && Object.hasOwn(APPROVAL_PROFILES, approvalPolicy)
    ? APPROVAL_PROFILES[approvalPolicy] : APPROVAL_PROFILES.review;
  const mode = typeof workMode === 'string' && Object.hasOwn(WORK_MODES, workMode) ? WORK_MODES[workMode] : WORK_MODES.converse;
  const appliedMode = modeScoped ? mode.id : null;
  const normalizedRisk = RISK_LEVELS.includes(risk) ? risk : "medium";

  if (modeScoped ? !mode.capabilities.includes(capability) : !Object.values(WORK_MODES).some(item => item.capabilities.includes(capability))) {
    return {
      decision: "deny",
      reason: modeScoped ? `${mode.label} mode does not permit ${capability}.` : "Unknown action capability.",
      approvalPolicy: profile.id,
      workMode: appliedMode
    };
  }

  if (humanVerification === true || detectHumanVerificationChallenge(humanVerification)) {
    return {
      decision: "ask",
      reason: "A human-verification challenge is present. HexiGrid will not claim to be human, solve the challenge, or bypass it; ask the owner to take over.",
      approvalPolicy: profile.id,
      workMode: appliedMode
    };
  }

  if (capability === "conversation") {
    return { decision: "allow", reason: "Conversation does not invoke a tool action.", approvalPolicy: profile.id, workMode: appliedMode };
  }

  if (profile.id === "ask") {
    return { decision: "ask", reason: "Ask for approval is active.", approvalPolicy: profile.id, workMode: appliedMode };
  }

  if (profile.id === "review" && ["high", "critical"].includes(normalizedRisk)) {
    return { decision: "ask", reason: `The action was classified ${normalizedRisk} risk.`, approvalPolicy: profile.id, workMode: appliedMode };
  }

  return {
    decision: "allow",
    reason: profile.id === "full" ? "The current approval profile skips prompts within existing grants." : "The action passed local risk review.",
    approvalPolicy: profile.id,
    workMode: appliedMode
  };
}

export function publicPolicyCatalog() {
  return {
    approvalProfiles: Object.values(APPROVAL_PROFILES),
    workModes: Object.values(WORK_MODES).map((mode) => ({ ...mode, capabilities: [...mode.capabilities] })),
    riskLevels: [...RISK_LEVELS]
  };
}
