import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  CHATGPT_CALLBACK_PATH, CHATGPT_CLIENT_CONFIG, CHATGPT_PLAN_STYLE, beginChatGPTAuthorization,
  chatGPTCanReconnect, chatGPTConnectionForAuthorization, chatGPTConnectionRecord, chatGPTRegistrationKey,
  chatGPTWorkspaceKey, chatGPTWorkspaceReference, finishChatGPTAuthorization, readChatGPTPlanModels,
  registeredChatGPTClientId
} from '../public/chatgpt-plan.mjs';

export function createChatGPTSignInRoutes({
  json, readBody, getState, authenticatedMemoryOwner, isHostRequest, assertCurrentMemoryOwner,
  publicDir, serverScheme, port, chatGPTSessions, credentialVault, accountUpdates,
  addReceipt, saveState, safeProviderRecord, id, now
}) {
  let pendingChatGPTSignIn;

  async function readRegisteredChatGPTClientId() {
    try {
      const config = await readFile(path.join(publicDir, CHATGPT_CLIENT_CONFIG), 'utf8');
      return registeredChatGPTClientId(JSON.parse(config));
    } catch {
      return '';
    }
  }

  function handleCallback(req, res, { url, pathname, method }) {
    const chatGPTReturn = `${CHATGPT_CALLBACK_PATH}/received`;
    if (pathname === chatGPTReturn && method === 'GET' && isHostRequest(req)) {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
      return res.end('Return to HexiGrid to finish signing in.');
    }
    if (pathname === CHATGPT_CALLBACK_PATH && method === 'GET') {
      const attempt = pendingChatGPTSignIn;
      const matches = isHostRequest(req) && attempt && !attempt.callback && Date.now() < attempt.pending.expiresAt &&
        url.origin === new URL(attempt.pending.redirect).origin && url.searchParams.getAll('state').length === 1 &&
        url.searchParams.get('state') === attempt.pending.state;
      if (matches) {
        attempt.callback = url.href;
        res.writeHead(303, { location: chatGPTReturn, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
        return res.end();
      }
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
      return res.end('This sign-in callback is unavailable.');
    }
  }

  async function handleSignIn(req, res, { pathname, method }) {
    if (pathname === '/api/providers/chatgpt-signin' && ['GET', 'POST'].includes(method)) {
      const owner = authenticatedMemoryOwner(req);
      if (!owner || !isHostRequest(req) || serverScheme !== 'http') return json(res, 403, { error: 'Open HexiGrid on this computer to authorize a ChatGPT account.' });
      const workspace = getState();
      const attempt = pendingChatGPTSignIn;
      try {
        if (method === 'GET') {
          return json(res, 200, { available: true });
        }
        const body = await readBody(req);
        if (body.action === 'start') {
          if (attempt?.workspace === workspace && attempt.ownerSession === owner.sessionId && Date.now() < attempt.pending.expiresAt) {
            return json(res, 409, { error: 'Finish or cancel the current ChatGPT sign-in first.' });
          }
          const previousProvider = workspace.providers.find(item => item.id === body.providerId && item.apiStyle === CHATGPT_PLAN_STYLE);
          if (body.providerId && !chatGPTCanReconnect(previousProvider)) {
            return json(res, 404, { error: 'This saved connection cannot identify its workspace. Connect the account again and choose it in the agent profile.' });
          }
          let previous;
          if (previousProvider) {
            previous = await chatGPTSessions.registration(previousProvider.id).catch(() => undefined);
          }
          const registeredClientId = previous ? '' : await readRegisteredChatGPTClientId();
          let hostId;
          if (previous ? previous.useInstallationId !== false : !registeredClientId) {
            hostId = await credentialVault.get('chatgpt-installation');
            if (!hostId) {
              hostId = `urn:uuid:${randomUUID()}`;
              await credentialVault.set('chatgpt-installation', hostId);
            }
          }
          assertCurrentMemoryOwner(req, owner, workspace);
          const next = await beginChatGPTAuthorization({ hostId, previous, registeredClientId, callback: `http://127.0.0.1:${port}${CHATGPT_CALLBACK_PATH}` });
          if (attempt !== pendingChatGPTSignIn) return json(res, 409, { error: 'Another ChatGPT sign-in already started.' });
          pendingChatGPTSignIn = { pending: next.pending, workspace, ownerSession: owner.sessionId, previousProvider };
          return json(res, 200, { id: next.pending.state, url: next.url, expiresAt: next.pending.expiresAt });
        }
        if (!attempt || attempt.workspace !== workspace || attempt.ownerSession !== owner.sessionId || body.id !== attempt.pending.state || Date.now() >= attempt.pending.expiresAt) {
          return json(res, 409, { error: 'This ChatGPT sign-in expired. Start again.' });
        }
        if (body.action === 'cancel') { pendingChatGPTSignIn = undefined; return json(res, 200, { cancelled: true }); }
        if (body.action !== 'poll') return json(res, 400, { error: 'Unknown ChatGPT sign-in action.' });
        if (!attempt.callback || attempt.finishing) return json(res, 200, { pending: true });
        attempt.finishing = true;
        let updatingId;
        try {
          const session = await finishChatGPTAuthorization(attempt.pending, attempt.callback);
          const registration = await chatGPTRegistrationKey(session);
          const registrationId = registration ? `provider-chatgpt-registration-${registration}` : '';
          const registrationMatches = new Set();
          if (attempt.previousProvider && attempt.pending.previous) registrationMatches.add(attempt.previousProvider);
          else {
            for (const item of workspace.providers) {
              if (item.apiStyle !== CHATGPT_PLAN_STYLE || chatGPTWorkspaceReference(item) || chatGPTWorkspaceKey(item)) continue;
              const saved = registrationId && item.id === registrationId ? session : await chatGPTSessions.registration(item.id).catch(() => null);
              if ((registration && await chatGPTRegistrationKey(saved) === registration) ||
                  (chatGPTWorkspaceKey(session) && chatGPTWorkspaceKey(saved) === chatGPTWorkspaceKey(session)) ||
                  (session.workspaceRef && saved?.workspaceRef === session.workspaceRef)) registrationMatches.add(item);
            }
          }
          const findConnection = () => chatGPTConnectionForAuthorization(workspace.providers, session, attempt.previousProvider?.id, registrationMatches);
          const previous = findConnection();
          const alreadyAuthorized = previous?.hasKey === true;
          const models = await readChatGPTPlanModels(session.accessToken);
          const assertActive = () => {
            assertCurrentMemoryOwner(req, owner, workspace);
            if (pendingChatGPTSignIn !== attempt || findConnection() !== previous ||
                (previous?.hasKey === true) !== alreadyAuthorized) {
              throw Object.assign(new Error('The ChatGPT connection changed while signing in. Start again.'), { status: 409 });
            }
          };
          assertActive();
          const provider = { ...previous, ...chatGPTConnectionRecord(previous?.id || session.workspaceRef || registrationId || id('provider'), session, models, now()),
            createdAt: previous?.createdAt || now(), hasKey: true };
          delete provider.requiresLocalApproval;
          if (accountUpdates.has(provider.id)) return json(res, 409, { error: 'Wait for the account update, then sign in again.' });
          updatingId = provider.id;
          accountUpdates.add(updatingId);
          const receipt = addReceipt({ action: `provider:${provider.id}:${previous ? 'reconnect' : 'connect'}`, capability: 'network_read',
            risk: 'medium', status: 'completed', detail: 'ChatGPT account authorized on this device.', source: 'provider' }, { receipts: [] });
          const apply = target => {
            target.providers = [...target.providers.filter(item => item.id !== provider.id), provider];
            target.receipts = [receipt, ...(target.receipts || [])].slice(0, 10000);
            return target;
          };
          await chatGPTSessions.authorize(provider.id, session, () =>
            saveState({ assertAuthorized: assertActive, prepareSnapshot: apply, commit: () => apply(workspace) }));
          return json(res, 200, { provider: safeProviderRecord(provider), reconnected: Boolean(previous) });
        } catch (error) {
          if (!error.retryClientId || pendingChatGPTSignIn !== attempt) throw error;
          assertCurrentMemoryOwner(req, owner, workspace);
          const next = await beginChatGPTAuthorization({
            callback: attempt.pending.redirect, hostId: attempt.pending.hostId, retryClientId: error.retryClientId
          });
          assertCurrentMemoryOwner(req, owner, workspace);
          if (pendingChatGPTSignIn !== attempt) throw error;
          pendingChatGPTSignIn = { pending: next.pending, workspace, ownerSession: owner.sessionId, previousProvider: attempt.previousProvider };
          return json(res, 200, { retry: true, id: next.pending.state, url: next.url, expiresAt: next.pending.expiresAt });
        } finally {
          if (updatingId) accountUpdates.delete(updatingId);
          if (pendingChatGPTSignIn === attempt) pendingChatGPTSignIn = undefined;
        }
      } catch (error) {
        return json(res, error.status || 502, { error: error.message || 'Could not finish ChatGPT sign-in.' });
      }
    }
  }

  return { handleCallback, handleSignIn };
}
