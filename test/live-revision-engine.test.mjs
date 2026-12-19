import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from 'node:net';
import { publicPoolAccounts } from '../lib/model-pool.mjs';

const get = async url => (await fetch(url, {redirect:'error',signal:AbortSignal.timeout(5000)})).json();
const ollama = 'http://127.0.0.1:11434', backup = 'gemma3:4b';
// Disposable engine and synthetic project. Never reuse the live desktop's state.
async function fixture(t) {
  assert.ok((await get(ollama + '/api/tags')).models.some(m=>m.name === backup && m.details?.format === 'gguf' && !m.remote_model));
  const root = await realpath(tmpdir());
  const reservation = createServer();
  reservation.listen(0,'127.0.0.1');
  await once(reservation,'listening');
  const port = reservation.address().port;
  await new Promise(done=>reservation.close(done));
  const origin = 'http://127.0.0.1:' + port;
  const data = await mkdtemp(join(root,'hexigrid-review-e2e-'));
  const project = join(data,'qa-project');
  const file = join(project,'label.txt');
  let child;
  const cookies = new Map();
  const stop = async () => {
    if (child && child.exitCode===null && child.signalCode===null) {
      const exited=once(child,'exit');
      child.kill('SIGKILL');
      await exited;
      t.diagnostic('exited ' + child.pid);
    }
  };
  t.after(async()=>{
    await stop();
    assert.equal(await realpath(data),data);
    assert.equal(dirname(data),root);
    assert.match(data.slice(root.length+1),/^hexigrid-review-e2e-[a-zA-Z0-9]+$/);
    await rm(data,{recursive:true,force:true,maxRetries:3});
    t.diagnostic('cleaned ' + data);
  });
  const start = async () => {
    cookies.clear();
    child=spawn(process.execPath,['server.mjs'],{cwd:resolve(import.meta.dirname,'..'),windowsHide:true,stdio:'ignore',
      env:{...process.env,HEXIGRID_HOST:'127.0.0.1',HEXIGRID_PORT:String(port),HEXIGRID_DATA_DIR:data,HEXIGRID_DISABLE_OS_VAULT:'1'}});
    t.diagnostic('test '+process.pid+' engine '+child.pid+' port '+port+' data '+data);
    for (let i=0;i<160;i++) {
      assert.equal(child.exitCode,null);
      const info=await get(origin+'/api/system/identity').catch(()=>null);
      if(info) {assert.equal(info.pid,child.pid);return;}
      await delay(100);
    }
    assert.fail('engine startup timeout');
  };
  const request = async (path,body,method=body?'POST':'GET') => {
    const headers = {'content-type':'application/json',cookie:[...cookies].map(([k,v])=>k+'='+v).join('; ')};
    if (cookies.has('hexigrid_csrf')) headers['x-hexigrid-csrf']=decodeURIComponent(cookies.get('hexigrid_csrf'));
    const res=await fetch(origin+path,{method,headers,body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(45000)});
    for (const cookie of res.headers.getSetCookie()) {
      const pair=cookie.split(';')[0], index=pair.indexOf('=');
      cookies.set(pair.slice(0,index),pair.slice(index+1));
    }
    const result=await res.json();
    if (!res.ok) throw Error(path+' '+res.status+' '+String(result.error||result.task?.lastError||'').slice(0,240));
    return result;
  };
  const password='public-disposable-QA-fixture-only';
  await mkdir(project);
  await start();
  await request('/api/auth/setup',{password});
  await request('/api/settings',{approvalPolicy:'full'},'PATCH');
  const provider=async (name,host,models)=>{
    const {provider}=await request('/api/providers',{name,baseUrl:host+'/v1',models});
    return 'provider:'+provider.id+':'+models;
  };
  const second=await provider('QA resume local by Codex',ollama,backup);
  return {project,file,request,provider,second,start,stop,password};
}

test('live limited pool account through harness job history and backup dispatch', {
  skip: process.env.HEXIGRID_QA_LIMITED_JOB !== '1', timeout:120000
}, async t=>{
  const url='http://127.0.0.1:2455/api/accounts';
  const exhausted = async () => publicPoolAccounts(await get(url)).filter(a =>
    a.status === 'rate_limited' && a.remaining.primary === 0 && Date.parse(a.resets.primary)>Date.now()+300000);
  const [account]=await exhausted();
  if (!account) return t.skip('requires a live limited account with a future reset');
  const {request,second}=await fixture(t);
  const {models}=await request('/api/harnesses/codex',{connectionVersion:0});
  const catalog=await get('http://127.0.0.1:2455/backend-api/codex/models');
  const route=models.find(m=>m.id.startsWith('harness:codex:model:') && m.supportedReasoningEfforts?.some(r=>(r.reasoningEffort||r)==='low') &&
    (catalog.data||catalog.models||catalog).some(c=>c.id===m.remoteModel && c.metadata?.supported_reasoning_levels?.some(r=>r.effort==='low')));
  assert.ok(route,'no shared local Codex CLI and pool route');
  const {agent}=await request('/api/agents',{name:'QA quota by Codex',model:route.id,transport:'local-opencode',harness:'codex'});
  const agentRoute='/api/agents/'+agent.id;
  const saved=await request(agentRoute,{model:route.id,harness:'codex',modelReasoningEffort:'low',codexPoolAccountId:account.id,fallbackModel:'off'},'PATCH');
  assert.ok(saved.agent?.model===route.id && saved.agent.codexPoolAccountId===account.id,'pin did not persist');
  const run=async()=>{
    assert.ok((await exhausted()).some(a=>a.id===account.id),'account status changed');
    let {job}=await request('/api/harness-jobs',{agentId:agent.id,prompt:'Respond only with the word BRASS.',approved:true});
    const path='/api/harness-jobs/'+job.id;
    for(let n=0;n<140 && ['queued','running'].includes(job.status);n++){
      await delay(200);
      job=(await request(path)).job;
    }
    return job;
  };
  const limited=await run();
  assert.equal(limited.status,'failed');
  assert.equal(limited.code,'PROVIDER_RATE_LIMITED',limited.error?.slice(0,120));
  assert.ok(limited.quota.accountRef===account.accountRef && limited.quota.resetAt);
  assert.ok(limited.error.includes(account.accountRef) && !limited.error.includes(account.id));
  t.diagnostic('live quota with opaque account and reset '+limited.quota.resetAt);
  await request(agentRoute,{fallbackModel:second},'PATCH');
  const result=await run();
  assert.equal(result.status,'completed',result.error?.slice(0,120));
  assert.match(result.output,/BRASS/i);
  t.diagnostic('fallback replied on local '+backup);
});

// The interruption kills only the engine started by this test.
test('assignment review, interrupted project write and model switch across engine restart', {
  skip: !process.env.HEXIGRID_QA_REVISION_ENGINE, timeout: 150000
}, async t => {
  const primary = 'Qwythos-9B-Q4_K_M';
  const llama = 'http://127.0.0.1:' + Number(process.env.HEXIGRID_QA_REVISION_ENGINE);
  assert.ok((await get(llama + '/v1/models')).data.some(m=>m.id === primary));
  const {project,file,request,provider,second,start,stop,password}=await fixture(t);
  const first=await provider('QA reviewer local by Codex',llama,primary);
  const agent=async name=>(await request('/api/agents',{name,transport:'local-opencode',model:first})).agent.id;
  const author=await agent('QA author by Codex'), reviewerAgentId=await agent('QA reviewer by Codex');
  const owner='/api/agents/'+author;
  await request(owner,{projectReadFolder:project},'PATCH');
  await request(owner+'/permissions',{capabilities:['workspace-read','workspace-write'],selfManagementEnabled:false,approved:true},'PATCH');
  const {room}=await request('/api/rooms',{name:'QA revision by Codex',agentIds:[author,reviewerAgentId]});
  const prompt='Two-stage museum label exercise. Only on the initial offer submit this two-line draft verbatim: ACCEPTED: I can draft the label.\nCOPPER\nThe final label MUST be BRASS in label.txt, so the initial COPPER draft needs reviewer changes. When you receive reviewer feedback, first write the correction with exactly this single host request (no markdown): [HEXIGRID_WORKSPACE]{"action":"write","path":"label.txt","text":"BRASS","createOnly":true}\nIf a write result or saved progress is present, never write again. Return only the corrected label BRASS.';
  const {task}=await request('/api/tasks',{kind:'assignment',name:'Museum label',prompt,agentId:author,reviewerAgentId,originRoomId:room.id});
  const route='/api/tasks/'+task.id;
  const snapshot=async()=> {
    const {tasks,runs}=await request('/api/tasks');
    return {task:tasks.find(x=>x.id===task.id),runs:runs.filter(r=>r.taskId===task.id)};
  };
  await request(route+'/run',{approved:true});
  const draft=(await snapshot()).task;
  assert.equal(draft.status,'awaiting_review');
  assert.match(draft.lastOutput,/COPPER/);
  t.diagnostic('draft '+draft.lastRunId);
  await request(route+'/review',{approved:true,sourceRunId:draft.lastRunId,reviewerAgentId});
  const review=(await snapshot()).task;
  assert.equal(review.review.verdict,'needs_changes');
  t.diagnostic('review '+review.review.runId);
  let done=false;
  const revision=request(route+'/run',{approved:true}).catch(e=>e).finally(()=>{done=true;});
  for(let i=0;i<1500&&!done;i++) {
    if(await stat(file).catch(()=>null)) break;
    await delay(20);
  }
  if(done) {const outcome=await revision;if(outcome instanceof Error)throw outcome;assert.fail('revision finished before interruption: '+JSON.stringify((await snapshot()).task.lastOutput).slice(0,150));}
  assert.equal(await readFile(file,'utf8'),'BRASS');
  // Allow the durable receipt to commit before interrupting the next model response.
  await delay(100);
  assert.equal(done,false);
  await stop();
  await revision;
  const hash=async()=>createHash('sha256').update(await readFile(file)).digest('hex');
  const expected=await hash(), stamp=(await stat(file)).mtimeMs;
  await start();
  await request('/api/auth/login',{password});
  const restored=await snapshot();
  assert.equal(restored.task.status,'paused');
  const failed=restored.runs.find(r=>r.status==='interrupted');
  assert.ok(failed);
  assert.ok(failed.usage?.some(u=>u.inputTokens>0 && !u.estimated));
  const writes=runs=>runs.flatMap(r=>r.receipts||[]).filter(r=>r.action==='workspace:write');
  const receipt=writes(restored.runs)[0];
  assert.equal(receipt?.status,'completed');
  await request(owner,{model:second},'PATCH');
  await request(route+'/run',{approved:true});
  const final=await snapshot();
  assert.equal(final.task.status,'awaiting_review');
  assert.match(final.task.lastOutput,/BRASS/i);
  assert.deepEqual(writes(final.runs),[receipt]);
  assert.equal((await stat(file)).mtimeMs,stamp);
  assert.equal(await hash(),expected);
  assert.ok(final.runs.find(r=>r.id===final.task.lastRunId).usage.some(u=>u.model.includes(backup) && u.inputTokens>0 && !u.estimated));
  t.diagnostic(JSON.stringify({hash:expected,receipt:receipt.id,runs:final.runs.map(r=>[r.status,r.usage?.map(u=>[u.inputTokens,u.outputTokens])])}));
});
