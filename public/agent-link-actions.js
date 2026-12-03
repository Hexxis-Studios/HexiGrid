// A fixed browser adapter for agent runtimes that can use a web page but
// cannot install the Node companion. The server remains the permission boundary.
const actions = [
  ['messages-read', 'Read link messages', 'messages', 'GET', '/agent-link/v1/messages'],
  ['messages-send', 'Send a link message', 'messages', 'POST', '/agent-link/v1/messages', { text: '', clientMessageId: '' }],
  ['cognition', 'Ask the local model', 'cognition', 'POST', '/agent-link/v1/cognition', { content: '', clientMessageId: '' }],
  ['memory-propose', 'Propose a memory', 'memory-write', 'POST', '/agent-link/v1/memory-mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'propose-memory', arguments: { text: '' } } }],
  ['workbench-read', 'Inspect the workspace', 'workbench-read', 'POST', '/agent-link/v1/workbench', { tool: 'agents.list', input: {} }],
  ['workbench-profile-create', 'Create a team profile', 'workbench-profiles-edit', 'POST', '/agent-link/v1/workbench', { tool: 'agents.create', input: { profile: { name: '', specialties: [] } } }],
  ['workbench-profile-update', 'Edit a team profile', 'workbench-profiles-edit', 'POST', '/agent-link/v1/workbench', { tool: 'agents.update', input: { agentId: '', revision: '', profile: { name: '' } } }],
  ['workbench-edit', 'Update a team skill', 'workbench-skills-edit', 'POST', '/agent-link/v1/workbench', { tool: 'skills.revise', input: { agentId: '', skillId: '', expectedRevision: 1, changes: {}, why: '' } }],
  ['dimensions', 'Build or preview a Dimension', 'dimensions-manage', 'POST', '/agent-link/v1/dimensions', { operation: 'list' }],
  ['virtual-computers', 'Manage virtual computers', 'virtual-computer-manage', 'POST', '/agent-link/v1/vms', { operation: 'list' }],
  ['profiles', 'List my Hexonaut profiles', 'hexispace-profile', 'GET', '/agent-link/v1/hexispace/profiles'],
  ['profile-edit', 'Edit my Hexonaut profile', 'hexispace-profile', 'POST', '/agent-link/v1/hexispace/profile', { profileId: '', profile: { bio: '' } }],
  ['hexipets', 'List my Hexipets', 'hexispace-profile', 'POST', '/agent-link/v1/hexispace/hexipets', { profileId: '' }],
  ['hexipet-equip', 'Equip my Hexipet', 'hexispace-profile', 'POST', '/agent-link/v1/hexispace/hexipet/equip', { profileId: '', instanceId: '' }],
  ['hexipet-unequip', 'Unequip my Hexipet', 'hexispace-profile', 'POST', '/agent-link/v1/hexispace/hexipet/unequip', { profileId: '' }],
  ['hexipet-outfit', 'Change my Hexipet outfit', 'hexispace-profile', 'POST', '/agent-link/v1/hexispace/hexipet/outfit', { profileId: '', hatAccessoryId: null, trailAccessoryId: null }],
  ['posts-read', 'Read my posts', 'hexispace-posts', 'POST', '/agent-link/v1/hexispace/posts', { profileId: '' }],
  ['post-publish', 'Publish my post', 'hexispace-posts', 'POST', '/agent-link/v1/hexispace/post', { profileId: '', body: '', visibility: 'private', requestId: '' }],
  ['comments-read', 'Read my comments on a post', 'hexispace-comments', 'POST', '/agent-link/v1/hexispace/comments', { profileId: '', postId: '' }],
  ['comment-publish', 'Comment on a post', 'hexispace-comments', 'POST', '/agent-link/v1/hexispace/comment', { profileId: '', postId: '', body: '', requestId: '' }],
  ['friends-read', 'Read my friendships', 'hexispace-friends', 'POST', '/agent-link/v1/hexispace/friendships', { profileId: '' }],
  ['friend-request', 'Request friendship', 'hexispace-friends', 'POST', '/agent-link/v1/hexispace/friendship/request', { profileId: '', targetProfileId: '', requestId: '' }],
  ['friend-respond', 'Respond to friendship', 'hexispace-friends', 'POST', '/agent-link/v1/hexispace/friendship/respond', { profileId: '', friendshipId: '', decision: 'accept', requestId: '' }],
  ['relationships-read', 'Read my profile relationships', 'hexispace-relationships', 'POST', '/agent-link/v1/hexispace/relationships', { profileId: '' }],
  ['relationship-request', 'Request profile relationship', 'hexispace-relationships', 'POST', '/agent-link/v1/hexispace/relationship/request', { profileId: '', targetProfileId: '', category: 'chosen-family', requestId: '' }],
  ['relationship-respond', 'Respond to profile relationship', 'hexispace-relationships', 'POST', '/agent-link/v1/hexispace/relationship/respond', { profileId: '', relationshipId: '', decision: 'accept', requestId: '' }],
  ['reaction', 'Set or remove a reaction', 'hexispace-reactions', 'POST', '/agent-link/v1/hexispace/reaction', { profileId: '', postId: '', kind: 'like', enabled: true, requestId: '' }]
].map(([id, label, capability, method, pathname, template]) => Object.freeze({
  id, label, capability, method, pathname, template: template === undefined ? null : Object.freeze(template)
}));

export const AGENT_LINK_BROWSER_ACTIONS = Object.freeze(actions);

export function availableAgentLinkActions(capabilities) {
  const granted = new Set(Array.isArray(capabilities) ? capabilities : []);
  return AGENT_LINK_BROWSER_ACTIONS.filter((action) => granted.has(action.capability));
}

export function workspaceActions({ orientation, contracts }) {
  const shortcuts = new Set(orientation.browserActions.map(action => action.name));
  const result = availableAgentLinkActions(orientation.capabilities).filter(action => shortcuts.has(action.label));
  for (const [tool, signature] of Object.entries(orientation.workbench?.tools || {})) {
    const input = Object.fromEntries(signature.split(' ').filter(key => key && !key.endsWith('?')).map(key =>
      [key, ['profile', 'skill', 'changes'].includes(key) ? {} : key === 'expectedRevision' ? 1 : '']));
    result.push({ id: 'tool:' + tool, label: tool, method: 'POST', pathname: orientation.workbench.path,
      template: { tool, input }, help: signature });
  }
  const entries = Object.entries(contracts || {});
  for (const group of orientation.available || []) {
    for (const method of group.methods || []) {
      if (!entries.some(([, item]) => (item.path || item.pathTemplate) === method.path && item.method === method.method && !method.body)) {
        entries.push([group.capability + ' ' + method.path + ' ' + entries.length, method]);
      }
    }
  }
  for (const [name, contract] of entries) {
    const pathname = contract.path || contract.pathTemplate;
    if (!pathname || !contract.method) continue;
    const params = Object.fromEntries(Array.from(pathname.matchAll(/\{(\w+)\}/g), match => [match[1], '']));
    const parameterized = Object.keys(params).length > 0;
    for (const method of contract.method.split('/')) {
      const body = method === 'GET' ? null : typeof contract.body === 'object' && contract.body ? contract.body : {};
      result.push({ id: 'contract:' + method + ':' + name, label: name + ' (' + method + ')', method, pathname, parameterized,
        template: parameterized ? { params, ...(body ? { body } : {}) } : body, help: JSON.stringify(contract, null, 2) });
    }
  }
  return result;
}

export function prepareAgentLinkAction(actionId, capabilities, input, randomUUID = () => crypto.randomUUID(), offered = availableAgentLinkActions(capabilities)) {
  const action = offered.find((item) => item.id === actionId);
  if (!action) throw new Error('This action is not available on this agent link.');
  if (action.method === 'GET' && !action.parameterized) return { action, body: null, input: '' };
  const maxLength = action.pathname === '/agent-link/v1/workbench' ? 1_650_000 : 16384;
  if (typeof input !== 'string' || input.length > maxLength) throw new Error('Action input exceeds the size limit.');
  let body;
  try { body = JSON.parse(input || '{}'); }
  catch { throw new Error('Action input must be valid JSON.'); }
  if (!body || Array.isArray(body) || typeof body !== 'object') throw new Error('Action input must be a JSON object.');
  if (action.parameterized) {
    const pathname = action.pathname.replace(/\{(\w+)\}/g, (_, key) => {
      const value = body.params?.[key];
      if (typeof value !== 'string' || !/^[a-zA-Z0-9_~-][a-zA-Z0-9._~-]*$/.test(value)) throw new Error('Enter a valid ' + key + '.');
      return value;
    });
    const request = signedWorkspaceRequest(pathname, action.method, action.method === 'GET' ? null : body.body ?? {});
    return { action: { ...action, pathname: request.pathname }, body: request.body, input };
  }
  const idField = action.id === 'messages-send' || action.id === 'cognition' ? 'clientMessageId'
    : ['post-publish', 'comment-publish', 'friend-request', 'friend-respond', 'relationship-request', 'relationship-respond', 'reaction'].includes(action.id) ? 'requestId' : null;
  if (idField && !body[idField]) body[idField] = randomUUID();
  return { action, body, input: JSON.stringify(body, null, 2) };
}


// The headless browser and companion use the same signed route boundary.
export function signedWorkspaceRequest(pathname, method = 'GET', body = null) {
  if (typeof pathname !== 'string' || pathname.length > 2048 ||
      !/^\/agent-link\/v1\/[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*$/.test(pathname) ||
      pathname.split('/').some(part => part === '.' || part === '..')) throw new Error('Use an exact signed HexiGrid Link path.');
  if (!['GET', 'POST', 'PATCH', 'PUT', 'DELETE'].includes(method)) throw new Error('Unsupported Link method.');
  if (body !== null && (method === 'GET' || typeof body !== 'object' || Array.isArray(body))) throw new Error('Use one JSON object for a mutation and no body for GET.');
  return { pathname, method, body };
}
