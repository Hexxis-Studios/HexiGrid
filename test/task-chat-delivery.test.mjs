import test from 'node:test';
import assert from 'node:assert/strict';
import { deliverTaskOutput } from '../lib/task-chat-delivery.mjs';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

test('scheduled output reaches the chosen room exactly once', () => {
  const agent={id:'agent',name:'Agent'};
  const task={kind:'automation',deliveryRoomId:'room'};
  const run={id:'run-1',output:'Good morning!'};
  const room={id:'room',agentIds:['agent'],messages:[]};
  const args={task,run,agent,rooms:[room],now:()=> '2026-01-01T00:00:00Z'};
  assert.equal(deliverTaskOutput(args).status,'delivered');
  assert.equal(deliverTaskOutput(args).status,'delivered');
  assert.equal(room.messages.length,1);
  assert.equal(room.messages[0].content,'Good morning!');
  assert.equal(room.messages[0].agentId,'agent');
  assert.equal(room.messages[0].taskRunId,'run-1');
  const restored=JSON.parse(JSON.stringify(room));
  assert.equal(deliverTaskOutput({...args,rooms:[restored]}).inserted,false);
  assert.equal(restored.messages.length,1,'a restored room does not receive the same run twice');
});

test('missing, archived, and changed-membership rooms never receive a result', () => {
  const task={kind:'automation',deliveryRoomId:'room'}, agent={id:'agent'}, run={id:'run',output:'Hello'};
  for (const rooms of [[],[{id:'room',archived:true,agentIds:['agent'],messages:[]}],
    [{id:'room',agentIds:['other'],messages:[]}]]) {
    assert.equal(deliverTaskOutput({task,run,agent,rooms,now:()=>''}).status,'unavailable');
    assert.equal(rooms[0]?.messages?.length || 0,0);
  }
  assert.equal(deliverTaskOutput({task:{kind:'assignment',deliveryRoomId:'room'},run,agent,rooms:[],now:()=>''}),null);
});

test('agent-created destinations require the same agent and current conversation access', async () => {
  const source=await readFile(new URL('../server.mjs',import.meta.url),'utf8');
  const block=source.slice(source.indexOf('function agentMaySetTaskChat('),source.indexOf('function currentHealthDiagnostics('));
  const actor={id:'agent'}, link={id:'link',agentId:'agent',status:'connected',capabilities:['messages']};
  let permitted=true, authorizations=0;
  const context=vm.createContext({state:{agentLinks:[link]},connectorPolicy:()=>permitted?null:{denied:true}});
  vm.runInContext(block,context);
  const check=(source,id='agent',kind='automation')=>context.agentMaySetTaskChat(actor,source,id,kind,()=>authorizations++);
  assert.equal(check('room-agent:agent'),true);
  assert.equal(check('agent-link:link'),true);
  assert.equal(check('agent-link:link','other'),false);
  assert.equal(check('agent-link:link','agent','assignment'),false);
  link.capabilities=[]; assert.equal(check('agent-link:link'),false);
  permitted=false; assert.equal(check('room-agent:agent'),false);
  assert.equal(authorizations,6);
});
