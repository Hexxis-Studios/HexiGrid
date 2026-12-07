import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {mkdtemp,mkdir,rm,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {evaluatePolicy} from '../lib/policy.mjs';
import {readAgentLinkWorkspaceFile,searchAgentLinkWorkspace,writeAgentLinkWorkspaceFile} from '../lib/agent-link-workspace.mjs';

test('owner file handlers preserve approval and saved digests without applying agent mode',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'hexigrid-owner-workspace-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const source=await readFile(new URL('../server.mjs',import.meta.url),'utf8');
 const routes=source.slice(source.indexOf('  if (method === "GET" && pathname === "/api/workspace/file")'),source.indexOf('  if (method === "POST" && pathname === "/api/workspace/command")'));
 const receipts=[];let body;
 const ctx=vm.createContext({state:{settings:{approvalPolicy:'ask',workMode:'research'}},req:{},res:{},pathname:'/api/workspace/file',method:'PUT',Buffer,
  WORKSPACE_DIR:root,cleanString:value=>String(value || ''),readBody:async()=>body,evaluatePolicy,readAgentLinkWorkspaceFile,writeAgentLinkWorkspaceFile,
  safeWorkspacePath:value=>path.join(root,value.replace(/^\/+/,'')),relativeWorkspacePath:value=>'/'+path.relative(root,value).replace(/\\/g,'/'),
  addActivity(){},addReceipt:value=>receipts.push(value),saveState:async()=>{},json:(_res,status,value)=>({status,value})});
 ctx.requestActionDecision=(_req,capability,risk)=>evaluatePolicy({...ctx.state.settings,capability,risk,ownerAction:true});
 const run=()=>vm.runInContext(`(async()=>{${routes}})()`,ctx);
 body={path:'/qa/test.txt',content:'first',createOnly:true};assert.equal((await run()).value.approvalRequired,true);
 body.approved=true;const saved=await run();assert.equal(saved.status,200);assert.match(saved.value.sha256,/^[a-f0-9]{64}$/);
 ctx.method='GET';ctx.url=new URL('http://localhost/api/workspace/file?path=/qa/test.txt');const opened=await run();assert.equal(opened.value.sha256,saved.value.sha256);
 await writeAgentLinkWorkspaceFile(root,{path:'qa/test.txt',text:'agent edit',expectedSha256:saved.value.sha256});
 ctx.method='PUT';body={path:'/qa/test.txt',content:'stale',expectedSha256:saved.value.sha256,approved:true};const conflict=await run();assert.equal(conflict.status,409);assert.equal(conflict.value.code,'workspace_file_changed');
 assert.equal(await readFile(path.join(root,'qa/test.txt'),'utf8'),'agent edit');assert.equal(receipts.length,1);
});

test('Workspace search route applies read policy and returns bounded local citations',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'hexigrid-owner-search-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 await mkdir(path.join(root,'docs'));
 await writeFile(path.join(root,'docs','chat.md'),'Agent chat keeps project context separate.\n');
 const source=await readFile(new URL('../server.mjs',import.meta.url),'utf8');
 const routes=source.slice(source.indexOf("  if (method === 'POST' && pathname === '/api/workspace/search')"),source.indexOf('  if (method === "GET" && pathname === "/api/workspace/tree")'));
 let body,policy=null,approvedRead=false;
 const ctx=vm.createContext({state:{},req:{},res:{},pathname:'/api/workspace/search',method:'POST',WORKSPACE_DIR:root,
   readBody:async()=>body,ownerPolicy:(_capability,_risk,approved)=>{approvedRead=approved;return policy;},searchAgentLinkWorkspace,json:(_res,status,value)=>({status,value})});
 const run=()=>vm.runInContext(`(async()=>{${routes}})()`,ctx);
 body={query:'Agent chat keeps project context separate'};
 const result=await run();assert.equal(result.status,200);
 assert.equal(approvedRead,true,'the owner search button is an explicit local-read action');
 assert.equal(result.value.matches[0].path,'/docs/chat.md');
 assert.match(result.value.matches[0].excerpt,/Agent chat keeps project context/);
 policy={denied:true,error:'Read mode is not allowed.'};
 const blocked=await run();assert.equal(blocked.status,403);assert.equal(blocked.value.error,'Read mode is not allowed.');
});
