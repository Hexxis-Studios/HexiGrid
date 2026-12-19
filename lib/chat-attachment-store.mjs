import { createHash } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import { chatAttachmentKind, validChatAttachments } from '../public/chat-attachments.mjs';

const unavailable = () => Object.assign(new Error('The original attachment is missing or has changed. Ask the sender to attach it again.'), { status: 404 });

export function createChatAttachmentStore(root) {
  const location = file => path.join(root, file.id + '.bin');
  async function read(file) {
    if (!validChatAttachments([file])) throw unavailable();
    const name = location(file);
    const stat = await fs.lstat(name).catch(() => null);
    if (!stat?.isFile() || stat.size !== file.bytes) throw unavailable();
    const handle = await fs.open(name, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    try {
      const opened = await handle.stat();
      if (stat.dev !== opened.dev || stat.ino !== opened.ino || opened.size !== file.bytes) throw unavailable();
      const bytes = await handle.readFile();
      if (bytes.length !== file.bytes || createHash('sha256').update(bytes).digest('hex') !== file.sha256) throw unavailable();
      return bytes;
    } finally { await handle.close(); }
  }
  async function save(message, recipients, prepared, authorize = () => {}) {
    if (!prepared.length) return;
    if (!validChatAttachments(prepared) || !recipients.length || message.role !== 'user') throw new Error('Invalid chat attachment.');
    const created = [];
    try {
      await fs.mkdir(root, { recursive: true });
      for (const file of prepared) {
        authorize();
        const filename = location(file);
        const handle = await fs.open(filename, 'wx', 0o600);
        created.push(filename);
        try { await handle.writeFile(file.data, 'base64'); } finally { await handle.close(); }
      }
      authorize();
      message.attachments = prepared.map(({ data, ...metadata }) => metadata);
      message.attachmentRecipients = [...recipients];
    } catch (error) {
      await Promise.allSettled(created.map(filename => fs.unlink(filename)));
      throw error;
    }
  }
  return { read, save };
}

export function sendChatAttachment(res, file, bytes) {
  const image = chatAttachmentKind(file) === 'image';
  res.writeHead(200, {
    'Content-Type': image ? file.mimeType : 'application/octet-stream',
    'Content-Disposition': (image ? 'inline' : 'attachment') + "; filename*=UTF-8''" +
      encodeURIComponent(file.name).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16)),
    'Content-Length': bytes.length, 'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox",
  });
  res.end(bytes);
}
