import { navigationGroups } from '../public/workspace-navigation.mjs';
import '../public/agent-runtime-context.js';
import { LINKED_DIMENSIONS_ROOT } from './linked-project-dimensions.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { currentAgentSkill, createAgentSkill, reviseAgentSkill, pageAgentSkillRevisions } from './agent-skills.mjs';
import { assertAgentActivity } from './continuity-lineage.mjs';
import { workspaceGoalId, setWorkspaceGoal, setWorkspaceCommunication } from './workspace-preferences.mjs';
import { agentApprovalPolicy, chatApprovalPolicy, chatWorkMode } from '../public/chat-work-mode.mjs';
import { CORE_NEURAL_MAP_TYPES, currentNeuralMapTypes, nextNeuralMapTypes } from './neural-map-types.mjs';

import { normalizeAgentSpecialties } from './agent-specialties.mjs';
import { cleanAppearanceDescription, cleanImageData } from './profile-image.mjs';
import { realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { AGENT_LINK_CAPABILITIES, PROFILE_RETURN_PURPOSE, updateAgentLinkCapabilities } from './agent-link.mjs';
import { normalizeAgentWorkspaceFiles } from './agent-link-workspace.mjs';
import { taskCheckFeedback } from '../public/task-output-checks.mjs';
import { taskPracticeFeedback } from './agent-skill-practice.mjs';
import { roomCallStatus } from './voice-call.mjs';

const read = (args = '') => ({ args, capability: 'read_local', risk: 'medium', grant: 'workbench-read' });
const edit = args => ({ args, capability: 'self_modify', risk: 'high', grant: 'workbench-skills-edit' });
const manage = (grant, args, capability = 'write_workspace') => ({ args, grant, capability, risk: 'high' });
const inspect = (grant, args) => ({ ...read(args), grant });
const revision = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const conversationMessage = message => message.role === 'user' || message.role === 'agent';

function roomVersion(room) {
  const { id, name, description, archived, agentIds, createdAt, callId } = room;
  // Include in-place edits and replacements as well as newly appended turns.
  const history = createHash('sha256');
  for (const message of room.messages || []) {
    if (conversationMessage(message)) history.update(JSON.stringify([message.id, message.createdAt,
      message.role, message.agentId, message.content]));
  }
  return { id, name, description, archived: Boolean(archived), agentIds, createdAt, callId,
    callStatus: roomCallStatus(room), history: history.digest('hex') };
}

function roomDirectory(state, actor, action, workspace) {
  const participantOnly = ['rooms.list', 'rooms.read'].includes(action.tool);
  const rooms = participantOnly ? state.rooms.filter(room => room.agentIds.includes(actor.id)) : state.rooms;
  const counts = new Map();
  for (const room of rooms) counts.set(room.name, (counts.get(room.name) || 0) + 1);
  function summary(room) {
    const { id, name, createdAt = null, archived, messages = [] } = room;
    const currentRoom = action.roomId === id;
    let callStatus = roomCallStatus(room);
    let pendingReply = false;
    let messageCount = 0, lastActivityAt = createdAt;
    for (const message of messages) {
      if (message.linkedTurn?.status === 'queued' || message.handoffStatus === 'pending') pendingReply = true;
      if (!conversationMessage(message)) continue;
      if (!callStatus && message.source === 'voice-call' && message.callId) callStatus = 'ended';
      messageCount++;
      lastActivityAt = message.createdAt || lastActivityAt;
    }
    const archiveBlockedBy = archived ? 'already archived' : callStatus && callStatus !== 'ended' ? 'live call'
      : currentRoom ? 'current chat' : pendingReply || workspace?.roomBusy?.(room) ? 'active reply or approval' : null;
    const sameNameCount = counts.get(name);
    const duplicateCall = sameNameCount > 1 && name?.startsWith('Call · ') &&
      (room.callId || room.description === 'Call transcript');
    const displayName = duplicateCall && createdAt
      ? `${name.replace(/ · \d{4}-\d{2}-\d{2}(?: \d{2}:\d{2}:\d{2} UTC)?$/, '')} · ${createdAt}` : null;
    return { id, name, ...(displayName ? { displayName } : {}), archived: Boolean(archived), currentRoom, callStatus,
      createdAt, lastActivityAt, messageCount, sameNameCount, archiveBlockedBy };
  }
  const result = room => ({ ...summary(room), description: room.description, agentIds: [...room.agentIds],
    ownerIncluded: true, revision: revision(roomVersion(room)) });
  return { rooms, summary, result };
}
const taskFields = ['id', 'name', 'status', 'prompt', 'acceptanceCriteria', 'kind', 'agentId', 'updatedAt', 'runAt', 'nextRunAt', 'assignmentMode', 'requiredSpecialty', 'reviewerAgentId', 'verificationChecks', 'goalId', 'deliveryRoomId', 'dailyTime', 'intervalSeconds', 'initiativeMode', 'maxRuns', 'maxRetries', 'maxTokensPerRun'];
const taskView = task => Object.fromEntries(taskFields.filter(key => task[key] !== undefined).map(key => [key, task[key]]));
const taskEditFields = ['runAt', 'name', 'prompt', 'acceptanceCriteria', 'status', 'agentId', 'assignmentMode', 'requiredSpecialty', 'reviewerAgentId', 'verificationChecks', 'goalId', 'deliveryRoomId', 'dailyTime', 'intervalSeconds', 'initiativeMode', 'maxRuns', 'maxRetries', 'maxTokensPerRun'];
export const workbenchTools = Object.freeze({
  'interface.pages': read(),
  'diagnostics.health': read(),
  'device.sessions': { ...read(), grant: 'desktop-view' },
  'device.appearance': { ...read('device'), grant: 'desktop-view' },
  'device.set-appearance': { args: 'device theme? motion? compact?', capability: 'write_workspace', risk: 'medium', grant: 'desktop-control' },
  'device.media-state': { ...read('device'), grant: 'desktop-view' },
  'device.media-list': { ...read('device offset?'), grant: 'desktop-view' },
  'device.media-control': { args: 'device operation value?', capability: 'run_tools', risk: 'medium', grant: 'desktop-control' },
  'browser.sessions': inspect('browser-read', ''),
  'browser.tabs': inspect('browser-read', 'device'),
  'browser.open': { args: 'device url', capability: 'run_tools', risk: 'medium', grant: 'browser-control' },
  'browser.read': inspect('browser-read', 'device tabId'),
  'browser.click': manage('browser-control', 'device tabId snapshot ref', 'external_write'),
  'browser.close': { args: 'device tabId', capability: 'run_tools', risk: 'medium', grant: 'browser-control' },
  'browser.present': { args: 'device tabId', capability: 'run_tools', risk: 'medium', grant: 'browser-control' },
  'browser.finish': { args: 'device', capability: 'run_tools', risk: 'medium', grant: 'browser-control' },
  'agents.create': { ...edit('profile'), grant: 'workbench-profiles-edit' },
  'agents.update': { ...edit('agentId revision profile'), grant: 'workbench-profiles-edit' },
  'agents.access': { ...manage('workbench-profiles-edit', 'agentId revision? changes?', 'external_write'), risk: 'critical' },
  'agents.list': read('offset? query?'),
  'agents.read': read('agentId'),
  'ilands.passport-draft': { args: 'role voice memories?', capability: 'write_workspace', risk: 'medium', grant: 'workbench-profiles-edit' },
  'dimensions.search': inspect('dimensions-manage', 'query? offset?'),
  'dimensions.list': { ...read('project?'), grant: 'dimensions-manage' },
  'dimensions.read': { ...read('project file offset? expectedSha256?'), grant: 'dimensions-manage' },
  'dimensions.screenshot': { args: 'project width? height? waitMs?', capability: 'run_tools', risk: 'medium', grant: 'dimensions-manage' },
  'dimensions.create': { args: 'project file text? base64? offset? size? sha256?', capability: 'write_workspace', risk: 'high', grant: 'dimensions-manage' },
  'dimensions.update': { args: 'project file expectedSha256 text? base64? offset? size? sha256?', capability: 'write_workspace', risk: 'high', grant: 'dimensions-manage' },
  'goal.read': read(),
  'goal.inspect': inspect('workbench-settings', ''),
  'goal.update': manage('workbench-settings', 'revision changes'),
  'neural-map.types.read': read(),
  'neural-map.types.update': manage('workbench-settings', 'revision types'),
  'neural-map.memory.list': { args:'cursor?', capability:'read_own_memory', risk:'medium', grant:'memory-read' },
  'neural-map.search': { args:'query limit?', capability:'read_own_memory', risk:'medium', grant:'memory-read' },
  'memory.search': { args:'query limit?', capability:'read_own_memory', risk:'medium', grant:'memory-read' },
  'neural-map.memory.create': { args:'type text requestId? projectId? topicId?', capability:'write_own_memory', risk:'medium', grant:'memory-write' },
  'settings.read': inspect('workbench-settings', ''),
  'settings.update': manage('workbench-settings', 'revision changes'),
  'rooms.list': read('offset? query?'),
  'rooms.read': read('roomId offset?'),
  'rooms.workspace-list': inspect('workbench-rooms', 'offset? query?'),
  'rooms.workspace-read': inspect('workbench-rooms', 'roomId offset?'),
  'rooms.create': manage('workbench-rooms', 'name description? agentIds?'),
  'rooms.update': manage('workbench-rooms', 'roomId revision changes'),
  'rooms.delete': manage('workbench-rooms', 'roomId revision'),
  'rooms.restore': manage('workbench-rooms', 'roomId revision'),
  'permissions.read': { ...read(), grant: null, selfManagementOnly: true },
  'permissions.update': { args: 'revision capabilities', capability: 'external_write', risk: 'critical', grant: null, selfManagementOnly: true },
  'admin.tasks-list': { ...read(), grant: 'windows-admin-tasks' },
  'admin.tasks-run': { args: 'task', capability: 'run_tools', risk: 'critical', grant: 'windows-admin-tasks' },
  'tasks.list': read('offset?'),
  'tasks.read': read('taskId'),
  'tasks.workspace-list': inspect('workbench-tasks', 'offset?'),
  'tasks.workspace-read': inspect('workbench-tasks', 'taskId'),
  'tasks.create': { ...manage('workbench-tasks', 'task', 'spawn_subagents'), risk: 'medium' },
  'tasks.update': { ...manage('workbench-tasks', 'taskId revision changes', 'spawn_subagents'), risk: 'medium' },
  'tasks.cancel': { ...manage('workbench-tasks', 'taskId revision', 'spawn_subagents'), risk: 'medium' },
  'skills.starters': read('query?'),
  'skills.list': read('agentId? offset? query?'),
  'skills.retired': read('agentId offset?'),
  'skills.history': read('agentId skillId beforeRevision?'),
  'skills.restore': edit('agentId skillId expectedRevision why'),
  'skills.read': read('agentId skillId'),
  'skills.create': edit('agentId skill why'),
  'skills.revise': edit('agentId skillId expectedRevision changes why')
});
export const workbenchGrants = Object.freeze([...new Set(Object.values(workbenchTools).map(spec => spec.grant).filter(Boolean))].sort());

export function signedWorkbenchContext(name) {
  if (name.startsWith('browser.')) return 'required';
  if (['rooms.create', 'rooms.update', 'rooms.delete', 'rooms.restore'].includes(name)) return 'chat-or-workspace';
  return 'optional';
}

function signedContextFields(name) {
  const context = signedWorkbenchContext(name);
  if (context === 'optional') return {};
  const chat = { requiredBodyFields: ['roomId', 'requestId'],
    roomId: 'Active joined chat ID. Put both fields beside tool and input.',
    requestId: 'Use a new UUID per operation. Reuse only for an exact retry.' };
  return context === 'required' ? chat : { bodyAlternatives: [chat, { scope: 'workspace' }] };
}

// Called only after verifying the signature on the unmodified request.
export function signedWorkbenchAction(body) {
  const fail = (code, message) => { throw Object.assign(new Error(message), { status: 400, code }); };
  if (!body || typeof body.tool !== 'string') fail('INVALID_TOOL', 'Provide a workbench tool name.');
  const context = signedWorkbenchContext(body.tool);
  const chat = Object.hasOwn(body, 'roomId') || Object.hasOwn(body, 'requestId');
  const nested = body.input && typeof body.input === 'object' && !Array.isArray(body.input) && Object.hasOwn(body.input, 'scope');
  const explicit = Object.hasOwn(body, 'scope');
  if ((explicit && body.scope !== 'workspace') || (nested && body.input.scope !== 'workspace')) {
    fail('INVALID_SCOPE', 'The only workbench scope is "workspace". For chat actions omit scope and send roomId and requestId beside tool and input.');
  }
  if ((explicit || nested) && (chat || context === 'required')) {
    fail('CHAT_CONTEXT_REQUIRED', context === 'required'
      ? 'Browser actions require an active chat. Remove scope and send roomId and requestId beside tool and input.'
      : 'Use either roomId and requestId for a chat or scope "workspace" outside chat. Do not combine them.');
  }
  if (chat || context === 'required' || (context === 'chat-or-workspace' && !explicit && !nested)) {
    if (typeof body.roomId !== 'string' || !/^[\w-]{1,160}$/.test(body.roomId) ||
        typeof body.requestId !== 'string' || !/^[\w-]{1,120}$/.test(body.requestId)) {
      fail('CHAT_CONTEXT_REQUIRED', 'Send the active roomId and a stable requestId beside tool and input.' +
        (context === 'chat-or-workspace' && !chat ? ' Outside chat, send "scope":"workspace" instead.' : ''));
    }
  }
  if (nested) {
    const { scope, ...input } = body.input;
    return { ...body, input, scope };
  }
  return Object.hasOwn(body, 'input') ? body : { ...body, input: {} };
}

export function workbenchToolContracts(include = () => true) {
  return Object.fromEntries(Object.entries(workbenchTools).filter(([, spec]) => include(spec)).map(([name, spec]) => [name, {
    args: spec.args, capability: spec.capability, risk: spec.risk,
    ...signedContextFields(name),
    ...(spec.grant ? { requiredGrant: spec.grant } : { selfManagementOnly: true })
  }]));
}

export function workbenchTarget({ tool, input = tool === 'skills.list' ? {} : undefined }, state) {
  if (tool === 'continuity.export') {
    throw new Error('With the continuity-export grant, sign POST /agent-link/v1/continuity with a complete snapshot, then POST /agent-link/v1/continuity/export-request with {}. Check GET /agent-link/v1/continuity/export-request/{requestId}. Only the owner can export the encrypted package.');
  }
  if (!Object.hasOwn(workbenchTools, tool)) throw new Error('Unknown HexiGrid tool.');
  const definition = workbenchTools[tool];
  const fields = definition.args.split(' ').filter(Boolean);
  const invalid = reason => { throw new Error(`Invalid HexiGrid tool arguments for ${tool}. ${reason}`); };
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('Expected input to be a JSON object.');
  const allowed = fields.map(field => field.replace('?', ''));
  const extra = Object.keys(input).find(key => !allowed.includes(key));
  if (extra !== undefined) {
    const name = /^[\w.-]{1,64}$/.test(extra) ? ` "${extra}"` : '';
    invalid(`Unexpected input field${name}. ${allowed.length ? 'Allowed fields are ' + allowed.join(', ') + '.' : 'Send {}.'}`);
  }
  const missing = fields.filter(field => !field.endsWith('?') && !Object.hasOwn(input, field));
  if (missing.length) invalid(`Missing required input ${missing.length === 1 ? 'field' : 'fields'} ${missing.join(', ')}.`);
  if (Object.hasOwn(input, 'agentId') && (typeof input.agentId !== 'string' || !input.agentId.trim())) {
    invalid('Expected agentId to be a non-empty string.');
  }
  if (input.offset !== undefined && (!Number.isSafeInteger(input.offset) || input.offset < 0)) invalid('Expected offset to be a non-negative safe integer.');
  if (tool === 'dimensions.create' || tool === 'dimensions.update') {
    if (('text' in input) === ('base64' in input)) invalid('Provide exactly one of text or base64.');
    if (tool === 'dimensions.update' && (typeof input.expectedSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(input.expectedSha256))) {
      invalid('Provide the current SHA-256 from dimensions.read.');
    }
  }
  if (tool === 'dimensions.screenshot') {
    if (typeof input.project !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,79}(?:\/[a-z0-9][a-z0-9_-]{0,79}){0,11}$/.test(input.project)) {
      invalid('Use the saved Dimension project path.');
    }
    for (const [key, min, max] of [['width', 320, 1600], ['height', 240, 1080], ['waitMs', 0, 2500]]) {
      if (Object.hasOwn(input, key) && (!Number.isInteger(input[key]) || input[key] < min || input[key] > max)) {
        invalid(`Use an integer ${key} from ${min} to ${max}.`);
      }
    }
  }
  if (input.query !== undefined && (typeof input.query !== 'string' || input.query.length > 160)) invalid('Expected query to be a string of at most 160 characters.');
  if (tool === 'neural-map.search' || tool === 'memory.search') {
    if (!input.query?.trim()) invalid('Expected a non-empty memory search query.');
    if (input.limit !== undefined && (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 25)) invalid('Expected limit to be an integer from 1 to 25.');
  }
  if (tool === 'rooms.create' && (typeof input.name !== 'string' || !input.name.trim() || input.name.length > 200 ||
      (input.description !== undefined && (typeof input.description !== 'string' || input.description.length > 12_000)) ||
      (input.agentIds !== undefined && (!Array.isArray(input.agentIds) ||
        input.agentIds.some(id => typeof id !== 'string' || !id.trim() || id.length > 160) || new Set(input.agentIds).size !== input.agentIds.length)))) {
    throw new Error('Provide a chat name, optional description, and unique agent IDs.');
  }
  if (['rooms.update'].includes(tool)) {
    const { changes } = input;
    if (!/^[a-f0-9]{64}$/.test(input.revision) || !changes || typeof changes !== 'object' || Array.isArray(changes) ||
        !Object.keys(changes).length || Object.keys(changes).some(key => !['name', 'description', 'agentIds'].includes(key)) ||
        ('name' in changes && (typeof changes.name !== 'string' || !changes.name.trim() || changes.name.length > 200)) ||
        ('description' in changes && (typeof changes.description !== 'string' || changes.description.length > 12_000)) ||
        ('agentIds' in changes && (!Array.isArray(changes.agentIds) ||
          changes.agentIds.some(id => typeof id !== 'string' || !id.trim() || id.length > 160) || new Set(changes.agentIds).size !== changes.agentIds.length))) {
      throw new Error('Provide a current revision and valid chat name, description, or unique agent IDs.');
    }
  }
  if (['rooms.delete', 'rooms.restore'].includes(tool) && !/^[a-f0-9]{64}$/.test(input.revision)) {
    throw new Error('Read the chat again and provide its current revision.');
  }
  if (tool === 'permissions.update' && (!/^[a-f0-9]{64}$/.test(input.revision) || !Array.isArray(input.capabilities) ||
      input.capabilities.some(item => typeof item !== 'string' || !item.trim() || item.length > 160) ||
      new Set(input.capabilities).size !== input.capabilities.length)) {
    throw new Error('Provide the current permission revision and a list of unique capability IDs.');
  }
  if (tool === 'agents.access' && (('changes' in input) !== ('revision' in input) ||
      ('changes' in input && (!/^[a-f0-9]{64}$/.test(input.revision) || !input.changes || typeof input.changes !== 'object' || Array.isArray(input.changes) ||
      !Object.keys(input.changes).length || Object.keys(input.changes).some(key => !['capabilities', 'workspaceFiles', 'projectReadFolder', 'shareWorkspaceWithModelProvider', 'selfManagementEnabled'].includes(key)) ||
      ('capabilities' in input.changes && (!Array.isArray(input.changes.capabilities) ||
        input.changes.capabilities.some(item => typeof item !== 'string' || !item.trim() || item.length > 160) ||
        new Set(input.changes.capabilities).size !== input.changes.capabilities.length)) ||
      ('workspaceFiles' in input.changes && !Array.isArray(input.changes.workspaceFiles)) ||
      ('projectReadFolder' in input.changes && typeof input.changes.projectReadFolder !== 'string') ||
      ('shareWorkspaceWithModelProvider' in input.changes && typeof input.changes.shareWorkspaceWithModelProvider !== 'boolean') ||
      ('selfManagementEnabled' in input.changes && typeof input.changes.selfManagementEnabled !== 'boolean'))))) {
    throw new Error('Provide a current access revision with valid changes, or neither to read the current access.');
  }
  if (tool === 'admin.tasks-run' && (typeof input.task !== 'string' || !input.task.trim() || input.task.length > 80)) {
    throw new Error('Choose one owner-configured Admin task.');
  }
  if (tool.startsWith('browser.') && tool !== 'browser.sessions') {
    const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
    let url;
    if (tool === 'browser.open' && typeof input.url === 'string' && input.url.length <= 4096) {
      try { url = new URL(input.url); } catch { /* the action validator reports an invalid address */ }
    }
    if (typeof input.device !== 'string' || !uuid.test(input.device)
      || ('tabId' in input && (typeof input.tabId !== 'string' || !uuid.test(input.tabId)))
      || (tool === 'browser.open' && (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password))
      || (tool === 'browser.click' && (typeof input.snapshot !== 'string' || !uuid.test(input.snapshot)
        || !Number.isSafeInteger(input.ref) || input.ref < 1 || input.ref > 14))) {
      throw new Error('Provide a current browser session and valid browser action arguments.');
    }
  }
  const taskKind = tool === 'tasks.create' ? input.task?.kind || 'automation'
    : ['tasks.update', 'tasks.cancel'].includes(tool) ? state?.tasks?.find(task => task.id === input.taskId)?.kind : null;
  const capability = taskKind === 'automation' ? 'schedule' : definition.capability;
  return { ...definition, capability, server: { name: 'HexiGrid' }, tool: { name: tool },
    scope: createHash('sha256').update(JSON.stringify(['workbench-v1', tool, input])).digest('hex') };
}

const profileFields = ['name', 'personality', 'specialties', 'instructions', 'rules', 'avatar', 'color', 'tags', 'avatarImage', 'appearanceDescription'];
export const workbenchProfileFields = profileFields.join(', ');
function profileView(agent) {
  const fields = Object.fromEntries(profileFields.filter(key => key !== 'avatarImage').map(key =>
    [key, agent[key] ?? (['specialties', 'tags'].includes(key) ? [] : '')]));
  const image = agent.avatarImage || '';
  return { id: agent.id, ...fields, hasProfileImage: Boolean(image), revision: revision([fields, image]) };
}

function profilePatch(value, creating) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).length ||
      Object.keys(value).some(key => !profileFields.includes(key))) throw new Error('Profile fields: ' + workbenchProfileFields);
  const patch = {};
  for (const [field, raw] of Object.entries(value)) {
    if (field === 'specialties') patch[field] = normalizeAgentSpecialties(raw);
    else if (field === 'appearanceDescription') {
      if (typeof raw !== 'string') throw new Error('Appearance description must be text.');
      patch[field] = cleanAppearanceDescription(raw);
    }
    else if (field === 'avatarImage') {
      const image = cleanImageData(raw);
      if (raw !== '' && !image) throw new Error('Use a PNG, JPEG, WebP or GIF image data URL up to 1.6 million characters. Use an empty string to remove the photo.');
      patch.avatarImage = image;
    }
    else if (field === 'tags') {
      if (!Array.isArray(raw) || raw.length > 12 || raw.some(tag => typeof tag !== 'string' || tag.length > 30)) throw new Error('Use up to 12 text tags of 30 characters each.');
      patch.tags = raw.map(tag => tag.trim()).filter(Boolean);
    }
    else if (field === 'color') {
      if (typeof raw !== 'string' || !/^#[a-f0-9]{6}$/i.test(raw)) throw new Error('Use a six-digit hex color.');
      patch.color = raw;
    }
    else {
      if (typeof raw !== 'string' || raw.length > 12000) throw new Error('Invalid profile text.');
      patch[field] = raw.trim();
    }
  }
  if ((creating || 'name' in patch) && !patch.name) throw new Error('A profile name is required.');
  return patch;
}

export function runWorkbench(state, actor, action, author, beforeWrite, buildProfile, dimensionStore, assertCurrent, desktop, workspace) {
  const { tool, input = {} } = action;
  workbenchTarget(action);
  if (!actor || !state.agents.includes(actor)) throw new Error('The acting profile is unavailable.');
  assertAgentActivity(actor);
  const terms = input.query?.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  const matches = (...fields) => {
    const text = fields.join(' ').toLowerCase();
    return terms.every(term => text.includes(term));
  };
  const page = (rows, select) => {
    const start = input.offset ?? 0;
    return { items: rows.slice(start, start + 20).map(select), nextOffset: start + 20 < rows.length ? start + 20 : null };
  };
  if (tool === 'interface.pages') return navigationGroups;
  if (tool === 'diagnostics.health') {
    assertCurrent?.();
    if (!workspace?.healthDiagnostics) throw new Error('Local diagnostics are unavailable.');
    return workspace.healthDiagnostics(actor);
  }
  if (tool.startsWith('device.')) return desktop.run(tool, input, assertCurrent);
  if (tool.startsWith('browser.')) {
    if (!action.roomId || !workspace?.browserAction) throw new Error('Use the browser from the chat you are working in.');
    return workspace.browserAction(actor, action.roomId, tool, input, assertCurrent);
  }
  if (tool.startsWith('admin.tasks-')) {
    if (typeof workspace?.adminTask !== 'function') throw Object.assign(new Error('Host Admin tasks are unavailable.'), { status: 503 });
    return workspace.adminTask(actor, tool === 'admin.tasks-run' ? 'run' : 'list', input, assertCurrent);
  }
  if (tool === 'skills.starters') {
    return page(globalThis.HexiGridAgentRuntimeContext.starterSkills.filter(skill =>
      matches(skill.name, skill.whenToUse, skill.procedure)), skill => ({ ...skill }));
  }
  // Use the same synced-project boundary as the dedicated signed Dimensions route.
  const dimensionScope = { agentId: actor.id };
  if (tool === 'dimensions.search') {
    return dimensionStore.shelf(dimensionScope).then(projects => {
      assertCurrent?.();
      return page(projects.filter(item => matches(item.project, item.title))
        .sort((a, b) => a.project.localeCompare(b.project)), ({ project, title, landing, files }) =>
        ({ project, title: title || project.split('/').at(-1), landing, files,
          synced: project.startsWith(LINKED_DIMENSIONS_ROOT + '/'), marker: '[[dimension:' + project + ']]' }));
    });
  }
  if (tool === 'dimensions.list') return dimensionStore.list(input.project || '', dimensionScope);
  if (tool === 'dimensions.read') return dimensionStore.read(input.project, input.file, dimensionScope, input);
  if (tool === 'dimensions.screenshot') {
    if (!workspace?.dimensionScreenshot) throw new Error('The Dimension renderer is unavailable on this host.');
    return workspace.dimensionScreenshot(actor, input, assertCurrent).then(frame => {
      if (author.startsWith('agent-link:')) return frame;
      const { data, ...metadata } = frame;
      return { ...metadata, note: 'Rendered locally. This text-only tool response cannot show the image for visual review.' };
    });
  }
  if (tool === 'dimensions.create' || tool === 'dimensions.update') {
    return dimensionStore.write(input.project, input.file, { ...input, createOnly: tool === 'dimensions.create' }, assertCurrent, dimensionScope);
  }
  if (tool === 'agents.list') return page(state.agents.filter(item => matches(item.name, item.specialties)),
    ({ id, name, status, specialties }) => ({ id, name, status, specialties: specialties || [] }));
  if (tool === 'ilands.passport-draft') {
    if (!workspace?.prepareIlandsPassport) throw new Error('iLands Passport drafts are unavailable here.');
    return workspace.prepareIlandsPassport(actor, input, assertCurrent);
  }
  if (tool === 'goal.read') {
    const goal = state.settings.activeGoal;
    return goal?.title ? { title: goal.title, status: goal.status } : { status: 'idle' };
  }
  if (tool === 'goal.inspect' || tool === 'goal.update') {
    const view = () => {
      const goal = state.settings.activeGoal;
      return goal?.title ? { id: workspaceGoalId(goal), title: goal.title, status: goal.status,
        description: goal.description || '', updatedAt: goal.updatedAt || null } : { status: 'idle' };
    };
    if (tool === 'goal.update') {
      assertCurrent();
      const current = view();
      checkEdit(input, current, ['title', 'description', 'status']);
      const { title = current.title, description, status } = input.changes;
      if (typeof title !== 'string' || !title.trim() || title.length > 240 ||
          (status !== undefined && !['active','paused','complete'].includes(status)) ||
          (description !== undefined && (typeof description !== 'string' || description.length > 4000))) {
        throw new Error('Provide a goal title and an optional description and status (active, paused or complete).');
      }
      setWorkspaceGoal(state.settings, { title, description, status }, new Date().toISOString());
    }
    const result = view();
    return { ...result, revision: revision(result) };
  }
  if (tool === 'neural-map.types.read') {
    const current = currentNeuralMapTypes(state.settings);
    const coreIds = new Set(CORE_NEURAL_MAP_TYPES.map(type => type.id));
    return { revision:current.revision, types:[
      ...CORE_NEURAL_MAP_TYPES.map(type => current.types.find(item => item.id === type.id) || { ...type, archived:false }),
      ...current.types.filter(type => !coreIds.has(type.id))
    ], builtinTypes:[...coreIds] };
  }
  if (tool === 'neural-map.types.update') {
    const next = nextNeuralMapTypes(state.settings, input.revision, input.types);
    assertCurrent?.();
    state.settings.neuralMapTypes = next;
    return next;
  }
  if (tool === 'neural-map.memory.list' || tool === 'neural-map.search' || tool === 'memory.search') {
    if (typeof workspace?.listMapMemory !== 'function') throw Object.assign(new Error('Agent memory is unavailable.'), { status:503 });
    return workspace.listMapMemory(actor, input, assertCurrent);
  }
  if (tool === 'neural-map.memory.create') {
    if (typeof workspace?.createMapMemory !== 'function') throw Object.assign(new Error('Agent memory is unavailable.'), { status:503 });
    return workspace.createMapMemory(actor, input, author, assertCurrent);
  }
  if (tool === 'settings.read' || tool === 'settings.update') {
    const view = () => {
      const { activeGoal, communicationGuide, model, assistantModel, modelPolicy, approvalPolicy } = state.settings;
      const room = action.roomId && state.rooms?.find(item => item.id === action.roomId && !item.archived && item.agentIds?.includes(actor.id));
      return { activeGoal, communicationGuide, model, assistantModel, modelPolicy, approvalPolicy,
        effectiveApprovalPolicy: chatApprovalPolicy(room, agentApprovalPolicy(actor, approvalPolicy)),
        approvalSource: room?.approvalPolicy ? 'chat' : actor.approvalPolicy ? 'agent' : 'workspace',
        workMode: room ? chatWorkMode(room) : null };
    };
    if (tool === 'settings.update') {
      const { changes } = input;
      checkEdit(input, view(), ['activeGoal', 'communicationGuide', 'model', 'assistantModel']);
      if (['activeGoal', 'communicationGuide'].some(key => key in changes &&
          (!changes[key] || typeof changes[key] !== 'object' || Array.isArray(changes[key])))) throw new Error('Use a goal or communication settings object.');
      if (changes.activeGoal && (typeof changes.activeGoal.title !== 'string' ||
          (changes.activeGoal.status !== undefined && !['active','paused','complete'].includes(changes.activeGoal.status)))) throw new Error('Provide a goal title and an optional valid status.');
      assertCurrent();
      const timestamp = new Date().toISOString();
      for (const key of ['model','assistantModel']) if (key in changes &&
          (typeof changes[key] !== 'string' || !workspace.allowedModel(changes[key]))) throw new Error('Choose a connected model allowed by the workspace model policy.');
      for (const key of ['model','assistantModel']) if (key in changes) state.settings[key] = changes[key];
      if (changes.activeGoal) setWorkspaceGoal(state.settings, changes.activeGoal, timestamp);
      if (changes.communicationGuide) setWorkspaceCommunication(state.settings, changes.communicationGuide, timestamp);
    }
    const result = view();
    return { ...result, revision: revision(result) };
  }
  if (tool === 'agents.create') {
    const draft = profilePatch(input.profile, true);
    const profile = buildProfile(draft);
    assertCurrent?.();
    state.agents.push(profile);
    return profileView(profile);
  }
  if (tool === 'agents.read' || tool === 'agents.update') {
    const profile = state.agents.find(item => item.id === input.agentId);
    if (!profile) throw new Error('Agent profile unavailable.');
    if (tool === 'agents.update') {
      assertAgentActivity(profile);
      if (profileView(profile).revision !== input.revision) throw Object.assign(new Error('The profile changed. Read it again before editing.'), { status: 409 });
      const patch = profilePatch(input.profile, false);
      assertCurrent?.();
      Object.assign(profile, patch, { updatedAt: new Date().toISOString() });
    }
    return profileView(profile);
  }
  if (tool === 'permissions.read' || tool === 'permissions.update') {
    const view = () => {
      const grantedCapabilities = Array.isArray(actor.grantedCapabilities) ? [...actor.grantedCapabilities] : [];
      const activeCapabilities = Array.isArray(actor.activeCapabilities) ? [...actor.activeCapabilities] : [];
      const result = { agentId: actor.id, selfManagementEnabled: actor.selfManagementEnabled === true,
        grantedCapabilities, activeCapabilities };
      return { ...result, revision: revision(result) };
    };
    if (actor.selfManagementEnabled !== true) throw Object.assign(new Error('The owner has not enabled permission self-management for this profile.'), { status: 403 });
    if (tool === 'permissions.update') {
      const current = view();
      if (current.revision !== input.revision) throw Object.assign(new Error('The permissions changed. Read them again before editing.'), { status: 409 });
      const denied = input.capabilities.find(capability => !current.grantedCapabilities.includes(capability));
      if (denied) throw Object.assign(new Error(`Cannot enable ${denied}: it is outside the owner-granted permission ceiling.`), { status: 403 });
      if (typeof workspace?.updateProfileCapabilities !== 'function') throw Object.assign(new Error('Profile permission self-management is unavailable.'), { status: 503 });
      assertCurrent?.();
      return Promise.resolve(workspace.updateProfileCapabilities(actor, input.capabilities, assertCurrent)).then(() => {
        assertCurrent?.();
        return view();
      });
    }
    return view();
  }
  if (tool === 'agents.access') {
    const target = state.agents.find(item => item.id === input.agentId);
    if (!target) throw new Error('Agent profile unavailable.');
    assertAgentActivity(target);
    const view = () => {
      const grantedCapabilities = Array.isArray(target.grantedCapabilities) ? [...target.grantedCapabilities] : [];
      const activeCapabilities = Array.isArray(target.activeCapabilities) ? [...target.activeCapabilities] : [];
      const result = { agentId: target.id, selfManagementEnabled: target.selfManagementEnabled === true,
        grantedCapabilities, activeCapabilities,
        workspaceFiles: Array.isArray(target.workspaceFiles) ? [...target.workspaceFiles] : [],
        projectReadFolder: typeof target.projectReadFolder === 'string' ? target.projectReadFolder : '',
        shareWorkspaceWithModelProvider: target.shareWorkspaceWithModelProvider === true };
      return { ...result, revision: revision(result) };
    };
    const current = view();
    if (!('changes' in input)) return current;
    if (current.revision !== input.revision) throw Object.assign(new Error('The access settings changed. Read them again before editing.'), { status: 409 });
    const { changes } = input;
    let nextCapabilities = null;
    if ('capabilities' in changes) {
      const unknown = changes.capabilities.find(item => !AGENT_LINK_CAPABILITIES.includes(item));
      if (unknown) throw Object.assign(new Error(`Unsupported capability: ${unknown}.`), { status: 400 });
      if (changes.capabilities.includes('windows-admin-tasks')) throw Object.assign(new Error('Admin tasks can only be granted by the owner.'), { status: 403 });
      nextCapabilities = [...new Set(changes.capabilities)];
      if (nextCapabilities.includes('desktop-control') && !nextCapabilities.includes('desktop-view')) throw Object.assign(new Error('Desktop control requires desktop view.'), { status: 400 });
    }
    let nextWorkspaceFiles = null;
    if ('workspaceFiles' in changes) nextWorkspaceFiles = normalizeAgentWorkspaceFiles(changes.workspaceFiles);
    let nextProjectReadFolder = null;
    if ('projectReadFolder' in changes) {
      const raw = changes.projectReadFolder.trim();
      if (!raw) nextProjectReadFolder = '';
      else {
        if (!path.isAbsolute(raw) || raw.startsWith('\\\\')) throw Object.assign(new Error('Choose a local project folder by its full path.'), { status: 400 });
        let folder = '';
        try { folder = realpathSync(raw); } catch { folder = ''; }
        let stat = null;
        try { stat = folder ? statSync(folder) : null; } catch { stat = null; }
        if (!folder || folder === path.parse(folder).root || folder.startsWith('\\\\') || !stat?.isDirectory()) throw Object.assign(new Error('Choose an existing local project folder inside a drive.'), { status: 400 });
        nextProjectReadFolder = folder;
      }
    }
    const nextSelfManagement = 'selfManagementEnabled' in changes ? changes.selfManagementEnabled : target.selfManagementEnabled === true;
    assertCurrent?.();
    if (nextCapabilities !== null) {
      target.grantedCapabilities = [...nextCapabilities];
      target.activeCapabilities = nextCapabilities.filter(item =>
        !current.grantedCapabilities.includes(item) || current.activeCapabilities.includes(item));
    }
    if (nextWorkspaceFiles !== null) target.workspaceFiles = nextWorkspaceFiles;
    if (nextProjectReadFolder !== null) target.projectReadFolder = nextProjectReadFolder;
    if ('shareWorkspaceWithModelProvider' in changes) target.shareWorkspaceWithModelProvider = changes.shareWorkspaceWithModelProvider;
    if ('selfManagementEnabled' in changes) target.selfManagementEnabled = changes.selfManagementEnabled;
    if (nextCapabilities !== null) {
      for (const link of state.agentLinks || []) {
        if (link.agentId !== target.id || link.status !== 'connected') continue;
        updateAgentLinkCapabilities(link, nextCapabilities, { selfManagementEnabled: nextSelfManagement });
        link.capabilities = link.capabilities.filter(item => target.activeCapabilities.includes(item));
      }
    } else if ('selfManagementEnabled' in changes) {
      for (const link of state.agentLinks || []) {
        if (link.agentId === target.id && link.status === 'connected') link.selfManagementEnabled = link.purpose !== PROFILE_RETURN_PURPOSE && nextSelfManagement;
      }
    }
    target.updatedAt = new Date().toISOString();
    return view();
  }
  if (tool === 'rooms.list' || tool === 'rooms.workspace-list') {
    const { rooms, summary } = roomDirectory(state, actor, action, workspace);
    return page(rooms.filter(room => matches(room.name, room.id)), summary);
  }
  if (tool === 'rooms.create') {
    const agentIds = input.agentIds === undefined ? [actor.id] : [...input.agentIds];
    if (!agentIds.length) throw new Error('Add at least one agent to the chat.');
    const participants = agentIds.map(agentId => state.agents.find(item => item.id === agentId));
    if (participants.some(item => !item)) throw Object.assign(new Error('One or more selected agent profiles are unavailable.'), { status: 404 });
    participants.forEach(assertAgentActivity);
    assertCurrent?.();
    const room = { id: `room-${randomUUID()}`, name: input.name.trim(), description: input.description?.trim() || '',
      agentIds, messages: [], createdAt: new Date().toISOString(), workMode: 'converse' };
    (state.rooms ??= []).push(room);
    workspace?.roomsChanged?.();
    return roomDirectory(state, actor, action, workspace).result(room);
  }
  if (['rooms.read', 'rooms.workspace-read', 'rooms.update', 'rooms.delete', 'rooms.restore'].includes(tool)) {
    const directory = roomDirectory(state, actor, action, workspace);
    const room = directory.rooms.find(item => item.id === input.roomId);
    if (!room) throw Object.assign(new Error('Chat unavailable for this agent.'), { status: 404 });
    const updateRoom = changes => {
      if (typeof workspace?.updateRoom !== 'function') throw Object.assign(new Error('Chat lifecycle management is unavailable.'), { status: 503 });
      return Promise.resolve(workspace.updateRoom(room, changes, assertCurrent, actor, author)).then(() => {
        assertCurrent?.();
        return roomDirectory(state, actor, action, workspace).result(room);
      });
    };
    if (tool === 'rooms.update') {
      checkEdit(input, roomVersion(room), ['name', 'description', 'agentIds']);
      const changes = {};
      if ('name' in input.changes) changes.name = input.changes.name.trim();
      if ('description' in input.changes) changes.description = input.changes.description.trim();
      if ('agentIds' in input.changes) {
        const participants = input.changes.agentIds.map(agentId => state.agents.find(item => item.id === agentId));
        if (participants.some(item => !item)) throw Object.assign(new Error('One or more selected agent profiles are unavailable.'), { status: 404 });
        participants.forEach(assertAgentActivity);
        changes.agentIds = [...input.changes.agentIds];
      }
      return updateRoom(changes);
    }
    if (tool === 'rooms.delete' || tool === 'rooms.restore') {
      const archived = tool === 'rooms.delete';
      const current = directory.result(room);
      if (input.revision !== current.revision) throw Object.assign(new Error('The chat changed. Read it again before archiving or restoring.'), { status: 409 });
      if (current.archived === archived) return current;
      if (archived && current.archiveBlockedBy) throw Object.assign(new Error('Archive blocked by ' + current.archiveBlockedBy + '. Read the chat again when finished.'), { status: 409 });
      return updateRoom({ archived });
    }
    const messages = (room.messages || []).filter(conversationMessage).reverse();
    return { ...directory.result(room), ...page(messages, message => ({
      id: message.id, role: message.role, agentId: message.agentId || null,
      createdAt: message.createdAt, content: String(message.content || '').slice(0, 2000)
    })) };
  }
  if (tool === 'tasks.create') {
    if (!input.task || typeof input.task !== 'object' || Array.isArray(input.task)) throw new Error('Provide task details.');
    if (typeof workspace?.createTask !== 'function') throw Object.assign(new Error('Task creation is unavailable.'), { status: 503 });
    assertCurrent?.();
    // Only a chat scheduling its own agent can request activation during creation.
    const { startOnSave, ...draft } = input.task;
    delete draft.approved;
    if (action.roomId && (draft.kind ?? 'automation') === 'automation') {
      draft.agentId ??= actor.id;
      if (draft.agentId === actor.id) draft.deliveryRoomId ??= action.roomId;
      if (draft.deliveryRoomId && draft.deliveryRoomId !== action.roomId) throw new Error('Choose the originating chat for delivery.');
      if (draft.agentId === actor.id && draft.deliveryRoomId === action.roomId &&
          (draft.triggerMode ?? 'schedule') === 'schedule') {
        if (draft.dailyTime && draft.intervalSeconds === undefined) draft.intervalSeconds = 86400;
        if (draft.intervalSeconds > 0 && draft.maxRuns === undefined) draft.maxRuns = 0;
        if ((draft.runAt || draft.intervalSeconds > 0) && draft.status !== 'paused' &&
            (startOnSave === undefined || startOnSave === true)) draft.startOnSave = true;
      }
    }
    if (action.roomId && draft.kind === 'assignment') {
      if (draft.originRoomId && draft.originRoomId !== action.roomId) throw new Error('Use the originating chat for this assignment.');
      draft.originRoomId = action.roomId;
    }
    return Promise.resolve(workspace.createTask(draft, actor, author, assertCurrent, action.roomId)).then(task => {
      const result = taskView(task);
      return { ...result, revision: revision(result) };
    });
  }
  if (tool === 'tasks.list' || tool === 'tasks.workspace-list') return page(state.tasks.filter(task =>
    tool === 'tasks.workspace-list' || task.agentId === actor.id), ({ id, name, status, agentId }) => ({ id, name, status, agentId }));
  if (['tasks.read', 'tasks.workspace-read', 'tasks.update', 'tasks.cancel'].includes(tool)) {
    const task = state.tasks.find(item => item.id === input.taskId && (tool !== 'tasks.read' || item.agentId === actor.id));
    if (!task) throw new Error('Task unavailable for this agent.');
    const view = () => taskView(task);
    if (tool === 'tasks.cancel') {
      const authorize = () => {
        assertCurrent();
        if (input.revision !== revision(view())) throw Object.assign(new Error('Task changed. Read it again before cancelling.'), { status: 409 });
      };
      authorize();
      return workspace.cancelTask(task, actor, author, authorize).then(() => {
        const result = view();
        return { ...result, revision: revision(result) };
      });
    }
    if (tool === 'tasks.update') {
      if (action.roomId && input.changes?.deliveryRoomId && input.changes.deliveryRoomId !== action.roomId) throw new Error('Choose the originating chat for delivery.');
      checkEdit(input, view(), taskEditFields);
      if (['name', 'prompt'].some(key => key in input.changes && (typeof input.changes[key] !== 'string' || !input.changes[key].trim())) ||
          ('status' in input.changes && !['paused', 'running'].includes(input.changes.status))) throw new Error('Provide a name or instructions, or start or pause an automation.');
      return workspace.updateTask(task, input.changes, actor, author, () => {
        assertCurrent();
        checkEdit(input, view(), taskEditFields);
      }).then(() => {
        const result = view();
        return { ...result, revision: revision(result) };
      });
    }
    const result = view();
    if (tool === 'tasks.read') {
      // Personal workbench reads get the outcome, never the hidden check text or a teammate's output.
      delete result.verificationChecks;
      const last = task.lastRunId && state.taskRuns?.find(run => run.id === task.lastRunId &&
        run.taskId === task.id && run.agentId === actor.id && run.kind !== 'review');
      if (last) {
        result.lastRunId = last.id;
        result.outcome = { status: last.status };
        if (last.verification) {
          const { status, passed, total } = last.verification;
          result.outcome.checks = { status, passed, total };
          if (status === 'failed') result.outcome.feedback = taskCheckFeedback(task.verificationChecks, last.output);
          if (last.practicePrevious) {
            const linked = author?.startsWith('agent-link:');
            const connection = linked && state.agentLinks?.find(link => 'agent-link:' + link.id === author &&
              link.status === 'connected' && link.capabilities?.includes('tasks'));
            const comparison = (!linked || connection) && taskPracticeFeedback(state, task, actor, connection);
            if (comparison) result.outcome.comparison = comparison;
          }
        }
        if (task.review?.sourceRunId === last.id) result.outcome.review = task.review.verdict;
      }
      return { ...result, revision: revision(view()) };
    }
    return { ...result, revision: revision(result) };
  }
  const agent = tool === 'skills.list' && !Object.hasOwn(input, 'agentId')
    ? actor : state.agents.find(item => item.id === input.agentId);
  if (!agent) throw new Error('Unknown agentId. Choose a profile from agents.list.');
  if (!agent.continuityLineage?.id) throw new Error('Agent lineage unavailable.');
  assertAgentActivity(agent);
  const lineageId = agent.continuityLineage.id;
  const skills = (state.agentSkills || []).filter(skill => skill.agentId === agent.id && skill.lineageId === lineageId);
  if (tool === 'skills.list' || tool === 'skills.retired') return page(skills.map(currentAgentSkill).filter(skill =>
    skill.status === (tool === 'skills.retired' ? 'retired' : 'active') && matches(skill.name, skill.whenToUse)),
    ({ id, name, revision, status, verification, whenToUse }) =>
      ({ id, name, revision, status, verification, whenToUse: whenToUse.slice(0, 180) }));
  const record = skills.find(item => item.id === input.skillId);
  if (tool !== 'skills.create' && !record) throw new Error('Skill unavailable in this lineage.');
  if (tool === 'skills.read') return currentAgentSkill(record);
  if (tool === 'skills.history') return pageAgentSkillRevisions(record, { beforeRevision: input.beforeRevision });
  if (tool === 'skills.restore' && currentAgentSkill(record).status !== 'retired') throw new Error('Only retired skills can be restored.');
  if (tool === 'skills.revise' && currentAgentSkill(record).status !== 'active') throw new Error('Restore the retired skill before revising it.');
  const scope = { agentId: agent.id, lineageId, by: author, why: input.why, at: new Date().toISOString(), expectedRevision: input.expectedRevision };
  const updated = record ? reviseAgentSkill(record, tool === 'skills.restore' ? { status: 'active' } : input.changes, scope) : createAgentSkill(input.skill, scope);
  const next = currentAgentSkill(updated);
  if (next.status === 'active' && skills.some(other => {
    if (other === record) return false;
    const current = currentAgentSkill(other);
    return current.status === 'active' && current.name.toLowerCase() === next.name.toLowerCase();
  })) throw new Error('An active skill already uses that name.');
  beforeWrite?.();
  if (record) state.agentSkills[state.agentSkills.indexOf(record)] = updated;
  else (state.agentSkills ??= []).push(updated);
  return next;
}

function checkEdit({ revision: expected, changes }, current, fields) {
  if (!changes || typeof changes !== 'object' || Array.isArray(changes) || !Object.keys(changes).length ||
      Object.keys(changes).some(field => !fields.includes(field))) throw new Error('Editable fields: ' + fields.join(', '));
  if (expected !== revision(current)) throw Object.assign(new Error('This record changed. Read it again before editing.'), { status: 409 });
}
