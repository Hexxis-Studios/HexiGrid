import test from 'node:test';
import assert from 'node:assert/strict';
import '../public/guide-content.js';
import '../public/agent-runtime-context.js';

const { modelRoute, runtimePrompt, helpPrompt } = globalThis.HexiGridAgentRuntimeContext;

test('first chat selects short shared procedures without installing personal skills', () => {
  const { starterSkills } = globalThis.HexiGridAgentRuntimeContext;
  assert.equal(starterSkills.length, 7);
  for (const [query, result] of [
    ['Where is the task list?', /interface\.pages/],
    ['Who can help me with this skill?', /skills\.list/],
    ['Update the Rain Garden dimension', /dimensions\.search.*expectedSha256/],
    ['Assign a design review to a teammate', /task.kind="assignment"/],
    ['Pick up where we left off', /Neural Map → Memory/],
    ['Find the file that changed', /SHA-256/],
    ['Compare these quotes', /primary evidence/]
  ]) {
    const response = helpPrompt(query);
    assert.match(response, result);
    assert.ok(response.length < 2100);
  }
  assert.equal(helpPrompt('Thanks for the song!'), '');
  assert.equal(helpPrompt('Update this Dimension', 'Skill: Work with Dimensions\nProcedure: Custom instructions'), '');
  assert.match(helpPrompt('Find my saved projects'), /dimensions\.search/);
  const inventory = helpPrompt('Show me the built-in skills');
  for (const item of starterSkills) assert.ok(inventory.includes(item.name));
});

test('runtime identity names the selected account-scoped model without disclosing the account email', () => {
  const route = { remoteModel: 'gpt-6-luna', providerId: 'chatgpt-example' };
  const provider = { id: route.providerId, name: 'private@example.com', apiStyle: 'chatgpt-plan', local: false,
    modelMeta: [{ id: 'gpt-6-luna', label: 'GPT-6-Luna' }] };
  const prompt = runtimePrompt(modelRoute(route, provider));
  assert.match(prompt, /GPT-6-Luna.*ChatGPT account.*Connection.*provider’s servers/);
  assert.doesNotMatch(prompt, /private@example\.com|local model conversation/);
  assert.match(runtimePrompt(modelRoute({ remoteModel: 'gemma', browser: true })), /gemma.*on this device/);
  assert.match(runtimePrompt({ external: true, service: 'iLands' }), /external app.*iLands.*own runtime supplies it/);
});

test('product help reuses the installed guide and stays out of ordinary greetings', () => {
  assert.equal(helpPrompt('Hey Piper'), '');
  const prompt = helpPrompt('How do I change my ChatGPT plan or workspace in HexiGrid?');
  assert.match(prompt, /HexiGrid Help excerpts/);
  assert.match(prompt, /Plan label names an account/);
  assert.match(prompt, /authorized workspace supplies its models/);
  assert.ok(prompt.length < 2100);
});

test('common support questions use the controls shown in the relevant guide', () => {
  for (const [question, answer] of [
    ['Conversation learning? Is that in your permissions?', /Memory & learning/i],
    ['How do I know if they have access to the in app browser? Where is that located?', /Choose individually/i],
    ['Why are three records pending?', /original profile/i],
    ['How do I get my iLander back after switching models?', /sync records only/i],
    ['Can I send a file or image?', /Attach file or image/i],
    ['ChatGPT sign in needed on my phone', /Android/i],
    ['What happens if I shut off my PC?', /cloud account signed in on the phone/i],
    ['Can he answer on my phone with my laptop closed?', /sleeping computer cannot/i],
    ['Why is my pool quota unreported?', /Reauthorize/],
    ['What version of HexiGrid am I running?', /Configure → Settings → Versions/],
    ['ChatGPT says Continue in HexiGrid but never completes. What do I do?', /Sign in again with the same account/i],
    ['How do I add an image/video generator tool?', /Image generator/i],
    ['Can you manage your own memories?', /Learn from conversations/i],
  ]) assert.match(helpPrompt(question), answer, question);
});
