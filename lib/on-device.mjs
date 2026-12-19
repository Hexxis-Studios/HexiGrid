const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{1,180}$/;
const PROVIDER_ID = /^[A-Za-z0-9-]{2,120}$/;
const DEVICE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{7,120}$/;

export const ON_DEVICE_PROVIDER_KIND = 'browser-webllm';
export const ON_DEVICE_PROVIDER_URL = 'browser://webllm';
const RETIRED_APP_MESSAGE = 'This app connection has been retired. Pair Link for Muse or iLands, or choose a supported model.';

function cleanText(value, fallback = '') {
  const text = String(value ?? '').trim();
  return text || fallback;
}

// Older workspaces stored an app connection as a browser model. Never pass its
// identifier to a local model engine, including when metadata has been dropped.
function modelIdOf(model) {
  return cleanText(typeof model === 'string' ? model : model?.id || model?.model_id);
}

export function isRetiredAppModel(model) {
  return model?.kind === 'android-app' || model?.androidApp === true || modelIdOf(model) === 'meta-ai-app';
}

function cleanModel(model) {
  if (isRetiredAppModel(model)) return null;
  if (typeof model === 'string') {
    const id = model.trim();
    return MODEL_ID.test(id) ? { id, label: id } : null;
  }
  if (!model || typeof model !== 'object') return null;
  const id = cleanText(model.id || model.model_id);
  if (!MODEL_ID.test(id)) return null;
  const vram = Number(model.vramRequiredMB ?? model.vram_required_MB);
  return {
    id,
    label: cleanText(model.label, id).slice(0, 240),
    vramRequiredMB: Number.isFinite(vram) && vram > 0 && vram < 100000 ? Math.round(vram * 100) / 100 : null,
    lowResource: model.lowResource === true || model.low_resource_required === true
  };
}

export function normalizeOnDeviceModels(models) {
  if (!Array.isArray(models) || !models.length) throw new Error('Choose at least one on-device model.');
  const unique = new Map();
  for (const item of models.slice(0, 100)) {
    const model = cleanModel(item);
    if (model) unique.set(model.id, model);
  }
  if (!unique.size) throw new Error('The selected on-device model list is not valid. Refresh the supported models and try again.');
  return [...unique.values()];
}

export function isOnDeviceProvider(provider) {
  return provider?.kind === ON_DEVICE_PROVIDER_KIND;
}

export function createOnDeviceProvider(input, { id, createdAt }) {
  const providerId = cleanText(id);
  if (!PROVIDER_ID.test(providerId)) throw new Error('The on-device connection ID is invalid.');
  if (Array.isArray(input?.models) && input.models.some(isRetiredAppModel)) throw new Error(RETIRED_APP_MESSAGE);
  const models = normalizeOnDeviceModels(input?.models);
  const deviceId = cleanText(input?.deviceId);
  return {
    id: providerId,
    name: cleanText(input?.name, 'On-device models').slice(0, 80),
    kind: ON_DEVICE_PROVIDER_KIND,
    baseUrl: ON_DEVICE_PROVIDER_URL,
    modelIds: models.map((model) => model.id),
    modelMeta: models,
    apiStyle: ON_DEVICE_PROVIDER_KIND,
    local: true,
    browser: true,
    enabled: true,
    capabilities: ['chat'],
    hasKey: false,
    deviceId: DEVICE_ID.test(deviceId) ? deviceId : '',
    createdAt: cleanText(createdAt).slice(0, 40),
    lastCheckedAt: cleanText(createdAt).slice(0, 40),
    lastError: ''
  };
}

export function sanitizeOnDeviceProvider(provider, { preserveRetired = false } = {}) {
  const records = provider?.modelMeta?.length ? provider.modelMeta : provider?.modelIds || [];
  // Keep a bounded copy of retired entries in storage only. Never expose them
  // to model discovery or trust arbitrary fields in an imported workspace.
  const retiredModels = new Map();
  for (const source of [provider?.modelIds, provider?.retiredModels, records]) {
    if (!Array.isArray(source)) continue;
    for (const record of source.slice(0, 100)) {
      const id = modelIdOf(record);
      if (!isRetiredAppModel(record) || !MODEL_ID.test(id)) continue;
      const packageName = record?.packageName;
      retiredModels.set(id, {
        id, label: cleanText(record?.label, id).slice(0, 240), kind: 'android-app',
        ...(typeof packageName === 'string' && packageName.length <= 255 && /^[a-z]\w*(?:\.[a-z]\w*)+$/.test(packageName) ? { packageName } : {})
      });
    }
  }
  const active = Array.isArray(records) ? records.slice(0, 100).filter(model => !retiredModels.has(modelIdOf(model))) : [];
  const retired = provider?.retired === true || (retiredModels.size > 0 && !active.length);
  const models = retired ? [] : normalizeOnDeviceModels(active);
  const id = cleanText(provider?.id);
  if (!PROVIDER_ID.test(id)) throw new Error('The on-device connection ID is invalid.');
  const createdAt = cleanText(provider?.createdAt).slice(0, 40);
  return {
    id,
    name: cleanText(provider?.name, 'On-device models').slice(0, 80),
    kind: ON_DEVICE_PROVIDER_KIND,
    baseUrl: ON_DEVICE_PROVIDER_URL,
    modelIds: models.map((model) => model.id),
    modelMeta: models,
    apiStyle: ON_DEVICE_PROVIDER_KIND,
    local: !retired,
    browser: true,
    enabled: !retired && provider?.enabled !== false,
    ...(retired ? { retired: true, invalid: true } : {}),
    ...(preserveRetired && retiredModels.size ? { retiredModels: [...retiredModels.values()] } : {}),
    capabilities: ['chat'],
    hasKey: false,
    deviceId: DEVICE_ID.test(String(provider?.deviceId || '')) ? provider.deviceId : '',
    createdAt,
    lastCheckedAt: cleanText(provider?.lastCheckedAt).slice(0, 40),
    lastError: retired ? RETIRED_APP_MESSAGE : cleanText(provider?.lastError).slice(0, 800)
  };
}

function retiredSelection(modelId, provider) {
  return provider.retired === true || isRetiredAppModel(modelId) ||
    provider.modelMeta?.some(model => modelIdOf(model) === modelId && isRetiredAppModel(model)) ||
    provider.retiredModels?.some(model => modelIdOf(model) === modelId);
}

export function isRetiredOnDeviceRoute(modelId, providers) {
  const match = /^provider:([^:]+):(.+)$/.exec(modelId);
  const provider = match && providers?.find(item => item.id === match[1]);
  return isOnDeviceProvider(provider) && Boolean(retiredSelection(match[2], provider));
}

export function isOnDeviceModel(modelId, provider) {
  return isOnDeviceProvider(provider) && typeof modelId === 'string' &&
    provider.modelIds?.includes(modelId) === true && !retiredSelection(modelId, provider);
}
