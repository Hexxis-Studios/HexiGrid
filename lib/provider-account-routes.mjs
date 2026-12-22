import { promises as fs } from 'node:fs';
import path from 'node:path';
import { HF_CLIENT_CONFIG, HF_OAUTH_STYLE, registeredHuggingFaceClientId } from '../public/huggingface-oauth.mjs';

export async function authorizeDeviceAccount(accountUpdates, sessions, id, credential, commit) {
  if (accountUpdates.has(id)) throw new Error('Wait for the account update, then sign in again.');
  accountUpdates.add(id);
  try {
    return await sessions.authorize(id, credential, commit);
  } finally { accountUpdates.delete(id); }
}

export async function handleProviderAccountRequest(req, res, {
  pathname, method, json, readBody, modelPoolRequest, accountDeviceFlows, accountUpdates, getState,
  authenticatedMemoryOwner, isHostRequest, publicDir, assertCurrentMemoryOwner,
  addReceipt, saveState, safeProviderRecord, credentialVault
}) {
  if (pathname === '/api/model-pool' && method === 'GET') return modelPoolRequest(req, res, 'status');
  const poolWorkspaces = pathname.match(/^\/api\/model-pool\/accounts\/([A-Za-z0-9_-]{1,120})\/workspaces$/);
  if (poolWorkspaces && method === 'GET') return modelPoolRequest(req, res, 'workspaces', {}, null, poolWorkspaces[1]);
  const poolAccountRemoval = pathname.match(/^\/api\/model-pool\/accounts\/([A-Za-z0-9_-]{1,120})$/);
  if (poolAccountRemoval && method === 'DELETE') return modelPoolRequest(req, res, 'remove-account', await readBody(req), null, poolAccountRemoval[1]);
  if (['/api/model-pool/signin','/api/model-pool/signin-status','/api/model-pool/signin-callback'].includes(pathname) && method === 'POST') return modelPoolRequest(req,res,pathname.split('/').pop(),await readBody(req));
  if (pathname === '/api/model-pool/routing' && method === 'POST') return modelPoolRequest(req, res, 'routing', await readBody(req));
  const accountDeviceMatch = /^\/api\/providers\/(grok-signin|huggingface-signin)$/.exec(pathname);
  if (accountDeviceMatch && ['GET', 'POST'].includes(method)) {
    const flow = accountDeviceFlows[accountDeviceMatch[1]];
    const owner = authenticatedMemoryOwner(req);
    if (!owner || !isHostRequest(req)) return json(res, 403, { error: `Open HexiGrid on this device to connect a ${flow.label} account.` });
    const readClient = async () => flow.style === HF_OAUTH_STYLE ? registeredHuggingFaceClientId(await fs.readFile(path.join(publicDir, HF_CLIENT_CONFIG), 'utf8')
      .then(JSON.parse).catch(() => null)) : '';
    if (method === 'GET') return json(res, 200, { available: flow.style !== HF_OAUTH_STYLE || Boolean(await readClient()) });
    const workspace = getState();
    const body = await readBody(req);
    try {
      if (body.action === 'start') {
        if (body.providerId && !workspace.providers.some(item => item.id === body.providerId && item.apiStyle === flow.style)) return json(res, 404, { error: `${flow.label} connection not found.` });
        await credentialVault.requireForConnection();
        assertCurrentMemoryOwner(req, owner, workspace);
        return json(res, 200, await flow.signIn.start(owner.sessionId, body.providerId, await readClient()));
      }
      if (body.action === 'cancel' && body.id) return json(res, 200, flow.signIn.cancel(owner.sessionId, body.id));
      if (body.action !== 'poll') return json(res, 400, { error: `Unknown ${flow.label} sign-in action.` });
      const result = await flow.signIn.poll(owner.sessionId, body.id, async (provider, credential, assertActive) => {
        assertCurrentMemoryOwner(req, owner, workspace);
        const previous = workspace.providers.find(item => item.id === provider.id);
        if (previous && previous.apiStyle !== flow.style) throw new Error('A different provider already uses this connection ID.');
        const assertAuthorized = () => {
          assertActive();
          assertCurrentMemoryOwner(req, owner, workspace);
          if (workspace.providers.find(item => item.id === provider.id) !== previous) throw new Error('The saved account changed before sign-in finished.');
        };
        const saved = { ...previous, ...provider, hasKey: true, createdAt: previous?.createdAt || provider.createdAt };
        delete saved.requiresLocalApproval;
        const apply = current => {
          current.providers = [...current.providers.filter(item => item.id !== provider.id), saved];
          addReceipt({ action: `provider:${provider.id}:connect`, capability: 'network_read', risk: 'medium', status: 'completed', detail: `${flow.label} account authorized on this device.`, source: 'provider' }, current);
          return current;
        };
        return authorizeDeviceAccount(accountUpdates, flow.sessions, provider.id, credential, async () => {
          await saveState({ assertAuthorized, prepareSnapshot: apply, commit: () => apply(workspace) });
          return safeProviderRecord(saved);
        });
      });
      return json(res, 200, result);
    } catch (error) { return json(res, error.status || 409, { error: error.message || `${flow.label} sign-in failed.` }); }
  }
}
