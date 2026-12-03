import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
test('host sequence is submitted once, browser stops owning generation, and Stop uses recovered request',async()=>{
  const room={id:'qa',agentIds:['external','local'],messages:[]};
  const people=[{id:'external',transport:'agent-link'},{id:'local',transport:'local-opencode'}];
  const state={data:{rooms:[room],agents:people}};const input={value:'Harmless QA',focus(){}};const calls=[];
  const context=vm.createContext({state,$:()=>input,activeRoom:()=>room,agent:id=>people.find(item=>item.id===id),modelInfo:()=>null,isStandaloneBrowser:()=>false,AbortController,crypto:{randomUUID},notify(){},window:{},document:{addEventListener(){},querySelectorAll(){return [];},querySelector(){return null;}},
    api:async(url,options={})=>{calls.push(url);if(url.endsWith('/turns')){const body=JSON.parse(options.body);assert.deepEqual(body.agentIds,['external','local']);return {room:{...room,replyChain:{requestId:body.requestId,status:'waiting',index:0,agentIds:body.agentIds}}};}if(url.endsWith('/stop')){assert.equal(JSON.parse(options.body).requestId,room.replyChain.requestId);room.replyChain.status='cancelled';return {stopped:true};}if(url==='/api/rooms')return {rooms:[room]};throw Error('Unexpected route');}});
  vm.runInContext(await readFile(new URL('../public/chat-ui.js',import.meta.url),'utf8'),context);vm.runInContext('renderRooms=()=>{};renderAll=()=>{};',context);
  await context.sendChat({preventDefault(){}});assert.equal(state.chatTurn,null);assert.equal(room.replyChain.status,'waiting');assert.equal(calls.length,1);
  await context.stopChat();assert.equal(room.replyChain.status,'cancelled');
});

test('a mixed browser and host turn sends the saved parent to both responders', async () => {
  const room = { id: 'qa', agentIds: ['browser', 'host'], messages: [] };
  const profiles = [{ id: 'browser', model: 'web' }, { id: 'host', model: 'local' }];
  const input = { value: 'Please continue.', focus() {} };
  const calls = [];
  let browserParent;
  const context = vm.createContext({ state: { data: { rooms: [room], agents: profiles, settings: {} } }, $: () => input,
    activeRoom: () => room, agent: id => profiles.find(profile => profile.id === id),
    modelInfo: model => ({ browser: model === 'web', remoteModel: model }), isStandaloneBrowser: () => false,
    AbortController, crypto: { randomUUID }, notify() {},
    document: { addEventListener() {}, querySelectorAll: () => [], querySelector: () => null },
    window: { HexiGridBrowserChat: { async completeTurn({ parentMessageId }) { browserParent = parentMessageId; return { content: 'QA browser reply' }; } } },
    api: async (route, {body} = {}) => {
      calls.push({ route, body: body ? JSON.parse(body) : null });
      if (route.endsWith('/messages/user')) return { room: { ...room, messages: [{ id: 'saved-parent', role: 'user', content: calls.at(-1).body.content }] } };
      return { room, replies: [] };
    }
  });
  vm.runInContext(await readFile(new URL('../public/chat-ui.js', import.meta.url), 'utf8'), context);
  vm.runInContext('renderRooms=()=>{};renderAll=()=>{};', context);
  await context.sendChat({ preventDefault() {} });
  assert.equal(browserParent, 'saved-parent');
  assert.equal(calls[1].body.parentMessageId, 'saved-parent');
  assert.equal(calls[2].route, '/api/rooms/qa/messages');
  assert.equal(calls[2].body.parentMessageId, 'saved-parent');
  assert.equal(calls[2].body.includeUserMessage, false);
  assert.deepEqual(calls[2].body.agentIds, ['host']);
});

test('interrupted room resume uses its saved request and selected owner choice',async()=>{
  const room={id:'qa',replyChain:{requestId:'saved-request',status:'interrupted',interruptedAgentId:'local'}};
  const choice={value:'retry'},calls=[];
  const context=vm.createContext({state:{data:{rooms:[room]}},$:selector=>selector==='#chatResumeChoice'?choice:null,activeRoom:()=>room,window:{},document:{addEventListener(){},querySelectorAll(){return [];},querySelector(){return null;}},
    api:async(url,options)=>{calls.push({url,body:JSON.parse(options.body)});return {room:{...room,replyChain:{...room.replyChain,status:'running'}},resumed:true};},
    renderRooms(){},notify(){},encodeURIComponent});
  vm.runInContext(await readFile(new URL('../public/chat-ui.js',import.meta.url),'utf8'),context);
  await context.resumeRoomReply();
  assert.deepEqual(calls,[{url:'/api/rooms/qa/resume',body:{requestId:'saved-request',choice:'retry'}}]);
});

test('Stop cancels each pending paired request after the local sequence finishes', async () => {
  const room={id:'qa',replyChain:{status:'completed'},messages:[
    {linkedTurn:{requestId:'paired-one',status:'queued'}},
    {linkedTurn:{requestId:'paired-two',status:'queued'}},
    {linkedTurn:{requestId:'paired-one',status:'queued'}}]};
  const calls=[], notices=[];
  const context=vm.createContext({state:{data:{rooms:[room]}},activeRoom:()=>room,window:{},AbortController,
    document:{addEventListener(){},querySelectorAll(){return [];},querySelector(){return null;}},
    api:async(url,options)=>{if(url==='/api/rooms')return {rooms:[room]};calls.push(JSON.parse(options.body).requestId);return {stopped:true};},
    notify:(...args)=>notices.push(args)});
  vm.runInContext(await readFile(new URL('../public/chat-ui.js',import.meta.url),'utf8'),context);
  vm.runInContext('renderRooms=()=>{};',context);
  await context.stopChat();
  assert.deepEqual(calls,['paired-one','paired-two']);
  assert.match(notices.at(-1)[0],/stopped/);
});
