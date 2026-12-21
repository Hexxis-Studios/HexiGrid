import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

async function loadPrompts(origin = 'https://hexigrid.test', window = {}) {
  const source = await readFile(new URL('../public/setup-prompts.js', import.meta.url), 'utf8');
  const context = { window, location: { origin } };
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

test('Android setup directs agents to signed Link without copying local or desktop addresses', async () => {
  const window = {};
  const prompts = await loadPrompts('https://localhost', window);
  window.HexiGridAndroidProviderHttp = {};
  const prompt = prompts.connectHexiGridFor({ tailnet: { running: true, url: 'https://host.example.ts.net/' } });
  assert.match(prompt, /Android app.*\n.*signed Link.*phone invitation/);
  assert.doesNotMatch(prompt, /localhost|host\.example|agent-interface|same tailnet/);
});

test('standalone setup uses the browser workspace instead of promising a server or a pairing host', async () => {
  const window = {};
  const prompts = await loadPrompts('https://workspace.example.org', window);
  const text = prompts.connectHexiGridFor({ standaloneBrowser: true, tailnet: { running: true, url: 'https://host.example.ts.net' } });
  assert.match(text, /standalone browser/);
  assert.match(text, /Add connection/);
  assert.match(text, /Paired agents.*Android or desktop/);
  assert.doesNotMatch(text, /host\.example|workspace\.example|\/api\/|Keep phone online|command-line agent|same tailnet/);
  window.HexiGridStandalone = { isActive: () => true };
  assert.equal(prompts.connectHexiGrid, text);
  assert.equal(prompts.connectHexiGridFor(null), text);
  window.HexiGridAndroidProviderHttp = {};
  assert.match(prompts.connectHexiGrid, /Android app/);
  assert.doesNotMatch(prompts.connectHexiGrid, /command-line agent|agent-interface|https:\/\/workspace/);
});

test('setup respects existing agents, model consent and chat-specific approval choices', async () => {
  const { connectHexiGrid } = await loadPrompts();
  assert.match(connectHexiGrid, /reuse its Link.*Pair an existing agent.*Sync my Ilander.*keep its model and identity/i);
  assert.match(connectHexiGrid, /Pair a native iLander on Android.*signed Link for Muse and iLands.*Gmail can only send an optional iLands wake notice/);
  assert.match(connectHexiGrid, /quota or rate limit.*prompt and context.*may charge.*Never enable a backup.*approval/);
  assert.match(connectHexiGrid, /Plan is read-only.*Build can use tools.*own chat/);
  assert.match(connectHexiGrid, /workspace default.*agent profile.*Chat override.*that chat only.*Follow defaults/);
  assert.match(connectHexiGrid, /Always ask.*Review.*Full access.*never grants new access/);
  assert.doesNotMatch(connectHexiGrid, /\bDots?\b|No prompts within grants|Approve for me/i);
});
