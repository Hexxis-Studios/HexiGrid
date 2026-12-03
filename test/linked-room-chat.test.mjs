import test from 'node:test';
import assert from 'node:assert/strict';
import { queueLinkedRoomTurn, acceptLinkedRoomReply } from '../lib/linked-room-chat.mjs';
import { isLinkedRoomAgent, selectLinkedRoomConnection, currentLinkedRoomEventPage } from '../lib/linked-room-chat-core.mjs';

test('cancelled, completed, expired and archived room wakes advance the cursor without delivering stale work', () => {
 const connection={id:'link',agentId:'agent',status:'connected',capabilities:['messages']};
 const event={id:'event',sequence:4,type:'room-message',text:'old request',metadata:{roomId:'room'}};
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
function fixture(agentIds=['agent','second']) {
 const agent={id:'agent',name:'QA'};
 const connection={id:'link',agentId:'agent',status:'connected',capabilities:['messages'],events:[],nextSequence:1};
 const room={id:'room',name:'QA room',agentIds,messages:[{id:'owner-message',role:'user',content:'QA'}]};
 const queued=queueLinkedRoomTurn({room,connection,agent,requestId:'request',transcript:'You: QA',ownerMessageId:'owner-message'});
 return {room,connection,agent,queued,body:{roomId:'room',eventId:queued.linkedTurn.eventId,text:'QA reply'}};
}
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
