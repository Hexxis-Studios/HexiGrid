// Adapter for the separately installed MIT-licensed Codex LB. Credentials stay upstream.
import { providerQuotaTiming, quotaAccountRef } from './model-quota.mjs';
const strategies = new Set(['usage_weighted', 'round_robin', 'capacity_weighted', 'relative_availability', 'fill_first', 'sequential_drain', 'reset_drain', 'single_account']);
const reasoningEfforts = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
const fail = (message, status = 502) => Object.assign(new Error(message), { status });
const text = value => typeof value === 'string' ? value.slice(0, 160) : null;
const number = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const percent = value => number(value) !== null && value <= 100 ? value : null;
const boolean = value => typeof value === 'boolean' ? value : null;
const assignmentStatuses = new Set(['active', 'rate_limited', 'quota_exceeded']);
const windowMinutes = value => Number.isSafeInteger(value) && value > 0 ? value : null;
const additionalWindow = value => {
  const used = number(value?.usedPercent);
  const minutes = windowMinutes(value?.windowMinutes);
  const resetEpoch = Number.isSafeInteger(value?.resetAt) && value.resetAt > 0 && value.resetAt <= 8_640_000_000
    ? value.resetAt : null;
  // Keep only a current, bounded allowance. Codex LB can retain historical
  // feature counters such as gpt-reserve with a reset time from weeks ago;
  // treating their old zero-use value as 100% remaining fabricates capacity.
  if (used === null || resetEpoch === null || resetEpoch * 1000 <= Date.now()) return null;
  return {
    remaining: Math.max(0, 100 - Math.min(100, used)),
    resetAt: new Date(resetEpoch * 1000).toISOString(),
    windowMinutes: minutes
  };
};
export function modelPoolAddress(value = 'http://127.0.0.1:2455') {
  const url = new URL(value);
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password || url.search || url.hash || url.pathname !== '/') throw fail('The model pool must use a numeric loopback HTTP address without credentials or a path.', 400);
  return url.origin;
}
export function publicPoolSettings(raw) {
  return { routingStrategy: strategies.has(raw.routingStrategy) ? raw.routingStrategy : null,
    stickyThreadsEnabled: raw.stickyThreadsEnabled === true,
    version: Number.isSafeInteger(raw.version) ? raw.version : null };
}
export function publicPoolAccounts(raw) {
  if (!Array.isArray(raw.accounts)) throw fail('The model pool returned an invalid account list.');
  return raw.accounts.map(account => {
    const id = text(account.accountId);
    const label = text(account.alias) || text(account.displayName) || (id ? `Pool account · ${id.slice(-8)}` : 'Pool account');
    return ({ id, label, accountRef: quotaAccountRef(id),
    plan: text(account.planType), seatType: text(account.seatType), workspaceLabel: text(account.workspaceLabel),
    status: text(account.status), routingPolicy: text(account.routingPolicy),
    assignable: assignmentStatuses.has(account.status),
    remaining: { primary: percent(account.usage?.primaryRemainingPercent), secondary: percent(account.usage?.secondaryRemainingPercent), monthly: percent(account.usage?.monthlyRemainingPercent) },
    resets: { primary: text(account.resetAtPrimary), secondary: text(account.resetAtSecondary), monthly: text(account.resetAtMonthly) },
    windowMinutes: { primary: windowMinutes(account.windowMinutesPrimary), secondary: windowMinutes(account.windowMinutesSecondary), monthly: windowMinutes(account.windowMinutesMonthly) },
    credits: { available: boolean(account.creditsHas), unlimited: boolean(account.creditsUnlimited), balance: number(account.creditsBalance), unit: 'provider-credits' },
    additionalQuotas: (Array.isArray(account.additionalQuotas) ? account.additionalQuotas : []).slice(0, 50).map(quota => ({
      label: text(quota.displayLabel) || text(quota.limitName) || text(quota.meteredFeature) || 'Additional allowance',
      primary: additionalWindow(quota.primaryWindow), secondary: additionalWindow(quota.secondaryWindow)
    })),
    requests: number(account.requestUsage?.requestCount), tokens: number(account.requestUsage?.totalTokens),
    estimatedCostUsd: number(account.requestUsage?.totalCostUsd) });
  });
}
// A non-empty allowance's reset is unrelated to the rejection. If several
// windows are exhausted, the account needs all of them to be available again.
function exhaustedReset(account, workspace) {
  const windows = workspace?.usage ? [workspace.usage.primary, workspace.usage.secondary]
    : ['Primary', 'Secondary', 'Monthly'].map(period => ({
      remaining: account.usage?.[period.toLowerCase() + 'RemainingPercent'], resetAt: account['resetAt' + period]
    }));
  const resets = windows.filter(window => window?.remaining === 0)
    .map(window => providerQuotaTiming({ resetAt: window.resetAt }).resetAt);
  return resets.length && resets.every(Boolean) ? resets.sort().at(-1) : null;
}

export function publicPoolWorkspaces(raw) {
  if (!raw) return { supported: false, status: 'unavailable', workspaces: [] };
  const safeWindow = value => value ? { remaining: percent(value.remaining), minutes: windowMinutes(value.minutes), resetAt: text(value.resetAt) } : null;
  return {
    supported: true,
    routingSupported: raw.routingSupported === true,
    status: ['checked', 'sign_in_needed', 'unavailable', 'missing'].includes(raw.status) ? raw.status : 'unavailable',
    checkedAt: text(raw.checkedAt),
    workspaces: (Array.isArray(raw.workspaces) ? raw.workspaces : []).filter(workspace => workspace && typeof workspace === 'object').map(workspace => ({
      reference: typeof workspace.reference === 'string' && /^[a-f0-9]{64}$/.test(workspace.reference) ? workspace.reference : null,
      name: text(workspace.name), plan: text(workspace.plan), structure: text(workspace.structure),
      selected: workspace.selected === true, available: workspace.available === true,
      usage: workspace.usage ? {
        plan: text(workspace.usage.plan), primary: safeWindow(workspace.usage.primary), secondary: safeWindow(workspace.usage.secondary),
        additional: (Array.isArray(workspace.usage.additional) ? workspace.usage.additional : []).filter(quota => quota && typeof quota === 'object').map(quota => ({ label: text(quota.label), primary: safeWindow(quota.primary), secondary: safeWindow(quota.secondary) })),
        credits: { available: boolean(workspace.usage.credits?.available), unlimited: boolean(workspace.usage.credits?.unlimited), balance: number(workspace.usage.credits?.balance) }
      } : null
    }))
  };
}
export function createModelPool({ address, fetcher = fetch } = {}) {
  const baseUrl = modelPoolAddress(address);
  // Codex LB allows only one pending device flow. Keep its short-lived code
  // in memory so another authenticated window can resume the same flow.
  let pendingSignIn = null, startingSignIn = null;
  async function request(path, options = {}, { optional = false } = {}) {
    let response;
    try { response = await fetcher(baseUrl + path, { ...options, redirect: 'error', signal: options.signal || AbortSignal.timeout(10000), headers: { 'content-type': 'application/json' } }); }
    catch { throw fail('Local model pool is unavailable. Start its local launcher and refresh.'); }
    if (optional && [404, 405].includes(response.status)) return null;
    if (!response.ok) throw fail([401, 403].includes(response.status) ? 'Unlock the model pool dashboard on this computer before managing it.' : response.status === 409 ? 'Pool settings changed. Refresh before saving.' : `Model pool returned HTTP ${response.status}.`, response.status === 409 ? 409 : 502);
    const length = Number(response.headers.get('content-length'));
    if (length > 2 * 1024 * 1024) throw fail('Model pool response is too large.');
    // Bound decoded bytes even if the server omits Content-Length.
    const reader = response.body.getReader(); let bytes = 0; const chunks = [];
    try { for (;;) { const { done, value } = await reader.read(); if (done) break; bytes += value.length; if (bytes > 2 * 1024 * 1024) throw fail('Model pool response is too large.'); chunks.push(value); } }
    finally { await reader.cancel().catch(() => {}); }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw fail('Model pool returned invalid JSON.'); }
  }
  async function verifyPinnedTarget({ accountId, workspaceRef = '', model, reasoningEffort }, { forAssignment = false, forWorker = false } = {}) {
    if (typeof accountId !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(accountId)
      || typeof workspaceRef !== 'string' || (workspaceRef !== '' && !/^[a-f0-9]{64}$/.test(workspaceRef))
      || typeof model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(model)
      || typeof reasoningEffort !== 'string' || !reasoningEfforts.has(reasoningEffort)) {
      throw fail('Choose one pool account, Codex model and supported thinking level.', 400);
    }
    const [accountResult, catalogResult, workspaceResult] = await Promise.all([
      request('/api/accounts'), request('/backend-api/codex/models'),
      workspaceRef ? request(`/api/hexigrid/accounts/${encodeURIComponent(accountId)}/workspaces`, {}, { optional: true }) : Promise.resolve(null)
    ]);
    const accounts = Array.isArray(accountResult) ? accountResult : accountResult.accounts;
    if (!Array.isArray(accounts)) throw fail('The model pool returned an invalid account list.');
    const account = accounts.find(item => item?.accountId === accountId);
    if (!account) throw fail('The selected Codex LB account is no longer available. Refresh the pool account list.', 409);
    const workspaceStatus = workspaceRef ? publicPoolWorkspaces(workspaceResult) : null;
    const workspace = workspaceStatus?.workspaces.find(item => item.reference === workspaceRef && item.available);
    const resetAt = exhaustedReset(account, workspace);
    if (account.status !== 'active') {
      if (!assignmentStatuses.has(account.status)) throw fail('The selected Codex LB account is unavailable. Check its sign-in and status in the Codex CLI tab.', 409);
      if (!forAssignment) throw Object.assign(fail('The assigned Codex LB account has reached a usage limit. Try again after its quota resets.', 409),
        { code: 'PROVIDER_RATE_LIMITED', accountLimited: true, ...providerQuotaTiming({ resetAt }) });
    }
    if (workspaceRef) {
      if (workspaceStatus.routingSupported !== true || !workspace) {
        throw fail('This Codex workspace is not currently available for agent turns. Refresh workspaces and choose an available workspace.', 409);
      }
    }
    const models = Array.isArray(catalogResult) ? catalogResult : Array.isArray(catalogResult.data) ? catalogResult.data : catalogResult.models;
    if (!Array.isArray(models)) throw fail('The model pool returned an invalid Codex model catalog.');
    const selected = models.find(item => item?.id === model);
    if (!selected) throw fail('The selected Codex model is not supported by the connected pool.', 409);
    const supported = selected.metadata?.supported_reasoning_levels;
    if (!Array.isArray(supported) || !supported.some(item => String(item?.effort || '').toLowerCase() === reasoningEffort)) {
      throw fail('The selected Codex model does not support this thinking level.', 409);
    }
    return { accountId, ...(workspaceRef ? { workspaceRef } : {}), model, reasoningEffort, ...(forWorker && resetAt ? { resetAt } : {}) };
  }
  async function revokeWorkerKey(keyId) {
    if (typeof keyId !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(keyId)) throw fail('The temporary pool key reference is invalid.', 400);
    let response;
    try {
      response = await fetcher(`${baseUrl}/api/api-keys/${encodeURIComponent(keyId)}`, {
        method: 'DELETE', redirect: 'error', signal: AbortSignal.timeout(10000)
      });
    } catch { throw fail('Could not revoke the temporary Codex LB key. It will expire automatically within ten minutes.'); }
    if (response.status === 404 || response.status === 204 || response.ok) return true;
    throw fail(`The temporary Codex LB key could not be revoked (HTTP ${response.status}); it will expire automatically within ten minutes.`);
  }
  return {
    baseUrl,
    async startSignIn(accountId, method = 'device') {
      if (accountId && !/^[A-Za-z0-9_-]{1,120}$/.test(accountId)) throw fail('Invalid account selection.', 400);
      if (!['device', 'browser'].includes(method)) throw fail('Choose a supported sign-in method.', 400);
      if (startingSignIn) await startingSignIn;
      if (pendingSignIn && pendingSignIn.expiresAt <= Date.now()) pendingSignIn = null;
      if (pendingSignIn) {
        const existing = pendingSignIn;
        const state = await request('/api/oauth/status?flowId=' + encodeURIComponent(existing.flow.flowId));
        if (pendingSignIn !== existing) return this.startSignIn(accountId, method);
        if (['success', 'error'].includes(state.status)) pendingSignIn = null;
        else if (state.status !== 'pending') throw fail('The pool could not confirm the current sign-in status. Check it before starting another.', 409);
      }
      if (pendingSignIn) {
        if (pendingSignIn.accountId !== (accountId || '') || pendingSignIn.requestedMethod !== method) throw fail('Finish the current Codex account sign-in before starting another.', 409);
        return { ...pendingSignIn.flow };
      }
      let startedFlow;
      const start = (async () => {
        const flow = await request('/api/oauth/start', {method:'POST', body:JSON.stringify({forceMethod:method, ...(accountId ? {accountId} : {})})});
        const actualMethod = flow.method === 'browser' ? 'browser' : 'device';
        let url;
        try { url = new URL(actualMethod === 'browser' ? flow.authorizationUrl : flow.verificationUrl); } catch { throw fail('The pool did not return a valid OpenAI sign-in.'); }
        if (url.origin !== 'https://auth.openai.com' || !flow.flowId || (actualMethod === 'device' && (!flow.userCode || !flow.deviceAuthId))) throw fail('The pool did not return a valid OpenAI sign-in.');
        const seconds = Number.isFinite(flow.expiresInSeconds) && flow.expiresInSeconds > 0 ? Math.min(flow.expiresInSeconds, 1200) : actualMethod === 'browser' ? 900 : 1200;
        startedFlow = { url: url.href, code: actualMethod === 'device' ? flow.userCode : '', flowId: flow.flowId, method: actualMethod, expiresAt: Date.now() + seconds * 1000 };
        pendingSignIn = { accountId: accountId || '', requestedMethod: method, expiresAt: startedFlow.expiresAt, flow: startedFlow };
        if (actualMethod === 'device') await request('/api/oauth/complete', {method:'POST',body:JSON.stringify({flowId:flow.flowId,deviceAuthId:flow.deviceAuthId,userCode:flow.userCode})});
      })();
      startingSignIn = start;
      try { await start; } finally { if (startingSignIn === start) startingSignIn = null; }
      return { ...startedFlow };
    },
    async submitSignInCallback(flowId, callbackUrl) {
      if (!pendingSignIn || pendingSignIn.flow.flowId !== flowId || pendingSignIn.flow.method !== 'browser' || pendingSignIn.expiresAt <= Date.now()) throw fail('This browser sign-in is no longer active.', 409);
      let url;
      try { url = new URL(callbackUrl); } catch { throw fail('Paste the complete local callback URL.', 400); }
      if (url.origin !== 'http://localhost:1455' || url.pathname !== '/auth/callback' || url.username || url.password || url.hash || !url.searchParams.get('state') || (!url.searchParams.get('code') && !url.searchParams.get('error'))) throw fail('Paste the complete local callback URL from the sign-in page.', 400);
      const result = await request('/api/oauth/manual-callback', { method: 'POST', body: JSON.stringify({ flowId, callbackUrl: url.href }) });
      if (result.status === 'success') { if (pendingSignIn?.flow.flowId === flowId) pendingSignIn = null; return { status: 'success' }; }
      return { status: 'error', message: 'The callback could not complete sign-in. Start again or check the selected account.' };
    },
    async signInStatus(flowId) {
      if (!/^[A-Za-z0-9_-]{1,160}$/.test(flowId)) throw fail('Invalid sign-in reference.',400);
      const result = await request('/api/oauth/status?flowId='+encodeURIComponent(flowId));
      if (result.status === 'pending' && pendingSignIn?.flow.flowId === flowId && pendingSignIn.expiresAt <= Date.now()) {
        pendingSignIn = null;
        return { status: 'error', message: 'The sign-in expired. Start again to connect.' };
      }
      if (['success', 'error'].includes(result.status) && pendingSignIn?.flow.flowId === flowId) pendingSignIn = null;
      const reason = typeof result.errorMessage === 'string' ? result.errorMessage : '';
      const message = reason.startsWith('The account you signed in as is not the one being re-authenticated.')
        ? 'This is a different account from the one being reauthorized. Sign in with the original account and try again.'
        : reason.startsWith('Multiple accounts match the authenticated identity.')
          ? 'The pool found multiple matching accounts. Review the duplicate entries before retrying.'
          : '';
      return {status:result.status, message};
    },
    verifyPinnedTarget,
    async createWorkerKey(input) {
      const target = await verifyPinnedTarget(input, { forWorker: true });
      const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
      let created;
      try {
        created = await request('/api/api-keys', { method: 'POST', body: JSON.stringify({
          name: 'HexiGrid Codex turn', assignedAccountIds: [target.accountId], allowedModels: [target.model],
          enforcedModel: target.model, enforcedReasoningEffort: target.reasoningEffort, expiresAt
        }) });
      } catch {
        throw fail('Codex LB did not confirm whether it created the temporary key. Check the pool’s API keys. No model request was sent.');
      }
      const keyId = typeof created?.id === 'string' ? created.id : '';
      const assigned = created?.assignedAccountIds;
      const actualExpiry = typeof created?.expiresAt === 'string' ? Date.parse(created.expiresAt) : NaN;
      const valid = typeof created?.key === 'string' && created.key.length > 0
        && Number.isFinite(actualExpiry) && actualExpiry > Date.now() && actualExpiry <= Date.parse(expiresAt)
        && created.accountAssignmentScopeEnabled === true
        && Array.isArray(assigned) && assigned.length === 1 && assigned[0] === target.accountId
        && Array.isArray(created.allowedModels) && created.allowedModels.length === 1 && created.allowedModels[0] === target.model
        && created.enforcedModel === target.model
        && String(created.enforcedReasoningEffort || '').toLowerCase() === target.reasoningEffort;
      if (!valid || !keyId) {
        if (!keyId) throw fail('Codex LB did not return a key reference, so cleanup could not be confirmed. Check the pool’s API keys. No model request was sent.');
        if (keyId) {
          try { await revokeWorkerKey(keyId); }
          catch { throw fail('Codex LB did not confirm a safely scoped temporary key, and cleanup failed. Check the pool’s API keys. No model request was sent.'); }
        }
        throw fail('Codex LB did not confirm an account-scoped, time-limited key for this agent turn. No model request was sent.');
      }
      return { id: keyId, key: created.key, expiresAt, accountId: target.accountId, workspaceRef: target.workspaceRef, model: target.model, reasoningEffort: target.reasoningEffort,
        ...(target.resetAt ? { resetAt: target.resetAt } : {}) };
    },
    async revokeWorkerKey(keyId) { return revokeWorkerKey(keyId); },
    async removeAccount(accountId) {
      if (typeof accountId !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(accountId)) throw fail('Choose a valid account from the connected pool.', 400);
      const current = await request('/api/accounts');
      if (!Array.isArray(current.accounts) || !current.accounts.some(account => account?.accountId === accountId)) {
        throw fail('This account is no longer in Codex LB. Refresh the pool and try again.', 404);
      }
      const result = await request(`/api/accounts/${encodeURIComponent(accountId)}?delete_history=false`, { method: 'DELETE' });
      if (result?.status !== 'deleted') throw fail('Codex LB did not confirm that the account was removed.');
      return { accountId, historyDeleted: false };
    },
    async workspaces(accountId) {
      if (typeof accountId !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(accountId)) throw fail('Choose a valid account from the connected pool.', 400);
      const data = await request(`/api/hexigrid/accounts/${encodeURIComponent(accountId)}/workspaces`,
        { signal: AbortSignal.timeout(120000) }, { optional: true });
      return publicPoolWorkspaces(data);
    },
    async status() {
      const [overview, accounts, settings] = await Promise.all([request('/api/dashboard/overview?timeframe=7d'), request('/api/accounts'), request('/api/settings')]);
      return { engine: 'codex-lb', baseUrl, inferenceBaseUrl: baseUrl + '/v1', observedAt: new Date().toISOString(), accounts: publicPoolAccounts(accounts), settings: publicPoolSettings(settings),
        usage: { timeframe: '7d', lastSyncAt: text(overview.lastSyncAt), requests: number(overview.summary?.metrics?.requests), tokens: number(overview.summary?.metrics?.tokens), cachedInputTokens: number(overview.summary?.metrics?.cachedInputTokens), errors: number(overview.summary?.metrics?.errorCount), estimatedCostUsd: number(overview.summary?.cost?.totalUsd) },
        notice: 'Allowances are shown for each reported workspace. The pool uses the workspace marked “Used by pool”.' };
    },
    async updateRouting(input, authorize = () => {}) {
      if (!input || Object.keys(input).some(key => !['routingStrategy', 'stickyThreadsEnabled', 'expectedVersion', 'approved'].includes(key))) throw fail('Only routing strategy and sticky conversations can be changed here.', 400);
      if (!strategies.has(input.routingStrategy) || typeof input.stickyThreadsEnabled !== 'boolean' || !Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) throw fail('Provide a valid strategy, sticky setting and the current pool settings version.', 400);
      // Single-account selection requires an account picker, not an implicit upstream default.
      if (input.routingStrategy === 'single_account') throw fail('Select a single account in the pool dashboard first; this control manages shared-pool routing.', 400);
      authorize();
      const current = await request('/api/settings');
      authorize();
      if (current.version !== input.expectedVersion) throw fail('Pool settings changed. Refresh before saving.', 409);
      const result = await request('/api/settings', { method: 'PUT', body: JSON.stringify({ routingStrategy: input.routingStrategy, stickyThreadsEnabled: input.stickyThreadsEnabled, expectedVersion: input.expectedVersion }) });
      return publicPoolSettings(result);
    }
  };
}
