const { URL } = require('node:url');

function isAppUrl(value, origin) {
  try { const url = new URL(value); return url.origin === origin && !url.username && !url.password; }
  catch { return false; }
}

function externalUrl(value) {
  try {
    const url = new URL(value);
    if (!['https:', 'http:', 'mailto:'].includes(url.protocol) || url.username || url.password) return null;
    return url.href;
  } catch { return null; }
}

function gmailAuthorizationUrl(value, appOrigin) {
  try {
    const url = new URL(value);
    const callback = new URL('/oauth/google/agent-sync', appOrigin).href;
    return url.origin === 'https://accounts.google.com' && url.pathname === '/o/oauth2/v2/auth' &&
      !url.username && !url.password && !url.hash && url.searchParams.getAll('redirect_uri').length === 1 &&
      url.searchParams.get('redirect_uri') === callback && url.searchParams.get('response_type') === 'code' &&
      /^mail-[A-Za-z0-9_-]+$/.test(url.searchParams.get('state') || '') ? url.href : null;
  } catch { return null; }
}

function mediaKeys(permission, details = {}) {
  if (permission === 'notifications') return ['notifications'];
  if (permission === 'speaker-selection') return ['speaker'];
  if (permission !== 'media') return [];
  const types = Array.isArray(details.mediaTypes) ? details.mediaTypes : [details.mediaType];
  return [...new Set(types.map(type => ({ audio: 'microphone', video: 'camera' })[type]).filter(Boolean))];
}

function validIdentity(value, port) {
  return value?.product === 'hexigrid' && value.port === port && Number.isInteger(value.pid)
    && value.pid > 0 && /^[a-f0-9-]{36}$/i.test(value.instanceId || '')
    && /^[a-f0-9]{64}$/i.test(value.sourceDigest || '');
}

module.exports = { isAppUrl, externalUrl, gmailAuthorizationUrl, mediaKeys, validIdentity };
