import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createRoomEvents} from '../lib/room-events.mjs';
import {currentNeuralMapTypes} from '../lib/neural-map-types.mjs';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';

const roomEventCode = source => 'const pendingRoomResponders = new Map(), isHostBrowser = () => false; let roomEventStream = null, standaloneRoomEventsStarted = false, roomRefreshPending = false, roomRefreshRunning = false, roomSnapshotToCheck = null;'+source.slice(source.indexOf('function startRoomEvents()'),source.indexOf('function isCallTranscriptRoom('));

test('chat activity keeps an older assignment visible when it receives a new update', async () => {
  const source = await readFile(new URL('../public/chat-ui.js', import.meta.url), 'utf8');
  const selection = source.slice(source.indexOf('const taskActivityTime'), source.indexOf('const taskUpdates'));
  const tasks = [5, 4, 3, 2, 1].map(id => ({ id, originRoomId: 'room', createdAt: `2026-11-0${id}` }));
  tasks[4].updatedAt = '2026-11-06';
  tasks.push({ id: 6, originRoomId: 'other', updatedAt: '2026-11-07' });
  const visible = vm.runInNewContext(`${selection} recentAssignments.map(task => task.id)`, {
    state: { data: { tasks } }, selectedRoom: { id: 'room' }
  });
  assert.deepEqual(Array.from(visible), [1, 5, 4, 3]);
  assert.deepEqual(tasks.map(task => task.id), [5, 4, 3, 2, 1, 6]);
});

function response(){const res=new EventEmitter();res.chunks=[];res.writeHead=()=>{};res.write=value=>{res.chunks.push(value);return true;};res.end=()=>{res.ended=true;res.emit('close');};return res;}
test('room stream sends only invalidation and stops immediately when session is revoked',()=>{
 let allowed=true; const events=createRoomEvents({authorized:()=>allowed,headers:()=>({})});
 const res=response(); assert.equal(events.subscribe({},res),true);events.publish();
 events.publish('room-assignments-changed'); events.publish('agent-profiles-changed'); events.publish('agent-skills-changed'); events.publish('agent-memory-changed'); events.publish('ignored');
 assert.deepEqual(res.chunks,['retry: 3000\n\n','event: rooms-changed\ndata: {}\n\n','event: room-assignments-changed\ndata: {}\n\n','event: agent-profiles-changed\ndata: {}\n\n','event: agent-skills-changed\ndata: {}\n\n','event: agent-memory-changed\ndata: {}\n\n']);
 allowed=false;events.publish(); assert.equal(res.ended,true);assert.equal(res.chunks.length,6);
 const denied=response();assert.equal(events.subscribe({},denied),false);assert.equal(denied.chunks.length,0);
});
test('closed and slow views are cleaned without buffering conversation events',()=>{
 const events=createRoomEvents({authorized:()=>true,headers:()=>({})});const res=response();events.subscribe({},res);res.emit('close');events.publish();assert.equal(res.chunks.length,1);
 const slow=response();events.subscribe({},slow);slow.write=()=>false;events.publish();assert.equal(slow.ended,true);
});
test('browser push waits for an active turn and coalesces invalidations without model calls',async()=>{
 const source=await readFile(new URL('../public/chat-ui.js',import.meta.url),'utf8');
 const state={data:{rooms:[]},chatTurn:{}};const handlers={};let calls=0, renders=0;
 const context=vm.createContext({state,isStandaloneBrowser:()=>false,document:{addEventListener(){}},window:{addEventListener(){},dispatchEvent(){}},CustomEvent:class {},setTimeout,clearTimeout,
  EventSource:class {addEventListener(name,handler){handlers[name]=handler;}},
  api:async url=>{assert.equal(url,'/api/rooms');calls++;return {rooms:['saved-reply']};}});
 vm.runInContext(roomEventCode(source),context);context.renderRooms=()=>{renders++;};context.startRoomEvents();
 handlers['rooms-changed']();handlers['rooms-changed']();assert.equal(calls,0);
 state.chatTurn=null;await context.applyRoomEvents();assert.equal(calls,1);assert.equal(renders,1);assert.deepEqual(state.data.rooms,['saved-reply']);
});
test('opening and reconnecting the room stream invalidates memory and skill views', async () => {
 const source=await readFile(new URL('../public/chat-ui.js',import.meta.url),'utf8');
 const handlers={}, events=[];
 const context=vm.createContext({state:{data:{rooms:[],agents:[],agentLinks:[]},chatTurn:{}},isStandaloneBrowser:()=>false,
  document:{addEventListener(){}},window:{addEventListener(){},dispatchEvent(event){events.push(event.type);}},
  CustomEvent:class {constructor(type){this.type=type;}},EventSource:class {addEventListener(name,handler){handlers[name]=handler;}},
  api:async()=>({tasks:[],agents:[],agentLinks:[]}),clearTimeout(){},setTimeout(){return 1;},renderAll(){}});
 vm.runInContext(roomEventCode(source),context);context.startRoomEvents();
 handlers.open();assert.deepEqual(events,['hexigrid:skills-changed','hexigrid:memory-changed']);
 events.length=0;
 handlers.open();assert.deepEqual(events,['hexigrid:skills-changed','hexigrid:memory-changed']);
});
test('startup verifies the exact bootstrap snapshot and reconnect still reads current rooms', async () => {
  const source = await readFile(new URL('../public/chat-ui.js', import.meta.url), 'utf8');
  const state = { data:{ rooms:['bootstrap'], roomSnapshot:'opaque', agents:[], agentLinks:[] }, chatTurn:null };
  const events = {}, reads = [];
  const roomSyncEvents = [];
  const context = vm.createContext({ state, isStandaloneBrowser:() => false,
    document:{addEventListener(){}},window:{addEventListener(){},dispatchEvent(event){ if (event.type === 'hexigrid:rooms-synced') roomSyncEvents.push(event.type); }},
    CustomEvent:class { constructor(type) { this.type = type; } },
    EventSource:class { addEventListener(name,handler) { events[name] = handler; } },
    clearTimeout(){},setTimeout(){return 1;},renderAll(){},renderRooms(){},
    async api(url,options) {
      if (url !== '/api/rooms') return { tasks:[], agents:[], agentLinks:[] };
      reads.push(options?.headers['x-hexigrid-room-snapshot']);
      return reads.length === 1 ? { unchanged:true } : { rooms:['after reconnect'] };
    }
  });
  vm.runInContext(roomEventCode(source),context);
  context.startRoomEvents();
  events.open();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(reads,['opaque']);
  assert.deepEqual(state.data.rooms,['bootstrap']);
  assert.equal(roomSyncEvents.length,0);
  events.open();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(reads,['opaque',undefined]);
  assert.deepEqual(state.data.rooms,['after reconnect']);
  assert.equal(roomSyncEvents.length,1);
});
test('an arriving refresh cannot replace room state after a new send starts',async()=>{
 const source=await readFile(new URL('../public/chat-ui.js',import.meta.url),'utf8');
 const state={data:{rooms:['owner-turn']},chatTurn:null};let release;let calls=0;
 const context=vm.createContext({state,document:{addEventListener(){}},window:{addEventListener(){},dispatchEvent(){}},CustomEvent:class {},api:async()=>{calls++;if(calls===1)await new Promise(resolve=>release=resolve);return {rooms:['saved']};}});
 vm.runInContext(roomEventCode(source),context);context.renderRooms=()=>{};vm.runInContext('roomRefreshPending=true',context);
 const running=context.applyRoomEvents();state.chatTurn={};release();await running;
 assert.deepEqual(state.data.rooms,['owner-turn']);state.chatTurn=null;await context.applyRoomEvents();assert.deepEqual(state.data.rooms,['saved']);
});

test('assignment invalidations fetch current tasks and coalesce while a fetch is pending', async () => {
 const source=await readFile(new URL('../public/chat-ui.js',import.meta.url),'utf8');
 const state={data:{rooms:[],tasks:[],taskRuns:[{id:'old',status:'completed'}]}};const handlers={};let release;let calls=0;
 const context=vm.createContext({state,isStandaloneBrowser:()=>false,document:{addEventListener(){}},window:{addEventListener(){},dispatchEvent(){}},CustomEvent:class {},setTimeout,clearTimeout,
  EventSource:class {addEventListener(name,handler){handlers[name]=handler;}},
  api:async route=>{assert.equal(route,'/api/tasks');calls++;if(calls===1)await new Promise(resolve=>release=resolve);const status=calls===1?'running':'completed';return {tasks:[{status}],runs:[{id:'recent',status}]};}});
 vm.runInContext(roomEventCode(source),context);context.renderRooms=()=>{};context.startRoomEvents();
 const running=context.refreshRoomAssignments();
 handlers['room-assignments-changed']();handlers['room-assignments-changed']();
 assert.equal(calls,1);release();await running;
 assert.equal(calls,2);assert.equal(state.data.tasks[0].status,'completed');
 assert.deepEqual(Array.from(state.data.taskRuns,run=>[run.id,run.status]),[['recent','completed'],['old','completed']]);
});

test('task updates survive a workspace replacement and retry after a temporary failure', async () => {
 const source=await readFile(new URL('../public/chat-ui.js',import.meta.url),'utf8');
 const state={data:{rooms:[],tasks:[]}}, handlers={};let visibility,release,calls=0;
 const context=vm.createContext({state,isStandaloneBrowser:()=>false,setTimeout,clearTimeout,
  document:{hidden:false,addEventListener(name,handler){if(name==='visibilitychange') visibility=handler;}},
  window:{addEventListener(){},dispatchEvent(){}},CustomEvent:class {},
  EventSource:class {addEventListener(name,handler){handlers[name]=handler;}},
  api:async route=>{assert.equal(route,'/api/tasks');calls++;if(calls===1) await new Promise(resolve=>release=resolve);
   if(calls===2) throw Error('temporary failure');return {tasks:[{id:'current'}]};}});
 vm.runInContext(roomEventCode(source),context);context.renderRooms=()=>{};context.startRoomEvents();
 const running=context.refreshRoomAssignments();state.data={rooms:[],tasks:[]};release();await running;
 assert.equal(calls,2);assert.equal(state.data.tasks.length,0);
 visibility();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(calls,3);assert.equal(state.data.tasks[0].id,'current');
});

test('a failed task refresh retries while the chat stays visible', async () => {
 const source=await readFile(new URL('../public/chat-ui.js',import.meta.url),'utf8');
 const state={data:{tasks:[{id:'old'}]}}, timers=[];let calls=0;
 const context=vm.createContext({state,document:{hidden:false},window:{dispatchEvent(){}},CustomEvent:class {},
  clearTimeout(){},setTimeout(fn,delay){timers.push({fn,delay});return timers.length;},
  api:async()=>{calls++;if(calls===1)throw Error('temporary');return {tasks:[{id:'new'}]};},renderRooms(){}});
 vm.runInContext(roomEventCode(source),context);
 await context.refreshRoomAssignments();
 assert.equal(state.data.tasks[0].id,'old');assert.equal(timers[0].delay,5000);
 timers[0].fn();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(state.data.tasks[0].id,'new');assert.equal(calls,2);
});

test('a failed signed room refresh retries even when no more events arrive', async () => {
 const source=await readFile(new URL('../public/chat-ui.js',import.meta.url),'utf8');
 const state={data:{rooms:[]}}, events={}, timers=[];
 let calls=0;
 const context=vm.createContext({state,isStandaloneBrowser:()=>false,document:{hidden:false,addEventListener(){}},
  window:{addEventListener(){},dispatchEvent(){}},CustomEvent:class {},renderRooms(){},
  EventSource:class {addEventListener(name,handler){events[name]=handler;}},
  clearTimeout(){},setTimeout(fn,delay){timers.push({fn,delay});return timers.length;},
  api:async()=>{if(++calls===1)throw Error('temporary disconnect');return {rooms:['signed answer']};}});
 vm.runInContext(roomEventCode(source),context);context.startRoomEvents();
 events['rooms-changed']();
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(timers.length,1); assert.equal(timers[0].delay,5000);
 timers[0].fn();
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(state.data.rooms,['signed answer']);assert.equal(calls,2);
});

test('Link roster invalidation updates chat creation metadata and the open media library only when changed', async () => {
 const source=await readFile(new URL('../public/chat-ui.js',import.meta.url),'utf8');
 const state={activeView:'media',data:{media:[],agents:[],agentLinks:[]}};
 const media=[{id:'media-msg-linked', messageId:'msg-linked', linkedRecordId:'record'}];
 let list=0;
 const context=vm.createContext({state,document:{hidden:false,querySelector:()=>({open:true})},
  clearTimeout(){},setTimeout(){return 1;},renderAll(){},renderLinkedAgentMedia(){list++;},
  api:async url=>{assert.equal(url,'/api/agents?includeLinks=1&includeMedia=1');return {agents:[],agentLinks:[],media:structuredClone(media)};}});
 vm.runInContext(roomEventCode(source),context);
 await context.refreshAgentProfiles();assert.deepEqual(state.data.media,media);
 await context.refreshAgentProfiles();assert.equal(list,1);
 media.length=0;await context.refreshAgentProfiles();assert.equal(list,2);assert.equal(state.data.media.length,0);
});

test('profile invalidation refreshes registered agents and links while retaining the current conversation', async () => {
 const source=await readFile(new URL('../public/chat-ui.js',import.meta.url),'utf8');
 const rooms=[{id:'room',agentIds:['existing']}];
 const state={data:{rooms,agents:[{id:'existing',name:'Old'}],agentLinks:[],settings:{owner:{displayName:'Old owner'}}}};
 const nextAgents=[{id:'existing',name:'New',avatarImage:'image'},{id:'added',name:'Added'}];
 const nextLinks=[{id:'link',agentId:'added'}];
 let renders=0;
 const context=vm.createContext({state,document:{hidden:false},clearTimeout(){},setTimeout(){return 1;},renderAll:(options)=>{renders++;assert.equal(options.preserveCommunication,true);},api:async route=>{
   assert.equal(route,'/api/agents?includeLinks=1');
   return {agents:nextAgents,agentLinks:nextLinks,owner:{displayName:'Updated owner',avatarImage:'photo'}};
 }});
 vm.runInContext(roomEventCode(source),context);
 await context.refreshAgentProfiles();
 assert.equal(state.data.rooms,rooms);
 assert.equal(state.data.agents,nextAgents);
 assert.equal(state.data.agentLinks,nextLinks);
 assert.equal(state.data.settings.owner.displayName,'Updated owner');
 assert.equal(renders,1);
});

test('saving owner name or photo emits a content-free profile invalidation', async () => {
 const source=await readFile(new URL('../server.mjs',import.meta.url),'utf8');
 const block=source.slice(source.indexOf('let savedRoomAssignmentRevision'),source.indexOf('\nfunction addActivity('));
 const emitted=[]; const state={tasks:[],agents:[],agentLinks:[],agentSkills:[],memories:[],settings:{owner:{displayName:'Owner',avatarImage:'old'}}};
 const context=vm.createContext({state,currentNeuralMapTypes,activePluginRuns:[],startupReadOnly:false,enqueueStateSave:async()=>{},roomEvents:{publish:event=>emitted.push(event)}});
 vm.runInContext(block,context);
 await context.saveState(); emitted.length=0;
 state.settings.owner.avatarImage='new'; await context.saveState();
 assert.deepEqual(emitted,['agent-profiles-changed']);
 emitted.length=0; state.settings.owner.displayName='New name'; await context.saveState();
 assert.deepEqual(emitted,['agent-profiles-changed']);
 emitted.length=0; await context.saveState(); assert.equal(emitted.length,0);
 state.settings.activeGoal={title:'Private fixture goal'}; await context.saveState();
 assert.deepEqual(emitted,['workspace-context-changed']);
});

test('roster supplies owner identity and workspace context only to an authenticated owner', async () => {
 const source=await readFile(new URL('../server.mjs',import.meta.url),'utf8');
 const block=source.slice(source.indexOf('  if (pathname === "/api/agents" && method === "GET")'),source.indexOf('  if (pathname === "/api/agents" && method === "POST")'));
 const helper=source.slice(source.indexOf('function workspaceContextSettings()'),source.indexOf('function saveState(options'));
 const statuses=source.slice(source.indexOf('function publicHarnessStatuses()'),source.indexOf('async function runConnectedHarness('));
 const state={agents:[],agentLinks:[],harnessConnections:[],settings:{activeGoal:{title:'Owner goal'},owner:{displayName:'Owner',avatarImage:'image',privateField:'not exposed'}}};
 for (const authorized of [true,false]) {
  const context=vm.createContext({pathname:'/api/agents',method:'GET',req:{},res:{},url:new URL('http://localhost/api/agents?includeLinks=1'),state,
   currentNeuralMapTypes,authenticatedMemoryOwner:()=>authorized,publicAgent:x=>x,publicAgentLink:x=>x,json:(_res,_status,body)=>body});
  context.detectedHarnesses=[];
  const result=vm.runInContext(`${helper}\n${statuses}\n(()=>{${block}})()`,context);
  assert.equal(Array.isArray(result.harnesses),authorized);
  assert.equal(Boolean(result.workspaceContext),authorized);
  assert.equal(Boolean(result.owner),authorized);
  if (authorized) { assert.equal(result.owner.displayName,'Owner'); assert.equal(result.owner.privateField,undefined); assert.equal(result.workspaceContext.activeGoal.title,'Owner goal'); }
 }
});

test('refreshing a changed goal preserves an in-progress owner draft', async () => {
 const source=await readFile(new URL('../public/view-renderers.js',import.meta.url),'utf8');
 const code=source.slice(source.indexOf('  function renderAccess('),source.indexOf('  function receiptStanding('));
 const settings={activeGoal:{title:'Saved goal'},subagents:{},goalHistory:[]};
 const input={value:'',defaultValue:''};
 const render=vm.runInNewContext(`${code}\nrenderAccess`);
 const args={state:{data:{settings,policyCatalog:{workModes:[],approvalProfiles:[]}}},$:s=>s==='#goalInput'?input:{},escapeHtml:String,workMode:()=>null,approvalProfile:()=>null};
 render(args);
 assert.equal(input.value,'Saved goal');
 input.value='Unsaved draft';
 settings.activeGoal={title:'Current saved goal'};
 render(args);
 assert.equal(input.value,'Unsaved draft');
 assert.equal(input.defaultValue,'Current saved goal');
});

test('profile events coalesce and a failed refresh retries when the page returns', async () => {
 const source=await readFile(new URL('../public/chat-ui.js',import.meta.url),'utf8');
 const state={data:{agents:[],agentLinks:[],rooms:[]}}; const handlers={}; let visibility; let release; let calls=0;
 const context=vm.createContext({state,isStandaloneBrowser:()=>false,
  document:{hidden:false,addEventListener(name,handler){if(name==='visibilitychange')visibility=handler;}},
  window:{addEventListener(){},dispatchEvent(){}},CustomEvent:class {},
  EventSource:class {addEventListener(name,handler){handlers[name]=handler;}},
  clearTimeout(){},setTimeout(){return 1;},renderAll(){},api:async route=>{
   assert.equal(route,'/api/agents?includeLinks=1'); calls++;
   if(calls===1) {
    await new Promise(resolve=>release=resolve);
    return {agents:[{id:'stale'}],agentLinks:[{id:'removed-link'}]};
   }
   if(calls===2) throw new Error('temporary failure');
   return {agents:[{id:'current'}],agentLinks:[]};
  }});
 vm.runInContext(roomEventCode(source),context);context.startRoomEvents();
 const first=context.refreshAgentProfiles(); handlers['agent-profiles-changed'](); handlers['agent-profiles-changed']();
 assert.equal(calls,1); release(); await first; assert.equal(calls,2);
 assert.equal(state.data.agents.length,0,'a superseded response is never rendered');
 assert.equal(state.data.agentLinks.length,0,'a superseded response cannot restore a removed Link');
 visibility(); await new Promise(resolve=>setImmediate(resolve));
 assert.equal(calls,3); assert.equal(state.data.agents[0].id,'current');
});

test('profile refresh retries a temporary failure without waiting for a visibility change', async () => {
 const source=await readFile(new URL('../public/chat-ui.js',import.meta.url),'utf8');
 const state={data:{agents:[],agentLinks:[],rooms:[]}}; let scheduled; let calls=0;
 const context=vm.createContext({state,document:{hidden:false},clearTimeout(){},setTimeout(fn,delay){scheduled={fn,delay};return 1;},renderAll(){},
  api:async()=>{if(++calls===1)throw Error('temporary');return {agents:[{id:'agent',name:'Updated'}],agentLinks:[]};}});
 vm.runInContext(roomEventCode(source),context);
 await context.refreshAgentProfiles();
 assert.equal(scheduled.delay,5000);
 scheduled.fn(); await new Promise(resolve=>setImmediate(resolve));
 assert.equal(calls,2); assert.equal(state.data.agents[0].name,'Updated');
});

test('an incomplete roster does not mix new profiles with stale connections', async () => {
 const source=await readFile(new URL('../public/chat-ui.js',import.meta.url),'utf8');
 const state={data:{agents:[{id:'old'}],agentLinks:[{id:'old-link'}],rooms:[]}}; let retry; let calls=0;
 const context=vm.createContext({state,document:{hidden:false},clearTimeout(){},setTimeout(fn){retry=fn;return 1;},renderAll(){},
  api:async()=>++calls===1?{agents:[{id:'partial'}]}:{agents:[{id:'new'}],agentLinks:[{id:'new-link'}]}});
 vm.runInContext(roomEventCode(source),context); await context.refreshAgentProfiles();
 assert.equal(state.data.agents[0].id,'old'); assert.equal(state.data.agentLinks[0].id,'old-link');
 retry(); await new Promise(resolve=>setImmediate(resolve));
 assert.equal(state.data.agents[0].id,'new'); assert.equal(state.data.agentLinks[0].id,'new-link');
});

test('skill changes refresh the map and defer the skills list while editing', async () => {
 const source=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
 const code=source.slice(source.indexOf('let pendingSkillListRefresh = false;'),source.indexOf("window.addEventListener('pageshow'",source.indexOf("let pendingSkillListRefresh")));
 const handlers={}; const documentHandlers={}; let maps=0, lists=0;
 const editor={closest:()=>true,matches:()=>true};
 const state={activeView:'neural',memoryRecall:{refresh(){lists++;}}};
 const context=vm.createContext({state,neuralMapActiveAgentId:'agent-a',neuralMapSourceAgentId:'agent-a',loadNeuralMapSources(){maps++;},
  window:{addEventListener(name,handler){handlers[name]=handler;}},
  document:{hidden:false,activeElement:editor,addEventListener(name,handler){documentHandlers[name]=handler;}},
  setTimeout(fn){queueMicrotask(fn);return 1;},clearTimeout(){}});
 vm.runInContext(code,context); handlers['hexigrid:skills-changed'](); await Promise.resolve(); assert.equal(maps,1);
 state.activeView='skills'; handlers['hexigrid:skills-changed'](); assert.equal(lists,0);
 context.document.activeElement=null; documentHandlers.focusout(); await Promise.resolve(); assert.equal(lists,1);
 state.activeView='neural'; handlers['hexigrid:memory-changed'](); await Promise.resolve(); assert.equal(maps,2);
 state.activeView='memory'; context.document.activeElement=editor;
 handlers['hexigrid:memory-changed'](); assert.equal(lists,1);
 context.document.activeElement=null; documentHandlers.focusout();
 await new Promise(resolve=>setImmediate(resolve)); assert.equal(lists,2);
});

test('a failed memory-list refresh stays pending and retries automatically', async () => {
 const source=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
 const code=source.slice(source.indexOf('let pendingSkillListRefresh = false;'),source.indexOf("window.addEventListener('pageshow'",source.indexOf("let pendingSkillListRefresh")));
 const handlers={}, timers=new Map(); let nextTimer=0, calls=0;
 const context=vm.createContext({state:{activeView:'memory',memoryRecall:{refresh(){return ++calls===1?Promise.resolve(false):Promise.resolve(true);}}},
  window:{addEventListener(name,fn){handlers[name]=fn;}},document:{hidden:false,activeElement:null,addEventListener(){}},
  setTimeout(fn,delay){const id=++nextTimer;timers.set(id,{fn,delay});return id;},clearTimeout(id){timers.delete(id);}});
 vm.runInContext(code,context); handlers['hexigrid:memory-changed']();
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(calls,1); assert.equal(vm.runInContext('pendingMemoryListRefresh',context),true);
 const [id,retry]=[...timers.entries()][0]; assert.equal(retry.delay,5000); timers.delete(id); retry.fn();
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(calls,2); assert.equal(vm.runInContext('pendingMemoryListRefresh',context),false);
});

test('agent interface refreshes owner notes as well as facts when memory changes', async () => {
 const source=await readFile(new URL('../public/agent-interface.js',import.meta.url),'utf8');
 const code=source.slice(source.indexOf('  let skillsPending = false;'),source.indexOf('  async function refreshRoster()'));
 let store='notes', calls=0;
 const context=vm.createContext({memoryRecall:{refresh(){calls++;}}, document:{hidden:false,activeElement:null,
  querySelector(){return {value:store};}},clearTimeout(){},setTimeout(){return 1;}});
 vm.runInContext(code,context);
 vm.runInContext('memoriesPending = true; refreshChangedMemories()',context); assert.equal(calls,1);
 await new Promise(resolve=>setImmediate(resolve));
 store='facts'; vm.runInContext('memoriesPending = true; refreshChangedMemories()',context); assert.equal(calls,2);
 await new Promise(resolve=>setImmediate(resolve));
 store='skills'; vm.runInContext('memoriesPending = true; refreshChangedMemories()',context); assert.equal(calls,2);
});

test('agent interface keeps failed memory refreshes pending and retries', async () => {
 const source=await readFile(new URL('../public/agent-interface.js',import.meta.url),'utf8');
 const code=source.slice(source.indexOf('  let skillsPending = false;'),source.indexOf('  async function refreshRoster()'));
 let calls=0, scheduled;
 const context=vm.createContext({memoryRecall:{refresh(){return ++calls===1?Promise.resolve(false):Promise.resolve(true);}},
  document:{hidden:false,activeElement:null,querySelector(){return {value:'notes'};}},
  setTimeout(fn,delay){scheduled={fn,delay};return 1;},clearTimeout(){}});
 vm.runInContext(code,context); vm.runInContext('memoriesPending = true; refreshChangedMemories()',context);
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(calls,1); assert.equal(vm.runInContext('memoriesPending',context),true); assert.equal(scheduled.delay,5000);
 scheduled.fn(); await new Promise(resolve=>setImmediate(resolve));
 assert.equal(calls,2); assert.equal(vm.runInContext('memoriesPending',context),false);
});

test('saved skill changes emit an invalidation without exposing skill content', async () => {
 const source=await readFile(new URL('../server.mjs',import.meta.url),'utf8');
 const code=source.slice(source.indexOf("let savedRoomAssignmentRevision = '[]';"),source.indexOf('function addActivity('));
 const events=[]; const state={tasks:[],agents:[],agentLinks:[],agentSkills:[],settings:{}};
 const context=vm.createContext({state,currentNeuralMapTypes,activePluginRuns:[],startupReadOnly:false,
  enqueueStateSave:async()=>{},roomEvents:{publish(event){events.push(event);}}});
 vm.runInContext(code,context); await context.saveState(); events.length=0;
 state.agentSkills.push({id:'skill-1',agentId:'agent-1',lineageId:'lineage-1',revisions:[{text:'private'}]});
 await context.saveState(); assert.deepEqual(events,['agent-skills-changed']);
 events.length=0; await context.saveState(); assert.deepEqual(events,[]);
 state.agentSkills[0].revisions.push({text:'updated'}); await context.saveState();
 assert.deepEqual(events,['agent-skills-changed']);
});

test('saved owner notes notify other memory and map views without exposing content', async () => {
 const source=await readFile(new URL('../server.mjs',import.meta.url),'utf8');
 const code=source.slice(source.indexOf("let savedRoomAssignmentRevision = '[]';"),source.indexOf('function addActivity('));
 const events=[]; const state={tasks:[],agents:[],agentLinks:[],agentSkills:[],memories:[],settings:{}};
 const context=vm.createContext({state,currentNeuralMapTypes,activePluginRuns:[],startupReadOnly:false,enqueueStateSave:async()=>{},roomEvents:{publish(event){events.push(event);}}});
 vm.runInContext(code,context); await context.saveState(); events.length=0;
 state.memories.push({id:'note',agentId:'agent',content:'private',revisions:[]});
 await context.saveState(); assert.deepEqual(events,['agent-memory-changed']);
 events.length=0; state.memories[0].revisions.push({content:'private update'});
 await context.saveState(); assert.deepEqual(events,['agent-memory-changed']);
 events.length=0; await context.saveState(); assert.deepEqual(events,[]);
});

test('an unlinked task change notifies open views without publishing task content', async () => {
 const source=await readFile(new URL('../server.mjs',import.meta.url),'utf8');
 const code=source.slice(source.indexOf("let savedRoomAssignmentRevision = '[]';"),source.indexOf('function addActivity('));
 const events=[], state={tasks:[],agents:[],agentLinks:[],agentSkills:[],settings:{}};
 const context=vm.createContext({state,currentNeuralMapTypes,activePluginRuns:[],startupReadOnly:false,enqueueStateSave:async()=>{},roomEvents:{publish(event){events.push(event);}}});
 vm.runInContext(code,context);await context.saveState();events.length=0;
 state.tasks.push({id:'task-qa',status:'paused',updatedAt:'2026-01-01',prompt:'private task instructions'});
 await context.saveState();assert.deepEqual(events,['room-assignments-changed']);
});

test('task view refresh waits until its focused controls are left', async () => {
 const source=await readFile(new URL('../public/task-ui.js',import.meta.url),'utf8');
 const code=source.slice(source.indexOf('let pendingTaskViewRefresh = false;'),source.indexOf('function renderTasks()'));
 const handlers={},documentHandlers={};let renders=0;
 const context=vm.createContext({state:{activeView:'tasks'},document:{hidden:false,activeElement:{closest(){return true;}},addEventListener(name,fn){documentHandlers[name]=fn;}},
  window:{addEventListener(name,fn){handlers[name]=fn;}},setTimeout(fn){fn();},renderTasks(){renders++;}});
 vm.runInContext(code,context);handlers['hexigrid:tasks-synced']();assert.equal(renders,0);
 context.document.activeElement=null;documentHandlers.focusout();assert.equal(renders,1);
});

test('bursts of memory and skill changes schedule one map refresh', async () => {
 const source=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
 const code=source.slice(source.indexOf('let pendingSkillListRefresh = false;'),source.indexOf("window.addEventListener('pageshow'",source.indexOf("let pendingSkillListRefresh")));
 const handlers={}; let pending; let maps=0; const state={activeView:'neural'};
 const context=vm.createContext({state,neuralMapActiveAgentId:'agent-a',neuralMapSourceAgentId:'',loadNeuralMapSources(){maps++;},
  window:{addEventListener(name,handler){handlers[name]=handler;}},document:{addEventListener(){},hidden:false},
  setTimeout(fn){pending=fn;return 1;},clearTimeout(){pending=null;}});
 vm.runInContext(code,context);
 handlers['hexigrid:memory-changed'](); handlers['hexigrid:skills-changed'](); handlers['hexigrid:memory-changed']();
 assert.equal(maps,0); pending(); assert.equal(maps,1);
});
