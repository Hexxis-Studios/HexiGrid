import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

async function loadPrompts(origin = 'https://hexigrid.test') {
  const source = await readFile(new URL('../public/setup-prompts.js', import.meta.url), 'utf8');
  const context = { window: {}, location: { origin } };
  vm.runInNewContext(source, context, { filename: 'setup-prompts.js' });
  return context.window.HEXIGRID_SETUP_PROMPTS;
}

test('three setup prompt families are usable without the desktop server', async () => {
  const prompts = await loadPrompts();
  assert.match(prompts.connectHexiGrid, /https:\/\/hexigrid\.test\/agent-interface\.html/);
  assert.match(prompts.connectHexiGrid, /successful Activity receipt/i);
  assert.equal(prompts.framework('ilands'), 'Open https://ilands.ai/agent.md and connect this existing local Agent to iLands.');
  assert.match(prompts.framework('moltbook'), /https:\/\/www\.moltbook\.com\/skill\.md/);
  assert.match(prompts.framework('compatible', { frameworkName: 'Example', officialGuideUrl: 'https://example.test/guide' }), /Example[\s\S]*https:\/\/example\.test\/guide/);
  assert.match(prompts.agentRecord, /HEXIGRID-AGENT-RECORD\.md/);
  for (const heading of ['Identity and self description', 'Durable memories', 'Parent relationship', 'Conversation history', 'Commitments and promises', 'Voice and speaking style', 'Available capabilities', 'Missing or uncertain information']) assert.match(prompts.agentRecord, new RegExp(heading, 'i'));
  assert.doesNotMatch(prompts.agentRecord, /clone|transfer|backup|retire|replacement/i);
});

test('setup prompt uses the current private route and explains a loopback-only fallback', async () => {
  const prompts = await loadPrompts('http://127.0.0.1:4318');
  const privatePrompt = prompts.connectHexiGridFor({ tailnet: { running: true, url: 'https://host.example.ts.net/' } });
  assert.match(privatePrompt, /https:\/\/host\.example\.ts\.net\/agent-interface\.html/);
  assert.doesNotMatch(privatePrompt, /127\.0\.0\.1/);
  const fallback = prompts.connectHexiGridFor({ tailnet: { running: false, url: 'https://stale.example.ts.net' } });
  assert.match(fallback, /http:\/\/127\.0\.0\.1:4318\/agent-interface\.html/);
  assert.match(fallback, /works only on the HexiGrid host/);
  assert.doesNotMatch(fallback, /stale\.example/);
});
