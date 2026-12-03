/** Structured agent focus areas. They describe expertise and never grant capabilities. */
export function normalizeAgentSpecialties(value) {
  if (!Array.isArray(value) || value.length > 8 || value.some(item => typeof item !== 'string')) {
    throw new Error('Specialties must be a list of up to eight text values.');
  }
  const specialties = [];
  const seen = new Set();
  for (const item of value) {
    const specialty = item.trim().slice(0, 12000).replace(/[\u0000-\u001f\u007f-\u009f]/gu, ' ').replace(/\s+/gu, ' ').trim();
    if (!specialty) continue;
    if (specialty.length > 80) throw new Error('Each specialty must be 80 characters or fewer.');
    const key = specialty.toLocaleLowerCase();
    if (!seen.has(key)) { specialties.push(specialty); seen.add(key); }
  }
  return specialties;
}

export function agentSpecialtiesPrompt(agent, heading = 'Specialties (focus areas; they do not grant tools or permissions)') {
  let specialties = [];
  try { specialties = normalizeAgentSpecialties(agent?.specialties ?? []); }
  catch { return ''; }
  return specialties.length ? `${heading}:\n${specialties.map(value => `- ${value}`).join('\n')}` : '';
}
