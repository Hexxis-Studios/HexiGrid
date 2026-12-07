const levels = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];

export const isProviderReasoningEffort = value => levels.includes(value);

export function providerReasoningMetadata(choices, defaultEffort) {
  const reported = new Set(Array.isArray(choices) ? choices : []);
  const supportedReasoningEfforts = levels.filter(effort => reported.has(effort));
  if (!supportedReasoningEfforts.length) return {};
  return { supportedReasoningEfforts, ...(supportedReasoningEfforts.includes(defaultEffort) ? { defaultReasoningEffort: defaultEffort } : {}) };
}

export function isProviderReasoningRoute(provider) {
  return (provider?.apiStyle === 'grok-oauth' && provider.baseUrl === 'https://api.x.ai/v1') ||
    (provider?.apiStyle === 'huggingface-oauth' && provider.baseUrl === 'https://router.huggingface.co/v1');
}

export function providerReasoningForModel(provider, model) {
  if (!isProviderReasoningRoute(provider)) return {};
  const metadata = provider.modelMeta?.find(item => item.id === model);
  return providerReasoningMetadata(metadata?.supportedReasoningEfforts, metadata?.defaultReasoningEffort);
}

export function providerReasoningFields(provider, model, effort) {
  if (!effort || !isProviderReasoningRoute(provider)) return {};
  if (!providerReasoningForModel(provider, model).supportedReasoningEfforts?.includes(effort)) {
    throw new Error('This model no longer lists the saved thinking level. Choose an available level in the agent profile.');
  }
  return provider.apiStyle === 'grok-oauth' ? { reasoning: { effort } } : { reasoning_effort: effort };
}
