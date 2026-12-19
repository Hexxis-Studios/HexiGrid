import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {ongoingRoomReply} from '../lib/room-continuation.mjs';
import * as cancellation from '../lib/room-reply-cancellation.mjs';
import {queueLinkedRoomTurn, acceptLinkedRoomReply} from '../lib/linked-room-chat.mjs';
import {isLinkedRoomAgent} from '../lib/linked-room-chat-core.mjs';
import {prepareLinkedRoomEventPage} from '../lib/linked-room-chat-core.mjs';
import {orderRoomResponders} from '../lib/room-discussion.mjs';
import {roomRetrievalIntent} from '../lib/room-turn-context.mjs';
import {agentApprovalPolicy,chatApprovalPolicy,chatWorkMode} from '../public/chat-work-mode.mjs';
import {dotInboxPage} from '../lib/dot-room-mail.mjs';
import {DOT_PAIRING_ENABLED} from '../public/workspace-navigation.mjs';

const ownerMessageCode = source => source.match(/^const CHAT_BODY_BYTES = .*;$/m)[0] + '\n' +
  source.slice(source.indexOf('function ownerRoomMessage('), source.indexOf('function normalizeRoomMemoryProject('));
const stopRoomCode = source => source.slice(source.indexOf('async function stopRoomReplyOnHost('), source.indexOf('async function applyWorkspaceReplyStops('));

test('both Link event routes suppress a cancelled wake and preserve the cursor', async () => {
  const source=await readFile(new URL('../lib/agent-link-routes.mjs',import.meta.url),'utf8');
  const accessStart=source.indexOf('    const access = () => agentApprovalPolicy(');
  const accessEnd=source.indexOf('    if (connection.purpose === PROFILE_RETURN_PURPOSE',accessStart);
  assert.ok(accessStart>=0 && accessEnd>accessStart);
  const block=source.slice(accessStart,accessEnd)+source.slice(source.indexOf("    if (method === 'GET' && pathname === '/agent-link/v1/events')"), source.indexOf("    if (method === 'POST' && pathname === '/agent-link/v1/ack')"));
  const event={id:'event',sequence:5,type:'room-message',text:'Cancelled task',metadata:{roomId:'room'}};
  const page={events:[event],nextAfter:5,hasMore:false};
  const room={id:'room',agentIds:['agent'],messages:[{linkedTurn:{linkId:'link',eventId:'event',status:'cancelled'}}]};
  for (const [method,pathname] of [['GET','/agent-link/v1/events'],['POST','/agent-link/v1/events/poll']]) {
    let output;
    const context=vm.createContext({method,pathname,req:{url:pathname,once(){}},res:{},body:{after:0,waitMs:0},connection:{id:'link',agentId:'agent',status:'connected',capabilities:['messages']},state:{rooms:[room],settings:{approvalPolicy:'review'}},URL,AbortController,
      agentApprovalPolicy,findAgent:id=>room.agentIds.includes(id)?{id}:null,
      publicAgentLink:()=>({}),readAgentLinkEventPage:()=>page,waitForAgentLinkEvents:async()=>page,prepareLinkedRoomEventPage,dotInboxPage,
      ctx:{},saveState:async()=>{throw Error('A cancelled event must not be recorded as offered.');},json:(_res,_status,result)=>{output=result;}});
    await vm.runInContext(`(async()=>{${block}})()`,context);
    assert.equal(output.events[0].type,'room-message-inactive');
    assert.equal(output.events[0].text,'');
    assert.equal(output.nextAfter,5);
  }
});

test('paired project context uses current scoped memory and skills and rechecks grants at delivery', async () => {
  const source = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
  const code = source.slice(source.indexOf('async function prepareLinkedRoomContext('), source.indexOf('async function localProfileReply('));
  const runtimeContext = await readFile(new URL('../public/agent-runtime-context.js', import.meta.url), 'utf8');
  const agent = {id:'agent', rules:'Use metric units.'};
  const connection = {agentId:'agent',status:'connected', tokenHash:'fixture',capabilities:['messages','memory-read','workbench-read']};
  const room = {id:'room',agentIds:['agent'],workMode:'research',memoryProjectId:'current-project',messages:[
    {id:'before',role:'user',content:'Measure the ceramic lens cradle.',memoryProjectId:'current-project'},
    {id:'owner',role:'user',content:'Continue please.',memoryProjectId:'current-project'}
  ]};
  let captured;
  const state={rooms:[room],agentLinks:[connection],agentSkills:[],tasks:[],taskRuns:[],settings:{approvalPolicy:'full'}};
  const context=vm.createContext({
    state,findRoom:()=>room,findAgent:()=>agent,chatWorkMode,chatApprovalPolicy,agentApprovalPolicy,currentActiveMemoryLineage:()=> 'lineage',
    withChatPolicy:(_room,_agent,run)=>run(),connectorPolicy:()=>null,roomMemoryScope:r=>({projectId:r.memoryProjectId}),
    roomRetrievalIntent,boundedContextQuery:value=>value,
    datedMemoryStore:{},localMemoryRag:{},buildMemoryTurnContext:async opts=>{captured=opts;return {text:'Current decision: 3 mm.'};},
    listAgentSkills:()=>[],buildAgentSkillContext:(_skills,opts)=>`Skill for ${opts.query}`,roomProjectAssignmentBrief:()=> 'Resume this saved assignment.'
  });
  vm.runInContext(runtimeContext, context);
  const prepare=vm.runInContext(`${code}\nprepareLinkedRoomContext`,context);
  const event={metadata:{roomId:'room',ownerMessageId:'owner',memoryProjectId:'current-project'}};
  const atDelivery=await prepare(room,connection,event);
  assert.equal(captured.scope.projectId,'current-project');
  assert.equal(captured.includeProjectDecision,true);
  assert.equal(captured.latestMessage,'Measure the ceramic lens cradle.');
  assert.match(atDelivery(),/Use metric units/);
  assert.match(atDelivery(),/Current decision: 3 mm/);
  assert.match(atDelivery(),/Skill for Measure the ceramic lens cradle/);
  assert.match(atDelivery(),/Resume this saved assignment/);
  connection.capabilities=['messages','workbench-read'];
  assert.doesNotMatch(atDelivery(),/Current decision/);
  agent.approvalPolicy='ask';
  assert.equal(atDelivery(),'', 'changing the agent’s approval level invalidates the prepared context');
  delete agent.approvalPolicy;
  const freshDelivery=await prepare(room,connection,event);
  assert.match(freshDelivery(),/Use metric units/);
  room.memoryProjectId='another-project';
  assert.equal(atDelivery(),'');
  assert.equal(freshDelivery(),'');
  assert.equal(await prepare(room,connection,event),null);
});
test('actual continuation route durably accepts once and refuses a competing turn or browser model',async()=>{
  const source=await readFile(new URL('../server.mjs',import.meta.url),'utf8');
  const block=ownerMessageCode(source)+source.slice(source.indexOf('  const continuationMatch ='),source.indexOf('  const userMessageMatch ='));
  const room={id:'qa',memoryProjectId:'fixture-project',agentIds:['local','peer'],messages:[]};let body={content:'Harmless QA',agentIds:['local','local'],requestId:'request'},saved=0,kicks=0,browser=false;
  const context=vm.createContext({DOT_PAIRING_ENABLED,pathname:'/api/rooms/qa/turns',method:'POST',req:{},res:{},findRoom:()=>room,readBody:async()=>body,cleanString:value=>String(value||''),findAgent:id=>id==='local'?{id,transport:'local-opencode'}:null,
    state:{agentLinks:[]},isLinkedRoomAgent,authenticatedMemoryOwner:()=>null,
    ongoingRoomReply,activeRoomTurns:new Map(),revokeInactiveRoomApprovals(){},isHostRequest:()=>false,allowedModel:()=>({browser}),id:()=>`owner-${saved}`,now:()=>new Date().toISOString(),MAX_MESSAGES_PER_ROOM:100,
    saveState:async()=>{saved++;assert.equal(room.replyChain.ownerMessageId,room.messages.at(-1).id);},roomEvents:{publish(){}},roomContinuations:{kick(){assert.equal(saved,1);kicks++;}},json:(_res,status,result)=>({status,result})});
  const run=()=>vm.runInContext(`(async()=>{${block}})()`,context);
  await run();assert.equal(saved,1);assert.equal(kicks,1);assert.equal(room.messages.length,1);assert.equal(room.replyChain.agentIds.length,1);
  assert.equal(room.messages[0].memoryProjectId,'fixture-project');
  assert.deepEqual([...room.agentIds], ['local', 'peer'], 'a targeted response does not remove other room members');
  assert.equal((await run()).result.duplicate,true);assert.equal(kicks,1);
  body={...body,requestId:'competing'};assert.equal((await run()).status,409);assert.equal(saved,1);
  room.replyChain.status='completed';browser=true;assert.equal((await run()).status,400);assert.equal(saved,1);
});

test('the room route automatically enables discussion for any selected multi-agent team',async()=>{
  const source=await readFile(new URL('../server.mjs',import.meta.url),'utf8');
  const block=ownerMessageCode(source)+source.slice(source.indexOf('  const continuationMatch ='),source.indexOf('  const userMessageMatch ='));
  const room={id:'qa',agentIds:['local','paired'],messages:[]};
  const profiles={local:{id:'local',name:'First Agent',transport:'local-opencode'},paired:{id:'paired',name:'Second Agent',transport:'agent-link'}};
  let body={content:'Work this out together.',requestId:'mixed-room',agentIds:['local','paired'],discussion:false};
  let captured;
  const context=vm.createContext({DOT_PAIRING_ENABLED,pathname:'/api/rooms/qa/turns',method:'POST',req:{},res:{},findRoom:()=>room,readBody:async()=>body,
    cleanString:value=>String(value||''),findAgent:id=>profiles[id],orderRoomResponders,ongoingRoomReply,activeRoomTurns:new Map(),revokeInactiveRoomApprovals(){},
    state:{agentLinks:[]},isLinkedRoomAgent,authenticatedMemoryOwner:()=>null,
    isHostRequest:()=>false,allowedModel:()=>null,id:()=>`owner-${room.messages.length}`,now:()=>new Date().toISOString(),MAX_MESSAGES_PER_ROOM:100,
    saveState:async()=>{},roomEvents:{publish(){}},roomContinuations:{kick(){}},json:(_res,status,result)=>{captured={status,result};}});
  await vm.runInContext(`(async()=>{${block}})()`,context);
  assert.equal(captured.status,202);
  assert.equal(room.replyChain.discussion,true);
  assert.deepEqual([...room.replyChain.agentIds],['local','paired']);
  room.replyChain.status='completed';
  body={...body,agentIds:['paired','local'],requestId:'ordered-room',
    content:'First Agent, pose a question. Second Agent, answer it.'};
  await vm.runInContext(`(async()=>{${block}})()`,context);
  assert.equal(captured.status,202);
  assert.deepEqual([...room.replyChain.agentIds],['local','paired']);
});

test('resume route requires the exact saved request and forwards the owner choice',async()=>{
  const source=await readFile(new URL('../server.mjs',import.meta.url),'utf8');
  const block=source.slice(source.indexOf('  const roomResumeMatch ='),source.indexOf('  const userMessageMatch ='));
  const room={id:'qa',archived:false,replyChain:{requestId:'saved-request',status:'interrupted'}};
  let body={requestId:'saved-request',choice:'continue'},decision=null;
  const context=vm.createContext({pathname:'/api/rooms/qa/resume',method:'POST',req:{},res:{},findRoom:()=>room,readBody:async()=>body,
    state:{settings:{auth:{}}},
    cleanString:value=>String(value||''),roomContinuations:{resume:async(actual,choice)=>{assert.equal(actual,room);decision=choice;return {room:actual,requestId:choice.requestId,choice:choice.choice};}},
    json:(_res,status,result)=>({status,result})});
  const run=()=>vm.runInContext(`(async()=>{${block}})()`,context);
  const result=await run();
  assert.equal(result.status,202);
  assert.equal(result.result.resumed,true);
  assert.equal(decision.requestId,'saved-request');
  assert.equal(decision.choice,'continue');
  body={requestId:'',choice:'retry'};
  assert.equal((await run()).status,400);
});

test('saving a targeted user message preserves room history beyond the former 300-message limit', async () => {
  const source = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
  const block = ownerMessageCode(source) + source.slice(source.indexOf('  const userMessageMatch ='), source.indexOf('  const callTranscriptMatch ='));
  const room = { id:'qa', name:'QA', agentIds:['local','peer'], messages:Array.from({length:350}, (_, index) => ({ id:`old-${index}`, role:'user', content:`History ${index}` })) };
  const context = vm.createContext({ DOT_PAIRING_ENABLED,pathname:'/api/rooms/qa/messages/user', method:'POST', req:{}, res:{},
    findRoom:()=>room, activeRoomTurns:new Map(), ongoingRoomReply, readBody:async()=>({content:'QA',agentIds:['local']}),
    cleanString:value=>String(value||''), findAgent:id=>({id}), revokeInactiveRoomApprovals(){}, id:()=> 'msg-qa',
    now:()=>new Date().toISOString(), addActivity(){}, saveState:async()=>{},
    json:(_res,status,result)=>({status,result}) });
  assert.equal((await vm.runInContext(`(async()=>{${block}})()`, context)).status, 200);
  assert.deepEqual([...room.agentIds], ['local', 'peer']);
  assert.equal(room.messages.length, 351);
  assert.equal(room.messages[0].id, 'old-0');
  assert.equal(room.messages.at(-1).id, 'msg-qa');
  assert.equal(room.messages.at(-1).memoryProjectId, null);
  assert.equal(Object.hasOwn(room.messages[0], 'memoryProjectId'), false, 'saving does not rewrite legacy attribution');
});

test('a signed reply cannot slip through while a stop is being saved', async () => {
  const source = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
  const block = stopRoomCode(source) + source.slice(source.indexOf('  const roomStopMatch ='), source.indexOf("  if (pathname === '/api/live/transcripts'"));
  const agent = { id:'agent', name:'QA' };
  const connection = { id:'link', agentId:agent.id, status:'connected', capabilities:['messages'], events:[], nextSequence:1 };
  const room = { id:'qa', name:'QA room', agentIds:[agent.id], messages:[{ id:'owner-message', role:'user', content:'QA' }], replyChain:{ requestId:'request', status:'running' } };
  room.replyChain.discussionRoundRequests = { '1:agent': 'round-request' };
  const pending = queueLinkedRoomTurn({ room, connection, agent, requestId:'round-request', transcript:'QA', ownerMessageId:'owner-message' });
  let release, entered;
  const stopping = new Promise(resolve => { entered = resolve; });
  const paused = new Promise(resolve => { release = resolve; });
  const context = vm.createContext({ pathname:'/api/rooms/qa/stop', method:'POST', req:{}, res:{}, findRoom:()=>room,
    readBody:async()=>({ requestId:'request' }), activeRoomTurns:new Map(), ongoingRoomReply, ...cancellation,
    roomContinuations:{ stop:async()=>{ entered(); await paused; return true; } }, pendingRoomWorkspace:new Map(),
    state:{}, saveState:async()=>{}, addReceipt:()=>{}, linkedRoomWaiters:{changed(){}}, roomEvents:{publish(){}},
    json:(_res,status,result)=>({status,result}) });
  const result = vm.runInContext(`(async()=>{${block}})()`, context);
  await stopping;
  try {
    assert.equal(pending.linkedTurn.status, 'cancelled');
    assert.throws(() => acceptLinkedRoomReply({ rooms:[room], connection, agent,
      body:{ roomId:room.id, eventId:pending.linkedTurn.eventId, text:'Late reply' } }), /cancelled or expired/);
  } finally { release(); }
  assert.equal((await result).status, 200);
});

test('a queued paired reply can be cancelled while a different agent is working', async () => {
  const source = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
  const block = stopRoomCode(source) + source.slice(source.indexOf('  const roomStopMatch ='), source.indexOf("  if (pathname === '/api/live/transcripts'"));
  const handoff = { id:'source-handoff', messageType:'agent-handoff', handoffStatus:'pending' };
  const queued = { linkedTurn:{ requestId:'linked-request', status:'queued', ownerMessageId:handoff.id } };
  const room = { id:'qa', messages:[handoff,queued], replyChain:{ requestId:'local-request', status:'running' } };
  const controller = new AbortController();
  const context = vm.createContext({ pathname:'/api/rooms/qa/stop', method:'POST', req:{}, res:{}, findRoom:()=>room,
    readBody:async()=>({requestId:'linked-request'}), activeRoomTurns:new Map([['qa',{requestId:'local-request',controller}]]), ongoingRoomReply, ...cancellation,
    roomContinuations:{stop:async()=>{throw Error('the other agent must keep working');}}, pendingRoomWorkspace:new Map(),
    state:{}, saveState:async()=>{}, addReceipt:()=>{}, linkedRoomWaiters:{changed(){}}, roomEvents:{publish(){}},
    json:(_res,status,result)=>({status,result}) });
  const result=await vm.runInContext(`(async()=>{${block}})()`,context);
  assert.equal(result.status,200);
  assert.equal(result.result.stopped,true);
  assert.equal(queued.linkedTurn.status,'cancelled');
  assert.equal(handoff.handoffStatus,'cancelled');
  assert.equal(controller.signal.aborted,false);
  assert.equal(room.replyChain.status,'running');
});

test('Cancel request selects one saved Link message even when other agents share the group request ID', async () => {
  const source = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
  const block = source.slice(source.indexOf('  const roomStopMatch ='), source.indexOf("  if (pathname === '/api/live/transcripts'"));
  const room = { id:'qa', agentIds:['a','b'], messages:[{ id:'owner',role:'user',content:'Review.' }],
    replyChain:{requestId:'shared',status:'running'} };
  const turns = room.agentIds.map(id => queueLinkedRoomTurn({ room, agent:{id,name:id},
    connection:{id:'link-'+id,agentId:id,status:'connected',capabilities:['messages'],events:[],nextSequence:1},
    requestId:'shared',ownerMessageId:'owner',transcript:'Review.' }));
  const receipts = [];
  const context = vm.createContext({ pathname:'/api/rooms/qa/stop', method:'POST', req:{}, res:{}, findRoom:()=>room,
    readBody:async()=>({requestId:'shared',linkedMessageId:turns[0].id}), ...cancellation,
    saveState:async()=>{}, addReceipt:receipt=>receipts.push(receipt), linkedRoomWaiters:{changed(){}}, roomEvents:{publish(){}},
    json:(_res,status,result)=>({status,result}) });
  const stop = () => vm.runInContext(`(async()=>{${block}})()`, context);
  assert.equal((await stop()).result.stopped,true);
  assert.equal((await stop()).result.stopped,false);
  assert.deepEqual(turns.map(item=>item.linkedTurn.status),['cancelled','queued']);
  assert.deepEqual(receipts.map(item=>item.agentId),['a']);
  assert.equal(room.replyChain.status,'running');
});
