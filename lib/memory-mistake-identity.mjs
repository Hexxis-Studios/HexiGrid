import crypto from 'node:crypto';

export function makeMistakeId(authority, idempotencyKey) {
  const input = `${authority.lineageId}\u0000${authority.author.kind}\u0000${authority.author.id}\u0000${idempotencyKey}`;
  const hex = crypto.createHash('sha256').update(input).digest('hex').slice(0, 32).split('');
  hex[12] = '4';
  hex[16] = ((parseInt(hex[16], 16) & 3) | 8).toString(16);
  return `mistake-${hex.slice(0, 8).join('')}-${hex.slice(8, 12).join('')}-${hex.slice(12, 16).join('')}-${hex.slice(16, 20).join('')}-${hex.slice(20).join('')}`;
}

export function correctionKey(id, expectedRevision) {
  return `correction-${id}-${expectedRevision}`;
}
