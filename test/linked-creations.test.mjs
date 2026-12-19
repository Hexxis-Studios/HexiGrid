import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createAgentLinkInvite, acceptAgentLinkInvite, signatureFor, publicAgentLink } from '../lib/agent-link.mjs';
import { handleAgentLinkRequest } from '../lib/agent-link-routes.mjs';
import { queueLinkedRoomTurn } from '../lib/linked-room-chat.mjs';
import { linkedCreationIndex, readLinkedCreation } from '../lib/linked-creations.mjs';
import { evaluatePolicy } from '../public/policy.mjs';
import { cancelQueuedLinks } from '../lib/room-reply-cancellation.mjs';

for (const cancel of [false,true]) test(cancel ? 'signed Link cannot deliver a saved PNG after cancellation' :
  'signed Link uploads an existing PNG once and attaches it only to the matching room turn',async t=>{
  const root = await mkdtemp(path.join(tmpdir(),'hexigrid-link-image-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const agent={id:'agent-test',name:'QA',continuityLineage:{id:'lineage-'+randomUUID(),activeAgentId:'agent-test',activityState:'active'}};
  const room={id:'room-test',agentIds:[agent.id],name:'QA',workMode:'build',messages:[{id:'owner',role:'user',content:'Send a picture'}]};
  const state={agents:[agent],rooms:[room],settings:{approvalPolicy:'review'}};
  const capabilities=['messages','own-profile-sync'];
  const invitation=createAgentLinkInvite(state,{agentId:agent.id,baseUrl:'http://127.0.0.1:4318',requestedCapabilities:capabilities});
  const secret=new URLSearchParams(new URL(invitation.invitationUrl).hash.slice(1)).get('secret');
  const {token}=acceptAgentLinkInvite(state,{inviteId:invitation.invite.id,secret,capabilities});
  const connection=state.agentLinks[0];
  room.memoryProjectId='original-project';
  const turn=queueLinkedRoomTurn({connection,agent,room,requestId:randomUUID(),ownerMessageId:'owner',transcript:'Send a picture'});
  assert.equal(turn.linkedTurn.startedProjectId,room.memoryProjectId);
  const eventId=turn.linkedTurn.eventId;
  assert.match(connection.events[0].text,/sourceId/);
  async function post(route,body) {
    const pathname='/agent-link/v1/'+route, timestamp=new Date().toISOString(), nonce=randomUUID(), method='POST';
    const signature=signatureFor({token,method,pathname,timestamp,nonce,body});
    const req={headers:{authorization:'Bearer '+token,'x-hexigrid-timestamp':timestamp,'x-hexigrid-nonce':nonce,'x-hexigrid-signature':signature}};
    let status,payload;
    await handleAgentLinkRequest(req,{},{
      state,pathname,method,readBody:async()=>body,findAgent:id=>state.agents.find(a=>a.id===id),
      workspaceWorkbench:{profileSyncWorkspaceRoot:root},assertUsageBudgetWorkspace:s=>assert.equal(s,state),
      connectorPolicy(capability,risk,approved,{chatMode,chatApproval}){
        const p=evaluatePolicy({capability,risk,workMode:chatMode||'build',approvalPolicy:chatApproval||'review'});
        return p.decision==='allow'?null:{denied:true,error:p.reason};
      },
      addReceipt:r=>(state.receipts ||= []).push(r),
      saveState:async(options={})=>{
        options.assertAuthorized?.();
        await writeFile(path.join(root,'test-record.json'),JSON.stringify(options.prepareSnapshot?.(structuredClone(state))?.rooms || state.rooms));
        options.commit?.();
      },
      json:(_,code,result)=>{status=code;payload=result;}
    });
    return {status,payload};
  }
  const bytes=await readFile(process.env.HEXIGRID_QA_CREATION_PNG || new URL('../public/icon-192.png',import.meta.url));
  room.workMode='plan';
  const denied=await post('profile-sync',{kind:'media',sourceId:eventId,title:'QA',text:'Image',file:{name:'image.png',data:bytes.toString('base64')}});
  assert.equal(denied.status,403);
  assert.equal(publicAgentLink(connection).syncedKinds,undefined);
  room.workMode='build';
  room.memoryProjectId='another-project';
  assert.equal((await post('profile-sync',{kind:'media',sourceId:eventId,title:'QA',text:'Image',file:{name:'image.png',data:bytes.toString('base64')}})).status,403);
  room.memoryProjectId='original-project';
  assert.equal(publicAgentLink(connection).syncIssue, undefined);
  const bad = await post('profile-sync',{kind:'media',sourceId:eventId,title:'QA',text:'Image',file:{name:'private.png',data:'invalid!'}});
  assert.equal(bad.status,400);
  assert.deepEqual(publicAgentLink(connection).syncIssue, {kind:'media',reason:'failed'});
  assert.equal(JSON.stringify(connection.syncIssue).includes('private.png'),false);
  const uploaded=await post('profile-sync',{kind:'media',title:'QA image',text:'Saved image',sourceId:eventId,file:{name:'image.png',data:bytes.toString('base64')}});
  assert.equal(uploaded.status,201,uploaded.payload?.error);
  assert.equal(publicAgentLink(connection).syncIssue,undefined);
  assert.deepEqual(publicAgentLink(connection).syncedKinds,['media']);
  assert.equal(publicAgentLink(connection).lastSignedReplyAt,undefined);
  const reply={roomId:room.id,eventId,text:'Here it is.'};
  if (cancel) {
    assert.equal(cancelQueuedLinks(room,item=>item.linkedTurn.eventId===eventId).length,1);
    assert.equal((await post('rooms/reply',reply)).status,409);
    assert.equal(linkedCreationIndex(state).length,0);
    assert.equal(turn.linkedTurn.status,'cancelled');
    return;
  }
  room.memoryProjectId='another-project';
  assert.equal((await post('rooms/reply',reply)).status,403);
  assert.equal(linkedCreationIndex(state).length,0);
  room.memoryProjectId='original-project';
  room.workMode='plan';
  assert.equal((await post('rooms/reply',reply)).status,403);
  assert.equal(linkedCreationIndex(state).length,0);
  room.workMode='build';
  const result=await post('rooms/reply',reply);
  assert.equal(result.status,201,result.payload?.error);
  assert.ok(Number.isFinite(Date.parse(publicAgentLink(connection).lastSignedReplyAt)));
  assert.equal((await post('rooms/reply',reply)).status,200);
  const items=linkedCreationIndex(state);
  assert.equal(items.length,1);
  assert.equal(items[0].project,'original-project');
  assert.equal(items[0].messageId,result.payload.message.id);
  const file=result.payload.message.linkedCreation.file;
  assert.ok(bytes.equals((await readLinkedCreation(root,agent,file)).bytes));
  await assert.rejects(readLinkedCreation(root,{...agent,id:'other'},file),/lineage/);
  await writeFile(path.join(root,file),'different bytes');
  await assert.rejects(readLinkedCreation(root,agent,file),/changed/);
});
