export const chatAttachmentLimit = 6 * 1024 * 1024;
const textTypes = new Set(['application/json','application/xml','application/javascript','application/yaml','application/x-yaml']);
const imageTypes = new Set(['image/png','image/jpeg','image/webp']);
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
const validName = value => typeof value === 'string' && value.length > 0 && value.length <= 180 &&
  value === value.trim() && !/^[.]+$|[\\/\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(value);
const validType = value => typeof value === 'string' && /^[a-z0-9.+_-]{1,64}\/[a-z0-9.+_-]{1,100}$/.test(value);

export function chatAttachmentKind({ name, mimeType }) {
  if (imageTypes.has(mimeType)) return 'image';
  if (mimeType?.startsWith('text/') || textTypes.has(mimeType) ||
      /\.(?:txt|md|markdown|csv|tsv|jsonl?|xml|ya?ml|log|ini|toml|html?|css|[cm]?js|tsx?|py|rs|java|go|c|cpp|h|sql|sh)$/i.test(name)) return 'text';
  return 'binary';
}

export function chatAttachmentText(file, bytes) {
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    if (!text.includes('\0')) return text;
  } catch {}
  fail('Save ' + file.name + ' as UTF-8 text before attaching it to a model.', 422);
}

export function assertChatModelFiles(attachments, { images = true } = {}) {
  let textBytes = 0;
  for (const file of attachments) {
    const kind = chatAttachmentKind(file);
    if (kind === 'binary') fail('This model connection accepts UTF-8 text files and PNG, JPEG or WebP images. Remove ' + file.name + ' or choose a paired agent that accepts files.', 422);
    if (kind === 'image') {
      if (!images) fail('Choose a vision-capable model connection to share images.', 422);
      if (file.bytes > 1536 * 1024) fail('Resize each image to 1.5 MiB or less for this model.', 413);
    } else {
      textBytes += file.bytes;
      if (textBytes > 64 * 1024) fail('Attach up to 64 KiB of text per model request. Split larger files across messages.', 413);
    }
  }
}

// A restored chat can display the originals, but cannot resume their old delivery.
export function portableChatRooms(rooms) {
  return rooms.map(room => {
    if (!room.messages?.some?.(message => message?.attachmentRecipients)) return room;
    return { ...room, messages: room.messages.map(({ attachmentRecipients, ...message }) => message) };
  });
}

export function validChatAttachments(list) {
  return Array.isArray(list) && list.length > 0 && list.length <= 8 &&
    list.every(file => typeof file?.id === 'string' && /^file-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(file.id) &&
      validName(file.name) && validType(file.mimeType) && Number.isSafeInteger(file.bytes) && file.bytes > 0 &&
      typeof file.sha256 === 'string' && /^[a-f0-9]{64}$/.test(file.sha256)) &&
    new Set(list.map(file => file.id)).size === list.length &&
    list.reduce((total, item) => total + item.bytes, 0) <= chatAttachmentLimit;
}

export async function prepareChatAttachments(input) {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > 8) fail('Attach up to eight files at once.');
  let remaining = chatAttachmentLimit;
  const files = [];
  for (const file of input) {
    if (!validName(file?.name)) fail('Choose a filename without folders or control characters, up to 180 characters.');
    const { name, data } = file;
    if (typeof data !== 'string' || !data.length || data.length % 4 || /[^A-Za-z0-9+/=]/.test(data)) fail('An attachment is empty or incomplete. Choose it again.');
    if (data.length > Math.ceil(remaining / 3) * 4) fail('Attach up to 6 MiB in total.', 413);
    let bytes;
    try {
      if (typeof Buffer !== 'undefined') bytes = Buffer.from(data, 'base64');
      else if (Uint8Array.fromBase64) bytes = Uint8Array.fromBase64(data, { lastChunkHandling: 'strict' });
      else {
        const binary = atob(data);
        // Older WebViews silently discard nonzero padding bits in the final group.
        const tail = binary.length % 3;
        if (tail && btoa(binary.slice(-tail)) !== data.slice(-4)) fail('Incomplete attachment data.');
        bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      }
    } catch { fail('An attachment could not be decoded. Choose it again.'); }
    if (!bytes.length || (typeof Buffer !== 'undefined' && bytes.toString('base64') !== data) ||
        data.length !== 4 * Math.ceil(bytes.length / 3) || data.indexOf('=') !==
        (bytes.length % 3 ? data.length - 3 + bytes.length % 3 : -1)) fail('Incomplete attachment data.');
    remaining -= bytes.length;
    if (remaining < 0) fail('Attach up to 6 MiB in total.', 413);
    const starts = (...values) => values.every((n, i) => bytes[i] === n);
    const image = starts(137,80,78,71,13,10,26,10) ? 'image/png' : starts(255,216,255) ? 'image/jpeg' :
      starts(82,73,70,70) && String.fromCharCode(...bytes.subarray(8,12)) === 'WEBP' ? 'image/webp' : '';
    const type = String(file.mimeType || '').toLowerCase();
    if (imageTypes.has(type) && type !== image) fail('An image does not match its declared format. Choose the original image again.');
    const mimeType = image || (validType(type) ? type : 'application/octet-stream');
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const sha256 = Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
    files.push({ id: 'file-' + crypto.randomUUID(), name, mimeType, bytes: bytes.length, sha256, data });
  }
  return files;
}
