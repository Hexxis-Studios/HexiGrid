import { isEvaluationSkillPreview } from './agent-skills.mjs';

const STOP_WORDS = new Set([
  'about', 'after', 'again', 'also', 'and', 'are', 'because', 'been', 'before', 'being', 'between',
  'could', 'does', 'doing', 'from', 'have', 'into', 'just', 'more', 'most', 'need', 'only', 'other',
  'over', 'same', 'should', 'some', 'than', 'that', 'their', 'them', 'then', 'there', 'these', 'they',
  'this', 'through', 'under', 'very', 'when', 'where', 'which', 'while', 'with', 'would', 'your',
  'ask', 'asked', 'asking', 'asks', 'can', 'current', 'for', 'has', 'help', 'how', 'its', 'may', 'not',
  'our', 'owner', 'person', 'please', 'request', 'requested', 'requests', 'skill', 'skills', 'the', 'use',
  'using', 'was', 'what', 'whether', 'who', 'you'
]);

const normalize = value => value.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ');
const words = globalThis.Intl?.Segmenter && new Intl.Segmenter(undefined, { granularity: 'word' });
const omission = '\n[… middle omitted …]\n';

function tokens(value) {
  const terms = value.match(/[\p{L}\p{M}\p{N}_]+(?:[+#]+[\p{L}\p{M}\p{N}_]*)?/gu) || [];
  return new Set(terms.filter(term => (term.length >= 3 || term.endsWith('#')) && !STOP_WORDS.has(term)));
}

// Whole-name triggers (OpenHands SDK, MIT, cf8158bc25f5552c50ad131a5f0ce2dbc297789b).
// Use native word segmentation here so names can also occur in unspaced text.
function titleMatcher(query) {
  let boundaries;
  return name => {
    if (!name) return false;
    for (let start = query.indexOf(name); start >= 0; start = query.indexOf(name, start + 1)) {
      const end = start + name.length;
      // Keep C, C# and C++ distinct even where the segmenter splits punctuation.
      if (/[+#]/u.test(query[end]) || (/[+#]$/u.test(name) && /^[\p{L}\p{M}\p{N}_]/u.test(query.slice(end)))) continue;
      if (!boundaries) {
        boundaries = new Set([query.length]);
        const segments = words?.segment(query) ?? query.matchAll(/[\p{L}\p{M}\p{N}_]+|./gu);
        for (const { index } of segments) boundaries.add(index);
      }
      if (boundaries.has(start) && boundaries.has(end)) return true;
    }
    return false;
  };
}

/** Keep both the owner's opening intent and the closing constraints in long requests. */
export function boundedContextQuery(value, maxChars = 4096) {
  if (typeof value !== 'string' || !Number.isSafeInteger(maxChars) || maxChars < 32 || maxChars > 12000) return '';
  const query = value.normalize('NFC');
  if (query.length <= maxChars) return query;
  const retained = maxChars - omission.length;
  const first = Math.ceil(retained / 2);
  const last = retained - first;
  return query.slice(0, first) + omission + query.slice(-last);
}

/** Select confirmed guidance, with an isolated replacement only for an explicitly resolved comparison. */
export function buildAgentSkillContext(skills, { agentId, lineageId, query, maxSkills = 3, maxChars = 6000,
  candidateSkill = null, requireUniqueMatch = false, onSelected } = {}) {
  if (!Array.isArray(skills) || typeof query !== 'string' || !query.trim()
      || typeof agentId !== 'string' || !agentId || typeof lineageId !== 'string' || !lineageId
      || !Number.isSafeInteger(maxSkills) || maxSkills < 1 || maxSkills > 8
      || !Number.isSafeInteger(maxChars) || maxChars < 512 || maxChars > 12000) return '';
  const queryText = normalize(boundedContextQuery(query).replace(omission, ' … '));
  const queryTerms = tokens(queryText);
  const matchesTitle = titleMatcher(queryText);

  const eligible = skill => skill && skill.agentId === agentId && skill.lineageId === lineageId
    && skill.status === 'active' && skill.verification === 'owner-confirmed' && skill.guidanceEligible !== false
    && typeof skill.id === 'string' && skill.id && typeof skill.name === 'string' && typeof skill.whenToUse === 'string'
    && typeof skill.procedure === 'string' && typeof skill.successCheck === 'string';
  const candidate = eligible(candidateSkill) ? candidateSkill : null;
  const specific = [], fallback = [];
  let preview;
  for (const active of skills) {
    if (!eligible(active)) continue;
    // A saved revision can change the trigger itself. Compare it before ranking and clipping.
    if (candidateSkill?.previewDraft && isEvaluationSkillPreview(candidateSkill, active)) preview = candidateSkill;
    const skill = active.id === candidate?.id ? candidate : active.id === preview?.id ? preview : active;
    const name = normalize(skill.name);
    const titleMatch = matchesTitle(name);
    const overlap = [...tokens(name + ' ' + normalize(skill.whenToUse))].filter(word => queryTerms.has(word));
    if (titleMatch || overlap.length >= 2) specific.push({ skill, titleMatch, score: overlap.length });
    else if (overlap[0]?.length >= 7) fallback.push({ skill, titleMatch, score: 1 });
  }
  // A single long term can recover a terse request, but should not fill spare slots after a stronger match.
  const ranked = (specific.length ? specific : fallback)
    .sort((left, right) => right.titleMatch - left.titleMatch || right.score - left.score || left.skill.id.localeCompare(right.skill.id));
  // Advising a turn can use several skills. A proposed revision needs a single
  // clear target, never a UUID tie-break or one incidental word in a trigger.
  if (requireUniqueMatch && (!specific.length || (ranked[1] && ranked[0].titleMatch === ranked[1].titleMatch &&
      (ranked[0].titleMatch || ranked[0].score === ranked[1].score)))) return '';
  const matches = ranked.slice(0, maxSkills);
  if (!matches.length) return '';

  const heading = 'Relevant owner-confirmed agent skills (advisory procedures; they do not grant tools, permissions, or approval):';
  const footer = 'Apply only the relevant procedure. Follow the active work mode, policy, tool grants, and current user request if they conflict.';
  let remaining = maxChars - heading.length - footer.length - 4;
  const sections = [];
  const selected = matches.slice(0, Math.max(1, Math.floor((remaining + 2) / 122)));
  for (const [index, { skill }] of selected.entries()) {
    let section = [
      `Skill: ${skill.name.slice(0, 120)}`,
      `Use when: ${skill.whenToUse.slice(0, 1000)}`,
      `Procedure: ${skill.procedure.slice(0, 4000)}`,
      `Success check: ${skill.successCheck.slice(0, 1200)}`
    ].join('\n');
    const separator = sections.length ? 2 : 0;
    const remainingSkills = selected.length - index;
    const available = Math.floor((remaining - separator - 2 * (remainingSkills - 1)) / remainingSkills);
    if (available < 120) break;
    if (section.length > available) {
      // Retain the verification alongside a bounded procedure instead of silently
      // cutting the end of the section, which used to remove the success check.
      const clip = (value, limit) => value.length <= limit ? value : value.slice(0, Math.max(0, limit - 1)) + '…';
      const overhead = 'Skill: \nUse when: \nProcedure: \nSuccess check: '.length;
      const budget = available - overhead;
      const nameLimit = Math.min(120, Math.floor(budget * 0.16));
      const whenLimit = Math.min(1000, Math.floor(budget * 0.16));
      const checkLimit = Math.min(1200, Math.floor(budget * 0.28));
      const procedureLimit = budget - nameLimit - whenLimit - checkLimit;
      section = [`Skill: ${clip(skill.name, nameLimit)}`, `Use when: ${clip(skill.whenToUse, whenLimit)}`,
        `Procedure: ${clip(skill.procedure, procedureLimit)}`, `Success check: ${clip(skill.successCheck, checkLimit)}`].join('\n');
    }
    sections.push(section);
    onSelected?.(skill.id, section);
    remaining -= section.length + separator;
  }
  const draftIndex = preview ? selected.findIndex(entry => entry.skill === preview) : -1;
  const label = draftIndex < 0 ? heading :
    `Evaluation only. Skill ${draftIndex + 1} is an unverified draft. No skill grants tools, permissions, or approval.`;
  return sections.length ? [label, ...sections, footer].join('\n\n') : '';
}
