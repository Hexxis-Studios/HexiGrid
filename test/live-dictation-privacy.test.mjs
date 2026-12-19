import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
const source=await readFile(new URL('../public/live-call.js',import.meta.url),'utf8');

function fixture(local=true, userConfirm) {
  const nodes=new Map(), listeners=new Map(), instances=[], timers=[], requests=[];
  const node=selector=>{
    if(selector==='.main-content')return null;
    if(!nodes.has(selector))nodes.set(selector,{value:'',checked:false,textContent:'',classList:{toggle(){}},removeAttribute(){}});
    return nodes.get(selector);
  };
  class Recognition {
    constructor(){if(local)this.processLocally=false;this.starts=0;this.aborts=0;instances.push(this);}
    start(){this.starts++;}
    abort(){this.aborts++;}
  }
  const document={querySelector:node,visibilityState:'visible',hidden:false,addEventListener:(name,fn)=>listeners.set(name,fn)};
  node('#liveAgentSelect').value='a';node('#liveRoomSelect').value='r';
  const state={data:{agents:[{id:'a',name:'A'},{id:'b',name:'B'}],rooms:[{id:'r',name:'Workshop',agentIds:['a'],messages:[]}],settings:{}}};
  vm.runInNewContext(source,{window:{SpeechRecognition:Recognition,addEventListener(){}},document,
    navigator:{language:'en-US'},location:{search:''},URLSearchParams,AbortController,state,crypto,userConfirm,
    api:async(path, options)=>{
      requests.push([path, options]);
      const room=state.data.rooms[0];
      if(path.endsWith('/messages/user')){
        const {content,agentIds}=JSON.parse(options.body);
        room.agentIds=[...new Set([...room.agentIds,...agentIds])];
        room.messages.push({id:crypto.randomUUID(),role:'user',content});
      }
      return {room};
    },
    modelInfo:()=>null,agentListLabel:agent=>agent.name,setTimeout:(fn,delay)=>{if(delay===250)timers.push(fn);}});
  const click=action=>listeners.get('click')({target:{closest:selector=>selector==='[data-live-action]'?{dataset:{liveAction:action}}:null}});
  const change=id=>listeners.get('change')({target:{matches:selectors=>selectors.split(',').map(s=>s.trim()).includes('#'+id)}});
  const submit=()=>listeners.get('submit')({target:{id:'liveMessageForm'},preventDefault(){}});
  return {node,click,change,instances,timers,requests,document,listeners,state,submit};
}
const result={resultIndex:0,results:[Object.assign([{transcript:'Synthetic fixture only'}],{isFinal:true})]};
const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('Calls asks before adding an agent and keeps a declined draft out of the transcript',async()=>{
  const prompts=[];
  const ui=fixture(true,(...args)=>{prompts.push(args);return prompts.length>1;});
  ui.node('#liveAgentSelect').value='b';
  const input=ui.node('#liveMessageInput');
  input.value='Private draft';
  ui.submit();await tick();
  assert.match(prompts[0][0],/B.*Workshop/);
  assert.match(prompts[0][1],/earlier messages/);
  assert.equal(prompts[0][2],'Add and send');
  assert.equal(input.value,'Private draft');
  assert.doesNotMatch(ui.node('#liveTranscript').innerHTML || '',/Private draft/);
  assert.equal(ui.requests.length,0);
  assert.deepEqual(ui.state.data.rooms[0].agentIds,['a']);
  ui.submit();await tick();
  assert.deepEqual(ui.requests.map(([path])=>path),['/api/rooms/r/messages/user','/api/rooms/r/messages']);
  assert.deepEqual(JSON.parse(ui.requests[0][1].body).agentIds,['b']);
  assert.equal(input.value,'');
  assert.deepEqual(ui.state.data.rooms[0].agentIds,['a','b']);
  input.value='Follow up';ui.submit();await tick();
  assert.equal(prompts.length,2);
  assert.equal(ui.requests.length,4);
});

test('Changing the call target or chat during confirmation invalidates the pending send',async()=>{
  for(const change of [
    ui=>{ui.node('#liveAgentSelect').value='a';},
    ui=>{ui.node('#liveRoomSelect').value='other';},
    ui=>{ui.change('liveRoomSelect');},
    ui=>{ui.node('#liveMessageInput').value='New draft';},
    ui=>{ui.state.data.rooms[0].agentIds.push('other');},
    ui=>{ui.state.data.rooms[0].archived=true;},
    ui=>{ui.state.data.rooms[0].memoryProjectId='another';}
  ]){
    let accept;
    const ui=fixture(true,()=>new Promise(resolve=>{accept=resolve;}));
    ui.node('#liveAgentSelect').value='b';
    ui.node('#liveMessageInput').value='Wait for approval';
    ui.submit();change(ui);
    const draft=ui.node('#liveMessageInput').value;
    accept(true);await tick();
    assert.equal(ui.requests.length,0);
    assert.equal(ui.node('#liveMessageInput').value,draft);
    assert.equal(ui.state.data.rooms[0].agentIds.includes('b'),false);
  }
});

test('Dictation stops while a new chat member is being confirmed',async()=>{
  let decline;
  const ui=fixture(true,()=>new Promise(resolve=>{decline=resolve;}));
  ui.node('#liveAgentSelect').value='b';
  ui.click('listen');const active=ui.instances[0];active.onstart();active.onresult(result);
  assert.equal(active.aborts,1);
  active.onresult(result);decline(false);await tick();
  assert.equal(ui.requests.length,0);
  assert.deepEqual(ui.state.data.rooms[0].agentIds,['a']);
});

test('legacy browser cannot start remote dictation without explicit consent',()=>{
  const ui=fixture(false);ui.click('listen');
  assert.equal(ui.instances[0].starts,0);assert.match(ui.node('#liveStatus').textContent,/On-device.*unavailable/);
  assert.equal(ui.requests.length,0);
  ui.node('#liveRemoteSpeech').checked=true;ui.click('listen');
  const active=ui.instances[1];assert.equal(active.starts,1);
  ui.node('#liveRemoteSpeech').checked=false;ui.change('liveRemoteSpeech');
  assert.equal(active.aborts,1);active.onresult(result);assert.equal(ui.requests.length,0);
});
test('native local mode is required and missing language support stays stopped',()=>{
  const ui=fixture();ui.click('listen');const active=ui.instances[0];
  assert.equal(active.processLocally,true);assert.equal(active.starts,1);
  active.onstart();assert.match(ui.node('#liveStatus').textContent,/on-device/);
  active.onerror({error:'language-not-supported'});active.onend();
  assert.match(ui.node('#liveStatus').textContent,/Local speech support/);
  assert.equal(ui.node('#liveListen').textContent,'Start listening');assert.equal(ui.timers.length,0);
});
test('agent changes and old restart callbacks cannot redirect dictation into another agent',()=>{
  const ui=fixture();ui.click('listen');const old=ui.instances[0];old.onstart();old.onend();
  assert.equal(ui.timers.length,1);
  ui.node('#liveAgentSelect').value='b';ui.change('liveAgentSelect');
  old.onresult(result);ui.timers[0]();assert.equal(old.starts,1);assert.equal(old.aborts,1);
  assert.equal(ui.requests.length,0);
  ui.click('listen');const next=ui.instances[1];next.onstart();
  old.onend();assert.equal(ui.node('#liveListen').textContent,'Stop listening');
  ui.click('stop-media');next.onresult(result);assert.equal(next.aborts,1);assert.equal(ui.requests.length,0);
});
test('room switch and hidden-page capture require a fresh explicit start',()=>{
  const ui=fixture();ui.click('listen');const old=ui.instances[0];
  ui.node('#liveRoomSelect').value='different';ui.change('liveRoomSelect');old.onresult(result);
  assert.equal(old.aborts,1);assert.equal(ui.requests.length,0);
  ui.click('listen');const next=ui.instances[1];ui.document.hidden=true;
  ui.listeners.get('visibilitychange')();next.onstart();next.onresult(result);
  assert.ok(next.aborts>=1);assert.equal(ui.requests.length,0);
  assert.equal(ui.node('#liveListen').textContent,'Start listening');
});
