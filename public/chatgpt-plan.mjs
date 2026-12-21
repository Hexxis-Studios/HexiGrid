import { createOAuthSessions } from './oauth-sessions.mjs';
export { createOAuthSessions };
// OpenAI's public Sign in with ChatGPT protocol. This module holds no persistent credentials.
import { scanContinuitySecrets } from './continuity-security.mjs';

const issuer = 'https://auth.openai.com';
const authEndpoint = `${issuer}/api/accounts/authorize`;
const tokenEndpoint = `${issuer}/api/accounts/oauth/token`;
const dynamicClient = 'dynamic_agent_client';
export const CHATGPT_PLAN_API = 'https://api.openai.com/v1';
export const CHATGPT_PLAN_STYLE = 'chatgpt-plan';
export const CHATGPT_CALLBACK_PATH = '/auth/chatgpt/callback';
export const CHATGPT_CLIENT_CONFIG = 'chatgpt-oauth-client.json';
// https://learn.chatgpt.com/docs/pricing#token-rates, checked 2026-12-05.
// These compare models. The OAuth workspace's own rates and limits can differ.
const standardCredits = new Map([
  ['gpt-6-luna', [2.5, 12.5]],
  ['gpt-5.6-luna', [5, 30]],
  ['gpt-6.1-terra', [25, 125]],
  ['gpt-6-sol', [50, 250]],
  ['gpt-6.1-sol', [50, 250]],
  ['gpt-6.2-sol', [50, 250]],
  ['gpt-5.6-terra', [50, 300]],
  ['gpt-5.6-sol', [125, 750]],
  ['gpt-6.2-astra', [200, 1000]],
  ['gpt-6-astra', [250, 1250]]
]);
const clientIdPattern = /^oaiapp_[A-Za-z0-9_-]{1,180}$/;
const workspaceReferencePattern = /^provider-chatgpt-[a-f0-9]{32}$/;
const planNamePattern = /^[a-z][a-z0-9_-]{0,39}$/;
const planScope = 'chatgpt.tokens.use.direct';
const scopes = `openid profile email offline_access resource.invoke ${planScope}`;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function unbase64url(value) {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('Invalid ChatGPT identity token.');
  return Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), character => character.charCodeAt(0));
}

function randomValue() { return base64url(crypto.getRandomValues(new Uint8Array(32))); }

export function registeredChatGPTClientId(config) {
  return typeof config?.clientId === 'string' && clientIdPattern.test(config.clientId) ? config.clientId : '';
}

export function chatGPTWorkspaceReference(provider) {
  // The saved ID keeps existing agent assignments stable across reconnects.
  // The explicit reference identifies the workspace under its current OAuth client.
  return [provider?.chatGPTWorkspaceRef, provider?.id].find(value => typeof value === 'string' && workspaceReferencePattern.test(value)) || '';
}

export function chatGPTWorkspaceKey(provider) {
  const key = provider?.chatGPTWorkspaceKey;
  return typeof key === 'string' && /^[a-f0-9]{32}$/.test(key) ? key : '';
}

export function chatGPTCanReconnect(provider) {
  return Boolean(provider?.hasKey || provider?.credentialRef ||
    chatGPTWorkspaceReference(provider) || chatGPTWorkspaceKey(provider) ||
    /^provider-chatgpt-registration-[a-f0-9]{32}$/.test(provider?.id || '') ||
    (typeof provider?.name === 'string' && /^[^\s@]+@[^\s@]+$/.test(provider.name)));
}

function matchesChatGPTEmail(provider, session) {
  return session.emailVerified === true && /^[^\s@]+@[^\s@]+$/.test(session.email || '') &&
    provider.name?.toLowerCase() === session.email.toLowerCase();
}

export async function chatGPTRegistrationKey(session) {
  if (session?.useInstallationId === false || !clientIdPattern.test(session?.clientId || '') ||
      typeof session?.subject !== 'string' || !session.subject) return '';
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify([issuer, session.clientId, session.subject])));
  return Array.from(new Uint8Array(digest).subarray(0, 16), byte => byte.toString(16).padStart(2, '0')).join('');
}

function matchesChatGPTWorkspace(provider, session) {
  const savedKey = chatGPTWorkspaceKey(provider);
  const sessionKey = chatGPTWorkspaceKey(session);
  if (savedKey && sessionKey) return savedKey === sessionKey;
  return Boolean(session.workspaceRef && chatGPTWorkspaceReference(provider) === session.workspaceRef);
}

export async function restoreSavedChatGPTProviderStatus(providers, sessions) {
  let changed = false;
  for (const provider of providers) {
    if (provider?.apiStyle !== CHATGPT_PLAN_STYLE) continue;
    const bound = chatGPTWorkspaceReference(provider) || chatGPTWorkspaceKey(provider);
    if (!bound && !/^provider-chatgpt-registration-[a-f0-9]{32}$/.test(provider.id)) continue;
    try {
      const saved = await sessions.registration(provider.id);
      if (bound ? !matchesChatGPTWorkspace(provider, saved)
        : provider.id !== `provider-chatgpt-registration-${await chatGPTRegistrationKey(saved)}`) continue;
      const report = chatGPTPlanReport(saved);
      if (report.chatGPTPlanReportedAt &&
          Date.parse(report.chatGPTPlanReportedAt) > (Date.parse(provider.chatGPTPlanReportedAt) || 0)) {
        Object.assign(provider, report);
        changed = true;
      }
      if (provider.hasKey !== true || provider.requiresLocalApproval ||
          provider.chatGPTWorkspaceRef !== saved.workspaceRef) changed = true;
      if (provider.requiresLocalApproval) provider.enabled = true;
      provider.hasKey = true;
      provider.chatGPTWorkspaceRef = saved.workspaceRef;
      delete provider.requiresLocalApproval;
    } catch { /* Keep the saved account visible for reauthorization when this device has no vault grant. */ }
  }
  return changed;
}

// A registration identifies a saved connection when the provider returned no
// workspace ID. Never substitute another account with the same email here.
export async function chatGPTRegistrationMatches(providers, session, readRegistration) {
  const key = await chatGPTRegistrationKey(session);
  const registrationId = key ? `provider-chatgpt-registration-${key}` : '';
  const workspaceKey = chatGPTWorkspaceKey(session);
  const matches = new Set();
  for (const item of providers) {
    if (item.apiStyle !== CHATGPT_PLAN_STYLE || chatGPTWorkspaceReference(item) || chatGPTWorkspaceKey(item)) continue;
    if (registrationId && item.id === registrationId) {
      matches.add(item);
      continue;
    }
    const saved = await readRegistration(item).catch(() => null);
    if (!saved) continue;
    if (workspaceKey && chatGPTWorkspaceKey(saved)) {
      if (workspaceKey === chatGPTWorkspaceKey(saved)) matches.add(item);
    } else if (session.workspaceRef && saved.workspaceRef) {
      if (session.workspaceRef === saved.workspaceRef) matches.add(item);
    } else if (key && await chatGPTRegistrationKey(saved) === key) matches.add(item);
  }
  return { registrationId, matches };
}

export function chatGPTConnectionForAuthorization(providers, session, targetId, registrationMatches = new Set()) {
  const connections = providers.filter(provider => provider.apiStyle === CHATGPT_PLAN_STYLE);
  const verified = session.workspaceRef;
  const workspaceKey = chatGPTWorkspaceKey(session);
  if (targetId) {
    const target = connections.find(provider => provider.id === targetId);
    if (!target) throw new Error('This ChatGPT connection was removed.');
    const bound = chatGPTWorkspaceReference(target);
    const boundKey = chatGPTWorkspaceKey(target);
    const matchesRegistration = registrationMatches.has(target);
    const matchesIdentity = boundKey && workspaceKey ? boundKey === workspaceKey
      : (bound || boundKey) ? Boolean(bound && bound === verified)
      : matchesRegistration || matchesChatGPTEmail(target, session);
    if (!matchesIdentity) {
      throw new Error('Choose the same ChatGPT account and workspace to reconnect.');
    }
    return target;
  }
  const matching = connections.filter(provider => matchesChatGPTWorkspace(provider, session) ||
    (!chatGPTWorkspaceReference(provider) && !chatGPTWorkspaceKey(provider) && registrationMatches.has(provider)));
  if (matching.length > 1) throw new Error('Several saved connections match this workspace. Reconnect from the account card you want to use.');
  if (!verified && !matching.length && connections.some(provider => !provider.hasKey && !provider.credentialRef &&
      !chatGPTWorkspaceReference(provider) && !chatGPTWorkspaceKey(provider) && matchesChatGPTEmail(provider, session))) {
    throw new Error('This ChatGPT account is already saved. Open its account card and choose Sign in again or Reconnect to keep its agent assignments.');
  }
  return matching[0];
}

export async function beginChatGPTAuthorization({ callback, hostId, previous, registeredClientId, retryClientId }) {
  const newRegistration = !previous && !registeredClientId && !retryClientId;
  const clientId = newRegistration ? dynamicClient : previous?.clientId || retryClientId || registeredClientId;
  if (!newRegistration && (!clientIdPattern.test(clientId || '') || (previous && !previous.subject))) {
    throw new Error('The saved ChatGPT registration is invalid.');
  }
  const redirect = new URL(callback);
  if (redirect.origin !== `http://127.0.0.1${redirect.port ? `:${redirect.port}` : ''}` || redirect.username || redirect.password ||
      redirect.pathname !== CHATGPT_CALLBACK_PATH || redirect.search || redirect.hash) throw new Error('ChatGPT sign-in needs a local browser callback.');
  const useInstallationId = newRegistration || Boolean(retryClientId || (previous && previous.useInstallationId !== false));
  if (useInstallationId && !/^urn:uuid:[a-f0-9-]{36}$/i.test(hostId)) throw new Error('ChatGPT sign-in needs this device’s installation ID.');
  const pending = { redirect: redirect.href, state: randomValue(), nonce: randomValue(), verifier: randomValue(), expiresAt: Date.now() + 15 * 60_000, clientId, previous, useInstallationId, newRegistration, hostId };
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(pending.verifier))));
  const authorization = new URL(authEndpoint);
  authorization.search = new URLSearchParams({ client_id: clientId,
    ...(newRegistration ? { agent_name_hint: 'HexiGrid' } : {}),
    ...(useInstallationId ? { ext_agent_host_id: hostId } : { prompt: 'select_account' }), response_type: 'code', scope: scopes, redirect_uri: pending.redirect,
    resource: CHATGPT_PLAN_API, state: pending.state, nonce: pending.nonce,
    code_challenge_method: 'S256', code_challenge: challenge });
  return { pending, url: authorization.href };
}

async function request(fetcher, url, options, timeout = 20_000) {
  const timer = timeout ? AbortSignal.timeout(timeout) : undefined;
  const signal = options.signal && timer ? AbortSignal.any([options.signal, timer]) : options.signal || timer;
  return fetcher(url, { ...options, redirect: 'error', credentials: 'omit', cache: 'no-store', signal });
}

// Only these read-only requests can safely retry, including an interrupted body.
async function readAccountJSON(fetcher, url, headers) {
  const signal = AbortSignal.timeout(20_000);
  const keys = url.startsWith(issuer + '/');
  const stage = keys ? 'verifying the ChatGPT account' : 'loading ChatGPT models';
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await request(fetcher, url, { headers, signal }, 0);
      if (response.ok) return await response.json();
      const transient = [502, 503, 504].includes(response.status);
      await response.body?.cancel().catch(() => {});
      if (attempt || !transient || response.headers.has('retry-after')) {
        const error = new Error(keys ? 'Could not verify the ChatGPT account signature.'
          : `Could not load this ChatGPT workspace’s models (HTTP ${response.status}).`);
        if (transient && !keys) error.code = 'PROVIDER_CATALOG_UNAVAILABLE';
        throw error;
      }
    } catch (error) {
      const interrupted = error.code === 'PROVIDER_NETWORK_INTERRUPTED' ||
        ['ECONNRESET', 'ETIMEDOUT', 'UND_ERR_SOCKET', 'EAI_AGAIN'].includes(error.cause?.code || error.code) ||
        (error instanceof TypeError && /^(failed to fetch|networkerror|load failed)/i.test(error.message));
      if (signal.aborted || (attempt && interrupted)) {
        throw Object.assign(new Error(`Connection interrupted while ${stage}. Check your network and try again.`),
          { code: 'PROVIDER_NETWORK_INTERRUPTED' });
      }
      if (!interrupted) throw error;
    }
    await new Promise(resolve => setTimeout(resolve, 500));
    signal.throwIfAborted();
  }
}

async function exchange(fetcher, fields) {
  const response = await request(fetcher, tokenEndpoint, { method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({ ...fields, resource: CHATGPT_PLAN_API }).toString() });
  const tokens = await response.json().catch(() => ({}));
  if (!response.ok) {
    const rejected = fields.grant_type === 'authorization_code'
      ? 'OpenAI rejected this sign-in code. Start a fresh sign-in from HexiGrid.'
      : 'This saved ChatGPT authorization expired or was revoked. Reconnect the account.';
    if (tokens.error === 'invalid_grant') throw Object.assign(new Error(rejected), { code: 'CHATGPT_INVALID_GRANT' });
    throw new Error(`ChatGPT sign-in returned HTTP ${response.status}.`);
  }
  return tokens;
}

async function verifyIdentity(fetcher, token, clientId, nonce) {
  if (typeof token !== 'string' || token.length > 30_000) throw new Error('ChatGPT did not return a valid identity token.');
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('Invalid ChatGPT identity token.');
  const [header, claims] = parts.slice(0, 2).map(part => JSON.parse(decoder.decode(unbase64url(part))));
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (header.alg !== 'RS256' || !header.kid || claims.iss !== issuer || !audience.includes(clientId) ||
      ((audience.length > 1 || claims.azp !== undefined) && claims.azp !== clientId) ||
      !Number.isFinite(claims.exp) || claims.exp * 1000 <= Date.now() || (nonce !== undefined && claims.nonce !== nonce) ||
      typeof claims.sub !== 'string' || !claims.sub) throw new Error('ChatGPT did not verify the selected account.');
  const body = await readAccountJSON(fetcher, `${issuer}/.well-known/jwks.json`);
  const jwk = body?.keys?.find(key => key.kid === header.kid && key.kty === 'RSA' && (!key.use || key.use === 'sig') && (!key.alg || key.alg === 'RS256'));
  if (!jwk) throw new Error('Could not verify the ChatGPT account signature.');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  if (!await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, unbase64url(parts[2]), encoder.encode(`${parts[0]}.${parts[1]}`))) {
    throw new Error('Could not verify the ChatGPT account signature.');
  }
  const auth = claims['https://api.openai.com/auth'];
  const workspaceId = auth?.chatgpt_account_id;
  let workspaceRef = '';
  let workspaceKey = '';
  if (typeof workspaceId === 'string' && workspaceId.trim() === workspaceId && workspaceId.length > 0 && workspaceId.length <= 256) {
    const hash = async values => {
      const digest = await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify(values)));
      return Array.from(new Uint8Array(digest).subarray(0, 16), byte => byte.toString(16).padStart(2, '0')).join('');
    };
    workspaceRef = `provider-chatgpt-${await hash([clientId, claims.sub, workspaceId])}`;
    workspaceKey = await hash([issuer, claims.sub, workspaceId]);
  }
  const plan = auth?.chatgpt_plan_type;
  const reportedPlan = typeof plan === 'string' && planNamePattern.test(plan) ? plan : '';
  const issuedAt = Number.isFinite(claims.iat) && claims.iat > 0 && claims.iat * 1000 <= Date.now()
    ? claims.iat * 1000 : Date.now();
  return { subject: claims.sub, email: typeof claims.email === 'string' ? claims.email.trim().slice(0, 80) : '',
    emailVerified: claims.email_verified === true,
    workspaceRef, ...(workspaceKey ? { chatGPTWorkspaceKey: workspaceKey } : {}), plan: reportedPlan, planReportedAt: reportedPlan ? new Date(issuedAt).toISOString() : '' };
}

function renewableSession(tokens, previous = {}) {
  const granted = typeof tokens.scope === 'string' ? tokens.scope.split(/\s+/) : previous.scopes || [];
  if (!granted.includes(planScope)) throw new Error('ChatGPT did not grant plan usage for this account and workspace.');
  if (typeof tokens.access_token !== 'string' || !tokens.access_token || !Number.isFinite(tokens.expires_in) || tokens.expires_in <= 0 ||
      String(tokens.token_type || '').toLowerCase() !== 'bearer') throw new Error('ChatGPT did not return a usable access token.');
  const refreshToken = tokens.refresh_token || previous.refreshToken;
  if (typeof refreshToken !== 'string' || !refreshToken) throw new Error('ChatGPT did not grant a renewable session.');
  return { ...previous, scopes: granted, accessToken: tokens.access_token, refreshToken, expiresAt: Date.now() + tokens.expires_in * 1000 };
}

function chatGPTCallbackError(params, pending) {
  const codes = [...new Set(['error', 'error_code', 'error_subcode'].map(key => params.get(key))
    .filter(value => /^[a-z0-9][a-z0-9_-]{1,79}$/i.test(value || '')))];
  const description = (params.get('error_description') || '').trim();
  const safeDescription = description.length <= 400 && /^[\p{L}\p{N} .,'’():!/?&_-]+$/u.test(description) &&
    !/https?:\/\/|\b[A-Za-z0-9_-]{32,}\b/i.test(description) && !scanContinuitySecrets(description).length &&
    ![pending.state, pending.nonce, pending.verifier, params.get('code')].some(value => value && description.includes(value));
  const details = [codes.join(', '), safeDescription ? description : ''].filter(Boolean).join(' · ');
  return new Error(`ChatGPT sign-in was declined or unavailable.${details ? ` OpenAI returned ${details}` : ''}`);
}

export async function finishChatGPTAuthorization(pending, callbackUrl, fetcher = fetch) {
  const callback = new URL(callbackUrl);
  if (!pending || Date.now() >= pending.expiresAt || `${callback.origin}${callback.pathname}` !== pending.redirect ||
      callback.searchParams.getAll('state').length !== 1 || callback.searchParams.get('state') !== pending.state) {
    throw new Error('This ChatGPT sign-in attempt expired or did not match. Start again.');
  }
  if (callback.searchParams.has('error')) throw chatGPTCallbackError(callback.searchParams, pending);
  const issued = callback.searchParams.getAll('client_id');
  const clientId = pending.newRegistration ? issued[0] : pending.clientId;
  const code = callback.searchParams.get('code');
  if (!clientIdPattern.test(clientId || '') || issued.length > 1 || (issued.length && issued[0] !== clientId) ||
      !code || callback.searchParams.getAll('code').length !== 1) {
    throw new Error('ChatGPT did not return a complete account authorization.');
  }
  let tokens;
  try {
    tokens = await exchange(fetcher, { grant_type: 'authorization_code', client_id: clientId, code,
      redirect_uri: pending.redirect, code_verifier: pending.verifier });
  } catch (error) {
    if (pending.newRegistration && error.code === 'CHATGPT_INVALID_GRANT') error.retryClientId = clientId;
    throw error;
  }
  const identity = await verifyIdentity(fetcher, tokens.id_token, clientId, pending.nonce);
  if (pending.previous && pending.previous.subject !== identity.subject) throw new Error('ChatGPT returned a different account. Reconnect with the original account.');
  if (pending.previous?.workspaceRef && identity.workspaceRef && pending.previous.workspaceRef !== identity.workspaceRef) {
    throw new Error('Choose the same ChatGPT account and workspace to reconnect.');
  }
  if (!identity.workspaceRef && pending.previous?.workspaceRef) {
    identity.workspaceRef = pending.previous.workspaceRef;
    identity.chatGPTWorkspaceKey = pending.previous.chatGPTWorkspaceKey;
  }
  return renewableSession(tokens, { clientId, ...identity, useInstallationId: pending.useInstallationId });
}

// Called only after identity, workspace and plan scope have been verified.
export async function authorizedChatGPTConnection(id, session, checkedAt, fetcher = fetch, previous) {
  try {
    const models = await readChatGPTPlanModels(session.accessToken, fetcher);
    return chatGPTConnectionRecord(id, session, models, checkedAt);
  } catch (error) {
    if (error.code !== 'PROVIDER_NETWORK_INTERRUPTED' && error.code !== 'PROVIDER_CATALOG_UNAVAILABLE' &&
        error.name !== 'TimeoutError') throw error;
    // Keep the last catalog only when the verified workspace matches. An
    // email alone cannot distinguish personal and business accounts.
    const sameWorkspace = previous?.apiStyle === CHATGPT_PLAN_STYLE && previous.id === id &&
      !previous.invalid && matchesChatGPTWorkspace(previous, session);
    const saved = sameWorkspace && Array.isArray(previous.modelIds)
      ? previous.modelIds.filter(value => typeof value === 'string' && /^\S{1,240}$/.test(value)).slice(0, 200) : [];
    const models = saved.length ? chatGPTModelMetadata(Array.isArray(previous.modelMeta) ? previous.modelMeta : [], saved) : [];
    return { ...chatGPTConnectionRecord(id, session, models, checkedAt),
      lastError: saved.length
        ? 'ChatGPT sign-in succeeded. Showing the last saved model list. Choose Refresh account to check for changes.'
        : 'ChatGPT sign-in succeeded. Models are temporarily unavailable. Choose Refresh account to try again.' };
  }
}

export function chatGPTConnectionRecord(id, session, models, checkedAt) {
  return { id, name: session.email || 'ChatGPT', apiStyle: CHATGPT_PLAN_STYLE, baseUrl: CHATGPT_PLAN_API,
    ...(session.workspaceRef ? { chatGPTWorkspaceRef: session.workspaceRef } : {}), chatGPTPlanAtSignIn: session.plan || '',
    ...(chatGPTWorkspaceKey(session) ? { chatGPTWorkspaceKey: session.chatGPTWorkspaceKey } : {}),
    ...chatGPTPlanReport(session),
    modelIds: models.map(model => model.id), modelMeta: models, enabled: true, local: false,
    capabilities: ['chat'], createdAt: checkedAt, lastCheckedAt: checkedAt, lastError: '' };
}

function chatGPTPlanReport(session) {
  const plan = typeof session.plan === 'string' && planNamePattern.test(session.plan) ? session.plan : '';
  const reportedAt = typeof session.planReportedAt === 'string' ? Date.parse(session.planReportedAt) : NaN;
  return { chatGPTReportedPlan: plan && Number.isFinite(reportedAt) ? plan : '',
    chatGPTPlanReportedAt: plan && Number.isFinite(reportedAt) ? new Date(reportedAt).toISOString() : '' };
}

export async function refreshChatGPTSession(session, fetcher = fetch, { force = false } = {}) {
  if (!force && session.expiresAt > Date.now() + 60_000) return session;
  const tokens = await exchange(fetcher, { grant_type: 'refresh_token', client_id: session.clientId, refresh_token: session.refreshToken });
  if (tokens.id_token) {
    const identity = await verifyIdentity(fetcher, tokens.id_token, session.clientId);
    if (identity.subject !== session.subject || (session.workspaceRef && identity.workspaceRef && session.workspaceRef !== identity.workspaceRef)) {
      throw new Error('ChatGPT returned a different workspace during renewal. Reconnect this account.');
    }
    const previousReport = Date.parse(session.planReportedAt || '');
    if (session.workspaceRef && identity.workspaceRef === session.workspaceRef && identity.plan &&
        (!Number.isFinite(previousReport) || Date.parse(identity.planReportedAt) >= previousReport)) {
      return renewableSession(tokens, { ...session, plan: identity.plan, planReportedAt: identity.planReportedAt });
    }
  }
  return renewableSession(tokens, session);
}

export async function revokeChatGPTSession(session, fetcher = fetch) {
  const response = await request(fetcher, `${issuer}/api/accounts/oauth/revoke`, { method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({
      token: session.refreshToken, token_type_hint: 'refresh_token', client_id: session.clientId
    }).toString() });
  return response.ok;
}

export function createChatGPTSessions({ read, write, remove, fetcher = fetch }) {
  return createOAuthSessions({ read, write, remove, refresh: (session, options) => refreshChatGPTSession(session, fetcher, options),
    sameWorkspace: (previous, next) => previous.chatGPTWorkspaceKey && next.chatGPTWorkspaceKey
      ? previous.chatGPTWorkspaceKey === next.chatGPTWorkspaceKey
      : !previous.workspaceRef || previous.workspaceRef === next.workspaceRef,
    catalog: async session => ({ models: await readChatGPTPlanModels(session.accessToken, fetcher, { allowEmpty: true }), planReport: chatGPTPlanReport(session) }),
    revoke: session => revokeChatGPTSession(session, fetcher), label: 'ChatGPT' });
}

export async function readChatGPTPlanModels(accessToken, fetcher = fetch, { allowEmpty = false } = {}) {
  const body = await readAccountJSON(fetcher, `${CHATGPT_PLAN_API}/models`, { authorization: `Bearer ${accessToken}` });
  if (!Array.isArray(body?.models)) throw new Error('ChatGPT did not return a model list for this account and workspace.');
  const models = body.models.filter(model => model?.visibility === 'list' && /^[^\s]{1,240}$/.test(model.slug || ''));
  if (!models.length && !allowEmpty) throw new Error('ChatGPT did not return models for this account and workspace.');
  return chatGPTModelMetadata(models.slice(0, 200).map(model => ({ id: model.slug, label: model.display_name })));
}

export function chatGPTModelMetadata(records, availableIds) {
  const rows = new Map((records || []).filter(model => typeof model?.id === 'string').map(model => [model.id, model]));
  const models = [...new Set(availableIds || rows.keys())];
  const totals = models.filter(id => standardCredits.has(id)).map(id => standardCredits.get(id).reduce((a, b) => a + b));
  const lowest = Math.min(...totals);
  let markedDefault = false;
  return models.map(id => {
    const label = String(rows.get(id)?.label || id).slice(0, 240);
    const rate = standardCredits.get(id);
    if (!rate) return { id, label };
    const [input, output] = rate;
    const lowestCost = !markedDefault && input + output === lowest;
    if (lowestCost) markedDefault = true;
    return { id, label, planCreditReference: { input, output, multiplier: (input + output) / lowest },
      ...(lowestCost ? { lowestCost: true, lowestCostBasis: 'credit-reference' } : {}) };
  });
}

const planErrorMessages = {
  rate_limit_exceeded: 'ChatGPT reached a rate limit. Try again later.',
  insufficient_quota: 'ChatGPT reported insufficient quota for this connection.',
  usage_limit_reached: 'This connection reached its ChatGPT plan usage limit. Check ChatGPT Settings → Usage.',
  subscription_sharing_user_not_eligible: 'This ChatGPT account or workspace is ineligible for plan usage in HexiGrid.',
  subscription_sharing_usage_limit_exceeded: 'This connection reached its ChatGPT plan usage limit. Check ChatGPT Settings → Usage.',
  subscription_sharing_usage_unavailable: 'ChatGPT could not check this connection’s usage. Try again later.',
  subscription_sharing_unsupported_capability: 'This ChatGPT plan connection does not support part of the request. Review the selected model and attachments.',
  subscription_sharing_route_not_supported: 'ChatGPT plan inference is unavailable on this route.',
  subscription_sharing_invalid_user: 'ChatGPT could not verify the account for this connection. Check its authorization.',
  chatpass_v2_scope_not_authorized: 'This connection’s ChatGPT authorization does not grant inference.',
  chatpass_v2_invalid_authorization_context: 'This connection’s ChatGPT authorization does not grant inference.',
  subscription_sharing_user_unavailable: 'ChatGPT could not load this account or workspace. Try again later.'
};

function planCounts(usage) {
  const count = value => Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  return { inputTokens: count(usage?.input_tokens), outputTokens: count(usage?.output_tokens) };
}

function withPlanUsage(error, usage, started = false) {
  Object.assign(error, planCounts(usage));
  if (started || error.outputTokens > 0) {
    error.noModelFallback = true;
    error.rejectedBeforeGeneration = false;
    // Renewing the account would resend a request that already produced work.
    if (error.code === 'OAUTH_ACCESS_REJECTED') error.code = 'CHATGPT_PLAN_RESPONSE_FAILED';
  }
  return error;
}

function planResponseError(response, failure, streamed = false) {
  if (!streamed && response.status === 401 && (!failure?.code || ['invalid_token', 'token_expired', 'invalid_api_key'].includes(failure.code))) {
    return Object.assign(new Error('ChatGPT rejected this session. Reconnect the account in Connections.'), {
      code: 'OAUTH_ACCESS_REJECTED', status: 401, rejectedBeforeGeneration: true
    });
  }
  const code = [failure?.code, failure?.type].find(value => typeof value === 'string' && Object.hasOwn(planErrorMessages, value))
    || 'CHATGPT_PLAN_RESPONSE_FAILED';
  const requestId = response.headers.get('x-request-id');
  const retryAfter = response.headers.get('retry-after');
  const reset = failure?.resetAt ?? failure?.resets_at ?? failure?.reset_at;
  const resetAt = Number.isSafeInteger(reset) ? reset :
    typeof reset === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(reset)
      ? Date.parse(reset) : NaN;
  const seconds = failure?.resets_in_seconds;
  const message = planErrorMessages[code] || (streamed ? 'ChatGPT could not finish this response.' : `This ChatGPT workspace could not answer (HTTP ${response.status}).`);
  return Object.assign(new Error(message), { code, status: response.status,
    ...(!streamed && [401, 403, 429].includes(response.status) ? { rejectedBeforeGeneration: true } : {}),
    ...(Number.isSafeInteger(resetAt) && { resetAt }),
    ...(Number.isFinite(seconds) && seconds > 0 && { resets_in_seconds: seconds }),
    ...(/^\d{1,10}$/.test(retryAfter) ? { retryAfter: Number(retryAfter) }
      : /^[A-Za-z]{3}, \d\d [A-Za-z]{3} \d{4} \d\d:\d\d:\d\d GMT$/.test(retryAfter) ? { retryAfter } : {}),
    ...(requestId && /^[A-Za-z0-9_-]{1,120}$/.test(requestId) ? { requestId } : {}) });
}

// Provider metadata can reach persisted receipts. Accept only bounded model IDs,
// never a diagnostic, URL, path, credential or free-form assistant text.
export function safeReportedModel(value, secret) {
  if (typeof value !== 'string' || value.length > 240 ||
      !/^[a-z0-9][a-z0-9_.+:/-]*$/i.test(value) || /\/\/|\.\.|:\//.test(value) ||
      (typeof secret === 'string' && secret && value.includes(secret)) ||
      /(?:^|[/:])(?:hf_|xai-|sk-|AIza|github_pat_)[a-z0-9_-]{12,}/i.test(value) ||
      scanContinuitySecrets(value).length) return '';
  return value;
}

export async function completeWithChatGPTPlan(accessToken, { model, input, maxOutputTokens, signal, fetcher = fetch }) {
  if (maxOutputTokens !== undefined) throw new Error('This ChatGPT plan connection cannot enforce an output-token limit. Clear the limit or choose another model.');
  const items = (typeof input === 'string' ? [{ role: 'user', content: input }] : input || []).map(item => {
    const content = Array.isArray(item.content) ? item.content.map(part => {
      if (part.type === 'text') return { type: 'input_text', text: part.text };
      if (part.type === 'image_url') return { type: 'input_image', image_url: part.image_url?.url };
      return part;
    }) : item.content;
    return { role: item.role === 'system' ? 'developer' : item.role, content };
  });
  const response = await request(fetcher, `${CHATGPT_PLAN_API}/responses`, { method: 'POST', signal,
    headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify({ model, input: items, store: false, stream: true }) }, 120_000);
  return readChatGPTPlanResponse(response, signal, accessToken);
}

export async function readChatGPTPlanResponse(response, signal, accessToken) {
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw withPlanUsage(planResponseError(response, body?.error), body?.usage, body?.output?.length || body?.output_text?.length);
  }
  if (!response.body) throw withPlanUsage(planResponseError(response), null, true);
  const reader = response.body.getReader();
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  let buffer = '', content = '', completed, outputStarted = false, failure, ended = false, usage, createdModel;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += utf8.decode(value, { stream: true });
      if (buffer.length > 2_000_000) throw new Error('ChatGPT sent an oversized stream event.');
      let separator;
      while ((separator = /\r?\n\r?\n/.exec(buffer))) {
        const block = buffer.slice(0, separator.index);
        buffer = buffer.slice(separator.index + separator[0].length);
        const data = block.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
        if (!data) continue;
        if (data === '[DONE]') {
          if (!completed) throw new Error();
          ended = true;
          continue;
        }
        if (ended || completed) throw new Error();
        const event = JSON.parse(data);
        if (typeof event?.type !== 'string') throw new Error();
        usage = event.response?.usage || event.usage || usage;
        if (event.type === 'response.created') createdModel = safeReportedModel(event.response?.model, accessToken);
        if (event.type === 'response.output_text.delta') {
          if (typeof event.delta !== 'string') throw new Error();
          content += event.delta;
        }
        if (/^response\.(output_|content_part\.|function_call|reasoning|refusal)/.test(event.type) ||
            event.response?.output?.length || event.response?.output_text?.length || usage?.output_tokens > 0) outputStarted = true;
        if (['response.failed', 'response.incomplete', 'response.cancelled', 'error'].includes(event.type) ||
            event.response?.error || event.error || ['failed', 'incomplete', 'cancelled'].includes(event.response?.status)) {
          failure = withPlanUsage(planResponseError(response, event.response?.error || event.error || event, true),
            usage, outputStarted);
          throw failure;
        }
        if (event.type === 'response.completed') {
          completed = event.response;
          if (!completed || typeof completed !== 'object' || Array.isArray(completed) ||
              (completed.status !== undefined && completed.status !== 'completed') || completed.incomplete_details ||
              (completed.output !== undefined && (!Array.isArray(completed.output) ||
                completed.output.some(item => !item || (item.status !== undefined && item.status !== 'completed'))))) throw new Error();
        }
      }
    }
    buffer += utf8.decode();
    if (buffer.trim() && buffer.trim() !== 'data: [DONE]') throw new Error();
    signal?.throwIfAborted();
  } catch (error) {
    if (error === failure) throw error;
    // Never expose JSON fragments or transport diagnostics. Preserve the
    // replay guard even when a later chunk, timeout or cancellation fails.
    const interrupted = new Error('ChatGPT did not complete the reply. Review any partial work before retrying.');
    if (signal?.aborted || error?.name === 'AbortError') interrupted.name = 'AbortError';
    else if (error?.name === 'TimeoutError') interrupted.name = 'TimeoutError';
    throw withPlanUsage(interrupted, usage, true);
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (!completed || !content.trim()) {
    throw withPlanUsage(new Error('ChatGPT did not complete a text reply.'), usage, true);
  }
  const reportedModel = safeReportedModel(completed.model ?? createdModel, accessToken);
  return { content, ...planCounts(usage), ...(reportedModel && { reportedModel }) };
}
