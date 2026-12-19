import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir, writeFile, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

test('offline Link heartbeat survives CLI restarts across clients without storing routing data', async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'hexigrid-seen-'));
  t.after(() => rm(home, {recursive:true,force:true}));
  const cwd = path.resolve('integrations/hexigrid-link/scripts');
  const run = (exe, args) => execFileSync(exe, args, {cwd, windowsHide:true, encoding:'utf8',
    env:{...process.env, HOME:home, USERPROFILE:home, PYTHONDONTWRITEBYTECODE:'1'}});
  const py = process.platform === 'win32' ? 'py' : 'python3';
  const id = 'link-qa-seen';
  const seen = (connection = id) => JSON.parse(run(process.execPath,['companion_client.mjs','last-seen','--connection',connection]));
  assert.equal(seen().state,'unknown');
  const url = pathToFileURL(path.join(cwd,'companion_client.mjs')).href;
  run(process.execPath,['--input-type=module','-e',`import {recordHeartbeat} from ${JSON.stringify(url)}; await recordHeartbeat('${id}');`]);
  const first = JSON.parse(run(py,['-B','link_client.py','last-seen','--connection',id]));
  assert.equal(first.state,'last-known');
  assert.equal(seen().lastHeartbeatAt, first.lastHeartbeatAt);
  assert.equal(seen(id+'-other').state, 'unknown');
  const dir = path.join(home,'.hexigrid-link');
  const files = await readdir(dir);
  assert.equal(files.length,1);
  assert.match(files[0],/^[a-f0-9]{64}\.heartbeat$/);
  const file = path.join(dir,files[0]);
  assert.match(await readFile(file,'utf8'),/^\d{13}$/);
  await writeFile(file,'9999999999999');
  assert.equal(seen().state,'unknown');
  run(py,['-B','-c',`from link_client import record_heartbeat; record_heartbeat('${id}')`]);
  assert.equal(seen().state,'last-known');
});
