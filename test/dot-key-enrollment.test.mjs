import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {PublicAgentRelay} from '../lib/public-agent-relay.mjs';
import {dotApiPath, dotApiDigest, dotApiReference} from '../lib/dot-api.mjs';

test('Dot API documentation serves only public plain text on an active Dot relay', async () => {
  const relay = new PublicAgentRelay({state:{agentLinkInvites:[]}});
  await relay.startLocalRelay();
  try {
    const url = 'http://127.0.0.1:'+relay.localPort+dotApiPath;
    assert.equal((await fetch(url)).status,404);
    relay.workspace = relay.state;
    const res = await fetch(url);
    assert.equal(res.status,200);
    assert.match(res.headers.get('content-type'),/^text\/plain/);
    const bytes = Buffer.from(await res.arrayBuffer());
    assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'),dotApiDigest);
    assert.equal(bytes.toString(),dotApiReference);
    assert.equal((await fetch(url,{method:'POST'})).status,404);
  } finally { await relay.stop(); }
});

test('Dot enrollment only releases the fragment to the owner-selected key', async () => {
  const id = crypto.randomUUID();
  const invite = {id,dotRelay:true,expiresAt:new Date(Date.now()+60000).toISOString()};
  const relay = new PublicAgentRelay({state:{agentLinkInvites:[invite]}});
  const secret = 'secret='+crypto.randomBytes(32).toString('base64url');
  const url = relay.prepareDot(invite,'https://localhost/agent-link/connect?invite='+id+'#'+secret);
  assert.equal(new URL(url).hash,'');
  await relay.startLocalRelay();
  try {
    const endpoint = 'http://127.0.0.1:'+relay.localPort+'/agent-link/dot-enroll';
    const keys = crypto.generateKeyPairSync('rsa',{modulusLength:3072});
    const der = keys.publicKey.export({type:'spki',format:'der'});
    const code = crypto.createHash('sha256').update(id).update(der).digest('hex').slice(0,12);
    const send = () => fetch(endpoint,{method:'POST',body:JSON.stringify({id,publicKey:der.toString('base64url')})});
    assert.equal((await send()).status,202);
    assert.equal(relay.approveDot(id,'bad'),false);
    assert.equal(relay.approveDot(id,code),true);
    assert.equal(relay.approveDot(id,code),false);
    const {cipher} = await (await send()).json();
    assert.equal(crypto.privateDecrypt({key:keys.privateKey,oaepHash:'sha256'},Buffer.from(cipher,'base64url')).toString(),secret);
    invite.usedAt = new Date().toISOString();
    assert.equal((await send()).status,410);
  } finally { await relay.stop(); }
});
