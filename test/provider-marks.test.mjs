import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { connectionProviderGroups } from '../public/workspace-navigation.mjs';
import { serveStaticAsset } from '../lib/static-assets.mjs';
import '../public/provider-marks.js';
import '../public/pwa-policy.js';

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

test('named Connections entries render distinct provider marks with locally packaged image assets', async () => {
  const { render, forPreset, forProvider } = globalThis.HexiGridProviderMarks;
  const items = connectionProviderGroups.flatMap(group => group.views);
  const namedProviders = items.filter(item => item.preset && !['localcustom'].includes(item.preset));
  for (const { view, mark } of namedProviders) assert.ok(mark, `${view} needs a provider mark`);
  for (const mark of new Set(items.map(item => item.mark).filter(Boolean))) {
    const markup = render(mark, true);
    assert.notEqual(markup, render('', true), `${mark} must resolve to its own logo`);
    const path = markup.match(/<img src="([^"]+)"/)?.[1];
    if (!path) continue;
    assert.ok(globalThis.HexiGridPwaPolicy.SHELL_ASSETS.includes(path), `${mark} must ship with the shell and Android`);
    await access(new URL(`../public${path}`, import.meta.url));
    const res = { writeHead(status, headers) { assert.equal(status, 200); assert.match(headers['content-type'], /^image\//); }, end(body) { assert.ok(body.length); } };
    assert.equal(await serveStaticAsset({ method:'GET', pathname:path, res, publicDir:fileURLToPath(new URL('../public/', import.meta.url)),
      securityHeaders: contentType => ({ 'content-type':contentType }) }), true, `${mark} must be served by the desktop engine`);
  }
  assert.equal(forProvider({ apiStyle: 'chatgpt-plan' }), 'chatgpt');
  assert.equal(forPreset('deepseek'), 'deepseek');
  assert.equal(forProvider({ baseUrl: 'https://api.z.ai/api/paas/v4' }), 'z-ai');
});
