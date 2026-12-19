import { createHash } from 'node:crypto';

const maxReportedWait = 366 * 86_400_000;
const accountQuotaCodes = new Set(['insufficient_quota', 'usage_limit_reached', 'subscription_sharing_usage_limit_exceeded']);
const quotaCodes = new Set([
  'provider_rate_limited', 'provider_model_no_quota', 'provider.free-limit', 'provider.rate-limit',
  'rate_limit_exceeded', 'rate_limit_error', 'rate_limited', 'ratelimiterror', 'quota_exceeded',
  ...accountQuotaCodes, 'usage_limit_exceeded', 'resource_exhausted'
]);

export function isAccountQuotaCode(code) {
  return typeof code === 'string' && accountQuotaCodes.has(code.toLowerCase());
}

// Only call this on failures from a model dispatch. Several local controls also use 429.
export function isModelQuotaError(error) {
  if (!error || error.name === 'AbortError' || error.name === 'TimeoutError') return false;
  const status = Number(error.status ?? error.statusCode ?? error.data?.statusCode);
  const code = String(error.code || '').toLowerCase();
  const kind = String(error.type || '').toLowerCase();
  const message = typeof error === 'string' ? error : [error.message, error.data?.message].filter(value => typeof value === 'string').join(' ');
  if (status === 401 || status === 403 || /budget|abort|cancel|context|unauth|credential|invalid_token|invalid_api_key|oauth/.test(code + ' ' + kind) ||
      /\b(?:cancelled|canceled|aborted|token budget|token ceiling|context (?:length|window)|output[- ]token limit|could not authenticate|not signed in|free tier can only be used from within OpenCode)\b/i.test(message)) return false;
  if (quotaCodes.has(code) || quotaCodes.has(kind) || quotaCodes.has(String(error.name || '').toLowerCase())) return true;
  if (status === 429) return !code || code === '429' || code === 'chatgpt_plan_response_failed';
  return /\bprovider request failed \(429\)/i.test(message) ||
    /\b(?:HTTP 429|too many requests|rate[ _-]limit(?:ed|ing|[ _-](?:reached|exceeded|error))|quota[ _-](?:exceeded|exhausted)|exceeded your current quota)\b/i.test(message) ||
    /\b(?:usage limit (?:reached|exceeded)|(?:hit|reached) (?:your|its|a) (?:ChatGPT plan )?usage limit|OpenCode reported a usage limit|you(?:'|’)ve hit your limit)\b/i.test(message);
}

// Internal backoff is bounded and may be guessed. Never show that guess as a
// provider reset time, or replace a weekly reset with the one-day backoff cap.
function retryDelay(error) {
  const milliseconds = error?.retryAfterMs;
  const seconds = error?.retryAfter;
  const delay = typeof milliseconds === 'number' ? milliseconds
    : typeof seconds === 'number' || (typeof seconds === 'string' && /^\d+(?:\.\d+)?$/.test(seconds)) ? Number(seconds) * 1000 : NaN;
  return Number.isFinite(delay) && delay >= 0 ? Math.ceil(delay) : null;
}

export function modelRetryDelayMs(error, now = Date.now()) {
  // The pool can supply an exact reset after the CLI parser assigned a default.
  const until = [error?.resetAt, error?.retryAt].map(timestamp).find(time => time > now && time <= now + maxReportedWait);
  const delay = until === undefined ? retryDelay(error) : until - now;
  return Math.max(1000, Math.min(86_400_000, delay ?? 60_000));
}

function timestamp(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value < 1e11 ? value * 1000 : value;
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(value)
    ? Date.parse(value) : NaN;
}

function messageTiming(detail, now) {
  const message = typeof detail === 'string' ? detail : detail?.message || detail?.result;
  if (typeof message !== 'string') return {};
  const absolute = /\b(resets?(?: at)?|try again at|retry at) (\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d))\b/i.exec(message);
  const relative = /\b(resets? in|try again in|retry (?:in|after)) (\d{1,7}(?:\.\d+)?)\s*(seconds?|s|minutes?|m|hours?|h)\b(?!\s*\d)/i.exec(message);
  if (!absolute && !relative) return {};
  const time = absolute ? timestamp(absolute[2])
    : now + Number(relative[2]) * ({ s: 1000, m: 60000, h: 3600000 })[relative[3][0].toLowerCase()];
  return /^reset/i.test((absolute || relative)[1]) ? { reset: time } : { retry: time };
}

export function providerQuotaTiming(failure, now = Date.now()) {
  const detail = failure?.error && typeof failure.error === 'object' ? failure.error : failure;
  const reset = timestamp(detail?.resetAt ?? detail?.resets_at ?? detail?.reset_at);
  const seconds = detail?.resets_in_seconds;
  const delay = retryDelay(detail) ?? retryDelay(failure);
  const reported = messageTiming(detail, now);
  const current = time => time > now && time <= now + maxReportedWait;
  const resetTime = [reset, Number.isFinite(seconds) ? now + Math.ceil(seconds * 1000) : NaN, reported.reset].find(current);
  const retryAfter = detail?.retryAfter ?? failure?.retryAfter;
  const retryTime = [timestamp(detail?.retryAt), delay !== null ? now + delay : NaN,
    typeof retryAfter === 'string' && /^[A-Za-z]{3}, .+ GMT$/.test(retryAfter) ? Date.parse(retryAfter) : NaN,
    reported.retry].find(current);
  if (current(resetTime)) return { resetAt: new Date(resetTime).toISOString(), retryAfterMs: modelRetryDelayMs({ retryAfterMs: resetTime - now }) };
  if (current(retryTime)) return { retryAt: new Date(retryTime).toISOString(), retryAfterMs: modelRetryDelayMs({ retryAfterMs: retryTime - now }) };
  return { retryAfterMs: modelRetryDelayMs(detail, now) };
}

export function quotaAccountRef(id) {
  return id ? createHash('sha256').update('harness-account:' + id).digest('hex').slice(0, 12) : null;
}

const quotaSources = new Map([
  ['codex-pool', 'Codex LB account'], ['codex', 'Codex CLI sign-in'], ['opencode', 'OpenCode connection'],
  ['grok', 'Grok CLI sign-in'], ['claude-code', 'Claude Code sign-in'], ['provider', 'API connection'], ['local', 'Local AI connection']
]);

// Allowlist only the dispatch identity and provider-supplied times. Link
// callers do not have access to pool IDs, aliases, emails or raw errors.
export function publicJobQuota(quota) {
  if (!quotaSources.has(quota?.source)) return null;
  const iso = value => typeof value === 'string' && Number.isFinite(timestamp(value)) ? new Date(timestamp(value)).toISOString() : null;
  return {
    source: quota.source, accountRef: typeof quota.accountRef === 'string' && /^[0-9a-f]{12}$/.test(quota.accountRef) ? quota.accountRef : null,
    resetAt: iso(quota.resetAt), retryAt: iso(quota.retryAt), backup: quota.backup === true
  };
}

export function dispatchQuota(error, route, poolAccountId, backup) {
  const pooled = route?.harnessId === 'codex' && poolAccountId;
  const source = pooled ? 'codex-pool' : route?.providerId ? 'provider' : route?.harnessId || 'local';
  return publicJobQuota({ source, accountRef: quotaAccountRef(pooled || route?.providerId),
    resetAt: error.resetAt, retryAt: error.retryAt, backup: Boolean(backup) });
}

export function jobQuotaMessage(quota) {
  const account = quotaSources.get(quota.source) + (quota.accountRef ? ' #' + quota.accountRef : ' (account identity unavailable)');
  const timing = quota.resetAt ? 'The reported reset is at ' + quota.resetAt + '.' : quota.retryAt
    ? 'Provider recommends retrying at ' + quota.retryAt + '. Exact reset unknown.' : 'No reset time was reported.';
  const recovery = quota.source === 'codex-pool' ? 'Check the assigned account in Connections → Codex CLI.' : 'Check usage in Connections.';
  return (quota.backup ? 'The primary model was limited. Backup ' : '') + account + ' reached a usage limit. ' +
    timing + ' ' + recovery + ' Review any partial work before submitting a new job after reset or switching to another authorized connection.';
}

// The profile stays on its primary. Only an actual failed model call can switch
// this turn. Never retry the surrounding workbench, task or conversation.
const cooldowns = new WeakMap();
const limitKey = value => createHash('sha256').update('model-limit:v1:' + JSON.stringify(value)).digest('hex');

// Keep the internal wait separate from evidence of a provider-specified time.
// Never serialize provider errors, account IDs, credentials or CLI output.
export function modelAttemptLimit(error, now = Date.now()) {
  if (!isModelQuotaError(error)) return null;
  const account = error.accountLimited === true || isAccountQuotaCode(error.code) || isAccountQuotaCode(error.type);
  for (const reported of ['resetAt', 'retryAt']) {
    const until = timestamp(error[reported]);
    if (until > now && until <= now + maxReportedWait) return { account, until, reported };
  }
  return { account, until: now + modelRetryDelayMs(error, now) };
}

function keepLatest(limits, key, limit) {
  if (!(limits.get(key)?.until >= limit.until)) limits.set(key, limit);
}

// Seed the existing routing cache once per loaded workspace. Only a failed
// dispatch or an explicit pool preflight refusal can extend a cooldown.
function restoreLimits(workspace, limits, now) {
  const read = row => {
    const saved = row?.modelCooldown;
    if (typeof saved?.key !== 'string' || !/^[a-f0-9]{64}$/.test(saved.key) ||
        !Number.isSafeInteger(saved.until) || saved.until <= now) return;
    const at = timestamp(row.createdAt);
    const reported = saved.reported;
    if (reported !== undefined && reported !== 'resetAt' && reported !== 'retryAt') return;
    if (!Number.isFinite(at) || at > now || saved.until - at > (reported ? maxReportedWait : 86_400_000)) return;
    keepLatest(limits, saved.key, { until: saved.until, reported });
  };
  for (const row of Array.isArray(workspace.usage) ? workspace.usage : []) {
    if (row?.attemptStatus === 'failed' || row?.attemptStatus === 'rejected') read(row);
  }
  for (const receipt of Array.isArray(workspace.receipts) ? workspace.receipts : []) {
    if (receipt?.action === 'model:quota-wait' && receipt.status === 'failed' &&
        receipt.source === 'provider' && receipt.failureKind === 'model limit') read(receipt);
  }
}

// Share a cooldown only inside the current connection/workspace. An ordinary
// rate limit can affect just one model. Only explicit account exhaustion rules
// out other models on that same account and workspace.
function routeLimits(scope, agent, model, workspace) {
  const owner = workspace || scope;
  let limits = cooldowns.get(owner);
  const now = Date.now();
  if (!limits) {
    limits = new Map();
    if (workspace) restoreLimits(workspace, limits, now);
    cooldowns.set(owner, limits);
  }
  for (const [key, limit] of limits) if (limit.until <= now) limits.delete(key);
  const harnessId = /^harness:([^:]+)/.exec(model)?.[1];
  const pool = harnessId === 'codex' && agent?.codexPoolAccountId;
  const providerId = /^provider:([^:]+):/.exec(model)?.[1];
  const accountKey = pool ? limitKey(['codex', pool, agent.codexPoolWorkspaceRef || ''])
    : providerId ? limitKey(['provider', providerId, scope.createdAt || '', scope.quotaRevision || 0,
      scope.chatGPTWorkspaceKey || scope.chatGPTWorkspaceRef || '']) : null;
  const modelKey = accountKey ? limitKey([accountKey, model]) : model;
  const keyFor = limit => limit.account && accountKey ? accountKey : modelKey;
  let recorded;
  return {
    bindCooldown(row, limit) {
      if (!limit || !Number.isSafeInteger(limit.until)) return;
      recorded = limit;
      const key = keyFor(limit);
      const wait = { until: limit.until, ...(['resetAt', 'retryAt'].includes(limit.reported) && { reported: limit.reported }) };
      // Block concurrent callers before the asynchronous ledger save, even
      // when the save later fails. Only stable account identities persist.
      keepLatest(limits, key, wait);
      if (accountKey) row.modelCooldown = { key, ...wait };
    },
    current() {
      const specific = limits.get(modelKey);
      const shared = accountKey && limits.get(accountKey);
      const limit = shared && (!specific || shared.until > specific.until) ? shared : specific;
      if (limit && !limit.quota && (harnessId || providerId)) {
        const timing = limit.reported ? { [limit.reported]: new Date(limit.until).toISOString() } : {};
        limit.quota = dispatchQuota(timing, { harnessId, providerId }, pool, false);
      }
      return limit?.until > Date.now() ? limit : null;
    },
    remember(error) {
      const limit = recorded || modelAttemptLimit(error);
      keepLatest(limits, keyFor(limit), { until: limit.until, reported: limit.reported, quota: publicJobQuota(error.quota) });
    }
  };
}

function roleQuota(limit, backup) {
  return limit?.quota ? { ...limit.quota, backup } : null;
}

// The time and the account shown to the owner must describe the same route.
// A shared account limit also blocks the backup without ever dispatching it.
function nextRoute(primary, backup) {
  const useBackup = Boolean(primary && backup && backup.until < primary.until);
  const next = useBackup ? backup : primary;
  return {
    retryAfterMs: Math.max(1, (next?.until ?? Date.now()) - Date.now()),
    quota: roleQuota(next, useBackup)
  };
}

function waitMessage({ retryAfterMs, quota }) {
  const when = quota?.resetAt || quota?.retryAt;
  if (when) return (quota.backup ? 'Backup' : 'Primary') +
    (quota.resetAt ? ' reset reported for ' : ' retry suggested for ') + when + '.';
  return `Try again in ${Math.ceil(retryAfterMs / 1000)} seconds.`;
}

function assertAvailable(limit) {
  if (!limit) return;
  const wait = nextRoute(limit);
  throw Object.assign(new Error('This model reached its limit. ' + waitMessage(wait)),
    { code: 'PROVIDER_RATE_LIMITED', status: 429, ...wait });
}

// Assistant, preview and local extraction use the selected connection only.
// They share the profile dispatch cache without inheriting a profile's backup.
export function directModelQuota(workspace, model, provider) {
  const route = routeLimits(provider || workspace, null, model, workspace);
  const check = () => assertAvailable(route.current());
  check();
  return { check, bindCooldown: route.bindCooldown };
}

export async function withQuotaFallback({ agent, primary, backup, signal, attempt, onSwitch, scopeFor = () => agent, workspace }) {
  signal?.throwIfAborted();
  const first = routeLimits(scopeFor(primary), agent, primary, workspace);
  const spare = backup && backup !== primary ? routeLimits(scopeFor(backup), agent, backup, workspace) : null;
  const previous = first.current();
  let rejected;
  const markRejected = error => {
    // A backend may report generated tokens even without a visible reply.
    // Propagate the guard to task recovery as well as this turn's fallback.
    if (error?.outputTokens > 0 && !error.noModelFallback) error.noModelFallback = true;
    rejected = error;
  };
  function rememberLimit(route, error) {
    if (!error || error !== rejected || signal?.aborted || !isModelQuotaError(error)) return false;
    route.remember(error);
    return true;
  }
  if (!previous) {
    try {
      return await attempt(primary, markRejected, first.bindCooldown);
    } catch (error) {
      if (!rememberLimit(first, error) || error.noModelFallback || !spare) throw error;
    }
  } else if (!spare) assertAvailable(previous);
  signal?.throwIfAborted();
  const blocked = spare.current();
  if (blocked) {
    const wait = nextRoute(first.current(), blocked);
    throw Object.assign(new Error('Both the primary and backup models reached their limits. ' + waitMessage(wait)),
      { code: 'PROVIDER_RATE_LIMITED', status: 429, ...wait });
  }
  onSwitch(Boolean(previous));
  rejected = undefined;
  try {
    return await attempt(backup, markRejected, spare.bindCooldown);
  } catch (error) {
    if (signal?.aborted || error?.name === 'AbortError') throw error;
    const limited = rememberLimit(spare, error);
    const wait = limited && nextRoute(first.current(), spare.current());
    throw Object.assign(new Error('The primary model reached its limit. The backup could not finish. ' + (wait ? waitMessage(wait) : error.message),
      { cause: error }), { code: error.code, status: error.status,
        ...(wait && { ...wait, code: 'PROVIDER_RATE_LIMITED', status: 429 }),
        ...(error.noModelFallback && { noModelFallback: true }) });
  }
}
