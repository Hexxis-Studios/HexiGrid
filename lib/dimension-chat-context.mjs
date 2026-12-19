import { assertContinuitySafe } from './continuity-security.mjs';

const reference = /^\[\[dimension:(linked-agent-projects\/agent-[a-f0-9]{24}\/memory-[a-f0-9-]{36})\]\]\r?$/gm;
const excerptLimit = 2200;

function pageText(text) {
  return text.replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .replace(/<(head|script|style|template|noscript)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '')
    .replace(/<[^>]*>/g, '\n').replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&')
    .split('\n').map(line => line.trim()).filter(Boolean).join('\n');
}

function excerptOf(text) {
  if (text.length <= excerptLimit) return { excerpt: text };
  const gap = '\n[…]\n';
  const part = Math.floor((excerptLimit - gap.length) / 2);
  const start = text.slice(0, part).replace(/[\uD800-\uDBFF]$/, '').trimEnd();
  const end = text.slice(-part).replace(/^[\uDC00-\uDFFF]/, '').trimStart();
  return { excerpt: start + gap + end, truncated: true };
}

export async function attachedDimensionContext({ ownerMessage, agentId, dimensions, scope }) {
  if (typeof agentId !== 'string' || !agentId.trim()) return '';
  const projects = [...new Set(Array.from(String(ownerMessage || '').matchAll(reference), match => match[1]))].slice(0, 2);
  const items = await Promise.all(projects.map(async project => {
    try {
      const { project: info, entries } = await dimensions.catalog(project, { agentId });
      if (!info || (info.contextScope?.projectId || '') !== (scope?.projectId || '') ||
          (info.contextScope?.topicId && info.contextScope.topicId !== scope?.topicId)) return '';
      const entry = entries.find(item => item.name === 'index.html') ||
        entries.find(item => /^readme\.md$/i.test(item.name)) || entries.find(item => /^readme\.txt$/i.test(item.name));
      if (!entry) return '';
      const { text, path, sha256 } = await dimensions.read(project, entry.name, { agentId });
      // An index alias resolves to the original upload. Bind the read to the scoped
      // catalog and retain the full digest for the server's pre-dispatch comparison.
      const source = entries.find(item => item.attachment === path);
      if (!source || path.split('/').at(-2) !== sha256) return '';
      const visibleText = entry.name === 'index.html' ? pageText(text) : text.trim();
      if (!visibleText) return '';
      assertContinuitySafe({ title: info.title, file: source.name, text: visibleText });
      return JSON.stringify({ title: info.title, file: source.name, sha256, ...excerptOf(visibleText) });
    } catch { return ''; }
  }));
  return items.filter(Boolean).join('\n');
}
