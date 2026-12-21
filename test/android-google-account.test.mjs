import assert from 'node:assert/strict';
import test from 'node:test';
import { createAndroidGoogleAccount } from '../client/android-google-account.mjs';

test('Android identity can restore without requesting Drive and unavailable builds stay local', async () => {
  let available = false;
  let current = null;
  const owner = { uid: 'native-fixture-owner', email: 'owner@example.test' };
  const calls = [];
  const google = createAndroidGoogleAccount({
    status: async () => ({ available, account: current }),
    signIn: async () => { calls.push('sign-in'); current = owner; return { available, account: current }; },
    authorizeDrive: async () => assert.fail('Identity alone must not authorize Drive'),
    signOut: async () => { current = null; },
  });
  assert.equal(await google.prepare(), null);
  assert.equal(google.available(), false);
  await assert.rejects(google.connect(), /unavailable/);
  available = true;
  assert.deepEqual(await google.connect(), owner);
  assert.deepEqual(await google.prepare(), owner);
  assert.deepEqual(calls, ['sign-in']);
  await google.disconnect();
  assert.equal(google.current(), null);
});

test('Android Drive stays with the verified account and sends its access token only to Drive', async () => {
  let uid = 'native-fixture-owner';
  const authorizations = [];
  const fetches = [];
  const google = createAndroidGoogleAccount({
    status: async () => ({ available: true, account: { uid } }),
    authorizeDrive: async args => {
      authorizations.push(args);
      return { uid, accessToken: 'fixture-drive-authorization' };
    },
  }, async (url, options) => {
    fetches.push(new URL(url).hostname);
    assert.equal(options.headers.authorization, 'Bearer fixture-drive-authorization');
    return Response.json({ files: [] });
  });
  const request = await google.openDriveRequest({ uid });
  await assert.rejects(request('https://other.example/drive/v3/files'), /request rejected/);
  await assert.rejects(request('https://www.googleapis.com/gmail/v1/users/me'), /request rejected/);
  const store = await google.openAgentProfileDrive({ uid, interactive: true });
  assert.deepEqual(await store.listRevisions(), []);
  assert.deepEqual(authorizations, [{ uid, interactive: false }, { uid, interactive: true }]);
  uid = 'native-fixture-other';
  await assert.rejects(store.listRevisions(), /account changed/);
  assert.deepEqual(fetches, ['www.googleapis.com']);
});

test('Android distinguishes Drive storage from renewed consent and accepts permitted statuses', async () => {
  const uid = 'fixture';
  let response;
  const google = createAndroidGoogleAccount({
    status: async () => ({ available: true, account: { uid } }),
    authorizeDrive: async () => ({ uid, accessToken: 'fixture' }),
  }, async () => response);
  const request = await google.openDriveRequest({ uid });
  const url = 'https://www.googleapis.com/drive/v3/files';
  response = Response.json({ error: { errors: [{ reason: 'storageQuotaExceeded' }] } }, { status: 403 });
  await assert.rejects(request(url), { code: 'GOOGLE_DRIVE_FULL' });
  response = Response.json({ error: { details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }] } }, { status: 403 });
  await assert.rejects(request(url), { code: 'GOOGLE_DRIVE_CONSENT' });
  response = new Response('', { status: 401 });
  await assert.rejects(request(url), { code: 'GOOGLE_DRIVE_CONSENT' });
  response = new Response('', { status: 404 });
  assert.equal(await request(url, {}, [404]), response);
});

test('Android routes only authorized Drive ranges through the native downloader', async () => {
  const uid = 'fixture-native-owner';
  const calls = [];
  const google = createAndroidGoogleAccount({
    status: async () => ({ available: true, account: { uid } }),
    authorizeDrive: async () => ({ uid, accessToken: 'fixture-drive-authorization' }),
  }, async () => { calls.push('web'); return Response.json({ size: 8 }); }, async (url, options) => {
    calls.push('native');
    assert.equal(new URL(url).hostname, 'www.googleapis.com');
    assert.equal(options.headers.Range, 'bytes=0-7');
    assert.equal(options.headers.authorization, 'Bearer fixture-drive-authorization');
    assert.equal(options.redirect, 'error');
    return new Response('abcdefgh', { status: 206 });
  });
  const request = await google.openDriveRequest({ uid });
  await assert.rejects(request('https://other.example/drive/v3/files/fixture?alt=media', { headers: { Range: 'bytes=0-7' } }), /request rejected/);
  await request('https://www.googleapis.com/drive/v3/files/fixture?fields=size');
  assert.equal((await request('https://www.googleapis.com/drive/v3/files/fixture?alt=media', { headers: { Range: 'bytes=0-7' } })).status, 206);
  assert.deepEqual(calls, ['web', 'native']);
});
