import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,readFile,rm,rmdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setAutonomy,chooseConversation,initiativeAction,createAutonomy,autonomyRetry} from '../lib/agent-autonomy.mjs';
import {practiceKey, recordPractice, skillPractice} from '../lib/agent-skill-practice.mjs';
import {createAgentSkill, reviseAgentSkill} from '../lib/agent-skills.mjs';
import {acceptAgentLinkInvite,acknowledgeAgentLinkEvents,createAgentLinkInvite,
  normalizeAgentLinks,publicAgentLink,queueAgentLinkEvent,readAgentLinkEventPage,signatureFor} from '../lib/agent-link.mjs';
import {handleAgentLinkRequest} from '../lib/agent-link-routes.mjs';
import {evaluatePolicy} from '../public/policy.mjs';
import {autonomousWakeAllowed,currentLinkedRoomEventPage,prepareLinkedRoomEventPage,recordLinkedRoomAcknowledgment,recordLinkedRoomEventOffers} from '../lib/linked-room-chat-core.mjs';
import {acceptLinkedRoomReply,queueLinkedRoomTurn} from '../lib/linked-room-chat.mjs';
import {createRoomContinuations} from '../lib/room-continuation.mjs';
import {createStateSaveQueue,EncryptedStateStore} from '../lib/local-state.mjs';
import {CredentialVault} from '../lib/vault.mjs';
import {chatMailScope,createIlandsRoomMail,ilandsAutonomousEmailAllowed} from '../lib/ilands-room-mail.mjs';
import {createDotWake,dotInitiativeAllowed} from '../lib/dot-room-mail.mjs';
import {workbenchTarget,runWorkbench} from '../lib/agent-workbench.mjs';
import {desktopWorkbench} from '../lib/desktop-workbench.mjs';
import { createDimensions } from '../lib/dimensions.mjs';

function workspace() {
  const agents=['Amber','Blue','Clay','Dawn'].map(name=>({name,id:name}));
  return {agents,rooms:[],settings:{subagents:{enabled:true,maxConcurrent:4}}};
}
test('profile initiative isolates private history, includes only opted-in peers and respects planning',()=>{
  const state=workspace(), [one,two]=state.agents;
  state.rooms.push({id:'private',agentIds:[one.id,two.id],messages:[{content:'private'}]});
  setAutonomy(one,true,state.rooms);
  const first=chooseConversation(state,one,new Map());
  assert.deepEqual(first.agentIds,[one.id]);
  setAutonomy(two,true,state.rooms);
  const shared=chooseConversation(state,one,new Map());
  assert.deepEqual(shared.agentIds,[one.id,two.id]);
  assert.deepEqual(shared.messages,[]);
  state.rooms.push(shared);
  shared.workMode='plan';
  assert.notEqual(chooseConversation(state,one,new Map()).id,shared.id);
  setAutonomy(two,false,state.rooms);
  assert.deepEqual(chooseConversation(state,one,new Map()).agentIds,[one.id]);
});
test('structured actions use workbench contracts and pin task ownership',()=>{
  const state=workspace(), [agent]=state.agents;
  for (const action of ['chat','dimension','task']) {
    const request=initiativeAction(JSON.stringify({action,name:'Garden',description:'Observe flowers',agentId:'other'}),agent,[]);
    assert.ok(workbenchTarget(request,state).grant);
    if (action==='task') assert.equal(request.input.task.agentId,agent.id);
    if (action==='chat') {
      runWorkbench(state,agent,request,'room-agent:'+agent.id);
      assert.deepEqual(state.rooms[0].agentIds,[agent.id]);
    }
  }
  assert.throws(()=>initiativeAction('{"action":"delete","name":"all"}',agent,[]));
});
test('failed independent steps back off per agent and clear after success or pause', () => {
  const { agents: [actor, other] } = workspace();
  setAutonomy(actor, true, []);
  setAutonomy(other, true, []);
  const p = actor.autonomy;
  for (const delay of [30,60,120,240,300,300]) {
    autonomyRetry(p, 'repeated', 1000);
    assert.equal(p.retry.after, 1000 + delay * 1000);
  }
  assert.equal(other.autonomy.retry, undefined);
  autonomyRetry(p, 'format', 1000);
  assert.deepEqual(p.retry, { kind: 'format', count: 1, after: 31000 });
  autonomyRetry(p);
  assert.equal(p.retry, undefined);
  autonomyRetry(p, 'permission');
  setAutonomy(actor, false, []);
  assert.equal(actor.autonomy.retry, undefined);
  assert.throws(() => initiativeAction('I will do this. {"action":"task","name":"Example"}', actor), /Mixed action/);
});

test('practice requires a verified pair, deduplicates lessons and targets a relevant confirmed skill', () => {
  const agent = { id:'agent-a', learnFromConversations:true, autonomy:{ enabled:true },
    continuityLineage:{ id:'lineage-11111111-1111-4111-8111-111111111111', activityState:'active', activeAgentId:'agent-a' } };
  const scope = { agentId:agent.id, lineageId:agent.continuityLineage.id, by:'owner:editor', why:'Keep artwork consistent', at:'2026-01-01T00:00:00.000Z' };
  const skill = createAgentSkill({ name:'Cover lettering', whenToUse:'Design cover lettering', procedure:'Check the title.',
    successCheck:'The title matches the brief.' }, scope);
  const task = { id:'task', agentId:agent.id, name:'Cover lettering', prompt:'Check cover lettering for the private manuscript',
    verificationChecks:{ mustInclude:['TITLE'], mustAvoid:[] }, status:'completed', lastRunId:'two' };
  const first = { id:'one', taskId:'task', agentId:agent.id, status:'failed', startedAt:'2026-01-02T00:00:00.000Z',
    output:'Missing author', verification:{ status:'failed' } };
  const last = { ...first, id:'two', status:'completed', output:'TITLE', verification:{ status:'passed' } };
  const state = { tasks:[task], taskRuns:[last, first], agentSkills:[skill] };
  recordPractice(first, null, practiceKey(task, agent));
  recordPractice(last, first, practiceKey(task, agent));
  const prompt = skillPractice(state, agent).prompt;
  assert.ok(prompt.includes(skill.id + ' at revision 1'));
  assert.doesNotMatch(prompt, /TITLE|manuscript|Missing author/);
  for (const runs of [[last], [last, {...first,output:'TITLE'}], [{...first,id:'new'},last,first],
    [last, first, {...last, id:'old',practiceOfferedAt:scope.at}], [last, {...first,trigger:{eventId:'other'}}]]) {
    assert.equal(skillPractice({...state,taskRuns:runs}, agent), undefined);
  }
  const updated = reviseAgentSkill(skill, { procedure:'Check the title against the original.' },
    { ...scope, expectedRevision:1, at:'2026-01-03T00:00:00.000Z' });
  assert.equal(skillPractice({...state,agentSkills:[updated]},agent), undefined);
  state.agentSkillQuarantines = [{ ...scope, status:'pending', intent:{ skillId:skill.id } }];
  assert.equal(skillPractice(state, agent), undefined);
});

test('only the original private recipient gets a recovered assignment once and only after exact review', async () => {
  const state = workspace(), [agent] = state.agents;
  setAutonomy(agent, true, []);
  Object.assign(agent, { learnFromConversations: true, transport: 'agent-link',
    continuityLineage: { id: 'present', activityState: 'active', activeAgentId: agent.id } });
  const link = { id: 'link-a', agentId: agent.id, status: 'connected', events: [], nextSequence: 1, tokenHash: 'binding',
    capabilities: ['messages','tasks','workbench-read','workbench-skills-edit'] };
  const task = { id: 'task-a', agentId: agent.id, acceptedByLinkId: link.id, kind: 'assignment',
    status: 'awaiting_review', lastRunId: 'second', prompt: 'Do not copy this', name: 'Private project', reviewerAgentId:'Blue' };
  const first = { id:'first', taskId:task.id, agentId:agent.id, reviewOutcome:'needs_changes', status:'completed', output:'Initial attempt' };
  const second = { id:'second', taskId:task.id, agentId:agent.id, status:'completed', output:'Private result' };
  state.tasks = [task]; state.taskRuns = [second, first];
  recordPractice(first, null, practiceKey(task,agent,link));
  recordPractice(second, first, practiceKey(task,agent,link));
  const offer = () => skillPractice(state, agent, link);
  assert.equal(offer(), undefined);
  task.status = 'completed';
  second.reviewOutcome = 'verified';
  task.review = { verdict: 'verified', sourceRunId: 'first', reviewerAgentId:'Blue' };
  assert.equal(offer(), undefined);
  task.review.sourceRunId = 'second';
  assert.equal(offer().run, second);
  for (const [obj, key, change] of [[state,'memoryLearningPaused',true],[agent,'learnFromConversations',false],
    [agent,'useMemories',false],[agent.continuityLineage,'id','other'], [task,'prompt','Edited'],
    [task.review,'reviewerAgentId','Clay'],[second,'reviewOutcome','needs_changes'],[second,'output',first.output],
    [first,'reviewOutcome','inconclusive'],[first,'status','cancelled'],
    [link,'tokenHash','rotated'],[link,'status','revoked'],[link,'capabilities',['messages','tasks']]]) {
    const original = obj[key]; obj[key] = change;
    assert.equal(offer(), undefined, key);
    obj[key] = original;
  }
  const done = Promise.withResolvers();
  const worker = createAutonomy({ state:()=>state, find:id=>state.agents.find(a=>a.id===id), turns:new Map(), tasks:new Map(),
    route:()=>({key:link.id,connection:link}), queue:queueAgentLinkEvent, practice:offer, receipt:()=>{}, wake:()=>{},
    save:async()=>{}, publish:()=>done.resolve() });
  worker.tick();
  await done.promise;
  const event = JSON.stringify(link.events);
  assert.match(event, /passed review after requested changes/);
  assert.match(event, /task-get --id.*skill --id.*skill-revise --file/);
  assert.doesNotMatch(event, /Private result|Private project|Do not copy this|Initial attempt|binding/);
  assert.equal(offer(), undefined);
  assert.equal(skillPractice(JSON.parse(JSON.stringify(state)),agent,link), undefined);
});

test('paired profile check-in queues once without owner input, ignores old cooldowns and daily caps and rejects a late reply after pause',async()=>{
  const state=workspace(), [agent,other]=state.agents;
  const find=id=>state.agents.find(a=>a.id===id);
  const connection={id:'link-Amber',agentId:agent.id,capabilities:['messages','tasks'],status:'connected',events:[],nextSequence:1};
  const done=Promise.withResolvers();
  const saved=[];
  const worker=createAutonomy({state:()=>state,find,turns:new Map(),tasks:new Map(),
    route:()=>({key:connection.id,connection}),queue:queueAgentLinkEvent,save:()=>saved.push(JSON.stringify(state)),
    receipt:()=>{},wake:()=>{},publish:()=>done.resolve()});
  setAutonomy(agent,true,state.rooms);
  setAutonomy(other,true,state.rooms);
  Object.assign(agent.autonomy,{count:6,day:new Date().toDateString(),next:Date.now()+14400000});
  worker.tick();
  worker.tick();
  await done.promise;
  assert.equal(connection.events.length,1);
  assert.equal(connection.events[0].metadata.checkIn,'autonomous');
  assert.equal(connection.events[0].metadata.silenceIsAcceptable,true);
  assert.match(connection.events[0].text,/room-reply.*room-skip/);
  const persisted=JSON.parse(saved[0]).agents[0].autonomy;
  assert.equal(persisted.count,7);
  assert.equal(persisted.next,undefined);
  assert.equal(persisted.day,undefined);
  assert.equal(state.rooms[0].messages.length,1);
  const room=state.rooms[0];
  assert.equal(room.messages[0].linkedTurn.status,'queued');
  setAutonomy(other,false,state.rooms);
  assert.equal(room.messages[0].linkedTurn.status,'cancelled');
  assert.throws(()=>acceptLinkedRoomReply({rooms:state.rooms,connection,agent,findAgent:find,body:{roomId:room.id,eventId:connection.events[0].id,text:'Hello'}}));
  setAutonomy(agent,false,state.rooms);
  setAutonomy(agent,true,state.rooms);
  assert.equal(agent.autonomy.count,7);
});
test('independent browser actors run together, queued same actor rechecks permission',async()=>{
  const desktop=desktopWorkbench(), tickets=[];
  desktop.attach('pc',id=>tickets.push(id),()=>true,'session',true);
  let allowed=true;
  const open=actor=>desktop.run('browser.open',{actor,device:'pc'},()=>{if(!allowed)throw Error('revoked');});
  const a=open('one'), b=open('two'), c=open('one');
  assert.equal(tickets.length,2);
  for(const ticket of tickets) {
    desktop.handle('pc',ticket,'claim',{},'session');
    desktop.handle('pc',ticket,'result',{result:{}},'session');
  }
  allowed=false;
  await Promise.all([a,b,assert.rejects(c,/revoked/)]);
  assert.equal(tickets.length,2);
});

test('an agent creates distinct real Dimensions from human titles without overwriting work',async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'hexigrid-autonomy-'));
  t.diagnostic(root);
  t.after(async()=>{
    assert.equal(path.dirname(root),path.resolve(tmpdir()));
    assert.ok(path.basename(root).startsWith('hexigrid-autonomy-'));
    await rm(root,{recursive:true});
  });
  const state=workspace(),agent=state.agents[0],store=createDimensions(root);
  const create=async()=>{
    const request=initiativeAction(JSON.stringify({action:'dimension',name:'Garden Notes',description:'Observe flowers'}),agent);
    await runWorkbench(state,agent,request,'room-agent:'+agent.id,undefined,undefined,store);
    assert.match(await readFile(path.join(root,'dimensions',request.input.project,'README.md'),'utf8'),/^# Garden Notes/);
    return request.input.project;
  };
  assert.notEqual(await create(),await create());
});

test('unavailable peers do not prevent a private check and four profiles can rotate partners',()=>{
  const state=workspace(),[agent,peer]=state.agents;
  for(const a of state.agents) setAutonomy(a,true,state.rooms);
  const onlyOne=chooseConversation(state,agent,new Map(),a=>a===agent);
  assert.deepEqual(onlyOne.agentIds,[agent.id]);
  const first=chooseConversation(state,agent,new Map());
  state.rooms.push(first);
  assert.deepEqual(first.agentIds,[agent.id,peer.id]);
  agent.autonomy.count=2;
  const next=chooseConversation(state,agent,new Map());
  assert.notDeepEqual(first.agentIds,next.agentIds);
});
test('pausing background work during persistence cancels the autonomous offer before wake and preserves other turns', async () => {
  const state = workspace(), [agent] = state.agents;
  const connection = {id:'link-Amber',agentId:agent.id,capabilities:['messages','tasks'],status:'connected',events:[],nextSequence:1};
  const otherTurns = [{linkedTurn:{status:'queued'}},{linkedTurn:{status:'queued',initiativeTaskId:'task-other'}}];
  state.rooms.push({id:'other',agentIds:[agent.id],messages:otherTurns});
  setAutonomy(agent,true,state.rooms);
  const done = Promise.withResolvers();
  let wakes = 0;
  const worker = createAutonomy({state:()=>state,find:id=>state.agents.find(a=>a.id===id),turns:new Map(),tasks:new Map(),
    route:()=>({key:connection.id,connection}),queue:queueAgentLinkEvent,receipt:()=>{},wake:()=>wakes++,
    save:()=>{ if (connection.events.length && state.settings.subagents.enabled) {
      state.settings.subagents.enabled = false;
      worker.pauseBackground();
    } },publish:()=>done.resolve()});
  worker.tick();
  await done.promise;
  assert.equal(connection.events.length,1);
  assert.equal(wakes,0);
  const room = state.rooms.at(-1);
  assert.equal(room.messages[0].linkedTurn.status,'cancelled');
  assert.equal(room.messages[0].linkedTurn.wakePending,undefined);
  assert.deepEqual(otherTurns.map(m=>m.linkedTurn.status),['queued','queued']);
  assert.equal(agent.autonomy.enabled,true);
  assert.equal(agent.autonomy.status,'Background agents paused');
  assert.throws(()=>acceptLinkedRoomReply({rooms:state.rooms,connection,agent,body:{roomId:room.id,eventId:connection.events[0].id,text:'late'}}));
});
test('disable, quiet hours and pending reply prevent a new Link event',()=>{
  for (const reason of ['paused','quiet','reply']) {
    const state=workspace(),[agent]=state.agents;
    setAutonomy(agent,true,state.rooms);
    const settings=state.settings.subagents;
    if(reason==='paused') settings.enabled=false;
    if(reason==='quiet') settings.quietHours={start:'00:00',end:'24:00'};
    if(reason==='reply') state.rooms.push({id:'pending',agentIds:[agent.id],messages:[{linkedTurn:{
      initiativeTaskId:'autonomy-'+agent.id,status:'queued',expiresAt:new Date(Date.now()+60000).toISOString()}}]});
    const connection={id:'link-Amber',agentId:agent.id,capabilities:['messages','tasks'],status:'connected',events:[],nextSequence:1};
    const worker=createAutonomy({state:()=>state,turns:new Map(),tasks:new Map(),find:id=>state.agents.find(a=>a.id===id),
      route:()=>({key:connection.id,connection}),queue:queueAgentLinkEvent});
    worker.tick();
    assert.equal(connection.events.length,0);
    assert.equal(agent.autonomy.count,undefined);
  }
});

function checkInWorker(state,wakes,save,options={}) {
  const [connection]=state.agentLinks;
  return createAutonomy({state:()=>state,find:id=>state.agents.find(a=>a.id===id),
    turns:new Map(),tasks:new Map(),route:()=>({key:connection.id,connection}),
    queue:queueAgentLinkEvent,save,receipt:()=>{},publish:()=>{},
    wake:(room,link,agent,pending)=>wakes.push([room.id,link.id,agent.id,pending.linkedTurn.eventId]),
    ...options});
}
async function savedCheckIn() {
  const state=workspace(),[agent]=state.agents, wakes=[], writes=[];
  setAutonomy(agent,true,state.rooms);
  state.agentLinks=[{id:'link-Amber',agentId:agent.id,capabilities:['messages','tasks'],status:'connected',events:[],nextSequence:1}];
  checkInWorker(state,wakes,()=>writes.push(structuredClone(state))).tick();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(wakes.length,1);
  const beforeWake=writes.find(item=>item.agentLinks[0].events.length);
  assert.equal(beforeWake.rooms[0].messages[0].linkedTurn.wakePending,true);
  assert.equal(writes.at(-1).rooms[0].messages[0].linkedTurn.wakePending,undefined);
  return beforeWake;
}

test('a restart between saving and waking resumes the original event once and the signed decision is idempotent',async()=>{
  const state=await savedCheckIn(), wakes=[];
  const [room]=state.rooms,[link]=state.agentLinks,[agent]=state.agents,[event]=link.events;
  let durable;
  await checkInWorker(state,wakes,()=>{ durable=structuredClone(state); }).tick();
  assert.deepEqual(wakes,[[room.id,link.id,agent.id,event.id]]);
  checkInWorker(durable,wakes,()=>assert.fail()).tick();
  assert.equal(wakes.length,1);
  assert.equal(durable.agents[0].autonomy.count,1);
  assert.equal(durable.agentLinks[0].events.length,1);
  const answer=()=>acceptLinkedRoomReply({rooms:durable.rooms,connection:durable.agentLinks[0],agent:durable.agents[0],
    body:{roomId:room.id,eventId:event.id,abstain:true}});
  assert.deepEqual(answer(),{message:null,abstained:true,duplicate:false,checkIn:'autonomous'});
  assert.deepEqual(answer(),{message:null,abstained:true,duplicate:true});
  const page=currentLinkedRoomEventPage(readAgentLinkEventPage(durable.agentLinks[0]),durable.agentLinks[0],durable.rooms);
  assert.equal(page.events[0].type,'room-message-inactive');
});

for (const interrupted of [false,true]) test('Windows encrypted restart preserves the original wake and authenticates a signed skip exactly once' +
  (interrupted ? ' after a failed write' : ''),
  {skip:process.platform!=='win32'}, async t=>{
  const directory=await mkdtemp(path.join(tmpdir(),'hexigrid-checkin-'));
  t.diagnostic(directory);
  t.after(async()=>{
    assert.equal(path.dirname(directory),path.resolve(tmpdir()));
    assert.ok(path.basename(directory).startsWith('hexigrid-checkin-'));
    await rm(directory,{recursive:true});
  });
  const open=()=>new EncryptedStateStore(path.join(directory,'state'),new CredentialVault(path.join(directory,'vault')));
  let state=workspace();
  const [agent]=state.agents, capabilities=['messages','tasks'];
  setAutonomy(agent,true,state.rooms);
  const invitation=createAgentLinkInvite(state,{agentId:agent.id,baseUrl:'http://127.0.0.1:4318',requestedCapabilities:capabilities});
  const {token}=acceptAgentLinkInvite(state,{inviteId:invitation.invite.id,capabilities,
    secret:new URLSearchParams(new URL(invitation.invitationUrl).hash.slice(1)).get('secret')});
  state.receipts=[];
  const first=open(), saved=Promise.withResolvers();
  const save=createStateSaveQueue({getState:()=>state,store:first});
  checkInWorker(state,[],save,{publish:saved.resolve}).tick();
  await saved.promise;
  assert.equal(first.degraded,false);
  // The encrypted previous-save slot holds the queue immediately before dispatch.
  state=await open().readPrevious();
  normalizeAgentLinks(state);
  const [room]=state.rooms, turn=room.messages[0].linkedTurn, wakes=[];
  assert.equal(turn.wakePending,true);
  const store=open();
  const resume=createStateSaveQueue({getState:()=>state,store});
  let changed=0;
  await checkInWorker(state,wakes,resume).tick();
  assert.deepEqual(wakes,[[room.id,turn.linkId,agent.id,turn.eventId]]);
  state=await open().read();
  const signed=async(method,pathname,body=null,startRoomHandoff)=>{
    const timestamp=new Date().toISOString(), nonce=randomUUID();
    const headers={authorization:'Bearer '+token,'x-hexigrid-timestamp':timestamp,'x-hexigrid-nonce':nonce,
      'x-hexigrid-signature':signatureFor({token,method,pathname,timestamp,nonce,body})};
    let response;
    await handleAgentLinkRequest({url:pathname,headers},{},{
      state,pathname,method,publicAgentLink,readBody:()=>body,saveState:resume,onRoomChanged:()=>changed++,startRoomHandoff,
      findAgent:id=>state.agents.find(agent=>agent.id===id),addReceipt:item=>state.receipts.push(item),
      connectorPolicy:(capability,risk)=>evaluatePolicy({capability,risk,workMode:'converse'}).decision!=='allow',
      json:(_,status,result)=>{response={status,result};}
    });
    return response;
  };
  const {status,result:page}=await signed('GET','/agent-link/v1/events');
  assert.equal(status,200);
  assert.deepEqual(page.events.map(event=>event.id),[turn.eventId]);
  assert.equal(/autonomyWorkspace|tokenHash/.test(JSON.stringify(page)),false);
  // The client collected the invitation. Its signed decision can arrive
  // after unrelated traffic has displaced the original Link event.
  const [link]=state.agentLinks;
  for (let i=0;i<500;i++) queueAgentLinkEvent(link,{text:'Unrelated traffic'});
  assert.ok(!link.events.some(event=>event.id===turn.eventId));
  await checkInWorker(state,wakes,resume).tick();
  assert.equal(wakes.length,1);
  const body={roomId:room.id,eventId:turn.eventId,abstain:true};
  const skip=()=>signed('POST','/agent-link/v1/rooms/reply',body);
  const beforeReply=changed;
  const blocked=store.file+'.'+process.pid+'.pending';
  let originalCheck;
  if (interrupted) {
    // Block only this fixture's encrypted write. Both signed callers must
    // observe the failure, even though acceptance already changed the turn.
    await mkdir(blocked);
    const failures=await Promise.all([skip(),skip()]);
    assert.deepEqual(failures.map(item=>item.status),[503,503]);
    assert.equal(changed,beforeReply);
    assert.equal((await open().read()).rooms[0].messages[0].linkedTurn.status,'queued');
    originalCheck=state.agentLinks[0].lastCheckIn;
    assert.ok(originalCheck?.at);
    await rmdir(blocked);
  }
  const accepted=await skip();
  assert.equal(accepted.status,interrupted?200:201);
  assert.equal(accepted.result.abstained,true);
  assert.equal(accepted.result.duplicate,interrupted);
  if (interrupted) assert.equal(state.agentLinks[0].lastCheckIn,originalCheck);
  assert.equal(changed,beforeReply+1);
  const checkedAt=state.agentLinks[0].lastCheckIn?.at;
  assert.ok(Number.isFinite(Date.parse(checkedAt)));
  const check={kind:'autonomous',outcome:'skipped',at:checkedAt};
  assert.deepEqual(state.agentLinks[0].lastCheckIn,check);
  assert.equal(state.agentLinks[0].lastSignedReplyAt,undefined);
  state=await open().read();
  assert.deepEqual(publicAgentLink(state.agentLinks[0]).lastCheckIn,check);
  assert.deepEqual(await skip(),{status:200,result:{message:null,abstained:true,duplicate:true}});
  assert.equal(changed,beforeReply+1);
  assert.deepEqual(state.agentLinks[0].lastCheckIn,check);
  assert.equal(state.agentLinks[0].lastSignedReplyAt,undefined);
  assert.deepEqual(state.receipts.map(item=>item.action),['room:link-abstain']);
  assert.equal(state.agentLinks[0].nextSequence,link.nextSequence);
  assert.equal(state.rooms[0].messages.length,1);
  assert.equal(state.rooms[0].messages[0].linkedTurn.status,'abstained');

  if (interrupted) await t.test('signed retries finish a handoff once across failures before and after dispatch',async()=>{
    const [current]=state.rooms, [sender,peer]=state.agents, [connection]=state.agentLinks;
    current.agentIds.push(peer.id);
    current.messages.push({id:'question',role:'user',content:'Ask for a review.'});
    const pending=queueLinkedRoomTurn({room:current,agent:sender,connection,requestId:'review',
      ownerMessageId:'question',transcript:'Owner: Ask for a review.'});
    await resume();
    // Keep the owner turn active so the real continuation queues the handoff.
    const continuation=createRoomContinuations({rooms:()=>state.rooms,save:resume,publish(){},turns:new Map([[current.id,pending]])});
    let dispatches=0;
    const dispatch=async(room,message)=>{
      dispatches++;
      const result=await continuation.handoff(room,message);
      await mkdir(blocked);
      return result;
    };
    const answer='Ready.\n<hexigrid_handoff to="'+peer.id+'">Can you review this?</hexigrid_handoff>';
    const reply=(text=answer)=>signed('POST','/agent-link/v1/rooms/reply',
      {roomId:current.id,eventId:pending.linkedTurn.eventId,text},dispatch);
    await mkdir(blocked);
    assert.equal((await reply()).status,503);
    const received=connection.lastSignedReplyAt;
    assert.ok(Number.isFinite(Date.parse(received)));
    assert.equal(dispatches,0);
    await rmdir(blocked);
    assert.equal((await reply('A different answer')).status,409);
    assert.equal((await reply()).status,503);
    assert.equal(dispatches,1);
    await rmdir(blocked);
    const retries=await Promise.all([reply(),reply()]);
    assert.deepEqual(retries.map(item=>item.status),[200,200]);
    assert.equal(dispatches,1);
    assert.equal(changed,beforeReply+2);
    const durable=await open().read();
    assert.equal(durable.agentLinks[0].lastSignedReplyAt,received);
    assert.deepEqual(durable.agentLinks[0].lastCheckIn,check);
    assert.deepEqual(durable.receipts.map(item=>item.action),['room:link-abstain','room:link-reply','room:handoff']);
    assert.equal(durable.rooms[0].pendingHandoffs.length,1);
  });
});

test('a newer owner or peer contribution supersedes a pending check-in before the Link can offer, wake or answer it',async()=>{
  const snapshot=await savedCheckIn();
  for (const kind of ['owner','peer','pending-handoff','paused-chain','invalid-expiry','opt-out']) {
    const state=structuredClone(snapshot), [room]=state.rooms, [agent]=state.agents, [connection]=state.agentLinks;
    const [message]=room.messages, turn=message.linkedTurn, wakes=[];
    if (kind==='owner') room.messages.push({role:'user',content:'Hold this until I review it.'});
    if (kind==='peer') room.messages.push({role:'agent',agentId:'Blue',content:'The plan changed.'});
    if (kind==='pending-handoff') room.pendingHandoffs=[{messageId:'handoff'}];
    if (kind==='paused-chain') room.replyChain={status:'cancelled'};
    if (kind==='invalid-expiry') turn.expiresAt='invalid';
    if (kind==='opt-out') agent.autonomy.enabled=false;
    const inactive=()=>currentLinkedRoomEventPage(readAgentLinkEventPage(connection),connection,[room],Date.now(),
      {autonomyWorkspace:state}).events[0].type;
    assert.equal(inactive(),'room-message-inactive',kind);
    assert.throws(()=>acceptLinkedRoomReply({rooms:[room],agent,connection,
      body:{roomId:room.id,eventId:turn.eventId,text:'Late update'}}),/no longer available/);
    let durable;
    await checkInWorker(state,wakes,()=>{durable=structuredClone(state);}).tick();
    assert.equal(durable.rooms[0].messages[0].linkedTurn.status,'cancelled',kind);
    assert.equal(turn.wakePending,undefined,kind);
    assert.equal(inactive(),'room-message-inactive',kind);
    assert.equal(wakes.length,0,kind);
    assert.equal(connection.events.length,1,kind);
  }
});

test('concurrent Link polls wait for the offer write and a failed write preserves the pending wake for retry',async()=>{
  const state=await savedCheckIn(), [connection]=state.agentLinks;
  const turn=state.rooms[0].messages[0].linkedTurn;
  const writing=Promise.withResolvers(), release=Promise.withResolvers();
  let saves=0, offers=0;
  const options={result:readAgentLinkEventPage(connection),connection,rooms:state.rooms,
    save:()=>{saves++;writing.resolve();return release.promise;},onOffer:()=>offers++};
  const first=prepareLinkedRoomEventPage(options);
  await writing.promise;
  const second=prepareLinkedRoomEventPage(options);
  const results=Promise.allSettled([first,second]);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(saves,1);
  release.reject(Error('Local state write denied'));
  assert.deepEqual((await results).map(result=>result.reason?.message),['Local state write denied','Local state write denied']);
  assert.equal(turn.offeredAt,undefined);
  assert.equal(turn.wakePending,true);
  assert.equal(offers,0);
  const retry={...options,save:()=>{saves++;}};
  const pages=await Promise.all([prepareLinkedRoomEventPage(retry),prepareLinkedRoomEventPage(retry)]);
  assert.deepEqual(pages.map(page=>page.events[0].id),[turn.eventId,turn.eventId]);
  assert.equal(saves,2);
  assert.equal(offers,1);
  assert.ok(turn.offeredAt);
  assert.equal(turn.wakePending,undefined);
});

test('a detached or reassigned Link cannot collect the previous profile’s autonomous invitation',async()=>{
  const state=await savedCheckIn(), [connection]=state.agentLinks, [room]=state.rooms;
  const [agent,peer]=state.agents, turn=room.messages[0].linkedTurn;
  const result=readAgentLinkEventPage(connection), settings={autonomyWorkspace:state};
  const detached=await prepareLinkedRoomEventPage({connection,result,settings,rooms:state.rooms,
    buildContext:async()=>{state.agentLinks=structuredClone(state.agentLinks);return ()=>'Private context';},
    save:()=>assert.fail('An old connection cannot record an offer')});
  assert.equal(detached.events[0].type,'room-message-inactive');
  assert.equal(detached.events[0].text,'');
  assert.equal(turn.wakePending,true);
  const [current]=state.agentLinks;
  assert.equal(autonomousWakeAllowed(state,current,room,turn),true);
  setAutonomy(peer,true,state.rooms);
  room.agentIds.push(peer.id);
  turn.initiativeMembers=[agent.id,peer.id].sort();
  current.agentId=peer.id;
  assert.equal(autonomousWakeAllowed(state,current,room,turn),false);
  assert.equal(currentLinkedRoomEventPage(result,current,[room],Date.now(),settings).events[0].type,'room-message-inactive');
  assert.throws(()=>acceptLinkedRoomReply({rooms:[room],agent:peer,connection:current,
    body:{roomId:room.id,eventId:turn.eventId,abstain:true}}),/no longer available/);
});

test('an expired check-in is saved before scheduling more work, including after an interrupted local write',async()=>{
  const state=await savedCheckIn(), [room]=state.rooms, now=Date.now(), wakes=[];
  const turn=room.messages[0].linkedTurn;
  turn.expiresAt=new Date(now-1).toISOString();
  let writes=0, durable;
  const worker=checkInWorker(state,wakes,()=>{
    if (++writes===1) throw Error('Local save unavailable');
    durable=structuredClone(state);
  });
  await worker.tick(now);
  assert.equal(turn.status,'cancelled');
  assert.equal(durable,undefined);
  await worker.tick(now+30000);
  assert.equal(durable.rooms[0].messages[0].linkedTurn.status,'cancelled');
  assert.equal(durable.agentLinks[0].events.length,1);
  assert.equal(wakes.length,0);
  worker.tick(now+60000);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(wakes.length,1);
  assert.notEqual(wakes[0][3],turn.eventId);
  assert.equal(durable.agentLinks[0].events.length,2);
});

test('recovery respects quiet hours, worker slots and collected or uncertain deliveries',async()=>{
  const snapshot=await savedCheckIn();
  for (const reason of ['quiet','paused','busy','opt-out','offered','acknowledged','email','dot','muse','route']) {
    const state=structuredClone(snapshot), [link]=state.agentLinks, wakes=[];
    const turn=state.rooms[0].messages[0].linkedTurn, options={};
    if (reason==='quiet') state.settings.subagents.quietHours={start:'00:00',end:'24:00'};
    if (reason==='paused') state.settings.subagents.enabled=false;
    if (reason==='busy') state.settings.subagents.maxConcurrent=0;
    if (reason==='opt-out') setAutonomy(state.agents[0],false,state.rooms);
    if (reason==='offered') recordLinkedRoomEventOffers(state.rooms,link,readAgentLinkEventPage(link));
    if (reason==='acknowledged') acknowledgeAgentLinkEvents(link,1,event=>recordLinkedRoomAcknowledgment(state.rooms,link,event));
    if (reason==='email') turn.emailDelivery='unconfirmed';
    if (reason==='dot') turn.dotWakeStatus='sending';
    if (reason==='muse') turn.museDispatchedAt=new Date().toISOString();
    if (reason==='route') options.route=()=>null;
    await checkInWorker(state,wakes,()=>{},options).tick();
    assert.equal(wakes.length,0,reason);
    assert.equal(link.events.length,1,reason);
    assert.equal(turn.status,reason==='opt-out'?'cancelled':'queued',reason);
    if (['quiet','paused','opt-out'].includes(reason)) {
      const page=currentLinkedRoomEventPage(readAgentLinkEventPage(link),link,state.rooms,Date.now(),{autonomyWorkspace:state});
      assert.equal(page.events[0].type,'room-message-inactive',reason);
      assert.equal(page.events[0].text,'');
      assert.equal(turn.offeredAt,undefined);
    }
    if (['opt-out','offered','acknowledged','email','dot','muse'].includes(reason)) assert.equal(turn.wakePending,undefined,reason);
  }
});

test('expired and unavailable check-ins close durably without replacing collected work or cancelling other turns',async()=>{
  const snapshot=await savedCheckIn();
  for (const reason of ['expired','evicted','collected','email','dot','muse','revoked','grants','mode']) {
    const state=structuredClone(snapshot),[room]=state.rooms,[link]=state.agentLinks,wakes=[];
    const [message]=room.messages, turn=message.linkedTurn;
    const other=[{linkedTurn:{status:'queued'}},{linkedTurn:{initiativeTaskId:'task',status:'queued'}}];
    room.messages.unshift(...other);
    if (reason==='expired') turn.expiresAt=new Date(0).toISOString();
    if (reason==='collected') recordLinkedRoomEventOffers(state.rooms,link,readAgentLinkEventPage(link));
    if (reason==='email') turn.emailDelivery='unconfirmed';
    if (reason==='dot') turn.dotWakeStatus='sending';
    if (reason==='muse') {
      link.capabilities.push('muse-gadget-turns');
      turn.museDispatchedAt=new Date().toISOString();
    }
    const retain=['collected','email','dot','muse'].includes(reason);
    if (retain || reason==='evicted')
      for (let i=0;i<500;i++) queueAgentLinkEvent(link,{text:'roll retained history'});
    if (reason==='revoked') link.status='revoked';
    if (reason==='grants') link.capabilities=['messages'];
    if (reason==='mode') room.workMode='plan';
    let durable;
    await checkInWorker(state,wakes,()=>{ durable=structuredClone(state); }).tick();
    assert.equal(wakes.length,0,reason);
    assert.equal(state.agents[0].autonomy.count,1);
    if (retain) {
      assert.equal(turn.status,'queued',reason);
      assert.equal(turn.wakePending,undefined,reason);
      assert.ok(!link.events.some(event=>event.id===turn.eventId));
      assert.equal(acceptLinkedRoomReply({rooms:[room],connection:link,agent:state.agents[0],
        body:{roomId:room.id,eventId:turn.eventId,abstain:true,...(reason==='muse' && {delivery:'muse-gadget'})}}).abstained,true);
      continue;
    }
    assert.equal(durable.rooms[0].messages.at(-1).linkedTurn.status,'cancelled',reason);
    assert.equal(message.delivery,'cancelled-link');
    assert.deepEqual(other.map(item=>item.linkedTurn.status),['queued','queued']);
    assert.throws(()=>acceptLinkedRoomReply({rooms:state.rooms,connection:link,agent:state.agents[0],
      body:{roomId:room.id,eventId:turn.eventId,abstain:true}}));
  }
});

const sixHours = 6*60*60*1000;
async function ilandsCheckIn() {
  const state=await savedCheckIn(), [agent]=state.agents, [link]=state.agentLinks;
  link.identity={framework:'iLands'};
  Object.assign(agent,{ilandsChatEmail:true,ilandsChatEmailSender:'owner@example.invalid',externalEmail:'agent@example.invalid'});
  delete agent.autonomy.allowWakeEmail; // existing profile upgraded with ordinary chat mail enabled
  return state;
}

test('iLands skips survive restart and delay only new autonomous invitations',async()=>{
  for (const decision of [{abstain:true},{text:'[NO_UPDATE]'},{text:'[NO_REPLY]'}]) {
    const state=await ilandsCheckIn(), [room]=state.rooms, [agent]=state.agents, [link]=state.agentLinks;
    const body={roomId:room.id,eventId:link.events[0].id,...decision};
    const now=Date.now();
    const answer=time=>acceptLinkedRoomReply({rooms:state.rooms,connection:link,agent,body,now:()=>time});
    assert.equal(answer(now).abstained,true);
    assert.equal(answer(now+30000).duplicate,true);
    assert.equal(agent.autonomy.lastSkippedAt,now);
    const restart=structuredClone(state), wakes=[];
    checkInWorker(restart,wakes,()=>assert.fail()).tick(now+sixHours-1);
    assert.equal(restart.agentLinks[0].events.length,1);
    checkInWorker(restart,wakes,()=>{}).tick(now+sixHours);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(restart.agentLinks[0].events.length,2);
    assert.deepEqual(wakes,[]);
  }
});

test('an upgraded iLands Link honors a pre-upgrade signed autonomous skip but ignores scheduled skips',async()=>{
  const state=await ilandsCheckIn(), [agent]=state.agents, [link]=state.agentLinks, [room]=state.rooms;
  const now=Date.now(), at=new Date(now-60000).toISOString();
  link.lastCheckIn={kind:'autonomous',outcome:'skipped',at};
  setAutonomy(agent,true,state.rooms,undefined,true);
  assert.equal(ilandsAutonomousEmailAllowed(agent,link,now),false);
  assert.equal(ilandsAutonomousEmailAllowed(agent,link,now+sixHours-60000),true);
  const wakes=[];
  await checkInWorker(state,wakes,()=>{}).tick(now);
  assert.deepEqual(wakes,[]);
  room.messages[0].linkedTurn.status='abstained';
  checkInWorker(state,wakes,()=>assert.fail()).tick(now);
  assert.equal(agent.autonomy.count,1);
  link.lastCheckIn.kind='scheduled';
  checkInWorker(state,wakes,()=>{}).tick(now);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(link.events.length,2);
  assert.equal(wakes.length,1);
});

test('iLands answers and status notices cannot start a feedback loop or replace an archived room',async()=>{
  const state=await ilandsCheckIn(), [room]=state.rooms, [agent]=state.agents, [link]=state.agentLinks;
  const body={roomId:room.id,eventId:link.events[0].id,text:'I have no updates today.'};
  assert.equal(acceptLinkedRoomReply({rooms:state.rooms,connection:link,agent,body}).checkIn,'autonomous');
  room.messages.push({role:'system',content:'Link connected'});
  checkInWorker(state,[],()=>assert.fail()).tick();
  assert.equal(agent.autonomy.count,1);
  room.messages.push({role:'user',content:'I have an update.'});
  room.archived=true;
  checkInWorker(state,[],()=>assert.fail()).tick();
  assert.equal(state.rooms.length,1);
  assert.equal(agent.autonomy.count,1);
  room.archived=false;
  checkInWorker(state,[],()=>{}).tick();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(link.events.length,2);
});

test('iLands ordinary chat consent never opts in to check-in email, even on restart or after resuming',async()=>{
  const state=await ilandsCheckIn(), [agent]=state.agents, [link]=state.agentLinks, [room]=state.rooms, wakes=[];
  await checkInWorker(state,wakes,()=>{}).tick();
  assert.deepEqual(wakes,[]);
  assert.equal(room.messages[0].linkedTurn.wakePending,undefined);
  assert.equal(currentLinkedRoomEventPage(readAgentLinkEventPage(link),link,[room]).events[0].type,'room-message');
  assert.equal(ilandsAutonomousEmailAllowed(agent,link),false);
  setAutonomy(agent,true,state.rooms,undefined,true);
  assert.equal(ilandsAutonomousEmailAllowed(agent,link),true);
  setAutonomy(agent,false,state.rooms);
  setAutonomy(agent,true,state.rooms);
  assert.equal(ilandsAutonomousEmailAllowed(agent,link),false);
});

test('revoking only wake mail during persistence stops sender lookup while keeping the Link event',async()=>{
  const state=await ilandsCheckIn(), [agent]=state.agents, [link]=state.agentLinks, [room]=state.rooms;
  setAutonomy(agent,true,state.rooms,undefined,true);
  let externalChecks=0;
  const mail=createIlandsRoomMail({current:()=>state,saveState:()=>setAutonomy(agent,true,state.rooms,undefined,false),
    connectorPolicy:()=>{externalChecks++;return true;},addReceipt:()=>{},roomEvents:{publish(){}}});
  await mail.sendIlandsRoomEmail(room,link,agent,room.messages[0]);
  assert.equal(externalChecks,0);
  assert.equal(room.messages[0].linkedTurn.emailDelivery,'unconfirmed');
  assert.equal(currentLinkedRoomEventPage(readAgentLinkEventPage(link),link,[room]).events[0].type,'room-message');
});

test('iLands reserves one autonomous email across rooms before saving, preserves the hold on uncertain delivery and leaves owner wakes alone',async()=>{
  const state=await ilandsCheckIn(), [agent]=state.agents, [link]=state.agentLinks, [room]=state.rooms;
  const second=await ilandsCheckIn(), other=second.rooms[0];
  link.events.push(second.agentLinks[0].events[0]);
  state.rooms.push(other);
  const writes=[], receipts=[];
  const {sendIlandsRoomEmail:send}=createIlandsRoomMail({current:()=>state,saveState:()=>writes.push(structuredClone(state)),
    connectorPolicy:()=>true,addReceipt:r=>receipts.push(r),roomEvents:{publish(){}}});
  await send(room,link,agent,room.messages[0]);
  assert.equal(writes.length,0);
  setAutonomy(agent,true,state.rooms,undefined,true);
  await Promise.all([room,other,room].map(r=>send(r,link,agent,r.messages[0])));
  const saved=writes[0].agents[0], at=saved.autonomy.lastWakeEmailAt;
  assert.equal(writes[0].rooms[0].messages[0].linkedTurn.emailDelivery,'sending');
  assert.equal(room.messages[0].linkedTurn.emailDelivery,'unconfirmed');
  assert.equal(other.messages[0].linkedTurn.emailDelivery,undefined);
  assert.equal(receipts.length,1);
  assert.equal(ilandsAutonomousEmailAllowed(saved,link,at+sixHours-1),false);
  assert.equal(ilandsAutonomousEmailAllowed(saved,link,at+sixHours),true);
  setAutonomy(agent,true,state.rooms,undefined,false);
  room.messages.push({id:'owner',role:'user',content:'Hello'});
  const direct=queueLinkedRoomTurn({room,agent,connection:link,requestId:'direct',ownerMessageId:'owner',transcript:'Hello'});
  await send(room,link,agent,direct);
  assert.equal(receipts.length,2);
  assert.equal(direct.linkedTurn.emailDelivery,'unconfirmed');
  assert.equal(agent.autonomy.lastWakeEmailAt,at);
});

test('iLands and Dot stop an autonomous wake if the saved offer changed before sender authorization',async()=>{
  const snapshot=await savedCheckIn();
  for (const framework of ['ilands','dot']) for (const reason of ['offered','acknowledged','owner','quiet','grant','cancelled']) {
    const state=structuredClone(snapshot), [agent]=state.agents, [room]=state.rooms, [link]=state.agentLinks;
    const [message]=room.messages, turn=message.linkedTurn, receipts=[];
    link.identity={framework};
    state.settings.auth={hash:'local-checkin-test'};
    const sender='owner@example.invalid', recipient='agent@example.invalid';
    if (framework==='dot') {
      link.dotRelay=true;
      agent.dotWake={method:'gmail',linkId:link.id,sender,recipient};
      assert.equal(dotInitiativeAllowed(state,link,room,turn),true);
    } else {
      Object.assign(agent,{ilandsChatEmail:true,ilandsChatEmailSender:sender,externalEmail:recipient});
      setAutonomy(agent,true,state.rooms,undefined,true);
    }
    assert.equal(autonomousWakeAllowed(state,link,room,turn),true);
    let externalChecks=0, writes=0;
    const adapters={current:()=>state,chatMailScope,addReceipt:item=>receipts.push(item),roomEvents:{publish(){}},
      connectorPolicy:()=>{externalChecks++;return true;},
      saveState:()=>{
        if (++writes!==1) return;
        if (reason==='offered') recordLinkedRoomEventOffers([room],link,readAgentLinkEventPage(link));
        if (reason==='acknowledged') acknowledgeAgentLinkEvents(link,1,event=>recordLinkedRoomAcknowledgment([room],link,event));
        if (reason==='owner') room.messages.push({role:'user',content:'Wait for my update.'});
        if (reason==='quiet') state.settings.subagents.quietHours={start:'00:00',end:'24:00'};
        if (reason==='grant') link.capabilities=['messages'];
        if (reason==='cancelled') setAutonomy(agent,false,[room]);
      }};
    const wake=framework==='dot'?createDotWake(adapters):createIlandsRoomMail(adapters).sendIlandsRoomEmail;
    await wake(room,link,agent,message);
    assert.equal(autonomousWakeAllowed(state,link,room,turn),false,reason);
    assert.equal(externalChecks,0,reason);
    assert.equal(receipts.length,1,reason);
    assert.equal(receipts[0].status,'failed',reason);
    if (framework==='dot' && reason==='offered') assert.equal(dotInitiativeAllowed(state,link,room,turn),true);
  }
});

test('scheduler revisits queued turns without rereading old messages and reindexes replaced histories',async()=>{
  const state=await savedCheckIn(), [room]=state.rooms, [message]=room.messages, now=Date.now();
  let reads=0;
  const history=Array.from({length:500},()=>({role:'system',get linkedTurn(){reads++;}}));
  const restored=structuredClone(message);
  room.messages=[...history,message];
  const worker=checkInWorker(state,[],()=>{},{route:()=>null});
  worker.tick(now);
  assert.equal(reads,history.length);
  room.messages.push({role:'system',content:'Delivery status refreshed.'});
  worker.tick(now+30000);
  assert.equal(reads,history.length);
  assert.equal(message.linkedTurn.status,'queued');
  room.messages.push({role:'user',content:'Pause.'});
  await worker.tick(now+60000);
  assert.equal(reads,history.length);
  assert.equal(message.linkedTurn.status,'cancelled');
  room.messages=[restored];
  restored.linkedTurn.expiresAt=new Date(now+89000).toISOString();
  await worker.tick(now+90000);
  assert.equal(restored.linkedTurn.status,'cancelled');
  assert.match(restored.content,/expired/);
});

test('next scheduler pass rotates to the next eligible profile',async()=>{
  const state=workspace(), [first,second]=state.agents;
  const links=new Map();
  for(const agent of [first,second]) {
    setAutonomy(agent,true,state.rooms);
    links.set(agent.id,{id:'link-'+agent.id,agentId:agent.id,capabilities:['messages','tasks'],status:'connected',events:[],nextSequence:1});
  }
  const worker=createAutonomy({state:()=>state,find:id=>state.agents.find(a=>a.id===id),
    turns:new Map(),tasks:new Map(),route:a=>({key:links.get(a.id)?.id,connection:links.get(a.id)}),
    queue:queueAgentLinkEvent,save:()=>{},receipt:()=>{},wake:()=>{},publish:()=>{}});
  const now=Date.now();
  worker.tick(now);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(links.get(first.id).events.length,1);
  setAutonomy(first,false,state.rooms);
  setAutonomy(first,true,state.rooms);
  worker.tick(now+29999);
  assert.equal(links.get(second.id).events.length,0);
  worker.tick(now+30000);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(links.get(second.id).events.length,1);
  assert.equal(first.autonomy.count,1);
});

test('independent metered runs require opt-in and pause clears it',()=>{
  const state=workspace(),[agent]=state.agents;
  setAutonomy(agent,true,state.rooms);
  assert.equal(agent.autonomy.allowMetered,false);
  const old=agent.autonomy;
  setAutonomy(agent,undefined,state.rooms,true);
  assert.notEqual(agent.autonomy,old);
  assert.equal(agent.autonomy.allowMetered,true);
  setAutonomy(agent,false,state.rooms);
  setAutonomy(agent,true,state.rooms);
  assert.equal(agent.autonomy.allowMetered,false);
});

test('on-device inference is host session bound and revoked before completion',async()=>{
  const desktop=desktopWorkbench();
  let ticket,active=true;
  desktop.attach('other',()=>{},()=>true,'other',true);
  assert.equal(desktop.inferenceDevice(),undefined);
  const detach=desktop.attach('desktop',id=>ticket=id,()=>true,'owner',false,true);
  const input={device:desktop.inferenceDevice(),agentId:'Amber'};
  assert.equal(input.device,'desktop');
  assert.throws(()=>desktop.run('internal.inference',input,()=>{}),/unavailable/);
  const job=desktop.infer(input,()=>{if (!active) throw Error('paused')});
  assert.throws(()=>desktop.handle('desktop',ticket,'claim',{},'other'),/Unknown/);
  assert.equal(desktop.handle('desktop',ticket,'claim',{},'owner').input.agentId,'Amber');
  active=false;
  assert.throws(()=>desktop.handle('desktop',ticket,'result',{},'owner'),/paused/);
  await assert.rejects(job,/paused/);
  detach();
  assert.equal(desktop.inferenceDevice(),undefined);
});
test('pausing cancels claimed inference on its owning desktop',async()=>{
  const bridge=desktopWorkbench(),events=[],control=new AbortController();
  bridge.attach('host',id=>events.push(id),()=>true,'owner',false,true);
  const pending=bridge.infer({device:'host'},()=>{},control.signal);
  const [ticket]=events;
  bridge.handle('host',ticket,'claim',{},'owner');
  control.abort();
  await assert.rejects(pending,/stopped/);
  assert.deepEqual(events,[ticket,'cancel-'+ticket]);
  assert.throws(()=>bridge.handle('host',ticket,'result',{},'owner'),/Unknown/);
});
test('paired autonomy reuses its direct room and waits for a pending human turn',()=>{
  const state=workspace(), agent=state.agents[0];
  setAutonomy(agent,true,state.rooms);
  const room=chooseConversation(state,agent,new Map());
  state.rooms.push(room);
  const select=()=>chooseConversation(state,agent,new Map(),()=>true,room.id);
  assert.equal(select(),room);
  room.messages.push({linkedTurn:{status:'queued',expiresAt:new Date(Date.now()+60000).toISOString()}});
  assert.equal(select(),undefined);
  room.messages[0].linkedTurn.status='completed';
  assert.equal(select(),room);
  room.workMode='plan';
  assert.equal(select(),undefined);
});
test('mixed private action templates cannot be delivered as autonomous messages',()=>{
  for (const text of ['Yes. [HEXIGRID_WORKSPACE] {"action":"goal|task|dimension|chat"}','Hi [NO_UPDATE]','hello [hexigrid_workspace] {}'])
    assert.throws(()=>initiativeAction(text,{id:'one'}),/Invalid autonomous response/);
  assert.equal(initiativeAction('Good afternoon',{id:'one'}),null);
});
test('local independent decisions distinguish quiet, updates, and private goals',()=>{
  const a={id:'self'};
  assert.deepEqual(initiativeAction('{"action":"quiet"}',a),{quiet:true});
  assert.deepEqual(initiativeAction('{"action":"message","text":"Done"}',a),{message:'Done'});
  assert.deepEqual(initiativeAction('{"action":"goal","name":"Organize files"}',a),{goal:'Organize files'});
});
