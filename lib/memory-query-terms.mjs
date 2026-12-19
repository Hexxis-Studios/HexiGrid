// Automatic recall should have a subject. Keep function words searchable in
// literal, user-initiated searches, but don't rank facts on their overlap alone.
const FILLER = new Set(('a about an and are as at be been can could d did do does for from had has have how i in is it ' +
  'if ll m me my of on only or our please re s should show t tell that the their them there these they this to us ve was we were while ' +
  'what when where which who why will with would you your').split(' '));

export function memoryWords(value, forTurn = false) {
  const text = String(value).normalize('NFKC');
  if (!forTurn) return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  // Fold Latin accents without dropping vowel signs from other scripts. Split
  // unspaced Han runs into overlapping pairs so a name can match in a sentence.
  const normalized = text.normalize('NFD').replace(/(\p{Script=Latin})\p{M}+/gu, '$1').normalize('NFC')
    .replace(/\p{Script=Han}+/gu, run => {
      const chars = [...run];
      return ' ' + (chars.length < 3 ? run : chars.slice(1).map((c, i) => chars[i] + c).join(' ')) + ' ';
    });
  return (normalized.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu) || []).map(word => {
    const lower = word.toLowerCase();
    return FILLER.has(lower) ? word : lower;
  });
}

// Use only fields that can appear in the depth-zero prompt. Explicit searches
// continue to score just the literal text of a claim.
export function memoryRecordWords(record, forTurn) {
  return memoryWords(forTurn && record.valid_while ? record.text + '\n' + record.valid_while : record.text, forTurn);
}

export function memoryQueryTerms(value) {
  // Keep a capitalized name inside a sentence or an acronym case-sensitive
  // when its lower-case spelling also happens to be a function word.
  return memoryWords(value, true).filter((word, index, words) => !FILLER.has(word.toLowerCase()) ||
    word.length > 1 && word !== word.toLowerCase() && (index > 0 || words.length === 1 || word === word.toUpperCase()));
}
