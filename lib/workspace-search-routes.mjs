import { listAgentSkills } from './agent-skills.mjs';
import { pageMemoryFacts } from './memory-fact-browser.mjs';

export async function handleWorkspaceSearch(req, res, {
  url, json, state, findAgent, authenticatedMemoryOwner, currentActiveMemoryLineage, datedMemoryStore
}) {
  const query = String(url.searchParams.get('q') || '').trim().slice(0, 120);
  if (query.length < 2) return json(res, 400, { error: 'Enter at least 2 characters to search.' });
  const needle = query.toLocaleLowerCase();
  const matches = (...values) => values.some(value => String(value ?? '').toLocaleLowerCase().includes(needle));
  const excerpt = value => {
    const text = String(value || '').replace(/\s+/g, ' ').trim();
    const index = text.toLocaleLowerCase().indexOf(needle);
    const start = index < 0 ? 0 : Math.max(0, index - 42);
    const end = Math.min(text.length, start + 150);
    return `${start ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
  };
  const results = [];
  for (const room of state.rooms || []) {
    if (room.archived) continue;
    const memberNames = (room.agentIds || []).map(agentId => findAgent(agentId)?.name || '');
    const titleMatch = matches(room.name, room.description, ...memberNames);
    if (titleMatch) results.push({ kind: 'chat', id: room.id, title: room.name, subtitle: `${memberNames.length} agent${memberNames.length === 1 ? '' : 's'} · conversation`, excerpt: room.description || memberNames.join(', ') });
    for (const message of room.messages || []) {
      if (!matches(message.content)) continue;
      const messageTime = Number.isFinite(Date.parse(message.createdAt || '')) ? new Date(message.createdAt).toLocaleString() : 'time unavailable';
      results.push({ kind: 'chat', id: room.id, messageId: message.id || '', title: room.name,
        subtitle: `${message.role === 'user' ? 'You' : message.author || findAgent(message.agentId)?.name || 'Room'} · ${messageTime}`,
        excerpt: excerpt(message.content) });
    }
  }
  for (const agent of state.agents || []) {
    const identity = [agent.name, agent.externalEmail, agent.accountLabel, agent.personality, agent.role, agent.specialties, agent.model, agent.modelLabel].filter(Boolean);
    if (matches(...identity)) results.push({ kind: 'agent', id: agent.id, title: agent.name, subtitle: [agent.role, agent.modelLabel || agent.model].filter(Boolean).join(' · ') || 'Agent profile', excerpt: excerpt(identity.filter(Boolean).join(' · ')) });
  }
  const runsByTask = new Map();
  for (const run of state.taskRuns || []) {
    if (!runsByTask.has(run.taskId)) runsByTask.set(run.taskId, []);
    runsByTask.get(run.taskId).push(run);
  }
  for (const task of state.tasks || []) {
    const runs = runsByTask.get(task.id) || [];
    if (!matches(task.name, task.prompt, task.lastOutput, task.lastError, ...runs.map(run => run.output))) continue;
    const owner = findAgent(task.agentId)?.name || 'Unassigned agent';
    results.push({ kind: 'task', id: task.id, title: task.name, subtitle: `${String(task.status || 'paused').replace('_', ' ')} · ${owner}`, excerpt: excerpt(task.lastOutput || task.prompt || task.lastError) });
  }
  if (authenticatedMemoryOwner(req)) {
    // This endpoint serves the signed-in owner’s explicit, local UI search.
    // Work-mode connector policy governs agent/connector actions, not an
    // owner reading their own on-device workspace through the UI.
    for (const memory of state.memories || []) {
      if (!matches(memory.content, memory.category, memory.valid_while, memory.source)) continue;
      const owner = findAgent(memory.agentId);
      if (!owner) continue;
      results.push({ kind: 'memory-note', id: memory.id, agentId: owner.id, store: 'notes', title: memory.category || 'Agent note', subtitle: `${owner.name} · ${memory.status || 'active'} note`, excerpt: excerpt(memory.content) });
    }
    for (const agent of state.agents || []) {
      const lineageId = currentActiveMemoryLineage(agent);
      if (lineageId) {
        try {
          const page = await pageMemoryFacts(datedMemoryStore, { lineageId, query, standing: 'all', depth: 0, limit: 6, order: 'timeline-newest' });
          for (const fact of page.facts || []) results.push({ kind: 'memory-fact', id: fact.id, agentId: agent.id, store: 'facts', title: fact.metadata?.category || 'Dated memory', subtitle: `${agent.name} · ${fact.status || 'active'} fact`, excerpt: excerpt(fact.text) });
        } catch { /* An inactive or unavailable lineage is not searchable. */ }
      }
    }
    for (const agent of state.agents || []) {
      const lineageId = currentActiveMemoryLineage(agent);
      if (!lineageId) continue;
      const skills = listAgentSkills(state.agentSkills || [], { agentId: agent.id, lineageId }).slice(0, 20);
      for (const skill of skills) {
        if (!matches(JSON.stringify(skill))) continue;
        results.push({ kind: 'memory-skill', id: skill.id, agentId: agent.id, store: 'skills', title: skill.title || skill.name || 'Learned skill', subtitle: `${agent.name} · saved skill`, excerpt: excerpt(skill.description || skill.content || skill.instructions || skill.title || skill.name) });
      }
    }
  }
  const score = item => {
    const title = String(item.title || '').toLocaleLowerCase();
    return (title === needle ? 100 : title.startsWith(needle) ? 60 : title.includes(needle) ? 40 : 0) + (item.kind === 'chat' ? 4 : 0);
  };
  results.sort((left, right) => score(right) - score(left));
  const sourceCount = { chat: 0, agent: 0, task: 0, memory: 0 };
  const balanced = results.filter(item => {
    const source = item.kind === 'chat' ? 'chat' : item.kind === 'agent' ? 'agent' : item.kind === 'task' ? 'task' : 'memory';
    if (sourceCount[source] >= (source === 'memory' ? 10 : 8)) return false;
    sourceCount[source] += 1;
    return true;
  });
  return json(res, 200, { query, results: balanced.slice(0, 30) });
}
