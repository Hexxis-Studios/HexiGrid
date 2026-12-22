import { CHATGPT_PLAN_STYLE } from '../public/chatgpt-plan.mjs';
import { isOnDeviceProvider } from './on-device.mjs';
import { commitProviderLimitPatch } from './provider-limits.mjs';
import { requiresProviderKey, testProviderConnection, validateProvider } from './providers.mjs';

// Sync transfers the account description, never its device credential.
const alreadyDisconnected = provider =>
  provider.requiresLocalApproval === true && provider.enabled === false && provider.hasKey === false;

export async function handleProviderSettingsRequest(req, res, {
  pathname, method, json, readBody, getState, isHostRequest, authenticatedMemoryOwner, assertCurrentMemoryOwner,
  accountSessionsByStyle, chatGPTSessions, accountUpdates, credentialVault, firstAllowedModelId, modelProviderSecret,
  cleanString, id, now, addReceipt, addActivity, saveState, safeProviderRecord
}) {
  if (pathname === '/api/providers' && method === 'POST') {
    if (!isHostRequest(req)) return json(res,403,{error:'Manage API keys on the host computer until encrypted device connections are configured.'});
    const body = await readBody(req);
    if (accountSessionsByStyle.has(body.apiStyle)) return json(res, 400, { error: 'Use the provider’s account sign-in.' });
    let config;
    try { config = validateProvider(body); } catch(error) { return json(res,400,{error:error.message}); }
    if (body.apiKey) await credentialVault.requireForConnection();
    config.capabilities = Array.isArray(body.capabilities) ? body.capabilities.filter((item) => ['chat', 'image', 'speech', 'realtime'].includes(item)) : ['chat'];
    if (!config.capabilities.length) config.capabilities = ['chat'];
    let discovery = null;
    if (!config.modelIds.length) {
      try { discovery = await testProviderConnection(config, cleanString(body.apiKey).slice(0, 4000)); }
      catch (error) { return json(res, 502, { error: error.message }); }
      if (!discovery.models.length) return json(res, 422, { error: 'The service connected but did not list its models. Open Advanced settings and enter the model ID supplied by that service.' });
      config.modelIds = discovery.models;
      if (discovery.modelKinds) config.modelKinds = discovery.modelKinds;
    }
    const provider = { ...config, id:id('provider'), hasKey:Boolean(body.apiKey), createdAt:now(), lastCheckedAt: discovery ? now() : undefined, lastError: '' };
    if (body.apiKey) await credentialVault.set(provider.id,body.apiKey);
    getState().providers.push(provider);
    addReceipt({ action: `provider:${provider.id}:connect`, capability: 'network_read', risk: provider.local ? 'low' : 'medium', status: 'completed', detail: discovery ? `${provider.name} connected and reported ${provider.modelIds.length} models.` : `${provider.name} was configured with owner-supplied model IDs.`, source: 'provider' });
    addActivity('connection', discovery ? `${provider.name} connected and its current models were discovered.` : `${provider.name} was added with manually supplied models.`);
    await saveState();
    return json(res,201,{provider: safeProviderRecord(provider)});
  }
  const providerMatch = pathname.match(/^\/api\/providers\/([a-zA-Z0-9-]+)(?:\/(test|key|limits|remove|plan))?$/);
  if (providerMatch) {
    if (method === 'PATCH' && providerMatch[2] === 'limits' && (!isHostRequest(req) || !authenticatedMemoryOwner(req))) {
      return json(res, 403, { error: 'Only the authenticated owner on the host computer can change provider token limits.' });
    }
    const provider = getState().providers.find(item => item.id === providerMatch[1]);
    if (!provider) return json(res,404,{error:'Provider not found.'});
    if (method === 'PATCH' && providerMatch[2] === 'plan') {
      const owner = authenticatedMemoryOwner(req);
      if (!isHostRequest(req) || !owner) return json(res, 403, { error: 'Sign in locally as the owner to label this plan.' });
      if (provider.apiStyle !== CHATGPT_PLAN_STYLE) return json(res, 409, { error: 'Choose a ChatGPT connection.' });
      const workspace = getState();
      const plan = (await readBody(req))?.plan;
      if (typeof plan !== 'string' || (plan !== '' && !Object.hasOwn(globalThis.HexiGridModelCostPolicy.chatGPTPlanLabels, plan))) {
        return json(res, 400, { error: 'Choose an account plan from the list.' });
      }
      const assertActive = () => {
        assertCurrentMemoryOwner(req, owner, workspace);
        if (!workspace.providers.includes(provider)) throw Object.assign(new Error('The saved connection changed.'), { status: 409 });
      };
      const apply = target => {
        target.providers.find(item => item.id === provider.id).chatGPTPlanLabel = plan;
        return target;
      };
      try {
        await saveState({ assertAuthorized: assertActive, prepareSnapshot: apply, commit: () => apply(workspace) });
        return json(res, 200, { provider: safeProviderRecord(provider) });
      } catch (error) {
        return json(res, error.status || 500, { error: error.message });
      }
    }
    if (method === 'PATCH' && providerMatch[2] === 'limits') {
      if (isOnDeviceProvider(provider)) return json(res, 409, { error: 'Token limits cannot be edited for this on-device provider.' });
      let body;
      try { body = await readBody(req); }
      catch (error) { return json(res, 400, { error: error.message }); }
      try {
        const result = await commitProviderLimitPatch(getState(), provider, body, { addReceipt, saveState });
        return json(res, 200, { provider: safeProviderRecord(result.provider), receipt: result.receipt });
      } catch (error) {
        const status = error.status || 500;
        return json(res, status, { error: error.message });
      }
    }
    if (method === 'DELETE' && providerMatch[2] === 'remove' && provider.apiStyle === CHATGPT_PLAN_STYLE) {
      const owner = authenticatedMemoryOwner(req);
      if (!owner || !isHostRequest(req)) return json(res, 403, { error: 'Remove this connection on its device.' });
      if (accountUpdates.has(provider.id)) return json(res, 409, { error: 'Wait for the account update, then remove it.' });
      const workspace = getState();
      const resetDefault = value => String(value || '').startsWith(`provider:${provider.id}:`);
      const assertActive = () => {
        assertCurrentMemoryOwner(req, owner, workspace);
        if (!workspace.providers.includes(provider)) throw Object.assign(new Error('The account changed before removal.'), { status: 409 });
      };
      accountUpdates.add(provider.id);
      try {
        const localLogin = !alreadyDisconnected(provider);
        if (localLogin) await credentialVault.requireForConnection();
        assertActive();
        const receipt = addReceipt({ action: `provider:${provider.id}:remove`, capability: 'manage_sessions',
          risk: 'medium', status: 'completed', detail: 'ChatGPT connection removed. Agent profiles and chats were kept.', source: 'provider' }, { receipts: [] });
        const apply = target => {
          target.providers = target.providers.filter(item => item.id !== provider.id);
          if (resetDefault(target.settings.model)) target.settings.model = '';
          target.receipts = [receipt, ...(target.receipts || [])].slice(0, 10000);
          return target;
        };
        const commit = () => saveState({ assertAuthorized: assertActive, prepareSnapshot: apply, commit: () => apply(workspace) });
        if (localLogin) await chatGPTSessions.forget(provider.id, commit);
        else await commit();
        return json(res, 200, { ok: true, defaultModel: workspace.settings.model });
      } catch (error) {
        return json(res, error.status || 500, { error: error.message });
      } finally { accountUpdates.delete(provider.id); }
    }
    if (method === 'DELETE' && !providerMatch[2]) {
      const prefix = `provider:${provider.id}:`;
      const resetDefault = String(getState().settings.model || '').startsWith(prefix);
      const affectedAgents = getState().agents.filter(item => item.model?.startsWith(prefix)).length;
      const sessions = accountSessionsByStyle.get(provider.apiStyle);
      if (sessions && (!isHostRequest(req) || !authenticatedMemoryOwner(req))) return json(res, 403, { error: 'Disconnect this account on its device.' });
      if (sessions) {
        if (accountUpdates.has(provider.id)) return json(res, 409, { error: 'Wait for the account update, then disconnect.' });
        if (alreadyDisconnected(provider)) return json(res, 200, { ok: true, provider: safeProviderRecord(provider) });
        accountUpdates.add(provider.id);
        try {
          await credentialVault.requireForConnection();
          const remoteRevoked = await sessions.disconnect(provider.id);
          provider.hasKey = false;
          provider.enabled = false;
          provider.requiresLocalApproval = true;
          provider.lastError = '';
          addReceipt({ action: `provider:${provider.id}:disconnect`, capability: 'network_read', risk: 'medium', status: 'completed',
            detail: 'Account authorization was removed from this device.', source: 'provider' });
          await saveState();
          return json(res, 200, { ok: true, remoteRevoked, provider: safeProviderRecord(provider) });
        } finally {
          accountUpdates.delete(provider.id);
        }
      }
      if (!isOnDeviceProvider(provider)) {
        if (provider.hasKey) await credentialVault.requireForConnection();
        await credentialVault.remove(provider.id, { requireAvailable: Boolean(provider.hasKey) });
      }
      getState().providers = getState().providers.filter(item=>item.id!==provider.id);
      if (resetDefault) getState().settings.model = firstAllowedModelId();
      addReceipt({ action: `provider:${provider.id}:disconnect`, capability: 'network_read', risk: 'medium', status: 'completed', detail: `${provider.name} was disconnected. ${affectedAgents} agent profile(s) retain their unavailable model selection until reassigned.`, source: 'provider' });
      addActivity('connection',`${provider.name} was disconnected and its saved credential removed.`);
      await saveState(); return json(res, 200, { ok: true, remoteRevoked: true, ...(resetDefault ? { defaultModel: getState().settings.model } : {}) });
    }
    if (method === 'PUT' && providerMatch[2] === 'key') {
      if (accountSessionsByStyle.has(provider.apiStyle)) return json(res, 409, { error: 'This connection uses account sign-in.' });
      if (isOnDeviceProvider(provider)) return json(res, 409, { error: 'On-device models do not use API keys.' });
      if (!isHostRequest(req)) return json(res,403,{error:'Update keys on the host computer.'});
      const body = await readBody(req);
      await credentialVault.requireForConnection();
      if (body.apiKey) await credentialVault.set(provider.id,body.apiKey);
      else await credentialVault.remove(provider.id, { requireAvailable: true });
      // Only a successful vault mutation changes the credential's quota scope.
      // Never derive a persisted identifier from the API key itself.
      provider.quotaRevision = Number.isSafeInteger(provider.quotaRevision) && provider.quotaRevision > 0 &&
        provider.quotaRevision < Number.MAX_SAFE_INTEGER ? provider.quotaRevision + 1 : 1;
      provider.hasKey = Boolean(body.apiKey);
      if (provider.requiresLocalApproval && provider.hasKey) {
        provider.enabled = true;
        delete provider.requiresLocalApproval;
      }
      addReceipt({ action: `provider:${provider.id}:credential`, capability: 'network_read', risk: 'high', status: 'completed', detail: `${provider.name} protected credential was ${provider.hasKey ? 'replaced' : 'removed'}.`, source: 'provider' });
      addActivity('connection',`${provider.name} credential was ${provider.hasKey ? 'updated' : 'removed'}.`);
      await saveState(); return json(res,200,{provider: safeProviderRecord(provider)});
    }
    if (method === 'POST' && providerMatch[2] === 'test') {
      if (isOnDeviceProvider(provider)) {
        if (provider.retired) return json(res, 409, { error: provider.lastError });
        return json(res, 200, { ok: true, message: `${provider.name} is configured for browser inference.`, models: provider.modelIds, receipt: getState().receipts[0] });
      }
      const accountSignIn = accountSessionsByStyle.has(provider.apiStyle);
      if (accountSignIn && !provider.hasKey) {
        return json(res, 409, { error: 'Connect this account on this device before refreshing models.' });
      }
      if (provider.requiresLocalApproval && requiresProviderKey(provider.baseUrl)) return json(res, 409, { error: 'Add this provider’s API key on this device first.' });
      const workspace = getState();
      const isCurrent = () => getState() === workspace && workspace.providers.includes(provider) && (!accountSignIn || provider.hasKey);
      const chatGPT = provider.apiStyle === CHATGPT_PLAN_STYLE;
      if (accountSignIn && accountUpdates.has(provider.id)) return json(res, 409, { error: 'This account is already updating.' });
      if (accountSignIn) accountUpdates.add(provider.id);
      try {
        let response;
        try {
          if (chatGPT) {
            const { models: modelMeta, planReport } = await chatGPTSessions.catalog(provider.id, { force: true });
            response = { status: 200, models: modelMeta.map(model => model.id), modelMeta, planReport, catalogReported: true,
              message: modelMeta.length ? 'ChatGPT account and model list checked.' : 'ChatGPT returned no selectable models for this workspace.' };
          } else response = await testProviderConnection(provider, await modelProviderSecret(provider));
        } catch (error) {
          if (!isCurrent()) return json(res, 409, { error: 'The saved connection changed during the check.' });
          provider.lastCheckedAt = now(); provider.lastError = error.message;
          addReceipt({ action: `provider:${provider.id}:test`, capability: 'network_read', risk: 'medium', status: 'failed', detail: error.message, source: 'provider' });
          addActivity('connection', `${provider.name} connection check failed.`); await saveState();
          return json(res, 502, { error: error.message, provider: safeProviderRecord(provider), receipt: getState().receipts[0] });
        }
        if (!isCurrent()) return json(res, 409, { error: 'The saved connection changed during the check.' });
        if (response.catalogReported || response.models.length) provider.modelIds = response.models;
        if (response.modelMeta) provider.modelMeta = response.modelMeta;
        if (response.modelKinds) provider.modelKinds = response.modelKinds;
        if (response.planReport) Object.assign(provider, response.planReport);
        if (provider.requiresLocalApproval) {
          provider.enabled = true;
          delete provider.requiresLocalApproval;
        }
        provider.lastCheckedAt = now(); provider.lastError = '';
        addReceipt({ action: `provider:${provider.id}:test`, capability: 'network_read', risk: 'medium', status: 'completed', detail: response.message, source: 'provider' });
        addActivity('connection',`${provider.name} connection check returned HTTP ${response.status}${response.models.length ? ` and discovered ${response.models.length} model(s)` : ''}.`);
        await saveState();
        return json(res, 200, { ok: true, message: response.message, models: response.models, provider: safeProviderRecord(provider), receipt: getState().receipts[0] });
      } finally {
        if (accountSignIn) accountUpdates.delete(provider.id);
      }
    }
  }
}
