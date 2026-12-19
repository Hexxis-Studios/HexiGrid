import test from 'node:test';
import assert from 'node:assert/strict';
import { workbenchTarget } from '../lib/agent-workbench.mjs';
import { linkedWorkbenchAuthority } from '../lib/linked-workbench-authority.mjs';

test('a signed action follows live grants but stays bound to the original Link and profile', () => {
  const profile = { id: 'a' };
  const connection = { id: 'link', agentId: profile.id, status: 'connected', tokenHash: 'initial', capabilities: ['workbench-read'] };
  const state = { agentLinks: [connection], agents: [profile] };
  const body = { tool: 'tasks.list', input: {} };
  const check = linkedWorkbenchAuthority({ state, connection, profile, body, target: workbenchTarget(body, state),
    findAgent: id => state.agents.find(agent => agent.id === id) });
  check();
  connection.tokenHash = 'changed';
  assert.throws(check, { status: 403 });
  connection.tokenHash = 'initial';
  connection.capabilities.pop();
  assert.throws(check, { status: 403 });
  connection.capabilities.push('workbench-read');
  profile.continuityLineage = { activityState: 'suspended' };
  assert.throws(check, { code: 'CONTINUITY_SUSPENDED' });
  delete profile.continuityLineage;
  check();
  body.input.offset = 1;
  assert.throws(check, { status: 409 });
  delete body.input.offset;
  state.agents[0] = { ...profile };
  assert.throws(check, { status: 403 });
});
