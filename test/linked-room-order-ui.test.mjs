import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';

test('browser-owned group turn continues after delivering a paired message without waiting for it',async()=>{
  const source=await readFile(new URL('../public/chat-ui.js',import.meta.url),'utf8');
  const nodes=new Map(),$=id=>{if(!nodes.has(id))nodes.set(id,{value:'',focus(){}});return nodes.get(id);};
  const document={addEventListener(){},querySelector(){return null;}};
  const people=[{id:'paired',name:'External',transport:'agent-link'},{id:'local',name:'Local',transport:'local-opencode'}];
  const room={id:'qa',agentIds:people.map(item=>item.id),messages:[]},state={data:{agents:people,rooms:[room]},activeRoomId:room.id};
  const calls=[];
  const context=vm.createContext({state,$,document,window:{addEventListener(){}},isStandaloneBrowser:()=>true,AbortController,DOMException,crypto:{randomUUID},activeRoom:()=>room,agent:id=>people.find(item=>item.id===id),modelInfo:()=>null,notify(){} ,
    api:async(url,options={})=>{
      calls.push(url);
      if(url.endsWith('/messages/user')){room.messages.push({id:'owner',role:'user',content:'Harmless QA'});return {room};}
      if(url.endsWith('/messages')){
        const id=JSON.parse(options.body).agentIds[0];
        if(id==='paired'){const queued={id:'pending',linkedTurn:{eventId:'external-event',status:'queued'}};room.messages.push(queued);return {room,replies:[queued]};}
        assert.equal(id,'local');return {room};
      }
      if(url.includes('/wait?'))throw new Error('Group delivery must not wait for a paired agent.');
      if(url==='/api/rooms')return {rooms:[room]};
      throw new Error('Unexpected route');
    }});
  vm.runInContext(source,context);vm.runInContext('renderRooms=()=>{};renderAll=()=>{};',context);
  $('#chatInput').value='Harmless QA';await context.sendChat({preventDefault(){}});
  assert.equal(calls.filter(url=>url.endsWith('/messages')).length,2,'the local participant gets its turn without waiting for the Link');
  assert.equal(calls.some(url=>url.includes('/wait?')),false);
  assert.equal(state.chatTurn,null);
});

test('responder selection preserves existing order and appends newly selected agents',async()=>{
  const source=await readFile(new URL('../public/chat-ui.js',import.meta.url),'utf8');
  const document={addEventListener(){},querySelector(){return null;}};
  const room={id:'qa',agentIds:['external'],messages:[]};let saved;
  const context=vm.createContext({document,window:{addEventListener(){}},activeRoom:()=>room,$$:()=>[{dataset:{agentToggle:'local'}},{dataset:{agentToggle:'external'}}],notify(){},api:async(_url,options)=>{saved=JSON.parse(options.body);return {room:{...room,agentIds:saved.agentIds}};}});
  vm.runInContext(source,context);vm.runInContext('renderRooms=()=>{};',context);await context.updateRoomAgents();
  assert.deepEqual(saved.agentIds,['external','local']);
});
