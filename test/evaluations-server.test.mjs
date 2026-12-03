import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let port, dataDir, child;

async function get(pathname) {
  return fetch(`http://127.0.0.1:${port}${pathname}`);
}

before(async () => {
  const reservation = http.createServer();
  await new Promise((resolve) => reservation.listen(0, '127.0.0.1', resolve));
  port = reservation.address().port;
  await new Promise((resolve) => reservation.close(resolve));
  dataDir = await mkdtemp(path.join(os.tmpdir(), 'hexigrid-evaluation-http-'));
  child = spawn(process.execPath, ['server.mjs'], {
    cwd: root, windowsHide: true,
    env: { ...process.env, HEXIGRID_PORT: String(port), HEXIGRID_DATA_DIR: dataDir, OPENCODE_CLI: 'missing-opencode-for-evaluation-test' },
    stdio: 'ignore'
  });
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Isolated evaluation server exited (${child.exitCode}).`);
    try { if ((await get('/api/bootstrap')).ok) return; } catch { /* waiting for isolated server startup */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Isolated evaluation server did not start.');
});

after(async () => {
  if (child && child.exitCode === null) {
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill();
    await exited;
  }
  if (dataDir) await rm(dataDir, { recursive: true, force: true });
});

test('current HexiGrid server serves the evaluation UI and initializes its owner API', async () => {
  const [index, ui, fingerprints, cases] = await Promise.all([
    get('/'), get('/evaluations-ui.js'), get('/evaluation-fingerprints.mjs'), get('/api/evaluations')
  ]);
  assert.equal(index.status, 200);
  assert.match(await index.text(), /src="\/evaluations-ui\.js"/);
  assert.equal(ui.status, 200);
  assert.match(ui.headers.get('content-type'), /javascript/);
  assert.match(await ui.text(), /evaluationPanel/);
  assert.equal(fingerprints.status, 200);
  assert.match(fingerprints.headers.get('content-type'), /javascript/);
  assert.match(await fingerprints.text(), /createEvaluationFingerprints/);
  assert.equal(cases.status, 200);
  assert.deepEqual(await cases.json(), { cases: [], runs: [] });
});
