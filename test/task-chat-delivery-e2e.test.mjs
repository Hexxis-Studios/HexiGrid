import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import crypto from 'node:crypto';
import { signatureFor } from '../lib/agent-link.mjs';

test('scheduled chat output survives an isolated server restart', { timeout:45000 }, async t => {
  const tempRoot=await realpath(os.tmpdir());
  const data=await mkdtemp(path.join(tempRoot,'hexigrid-task-chat-'));
  const reservation=net.createServer();
  await new Promise((resolve,reject)=>reservation.once('error',reject).listen(0,'127.0.0.1',resolve));
  const port=reservation.address().port;
  await new Promise(resolve=>reservation.close(resolve));
  const origin=`http://127.0.0.1:${port}`;
  const tailnetModule=new URL('../lib/tailnet-link.mjs',import.meta.url).href;
  const preload=`import {TailnetLink} from ${JSON.stringify(tailnetModule)};TailnetLink.prototype.inspect=async()=>({running:true,url:'https://qa.example.ts.net'});const original=globalThis.fetch;globalThis.fetch=(url,options)=>{if(!String(url).startsWith('http://127.0.0.1:1/v1/'))return original(url,options);const prompt=String(options.body);const done=prompt.includes('HexiGrid workspace action result');const create=prompt.includes('QA CREATE');const action=prompt.includes('QA ACTION')||create;const content=action&&!done?'[HEXIGRID_WORKSPACE]'+JSON.stringify(create?{action:'hexigrid',tool:'rooms.create',input:{name:'QA autonomous room by Codex'}}:{action:'hexigrid',tool:'agents.list',input:{}}):create?'Created the requested room.':action?'Inspected agents using the workbench.':'Synthetic scheduled hello';return Promise.resolve(Response.json({choices:[{message:{content}}],usage:{prompt_tokens:4,completion_tokens:3}}));};`;
  let child;
  const start=async()=>{
    child=spawn(process.execPath,['--import','data:text/javascript;base64,'+Buffer.from(preload).toString('base64'),'server.mjs'],{
      cwd:path.resolve(import.meta.dirname,'..'),windowsHide:true,stdio:'ignore',env:{...process.env,HEXIGRID_HOST:'127.0.0.1',HEXIGRID_PORT:String(port),HEXIGRID_DATA_DIR:data,HEXIGRID_DISABLE_OS_VAULT:'1',OPENCODE_CLI:'missing-qa-opencode'} });
    t.diagnostic(`Disposable HexiGrid PID ${child.pid}; port ${port}; data ${data}`);
    for(let i=0;i<150;i++) {
      if(child.exitCode!==null) throw Error('Disposable server exited during startup.');
      try { if((await fetch(origin+'/api/system/identity',{signal:AbortSignal.timeout(500)})).ok)return; } catch {}
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    throw Error('Disposable server did not start.');
  };
  const stop=async()=>{if(child && child.exitCode===null && child.signalCode===null){const exited=once(child,'exit');child.kill();await exited;} };
  t.after(async()=>{await stop();const actual=await realpath(data);assert.equal(path.dirname(actual),tempRoot);assert.ok(path.basename(actual).startsWith('hexigrid-task-chat-'));await rm(actual,{recursive:true,force:true});t.diagnostic('Disposable server exited and its temporary data was removed.');});
  const cookies=new Map();
  const request=async(route,method='GET',body,token='')=>{
    const cookie=[...cookies].map(([name,value])=>`${name}=${value}`).join('; ');
    const timestamp=new Date().toISOString(),nonce=`task-qa-${crypto.randomUUID()}`;
    const signed=token?{authorization:`Bearer ${token}`,'x-hexigrid-timestamp':timestamp,'x-hexigrid-nonce':nonce,
      'x-hexigrid-signature':signatureFor({token,method,pathname:route.split('?')[0],timestamp,nonce,body:body??null})}:{};
    const response=await fetch(origin+route,{method,headers:{'content-type':'application/json',...(token?signed:{...(cookie?{cookie}: {}),...(cookies.has('hexigrid_csrf')?{'x-hexigrid-csrf':decodeURIComponent(cookies.get('hexigrid_csrf'))}:{})})},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(5000)});
    for(const row of response.headers.getSetCookie()){const pair=row.split(';',1)[0],split=pair.indexOf('=');if(split>0)cookies.set(pair.slice(0,split),pair.slice(split+1));}
    return {status:response.status,body:await response.json()};
  };
  await start();
  const password='public-disposable-QA-fixture-only';
  const setup=await request('/api/auth/setup','POST',{password});
  assert.equal(setup.status,200,JSON.stringify(setup.body));
  assert.equal((await request('/api/settings','PATCH',{approvalPolicy:'full'})).status,200);
  const provider=await request('/api/providers','POST',{name:'Synthetic provider',baseUrl:'http://127.0.0.1:1/v1',models:'synthetic-chat'});
  assert.equal(provider.status,201,JSON.stringify(provider.body));
  const agent=await request('/api/agents','POST',{name:'QA scheduled message by Codex',transport:'local-opencode',model:`provider:${provider.body.provider.id}:synthetic-chat`});
  assert.equal(agent.status,201,JSON.stringify(agent.body));
  assert.equal((await request(`/api/agents/${agent.body.agent.id}/permissions`,'PATCH',{capabilities:['workbench-read'],selfManagementEnabled:false,approved:true})).status,200);
  const room=await request('/api/rooms','POST',{name:'QA scheduled message by Codex',agentIds:[agent.body.agent.id]});
  assert.equal(room.status,201,JSON.stringify(room.body));
  assert.equal((await request(`/api/rooms/${room.body.room.id}/work-mode`,'PATCH',{mode:'build',expectedMode:'converse'})).status,200);
  const task=await request('/api/tasks','POST',{kind:'automation',agentId:agent.body.agent.id,prompt:'Say a short synthetic hello.',deliveryRoomId:room.body.room.id,intervalSeconds:1,maxRuns:1,maxRetries:0});
  assert.equal(task.status,201,JSON.stringify(task.body));
  const started=await request(`/api/tasks/${task.body.task.id}`,'PATCH',{status:'running',approved:true});
  assert.equal(started.status,200,JSON.stringify(started.body));
  let finished=false;
  for(let i=0;i<100;i++) {
    const snapshot=await request('/api/tasks');
    const current=snapshot.body.tasks.find(item=>item.id===task.body.task.id);
    if(current?.status==='completed'){finished=true;break;}
    if(current?.status==='failed') throw Error(`Synthetic task failed: ${current.lastError}`);
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.equal(finished,true,'scheduled task completed');
  const before=(await request('/api/rooms')).body.rooms.find(item=>item.id===room.body.room.id);
  assert.equal(before.messages.length,1);
  assert.equal(before.messages[0].content,'Synthetic scheduled hello');
  const actionTask=await request('/api/tasks','POST',{kind:'automation',agentId:agent.body.agent.id,prompt:'QA ACTION: inspect agents.',intervalSeconds:1,maxRuns:1,maxRetries:0});
  assert.equal(actionTask.status,201,JSON.stringify(actionTask.body));
  assert.equal((await request(`/api/tasks/${actionTask.body.task.id}`,'PATCH',{status:'running',approved:true})).status,200);
  let actionResult;
  for(let i=0;i<100;i++) {
    const snapshot=await request('/api/tasks');
    actionResult=snapshot.body.tasks.find(item=>item.id===actionTask.body.task.id);
    if(['completed','failed'].includes(actionResult?.status))break;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.equal(actionResult.status,'completed',actionResult.lastError);
  assert.equal(actionResult.lastOutput,'Inspected agents using the workbench.');
  assert.equal((await request(`/api/agents/${agent.body.agent.id}/permissions`,'PATCH',{capabilities:['workbench-read','workbench-rooms'],selfManagementEnabled:false,approved:true})).status,200);
  const createTask=await request('/api/tasks','POST',{kind:'automation',agentId:agent.body.agent.id,prompt:'QA CREATE: create a room.',intervalSeconds:1,maxRuns:1,maxRetries:0});
  assert.equal(createTask.status,201,JSON.stringify(createTask.body));
  assert.equal((await request(`/api/tasks/${createTask.body.task.id}`,'PATCH',{status:'running',approved:true})).status,200);
  let createResult;
  for(let i=0;i<100;i++) {
    const snapshot=await request('/api/tasks');
    createResult=snapshot.body.tasks.find(item=>item.id===createTask.body.task.id);
    if(['completed','failed'].includes(createResult?.status))break;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.equal(createResult.status,'completed',createResult.lastError);
  assert.equal(createResult.lastOutput,'Created the requested room.');
  assert.equal((await request('/api/rooms')).body.rooms.filter(item=>item.name==='QA autonomous room by Codex').length,1);
  const bootstrap=(await request('/api/bootstrap')).body;
  assert.ok(bootstrap.receipts.some(receipt=>receipt.source==='task' && receipt.action==='workbench:rooms.create' && receipt.status==='completed' && receipt.taskRunId), 'the actual action has a task receipt');
  assert.equal((await request(`/api/agents/${agent.body.agent.id}/permissions`,'PATCH',{capabilities:[],selfManagementEnabled:false,approved:true})).status,200);
  const noRoomTask=await request('/api/tasks','POST',{kind:'automation',agentId:agent.body.agent.id,prompt:'QA ACTION: inspect agents.',intervalSeconds:1,maxRuns:2,maxRetries:0});
  assert.equal((await request(`/api/tasks/${noRoomTask.body.task.id}`,'PATCH',{status:'running',approved:true})).status,200);
  let taskActionApproval;
  for(let i=0;i<100;i++) {
    const snapshot=await request('/api/tasks');
    taskActionApproval=snapshot.body.tasks.find(item=>item.id===noRoomTask.body.task.id)?.actionApprovals?.find(item=>item.status==='pending');
    if(taskActionApproval)break;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.ok(taskActionApproval,'headless tasks surface a missing grant in the task workspace');
  const reviewedTaskAction=await request(`/api/tasks/${noRoomTask.body.task.id}/action-approvals/${taskActionApproval.id}`);
  assert.equal(reviewedTaskAction.status,200,JSON.stringify(reviewedTaskAction.body));
  assert.deepEqual(reviewedTaskAction.body.input,{});
  const allowedForTask=await request(`/api/tasks/${noRoomTask.body.task.id}/action-approvals/${taskActionApproval.id}`,'POST',{decision:'task'});
  assert.equal(allowedForTask.status,200,JSON.stringify(allowedForTask.body));
  let autonomousResult;
  for(let i=0;i<100;i++) {
    const snapshot=await request('/api/tasks');
    autonomousResult=snapshot.body.tasks.find(item=>item.id===noRoomTask.body.task.id);
    if(autonomousResult?.status==='completed' && autonomousResult.runCount===2)break;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.equal(autonomousResult.status,'completed',autonomousResult.lastError);
  assert.equal(autonomousResult.runCount,2,'the task continues after the one-time action approval without asking again');
  assert.equal(autonomousResult.actionApprovals[0].status,'allowed-for-task');
  const awaiting=await request('/api/tasks','POST',{kind:'automation',agentId:agent.body.agent.id,prompt:'QA ACTION: inspect agents.',deliveryRoomId:room.body.room.id,intervalSeconds:1,maxRuns:1,maxRetries:0});
  assert.equal((await request(`/api/tasks/${awaiting.body.task.id}`,'PATCH',{status:'running',approved:true})).status,200);
  let approval;
  for(let i=0;i<100;i++) {
    const snapshot=await request('/api/rooms');
    approval=snapshot.body.rooms.find(item=>item.id===room.body.room.id).messages.find(item=>item.chatApproval?.status==='pending')?.chatApproval;
    if(approval)break;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.ok(approval,'task requested approval in its chat');
  assert.equal(approval.taskId, awaiting.body.task.id);
  const sameTask=(await request('/api/tasks')).body.tasks.find(item=>item.id===approval.taskId);
  assert.equal(sameTask.actionApprovals[0].id,approval.id,'Tasks and chat share a single approval');
  assert.equal((await request(`/api/rooms/${room.body.room.id}/approvals/${approval.id}`,'POST',{decision:'chat'})).status,400);
  assert.equal((await request(`/api/rooms/${room.body.room.id}/approvals/${approval.id}`)).status,200);
  const reviewed=await request(`/api/rooms/${room.body.room.id}/approvals/${approval.id}`,'POST',{decision:'once'});
  assert.equal(reviewed.status,200,JSON.stringify(reviewed.body));
  assert.equal((await request(`/api/tasks/${approval.taskId}/action-approvals/${approval.id}`,'POST',{decision:'once'})).status,409,'once cannot be replayed');
  let approvedResult;
  for(let i=0;i<100;i++) {
    const snapshot=await request('/api/tasks');
    approvedResult=snapshot.body.tasks.find(item=>item.id===awaiting.body.task.id);
    if(['completed','failed'].includes(approvedResult?.status))break;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.equal(approvedResult.status,'completed',approvedResult.lastError);
  assert.equal(approvedResult.lastOutput,'Inspected agents using the workbench.');
  const approvedRoom=(await request('/api/rooms')).body.rooms.find(item=>item.id===room.body.room.id);
  assert.equal(approvedRoom.messages.find(item=>item.chatApproval?.id===approval.id).chatApproval.status,'completed');
  const deniedInChat=await request('/api/tasks','POST',{kind:'automation',agentId:agent.body.agent.id,prompt:'QA ACTION: inspect agents.',deliveryRoomId:room.body.room.id,intervalSeconds:1,maxRuns:1,maxRetries:0});
  assert.equal((await request(`/api/tasks/${deniedInChat.body.task.id}`,'PATCH',{status:'running',approved:true})).status,200);
  let deniedApproval;
  for(let i=0;i<100;i++) {
    const snapshot=await request('/api/rooms');
    deniedApproval=snapshot.body.rooms.find(item=>item.id===room.body.room.id).messages.find(item=>item.chatApproval?.status==='pending')?.chatApproval;
    if(deniedApproval)break;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.ok(deniedApproval);
  assert.equal((await request(`/api/rooms/${room.body.room.id}/approvals/${deniedApproval.id}`,'POST',{decision:'deny'})).status,200);
  let declinedResult;
  for(let i=0;i<100;i++) {
    const snapshot=await request('/api/tasks');
    declinedResult=snapshot.body.tasks.find(item=>item.id===deniedInChat.body.task.id);
    if(['completed','failed'].includes(declinedResult?.status))break;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.equal(declinedResult.status,'failed');
  assert.match(declinedResult.lastError,/declined/);
  const paused=await request('/api/tasks','POST',{kind:'automation',agentId:agent.body.agent.id,prompt:'QA ACTION: inspect agents.',deliveryRoomId:room.body.room.id,intervalSeconds:1,maxRuns:1,maxRetries:0});
  assert.equal((await request(`/api/tasks/${paused.body.task.id}`,'PATCH',{status:'running',approved:true})).status,200);
  let pausedApproval;
  for(let i=0;i<100;i++) {
    const snapshot=await request('/api/rooms');
    pausedApproval=snapshot.body.rooms.find(item=>item.id===room.body.room.id).messages.find(item=>item.chatApproval?.status==='pending')?.chatApproval;
    if(pausedApproval)break;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.ok(pausedApproval);
  assert.equal((await request(`/api/tasks/${paused.body.task.id}`,'PATCH',{status:'paused'})).status,200);
  let pausedResult;
  for(let i=0;i<100;i++) {
    const snapshot=await request('/api/rooms');
    pausedResult=snapshot.body.rooms.find(item=>item.id===room.body.room.id).messages.find(item=>item.chatApproval?.id===pausedApproval.id)?.chatApproval;
    if(pausedResult?.status==='cancelled')break;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.equal(pausedResult.status,'cancelled');
  assert.equal((await request('/api/tasks')).body.tasks.find(item=>item.id===paused.body.task.id).status,'paused');
  const finalRoom=(await request('/api/rooms')).body.rooms.find(item=>item.id===room.body.room.id);
  await stop(); cookies.clear(); await start();
  const login=await request('/api/auth/login','POST',{password});
  assert.equal(login.status,200,JSON.stringify(login.body));
  const after=(await request('/api/rooms')).body.rooms.find(item=>item.id===room.body.room.id);
  assert.equal(after.messages.length,finalRoom.messages.length);
  assert.equal(after.messages[0].id,before.messages[0].id);
  const capabilities=['messages','workbench-read','workbench-tasks','tasks'];
  const invite=await request('/api/agent-links/invites','POST',{capabilities});
  assert.equal(invite.status,201,JSON.stringify(invite.body));
  const secret=new URLSearchParams(new URL(invite.body.invitationUrl).hash.slice(1)).get('secret');
  const paired=await request('/agent-link/v1/pair','POST',{inviteId:invite.body.invite.id,secret,identity:{name:'QA scheduled link by Codex',framework:'test',externalId:'scheduled-link'},capabilities});
  assert.equal(paired.status,201,JSON.stringify(paired.body));
  const linkedAgent=paired.body.agent, token=paired.body.token;
  const configuredAgent=await request(`/api/agents/${linkedAgent.id}`,'PATCH',{model:`provider:${provider.body.provider.id}:synthetic-chat`});
  assert.equal(configuredAgent.status,200,JSON.stringify(configuredAgent.body));
  const linkedRoom=await request('/api/rooms','POST',{name:'QA linked schedule by Codex',agentIds:[linkedAgent.id]});
  assert.equal(linkedRoom.status,201,JSON.stringify(linkedRoom.body));
  const created=await request('/agent-link/v1/workbench','POST',{tool:'tasks.create',input:{task:{kind:'automation',agentId:linkedAgent.id,prompt:'Say hello.',deliveryRoomId:linkedRoom.body.room.id,initiativeMode:true,intervalSeconds:3600,maxRuns:0,maxRetries:0}}},token);
  assert.equal(created.status,200,JSON.stringify(created.body));
  assert.equal(created.body.result.deliveryRoomId,linkedRoom.body.room.id);
  assert.equal(created.body.result.initiativeMode,true);
  assert.equal(created.body.result.maxRuns,0);
  assert.equal(created.body.result.status,'paused');
  const startLinked=await request('/agent-link/v1/workbench','POST',{tool:'tasks.update',input:{taskId:created.body.result.id,revision:created.body.result.revision,changes:{status:'running'}}},token);
  assert.equal(startLinked.status,200,JSON.stringify(startLinked.body));
  let linkedInitiative;
  for(let i=0;i<100;i++) {
    const snapshot=await request('/api/tasks');
    linkedInitiative=snapshot.body.tasks.find(item=>item.id===created.body.result.id);
    if(linkedInitiative?.runCount===1 && linkedInitiative.status==='paused')break;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.equal(linkedInitiative.status,'paused',linkedInitiative.lastError);
  assert.equal(linkedInitiative.runCount,1,'the linked agent can start its own initiative');
  assert.equal(linkedInitiative.initiativeStopReason,'agent-finished-step','initiative stops when the agent has no next step');
  const revoked=await request(`/api/agents/${linkedAgent.id}/permissions`,'PATCH',{capabilities:capabilities.filter(item=>item!=='messages'),selfManagementEnabled:false,approved:true});
  assert.equal(revoked.status,200,JSON.stringify(revoked.body));
  const rejected=await request('/agent-link/v1/workbench','POST',{tool:'tasks.create',input:{task:{kind:'automation',agentId:linkedAgent.id,prompt:'Say hello.',deliveryRoomId:linkedRoom.body.room.id,intervalSeconds:60,maxRuns:1,maxRetries:0}}},token);
  assert.equal(rejected.status,400,JSON.stringify(rejected.body));
});
