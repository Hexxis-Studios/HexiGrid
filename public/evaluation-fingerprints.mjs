// Bump this when localProfileReply's evaluation prompt composition changes.
const PROMPT_REVISION = 'hexigrid-evaluation-prompt-v3';

async function sha256(value) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return '';
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const digest = await subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function createEvaluationFingerprints({ profile, cases, modelRoutes, skillContextFingerprint = '', executionContext = 'server' }) {
  const agent = profile?.agent || {};
  const settings = profile?.settings || {};
  const profileFields = [
    PROMPT_REVISION,
    String(executionContext || 'server'),
    agent.name || '', agent.transport || '', agent.personality || '',
    Array.isArray(agent.specialties) ? agent.specialties : [],
    agent.instructions || '', agent.rules || '', agent.useGlobalCommunication !== false,
    settings.workMode || '', settings.activeGoal?.title || '',
    agent.useGlobalCommunication === false ? null : settings.communicationGuide || null
  ];
  if (skillContextFingerprint) profileFields.push('effective-skill-context', skillContextFingerprint);
  const profileFingerprint = await sha256(profileFields);
  const caseSetFingerprint = await sha256([
    'hexigrid-evaluation-cases-v2',
    (Array.isArray(cases) ? cases : []).map(item => ({
      id: item.id || '', name: item.name || '', input: item.input || '',
      includeSavedMemory: item.includeSavedMemory === true,
      groupChatContext: item.groupChatContext === true,
      verificationChecks: {
        mustInclude: Array.isArray(item.verificationChecks?.mustInclude) ? item.verificationChecks.mustInclude : [],
        mustAvoid: Array.isArray(item.verificationChecks?.mustAvoid) ? item.verificationChecks.mustAvoid : []
      }
    }))
  ]);
  const modelRouteFingerprints = {};
  for (const route of Array.isArray(modelRoutes) ? modelRoutes : []) {
    const modelId = String(route?.modelId || '');
    if (!modelId) continue;
    modelRouteFingerprints[modelId] = await sha256([
      'hexigrid-evaluation-model-route-v1', modelId,
      String(route.providerId || ''), String(route.baseUrl || ''),
      String(route.apiStyle || ''), String(route.remoteModel || ''),
      Number.isSafeInteger(route.maxInputTokens) ? route.maxInputTokens : null,
      Number.isSafeInteger(route.maxOutputTokens) ? route.maxOutputTokens : null
    ]);
  }
  return { profileFingerprint, caseSetFingerprint, modelRouteFingerprints };
}
