import test from 'node:test';
import assert from 'node:assert/strict';
import { createOpenCodeAuthService } from '../lib/opencode-auth-service.mjs';

test('private OpenCode helper authenticates requests and exits after use', async t => {
  const script = `const http=require('node:http'); const expected='Basic '+Buffer.from('opencode:'+process.env.OPENCODE_SERVER_PASSWORD).toString('base64');
    const server=http.createServer((req,res)=>{if(req.headers.authorization!==expected){res.writeHead(401).end();return} res.setHeader('content-type','application/json');res.end(JSON.stringify({ok:true}))});
    server.listen(0,'127.0.0.1',()=>console.log('server listening on http://127.0.0.1:'+server.address().port));`;
  const service = createOpenCodeAuthService({ command: process.execPath, prefixArgs: ['-e', script] });
  try {
    assert.deepEqual(await service.request('/provider/auth'), { ok: true });
    t.diagnostic(`Temporary mock OpenCode helper PID ${service.pid}`);
  } finally { await service.stop(); }
  assert.equal(service.pid, null);
});
