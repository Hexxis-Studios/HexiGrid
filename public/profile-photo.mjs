export const MAX_PROFILE_IMAGE_LENGTH = 1_600_000;

export function cleanImageData(value) {
  if (typeof value !== 'string' || value.length > MAX_PROFILE_IMAGE_LENGTH) return '';
  return /^data:image\/(png|jpeg|webp|gif);base64,[a-z0-9+/]+={0,2}$/i.test(value) ? value : '';
}

export function setProfilePhoto(profile, value) {
  const image = cleanImageData(value);
  if (!image && value !== '') return;
  profile.avatarImageRemoved = !image && Boolean(profile.avatarImage || profile.avatarImageRemoved);
  profile.avatarImage = image;
}
