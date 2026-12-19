import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, mkdir, readdir, chmod, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beginCreation, stopCreation, saveCreation } from '../lib/creation-lifecycle.mjs';
import { createStateSaveQueue, EncryptedStateStore } from '../lib/local-state.mjs';
import { CredentialVault } from '../lib/vault.mjs';
import { codexImageSession } from '../lib/codex-image.mjs';
import { generateCreation } from '../lib/creative-providers.mjs';
import { decodeMedia, identifyOutput, readMediaBody } from '../lib/media-output.mjs';
import { createReadStream } from 'node:fs';

test('real PNG and WebP bytes survive streaming, oversized and truncated files are rejected',async()=>{
  for (const [name,type] of [['icon-192.png','image/png'],['help/dimensions.webp','image/webp']]) {
    const file = new URL('../public/'+name,import.meta.url);
    const bytes = await readFile(file);
    const streamed = await readMediaBody(new Response(createReadStream(file)),bytes.length);
    assert.deepEqual(decodeMedia(streamed.toString('base64'),bytes.length),bytes);
    assert.equal(identifyOutput(streamed,'image')[0],type);
    assert.throws(()=>identifyOutput(bytes.subarray(0,16),'image'));
    assert.throws(()=>decodeMedia(bytes.toString('base64'),bytes.length-1));
    await assert.rejects(readMediaBody(new Response(createReadStream(file,{highWaterMark:128})),bytes.length-1),/size limit/);
  }
  for(const bad of ['AA=Z','AAAA=','AAAA!','==','Z']) assert.throws(()=>decodeMedia(bad));
});

test('stop is isolated by workspace, session and request and prevents provider startup',async()=>{
  const workspace = {};
  const id = randomUUID();
  const job = beginCreation(workspace,'owner','room',id);
  assert.throws(()=>beginCreation(workspace,'owner','room',randomUUID()),/already/);
  assert.throws(()=>beginCreation(workspace,'owner','other',id),/already/);
  assert.equal(stopCreation({},'owner',id),false);
  assert.equal(stopCreation(workspace,'other',id),false);
  assert.equal(stopCreation(workspace,'owner',randomUUID()),false);
  assert.equal(stopCreation(workspace,'owner',id),true);
  await assert.rejects(codexImageSession({signal:job.signal}), /Creation stopped/);
  await assert.rejects(generateCreation(null,null,{signal:job.signal}), /Creation stopped/);
  assert.throws(()=>job.startSaving(), /Creation stopped/);
  job.finish();
  const nextId = randomUUID();
  const next = beginCreation(workspace,'owner','room',nextId);
  assert.equal(stopCreation(workspace,'owner',id),false);
  next.startSaving();
  assert.equal(stopCreation(workspace,'owner',nextId),false);
  assert.equal(next.signal.aborted,false);
  next.finish();
});

test('failed encrypted publication leaves no phantom reply or orphan, retry persists exactly once', {skip:process.platform!=='win32'}, async t=>{
  const root = await mkdtemp(path.join(tmpdir(),'hexigrid-media-save-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const mediaDir = path.join(root,'media');
  await mkdir(mediaDir);
  const workspace = {rooms:[{id:'room',messages:[]}],media:[],receipts:[],activity:[],usage:[]};
  const original = structuredClone(workspace);
  const vault = new CredentialVault(path.join(root,'vault'));
  const file = path.join(root,'state');
  const store = new EncryptedStateStore(file,vault);
  const saveState = createStateSaveQueue({getState:()=>workspace,store});
  await saveState();
  assert.equal(store.degraded,false);
  const item = {id:'media-test',roomId:'room',filename:'media-test.png',messageId:'reply'};
  const bytes = await readFile(new URL('../public/icon-192.png',import.meta.url));
  const args = {workspace,mediaDir,item,bytes,messages:[{id:'prompt'},{id:'reply'}],receipt:{id:'receipt'},activity:{id:'activity'},usage:{id:'usage'},saveState};
  const attempt = async (cancel=false)=>{
    const id = randomUUID();
    const job = beginCreation(workspace,'owner','room',id);
    try {
      const write = saveCreation({...args,job,check:()=>{
        job.signal.throwIfAborted();
        if (workspace.rooms[0].archived) throw new Error('Room archived');
      }});
      if (cancel===true) assert.equal(stopCreation(workspace,'owner',id),true);
      if (cancel==='revoke') workspace.rooms[0].archived = true;
      await write;
    } finally { job.finish(); }
  };
  await assert.rejects(attempt(true));
  await assert.rejects(attempt('revoke'),/Room archived/);
  delete workspace.rooms[0].archived;
  assert.deepEqual(await readdir(mediaDir),[]);
  const blocked = file+'.'+process.pid+'.pending';
  await mkdir(blocked);
  await assert.rejects(attempt(),{code:/EISDIR|EPERM|EACCES/});
  assert.deepEqual(workspace,original);
  assert.deepEqual(await store.read(),original);
  assert.deepEqual(await readdir(mediaDir),[]);
  await rm(blocked,{recursive:true,force:true});
  // A transient Windows read-only flag on the previous encrypted snapshot.
  await copyFile(file,store.previousFile);
  await chmod(store.previousFile,0o400);
  let writes = 0;
  args.saveState = async options => {
    writes++;
    try { await saveState(options); }
    finally { await chmod(store.previousFile,0o600); }
  };
  await attempt();
  assert.equal(writes,2);
  assert.equal(workspace.rooms[0].messages.length,2);
  for(const key of ['activity','receipts','usage','media']) assert.equal(workspace[key].length,1);
  assert.deepEqual(await new EncryptedStateStore(file,vault).read(),workspace);
  await assert.rejects(attempt(),{code:'EEXIST'});
  assert.deepEqual(await readFile(path.join(mediaDir,item.filename)),bytes);
});
