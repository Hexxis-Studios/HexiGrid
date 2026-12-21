function readJsonObject(lines, start) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  const parts = [];
  for (let index = start; index < lines.length; index += 1) {
    const line = lines[index];
    parts.push(line);
    for (const character of line) {
      if (escaped) { escaped = false; continue; }
      if (character === '\\' && inString) { escaped = true; continue; }
      if (character === '"') { inString = !inString; continue; }
      if (!inString && character === '{') depth += 1;
      if (!inString && character === '}') depth -= 1;
    }
    if (depth === 0) return { value: JSON.parse(parts.join('\n')), end: index };
  }
  throw new Error('OpenCode returned incomplete model metadata.');
}

export function parseOpenCodeModels(output) {
  const lines = String(output || '').split(/\r?\n/);
  const models = [];
  for (let index = 0; index < lines.length; index += 1) {
    const id = lines[index].trim();
    if (!/^[a-z0-9._-]+\/[a-z0-9._:+/@-]+$/i.test(id) || lines[index + 1]?.trim() !== '{') continue;
    try {
      const parsed = readJsonObject(lines, index + 1);
      const metadata = parsed.value;
      index = parsed.end;
      if (metadata.enabled === false || (metadata.type && metadata.type !== 'chat')) continue;
      const inputCost = metadata.cost?.input;
      const outputCost = metadata.cost?.output;
      // Missing/coerced prices must never authorize the free-only route.
      const costKnown = typeof inputCost === 'number' && Number.isFinite(inputCost) && inputCost >= 0
        && typeof outputCost === 'number' && Number.isFinite(outputCost) && outputCost >= 0;
      models.push({
        id,
        label: String(metadata.name || metadata.id || id.split('/').pop()).slice(0, 160),
        provider: String(metadata.providerID || id.split('/')[0]).slice(0, 80),
        free: costKnown && inputCost === 0 && outputCost === 0 &&
          (metadata.cost?.cache_read ?? 0) === 0 && (metadata.cost?.cache_write ?? 0) === 0 &&
          (metadata.cost?.cache?.read ?? 0) === 0 && (metadata.cost?.cache?.write ?? 0) === 0,
        pricing: costKnown ? { input: inputCost, output: outputCost } : null,
        context: Number.isSafeInteger(metadata.limit?.context) ? metadata.limit.context : null,
        capabilities: {
          reasoning: metadata.capabilities?.reasoning === true,
          tools: metadata.capabilities?.toolcall === true,
          images: metadata.capabilities?.input?.image === true
        },
        status: metadata.status === 'deprecated' ? 'deprecated' : 'available'
      });
    } catch { /* Ignore one malformed catalog entry without inventing a replacement. */ }
  }
  return [...new Map(models.map((model) => [model.id, model])).values()];
}
import { withOpenCodeServer } from './opencode-auth-service.mjs';

export function parseOpenCodeV2Models(payload) {
  const models = (Array.isArray(payload?.data) ? payload.data : []).flatMap(model => {
    const id = `${model?.providerID || ''}/${model?.id || ''}`;
    if (!/^[a-z0-9._-]+\/[a-z0-9._:+/@-]+$/i.test(id) || model.type !== 'chat' || model.enabled === false) return [];
    const prices = Array.isArray(model.cost) ? model.cost : [];
    const costs = price => [price?.input, price?.output].every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0);
    const pricing = costs(prices[0]) ? { input: prices[0].input, output: prices[0].output } : null;
    const free = prices.length > 0 && prices.every(price => costs(price) && price.input === 0 && price.output === 0 &&
      (price.cache?.read ?? 0) === 0 && (price.cache?.write ?? 0) === 0);
    return [{ id, label: String(model.name || model.id).slice(0, 160), provider: model.providerID, free, pricing,
      context: Number.isSafeInteger(model.limit?.context) ? model.limit.context : null,
      capabilities: { reasoning: Boolean(model.compatibility?.reasoningField),
        tools: model.capabilities?.tools === true, images: model.capabilities?.input?.includes?.('image') === true },
      status: model.status === 'deprecated' ? 'deprecated' : 'available' }];
  });
  return [...new Map(models.map(model => [model.id, model])).values()];
}

export async function discoverOpenCodeV2Models(options) {
  return withOpenCodeServer(options, async service => parseOpenCodeV2Models(await service.modelCatalog()));
}
