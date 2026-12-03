import test from 'node:test';
import assert from 'node:assert/strict';
import { desktopWorkbench } from '../lib/desktop-workbench.mjs';

test('device actions require the selected active client and current authority through completion', async () => {
  const desktop = desktopWorkbench();
  let ticket, granted = true;
  const detach = desktop.attach('desktop', id => { ticket = id; }, () => true);
  const run = () => desktop.run('device.appearance', { device: 'desktop' }, () => {
    if (!granted) throw new Error('revoked');
  });
  const first = run();
  assert.throws(() => desktop.handle('other', ticket, 'claim', {}));
  assert.equal(desktop.handle('desktop', ticket, 'claim', {}).tool, 'device.appearance');
  assert.throws(() => desktop.handle('desktop', ticket, 'claim', {}));
  desktop.handle('desktop', ticket, 'result', { result: { theme: 'moss-light' } });
  assert.deepEqual(await first, { theme: 'moss-light' });
  const revoked = run();
  granted = false;
  assert.throws(() => desktop.handle('desktop', ticket, 'claim', {}), /revoked/);
  await assert.rejects(revoked, /revoked/);
  granted = true;
  const disconnected = run();
  detach();
  await assert.rejects(disconnected, /disconnected/);
  assert.deepEqual(desktop.run('device.sessions', {}, () => {}), []);
});

test('browser workbench advertises only browser-supported owner sessions and rechecks revocation', async () => {
  const workbench = desktopWorkbench();
  workbench.attach('web', () => {}, () => true, 'owner-web');
  let ticket;
  workbench.attach('native', id => { ticket = id; }, () => true, 'owner-native', true);
  assert.deepEqual(workbench.run('browser.sessions', {}, () => {}), [{ id: 'native' }]);
  assert.throws(() => workbench.run('browser.open', { device: 'web' }, () => {}), /read browser.sessions/);
  let revoked = false;
  const result = workbench.run('browser.open', { device: 'native', actor: 'one', url: 'https://example.com' }, () => {
    if (revoked) throw new Error('Grant revoked');
  });
  assert.equal(workbench.handle('native', ticket, 'claim', {}, 'owner-native').input.actor, 'one');
  revoked = true;
  assert.throws(() => workbench.handle('native', ticket, 'result', {}, 'owner-native'), /Grant revoked/);
  await assert.rejects(result, /Grant revoked/);
});
