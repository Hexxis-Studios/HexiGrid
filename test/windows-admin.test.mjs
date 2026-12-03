import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWindowsAdmin, WINDOWS_ADMIN_CAPABILITY } from '../lib/windows-admin.mjs';
import { setOwnerAgentTrust } from '../lib/owner-agent-access.mjs';

test('Admin exposes only registered owner-allowlisted tasks and checks authorization before dispatch', async () => {
  const calls = [];
  const admin = createWindowsAdmin({
    platform: 'win32', systemRoot: 'C:\\Windows',
    taskNames: 'Owned QA Task, Missing Scheduled Task, ..\\Other',
    execute: async (program, args, options) => {
      calls.push({ program, args, operation: options.env.HEXIGRID_ADMIN_TASK_OPERATION, name: options.env.HEXIGRID_ADMIN_TASK_NAME });
      return { stdout: options.env.HEXIGRID_ADMIN_TASK_OPERATION === 'list'
        ? '["Owned QA Task","Unapproved Task"]' : '{"instanceId":"synthetic-instance"}' };
    }
  });
  assert.deepEqual(await admin.status(), { supported: true, tasks: ['Owned QA Task'] });
  await assert.rejects(admin.start('Unapproved Task', () => assert.fail('unauthorized task')), { status: 403 });
  await assert.rejects(admin.start('Owned QA Task', () => { throw Error('revoked'); }), /revoked/);
  assert.equal(calls.length, 1);
  const started = await admin.start('Owned QA Task', () => {});
  assert.deepEqual(started, { task: 'Owned QA Task', instanceId: 'synthetic-instance', status: 'submitted' });
  assert.equal(calls[1].operation, 'run');
  assert.equal(calls[1].name, 'Owned QA Task');
  assert.ok(calls[1].args.every(value => !value.includes('Owned QA Task')));
});

test('legacy owner trust metadata grants neither host access nor Windows Admin', () => {
  const connection = { trustLevel: 'scoped', capabilities: ['messages'] };
  setOwnerAgentTrust(connection, 'owner');
  assert.deepEqual(connection.capabilities, ['messages']);
  assert.ok(!connection.capabilities.includes(WINDOWS_ADMIN_CAPABILITY));
  assert.ok(!Object.hasOwn(connection, 'ownerGrantedCapabilities'));
});
