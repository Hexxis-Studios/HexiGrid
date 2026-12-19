import { createOAuthSessions } from './oauth-sessions.mjs';
import { createDeviceSignIn } from './device-oauth.mjs';
import { providerReasoningMetadata } from './provider-reasoning.mjs';

export const HF_API = 'https://router.huggingface.co/v1';
export const HF_OAUTH_STYLE = 'huggingface-oauth';
export const HF_CLIENT_CONFIG = 'huggingface-oauth-client.json';
const origin = 'https://huggingface.co';
const scope = 'openid profile inference-api';
const repositoryId = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export function registeredHuggingFaceClientId(config) {
  const value = config?.clientId;
  return typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value) ? value : '';
}

function request(fetcher, url, { token, fields, json } = {}) {
  return fetcher(url, { method: fields || json ? 'POST' : 'GET', redirect: 'error', credentials: 'omit', cache: 'no-store',
    signal: AbortSignal.timeout(15_000), headers: { accept: 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(fields ? { 'content-type': 'application/x-www-form-urlencoded' } : json ? { 'content-type': 'application/json' } : {}) },
    ...(fields ? { body: new URLSearchParams(fields).toString() } : json ? { body: JSON.stringify(json) } : {}) });
}

function sessionFrom(tokens, previous) {
  const expiry = Number(tokens.expires_in);
  if (typeof tokens.access_token !== 'string' || !tokens.access_token || String(tokens.token_type || '').toLowerCase() !== 'bearer' || !Number.isFinite(expiry) || expiry <= 0) {
    throw new Error('Hugging Face did not return a valid authorization.');
  }
  if (typeof tokens.scope === 'string' && !tokens.scope.split(/\s+/).includes('inference-api')) throw new Error('Hugging Face did not grant access to Inference Providers.');
  const refreshToken = typeof tokens.refresh_token === 'string' && tokens.refresh_token ? tokens.refresh_token : previous.refreshToken;
  return { ...previous, accessToken: tokens.access_token, refreshToken, expiresAt: Date.now() + expiry * 1000 };
}

export function createHuggingFaceSessions({ read, write, remove, fetcher = fetch }) {
  return createOAuthSessions({ read, write, remove, label: 'Hugging Face', refresh: async (session, { force = false } = {}) => {
    if (!force && session.expiresAt > Date.now() + 60_000) return session;
    if (!session.refreshToken || !registeredHuggingFaceClientId(session)) throw new Error('Reconnect this Hugging Face account.');
    const response = await request(fetcher, `${origin}/oauth/token`, { fields: { client_id: session.clientId, grant_type: 'refresh_token', refresh_token: session.refreshToken } });
    if (!response.ok) throw new Error(response.status === 401 || response.status === 400 ? 'Reconnect this Hugging Face account.' : `Hugging Face returned HTTP ${response.status} while renewing its session.`);
    return sessionFrom(await response.json(), session);
  }, revoke: async session => (await request(fetcher, `${origin}/api/credentials/revoke`, { json: { credentials: [session.refreshToken || session.accessToken] } })).ok });
}

export async function huggingFaceModels(token, fetcher = fetch, savedModelIds = []) {
  const response = await request(fetcher, `${HF_API}/models`, { token });
  if (!response.ok) throw new Error(`Hugging Face model discovery returned HTTP ${response.status}.`);
  const { data } = await response.json();
  const models = new Map();
  const rates = [];
  const saved = new Set(savedModelIds);
  let completeRates = true;
  for (const row of Array.isArray(data) ? data : []) {
    if (typeof row?.id !== 'string' || row.id.length > 200 || !repositoryId.test(row.id) || !row.architecture?.output_modalities?.includes('text')) continue;
    const live = Array.isArray(row.providers) ? row.providers.filter(item => item?.status === 'live') : [];
    if (!live.length) continue;
    const reasoning = providerReasoningMetadata(row.reasoning?.supported_efforts, row.reasoning?.default_effort);
    const supportsEffort = item => Array.isArray(item.supported_parameters) && item.supported_parameters.some(parameter => ['reasoning', 'reasoning_effort'].includes(parameter));
    const routerSupportsEffort = live.every(supportsEffort);
    models.set(row.id, { id: row.id, label: row.id, ...(routerSupportsEffort ? reasoning : {}) });
    let controlledRoute;
    for (const item of live) {
      if (typeof item.provider !== 'string' || !/^[a-z0-9-]{1,38}$/.test(item.provider)) { completeRates = false; continue; }
      const route = { id: `${row.id}:${item.provider}`, label: `${row.id} · ${item.provider}`, ...(supportsEffort(item) ? reasoning : {}) };
      const { input, output } = item.pricing || {};
      if ([input, output].every(rate => Number.isFinite(rate) && rate >= 0)) {
        route.pricing = { inputUsdPerMillion: input, outputUsdPerMillion: output };
        rates.push(route);
      } else completeRates = false;
      if (saved.has(route.id)) models.set(route.id, route);
      if (!routerSupportsEffort && route.supportedReasoningEfforts) {
        const total = input + output;
        const best = controlledRoute?.pricing;
        if (!controlledRoute || (route.pricing && (!best || total < best.inputUsdPerMillion + best.outputUsdPerMillion))) controlledRoute = route;
      }
    }
    if (controlledRoute) models.set(controlledRoute.id, controlledRoute);
  }
  if (!models.size) throw new Error('Hugging Face did not list active chat models.');
  if (completeRates && rates.length) {
    const combinedRate = ({ pricing }) => pricing.inputUsdPerMillion + pricing.outputUsdPerMillion;
    const cheapest = rates.reduce((best, route) => combinedRate(route) < combinedRate(best) ? route : best);
    models.set(cheapest.id, { ...cheapest, lowestCost: true, lowestCostBasis: 'combined' });
  }
  return [...models.values()].sort((a, b) => Number(Boolean(b.lowestCost)) - Number(Boolean(a.lowestCost))).slice(0, 300);
}

export function huggingFaceModelMetadata(records, ids) {
  const available = new Set(ids);
  return (Array.isArray(records) ? records : []).filter(row => available.has(row?.id)).slice(0, 300).map(row => {
    const { inputUsdPerMillion, outputUsdPerMillion } = row.pricing || {};
    const priced = [inputUsdPerMillion, outputUsdPerMillion].every(value => Number.isFinite(value) && value >= 0);
    return { id: row.id, label: typeof row.label === 'string' ? row.label.slice(0, 240) : row.id,
      ...providerReasoningMetadata(row.supportedReasoningEfforts, row.defaultReasoningEffort),
      ...(priced ? { pricing: { inputUsdPerMillion, outputUsdPerMillion }, ...(row.lowestCost === true ? { lowestCost: true, lowestCostBasis: 'combined' } : {}) } : {}) };
  });
}

export function createHuggingFaceSignIn(fetcher = fetch, savedModels = () => []) {
  return createDeviceSignIn({ name: 'Hugging Face', verificationOrigin: origin,
    requestCode: clientId => {
      if (!registeredHuggingFaceClientId({ clientId })) throw new Error('Configure the HexiGrid Hugging Face OAuth client first.');
      return request(fetcher, `${origin}/oauth/device`, { fields: { client_id: clientId, scope } });
    },
    requestToken: (clientId, fields) => request(fetcher, `${origin}/oauth/token`, { fields: { client_id: clientId, ...fields } }),
    authorize: async (tokens, clientId, providerId) => {
      const session = sessionFrom(tokens, { clientId });
      const identity = await request(fetcher, `${origin}/oauth/userinfo`, { token: session.accessToken });
      const user = identity.ok ? await identity.json() : null;
      if (typeof user?.sub !== 'string' || !user.sub || user.sub.length > 256) throw new Error('Hugging Face could not verify the signed-in account.');
      const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`huggingface:${user.sub}`));
      const id = `provider-hf-${Array.from(new Uint8Array(bytes).subarray(0, 16), byte => byte.toString(16).padStart(2, '0')).join('')}`;
      if (providerId && providerId !== id) throw new Error('Choose the same Hugging Face account to reconnect.');
      const name = typeof user.preferred_username === 'string' && /^[A-Za-z0-9_.-]{1,65}$/.test(user.preferred_username)
        ? `@${user.preferred_username}` : 'Hugging Face account';
      const modelMeta = await huggingFaceModels(session.accessToken, fetcher, savedModels(id));
      const checkedAt = new Date().toISOString();
      return { provider: { id, name, apiStyle: HF_OAUTH_STYLE, baseUrl: HF_API, modelIds: modelMeta.map(model => model.id), modelMeta,
        capabilities: ['chat'], local: false, enabled: true, createdAt: checkedAt, lastCheckedAt: checkedAt, lastError: '' }, credential: { ...session, subject: user.sub } };
    } });
}
