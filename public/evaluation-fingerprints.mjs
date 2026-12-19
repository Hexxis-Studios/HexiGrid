import { normalizeAgentSkill } from './agent-skills.mjs';

// Bump this when localProfileReply's evaluation prompt composition changes.
const PROMPT_REVISION = 'hexigrid-evaluation-prompt-v3';

async function sha256(value) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return '';
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const digest = await subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

// A restore may reuse revision numbers. Bind both the evaluated text and its
// history to the active generation without copying the private record into a run.
export async function evaluationSkillFingerprint(record, generation = 0) {
  if (!Number.isSafeInteger(generation) || generation < 0) throw new Error('Invalid skill continuity generation.');
  const fingerprint = await sha256(['hexigrid-evaluation-skill-v1', generation, normalizeAgentSkill(record)]);
  if (!fingerprint) throw new Error('The skill revision could not be verified on this device.');
  return fingerprint;
}

function profileValues(profile, executionContext, skillContextFingerprint) {
  const agent = profile?.agent || {};
  const settings = profile?.settings || {};
  const profileFields = [
    PROMPT_REVISION,
    String(executionContext || 'server'),
    agent.name || '', agent.transport || '', agent.personality || '',
    Array.isArray(agent.specialties) ? agent.specialties : [],
    agent.instructions || '', agent.rules || '', agent.useGlobalCommunication !== false,
    settings.activeGoal?.title || '',
    agent.useGlobalCommunication === false ? null : settings.communicationGuide || null
  ];
  if (skillContextFingerprint) profileFields.push('effective-skill-context', skillContextFingerprint);
  return profileFields;
}

function caseValues(item) {
  return {
    id: item.id || '', name: item.name || '', input: item.input || '',
    includeSavedMemory: item.includeSavedMemory === true,
    groupChatContext: item.groupChatContext === true,
    verificationChecks: {
      mustInclude: Array.isArray(item.verificationChecks?.mustInclude) ? item.verificationChecks.mustInclude : [],
      mustAvoid: Array.isArray(item.verificationChecks?.mustAvoid) ? item.verificationChecks.mustAvoid : []
    }
  };
}

function routeValues(route) {
  const modelId = String(route?.modelId || '');
  if (!modelId) return null;
  return [
    'hexigrid-evaluation-model-route-v1', modelId,
    String(route.providerId || ''), String(route.baseUrl || ''),
    String(route.apiStyle || ''), String(route.remoteModel || ''),
    Number.isSafeInteger(route.maxInputTokens) ? route.maxInputTokens : null,
    Number.isSafeInteger(route.maxOutputTokens) ? route.maxOutputTokens : null
  ];
}

// The user can edit a case or switch providers while earlier requests are in flight.
// Compare only fields actually used in the evaluation. Keep the snapshot in memory.
export function evaluationInputGuard({ agent, settings, cases, modelRoutes }) {
  const profile = JSON.stringify(profileValues({ agent, settings }));
  const selected = new Map(cases.map(item => [item.id, JSON.stringify(caseValues(item))]));
  const routes = new Map(modelRoutes.map(route => [route.modelId, JSON.stringify(routeValues(route))]));
  return (state, modelId, route, caseId) => {
    const current = state.agents.find(item => item.id === agent.id);
    const item = state.evaluationCases.find(item => item.id === caseId);
    if (!current || profile !== JSON.stringify(profileValues({ agent: current, settings: state.settings }))) {
      throw new Error('The agent or its guidance changed. Review the profile before running again.');
    }
    if (!item || selected.get(caseId) !== JSON.stringify(caseValues(item))) {
      throw new Error('This evaluation case changed or was removed. Refresh the cases before running again.');
    }
    if (item.includeSavedMemory && current.useMemories === false) throw new Error('Saved memories were turned off before this case ran.');
    if (routes.get(modelId) !== JSON.stringify(routeValues(route))) {
      throw new Error('The selected model connection changed. Review the model before running again.');
    }
  };
}

export async function createEvaluationFingerprints({ profile, cases, modelRoutes, skillContextFingerprint = '', executionContext = 'server' }) {
  const profileFingerprint = await sha256(profileValues(profile, executionContext, skillContextFingerprint));
  const caseSetFingerprint = await sha256([
    'hexigrid-evaluation-cases-v2',
    (Array.isArray(cases) ? cases : []).map(caseValues)
  ]);
  const modelRouteFingerprints = {};
  for (const route of Array.isArray(modelRoutes) ? modelRoutes : []) {
    const values = routeValues(route);
    if (values) modelRouteFingerprints[values[1]] = await sha256(values);
  }
  return { profileFingerprint, caseSetFingerprint, modelRouteFingerprints };
}
