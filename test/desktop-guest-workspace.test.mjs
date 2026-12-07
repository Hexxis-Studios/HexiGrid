import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { createGuestWorkspace, guestCanRequest } from '../desktop/guest-workspace.cjs';
import { isGuestShellAsset } from '../lib/static-assets.mjs';

test('guest requests can load the shell and cloud providers without reaching host workspace routes', () => {
  const origin = 'http://127.0.0.1:4318';
  const allowed = (url, method = 'GET') => guestCanRequest({ url, method }, origin, isGuestShellAsset);
  for (const route of ['/', '/app.js', '/vendor/firebase-google.js', '/icon-192.png']) {
    assert.equal(allowed(origin + route), true, route);
  }
  for (const route of ['/api/bootstrap', '/api/auth/google/firebase', '/files/owner.txt', '/api/rooms/room-id/messages',
    '/relay/v1/channel/poll', '/agent-link/v1/desktop/frame', '/%61pi/bootstrap']) {
    assert.equal(allowed(origin + route), false, route);
  }
  assert.equal(allowed(origin + '/', 'POST'), false);
  assert.equal(allowed('http://localhost:4318/'), false);
  assert.equal(allowed('https://localhost:4318/api/bootstrap'), false);
  assert.equal(allowed('https://127.0.0.1:9443/'), false);
  assert.equal(allowed('file:///C:/private.txt'), false);
  assert.equal(allowed('https://www.googleapis.com/drive/v3/files'), true);
});

test('native guest windows use a new isolated session and only their main frame can close it', async () => {
  const origin = 'http://127.0.0.1:4318';
  const partitions = [];
  const windows = [];
  let cleared = 0;
  const session = { fromPartition(partition) {
    partitions.push(partition);
    return {
      setPermissionCheckHandler: handler => assert.equal(handler(), false),
      setPermissionRequestHandler: handler => handler(null, null, allowed => assert.equal(allowed, false)),
      webRequest: { onBeforeRequest() {} },
      clearStorageData: async () => { cleared++; },
    };
  } };
  class Window extends EventEmitter {
    constructor(options) {
      super();
      windows.push(this);
      this.options = options.webPreferences;
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: { url: origin + '/' }, setWindowOpenHandler() {},
      });
    }
    isDestroyed() { return Boolean(this.destroyed); }
    loadURL(url) { assert.equal(url, origin + '/'); }
    show() {}
    focus() {}
    destroy() { this.destroyed = true; this.emit('closed'); }
  }
  const guest = createGuestWorkspace({ BrowserWindow: Window, session, origin, isShellAsset: isGuestShellAsset,
    preload: 'guest-preload.cjs', isQuitting: () => false });
  await guest.open();
  await guest.open();
  assert.equal(windows.length, 1);
  const first = windows[0];
  assert.equal(first.options.partition, partitions[0]);
  assert.equal(partitions[0].startsWith('persist:'), false);
  assert.equal(first.options.sandbox, true);
  assert.equal(first.options.preload, 'guest-preload.cjs');
  guest.close({ sender: first.webContents, senderFrame: { url: origin + '/' } });
  assert.equal(first.isDestroyed(), false);
  guest.close({ sender: first.webContents, senderFrame: first.webContents.mainFrame });
  assert.equal(first.isDestroyed(), true);
  assert.equal(cleared, 1);
  await guest.open();
  assert.notEqual(partitions[0], partitions[1]);
});
