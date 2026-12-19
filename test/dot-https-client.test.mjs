import test from 'node:test';
import { DOT_PAIRING_ENABLED } from '../public/workspace-navigation.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, createHmac, createPublicKey, generateKeyPairSync, privateDecrypt, randomUUID, randomBytes, verify } from 'node:crypto';
import { dotAuthor } from '../lib/dot-owner.mjs';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import tlsModule from 'node:tls';
import { fileURLToPath } from 'node:url';
import { createAgentLinkInvite, publicAgentLink, queueAgentLinkEvent, revokeAgentLink } from '../lib/agent-link.mjs';
import { handleAgentLinkRequest } from '../lib/agent-link-routes.mjs';
import { PublicAgentRelay } from '../lib/public-agent-relay.mjs';
import { encryptRelayEnvelope, decryptRelayEnvelope } from '../lib/agent-relay-crypto.mjs';
import { dotBundleDigest, dotHttpsPrompt } from '../lib/dot-https.mjs';
import { dotOwnerId, dotSubject, dotWatchFilters, reserveDotChat } from '../lib/dot-room-mail.mjs';
import { queueLinkedRoomTurn } from '../lib/linked-room-chat-core.mjs';
import { evaluatePolicy } from '../lib/policy.mjs';
import { DatedMemoryStore } from '../lib/dated-memory.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const hash = s => createHash('sha256').update(s).digest('hex');
const gitSSL = path.join(process.env.ProgramFiles || 'C:/Program Files','Git','usr','bin','openssl.exe');

// Keep the TLS certificate local to these child processes. Generate a new
// private key in memory and never add it to a machine/account trust store.
test('downloaded HTTPS Dot client enrolls, syncs and resumes a pending room after an address change', {timeout:60000,
  skip:!DOT_PAIRING_ENABLED ? 'Dot enrollment is disabled in this release' : !tlsModule.setDefaultCACertificates && 'Test requires process-local TLS trust support'}, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'hexigrid-dot-https-'));
  const ca = path.join(dir, 'localhost.pem');
  const clientDir = path.join(dir, 'client');
  const env = { ...process.env, HOME:dir, USERPROFILE:dir, NODE_EXTRA_CA_CERTS:ca };
  delete env.HEXIGRID_LINK_SECRET_COMMAND;
  delete env.NODE_TLS_REJECT_UNAUTHORIZED;
  const children = new Set();
  const launch = (program,args,purpose,options,onLine) => new Promise((resolve,reject) => {
    const proc = spawn(program,args,{windowsHide:true,stdio:['ignore','pipe','pipe'],timeout:18000,...options});
    t.diagnostic(purpose+' PID '+proc.pid);
    children.add(proc);
    let result = '', incomplete = '', errors = '';
    proc.stderr.setEncoding('utf8').on('data',part=>{errors=(errors+part).slice(-512);});
    proc.stdout.setEncoding('utf8').on('data', chunk => {
      result += chunk;
      if (!onLine) return;
      const lines = (incomplete + chunk).split('\n');
      incomplete = lines.pop();
      for (const line of lines) {
        try { onLine(JSON.parse(line)); } catch { proc.kill(); reject(Error('Invalid approval output')); }
      }
    });
    proc.once('error',reject);
    proc.once('close',status=>{ children.delete(proc); resolve({status,result,errors}); });
  });
  const state = { agents:[], rooms:[], settings:{workMode:'build',approvalPolicy:'full'} };
  const receipts = [], activity = [];
  let saved, server, relay, origin;
  t.after(async()=>{
    for (const proc of children) proc.kill();
    if (server?.listening) await close();
    await rm(dir,{recursive:true,force:true});
  });
  const cert = await launch(process.platform==='win32' && existsSync(gitSSL) ? gitSSL : 'openssl',
    ['req','-x509','-newkey','rsa:2048','-nodes','-keyout','-','-days','1','-subj','/CN=localhost',
      '-addext','subjectAltName=IP:127.0.0.1','-out',ca], 'Loopback certificate', {cwd:dir});
  assert.equal(cert.status,0);
  const tls = {key:cert.result,cert:await readFile(ca)};
  const owner = {
    state, publicAgentLink, findAgent:id=>state.agents.find(a=>a.id===id),
    publicAgent:({id,name})=>({id,name}), now:()=>new Date().toISOString(),
    workspaceWorkbench:{profileSyncWorkspaceRoot:dir}, assertUsageBudgetWorkspace:active=>assert.equal(active,state),
    datedMemoryStore:new DatedMemoryStore({root:path.join(dir,'memory')}),
    addReceipt:entry=>receipts.push(entry), addActivity:(kind,text)=>activity.push({kind,text}),
    connectorPolicy(capability,risk) {
      const policy = evaluatePolicy({...state.settings,capability,risk});
      if (policy.decision!=='allow') return {error:policy.reason,denied:true};
    },
    async saveState({assertAuthorized,prepareSnapshot,commit}={}) {
      assertAuthorized?.();
      const copy = structuredClone(state);
      saved = prepareSnapshot ? prepareSnapshot(copy) : copy;
      commit?.();
    }
  };
  // This test worker trusts only its own short-lived loopback certificate.
  const previousRoots = tlsModule.getCACertificates();
  tlsModule.setDefaultCACertificates([tls.cert.toString()]);
  t.after(()=>tlsModule.setDefaultCACertificates(previousRoots));
  // Run both ends on one loopback listener, including the real signed
  // request the relay makes to the owner handler.
  async function open() {
    server = https.createServer(tls,async(req,res)=>{
      if(req.method==='POST' && req.url==='/agent-link/dot-enroll') return relay.requestDot(req,res);
      if(req.method==='POST' && req.url==='/agent-link/dot-exchange') return relay.exchangeDot(req,res);
      if(req.method==='GET' && req.url==='/agent-link/skill') return relay.serveSkillBundle(res);
      if(req.method==='GET' && req.url==='/agent-link/dot-api.txt') return relay.serveDotReference(res);
      try {
        if (await handleAgentLinkRequest(req,res,{...owner,pathname:req.url,method:req.method,
          json:relay.relayJson.bind(relay),readBody:relay.readRelayBody.bind(relay)})) return;
        res.writeHead(404).end();
      } catch { res.writeHead(500).end(); }
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    origin = 'https://127.0.0.1:'+server.address().port;
    relay = new PublicAgentRelay({state,projectRoot:root,skillRoot:path.join(root,'integrations','hexigrid-link'),targetOrigin:origin});
    relay.workspace = state;
    t.diagnostic('Isolated PID '+process.pid+' dir '+dir+' HTTPS '+origin);
  }
  async function close() {
    await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
    assert.equal(server.listening,false);
    await relay.stop();
  }
  await open();
  const agent = {id:'agent-'+randomUUID(), name:'QA Dot HTTPS', continuityLineage:{id:'lineage-'+randomUUID(),activityState:'active'}};
  agent.continuityLineage.activeAgentId=agent.id;
  state.agents.push(agent);
  const grants = ['messages','status','identity','own-profile-sync'];
  const created = createAgentLinkInvite(state,{agentId:agent.id,framework:'dot',baseUrl:origin,requestedCapabilities:grants});
  const invite = state.agentLinkInvites.at(-1);
  invite.dotRelay = true;
  invite.dotWake = {method:'gmail',account:'local',sender:'sender@example.com',recipient:'owner@example.com'};
  const url = new URL(created.invitationUrl);
  url.searchParams.set('device','device-'+randomUUID());
  url.searchParams.set('transport','companion');
  const enrollment = relay.prepareDot(invite,url.href);
  const digest = await dotBundleDigest(relay);
  const prompt = dotHttpsPrompt({origin,url:enrollment,allowPrivateFile:true,gmail:true});
  assert.ok(prompt.includes(invite.id) && !prompt.includes('#secret'));
  const raw = await new Promise((resolve,reject)=>https.get(origin+'/agent-link/skill',{ca:tls.cert},res=>{
    let text = '';
    res.setEncoding('utf8').on('data',part=>{text+=part;});
    res.on('end',()=>resolve(text));
  }).on('error',reject));
  assert.equal(hash(raw),digest);
  const bundle = JSON.parse(raw);
  for (const word of ['approvalCode','event.ownerId','event.metadata.roomId','event.id','event.ownerMessage','result.receipt','dot-inbox','room-reply','--connection','--file','dotWatch.recipient','profile-sync']) assert.ok(bundle.install.includes(word),word);
  assert.equal(new URL(enrollment).searchParams.get('device'),url.searchParams.get('device'));
  assert.ok(!prompt.includes(digest));
  assert.equal(bundle.entrypoint,'scripts/companion_client.mjs');
  assert.deepEqual(bundle.files.map(f=>f.path),[bundle.entrypoint,'lib/companion-client.mjs','lib/companion-connection.mjs']);
  assert.doesNotMatch(bundle.install,/CONNECT\.md|\bpair\b|#secret|\.py\b/);
  assert.match(bundle.install,/enroll-dot/);
  for (const f of bundle.files) {
    assert.equal(hash(f.content),f.sha256);
    const file = path.resolve(clientDir,f.path);
    assert.ok(file.startsWith(clientDir+path.sep));
    await mkdir(path.dirname(file),{recursive:true,mode:0o700});
    await writeFile(file,f.content,{flag:'wx',mode:0o600});
  }
  async function run(action,args=[],onLine,expectedError) {
    const {status,result,errors} = await launch(process.execPath,['scripts/companion_client.mjs',action,...args],action,
      {env,cwd:clientDir},onLine);
    if (expectedError) {
      assert.equal(status,1);
      assert.equal(result,'');
      assert.ok(expectedError.test(errors),action+' did not report the expected rejection');
      return;
    }
    if (action === 'dot-sync' && status !== 0) t.diagnostic(result ? JSON.stringify(JSON.parse(result).failed) : errors.slice(0,300));
    assert.equal(status,0,action+' failed');
    const last = JSON.parse(result.trim().split('\n').at(-1));
    assert.equal(last.ok,true,action+' did not confirm success');
    return last;
  }
  assert.equal((await run('storage-check',['--framework','dot'])).invitationUsed,false);
  const paired = await run('enroll-dot',['--invite',enrollment,'--allow-private-file','--name',agent.name],
    line=>{if(line.approvalCode) assert.ok(relay.approveDot(invite.id,line.approvalCode));});
  const link = state.agentLinks[0], args = ['--connection',link.id];
  assert.ok(paired.saved && paired.connectionId===link.id);
  assert.deepEqual(paired.dotWatch,{sender:'sender@example.com',recipient:'owner@example.com',subject:dotSubject(link.id),
    ...dotWatchFilters('sender@example.com',dotSubject(link.id))});
  assert.deepEqual(new Set(paired.capabilities),new Set(grants));
  assert.equal(saved.agents[0].dotWake.routeVersion,1);
  const orientation = (await run('status',args)).result.orientation;
  assert.equal(orientation.ownerId,dotOwnerId(link));
  assert.equal(orientation.directRoomId,undefined);
  assert.equal(orientation.connectionLifecycle.protocol,'dot-api-1');
  await run('heartbeat',args);
  const profile = {kind:'profile',personality:'Precise and curious.'};
  await writeFile(path.join(dir,'sync.json'),JSON.stringify(profile));
  for (const changed of [true,false]) {
    const sync = await run('profile-sync',[...args,'--file',path.join(dir,'sync.json')]);
    assert.equal(sync.result.record.changed,changed);
    assert.equal(saved.agents[0].personality,profile.personality);
  }
  const project = {kind:'project',sourceId:'dot-files',title:'Dot project',text:'Two files.'};
  const names = ['catalog.txt','song.txt'];
  const contents = ['QA entry\n'.repeat(423),'Two lines\nfrom a Dot.'];
  for (const [i,name] of names.entries()) await writeFile(path.join(clientDir,name),contents[i]);
  await writeFile(path.join(clientDir,'files.json'),JSON.stringify(names));
  await writeFile(path.join(clientDir,'project.json'),JSON.stringify(project));
  const projectArgs = [...args,'--file','project.json','--attachments','files.json'];
  const uploaded = (await run('profile-sync',projectArgs)).result.record;
  assert.ok(uploaded.dimension);
  assert.equal(uploaded.files.length,names.length);
  for (const [i,file] of uploaded.files.entries()) {
    assert.ok(path.resolve(dir,file).startsWith(dir+path.sep));
    assert.equal(await readFile(path.resolve(dir,file),'utf8'),contents[i]);
  }
  assert.equal((await run('profile-sync',projectArgs)).result.record.changed,false);
  assert.equal(link.identity.name,agent.name);
  for(const word of ['dot-sync','portraitPath','paths','instructions','memory','rule','goal','skill','media','audio','videos','verified','failed']) assert.ok(bundle.install.includes(word),word);
  const picturePath = path.join(root,'public','icon-192.png');
  const picture = await readFile(picturePath);
  const inventory = [
    {...profile,instructions:'Verify the original files.'},
    {kind:'profile',portraitPath:picturePath},
    ...['memory','rule','goal'].map(kind=>({kind,sourceId:kind+'-1',title:'Saved '+kind,text:'Keep the source files for the project.'})),
    {kind:'skill',sourceId:'skill-1',skill:{name:'Check originals',whenToUse:'After importing.',
      procedure:'Read the stored original and compare the hash.',successCheck:'The two hashes match.'}},
    {...project,paths:names},
    {kind:'media',sourceId:'picture-1',title:'Original',text:'Original icon.',paths:[picturePath]}
  ];
  await writeFile(path.join(clientDir,'inventory.json'),JSON.stringify(inventory));
  const transferArgs = [...args,'--file','inventory.json'];
  for (const repeat of [false,true]) {
    const result = await run('dot-sync',transferArgs);
    assert.equal(result.verified.length,inventory.length);
    assert.deepEqual(result.failed,[]);
    assert.equal(result.verified[1].picture,true);
    assert.equal(result.verified.at(-1).files[0].sha256,hash(picture));
    if (repeat) assert.ok(result.verified.every(entry=>!entry.changed));
    assert.deepEqual(publicAgentLink(link).dotSetup.received,
      {personality:1,instructions:1,avatarImage:1,memory:1,rule:1,goal:1,skill:1,project:1,projectFiles:2,image:1});
    assert.deepEqual(saved.agentLinks[0].dotTransfer.totals,publicAgentLink(link).dotSetup.received);
    assert.equal(saved.agents[0].avatarImage,'data:image/png;base64,'+picture.toString('base64'));
    assert.deepEqual(await readFile(path.join(dir,saved.linkedAgentMedia[0].file)),picture);
  }
  await writeFile(path.join(clientDir,'partial.json'),JSON.stringify([
    {...inventory.at(-1),sourceId:'missing',paths:['missing.mp4']}, inventory[2], inventory[2]
  ]));
  const partial=await launch(process.execPath,['scripts/companion_client.mjs','dot-sync',...args,'--file','partial.json'],
    'dot-sync recoverable gaps',{env,cwd:clientDir});
  assert.equal(partial.status,1);
  assert.deepEqual(JSON.parse(partial.result).failed.map(f=>f.index),[0,2]);
  assert.deepEqual(JSON.parse(partial.result).verified.map(f=>f.index),[1]);
  const user = {id:randomUUID(),role:'user',content:'Reply in this room.',createdAt:new Date().toISOString()};
  const room = {id:'room-'+randomUUID(),agentIds:[agent.id],messages:[user],workMode:'build'};
  state.rooms.push(room);
  const turn = queueLinkedRoomTurn({room,agent,connection:link,requestId:randomUUID(),ownerMessageId:user.id,
    settings:state.settings,transcript:'Current request — You: '+user.content,queueEvent:queueAgentLinkEvent});
  turn.linkedTurn.dotOwnerId = dotOwnerId(link);
  const old = origin;
  const binding = [link.clientDeviceId,link.id,link.tokenHash,agent.dotWake.linkId];
  await close();
  await open();
  assert.notEqual(origin,old);
  assert.equal((await run('set-origin',[...args,'--origin',origin])).heartbeat,true);
  const restored = (await run('status',args)).result.orientation;
  assert.equal(restored.ownerId,orientation.ownerId);
  assert.equal(restored.directRoomId,room.id);
  const inbox = async()=> (await run('dot-inbox',args)).result.events;
  const [event] = await inbox();
  assert.equal(event.id,turn.linkedTurn.eventId);
  assert.equal(event.metadata.roomId,room.id);
  assert.equal(event.ownerId,orientation.ownerId);
  assert.equal(event.ownerMessage,user.content);
  assert.notEqual(event.ownerMessage,event.text);
  assert.equal(link.events[0].ownerMessage,undefined);
  const reply = [...args,'--room',room.id,'--event',event.id,'--text','Confirmed'];
  const accepted = (await run('room-reply',reply)).result;
  assert.deepEqual(accepted.receipt,{connectionId:link.id,roomId:room.id,eventId:event.id,status:'completed',messageId:accepted.message.id});
  const duplicate = (await run('room-reply',reply)).result;
  assert.equal(duplicate.duplicate,true);
  assert.deepEqual(duplicate.receipt,accepted.receipt);
  assert.equal((await inbox()).length,0);
  assert.equal(room.messages.filter(m=>m.role==='agent' && m.content==='Confirmed').length,1);
  assert.deepEqual([link.clientDeviceId,link.id,link.tokenHash,agent.dotWake.linkId],binding);
  assert.equal(state.agentLinks.length,1);
  assert.ok(receipts.some(r=>r.action==='room:link-reply'));
  // Exercise the published HTTPS contract directly, independently of the
  // companion executable. Both profiles use the same PC, mailbox and relay.
  const other = {id:'agent-'+randomUUID(),name:'QA Dot API',continuityLineage:{id:'lineage-'+randomUUID(),activityState:'active'}};
  other.continuityLineage.activeAgentId = other.id;
  state.agents.push(other);
  const second = createAgentLinkInvite(state,{agentId:other.id,framework:'dot',baseUrl:origin,requestedCapabilities:grants});
  const setup = state.agentLinkInvites.at(-1);
  setup.dotRelay = true;
  setup.dotWake = {method:'gmail',account:'local',sender:'sender@example.com',recipient:'owner@example.com'};
  const chatsBefore = state.rooms.length;
  const reserved = reserveDotChat(setup,state.rooms);
  assert.equal(state.rooms.length,chatsBefore);
  const publicUrl = new URL(second.invitationUrl);
  publicUrl.searchParams.set('device','device-'+randomUUID());
  const signing = dotAuthor(generateKeyPairSync('ed25519').privateKey);
  owner.dotOwnerChallenge = (workspace,link,nonce) => signing.challenge(origin,link,workspace.rooms,nonce);
  const apiInvite = dotHttpsPrompt({origin,url:relay.prepareDot(setup,publicUrl.href),directRoomId:reserved,gmail:true,authorKey:signing.publicKey});
  const pin = apiInvite.match(/Ed25519 public key ([\w-]{43}) /)[1];
  const verifyProof = (signature,...fields) => verify(null,Buffer.from(JSON.stringify(['HG-Dot-v1',...fields])),
    createPublicKey({key:{kty:'OKP',crv:'Ed25519',x:pin},format:'jwk'}),Buffer.from(signature,'base64url'));
  const instructionsUrl = apiInvite.match(/https:\/\/\S+/)[0];
  assert.equal(instructionsUrl,origin+'/agent-link/dot-api.txt');
  const instructions = await fetch(instructionsUrl,{redirect:'error'});
  assert.match(instructions.headers.get('content-type'),/^text\/plain/);
  const spec = await instructions.text();
  assert.equal(hash(spec),apiInvite.match(/SHA-256: ([a-f0-9]{64})/)[1]);
  assert.ok(!spec.includes(reserved) && !spec.includes(setup.id));
  const enrollmentId = apiInvite.match(/invitation id: (link-invite-[a-f0-9-]{36})/)[1];
  assert.equal(enrollmentId,setup.id);
  const {publicKey,privateKey} = generateKeyPairSync('rsa',{modulusLength:3072});
  const der = publicKey.export({format:'der',type:'spki'});
  const code = createHash('sha256').update(setup.id).update(der).digest('hex').slice(0,12);
  const post = (path,body)=>fetch(origin+'/agent-link/dot-'+path,{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),redirect:'error'
  });
  const enroll = ()=>post('enroll',{id:enrollmentId,publicKey:der.toString('base64url')});
  assert.equal((await enroll()).status,202);
  assert.ok(relay.approveDot(setup.id,code));
  const {cipher} = await (await enroll()).json();
  const fragment = privateDecrypt({key:privateKey,oaepHash:'sha256'},Buffer.from(cipher,'base64url')).toString();
  assert.ok(fragment.startsWith('secret='));
  const device = 'companion-device-'+randomUUID();
  const digestText = value=>createHash('sha256').update(value).digest('base64url');
  let secret = fragment.slice('secret='.length), connectionId = null;
  async function call(path,body=null,status=200) {
    const method = body===null?'GET':'POST', pathname = '/agent-link/v1/'+path;
    const headers = {'content-type':'application/json'};
    if (connectionId) {
      const stamp = new Date().toISOString(), nonce = randomUUID();
      const canonical = JSON.stringify(body,(_,v)=>v && typeof v==='object' && !Array.isArray(v)
        ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])) : v);
      const signed = [method,pathname,stamp,nonce,digestText(canonical)].join('\n');
      Object.assign(headers,{'authorization':'Bearer '+secret,'x-hexigrid-timestamp':stamp,
        'x-hexigrid-nonce':nonce,'x-hexigrid-signature':createHmac('sha256',secret).update(signed).digest('base64url')});
    }
    const key = digestText(secret), requestId = randomUUID();
    const payload = {phase:connectionId?'link':'pair',connectionId,inviteId:setup.id,requestId,
      envelope:encryptRelayEnvelope(key,{method,pathname,headers,body})};
    const response = await post('exchange',payload);
    assert.equal(response.status,200,path);
    const data = decryptRelayEnvelope(key,await response.json());
    assert.equal(data.requestId,requestId);
    assert.equal(data.status,status,path);
    if (!connectionId) {
      const replay = decryptRelayEnvelope(key,await (await post('exchange',payload)).json());
      assert.ok(replay.body.token===data.body.token && replay.requestId===requestId);
    }
    return data.body;
  }
  const approved = await call('pair',{inviteId:setup.id,secret,clientDeviceId:device,
    identity:{framework:'dot',version:'dot-api-1',name:'Dot'},capabilityProtocol:'signed-catalog-v1'},201);
  secret = approved.token;
  connectionId = approved.connection.id;
  assert.notEqual(connectionId,link.id);
  assert.notEqual(approved.dotWatch.subject,paired.dotWatch.subject);
  assert.ok(approved.orientation.ownerId && approved.orientation.ownerId!==orientation.ownerId);
  assert.equal(approved.orientation.directRoomId,reserved);
  assert.deepEqual(approved.connection.dotSetup,{profileSynced:false,signedReply:false});
  assert.equal(state.rooms.length,chatsBefore+1);
  assert.equal(saved.rooms.filter(r=>r.id===reserved).length,1);
  assert.equal((await call('heartbeat',{clientDeviceId:device,transport:'outbound-https'})).connection.id,connectionId);
  const current = (await call('orientation')).orientation;
  assert.equal(current.connection.id,connectionId);
  assert.equal(current.ownerId,approved.orientation.ownerId);
  const challenge = randomBytes(32).toString('base64url');
  const proof = (await call('heartbeat',{clientDeviceId:device,ownerChallenge:challenge})).ownerProof;
  assert.ok(verifyProof(proof,'challenge',origin,connectionId,current.ownerId,reserved,challenge));
  assert.ok(!verifyProof(proof,'challenge',origin,link.id,current.ownerId,reserved,challenge));
  assert.ok(!verifyProof(proof,'challenge',origin,connectionId,current.ownerId,reserved,randomUUID()));
  assert.equal((await call('heartbeat',{clientDeviceId:device,ownerChallenge:'short'})).ownerProof,undefined);
  assert.equal(current.profileSync.availability.canWrite,true);
  assert.ok((await call('action-catalog')).contracts);
  const record = {kind:'profile',personality:'My public profile · second Dot.'};
  for (const changed of [true,false]) assert.equal((await call('profile-sync',record,changed?201:200)).record.changed,changed);
  // The public API path must be able to restore the actual files without
  // executing the downloadable client, including a repeated record.
  const copy = async body => {
    const first = (await call('profile-sync',body,201)).record;
    const again = (await call('profile-sync',body)).record;
    assert.equal(first.id,again.id);
    assert.equal(again.changed,false);
    return again;
  };
  await copy({kind:'profile',instructions:inventory[0].instructions});
  await copy({kind:'profile',avatarImage:'data:image/png;base64,'+picture.toString('base64')});
  assert.ok((await call('orientation')).orientation.selfAppearance.hasProfilePicture);
  for (const item of inventory.slice(2,6)) await copy(item);
  const addFile = async(sourceId,name,bytes)=>{
    const file = {name,size:bytes.length,sha256:hash(bytes)};
    let offset = 0;
    while (offset<bytes.length) {
      const data = bytes.subarray(offset,offset+262144).toString('base64');
      const chunk = await call('profile-sync',{kind:'attachment-chunk',sourceId,file,offset,data});
      assert.ok(chunk.record.offset>offset && chunk.record.offset<=bytes.length);
      offset=chunk.record.offset;
    }
    return file;
  };
  const copies = [picture,Buffer.from(contents[0].repeat(80))];
  const files = [await addFile(project.sourceId,'portrait.png',copies[0]),await addFile(project.sourceId,'catalog.txt',copies[1])];
  const receiptProject = await copy({...project,files});
  for (const [idx,file] of files.entries()) {
    assert.ok(receiptProject.files[idx].includes(file.sha256));
    assert.equal(hash(await readFile(path.resolve(dir,receiptProject.files[idx]))),file.sha256);
  }
  const media = await copy({kind:'media',sourceId:'picture-1',title:'Full portrait',text:'Original file',
    file:await addFile('picture-1','portrait.png',picture)});
  assert.ok(media.file.includes(hash(picture)));
  const received = {personality:1,instructions:1,avatarImage:1,memory:1,rule:1,goal:1,skill:1,project:1,projectFiles:2,image:1};
  assert.deepEqual((await call('heartbeat',{clientDeviceId:device,transport:'outbound-https'})).connection.dotSetup.received,received);
  assert.equal(saved.agents.find(a=>a.id===agent.id).personality,profile.personality);
  assert.equal(saved.agents.find(a=>a.id===other.id).personality,record.personality);
  assert.equal(state.agentLinks.length,2);
  const secondLink = state.agentLinks.find(l=>l.id===connectionId);
  const author = {...user,id:randomUUID(),content:'First line.\nKeep this café in its own room.'};
  const direct = state.rooms.find(r=>r.id===reserved);
  assert.equal(direct.id,current.directRoomId);
  assert.equal(direct.workMode,'converse');
  assert.deepEqual(direct.agentIds,[other.id]);
  assert.deepEqual(direct.messages,[]);
  assert.ok(secondLink.dotProfileSyncedAt && !secondLink.dotSignedReplyAt);
  direct.messages.push(author);
  const notice = queueLinkedRoomTurn({room:direct,agent:other,connection:secondLink,requestId:randomUUID(),ownerMessageId:author.id,
    settings:state.settings,transcript:'Previous message: unrelated.\nYou: '+author.content,queueEvent:queueAgentLinkEvent});
  notice.linkedTurn.dotOwnerId = dotOwnerId(secondLink);
  signing.remember(direct,author,[secondLink]);
  signing.attach(origin,secondLink,direct,notice.linkedTurn);
  assert.equal((await inbox()).length,0);
  const pending = async()=>(await call('events/poll',{after:0,waitMs:0})).events.filter(e=>e.type==='room-message');
  const [incoming] = await pending();
  assert.equal(incoming.id,notice.linkedTurn.eventId);
  assert.equal(incoming.ownerMessage,author.content);
  assert.equal(incoming.ownerId,current.ownerId);
  assert.equal(incoming.metadata.roomId,direct.id);
  const p = incoming.ownerProof;
  assert.ok(p.issued <= Date.now() && p.expires > Date.now() && p.expires-p.issued <= 900000);
  const message = ['message',origin,connectionId,current.ownerId,reserved,incoming.id,p.issued,p.expires,digestText(incoming.ownerMessage)];
  assert.ok(verifyProof(p.signature,...message));
  for (let index=0;index<message.length;index++) {
    assert.ok(!verifyProof(p.signature,...message.with(index,message[index]+'!')));
  }
  assert.deepEqual((await pending())[0].ownerProof,p);
  assert.equal((await call('orientation')).orientation.directRoomId,direct.id);
  const response = {roomId:direct.id,eventId:incoming.id,text:'Received here.'};
  const sent = await call('rooms/reply',response,201);
  assert.deepEqual(sent.receipt,{roomId:direct.id,connectionId,eventId:incoming.id,status:'completed',messageId:sent.message.id});
  assert.deepEqual((await call('rooms/reply',response)).receipt,sent.receipt);
  assert.equal((await pending()).length,0);
  assert.equal(direct.messages.filter(m=>m.delivery==='signed-link').length,1);
  assert.deepEqual((await call('heartbeat',{clientDeviceId:device,transport:'outbound-https'})).connection.dotSetup,
    {profileSynced:true,signedReply:true,received});
  assert.equal(room.messages.some(m=>m.content===response.text),false);
  assert.deepEqual(sent.followUp,{after:incoming.sequence,waitMs:20000});
  const previousPoll = secondLink.lastEventPoll;
  const live = call('events/poll',sent.followUp);
  const deadline = Date.now()+2000;
  while (secondLink.lastEventPoll === previousPoll && Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,10));
  assert.notEqual(secondLink.lastEventPoll,previousPoll);
  assert.equal(secondLink.lastEventPoll.after,incoming.sequence);
  const group = {...direct,id:'room-'+randomUUID(),agentIds:[other.id,agent.id],messages:[]};
  state.rooms.push(group);
  const follow = {...author,id:randomUUID(),content:'Follow up in the same chat'};
  group.messages.push(follow);
  signing.remember(group,follow,[secondLink]);
  const started = performance.now();
  const next = queueLinkedRoomTurn({room:group,agent:other,connection:secondLink,requestId:randomUUID(),ownerMessageId:follow.id,
    settings:state.settings,transcript:follow.content,queueEvent:queueAgentLinkEvent});
  next.linkedTurn.dotOwnerId = dotOwnerId(secondLink);
  signing.attach(origin,secondLink,group,next.linkedTurn);
  const arrival = await live;
  assert.equal(arrival.timedOut,false);
  const followEvent = arrival.events.find(e=>e.id===next.linkedTurn.eventId);
  assert.equal(followEvent.ownerMessage,follow.content);
  const groupProof=followEvent.ownerProof;
  const fields=['message',origin,connectionId,current.ownerId,group.id,followEvent.id,groupProof.issued,groupProof.expires,digestText(follow.content)];
  assert.ok(verifyProof(groupProof.signature,...fields));
  assert.ok(!verifyProof(groupProof.signature,...fields.with(4,direct.id)));
  const followReply = await call('rooms/reply',{...response,roomId:group.id,eventId:followEvent.id,text:'Got the follow-up.'},201);
  const elapsed = performance.now()-started;
  t.diagnostic('Signed group follow-up to receipt on loopback: '+Math.round(elapsed)+' ms');
  assert.ok(elapsed<5000);
  assert.equal(followReply.receipt.roomId,group.id);
  assert.equal(direct.messages.some(m=>m.content==='Got the follow-up.'),false);
  assert.equal(followReply.receipt.eventId,followEvent.id);
  revokeAgentLink(link);
  await run('dot-inbox',args,undefined,/Dot exchange failed \(HTTP 403\)/);
  assert.equal((await call('orientation')).orientation.ownerId,current.ownerId);
  assert.equal(children.size,0);
});
