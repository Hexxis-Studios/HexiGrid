import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { DatedMemoryStore } from '../lib/dated-memory.mjs';
import { LocalMemoryRag } from '../lib/local-memory-rag.mjs';
import { buildMemoryTurnContext } from '../lib/memory-turn-context.mjs';
import { createOwnerMemory, reviseOwnerMemory, confirmOwnerMemory, ownerMemoryPrompt } from '../lib/owner-memory.mjs';
import '../public/agent-runtime-context.js';

const runtime = globalThis.HexiGridAgentRuntimeContext;
const at = minute => new Date(Date.UTC(2026, 8, 1, 10, minute)).toISOString();

test('confirmed alias retrieves scoped memories across restart, preserves conflict warnings and respects removal', async t => {
  const root = await mkdtemp(path.join(tmpdir(),'hexigrid-recall-'));
  const logs = path.join(root,'logs');
  const store = new DatedMemoryStore({root:logs});
  const reopened = new DatedMemoryStore({root:logs});
  const rag = new LocalMemoryRag({root:path.join(root,'index'),store:reopened});
  t.after(async()=> {await rag.close(); await rm(root,{recursive:true,force:true});});
  const lineageId = 'lineage-' + randomUUID();
  const scope = {projectId:'studio'};
  const identity = {lineageId,agentId:'piper'};
  const owner = {lineageId,by:'owner:test',why:'Reviewed name'};
  const {entity} = await store.commitEntity({...owner,operation:'create',entityType:'person',label:'Morgan Vale',
    aliases:['captain'],projectId:scope.projectId,createdAt:at(0)});
  const write = async (text,minute,contextScope=scope) => (await store.append({...identity,text,contextScope,createdAt:at(minute)})).entry.id;
  const first = await write('Morgan Vale is my teammate on Tuesdays.',1);
  const second = await write('Morgan Vale is my teammate on Fridays.',2);
  await write('Morgan Vale works on confidential sketches.',3,{...scope,topicId:'private'});
  const recall = latestMessage => buildMemoryTurnContext({...identity,store:reopened,rag,scope,latestMessage,now:()=>Date.parse(at(8))});
  await store.commitEntity({...owner,operation:'create',entityType:'agent',label:'Sage River',
    aliases:['navigator'],projectId:scope.projectId,createdAt:at(3)});
  await write('Sage River is the other agent helping me with maps.',3);
  assert.match((await recall('navigator')).text,/other agent/);
  const initial = await recall('captain');
  assert.match(initial.text,/teammate/);
  assert.doesNotMatch(initial.text,/confidential|CONFLICT/);
  await store.appendConflictLink({...owner,fromId:first,toId:second,relation:'contradicts',expectedFromRevision:0,expectedToRevision:0,
    evidence:{kind:'owner-feedback',text:'Private evidence'},createdAt:at(4)});
  const result = await recall('captain');
  assert.match(result.text,/CONFLICT/);
  assert.doesNotMatch(result.text,/Private evidence|confidential/);
  await store.commitEntity({...owner,operation:'alias-remove',entityId:entity.id,expectedRevision:entity.revision,alias:'captain',createdAt:at(5)});
  assert.doesNotMatch((await recall('captain')).text,/teammate/);
});

test('owner corrections stay with the current revision and never leak explanations',()=>{
  const first=createOwnerMemory({content:'Orchid uses red.'},{agentId:'piper',at:at(0)});
  const changed=reviseOwnerMemory(first,{content:'Orchid uses blue.'},{why:'private reason',by:'owner:local',at:at(1),expectedNextBehavior:'Check the palette.'});
  const approved=confirmOwnerMemory(changed,{expectedRevision:1,why:'Reviewed.',at:at(2)});
  const query='Orchid '+Array.from({length:40},(_,i)=>'noise'+i).join(' ');
  const prompt=ownerMemoryPrompt([approved],{query});
  assert.match(prompt,/Check the palette/);
  assert.doesNotMatch(prompt,/private reason|uses red/);
  const latest=reviseOwnerMemory(approved,{content:'Orchid uses green.'},{why:'Changed',at:at(3)});
  assert.doesNotMatch(ownerMemoryPrompt([latest],{query}),/palette|uses blue/);
});

test('profile stays independent of routing and permissions are bounded',()=>{
  const profile={name:'Piper',personality:'Curious',active:['workspace-read','workspace-write'],granted:['workspace-read'],mode:'converse'};
  const message=runtime.profilePrompt('What tools can you use?',profile);
  assert.match(message,/Curious.*\n.*workspace-read/);
  assert.doesNotMatch(message,/workspace-write/);
  assert.match(message,/converse/);
  assert.equal(runtime.profilePrompt('Good morning',{active:['workspace-read']}),'');
  assert.match(runtime.runtimePrompt({external:true}),/does not know/);
});

import { memoryExcerpt } from '../lib/bounded-memory-text.mjs';
import { isProjectResumeDecision } from '../lib/memory-turn-context.mjs';

test('multibyte warning excerpts preserve the final corrective action',()=>{
  const excerpt=memoryExcerpt('Start '+ '🍀'.repeat(300) + ' Use green.',512);
  assert.match(excerpt,/^Start .* … .*Use green\.$/);
  assert.doesNotMatch(excerpt,/�/);
  assert.ok(Buffer.byteLength(excerpt)<=512);
});

test('resume accepts a confirmed successor but never an unresolved or incomplete conflict chain',()=>{
  const record={contextScope:{projectId:'studio'},metadata:{category:'Decision'},verification:'owner-confirmed',
    status:'active',updatedAt:at(1),conflictCount:1,conflicts:[{role:'source',relation:'supersedes',active:true}]};
  const ok=()=>isProjectResumeDecision(record,'studio',Date.parse(at(2)));
  assert.equal(ok(),true);
  record.conflictCount++;
  assert.equal(ok(),false);
  record.conflicts.push({role:'target',relation:'contradicts',active:true});
  assert.equal(ok(),false);
});

import { readFileSync } from 'node:fs';
import vm from 'node:vm';
test('actual browser prompt keeps personality across route changes and withholds denied memory',()=>{
  const window={};
  for(const file of ['guide-content.js','agent-runtime-context.js','on-device-chat.js']){
    vm.runInNewContext(readFileSync(new URL('../public/'+file,import.meta.url),'utf8'),{window,TextEncoder});
  }
  assert.match(window.HexiGridAgentRuntimeContext.helpPrompt('How do I add a nickname in HexiGrid?'), /Agent profiles .*Edit .*Memory & learning .*Add entity/);
  const agent={id:'a',name:'Piper',personality:'A meticulous bookbinder.',activeCapabilities:['workspace-read']};
  const room={agentIds:['a'],messages:[{role:'user',content:'What tools can you use?'}]};
  const prompt=route=>window.HexiGridBrowserChat.browserAgentMessages({agent,room,settings:{},
    runtimeBinding:window.HexiGridAgentRuntimeContext.modelRoute(route),
    memoryContext:{status:'denied',text:'Forbidden fact',assignmentText:'Forbidden task'}})[0].content;
  const first=prompt({model:'first',browser:true});
  const second=prompt({model:'second',harnessId:'codex'});
  for(const value of [first,second]){
    assert.match(value,/meticulous bookbinder/);
    assert.match(value,/workspace-read/);
    assert.doesNotMatch(value,/Forbidden/);
  }
  assert.match(first,/"model":"first"/);
  assert.match(second,/"model":"second"/);
  assert.doesNotMatch(second,/"model":"first"/);
});
