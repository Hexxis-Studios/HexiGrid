import test from 'node:test';
import assert from 'node:assert/strict';
import { dotAccount, dotSubject, dotRecipient, dotNotification, dotLink } from '../lib/dot-room-mail.mjs';

test('Dotmail requires the verified sender to match the ChatGPT account', () => {
  const base = {method:'dotmail', sender:'owner@example.com', recipient:'iris@dotmail.com'};
  assert.equal(dotRecipient(base), '');
  assert.equal(dotRecipient({...base,ownerEmail:'other@example.com'}), '');
  assert.equal(dotRecipient({...base,ownerEmail:'Owner@example.com'}), base.recipient);
  assert.equal(dotRecipient({...base,ownerEmail:base.sender,recipient:'a@team.dotmail.com'}),'a@team.dotmail.com');
  assert.equal(dotRecipient({...base,method:'gmail'}),'');
  assert.throws(()=>dotNotification({...base,linkId:'a'}));
});

test('shared Gmail sender produces independent private notices for many Dots', () => {
  const sender = 'sender@example.com';
  assert.equal(dotAccount(sender), dotAccount(sender.toUpperCase()));
  assert.notEqual(dotAccount(sender),dotAccount('other@example.com'));
  const subjects = new Set();
  for(let i=0;i<50;i++) {
    const linkId = 'link-test-' + i;
    const raw = dotNotification({method:'gmail', sender, recipient:'inbox@example.com',linkId,content:'private message'});
    const text = Buffer.from(raw,'base64url').toString();
    assert.equal(text.split('\r\n')[1], 'Subject: '+dotSubject(linkId));
    assert.ok(!text.includes(linkId) && !text.includes('private message'));
    subjects.add(dotSubject(linkId));
  }
  assert.equal(subjects.size,50);
  assert.throws(()=>dotNotification({method:'gmail',recipient:'a@example.com\r\nBcc:b@example.com',linkId:'a'}));
});

test('only a connected Dot with message permission can wake', () => {
  const link = {identity:{framework:'dot'}, status:'connected', capabilities:['messages']};
  assert.ok(dotLink(link));
  for(const patch of [{status:'revoked'}, {purpose:'profile-return'}, {capabilities:[]}, {identity:{framework:'generic'}}]) assert.ok(!dotLink({...link,...patch}));
});
