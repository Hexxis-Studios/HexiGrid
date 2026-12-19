import crypto from 'node:crypto';
import { createDriveAgentProfileStore } from './drive-agent-profiles.mjs';

const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
export const GOOGLE_DESKTOP_CLIENT_ID = '1007956777224-0qoqk0k159231arnuugngbjj7k9uqm66.apps.googleusercontent.com';
export const GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
export const GMAIL_READ_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';
const pendingLifetime = 3 * 60_000;
const hash = (value, encoding) => crypto.createHash('sha256').update(value).digest(encoding);
const random = () => crypto.randomBytes(32).toString('base64url');
const driveConsent = () => Object.assign(new Error('Authorize Google Drive for agent sync.'), { status: 409, code: 'GOOGLE_DRIVE_CONSENT' });

export function publicGoogleDesktopRegistration(config) {
  const { client_id: clientId, client_secret: clientValue, project_id: projectId,
    auth_uri: authUri, token_uri: tokenUri, redirect_uris: redirects } = config?.installed || {};
  if (config?.web || projectId !== 'hexigrid' || !/^1007956777224-[a-zA-Z0-9-]+\.apps\.googleusercontent\.com$/.test(clientId || '') ||
      clientId === GOOGLE_DESKTOP_CLIENT_ID || !/^GOCSPX-[A-Za-z0-9_-]{10,100}$/.test(clientValue || '') ||
      !['https://accounts.google.com/o/oauth2/auth', 'https://accounts.google.com/o/oauth2/v2/auth'].includes(authUri) || tokenUri !== TOKEN_URL ||
      !Array.isArray(redirects) || !redirects.some(uri => uri === 'http://localhost' || uri === 'http://127.0.0.1')) {
    throw new Error('Use a separate Google Desktop app credential downloaded from the HexiGrid project. The existing private and Web registrations cannot be packaged.');
  }
  return { clientId, clientValue };
}

function createGoogleDesktopGrant({ clientId, clientSecret, legacyClientSecret, redirectUri, vault, fetchImpl = fetch, now = Date.now }, { permission, label, prefix, selectAccount = false }) {
  const available = typeof clientId === 'string' && /^[a-zA-Z0-9-]+\.apps\.googleusercontent\.com$/.test(clientId) && Boolean(redirectUri);
  let pending;
  let access;
  let refresh;
  let generation = 0;
  let vaultWrites = Promise.resolve();
  const refFor = ({ subject, googleId }) => `${prefix}-${hash(`${subject}\n${googleId}`, 'hex')}`;
  const consent = () => selectAccount ? Object.assign(new Error('Connect your sending email in HexiGrid.'), { status: 409 }) : driveConsent();
  const writeVault = operation => {
    vaultWrites = vaultWrites.catch(() => {}).then(operation);
    return vaultWrites;
  };

  const clientValueFor = id => id === clientId ? clientSecret : id === GOOGLE_DESKTOP_CLIENT_ID ? legacyClientSecret : undefined;
  const supportsClient = id => id === clientId || Boolean(id === GOOGLE_DESKTOP_CLIENT_ID && legacyClientSecret);

  async function exchange(parameters, id = clientId) {
    const body = new URLSearchParams({ client_id: id, ...parameters });
    const clientValue = clientValueFor(id);
    if (clientValue) body.set('client_secret', clientValue);
    const response = await fetchImpl(TOKEN_URL, { method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(15_000) });
    const result = await response.json();
    if (result.error === 'invalid_grant') throw consent();
    if (result.error === 'invalid_client' || (result.error === 'invalid_request' && !clientValue)) {
      throw new Error('Google rejected the Windows OAuth client configuration. Check the client ID and its protected secret.');
    }
    if (!response.ok || result.token_type?.toLowerCase() !== 'bearer' || typeof result.access_token !== 'string' || !result.access_token) {
      throw new Error(`Google could not authorize ${label}. Try again in HexiGrid.`);
    }
    if (result.scope && !result.scope.split(/\s+/).includes(permission)) throw consent();
    return result;
  }

  function cache(ref, result, email) {
    access = { ref, token: result.access_token, email, generation, until: now() + Math.max(0, Math.min(Number(result.expires_in) || 3600, 3600) - 60) * 1000 };
    return access;
  }

  function begin(scope) {
    scope.authorize();
    if (!available || !vault.isAvailable()) throw new Error(`Protected ${label} authorization is unavailable in this build.`);
    const flow = { scope, id: selectAccount ? `mail-${random()}` : random(), verifier: random(), until: now() + pendingLifetime, status: 'waiting' };
    pending = flow;
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    const hint = selectAccount ? (prefix === 'google-chat-mail' ? scope.email : undefined) : scope.googleId;
    url.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: 'code',
      scope: `openid ${selectAccount ? 'email ' : ''}${permission}`, access_type: 'offline',
      prompt: selectAccount && !hint ? 'select_account consent' : 'consent',
      ...(hint && { login_hint: hint }), state: flow.id,
      code_challenge_method: 'S256', code_challenge: hash(flow.verifier, 'base64url'),
    });
    return { authorizationUrl: url.href, challenge: flow.id };
  }

  function status(scope, challenge) {
    scope.authorize();
    if (pending?.until <= now()) pending = undefined;
    if (!pending || pending.scope.session !== scope.session || refFor(pending.scope) !== refFor(scope) || pending.id !== challenge) return { status: 'expired' };
    return { status: pending.status, ...(pending.error ? { error: pending.error } : {}) };
  }

  async function finish(query) {
    const flow = pending;
    const supplied = Buffer.from(query.get('state') || '');
    const expected = Buffer.from(flow?.id || '');
    if (!flow || flow.status !== 'waiting' || flow.until <= now() || supplied.length !== expected.length ||
        !crypto.timingSafeEqual(supplied, expected)) return false;
    flow.status = 'connecting';
    const authorized = () => {
      if (pending !== flow || flow.until <= now()) throw new Error(`This ${label} authorization expired. Begin again in HexiGrid.`);
      flow.scope.authorize();
    };
    try {
      authorized();
      const code = query.get('code');
      if (!code || query.has('error')) throw new Error(`${label} authorization was cancelled.`);
      const tokens = await exchange({ grant_type: 'authorization_code', code, code_verifier: flow.verifier, redirect_uri: redirectUri });
      const response = await fetchImpl(USERINFO_URL, { headers: { authorization: `Bearer ${tokens.access_token}` }, redirect: 'error', signal: AbortSignal.timeout(15_000) });
      const identity = response.ok ? await response.json() : {};
      if (selectAccount && (identity.email_verified !== true || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(identity.email || ''))) {
        throw new Error('Choose a Google account with a verified email address.');
      }
      if (selectAccount && flow.scope.email && identity.email.toLowerCase() !== flow.scope.email.toLowerCase()) {
        throw new Error(prefix === 'google-chat-mail' ? 'Google signed in with a different address. Use the Gmail address you entered.' :
          'Choose the same Google account you connected for sending.');
      }
      if (!selectAccount && identity.sub !== flow.scope.googleId) {
        throw new Error('Choose the same Google account you are using in HexiGrid.');
      }
      if (!tokens.scope?.split(/\s+/).includes(permission) || typeof tokens.refresh_token !== 'string' || !tokens.refresh_token) throw consent();
      const ref = refFor(flow.scope);
      await writeVault(async () => {
        const previous = selectAccount ? await vault.get(ref) : undefined;
        authorized();
        await vault.set(ref, JSON.stringify({ clientId, token: tokens.refresh_token, ...(selectAccount && { email: identity.email }) }));
        try { authorized(); } catch (error) {
          if (previous) await vault.set(ref, previous);
          else await vault.remove(ref);
          throw error;
        }
        generation++;
        if (refresh?.ref === ref) refresh = undefined;
        cache(ref, tokens, identity.email);
      });
      flow.status = 'ready';
      return true;
    } catch (error) {
      flow.status = 'failed';
      flow.error = error.message;
      return false;
    } finally {
      delete flow.verifier;
      const { subject, googleId, session } = flow.scope;
      flow.scope = { subject, googleId, session };
    }
  }

  async function getAccess(scope) {
    scope.authorize();
    const ref = refFor(scope);
    if (access?.ref === ref && access.generation === generation && access.until > now()) return access;
    if (refresh?.ref !== ref) {
      const turn = generation;
      const flight = { ref };
      flight.promise = (async () => {
        await vaultWrites.catch(() => {});
        const secret = await vault.get(ref);
        let credential;
        try { credential = JSON.parse(secret); } catch { throw consent(); }
        if (!supportsClient(credential?.clientId) || !credential?.token || turn !== generation) throw consent();
        scope.authorize();
        const result = await exchange({ grant_type: 'refresh_token', refresh_token: credential.token }, credential.clientId);
        if (turn !== generation) throw consent();
        scope.authorize();
        return cache(ref, result, credential.email);
      })().finally(() => { if (refresh === flight) refresh = undefined; });
      refresh = flight;
    }
    const grant = await refresh.promise;
    scope.authorize();
    return grant;
  }

  async function request(scope, url, options = {}, allowed = []) {
      const send = grant => {
        scope.authorize();
      if (selectAccount && (grant.generation !== generation || (scope.expectedSender && grant.email !== scope.expectedSender))) throw consent();
        return fetchImpl(url, { ...options, headers: { ...options.headers, authorization: `Bearer ${grant.token}` },
          redirect: 'error', signal: AbortSignal.timeout(30_000) });
      };
      const grant = await getAccess(scope);
      let response = await send(grant);
      if (response.status === 401) {
        if (access === grant) access = undefined;
        response = await send(await getAccess(scope));
        if (response.status === 401) throw consent();
      }
      scope.authorize();
      if (!response.ok && !allowed.includes(response.status)) {
        if (permission === DRIVE_SCOPE && [403, 507].includes(response.status)) {
          const failure = await response.json().catch(() => null);
          if (failure?.error?.errors?.some?.(item => item?.reason === 'storageQuotaExceeded'))
            throw Object.assign(new Error('Google Drive is full. Free space and retry workspace sync.'), {status: 507, code: 'GOOGLE_DRIVE_FULL'});
        }
        throw new Error(`${label} did not complete the request.`);
      }
      return response;
  }

  async function sender(scope) {
    scope.authorize();
    try {
      await vaultWrites.catch(() => {});
      // Wake delivery can run after Linux unlocks its keyring without reopening Settings.
      if (!vault.isAvailable() && vault.refreshAvailability) {
        if (!await vault.refreshAvailability()) return '';
        scope.authorize();
      }
      const secret = JSON.parse(await vault.get(refFor(scope)));
      scope.authorize();
      if (supportsClient(secret?.clientId) && secret?.token && typeof secret.email === 'string') return secret.email;
    } catch { /* A missing or inaccessible grant needs authorization. */ }
    return '';
  }

  async function revoke(scope) {
    if (!scope.googleId) return;
    const ref = refFor(scope);
    if (pending && refFor(pending.scope) === ref) pending = undefined;
    if (access?.ref === ref) access = undefined;
    if (refresh?.ref === ref) refresh = undefined;
    generation++;
    await writeVault(() => vault.remove(ref));
  }

  return { available, begin, status, finish, getAccess, request, sender, revoke };
}

export function createGoogleAgentDrive(options) {
  const { available, begin, status, finish, getAccess, request, revoke } = createGoogleDesktopGrant(options, { permission: DRIVE_SCOPE, label: 'Google Drive', prefix: 'google-drive' });
  return Object.freeze({ available, begin, status, finish, revoke, async open(scope, options) {
    await getAccess(scope);
    return createDriveAgentProfileStore((url, init, allowed) => request(scope, url, init, allowed), options);
  } });
}

export function createGoogleChatMail(options) {
  const { available, begin, status, finish, request, sender, revoke } = createGoogleDesktopGrant(options, { permission: GMAIL_SEND_SCOPE, label: 'Gmail', prefix: 'google-chat-mail', selectAccount: true });
  return Object.freeze({ available, begin, status, finish, sender, revoke, async send(scope, raw) {
    const response = await request(scope, 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ raw })
    });
    const message = await response.json();
    if (!message.id) throw new Error('Gmail did not return a message ID.');
  } });
}

export function createGoogleChatMailReader(options) {
  const { available, begin, status, finish, request, sender, revoke } = createGoogleDesktopGrant(options, {
    permission: GMAIL_READ_SCOPE, label: 'Gmail replies', prefix: 'google-chat-mail-read', selectAccount: true
  });
  return Object.freeze({ available, begin, status, finish, sender, revoke, async find(scope, { sender: expectedFrom, reference, after }) {
    const origin = 'https://gmail.googleapis.com/gmail/v1/users/me/messages';
    const headers = (message, key) => message.payload?.headers?.find(header => header.name?.toLowerCase() === key)?.value || '';
    const plainText = part => {
      if (part?.mimeType === 'text/plain' && part.body?.data && !part.filename) return Buffer.from(part.body.data.slice(0, 100_000), 'base64url').toString('utf8');
      for (const child of part?.parts || []) {
        const text = plainText(child);
        if (text) return text;
      }
      return '';
    };
    if (!/^[a-f0-9]{32}$/.test(reference)) return '';
    const query = new URLSearchParams({ q: `from:${expectedFrom} subject:${reference} after:${Math.floor(after / 1000)}`, maxResults: '5' });
    const list = await (await request(scope, `${origin}?${query}`)).json();
    for (const item of list.messages || []) {
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(item.id || '')) continue;
      const message = await (await request(scope, `${origin}/${item.id}?format=full`)).json();
      const from = headers(message, 'from').trim().match(/<([^<>]+)>\s*$/)?.[1] || headers(message, 'from').trim();
      if (from.toLowerCase() !== expectedFrom || !headers(message, 'subject').includes(reference) ||
          Number(message.internalDate) < after || message.labelIds?.some(label => ['SENT','DRAFT','SPAM','TRASH'].includes(label))) continue;
      const automatic = headers(message, 'auto-submitted').toLowerCase();
      if (automatic && automatic !== 'no') continue;
      const text = plainText(message.payload).split(/^\s*(?:On .+ wrote:|-----Original Message-----|>.*)$/m)[0].trim().slice(0, 50_000);
      if (text) return text;
    }
    return '';
  } });
}
