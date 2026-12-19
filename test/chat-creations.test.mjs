import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {identifyOutput} from '../lib/creative-providers.mjs';
import {projectWorkspaceMedia,decodeWorkspaceMedia} from '../public/workspace-media.mjs';
import {evaluatePolicy} from '../public/policy.mjs';
import {createMedia} from '../lib/chat-creations.mjs';
const {intent,route} = globalThis.HexiGridCreationRoutes;
const openai = {id:'api',enabled:true,hasKey:true,apiStyle:'openai-responses',baseUrl:'https://api.openai.com/v1',
  capabilities:['chat'],modelIds:['gpt-image-2','chat']};

test('direct requests offer media while descriptions, lyrics and instructions stay in chat',()=>{
  assert.equal(intent('Can you make me a picture of a lake?'),'image');
  assert.equal(intent('Generate a short video of waves'),'video');
  assert.equal(intent('Compose a song for the intro'),'music');
  for(const text of ['Write a song about a dog lyrics only','Generate a video script','Explain image generation','Create a music player','Tell me something']) assert.equal(intent(text),'');
});
test('route requires the selected provider and model and never falls through to API billing',()=>{
  const provider={enabled:true,hasKey:true,apiStyle:'chatgpt-plan',baseUrl:'https://api.openai.com/v1',modelIds:['chat'],capabilities:['chat','image']};
  assert.equal(route(provider,'chat','image'),'');
  for (const change of [{enabled:false},{hasKey:false},{baseUrl:'https://example.com'},{requiresLocalApproval:true},{modelIds:[]}])
    assert.equal(route({...provider,...change},'chat','image'),'');
  assert.equal(route(provider,'chat','video'),'');
  const google={...provider,apiStyle:'google-gemini',baseUrl:'https://generativelanguage.googleapis.com/v1beta',modelIds:['lyria-3.5','gemini-omni-1.2-flash','gemini-3-pro-image-preview']};
  for (const [index,kind] of ['music','video','image'].entries()) assert.equal(route(google,google.modelIds[index],kind),'google');
  assert.equal(route(google,google.modelIds[0],'video'),'');
  const {mediaOnly} = globalThis.HexiGridCreationRoutes;
  assert.ok(google.modelIds.every(id=>mediaOnly(google,id)));
  assert.equal(mediaOnly(google,'gemini-3-flash'),false);
  assert.equal(route(openai,'chat','image'),'');
  assert.equal(route(openai,'gpt-image-2','image'),'images');
  for (const change of [{requiresLocalApproval:true},{enabled:false},{hasKey:false},{modelIds:['chat']},{apiStyle:'chatgpt-plan'},{baseUrl:'https://example.com'}])
    assert.equal(route({...openai,...change},'gpt-image-2','image'),'');
});
test('planning and conversation do not authorize generation, even with full approvals',()=>{
  for (const workMode of ['plan','converse','sketch','build']) assert.equal(evaluatePolicy({approvalPolicy:'full',workMode,capability:'generate_media',risk:'medium',modeScoped:true}).decision,['plan','converse'].includes(workMode)?'deny':'allow');
});
test('the image form only offers sizes supported by its route and keeps video and music', async () => {
  const {imageSizes} = globalThis.HexiGridCreationRoutes;
  const google = {id:'g',enabled:true,hasKey:true,apiStyle:'google-gemini',baseUrl:'https://generativelanguage.googleapis.com/v1beta',
    modelIds:['gemini-3-pro-image-preview','lyria-3.5','gemini-omni-1.2-flash']};
  const [image,music,video] = google.modelIds;
  const local = {id:'local',enabled:true,local:true,modelIds:['art'],capabilities:['image']};
  assert.ok(imageSizes(google,image).includes('3:2'));
  assert.ok(imageSizes(local,'art').includes('1536x1024'));
  assert.ok(imageSizes({id:'native-codex-image'},'model').includes('1024x1536'));
  assert.deepEqual(imageSizes(google,music),[]);
  assert.equal(route(google,music,'music'),'google');
  assert.equal(route(google,video,'video'),'google');
  // The default OpenAI preset doesn't check the custom image capability. An offered
  // model must reach size validation on the image form before any provider call.
  for (const [provider,model,kind,imageForm] of [
    [google,image,'image'],[google,music,'music'],[google,video,'video'],[openai,'gpt-image-2','image',true],[local,'art','image',true]
  ]) {
    const response = await createMedia({}, {}, {kind,model,providerId:provider.id,prompt:'waves',size:'123x456'},
      {imageForm,json:(_,status,body)=>({status,body}), getState:()=>({providers:[provider]}), authenticatedMemoryOwner:()=>true, isHostRequest:()=>true});
    assert.equal(response.status,400);
    assert.match(response.body.error,/size/);
  }
});
test('a real project image uses one workspace record and retains chat, project and creator metadata',async()=>{
  const file = await readFile(new URL('../public/icon-192.png',import.meta.url));
  assert.deepEqual(identifyOutput(file,'image'),['image/png','png']);
  assert.throws(()=>identifyOutput(file,'music'));
  assert.throws(()=>identifyOutput(file,'video'));
  const item = {id:'media-art',mimeType:'image/png',type:'image',size:file.length,filename:'art.png',creatorId:'agent-1',messageId:'msg-1',roomId:'room-1',project:'Notes',dimension:'notes'};
  const files=[{area:'media',path:item.filename,sha256:createHash('sha256').update(file).digest('hex'),size:file.length}];
  const records=projectWorkspaceMedia({media:[item]},files);
  assert.deepEqual(Object.keys(records),['image:media-art']);
  const saved=await decodeWorkspaceMedia('image:media-art',records['image:media-art'],file.toString('base64'));
  for(const field of ['creatorId','messageId','roomId','project','dimension']) assert.equal(saved.item[field],item[field]);
});

test('Grok API discovery separates Imagine models from chat and keeps cost and account boundaries', () => {
  const {mediaOnly,imageSizes} = globalThis.HexiGridCreationRoutes;
  const ids = ['grok-imagine-image','grok-imagine-image-2.0','grok-imagine-video','grok-imagine-video-1.5','grok-imagine-video-1.5-lite'];
  const p = {...openai,baseUrl:'https://api.x.ai/v1',apiStyle:'openai-chat',modelIds:[...ids,'grok-4.7']};
  for (const id of ids) {
    const kind = id.includes('video') ? 'video' : 'image';
    assert.ok(mediaOnly(p,id));
    assert.equal(route(p,id,kind),'xai');
    assert.equal(route(p,id,kind === 'video' ? 'image':'video'),'');
    for (const change of [{hasKey:false},{enabled:false},{apiStyle:'grok-oauth'},{requiresLocalApproval:true},{baseUrl:'https://api.x.ai.example.org/v1'}])
      assert.equal(route({...p,...change},id,kind),'');
  }
  assert.ok(imageSizes(p,ids[1]).includes('16:9'));
  assert.equal(mediaOnly(p,'grok-4.7'),false);
  assert.equal(route(p,'grok-4.7','image'),'');
});
