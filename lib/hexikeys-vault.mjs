import crypto from 'node:crypto';
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { consumeHexiKeysReference, createHexiKeysReference, findHexiKeysReference, listHexiKeysReferences, revokeHexiKeysReference } from './hexikeys-references.mjs';

export const HEXIKEYS_CATEGORIES = Object.freeze([
  'Password', 'API key', 'Token', 'Recovery phrase', 'Backup codes',
  'License key', 'Secure note', 'Screenshot OCR', 'Other',
]);
export const HEXIKEYS_MAX_VAULT_BYTES = 64 * 1024 * 1024;
const MAX_FILE_BYTES = HEXIKEYS_MAX_VAULT_BYTES * 4 / 3 + 1024 * 1024;
const SCRYPT = Object.freeze({ name: 'scrypt', n: 2 ** 15, r: 8, p: 1 });
const AAD = Buffer.from('HexiKeys encrypted vault format v2', 'utf8');
const scrypt = promisify(crypto.scrypt);

function b64(value) { return Buffer.from(value).toString('base64'); }
function unb64(value, expectedLength) {
  if (typeof value !== 'string' || value.length > MAX_FILE_BYTES * 2) throw new Error('Vault format is invalid.');
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value || (expectedLength && bytes.length !== expectedLength)) throw new Error('Vault format is invalid.');
  return bytes;
}
function validatePayload(payload) {
  if (!payload || Array.isArray(payload) || typeof payload !== 'object' || !Array.isArray(payload.entries) || payload.entries.length > 100_000) throw new Error('Vault contents have an unsupported format.');
  for (const entry of payload.entries) {
    if (!entry || Array.isArray(entry) || typeof entry !== 'object' || typeof entry.id !== 'string' || typeof entry.title !== 'string' || !Array.isArray(entry.fields)) throw new Error('Vault contents have an unsupported format.');
    for (const field of entry.fields) if (!field || Array.isArray(field) || typeof field !== 'object' || typeof field.label !== 'string' || typeof field.value !== 'string') throw new Error('Vault contents have an unsupported format.');
  }
  return payload;
}
function passwordBytes(password) {
  if (typeof password !== 'string' || !password || Buffer.byteLength(password, 'utf8') > 4096) throw new Error('Enter a valid master password.');
  return Buffer.from(password, 'utf8');
}
async function deriveKey(password, salt) {
  return Buffer.from(await scrypt(passwordBytes(password), salt, 32, { N: SCRYPT.n, r: SCRYPT.r, p: SCRYPT.p, maxmem: 128 * 1024 * 1024 }));
}
function validateSerialized(blob) {
  if (!blob || Array.isArray(blob) || typeof blob !== 'object' || !Number.isInteger(blob.version)) throw new Error('Vault format is invalid.');
  if (blob.version === 1) return blob;
  if (blob.version !== 2 || blob.format !== 'HexiKeysVault' || JSON.stringify(blob.kdf) !== JSON.stringify(SCRYPT) || blob.cipher !== 'AES-256-GCM') throw new Error('Vault format is not supported.');
  return blob;
}
async function decryptVault(blob, password) {
  validateSerialized(blob);
  if (blob.version === 1) {
    let salt, nonce, ciphertext, tag;
    try { salt = unb64(blob.salt, 16); nonce = unb64(blob.nonce, 16); ciphertext = unb64(blob.data); tag = unb64(blob.tag, 32); }
    catch { throw new Error('Vault format is invalid.'); }
    const key = crypto.pbkdf2Sync(passwordBytes(password), salt, 240_000, 32, 'sha256');
    const expected = crypto.createHmac('sha256', key).update(Buffer.concat([nonce, ciphertext])).digest();
    if (!crypto.timingSafeEqual(tag, expected)) throw new Error('Wrong master password or vault authentication failed.');
    const stream = Buffer.alloc(ciphertext.length);
    let offset = 0, counter = 0;
    while (offset < stream.length) {
      const block = crypto.createHmac('sha256', key).update(Buffer.concat([nonce, Buffer.from(BigInt(counter++).toString(16).padStart(16, '0'), 'hex')])).digest();
      const count = Math.min(block.length, stream.length - offset);
      block.copy(stream, offset, 0, count);
      offset += count;
    }
    const plaintext = Buffer.alloc(ciphertext.length);
    for (let index = 0; index < plaintext.length; index += 1) plaintext[index] = ciphertext[index] ^ stream[index];
    try { return { state: validatePayload(JSON.parse(plaintext.toString('utf8'))), version: 1 }; }
    catch (error) { if (/Wrong master/.test(error.message)) throw error; throw new Error('Vault contents are damaged.'); }
    finally { key.fill(0); stream.fill(0); plaintext.fill(0); }
  }
  const salt = unb64(blob.salt, 16), nonce = unb64(blob.nonce, 12), data = unb64(blob.data);
  if (data.length < 16 || data.length > HEXIKEYS_MAX_VAULT_BYTES + 16) throw new Error('Vault data size is invalid.');
  const key = await deriveKey(password, salt);
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
    decipher.setAAD(AAD);
    decipher.setAuthTag(data.subarray(data.length - 16));
    const plaintext = Buffer.concat([decipher.update(data.subarray(0, -16)), decipher.final()]);
    try { return { state: validatePayload(JSON.parse(plaintext.toString('utf8'))), version: 2, salt, key: Buffer.from(key) }; }
    finally { plaintext.fill(0); }
  } catch (error) {
    if (/unsupported format/.test(error.message)) throw error;
    throw new Error('Wrong master password or vault authentication failed.');
  } finally { key.fill(0); }
}
function encryptVault(state, key, salt) {
  const plaintext = Buffer.from(JSON.stringify(validatePayload(state)), 'utf8');
  if (plaintext.length > HEXIKEYS_MAX_VAULT_BYTES) throw new Error('Vault is too large to save.');
  const nonce = crypto.randomBytes(12);
  try {
    const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(AAD);
    const data = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
    return Buffer.from(JSON.stringify({ format: 'HexiKeysVault', version: 2, kdf: SCRYPT, cipher: 'AES-256-GCM', salt: b64(salt), nonce: b64(nonce), data: b64(data) }), 'utf8');
  } finally { plaintext.fill(0); }
}
async function readBlob(file) {
  const stat = await fs.stat(file);
  if (!stat.isFile() || stat.size < 1 || stat.size > MAX_FILE_BYTES) throw new Error('Vault file size is invalid.');
  let blob;
  try { blob = JSON.parse(await fs.readFile(file, 'utf8')); } catch { throw new Error('Vault file is damaged or has an unsupported format.'); }
  return { blob: validateSerialized(blob), raw: await fs.readFile(file) };
}
async function writeAtomic(file, bytes) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const pending = path.join(path.dirname(file), `.${path.basename(file)}.${crypto.randomUUID()}.tmp`);
  let handle;
  try {
    handle = await fs.open(pending, 'wx', 0o600);
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close(); handle = null;
    await fs.rename(pending, file);
  } finally {
    await handle?.close().catch(() => {});
    await fs.rm(pending, { force: true }).catch(() => {});
  }
}
async function preserveLegacy(file, raw) {
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '');
  const backup = `${file.slice(0, -4)}.legacy-v1-${stamp}.dat.bak`;
  const handle = await fs.open(backup, 'wx', 0o600);
  try { await handle.writeFile(raw); await handle.sync(); }
  finally { await handle.close(); }
  return backup;
}

export function defaultHexiKeysVaultPath({ env = process.env, home = os.homedir() } = {}) {
  if (env.HEXIGRID_HEXIKEYS_VAULT) return path.resolve(env.HEXIGRID_HEXIKEYS_VAULT);
  const root = env.APPDATA || home;
  const legacy = path.join(root, 'SimpleVault', 'vault.dat');
  return existsSync(legacy) ? legacy : path.join(root, 'HexiKeys', 'vault.dat');
}

export class HexiKeysVault {
  #file;
  #lockFile;
  #key = null;
  #salt = null;
  #state = null;
  #lockToken = null;
  #lastActivity = 0;
  #idleTimer = null;
  #idleMs;
  #queue = Promise.resolve();

  constructor({ file = defaultHexiKeysVaultPath(), idleMs = 10 * 60 * 1000, now = () => Date.now() } = {}) {
    this.#file = path.resolve(file);
    this.#lockFile = path.join(path.dirname(this.#file), '.hexikeys-writer.lock');
    this.#idleMs = idleMs;
    this.now = now;
  }

  async status() {
    this.#expireIfIdle();
    let configured = false;
    try { configured = (await fs.stat(this.#file)).isFile(); } catch {}
    return Object.freeze({ configured, unlocked: Boolean(this.#key && this.#state), itemCount: this.#state?.entries?.length ?? null });
  }

  async setup(password, confirmation) {
    return this.#serial(async () => {
      if (typeof password !== 'string' || password.length < 12) throw new Error('Use at least 12 characters for a new master password.');
      if (password !== confirmation) throw new Error('The master passwords do not match.');
      await this.#acquireLock();
      try {
        try { await fs.access(this.#file); throw new Error('A HexiKeys vault already exists. Unlock it instead.'); }
        catch (error) { if (error.message.includes('already exists')) throw error; if (error.code !== 'ENOENT') throw error; }
        const salt = crypto.randomBytes(16), key = await deriveKey(password, salt), state = { entries: [] };
        try { await writeAtomic(this.#file, encryptVault(state, key, salt)); this.#setSession(state, key, salt); }
        catch (error) { key.fill(0); await this.#releaseLock(); throw error; }
        return this.status();
      } catch (error) { await this.#releaseLock(); throw error; }
    });
  }

  async unlock(password) {
    return this.#serial(async () => {
      await this.#acquireLock();
      try {
        const { blob, raw } = await readBlob(this.#file);
        const opened = await decryptVault(blob, password);
        if (opened.version === 1) {
          const salt = crypto.randomBytes(16), key = await deriveKey(password, salt);
          let backup;
          try { backup = await preserveLegacy(this.#file, raw); await writeAtomic(this.#file, encryptVault(opened.state, key, salt)); }
          catch (error) { key.fill(0); throw error; }
          this.#setSession(opened.state, key, salt);
          return { ...(await this.status()), migrated: true, backup };
        }
        this.#setSession(opened.state, opened.key, opened.salt);
        return this.status();
      } catch (error) { await this.#releaseLock(); throw error; }
    });
  }

  async lock() {
    return this.#serial(async () => { this.#clearSession(); await this.#releaseLock(); return this.status(); });
  }

  async list() {
    return this.#serial(async () => {
      this.#requireUnlocked();
      return this.#touch(this.#state.entries.map(entry => ({
        id: entry.id, title: entry.title, category: entry.category || 'Other', purpose: entry.purpose || '',
        created: entry.created || '', updated: entry.updated || '',
        fields: (entry.fields || []).map(field => ({ id: field.id || '', label: field.label, secret: field.secret === true })),
      })));
    });
  }

  async get(entryId) {
    return this.#serial(async () => {
      this.#requireUnlocked();
      const entry = this.#state.entries.find(item => item.id === entryId);
      if (!entry) throw new Error('Vault item not found.');
      return this.#touch(structuredClone(entry));
    });
  }

  async save(item) {
    return this.#serial(async () => {
      this.#requireUnlocked();
      const current = item?.id ? this.#state.entries.find(entry => entry.id === item.id) : null;
      if (item?.id && !current) throw new Error('Vault item not found. Refresh the list and try again.');
      const updated = validateItem(item, current, this.now());
      const candidate = structuredClone(this.#state);
      const index = candidate.entries.findIndex(entry => entry.id === updated.id);
      if (index < 0) candidate.entries.push(updated); else candidate.entries[index] = updated;
      const grid = candidate.integrations?.hexigrid;
      if (Array.isArray(grid?.grants)) {
        const liveFieldIds = new Set(updated.fields.map(field => field.id));
        for (const grant of grid.grants) {
          if (grant?.entryId === updated.id && !liveFieldIds.has(grant.fieldId) && grant.revokedAt == null) grant.revokedAt = Math.floor(this.now() / 1000);
        }
      }
      await this.#persist(candidate);
      return this.#touch({ id: updated.id });
    });
  }

  async delete(entryId) {
    return this.#serial(async () => {
      this.#requireUnlocked();
      if (!this.#state.entries.some(entry => entry.id === entryId)) throw new Error('Vault item not found.');
      const candidate = structuredClone(this.#state);
      candidate.entries = candidate.entries.filter(entry => entry.id !== entryId);
      const grid = candidate.integrations?.hexigrid;
      if (Array.isArray(grid?.grants)) for (const grant of grid.grants) if (grant?.entryId === entryId && grant.revokedAt == null) grant.revokedAt = Math.floor(this.now() / 1000);
      await this.#persist(candidate);
      this.#touch(true);
      return { deleted: true };
    });
  }

  async references() {
    return this.#serial(async () => { this.#requireUnlocked(); return this.#touch(listHexiKeysReferences(this.#state)); });
  }

  async reference(id) {
    return this.#serial(async () => { this.#requireUnlocked(); return this.#touch(findHexiKeysReference(this.#state, id)); });
  }

  async createReference(input) {
    return this.#serial(async () => {
      this.#requireUnlocked();
      const result = createHexiKeysReference(this.#state, input, Math.floor(this.now() / 1000));
      await this.#persist(result.candidate);
      return this.#touch({ grantId: result.grantId });
    });
  }

  async revokeReference(id) {
    return this.#serial(async () => {
      this.#requireUnlocked();
      await this.#persist(revokeHexiKeysReference(this.#state, id, Math.floor(this.now() / 1000)));
      return this.#touch({ revoked: true });
    });
  }

  async consumeReference(request) {
    return this.#serial(async () => {
      this.#requireUnlocked();
      const result = consumeHexiKeysReference(this.#state, request, Math.floor(this.now() / 1000));
      await this.#persist(result.candidate);
      this.#touch(true);
      return { value: result.value, receipt: result.receipt };
    });
  }

  async changePassword(currentPassword, newPassword, confirmation) {
    return this.#serial(async () => {
      this.#requireUnlocked();
      if (typeof newPassword !== 'string' || newPassword.length < 12 || newPassword !== confirmation) throw new Error('Use a matching new master password with at least 12 characters.');
      const current = await deriveKey(currentPassword, this.#salt);
      try { if (!crypto.timingSafeEqual(current, this.#key)) throw new Error('Current master password is incorrect.'); }
      finally { current.fill(0); }
      const salt = crypto.randomBytes(16), key = await deriveKey(newPassword, salt);
      try { await writeAtomic(this.#file, encryptVault(this.#state, key, salt)); }
      catch (error) { key.fill(0); throw error; }
      this.#setSession(this.#state, key, salt);
      return this.status();
    });
  }

  async exportEncryptedBackup() {
    return this.#serial(async () => { this.#requireUnlocked(); this.#touch(true); return fs.readFile(this.#file); });
  }

  async restoreEncryptedBackup(bytes, password) {
    return this.#serial(async () => {
      this.#requireUnlocked();
      if (!(Buffer.isBuffer(bytes) || bytes instanceof Uint8Array) || bytes.byteLength < 1 || bytes.byteLength > MAX_FILE_BYTES) throw new Error('Encrypted backup size is invalid.');
      let blob;
      try { blob = JSON.parse(Buffer.from(bytes).toString('utf8')); } catch { throw new Error('Choose a valid encrypted HexiKeys backup.'); }
      const opened = await decryptVault(validateSerialized(blob), password);
      const salt = crypto.randomBytes(16), key = await deriveKey(password, salt);
      try { await writeAtomic(this.#file, encryptVault(opened.state, key, salt)); }
      catch (error) { key.fill(0); throw error; }
      this.#setSession(opened.state, key, salt);
      return this.status();
    });
  }

  async mutate(mutator) {
    return this.#serial(async () => {
      this.#requireUnlocked();
      const candidate = await mutator(structuredClone(this.#state));
      await this.#persist(candidate);
      return this.#touch(structuredClone(this.#state));
    });
  }

  #setSession(state, key, salt) {
    this.#clearSession();
    this.#state = state; this.#key = Buffer.from(key); this.#salt = Buffer.from(salt);
    if (Buffer.isBuffer(key)) key.fill(0);
    this.#touch(true);
  }
  #clearSession() {
    clearTimeout(this.#idleTimer); this.#idleTimer = null;
    this.#key?.fill(0); this.#salt?.fill(0);
    this.#key = null; this.#salt = null; this.#state = null;
  }
  #expireIfIdle() {
    if (this.#key && this.now() - this.#lastActivity >= this.#idleMs) { this.#clearSession(); void this.#releaseLock(); }
  }
  #touch(value) {
    if (value === true) { this.#lastActivity = this.now(); this.#scheduleIdleLock(); return undefined; }
    this.#lastActivity = this.now(); this.#scheduleIdleLock(); return value;
  }
  #scheduleIdleLock() {
    clearTimeout(this.#idleTimer);
    if (!this.#key) return;
    this.#idleTimer = setTimeout(() => { this.#clearSession(); void this.#releaseLock(); }, this.#idleMs);
    this.#idleTimer.unref?.();
  }
  #requireUnlocked() { this.#expireIfIdle(); if (!this.#key || !this.#state) throw new Error('Unlock HexiKeys to continue.'); }
  async #persist(candidate) { validatePayload(candidate); await writeAtomic(this.#file, encryptVault(candidate, this.#key, this.#salt)); this.#state = candidate; }
  async #acquireLock() {
    if (this.#lockToken) return;
    await fs.mkdir(path.dirname(this.#lockFile), { recursive: true });
    const token = crypto.randomUUID();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const handle = await fs.open(this.#lockFile, 'wx', 0o600);
        await handle.writeFile(JSON.stringify({ pid: process.pid, token })); await handle.sync(); await handle.close();
        this.#lockToken = token; return;
      } catch (error) {
        if (error.code !== 'EEXIST') throw new Error('HexiKeys could not secure exclusive vault access.');
        let record;
        try { record = JSON.parse(await fs.readFile(this.#lockFile, 'utf8')); } catch { throw new Error('Another HexiKeys session owns the vault. Close it and retry.'); }
        let alive = true;
        try { process.kill(record.pid, 0); } catch (check) { if (check.code === 'ESRCH') alive = false; }
        if (alive || !Number.isSafeInteger(record.pid) || record.pid <= 0 || typeof record.token !== 'string') throw new Error('Another HexiKeys session owns the vault. Close it and retry.');
        try { await fs.rm(this.#lockFile); } catch { throw new Error('HexiKeys could not recover its previous vault session safely.'); }
      }
    }
    throw new Error('HexiKeys could not secure exclusive vault access.');
  }
  async #releaseLock() {
    if (!this.#lockToken) return;
    const token = this.#lockToken; this.#lockToken = null;
    try {
      const record = JSON.parse(await fs.readFile(this.#lockFile, 'utf8'));
      if (record.pid === process.pid && record.token === token) await fs.rm(this.#lockFile);
    } catch {}
  }
  #serial(callback) {
    const operation = this.#queue.catch(() => {}).then(callback);
    this.#queue = operation.catch(() => {});
    return operation;
  }
}

function validateItem(item, current, now) {
  if (!item || Array.isArray(item) || typeof item !== 'object' || typeof item.title !== 'string' || !item.title.trim() || item.title.trim().length > 120 || !HEXIKEYS_CATEGORIES.includes(item.category)) throw new Error('Enter an item name and category.');
  if (typeof item.purpose !== 'string' || item.purpose.length > 2000 || !Array.isArray(item.fields) || item.fields.length > 1000) throw new Error('Vault item details are invalid.');
  const oldFields = new Map((current?.fields || []).map(field => [field.id, field]));
  const fields = item.fields.map(field => {
    if (!field || Array.isArray(field) || typeof field !== 'object' || typeof field.label !== 'string' || field.label.trim().length > 128 || typeof field.value !== 'string' || Buffer.byteLength(field.value, 'utf8') > 1024 * 1024) throw new Error('A vault field is invalid or too large.');
    const previous = oldFields.get(field.id);
    const id = previous && field.value === previous.value ? previous.id : crypto.randomBytes(16).toString('hex');
    return { id, label: field.label.trim() || 'Detail', value: field.value, secret: field.secret === true };
  }).filter(field => field.label || field.value);
  const iso = new Date(now).toISOString().replace(/\.\d{3}Z$/, '');
  return { ...(current || {}), id: current?.id || crypto.randomBytes(8).toString('hex'), title: item.title.trim(), category: item.category, purpose: item.purpose.trim(), fields,
    ...(current?.created ? {} : { created: iso }), updated: iso };
}

export function generateHexiKeysPassword({ length = 24, symbols = true } = {}) {
  if (!Number.isInteger(length) || length < 12 || length > 128 || typeof symbols !== 'boolean') throw new Error('Choose a password length from 12 to 128 characters.');
  const groups = ['abcdefghijklmnopqrstuvwxyz', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', '0123456789'];
  if (symbols) groups.push('!@#$%^&*()-_=+[]{}:,.?');
  const alphabet = groups.join('');
  const chars = groups.map(group => group[crypto.randomInt(group.length)]);
  while (chars.length < length) chars.push(alphabet[crypto.randomInt(alphabet.length)]);
  for (let index = chars.length - 1; index > 0; index -= 1) { const swap = crypto.randomInt(index + 1); [chars[index], chars[swap]] = [chars[swap], chars[index]]; }
  return chars.join('');
}
