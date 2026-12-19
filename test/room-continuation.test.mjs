import test from 'node:test';
import assert from 'node:assert/strict';
import {cancelRestoredRoomWork,createRoomContinuations} from '../lib/room-continuation.mjs';
import {roomContextSummary,isFocusedCodeReview,roomProjectAssignmentBrief,roomTurnContext} from '../lib/room-turn-context.mjs';

test('reply evidence counts actual context sources without copying their contents or IDs', () => {
  const summary = roomContextSummary({prompt: 'private', scope: {projectId:'private'}, memoryPrompt:'private',
    dimensionContext:'private', requestedMemory:'private', workspaceFiles: 2, projectAssignmentBrief: 'private',
    contextNodes: ['HG:memory-fact:private','HG:agent-skill:private','HG:agent-skill:private','HG:memory-note:private']});
  assert.match(summary, /Project chat.*7 prompt characters.*saved facts 1.*owner notes 1.*skills 1.*workspace excerpts 2.*Dimensions.*assignment brief/);
  assert.doesNotMatch(summary,/private/);
  assert.equal(roomContextSummary({prompt:'ok',contextNodes:[]}), 'Chat · 2 prompt characters');
});

test('focused code reviews need supplied code and an explicit read-only request', () => {
  assert.equal(isFocusedCodeReview('Final read-only check. Compare `findLast` and `[...messages].reverse().find`.'), true);
  assert.equal(isFocusedCodeReview('Read-only check for `public/chat-ui.js`.'), false);
  assert.equal(isFocusedCodeReview('Compare `findLast()` against the repository implementation. Do not edit.'), false);
  assert.equal(isFocusedCodeReview('Compare `findLast()` and then fix the caller.'), false);
  assert.equal(isFocusedCodeReview('Continue please.'), false);
});

test('paired turns retain the current request, relevant earlier turns and current peer replies', () => {
  const room={memoryProjectId:'active',messages:[
    {id:'foreign',role:'user',memoryProjectId:'other',content:'Set the ceramic cradle height.'},
    {id:'alien',role:'agent',content:'UNRELATED PROJECT VALUE'},
    {id:'earlier',role:'user',memoryProjectId:'active',content:'Measure the ceramic cradle height.'},
    {id:'result',role:'agent',content:'It measured three millimeters.'},
    ...Array.from({length:20}, (_,i)=>({id:`old-${i}`,role:'user',memoryProjectId:'active',content:`Unrelated old request ${i}`})),
    {id:'question',role:'user',memoryProjectId:'active',content:'Check the ceramic cradle height again.'},
    {id:'peer',role:'agent',content:'I rechecked it. Agree on three millimeters?'},
    {id:'future',role:'user',memoryProjectId:'active',content:'Future owner question.'}
  ]};
  const review=roomTurnContext(room,{parentId:'question',linked:true});
  assert.match(review,/three millimeters/);
  assert.match(review,/Agree on three millimeters\?/);
  assert.match(review,/Current request — user: Check the ceramic cradle height again/);
  assert.doesNotMatch(review,/UNRELATED PROJECT VALUE|Unrelated old request|Future owner question/);
  room.messages.push({id:'math',role:'user',memoryProjectId:'active',content:'Aster, what is 14 + 9?'});
  assert.equal(roomTurnContext(room,{parentId:'math',linked:true}),'Current request — user: Aster, what is 14 + 9?');
});
import {acceptLinkedRoomReply,queueLinkedRoomTurn} from '../lib/linked-room-chat.mjs';
import {LINKED_ROOM_DISCUSSION_WAIT_MS} from '../lib/room-discussion.mjs';

test('linked context identifies its exact request and excludes later conversation', () => {
  const room = { messages: [
    {id:'old', role:'user', author:'Owner', content:'Check 11 + 4.'},
    {id:'current', role:'user', author:'Owner', content:'Check 8 + 7.'},
    {id:'later', role:'user', author:'Owner', content:'A newer unrelated request.'}
  ] };
  const context = roomTurnContext(room, {parentId:'current', linked:true});
  assert.doesNotMatch(context, /Owner: Check 11 \+ 4\./, 'an independent question does not need the previous arithmetic question');
  assert.match(context, /Current request — Owner: Check 8 \+ 7\.$/);
  assert.doesNotMatch(context, /newer unrelated request/);
});
import {handoffFingerprint} from '../lib/room-handoff.mjs';
import {roomOwnerAddressesAgent, roomOwnerAddressesAgentForReply} from '../lib/room-workspace-actions.mjs';

test('a direct address after a preface is recognized for replies without broadening folder authorization', () => {
  const message = 'QA check by Codex: Tracie, ask Aster to verify the result.';
  assert.equal(roomOwnerAddressesAgentForReply(message, 'Tracie'), true);
  assert.equal(roomOwnerAddressesAgentForReply(message, 'Aster'), false);
  assert.equal(roomOwnerAddressesAgent(message, 'Tracie'), false);
  assert.equal(roomOwnerAddressesAgentForReply('Please ask Tracie, if available.', 'Tracie'), false);
});

test('a bare request to continue and finish recovers the task without misclassifying new instructions', () => {
  const room = { messages: [{ role: 'user', content: 'Draft the release notes.' },
    { role: 'user', content: 'Please continue and finish.' }] };
  assert.match(roomTurnContext(room), /Earlier owner message for this follow-up — user: Draft the release notes/);
  room.messages[1].content = 'Please continue and finish the database migration.';
  assert.doesNotMatch(roomTurnContext(room), /Earlier owner message for this follow-up/);
});

test('an invalid queued handoff does not strand the next valid handoff', async () => {
  const f = fixture({ withLocalPeer: true });
  f.room.replyChain.status = 'completed';
  f.room.pendingHandoffs = [{ messageId: 'stale' }];
  const stale = { id: 'stale', messageType: 'agent-handoff', handoffFromAgentId: 'removed', handoffToAgentId: 'local', handoffStatus: 'pending' };
  const valid = { id: 'valid', messageType: 'agent-handoff', handoffFromAgentId: 'local', handoffToAgentId: 'local-peer', content: 'Please review this.' };
  f.room.messages.push(stale, valid);
  const result = await f.manager.handoff(f.room, valid);
  assert.equal(result.started, true);
  await f.manager.settled(f.room);
  assert.equal(stale.handoffStatus, 'failed');
  assert.equal(f.room.pendingHandoffs.length, 0);
  assert.ok(f.calls.includes('local-peer'));
});

test('restart recovers a handoff queued after a completed turn', async () => {
  const f = fixture({ withLocalPeer: true });
  f.room.replyChain.status = 'completed';
  f.room.messages.push({ id: 'saved-handoff', messageType: 'agent-handoff', handoffFromAgentId: 'local', handoffToAgentId: 'local-peer', content: 'Please review this.', handoffStatus: 'pending' });
  f.room.pendingHandoffs = [{ messageId: 'saved-handoff' }];
  await f.manager.recover();
  await f.manager.settled(f.room);
  assert.ok(f.calls.includes('local-peer'));
  assert.equal(f.room.pendingHandoffs.length, 0);
});

test('recovered handoffs retain repeat protection from persisted discussion history', async () => {
  const question = 'Can you verify this?';
  const f = fixture({ withLocalPeer:true, respondImpl:async () => ({ ok:true,
    content:`<hexigrid_handoff to="local">${question}</hexigrid_handoff>` }) });
  f.room.replyChain.status = 'completed';
  const saved = { id:'saved-handoff', messageType:'agent-handoff', handoffFromAgentId:'local', handoffToAgentId:'local-peer',
    content:'Please review.', handoffStatus:'pending', handoffHistory:[handoffFingerprint('local-peer','local',question)] };
  f.room.messages.push(JSON.parse(JSON.stringify(saved)));
  f.room.pendingHandoffs = [{messageId:saved.id}];
  await f.manager.recover();
  await f.manager.settled(f.room);
  assert.equal(f.room.messages.filter(item => item.messageType === 'agent-handoff').length, 1);
  assert.ok(f.room.messages.some(item => /repeated a question/.test(item.content)));
});

test('restoring a backup preserves messages but does not run old pending handoffs', async () => {
  const f = fixture({ withLocalPeer: true });
  f.room.replyChain.status = 'completed';
  const handoff = { id: 'old-handoff', messageType: 'agent-handoff', handoffFromAgentId: 'local', handoffToAgentId: 'local-peer', content: 'Old request', handoffStatus: 'pending' };
  f.room.messages.push(handoff);
  f.room.pendingHandoffs = [{ messageId: handoff.id }];
  const restored = cancelRestoredRoomWork(f.room);
  assert.equal(restored.messages.at(-1).handoffStatus, 'cancelled');
  assert.equal(handoff.handoffStatus, 'pending', 'the source backup is not mutated');
  assert.equal(restored.messages.at(-1).content, 'Old request');
  assert.equal(restored.pendingHandoffs.length, 0);
  assert.equal(restored.replyChain.status, 'cancelled');
});

test('a reply answers its own handoff, not a later queued request for the same agent', async () => {
  let releaseFirst, releaseSecond, secondStarted;
  const firstStarted = Promise.withResolvers();
  const started = new Promise(resolve => { secondStarted = resolve; });
  let calls = 0;
  const f = fixture({ withLocalPeer: true, respondImpl: async () => {
    calls++;
    if (calls === 1) await new Promise(resolve => { releaseFirst = resolve; firstStarted.resolve(); });
    else { secondStarted(); await new Promise(resolve => { releaseSecond = resolve; }); }
    return { ok: true, content: 'Reviewed.' };
  } });
  f.room.replyChain.status = 'completed';
  const first = { id: 'first', messageType: 'agent-handoff', handoffFromAgentId: 'local', handoffToAgentId: 'local-peer', content: 'First' };
  const second = { id: 'second', messageType: 'agent-handoff', handoffFromAgentId: 'local', handoffToAgentId: 'local-peer', content: 'Second' };
  f.room.messages.push(first, second);
  await f.manager.handoff(f.room, first);
  await firstStarted.promise;
  await f.manager.handoff(f.room, second);
  releaseFirst();
  await started;
  assert.equal(first.handoffStatus, 'answered');
  assert.equal(second.handoffStatus, 'pending');
  releaseSecond();
  await f.manager.settled(f.room);
  assert.equal(second.handoffStatus, 'answered');
});

function fixture({blockedAgent = '', respondImpl, linkedRespondImpl, waitImpl, saveImpl, withLocalPeer = false, linkedLabelAsLocal = false} = {}) {
  const pairedTransport=linkedLabelAsLocal?'local-opencode':'agent-link';
  const agents=[{id:'external-a',name:'External A',transport:pairedTransport},{id:'external-b',name:'External B',transport:pairedTransport},{id:'local',name:'Local'},...(withLocalPeer?[{id:'local-peer',name:'Local Peer'}]:[])];
  const links=agents.slice(0,2).map(agent=>({id:`link-${agent.id}`,agentId:agent.id,status:'connected',capabilities:['messages'],events:[],nextSequence:1}));
  const room={id:'room',agentIds:agents.map(item=>item.id),messages:[{id:'owner',role:'user',content:'Harmless QA'}],replyChain:{requestId:'request',ownerMessageId:'owner',agentIds:agents.map(item=>item.id),index:0,status:'ready'}};
  const turns=new Map(),snapshots=[],calls=[],queued=[];
  const manager=createRoomContinuations({rooms:()=>[room],save:async()=>{snapshots.push(structuredClone(room)); if(saveImpl) await saveImpl(room);},publish(){},turns,
    findAgent:id=>agents.find(item=>item.id===id),isLinked:agent=>links.some(link=>link.agentId===agent?.id&&link.status==='connected'&&link.capabilities.includes('messages')),isBrowser:()=>false,
    validate(agent){if(agent.id===blockedAgent)throw Error('Current policy blocks this conversation.');},
    queue:(room,agent,chain,transcript)=>{
      const link=links.find(item=>item.agentId===agent.id);if(!link)return null;
      const item=queueLinkedRoomTurn({room,connection:link,agent,requestId:chain.requestId,ownerMessageId:chain.ownerMessageId,transcript});
      queued.push({agent,link,item,transcript});return item;
    },
    wait:async options=>{
      if(waitImpl)return waitImpl(options,{room,agents,links,queued});
      if(!linkedRespondImpl)throw new Error('The room turn must not wait for an external agent.');
      const dispatched=queued.find(item=>item.item.linkedTurn.eventId===options.eventId);
      if(!dispatched)throw new Error('The test Link event was not queued.');
      const text=await linkedRespondImpl(dispatched.agent,dispatched.transcript,dispatched.item);
      const accepted=acceptLinkedRoomReply({rooms:[room],connection:dispatched.link,agent:dispatched.agent,
        findAgent:id=>agents.find(item=>item.id===id),body:{roomId:room.id,eventId:options.eventId,text}});
      if (accepted.handoff) await manager.handoff(room,accepted.handoff.message);
      return {...accepted,room,pending:dispatched.item};
    },
    respond:async(agent,context,chain,signal)=>{calls.push(agent.id);return respondImpl?respondImpl(agent,context,chain,signal):{ok:true,content:'Actual local reply'};},
    message:(agent,response,chain)=>({role:'agent',agentId:agent.id,author:agent.name,content:response.content,turnRequestId:chain.requestId})});
  return {room,agents,links,manager,turns,snapshots,calls,queued};
}

test('group turn fans the same message to every paired Link and does not wait for them',async()=>{
  const f=fixture();f.manager.kick(f.room);await f.manager.settled(f.room);
  assert.deepEqual(f.links.map(link=>link.events.length),[1,1]);
  assert.deepEqual(f.queued.map(item=>item.agent.id),['external-a','external-b']);
  assert.equal(f.queued[0].transcript,f.queued[1].transcript);
  assert.equal(f.links.every(link=>link.events[0].metadata.silenceIsAcceptable),true);
  assert.equal(f.room.replyChain.status,'completed');
  assert.equal(f.calls.length,1);
  assert.equal(f.room.messages.find(item=>item.content==='Actual local reply').turnRequestId,'request');

  // Signed Link replies can arrive independently after the owner-facing turn settles.
  for(const item of f.queued) acceptLinkedRoomReply({rooms:[f.room],connection:item.link,agent:item.agent,
    body:{roomId:f.room.id,eventId:item.item.linkedTurn.eventId,text:`Reply from ${item.agent.name}`}});
  assert.deepEqual(f.room.messages.filter(item=>item.delivery==='signed-link').map(item=>item.content),['Reply from External A','Reply from External B']);
});

test('group dispatch retains the active request under history pressure and keeps internal status local', async () => {
  const fixtureRun = fixture({
    respondImpl: (_agent, transcript) => {
      assert.match(transcript, /Harmless QA/);
      assert.match(transcript, /Latest peer result/);
      return { ok: true, content: 'Context verified' };
    }
  });
  fixtureRun.room.messages.push(
    ...Array.from({ length: 23 }, (_, index) => ({
      role: 'agent', author: 'Peer', content: `Draft ${index}: ${'context '.repeat(512)}`
    })),
    { role: 'agent', author: 'Peer', content: 'Latest peer result' },
    { role: 'system', content: 'Private approval fixture', chatApproval: { status: 'denied' } }
  );
  const raw = fixtureRun.room.messages.slice(-18).map(message => `${message.author || message.role}: ${message.content}`).join('\n');
  fixtureRun.manager.kick(fixtureRun.room);
  await fixtureRun.manager.settled(fixtureRun.room);
  assert.equal(fixtureRun.room.messages.at(-1).content, 'Context verified');
  for (const { transcript } of fixtureRun.queued) {
    assert.match(transcript, /Harmless QA/);
    assert.match(transcript, /Latest peer result/);
    assert.ok(transcript.length <= 16_000);
    assert.ok(transcript.length < raw.length / 4);
    assert.doesNotMatch(transcript, /Private approval fixture|Draft 5:/);
  }
  assert.ok(fixtureRun.room.messages.some(message => message.content.length > 4_000), 'saved chat remains intact');
});

test('short follow-ups retain the preceding owner request without replacing the active turn', () => {
  const previous = { id: 'earlier', role: 'user', content: 'Keep the staging database read-only.' };
  const current = { id: 'continue', role: 'user', content: 'Please continue.' };
  const room = { messages: [
    previous, ...Array.from({ length: 25 }, () => ({ role: 'agent', content: 'Progress report' })), current
  ] };
  const local = roomTurnContext(room, { parentId: current.id });
  assert.match(local, /Earlier owner message for this follow-up — user: Keep the staging database read-only\./);
  assert.match(local, /user: Please continue\.$/);
  const linked = roomTurnContext(room, { parentId: current.id, linked: true });
  assert.match(linked, /Earlier owner message for this follow-up — user: Keep the staging database read-only\./);
  assert.match(linked, /Current request — user: Please continue\.$/);
  const later = { id: 'later', role: 'user', content: 'Switch to the production database.' };
  room.messages.push(later);
  assert.doesNotMatch(roomTurnContext(room, { parentId: current.id, linked: true }), /production database/);
  room.messages.pop();
  current.content = 'Opening requirements. ' + 'detail '.repeat(1400) + 'Final constraint: keep existing data.';
  const long = roomTurnContext(room, { parentId: current.id });
  assert.ok(long.length <= 16_000);
  assert.match(long, /Opening requirements/);
  assert.match(long, /middle omitted/);
  assert.match(long, /Final constraint: keep existing data\./);
});

test('older relevant owner context retains both the request and its final constraint', () => {
  const earlier = { id:'earlier', role:'user', content:'Investigate the workspace deployment. ' + 'details '.repeat(120) + 'Keep the existing workspace data.' };
  const current = { id:'current', role:'user', content:'Continue the workspace deployment changes.' };
  const room = { messages:[earlier, ...Array.from({length:25}, () => ({role:'agent', content:'Progress.'})), current] };
  const context = roomTurnContext(room, {parentId:'current'});
  assert.match(context, /Relevant earlier owner message: Investigate the workspace deployment/);
  assert.match(context, /Keep the existing workspace data\./);
  assert.match(context, /middle omitted/);
  assert.ok(context.length <= 16000);
  const linked = roomTurnContext(room, {parentId:'current', linked:true});
  assert.match(linked, /Relevant earlier owner message: Investigate the workspace deployment/);
  assert.match(linked, /Keep the existing workspace data\./);
  assert.match(linked, /Current request — user: Continue the workspace deployment changes\.$/);
  assert.ok(linked.length <= 16000);
});

test('older matched requests stay within the current project after a chat is reclassified', () => {
  const owner = (id, memoryProjectId, content) => ({ id, role: 'user', memoryProjectId, content });
  const room = { memoryProjectId: 'ceramic', messages: [
    owner('old', 'brass', 'Review the workspace deployment. The brass root was D:\\Brass'),
    owner('current-scope', 'ceramic', 'Review the workspace deployment. The ceramic root is D:\\Ceramic'),
    ...Array.from({ length: 25 }, () => ({ role: 'agent', content: 'Progress.' })),
    owner('request', 'ceramic', 'What folder does the workspace deployment need?')
  ] };
  const context = roomTurnContext(room, { parentId: 'request' });
  assert.match(context, /Relevant earlier owner message: .*ceramic root/);
  assert.match(context, /Earlier folder typed by the owner: "D:\\\\Ceramic"/);
  assert.doesNotMatch(context, /brass|Brass/);
});

test('a resume brief uses only the exact room, project and assignee and cites retained review runs', () => {
  const room = { id: 'room-a', memoryProjectId: 'project-a', agentIds: ['worker'] };
  const task = { id: 'task-a', kind: 'assignment', originRoomId: room.id, originProjectId: room.memoryProjectId,
    agentId: 'worker', name: 'Review layouts', status: 'needs_changes', prompt: 'Private task instructions' };
  const done = { ...task, id: 'task-verified', name: 'Check navigation', status: 'completed',
    lastRunId: 'run-a', review: { verdict: 'verified', runId: 'review-a', note: 'Private reviewer notes' } };
  const tasks = [task, done, { ...task, id: 'task-project-b', originProjectId: 'project-b' },
    { ...task, id: 'task-room-b', originRoomId: 'room-b' }, { ...task, id: 'task-peer', agentId: 'peer' },
    { ...task, id: 'task-legacy', originProjectId: undefined }];
  const runs = [{ id: 'run-a', taskId: done.id, status: 'completed', output: 'Private raw output' },
    { id: 'review-a', taskId: done.id, kind: 'review', status: 'completed' }];
  const brief = roomProjectAssignmentBrief(room, 'worker', tasks, runs);
  assert.match(brief, /Review layouts.*needs_changes.*Read the saved review/);
  assert.match(brief, /Check navigation.*run-a.*review-a/);
  assert.doesNotMatch(brief, /task-project-b|task-room-b|task-peer|task-legacy|Private/);
  assert.doesNotMatch(roomProjectAssignmentBrief(room, 'worker', tasks, runs.slice(0, 1)), /lastVerifiedAssignment/);
  assert.equal(roomProjectAssignmentBrief({ ...room, archived: true }, 'worker', tasks, runs), '');
});

test('paused revisions cite only the retained submission and the assigned reviewer’s matching decision', () => {
  const room = { id: 'room', memoryProjectId: 'project', agentIds: ['worker', 'reviewer'] };
  const task = { id: 'task', name: 'Correct labels', kind: 'assignment', status: 'paused',
    agentId: 'worker', reviewerAgentId: 'reviewer', originRoomId: room.id, originProjectId: room.memoryProjectId,
    lastRunId: 'submission', review: { verdict: 'needs_changes', sourceRunId: 'submission', runId: 'review',
      reviewerAgentId: 'reviewer', note: 'Private change list' } };
  const submission = { id: 'submission', taskId: task.id, status: 'completed', agentId: 'worker' };
  const review = { id: 'review', taskId: task.id, status: 'completed', kind: 'review', agentId: 'reviewer' };
  const brief = (runs, overrides = {}) => roomProjectAssignmentBrief(room, 'worker', [{ ...task, ...overrides }], runs);
  assert.match(brief([review, submission]), /Check with the owner.*"revision":\{"sourceRunId":"submission","reviewRunId":"review"/);
  assert.doesNotMatch(brief([review, submission]), /Private|lastVerifiedAssignment/);
  for (const runs of [[submission], [review], [submission, { ...review, agentId: 'other' }],
    [submission, { ...review, agentId: undefined }], [{ ...submission, agentId: undefined }, review],
    [{ ...submission, kind: 'review' }, review], [{ ...submission, agentId: 'other' }, review],
    [submission, { ...review, status: 'interrupted' }]]) assert.doesNotMatch(brief(runs), /revision/);
  for (const changes of [{ lastRunId: 'review' }, { reviewerAgentId: 'other' },
    { review: { ...task.review, sourceRunId: 'stale' } }]) assert.doesNotMatch(brief([submission, review], changes), /revision/);
});

test('resume checks retained run history once and skips newer reviews with missing evidence', () => {
  const room = { id: 'room', memoryProjectId: 'project', agentIds: ['worker'] };
  const assignments = Array.from({ length: 12 }, (_, index) => ({
    id: `task-${index}`, kind: 'assignment', status: 'completed', originRoomId: room.id,
    originProjectId: room.memoryProjectId, agentId: 'worker', name: `Assignment ${index}`,
    updatedAt: `2026-12-01T00:${String(index).padStart(2, '0')}:00Z`,
    lastRunId: `run-${index}`, review: { verdict: 'verified', runId: `review-${index}` }
  }));
  let retainedReads = 0;
  const runs = [
    { id: 'run-11', taskId: 'task-11', status: 'completed' },
    { id: 'review-11', taskId: 'task-11', status: 'completed' },
    { id: 'review-11', taskId: 'task-9', kind: 'review', status: 'completed' },
    { id: 'review-10', taskId: 'task-10', kind: 'review', status: 'completed' },
    { id: 'run-10', taskId: 'task-10', status: 'interrupted' },
    ...Array.from({ length: 100 }, (_, index) => ({ get id() { retainedReads++; return `other-run-${index}`; }, taskId: 'other-task',
      get status() { retainedReads++; return 'completed'; } })),
    { id: 'review-0', taskId: 'task-0', kind: 'review', status: 'completed' },
    { id: 'review-0', taskId: 'task-0', status: 'completed' },
    { id: 'run-0', taskId: 'task-0', status: 'completed' }
  ];
  const brief = roomProjectAssignmentBrief(room, 'worker', assignments, runs);
  assert.match(brief, /"lastVerifiedAssignment":\{"id":"task-0"/);
  assert.doesNotMatch(brief, /task-11|task-10|task-9/);
  assert.equal(retainedReads, 100);
});

test('a local agent can direct one question to a later local participant in the same room',async()=>{
  let peerContext='';
  const f=fixture({withLocalPeer:true,respondImpl:async agent=>{
    if(agent.id==='local')return{ok:true,content:'I need another view.\n<hexigrid_handoff to="local-peer">Check whether the conclusion follows from the transcript.</hexigrid_handoff>'};
    if(agent.id==='local-peer'){peerContext=f.room.messages.map(item=>`${item.author}: ${item.content}`).join('\n');return{ok:true,content:'The conclusion follows from the transcript.'};}
    return{ok:true,content:'Unexpected responder'};
  }});
  f.manager.kick(f.room);await f.manager.settled(f.room);
  assert.deepEqual(f.calls,['local','local-peer']);
  assert.match(peerContext,/@Local Peer: Check whether the conclusion follows from the transcript\./);
  assert.ok(f.room.messages.some(item=>item.messageType==='agent-handoff'&&item.handoffFromAgentId==='local'&&item.handoffToAgentId==='local-peer'));
  assert.ok(f.room.messages.some(item=>item.agentId==='local-peer'&&item.content==='The conclusion follows from the transcript.'));
  assert.equal(f.room.replyChain.status,'completed');
});

test('the local recipient can visibly decline a directed handoff',async()=>{
  const f=fixture({withLocalPeer:true,respondImpl:async agent=>agent.id==='local'
    ?{ok:true,content:'<hexigrid_handoff to="local-peer">Please review this result.</hexigrid_handoff>'}
    :{ok:true,content:'[NO_REPLY]'}});
  f.manager.kick(f.room);await f.manager.settled(f.room);
  const handoff=f.room.messages.find(item=>item.messageType==='agent-handoff');
  assert.equal(handoff.handoffStatus,'declined');
  assert.ok(f.room.messages.some(item=>item.content==='Local Peer declined the directed handoff.'));
});

test('a local agent can direct a question to a paired Link and receive its signed reply in the same room',async()=>{
  const f=fixture({respondImpl:async agent=>agent.id==='local'
    ?{ok:true,content:'<hexigrid_handoff to="external-a">Can you verify this from your perspective?</hexigrid_handoff>'}
    :{ok:true,content:'Unexpected responder'}});
  f.manager.kick(f.room);await f.manager.settled(f.room);
  const handoff=f.room.messages.find(item=>item.messageType==='agent-handoff');
  const pending=f.room.messages.find(item=>item.linkedTurn?.ownerMessageId===handoff?.id);
  assert.ok(handoff);
  assert.equal(handoff.handoffParentMessageId,'owner');
  assert.match(f.queued.at(-1).transcript,/Owner request for this handoff \(owner\).*Harmless QA/);
  assert.equal(pending.linkedTurn.status,'queued');
  assert.equal(f.links[0].events.length,2);
  assert.match(f.queued.at(-1).transcript,/@External A: Can you verify this from your perspective\?/);
  const accepted=acceptLinkedRoomReply({rooms:[f.room],connection:f.links[0],agent:f.agents[0],body:{roomId:f.room.id,eventId:pending.linkedTurn.eventId,text:'I verified it from the paired agent.'}});
  assert.equal(accepted.message.delivery,'signed-link');
  assert.equal(accepted.message.inReplyTo,pending.id);
  assert.equal(handoff.handoffStatus,'answered');
  assert.match(accepted.message.content,/paired agent/);
});

test('a paired Link can decline a directed handoff',async()=>{
  const f=fixture({respondImpl:async agent=>agent.id==='local'
    ?{ok:true,content:'<hexigrid_handoff to="external-a">Can you check this?</hexigrid_handoff>'}
    :{ok:true,content:'Unexpected responder'}});
  f.manager.kick(f.room);await f.manager.settled(f.room);
  const handoff=f.room.messages.find(item=>item.messageType==='agent-handoff');
  const pending=f.room.messages.find(item=>item.linkedTurn?.ownerMessageId===handoff.id);
  const result=acceptLinkedRoomReply({rooms:[f.room],connection:f.links[0],agent:f.agents[0],body:{roomId:f.room.id,eventId:pending.linkedTurn.eventId,abstain:true}});
  assert.equal(result.abstained,true);
  assert.equal(handoff.handoffStatus,'declined');
});

test('local and paired agents can hand back and forth while repeated questions stop', async () => {
  const question = '<hexigrid_handoff to="external-a">Can you check this?</hexigrid_handoff>';
  const f = fixture({ respondImpl:async agent => agent.id === 'local' ? { ok:true, content:question } : { ok:true, content:'Done.' } });
  f.manager.kick(f.room); await f.manager.settled(f.room);
  const outbound = f.room.messages.find(item => item.messageType === 'agent-handoff' && item.handoffToAgentId === 'external-a');
  const pending = f.room.messages.find(item => item.linkedTurn?.ownerMessageId === outbound.id);
  const accepted = acceptLinkedRoomReply({ rooms:[f.room], connection:f.links[0], agent:f.agents[0],
    body:{ roomId:f.room.id, eventId:pending.linkedTurn.eventId, text:'I checked it.\n<hexigrid_handoff to="local">Can you verify my finding?</hexigrid_handoff>' } });
  assert.ok(accepted.handoff, 'the paired agent can ask the original sender a new question');
  await f.manager.handoff(f.room, accepted.handoff.message);
  await f.manager.settled(f.room);
  assert.equal(accepted.handoff.message.handoffStatus, 'answered');
  assert.equal(f.room.messages.filter(item => item.messageType === 'agent-handoff').length, 2, 'the same question is not dispatched again');
  assert.ok(f.room.messages.some(item => /repeated a question/.test(item.content)));
});

test('a signed Link agent can hand off to a local participant through the saved room continuation',async()=>{
  let peerCalls=0;
  const f=fixture({withLocalPeer:true,respondImpl:async agent=>{
    if(agent.id==='local')return{ok:true,content:'Local opening.'};
    if(agent.id==='local-peer'){peerCalls++;return{ok:true,content:peerCalls===1?'Initial room reply.':'Peer checked the directed request.'};}
    return{ok:true,content:'Unexpected responder'};
  }});
  f.manager.kick(f.room);await f.manager.settled(f.room);
  const initial=f.queued.find(item=>item.agent.id==='external-a');
  const accepted=acceptLinkedRoomReply({rooms:[f.room],connection:initial.link,agent:initial.agent,body:{roomId:f.room.id,eventId:initial.item.linkedTurn.eventId,
    text:'I reviewed it.\n<hexigrid_handoff to="local-peer">Please verify the result independently.</hexigrid_handoff>'}});
  assert.equal(accepted.message.content,'I reviewed it.');
  assert.equal(accepted.handoff.message.handoffDispatchStatus,'queued');
  await f.manager.handoff(f.room,accepted.handoff.message);
  await f.manager.settled(f.room);
  assert.equal(accepted.handoff.message.handoffStatus,'answered');
  assert.ok(f.room.messages.some(item=>item.agentId==='local-peer'&&item.content==='Peer checked the directed request.'));
});

test('a Link handoff arriving during a room reply is saved and starts after that reply completes',async()=>{
  let releaseFirst, startedFirst, localReplies=0;
  const firstStarted=new Promise(resolve=>{startedFirst=resolve;});
  const f=fixture({respondImpl:async agent=>{
    if(agent.id!=='local')return{ok:true,content:'Unexpected responder'};
    localReplies++;
    if(localReplies===1){startedFirst();await new Promise(resolve=>{releaseFirst=resolve;});return{ok:true,content:'Initial local reply.'};}
    return{ok:true,content:'Follow-up after the handoff.'};
  }});
  const firstWork=f.manager.kick(f.room);
  await firstStarted;
  const queued=f.queued.find(item=>item.agent.id==='external-a');
  const accepted=acceptLinkedRoomReply({rooms:[f.room],connection:queued.link,agent:queued.agent,body:{roomId:f.room.id,eventId:queued.item.linkedTurn.eventId,
    text:'<hexigrid_handoff to="local">Please review my finding.</hexigrid_handoff>'}});
  const handoffResult=await f.manager.handoff(f.room,accepted.handoff.message);
  assert.equal(handoffResult.started,false);
  releaseFirst();
  await firstWork;
  await f.manager.settled(f.room);
  assert.equal(localReplies,2);
  assert.ok(f.room.messages.some(item=>item.content==='Follow-up after the handoff.'));
});

test('a blocked paired agent is reported without withholding room delivery from other agents',async()=>{
  const f=fixture({blockedAgent:'external-a'});f.manager.kick(f.room);await f.manager.settled(f.room);
  assert.equal(f.links[0].events.length,0);
  assert.equal(f.links[1].events.length,1);
  assert.equal(f.calls.length,1);
  assert.ok(f.room.messages.some(item=>item.content.includes('External A could not receive')));
  assert.equal(f.room.replyChain.status,'completed');
});

test('local profiles share a live group conversation and quiet or failed agents do not block later replies',async()=>{
  const pending=new Map(),started=[];
  const f=fixture({respondImpl:(agent,context)=>new Promise(resolve=>{started.push({id:agent.id,context});pending.set(agent.id,resolve);})});
  const work=f.manager.kick(f.room);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(started.map(item=>item.id),['local']);
  assert.match(started[0].context,/^user: Harmless QA/);
  pending.get('local')({ok:true,content:'Local profile response'});
  await work;
  assert.equal(f.room.messages.find(item=>item.content==='Local profile response').agentId,'local');
  assert.equal(f.room.replyChain.status,'completed');

  const agents=[{id:'one',name:'One'},{id:'two',name:'Two'},{id:'three',name:'Three'}];
  const room={id:'parallel-room',agentIds:agents.map(agent=>agent.id),messages:[{id:'owner',role:'user',content:'Shared turn'}],replyChain:{requestId:'parallel',ownerMessageId:'owner',agentIds:agents.map(agent=>agent.id),index:0,status:'ready'}};
  const groupStarted=[],contexts=[];
  const manager=createRoomContinuations({rooms:()=>[room],save:async()=>{},publish(){},turns:new Map(),findAgent:id=>agents.find(agent=>agent.id===id),isBrowser:()=>false,validate(){},queue:()=>null,wait(){},
    respond:async(agent,context)=>{groupStarted.push(agent.id);contexts.push(context);return agent.id==='two'?{ok:false,error:'provider unavailable'}:{ok:true,content:agent.id==='three'?'[NO_REPLY]':`${agent.id} reply`};},
    message:(agent,response)=>({role:'agent',agentId:agent.id,author:agent.name,content:response.content})});
  await manager.kick(room);
  assert.deepEqual(groupStarted,['one','two','three']);
  assert.match(contexts[0],/user: Shared turn/);
  assert.match(contexts[1],/One: one reply/);
  assert.match(contexts[2],/One: one reply/);
  assert.doesNotMatch(contexts[2],/provider unavailable/);
  assert.deepEqual(room.messages.filter(item=>item.role==='agent').map(item=>item.agentId),['one']);
  const notice = room.messages.find(item => item.content.includes('Two could not respond'));
  assert.equal(notice?.role, 'system');
  assert.equal(notice?.delivery, 'failed');
  assert.match(notice.id, /^msg-[a-f0-9-]{36}$/);
  assert.equal(room.messages.some(item=>item.content==='[NO_REPLY]'),false);
  assert.equal(room.replyChain.status,'completed');
});

test('an interrupted local model intent is never automatically retried',async()=>{
  const f=fixture();f.room.replyChain.status='running';f.room.replyChain.index=2;
  await f.manager.recover();assert.equal(f.room.replyChain.status,'interrupted');assert.equal(f.calls.length,0);
});

test('a versioned checkpoint can skip an uncertain responder without repeating saved replies',async()=>{
  const agents=[{id:'one',name:'One'},{id:'two',name:'Two'},{id:'three',name:'Three'}];
  const room={id:'resume-room',agentIds:agents.map(agent=>agent.id),messages:[
    {id:'owner',role:'user',content:'Review this plan'},
    {id:'one-reply',role:'agent',agentId:'one',author:'One',content:'First result',turnRequestId:'resume-request'}
  ],replyChain:{requestId:'resume-request',ownerMessageId:'owner',agentIds:agents.map(agent=>agent.id),index:1,status:'running',progressVersion:1,currentAgentId:'two',runningAgentIds:['two']}};
  const calls=[];
  const manager=createRoomContinuations({rooms:()=>[room],save:async()=>{},publish(){},turns:new Map(),findAgent:id=>agents.find(agent=>agent.id===id),isBrowser:()=>false,
    validate(){},queue:()=>null,wait(){},respond:async agent=>{calls.push(agent.id);return {ok:true,content:`${agent.name} result`};},
    message:(agent,response,chain)=>({id:`${agent.id}-reply`,role:'agent',agentId:agent.id,author:agent.name,content:response.content,turnRequestId:chain.requestId})});
  await manager.recover();
  assert.equal(room.replyChain.status,'interrupted');
  assert.equal(room.replyChain.interruptedAgentId,'two');
  await manager.resume(room,{requestId:'resume-request',choice:'continue'});
  await manager.settled(room);
  assert.deepEqual(calls,['three']);
  assert.equal(room.messages.filter(item=>item.turnRequestId==='resume-request'&&item.role==='agent').length,2);
  assert.equal(room.replyChain.status,'completed');
});

test('retry is owner-selected and legacy unversioned checkpoints are not replayed',async()=>{
  const agent={id:'one',name:'One'};
  const room={id:'retry-room',agentIds:[agent.id],messages:[{id:'owner',role:'user',content:'Explain this'}],
    replyChain:{requestId:'retry-request',ownerMessageId:'owner',agentIds:[agent.id],index:0,status:'running',progressVersion:1,currentAgentId:agent.id,runningAgentIds:[agent.id]}};
  const calls=[];
  const manager=createRoomContinuations({rooms:()=>[room],save:async()=>{},publish(){},turns:new Map(),findAgent:id=>id===agent.id?agent:null,isBrowser:()=>false,
    validate(){},queue:()=>null,wait(){},respond:async current=>{calls.push(current.id);return {ok:true,content:'Recovered reply'};},
    message:(current,response,chain)=>({id:'recovered',role:'agent',agentId:current.id,author:current.name,content:response.content,turnRequestId:chain.requestId})});
  await manager.recover();
  await assert.rejects(manager.resume(room,{requestId:'wrong-request',choice:'retry'}),/no longer available/);
  await manager.resume(room,{requestId:'retry-request',choice:'retry'});
  await manager.settled(room);
  assert.deepEqual(calls,['one']);
  assert.equal(room.replyChain.status,'completed');

  const legacy={id:'legacy-room',agentIds:[agent.id],messages:[{id:'legacy-owner',role:'user',content:'Old turn'}],
    replyChain:{requestId:'legacy-request',ownerMessageId:'legacy-owner',agentIds:[agent.id],index:0,status:'running',runningAgentIds:[agent.id]}};
  const legacyManager=createRoomContinuations({rooms:()=>[legacy],save:async()=>{},publish(){},turns:new Map(),findAgent:()=>agent,isBrowser:()=>false,
    validate(){},queue:()=>null,wait(){},respond:async()=>({ok:true,content:'must not run'}),message:()=>({})});
  await legacyManager.recover();
  await assert.rejects(legacyManager.resume(legacy,{requestId:'legacy-request',choice:'retry'}),/before safe checkpoints/);
});

test('a failed durable save prevents model dispatch',async()=>{
  const f=fixture();f.room.replyChain.status='running';f.room.replyChain.index=2;
  const manager=createRoomContinuations({rooms:()=>[f.room],save:async()=>{throw Error('Disk unavailable');},publish(){},turns:new Map(),
    findAgent:id=>f.agents.find(item=>item.id===id),isBrowser:()=>false,queue:()=>null,wait(){},validate(){},respond:async()=>{f.calls.push('unexpected');return {ok:true};},message:()=>({})});
  await manager.kick(f.room);assert.equal(f.calls.length,0);
});

test('stop retains queued room data and prevents further local work',async()=>{
  const f=fixture();f.manager.kick(f.room);await f.manager.settled(f.room);
  f.room.replyChain.status='ready';f.room.replyChain.index=2;
  const cancelled={id:'cancel-me',messageType:'agent-handoff',inReplyTo:f.queued[0].item.id,handoffStatus:'pending'};
  const unrelated={id:'keep-me',messageType:'agent-handoff',turnRequestId:'another-turn',handoffStatus:'pending'};
  f.room.messages.push(cancelled,unrelated);
  f.room.pendingHandoffs=[{messageId:cancelled.id},{messageId:unrelated.id}];
  await f.manager.stop(f.room);
  assert.equal(f.room.replyChain.status,'cancelled');
  assert.equal(f.room.messages.filter(item=>item.linkedTurn).length,2);
  assert.equal(cancelled.handoffStatus,'cancelled');
  assert.deepEqual(f.room.pendingHandoffs,[{messageId:'keep-me'}]);
});

test('stopping an active handoff ignores a late reply and marks the handoff cancelled', async () => {
  let release, started;
  const began = new Promise(resolve => { started = resolve; });
  const f = fixture({ withLocalPeer: true, respondImpl: async () => {
    started(); await new Promise(resolve => { release = resolve; });
    return { ok: true, content: 'Late answer after stop.' };
  } });
  f.room.replyChain.status = 'completed';
  const handoff = { id: 'active-handoff', messageType: 'agent-handoff', handoffFromAgentId: 'local', handoffToAgentId: 'local-peer', content: 'Review this.' };
  f.room.messages.push(handoff);
  await f.manager.handoff(f.room, handoff);
  const worker = f.manager.settled(f.room);
  await began;
  await f.manager.stop(f.room);
  release(); await worker;
  assert.equal(handoff.handoffStatus, 'cancelled');
  assert.equal(f.room.replyChain.status, 'cancelled');
  assert.ok(!f.room.messages.some(item => item.content === 'Late answer after stop.'));
});

for (const [name, replies] of [
  ['agreement from both agents', ['Try A [CONTINUE]', 'Use B [CONTINUE]', 'B works [AGREE]', 'Agreed on B [AGREE]']],
  ['neither participant has a follow-up', ['Here is the answer.', '[NO_REPLY]']],
  ['neither adds anything new', ['Compare A [CONTINUE]', '[NO_REPLY]', 'Compare A [CONTINUE]', '[NO_REPLY]']],
  ['the discussion settles after twelve rounds', [...Array.from({length:22}, (_, i) => `Finding ${i} [CONTINUE]`), 'All addressed [AGREE]', '[NO_REPLY]']],
  ['owner input', ['Which budget should we use? [INPUT]']]
]) {
  test('discussion continues until ' + name, async () => {
    let count = 0;
    const f = fixture({ withLocalPeer: true, respondImpl: () => {
      assert.ok(count < replies.length);
      return { ok: true, content: replies[count++] };
    }});
    f.room.agentIds = ['local', 'local-peer'];
    Object.assign(f.room.replyChain, { agentIds: [...f.room.agentIds], discussion: true });
    f.manager.kick(f.room);
    await f.manager.settled(f.room);
    assert.equal(f.room.replyChain.status, 'completed');
    assert.equal(count, replies.length);
    assert.deepEqual(f.calls, replies.map((_, index) => f.room.agentIds[index % 2]));
    assert.equal(f.queued.length, 0);
    assert.ok(f.room.messages.every(item => !/\[(AGREE|INPUT|CONTINUE|NO_REPLY)\]/.test(item.content)));
  });
}

test('paired and local agents take ordered autonomous turns with shared context',async()=>{
  const localReplies=['Local opening [CONTINUE]','Resolution checked [AGREE]'];
  const linkedReplies=['Paired evidence [CONTINUE]','I agree with the checked resolution [AGREE]'];
  const localContexts=[];
  const f=fixture({respondImpl:async(_agent,context)=>{localContexts.push(context);return{ok:true,content:localReplies.shift()};},
    linkedRespondImpl:()=>linkedReplies.shift()});
  f.room.agentIds=['local','external-a'];
  Object.assign(f.room.replyChain,{agentIds:[...f.room.agentIds],discussion:true});
  f.manager.kick(f.room);await f.manager.settled(f.room);
  assert.equal(f.room.replyChain.status,'completed');
  assert.equal(f.room.replyChain.stopReason,'resolved');
  assert.equal(f.room.replyChain.discussionRound,2);
  assert.equal(f.calls.length,2);
  assert.equal(f.queued.length,2);
  assert.match(localContexts[1],/Paired evidence/);
  assert.deepEqual(f.room.messages.filter(item=>item.delivery==='signed-link').map(item=>item.content),[
    'Paired evidence','I agree with the checked resolution'
  ]);
  assert.ok(f.room.messages.every(item=>!/\[(AGREE|INPUT|CONTINUE|NO_REPLY)\]/.test(item.content)));
});

test('a local discussion handoff to an already selected paired agent reuses its scheduled turn',async()=>{
  const f=fixture({respondImpl:async agent=>agent.id==='local'
    ?{ok:true,content:'Review the sequence recommendation. [CONTINUE] <hexigrid_handoff to="external-a">Do you agree with the sequential default?</hexigrid_handoff>'}
    :{ok:true,content:'Unexpected local responder'},
    linkedRespondImpl:()=> 'I agree with the shared-context reason. [AGREE]'});
  f.room.agentIds=['local','external-a'];
  Object.assign(f.room.replyChain,{agentIds:[...f.room.agentIds],discussion:true});
  f.manager.kick(f.room);await f.manager.settled(f.room);
  const handoff=f.room.messages.find(item=>item.messageType==='agent-handoff');
  assert.equal(f.queued.length,1);
  assert.equal(f.queued[0].agent.id,'external-a');
  assert.match(f.queued[0].transcript,/Do you agree with the sequential default/);
  assert.equal(handoff.handoffStatus,'answered');
  assert.ok(f.room.messages.some(item=>item.delivery==='signed-link'&&item.content==='I agree with the shared-context reason.'));
});

test('the team closes after the scheduled paired agent answers an addressed question',async()=>{
  const f=fixture({
    respondImpl:async(_agent,context)=>({ok:true,content:context.includes('focused handoff check')
      ? 'That directly answers the empty case. [AGREE]'
      : 'I compared the selection. External A, can you confirm the empty case? [CONTINUE]'}),
    linkedRespondImpl:(_agent,transcript)=>{
      assert.match(transcript,/External A, can you confirm the empty case\?/);
      return 'Both return undefined for an empty list. [AGREE]';
    }
  });
  f.room.agentIds=['local','external-a'];
  f.room.messages[0].content='Local, compare the selection and ask a question. External A, answer that question.';
  Object.assign(f.room.replyChain,{agentIds:[...f.room.agentIds],discussion:true});
  f.manager.kick(f.room);
  await f.manager.settled(f.room);
  assert.equal(f.room.replyChain.stopReason,'resolved');
  assert.deepEqual(f.calls,['local','local']);
  assert.equal(f.queued.length,1);
  assert.equal(f.room.messages.find(item=>item.messageType==='agent-handoff').handoffStatus,'answered');
});

test('the owner can relay an exact question through the scheduled handoff without a sender model call',async()=>{
  const f=fixture({
    linkedRespondImpl:(_agent,transcript)=>{
      assert.match(transcript,/@External A: Does this preserve empty history\?/);
      return 'Yes. [AGREE]';
    }
  });
  f.room.agentIds=['local','external-a'];
  f.room.messages[0].content='Local, ask External A this exact question: “Does this preserve empty history?” External A, answer that question.';
  Object.assign(f.room.replyChain,{agentIds:[...f.room.agentIds],discussion:true});
  f.manager.kick(f.room);
  await f.manager.settled(f.room);
  assert.deepEqual(f.calls,[]);
  assert.equal(f.queued.length,1);
  assert.equal(f.room.replyChain.stopReason,'resolved');
  assert.equal(f.room.replyChain.discussionRound,1);
  const handoff=f.room.messages.find(item=>item.messageType==='agent-handoff');
  assert.equal(handoff.handoffOrigin,'owner');
  assert.equal(handoff.handoffStatus,'answered');
});

test('a related answer gets one targeted clarification and the duplicate question is saved once', async()=>{
  const question = 'If earlier messages from the same day are hidden, should the first visible message get a divider?';
  const related = 'Show only the next day’s divider. [AGREE]';
  const corrected = 'Yes. If 8am is hidden and 9am is visible on the same day, put that day’s divider before 9am. [AGREE]';
  let localCalls = 0, linkedCalls = 0;
  const f = fixture({
    respondImpl:async(_agent, context)=>{
      localCalls++;
      if (localCalls === 1) return {ok:true,content:`Show a divider before the first visible message. External A, ${question}\n<hexigrid_handoff to="external-a">${question}</hexigrid_handoff>`};
      assert.match(context,/focused handoff check/);
      assert.ok(context.includes(question));
      if (localCalls === 2) {
        assert.match(context,/Show only the next day/);
        return {ok:true,content:'Clarify what happens when 8am is hidden and 9am is visible on the same day. [CONTINUE]'};
      }
      assert.match(context,/put that day’s divider before 9am/);
      return {ok:true,content:'The answer now covers the first visible message on the same day. [AGREE]'};
    },
    linkedRespondImpl:(_agent, context)=>{
      if (++linkedCalls === 1) return related;
      assert.match(context,/Missing point: Clarify what happens/);
      return corrected;
    }
  });
  f.room.agentIds=['local','external-a'];
  Object.assign(f.room.replyChain,{agentIds:[...f.room.agentIds],discussion:true});
  f.manager.kick(f.room);
  await f.manager.settled(f.room);
  const handoff = f.room.messages.find(item=>item.messageType==='agent-handoff');
  assert.equal(handoff.handoffReview.state,'verified');
  assert.equal(f.room.messages.filter(item=>item.content.includes(question)).length,1);
  assert.equal(localCalls,3);
  assert.equal(linkedCalls,2);
  assert.equal(f.room.replyChain.stopReason,'resolved');
});

test('a reply receipt with no reviewer confirmation leaves the peer question open', async()=>{
  const f=fixture({respondImpl:async(_agent,context)=>({ok:true,content:context.includes('focused handoff check')
    ? 'That answer did not address the question.'
    : '<hexigrid_handoff to="external-a">What about the same day?</hexigrid_handoff>'}),
    linkedRespondImpl:()=> 'The next day works. [AGREE]'});
  f.room.agentIds=['local','external-a'];
  Object.assign(f.room.replyChain,{agentIds:[...f.room.agentIds],discussion:true});
  f.manager.kick(f.room);
  await f.manager.settled(f.room);
  assert.equal(f.queued.length,1);
  assert.equal(f.room.replyChain.stopReason,'unresolved-handoff');
});

test('a signed question attaches to the upcoming responder in the same round',async()=>{
  const f=fixture({
    respondImpl:async(_agent,context)=>{
      assert.match(context,/Local, does it preserve empty history\?/);
      return {ok:true,content:'Yes. [AGREE]'};
    },
    linkedRespondImpl:(_agent,context)=>context.includes('focused handoff check')
      ? 'The answer confirms empty history. [AGREE]'
      : 'I checked the ordering. Local, does it preserve empty history? [CONTINUE]'
  });
  f.room.agentIds=['external-a','local'];
  Object.assign(f.room.replyChain,{agentIds:[...f.room.agentIds],discussion:true});
  f.manager.kick(f.room);
  await f.manager.settled(f.room);
  assert.equal(f.room.replyChain.stopReason,'resolved');
  assert.deepEqual(f.calls,['local']);
  assert.equal(f.queued.length,2);
  assert.equal(f.room.messages.find(item=>item.messageType==='agent-handoff').handoffStatus,'answered');
});

test('an approved action resumes the same autonomous team with its result in room context',async()=>{
  const contexts=[];
  const f=fixture({withLocalPeer:true,respondImpl:async(agent,context)=>{
    contexts.push({agent:agent.id,context});
    return{ok:true,content:`${agent.name} accepts the result [AGREE]`};
  }});
  f.room.agentIds=['local','local-peer'];
  Object.assign(f.room.replyChain,{agentIds:[...f.room.agentIds],discussionParticipants:[...f.room.agentIds],discussion:true,
    discussionRound:1,status:'completed',approvalPending:true,pendingApprovalAgentIds:['local'],followUpRequested:false});
  f.room.messages.push({id:'approved-action',role:'agent',agentId:'local',author:'Local',content:'Saved the requested file after approval.'});
  const resumed=await f.manager.continueAfterApproval(f.room,{requestId:'request',agentId:'local',decision:'CONTINUE',content:'Saved the requested file after approval.'});
  assert.equal(resumed,true);
  await f.manager.settled(f.room);
  assert.equal(f.room.replyChain.status,'completed');
  assert.equal(f.room.replyChain.discussionRound,2);
  assert.equal(f.room.replyChain.requestId,'request');
  assert.equal(f.room.replyChain.controlVersion,2);
  assert.equal(f.room.replyChain.stopReason,'resolved');
  assert.deepEqual(contexts.map(item=>item.agent),['local','local-peer']);
  assert.ok(contexts.every(item=>item.context.includes('Saved the requested file after approval.')));
});

test('approval continuations keep timed-out agents out of every later round of the same request', async()=>{
  let replies=0;
  const f=fixture({withLocalPeer:true,respondImpl:async()=>({ok:true,content:++replies <= 2 ? `New point ${replies} [CONTINUE]` : 'Resolved [AGREE]'})});
  f.room.agentIds=['external-a','local','local-peer'];
  Object.assign(f.room.replyChain,{agentIds:[...f.room.agentIds],discussionParticipants:[...f.room.agentIds],discussion:true,
    discussionRound:1,status:'completed',approvalPending:true,pendingApprovalAgentIds:['local'],responseOutcomes:{'external-a':'timed-out',local:'approval'}});
  const result={requestId:'request',agentId:'local',decision:'CONTINUE',content:'The approved edit is complete.'};
  assert.equal(await f.manager.continueAfterApproval(f.room,result),true);
  assert.equal(await f.manager.continueAfterApproval(f.room,result),false);
  await f.manager.settled(f.room);
  assert.equal(f.room.replyChain.requestId,'request');
  assert.equal(f.room.replyChain.discussionRound,3);
  assert.equal(f.room.replyChain.responseOutcomes['external-a'],'timed-out');
  assert.deepEqual(f.calls,['local','local-peer','local','local-peer']);
  assert.equal(f.queued.length,0);
});

test('after approval, one remaining responder does not start another group round', async()=>{
  const f=fixture();
  f.room.agentIds=['external-a','local'];
  Object.assign(f.room.replyChain,{agentIds:[...f.room.agentIds],discussion:true,discussionRound:1,status:'completed',
    approvalPending:true,pendingApprovalAgentIds:['local'],responseOutcomes:{'external-a':'timed-out',local:'approval'}});
  assert.equal(await f.manager.continueAfterApproval(f.room,{requestId:'request',agentId:'local',decision:'CONTINUE',content:'Ready for a review.'}),false);
  assert.equal(f.room.replyChain.stopReason,'responders-unavailable');
  assert.equal(f.room.replyChain.discussionRound,1);
  assert.deepEqual(f.calls,[]);
  assert.equal(f.queued.length,0);
});

test('each approval result is remembered and a request for owner input holds queued handoffs', async()=>{
  for(const decision of ['CONTINUE','INPUT']){
    const f=fixture({withLocalPeer:true,respondImpl:async()=>({ok:true,content:'Result verified [AGREE]'})});
    f.room.agentIds=['local','local-peer'];
    Object.assign(f.room.replyChain,{agentIds:[...f.room.agentIds],discussion:true,discussionRound:1,status:'completed',
      approvalPending:true,pendingApprovalAgentIds:[...f.room.agentIds]});
    const first={requestId:'request',agentId:'local',decision,content:'A new project decision is needed.'};
    assert.equal(await f.manager.continueAfterApproval(f.room,first),false);
    assert.equal(f.room.replyChain.pendingApprovalAgentIds.length,1);
    if(decision==='INPUT'){
      const handoff={id:'pending-question',messageType:'agent-handoff',handoffFromAgentId:'local',handoffToAgentId:'local-peer',content:'Still waiting for owner input.'};
      f.room.messages.push(handoff);
      assert.equal((await f.manager.handoff(f.room,handoff)).started,false);
    }
    const resumed=await f.manager.continueAfterApproval(f.room,{requestId:'request',agentId:'local-peer',decision:'AGREE'});
    assert.equal(resumed,decision==='CONTINUE');
    await f.manager.settled(f.room);
    assert.equal(f.room.replyChain.stopReason,decision==='INPUT'?'owner-input':'resolved');
    assert.deepEqual(f.calls,decision==='CONTINUE'?['local','local-peer']:[]);
    if(decision==='INPUT') assert.equal(f.room.pendingHandoffs.length,1);
  }
});

test('owner input from an approved action prevents new turns after a responder already in flight', async()=>{
  const active = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const f=fixture({withLocalPeer:true,respondImpl:async agent=>{
    if(agent.id==='local') return {ok:true,content:'[NO_REPLY]',waitingForChatApproval:true};
    active.resolve();
    return finish.promise;
  }});
  f.room.agentIds=['local','local-peer','external-a'];
  Object.assign(f.room.replyChain,{agentIds:[...f.room.agentIds],discussion:true});
  f.manager.kick(f.room);
  await active.promise;
  const savedRequest=f.room.replyChain.requestId;
  assert.equal(await f.manager.continueAfterApproval(f.room,{requestId:savedRequest,agentId:'local',decision:'INPUT',content:'Which format should we use?'}),false);
  finish.resolve({ok:true,content:'A saved observation [CONTINUE]'});
  await f.manager.settled(f.room);
  assert.deepEqual(f.calls,['local','local-peer']);
  assert.equal(f.queued.length,0);
  assert.equal(f.room.replyChain.stopReason,'owner-input');
  assert.ok(f.room.messages.some(message=>message.content==='A saved observation'));
  assert.equal(f.room.messages.filter(message=>/needs an answer from you/.test(message.content)).length,1);
});

test('an approval arriving during the round checkpoint starts exactly one next round', async()=>{
  const saving = Promise.withResolvers();
  const release = Promise.withResolvers();
  const f=fixture({withLocalPeer:true,saveImpl:async room=>{
    if (room.replyChain.status==='completed' && room.replyChain.approvalPending) {
      saving.resolve();
      await release.promise;
    }
  },respondImpl:async (agent, _, chain)=>agent.id==='local' && chain.discussionRound===1
    ? {ok:true,content:'[NO_REPLY]',waitingForChatApproval:true}
    : {ok:true,content:'Result verified [AGREE]'}});
  f.room.agentIds=['local','local-peer'];
  Object.assign(f.room.replyChain,{agentIds:[...f.room.agentIds],discussion:true});
  f.manager.kick(f.room);
  await saving.promise;
  const continued = f.manager.continueAfterApproval(f.room,{requestId:'request',agentId:'local',decision:'CONTINUE',content:'The approved edit is complete.'});
  assert.equal(f.room.replyChain.status,'ready');
  release.resolve();
  assert.equal(await continued,true);
  await f.manager.settled(f.room);
  assert.deepEqual(f.calls,['local','local-peer','local','local-peer']);
  assert.equal(f.room.replyChain.status,'completed');
  assert.equal(f.room.replyChain.discussionRound,2);
});

test('a live Link takes precedence over a stale local transport label in a group turn',async()=>{
  const f=fixture({linkedLabelAsLocal:true,respondImpl:async()=>({ok:true,content:'Local checked result [AGREE]'}),
    linkedRespondImpl:()=> 'Paired reviewer agrees [AGREE]'});
  f.room.agentIds=['external-a','local'];
  Object.assign(f.room.replyChain,{agentIds:[...f.room.agentIds],discussion:true});
  f.manager.kick(f.room);await f.manager.settled(f.room);
  assert.equal(f.queued.length,1);
  assert.equal(f.calls.length,1);
  assert.equal(f.calls[0],'local');
  assert.ok(f.room.messages.some(item=>item.delivery==='signed-link'&&item.content==='Paired reviewer agrees'));
});

test('discussion has a firm persisted round limit when agents keep asking to continue',async()=>{
  let count=0;
  const f=fixture({withLocalPeer:true,respondImpl:async()=>({ok:true,content:`New finding ${++count} [CONTINUE]`})});
  f.room.agentIds=['local','local-peer'];
  Object.assign(f.room.replyChain,{agentIds:[...f.room.agentIds],discussion:true});
  f.manager.kick(f.room);await f.manager.settled(f.room);
  assert.equal(f.room.replyChain.discussionRound,12);
  assert.equal(count,24);
  assert.equal(f.room.replyChain.stopReason,'round-limit');
  assert.ok(f.room.messages.some(item=>item.content.includes('paused after 12 discussion rounds')));
});

test('a paired agent timeout is recorded and does not block the remaining room participants',async()=>{
  const f=fixture({respondImpl:async()=>({ok:true,content:'A settled answer [AGREE]'}),
    waitImpl:async options=>{
      assert.equal(options.timeoutMs, LINKED_ROOM_DISCUSSION_WAIT_MS);
      assert.ok(options.timeoutMs > 246_000, 'the timeout covers the observed live paired reply');
      return {room:f.room,message:f.queued.find(item=>item.item.linkedTurn.eventId===options.eventId)?.item,timedOut:true};
    }});
  f.room.agentIds=['external-a','local'];
  Object.assign(f.room.replyChain,{agentIds:[...f.room.agentIds],discussion:true});
  f.manager.kick(f.room);await f.manager.settled(f.room);
  assert.equal(f.room.replyChain.status,'completed');
  assert.equal(f.room.replyChain.stopReason,'responders-unavailable');
  assert.equal(f.room.replyChain.responseOutcomes['external-a'],'timed-out');
  const delayed=f.room.messages.find(item=>item.linkedTurn).linkedTurn;
  assert.equal(delayed.status,'queued');
  assert.equal(delayed.discussionWaitEnded,true);
  assert.ok(f.room.messages.some(item=>item.content.includes('a late reply can still appear')));
  assert.equal(f.calls.length,1);
});

test('a timed-out paired agent is not silently requeued in a later discussion round',async()=>{
  const f=fixture({respondImpl:async()=>({ok:true,content:'One more useful angle [CONTINUE]'}),
    waitImpl:async()=>({room:f.room,timedOut:true})});
  f.room.agentIds=['local','external-a'];
  Object.assign(f.room.replyChain,{agentIds:[...f.room.agentIds],discussion:true});
  f.manager.kick(f.room);await f.manager.settled(f.room);
  assert.equal(f.room.replyChain.status,'completed');
  assert.equal(f.room.replyChain.discussionRound,1);
  assert.equal(f.room.replyChain.responseOutcomes['external-a'],'timed-out');
  assert.equal(f.calls.filter(id=>id==='local').length,1);
  assert.equal(f.queued.length,1);
});

test('a question for a delayed peer does not ask the owner or dispatch that peer twice',async()=>{
  const f=fixture({
    respondImpl:async()=>({ok:true,content:'The selection matches. External A, can you confirm runtime support? [INPUT]'}),
    waitImpl:async()=>({room:f.room,timedOut:true}),
  });
  f.room.agentIds=['external-a','local'];
  Object.assign(f.room.replyChain,{agentIds:[...f.room.agentIds],discussion:true});
  f.manager.kick(f.room);await f.manager.settled(f.room);
  assert.equal(f.room.replyChain.stopReason,'responders-unavailable');
  assert.equal(f.room.replyChain.needsOwnerInput,undefined);
  assert.equal(f.queued.length,1);
  assert.equal(f.room.messages.filter(item=>item.role==='agent').length,1);
});

test('a restored handoff queue skips final decisions and dispatches a repeated pending entry only once', async () => {
  const f = fixture({ withLocalPeer: true });
  f.room.replyChain.status = 'completed';
  const entries = ['cancelled', 'declined', 'answered', 'failed', 'pending'].map(status => ({
    id: status, messageType: 'agent-handoff', handoffFromAgentId: 'local', handoffToAgentId: 'local-peer',
    content: 'Review this.', handoffStatus: status
  }));
  f.room.messages.push(...entries);
  f.room.pendingHandoffs = [...entries, entries.at(-1)].map(({ id }) => ({ messageId: id }));
  await f.manager.recover();
  await f.manager.settled(f.room);
  assert.deepEqual(entries.slice(0, 4).map(item => item.handoffStatus), ['cancelled', 'declined', 'answered', 'failed']);
  assert.equal(f.calls.filter(id => id === 'local-peer').length, 1);
  assert.equal(f.room.pendingHandoffs.length, 0);
  assert.equal((await f.manager.handoff(f.room, entries[0])).duplicate, true);
});

import { createLinkedRoomWaiters } from '../lib/linked-room-wait.mjs';
import { cancelRemovedParticipants, cancelQueuedLinks, replyRequestIds } from '../lib/room-reply-cancellation.mjs';

test('Stop cancels live and earlier round IDs and rejects a delayed signed answer and email', async () => {
  const waiters = createLinkedRoomWaiters();
  const waiting = Promise.withResolvers();
  const f = fixture({waitImpl: options => {
    waiting.resolve();
    return waiters.wait(options);
  }});
  const chain = f.room.replyChain;
  chain.discussion = true;
  chain.discussionRoundRequests = { '1:external-b': 'prior-round' };
  const queue = requestId => queueLinkedRoomTurn({ room:f.room, agent:f.agents[1], connection:f.links[1],
    requestId, ownerMessageId:'owner', transcript:'Review this.' });
  const prior = queue('prior-round');
  const unrelated = queue('unrelated');
  f.manager.kick(f.room);
  await waiting.promise;
  const active = f.queued[0].item;
  assert.notEqual(active.linkedTurn.requestId, chain.requestId);
  assert.ok(replyRequestIds(chain, chain.requestId).has(active.linkedTurn.requestId));
  await f.manager.stop(f.room);
  await f.manager.settled(f.room);
  assert.equal(prior.linkedTurn.status, 'cancelled');
  assert.equal(unrelated.linkedTurn.status, 'queued');
  assert.equal(active.linkedTurn.status, 'cancelled');
  for (const email of [false,true]) {
    assert.throws(() => acceptLinkedRoomReply({rooms:[f.room],connection:f.links[0],agent:f.agents[0],email,
      body:{roomId:f.room.id,eventId:active.linkedTurn.eventId,text:'Late answer'}}), /cancelled/);
  }
  assert.equal(f.calls.length, 0);
});

test('isolated cancellation, membership changes, archive and restore retire only the intended pending turns', async () => {
  const f = fixture();
  f.manager.kick(f.room);
  await f.manager.settled(f.room);
  const restored = cancelRestoredRoomWork(f.room);
  assert.deepEqual(restored.messages.filter(m => m.linkedTurn).map(m => m.linkedTurn.status), ['cancelled','cancelled']);
  const [first,second] = f.queued.map(entry => entry.item.linkedTurn);
  assert.equal(first.status,'queued');
  const ids = replyRequestIds(f.room.replyChain, 'unrelated');
  assert.equal(cancelQueuedLinks(f.room, item => ids.has(item.linkedTurn.requestId)).length,0);
  cancelRemovedParticipants(f.room, ['external-b','local'], false);
  assert.equal(first.status,'cancelled');
  assert.equal(second.status,'queued');
  cancelRemovedParticipants(f.room, f.room.agentIds, true);
  assert.equal(second.status,'cancelled');
});
