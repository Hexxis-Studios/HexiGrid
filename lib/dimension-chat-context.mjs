import { assertContinuitySafe } from './continuity-security.mjs';

const reference = /^\[\[dimension:(linked-agent-projects\/agent-[a-f0-9]{24}\/memory-[a-f0-9-]{36})\]\]\r?$/gm;

export async function attachedDimensionContext({ ownerMessage, agentId, dimensions, scope }) {
  const projects = [...new Set(Array.from(String(ownerMessage || '').matchAll(reference), match => match[1]))].slice(0, 2);
  const items = await Promise.all(projects.map(async project => {
    try {
      const { project: info } = await dimensions.catalog(project, { agentId });
      if (!info || (info.contextScope?.projectId || '') !== (scope?.projectId || '') ||
          (info.contextScope?.topicId && info.contextScope.topicId !== scope?.topicId)) return '';
      const { text } = await dimensions.read(project, 'index.html', { agentId });
      const visibleText = text.replace(/<!--[\s\S]*?(?:-->|$)/g, '')
        .replace(/<(head|script|style|template|noscript)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '')
        .replace(/<[^>]*>/g, '\n').replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&')
        .split('\n').map(line => line.trim()).filter(Boolean).join('\n').slice(0, 2200);
      if (!visibleText) return '';
      const attachment = JSON.stringify({ title: info.title, excerpt: visibleText });
      assertContinuitySafe(attachment);
      return attachment;
    } catch { return ''; }
  }));
  return items.filter(Boolean).join('\n');
}
