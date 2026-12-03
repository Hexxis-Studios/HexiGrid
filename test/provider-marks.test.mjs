import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../public/provider-marks.js';

test('connection marks identify known providers without branding unrelated custom endpoints', () => {
  const marks = globalThis.HexiGridProviderMarks;
  assert.equal(marks.forHarness('codex'), 'openai');
  assert.equal(marks.forHarness('claude-code'), 'claudecode');
  assert.equal(marks.forHarness('grok'), 'grok');
  assert.equal(marks.forPreset('hf'), 'huggingface');
  assert.equal(marks.forProvider({ baseUrl: 'https://api.openai.com/v1', name: 'My account' }), 'openai');
  assert.equal(marks.forProvider({ baseUrl: 'https://opencode.ai/zen/v1' }), 'opencode');
  assert.equal(marks.forProvider({ baseUrl: 'http://127.0.0.1:11434/v1', name: 'Ollama' }), 'ollama');
  assert.equal(marks.forProvider({ baseUrl: 'https://api.openai.com.example.org/v1', name: 'OpenAI' }), '');
  assert.equal(marks.forProvider({ baseUrl: 'https://example.org/v1', name: 'Custom' }), '');
  assert.equal(marks.forHarness('constructor'), '');
  assert.match(marks.render('grok'), /<svg[^>]+viewBox="0 0 512 512"/);
  assert.match(marks.render('constructor'), /stroke="currentColor"/);
});
