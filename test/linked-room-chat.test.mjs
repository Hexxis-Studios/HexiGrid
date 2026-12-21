import test from 'node:test';
import assert from 'node:assert/strict';
import { queueLinkedRoomTurn, acceptLinkedRoomReply } from '../lib/linked-room-chat.mjs';
import { isLinkedRoomAgent, selectLinkedRoomConnection, currentLinkedRoomEventPage, linkedRoomAttachments, prepareLinkedRoomEventPage, recordLinkedRoomAcknowledgment, recordLinkedRoomEventOffers } from '../lib/linked-room-chat-core.mjs';
import { prepareChatAttachments } from '../public/chat-attachments.mjs';
import { chatWorkMode, initializeChatWorkModes } from '../public/chat-work-mode.mjs';

test('desktop chat work controls are included and served by the app shell', async () => {
  const { isGuestShellAsset } = await import('../lib/static-assets.mjs');
  const { readFile } = await import('node:fs/promises');
  const page = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  for (const file of ['chat-work.js', 'chat-work-mode.mjs', 'chat-ui.js', 'task-ui.js']) {
    assert.ok(page.includes('src="/' + file + '"'), file);
    assert.ok(isGuestShellAsset('/' + file), file);
    assert.ok((await readFile(new URL('../public/' + file, import.meta.url))).length);
  }
});

test('a paired agent can send a named reaction without exposing control text or replaying the action', () => {
  const f = fixture();
  const body = { ...f.body, text: 'MARBLE 😊\n[[react:smile]]' };
  const input = { ...f, rooms: [f.room], body };
  assert.equal(acceptLinkedRoomReply(input).message.content, 'MARBLE 😊');
  assert.equal(acceptLinkedRoomReply(input).duplicate, true);
  assert.deepEqual(f.room.messages[0].reactions, [{ actor: 'agent:agent', emoji: '😄' }]);
  assert.throws(() => acceptLinkedRoomReply({ ...input, body: { ...body, text: 'MARBLE 😊\n[[react:heart]]' } }), /different reply/);
});

test('a paired agent can react without a chat bubble and retry the same signed reply', () => {
 for (const email of [false, true]) {
  const f = fixture();
  const body = { ...f.body, text: '[[react:🎉]]' };
  const input = { ...f, rooms: [f.room], body, email };
  assert.equal(acceptLinkedRoomReply(input).message, null);
  assert.deepEqual(f.room.messages[0].reactions, [{ actor: 'agent:agent', emoji: '🎉' }]);
  assert.equal(f.room.messages.length, 2);
  assert.equal(acceptLinkedRoomReply(input).duplicate, true);
  assert.throws(() => acceptLinkedRoomReply({ ...input, body: { ...body, text: '[[react:👍]]' } }), /different reply/);
 }
});

test('legacy mixed agent modes become one mode without increasing their capabilities', () => {
 const mixed = { agentIds:['first','second'], defaultWorkMode:'build', agentWorkModes:{first:'research'} };
 const direct = { agentIds:['first'], defaultWorkMode:'research', agentWorkModes:{first:'build'} };
 initializeChatWorkModes({settings:{workMode:'research'},rooms:[mixed,direct]});
 assert.equal(chatWorkMode(mixed),'plan');
 assert.equal(chatWorkMode(direct),'build');
 assert.deepEqual(mixed.agentWorkModes,{first:'research'});
});

test('cancelled, completed, expired and archived room wakes advance the cursor without delivering stale work', () => {
 const connection={id:'link',agentId:'agent',status:'connected',capabilities:['messages']};
 const event={id:'event',sequence:4,type:'room-message',text:'old request',metadata:{roomId:'room',workMode:'converse'}};
 const pending={linkedTurn:{eventId:'event',linkId:'link',status:'queued',expiresAt:'2030-01-01T00:00:00Z'}};
 const room={id:'room',agentIds:['agent'],messages:[pending]};
 const page={events:[event],nextAfter:4,hasMore:false};
 const read=()=>currentLinkedRoomEventPage(page,connection,[room],Date.parse('2026-01-01'));
 assert.equal(read().events[0].text,'old request');
 for(const status of ['cancelled','completed']) { pending.linkedTurn.status=status; const result=read(); assert.equal(result.events[0].type,'room-message-inactive'); assert.equal(result.events[0].text,''); assert.equal(result.nextAfter,4); }
 pending.linkedTurn.status='queued'; pending.linkedTurn.expiresAt='2025-01-01T00:00:00Z'; assert.equal(read().events[0].type,'room-message-inactive');
 pending.linkedTurn.expiresAt='2030-01-01T00:00:00Z'; room.archived=true; assert.equal(read().events[0].type,'room-message-inactive');
 assert.equal(event.text,'old request', 'stored history is preserved');
});

test('room wakes with a missing turn, missing room, or removed authority keep only their sequence', () => {
 const f=fixture();
 const [event]=f.connection.events;
 const page={events:[event],nextAfter:event.sequence,hasMore:false};
 const read=(rooms=[f.room])=>currentLinkedRoomEventPage(page,f.connection,rooms);
 const assertInactive=result=>{
   assert.equal(result.nextAfter,event.sequence);
   const [wake]=result.events;
   assert.equal(wake.sequence,event.sequence);
   assert.equal(wake.type,'room-message-inactive');
   assert.equal(wake.text,'');
   assert.deepEqual(wake.metadata,{});
 };
 assert.equal(read().events[0],event);
 assertInactive(read([]));
 assertInactive(read([{...f.room,messages:[]}]));
 assertInactive(read([{...f.room,agentIds:['second']}]));
 f.connection.capabilities=[];
 assertInactive(read());
 f.connection.capabilities=['messages'];
 f.connection.status='revoked';
 assertInactive(read());
 assert.match(event.text,/You: QA/);
});
import { handoffFingerprint } from '../lib/room-handoff.mjs';
function fixture(agentIds=['agent','second'], defaultWorkMode) {
 const agent={id:'agent',name:'QA'};
 const connection={id:'link',agentId:'agent',status:'connected',capabilities:['messages'],events:[],nextSequence:1};
 const room={id:'room',name:'QA room',agentIds,defaultWorkMode,messages:[{id:'owner-message',role:'user',content:'QA'}]};
 const queued=queueLinkedRoomTurn({room,connection,agent,requestId:'request',transcript:'You: QA',ownerMessageId:'owner-message'});
 return {room,connection,agent,queued,body:{roomId:'room',eventId:queued.linkedTurn.eventId,text:'QA reply'}};
}
test('room attachment access follows the exact user parent, original files and current recipient grant', async () => {
  const { room, connection, agent } = fixture();
  const previous = connection.events[0];
  const files = await prepareChatAttachments([{name:'a.txt', data:'YQ=='}, {name:'b.txt', data:'Yg=='}]);
  const owner = { id:'new', role:'user', content:'Review', attachmentRecipients:[agent.id],
    attachments:files.map(({data, ...item}) => item) };
  room.messages.push(owner);
  const queued = queueLinkedRoomTurn({room, connection, agent, requestId:'more', transcript:'You: Review', ownerMessageId:owner.id});
  const event = connection.events.at(-1);
  assert.deepEqual(linkedRoomAttachments(room, connection, previous), []);
  assert.deepEqual(linkedRoomAttachments(room, connection, event), owner.attachments);
  assert.equal(event.metadata.attachments, undefined);
  const {linkedTurn} = queued;
  for (const [target, prop, changed] of [
    [connection,'status','stale'], [connection,'status','revoked'], [connection,'status','disconnected'],
    [connection,'capabilities',[]], [connection,'events',[]], [connection,'id','other'],
    [room,'archived',true], [room,'agentIds',[]], [room,'memoryProjectId','other'],
    [queued,'agentId','second'], [owner,'role','agent'], [owner,'attachmentRecipients',['second']],
    [owner,'memoryProjectId','other'], [owner,'id','other'], [owner,'attachments',[]],
    [linkedTurn,'status','cancelled'], [linkedTurn,'status','completed'], [linkedTurn,'requestId','other'],
    [linkedTurn,'expiresAt','invalid'], [linkedTurn,'ownerMessageId','owner-message'],
    [event.metadata,'roomId','other'], [event.metadata,'ownerMessageId','other'], [event.metadata,'attachmentIds','other']
  ]) {
    const value = target[prop];
    target[prop] = changed;
    assert.deepEqual(linkedRoomAttachments(room, connection, event), [], prop);
    target[prop] = value;
  }
  assert.deepEqual(linkedRoomAttachments(room, connection, event, Date.parse(linkedTurn.expiresAt)), []);
  owner.attachments.push({...owner.attachments[0], id:'file-' + crypto.randomUUID()});
  assert.equal(linkedRoomAttachments(room, connection, event).length, 2);
  const pending = structuredClone({room,connection});
  const active = await prepareLinkedRoomEventPage({result:{events:[pending.connection.events.at(-1)]},
    connection:pending.connection, rooms:[pending.room], save:async () => {}});
  assert.deepEqual(active.events[0].metadata.attachments, owner.attachments.slice(0, 2));
  assert.equal(active.events[0].metadata.attachmentIds, undefined);
  assert.equal(pending.connection.events.at(-1).metadata.attachments, undefined);
  const page = await prepareLinkedRoomEventPage({ result:{events:[event]}, connection, rooms:[room],
    save:async () => { owner.attachmentRecipients = []; } });
  assert.equal(page.events[0].metadata.attachments, undefined);
  assert.equal(page.events[0].metadata.attachmentIds, undefined);
  assert.doesNotMatch(page.events[0].text, /a\.txt|room-attachment/);
});

test('late or unrelated acknowledgments never update a room request', () => {
  const {room, connection, queued} = fixture();
  const event = { ...connection.events[0], acknowledgedAt: queued.linkedTurn.expiresAt };
  assert.equal(recordLinkedRoomAcknowledgment([room], connection, event), false);
  event.acknowledgedAt = queued.createdAt;
  assert.equal(recordLinkedRoomAcknowledgment([room], { ...connection, agentId: 'second' }, event), false);
  assert.equal(recordLinkedRoomAcknowledgment([{ ...room, archived: true }], connection, event), false);
  queued.linkedTurn.status = 'cancelled';
  assert.equal(recordLinkedRoomAcknowledgment([room], connection, event), false);
  assert.equal(queued.linkedTurn.acknowledgedAt, undefined);
});

test('current private context is assembled on delivery, never stored with the queued event', async () => {
  const {room,connection,queued} = fixture();
  const event = connection.events[0];
  const options = {result:{events:[event]},connection,rooms:[room],save:async()=>{},
    buildContext:async()=>()=> 'Current scoped reference'};
  const page = await prepareLinkedRoomEventPage(options);
  assert.match(page.events[0].text,/Current scoped reference/);
  assert.doesNotMatch(event.text,/Current scoped reference/);
  assert.ok(queued.linkedTurn.offeredAt);
  const cancelled = await prepareLinkedRoomEventPage({...options,buildContext:async()=>{
    queued.linkedTurn.status = 'cancelled';
    return () => 'No longer authorized';
  }});
  assert.equal(cancelled.events[0].type,'room-message-inactive');
  assert.equal(cancelled.events[0].text,'');
});
test('a paired Link is detected even when its profile still has a local transport label',()=>{
 const agent={id:'agent',name:'QA',transport:'browser'};
 const connection={id:'link',agentId:'agent',status:'connected',capabilities:['messages']};
 assert.equal(isLinkedRoomAgent(agent,[connection]),true);
 assert.equal(isLinkedRoomAgent(agent,[{...connection,capabilities:['status']}]),false);
 assert.equal(isLinkedRoomAgent({...agent,transport:'ilands-link'},[]),true);
});
test('room dispatch selects the most recently active message Link for an agent',()=>{
 const agent={id:'agent'};
 const older={id:'older',agentId:'agent',status:'connected',capabilities:['messages'],lastHeartbeatAt:'2026-11-14T10:00:00.000Z'};
 const newer={id:'newer',agentId:'agent',status:'connected',capabilities:['messages'],lastHeartbeatAt:'2026-11-15T10:00:00.000Z'};
 assert.equal(selectLinkedRoomConnection(agent,[older,newer]),newer);
 assert.equal(selectLinkedRoomConnection(agent,[newer,{...older,status:'revoked'}]),newer);
 assert.equal(selectLinkedRoomConnection(agent,[{...newer,capabilities:['status']}]),null);
 const records = {...newer,purpose:'profile-return'};
 assert.equal(isLinkedRoomAgent(agent,[records]),false);
 assert.equal(selectLinkedRoomConnection(agent,[older,records]),older);
 assert.equal(selectLinkedRoomConnection(agent,[records]),null);
 assert.equal(selectLinkedRoomConnection(agent,[{...older,authorizationStatus:'revoked'}]),null);
});
test('queued room context and signed reply retain exact identity and idempotency',()=>{
 const f=fixture(); assert.equal(f.connection.events[0].type,'room-message'); assert.equal(f.connection.events[0].metadata.roomId,'room');
 assert.equal(f.connection.events[0].metadata.roomParticipation,'group'); assert.equal(f.connection.events[0].metadata.silenceIsAcceptable,true);
 assert.match(f.queued.content,/saved in the paired Link queue/);
 assert.equal(queueLinkedRoomTurn({...f,requestId:'request',transcript:'You: QA',ownerMessageId:'owner-message'}).id,f.queued.id);
 assert.equal(f.connection.events.length,1);
 const result=acceptLinkedRoomReply({...f,rooms:[f.room]}); assert.equal(result.message.delivery,'signed-link'); assert.equal(f.queued.linkedTurn.status,'completed');
 assert.equal(acceptLinkedRoomReply({...f,rooms:[f.room]}).duplicate,true);
 assert.throws(()=>acceptLinkedRoomReply({...f,rooms:[f.room],body:{...f.body,text:'changed'}}),/different reply/);
});
test('the same paired Link can receive a distinct saved event for a later discussion round',()=>{
 const f=fixture();
 const next=queueLinkedRoomTurn({...f,requestId:'request-round-2',transcript:'You: continue the review',ownerMessageId:'owner-message'});
 assert.notEqual(next.id,f.queued.id);
 assert.equal(f.connection.events.length,2);
 assert.equal(next.linkedTurn.requestId,'request-round-2');
});

test('an email reply fills its existing room turn as plain text and races safely with the Link', () => {
 const f = fixture();
 const text = 'A simple answer.\n\n[[work-mode:build]]';
 const body = { ...f.body, text };
 const result = acceptLinkedRoomReply({ ...f, rooms:[f.room], body, email:true });
 assert.equal(result.message.delivery, 'ilands-email');
 assert.equal(result.message.content, text);
 assert.equal(f.queued.linkedTurn.status, 'completed');
 assert.equal(acceptLinkedRoomReply({ ...f, rooms:[f.room], body }).duplicate, true);
 assert.throws(() => acceptLinkedRoomReply({ ...f, rooms:[f.room], body:{ ...body, text:'Duplicate answer' } }), /different reply/);
});
test('a signed reply can narrow its own chat mode once', () => {
 const f=fixture(['agent'],'build');
 const originalEvent=f.connection.events[0];
 assert.equal(originalEvent.metadata.workMode,'build');
 assert.match(originalEvent.text,/Your work mode in this chat is Build/);
 const body={...f.body,text:'I can plan the changes.\n[[work-mode:plan]]\n[AGREE]'};
 const otherRoom={id:'other',agentIds:['agent'],defaultWorkMode:'build'};
 const result=acceptLinkedRoomReply({...f,rooms:[otherRoom,f.room],body});
 assert.match(result.message.content,/changed to Plan/);
 assert.equal(f.room.workMode,'plan');
 assert.equal(otherRoom.workMode,undefined);
 assert.equal(acceptLinkedRoomReply({...f,rooms:[otherRoom,f.room],body}).duplicate,true);
});
test('a queued Link event reports the current shared mode with its original chat ID', () => {
 const f=fixture(['agent','second'],'research');
 const original=f.connection.events[0];
 f.room.workMode='build';
 const current=currentLinkedRoomEventPage({events:[original]}, f.connection, [f.room]).events[0];
 assert.equal(current.metadata.workMode,'build');
 assert.equal(current.metadata.roomId,f.room.id);
 assert.equal(current.id,original.id);
 assert.match(current.text,/Your work mode in this chat is Build/);
 assert.match(current.text,/Use roomId "room"/);
 assert.doesNotMatch(current.text,/Your work mode in this chat is Research/);
});
test('Converse refreshes private memory and sync guidance with live grants', () => {
 const f=fixture(['agent'],'converse');
 const event=f.connection.events[0];
 const read=()=>currentLinkedRoomEventPage({events:[event]}, f.connection,[f.room]).events[0].text;
 assert.doesNotMatch(read(), /memory\.search|neural-map\.memory\.create/);
 f.connection.capabilities.push('memory-read','memory-write','own-profile-sync');
 assert.match(read(), /memory\.search/);
 assert.match(read(), /neural-map\.memory\.create/);
 assert.match(read(), /last confirmed expectedRevision/);
 assert.doesNotMatch(read(), /profile-sync a media record|tasks\.create|goal\.update/);
 f.room.workMode='plan';
 assert.match(read(), /memory\.search/);
 assert.doesNotMatch(read(), /neural-map\.memory\.create|last confirmed expectedRevision/);
});
test('delivery refreshes media, scheduling and approval guidance without changing stored history', async () => {
 const f=fixture(['agent'],'build');
 const event=f.connection.events[0];
 const saved=event.text;
 const options={result:{events:[event]},connection:f.connection,rooms:[f.room],save:async()=>{},settings:{approvalPolicy:'full'}};
 const read=async()=> (await prepareLinkedRoomEventPage(options)).events[0].text;
 f.connection.capabilities.push('own-profile-sync','workbench-tasks');
 assert.match(await read(),/profile-sync a media record/);
 assert.match(await read(),/last confirmed expectedRevision/);
 assert.match(await read(),/tasks\.create/);
 f.room.approvalPolicy='ask';
 assert.doesNotMatch(await read(),/profile-sync a media record/);
 assert.match(await read(),/Always ask/);
 f.room.workMode='plan';
 f.room.approvalPolicy='full';
 assert.doesNotMatch(await read(),/profile-sync a media record|tasks\.create|goal\.update/);
 assert.doesNotMatch(await read(),/last confirmed expectedRevision/);
 f.room.workMode='build';
 f.connection.capabilities=['messages'];
 assert.doesNotMatch(await read(),/profile-sync a media record|tasks\.create/);
 assert.doesNotMatch(await read(),/last confirmed expectedRevision/);
 assert.equal(event.text,saved);
});

test('delivery keeps the actual conversation after guidance and reference material, even when quoting guidance', async () => {
 for (const members of [['agent'], ['agent', 'second']]) {
   const {room, connection} = fixture(members, 'build');
   const [stored] = connection.events;
   const quoted = stored.text.split('\n\n')[1];
   const transcript = 'You: Please explain this quote.\n\n' + quoted + '\nEnd quote.';
   stored.text = stored.text.replace('You: QA', transcript);
   const saved = structuredClone(stored);
   const page = await prepareLinkedRoomEventPage({ result: {events: [stored]}, rooms: [room], connection,
     save: async () => {}, buildContext: async () => {
       room.workMode = 'plan';
       return () => 'Reference notes';
     } });
   const [delivered] = page.events;
   assert.equal(delivered.id, stored.id);
   assert.equal(delivered.metadata.workMode, 'plan');
   assert.ok(delivered.text.indexOf('Your work mode in this chat is Plan') >= 0);
   assert.ok(delivered.text.indexOf('Your work mode in this chat is Plan') < delivered.text.indexOf('Reference notes'));
   assert.ok(delivered.text.includes('Reference notes\n\nConversation:\n' + transcript));
   assert.equal(delivered.text.endsWith('Follow the requested format.'), members.length === 1);
   assert.deepEqual(stored, saved);
 }
});

test('an old queued media hint is removed on delivery after switching to Plan', () => {
 const f=fixture(['agent'],'build');
 f.connection.capabilities.push('own-profile-sync');
 const page={events:f.connection.events};
 const [event]=currentLinkedRoomEventPage(page,f.connection,[f.room]).events;
 const hint=event.text.match(/\nIf asked to create media[^\n]+/)[0];
 const legacy={...event,metadata:{...event.metadata},text:'Original question'+hint+'\n\n'+event.text.slice(event.text.indexOf('Interpret the owner')).replace(hint,'')};
 delete legacy.metadata.guidanceKey;
 f.room.workMode='plan';
 const refreshed=currentLinkedRoomEventPage({events:[legacy]},f.connection,[f.room]).events[0];
 assert.match(refreshed.text,/^Original question\n\nInterpret the owner/);
 assert.doesNotMatch(refreshed.text,/profile-sync a media record|tasks\.create/);
});

test('late paired review appears once without advancing the old discussion or narrowing the mode', () => {
 const f=fixture(['agent'],'build');
 f.queued.linkedTurn.discussionWaitEnded=true;
 const body={...f.body,text:'The proposed diff preserves the preview.\n[[work-mode:plan]]\n[CONTINUE]'};
 const result=acceptLinkedRoomReply({...f,rooms:[f.room],body});
 assert.equal(result.message.content,'The proposed diff preserves the preview.');
 assert.equal(result.handoff,null);
 assert.equal(chatWorkMode(f.room),'build');
 assert.equal(acceptLinkedRoomReply({...f,rooms:[f.room],body}).duplicate,true);
});
test('a one-agent room queues a direct message that calls for a conversational reply',()=>{
 const f=fixture(['agent']);
 assert.equal(f.connection.events[0].metadata.roomParticipation,'direct');
 assert.equal(f.connection.events[0].metadata.replyWhenUseful,true);
 assert.equal(f.connection.events[0].metadata.silenceIsAcceptable,false);
 assert.ok(Date.parse(f.queued.linkedTurn.expiresAt)-Date.parse(f.queued.createdAt)>=90*60*1000-1000);
});
test('a paired agent can explicitly skip an irrelevant group message without blocking its room',()=>{
 const f=fixture(); const body={roomId:'room',eventId:f.queued.linkedTurn.eventId,abstain:true};
 const result=acceptLinkedRoomReply({...f,rooms:[f.room],body});
 assert.equal(result.abstained,true);assert.equal(f.queued.linkedTurn.status,'abstained');assert.equal(f.queued.delivery,'agent-no-reply');
 assert.equal(acceptLinkedRoomReply({...f,rooms:[f.room],body}).duplicate,true);
 assert.throws(()=>acceptLinkedRoomReply({...f,rooms:[f.room],body:{...body,eventId:'foreign-event'}}),/unavailable/);
});
test('inactive room markers cannot strand a current turn behind an old event cursor',()=>{
 const f=fixture();
 const old=f.connection.events[0];
 f.queued.linkedTurn.status='cancelled';
 const ordinary=sequence=>({id:`ordinary-${sequence}`,sequence,type:'message',text:'An unrelated saved event'});
 f.connection.events.push(ordinary(2),ordinary(3));
 f.connection.nextSequence=4;
 const queued=queueLinkedRoomTurn({...f,requestId:'new',transcript:'Current question',ownerMessageId:'owner-message'});
 f.connection.events.push(ordinary(5));
 const page={events:[old,f.connection.events[1]],limit:2,nextAfter:2,hasMore:true};
 const stillFull=currentLinkedRoomEventPage(page,f.connection,[f.room]);
 assert.deepEqual(stillFull.events.map(event=>event.sequence),[1,2],'keep every actionable event ahead of a live turn');
 f.connection.events[2]={...old,sequence:3};
 const resumed=currentLinkedRoomEventPage(page,f.connection,[f.room]);
 assert.deepEqual(resumed.events.map(event=>event.sequence),[2,4]);
 assert.equal(resumed.events[1].id,queued.linkedTurn.eventId);
 assert.equal(resumed.nextAfter,4);
 assert.equal(resumed.hasMore,true);
 assert.equal(resumed.inactiveRoomMarkersOmitted,true);
});
test('an explicitly addressed Link answers or explains, and an offered event remains distinct from an acknowledgment',()=>{
 const f=fixture();
 const owner=f.room.messages[0];
 owner.content='Group review. QA, verify the matching behavior.';
 const turn=queueLinkedRoomTurn({...f,requestId:'addressed',transcript:owner.content,ownerMessageId:owner.id});
 const event=f.connection.events.at(-1);
 assert.equal(event.metadata.replyRequired,true);
 assert.equal(event.metadata.silenceIsAcceptable,false);
 assert.match(event.text,/This turn is addressed to you/);
 assert.equal(recordLinkedRoomEventOffers([f.room],f.connection,{events:[event]}),true);
 assert.ok(turn.linkedTurn.offeredAt);
 assert.equal(turn.linkedTurn.acknowledgedAt,undefined);
 assert.equal(recordLinkedRoomEventOffers([f.room],f.connection,{events:[event]}),false);
 const body={roomId:f.room.id,eventId:event.id};
 for(const answer of [{abstain:true},{text:'[NO_REPLY]'}]) {
   assert.throws(()=>acceptLinkedRoomReply({...f,rooms:[f.room],body:{...body,...answer}}),{status:422});
 }
 const reply=acceptLinkedRoomReply({...f,rooms:[f.room],body:{...body,text:'I need the reference case to verify this.'}});
 assert.equal(reply.message.content,'I need the reference case to verify this.');
 const followUp=queueLinkedRoomTurn({...f,requestId:'later',transcript:owner.content,ownerMessageId:owner.id,followUpRound:true});
 assert.equal(followUp.linkedTurn.replyRequired,undefined);
 assert.equal(f.connection.events.at(-1).metadata.silenceIsAcceptable,true);
});
test('discussion decisions are stored separately and removed from signed room replies',()=>{
 const f=fixture();
 const accepted=acceptLinkedRoomReply({...f,rooms:[f.room],body:{...f.body,text:'A useful result [CONTINUE]'}});
 assert.equal(accepted.message.content,'A useful result');
 assert.equal(f.queued.linkedTurn.discussionDecision,'CONTINUE');
 assert.equal(acceptLinkedRoomReply({...f,rooms:[f.room],body:{...f.body,text:'A useful result [CONTINUE]'}}).duplicate,true);
});
test('a paired agent can finish its turn with no reply marker without leaking protocol text',()=>{
 const f=fixture();
 const accepted=acceptLinkedRoomReply({...f,rooms:[f.room],body:{...f.body,text:'[NO_REPLY]'}});
 assert.equal(accepted.abstained,true);
 assert.equal(f.queued.linkedTurn.status,'abstained');
 assert.equal(f.room.messages.filter(item=>item.delivery==='signed-link').length,0);
 assert.equal(acceptLinkedRoomReply({...f,rooms:[f.room],body:{...f.body,text:'[NO_REPLY]'}}).duplicate,true);
});
test('foreign Link or room cannot use another pending event',()=>{
 const f=fixture(); assert.throws(()=>acceptLinkedRoomReply({...f,rooms:[f.room],connection:{...f.connection,id:'other'}}),/unavailable/);
 assert.throws(()=>acceptLinkedRoomReply({...f,rooms:[f.room],body:{...f.body,roomId:'other'}}),/unavailable/);
 assert.equal(f.room.messages.length,2);
});
test('revocation, membership removal, archive and expiry reject late replies',()=>{
 for(const kind of ['revoked','removed','archived','expired','cancelled']) {const f=fixture();
 if(kind==='revoked') f.connection.status='revoked'; if(kind==='removed') f.room.agentIds=[]; if(kind==='archived')f.room.archived=true;
 if(kind==='expired')f.queued.linkedTurn.expiresAt='2000-01-01T00:00:00.000Z';
 if(kind==='cancelled')f.queued.linkedTurn.status='cancelled';
 assert.throws(()=>acceptLinkedRoomReply({...f,rooms:[f.room]}),/cannot reply|unavailable|expired/); assert.equal(f.room.messages.length,2);
 }
});
test('invalid text never changes a pending request',()=>{
 for(const text of ['', 'x'.repeat(50001)]) {const f=fixture();assert.throws(()=>acceptLinkedRoomReply({...f,rooms:[f.room],body:{...f.body,text}}),/non-empty/);assert.equal(f.queued.linkedTurn.status,'queued');}
});

test('a paired agent does not repeat the same directed question in one handoff chain',()=>{
 const f=fixture();
 const question='Can you review this?';
 const original={id:'first-handoff',role:'agent',agentId:'second',messageType:'agent-handoff',handoffToAgentId:'agent',
  handoffHistory:[handoffFingerprint('agent','second',question)]};
 f.room.messages.push(original);
 f.queued.linkedTurn.ownerMessageId=original.id;
 const result=acceptLinkedRoomReply({...f,rooms:[f.room],body:{...f.body,text:`<hexigrid_handoff to="second">${question}</hexigrid_handoff>`}});
 assert.equal(result.handoff,null);
 assert.equal(result.message.role,'system');
 assert.match(result.message.content,/repeated a question/);
 assert.equal(original.handoffStatus,'answered');
});

test('only direct composer intent can broaden modes, agent requests need confirmation', async () => {
 const {ownerModeIntent,applyAgentChatModeReply}=await import('../public/chat-work-mode.mjs');
 assert.equal(ownerModeIntent('Okay, build it.','plan'),'build');
 assert.equal(ownerModeIntent('Please remind me tomorrow at 9 to call','converse'),'goal');
 assert.equal(ownerModeIntent('pause the goal','converse'),'goal');
 for(const text of ['do not build it','build it?','if approved, build it','tell me how to build it','[[work-mode:build]]','remind me tomorrow'])
   assert.equal(ownerModeIntent(text,'plan'),undefined);
 const room={agentIds:['a'],workMode:'plan'};
 const msg=applyAgentChatModeReply(room,{role:'agent',agentId:'a',content:'Ready.\n[[work-mode:build]]'},'plan');
 assert.equal(room.workMode,'plan');
 assert.deepEqual(msg.modeRequest,{from:'plan',to:'build'});
});

test('a newer owner message leaves a late answer readable without executing its handoff or mode change', () => {
  const f = fixture(['agent','second'],'build');
  f.room.messages.push({id:'next',role:'user',content:'I changed my mind.'});
  const body = {...f.body,text:'Initial suggestion.\n[[work-mode:plan]]\n<hexigrid_handoff to="second">Can you run it?</hexigrid_handoff>\n[CONTINUE]'};
  const result = acceptLinkedRoomReply({...f,rooms:[f.room],body});
  assert.equal(result.handoff,null);
  assert.equal(result.message.content,'Initial suggestion.\nCan you run it?');
  assert.equal(result.message.parentMessageId,'owner-message');
  assert.equal(f.queued.linkedTurn.discussionDecision,undefined);
  assert.equal(chatWorkMode(f.room),'build');
  assert.equal(acceptLinkedRoomReply({...f,rooms:[f.room],body}).duplicate,true);
});
