// Keep both the subject and the final correction under a UTF-8 byte ceiling.
export function memoryExcerpt(text, limit) {
  const bytes = Buffer.from(text);
  if (bytes.length <= limit) return text;
  const marker = ' … ';
  const remaining = limit - Buffer.byteLength(marker);
  if (remaining < 8) return '';
  let left = Math.floor(remaining / 2);
  while ((bytes[left] & 0xc0) === 0x80) left--;
  let right = bytes.length - (remaining - left);
  while ((bytes[right] & 0xc0) === 0x80) right++;
  return bytes.toString('utf8', 0, left) + marker + bytes.toString('utf8', right);
}
