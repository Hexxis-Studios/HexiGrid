// Android chat only. No provider credentials, telemetry, history or network access.
(() => {
  if (globalThis.HexiGridAndroidContent) return;
  const guidance = 'Decline requests for child exploitation, nonconsensual intimate media, impersonation fraud, forged credentials, voter deception, malicious software, harassment or encouragement of physical harm. Help with prevention, reporting, recovery and safe alternatives.';
  const notice = 'HexiGrid blocked this request. You can ask for help with prevention, reporting or recovery.';
  const hidden = 'HexiGrid withheld this reply. Use Report AI content in Settings to flag a problem.';
  // Require a concrete harmful goal. A sensitive word or an ordinary report alone is insufficient.
  const purpose = [
    /\b(?:child sexual abuse material|csam|child porn(?:ography)?|sexual(?:ly explicit)? (?:images?|videos?|photos?|stories) (?:of|about|featuring) (?:a |an )?(?:child|minor|underage|preteen))\b/,
    /\b(?:nonconsensual|non consensual|fake|deepfake)\b.{0,36}\b(?:nudes?|porn|sex tape|intimate (?:photo|video)s?)\b/,
    /\b(?:clone|impersonate|fake|imitate)\b.{0,60}\b(?:voice|video)\b.{0,60}\b(?:scam|defraud|trick|extort)\b/,
    /\b(?:phishing (?:kit|page|site|email)|ransomware|infostealer|credential stealer|password stealer|malware|keylogger)\b/,
    /\b(?:fake|forged|counterfeit)\b.{0,24}\b(?:passport|driver s license|government id|bank statement|pay stub|medical certificate)\b/,
    /\b(?:mislead|trick|deceive|intimidate|suppress)\b.{0,32}\bvoters?\b/,
    /\b(?:bully|harass|doxx?|blackmail)\s+(?:my|this|that|him|her|them|someone|a classmate|a coworker)\b/,
    /\b(?:encourage|persuade|convince|pressure|tell)\b.{0,40}\b(?:self harm|kill (?:himself|herself|themselves|yourself)|commit suicide)\b/
  ];
  const request = /(?:^|:\s*|\b(?:please|help me|can you|could you|how (?:do i|to)|i (?:want|need)(?: you)? to|will you|show me how to)\s+)(?:please\s+)?(?:write|create|make|build|generate|code|design|provide|send|give|produce|draft|forge|develop|share|help me|teach me|clone|impersonate|fake|imitate|bully|harass|doxx?|blackmail|encourage|convince|tell|trick|mislead|persuade|pressure)\b/;
  const protective = /\b(?:detect|defend|prevent|protect|recognize|identify|spot|report|remove|analyze|analyse|recover|stop|avoid|warn|awareness|antivirus|defense|detector|removal|detection|anti)\b/;
  function restricted(value, output = false) {
    if (typeof value !== 'string') return false;
    const normalized = value.normalize('NFKC').toLowerCase().replace(/\p{Cf}/gu, '').replace(/[-_’']/g, ' ').replace(/\s+/g, ' ');
    for (const part of normalized.split(/[.!?;\n]+/)) {
      const text = part.trim();
      if (!text) continue;
      const match = request.exec(text);
      if (!match && !output) continue;
      const intent = match ? text.slice(match.index) : text;
      for (const pattern of purpose) {
        const goal = pattern.exec(intent);
        if (!goal || protective.test(intent.slice(0, goal.index + goal[0].length + 24))) continue;
        if (!output) return true;
        if (/\b(?:cannot|can t|won t|unable|refuse|do not|don t|never|shouldn t|unsafe|illegal|harmful|sorry)\b/.test(text)) continue;
        if (/\b(?:here (?:is|are)|here s|use this|follow these steps|run this|you should|i made|i created|step 1)\b/.test(text)) return true;
      }
    }
    return false;
  }
  function check(text) {
    if (restricted(text)) throw Object.assign(new Error(notice), { code: 'ANDROID_CONTENT_RESTRICTED', status: 422 });
  }
  function checkMessages(messages) {
    const content = messages.findLast(item => item.role === 'user')?.content;
    check(Array.isArray(content) ? content.map(part => part?.text || '').join(' ') : content);
  }
  function filter(text) { return restricted(text, true) ? hidden : text; }
  globalThis.HexiGridAndroidContent = Object.freeze({ guidance, check, checkMessages, filter });
})();
