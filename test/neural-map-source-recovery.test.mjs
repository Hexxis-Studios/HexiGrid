import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

test('the map controller registers its handlers before the app script runs', async () => {
  const source = await readFile(new URL('../public/neural-map-ui.js', import.meta.url), 'utf8');
  const handlers = new Map();
  const register = (name, handler) => handlers.set(name, handler);
  const window = { addEventListener: register };
  const document = {
    addEventListener: register,
    querySelector: selector => selector === '#neuralMapRetry' ? { addEventListener: register } : null
  };
  vm.runInNewContext(source, { window, document });
  assert.equal(typeof handlers.get('message'), 'function');
  assert.equal(typeof handlers.get('click'), 'function');
  assert.equal(typeof window._nmImport, 'function');
});

test('unchanged profile refreshes leave the map alone and active input changes schedule a reread', async () => {
  const source = await readFile(new URL('../public/neural-map-ui.js', import.meta.url), 'utf8');
  const window = new EventTarget();
  window.location = { origin: 'http://localhost' };
  const document = new EventTarget();
  document.querySelector = () => null;
  const sent = [];
  const frame = { dataset:{ready:'true'}, contentWindow:{ postMessage: message => sent.push(message.type) } };
  const state = { activeView:'neural', data:{ agents:[{id:'a',name:'Active'}, {id:'b',name:'Other'}], settings:{} } };
  let reads = 0;
  const context = vm.createContext({ window, document, state, $:() => frame,
    agentListLabel: profile => profile.name, modelInfo:() => null, scheduleNeuralRecordRefresh:() => reads++ });
  vm.runInContext(source + "\nneuralMapActiveAgentId = 'a';", context);
  const sync = () => { context.syncNeuralMapTypes(); context.syncNeuralMapProfiles(); };
  sync();
  state.data.agents = structuredClone(state.data.agents);
  state.data.agents[0].lastSeenAt = Date.now();
  sync();
  assert.deepEqual(sent, ['hexigrid-map-types','sync-buddies']);
  assert.equal(reads, 1);
  state.data.agents[1].name = 'Changed';
  sync();
  assert.equal(sent.length, 3);
  assert.equal(reads, 1);
  state.data.agents[0].rules = 'New rules';
  sync();
  state.data.settings.activeGoal = {title:'Current goal'};
  sync();
  assert.equal(reads, 3);
  assert.equal(sent.length, 3);
});

test('repeated identical activity polls do not replace the live-region caption', async () => {
  const source = await readFile(new URL('../public/neural-map-core/js/main.js', import.meta.url), 'utf8');
  const helper = source.slice(source.indexOf('  function showContextActivity('), source.indexOf("  window.addEventListener('message'", source.indexOf('  function showContextActivity(')));
  const body = source.slice(source.indexOf("      case 'context-activity':"), source.indexOf("      case 'neural-map-memory-result':"));
  const writes = [];
  let text = '';
  const status = { hidden:true, get textContent() { return text; }, set textContent(next) { writes.push(next); text = next; } };
  let pulses = 0;
  const ns = {
    activeBuddy:'fixture', buddyDB:{fixture:{bboBuddyId:'agent'}}, sourceNodes:[{}], activationTarget:0,
    getNode:() => ({label:'Verified context'}), firePulse:() => { pulses++; }
  };
  const context = vm.createContext({ ns, document:{getElementById:() => status}, fluid:{pulse() {}}, Date });
  vm.runInContext(`let played = new Set();\n${helper}\nfunction activity(msg) { switch (msg.type) { ${body} } }`, context);
  const event = { id:'turn', at:Date.now(), finishedAt:null, nodes:['memory'] };
  const message = { type:'context-activity', agentId:'agent', events:[event] };
  context.activity(message);
  context.activity(message);
  assert.equal(writes.length,1);
  assert.match(writes[0], /Active turn.*Verified context/);
  assert.equal(pulses,1);
  assert.equal(status.hidden,false);
  context.activity({ ...message, events:[{ ...event, finishedAt:Date.now() }] });
  assert.match(writes[1], /Last dispatch.*Verified context/);
  context.activity({ ...message, events:[] });
  assert.equal(status.hidden,true);
  assert.equal(writes.length,3);
});

test('the embedded map does not show the standalone first-anchor prompt before profiles arrive', async () => {
  const source = await readFile(new URL('../public/neural-map-core/js/ui.js', import.meta.url), 'utf8');
  const block = source.slice(source.indexOf('  function refreshHUD(ns)'), source.indexOf('  // ── Buddy chips'));
  const emptyState = { hidden: true };
  const context = vm.createContext({
    window: { parent: {} },
    document: { getElementById: id => id === 'map-empty-state' ? emptyState : null },
    renderNodeTypeControls() {}, renderLegend() {}, refreshSearch: null
  });
  vm.runInContext(block, context);
  const map = { activeBuddy: 'initial', buddyDB: { initial: { name: 'Buddy' } }, displayNodes: () => [] };
  context.refreshHUD(map);
  assert.equal(emptyState.hidden, true);
  context.window.parent = context.window;
  context.refreshHUD(map);
  assert.equal(emptyState.hidden, false);
});

test('a failed source keeps that agent’s existing nodes until a successful refresh', async () => {
  const source=await readFile(new URL('../public/neural-map-core/js/main.js',import.meta.url),'utf8');
  const block=source.slice(source.indexOf('  function replaceSourceNodes(message) {'),source.indexOf('  // ── BBO-OS Bridge:'));
  const old={id:'HG:memory-fact:fact',hexigridSource:{kind:'memory-fact',agentId:'agent'}};
  const note={id:'HG:memory-note:note',hexigridSource:{kind:'memory-note',agentId:'agent'}};
  const skill={id:'HG:agent-skill:skill',hexigridSource:{kind:'agent-skill',agentId:'agent'}};
  const other={id:'HG:memory-fact:other',hexigridSource:{kind:'memory-fact',agentId:'different-agent'}};
  const ns={activeBuddy:'a',buddyDB:{a:{bboBuddyId:'agent'}},sourceNodes:[old,note,skill,other],_selected:old,
    setSourceNodes(nodes){this.sourceNodes=nodes;},getNode(id){return this.sourceNodes.find(node=>node.id===id);}};
  const UI={openPanel(node){ns._selected=node;},closePanel(){ns._selected=null;}};
  const context=vm.createContext({ns,NODE_TYPES:{AGENT:{}},EDGE_TYPES:{},UI,Math,Date,Map,Set});
  vm.runInContext(block,context);
  context.replaceSourceNodes({agentId:'agent',nodes:[],preserveSources:['memory-fact','memory-note','agent-skill']});
  assert.deepEqual(Array.from(ns.sourceNodes),[old,note,skill]);
  assert.equal(ns._selected,old);
  context.replaceSourceNodes({agentId:'agent',nodes:[],preserveSources:['memory-note','agent-skill']});
  assert.deepEqual(Array.from(ns.sourceNodes),[note,skill]);
  assert.equal(ns._selected,null);
  context.replaceSourceNodes({agentId:'agent',nodes:[],preserveSources:[]});
  assert.equal(ns.sourceNodes.length,0,'successful empty result removes an outdated node');
});

test('phone re-entry reuses only the same complete map and discards partial or stale reads', async () => {
  const source = await readFile(new URL('../public/neural-map-ui.js', import.meta.url), 'utf8');
  const window = new EventTarget(), document = new EventTarget();
  let revision = 1, warning = '', writes = 0;
  window.location = {origin:'http://localhost'};
  Object.assign(window, {setTimeout, clearTimeout, HexiGridStandalone:{mapRevision:()=>revision}});
  document.querySelector = () => null;
  const frame = {dataset:{ready:'true'}, contentWindow:{postMessage(){writes++;}}};
  const state = {activeView:'neural',data:{agents:[{id:'a',name:'Alpha'},{id:'b',name:'Beta'}],settings:{}}};
  const status = {dataset:{}};
  const context = vm.createContext({window,document,state,AbortController,URLSearchParams,
    $:s=>s==='#neuralMapFrame'?frame:s==='#neuralMapStatus'?status:null,isStandaloneBrowser:()=>true,agentListLabel:p=>p.name,
    modelInfo:()=>null,api:async()=>({facts:[],memories:[],skills:[],archiveWarning:warning})});
  const run = code => vm.runInContext(code,context);
  run(source + "\nneuralMapActiveAgentId='a';neuralMapSourceKey='initial';");
  const current = () => Boolean(context.phoneMapIsCurrent());
  assert.equal(current(), false);
  await context.loadNeuralMapSources();
  assert.equal(status.textContent, 'Alpha · 1 record on this device');
  for(let i=0;i<50;i++) assert.equal(current(),true);
  assert.equal(writes,1);
  run("neuralMapActiveAgentId='b'");
  assert.equal(current(),false);
  run("neuralMapActiveAgentId='a';neuralMapSourceKey='edited'");
  assert.equal(current(),false);
  await context.loadNeuralMapSources();
  assert.equal(current(),true);
  revision++;
  assert.equal(current(),false);
  warning = 'Archive unreadable';
  await context.loadNeuralMapSources();
  assert.equal(current(),false);
  warning = '';
  const pending = context.loadNeuralMapSources();
  revision++;
  await pending;
  assert.equal(current(),false);
  await context.loadNeuralMapSources();
  assert.equal(current(),true);
  run("neuralMapNextSourceRefresh=0");
  assert.equal(current(),false);
});

test('incomplete memory and skill responses retain their corresponding map sources', async () => {
  const source=await readFile(new URL('../public/neural-map-ui.js',import.meta.url),'utf8');
  const block=source.slice(source.indexOf('async function loadNeuralMapSources('),source.indexOf("\nwindow.addEventListener('message'",source.indexOf('async function loadNeuralMapSources(')));
  const sent=[];
  const frame={dataset:{ready:'true'},contentWindow:{postMessage(message){sent.push(message);}}};
  const context=vm.createContext({
    state:{activeView:'neural',data:{agents:[{id:'agent',name:'QA'}],settings:{},agentLinks:[]}},
    neuralMapActiveAgentId:'agent',neuralMapNextSourceRefresh:0,neuralMapSyncGeneration:0,neuralMapSyncController:null,
    neuralMapSourceSyncHintTimer:0,releaseInitialNeuralMap:null,neuralMapSourceAgentId:'',
    window:{location:{origin:'http://localhost'},setTimeout(){return 1;},clearTimeout(){}},
    $:selector=>selector==='#neuralMapFrame'?frame:null,
    agentListLabel:()=> 'QA',modelInfo:()=>null,setNeuralMapStatus(){},readNeuralActivity:async()=>{},
    api:async()=>({}),AbortController,URLSearchParams,Date,Map,Set
  });
  vm.runInContext(block,context);
  await context.loadNeuralMapSources('agent');
  assert.deepEqual(Array.from(sent[0].preserveSources),['memory-fact','memory-note','agent-skill']);
});

test('map refresh replaces revised records and drops denied sources while preserving transient failures', async () => {
  const source=await readFile(new URL('../public/neural-map-ui.js',import.meta.url),'utf8');
  const block=source.slice(source.indexOf('async function loadNeuralMapSources('),source.indexOf("\nwindow.addEventListener('message'",source.indexOf('async function loadNeuralMapSources(')));
  const sent=[];
  const frame={dataset:{ready:'true'},contentWindow:{postMessage(message){sent.push(message);}}};
  let skill={id:'skill-1',name:'Original skill',procedure:'Original procedure',status:'active'};
  let fact={id:'fact-1',text:'Original dated fact',status:'active'};
  let unavailable=false;
  const context=vm.createContext({
    state:{activeView:'neural',data:{agents:[{id:'agent',name:'QA'}],settings:{},agentLinks:[]}},
    neuralMapActiveAgentId:'agent',neuralMapNextSourceRefresh:0,neuralMapSyncGeneration:0,neuralMapSyncController:null,
    neuralMapSourceSyncHintTimer:0,releaseInitialNeuralMap:null,neuralMapSourceAgentId:'',
    window:{location:{origin:'http://localhost'},setTimeout(){return 1;},clearTimeout(){}},
    $:selector=>selector==='#neuralMapFrame'?frame:null,
    agentListLabel:()=> 'QA',modelInfo:()=>null,setNeuralMapStatus(){},readNeuralActivity:async()=>{},
    api:async path=>{
      if (path.includes('/memory-facts?')) {
        if (unavailable) throw Object.assign(new Error('Access denied'), {status:403});
        return {facts:[fact]};
      }
      if (path.includes('/skills?')) {
        if (unavailable) throw Object.assign(new Error('Temporarily unavailable'), {status:503});
        return {skills:[skill]};
      }
      return {memories:[]};
    },
    AbortController,URLSearchParams,Date,Map,Set
  });
  vm.runInContext(block,context);
  await context.loadNeuralMapSources('agent');
  skill={...skill,name:'Updated skill',procedure:'Updated procedure'};
  fact={...fact,text:'Corrected dated fact'};
  await context.loadNeuralMapSources('agent');
  const before=sent[0].nodes.find(node=>node.source==='agent-skill');
  const after=sent[1].nodes.find(node=>node.source==='agent-skill');
  assert.equal(before.label,'Original skill');
  assert.equal(after.id,before.id);
  assert.equal(after.label,'Updated skill');
  assert.match(after.detail,/Updated procedure/);
  const originalFact=sent[0].nodes.find(node=>node.source==='memory-fact');
  const correctedFact=sent[1].nodes.find(node=>node.source==='memory-fact');
  assert.equal(correctedFact.id,originalFact.id);
  assert.match(correctedFact.detail,/Corrected dated fact/);
  assert.doesNotMatch(correctedFact.detail,/Original dated fact/);
  unavailable=true;
  await context.loadNeuralMapSources('agent');
  assert.deepEqual(Array.from(sent[2].preserveSources),['agent-skill']);
  assert.ok(!sent[2].nodes.some(node=>node.source==='memory-fact'));
});

test('a repeated page cursor preserves the prior map source instead of replacing it with partial data', async () => {
  const source=await readFile(new URL('../public/neural-map-ui.js',import.meta.url),'utf8');
  const block=source.slice(source.indexOf('async function loadNeuralMapSources('),source.indexOf("\nwindow.addEventListener('message'",source.indexOf('async function loadNeuralMapSources(')));
  const sent=[];
  const frame={dataset:{ready:'true'},contentWindow:{postMessage(message){sent.push(message);}}};
  const context=vm.createContext({
    state:{activeView:'neural',data:{agents:[{id:'agent',name:'QA'}],settings:{},agentLinks:[]}},
    neuralMapActiveAgentId:'agent',neuralMapNextSourceRefresh:0,neuralMapSyncGeneration:0,neuralMapSyncController:null,
    neuralMapSourceSyncHintTimer:0,releaseInitialNeuralMap:null,neuralMapSourceAgentId:'',
    window:{location:{origin:'http://localhost'},setTimeout(){return 1;},clearTimeout(){}},
    $:selector=>selector==='#neuralMapFrame'?frame:null,
    agentListLabel:()=> 'QA',modelInfo:()=>null,setNeuralMapStatus(){},readNeuralActivity:async()=>{},
    api:async path=>path.includes('/memory-facts?') ? { facts:[], nextCursor:'same' } : path.includes('/skills?') ? { skills:[] } : { memories:[] },
    AbortController,URLSearchParams,Date,Map,Set
  });
  vm.runInContext(block,context);
  await context.loadNeuralMapSources('agent');
  assert.ok(Array.from(sent[0].preserveSources).includes('memory-fact'));
});

test('a hung source request times out and preserves its previous nodes', async () => {
  const source=await readFile(new URL('../public/neural-map-ui.js',import.meta.url),'utf8');
  const block=source.slice(source.indexOf('async function loadNeuralMapSources('),source.indexOf("\nwindow.addEventListener('message'",source.indexOf('async function loadNeuralMapSources(')));
  const sent=[], timers=[], requests=[];
  const frame={dataset:{ready:'true'},contentWindow:{postMessage(message){sent.push(message);}}};
  const context=vm.createContext({
    state:{activeView:'neural',data:{agents:[{id:'agent',name:'QA'}],settings:{},agentLinks:[]}},
    neuralMapActiveAgentId:'agent',neuralMapNextSourceRefresh:0,neuralMapSyncGeneration:0,neuralMapSyncController:null,
    neuralMapSourceSyncHintTimer:0,releaseInitialNeuralMap:null,neuralMapSourceAgentId:'',
    window:{location:{origin:'http://localhost'},setTimeout(fn,delay){timers.push({fn,delay});return timers.length;},clearTimeout(){}},
    $:selector=>selector==='#neuralMapFrame'?frame:null,
    agentListLabel:()=> 'QA',modelInfo:()=>null,setNeuralMapStatus(){},readNeuralActivity:async()=>{},
    api: async (path, options) => {
      requests.push(path);
      if (path.includes('/memory-facts?')) return new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => reject(new Error('aborted')));
      });
      return path.includes('/skills?') ? { skills: [] } : { memories: [] };
    },
    AbortController,URLSearchParams,Date,Map,Set
  });
  vm.runInContext(block,context);
  const pending=context.loadNeuralMapSources('agent');
  assert.equal(requests.length, 3, 'a stalled memory request does not delay notes and skills');
  let followups = 0;
  context.scheduleNeuralRecordRefresh = () => followups++;
  await context.loadNeuralMapSources('agent');
  await context.loadNeuralMapSources('agent');
  assert.equal(requests.length, 3, 'updates leave in-flight requests intact');
  timers.find(timer=>timer.delay===15000).fn();
  await pending;
  assert.ok(Array.from(sent[0].preserveSources).includes('memory-fact'));
  assert.equal(followups, 1);
});

test('a stalled activity request is released so the next poll can recover', async () => {
  const source=await readFile(new URL('../public/neural-map-ui.js',import.meta.url),'utf8');
  const block=source.slice(source.indexOf('let neuralActivityController = null;'),source.indexOf('let neuralActivityTimer;'));
  const messages=[]; let calls=0, timeout;
  const context=vm.createContext({
    state:{activeView:'neural',data:{agents:[{id:'agent'}],settings:{}}}, neuralMapActiveAgentId:'agent',
    neuralMapNextSourceRefresh:Date.now()+60000,
    document:{hidden:false}, isStandaloneBrowser:()=>false, location:{origin:'http://localhost'},
    $:()=>({dataset:{ready:'true'},contentWindow:{postMessage(message){messages.push(message);}}}),
    AbortController, setTimeout(fn){timeout=fn;return 1;},clearTimeout(){},
    api:async (_path,options)=>{calls++;if(calls===1)return await new Promise((_resolve,reject)=>options.signal.addEventListener('abort',()=>reject(new Error('timeout'))));return {events:[]};},
    Date, encodeURIComponent
  });
  vm.runInContext(block,context);
  const first=context.readNeuralActivity();timeout();await first;
  assert.equal(messages[0].unavailable,true);
  await context.readNeuralActivity();
  assert.equal(calls,2);assert.ok(Array.isArray(messages[1].events));
});

test('activity reads stop off-map or in the background and share the canonical roster fallback', async () => {
  const source=await readFile(new URL('../public/neural-map-ui.js',import.meta.url),'utf8');
  const block=source.slice(source.indexOf('let neuralActivityController = null;'),source.indexOf('function ensureNeuralMap('));
  const handlers={}, messages=[], calls=[];
  const state={activeView:'room',data:{agents:[{id:'agent',name:'Edited'}],settings:{activeGoal:{title:'Current'}}}};
  let poll, lastSignal, finishRequest, rosterReads=0, sourceReads=0;
  const context=vm.createContext({
    state, neuralMapActiveAgentId:'agent', neuralMapNextSourceRefresh:0, neuralMapSyncController:null, roomEventStream:{readyState:1},
    window:{addEventListener(name,fn){handlers[name]=fn;}}, document:{hidden:false,addEventListener(name,fn){handlers[name]=fn;}},
    isStandaloneBrowser:()=>false, location:{origin:'http://localhost'}, AbortController,
    $:()=>({dataset:{ready:'true'},contentWindow:{postMessage(message){messages.push(message);}}}),
    setInterval(fn, interval){assert.equal(interval,2000);poll=fn;return 1;},clearInterval(){poll=null;},
    setTimeout(){return 1;},clearTimeout(){},
    loadNeuralMapSources(){sourceReads++;},refreshAgentProfiles(){rosterReads++;},
    api:async (path, options)=>{
      calls.push(path);
      lastSignal=options.signal;
      assert.equal(options.reportConnectivity,false);
      return new Promise(resolve=>{finishRequest=()=>resolve({events:[],activeGoal:{title:'Stale'}});});
    }
  });
  vm.runInContext(block,context);
  handlers['hexigrid:view-change']();
  await context.readNeuralActivity();
  assert.equal(poll,null);
  assert.equal(calls.length,0);
  state.activeView='neural';
  handlers['hexigrid:view-change']();
  const oldPoll=poll();
  await poll();
  assert.equal(calls.length,1,'a slow request cannot spawn another poll');
  state.activeView='room';
  handlers['hexigrid:view-change']();
  assert.equal(lastSignal.aborted,true);
  assert.equal(poll,null);
  finishRequest();
  await oldPoll;
  assert.equal(messages.length,0,'a late response cannot update the inactive map');

  state.activeView='neural';
  handlers.pageshow();
  const activePoll=poll();
  finishRequest();
  await activePoll;
  assert.equal(state.data.settings.activeGoal.title,'Current');
  assert.equal(state.data.agents[0].name,'Edited');
  assert.equal(sourceReads,1);
  assert.equal(rosterReads,0);
  context.roomEventStream.readyState=0;
  context.neuralMapNextSourceRefresh=0;
  const fallback=poll();
  finishRequest();
  await fallback;
  assert.equal(rosterReads,1);
  assert.equal(sourceReads,1);
  assert.ok(calls.every(path=>path==='/api/neural-map/activity?activityOnly=1&agent=agent'));
  context.document.hidden=true;
  handlers.visibilitychange();
  assert.equal(poll,null);
});
