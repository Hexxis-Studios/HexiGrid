import { createHash } from 'node:crypto';
import path from 'node:path';

export const LINKED_DIMENSIONS_ROOT = 'linked-agent-projects';
const agentFolder = id => 'agent-' + createHash('sha256').update(id).digest('hex').slice(0, 24);
const recordPattern = /^memory-[a-f0-9-]{36}$/;
const html = /\.html?$/i;
const directory = (name, title) => ({ name, title, type: 'directory' });

export function linkedProjectDimension(agentId, recordId) {
  return [LINKED_DIMENSIONS_ROOT, agentFolder(agentId), recordId].join('/');
}

export function createLinkedProjectDimensions({ agents, activeLineage, memory }) {
  const available = records => records.filter(record =>
    ['active', 'conditional'].includes(record.status) && recordPattern.test(record.id) &&
    record.metadata?.linkedProfile?.kind === 'project');

  async function projects(agent, lineageId) {
    const records = await memory.recall({ lineageId, from: '0001-01-01', to: '9999-12-31' });
    return activeLineage(agent) === lineageId ? available(records).filter(record => record.agentId === agent.id) : [];
  }

  function projectFiles(profile, lineageId) {
    const attachments = (profile.files ?? (profile.file ? [profile.file] : [])).filter(file =>
      typeof file === 'string' && file.startsWith(`agent-files/${lineageId}/`) &&
      /^agent-files\/lineage-[a-f0-9-]{36}\/[a-f0-9]{20}\/[a-f0-9]{64}\/[A-Za-z0-9][A-Za-z0-9._ -]{0,118}\.[A-Za-z0-9]{1,10}$/.test(file));
    const files = new Map(attachments.map(file => [path.posix.basename(file), file]));
    const pages = [...files].filter(([name]) => html.test(name));
    const entry = pages.find(([name]) => /^index\.html?$/i.test(name)) || (pages.length === 1 ? pages[0] : null);
    if (entry) files.set('index.html', entry[1]);
    return files;
  }

  return async function resolve(parts, { agentId } = {}) {
    const [, folder, recordId] = parts;
    const roster = agents().filter(agent => !agentId || agent.id === agentId);
    if (!folder) {
      const entries = await Promise.all(roster.map(async agent => {
        const lineageId = activeLineage(agent);
        if (!lineageId || !(await projects(agent, lineageId)).length) return null;
        return directory(agentFolder(agent.id), agent.name);
      }));
      return { entries: entries.filter(Boolean) };
    }
    const agent = roster.find(candidate => agentFolder(candidate.id) === folder);
    const lineageId = agent && activeLineage(agent);
    if (!lineageId || parts.length > 3) return null;
    if (!recordId) {
      return { entries: (await projects(agent, lineageId)).map(record => directory(record.id, record.metadata.linkedProfile.title)) };
    }
    if (!recordPattern.test(recordId)) return null;
    const records = available([await memory.getById({ lineageId, id: recordId })].filter(Boolean));
    const record = records[0];
    if (activeLineage(agent) !== lineageId || record?.agentId !== agent.id) return null;
    const profile = record.metadata.linkedProfile;
    const files = projectFiles(profile, lineageId);
    return {
      files,
      entries: [...files].map(([name, attachment]) => ({
        name, type: 'file', ...(name !== 'index.html' || path.posix.basename(attachment) === name ? { attachment } : {})
      })),
      project: { title: profile.title, agent: agent.name, url: profile.url || '', ...(record.contextScope && { contextScope: record.contextScope }) }
    };
  };
}
