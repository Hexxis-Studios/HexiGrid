import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { createGoogleAgentDrive, createGoogleChatMail, createGoogleChatMailReader, GMAIL_READ_SCOPE, GMAIL_SEND_SCOPE } from '../lib/google-agent-drive.mjs';

const config = { clientId: 'fixture-desktop.apps.googleusercontent.com', redirectUri: 'http://127.0.0.1:4318/oauth/google/agent-sync' };
const subject = { subject: 'fixture-firebase-account', googleId: '1234567890', session: 'fixture-owner-session', authorize() {} };
const scope = 'openid https://www.googleapis.com/auth/drive.appdata';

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
  const { authorizationUrl, challenge } = mail.begin(subject);
  const parameters = new URL(authorizationUrl).searchParams;
  assert.equal(parameters.get('scope'), `openid email ${GMAIL_SEND_SCOPE}`);
  assert.equal(parameters.get('prompt'), 'select_account consent');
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

test('Windows Drive authorization binds the PKCE exchange and Google subject before saving any grant', async () => {
  const values = new Map();
  const vault = { isAvailable: () => true, set: async (key, value) => values.set(key, value), remove: async key => values.delete(key) };
  let actualGoogleId = '9876543210';
  let approvedScopes = scope;
  let expectedChallenge;
  let exchanges = 0;
  const drive = createGoogleAgentDrive({ ...config, vault, fetchImpl: async (url, init) => {
    assert.equal(init.redirect, 'error');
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
