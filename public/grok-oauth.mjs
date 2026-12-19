import { createOAuthSessions } from './oauth-sessions.mjs';
import { createDeviceSignIn } from './device-oauth.mjs';
import { providerReasoningMetadata } from './provider-reasoning.mjs';

export const GROK_OAUTH_STYLE = 'grok-oauth';
export const GROK_API = 'https://api.x.ai/v1';

export function grokRateLimitError(status, body) {
  if (status !== 429) return null;
  const message = typeof body?.error === 'string' ? body.error : body?.error?.message;
  if (typeof message === 'string' && /Requests per Minute \(actual\/limit\):\s*\d+\s*\/\s*0\b/i.test(message)) {
    return Object.assign(new Error('Grok reports a limit of 0 requests per minute for this account and model. Choose a model or account with available usage.'), { code: 'PROVIDER_MODEL_NO_QUOTA' });
  }
  return Object.assign(new Error('Grok is rate-limiting this account and model. Try again when its limit resets.'), { code: 'PROVIDER_RATE_LIMITED' });
}

const issuer = 'https://auth.x.ai/oauth2';
// Public device client used by xAI's existing cross-platform device flow.
const clientId = 'b1a00492-073a-47ea-816f-4c329264a828';
const scope = 'openid profile email offline_access grok-cli:access api:access';

function request(fetcher, url, { fields, token, timeout = 15_000 } = {}) {
  return fetcher(url, { method: fields ? 'POST' : 'GET', credentials: 'omit', redirect: 'error', cache: 'no-store',
    signal: AbortSignal.timeout(timeout), headers: { accept: 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(fields ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
    ...(fields ? { body: new URLSearchParams({ client_id: clientId, ...fields }).toString() } : {}) });
}

function sessionFrom(tokens, previous = {}) {
  const expiry = Number(tokens.expires_in);
  const refreshToken = tokens.refresh_token || previous.refreshToken;
  if (typeof tokens.access_token !== 'string' || !tokens.access_token || typeof refreshToken !== 'string' || !refreshToken ||
      String(tokens.token_type || '').toLowerCase() !== 'bearer' || !Number.isFinite(expiry) || expiry <= 0) {
    throw new Error('Grok did not return a renewable authorization.');
  }
  return { ...previous, clientId, accessToken: tokens.access_token, refreshToken, expiresAt: Date.now() + expiry * 1000 };
}

export function createGrokSessions({ read, write, remove, fetcher = fetch }) {
  return createOAuthSessions({ read, write, remove, label: 'Grok', refresh: async (session, { force = false } = {}) => {
    if (!force && session.expiresAt > Date.now() + 60_000) return session;
    const response = await request(fetcher, `${issuer}/token`, { fields: { grant_type: 'refresh_token', refresh_token: session.refreshToken } });
    if (!response.ok) throw new Error(response.status === 401 || response.status === 400 ? 'Reconnect this Grok account.' : `Grok returned HTTP ${response.status} while renewing its session.`);
    return sessionFrom(await response.json(), session);
  }, revoke: async session => (await request(fetcher, `${issuer}/revoke`, { fields: { token: session.refreshToken, token_type_hint: 'refresh_token' } })).ok });
}

async function verifiedAccount(fetcher, session) {
  const identity = await request(fetcher, `${issuer}/userinfo`, { token: session.accessToken });
  const account = identity.ok ? await identity.json() : null;
  if (typeof account?.sub !== 'string' || !account.sub || account.sub.length > 512) throw new Error('Grok could not verify the signed-in account.');
  const fingerprint = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`grok:${account.sub}`));
  const id = `provider-${Array.from(new Uint8Array(fingerprint).subarray(0, 16), byte => byte.toString(16).padStart(2, '0')).join('')}`;
  const name = typeof account.email === 'string' && account.email.trim() ? account.email.trim().slice(0, 80) : 'Grok account';
  return { id, name, subject: account.sub };
}

export async function grokModels(token, fetcher = fetch) {
  const response = await request(fetcher, `${GROK_API}/models`, { token });
  if (!response.ok) throw new Error(response.status === 403 ? 'This Grok account did not grant model access.' : `Grok model discovery returned HTTP ${response.status}.`);
  const { data } = await response.json();
  const models = (Array.isArray(data) ? data : []).filter(entry => typeof entry?.id === 'string' && /^grok-[a-z0-9.-]{1,100}$/i.test(entry.id) &&
    !/(?:^|-)(?:imagine|image|video|audio|voice|tts|stt|embed|embedding)(?:-|$)/i.test(entry.id));
  const catalog = [...new Map(models.map(model => [model.id, { id: model.id, label: model.id,
    ...providerReasoningMetadata(model.capabilities?.reasoning_effort, model.capabilities?.default_reasoning_effort) }])).values()].slice(0, 200);
  if (!catalog.length) throw new Error('Grok did not list chat models for this account.');
  let languageModels;
  try {
    const rates = await request(fetcher, `${GROK_API}/language-models`, { token, timeout: 3000 });
    if (rates.ok) ({ models: languageModels } = await rates.json());
  } catch { /* Model selection remains usable when the optional rates are unavailable. */ }
  if (!Array.isArray(languageModels)) return catalog;
  const exactRates = new Map();
  const aliasRates = new Map();
  for (const row of languageModels) {
    if (typeof row?.id !== 'string') continue;
    const prices = [row.prompt_text_token_price, row.completion_text_token_price];
    // xAI quotes cents per 100 million tokens. Convert to USD per million.
    const pricing = prices.every(price => Number.isSafeInteger(price) && price >= 0)
      ? { inputUsdPerMillion: prices[0] / 10_000, outputUsdPerMillion: prices[1] / 10_000 } : null;
    const details = { pricing, reasoning: providerReasoningMetadata(row.capabilities?.reasoning_effort, row.capabilities?.default_reasoning_effort) };
    exactRates.set(row.id, exactRates.has(row.id) ? null : details);
    for (const alias of Array.isArray(row.aliases) ? row.aliases : []) {
      if (typeof alias === 'string') aliasRates.set(alias, aliasRates.has(alias) ? null : details);
    }
  }
  for (const model of catalog) {
    const details = exactRates.has(model.id) ? exactRates.get(model.id) : aliasRates.get(model.id);
    if (details?.pricing) model.pricing = details.pricing;
    if (!model.supportedReasoningEfforts && details) Object.assign(model, details.reasoning);
  }
  return grokModelMetadata(catalog, catalog.map(model => model.id));
}

export function grokModelMetadata(records, listedIds) {
  const allowed = new Set(listedIds);
  const models = (Array.isArray(records) ? records : []).filter(record => allowed.has(record?.id)).slice(0, 200).map(record => {
    const { inputUsdPerMillion, outputUsdPerMillion } = record.pricing || {};
    const pricing = [inputUsdPerMillion, outputUsdPerMillion].every(price => Number.isFinite(price) && price >= 0)
      ? { inputUsdPerMillion, outputUsdPerMillion } : undefined;
    return { id: record.id, label: record.id, ...(pricing ? { pricing } : {}),
      ...providerReasoningMetadata(record.supportedReasoningEfforts, record.defaultReasoningEffort) };
  });
  if (!models.length || new Set(models.map(model => model.id)).size !== allowed.size || models.some(model => !model.pricing)) return models;
  const lowestInput = Math.min(...models.map(model => model.pricing.inputUsdPerMillion));
  const lowestOutput = Math.min(...models.map(model => model.pricing.outputUsdPerMillion));
  const cheapest = models.find(({ pricing }) => pricing.inputUsdPerMillion === lowestInput && pricing.outputUsdPerMillion === lowestOutput);
  if (cheapest) cheapest.lowestCost = true;
  return models;
}

export function createGrokSignIn(fetcher = fetch) {
  return createDeviceSignIn({ name: 'Grok', verificationOrigin: 'https://accounts.x.ai',
    requestCode: () => request(fetcher, `${issuer}/device/code`, { fields: { scope, referrer: 'hexigrid' } }),
    requestToken: (_, fields) => request(fetcher, `${issuer}/token`, { fields }),
    authorize: async (tokens, _, providerId) => {
      const credentials = sessionFrom(tokens);
      const account = await verifiedAccount(fetcher, credentials);
      if (providerId && providerId !== account.id) throw new Error('Choose the same Grok account to reconnect.');
      const modelMeta = await grokModels(credentials.accessToken, fetcher);
      const checkedAt = new Date().toISOString();
      const provider = { id: account.id, name: account.name, apiStyle: GROK_OAUTH_STYLE, baseUrl: GROK_API,
        modelIds: modelMeta.map(model => model.id), modelMeta, capabilities: ['chat'], enabled: true, local: false,
        createdAt: checkedAt, lastCheckedAt: checkedAt, lastError: '' };
      return { provider, credential: { ...credentials, subject: account.subject } };
    } });
}
