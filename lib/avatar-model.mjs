import { validateAvatarModelBytes } from '../public/avatar-model-bytes.mjs';
export { avatarModelLimits } from '../public/avatar-model-bytes.mjs';

export function validateAvatarModelData(value) {
  const match = /^data:model\/gltf-binary;base64,([A-Za-z0-9+/=]+)$/.exec(String(value || ''));
  if (!match) throw new Error('Choose a self-contained GLB 3D model.');
  const bytes = Buffer.from(match[1], 'base64');
  return validateAvatarModelBytes(bytes);
}
