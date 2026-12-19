import { AGENT_LINK_CAPABILITIES, PROFILE_RETURN_PURPOSE, agentLinkPermissionPolicy,
  publicAgentLink, queueAgentLinkEvent, toggleOwnerAgentLinkCapabilities, updateAgentLinkCapabilities } from './agent-link.mjs';
import { WINDOWS_ADMIN_CAPABILITY } from './windows-admin.mjs';
import { updateDesktopBridgeSession } from './desktop-bridge.mjs';
import { stopDesktopMediaKind } from './desktop-media.mjs';
import { clearBrowserDesktopFrame } from './desktop-screen.mjs';
import { endVoiceCall } from './voice-call.mjs';

// Both owner revocations and agent pauses must release the same resources.
async function revokeAccess({ stopHarnessJobsForLink, vmRuntime, avatarPresence, onRequestPresence }, state, link, change, reason) {
  if (change.removed.includes('desktop-view')) state.settings.desktopBridge = updateDesktopBridgeSession(state.settings.desktopBridge, link.id, { viewGranted: false, controlGranted: false, textGranted: false, agentControlActive: false });
  else if (change.removed.includes('desktop-control')) state.settings.desktopBridge = updateDesktopBridgeSession(state.settings.desktopBridge, link.id, { controlGranted: false, textGranted: false, agentControlActive: false });
  else if (change.removed.includes('desktop-type')) state.settings.desktopBridge = updateDesktopBridgeSession(state.settings.desktopBridge, link.id, { textGranted: false });
  if (change.removed.includes('harness-jobs')) stopHarnessJobsForLink(link.id, reason);
  if (change.removed.includes('virtual-computer-manage')) await vmRuntime.stopManagedByLink(link.id).catch(() => {});
  if (change.removed.includes('desktop-view')) await clearBrowserDesktopFrame();
  const mediaKinds = { 'camera-view': 'camera', 'microphone-listen': 'microphone', 'speaker-output': 'speaker' };
  for (const capability of change.removed) if (mediaKinds[capability]) await stopDesktopMediaKind(mediaKinds[capability], 'capability-revoked', link.id);
  if (change.removed.some(capability => ['microphone-listen', 'speaker-output'].includes(capability))) {
    endVoiceCall(link.id, 'capability-revoked');
    avatarPresence.hide('capability-revoked');
    onRequestPresence.deactivate('capability-revoked');
  }
}

export async function updateProfileCapabilities(ctx, actor, requested, assertCurrent) {
  const { getState, windowsAdmin, connectorPolicy, now, addReceipt, saveState } = ctx;
  const state = getState();
  if (!state.agents.includes(actor)) throw Object.assign(new Error('The acting profile is no longer available.'), { status: 403 });
  if (actor.selfManagementEnabled !== true) throw Object.assign(new Error('The owner has not enabled permission self-management for this profile.'), { status: 403 });
  if (!Array.isArray(requested) || requested.length > AGENT_LINK_CAPABILITIES.length ||
      requested.some(value => typeof value !== 'string' || !AGENT_LINK_CAPABILITIES.includes(value)) ||
      new Set(requested).size !== requested.length) throw Object.assign(new Error('Choose unique supported capability IDs.'), { status: 400 });
  const activeLinks = () => state.agentLinks.filter(item => item.agentId === actor.id && item.status === 'connected');
  const links = activeLinks();
  const regularLinks = links.filter(link => link.purpose !== PROFILE_RETURN_PURPOSE);
  const linkCeiling = regularLinks.length
    ? regularLinks.map(link => agentLinkPermissionPolicy(link).grantedCapabilities).reduce((common, list) => common.filter(value => list.includes(value)))
    : [];
  const profileCeiling = Array.isArray(actor.grantedCapabilities) ? actor.grantedCapabilities : linkCeiling;
  const ceiling = regularLinks.length ? profileCeiling.filter(item => linkCeiling.includes(item)) : profileCeiling;
  const denied = requested.find(value => !ceiling.includes(value));
  if (denied) throw Object.assign(new Error(`Cannot enable ${denied}: it is outside the owner-granted permission ceiling.`), { status: 403 });
  if (requested.includes('desktop-control') && !requested.includes('desktop-view')) {
    throw Object.assign(new Error('Mouse and keyboard access also needs screen view.'), { status: 400 });
  }
  if (requested.includes(WINDOWS_ADMIN_CAPABILITY)) {
    const permissions = () => JSON.stringify([actor.grantedCapabilities, actor.activeCapabilities, actor.selfManagementEnabled,
      links.map(link => [link.ownerGrantedCapabilities, link.capabilities, link.selfManagementEnabled])]);
    const before = permissions();
    try { if (!(await windowsAdmin.status()).tasks.length) throw Object.assign(new Error('The Windows host has no configured Admin tasks available.'), { status: 409 }); }
    catch (error) { throw Object.assign(new Error(error.message), { status: error.status || 500 }); }
    const current = activeLinks();
    if (state !== getState() || !state.agents.includes(actor) || before !== permissions() ||
        current.length !== links.length || links.some(link => !current.includes(link))) {
      throw Object.assign(new Error('Permissions changed while checking this device. Read current permissions and try again.'), { status: 409 });
    }
  }
  const deniedPolicy = connectorPolicy('self_modify', 'high', false);
  if (deniedPolicy) throw Object.assign(new Error(deniedPolicy.error), { status: deniedPolicy.denied ? 403 : 409 });
  assertCurrent?.();
  if (regularLinks.some(link => !link.selfManagementEnabled)) {
    throw Object.assign(new Error('Permission self-management is off on a connected Link. Review this agent’s permissions.'), { status: 403 });
  }
  const changedLinks = links.map(link => {
    const previous = [...link.capabilities];
    if (link.purpose === PROFILE_RETURN_PURPOSE) {
      link.capabilities = link.ownerGrantedCapabilities.filter(value => requested.includes(value));
    } else {
      toggleOwnerAgentLinkCapabilities(link, requested);
    }
    const capabilities = [...link.capabilities];
    return { link, change: { previous, capabilities,
      added: capabilities.filter(item => !previous.includes(item)),
      removed: previous.filter(item => !capabilities.includes(item)) } };
  });
  actor.activeCapabilities = [...requested];
  if (!Array.isArray(actor.grantedCapabilities)) actor.grantedCapabilities = [...ceiling];
  actor.updatedAt = now();
  for (const { link, change } of changedLinks) {
    await revokeAccess(ctx, state, link, change, 'The agent paused harness-job access from its profile.');
    queueAgentLinkEvent(link, { type: 'capabilities', text: 'Active permissions for this agent profile changed. Enabled: ' + (change.added.join(', ') || 'none') + '; paused: ' + (change.removed.join(', ') || 'none') + '.' });
  }
  addReceipt({ agentId: actor.id, action: 'agent-profile:active-permissions', capability: 'self_modify', risk: 'high',
    status: 'completed', detail: `${actor.name} changed its active permissions within the owner-granted ceiling across ${changedLinks.length || 1} connection path(s).`, source: 'agent-workbench' });
  await saveState();
  assertCurrent?.();
}

export async function saveProfilePermissions(ctx, req, res, agentId) {
  const { getState, findAgent, json, isHostRequest, authenticatedMemoryOwner, readBody, windowsAdmin,
    now, addReceipt, addActivity, revokeInactiveRoomApprovals, saveState, roomEvents, publicAgent } = ctx;
  const state = getState();
  const agent = findAgent(agentId);
  if (!agent) return json(res, 404, { error: 'Agent profile not found.' });
  const owner = isHostRequest(req) && authenticatedMemoryOwner(req);
  if (!owner) return json(res, 403, { error: 'Manage profile permissions from the signed-in host owner session.' });
  const ownerStillCurrent = () => getState() === state && findAgent(agent.id) === agent
    && authenticatedMemoryOwner(req)?.sessionId === owner.sessionId;
  const body = await readBody(req, 16 * 1024);
  if (!ownerStillCurrent()) return json(res, 403, { error: 'The owner session or agent profile changed. Try again.' });
  if (!Array.isArray(body.capabilities) || body.capabilities.length > AGENT_LINK_CAPABILITIES.length ||
      body.capabilities.some(value => typeof value !== 'string' || !AGENT_LINK_CAPABILITIES.includes(value)) ||
      new Set(body.capabilities).size !== body.capabilities.length || typeof body.selfManagementEnabled !== 'boolean') {
    return json(res, 400, { error: 'Provide a unique list of supported agent permissions and a self-management setting.' });
  }
  let connected = state.agentLinks.filter(link => link.agentId === agent.id && link.status === 'connected');
  // The owner configures the permission ceiling. Agent execution still evaluates its active work mode.
  if (body.approved !== true) return json(res, 409, { error: 'Confirm the selected profile permissions.', approvalRequired: true });
  const grantedCapabilities = [...new Set(body.capabilities)];
  if (grantedCapabilities.includes('desktop-control') && !grantedCapabilities.includes('desktop-view')) {
    return json(res, 400, { error: 'Mouse and keyboard access also needs screen view.' });
  }
  const priorProfileCapabilities = Array.isArray(agent.grantedCapabilities)
    ? agent.grantedCapabilities
    : connected[0]?.ownerGrantedCapabilities || connected[0]?.capabilities || [];
  const priorPermissionState = JSON.stringify([agent.grantedCapabilities, agent.selfManagementEnabled]);
  const addingAdmin = grantedCapabilities.includes(WINDOWS_ADMIN_CAPABILITY) && !priorProfileCapabilities.includes(WINDOWS_ADMIN_CAPABILITY);
  if (addingAdmin) {
    try {
      if (!(await windowsAdmin.status()).tasks.length) return json(res, 409, { error: 'The Windows host has no configured Admin tasks available.' });
    } catch (error) { return json(res, error.status || 500, { error: error.message }); }
    if (body.adminWarningAccepted !== true) return json(res, 409, { error: 'Confirm the Admin warning before saving this permission.', approvalRequired: true });
    // The host check is asynchronous. Verify the session and profile are still current.
    if (!ownerStillCurrent()) return json(res, 403, { error: 'The owner session or agent profile changed. Try again.' });
    if (JSON.stringify([agent.grantedCapabilities, agent.selfManagementEnabled]) !== priorPermissionState) return json(res, 409, { error: 'Agent permissions changed while checking this device. Refresh and try again.' });
    connected = state.agentLinks.filter(link => link.agentId === agent.id && link.status === 'connected');
  }
  // Compare the form as it was opened, after any asynchronous Admin check.
  // Active permissions can change independently while the owner is editing.
  const expected = body.expectedPermissions;
  const sameGrants = (a, b) => Array.isArray(a) && a.length === b.length && b.every(value => a.includes(value));
  const priorSelfManagement = agent.selfManagementEnabled ?? connected[0]?.selfManagementEnabled ?? false;
  if (expected !== undefined && (!sameGrants(expected?.grants, priorProfileCapabilities) ||
      expected.selfManagementEnabled !== priorSelfManagement ||
      Object.keys(expected.linkGrants || {}).length !== connected.length ||
      connected.some(link => !sameGrants(expected.linkGrants[link.id], link.ownerGrantedCapabilities || link.capabilities || [])))) {
    return json(res, 409, { error: 'Permissions or paired Links changed. Reopen the profile and review the current permissions before saving.' });
  }
  const managementOnly = priorSelfManagement !== body.selfManagementEnabled && sameGrants(grantedCapabilities, priorProfileCapabilities);
  const currentActive = agent.activeCapabilities ?? connected[0]?.capabilities ?? priorProfileCapabilities;
  const activeCapabilities = managementOnly || expected
    ? grantedCapabilities.filter(value => currentActive.includes(value) || !priorProfileCapabilities.includes(value))
    : [...grantedCapabilities];
  const linkChanges = [];
  try {
    for (const link of connected) {
      if (managementOnly) {
        link.selfManagementEnabled = link.purpose !== PROFILE_RETURN_PURPOSE && body.selfManagementEnabled;
        linkChanges.push({ link, change: { capabilities: link.capabilities, selfManagementEnabled: link.selfManagementEnabled, removed: [] } });
        continue;
      }
      // A narrower secondary invitation isn't permission to copy the entire
      // primary Link onto it when editing a different checkbox.
      const priorLinkGrants = link.ownerGrantedCapabilities || link.capabilities;
      const narrower = expected && connected.filter(item => item.purpose !== PROFILE_RETURN_PURPOSE).length > 1 &&
        link.purpose !== PROFILE_RETURN_PURPOSE && !sameGrants(priorLinkGrants, priorProfileCapabilities);
      const next = narrower ? grantedCapabilities.filter(value => priorLinkGrants.includes(value) ||
        !priorProfileCapabilities.includes(value)) : grantedCapabilities;
      const change = updateAgentLinkCapabilities(link, next, { selfManagementEnabled: narrower && priorSelfManagement === body.selfManagementEnabled
        ? link.selfManagementEnabled : body.selfManagementEnabled, activate: !expected });
      // Restoring a missing Link grant must not resume a profile pause.
      if (expected && change.added.some(value => !activeCapabilities.includes(value))) {
        link.capabilities = change.capabilities = link.capabilities.filter(value => !change.added.includes(value) || activeCapabilities.includes(value));
      }
      linkChanges.push({ link, change });
    }
  } catch (error) { return json(res, error.status || 400, { error: error.message, ...(error.code ? { code: error.code } : {}) }); }
  // Resume the existing model only on an owner edit, never on a network timeout.
  const chatLinks = connected.filter(link => link.purpose !== PROFILE_RETURN_PURPOSE);
  if (!managementOnly && agent.model && chatLinks.some(link => link.resumeProfileModel)) {
    if (chatLinks.some(link => link.capabilities.includes('messages'))) agent.transport = 'agent-link';
    else if (agent.transport === 'agent-link' && !grantedCapabilities.includes('messages')) agent.transport = 'local-opencode';
  }
  agent.grantedCapabilities = grantedCapabilities;
  agent.activeCapabilities = activeCapabilities;
  agent.selfManagementEnabled = body.selfManagementEnabled;
  agent.updatedAt = now();
  for (const { link, change } of linkChanges) {
    queueAgentLinkEvent(link, { type: 'capabilities', text: `The owner updated this profile's capabilities. Active: ${change.capabilities.join(', ') || 'none'}. Permission self-management is ${change.selfManagementEnabled ? 'on' : 'off'}.` });
  }
  for (const { link, change } of linkChanges) {
    await revokeAccess(ctx, state, link, change, 'The owner revoked harness-job access from the agent profile.');
  }
  for (const room of state.rooms) if (room.agentIds.includes(agent.id)) revokeInactiveRoomApprovals(room);
  addReceipt({ agentId: agent.id, action: 'agent-profile:permissions', capability: 'external_write', risk: 'critical',
    status: 'completed', detail: `The owner set ${grantedCapabilities.length} permission grant(s) for ${agent.name} across ${connected.length || 1} connection path(s), and updated its self-management setting.`, source: 'agent-profile' });
  addActivity('security', `Updated permissions for ${agent.name}.`);
  await saveState();
  roomEvents.publish();
  return json(res, 200, { agent: publicAgent(agent), connections: connected.map(publicAgentLink) });
}
