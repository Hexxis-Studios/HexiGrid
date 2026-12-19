import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rmdir, realpath, open } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { harnessCommand, codexChildEnvironment } from './harnesses.mjs';
import { identifyOutput, decodeMedia } from './media-output.mjs';

// Native CLI only. No pooled keys, web sign-in tokens, or API environment.
export async function codexImageSession({model, prompt, size, accountRef, authorize, onPid, signal} = {}) {
  signal?.throwIfAborted();
  const harness = harnessCommand('codex');
  const env = codexChildEnvironment();
  const cwd = await mkdtemp(path.join(tmpdir(),'hexigrid-creation-'));
  const args = [...harness.prefixArgs,'app-server','--listen','stdio://'];
  for (const setting of ['model_provider="openai"','features.image_generation=true','features.shell_tool=false',
    'features.apps=false','features.plugins=false','features.multi_agent=false','features.view_image=false',
    'features.skip_host_skill_discovery=true','web_search="disabled"','mcp_servers={}','project_doc_max_bytes=0',
    'model_max_retries=0','stream_max_retries=0']) args.push('-c',setting);
  try {
    return await new Promise((resolve,reject)=>{
      signal?.throwIfAborted();
      const proc = spawn(harness.command,args,{cwd,env,windowsHide:true,stdio:['pipe','pipe','ignore']});
      onPid?.(proc.pid,cwd);
      let buffer='',done=false, result, failure, thread, turn, output, force, generating=false;
      const timeout = setTimeout(()=>finish(new Error('Codex timed out. Check the CLI before retrying.')),prompt ? 300000 : 20000);
      function finish(error,value) {
        if (done) return;
        done=true; clearTimeout(timeout); failure=error; result=value;
        proc.stdin.end();
        force=setTimeout(()=>proc.kill(),1500);
      }
      proc.on('close',()=>{
        signal?.removeEventListener('abort',stop);
        clearTimeout(timeout); clearTimeout(force);
        if (failure || !result) reject(failure || new Error('Codex closed without a result.'));
        else resolve(result);
      });
      proc.on('error',()=>finish(new Error('Could not start Codex CLI.')));
      proc.stdin.on('error',()=>finish(new Error('Codex CLI stopped accepting requests.')));
      const send = (method,params,id)=>proc.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
      function stop() {
        if (done) return;
        if (thread && turn && proc.stdin.writable) send('turn/interrupt',{threadId:thread,turnId:turn},5);
        finish(signal.reason);
      }
      if (signal?.aborted) return stop();
      signal?.addEventListener('abort',stop,{once:true});
      async function receive(msg) {
        if (done) return;
        if (msg.error) throw new Error('Codex could not complete '+(['','initialization','account verification','image setup','the image request'][msg.id] || 'this action')+'.');
        if (msg.method && msg.id != null) throw new Error('Codex requested an additional action. Generation stopped.');
        if (msg.id===1) {
          send('initialized',{});
          send('account/read',{refreshToken:false},2);
        } else if (msg.id===2) {
          const {account,userId,workspaceRouting} = msg.result;
          if (account?.type!=='chatgpt' || !account.email) throw new Error('Sign in to Codex CLI with ChatGPT first.');
          const ref = createHash('sha256').update(JSON.stringify([account.email,userId,workspaceRouting?.chatgptAccountId,account.workspaceName])).digest('hex');
          if (!prompt) return finish(null,{ref,label:[account.email,account.workspaceName,account.planType].filter(Boolean).join(' · ')});
          if (!accountRef || ref!==accountRef) throw new Error('The Codex account changed. Reopen Create media.');
          authorize();
          send('thread/start',{cwd,model,modelProvider:'openai',allowProviderModelFallback:false,ephemeral:true,
            sandbox:'read-only',approvalPolicy:'never',selectedCapabilityRoots:[],
            baseInstructions:'Use the built-in image_generation tool exactly once for the user description. Never use other tools, files, network, or commands. If unavailable, stop. Return no links.'},3);
        } else if (msg.id===3) {
          thread=msg.result.thread.id;
          if (msg.result.modelProvider!=='openai' || msg.result.model!==model) throw new Error('Codex could not use the selected model.');
          authorize();
          send('turn/start',{threadId:thread,input:[{type:'text',text:'Generate one image'+(size ? ' at '+size+' pixels' : '')+'. Description: '+prompt}]},4);
        } else if (msg.id===4) turn=msg.result.turn.id;
        else if (msg.params?.threadId===thread && thread) {
          const {item}=msg.params;
          if (msg.method==='item/started' && item.type==='imageGeneration') {
            if (generating) throw new Error('Codex attempted more than one image call.');
            generating=true;
          }
          if (msg.method==='item/started' && !['userMessage','imageGeneration','reasoning','agentMessage','plan','contextCompaction'].includes(item.type))
            throw new Error('Codex requested a tool outside image generation ('+(/^[a-zA-Z]{1,40}$/.test(item.type)?item.type:'unknown')+').');
          if (msg.method==='item/completed' && item.type==='imageGeneration' && (!turn || msg.params.turnId===turn)) output=item;
          if (msg.method==='turn/completed' && msg.params.turn.id===turn) {
            if (msg.params.turn.status!=='completed' || !output || output.failure || output.status==='failed')
              throw new Error('Codex did not complete an image with this account and model. No fallback was used.');
            authorize();
            const bytes=await readImage(output,env,thread);
            const [mimeType,extension]=identifyOutput(bytes,'image');
            finish(null,{bytes,mimeType,extension});
          }
        }
      }
      let queue=Promise.resolve();
      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data',chunk=>{
        if (done) return;
        buffer+=chunk;
        if (buffer.length>36_000_000) return finish(new Error('Codex image event too large.'));
        const lines=buffer.split('\n'); buffer=lines.pop();
        for (const line of lines) if (line.trim()) queue=queue.then(()=>receive(JSON.parse(line))).catch(err=>
          finish(err instanceof SyntaxError || err.code ? new Error('Could not read the Codex image result.') : err));
      });
      send('initialize',{clientInfo:{name:'hexigrid-images',title:'HexiGrid',version:'1.0.0'},capabilities:{experimentalApi:true}},1);
    });
  } finally { await rmdir(cwd).catch(()=>{}); }
}

async function readImage(item,env,thread) {
  if (typeof item.result==='string' && item.result) return decodeMedia(item.result,24*1024*1024);
  if (!item.savedPath || !/^[a-z0-9-]+$/i.test(thread)) throw new Error('Codex returned no image bytes or saved image path.');
  const root=await realpath(path.join(env.CODEX_HOME || path.join(homedir(),'.codex'),'generated_images'));
  const file=await realpath(item.savedPath);
  if (path.dirname(file)!==path.join(root,thread)) throw new Error('Codex returned an image outside this turn.');
  const handle=await open(file,'r');
  try {
    const stat=await handle.stat();
    if (!stat.isFile() || stat.size>24*1024*1024) throw new Error('Invalid Codex image size.');
    return await handle.readFile();
  } finally { await handle.close(); }
}
