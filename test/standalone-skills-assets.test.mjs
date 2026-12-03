import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { serveStaticAsset } from '../lib/static-assets.mjs';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));

test('standalone skill and evaluation profile modules are served and cached for offline Android use', async () => {
  for (const name of ['agent-skills.mjs', 'agent-skill-context.mjs', 'evaluation-profile.mjs', 'continuity-security.mjs', 'memory-risk.mjs']) {
    const response = { status: 0, headers: {}, body: Buffer.alloc(0), writeHead(status, headers) { this.status = status; this.headers = headers; }, end(body) { this.body = Buffer.from(body); } };
    const served = await serveStaticAsset({ method: 'GET', pathname: `/${name}`, res: response, publicDir,
      securityHeaders: contentType => ({ 'content-type': contentType, 'x-content-type-options': 'nosniff' }), serveHtml() {} });
    assert.equal(served, true, `${name} must be allowlisted`);
    assert.equal(response.status, 200);
    assert.match(response.headers['content-type'], /javascript/);
    assert.equal(response.body.toString(), await readFile(new URL(`../public/${name}`, import.meta.url), 'utf8'));
  }
  const policy = await readFile(new URL('../public/pwa-policy.js', import.meta.url), 'utf8');
  for (const name of ['agent-skills.mjs', 'agent-skill-context.mjs', 'evaluation-profile.mjs', 'continuity-security.mjs', 'memory-risk.mjs']) assert.match(policy, new RegExp(`'/${name}'`));
  const androidBuild = await readFile(new URL('../mobile-android/prepare-web.mjs', import.meta.url), 'utf8');
  for (const name of ['agent-skills.mjs', 'agent-skill-context.mjs', 'evaluation-profile.mjs', 'continuity-security.mjs', 'memory-risk.mjs']) assert.match(androidBuild, new RegExp(name.replaceAll('.', '\\.')));
});
