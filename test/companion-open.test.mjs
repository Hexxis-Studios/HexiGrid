import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import { OutboundCompanionConnection, canRetryDiscoveryRead } from '../lib/companion-client.mjs';
const resume={origin:'https://relay.example.test',inviteId:'synthetic-invite',deviceId:'synthetic-device'};

test('private gateway retries are limited to signed discovery reads', () => {
  const read = { transport: 'tailnet-direct', method: 'GET', body: null, pathname: '/agent-link/v1/orientation', status: 502 };
  for (const status of [502, 503, 504]) {
    for (const path of ['orientation', 'capabilities', 'action-catalog', 'workbench', 'workbench/rooms.create']) {
      assert.equal(canRetryDiscoveryRead({ ...read, status, pathname: '/agent-link/v1/' + path }), true);
    }
  }
  for (const status of [200, 401, 403, 404, 410, 429, 500]) assert.equal(canRetryDiscoveryRead({ ...read, status }), false);
  for (const transport of ['dot-https', 'outbound-companion']) assert.equal(canRetryDiscoveryRead({ ...read, transport }), false);
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
    assert.equal(canRetryDiscoveryRead({ ...read, method, pathname: '/agent-link/v1/workbench' }), false);
  }
  assert.equal(canRetryDiscoveryRead({ ...read, body: {} }), false);
  for (const path of ['desktop/frame', 'events', 'workbench/../orientation', 'orientation/extra', 'unknown']) {
    assert.equal(canRetryDiscoveryRead({ ...read, pathname: '/agent-link/v1/' + path }), false);
  }
});

test('new private Node pairing posts only to the supplied private origin and closes held requests', async () => {
  const origin = 'https://fixture.test.ts.net';
  const token = 'x'.repeat(43);
  const arrived = Promise.withResolvers();
  const paths = [];
  const client = new OutboundCompanionConnection({
    inviteUrl: `${origin}/agent-link/connect?invite=invite-fixture#secret=fixture-secret`, automaticControl: false,
    fetchFn: async (url, options) => {
      const request = new URL(url);
      assert.equal(request.origin, origin);
      assert.equal(options.redirect, 'error');
      paths.push(request.pathname);
      if (request.pathname.endsWith('/pair')) {
        assert.equal(options.headers.authorization, undefined);
        assert.equal(JSON.parse(options.body).secret, 'fixture-secret');
        return Response.json({ connection: { id: 'link-fixture' }, token }, { status: 201 });
      }
      assert.equal(options.headers.authorization, `Bearer ${token}`);
      arrived.resolve();
      return new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true }));
    }
  });
  await client.connect();
  await client.pair({ name: 'Synthetic private fixture' });
  assert.equal(client.resumeRecord().transport, 'tailnet-direct');
  const outcome = assert.rejects(client.pollEvents(), { name: 'AbortError' });
  await arrived.promise;
  await client.close();
  await outcome;
  assert.deepEqual(paths, ['/agent-link/v1/pair', '/agent-link/v1/events/poll']);
  assert.throws(() => new OutboundCompanionConnection({ inviteUrl: 'https://example.test/agent-link/connect?invite=fixture#secret=fixture' }), /private Tailscale/);
});

test('a migrated Link uses signed private requests and keeps its room cursor', async () => {
  const origin = 'https://fixture.test.ts.net';
  const paths = [];
  const client = new OutboundCompanionConnection({
    resume: { ...resume, origin, transport: 'tailnet-direct', connectionId: 'link-fixture', token: 'fixture', lastSequence: 3 },
    automaticControl: false,
    fetchFn: async (url, options) => {
      const pathname = new URL(url).pathname;
      assert.equal(new URL(url).origin, origin);
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers.authorization, 'Bearer fixture');
      assert.ok(options.headers['x-hexigrid-signature']);
      paths.push(pathname);
      if (pathname.endsWith('/orientation')) return Response.json({ orientation: {} });
      if (pathname.endsWith('/ack')) {
        assert.equal(JSON.parse(options.body).through, 3);
        return Response.json({ ok: true });
      }
      assert.equal(JSON.parse(options.body).after, 3);
      return Response.json({ events: [] });
    }
  });
  await client.connect();
  await client.pollEvents({ waitMs: 0 });
  await assert.rejects(client.linkRequest('/agent-link/v1/../../api/state'));
  assert.equal(client.resumeRecord().transport, 'tailnet-direct');
  await client.close();
  assert.deepEqual(paths, ['/agent-link/v1/orientation', '/agent-link/v1/events/poll', '/agent-link/v1/ack']);
});

test('resume accepts the advertised companion endpoint without duplicating its path or changing identity',async()=>{
  for(const address of [resume.origin,resume.origin+'/',resume.origin+'/relay/v1/companion',resume.origin+'/relay/v1/companion/']){
    let calls=0;
    const c=new OutboundCompanionConnection({resume:{...resume,origin:address},automaticControl:false,fetchFn:async(url,init)=>{
      calls++;assert.equal(url,resume.origin+'/relay/v1/companion/open');
      const body=JSON.parse(init.body);assert.equal(body.inviteId,resume.inviteId);assert.equal(body.deviceId,resume.deviceId);
      return new Response(JSON.stringify({peerId:'synthetic-peer',token:'synthetic-session'}),{status:201});
    }});
    assert.equal((await c.openSession()).peerId,'synthetic-peer');assert.equal(calls,1);
  }
});

test('ambiguous or credential-bearing resume URLs fail before network access without echoing them',()=>{
  for(const origin of ['http://relay.example.test','ftp://relay.example.test','https://relay.example.test/private',
    'https://SECRET-MARKER@relay.example.test','https://relay.example.test?token=SECRET-MARKER','https://relay.example.test#SECRET-MARKER']){
    assert.throws(()=>new OutboundCompanionConnection({resume:{...resume,origin},fetchFn:()=>{throw Error('Must not fetch');}}),error=>{
      assert.doesNotMatch(error.message,/SECRET-MARKER/);return /relay origin|companion endpoint/.test(error.message);
    });
  }
});

test('a real nonresponding companion open is aborted within the configured handshake deadline',async()=>{
  const server=http.createServer(()=>{});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try {
    const c=new OutboundCompanionConnection({resume:{...resume,origin:'http://127.0.0.1:'+server.address().port+'/relay/v1/companion'},requestTimeoutMs:100});
    const start=Date.now();await assert.rejects(c.openSession(),error=>['TimeoutError','AbortError'].includes(error.name));
    assert.ok(Date.now()-start<2000,'Handshake must stop instead of waiting indefinitely');
  } finally {server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
test('real set-origin CLI refuses a credential-bearing URL before reading or changing saved configuration',()=>{
  const script=fileURLToPath(new URL('../integrations/hexigrid-link/scripts/companion_client.mjs',import.meta.url));
  const result=spawnSync(process.execPath,[script,'set-origin','--connection','link-synthetic-unused','--origin','https://SECRET-MARKER@relay.example.test'],{encoding:'utf8',windowsHide:true});
  assert.equal(result.status,1);assert.match(result.stderr,/without credentials/);
  assert.doesNotMatch(result.stdout+result.stderr,/SECRET-MARKER|ENOENT/);
});
test('real storage-status CLI reports unreadability as safe JSON without opening a companion',()=>{
  const script=fileURLToPath(new URL('../integrations/hexigrid-link/scripts/companion_client.mjs',import.meta.url));
  const result=spawnSync(process.execPath,[script,'storage-status','--connection','link-public-synthetic-unconfigured'],{
    encoding:'utf8',windowsHide:true,env:{...process.env,HEXIGRID_LINK_SECRET_COMMAND:JSON.stringify([process.execPath,'-e','process.exit(1)'])}
  });
  assert.equal(result.status,0,result.stderr);const body=JSON.parse(result.stdout);
  assert.equal(body.code,'CONNECTION_STORAGE_UNREADABLE');assert.equal(body.credentialReadable,false);
  assert.equal(body.routingReadable,false);assert.equal(body.invitationUsed,false);
});
test('Dot, Muse and generic storage checks never select a different platform helper', () => {
  for (const [exe, file] of [[process.execPath, 'companion_client.mjs'], [process.platform === 'win32' ? 'python' : 'python3', 'link_client.py']]) {
    const script = fileURLToPath(new URL('../integrations/hexigrid-link/scripts/' + file, import.meta.url));
    for (const framework of ['dot', 'muse', 'external-agent']) {
      const result = spawnSync(exe, [script, 'storage-check', '--framework', framework, '--ephemeral'], {
        encoding: 'utf8', windowsHide: true,
        env: { ...process.env, HEXIGRID_LINK_SECRET_COMMAND: '', HEXIGRID_LINK_FRAMEWORK: 'ilands' }
      });
      assert.equal(result.status, 1, result.stderr);
      const body = JSON.parse(result.stdout);
      assert.equal(body.code, 'SECRET_STORE_NOT_CONFIGURED');
      assert.equal(body.invitationUsed, false);
      assert.doesNotMatch(body.error, /ilands|ilander/i);
    }
  }
});

test('real storage-check identifies the failed protected operation without leaking helper output or consuming an invitation',()=>{
  const script=fileURLToPath(new URL('../integrations/hexigrid-link/scripts/companion_client.mjs',import.meta.url));
  const result=spawnSync(process.execPath,[script,'storage-check','--ephemeral'],{
    encoding:'utf8',windowsHide:true,env:{...process.env,HEXIGRID_LINK_SECRET_COMMAND:JSON.stringify([process.execPath,'-e',"process.stderr.write('PRIVATE-PROVIDER-DIAGNOSTIC');process.exit(7)"])}
  });
  assert.equal(result.status,1);const body=JSON.parse(result.stdout);
  assert.equal(body.code,'SECRET_STORE_OPERATION_FAILED');assert.equal(body.stage,'credential-write');
  assert.equal(body.operation,'put');assert.equal(body.exitCode,7);assert.equal(body.invitationUsed,false);
  assert.doesNotMatch(result.stdout+result.stderr,/PRIVATE-PROVIDER-DIAGNOSTIC/);
});

test('imported storage check retains the actual failed helper output privately without running the CLI',()=>{
  const script=new URL('../integrations/hexigrid-link/scripts/companion_client.mjs',import.meta.url).href;
  const code=`
    import assert from 'node:assert/strict';
    import {inspect} from 'node:util';
    const {checkStorage}=await import(process.argv[1]);
    try {await checkStorage({ephemeral:true});assert.fail('Expected helper failure');}
    catch(error){
      assert.equal(error.code,'SECRET_STORE_OPERATION_FAILED');
      assert.equal(error.stage,'credential-write');assert.equal(error.exitCode,7);
      assert.equal(error.providerDiagnostic.stderr,'PRIVATE-PROVIDER-DIAGNOSTIC');
      assert.equal(error.providerDiagnostic.stdout,'PRIVATE-HELPER-OUTPUT');
      assert.equal(Object.keys(error).includes('providerDiagnostic'),false);
      assert.doesNotMatch(JSON.stringify(error)+inspect(error),/PRIVATE-PROVIDER-DIAGNOSTIC|PRIVATE-HELPER-OUTPUT/);
    }`;
  const result=spawnSync(process.execPath,['--input-type=module','-e',code,script],{
    encoding:'utf8',windowsHide:true,env:{...process.env,HEXIGRID_LINK_SECRET_COMMAND:JSON.stringify([process.execPath,'-e',"process.stdout.write('PRIVATE-HELPER-OUTPUT');process.stderr.write('PRIVATE-PROVIDER-DIAGNOSTIC');process.exit(7)"])}
  });
  assert.equal(result.status,0,result.stderr);assert.equal(result.stdout,'');assert.equal(result.stderr,'');
});
