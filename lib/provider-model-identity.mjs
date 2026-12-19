import { safeReportedModel } from '../public/chatgpt-plan.mjs';
export { safeReportedModel };

// Keep exact IDs in receipts. An alias describes compatible naming only,
// never evidence of a particular backend or permission to change routes.
export function compareProviderModel(requestedModel, reportedModel, provider = {}) {
  const reported = safeReportedModel(reportedModel);
  if (!reported) return 'unreported';
  if (requestedModel === reported) return 'match';
  const requested = safeReportedModel(requestedModel);
  if (!requested) return 'mismatch';

  if (provider?.apiStyle === 'google-gemini') {
    const base = requested.replace(/^models\//, '');
    const version = reported.replace(/^models\//, '');
    if (base === version || (base.startsWith('gemini-') && version.startsWith(base) &&
        /^-\d{3}$/.test(version.slice(base.length)))) return 'alias';
  }
  if (provider?.baseUrl === 'https://router.huggingface.co/v1' &&
      requested.replace(/:[a-z0-9_-]+$/i, '') === reported) return 'alias';
  if (/^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):11434\/v1$/.test(provider?.baseUrl) &&
      !requested.includes(':') && reported === requested + ':latest') return 'alias';

  // A bare model can resolve to a dated snapshot. Never strip a requested
  // version, organization prefix, or tier such as mini, pro or flash.
  const snapshot = /^(.*)-(20\d\d)(-?)(\d\d)\3(\d\d)$/.exec(reported);
  if (snapshot && snapshot[1] === requested && !/-20\d\d-?\d\d-?\d\d$/.test(requested)) {
    const date = [snapshot[2], snapshot[4], snapshot[5]].join('-');
    const time = Date.parse(date);
    if (Number.isFinite(time) && new Date(time).toISOString().startsWith(date)) return 'alias';
  }
  return 'mismatch';
}
