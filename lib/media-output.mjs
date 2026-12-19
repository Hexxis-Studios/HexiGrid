const maxBytes = 64 * 1024 * 1024;

// Enforce the actual streamed size even for compressed and chunked responses.
export async function readMediaBody(response, limit) {
  const tooLarge = () => new Error('Media response exceeds the local size limit.');
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel().catch(()=>{});
    throw tooLarge();
  }
  if (!response.body) throw new Error('The provider returned an empty response.');
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.byteLength;
    if (length > limit) throw tooLarge();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks,length);
}

export function decodeMedia(value, limit = maxBytes) {
  if (typeof value !== 'string' || !value || value.length > Math.ceil(limit/3)*4)
    throw new Error('The provider returned invalid or oversized media data.');
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  if (value.length % 4 === 1 || (padding && value.length % 4 !== 0) ||
      /[^A-Za-z0-9+/]/.test(value.slice(0,value.length-padding)))
    throw new Error('The provider returned invalid or oversized media data.');
  const bytes = Buffer.from(value,'base64');
  if (!bytes.length || bytes.length > limit) throw new Error('Media response exceeds the local size limit.');
  return bytes;
}

export function identifyOutput(bytes, kind) {
  if (!bytes?.length || bytes.length > maxBytes) throw new Error('Expected a nonempty file up to 64 MB.');
  const tag = (offset, value) => bytes.subarray(offset, offset + value.length).equals(Buffer.from(value));
  if (kind === 'image') {
    if (bytes.length >= 57 && tag(0,[137,80,78,71,13,10,26,10]) && tag(12,'IHDR') && bytes.readUInt32BE(16) && bytes.readUInt32BE(20) && bytes.includes(Buffer.from('IEND'),33)) return ['image/png','png'];
    if (bytes.length > 20 && tag(0,[255,216,255]) && bytes.includes(Buffer.from([255,217]),3)) return ['image/jpeg','jpg'];
    if (bytes.length >= 20 && tag(0,'RIFF') && tag(8,'WEBP') && tag(12,'VP8') && bytes.readUInt32LE(4) + 8 <= bytes.length) return ['image/webp','webp'];
  }
  if (kind === 'video' && tag(4,'ftyp')) return ['video/mp4','mp4'];
  if (kind === 'music') {
    if (tag(0,'ID3') || (bytes[0] === 255 && (bytes[1] & 224) === 224)) return ['audio/mpeg','mp3'];
    if (tag(0,'RIFF') && tag(8,'WAVE')) return ['audio/wav','wav'];
  }
  throw new Error('The returned file did not match the requested media format.');
}
