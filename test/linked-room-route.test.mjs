import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {acceptLinkedRoomReply,queueLinkedRoomTurn} from '../lib/linked-room-chat.mjs';

test('signed room route records an exact paired Link no-reply choice',async()=>{
  const source=await readFile(new URL('../lib/agent-link-routes.mjs',import.meta.url),'utf8');
  const start=source.indexOf("if (method === 'POST' && pathname === '/agent-link/v1/rooms/reply')");
  const end=source.indexOf("if (method === 'POST' && pathname === '/agent-link/v1/messages')",start);
  assert.ok(start>=0&&end>start);
  const agent={id:'agent',name:'QA agent'},connection={id:'link',agentId:'agent',status:'connected',capabilities:['messages'],events:[],nextSequence:1};
  const room={id:'room',name:'QA',agentIds:['agent'],messages:[{id:'owner',role:'user',content:'QA'}]};
  const pending=queueLinkedRoomTurn({room,connection,agent,requestId:'turn',ownerMessageId:'owner',transcript:'Owner: QA'});
  const state={rooms:[room]},receipts=[],responses=[];let saved=0,changed=0;
  const context=vm.createContext({method:'POST',pathname:'/agent-link/v1/rooms/reply',body:{roomId:'room',eventId:pending.linkedTurn.eventId,abstain:true},connection,state,
    requireAgentLinkCapability(_connection,capability){assert.equal(capability,'messages');},connectorPolicy:()=>null,findAgent:()=>agent,
    pendingRoomReplies:new WeakMap(),acceptLinkedRoomReply,addReceipt:item=>receipts.push(item),saveState:async()=>{saved++;},ctx:{onRoomChanged:()=>changed++},json:(_res,status,result)=>responses.push({status,result}),res:{}});
  const result=await vm.runInContext(`(async()=>{${source.slice(start,end)}})()`,context);
  assert.equal(result,true);assert.equal(responses[0].status,201);assert.equal(responses[0].result.abstained,true);assert.equal(pending.linkedTurn.status,'abstained');
  assert.equal(saved,1);assert.equal(changed,1);assert.equal(receipts[0].action,'room:link-abstain');
  assert.equal(connection.lastSignedReplyAt,undefined);
  room.messages.push({id:'followup',role:'user',content:'One more question'});
  const next=queueLinkedRoomTurn({room,connection,agent,requestId:'next',ownerMessageId:'followup',transcript:'Owner: One more question'});
  context.body={roomId:room.id,eventId:next.linkedTurn.eventId,text:'One more answer'};
  const send=()=>vm.runInContext(`(async()=>{${source.slice(start,end)}})()`,context);
  await send();
  assert.equal(responses.at(-1).status,201);
  assert.ok(Number.isFinite(Date.parse(connection.lastSignedReplyAt)));
  const received=connection.lastSignedReplyAt;
  await send();
  assert.equal(connection.lastSignedReplyAt,received);
  assert.equal(saved,2);
});
