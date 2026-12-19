import test from "node:test";
import assert from "node:assert/strict";
import { detectHumanVerificationChallenge, evaluatePolicy, WORK_MODES } from "../lib/policy.mjs";
import { initializeChatWorkModes } from "../public/chat-work-mode.mjs";

test('memory permissions follow approvals across chat modes without opening general tools', async () => {
  const { workbenchTarget } = await import('../lib/agent-workbench.mjs');
  const check = (action, workMode, approvalPolicy) => {
    const {capability,risk} = workbenchTarget(action);
    return evaluatePolicy({ approvalPolicy, workMode, capability, risk }).decision;
  };
  const read = {tool:'memory.search', input:{query:'violet'}};
  const write = {tool:'neural-map.memory.create',input:{type:'MEMORY',text:'My journal is violet.'}};
  for (const mode of Object.keys(WORK_MODES)) {
    for (const access of ['full','review','ask']) {
      const expected = access === 'ask' ? 'ask' : 'allow';
      assert.equal(check(read,mode,access),expected);
      assert.equal(check(write,mode,access),mode === 'plan' ? 'deny' : expected);
    }
  }
  for (const capability of ['read_local','write_workspace','network_read','run_tools','external_write','schedule']) {
    assert.equal(evaluatePolicy({workMode:'converse',approvalPolicy:'full',capability}).decision,'deny');
  }
});

test('standalone chat can remember, review, and recall a fact in Converse without leaking it across projects', async () => {
  const { captureLocalProposal, localFactRequest, localRoomFactContext, localProposalInstruction } = await import('../public/local-memory-facts.mjs');
  const agent = { id:'a', continuityLineage:{id:'lineage-a',activeAgentId:'a',activityState:'active'} };
  const user = {id:'one', role:'user',content:'Remember this: My journal is violet.',memoryProjectId:'diary'};
  const reply = {id:'two', role:'agent', agentId:'a', parentMessageId:'one',content:'I heard you.'};
  const room = {id:'chat', agentIds:['a'], workMode:'converse',memoryProjectId:'diary', messages:[user,reply]};
  const state = { agents:[agent], rooms:[room], memoryFacts:[], settings:{} };
  assert.match(localProposalInstruction(room,agent), /owner must review/);
  const planned = {...reply};
  captureLocalProposal(state,{...room,workMode:'plan'},agent,planned,'plan');
  assert.match(planned.content,/Plan is read-only/);
  assert.equal(planned.localMemoryProposalId, undefined);
  captureLocalProposal(state,room,agent,reply,'converse');
  const id = reply.localMemoryProposalId;
  assert.ok(id);
  assert.equal(state.memoryFacts.length,0);
  await localFactRequest({ url:new URL('http://localhost/api/memory-proposals/'+id+'/decision'), method:'POST',
    options:{body:JSON.stringify({decision:'approve'})},state,
    writeMemory: async (save,authorize) => { authorize(state); save(state); } });
  assert.match(localRoomFactContext(state,agent,room,'journal'),/journal is violet/);
  assert.doesNotMatch(localRoomFactContext(state,agent,{...room,memoryProjectId:'different'},'journal'),/journal is violet/);
  assert.ok(localProposalInstruction({...room,messages:[]},agent));
  assert.equal(localProposalInstruction({...room,messages:[],workMode:'plan'},agent),'');
  assert.equal(localProposalInstruction({...room,messages:[]},{...agent,useMemories:false}),'');
});

test('legacy workspace Research does not set an individual chat mode', () => {
  const workspace = { settings: { workMode: 'research' }, rooms: [{}, { workMode: 'plan' }, { defaultWorkMode: 'build' }] };
  initializeChatWorkModes(workspace);
  assert.deepEqual(workspace.rooms.map(room => room.workMode), ['converse', 'plan', 'build']);
});

test('owner mode never blocks direct actions and preserves approval and capability checks', () => {
  for (const workMode of Object.keys(WORK_MODES)) {
    const action = { ownerAction: true, workMode, capability: 'write_workspace' };
    assert.equal(evaluatePolicy({ ...action, approvalPolicy: 'review', risk: 'medium' }).decision, 'allow');
    assert.equal(evaluatePolicy({ ...action, approvalPolicy: 'review', risk: 'high' }).decision, 'ask');
    assert.equal(evaluatePolicy({ ...action, approvalPolicy: 'ask', risk: 'low' }).decision, 'ask');
    assert.equal(evaluatePolicy({ ...action, approvalPolicy: 'full', humanVerification: true }).decision, 'ask');
    assert.equal(evaluatePolicy({ ...action, approvalPolicy: 'full', capability: 'unknown' }).decision, 'deny');
  }
});

test('scheduling follows mode and approval policy', () => {
  for (const workMode of ['build', 'goal', 'watch']) {
    assert.equal(evaluatePolicy({ approvalPolicy: 'full', workMode, capability: 'schedule', risk: 'medium' }).decision, 'allow');
    assert.equal(evaluatePolicy({ approvalPolicy: 'ask', workMode, capability: 'schedule', risk: 'medium' }).decision, 'ask');
  }
  assert.equal(evaluatePolicy({ approvalPolicy: 'full', workMode: 'plan', capability: 'schedule', risk: 'medium' }).decision, 'deny');
});

test("plan mode blocks writes even under full access", () => {
  const result = evaluatePolicy({ approvalPolicy: "full", workMode: "plan", capability: "write_workspace", risk: "low" });
  assert.equal(result.decision, "deny");
});

test("ask mode prompts for every permitted tool action", () => {
  const result = evaluatePolicy({ approvalPolicy: "ask", workMode: "research", capability: "network_read", risk: "low" });
  assert.equal(result.decision, "ask");
});

test("approve-for-me prompts on high-risk work", () => {
  const result = evaluatePolicy({ approvalPolicy: "review", workMode: "build", capability: "external_write", risk: "high" });
  assert.equal(result.decision, "ask");
});

test("approve-for-me permits routine scoped work", () => {
  const result = evaluatePolicy({ approvalPolicy: "review", workMode: "build", capability: "write_workspace", risk: "medium" });
  assert.equal(result.decision, "allow");
});

test("full access still cannot escape the selected mode", () => {
  const result = evaluatePolicy({ approvalPolicy: "full", workMode: "converse", capability: "run_tools", risk: "low" });
  assert.equal(result.decision, "deny");
});

test("human verification always pauses instead of pretending to be human", () => {
  assert.equal(detectHumanVerificationChallenge("Please complete the CAPTCHA"), true);
  const result = evaluatePolicy({ approvalPolicy: "full", workMode: "build", capability: "external_write", risk: "low", humanVerification: true });
  assert.equal(result.decision, "ask");
  assert.match(result.reason, /will not claim to be human/);
});
