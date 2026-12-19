import test from 'node:test';
import assert from 'node:assert/strict';
import {trackInitiativeWorker} from '../lib/room-reply-cancellation.mjs';

test('stop drains queued check-ins and running handoffs without swallowing owner requests', () => {
  const controller = new AbortController();
  const chain = {initiativeTaskId:'garden',status:'running',currentAgentId:'a'};
  trackInitiativeWorker(chain,controller);
  const room = {replyChain:chain,pendingHandoffs:[{messageId:'from'}],messages:[
    {id:'from',initiativeTaskId:'garden',messageType:'agent-handoff',handoffStatus:'pending'},
    {id:'peer',linkedTurn:{ownerMessageId:'from',status:'queued',wakePending:true}},
    {id:'check',linkedTurn:{initiativeTaskId:'other',status:'queued'}},
    {id:'human',linkedTurn:{ownerMessageId:'user',status:'queued'}}
  ]};
  cancelConversationChecks([room],'garden');
  assert.ok(controller.signal.aborted);
  assert.equal(chain.status,'cancelled');
  assert.deepEqual(room.pendingHandoffs,[]);
  assert.equal(room.messages[1].linkedTurn.wakePending,undefined);
  assert.equal(room.messages[2].linkedTurn.status,'queued');
  cancelConversationChecks([room]);
  assert.deepEqual(room.messages.slice(1).map(m=>m.linkedTurn.status),['cancelled','cancelled','queued']);
});
import {configureConversation,availableConversation,invitePeer,cancelConversationChecks,conversationPrompt} from '../lib/room-initiative.mjs';
import {queueConversationCheck,currentLinkedRoomEventPage,prepareLinkedRoomEventPage} from '../lib/linked-room-chat-core.mjs';
import {queueAgentLinkEvent} from '../lib/agent-link.mjs';
import {acceptLinkedRoomReply,queueLinkedRoomTurn} from '../lib/linked-room-chat.mjs';
import {deliverTaskOutput} from '../lib/task-chat-delivery.mjs';
import {createLinkedRoomWaiters} from '../lib/linked-room-wait.mjs';
import {createRoomContinuations} from '../lib/room-continuation.mjs';

function group() {
  const agents=['Amber','Blue','Clay','Dawn'].map(name=>({name,id:name,transport:'agent-link'}));
  const findAgent=id=>agents.find(a=>a.id===id);
  const room={id:'room',agentIds:agents.map(a=>a.id),messages:[],workMode:'converse'};
  const state={rooms:[room]}, task={id:'check',kind:'automation',agentId:'Amber',deliveryRoomId:room.id,initiativeMode:true,prompt:'Check in.'};
  const links=agents.map(a=>({id:'link-'+a.id,agentId:a.id,capabilities:['messages','tasks'],status:'connected',events:[],nextSequence:1}));
  const ctx={state,canSetConversation:()=>true};
  configureConversation(task,{startConversations:true},ctx);
  const run={id:'run',output:'Blue, how is the garden?'};
  const check=()=>queueConversationCheck({room,task,run,agent:agents[0],connection:links[0],queueEvent:queueAgentLinkEvent,invitation:conversationPrompt(room,agents[0],findAgent,false)});
  const answer=(i,text)=>acceptLinkedRoomReply({rooms:[room],connection:links[i],agent:agents[i],findAgent,body:{roomId:room.id,eventId:links[i].events.at(-1).id,text}});
  return {room,task,agents,links,findAgent,ctx,run,check,answer};
}

test('owner opt-in is bound to membership, project, mode and idle room',()=>{
  const {room,task,ctx}=group();
  const ready=()=>availableConversation(task,room,new Map());
  assert.ok(ready());
  assert.throws(()=>configureConversation(task,{startConversations:true},{state:ctx.state}));
  room.memoryProjectId='different'; assert.ok(!ready()); delete room.memoryProjectId;
  room.workMode='plan'; assert.ok(!ready()); room.workMode='converse';
  room.replyChain={status:'waiting'}; assert.ok(!ready()); delete room.replyChain;
  room.agentIds.push('extra'); assert.ok(!ready()); room.agentIds.pop();
  configureConversation(task,{startConversations:false},ctx); assert.ok(!ready());
});

test('real room dispatch from a task result to a paired peer and back without an owner message',async()=>{
  const {room,task,agents,links,findAgent,run,answer}=group();
  const delivery=deliverTaskOutput({task,run,agent:agents[0],rooms:[room],now:()=>new Date().toISOString()});
  const continuations=createRoomContinuations({rooms:()=>[room],turns:new Map(),findAgent,
    save:async()=>structuredClone(room),publish:()=>{},validate:agent=>assert.ok(room.agentIds.includes(agent.id)),
    queue:(room,agent,chain,transcript)=>queueLinkedRoomTurn({room,agent,connection:links[1],
      requestId:chain.requestId,ownerMessageId:chain.ownerMessageId,transcript,directedHandoff:true})});
  assert.equal((await invitePeer(room,delivery,findAgent,continuations)).started,true);
  await continuations.settled(room);
  assert.equal(links[1].events.length,1);
  assert.match(links[1].events[0].text,/garden/);
  assert.equal(answer(1,'The roses are blooming.').message.content,'The roses are blooming.');
  assert.equal(room.messages[0].handoffStatus,'answered');
  assert.ok(!room.messages.some(m=>m.role==='user'));
  assert.equal(await invitePeer(room,delivery,findAgent,continuations),undefined);
  assert.equal(links[1].events.length,1);
});

test('paired starter may ask, decline or lose access before answering',()=>{
  for (const choice of ['ask','decline','cancel','membership','grant']) {
    const {room,task,check,answer,links}=group();
    check();
    const queued = links[0].events.at(-1);
    assert.equal(queued.metadata.checkIn, 'scheduled');
    assert.equal(queued.metadata.silenceIsAcceptable, true);
    assert.match(queued.text, /room-reply.*room-skip/);
    if (choice==='ask') assert.equal(answer(0,'Blue, how are you?').handoff.message.handoffToAgentId,'Blue');
    else if (choice==='decline') assert.ok(answer(0,'[NO_UPDATE]').abstained);
    else {
      if (choice==='cancel') cancelConversationChecks([room],task.id);
      if (choice==='membership') room.agentIds.pop();
      if (choice==='grant') links[0].capabilities=['messages'];
      assert.equal(currentLinkedRoomEventPage({events:links[0].events},links[0],[room]).events[0].type,'room-message-inactive');
      assert.throws(()=>answer(0,'Blue, how are you?'));
    }
  }
});

test('a contribution during context preparation or offer save cannot reveal another unprepared event',async()=>{
  for (const phase of ['context','save']) {
    const {room,task,agents,links,check}=group();
    const [connection]=links, [agent]=agents, pending=check();
    const other={...room,id:'second-room',messages:[]};
    const next=queueConversationCheck({room:other,agent,connection,task:{...task,deliveryRoomId:other.id},
      run:{id:'other-run'},queueEvent:queueAgentLinkEvent,invitation:'Independent second chat'});
    const result={events:[connection.events[0]],nextAfter:1,limit:1,hasMore:true};
    const update=()=>room.messages.push({role:'agent',agentId:'Blue',content:'I already finished that.'});
    const page=await prepareLinkedRoomEventPage({result,connection,rooms:[room,other],
      buildContext:async()=>{if (phase==='context') update();return ()=> 'Original context';},
      save:async()=>{if (phase==='save') update();}});
    assert.equal(page.events[0].type,'room-message-inactive',phase);
    assert.equal(page.events[0].text,'');
    assert.equal(page.hasMore,true);
    assert.equal(page.nextAfter,1);
    assert.equal(next.linkedTurn.offeredAt,undefined);
    assert.throws(()=>acceptLinkedRoomReply({rooms:[room],agent,connection,body:{
      eventId:pending.linkedTurn.eventId,roomId:room.id,text:'Blue, please repeat it.'}}),/no longer available/);
  }
});

test('an unrelated system notice preserves a queued check-in and a repeated response cannot create another handoff',()=>{
  const {room,check,answer,links}=group();
  const pending=check();
  room.messages.push({role:'system',content:'Link is available.'});
  assert.equal(currentLinkedRoomEventPage({events:links[0].events},links[0],[room]).events[0].type,'room-message');
  const text='Blue, how are you?';
  const first=answer(0,text);
  assert.ok(first.handoff);
  assert.equal(first.checkIn,'scheduled');
  room.messages.push({role:'user',content:'Hold on.'});
  const retry=answer(0,text);
  assert.equal(retry.duplicate,true);
  assert.equal(retry.checkIn,undefined);
  assert.equal(pending.linkedTurn.status,'completed');
  assert.equal(room.messages.filter(m=>m.messageType==='agent-handoff').length,1);
});

test('only the original check-in decision counts, including signed silence after retained events roll over',()=>{
  for (const text of ['[NO_UPDATE]','[NO_REPLY]','The herbs are growing.']) {
    const {room,check,agents,links,task,findAgent}=group();
    const pending=check(), [agent]=agents, [connection]=links;
    for (let i=0;i<500;i++) queueAgentLinkEvent(connection,{text:'Other traffic'});
    assert.ok(!connection.events.some(event=>event.id===pending.linkedTurn.eventId));
    const body={roomId:room.id,eventId:pending.linkedTurn.eventId,text,checkIn:'autonomous'};
    const reply=()=>acceptLinkedRoomReply({rooms:[room],connection,agent,body,findAgent});
    assert.equal(reply().checkIn,'scheduled');
    assert.equal(reply().checkIn,undefined);
    // A peer handoff can carry its parent's task ID. It is a
    // separate response, never proof that another starter was handled.
    const source={id:'follow-up',role:'agent',agentId:agents[1].id,messageType:'agent-handoff',
      handoffToAgentId:agent.id,initiativeTaskId:task.id,content:'How is the garden?'};
    room.messages.push(source);
    const peer=queueLinkedRoomTurn({room,connection,agent,requestId:'next',ownerMessageId:source.id,
      transcript:source.content,directedHandoff:true});
    Object.assign(peer.linkedTurn,{initiativeTaskId:task.id,initiativeMembers:[...room.agentIds].sort()});
    assert.equal(acceptLinkedRoomReply({rooms:[room],connection,agent,findAgent,
      body:{...body,eventId:peer.linkedTurn.eventId,text:'Watered.'}}).checkIn,undefined);
  }
});

test('an accepted iLands email releases the correct waiter without creating a signed handoff',async()=>{
  const {room,agents,links}=group();
  room.messages.push({role:'user',id:'owner',content:'Hi'});
  const pending=queueLinkedRoomTurn({room,connection:links[0],agent:agents[0],requestId:'turn',ownerMessageId:'owner',transcript:'Hi'});
  const eventId=pending.linkedTurn.eventId;
  const waiters=createLinkedRoomWaiters();
  const result=waiters.wait({room,eventId,requestId:'turn'});
  acceptLinkedRoomReply({rooms:[room],connection:links[0],agent:agents[0],email:true,body:{roomId:room.id,eventId,text:'Blue, how are you?'}});
  waiters.changed();
  const {message}=await result;
  assert.equal(message.delivery,'ilands-email');
  assert.equal(message.handoffToAgentId,undefined);
});
