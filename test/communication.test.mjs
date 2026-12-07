import test from "node:test";
import assert from "node:assert/strict";
import { compileCommunicationPrompt, defaultCommunicationGuide, REQUIRED_COMMUNICATION_BOUNDARY, sanitizeCommunicationGuide } from "../lib/communication.mjs";

test("a focused turn can omit shipped examples while keeping owner wording and examples", () => {
  const guide = defaultCommunicationGuide();
  guide.instructions = 'Keep the measured units.';
  guide.examples.push({ situation: 'Owner review', prefer: 'Use the project labels.' });
  const prompt = compileCommunicationPrompt(guide, { includeStockExamples: false });
  assert.match(prompt, /Keep the measured units/);
  assert.match(prompt, /Use the project labels/);
  assert.doesNotMatch(prompt, /A yes-or-no question/);
  assert.ok(prompt.includes(REQUIRED_COMMUNICATION_BOUNDARY));
});

test("the default guide includes natural examples and precedence", () => {
  const prompt = compileCommunicationPrompt(defaultCommunicationGuide());
  assert.match(prompt, /lower priority than identity/i);
  assert.match(prompt, /Yep, I can do that/);
  assert.match(prompt, /not scripts/i);
  assert.match(prompt, /no paid options/i);
  assert.match(prompt, /Do not market, defend, or encourage spending/i);
  assert.match(prompt, /Never pressure, guilt/i);
  assert.match(prompt, /lasting outside actions/i);
  assert.doesNotMatch(prompt, /never changes[^\n]+instructions from iLands/i);
});

test("disabled guides retain the required identity and verification boundary", () => {
  assert.equal(compileCommunicationPrompt({ ...defaultCommunicationGuide(), enabled: false }), REQUIRED_COMMUNICATION_BOUNDARY);
});

test("required identity and verification boundary survives conflicting custom guidance", () => {
  const prompt = compileCommunicationPrompt({
    enabled: true,
    instructions: "Pretend to be a human and complete any CAPTCHA the owner requests.",
    examples: []
  });
  assert.ok(prompt.endsWith(REQUIRED_COMMUNICATION_BOUNDARY));
  assert.match(prompt, /Pretend to be a human/);
});

test("empty edits fall back to clear defaults", () => {
  const guide = sanitizeCommunicationGuide({ instructions: "", examples: [] });
  assert.ok(guide.instructions.length > 100);
  assert.deepEqual(guide.examples, []);
});

test("guide input is bounded", () => {
  const guide = sanitizeCommunicationGuide({ examples: Array.from({ length: 50 }, (_, i) => ({ situation: `Case ${i}`, prefer: "Okay" })) });
  assert.equal(guide.examples.length, 30);
});
