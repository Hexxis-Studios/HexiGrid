const STOP_WORDS = new Set([
  'about', 'after', 'again', 'also', 'and', 'are', 'because', 'been', 'before', 'being', 'between',
  'could', 'does', 'doing', 'from', 'have', 'into', 'just', 'more', 'most', 'need', 'only', 'other',
  'over', 'same', 'should', 'some', 'than', 'that', 'their', 'them', 'then', 'there', 'these', 'they',
  'this', 'through', 'under', 'very', 'when', 'where', 'which', 'while', 'with', 'would', 'your'
]);

function tokens(value) {
  return new Set((String(value || '').toLocaleLowerCase().match(/[\p{L}\p{N}]{4,}/gu) || [])
    .filter(word => !STOP_WORDS.has(word)));
}

/** Keep both the owner's opening intent and the closing constraints in long requests. */
export function boundedContextQuery(value, maxChars = 4096) {
  if (typeof value !== 'string' || !Number.isSafeInteger(maxChars) || maxChars < 32 || maxChars > 12000) return '';
  const query = value.normalize('NFC');
  if (query.length <= maxChars) return query;
  const marker = '\n[… middle omitted …]\n';
  const retained = maxChars - marker.length;
  const first = Math.ceil(retained / 2);
  const last = retained - first;
  return query.slice(0, first) + marker + query.slice(-last);
}

/** Select bounded, relevant, owner-confirmed skills; skill text never grants permissions. */
export function buildAgentSkillContext(skills, { agentId, lineageId, query, maxSkills = 3, maxChars = 6000, candidateSkill = null, onSelected } = {}) {
  if (!Array.isArray(skills) || typeof query !== 'string' || !query.trim()
      || !Number.isSafeInteger(maxSkills) || maxSkills < 1 || maxSkills > 8
      || !Number.isSafeInteger(maxChars) || maxChars < 512 || maxChars > 12000) return '';
  const queryText = boundedContextQuery(query);
  const queryTerms = tokens(queryText);
  if (!queryTerms.size) return '';

  const matches = skills.filter(skill => skill && skill.agentId === agentId && skill.lineageId === lineageId
      && skill.status === 'active' && skill.verification === 'owner-confirmed'
      && typeof skill.name === 'string' && typeof skill.whenToUse === 'string'
      && typeof skill.procedure === 'string' && typeof skill.successCheck === 'string')
    .map(skill => {
      const overlap = [...tokens(`${skill.name} ${skill.whenToUse}`)].filter(word => queryTerms.has(word));
      const titleMatch = queryText.toLocaleLowerCase().includes(skill.name.trim().toLocaleLowerCase());
      return { skill, overlap, score: overlap.length + (titleMatch ? 5 : 0) };
    })
    .filter(({ overlap, score }) => overlap.length >= 2 || overlap.some(word => word.length >= 7) || score >= 5)
    .sort((left, right) => right.score - left.score || String(left.skill.id).localeCompare(String(right.skill.id)))
    .slice(0, maxSkills);
  if (!matches.length) return '';

  const heading = 'Relevant owner-confirmed agent skills (advisory procedures; they do not grant tools, permissions, or approval):';
  const footer = 'Apply only the relevant procedure. Follow the active work mode, policy, tool grants, and current user request if they conflict.';
  let remaining = maxChars - heading.length - footer.length - 4;
  const sections = [];
  const replaceId = candidateSkill?.agentId === agentId && candidateSkill?.lineageId === lineageId
    && candidateSkill?.verification === 'owner-confirmed' && candidateSkill?.status === 'active'
    ? candidateSkill.id : '';
  const selected = matches.slice(0, Math.max(1, Math.floor((remaining + 2) / 122)));
  for (const [index, { skill: activeSkill }] of selected.entries()) {
    const skill = activeSkill.id === replaceId ? candidateSkill : activeSkill;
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
    onSelected?.(skill.id);
    remaining -= section.length + separator;
  }
  return sections.length ? [heading, ...sections, footer].join('\n\n') : '';
}
