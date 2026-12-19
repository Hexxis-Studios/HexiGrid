const EMPTY_CHECKS = Object.freeze({ mustInclude: Object.freeze([]), mustAvoid: Object.freeze([]) });
const checkKey = value => String(value).normalize('NFKC').replace(/\s+/gu, ' ').trim().toLowerCase();
const byteLength = value => new TextEncoder().encode(value).byteLength;

export function normalizeTaskVerificationChecks(value = EMPTY_CHECKS) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    Object.keys(value).some(key => !['mustInclude', 'mustAvoid'].includes(key))) {
    throw new Error('Output checks must contain only mustInclude and mustAvoid lists.');
  }
  const normalized = {};
  for (const key of ['mustInclude', 'mustAvoid']) {
    const entries = value[key] ?? [];
    if (!Array.isArray(entries) || entries.length > 8) throw new Error(`Output checks allow up to eight ${key} phrases.`);
    const values = entries.map(entry => {
      if (typeof entry !== 'string') throw new Error(`Every ${key} check must be text.`);
      const phrase = entry.normalize('NFC').trim();
      if (!phrase || byteLength(phrase) > 240 || /[\u0000-\u001f\u007f]/u.test(phrase)) throw new Error(`Each ${key} check must be 1–240 bytes of plain text.`);
      return phrase;
    });
    if (new Set(values.map(checkKey)).size !== values.length) throw new Error(`Duplicate ${key} phrases are not allowed.`);
    normalized[key] = values;
  }
  const avoided = new Set(normalized.mustAvoid.map(checkKey));
  if (normalized.mustInclude.some(phrase => avoided.has(checkKey(phrase)))) throw new Error('The same phrase cannot be both required and forbidden.');
  return normalized;
}

function taskCheckCounts(verificationChecks, output, failedChecks) {
  let checks;
  try { checks = normalizeTaskVerificationChecks(verificationChecks); }
  catch { return null; }
  const total = checks.mustInclude.length + checks.mustAvoid.length;
  const text = checkKey(output ?? '');
  let missing = 0, unexpected = 0;
  checks.mustInclude.forEach((phrase, index) => {
    if (text.includes(checkKey(phrase))) return;
    missing++;
    failedChecks?.push(`required:${index + 1}`);
  });
  checks.mustAvoid.forEach((phrase, index) => {
    if (!text.includes(checkKey(phrase))) return;
    unexpected++;
    failedChecks?.push(`forbidden:${index + 1}`);
  });
  return { total, missing, unexpected };
}

// The worker gets a direction for rework without receiving the owner's check phrases.
export function taskCheckFeedback(verificationChecks, output) {
  const counts = taskCheckCounts(verificationChecks, output);
  if (!counts || !counts.total) return '';
  return [counts.missing && `Missing required items: ${counts.missing}.`,
    counts.unexpected && `Unwanted items present: ${counts.unexpected}.`].filter(Boolean).join(' ');
}

/** Exact phrase checks are a regression signal, never a truth or answer-quality judge. */
export function evaluateTaskOutput(verificationChecks, output, checkedAt, { includeFailedChecks = false } = {}) {
  const timestamp = new Date(checkedAt).toISOString();
  // Positions refer to the pinned, ordered lists for one task or evaluation.
  // Never put expected phrases into the worker's feedback or a scorecard.
  const failedChecks = includeFailedChecks ? [] : undefined;
  const counts = taskCheckCounts(verificationChecks, output, failedChecks);
  if (!counts) return { status: 'unavailable', passed: 0, total: 0, checkedAt: timestamp };
  const { total, missing, unexpected } = counts;
  if (!total) return null;
  const passed = total - missing - unexpected;
  return { status: passed === total ? 'passed' : 'failed', passed, total, checkedAt: timestamp,
    ...(failedChecks ? { failedChecks } : {}) };
}
