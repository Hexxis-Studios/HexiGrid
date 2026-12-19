// Shortcuts are separate from workspace revisions. Old clients can still save
// records, and removing a shortcut never deletes workspace data or signs in.
export const computerPurpose = 'hexigrid-workspace-computer-v1';
export const computerId = id => typeof id === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id);

export function privateComputerUrl(value) {
  if (typeof value !== 'string' || value.length > 270 ||
      !/^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2,}ts\.net(?::[1-9]\d{0,4})?\/?$/.test(value)) return '';
  try { return new URL(value).origin; } catch { return ''; }
}

export function computerEnvelope(value) {
  const { format, version, purpose, cipher, kdf, iterations, salt, iv, ciphertext } = value || {};
  if (format !== 'hexigrid-browser-vault' || version !== 1 || purpose !== computerPurpose ||
      cipher !== 'AES-256-GCM' || kdf !== 'PBKDF2-SHA-256' || iterations !== 600000 ||
      typeof salt !== 'string' || !/^[A-Za-z0-9+/]{22}==$/.test(salt) ||
      typeof iv !== 'string' || !/^[A-Za-z0-9+/]{16}$/.test(iv) ||
      typeof ciphertext !== 'string' || ciphertext.length > 4096 || ciphertext.length % 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(ciphertext)) throw new Error('Invalid encrypted computer shortcut.');
  return { format, version, purpose, cipher, kdf, iterations, salt, iv, ciphertext };
}

const day = 86400000;
export async function publishComputer({ drive, subject, record, id, url, host, checkAccount }, crypto = globalThis.HexiGridBrowserCrypto) {
  if (!computerId(id) || !subject || !record.fileId || (url !== '' && !privateComputerUrl(url))) throw new Error('Check the private computer address.');
  checkAccount();
  const sealed = await crypto.encryptWithPassphrase({
    subject, root: record.fileId, id, url: privateComputerUrl(url), issued: Date.now(),
    ...(url && host === true ? { host: true } : {})
  }, record.key, computerPurpose);
  checkAccount();
  await drive.saveComputer(id, computerEnvelope(sealed));
  checkAccount();
}

export async function discoverComputers({ drive, subject, record, checkAccount, localId, localUrl }, crypto = globalThis.HexiGridBrowserCrypto) {
  checkAccount();
  const entries = await drive.listComputers();
  const computers = new Map();
  for (const { id, envelope } of entries) {
    checkAccount();
    if (!computerId(id) || id === localId) continue;
    let value;
    try { value = await crypto.decryptWithPassphrase(computerEnvelope(envelope), record.key, computerPurpose); }
    catch { continue; } // A previous workspace can have a different encryption key.
    checkAccount();
    if (value?.id !== id || value.subject !== subject || value.root !== record.fileId ||
        !Number.isSafeInteger(value.issued) || value.issued < Date.now() - 7 * day ||
        value.issued > Date.now() + 300000 || (value.url !== '' && !privateComputerUrl(value.url))) continue;
    if (!computers.has(id) || computers.get(id).issued < value.issued) computers.set(id, value);
  }
  checkAccount();
  const ownAddress = privateComputerUrl(localUrl);
  return [...computers.values()].filter(item => item.url && privateComputerUrl(item.url) !== ownAddress)
    .map(({ id, url, host }) => ({
      id, name: new URL(url).hostname.split('.')[0].slice(0, 60), url: privateComputerUrl(url),
      ...(host === true ? { host: true } : {})
    }));
}
