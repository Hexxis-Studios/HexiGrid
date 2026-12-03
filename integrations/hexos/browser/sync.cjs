'use strict';

const { safeStorage, shell } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const USERINFO_SCOPE = 'openid email';
const MAX_SYNC_BYTES = 5 * 1024 * 1024;

function registerBrowserSync({ ipcMain, profileDir, profileId }) {
  const DRIVE_FILE = `hexos-browser-sync-v1-${profileId}.json`;
  const configPath = path.join(profileDir, 'google-sync.json');
  const tokenPath = path.join(profileDir, 'google-token.bin');
  const vaultPath = path.join(profileDir, 'password-vault.bin');

  async function secureStoreAvailable() {
    try {
      const backend = safeStorage.getSelectedStorageBackend();
      const available = await safeStorage.isAsyncEncryptionAvailable();
      return available === true && backend !== 'basic_text' && backend !== 'unknown';
    } catch { return false; }
  }

  function atomicWrite(file, bytes) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const temporary = `${file}.${process.pid}.${crypto.randomBytes(5).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(temporary, bytes, { mode: 0o600 });
      fs.renameSync(temporary, file);
    } finally { try { fs.unlinkSync(temporary); } catch { } }
  }

  async function encryptLocal(file, value) {
    if (!await secureStoreAvailable()) throw new Error('Saved logins need an unlocked system keyring. HexOS has not stored this login.');
    const encrypted = await safeStorage.encryptStringAsync(JSON.stringify(value));
    atomicWrite(file, encrypted);
  }

  async function decryptLocal(file) {
    if (!fs.existsSync(file)) return null;
    if (!await secureStoreAvailable()) throw new Error('Unlock the HexOS system keyring to use this profile’s saved logins.');
    const result = await safeStorage.decryptStringAsync(fs.readFileSync(file));
    const plain = typeof result === 'string' ? result : result?.result;
    if (typeof plain !== 'string') throw new Error('HexOS could not unlock this profile’s saved data.');
    return JSON.parse(plain);
  }

  function readConfig() {
    try {
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      return { apiKey: String(config.apiKey || ''), clientId: String(config.clientId || '') };
    } catch { return { apiKey: '', clientId: '' }; }
  }

  function writeConfig(config) {
    atomicWrite(configPath, Buffer.from(JSON.stringify(config, null, 2), 'utf8'));
  }

  function validOrigin(value) {
    let parsed;
    try { parsed = new URL(String(value || '')); } catch { throw new Error('Enter the website address, including https://.'); }
    if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.origin === 'null') {
      throw new Error('Saved logins only work with a website address.');
    }
    if (parsed.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)) {
      throw new Error('Use HTTPS for saved logins. HTTP is allowed only on this device’s localhost.');
    }
    return parsed.origin;
  }

  function loginId(origin, username) {
    return crypto.createHash('sha256').update(`${origin}\n${username}`).digest('hex');
  }

  async function readVault() {
    const value = await decryptLocal(vaultPath);
    if (!value || typeof value !== 'object') return { entries: [], tombstones: [] };
    return {
      entries: Array.isArray(value.entries) ? value.entries.filter(item => item && typeof item.id === 'string') : [],
      tombstones: Array.isArray(value.tombstones) ? value.tombstones.filter(item => item && typeof item.id === 'string') : [],
    };
  }

  function parseStoredTime(value) {
    const parsed = Date.parse(value || '');
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function mergeEvents(localRecords, remoteRecords, localDeletes, remoteDeletes) {
    const winners = new Map();
    const add = (kind, item) => {
      if (!item || typeof item.id !== 'string' || !item.id || item.id.length > 256) return;
      const time = parseStoredTime(kind === 'delete' ? item.deletedAt : item.updatedAt);
      const previous = winners.get(item.id);
      if (!previous || time > previous.time || (time === previous.time && kind === 'delete' && previous.kind !== 'delete')) {
        winners.set(item.id, { kind, item, time });
      }
    };
    for (const item of localRecords || []) add('record', item);
    for (const item of remoteRecords || []) add('record', item);
    for (const item of localDeletes || []) add('delete', item);
    for (const item of remoteDeletes || []) add('delete', item);
    const records = [], tombstones = [];
    for (const { kind, item } of winners.values()) (kind === 'delete' ? tombstones : records).push(item);
    records.sort((a, b) => (a.updatedAt || '').localeCompare(b.updatedAt || ''));
    tombstones.sort((a, b) => (a.deletedAt || '').localeCompare(b.deletedAt || ''));
    return { records: records.slice(-5000), tombstones: tombstones.slice(-5000) };
  }

  function normalizeBookmarks(value) {
    const now = new Date().toISOString();
    return (Array.isArray(value) ? value : []).slice(0, 5000).flatMap(item => {
      try {
        const url = new URL(String(item?.url || ''));
        if (!['http:', 'https:'].includes(url.protocol)) return [];
        const canonical = url.href;
        return [{
          id: /^[a-f0-9]{64}$/i.test(item.id || '') ? item.id.toLowerCase() : crypto.createHash('sha256').update(canonical).digest('hex'),
          title: String(item.title || canonical).slice(0, 160), url: canonical,
          icon: String(item.icon || '').slice(0, 12), color: /^#[0-9a-f]{6}$/i.test(item.color || '') ? item.color : '#9670ff',
          updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : now,
        }];
      } catch { return []; }
    });
  }

  function normalizeDeletes(value) {
    return (Array.isArray(value) ? value : []).slice(-5000).flatMap(item =>
      item && typeof item.id === 'string' && item.id.length <= 256 && typeof item.deletedAt === 'string'
        ? [{ id: item.id, deletedAt: item.deletedAt }]
        : []);
  }

  function deriveSyncKey(passphrase, salt) {
    const text = String(passphrase || '');
    if (text.length < 12 || text.length > 512) throw new Error('Use the same sync passphrase on each device (at least 12 characters).');
    return crypto.scryptSync(text, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  }

  function encryptSnapshot(snapshot, passphrase) {
    const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
    const key = deriveSyncKey(passphrase, salt);
    try {
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const ciphertext = Buffer.concat([cipher.update(JSON.stringify(snapshot), 'utf8'), cipher.final()]);
      return { version: 1, kdf: 'scrypt-32768', cipher: 'aes-256-gcm', salt: salt.toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: ciphertext.toString('base64') };
    } finally { key.fill(0); }
  }

  function decryptSnapshot(envelope, passphrase) {
    if (!envelope || envelope.version !== 1 || envelope.kdf !== 'scrypt-32768' || envelope.cipher !== 'aes-256-gcm' || typeof envelope.data !== 'string' || envelope.data.length > MAX_SYNC_BYTES * 2) {
      throw new Error('The Google Drive browser-sync file is not a supported HexOS backup.');
    }
    const salt = Buffer.from(envelope.salt || '', 'base64'), iv = Buffer.from(envelope.iv || '', 'base64'), tag = Buffer.from(envelope.tag || '', 'base64');
    if (salt.length !== 16 || iv.length !== 12 || tag.length !== 16) throw new Error('The Google Drive browser-sync file is incomplete.');
    const key = deriveSyncKey(passphrase, salt);
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      const plaintext = Buffer.concat([decipher.update(Buffer.from(envelope.data, 'base64')), decipher.final()]);
      if (plaintext.length > MAX_SYNC_BYTES) throw new Error('The browser-sync file is too large to import.');
      return JSON.parse(plaintext.toString('utf8'));
    } catch {
      throw new Error('This passphrase could not unlock the Google Drive browser-sync file.');
    } finally { key.fill(0); }
  }

  function oauthCallback(clientId) {
    return new Promise((resolve, reject) => {
      const state = crypto.randomBytes(24).toString('hex');
      const verifier = crypto.randomBytes(48).toString('base64url');
      const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
      let timer;
      const server = http.createServer((request, response) => {
        const callback = new URL(request.url || '/', 'http://127.0.0.1');
        if (callback.pathname !== '/') { response.writeHead(404).end(); return; }
        if (callback.searchParams.get('state') !== state) {
          response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }).end('The Google sign-in response could not be verified.');
          clearTimeout(timer); server.close(); reject(new Error('Google returned an unverified sign-in response.')); return;
        }
        if (callback.searchParams.has('error')) {
          response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html><title>Sign-in not completed</title><p>Return to HexOS Browser.</p>');
          clearTimeout(timer); server.close(); reject(new Error('Google sign-in was not completed.')); return;
        }
        const code = callback.searchParams.get('code');
        if (!code) { response.writeHead(400).end('Google did not return a sign-in code.'); clearTimeout(timer); server.close(); reject(new Error('Google did not return a sign-in code.')); return; }
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end('<!doctype html><meta charset="utf-8"><title>HexOS Browser</title><p>Google is connected. Return to HexOS Browser.</p>');
        clearTimeout(timer); server.close(); resolve({ code, verifier, redirectUri });
      });
      server.once('error', reject);
      server.listen(0, '127.0.0.1', async () => {
        const address = server.address();
        const redirectUri = `http://127.0.0.1:${address.port}`;
        const auth = new URL('https://accounts.google.com/o/oauth2/v2/auth');
        auth.search = new URLSearchParams({
          client_id: clientId, redirect_uri: redirectUri, response_type: 'code',
          scope: `${DRIVE_SCOPE} ${USERINFO_SCOPE}`, state, code_challenge: challenge,
          code_challenge_method: 'S256', access_type: 'offline', prompt: 'consent',
        }).toString();
        timer = setTimeout(() => { server.close(); reject(new Error('Google sign-in timed out.')); }, 5 * 60_000);
        timer.unref?.();
        try { await shell.openExternal(auth.toString()); }
        catch { clearTimeout(timer); server.close(); reject(new Error('HexOS could not open the system browser for Google sign-in.')); }
      });
    });
  }

  async function googleRequest(url, accessToken, options = {}) {
    const response = await fetch(url, {
      method: options.method || 'GET',
      headers: { Authorization: `Bearer ${accessToken}`, ...(options.contentType ? { 'Content-Type': options.contentType } : {}) },
      body: options.body,
      signal: AbortSignal.timeout(30_000),
      redirect: 'error',
    });
    if (!response.ok) throw new Error(`Google Drive sync failed (${response.status}). Check the Drive API and account access.`);
    return response;
  }

  async function refreshAccessToken(config, token) {
    const form = new URLSearchParams({ client_id: config.clientId, refresh_token: token.refreshToken, grant_type: 'refresh_token' });
    const response = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form, signal: AbortSignal.timeout(20_000), redirect: 'error' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.access_token) throw new Error('Google sign-in expired. Connect this profile to Google again.');
    return { accessToken: data.access_token, expiresAt: Date.now() + Math.max(60, Number(data.expires_in) || 3600) * 1000 };
  }

  async function connectedToken(config) {
    const token = await decryptLocal(tokenPath);
    if (!token?.refreshToken) throw new Error('Connect this browser profile to Google before syncing.');
    const access = await refreshAccessToken(config, token);
    return { ...access, email: token.email || '' };
  }

  function driveApi(url, apiKey) {
    const parsed = new URL(url);
    parsed.searchParams.set('key', apiKey);
    return parsed.toString();
  }

  async function readRemoteSyncFile(accessToken, apiKey) {
    const query = encodeURIComponent(`name = '${DRIVE_FILE}' and trashed = false`);
    const listUrl = driveApi(`https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&q=${query}&fields=files(id,name,modifiedTime)&pageSize=20`, apiKey);
    const listing = await (await googleRequest(listUrl, accessToken)).json();
    const file = (listing.files || []).find(item => item.name === DRIVE_FILE);
    if (!file) return { fileId: '', envelope: null };
    const contentUrl = driveApi(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.id)}?alt=media`, apiKey);
    const response = await googleRequest(contentUrl, accessToken);
    const raw = await response.text();
    if (Buffer.byteLength(raw, 'utf8') > MAX_SYNC_BYTES * 2) throw new Error('The Google Drive browser-sync file is too large.');
    try { return { fileId: file.id, envelope: JSON.parse(raw) }; }
    catch { throw new Error('The Google Drive browser-sync file is damaged.'); }
  }

  async function writeRemoteSyncFile(accessToken, apiKey, envelope, fileId) {
    const data = JSON.stringify(envelope);
    if (Buffer.byteLength(data, 'utf8') > MAX_SYNC_BYTES * 2) throw new Error('The encrypted browser-sync data is too large.');
    if (fileId) {
      const url = driveApi(`https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(fileId)}?uploadType=media`, apiKey);
      await googleRequest(url, accessToken, { method: 'PATCH', contentType: 'application/json', body: data });
      return;
    }
    const boundary = `hexos-${crypto.randomBytes(18).toString('hex')}`;
    const metadata = JSON.stringify({ name: DRIVE_FILE, mimeType: 'application/json', parents: ['appDataFolder'] });
    const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${data}\r\n--${boundary}--`;
    const url = driveApi('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', apiKey);
    await googleRequest(url, accessToken, { method: 'POST', contentType: `multipart/related; boundary=${boundary}`, body });
  }

  ipcMain.handle('vault:status', async () => ({ secure: await secureStoreAvailable() }));
  ipcMain.handle('vault:list', async () => {
    const vault = await readVault();
    return vault.entries.map(({ id, origin, username, updatedAt }) => ({ id, origin, username, updatedAt }));
  });
  ipcMain.handle('vault:save', async (_event, input) => {
    const origin = validOrigin(input?.origin), username = String(input?.username || '').trim().slice(0, 256), password = String(input?.password || '');
    if (!username || !password || password.length > 4096) throw new Error('Enter a username and a password up to 4096 characters.');
    const vault = await readVault(), id = loginId(origin, username), now = new Date().toISOString();
    vault.entries = vault.entries.filter(item => item.id !== id);
    vault.tombstones = vault.tombstones.filter(item => item.id !== id);
    vault.entries.push({ id, origin, username, password, updatedAt: now });
    await encryptLocal(vaultPath, vault);
    return { id, origin, username, updatedAt: now };
  });
  ipcMain.handle('vault:remove', async (_event, idValue) => {
    const id = String(idValue || '');
    if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Choose a saved login from this profile.');
    const vault = await readVault();
    vault.entries = vault.entries.filter(item => item.id !== id);
    vault.tombstones = vault.tombstones.filter(item => item.id !== id);
    vault.tombstones.push({ id, deletedAt: new Date().toISOString() });
    await encryptLocal(vaultPath, vault);
    return true;
  });
  ipcMain.handle('vault:fill', async (_event, idValue, originValue) => {
    const origin = validOrigin(originValue), vault = await readVault();
    const match = vault.entries.find(item => item.id === idValue && item.origin === origin);
    return match ? { username: match.username, password: match.password } : null;
  });

  ipcMain.handle('sync:status', async () => {
    const config = readConfig();
    const secure = await secureStoreAvailable();
    let email = '', connected = false;
    if (fs.existsSync(tokenPath) && secure) {
      try { const token = await decryptLocal(tokenPath); email = token?.email || ''; connected = Boolean(token?.refreshToken); } catch { }
    }
    return { configured: Boolean(config.apiKey && config.clientId), connected, email, secure, apiKey: config.apiKey, clientId: config.clientId };
  });

  ipcMain.handle('sync:save-config', (_event, input) => {
    const apiKey = String(input?.apiKey || '').trim().slice(0, 512);
    const clientId = String(input?.clientId || '').trim().slice(0, 512);
    if (apiKey && !/^[A-Za-z0-9_-]{16,512}$/.test(apiKey)) throw new Error('The Google API key format is not valid.');
    if (clientId && !/^[A-Za-z0-9._-]{8,512}\.apps\.googleusercontent\.com$/.test(clientId)) throw new Error('Use a Google OAuth client ID for a desktop application.');
    const previous = readConfig();
    writeConfig({ apiKey, clientId });
    if (previous.clientId && clientId && previous.clientId !== clientId) { try { fs.unlinkSync(tokenPath); } catch { } }
    return { configured: Boolean(apiKey && clientId) };
  });

  ipcMain.handle('sync:connect', async () => {
    const config = readConfig();
    if (!config.apiKey || !config.clientId) throw new Error('Add the Google API key and desktop OAuth client ID first.');
    if (!await secureStoreAvailable()) throw new Error('Connect Google after enabling the HexOS system keyring.');
    const { code, verifier, redirectUri } = await oauthCallback(config.clientId);
    const form = new URLSearchParams({ client_id: config.clientId, code, code_verifier: verifier, redirect_uri: redirectUri, grant_type: 'authorization_code' });
    const response = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form, signal: AbortSignal.timeout(20_000), redirect: 'error' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.access_token) throw new Error('Google could not complete sign-in. Check the desktop OAuth client and Drive API setup.');
    const oldToken = await decryptLocal(tokenPath).catch(() => null);
    const refreshToken = data.refresh_token || oldToken?.refreshToken;
    if (!refreshToken) throw new Error('Google did not return offline access. Disconnect this app in Google Account permissions and connect again.');
    let email = '';
    try {
      const userInfo = await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { Authorization: `Bearer ${data.access_token}` }, signal: AbortSignal.timeout(12_000), redirect: 'error' });
      if (userInfo.ok) email = String((await userInfo.json()).email || '').slice(0, 254);
    } catch { }
    await encryptLocal(tokenPath, { refreshToken, email });
    return { connected: true, email };
  });

  ipcMain.handle('sync:disconnect', async () => {
    try {
      const token = await decryptLocal(tokenPath);
      if (token?.refreshToken) {
        await fetch('https://oauth2.googleapis.com/revoke', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: token.refreshToken }), signal: AbortSignal.timeout(8_000), redirect: 'error' }).catch(() => {});
      }
    } finally { try { fs.unlinkSync(tokenPath); } catch { } }
    return true;
  });

  ipcMain.handle('sync:run', async (_event, input) => {
    const config = readConfig();
    if (!config.apiKey || !config.clientId) throw new Error('Add the Google API key and desktop OAuth client ID first.');
    const passphrase = String(input?.passphrase || '');
    const validationKey = deriveSyncKey(passphrase, Buffer.alloc(16));
    validationKey.fill(0);
    const token = await connectedToken(config);
    const remote = await readRemoteSyncFile(token.accessToken, config.apiKey);
    let remoteSnapshot = { version: 1, bookmarks: [], bookmarkTombstones: [], passwords: [], passwordTombstones: [] };
    if (remote.envelope) remoteSnapshot = decryptSnapshot(remote.envelope, passphrase);
    const localVault = await readVault();
    const localBookmarks = normalizeBookmarks(input?.bookmarks);
    const localBookmarkDeletes = normalizeDeletes(input?.bookmarkTombstones);
    const bookmarks = mergeEvents(localBookmarks, remoteSnapshot.bookmarks, localBookmarkDeletes, remoteSnapshot.bookmarkTombstones);
    const passwords = mergeEvents(localVault.entries, remoteSnapshot.passwords, localVault.tombstones, remoteSnapshot.passwordTombstones);
    const snapshot = {
      version: 1, updatedAt: new Date().toISOString(),
      bookmarks: bookmarks.records, bookmarkTombstones: bookmarks.tombstones,
      passwords: passwords.records, passwordTombstones: passwords.tombstones,
    };
    await encryptLocal(vaultPath, { entries: passwords.records, tombstones: passwords.tombstones });
    await writeRemoteSyncFile(token.accessToken, config.apiKey, encryptSnapshot(snapshot, passphrase), remote.fileId);
    return { bookmarks: bookmarks.records, bookmarkTombstones: bookmarks.tombstones, passwordCount: passwords.records.length, email: token.email, syncedAt: snapshot.updatedAt };
  });
}

module.exports = { registerBrowserSync };
