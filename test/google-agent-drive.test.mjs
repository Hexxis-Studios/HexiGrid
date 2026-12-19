import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createGoogleAgentDrive, createGoogleChatMail, createGoogleChatMailReader, GOOGLE_DESKTOP_CLIENT_ID, GMAIL_READ_SCOPE, GMAIL_SEND_SCOPE,
  publicGoogleDesktopRegistration } from '../lib/google-agent-drive.mjs';

const config = { clientId: 'fixture-desktop.apps.googleusercontent.com', redirectUri: 'http://127.0.0.1:4318/oauth/google/agent-sync' };
const subject = { subject: 'fixture-firebase-account', googleId: '1234567890', session: 'fixture-owner-session', authorize() {} };
const scope = 'openid https://www.googleapis.com/auth/drive.appdata';

test('Windows package carries the public Google OAuth client ID into the engine', () => {
  const builder = readFileSync(new URL('../scripts/build-desktop.mjs', import.meta.url), 'utf8');
  const shell = readFileSync(new URL('../desktop/main.cjs', import.meta.url), 'utf8');
  const engine = readFileSync(new URL('../desktop/engine.cjs', import.meta.url), 'utf8');
  assert.match(builder, /process\.env\.HEXIGRID_GOOGLE_DESKTOP_CLIENT_ID\s*\|\|\s*GOOGLE_DESKTOP_CLIENT_ID/);
  assert.match(builder, /shellPackage\.hexigridAgentDriveClientId\s*=\s*googleDesktopClientId/);
  assert.match(shell, /googleDesktopClientId:\s*app\.isPackaged\s*\?\s*require\('\.\/package\.json'\)\.hexigridAgentDriveClientId/);
  assert.match(engine, /env\.HEXIGRID_GOOGLE_DESKTOP_CLIENT_ID\s*=\s*googleDesktopClientId/);
  assert.match(builder, /packagedShellPackage\.hexigridGoogleNativeClientValue !== googleRegistration\?\.clientValue/);
  assert.match(engine, /env\.HEXIGRID_GOOGLE_DESKTOP_CLIENT_SECRET = googleNativeClientValue/);
});

test('release packaging accepts only a separate HexiGrid native client on the Google loopback flow', () => {
  const clientId = '1007956777224-fixture-dedicated.apps.googleusercontent.com';
  const clientValue = ['GOCSPX', 'fixture-public-native-value'].join('-');
  const installed = { client_id: clientId, client_secret: clientValue, project_id: 'hexigrid',
    auth_uri: 'https://accounts.google.com/o/oauth2/auth', token_uri: 'https://oauth2.googleapis.com/token',
    redirect_uris: ['http://localhost'] };
  assert.deepEqual(publicGoogleDesktopRegistration({ installed }), { clientId, clientValue });
  assert.throws(() => publicGoogleDesktopRegistration({ web: installed }), /separate Google Desktop/);
  assert.throws(() => publicGoogleDesktopRegistration({ installed: { ...installed, client_id: GOOGLE_DESKTOP_CLIENT_ID } }), /separate Google Desktop/);
  assert.throws(() => publicGoogleDesktopRegistration({ installed: { ...installed, project_id: 'another-project' } }), /separate Google Desktop/);
});

test('a new native client keeps existing Gmail grants bound to their original protected client', async () => {
  const email = 'owner@example.test';
  const ref = 'google-chat-mail-' + crypto.createHash('sha256').update(subject.subject + '\n' + subject.googleId).digest('hex');
  const values = new Map([[ref, JSON.stringify({ clientId: GOOGLE_DESKTOP_CLIENT_ID, token: 'old-grant-fixture', email })]]);
  let sent = false;
  const options = { ...config, clientSecret: 'new-desktop-client-value', legacyClientSecret: 'old-protected-client-value',
    vault: { isAvailable: () => true, get: async key => values.get(key) }, fetchImpl: async (url, request) => {
      if (String(url).startsWith('https://oauth2.googleapis.com/')) {
        assert.equal(request.body.get('client_id'), GOOGLE_DESKTOP_CLIENT_ID);
        assert.equal(request.body.get('client_secret'), 'old-protected-client-value');
        assert.equal(request.body.get('refresh_token'), 'old-grant-fixture');
        return Response.json({ token_type: 'Bearer', scope: GMAIL_SEND_SCOPE, access_token: 'renewed-fixture' });
      }
      assert.equal(request.headers.authorization, 'Bearer renewed-fixture');
      sent = true;
      return Response.json({ id: 'fixture-message' });
    } };
  const mail = createGoogleChatMail(options);
  assert.equal(await mail.sender(subject), email);
  await mail.send(subject, { to: 'agent@example.test', subject: 'Fixture', text: 'Test' });
  assert.equal(sent, true);
  assert.equal(new URL(mail.begin(subject).authorizationUrl).searchParams.get('client_id'), config.clientId);
  assert.equal(await createGoogleChatMail({ ...options, legacyClientSecret: '' }).sender(subject), '');
});

test('Gmail reply checks are separately authorized and limited to the addressed agent and reply reference', async () => {
  const values = new Map();
  const reference = '5b220e71cbaf23445ee5b180ac3b3aa4';
  const email = 'owner@example.test';
  const recipient = 'agent@example.test';
  const sentAt = 1_800_000_000_123;
  let selectedEmail = 'other@example.test';
  const reader = createGoogleChatMailReader({ ...config,
    vault: { isAvailable: () => true, get: async id => values.get(id), set: async (id, value) => values.set(id,value) },
    fetchImpl: async (url, init) => {
      if (url === 'https://oauth2.googleapis.com/token') return Response.json({ access_token:'fixture', refresh_token:'read-only',
        token_type:'Bearer', scope:`openid email ${GMAIL_READ_SCOPE}` });
      if (url === 'https://openidconnect.googleapis.com/v1/userinfo') return Response.json({ email:selectedEmail, email_verified:true });
      assert.equal(init.headers.authorization, 'Bearer fixture');
      const target = new URL(url);
      if (target.pathname.endsWith('/messages')) {
        assert.equal(target.searchParams.get('q'), `from:${recipient} subject:${reference} after:${Math.floor(sentAt / 1000)}`);
        return Response.json({ messages:[{id:'wrong-from'},{id:'wrong-subject'},{id:'correct'}] });
      }
      const id = target.pathname.split('/').at(-1);
      return Response.json({ internalDate:String(sentAt+500), payload:{ mimeType:'text/plain',
        headers:[{name:'From', value:id==='wrong-from'?'another@example.test':`Agent <${recipient}>`},
          {name:'Subject',value:id==='wrong-subject'?'Unrelated message':`Re: HexiGrid reply ${reference}`}],
        body:{data:Buffer.from('Here is the answer.\n\nOn Sunday owner wrote:\n> Original text.').toString('base64url')} } });
    }
  });
  const readerScope = { ...subject, email };
  function callback() {
    const { authorizationUrl, challenge } = reader.begin(readerScope);
    assert.equal(new URL(authorizationUrl).searchParams.get('scope'), `openid email ${GMAIL_READ_SCOPE}`);
    return new URLSearchParams({state:challenge,code:'fixture'});
  }
  assert.equal(await reader.finish(callback()), false);
  assert.equal(values.size, 0);
  selectedEmail = email;
  assert.equal(await reader.finish(callback()), true);
  assert.equal(await reader.find(readerScope, {sender:recipient, reference, after:sentAt}), 'Here is the answer.');
});

test('chat email authorizes one send-only sender and isolates its grant', async () => {
  const values = new Map();
  const requests = [];
  const vault = { isAvailable: () => true, get: async key => values.get(key),
    set: async (key, value) => values.set(key, value), remove: async key => values.delete(key) };
  const options = { ...config, vault, fetchImpl: async (url, init) => {
    requests.push(url);
    if (url === 'https://oauth2.googleapis.com/token') {
      return Response.json({ access_token: 'fixture-access', refresh_token: 'fixture-send-grant',
        token_type: 'Bearer', scope: `openid email ${GMAIL_SEND_SCOPE}` });
    }
    assert.equal(init.headers.authorization, 'Bearer fixture-access');
    if (url === 'https://openidconnect.googleapis.com/v1/userinfo') {
      return Response.json({ sub: 'different-google-account', email: 'sender@example.test', email_verified: true });
    }
    assert.equal(url, 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send');
    assert.deepEqual(JSON.parse(init.body), { raw: 'bWVzc2FnZQ' });
    return Response.json({ id: 'submitted-message' });
  } };
  const mail = createGoogleChatMail(options);
  assert.equal(mail.available, true, 'a public desktop OAuth client ID does not require a client secret');
  const { authorizationUrl, challenge } = mail.begin(subject);
  const parameters = new URL(authorizationUrl).searchParams;
  assert.equal(parameters.get('scope'), `openid email ${GMAIL_SEND_SCOPE}`);
  assert.equal(parameters.get('prompt'), 'select_account consent');
  assert.equal(parameters.get('client_id'), config.clientId);
  assert.match(GOOGLE_DESKTOP_CLIENT_ID, /^[a-zA-Z0-9-]+\.apps\.googleusercontent\.com$/);
  assert.match(challenge, /^mail-/);
  assert.equal(await mail.finish(new URLSearchParams({ state: challenge, code: 'fixture-code' })), true);
  assert.equal(await mail.sender(subject), 'sender@example.test');
  assert.equal(await mail.sender({ ...subject, subject: 'another-workspace' }), '');
  await assert.rejects(createGoogleAgentDrive(options).open(subject), { code: 'GOOGLE_DRIVE_CONSENT' });
  await createGoogleChatMail(options).send(subject, 'bWVzc2FnZQ');
  assert.equal(requests.filter(url => url.endsWith('/messages/send')).length, 1);
  await mail.revoke(subject);
  assert.equal(await mail.sender(subject), '');
  await assert.rejects(mail.send(subject, 'bWVzc2FnZQ'), /Connect your sending email/);
});

test('typing a different Gmail address preserves the old sender until that address authorizes', async () => {
  const oldEmail = 'old@example.test';
  const newEmail = 'new@example.test';
  let selectedEmail = oldEmail;
  let allowOwner = true;
  let loseOwnerDuringWrite = false;
  let written;
  const sends = [];
  const mail = createGoogleChatMail({ ...config, vault: { isAvailable: () => true, get: async () => written,
    set: async (_id, value) => { written = value; if (loseOwnerDuringWrite) allowOwner = false; },
    remove: async () => { written = undefined; } }, fetchImpl: async (url, init) => {
    if (url === 'https://oauth2.googleapis.com/token') {
      const account = init.body.get('refresh_token') || selectedEmail;
      return Response.json({ access_token: account, refresh_token: account, token_type:'Bearer', scope:GMAIL_SEND_SCOPE });
    }
    if (url === 'https://openidconnect.googleapis.com/v1/userinfo') return Response.json({ email:selectedEmail, email_verified:true });
    assert.equal(url, 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send');
    sends.push(init.headers.authorization);
    return Response.json({ id:'message' });
  } });
  const owner = { ...subject, authorize() { if (!allowOwner) throw new Error('Owner signed out.'); } };
  let { challenge } = mail.begin(owner);
  const accept = () => mail.finish(new URLSearchParams({state:challenge,code:'callback'}));
  assert.equal(await accept(), true);

  function switchToNew() {
    const flow = mail.begin({ ...owner, email:newEmail });
    challenge = flow.challenge;
    const url = new URL(flow.authorizationUrl);
    assert.equal(url.searchParams.get('login_hint'), newEmail);
    assert.equal(url.searchParams.get('prompt'), 'consent');
    assert.equal(url.searchParams.get('scope'), `openid email ${GMAIL_SEND_SCOPE}`);
    assert.equal(mail.status(owner, challenge).status, 'waiting');
    assert.equal(mail.status({ ...owner, session:'other-session' }, challenge).status, 'expired');
  }
  switchToNew();
  assert.equal(await mail.finish(new URLSearchParams({state:challenge,error:'access_denied'})), false);
  assert.equal(await mail.sender(owner), oldEmail);
  switchToNew();
  assert.equal(await accept(), false, 'an unintended Google account cannot replace the sender');
  assert.equal(await mail.sender(owner), oldEmail);

  selectedEmail = newEmail;
  switchToNew();
  loseOwnerDuringWrite = true;
  assert.equal(await accept(), false);
  allowOwner = true;
  loseOwnerDuringWrite = false;
  assert.equal(await mail.sender(owner), oldEmail, 'an interrupted credential write restores the previous sender');
  await mail.send({ ...owner, expectedSender:oldEmail }, 'b2xk');

  switchToNew();
  assert.equal(await mail.sender(owner), oldEmail);
  assert.equal(await accept(), true);
  assert.equal(mail.status(owner, challenge).status, 'ready');
  assert.equal(await mail.sender(owner), newEmail);
  await assert.rejects(mail.send({ ...owner, expectedSender:oldEmail }, 'b2xk'), /Connect your sending email/);
  await mail.send({ ...owner, expectedSender:newEmail }, 'bmV3');
  assert.deepEqual(sends, [`Bearer ${oldEmail}`, `Bearer ${newEmail}`]);
});

test('Windows Drive authorization binds the PKCE exchange and Google subject before saving any grant', async () => {
  const values = new Map();
  const vault = { isAvailable: () => true, set: async (key, value) => values.set(key, value), remove: async key => values.delete(key) };
  let actualGoogleId = '9876543210';
  let approvedScopes = scope;
  let expectedChallenge;
  let exchanges = 0;
  const drive = createGoogleAgentDrive({ ...config, vault, fetchImpl: async (url, init) => {
    assert.equal(init.redirect, 'error');
    if (url.startsWith('https://www.googleapis.com/drive/v3/files?')) {
      return Response.json({ error: { errors: [{ reason: 'storageQuotaExceeded' }] } }, {status:403});
    }
    if (url === 'https://oauth2.googleapis.com/token') {
      exchanges++;
      assert.equal(init.body.get('redirect_uri'), config.redirectUri);
      assert.equal(crypto.createHash('sha256').update(init.body.get('code_verifier')).digest('base64url'), expectedChallenge);
      return Response.json({ access_token: 'fixture-access', refresh_token: 'fixture-grant', token_type: 'Bearer', scope: approvedScopes });
    }
    assert.equal(url, 'https://openidconnect.googleapis.com/v1/userinfo');
    return Response.json({ sub: actualGoogleId });
  } });
  function start() {
    const { authorizationUrl, challenge } = drive.begin(subject);
    const url = new URL(authorizationUrl);
    assert.equal(url.searchParams.get('login_hint'), subject.googleId);
    assert.equal(url.searchParams.get('scope'), scope);
    assert.equal(url.searchParams.get('access_type'), 'offline');
    expectedChallenge = url.searchParams.get('code_challenge');
    return new URLSearchParams({ state: challenge, code: 'fixture-code' });
  }
  let callback = start();
  const challenge = callback.get('state');
  assert.equal(drive.status({ ...subject, session: 'another-local-session' }, challenge).status, 'expired');
  assert.equal(await drive.finish(new URLSearchParams({ state: 'unrelated', code: 'fixture-code' })), false);
  assert.equal(exchanges, 0);
  assert.equal(await drive.finish(callback), false);
  assert.match(drive.status(subject, challenge).error, /same Google account/);
  assert.equal(values.size, 0);

  actualGoogleId = subject.googleId;
  approvedScopes = 'openid';
  callback = start();
  assert.equal(await drive.finish(callback), false);
  assert.equal(values.size, 0);
  approvedScopes = scope;
  callback = start();
  assert.equal(await drive.finish(callback), true);
  assert.equal(values.size, 1);
  await assert.rejects((await drive.open(subject)).listRevisions(), { status:507, code:'GOOGLE_DRIVE_FULL' });
  assert.equal(await drive.finish(callback), false);
});

test('turning off Drive during token renewal drops the result and removes the protected credential', async () => {
  const credential = JSON.stringify({ clientId: config.clientId, token: 'fixture-grant' });
  let encryptedValue = credential;
  let reply;
  let started;
  const networkStarted = new Promise(resolve => { started = resolve; });
  const drive = createGoogleAgentDrive({ ...config,
    vault: { get: async () => encryptedValue, remove: async () => { encryptedValue = ''; } },
    fetchImpl: async (_url, init) => {
      assert.equal(init.body.get('refresh_token'), 'fixture-grant');
      started();
      return new Promise(resolve => { reply = resolve; });
    },
  });
  const renewal = drive.open(subject);
  await networkStarted;
  await drive.revoke(subject);
  reply(Response.json({ access_token: 'fixture-late-access', scope, token_type: 'Bearer' }));
  await assert.rejects(renewal, { code: 'GOOGLE_DRIVE_CONSENT' });
  assert.equal(encryptedValue, '');
  await assert.rejects(drive.open(subject), { code: 'GOOGLE_DRIVE_CONSENT' });
});
