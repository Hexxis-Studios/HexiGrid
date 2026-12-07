export const chatProfileFields = Object.freeze({
  name: ['Name', 120],
  personality: ['Personality', 4000],
  instructions: ['Standing instructions', 6000],
  rules: ['Rules and boundaries', 6000],
  appearanceDescription: ['Appearance description', 600],
});

export const chatProfilePrompt = 'On a voice request, end with [[profile:voice]] for voice choices or [[profile:custom-voice]] to create a voice from a consenting speaker’s recordings. On a profile-edit request, propose only requested fields in one line, e.g. [[profile:edit {"personality":"the proposed text"}]]. Allowed fields: name, personality, instructions, rules, appearanceDescription. Use [[profile:edit]] to open the profile without a draft. The owner reviews changes. Never claim a change was saved or use a marker during ordinary conversation.';

function validFields(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const fields = Object.entries(value);
  return fields.length > 0 && fields.every(([name, text]) => Object.hasOwn(chatProfileFields, name) &&
    typeof text === 'string' && text.length <= chatProfileFields[name][1] && (name !== 'name' || text.trim()));
}

export function readChatProfileProposal(message, agent, room) {
  if (message?.role !== 'agent' || !agent || room?.archived || !room?.agentIds?.includes(agent.id)) return null;
  const content = String(message.content || '');
  const marker = content.match(/(?:^|\r?\n)[ \t]*\[\[profile:(voice|custom-voice|edit)(?: ([^\r\n]+))?\]\]\s*$/i);
  if (!marker) return null;
  const custom = marker[1].toLowerCase() === 'custom-voice';
  const voice = custom || marker[1].toLowerCase() === 'voice';
  let draft;
  if (!voice && marker[2] && marker[2].length < 17_000) {
    try {
      const value = JSON.parse(marker[2]);
      if (validFields(value)) draft = value;
    } catch { /* Malformed proposals can still open the manual profile editor. */ }
  }
  return { content: content.slice(0, marker.index).trimEnd(), voice, custom, draft };
}

export const chatProfileReceipt = Object.freeze({
  action: 'agent:profile-draft', capability: 'write_workspace', risk: 'low', status: 'completed',
  detail: 'The owner reviewed and saved profile changes proposed in Chat.',
});

export function nextChatProfileRevision(previous) {
  const last = Date.parse(previous);
  const current = Date.now();
  return new Date(last === current ? current + 1 : current).toISOString();
}

export function assertChatProfileReview(workspace, agentId, body) {
  const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
  if (body?.approved !== true) fail(409, 'Review and approve the agent profile changes first.');
  const { roomId, messageId, revision, changes } = body;
  const agent = workspace.agents.find(item => item.id === agentId);
  const room = workspace.rooms.find(item => item.id === roomId);
  const message = typeof messageId === 'string' && room?.messages.find(item => item.id === messageId && item.agentId === agentId);
  const proposal = readChatProfileProposal(message, agent, room)?.draft;
  if (!proposal || typeof revision !== 'string' || agent.updatedAt !== revision) {
    fail(409, 'The chat or profile changed. Open the review again.');
  }
  if (!changes || typeof changes !== 'object' || Array.isArray(changes) ||
      Object.keys(proposal).length !== Object.keys(changes).length || Object.keys(changes).some(key => !Object.hasOwn(proposal, key))) {
    fail(400, 'Only the proposed profile fields can be saved here.');
  }
  if (!validFields(changes)) fail(400, 'Check the length and content of the proposed profile fields.');
  return agent;
}

if (typeof window !== 'undefined') {
  window.HexiGridChatProfile = Object.freeze({
    chatProfileFields, chatProfilePrompt, chatProfileReceipt, readChatProfileProposal, assertChatProfileReview, nextChatProfileRevision,
  });
}
