(() => {
  const statuses = new Set(['active', 'conditional', 'superseded', 'disputed', 'rejected', 'historical']);
  const currentStatuses = new Set(['active', 'conditional']);
  const auditFields = ['id', 'agentId', 'category', 'content', 'importance', 'source', 'status', 'valid_while', 'evidence_excerpt', 'createdAt'];
  const auditFieldsV2 = [...auditFields, 'verify_by'];
  const hashPattern = /^[0-9a-f]{64}$/;
  const categoryTtlDays = { temporary: 7, project: 90, preference: 365, correction: 365 };
  const clean = (value) => String(value ?? '').trim();
  const stable = (value) => Array.isArray(value) ? `[${value.map(stable).join(',')}]`
    : value && typeof value === 'object' ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`
      : JSON.stringify(value);
  const fail = (status, message) => { throw Object.assign(new Error(message), { status, body: { error: message } }); };
  const skillSchema = () => window.HexiGridSkillSchema || import('/agent-skills.mjs');
  let facts = window.HexiGridLocalMemoryFacts;
  let loadingFacts;
  const factMemory = () => facts || (loadingFacts ||= import('/local-memory-facts.mjs').then(module => facts = module));
  function newLineage(agentId, at = new Date().toISOString(), lineageId = `lineage-${crypto.randomUUID()}`) {
    return { id: lineageId, generation: 0, activityState: 'active', activeAgentId: agentId,
      createdAt: at, activatedAt: at, suspendedAt: null, lastBackupId: null, restoredFromBackupId: null,
      restoredAt: null, sourceAgentId: null, memorySyncState: 'none', memorySyncId: null, memoryRootDigest: null };
  }
  function skillLineage(agent, state, create = false) {
    let lineage = agent?.continuityLineage;
    if (!lineage?.id && create) { lineage = newLineage(agent.id); agent.continuityLineage = lineage; }
    if (!/^lineage-[0-9a-f-]{36}$/i.test(String(lineage?.id || '')) || lineage.activityState !== 'active' || lineage.activeAgentId !== agent.id) {
      fail(409, 'This profile does not have an active continuity identity for skill storage.');
    }
    const active = state.agents.filter(item => item?.continuityLineage?.id === lineage.id && item.continuityLineage.activityState === 'active');
    if (active.length !== 1 || active[0] !== agent) fail(409, 'More than one active profile uses this skill continuity identity.');
    return lineage.id;
  }
  function requireSkillWrite(state, body) {
    if (state.settings.workMode === 'plan') fail(403, 'Planning mode cannot change agent skills.');
    if (!['setup', 'build', 'goal'].includes(state.settings.workMode)) fail(403, 'The active work mode does not permit skill changes.');
    if (body.approved !== true) fail(409, 'Confirm this exact agent skill change.');
  }
  const bounded = (value, max, label, required = false) => {
    const text = clean(value);
    if (required && !text) throw new Error(`${label} is required.`);
    if (text.length > max) throw new Error(`${label} is too long.`);
    return text;
  };
  const validDate = value => {
    const date = bounded(value, 10, 'Verify-by date');
    if (date && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00.000Z`)) ||
      new Date(`${date}T00:00:00.000Z`).toISOString().slice(0, 10) !== date)) throw new Error('Verify-by date must be a valid ISO date (YYYY-MM-DD).');
    return date;
  };
  const bytes = value => new TextEncoder().encode(value);
  const hex = value => [...new Uint8Array(value)].map(item => item.toString(16).padStart(2, '0')).join('');
  const digest = async value => hex(await crypto.subtle.digest('SHA-256', bytes(value)));
  const auditHash = (previous, value) => digest(`${previous}\n${stable(value)}`);
  const baseFor = (memory, version) => Object.fromEntries((version === 2 ? auditFieldsV2 : auditFields)
    .map(field => [field, memory[field] ?? (field === 'status' ? 'active' : '')]));

  async function auditTip(memory, { version = memory.audit?.version === 2 ? 2 : 1 } = {}) {
    const revisions = Array.isArray(memory.revisions) ? memory.revisions : [];
    if (memory.audit && !(Object.keys(memory.audit).length === 1 && version === 1 ||
      Object.keys(memory.audit).length === 2 && memory.audit.version === 2 && version === 2)) throw new Error('Owner memory audit chain is broken.');
    if ((memory.audit || revisions.some(revision => revision?.audit)) && memory.updatedAt !== (revisions.at(-1)?.at ?? memory.createdAt)) throw new Error('Owner memory audit chain is broken.');
    const base = baseFor(memory, version);
    let legacyVerifyBy = version === 1 ? memory.verify_by ?? '' : '';
    for (const revision of [...revisions].reverse()) {
      if (!revision || !revision.changes || typeof revision.changes !== 'object') throw new Error('Owner memory audit chain is broken.');
      for (const [field, change] of Object.entries(revision.changes)) {
        if (!change || typeof change !== 'object' || !Object.hasOwn(change, 'from') || !Object.hasOwn(change, 'to')) throw new Error('Owner memory audit chain is broken.');
        if (Object.hasOwn(base, field)) {
          if (stable(base[field]) !== stable(change.to)) throw new Error('Owner memory audit chain is broken.');
          base[field] = change.from;
        } else if (version === 1 && field === 'verify_by') {
          if (legacyVerifyBy !== change.to) throw new Error('Owner memory audit chain is broken.');
          legacyVerifyBy = change.from;
        }
      }
    }
    if (version === 1 && legacyVerifyBy !== '') throw new Error('Owner memory audit chain is broken.');
    let previous = await auditHash('owner-memory-genesis', base);
    if (memory.audit && memory.audit.genesisHash !== previous) throw new Error('Owner memory audit chain is broken.');
    let linked = false;
    for (let index = 0; index < revisions.length; index += 1) {
      const { audit, ...payload } = revisions[index];
      if (audit) {
        if (!hashPattern.test(String(audit.previousHash || '')) || !hashPattern.test(String(audit.hash || '')) ||
          audit.sequence !== index + 1 || audit.previousHash !== previous || audit.hash !== await auditHash(previous, payload)) throw new Error('Owner memory audit chain is broken.');
        linked = true;
      } else if (linked) throw new Error('Owner memory audit chain is broken.');
      previous = await auditHash(previous, payload);
    }
    return previous;
  }

  async function linkRevision(memory, revision) {
    const previousHash = await auditTip(memory);
    return { ...revision, audit: { sequence: memory.revisions.length + 1, previousHash, hash: await auditHash(previousHash, revision) } };
  }

  function verifiedByHistory(memory) {
    if (memory.verification !== 'owner-confirmed' || !Array.isArray(memory.revisions)) return false;
    let standing = 'unverified';
    for (const revision of memory.revisions || []) {
      if (!revision || typeof revision !== 'object' || !revision.changes || typeof revision.changes !== 'object' ||
        !clean(revision.why) || !clean(revision.by)) return false;
      const changes = revision.changes;
      const material = ['content', 'evidence_excerpt', 'valid_while', 'verify_by', 'status'].some(key => Object.hasOwn(changes, key));
      const verification = changes.verification;
      if (verification) {
        if (!verification || typeof verification !== 'object' || verification.from !== standing) return false;
        if (verification.to === 'owner-confirmed') {
          if (material || Object.keys(changes).length !== 1 || !revision.audit || !/^owner(?::|$)/.test(revision.by) || standing !== 'unverified') return false;
          standing = 'owner-confirmed';
        } else if (verification.to === 'unverified' && material && standing === 'owner-confirmed') standing = 'unverified';
        else return false;
      } else if (material) {
        if (standing === 'owner-confirmed') return false;
        standing = 'unverified';
      }
    }
    return standing === 'owner-confirmed';
  }

  async function normalize(memory) {
    if (!memory || typeof memory !== 'object' || typeof memory.id !== 'string' || typeof memory.agentId !== 'string') throw new Error('Owner memory identity is invalid.');
    const normalized = { ...memory, category: memory.category ?? 'General', importance: memory.importance ?? 3,
      source: memory.source ?? 'unknown', status: statuses.has(memory.status) ? memory.status : 'active',
      verification: verifiedByHistory(memory) ? 'owner-confirmed' : 'unverified',
      valid_while: bounded(memory.valid_while, 500, 'Validity condition'), verify_by: validDate(memory.verify_by),
      evidence_excerpt: bounded(memory.evidence_excerpt, 2000, 'Evidence excerpt'), revisions: Array.isArray(memory.revisions) ? memory.revisions : [] };
    if (normalized.audit || normalized.revisions.some(revision => revision?.audit)) await auditTip(normalized);
    return normalized;
  }

  async function create(input, agentId, at) {
    const status = clean(input.status) || 'active';
    if (!statuses.has(status)) throw new Error('Choose a valid memory status.');
    const valid_while = bounded(input.valid_while, 500, 'Validity condition');
    if (status === 'conditional' && !valid_while) throw new Error('Conditional memory needs a validity condition.');
    const memory = { id: `memory-${crypto.randomUUID()}`, agentId,
      category: bounded(input.category || 'General', 60, 'Memory category', true),
      content: bounded(input.content, 4000, 'Memory text', true),
      importance: Math.min(5, Math.max(1, Number(input.importance) || 3)), source: 'owner', verification: 'unverified', status,
      valid_while, verify_by: validDate(input.verify_by), evidence_excerpt: bounded(input.evidence_excerpt, 2000, 'Evidence excerpt'),
      revisions: [], createdAt: at, updatedAt: at };
    memory.audit = { version: 2, genesisHash: await auditTip(memory, { version: 2 }) };
    return memory;
  }

  async function revise(record, patch, { by = 'owner', why, at }) {
    const memory = await normalize(record);
    const reason = bounded(why, 500, 'Revision reason', true);
    const changes = {};
    const fields = {
      category: () => bounded(patch.category, 60, 'Memory category', true),
      content: () => bounded(patch.content, 4000, 'Memory text', true),
      importance: () => Math.min(5, Math.max(1, Number(patch.importance) || 3)),
      status: () => { const value = clean(patch.status); if (!statuses.has(value)) throw new Error('Choose a valid memory status.'); return value; },
      valid_while: () => bounded(patch.valid_while, 500, 'Validity condition'),
      verify_by: () => validDate(patch.verify_by),
      evidence_excerpt: () => bounded(patch.evidence_excerpt, 2000, 'Evidence excerpt')
    };
    for (const [field, normalizeField] of Object.entries(fields)) {
      if (!Object.hasOwn(patch, field)) continue;
      const value = normalizeField();
      if (value !== memory[field]) changes[field] = { from: memory[field], to: value };
    }
    if (!Object.keys(changes).length) throw new Error('A memory revision must change at least one field.');
    const next = { ...memory };
    for (const [field, change] of Object.entries(changes)) next[field] = change.to;
    if ((changes.content || changes.evidence_excerpt || changes.valid_while || changes.verify_by || changes.status) && memory.verification !== 'unverified') {
      changes.verification = { from: memory.verification, to: 'unverified' }; next.verification = 'unverified';
    }
    if (next.status === 'conditional' && !next.valid_while) throw new Error('Conditional memory needs a validity condition.');
    next.revisions = [...memory.revisions, await linkRevision(memory, { at, by: bounded(by, 100, 'Revision authorizer', true), why: reason, changes })];
    next.updatedAt = at;
    return next;
  }

  async function confirm(record, { expectedRevision, why, at }) {
    const memory = await normalize(record);
    if (!Number.isInteger(expectedRevision) || expectedRevision !== memory.revisions.length) throw new Error('Owner memory revision conflict.');
    if (memory.verification === 'owner-confirmed') throw new Error('Owner memory is already confirmed.');
    const revision = { at, by: 'owner', why: bounded(why, 500, 'Verification reason', true), changes: { verification: { from: 'unverified', to: 'owner-confirmed' } } };
    return { ...memory, verification: 'owner-confirmed', revisions: [...memory.revisions, await linkRevision(memory, revision)], updatedAt: at };
  }

  function atDepth(memory, depth) {
    const { revisions, evidence_excerpt, ...fact } = memory;
    const now = Date.now();
    const updatedAt = Date.parse(memory.updatedAt || memory.createdAt || '');
    const ttl = categoryTtlDays[String(memory.category || '').trim().toLowerCase()];
    const explicitDeadline = memory.verify_by ? Date.parse(`${memory.verify_by}T23:59:59.999Z`) : null;
    const categoryDeadline = ttl && Number.isFinite(updatedAt) ? updatedAt + ttl * 86_400_000 : null;
    const deadlines = [explicitDeadline, categoryDeadline].filter(Number.isFinite);
    const stale = deadlines.length > 0 && now > Math.min(...deadlines);
    const result = { ...fact, ...(memory.verify_by || stale ? { stale, ...(stale ? { warning: '[STALE — re-verify before acting]' } : {}) } : {}) };
    if (depth >= 1) {
      result.revision_count = revisions.length;
      result.revisions_truncated = revisions.length > 100;
      result.revisions = revisions.slice(-100).map(revision => {
        if (depth === 2) return revision;
        const { evidence_excerpt: excerpt, ...changes } = revision.changes || {};
        const { source, ...visible } = revision;
        return { ...visible, ...(source ? { source: { kind: source.kind, id: source.id, linkId: source.linkId, createdAt: source.createdAt } } : {}),
          changes: excerpt ? { ...changes, evidence_excerpt: { changed: true } } : changes };
      });
    }
    if (depth >= 2) result.evidence_excerpt = evidence_excerpt;
    return result;
  }

  async function dispatch({ url, method, options, state, save, addActivity, addReceipt, writeMemory }) {
    async function persist(memory, previous, action) {
      const authorize = current => {
        if (current.settings.workMode === 'plan') fail(403, 'Planning mode cannot change memories.');
        if (current.localRestoreVersion !== state.localRestoreVersion || !current.agents.some(agent => agent.id === memory.agentId)) {
          fail(409, 'The workspace or agent changed. Reopen the note before saving.');
        }
        if (previous) {
          const currentNote = current.memories.find(item => item.id === memory.id);
          if (!currentNote || stable(currentNote) !== stable(previous)) fail(409, 'Owner memory revision conflict; reload the current note.');
        }
      };
      const ownerMemoryVersion = crypto.randomUUID();
      await writeMemory(current => {
        current.memories = previous ? current.memories.map(item => item.id === memory.id ? memory : item) : [memory, ...current.memories];
        current.ownerMemoryVersion = ownerMemoryVersion;
        return current;
      }, authorize, {
        agentId: memory.agentId, action, capability: 'write_workspace', risk: 'medium', source: 'memory',
        detail: 'The owner saved one private agent memory change. Memory text was excluded from this receipt.',
      }, previous ? null : { kind: 'memory', detail: 'An owner added a private agent memory.' });
      return { ok: true, memory };
    }
    const skillCollection = url.pathname.match(/^\/api\/agents\/([^/]+)\/skills$/);
    if (skillCollection) {
      const agent = state.agents.find(item => item.id === skillCollection[1]);
      if (!agent) fail(404, 'Agent not found.');
      const lineageId = agent.continuityLineage?.id ? skillLineage(agent, state) : '';
      if (!Array.isArray(state.agentSkills)) state.agentSkills = [];
      const schema = await skillSchema();
      if (method === 'GET') {
        if (url.searchParams.get('evaluation') === '1') {
          return { choices: lineageId ? schema.evaluationSkillChoices(state.agentSkills, { agentId: agent.id, lineageId }) : [] };
        }
        const skills = lineageId ? schema.listAgentSkills(state.agentSkills, { agentId: agent.id, lineageId,
          includeRetired: url.searchParams.get('includeRetired') === '1' }).sort((a, b) => a.id.localeCompare(b.id)) : [];
        // The embedded map already receives every page. Validate the local
        // collection once and pass just the fields its nodes display.
        if (url.searchParams.get('view') === 'map') {
          return { skills: skills.map(({id, name, status, whenToUse, procedure, successCheck}) =>
            ({id, name, status, whenToUse, procedure, successCheck})) };
        }
        const limit = url.searchParams.has('limit') ? Number(url.searchParams.get('limit')) : 10;
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 20) fail(400, 'Skill page size must be from 1 to 20.');
        const after = url.searchParams.get('after');
        const start = after === null ? 0 : skills.findIndex(item => item.id === after) + 1;
        if (after !== null && start === 0) fail(409, 'The skill cursor is no longer available.');
        const page = skills.slice(start, start + limit);
        return { skills: page, hasMore: start + limit < skills.length, nextCursor: start + limit < skills.length ? page.at(-1).id : null };
      }
      if (method === 'POST') {
        const body = JSON.parse(options.body || '{}');
        if (Object.keys(body).some(key => !['name', 'whenToUse', 'procedure', 'successCheck', 'why', 'approved'].includes(key))) fail(400, 'Skill creation accepts only its procedure fields, a reason, and approval.');
        requireSkillWrite(state, body);
        const previousLineage = agent.continuityLineage;
        const scopedLineage = skillLineage(agent, state, true);
        let record;
        try {
          record = schema.createAgentSkill({ name: body.name, whenToUse: body.whenToUse, procedure: body.procedure, successCheck: body.successCheck },
            { agentId: agent.id, lineageId: scopedLineage, by: 'owner:standalone-vault', why: body.why, at: new Date().toISOString() });
          schema.assertNoActiveSkillNameCollision(state.agentSkills, record);
        } catch (error) { agent.continuityLineage = previousLineage; throw error; }
        const skill = schema.currentAgentSkill(record);
        const previousSkills = state.agentSkills, previousActivity = state.activity.slice(), previousReceipts = state.receipts.slice();
        state.agentSkills = [record, ...previousSkills];
        addActivity('memory', `A skill was created for ${agent.name}.`);
        addReceipt({ agentId: agent.id, action: 'agent-skill:create', capability: 'write_workspace', risk: 'high', status: 'completed',
          detail: `The owner created one versioned skill for ${agent.name}. Skill text was excluded from this receipt.`, source: 'agent-skills' });
        try { await save(); } catch (error) { state.agentSkills = previousSkills; state.activity = previousActivity; state.receipts = previousReceipts; agent.continuityLineage = previousLineage; throw error; }
        return { skill };
      }
      return null;
    }
    const skillItem = url.pathname.match(/^\/api\/agents\/([^/]+)\/skills\/(agent-skill-[0-9a-f-]{36})(?:\/(revise))?$/i);
    if (skillItem) {
      const agent = state.agents.find(item => item.id === skillItem[1]);
      if (!agent) fail(404, 'Agent not found.');
      if (!agent.continuityLineage?.id) fail(404, 'Agent skill not found.');
      const lineageId = skillLineage(agent, state);
      const index = (state.agentSkills || []).findIndex(item => item.id === skillItem[2] && item.agentId === agent.id && item.lineageId === lineageId);
      if (index < 0) fail(404, 'Agent skill not found in this continuity identity.');
      const schema = await skillSchema();
      const record = state.agentSkills[index];
      if (method === 'GET' && !skillItem[3]) {
        const depth = url.searchParams.has('depth') ? Number(url.searchParams.get('depth')) : 0;
        if (![0, 1].includes(depth)) fail(400, 'Skill read depth must be 0 or 1.');
        const skill = schema.currentAgentSkill(record);
        if (depth === 0 && skill.status !== 'active') fail(404, 'Current agent skill is retired.');
        if (url.searchParams.get('review') === '1') {
          const { evaluationSkillFingerprint } = await import('/evaluation-fingerprints.mjs');
          return { skill, reviewFingerprint: await evaluationSkillFingerprint(record, agent.continuityLineage.generation) };
        }
        return { skill, ...(depth === 1 ? schema.pageAgentSkillRevisions(record, {
          beforeRevision: url.searchParams.has('beforeRevision') ? Number(url.searchParams.get('beforeRevision')) : undefined,
          limit: url.searchParams.has('limit') ? Number(url.searchParams.get('limit')) : 10
        }) : {}) };
      }
      if (method === 'POST' && skillItem[3] === 'revise') {
        const body = JSON.parse(options.body || '{}');
        if (Object.keys(body).some(key => !['changes', 'expectedRevision', 'why', 'approved'].includes(key))) fail(400, 'Skill revision accepts only changes, expectedRevision, a reason, and approval.');
        requireSkillWrite(state, body);
        const revised = schema.reviseAgentSkill(record, body.changes, { expectedRevision: body.expectedRevision,
          agentId: agent.id, lineageId, by: 'owner:standalone-vault', why: body.why, at: new Date().toISOString() });
        const skill = schema.currentAgentSkill(revised);
        schema.assertNoActiveSkillNameCollision(state.agentSkills, revised, record.id);
        const previousSkills = state.agentSkills, previousActivity = state.activity.slice(), previousReceipts = state.receipts.slice();
        state.agentSkills = previousSkills.map((item, itemIndex) => itemIndex === index ? revised : item);
        addActivity('memory', `A skill was revised for ${agent.name}.`);
        addReceipt({ agentId: agent.id, action: 'agent-skill:revise', capability: 'write_workspace', risk: 'high', status: 'completed',
          detail: `The owner revised one versioned skill for ${agent.name}. Skill text was excluded from this receipt.`, source: 'agent-skills' });
        try { await save(); } catch (error) { state.agentSkills = previousSkills; state.activity = previousActivity; state.receipts = previousReceipts; throw error; }
        return { skill };
      }
      return null;
    }
    const collection = url.pathname.match(/^\/api\/agents\/([^/]+)\/memories$/);
    if (collection) {
      const agent = state.agents.find(item => item.id === collection[1]);
      if (!agent) fail(404, 'Agent not found.');
      if (method === 'GET') {
        if (url.searchParams.get('standing') === 'inactive') {
          const query = url.searchParams.get('query') || '';
          if (query.length > 256) fail(400, 'Inactive note search must be at most 256 characters.');
          const matches = [];
          for (const item of state.memories.filter(memory => memory.agentId === agent.id)) {
            const memory = await normalize(item);
            if (currentStatuses.has(memory.status) || query && ![memory.id, memory.content, memory.category, memory.valid_while].some(value => String(value || '').toLowerCase().includes(query.trim().toLowerCase()))) continue;
            matches.push({ id: memory.id, agentId: memory.agentId, category: memory.category, status: memory.status,
              revision_count: memory.revisions.length, valid_while: memory.valid_while, verify_by: memory.verify_by,
              updatedAt: memory.updatedAt, inactiveIndex: true, warning: 'Inactive historical context; excluded from current recall.' });
          }
          return { memories: matches.slice(0, 100), total: matches.length, truncated: matches.length > 100, limit: 100 };
        }
        const all = state.memories.filter(memory => memory.agentId === agent.id);
        if (url.searchParams.get('manage') === '1') return { memories: await Promise.all(all.map(normalize)) };
        const depth = url.searchParams.has('depth') ? Number(url.searchParams.get('depth')) : 0;
        if (![0, 1, 2].includes(depth)) fail(400, 'Memory recall depth must be 0, 1, or 2.');
        const memories = [];
        for (const item of all) {
          const memory = await normalize(item);
          if (currentStatuses.has(memory.status)) memories.push(memory);
        }
        memories.sort((left, right) => right.importance - left.importance || Date.parse(right.updatedAt) - Date.parse(left.updatedAt));
        return { memories: memories.slice(0, 100).map(memory => atDepth(memory, depth)) };
      }
      if (method === 'POST') {
        if (state.settings.workMode === 'plan') fail(403, 'Planning mode cannot change memories.');
        const memory = await create(JSON.parse(options.body || '{}'), agent.id, new Date().toISOString());
        return persist(memory, null, 'memory:owner-note-create');
      }
      return null;
    }
    const confirmMatch = url.pathname.match(/^\/api\/memories\/([a-z0-9-]+)\/confirm$/);
    if (confirmMatch && method === 'POST') {
      if (state.settings.workMode === 'plan') fail(403, 'Planning mode cannot confirm memories.');
      const body = JSON.parse(options.body || '{}');
      if (body.approved !== true) fail(400, 'Owner confirmation requires approved: true.');
      const current = state.memories.find(item => item.id === confirmMatch[1]);
      if (!current) fail(404, 'Memory not found.');
      const at = new Date().toISOString();
      const normalized = await normalize(current);
      if (!Number.isInteger(body.expectedRevision) || body.expectedRevision !== normalized.revisions.length) fail(409, 'Owner memory revision conflict; reload the current note.');
      let candidate = normalized;
      if (Object.hasOwn(body, 'nextVerifyBy')) {
        const nextDate = validDate(body.nextVerifyBy);
        if (normalized.verification !== 'owner-confirmed' || !currentStatuses.has(normalized.status) || !normalized.verify_by || normalized.verify_by >= at.slice(0, 10)) {
          fail(409, 'Reconfirmation requires a current, confirmed note whose review is overdue.');
        }
        if (!nextDate || nextDate <= at.slice(0, 10) || nextDate === normalized.verify_by) fail(400, 'Choose a valid next review date after today.');
        candidate = await revise(normalized, { verify_by: nextDate }, { why: body.why, at });
      }
      const updated = await confirm(candidate, { expectedRevision: candidate.revisions.length, why: body.why, at });
      return persist(updated, current, 'memory:confirm-owner-note');
    }
    const itemMatch = url.pathname.match(/^\/api\/memories\/([a-z0-9-]+)$/);
    if (!itemMatch) return null;
    const current = state.memories.find(item => item.id === itemMatch[1]);
    if (!current) fail(404, 'Memory not found.');
    if (method === 'PATCH') {
      if (state.settings.workMode === 'plan') fail(403, 'Planning mode cannot change memories.');
      const body = JSON.parse(options.body || '{}');
      const normalized = await normalize(current);
      if (!Number.isInteger(body.expectedRevision) || body.expectedRevision !== normalized.revisions.length) fail(409, 'Owner memory revision conflict; reload the current note.');
      const updated = await revise(normalized, body, { why: body.reason, at: new Date().toISOString() });
      return persist(updated, current, 'memory:owner-note-revise');
    }
    if (method === 'DELETE') {
      if (state.settings.workMode === 'plan') fail(403, 'Planning mode cannot retire memories.');
      const body = JSON.parse(options.body || '{}');
      const normalized = await normalize(current);
      if (!Number.isInteger(body.expectedRevision) || body.expectedRevision !== normalized.revisions.length) fail(409, 'Owner memory revision conflict; reload the current note.');
      const updated = await revise(normalized, { status: 'historical' }, { why: 'Owner removed this memory from current recall.', at: new Date().toISOString() });
      return persist(updated, current, 'memory:owner-note-retire');
    }
    return null;
  }

  async function request(options) {
    try {
      if (/^\/api\/(?:agents\/[^/]+\/memory-(?:facts|commit)|memory-proposals)(?:\/|$)/.test(options.url.pathname)) {
        let desktopFacts, archiveWarning;
        if (options.url.pathname.startsWith('/api/agents/')) {
          try { desktopFacts = await window.HexiGridBrowserVault?.readDesktopFacts?.(options.state, decodeURIComponent(options.url.pathname.split('/')[3])); }
          catch { archiveWarning = 'Windows backup facts could not be read. Local Android facts are still available.'; }
        }
        const writeMemory = (project, authorize, ...details) => options.writeMemory(project, current => {
          if (current.settings.workMode === 'plan') fail(403, 'Planning mode cannot change memories.');
          authorize(current);
        }, ...details);
        return await (await factMemory()).localFactRequest({ ...options, writeMemory, createLineage: newLineage, desktopFacts, archiveWarning });
      }
      return await dispatch(options);
    }
    catch (error) {
      if (!Number.isInteger(error?.status)) error.status = 400;
      throw error;
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    const store = document.querySelector('#memoryRecallStore');
    if (store) {
      store.value = 'notes';
      store.dispatchEvent(new Event('change', { bubbles: true }));
      const section = store.closest('#humanMemoryRecall');
      const heading = section?.querySelector('.memory-review-heading h3');
      if (heading) heading.textContent = 'Saved context for each agent';
      const description = section?.querySelector('.memory-review-heading p');
      if (description) description.textContent = 'Dated facts, private notes and versioned skills stay in this phone’s encrypted vault.';
    }
    const help = document.querySelector('#memoryRecallStoreHelp');
    if (help) help.textContent = 'Relevant local facts, private notes and owner-confirmed skills can be included in direct model context while this vault is unlocked.';
    const pageDescription = document.querySelector('#view-memory .page-intro p');
    if (pageDescription) pageDescription.textContent = 'Manage dated facts, private notes and reusable agent skills in this phone’s encrypted workspace.';
    const quarantineReview = document.querySelector('#skillQuarantineReview');
    if (quarantineReview) quarantineReview.hidden = true;
    const healthCheck = document.querySelector('#memoryHealthCheck');
    if (healthCheck) {
      healthCheck.disabled = true;
      const summary = healthCheck.closest('details')?.querySelector('summary');
      if (summary) summary.textContent = 'Memory check · computer host required';
      const status = document.querySelector('#memoryHealthStatus');
      if (status) status.textContent = 'Memory checks are available from the HexiGrid computer host.';
    }
    const rollback = document.querySelector('#memoryRollbackPanel');
    if (rollback) rollback.hidden = true;
  });

  window.HexiGridAndroidOwnerMemory = Object.freeze({ request,
    normalizeSyncedNote: normalize,
    createLineage: newLineage,
    normalizeRoomProject: async value => (await factMemory()).normalizeLocalMemoryProject(value),
    roomFactContext: async (state, agent, room, query) => {
      const desktopFacts = await window.HexiGridBrowserVault?.readDesktopFacts?.(state, agent.id).catch(() => []);
      return (await factMemory()).localRoomFactContext(state, agent, room, query, desktopFacts);
    },
    proposalInstruction: async (room, agent) => (await factMemory()).localProposalInstruction(room, agent),
    captureProposal: (state, room, agent, reply, mode) => facts?.captureLocalProposal(state, room, agent, reply, mode, newLineage),
    validateFactBackup: async facts => (await factMemory()).validateLocalFactBackup(facts),
    validateProposalBackup: async proposals => (await factMemory()).validateLocalProposalBackup(proposals)
  });
})();
