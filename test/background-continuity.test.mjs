import test from 'node:test';
import assert from 'node:assert/strict';
import {quietHours, inQuietHours, dueBackgroundTasks} from '../lib/background-schedule.mjs';
import {roomTurnContext,isRoomResumeRequest} from '../lib/room-turn-context.mjs';
import '../public/guide-content.js';
import '../public/agent-runtime-context.js';

test('resume keeps the proposal, original task and current request scoped to this project and time', () => {
  const room = {memoryProjectId:'work',messages:[
    {role:'user',memoryProjectId:'elsewhere',content:'Private topic'},
    {role:'agent',content:'Private reply'},
    {role:'user',memoryProjectId:'work',content:'Plan my story'},
    {role:'agent',author:'Piper',content:'Start with the island?'},
    {role:'user',memoryProjectId:'work',id:'now',content:'Okay, do that please.'},
    {role:'user',memoryProjectId:'work',content:'Later request'}
  ]};
  for(const linked of [true,false]){
    const prompt=roomTurnContext(room,{parentId:'now',linked});
    assert.match(prompt,/Earlier owner message.*Plan my story[\s\S]*Piper: Start with the island[\s\S]*Okay, do that/);
    assert.doesNotMatch(prompt,/Private|Later/);
  }
  for(const text of ['yes','do it differently','resume my other project','stop','do that but only read']) assert.equal(isRoomResumeRequest(text),false);
});
test('quiet periods are optional, local, end-exclusive and support overnight',()=>{
  const at=(h,m=0)=>new Date(2026,5,1,h,m).getTime();
  assert.equal(inQuietHours(null,at(12)),false);
  for(const value of [{start:'22:00',end:'22:00'},{start:'25:10',end:'01:00'}]) assert.throws(()=>quietHours(value));
  const overnight=quietHours({start:'22:00',end:'07:00'});
  assert.deepEqual([at(21,59),at(22),at(0),at(7)].map(t=>inQuietHours(overnight,t)),[false,true,true,false]);
  assert.equal(inQuietHours({start:'09:00',end:'11:00'},at(10)),true);
  assert.match(globalThis.HexiGridAgentRuntimeContext.helpPrompt('Quiet hours?'), /Work .* Tasks, expand Quiet hours/);
});
test('running agents consume only one slot, old work gets priority and pending events survive quiet hours',()=>{
  const now=new Date(2026,5,1,23).getTime();
  const tasks=['busy','event','old','later','paused'].map((id,i)=>({id,status:id==='paused'?'paused':'running',nextRunAt:new Date(now+[0,-5,-10,1000,-100][i]).toISOString()}));
  Object.assign(tasks[1],{triggerMode:'webhook',webhook:{enabled:true,pendingEvents:[{id:'a'}]}});
  const active=new Map([['busy',true]]);
  const pick=settings=>dueBackgroundTasks(tasks,active,settings,now).map(t=>t.id);
  assert.deepEqual(pick({maxConcurrent:4,quietHours:{start:'22:00',end:'07:00'}}),[]);
  assert.deepEqual(pick({maxConcurrent:2}),['old']);
  assert.deepEqual(pick({maxConcurrent:4}),['old','event']);
  assert.equal(tasks[1].webhook.pendingEvents.length,1);
});

import { LocalMemoryRag } from '../lib/local-memory-rag.mjs';
import { DatedMemoryStore } from '../lib/dated-memory.mjs';
import { buildMemoryTurnContext } from '../lib/memory-turn-context.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

test('real local retrieval keeps the closing correction across multibyte clipping and reopened memory', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'hexigrid-continuity-'));
  let rag;
  t.after(async () => {
    await rag?.close();
    await rm(root,{recursive:true,force:true});
  });
  const logs = path.join(root,'logs');
  const lineageId = 'lineage-' + randomUUID();
  const scope = {projectId:'atlas'};
  const identity = { lineageId, agentId:'piper' };
  const writer = new DatedMemoryStore({root:logs});
  for(const [projectId,text] of [['atlas','The cobalt observatory uses a copper filter.'],['private','The cobalt observatory has a secret code.']]){
    await writer.append({...identity,createdAt:new Date().toISOString(),text,contextScope:{projectId},evidence_excerpt:'Project notes.'});
  }
  const store = new DatedMemoryStore({root:logs});
  rag = new LocalMemoryRag({root:path.join(root,'index'),store});
  const result = await buildMemoryTurnContext({...identity,scope,store,rag,
    latestMessage:'Please check ' + '🧭東京 '.repeat(650) + 'Correction, use the cobalt observatory.'});
  assert.equal(result.status,'ready');
  assert.match(result.text,/copper filter/);
  assert.doesNotMatch(result.text,/secret code|�/);
});

test('reopened memory retains the closing correction and a second fact inside the prompt budget', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'hexigrid-prompt-budget-'));
  const logs = path.join(root, 'logs');
  const writer = new DatedMemoryStore({root: logs});
  const identity = {lineageId: 'lineage-' + randomUUID(), agentId:'piper'};
  const scope = {projectId:'atlas'};
  let rag;
  t.after(async () => {
    await rag?.close();
    await rm(root, {recursive:true, force:true});
  });
  for (const text of [
    'Cobalt observatory filter log. ' + '東京🧭 '.repeat(180) + 'Correction: use copper instead of brass.',
    'Cobalt observatory filter orientation faces north.'
  ]) {
    await writer.append({...identity, createdAt:new Date().toISOString(), text, contextScope:scope,
      evidence_excerpt:'Private source evidence.'});
  }
  const store = new DatedMemoryStore({root: logs});
  rag = new LocalMemoryRag({root:path.join(root,'index'),store});
  const result = await buildMemoryTurnContext({...identity, scope, store, rag, maxFactBytes:1000,
    latestMessage:'Cobalt observatory filter log'});
  assert.equal(result.status,'ready');
  assert.match(result.text,/Correction: use copper instead of brass\./);
  assert.match(result.text,/orientation faces north/);
  assert.doesNotMatch(result.text,/Private source evidence|�/);
  assert.equal(result.factCount,2);
  assert.equal(result.selectedFactIds.length,2);
});
