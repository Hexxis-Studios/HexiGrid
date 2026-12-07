const MAX_MODEL_BYTES = 64 * 1024 * 1024;
const JSON_CHUNK = 0x4E4F534A;

function hasExternalUri(value) {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(hasExternalUri);
  return Object.entries(value).some(([key, child]) => key === 'uri' || hasExternalUri(child));
}

export function validateAvatarModelBytes(bytes) {
  if (bytes.length < 20 || bytes.length > MAX_MODEL_BYTES) throw new Error('The 3D avatar must be at most 64 MB.');
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (header.getUint32(0, false) !== 0x676c5446 || header.getUint32(4, true) !== 2 || header.getUint32(8, true) !== bytes.length) throw new Error('The file is not a valid GLB 2.0 model.');
  const jsonLength = header.getUint32(12, true);
  if (header.getUint32(16, true) !== JSON_CHUNK || jsonLength < 2 || 20 + jsonLength > bytes.length) throw new Error('The GLB model has an invalid scene description.');
  let document;
  try { document = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength))); }
  catch { throw new Error('The GLB scene description could not be read.'); }
  if (hasExternalUri(document)) throw new Error('The 3D avatar must be self-contained and cannot load outside files or URLs.');
  const vrmc = document.extensions?.VRMC_vrm;
  const legacyVrm = document.extensions?.VRM;
  let vrmVersion = '';
  if (vrmc) {
    if (vrmc.specVersion !== '1.0') throw new Error('This VRM version is not supported. Choose a VRM 1.0 model or convert it to GLB.');
    vrmVersion = '1.0';
  } else if (legacyVrm) {
    if (legacyVrm.specVersion !== '0.0') throw new Error('This VRM version is not supported. Choose a VRM 0.0 model or convert it to GLB.');
    vrmVersion = '0.0';
  } else if (Array.isArray(document.extensionsUsed) && document.extensionsUsed.some((name) => name === 'VRM' || name === 'VRMC_vrm')) {
    throw new Error('The file declares VRM metadata that is missing or unsupported.');
  }
  const animations = Array.isArray(document.animations) ? document.animations.slice(0, 100).map((clip, index) => String(clip.name || `animation_${index}`).slice(0, 120)) : [];
  return { bytes, mimeType: 'model/gltf-binary', animations, format: vrmVersion ? 'vrm' : 'glb', vrmVersion };
}

export const avatarModelLimits = Object.freeze({ maxBytes: MAX_MODEL_BYTES });
