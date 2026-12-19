function providerConnectionLabel(provider, providers = state.data?.providers || []) {
  const label = providerAccountLabel(provider);
  const identicalLabel = providers.some(other => other.id !== provider.id && other.apiStyle === provider.apiStyle && providerAccountLabel(other) === label);
  return identicalLabel ? `${label} · ${provider.id.slice(-8)}` : label;
}
function chatGPTAccountPlan(provider) {
  if (provider.apiStyle !== 'chatgpt-plan') return { name: '', reportedAt: null };
  const reportedAt = Date.parse(provider.chatGPTPlanReportedAt || '');
  if (typeof provider.chatGPTReportedPlan === 'string' && provider.chatGPTReportedPlan && Number.isFinite(reportedAt)) return { name: provider.chatGPTReportedPlan, reportedAt };
  if (provider.chatGPTPlanAtSignIn) return { name: provider.chatGPTPlanAtSignIn, reportedAt: null };
  return { name: provider.chatGPTPlanLabel || '', reportedAt: null, manual: Boolean(provider.chatGPTPlanLabel) };
}
function providerAccountLabel(provider) {
  const { name } = chatGPTAccountPlan(provider);
  const plan = name.replace(/[-_]/g, ' ').replace(/^./, letter => letter.toUpperCase());
  return plan ? `${provider.name} · ${plan}` : provider.name;
}
// Roster rows consult the same catalog for status, account and model labels.
// Share it only for one synchronous render. A save can mutate providers in place.
let renderingCatalog;
function withModelCatalog(render) {
  if (renderingCatalog) return render();
  renderingCatalog = {};
  try { return render(); }
  finally { renderingCatalog = undefined; }
}
function availableModels() {
  if (renderingCatalog?.models) return renderingCatalog.models;
  const providers = (state.data?.providers || []).filter(provider =>
    provider.enabled && !provider.retired && !provider.androidApp && provider.kind !== 'android-app' &&
    (!provider.capabilities || provider.capabilities.includes('chat')) && providerCanAnswer(provider));
  const connectedModels = providers.flatMap(provider => {
    const providerName = providerConnectionLabel(provider);
    const browser = provider.kind === 'browser-webllm';
    const name = browser ? 'This device' : providerName;
    return provider.modelIds.filter(model => !globalThis.HexiGridCreationRoutes?.mediaOnly(provider,model)).map(model => {
      const modelMeta = provider.modelMeta?.find(item => (item.id || item.model_id) === model) || null;
      const planIncluded = window.HexiGridModelCostPolicy.isChatGPTFreePlan(provider);
      return { id: `provider:${provider.id}:${model}`, label: `${name} / ${modelMeta?.label || model}`, modelName: modelMeta?.label || model, free: Boolean(provider.local) || planIncluded, planIncluded, planAccess: window.HexiGridModelCostPolicy.isChatGPTPlan(provider),
        provider: providerName, providerId: provider.id, remoteModel: model, browser, lowestCost: modelMeta?.lowestCost === true,
        supportedReasoningEfforts: modelMeta?.supportedReasoningEfforts, defaultReasoningEffort: modelMeta?.defaultReasoningEffort,
        cloud: !provider.local, local: provider.local, modelMeta };
    });
  });
  const harnessModels = (state.data?.modelCatalog || []).map(model => model.harnessId === 'opencode'
    ? { ...model, label: /^OpenCode\b/i.test(model.label) ? model.label : `OpenCode · ${model.label}` }
    : model);
  // Older workspaces can still contain the app route as a browser model, even without metadata.
  const models = [...harnessModels, ...connectedModels].filter(model => {
    if (model.retired || model.androidApp || model.kind === 'android-app') return false;
    if (model.modelMeta?.androidApp || model.modelMeta?.kind === 'android-app') return false;
    return !model.browser || !/(?:^|:)meta-ai-app$/.test(String(model.remoteModel || model.id).trim());
  });
  if (renderingCatalog) renderingCatalog.models = models;
  return models;
}
function modelInfo(modelId) { return availableModels().find((model) => model.id === modelId); }
function modelAllowedByPreference(model) { return window.HexiGridModelCostPolicy.modelAllowed(state.data.settings.modelPolicy, model); }
function modelCostLabel(meta) {
  const reference = meta?.planCreditReference;
  if (Number.isFinite(reference?.multiplier)) {
    const ratio = Number(reference.multiplier.toFixed(2));
    return `${ratio}× credit ref.${meta.lowestCost ? ' · lowest reference rate' : ''}`;
  }
  if (!meta?.lowestCost) return '';
  return meta.lowestCostBasis === 'combined' ? 'lowest combined text rate' : 'lowest standard rates';
}
function modelOptions(selected, choices = availableModels()) {
  const groups = new Map();
  for (const model of choices) {
    const group = model.harnessId === 'codex' ? 'Codex CLI'
      : model.harnessId === 'opencode' ? model.provider === 'opencode'
        ? (model.free ? 'OpenCode Console · Free' : 'OpenCode Console · Metered')
        : `OpenCode · ${model.provider || 'Other connected providers'}` : model.provider || 'Connected models';
    const options = groups.get(group) || [];
    const cost = modelCostLabel(model.modelMeta);
    const availability = !modelAllowedByPreference(model) ? (model.planAccess ? ' · requires Free + connected plans' : ' · blocked by model settings')
      : model.planIncluded ? ' · included in Free plan' : model.free ? ' · no cost' : model.planAccess ? ' · account plan' : '';
    options.push(`<option value="${escapeHtml(model.id)}" ${model.id === selected ? "selected" : ""} ${modelAllowedByPreference(model) ? '' : 'disabled'}>${escapeHtml(model.modelName || model.label)}${availability}${cost && !model.planIncluded ? ` · ${cost}` : ''}</option>`);
    groups.set(group, options);
  }
  return [...groups].map(([label, options]) => `<optgroup label="${escapeHtml(label)}">${options.join('')}</optgroup>`).join("") || '<option value="">No model connected</option>';
}

function fallbackModelOptions(selected = '', { primary } = {}) {
  const choices = availableModels().filter(model => !model.browser && model.id !== primary);
  const options = [];
  if (primary !== undefined) {
    const workspace = state.data.settings.fallbackModel;
    const backup = choices.find(model => model.id === workspace);
    const inherited = !workspace ? 'Off' : workspace === primary ? 'Same as response model'
      : !backup ? 'Unavailable' : !modelAllowedByPreference(backup) ? 'Blocked by model settings' : backup.label;
    options.push(`<option value="">Use workspace default · ${escapeHtml(inherited)}</option>`);
    options.push(`<option value="off" ${selected === 'off' ? 'selected' : ''}>Off for this agent</option>`);
  } else {
    options.push('<option value="">Off</option>');
  }
  if (selected && selected !== 'off' && !choices.some(model => model.id === selected)) {
    const reason = selected === primary ? 'same as response model' : 'unavailable';
    options.push(`<option value="${escapeHtml(selected)}" selected disabled>Saved backup · ${reason}</option>`);
  }
  if (choices.length) options.push(modelOptions(selected, choices));
  return options.join('');
}
