import { listAgentLinkWorkspace, readAgentLinkWorkspaceFile, writeAgentLinkWorkspaceFile } from './agent-link-workspace.mjs';

import { workbenchTarget } from './agent-workbench.mjs';
export { reviewedRoomTools, roomWorkspaceInstructions, roomWorkspacePrompt } from './room-tool-guidance.mjs';
export { roomOwnerAddressesAgentForReply } from './room-discussion.mjs';

const marker = '[HEXIGRID_WORKSPACE]';
// Some models echo the tool prefix after an ordinary answer. Never parse that suffix as an action.
export function withoutTrailingWorkspaceMarker(content, request) {
  if (typeof content !== 'string' || !content.trimEnd().endsWith(marker) || String(request || '').includes(marker)) return content;
  const answer = content.trimEnd().slice(0, -marker.length);
  return /\s$/.test(answer) && answer.trim() && !answer.includes('```') ? answer.trimEnd() : content;
}
const MAX_WORKSPACE_READ_LINES = 200;
const MAX_WORKSPACE_READ_CHARS = 16_000;


export function roomOwnerAddressesAgent(content, name) {
  const text = String(content || '').trim();
  const label = String(name || '').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return Boolean(label && new RegExp(`^(?:hey\\s+)?@?${label}(?=\\s|[,!:?.]|$)`, 'iu').test(text)) ||
    /^(?:(?:can|could|would)\s+)?(?:you\s+)?(?:both(?:\s+of\s+you)?|everyone|each of you)\b/i.test(text);
}

export function roomOwnerReadAccessRequest(content, name, singleAgent) {
  const text = String(content || '').trim();
  if (!singleAgent && !roomOwnerAddressesAgent(text, name)) return null;
  // Only a direct request should open a permission card before the agent replies.
  const label = String(name || '').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const request = (label ? text.replace(new RegExp('^(?:hey\\s+)?@?' + label + '(?:[,!: ]+|$)', 'iu'), '') : text)
    .replace(/^(?:everyone|both(?: of you)?|each of you)[,!: ]+/i, '');
  if (!/^(?:please )?(?:(?:can|could|would|will) you |i (?:want|need) you to )?(?:please )?(?:try (?:to )?)?request(?:ing)? read(?:-only)? access (?:to|for) /i.test(request) ||
      /[\r\n]|\b(?:if|unless|before|without|instead|but|don't|don’t|not)\b/i.test(request)) return null;
  // A reference to a previously mentioned folder still needs owner selection.
  const explicitFolder = text.match(/(?:\brequest(?:ing)?\s+(?:read|read-only)\s+access\s+(?:to|for)\s+)(?:`([^`]+)`|"([^"]+)"|([a-z]:[\\/][^\r\n?]+))\??$/i);
  return { action: 'list', path: '.', folder: explicitFolder?.slice(1).find(Boolean)?.trim() || '', ownerRequested: true };
}


export function parseRoomWorkspaceAction(content) {
  const reply = String(content || '').trim();
  if (reply.startsWith('\\' + marker) && reply.slice(marker.length + 1).trimStart().startsWith('{')) {
    throw new Error('The model sent an unreadable action. That action did not run.');
  }
  if (!reply.startsWith(marker)) return null;
  const input = JSON.parse(reply.slice(marker.length));
  // Some small models split the read-only Dimensions lookup across action and tool.
  // Keep the explicit marker and the normal workbench validation and policy path.
  if ((input?.action === 'dimensions' && ['search', 'dimensions.search'].includes(input.tool)) ||
      (input?.action === 'dimensions.search' && input.tool === undefined)) {
    input.action = 'hexigrid';
    input.tool = 'dimensions.search';
  }
  if (input?.action === 'read-result') {
    if (Object.keys(input).length !== 2 || !Number.isSafeInteger(input.offset) || input.offset < 0)
      throw new Error('Provide only the offset from the previous tool result.');
    return input;
  }
  if (input?.action === 'discover-tools') {
    if (Object.keys(input).some(key => !['action','query','offset','server','tool'].includes(key)) ||
        ['query','server','tool'].some(key => input[key] !== undefined && (typeof input[key] !== 'string' || input[key].length > 256)) ||
        (input.offset !== undefined && (!Number.isSafeInteger(input.offset) || input.offset < 0)) ||
        (input.tool && !input.server)) throw new Error('Invalid tool discovery request.');
    return input;
  }
  if (input?.action === 'hexigrid') {
    if (Buffer.byteLength(reply) > 16000) throw new Error('HexiGrid action too large.');
    workbenchTarget(input);
    return { action: 'hexigrid', tool: input.tool, input: input.input };
  }
  if (input?.action === 'mcp' && typeof input.server === 'string' && typeof input.tool === 'string' &&
      input.input && typeof input.input === 'object' && !Array.isArray(input.input) && Buffer.byteLength(JSON.stringify(input.input)) <= 12_000) {
    return { action: 'mcp', server: input.server, tool: input.tool, input: input.input };
  }
  if (!['list', 'read', 'write', 'replace'].includes(input?.action) ||
      (input.folder !== undefined && (typeof input.folder !== 'string' || input.folder.length > 4096)) ||
      (input.action !== 'list' && (typeof input.path !== 'string' || !input.path)) ||
      (input.path !== undefined && (typeof input.path !== 'string' || input.path.length > 4096)) ||
      (input.action === 'write' && (typeof input.text !== 'string' || Buffer.byteLength(input.text) > 18_000 ||
        (input.createOnly !== true && !/^[a-f0-9]{64}$/.test(input.expectedSha256 || '')))) ||
      (input.action === 'replace' && (typeof input.oldText !== 'string' || !input.oldText || typeof input.newText !== 'string' ||
        Buffer.byteLength(input.oldText) > 18_000 || Buffer.byteLength(input.newText) > 18_000 || !/^[a-f0-9]{64}$/.test(input.expectedSha256 || '')))) {
    throw new Error('The worker sent an invalid workspace action.');
  }
  const hasLineRange = input.startLine !== undefined || input.endLine !== undefined;
  if (hasLineRange && (input.action !== 'read' || !Number.isSafeInteger(input.startLine) || !Number.isSafeInteger(input.endLine) ||
      input.startLine < 1 || input.endLine < input.startLine || input.endLine - input.startLine >= MAX_WORKSPACE_READ_LINES)) {
    throw new Error('Read an inclusive range of up to 200 lines with startLine and endLine.');
  }
  return { action: input.action, folder: input.folder || '', path: input.path || '.',
    ...(hasLineRange ? { startLine: input.startLine, endLine: input.endLine } : {}),
    ...(input.action === 'write' ? { text: input.text, expectedSha256: input.expectedSha256 || '', createOnly: input.createOnly === true } : {}),
    ...(input.action === 'replace' ? { oldText: input.oldText, newText: input.newText, expectedSha256: input.expectedSha256 } : {}) };
}

export function roomWorkspaceCapability(action) {
  return ['write', 'replace'].includes(action) ? 'write_workspace' : 'read_local';
}

export async function executeRoomWorkspaceAction(folder, action, assertCurrent) {
  assertCurrent();
  if (action.action === 'list') {
    const result = await listAgentLinkWorkspace(folder, action.path);
    assertCurrent();
    return { ...result, entries: result.entries.slice(0, 80), truncated: result.truncated || result.entries.length > 80 };
  }
  if (action.action === 'read') {
    const result = await readAgentLinkWorkspaceFile(folder, action.path);
    assertCurrent();
    if (action.startLine !== undefined) {
      if (result.documentType) throw new Error('Line-range reads are available for plain text files. Use the document location in the citation for other formats.');
      const lines = result.text.split('\n');
      if (action.startLine > lines.length) throw new Error('The requested range starts after the end of the file.');
      const endLine = Math.min(action.endLine, lines.length);
      const selected = lines.slice(action.startLine - 1, endLine).join('\n');
      const text = selected.slice(0, MAX_WORKSPACE_READ_CHARS);
      return { path: result.path, sha256: result.sha256, startLine: action.startLine, endLine: action.startLine + text.split('\n').length - 1,
        totalLines: lines.length, text, truncated: selected.length > text.length };
    }
    return { path: result.path, sha256: result.sha256, text: result.text.slice(0, MAX_WORKSPACE_READ_CHARS), truncated: result.truncated || result.text.length > MAX_WORKSPACE_READ_CHARS };
  }
  if (action.action === 'replace') {
    const result = await readAgentLinkWorkspaceFile(folder, action.path);
    assertCurrent();
    if (result.documentType || result.truncated || result.sha256 !== action.expectedSha256) throw new Error('The file changed or cannot be edited as plain text. Read it again.');
    const index = result.text.indexOf(action.oldText);
    if (index < 0 || result.text.indexOf(action.oldText, index + 1) >= 0) throw new Error('The text to replace must occur exactly once.');
    return writeAgentLinkWorkspaceFile(folder, { path: action.path, expectedSha256: action.expectedSha256,
      text: result.text.slice(0, index) + action.newText + result.text.slice(index + action.oldText.length) }, { assertCurrent });
  }
  return writeAgentLinkWorkspaceFile(folder, action, { assertCurrent });
}
