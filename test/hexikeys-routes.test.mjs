import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = relative => readFile(new URL(`../${relative}`, import.meta.url), 'utf8');
const [shell, ui, server, agentRoutes, relay, packageJson, guides] = await Promise.all([
  read('public/control-shell.js'), read('public/hexikeys-ui.js'), read('server.mjs'),
  read('lib/agent-link-routes.mjs'), read('lib/public-agent-relay.mjs'), read('package.json'), read('public/guide-content.js'),
]);

test('HexiKeys is mounted as an in-app vault and has no native-window launch action', () => {
  assert.match(shell, /data-hexikeys-app/);
  assert.doesNotMatch(shell, /data-hexikeys-addon/);
  assert.match(ui, /document\.querySelector\('\[data-hexikeys-app\]'\)/);
  assert.doesNotMatch(ui, /window\.open|launch|Open vault|Connect HexiKeys|data-hexikeys-action="open"/i);
  assert.match(server, /createEmbeddedHexiKeysAddon/);
  assert.doesNotMatch(server, /launchBundledHexiKeys/);
});

test('owner routes expose vault operations while signed agents only get status and metadata capture', () => {
  assert.match(server, /hexikeysEmbeddedRequest\(req, res, 'status'\)/);
  for (const route of ['items', 'references', 'capture-requests', 'setup', 'unlock', 'lock', 'password', 'generate', 'backup', 'restore']) {
    assert.ok(server.includes(route), `missing embedded owner operation: ${route}`);
  }
  assert.match(server, /!isHostRequest\(req\) \|\| !authenticatedMemoryOwner\(req\)/);
  assert.ok(agentRoutes.includes(String.raw`addons\/hexikeys\/(request-capture)`));
  assert.doesNotMatch(agentRoutes, /\(open\|request-capture\|connect\|disconnect\)/);
  assert.ok(relay.includes(String.raw`addons\/hexikeys(?:\/request-capture)?`));
  assert.ok(!relay.includes(String.raw`addons\/hexikeys(?:\/(?:open|request-capture|connect|disconnect))?`));
});

test('current guide and package describe the embedded vault without shipping its old window executable', () => {
  assert.match(guides, /Manage your encrypted HexiKeys vault inside HexiGrid/);
  assert.doesNotMatch(guides, /Connect the two apps|vault window|own window|Check connection/);
  assert.doesNotMatch(packageJson, /integrations\/hexikeys\/dist\/HexiKeys\.exe/);
});
