import test from "node:test";
import assert from "node:assert/strict";
import { detectHumanVerificationChallenge, evaluatePolicy, WORK_MODES } from "../lib/policy.mjs";
import { initializeChatWorkModes } from "../public/chat-work-mode.mjs";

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
