import { scryptAsync } from './vendor/hexikeys-scrypt.mjs';
import { HEXIKEYS_MAX_VAULT_BYTES, MAX_FILE_BYTES, SCRYPT, HEXIKEYS_AAD, validatePayload, validateSerialized,
  hexikeysList, saveHexiKeysEntry, deleteHexiKeysEntry, makeHexiKeysPassword } from './hexikeys-schema.mjs';

const encoder = new TextEncoder();
const aad = encoder.encode(HEXIKEYS_AAD);
const random = size => crypto.getRandomValues(new Uint8Array(size));
const randomId = size => Array.from(random(size), b => b.toString(16).padStart(2, '0')).join('');
function randomInt(max) {
  let value;
  do { value = random(1)[0]; } while (value >= 256 - (256 % max));
  return value % max;
}

async function derive(password, salt) {
  if (!password || typeof password !== 'string' || password.length > 4096) throw new Error('Enter a valid master password.');
  const input = encoder.encode(password);
  let key;
  try {
    if (input.length > 4096) throw new Error('Enter a valid master password.');
    key = await scryptAsync(input, salt, { N: SCRYPT.n, r: SCRYPT.r, p: SCRYPT.p, dkLen: 32, maxmem: 128 * 1024 * 1024 });
    return await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt', 'decrypt']);
  } finally { input.fill(0); key?.fill(0); }
}

// This is the same v2 file as HexiKeys on desktop. Only the encrypted envelope goes to IndexedDB.
export function createDeviceHexiKeys(storage, { bytesToBase64: encode, base64ToBytes: decode }, onLock) {
  let session, timer, expires = 0, epoch = 0, queue = Promise.resolve();
  const locked = () => new Error('Unlock your HexiKeys vault first.');
  function lock() {
    clearTimeout(timer);
    session = null;
    epoch++;
    onLock();
  }
  function check(start) {
    if (start !== epoch) throw locked();
    storage.current();
    if (session && Date.now() >= expires) { lock(); throw locked(); }
  }
  function touch() {
    clearTimeout(timer);
    expires = Date.now() + 600000;
    timer = setTimeout(lock, 600000);
  }
  function bytes(value, length) {
    if (typeof value !== 'string' || value.length > MAX_FILE_BYTES * 2) throw new Error('Invalid HexiKeys backup.');
    const data = decode(value);
    if ((length && data.length !== length) || encode(data) !== value) throw new Error('Invalid HexiKeys backup.');
    return data;
  }
  async function open(envelope, password) {
    if (validateSerialized(envelope).version !== 2) throw new Error('Upgrade this legacy backup in HexiKeys before importing it.');
    const salt = bytes(envelope.salt, 16), iv = bytes(envelope.nonce, 12), data = bytes(envelope.data);
    if (data.length < 16 || data.length > HEXIKEYS_MAX_VAULT_BYTES + 16) throw new Error('Vault data size is invalid.');
    const key = await derive(password, salt);
    let plaintext;
    try {
      plaintext = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, data));
      return { state: validatePayload(JSON.parse(new TextDecoder().decode(plaintext))), key, salt, envelope };
    } catch { throw new Error('Wrong master password or vault authentication failed.'); }
    finally { plaintext?.fill(0); }
  }
  async function save(state, start, password) {
    check(start);
    const previous = session?.envelope.nonce ?? null;
    const salt = password === undefined ? session.salt : random(16);
    const key = password === undefined ? session.key : await derive(password, salt);
    check(start);
    const iv = random(12), plaintext = encoder.encode(JSON.stringify(validatePayload(state)));
    let data;
    try {
      if (plaintext.byteLength > HEXIKEYS_MAX_VAULT_BYTES) throw new Error('Vault is too large to save.');
      data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, plaintext);
    } finally { plaintext.fill(0); }
    const envelope = { format:'HexiKeysVault', version:2, kdf:SCRYPT, cipher:'AES-256-GCM',
      salt:encode(salt), nonce:encode(iv), data:encode(new Uint8Array(data)) };
    await storage.save(envelope, previous, () => check(start));
    check(start);
    session = { state, key, salt, envelope };
    touch();
  }
  const status = configured => ({ vault: { configured, unlocked:Boolean(session), temporary:storage.temporary } });
  async function dispatch(start, route, { method = 'GET', body = {} }) {
    check(start);
    if (route === '' || route === 'setup' || route === 'unlock') {
      const envelope = await storage.read();
      check(start);
      if (!route) {
        if (session && envelope?.nonce !== session.envelope.nonce) { lock(); throw locked(); }
        return status(Boolean(envelope));
      }
      if (session || method !== 'POST') throw new Error('Lock the current vault first.');
      if (route === 'setup') {
        if (envelope) throw new Error('A HexiKeys vault already exists. Unlock it instead.');
        if (typeof body.password !== 'string' || body.password.length < 12 || body.password !== body.confirmation)
          throw new Error('Use a matching master password with at least 12 characters.');
        await save({ entries: [] }, start, body.password);
      } else {
        const opened = await open(envelope, body.password);
        check(start);
        session = opened;
        touch();
      }
      return status(true);
    }
    if (!session) throw locked();
    touch();
    const { state, envelope } = session;
    if (route === 'items' && method === 'GET') return { items:hexikeysList(state) };
    if (route === 'items' && method === 'POST') {
      const { candidate, id } = saveHexiKeysEntry(state, body, randomId);
      await save(candidate, start);
      return { id };
    }
    if (route.startsWith('items/')) {
      const id = decodeURIComponent(route.slice(6));
      const item = state.entries.find(entry => entry.id === id);
      if (!item) throw new Error('Vault item not found.');
      if (method === 'GET') return { item:structuredClone(item) };
      if (method === 'DELETE' && body.approved === true) {
        await save(deleteHexiKeysEntry(state, id), start);
        return { deleted:true };
      }
    }
    if (method === 'POST' && route === 'generate') return { password:makeHexiKeysPassword(randomInt, body) };
    if (method === 'POST' && route === 'password') {
      if (typeof body.newPassword !== 'string' || body.newPassword.length < 12 || body.newPassword !== body.confirmation)
        throw new Error('Use a matching new master password with at least 12 characters.');
      await open(envelope, body.currentPassword);
      await save(state, start, body.newPassword);
      return status(true);
    }
    if (method === 'POST' && route === 'backup') return new Blob([JSON.stringify(envelope)], { type:'application/octet-stream' });
    if (method === 'POST' && route === 'restore') {
      let blob;
      try {
        const raw = body.backup instanceof Uint8Array ? body.backup : bytes(body.backup);
        if (raw.length > MAX_FILE_BYTES) throw new Error();
        blob = JSON.parse(new TextDecoder().decode(raw));
      } catch { throw new Error('Choose a valid encrypted HexiKeys backup.'); }
      const opened = await open(blob, body.password);
      await save(opened.state, start, body.password);
      return status(true);
    }
    throw new Error('This vault action is unavailable on this device.');
  }
  function request(route = '', options = {}) {
    if (route === 'lock') { lock(); return Promise.resolve(status(true)); }
    const start = epoch;
    const action = queue.then(() => dispatch(start, route, options));
    queue = action.then(() => {}, () => {});
    return action;
  }
  return Object.freeze({ request, lock });
}
