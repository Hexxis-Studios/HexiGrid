import test from 'node:test';
import { DOT_PAIRING_ENABLED } from '../public/workspace-navigation.mjs';
// Tests requiring successful enrollment apply only when pairing is offered.
// agent-link-invitation-route tests rejection of both old and new sessions.
const pairingTest = (name, run) => test(name, { skip: !DOT_PAIRING_ENABLED && 'Dot enrollment is disabled in this release' }, run);
import assert from 'node:assert/strict';
import { createHash, verify, generateKeyPairSync, randomUUID } from 'node:crypto';
import { dotAuthor } from '../lib/dot-owner.mjs';
import { fileURLToPath } from 'node:url';
import { queueAgentLinkEvent, createAgentLinkInvite, acceptAgentLinkInvite, revokeAgentLink, publicAgentLink, publicInvite } from '../lib/agent-link.mjs';
import { createDotWake, dotDirectRoomId, reserveDotChat, dotInboxPage, dotOwnerId, dotNotification, dotWakeRoute, finishDotWake, dotSubject, savedDotWatch, dotWatchRevision, dotWatchFilters } from '../lib/dot-room-mail.mjs';
import { queueLinkedRoomTurn, acceptLinkedRoomReply } from '../lib/linked-room-chat.mjs';
import { queueConversationCheck, currentLinkedRoomEventPage } from '../lib/linked-room-chat-core.mjs';
import { dotBundleDigest, dotHttpsPrompt, dotReconnectPrompt, gmailWatchPrompt } from '../lib/dot-https.mjs';
import { dotApiDigest, dotApiPath, dotApiReference, dotApiOrientation } from '../lib/dot-api.mjs';
import { readDotWakeRoute } from '../lib/companion-client.mjs';
import { dotInviteMail, dotSetupProgress, requestDotRelay } from '../public/dot-setup.mjs';
import { recordDotTransfer } from '../lib/dot-profile-transfer.mjs';

const origin = 'https://abcdefghijklmnopqrstuvwxy4.srv.us';
const mailbox = {method:'gmail', sender:'sender@example.com', account:'chat-mail', recipient:'owner@example.com'};
function paired(workspace = {}) {
  const agent = {id:randomUUID()};
  const invitation = createAgentLinkInvite(workspace, {framework:'dot', baseUrl:origin, agentId:agent.id});
  const invite = workspace.agentLinkInvites.at(-1);
  invite.dotRelay = true;
  invite.dotWake = {...mailbox};
  const {token} = acceptAgentLinkInvite(workspace, {inviteId:invite.id,
    secret:new URL(invitation.invitationUrl).hash.slice(8), identity:{framework:'dot', name:'Dot'}, capabilities:['messages']});
  const link = workspace.agentLinks.at(-1);
  const saved = {connectionId:link.id, token, framework:'dot', transport:'dot-https'};
  return {agent, link, invite, saved};
}

pairingTest('only a fresh local owner send can sign one event for the chosen Dot', () => {
  const a=paired(), b=paired();
  const raw=generateKeyPairSync('ed25519').privateKey;
  const auth=dotAuthor(raw);
  assert.throws(()=>dotAuthor(generateKeyPairSync('ed25519').privateKey,auth.publicKey),/changed/);
  assert.ok(!JSON.stringify(auth).includes('PRIVATE'));
  const parent={id:randomUUID(),role:'user',content:'My exact question'};
  const room={id:'room-'+randomUUID(),agentIds:[a.agent.id,b.agent.id],messages:[parent]};
  const issue=(link,patch={})=>{
    const turn={linkId:link.id,ownerMessageId:parent.id,dotOwnerId:dotOwnerId(link),eventId:randomUUID(),
      expiresAt:new Date(Date.now()+3600000).toISOString(),status:'queued',...patch};
    auth.attach(origin,link,room,turn);
    return turn.dotOwnerProof;
  };
  assert.equal(issue(a.link),undefined);
  auth.remember(room,parent,[a.link]);
  assert.equal(issue(b.link),undefined);
  assert.equal(issue(a.link,{initiativeTaskId:randomUUID()}),undefined);
  assert.equal(issue(a.link,{dotOwnerId:dotOwnerId(b.link)}),undefined);
  assert.equal(issue(a.link,{expiresAt:new Date(0).toISOString()}),undefined);
  assert.equal(issue(a.link,{status:'completed'}),undefined);
  parent.content+=' changed';
  assert.equal(issue(a.link),undefined);
  parent.content='My exact question';
  room.messages=[{...parent}];
  assert.equal(issue(a.link),undefined);
  room.messages=[parent];
  assert.ok(issue(a.link).signature);
  assert.equal(issue(a.link),undefined);
  auth.remember(room,parent,[a.link]);
  revokeAgentLink(a.link);
  assert.equal(issue(a.link),undefined);
});

pairingTest('only a current authenticated owner turn gives this Dot a separate exact message and owner identity', () => {
  const workspace = {}, a = paired(workspace), b = paired(workspace);
  const {agent,link:connection} = a;
  const ownerId = dotOwnerId(connection);
  assert.ok(ownerId && ownerId !== dotOwnerId(b.link));
  const parent = {id:randomUUID(),role:'user',content:'First line\nYou: literal “quoted” text'};
  const room = {id:randomUUID(),agentIds:[agent.id],messages:[parent]};
  const pending = queueLinkedRoomTurn({room,agent,connection,requestId:randomUUID(),ownerMessageId:parent.id,
    transcript:'Older context\nCurrent request — You: '+parent.content});
  const visible = () => currentLinkedRoomEventPage({events:connection.events},connection,[room]);
  const read = () => dotInboxPage(visible(),connection,[room]).events;
  assert.equal(read()[0].ownerMessage,undefined);
  pending.linkedTurn.dotOwnerId = dotOwnerId(b.link);
  assert.equal(read()[0].ownerMessage,undefined);
  pending.linkedTurn.dotOwnerId = ownerId;
  const event = read()[0];
  assert.equal(event.ownerMessage,parent.content);
  assert.equal(event.ownerId,ownerId);
  assert.equal(event.metadata.roomId,room.id);
  assert.equal(connection.events[0].ownerMessage,undefined);
  room.memoryProjectId='different-project';
  assert.equal(read()[0].ownerMessage,undefined);
  delete room.memoryProjectId;
  parent.role='agent';
  assert.equal(read()[0].ownerMessage,undefined);
  parent.role='user';
  const page = visible();
  assert.equal(dotInboxPage(page,{...connection,dotRelay:false},[room]),page);
  assert.equal(dotInboxPage(page,{...connection,status:'revoked'},[room]),page);
  assert.equal(dotInboxPage(page,{...connection,capabilities:[]},[room]),page);
  acceptLinkedRoomReply({rooms:[room],connection,agent,body:{roomId:room.id,eventId:event.id,text:'Received'}});
  assert.equal(visible().events[0].type,'room-message-inactive');
  assert.equal(read().length,0);
});

test('first-time senders and existing accounts use the same invitation without choosing the wrong inbox', () => {
  const inbox = 'inbox@example.com';
  const accounts = [{account:'first',sender:'one@example.com'}, {account:'second',sender:'two@example.com'}];
  assert.deepEqual(dotInviteMail([], ' Two@Example.com ', ' INBOX@example.com '), {email:accounts[1].sender, recipient:inbox});
  assert.deepEqual(dotInviteMail(accounts,'second',inbox), {...accounts[1],recipient:inbox});
  assert.equal(dotInviteMail(accounts,'first',''),null);
  assert.equal(dotInviteMail([],'',''),null);
  assert.throws(() => dotInviteMail([],accounts[0].sender,''), /both/);
  assert.throws(() => dotInviteMail([], '',inbox), /both/);
  assert.throws(() => dotInviteMail([], 'missing-domain',inbox), /sending address/);
  assert.throws(() => dotInviteMail(accounts,'removed',inbox), /connected Gmail sender/);
  assert.throws(() => dotInviteMail(accounts,'second','other@dotmail.com'), /Gmail inbox/);
  assert.throws(() => dotInviteMail(accounts,'first','other\n@example.com'), /Gmail inbox/);
});

pairingTest('a relay restart binds pending sends to the original Dot and Gmail watch', () => {
  const a = paired(), b = paired();
  const current = () => dotWatchRevision(a.link,a.agent);
  assert.equal(current(), '');
  finishDotWake(a.invite,a.link,a.agent);
  finishDotWake(b.invite,b.link,b.agent);
  const original = current();
  assert.match(original, /^[a-f0-9]{64}$/);
  assert.notEqual(dotWatchRevision(b.link,b.agent),original);
  assert.equal(dotWatchRevision(a.link,b.agent),'');
  const wake = {...a.agent.dotWake};
  for (const fields of [{sender:'other@example.com'}, {recipient:'other@example.com'}, {account:'other'}, {routeVersion:0}]) {
    a.agent.dotWake = {...wake, ...fields};
    assert.notEqual(current(),original);
  }
  a.agent.dotWake = wake;
  assert.equal(current(),original);
  a.link.status = 'revoked';
  assert.equal(current(),'');
});

pairingTest('a shared mailbox receives only an opaque, time-bounded address for the correct saved Dot', async () => {
  const workspace = {};
  const a = paired(workspace), b = paired(workspace);
  assert.equal(finishDotWake(a.invite, b.link, a.agent), undefined);
  assert.equal(finishDotWake(a.invite, a.link, b.agent), undefined);
  assert.equal(publicInvite(a.invite).dotWake, undefined);
  const watch = finishDotWake(a.invite,a.link,a.agent);
  assert.equal(watch.subject, dotSubject(a.link.id));
  assert.equal(finishDotWake(a.invite,a.link,a.agent), undefined);
  assert.notEqual(watch.subject, finishDotWake(b.invite,b.link,b.agent).subject);
  assert.equal(a.agent.dotWake.routeVersion, 1);
  assert.equal(publicAgentLink(a.link).dotWake, undefined);
  const issued = Date.now();
  const route = dotWakeRoute(a.link,origin,issued);
  const mail = Buffer.from(dotNotification(a.agent.dotWake,route),'base64url').toString();
  for (const hidden of [origin,a.link.id,a.link.tokenHash,a.saved.token]) assert.ok(!mail.includes(hidden));
  assert.ok(mail.endsWith(route));
  assert.deepEqual(await readDotWakeRoute(route,a.saved),{origin,issued});
  assert.equal(await readDotWakeRoute(route,{...a.saved,dotRouteAt:issued+1}),null);
  await assert.rejects(readDotWakeRoute(route,b.saved));
  await assert.rejects(readDotWakeRoute(route,{...a.saved,connectionId:b.link.id}));
  await assert.rejects(readDotWakeRoute(route,{...a.saved,transport:'tailnet-direct'}));
  await assert.rejects(readDotWakeRoute(route,a.saved,issued+91*60000));
  await assert.rejects(readDotWakeRoute(route,a.saved,issued-180000));
  await assert.rejects(readDotWakeRoute(route.slice(0,6)+'AAA'+route.slice(9)+'x',a.saved));
  assert.throws(()=>dotNotification({...mailbox,linkId:a.link.id}, route+'\r\nOther'));
  for (const bad of [origin+'/other',origin+'.example.com','http://localhost','https://other.example.com','https://a.b.trycloudflare.com','https://one-two-three-four.trycloudflare.com','https://abcdefghijklmnopqrstuvwxyb.srv.us']) {
    assert.throws(()=>dotWakeRoute(a.link,bad));
  }
  revokeAgentLink(a.link);
  assert.throws(()=>dotWakeRoute(a.link,origin));
});

pairingTest('a relay drop during sender lookup permits one dispatch only for the original watch and Link', async () => {
  for (const change of ['none','watch','credential','sender','cancel','offline']) {
    const workspace = {};
    const {agent,link,invite,saved} = paired(workspace);
    finishDotWake(invite,link,agent);
    const turn = {linkId:link.id,ownerMessageId:'owner',status:'queued',expiresAt:new Date(Date.now()+60000).toISOString()};
    const notice = {agentId:agent.id,linkedTurn:turn};
    const room = {id:'room-aabbccdd',agentIds:[agent.id],messages:[{id:'owner',role:'user'},notice]};
    workspace.agents = [agent];
    workspace.rooms = [room];
    let active = origin, attempts = 0, sender = mailbox.sender;
    const dispatches = [];
    const wake = createDotWake({
      current:()=>workspace, chatMailScope:()=>({subject:'owner'}), connectorPolicy:()=>false,
      saveState:async()=>{}, addReceipt:()=>{}, roomEvents:{publish(){}},
      relayOrigin:()=>active, resumeRelay:()=>{
        attempts++;
        if (change !== 'offline') active = origin;
        if (change === 'watch') agent.dotWake.recipient = 'other@example.com';
        if (change === 'credential') link.tokenHash = paired().link.tokenHash;
        if (change === 'sender') sender = 'other@example.com';
        if (change === 'cancel') turn.status = 'cancelled';
      },
      googleChatMail:{
        sender:()=>{ if (!attempts) active = ''; return sender; },
        send:(scope,raw)=>{ dispatches.push({scope,raw}); throw Error('Delivery unknown'); }
      }
    });
    await Promise.all([wake(room,link,agent,notice),wake(room,link,agent,notice)]);
    await wake(room,link,agent,notice);
    assert.equal(attempts,1,change);
    assert.equal(turn.dotWakeStatus,'unconfirmed');
    assert.equal(dispatches.length,change === 'none' ? 1 : 0,change);
    if (change === 'none') {
      const [{scope,raw}] = dispatches;
      assert.equal(scope.expectedSender,mailbox.sender);
      const route = Buffer.from(raw,'base64url').toString().split('\r\n').at(-1);
      assert.equal((await readDotWakeRoute(route,saved)).origin,origin);
    }
  }
});

test('a failed Dot connection never replays an invitation or a send', async () => {
  let calls = 0;
  const once = () => ++calls;
  await assert.rejects(requestDotRelay(once,()=>false),/selection changed/);
  assert.equal(calls,0);
  await assert.rejects(requestDotRelay(()=>{once();throw Error('offline')},()=>true), /offline/);
  assert.equal(calls,1);
  await assert.rejects(requestDotRelay(once,()=>calls===1),/selection changed/);
  assert.equal(calls,2);
  assert.equal(await requestDotRelay(once,()=>true),3);
});

pairingTest('one Dot prompt pins the public API reference and defers private mailbox details until pairing', async () => {
  const digest = await dotBundleDigest({skillRoot:fileURLToPath(new URL('../integrations/hexigrid-link/',import.meta.url)),
    projectRoot:fileURLToPath(new URL('../',import.meta.url))});
  const {link} = paired();
  const url = origin + '/agent-link/connect?device=device-' + randomUUID() + '&invite=' + link.inviteId;
  const directRoomId = 'room-'+randomUUID();
  const authorKey=dotAuthor(generateKeyPairSync('ed25519').privateKey).publicKey;
  const prompt = dotHttpsPrompt({origin,url,allowPrivateFile:true,gmail:mailbox,directRoomId,authorKey});
  for (const field of [authorKey,'Ed25519','event.ownerProof']) assert.ok(prompt.includes(field),field);
  for (const field of ['HG-Dot-v1','D(event.ownerMessage)','ownerChallenge','body.ownerProof','p.signature','record.offset']) assert.ok(dotApiReference.includes(field),field);
  assert.ok(!dotApiReference.includes(authorKey));
  for (const expected of [directRoomId,'orientation.directRoomId',origin+dotApiPath,link.inviteId,dotApiDigest,
    'owner-only file','dotWatch.sender','dotWatch.subject','dotWatch.recipient','Gmail watch','Email only wakes you',
    'heartbeat','display name','profile-sync','work preferences','memories','rules','goals','skills','picture','projects with files','audio','video',
    'record.changed=false','Continue automatically','12-character code','event.ownerMessage','rooms/reply','verify the receipt']) assert.ok(prompt.includes(expected),expected);
  assert.ok(prompt.length<1500);
  assert.doesNotMatch(prompt,/iLands|Tailscale|bash link|@example|#secret|Codex|trycloudflare|companion_client|agent-link\/skill|device-|--invite/i);
  assert.equal(prompt.match(/https:\/\/\S+/g).length,1);
  assert.ok(!prompt.includes(digest));
  // Chat apps may collapse whitespace. A public spec can't verify a private chat.
  assert.match(prompt.replace(/\s+/g,' '),/12-character code.*Pair once.*Only after pairing, verify orientation\.directRoomId.*Gmail watch/);
  for (const bad of [url+'#secret=invalid',url.replace(origin,'https://wrong.example'),origin+'/agent-link/connect?invite=not-an-invite',url.replace('device=','missing=')])
    assert.throws(()=>dotHttpsPrompt({origin,url:bad}));
  assert.doesNotMatch(dotHttpsPrompt({origin,url:url+'&secret=hidden'}),/secret=hidden|owner-only file/);
  for (const expected of ['dot-enroll','dot-exchange','clientDeviceId','action-catalog','dotWatch.recipient','dotWatch.sender','dotWatch.subject','events/poll','rooms/reply','event.ownerId','event.ownerMessage','HG1_','dot-route-v1','body.receipt','signed-catalog-v1']) assert.ok(dotApiReference.includes(expected),expected);
  assert.doesNotMatch(dotApiReference,/iLands|Tailscale|Codex|@example|#secret|companion_client/i);
  for (const word of ['avatarImage','projects','memory','rule','goal','skill','audio','videos','record.changed','sourceId','expectedRevision']) assert.ok(dotApiReference.includes(word),word);
  const noMail = dotHttpsPrompt({origin,url});
  assert.doesNotMatch(noMail,/owner-only file|dotWatch|Gmail watch|orientation\.directRoomId/);
  assert.doesNotMatch(dotHttpsPrompt({origin,url,sync:false}),/profile-sync/);
  assert.ok(dotReconnectPrompt({origin,digest,linkId:link.id}).includes('set-origin --connection '+link.id));
  const watch = {...mailbox,linkId:link.id,subject:dotSubject(link.id)};
  const other = gmailWatchPrompt(watch,false);
  assert.match(other,/bash link\.sh dot-inbox/);
  assert.doesNotMatch(other,/--route|companion_client/);
  assert.match(gmailWatchPrompt(watch),/companion_client\.mjs dot-inbox/);
  const direct = dotReconnectPrompt({origin,linkId:link.id,watch,direct:true,authorKey,directRoomId,sync:true});
  assert.match(direct,/signed heartbeat and orientation.*Check pending messages now.*Verify your Gmail mailbox.*unfinished authorized profile-sync/s);
  assert.match(prompt,/Gmail watch.*profile-sync/s);
  assert.match(dotApiReference,/nextAfter advanced.*remaining milliseconds.*Only a new reply restarts/);
  const filters = dotWatchFilters(watch.sender,watch.subject);
  for (const setup of [prompt, dotApiReference, gmailWatchPrompt()]) {
    for (const field of ['dotWatch.from_match','dotWatch.subject_match','thread_id unset']) assert.ok(setup.includes(field),field);
  }
  for (const setup of [direct, gmailWatchPrompt(watch,true,true), other, gmailWatchPrompt(watch)]) {
    assert.ok(setup.includes('from_match: '+filters.from_match+'\nsubject_match: '+filters.subject_match+'\n'));
    assert.ok(setup.includes('thread_id unset'));
  }
  assert.match(dotApiReference,/Display Name <address>.*rejects a different address or subject/);
  for (const field of [authorKey,'event.ownerProof','unfinished authorized profile-sync',directRoomId]) assert.ok(direct.includes(field),field);
  for (const value of [link.id,origin+dotApiPath,dotApiDigest,watch.recipient,watch.subject,watch.sender,'ownerId']) assert.ok(direct.includes(value));
  assert.doesNotMatch(direct,/companion_client|enroll-dot|#secret|--invite/);
});

test('Gmail wakes match display names and new threads while isolating each sender and Dot', () => {
  const address = 'first.last+dot@example.com';
  const subject = dotSubject(randomUUID());
  const filters = dotWatchFilters(address,subject);
  assert.ok(filters.from_match.startsWith('(?i)'));
  const from = new RegExp(filters.from_match.slice(4),'i');
  for (const header of [address, address.toUpperCase(), 'First Last '+address, 'Name <'+address+'>', '"Last, First" <'+address+'>']) assert.match(header,from);
  for (const header of ['other'+address, address+'.other', address+' <other@example.com>', 'firstXlast+dot@example.com', 'first.lastdot@example.com', 'other@example.com\n'+address]) assert.doesNotMatch(header,from);
  const subjectPattern = new RegExp(filters.subject_match);
  assert.match(subject,subjectPattern);
  for (const other of [dotSubject(randomUUID()),'Re: '+subject,subject+' extra']) assert.doesNotMatch(other,subjectPattern);
});

pairingTest('only a paired Gmail Dot gets its own reserved direct chat and existing direct chats are reused', () => {
  const a=paired(), b=paired(), rooms=[];
  const invite={id:a.invite.id,agentId:a.agent.id,dotRelay:true,dotWake:mailbox};
  assert.equal(reserveDotChat({...invite,dotWake:null},rooms),undefined);
  assert.equal(reserveDotChat({...invite,dotRelay:false},rooms),undefined);
  const reserved=reserveDotChat(invite,rooms);
  assert.match(reserved,/^room-/);
  assert.equal(finishDotWake(invite,a.link,a.agent,rooms),undefined);
  invite.usedAt=a.invite.usedAt;
  assert.equal(finishDotWake(invite,b.link,b.agent,rooms),undefined);
  assert.equal(rooms.length,0);
  assert.ok(finishDotWake(invite,a.link,a.agent,rooms));
  assert.equal(dotDirectRoomId(a.link,rooms),reserved);
  assert.equal(dotDirectRoomId(b.link,rooms),undefined);
  assert.equal(finishDotWake(invite,a.link,a.agent,rooms),undefined);
  const resume={...invite,usedAt:null,dotWake:mailbox};
  assert.equal(reserveDotChat(resume,rooms),reserved);
  assert.equal(resume.dotCreateRoom,false);
  assert.notEqual(reserveDotChat({...resume,agentId:b.agent.id},rooms),reserved);
  assert.equal(rooms.length,1);
  assert.equal(dotDirectRoomId(a.link,[{...rooms[0],memoryProjectId:'project'}]),undefined);
});

pairingTest('approval, heartbeat and Gmail delivery are never shown as a signed reply', () => {
  const {link}=paired();
  const progress=()=>dotSetupProgress(publicAgentLink(link));
  link.capabilities.push('own-profile-sync');
  assert.match(progress(),/Waiting for first check-in.*Profile sync unconfirmed.*No signed reply yet/);
  link.lastHeartbeatAt=link.dotProfileSyncedAt=new Date().toISOString();
  assert.match(progress(),/Link verified.*Profile details received.*counts unavailable.*No signed reply yet/);
  link.dotSignedReplyAt=link.lastHeartbeatAt;
  assert.match(progress(),/Signed reply received/);
  assert.equal(dotSetupProgress(publicAgentLink({...link,dotRelay:false})),'');
  revokeAgentLink(link);
  assert.equal(progress(),'');
});

pairingTest('Dot progress counts only accepted records, keeping identities, duplicate sends and revisions separate', () => {
  const {link}=paired();
  link.capabilities.push('own-profile-sync');
  const progress=()=>dotSetupProgress(publicAgentLink(link));
  assert.equal(recordDotTransfer(link,{}, {kind:'attachment-chunk',offset:100}),false);
  const picture={kind:'profile',id:'agent'};
  recordDotTransfer(link,{personality:'A private bio'},picture);
  assert.match(progress(),/Received bio/);
  assert.doesNotMatch(progress(),/synced|profile picture|memory|video|private bio/i);
  recordDotTransfer(link,{avatarImage:'picture data'},picture);
  const project={kind:'project',id:'p',files:['a.png','b.mp4']};
  recordDotTransfer(link,{},project);
  assert.equal(recordDotTransfer(link,{},project),false);
  recordDotTransfer(link,{},{...project,files:['a.png']});
  for(const [id,file] of Object.entries({clip:'clip.mp4',song:'cue.wav',art:'cover.png',link:null})) {
    recordDotTransfer(link,{},{kind:'media',id,file});
  }
  assert.match(progress(),/profile picture, 1 project, 1 project file, 1 image, 1 audio file, 1 video, 1 media link/);
  recordDotTransfer(link,{},{kind:'media',id:'link',file:'second.mp4'});
  assert.match(progress(),/2 videos/);
  assert.doesNotMatch(progress(),/media link/);
  assert.doesNotMatch(JSON.stringify(link.dotTransfer),/clip.mp4|picture data|private bio/);
  assert.equal(publicAgentLink(paired().link).dotSetup.received,undefined);
});

pairingTest('an existing Dot can verify the owner and direct room after the previous relay disappeared', () => {
  const workspace = {}, a = paired(workspace), b = paired(workspace);
  const direct = {id:'room-aabbccdd',name:'Do not include the private title',agentIds:[a.agent.id],createdAt:'2026-12-01'};
  const latest = {...direct,id:'room-'+randomUUID(),updatedAt:'2026-12-04'};
  const unrelated = [{...direct,id:'room-ffeeddcc',archived:true}, {...direct,callId:'call-1'},
    {...direct,agentIds:[a.agent.id,b.agent.id]}, {...direct,agentIds:[b.agent.id]}]
    .map(r=>({...r,updatedAt:'2026-12-10'}));
  assert.equal(dotDirectRoomId(a.link,unrelated),undefined);
  assert.equal(dotDirectRoomId(a.link,[direct]),direct.id);
  const directRoomId = dotDirectRoomId(a.link,[...unrelated,direct,latest]);
  assert.equal(directRoomId,latest.id);
  assert.equal(dotDirectRoomId(a.link,[{...direct,id:'room-12345678\nmore'}]),undefined);
  const ownerId = dotOwnerId(a.link);
  const orientation = dotApiOrientation({}, ownerId, directRoomId);
  const prompt = dotReconnectPrompt({origin,linkId:a.link.id,direct:true,ownerId,directRoomId});
  for (const value of [orientation.ownerId,orientation.directRoomId,a.link.id]) assert.ok(value && prompt.includes(value));
  for (const value of [dotOwnerId(b.link),b.link.id,direct.name,direct.id,a.saved.token,a.link.tokenHash]) assert.ok(!prompt.includes(value));
  assert.doesNotMatch(dotReconnectPrompt({origin,linkId:a.link.id,direct:true,ownerId}),/undefined|direct roomId/);
  revokeAgentLink(a.link);
  assert.equal(dotDirectRoomId(a.link,[direct]),undefined);
});

pairingTest('one reconnect prompt updates the watch only for the matching paired HTTPS Dot', () => {
  const workspace = {};
  const a = paired(workspace), b = paired(workspace);
  assert.equal(savedDotWatch(undefined,undefined),undefined);
  assert.equal(savedDotWatch(a.link,a.agent),undefined);
  const saved = finishDotWake(a.invite,a.link,a.agent);
  delete a.agent.dotWake.routeVersion;
  const watch = savedDotWatch(a.link,a.agent);
  assert.deepEqual(watch,saved);
  const prompt = dotReconnectPrompt({origin, digest:'a'.repeat(64), linkId:a.link.id, watch});
  for (const key of [a.link.id, saved.sender, saved.recipient, saved.subject, 'set-origin', 'dot-inbox', '--route HG1_LINE']) assert.ok(prompt.includes(key));
  for (const key of [b.link.id, a.saved.token, a.link.tokenHash, 'enroll-dot', '#secret']) assert.ok(!prompt.includes(key));
  assert.equal(a.agent.dotWake.routeVersion,undefined);
  assert.equal(savedDotWatch(b.link,a.agent),undefined);
  assert.equal(savedDotWatch(a.link,b.agent),undefined);
  assert.equal(savedDotWatch({...a.link,dotRelay:false},a.agent),undefined);
  assert.equal(savedDotWatch(a.link,{...a.agent,dotWake:{...a.agent.dotWake,linkId:b.link.id}}),undefined);
  revokeAgentLink(a.link);
  assert.equal(savedDotWatch(a.link,a.agent),undefined);
});

pairingTest('a Dot initiative is distinct from an owner send and respects revocation',()=>{
  const {agent,link}=paired();
  link.capabilities.push('tasks');
  agent.autonomy={enabled:true};
  const room={id:randomUUID(),agentIds:[agent.id],messages:[],workMode:'converse'};
  const state={agents:[agent],rooms:[room],agentLinks:[link],settings:{subagents:{enabled:true}}};
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const signer=dotAuthor(privateKey);
  const task={id:'autonomy-'+agent.id,startConversations:true,agentId:agent.id,deliveryRoomId:room.id,prompt:'Choose an activity'};
  const pending=queueConversationCheck({room,agent,connection:link,task,run:{id:randomUUID()},settings:state.settings,invitation:'Independent check-in',queueEvent:queueAgentLinkEvent});
  const page=()=>currentLinkedRoomEventPage({events:link.events},link,[room]);
  const read=()=>dotInboxPage(page(),link,[room],(...args)=>signer.initiative(origin,state,link,...args)).events;
  const [event]=read();
  assert.equal(event.ownerMessage,undefined);
  assert.equal(event.ownerProof,undefined);
  const p=event.initiativeProof;
  const fields=['HG-Dot-v1','initiative',origin,link.id,dotOwnerId(link),room.id,event.id,p.issued,p.expires,createHash('sha256').update(event.text).digest('base64url')];
  const valid=values=>verify(null,Buffer.from(JSON.stringify(values)),publicKey,Buffer.from(p.signature,'base64url'));
  assert.ok(valid(fields));
  assert.ok(!valid(fields.with(1,'message')));
  assert.ok(!valid(fields.with(5,randomUUID())));
  assert.match(dotApiReference,/orientation.policy.workMode is null by design/);
  room.workMode='plan';
  assert.equal(read().length,0);
  room.workMode='converse';
  assert.equal(read().length,1);
  state.settings.subagents.enabled=false;
  assert.equal(read().length,0);
  state.settings.subagents.enabled=true;
  agent.autonomy.enabled=false;
  assert.equal(read().length,0);
  agent.autonomy.enabled=true;
  link.capabilities=link.capabilities.filter(c=>c!=='tasks');
  assert.equal(read().length,0);
  assert.equal(pending.linkedTurn.status,'queued');
});
