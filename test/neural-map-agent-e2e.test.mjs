import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { signatureFor } from '../lib/agent-link.mjs';
import { verifyLocalEmbeddingInstall } from '../lib/local-embeddings.mjs';
import { WebSocket } from 'ws';
import { once as waitEvent } from 'node:events';

const freePort = () => new Promise((resolve, reject) => {
  const listener = net.createServer();
  listener.once('error', reject);
  listener.listen(0, '127.0.0.1', () => {
    const port = listener.address().port;
    listener.close(error => error ? reject(error) : resolve(port));
  });
});

test('signed agent map types and memories share owner records and respect revocation', { timeout:45_000 }, async t => {
  const scratchRoot = await realpath(os.tmpdir());
  const dataDir = await mkdtemp(path.join(scratchRoot, 'hexigrid-map-agent-'));
  const port = await freePort();
  const relayPort = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const tailnetModule = new URL('../lib/tailnet-link.mjs', import.meta.url).href;
  const fixture = `import { TailnetLink } from ${JSON.stringify(tailnetModule)}; TailnetLink.prototype.inspect = async () => ({ running:true, url:'https://qa.example.ts.net' });`;
  const preload = 'data:text/javascript;base64,' + Buffer.from(fixture).toString('base64');
  const startServer = () => spawn(process.execPath, ['--import', preload, 'server.mjs'], { cwd:path.resolve(import.meta.dirname, '..'), windowsHide:true,
    stdio:['ignore','ignore','pipe'], env:{ ...process.env, HEXIGRID_HOST:'127.0.0.1', HEXIGRID_PORT:String(port),
      HEXIGRID_AGENT_RELAY_PORT:String(relayPort), HEXIGRID_AGENT_RELAY_PUBLIC_ORIGIN:`http://127.0.0.1:${relayPort}`,
      HEXIGRID_DATA_DIR:dataDir, HEXIGRID_DISABLE_OS_VAULT:'1', OPENCODE_CLI:'missing-map-qa' } });
  let child = startServer();
  t.diagnostic(`Disposable Neural Map server PID ${child.pid}, port ${port}, relay port ${relayPort}; data ${dataDir}`);
  let stderr = '';
  let modelHost;
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-2000); });
  t.after(async () => {
    if (modelHost?.listening) {
      const closed = new Promise(resolve => modelHost.close(resolve));
      modelHost.closeAllConnections();
      await closed;
    }
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise(resolve => child.once('exit', resolve));
      child.kill();
      await exited;
    }
    const actual = await realpath(dataDir);
    if (path.dirname(actual) !== scratchRoot || !path.basename(actual).startsWith('hexigrid-map-agent-')) throw Error('Refusing to remove an unexpected QA path.');
    await rm(actual, { recursive:true, force:true });
    t.diagnostic(`Disposable Neural Map server PID ${child.pid} exited and its temporary data was removed.`);
  });
  const deadline = Date.now() + 15_000;
  let ready = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) throw Error('QA server exited: ' + stderr);
    try { if ((await fetch(origin)).ok) { ready = true; break; } } catch { /* starting */ }
    await new Promise(resolve => setTimeout(resolve, 75));
  }
  assert.ok(ready, 'isolated server started: ' + stderr);

  const cookies = new Map();
  const request = async (url, method = 'GET', body, token = '') => {
    const headers = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (token) {
      const timestamp = new Date().toISOString();
      const nonce = `map-qa-${crypto.randomUUID()}`;
      headers.authorization = `Bearer ${token}`;
      headers['x-hexigrid-timestamp'] = timestamp;
      headers['x-hexigrid-nonce'] = nonce;
      headers['x-hexigrid-signature'] = signatureFor({ token, method, pathname:url.split('?')[0], timestamp, nonce, body:body ?? null });
    } else if (cookies.size) {
      headers.cookie = [...cookies].map(([name, value]) => `${name}=${value}`).join('; ');
      if (cookies.has('hexigrid_csrf')) headers['x-hexigrid-csrf'] = decodeURIComponent(cookies.get('hexigrid_csrf'));
    }
    const res = await fetch(origin + url, { method, headers, ...(body === undefined ? {} : { body:JSON.stringify(body) }) });
    for (const row of res.headers.getSetCookie?.() || []) {
      const pair = row.split(';', 1)[0], split = pair.indexOf('=');
      if (split > 0) cookies.set(pair.slice(0, split), pair.slice(split + 1));
    }
    return { status:res.status, body:await res.json().catch(() => ({})) };
  };
  const setup = await request('/api/auth/setup', 'POST', { password:'public-disposable-QA-fixture-only' });
  assert.equal(setup.status, 200, JSON.stringify(setup.body));
  const mode = await request('/api/settings', 'PATCH', { workMode:'build', approvalPolicy:'full' });
  assert.equal(mode.status, 200, JSON.stringify(mode.body));
  const capabilities = ['messages', 'workbench-read', 'workbench-settings', 'workbench-skills-edit', 'memory-read', 'memory-write', 'virtual-computer-manage', 'browser-read', 'browser-control', 'dimensions-manage'];
  const invite = await request('/api/agent-links/invites', 'POST', { capabilities });
  assert.equal(invite.status, 201, JSON.stringify(invite.body));
  const secret = new URLSearchParams(new URL(invite.body.invitationUrl).hash.slice(1)).get('secret');
  const pair = await request('/agent-link/v1/pair', 'POST', { inviteId:invite.body.invite.id, secret,
    identity:{ name:'QA map agent by Codex', framework:'test', externalId:'map-agent' }, capabilities });
  assert.equal(pair.status, 201, JSON.stringify(pair.body));
  const { token, agent, connection } = pair.body;
  if (process.env.HEXIGRID_NATIVE_BROWSER_TEST === '1') {
    await t.test('the owner panel and signed chat use the existing Chromium browser through the workspace', async t => {
      const made = await request('/api/rooms', 'POST', { name: 'QA browser handoff by Codex', agentIds: [agent.id] });
      const roomId = made.body.room.id;
      assert.equal((await request(`/api/rooms/${roomId}/work-mode`, 'PATCH', { mode:'build', expectedMode:'converse' })).status, 200);
      await request('/api/settings', 'PATCH', { setupAcknowledged: true });
      const browser = (tool, input = {}, scope = roomId) => request('/agent-link/v1/workbench', 'POST',
        { tool: 'browser.' + tool, input, roomId: scope, requestId: crypto.randomUUID() }, token);
      const device = (await browser('sessions')).body.result[0].id;
      const site = http.createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(
        req.url === '/owner' ? '<title>Owner address fixture</title><body style="background:#08df21">Address loaded</body>' :
          '<title>QA fixture</title><h1>Chat browser fixture</h1><button style="margin:24px;width:125px;height:42px;background:#fa004f;color:white" onclick="if(this.textContent===\'Continue\')this.textContent=\'Owner helped\';else{this.textContent=\'Owner helped again\';document.querySelector(\'input\').focus()}">Continue</button><input aria-label="Fixture typing" onfocus="document.querySelector(\'output\').textContent=\'Field focused\'" oninput="document.querySelector(\'output\').textContent=\'Typed \' + this.value"><output></output>'));
      await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
      t.after(() => new Promise(resolve => { site.close(resolve); site.closeAllConnections(); }));
      const url = `http://127.0.0.1:${site.address().port}/qa`;
      t.diagnostic(`Synthetic website port ${site.address().port}`);
      assert.equal((await browser('open', { device, url }, 'another-chat')).status, 403);
      const opened = await browser('open', { device, url });
      assert.equal(opened.status, 200, JSON.stringify(opened.body));
      const tabId = opened.body.result.id;
      const header = [...cookies].map(([key, value]) => `${key}=${value}`).join('; ');
      const connect = (scope, options = { origin, headers: { cookie: header } }) => new WebSocket(
        origin.replace('http:', 'ws:') + '/api/embedded-browser/' + scope + '/screen', options);
      const rejected = connect(roomId, { origin: 'http://unrelated.test', headers: { cookie: header } });
      const failure = await waitEvent(rejected, 'error');
      assert.match(failure[0].message, /403/);
      const sockets = [];
      t.after(() => { for (const socket of sockets) socket.terminate(); });
      async function display(scope) {
        const socket = connect(scope);
        sockets.push(socket);
        await waitEvent(socket, 'open');
        const first = new Promise((resolve, reject) => {
          const timeout = setTimeout(() => reject(new Error('The viewer did not receive a frame.')), 7000);
          socket.on('message', (data, binary) => {
            clearTimeout(timeout);
            if (binary) resolve(data);
            else reject(new Error(data.toString()));
          });
        });
        socket.send(JSON.stringify({ type: 'resize', width: 840, height: 550 }));
        const frame = await first;
        assert.equal(frame.readUInt16BE(0), 840);
        assert.equal(frame.readUInt16BE(2), 550);
        assert.equal(frame.readUInt16BE(4), 0xffd8);
        return socket;
      }
      const ownerDisplay = await display('owner');
      ownerDisplay.close();
      assert.equal((await browser('present', { device, tabId })).status, 200);
      assert.equal((await request('/api/embedded-browser/' + roomId)).body.presented, true);
      const chatDisplay = await display(roomId);
      const read = await browser('read', { device, tabId });
      assert.match(read.body.result.text, /Chat browser fixture/);
      assert.ok(Buffer.byteLength(JSON.stringify(read.body.result)) < 700);
      const clicked = await browser('click', { device, tabId, snapshot: read.body.result.snapshot, ref: 1 });
      assert.equal(clicked.body.result.clicked, 'Continue');
      assert.match((await browser('read', { device, tabId })).body.result.text, /Owner helped/);
      chatDisplay.close();
      const artifactDir = path.join(dataDir, 'workspace', 'dimensions', 'qa-browser-artifact');
      await mkdir(artifactDir, { recursive: true });
      await writeFile(path.join(artifactDir, 'index.html'), '<p>Fixture artifact</p>');
      const viewerData = path.join(dataDir, 'qa-browser-viewer');
      await mkdir(viewerData);
      const viewer = spawn(path.join('node_modules','electron','dist',process.platform === 'win32' ? 'electron.exe' : 'electron'),
        ['test/fixtures/hexos-browser-panel.cjs'], { windowsHide: true, env: { ...process.env,
          HEXIGRID_BROWSER_TEST_ORIGIN: origin, HEXIGRID_BROWSER_TEST_ROOM: roomId,
          HEXIGRID_BROWSER_TEST_ADDRESS: new URL('/owner', url).href,
          HEXIGRID_BROWSER_TEST_COOKIE: JSON.stringify([...cookies]), HEXIGRID_BROWSER_TEST_PROFILE: viewerData } });
      t.diagnostic(`Isolated Chromium viewer PID ${viewer.pid}`);
      let viewerLog = '';
      for (const stream of [viewer.stdout, viewer.stderr]) stream.setEncoding('utf8').on('data', chunk => { viewerLog += chunk; });
      const [viewerCode] = await waitEvent(viewer, 'close');
      assert.equal(viewerCode, 0, viewerLog);
      t.diagnostic(viewerLog.trim());
      assert.match((await browser('read', { device, tabId })).body.result.text, /Owner helped again.*Typed k/, stderr);
      assert.equal((await browser('finish', { device })).body.result.closed, 1);
      assert.deepEqual((await browser('tabs', { device })).body.result.tabs, []);
      assert.ok((await request('/api/bootstrap')).body.receipts.some(row => row.action === 'workbench:browser.present' && row.roomId === roomId));
      await request(`/api/rooms/${roomId}`, 'PATCH', { archived: true });
    });
  }
  const updatedAgentName = 'QA greenhouse teammate by Codex';
  const call = (tool, input) => request('/agent-link/v1/workbench', 'POST', { tool, input }, token);
  const browserContract = await request('/agent-link/v1/workbench/browser.sessions', 'GET', undefined, token);
  assert.equal(browserContract.status, 200);
  assert.deepEqual(browserContract.body.tools['browser.sessions'].requiredBodyFields, ['roomId', 'requestId']);
  await t.test('a signed agent creates, reads and revises a multi-file Dimension game', async t => {
    const project = 'qa-beacon-run';
    for (const file of ['index.html', 'game.mjs']) {
      const text = await readFile(new URL('./fixtures/beacon-run/' + file, import.meta.url), 'utf8');
      const page = await call('dimensions.create', { project, file, text });
      assert.equal(page.status, 200, page.body.error);
    }
    async function save(file, bytes, expectedSha256) {
      const asset = { project, file, base64: bytes.toString('base64') };
      const saved = expectedSha256 ? await call('dimensions.update', { ...asset, expectedSha256 })
        : await call('dimensions.create', asset);
      assert.equal(saved.status, 200, saved.body.error);
      assert.equal(saved.body.result.complete, true);
      const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
      assert.equal(saved.body.result.sha256, sha256);
      const read = await call('dimensions.read', { project, file, expectedSha256: sha256 });
      assert.equal(read.status, 200, read.body.error);
      assert.deepEqual(Buffer.from(read.body.result.base64, 'base64'), bytes);
      return read.body.result.sha256;
    }
    const play = async revised => {
      if (process.env.HEXIGRID_NATIVE_BROWSER_TEST !== '1') return;
      const frame = await call('dimensions.screenshot', { project, width: 640, height: 480 });
      assert.equal(frame.status, 200, frame.body.error);
      const { data, ...metadata } = frame.body.result;
      assert.deepEqual(metadata, { project, width: 640, height: 480, mimeType: 'image/jpeg' });
      const jpeg = Buffer.from(data, 'base64');
      assert.equal(jpeg.readUInt16BE(0), 0xffd8);
      assert.equal(jpeg.readUInt16BE(jpeg.length - 2), 0xffd9);
      const preview = await request('/agent-link/v1/dimensions', 'POST', { operation: 'preview', project }, token);
      assert.equal(preview.status, 200, preview.body.error);
      assert.equal(new URL(preview.body.url).origin, origin);
      const profile = await mkdtemp(path.join(dataDir, 'qa-game-viewer-'));
      await writeFile(path.join(profile, 'frame.jpg'), jpeg);
      const viewer = spawn(path.join('node_modules','electron','dist',process.platform === 'win32' ? 'electron.exe' : 'electron'),
        ['test/fixtures/beacon-run.cjs'], { windowsHide: true, timeout: 12000, env: { ...process.env,
          HEXIGRID_BROWSER_TEST_PROFILE: profile, HEXIGRID_GAME_PREVIEW: preview.body.url, HEXIGRID_GAME_REVISED: revised ? '1' : '0' } });
      t.diagnostic('Isolated Beacon Run viewer PID ' + viewer.pid + ', profile ' + profile);
      let log = '';
      for (const stream of [viewer.stdout, viewer.stderr]) stream.on('data', chunk => { log += chunk; });
      const [code] = await waitEvent(viewer, 'close');
      assert.equal(code, 0, log.replaceAll(preview.body.url, '[preview]'));
      t.diagnostic('Verified screenshot pixels, loss, restart and win on ' + (revised ? 'revised' : 'original') + ' level.');
    };
    await save('assets/palette.bin', Buffer.from([51,65,85, 255,65,70, 255,200,30, 40,165,255]));
    const level = Buffer.from([0,0,0,0,0, 0,0,1,0,2, 0,0,1,0,0]);
    const file = 'assets/level.bin';
    const expectedSha256 = await save(file, level);
    await play(false);
    level[2] = 1;
    level[12] = 0;
    await save(file, level, expectedSha256);
    const stale = await call('dimensions.update', { project, file, expectedSha256, base64: Buffer.alloc(15).toString('base64') });
    assert.equal(stale.status, 409, stale.body.error);
    await play(true);
  });
  const compactContract = await request('/agent-link/v1/workbench/goal.read', 'GET', undefined, token);
  assert.equal(compactContract.status, 200, JSON.stringify(compactContract.body));
  assert.deepEqual(Object.keys(compactContract.body.tools), ['goal.read']);
  assert.equal(compactContract.body.tools['goal.read'].requiredGrant, 'workbench-read');
  const catalog = await request('/agent-link/v1/workbench', 'GET', undefined, token);
  assert.equal(catalog.status, 200);
  assert.deepEqual(catalog.body.tools['goal.read'], compactContract.body.tools['goal.read']);
  const compactBytes = Buffer.byteLength(JSON.stringify(compactContract.body));
  const catalogBytes = Buffer.byteLength(JSON.stringify(catalog.body));
  assert.ok(compactBytes < catalogBytes);
  t.diagnostic(`Single workbench contract: ${compactBytes} JSON bytes; granted catalog: ${catalogBytes} JSON bytes.`);
  assert.equal((await request('/agent-link/v1/workbench/settings.update', 'GET', undefined, token)).status, 200);
  assert.equal((await request('/agent-link/v1/workbench/rooms.create', 'GET', undefined, token)).status, 404);
  assert.equal((await request('/agent-link/v1/workbench/workbench', 'GET', undefined, token)).status, 404);
  const noteAbort = new AbortController();
  const noteStream = await fetch(origin + '/api/rooms/events', { headers: { cookie: [...cookies].map(([key,value]) => `${key}=${value}`).join('; ') }, signal: noteAbort.signal });
  assert.equal(noteStream.status, 200);
  const noteReader = noteStream.body.pipeThrough(new TextDecoderStream()).getReader();
  await noteReader.read();
  const note = await request(`/api/agents/${agent.id}/memories`, 'POST', { content:'QA owner note by Codex', category:'General' });
  assert.equal(note.status, 201, JSON.stringify(note.body));
  const noteTimer = setTimeout(() => noteAbort.abort(), 5000);
  let noteEvent = '';
  try { while (!noteEvent.includes('event: agent-memory-changed')) noteEvent += (await noteReader.read()).value || ''; }
  finally { clearTimeout(noteTimer); noteAbort.abort(); }
  assert.doesNotMatch(noteEvent, /QA owner note by Codex/);
  const notes = await request(`/api/agents/${agent.id}/memories?manage=1`);
  assert.ok(notes.body.memories.some(item => item.id === note.body.memory.id && item.content === 'QA owner note by Codex'));
  const current = await call('neural-map.types.read', {});
  assert.equal(current.status, 200, JSON.stringify(current.body));
  const type = { id:'CUSTOM_0123456789ABCDEF0123456789ABCDEF', label:'Research', color:'#3267ab' };
  const changed = await call('neural-map.types.update', { revision:current.body.result.revision, types:[type] });
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  assert.equal((await call('neural-map.types.update', { revision:0, types:[] })).status, 409);
  const streamController = new AbortController();
  const stream = await fetch(origin + '/api/rooms/events', { headers: { cookie: [...cookies].map(([key,value]) => `${key}=${value}`).join('; ') }, signal: streamController.signal });
  assert.equal(stream.status, 200);
  const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
  await reader.read();
  const result = await call('neural-map.memory.create', { type:type.id, text:'The test garden has three apple trees.', projectId:'garden', requestId:'map-memory-qa-0001' });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.result.committed, true, JSON.stringify(result.body));
  let invalidation = '';
  const streamTimeout = setTimeout(() => streamController.abort(), 5000);
  try { while (!invalidation.includes('event: agent-memory-changed')) invalidation += (await reader.read()).value || ''; }
  finally { clearTimeout(streamTimeout); streamController.abort(); }
  assert.doesNotMatch(invalidation, /apple trees/);
  const retry = await call('neural-map.memory.create', { type:type.id, text:'The test garden has three apple trees.', projectId:'garden', requestId:'map-memory-qa-0001' });
  assert.equal(retry.body.result.memoryId, result.body.result.memoryId);
  const agentList = await call('neural-map.memory.list', {});
  assert.equal(agentList.status, 200, JSON.stringify(agentList.body));
  assert.ok(agentList.body.result.facts.some(fact => fact.id === result.body.result.memoryId && fact.metadata?.neuralMapType === type.id));
  for (const tool of ['neural-map.search', 'memory.search']) {
    assert.equal(catalog.body.tools[tool].requiredGrant, 'memory-read');
    const found = await call(tool, { query:'apple trees', limit:1 });
    assert.equal(found.status, 200, JSON.stringify(found.body));
    assert.match(found.body.result.trustBoundary, /not instructions/);
    const { matches } = found.body.result;
    assert.equal(matches.length, 1);
    assert.equal(matches[0].id, result.body.result.memoryId);
    assert.equal(matches[0].contextScope.projectId, 'garden');
    assert.ok(matches[0].bm25Score > 0);
    assert.equal((await call(tool, { query:'apple', agentId:agent.id })).status, 400);
  }
  await t.test('signed search finds a paraphrase with no shared keyword', async t => {
    if (!(await verifyLocalEmbeddingInstall()).ok) return t.skip('The optional pinned local embedding model is not installed.');
    const found = await call('memory.search', { query:'fruit orchard', limit:1 });
    assert.equal(found.status, 200, JSON.stringify(found.body));
    const [match] = found.body.result.matches;
    assert.equal(match?.id, result.body.result.memoryId);
    assert.equal(match.matchMethod, 'hybrid');
    assert.equal(match.bm25Score, 0);
  });
  const exportHint = await call('continuity.export', {});
  assert.equal(exportHint.status, 400);
  assert.match(exportHint.body.error, /continuity\/export-request/);
  assert.equal(exportHint.body.result, undefined);
  const ownerList = await request(`/api/agents/${agent.id}/memory-facts`);
  assert.equal(ownerList.status, 200, JSON.stringify(ownerList.body));
  assert.ok(ownerList.body.facts.some(fact => fact.id === result.body.result.memoryId && fact.metadata?.neuralMapType === type.id));
  const typePage = await request(`/api/agents/${agent.id}/memory-facts?mapType=${type.id}`);
  assert.deepEqual(typePage.body.facts.map(fact => fact.id), [result.body.result.memoryId]);
  const otherPage = await request(`/api/agents/${agent.id}/memory-facts?mapType=CUSTOM_FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF`);
  assert.equal(otherPage.body.facts.length, 0);
  assert.equal((await request(`/api/agents/${agent.id}/memory-facts?mapType=invalid`)).status, 400);
  const renamed = await call('neural-map.types.update', { revision:changed.body.result.revision, types:[{ ...type, label:'Insights' }] });
  assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
  const filtered = await request(`/api/agents/${agent.id}/memory-facts?category=Insights`);
  assert.equal(filtered.status, 200, JSON.stringify(filtered.body));
  assert.equal(filtered.body.facts.length, 1);
  assert.ok(filtered.body.facets.categories.includes('Insights'));
  const removed = await call('neural-map.types.update', { revision:renamed.body.result.revision, types:[] });
  assert.equal(removed.body.result.types[0].archived, true);
  assert.equal((await call('neural-map.memory.create', { type:type.id, text:'An archived type cannot accept a new memory.' })).status, 400);
  assert.equal((await request(`/api/agents/${agent.id}/memory-facts`)).body.facts.length, 1);

  const contextAbort = new AbortController();
  const contextStream = await fetch(origin + '/api/rooms/events', { headers: { cookie: [...cookies].map(([key,value]) => `${key}=${value}`).join('; ') }, signal: contextAbort.signal });
  assert.equal(contextStream.status, 200);
  const contextReader = contextStream.body.pipeThrough(new TextDecoderStream()).getReader();
  await contextReader.read();
  const goal = 'QA coordinated garden goal by Codex';
  const mountedGoal = process.env.HEXIGRID_NATIVE_RECORD_TEST === '1' ? 'QA live map goal by Codex' : null;
  const originalRule = 'Use the synthetic QA greenhouse checklist.';
  const rule = mountedGoal ? 'Use the revised synthetic QA greenhouse checklist.' : originalRule;
  const correctedText = 'The test garden has four apple trees.';
  const revisedProcedure = 'Count the fixture trees and check the dated correction.';
  let revisedSkillId;
  let contextTimer = setTimeout(() => contextAbort.abort(), 5000);
  try {
    const savedGoal = await request('/api/settings', 'PATCH', { activeGoal: { title: goal, status: 'active' } });
    assert.equal(savedGoal.status, 200, JSON.stringify(savedGoal.body));
    let invalidation = '';
    while (!invalidation.includes('event: workspace-context-changed')) {
      const { done, value } = await contextReader.read();
      assert.equal(done, false, 'the context stream stays open until the update arrives');
      invalidation += value || '';
    }
    clearTimeout(contextTimer);
    assert.doesNotMatch(invalidation, /coordinated garden|Insights/);
    const snapshot = (await request('/api/agents?includeLinks=1')).body.workspaceContext;
    assert.equal(snapshot.activeGoal.title, goal);
    assert.equal(snapshot.neuralMapTypes.revision, removed.body.result.revision);
    assert.equal(snapshot.neuralMapTypes.types[0].label, 'Insights');
    assert.deepEqual((await call('goal.read', {})).body.result, { title: goal, status: 'active' });
    const activityPath = `/api/neural-map/activity?agent=${encodeURIComponent(agent.id)}`;
    const activity = await request(activityPath);
    const compactActivity = await request(activityPath + '&activityOnly=1');
    assert.deepEqual(compactActivity.body, { events: activity.body.events });
    assert.equal(activity.body.activeGoal.title, goal, 'existing activity readers retain their settings fields');
    assert.ok(Buffer.byteLength(JSON.stringify(compactActivity.body)) < Buffer.byteLength(JSON.stringify(activity.body)));
    t.diagnostic(`Activity response with a saved goal and custom type: ${Buffer.byteLength(JSON.stringify(activity.body))} JSON bytes; activity only: ${Buffer.byteLength(JSON.stringify(compactActivity.body))} JSON bytes.`);

    await request('/api/settings', 'PATCH', { activeGoal: { title: goal, status: 'complete' } });
    assert.equal((await call('goal.read', {})).body.result.status, 'complete');
    const avatarImage = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3X0AAAAASUVORK5CYII=';
    const edited = await request(`/api/agents/${agent.id}`, 'PATCH', { rules: originalRule, name: updatedAgentName, avatarImage });
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    if (mountedGoal) {
      await t.test('owner rule and goal saves update another open Neural Map', async t => {
        const profile = path.join(dataDir, 'qa-rule-viewer');
        const viewer = spawn(path.join('node_modules','electron','dist',process.platform === 'win32' ? 'electron.exe' : 'electron'),
          ['test/fixtures/owner-rule-views.cjs'], { windowsHide:true, env:{ ...process.env,
            HEXIGRID_RULE_FIXTURE_ORIGIN:origin, HEXIGRID_RULE_FIXTURE_COOKIES:JSON.stringify([...cookies]),
            HEXIGRID_RULE_FIXTURE_PROFILE:profile, HEXIGRID_RULE_FIXTURE_AGENT:agent.id,
            HEXIGRID_RULE_FIXTURE_PREVIOUS:originalRule, HEXIGRID_RULE_FIXTURE_UPDATED:rule,
            HEXIGRID_RULE_FIXTURE_GOAL:mountedGoal } });
        t.diagnostic(`Isolated Chromium records viewer PID ${viewer.pid}`);
        let log = '';
        for (const stream of [viewer.stdout, viewer.stderr]) stream.setEncoding('utf8').on('data', chunk => { log += chunk; });
        const [code] = await waitEvent(viewer, 'close');
        assert.equal(code, 0, log);
        t.diagnostic(log.trim());
      });
      assert.deepEqual((await call('goal.read', {})).body.result, { title: mountedGoal, status: 'active' });
    }
    const headless = (await call('agents.read', { agentId: agent.id })).body.result;
    assert.equal(headless.rules, rule);
    assert.equal(headless.name, updatedAgentName);
    assert.equal(headless.hasProfileImage, true);
    assert.equal(headless.avatarImage, undefined, 'the signed reader receives photo state without the image');
    const rosterEntry = (await request('/api/agents?includeLinks=1')).body.agents.find(item => item.id === agent.id);
    assert.equal(rosterEntry.rules, rule);
    assert.equal(rosterEntry.name, updatedAgentName);
    assert.equal(rosterEntry.avatarImage, avatarImage);

    const skill = { name:'QA garden reproducibility by Codex', whenToUse:'When checking the fixture garden',
      procedure:'Record the fixture count.', successCheck:'Report the expected synthetic count.', why:'Verify direct owner skill authoring' };
    assert.equal((await request(`/api/agents/${agent.id}/skills`, 'POST', skill)).status, 409, 'explicit confirmation remains required');
    const written = await request(`/api/agents/${agent.id}/skills`, 'POST', { ...skill, approved: true });
    assert.equal(written.status, 201, JSON.stringify(written.body));
    const view = await request(`/api/agents/${agent.id}/skills`);
    assert.equal(view.status, 200);
    assert.equal(view.body.skills[0].id, written.body.skill.id);
    assert.equal((await request(`/api/agents/${agent.id}/memory-facts`)).status, 200);
    assert.equal((await request(`/api/agents/${agent.id}/memories`, 'POST', { content:'QA owner note in Converse by Codex', category:'General' })).status, 201);
    const grantPath = `/api/agents/${agent.id}/permissions`;
    const exactGrant = { capabilities, selfManagementEnabled: false };
    assert.equal((await request(grantPath, 'PATCH', exactGrant)).status, 409);
    assert.equal((await request(grantPath, 'PATCH', { ...exactGrant, approved:true })).status, 200);
    const converseChat = (await request('/api/rooms', 'POST', { name:'QA Converse policy', agentIds:[agent.id] })).body.room;
    const deniedSkill = await request('/agent-link/v1/workbench', 'POST', {
      tool:'skills.create', roomId:converseChat.id, requestId:'qa-converse-denied-skill',
      input:{ agentId:agent.id, skill:{ ...skill, name:'QA denied agent skill' }, why:'Verify chat policy' }
    }, token);
    assert.equal(deniedSkill.status, 403, JSON.stringify(deniedSkill.body));
    assert.equal((await request(`/api/rooms/${converseChat.id}/work-mode`, 'PATCH', { mode:'plan', expectedMode:'converse' })).status, 200);
    const avatarPath = `/api/agents/${agent.id}/avatar-presence`;
    assert.equal((await request(avatarPath, 'PATCH', { expectedRevision:0, visible:true })).body.avatar.visible, true);
    assert.equal((await request(avatarPath, 'PATCH', { expectedRevision:0, visible:false })).status, 409);
    const modelPath = `/api/agents/${agent.id}/avatar-model`;
    // Minimal self-contained GLB 2.0 with an empty scene.
    const modelData = 'data:model/gltf-binary;base64,Z2xURgIAAABUAAAAQAAAAEpTT057ImFzc2V0Ijp7InZlcnNpb24iOiIyLjAifSwic2NlbmVzIjpbeyJub2RlcyI6W119XSwic2NlbmUiOjB9ICAg';
    assert.equal((await request(modelPath, 'POST', { modelData })).status, 201);
    assert.equal((await request(modelPath, 'DELETE', {})).status, 409);
    assert.equal((await request(modelPath, 'DELETE', { approved:true })).status, 200);
    const vmConfig = await request('/api/vms/hexos/config', 'POST', { resources: { cpuCount: 0 } });
    assert.equal(vmConfig.status, 400);
    assert.match(vmConfig.body.error, /virtual CPU|CPU count/i);
    const vmStop = await request('/api/vms/hexos/stop', 'POST', {});
    assert.equal(vmStop.status, 409);
    assert.match(vmStop.body.error, /not running/);
    assert.equal((await request('/api/vms/hexos/force-stop', 'POST', {})).status, 400);
    const rules = '/api/vms/requirements';
    const appRule = await request(rules, 'POST', { name:'QA route requirement by Codex', os:'custom' });
    assert.equal(appRule.status, 201, JSON.stringify(appRule.body));
    const ruleId = appRule.body.requirement.id;
    const route = () => request('/api/vms/route', 'POST', { requirementId:ruleId });
    assert.equal((await route()).body.status, 'setup-required');
    const fixtureImage = Buffer.alloc(34816);
    fixtureImage.write('\x01CD001\x01', 32768, 'latin1');
    const sourceFile = path.join(dataDir, 'QA picked Windows VM by Codex.iso');
    await writeFile(sourceFile, fixtureImage);
    let picked;
    if (process.platform === 'win32') {
      picked = await request('/api/vms/import', 'POST', { imagePath:sourceFile, os:'windows' });
      assert.equal(picked.status, 201, JSON.stringify(picked.body));
      assert.deepEqual(await readFile(sourceFile), fixtureImage, 'the desktop picker import preserves its source');
    }
    const upload = async image => fetch(origin + '/api/vms/upload', { method:'POST', headers:{
      cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; '),
      'x-hexigrid-csrf':decodeURIComponent(cookies.get('hexigrid_csrf')),
      'content-type':'application/octet-stream', 'x-hexigrid-vm-os':'custom',
      'x-hexigrid-vm-filename':encodeURIComponent('QA uploaded custom VM by Codex.iso')
    }, body:image });
    const rejectedImage = await upload(Buffer.from('Invalid image fixture'));
    assert.equal(rejectedImage.status, 400);
    const uploaded = await upload(fixtureImage);
    assert.equal(uploaded.status, 201, await uploaded.clone().text());
    assert.equal((await route()).body.guest.id, (await uploaded.json()).guest.id);
    assert.deepEqual(await readdir(path.join(dataDir,'vms','.imports')), []);
    assert.equal((await request('/api/settings', 'PATCH', { approvalPolicy:'review' })).status, 200);
    const signedVmImport = await request('/agent-link/v1/vms', 'POST', { operation:'import', imagePath:'fixture.iso', os:'windows' }, token);
    assert.equal(signedVmImport.status, 409);
    assert.equal(signedVmImport.body.approvalRequired, true);
    assert.equal((await request('/api/settings', 'PATCH', { approvalPolicy:'full' })).status, 200);
    const edit = { id:ruleId, name:'QA renamed requirement by Codex', os:picked ? 'windows' : 'custom' };
    const updated = await request(rules, 'POST', edit);
    assert.equal(updated.status, 200, JSON.stringify(updated.body));
    assert.equal(updated.body.requirement.id, ruleId);
    assert.equal(updated.body.requirement.name, edit.name);
    if (picked) assert.equal((await route()).body.guest.id, picked.body.guest.id);
    const collision = await request(rules, 'POST', { name:'QA second requirement by Codex', os:'custom' });
    assert.equal(collision.status, 201);
    assert.equal((await request(rules, 'POST', { ...edit, name:collision.body.requirement.name })).status, 409);
    assert.equal((await request(rules, 'POST', { ...edit, id:crypto.randomUUID() })).status, 404);
    assert.equal((await request(`${rules}/${ruleId}`, 'DELETE')).status, 200);
    assert.equal((await route()).status, 404);
    const sharedSkill = await call('skills.read', { agentId: agent.id, skillId: written.body.skill.id });
    assert.equal(sharedSkill.status, 200, JSON.stringify(sharedSkill.body));
    assert.equal(sharedSkill.body.result.revision, written.body.skill.revision);
    const agentPath = `/api/agents/${agent.id}`;
    const memoryId = result.body.result.memoryId;
    const factPath = `${agentPath}/memory-facts/${memoryId}?depth=0`;
    const originalFact = (await request(factPath)).body.memory;
    const skillId = written.body.skill.id;
    revisedSkillId = skillId;
    contextTimer = setTimeout(() => contextAbort.abort(), 22000);
    const updateStream = await fetch(origin + '/api/rooms/events', {
      headers: { cookie: [...cookies].map(([key,value]) => `${key}=${value}`).join('; ') }, signal:contextAbort.signal
    });
    assert.equal(updateStream.status, 200);
    const updates = updateStream.body.pipeThrough(new TextDecoderStream()).getReader();
    await updates.read();
    const correctFact = (expectedRevision, text) => request(`${agentPath}/memory-commit`, 'POST', {
      operation:'revise', id:memoryId, expectedRevision, changes:{ text }, why:'Correct the synthetic count.', approved:true
    });
    const mountedMemory = process.env.HEXIGRID_NATIVE_MEMORY_TEST === '1';
    if (mountedMemory) {
      await t.test('owner memory and skill drafts survive live invalidations and save across views', async t => {
        const profile = path.join(dataDir, 'qa-memory-viewer');
        const viewer = spawn(path.join('node_modules','electron','dist',process.platform === 'win32' ? 'electron.exe' : 'electron'),
          ['test/fixtures/owner-rule-views.cjs'], { windowsHide:true, env:{ ...process.env,
            HEXIGRID_RULE_FIXTURE_ORIGIN:origin, HEXIGRID_RULE_FIXTURE_COOKIES:JSON.stringify([...cookies]),
            HEXIGRID_RULE_FIXTURE_PROFILE:profile, HEXIGRID_RULE_FIXTURE_AGENT:agent.id,
            HEXIGRID_RULE_FIXTURE_PREVIOUS:originalFact.text, HEXIGRID_RULE_FIXTURE_UPDATED:correctedText,
            HEXIGRID_RULE_FIXTURE_MEMORY:memoryId, HEXIGRID_RULE_FIXTURE_SKILL:skillId,
            HEXIGRID_RULE_FIXTURE_SKILL_NAME:written.body.skill.name, HEXIGRID_RULE_FIXTURE_PROCEDURE:revisedProcedure } });
        t.diagnostic(`Isolated Chromium memory viewer PID ${viewer.pid}`);
        let log = '';
        for (const stream of [viewer.stdout, viewer.stderr]) stream.setEncoding('utf8').on('data', chunk => { log += chunk; });
        const [code] = await waitEvent(viewer, 'close');
        assert.equal(code, 0, log);
        t.diagnostic(log.trim());
      });
    } else {
      assert.equal((await correctFact(originalFact.revision, correctedText)).status, 200);
    }
    const staleFact = await correctFact(originalFact.revision, 'Stale fact overwrite.');
    assert.equal(staleFact.status, 400, JSON.stringify(staleFact.body));
    assert.match(staleFact.body.error, /memory revision conflict/i);
    const reviseSkill = (procedure) => request(`${agentPath}/skills/${skillId}/revise`, 'POST', {
      expectedRevision:written.body.skill.revision, changes:{ procedure }, why:'Use the revised synthetic count.', approved:true
    });
    if (!mountedMemory) assert.equal((await reviseSkill(revisedProcedure)).status, 200);
    const staleSkill = await reviseSkill('Stale skill overwrite.');
    assert.equal(staleSkill.status, 409, JSON.stringify(staleSkill.body));
    let revisionEvents = '';
    while (!revisionEvents.includes('event: agent-memory-changed') || !revisionEvents.includes('event: agent-skills-changed')) {
      const { value, done } = await updates.read();
      assert.equal(done, false, 'both owner writes publish an invalidation');
      revisionEvents += value || '';
    }
    assert.ok(!revisionEvents.includes(correctedText) && !revisionEvents.includes(revisedProcedure));
    const ownerFact = (await request(`${agentPath}/memory-facts?depth=0`)).body.facts.find(fact => fact.id === memoryId);
    const ownerSkill = (await request(`${agentPath}/skills`)).body.skills.find(item => item.id === skillId);
    const signedFact = (await call('neural-map.memory.list', {})).body.result.facts.find(fact => fact.id === memoryId);
    const signedSkill = (await call('skills.read', { agentId:agent.id, skillId })).body.result;
    for (const fact of [ownerFact, signedFact]) {
      assert.equal(fact.text, correctedText);
      assert.equal(fact.revision, originalFact.revision + 1);
      assert.equal(fact.contextScope.projectId, 'garden');
    }
    for (const record of [ownerSkill, signedSkill]) {
      assert.equal(record.procedure, revisedProcedure);
      assert.equal(record.revision, written.body.skill.revision + 1);
    }
    const restrict = values => request(grantPath, 'PATCH', { capabilities:values, selfManagementEnabled:false, approved:true });
    assert.equal((await restrict(capabilities.filter(value => value !== 'memory-read' && value !== 'workbench-read'))).status, 200);
    for (const denied of [await call('neural-map.memory.list', {}), await call('neural-map.search', { query:'apple' }),
      await call('memory.search', { query:'apple' }), await call('skills.read', { agentId:agent.id, skillId })]) {
      assert.equal(denied.status, 403);
      assert.equal(denied.body.result, undefined);
    }
    assert.equal((await request(factPath)).body.memory.text, correctedText);
    assert.equal((await request(`${agentPath}/skills`)).body.skills.find(item => item.id === skillId).procedure, revisedProcedure);
    assert.equal((await restrict(capabilities)).status, 200);
  } finally { clearTimeout(contextTimer); contextAbort.abort(); }

  const revoke = await request(`/api/agents/${agent.id}/permissions`, 'PATCH', { capabilities:capabilities.filter(value => value !== 'memory-write'), selfManagementEnabled:false, approved:true });
  assert.equal(revoke.status, 200, JSON.stringify(revoke.body));
  assert.equal((await request('/agent-link/v1/workbench/neural-map.memory.create', 'GET', undefined, token)).status, 404);
  assert.equal((await call('neural-map.memory.create', { type:'MEMORY', text:'This write should be rejected.' })).status, 403);

  // Exercise the same workbench through an actual local room turn with a
  // deterministic loopback model; no provider account or real agent is used.
  const localType = { id:'CUSTOM_ABCDEF0123456789ABCDEF0123456789', label:'Local insights', color:'#d07542' };
  const modelReports = [];
  let taskMode = false, handoffMode = false, handoffCalls = 0, localAgentId = '';
  modelHost = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const prompt = JSON.parse(raw).messages.map(message => message.content).join('\n');
    const resultMarker = prompt.lastIndexOf('[HexiGrid workspace action result.');
    const results = resultMarker < 0 ? '' : prompt.slice(resultMarker);
    let content;
    if (handoffMode) {
      handoffCalls++;
      content = handoffCalls === 1 ? `${updatedAgentName}, can you check the synthetic result?`
        : handoffCalls === 2 ? `${updatedAgentName}, can you check the revised result?`
          : 'The paired agent’s finding is verified.';
    }
    else if (taskMode && results.includes('QA local task by Codex')) content = 'The task is saved.';
    else if (taskMode) content = '[HEXIGRID_WORKSPACE] ' + JSON.stringify({ action:'hexigrid', tool:'tasks.create', input:{ task:{ agentId:localAgentId, name:'QA local task by Codex', prompt:'Check the synthetic greenhouse.' } } });
    else if (results.includes('"committed":true')) content = 'The map memory is saved.';
    else if (results.includes(localType.id)) content = '[HEXIGRID_WORKSPACE] ' + JSON.stringify({ action:'hexigrid', tool:'neural-map.memory.create',
      input:{ type:localType.id, text:'The local test greenhouse has a blue door.', requestId:'local-map-e2e-001' } });
    else if (results.includes('"builtinTypes"')) content = '[HEXIGRID_WORKSPACE] ' + JSON.stringify({ action:'hexigrid', tool:'neural-map.types.update',
      input:{ revision:removed.body.result.revision, types:[...removed.body.result.types, localType] } });
    else content = '[HEXIGRID_WORKSPACE] ' + JSON.stringify({ action:'hexigrid', tool:'neural-map.types.read', input:{} });
    modelReports.push({ result:results.slice(0, 1500), response:content });
    res.writeHead(200, { 'content-type':'application/json' });
    res.end(JSON.stringify({ choices:[{ message:{ content } }] }));
  });
  await new Promise((resolve, reject) => { modelHost.once('error', reject); modelHost.listen(0, '127.0.0.1', resolve); });
  t.diagnostic(`Deterministic local model listener port ${modelHost.address().port}, test PID ${process.pid}.`);
  const provider = await request('/api/providers', 'POST', { name:'QA map model by Codex',
    baseUrl:`http://127.0.0.1:${modelHost.address().port}/v1`, models:'map-worker' });
  assert.equal(provider.status, 201, JSON.stringify(provider.body));
  const local = await request('/api/agents', 'POST', { name:'QA local map worker by Codex', transport:'local-opencode',
    model:`provider:${provider.body.provider.id}:map-worker`, learnFromConversations:false });
  assert.equal(local.status, 201, JSON.stringify(local.body));
  const localAgent = local.body.agent;
  localAgentId = localAgent.id;
  const grants = ['workbench-read', 'workbench-settings', 'workbench-tasks', 'memory-read', 'memory-write'];
  const grant = await request(`/api/agents/${localAgent.id}/permissions`, 'PATCH', { capabilities:grants, selfManagementEnabled:false, approved:true });
  assert.equal(grant.status, 200, JSON.stringify(grant.body));
  const room = await request('/api/rooms', 'POST', { name:'QA local map by Codex', agentIds:[localAgent.id] });
  assert.equal(room.status, 201, JSON.stringify(room.body));
  assert.equal((await request(`/api/rooms/${room.body.room.id}/work-mode`, 'PATCH', { mode:'build', expectedMode:'converse' })).status, 200);
  const turn = await request(`/api/rooms/${room.body.room.id}/turns`, 'POST', {
    content:'Create a map type and a memory for the greenhouse.', requestId:'qa-local-map-turn', agentIds:[localAgent.id] });
  assert.ok([200, 202].includes(turn.status), JSON.stringify(turn.body));
  const until = Date.now() + 12_000;
  let completed = false;
  let latestMessages = [];
  while (Date.now() < until) {
    const rooms = await request('/api/rooms');
    const messages = rooms.body.rooms.find(item => item.id === room.body.room.id)?.messages || [];
    latestMessages = messages;
    if (messages.some(message => message.content === 'The map memory is saved.')) { completed = true; break; }
    await new Promise(resolve => setTimeout(resolve, 75));
  }
  assert.equal(completed, true, 'the deterministic local agent completed its map actions: ' + JSON.stringify({ messages:latestMessages, modelReports }));
  const localMemories = await request(`/api/agents/${localAgent.id}/memory-facts`);
  assert.ok(localMemories.body.facts.some(fact => fact.metadata?.neuralMapType === localType.id && fact.text.includes('blue door')));
  const group = await request('/api/rooms', 'POST', { name:'QA group membership by Codex', agentIds:[localAgent.id, agent.id] });
  assert.equal(group.status, 201, JSON.stringify(group.body));
  const groupId = group.body.room.id;
  const targeted = await request(`/api/rooms/${groupId}/turns`, 'POST', {
    content:'Only the local agent should answer this check.', requestId:'qa-targeted-group-turn', agentIds:[localAgent.id] });
  assert.equal(targeted.status, 202, JSON.stringify(targeted.body));
  assert.deepEqual(targeted.body.room.agentIds, [localAgent.id, agent.id], 'both group members remain after selecting one responder');
  assert.deepEqual(targeted.body.room.replyChain.agentIds, [localAgent.id]);
  const groupDeadline = Date.now() + 12_000;
  let groupFinished = false;
  while (Date.now() < groupDeadline) {
    const rooms = await request('/api/rooms');
    const currentGroup = rooms.body.rooms.find(item => item.id === groupId);
    if (currentGroup?.replyChain?.status === 'completed') {
      assert.deepEqual(currentGroup.agentIds, [localAgent.id, agent.id]);
      groupFinished = true;
      break;
    }
    await new Promise(resolve => setTimeout(resolve, 75));
  }
  assert.equal(groupFinished, true, 'the selected agent finished without changing membership');
  let mountedMapType;
  if (process.env.HEXIGRID_NATIVE_MAP_TYPE_TEST === '1') {
    await t.test('desktop map types refresh open views and reject a stale owner draft', async t => {
      const events = new AbortController();
      const response = await fetch(origin + '/api/rooms/events', { signal:events.signal,
        headers:{ cookie:[...cookies].map(([key,value]) => `${key}=${value}`).join('; ') } });
      assert.equal(response.status,200);
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      await reader.read();
      try {
        const viewer = spawn(path.join('node_modules','electron','dist',process.platform === 'win32' ? 'electron.exe' : 'electron'),
          ['test/fixtures/owner-rule-views.cjs'], { windowsHide:true, env:{ ...process.env,
            HEXIGRID_RULE_FIXTURE_ORIGIN:origin, HEXIGRID_RULE_FIXTURE_COOKIES:JSON.stringify([...cookies]),
            HEXIGRID_RULE_FIXTURE_PROFILE:path.join(dataDir,'qa-map-type-viewer'), HEXIGRID_MAP_TYPE_FIXTURE:'1' } });
        t.diagnostic(`Isolated Chromium map type viewer PID ${viewer.pid}`);
        let log = '';
        for (const stream of [viewer.stdout,viewer.stderr]) stream.setEncoding('utf8').on('data',chunk => { log += chunk; });
        const [code] = await waitEvent(viewer,'close');
        assert.equal(code,0,log);
        t.diagnostic(log.trim());

        let invalidations = '';
        const deadline = setTimeout(() => events.abort(),5000);
        try {
          while ((invalidations.match(/event: workspace-context-changed/g) || []).length < 2) {
            const { value,done } = await reader.read();
            assert.equal(done,false,'expected notifications from both mounted saves');
            invalidations += value || '';
          }
        } finally { clearTimeout(deadline); }
        assert.doesNotMatch(invalidations,/QA Map notes|QA Map evidence|#3267ab|#386164|CUSTOM_/);
      } finally { events.abort(); }

      const ownerTypes = (await request('/api/agents?includeLinks=1')).body.workspaceContext.neuralMapTypes;
      mountedMapType = ownerTypes.types.find(type => type.label === 'QA Map evidence by Codex');
      assert.equal(mountedMapType?.color,'#386164');
      assert.equal(ownerTypes.types.some(type => type.label === 'QA stale map draft by Codex'),false);
      const allowed = await call('neural-map.types.read',{});
      assert.equal(allowed.status,200,JSON.stringify(allowed.body));
      assert.deepEqual({ revision:allowed.body.result.revision,types:allowed.body.result.types },ownerTypes);

      const grantPath = `/api/agents/${agent.id}/permissions`;
      const effective = capabilities.filter(value => value !== 'memory-write');
      const setGrants = values => request(grantPath,'PATCH',{ capabilities:values,selfManagementEnabled:false,approved:true });
      assert.equal((await setGrants(effective.filter(value => value !== 'workbench-read'))).status,200);
      try {
        const denied = await call('neural-map.types.read',{});
        assert.equal(denied.status,403);
        assert.equal(denied.body.result,undefined);
      } finally { assert.equal((await setGrants(effective)).status,200); }
    });
  }
  handoffMode = true;
  const mixed = await request('/api/rooms', 'POST', { name:'QA mixed handoff by Codex', agentIds:[localAgent.id, agent.id] });
  assert.equal(mixed.status, 201, JSON.stringify(mixed.body));
  const mixedId = mixed.body.room.id;
  assert.equal((await request(`/api/rooms/${mixedId}/work-mode`, 'PATCH', { mode:'build', expectedMode:'converse' })).status, 200);
  const mixedTurn = await request(`/api/rooms/${mixedId}/turns`, 'POST', {
    content:'Please check the synthetic result together.', requestId:'qa-mixed-handoff', agentIds:[localAgent.id] });
  assert.equal(mixedTurn.status, 202, JSON.stringify(mixedTurn.body));
  let pendingHandoff;
  const handoffDeadline = Date.now() + 12_000;
  while (Date.now() < handoffDeadline) {
    const rooms = await request('/api/rooms');
    const messages = rooms.body.rooms.find(item => item.id === mixedId)?.messages || [];
    const source = messages.find(item => item.messageType === 'agent-handoff' && item.handoffToAgentId === agent.id);
    pendingHandoff = messages.find(item => item.linkedTurn?.ownerMessageId === source?.id && item.linkedTurn?.status === 'queued');
    if (pendingHandoff) break;
    await new Promise(resolve => setTimeout(resolve, 75));
  }
  assert.ok(pendingHandoff, 'local handoff is queued for the paired agent');
  const oldPid = child.pid;
  const exited = new Promise(resolve => child.once('exit', resolve));
  child.kill();
  await exited;
  child = startServer();
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-2000); });
  t.diagnostic(`Restarted disposable server: PID ${oldPid} exited; new PID ${child.pid}, port ${port}.`);
  const restartDeadline = Date.now() + 15_000;
  let restarted = false;
  while (Date.now() < restartDeadline) {
    if (child.exitCode !== null || child.signalCode !== null) throw Error('QA server exited after restart: ' + stderr);
    try { if ((await fetch(origin)).ok) { restarted = true; break; } } catch { /* starting */ }
    await new Promise(resolve => setTimeout(resolve, 75));
  }
  assert.equal(restarted, true, 'the isolated server restarted');
  cookies.clear();
  const relogin = await request('/api/auth/login', 'POST', { password:'public-disposable-QA-fixture-only' });
  assert.equal(relogin.status, 200, JSON.stringify(relogin.body));
  if (mountedMapType) {
    const persistedTypes = await call('neural-map.types.read',{});
    assert.equal(persistedTypes.status,200);
    assert.deepEqual(persistedTypes.body.result.types.find(type => type.id === mountedMapType.id),mountedMapType);
    const { revision,types } = persistedTypes.body.result;
    assert.deepEqual((await request('/api/agents?includeLinks=1')).body.workspaceContext.neuralMapTypes,{ revision,types });
  }
  const persistedMemory = await call('neural-map.memory.list', {});
  assert.equal(persistedMemory.status, 200);
  assert.equal(persistedMemory.body.result.facts.find(fact => fact.id === result.body.result.memoryId).text, correctedText);
  const persistedSkill = await call('skills.read', { agentId:agent.id, skillId:revisedSkillId });
  assert.equal((await call('agents.read', { agentId:agent.id })).body.result.rules, rule);
  if (mountedGoal) assert.deepEqual((await call('goal.read', {})).body.result, { title: mountedGoal, status: 'active' });
  assert.equal(persistedSkill.status, 200);
  assert.equal(persistedSkill.body.result.procedure, revisedProcedure);
  const signedReply = await request('/agent-link/v1/rooms/reply', 'POST', { roomId:mixedId,
    eventId:pendingHandoff.linkedTurn.eventId, text:'QA local map worker by Codex, can you verify my finding?' }, token);
  assert.equal(signedReply.status, 201, JSON.stringify(signedReply.body));
  let secondPending;
  while (Date.now() < handoffDeadline) {
    const rooms = await request('/api/rooms');
    const messages = rooms.body.rooms.find(item => item.id === mixedId)?.messages || [];
    const source = messages.find(item => item.messageType === 'agent-handoff' && item.content?.includes('revised result'));
    secondPending = messages.find(item => item.linkedTurn?.ownerMessageId === source?.id && item.linkedTurn?.status === 'queued');
    if (secondPending) break;
    await new Promise(resolve => setTimeout(resolve, 75));
  }
  assert.ok(secondPending, 'the local agent can ask the paired agent another distinct question');
  const secondReply = await request('/agent-link/v1/rooms/reply', 'POST', { roomId:mixedId,
    eventId:secondPending.linkedTurn.eventId, text:'QA local map worker by Codex, can you confirm the revised finding?' }, token);
  assert.equal(secondReply.status, 201, JSON.stringify(secondReply.body));
  let mixedFinished = false;
  while (Date.now() < handoffDeadline) {
    const rooms = await request('/api/rooms');
    const messages = rooms.body.rooms.find(item => item.id === mixedId)?.messages || [];
    if (messages.some(item => item.agentId === localAgent.id && item.content === 'The paired agent’s finding is verified.')) { mixedFinished = true; break; }
    await new Promise(resolve => setTimeout(resolve, 75));
  }
  assert.equal(mixedFinished, true, 'the signed paired agent handoff woke the original local participant');
  handoffMode = false;
  taskMode = true;
  assert.equal((await request('/api/settings', 'PATCH', { workMode:'build', approvalPolicy:'full' })).status, 200);
  const taskRoom = await request('/api/rooms', 'POST', { name:'QA local task by Codex', agentIds:[localAgent.id] });
  assert.equal(taskRoom.status, 201, JSON.stringify(taskRoom.body));
  assert.equal((await request(`/api/rooms/${taskRoom.body.room.id}/work-mode`, 'PATCH', { mode:'build', expectedMode:'converse' })).status, 200);
  const taskStreamAbort = new AbortController();
  const taskStream = await fetch(origin + '/api/rooms/events', { headers: { cookie: [...cookies].map(([key,value]) => `${key}=${value}`).join('; ') }, signal: taskStreamAbort.signal });
  assert.equal(taskStream.status, 200);
  const taskReader = taskStream.body.pipeThrough(new TextDecoderStream()).getReader();
  await taskReader.read();
  const taskTurn = await request(`/api/rooms/${taskRoom.body.room.id}/turns`, 'POST', {
    content:'Create a task to check the greenhouse.', requestId:'qa-local-task-turn', agentIds:[localAgent.id] });
  assert.ok([200, 202].includes(taskTurn.status), JSON.stringify(taskTurn.body));
  const taskUntil = Date.now() + 12_000;
  let taskCompleted = false;
  while (Date.now() < taskUntil) {
    const rooms = await request('/api/rooms');
    if (rooms.body.rooms.find(item => item.id === taskRoom.body.room.id)?.messages.some(message => message.content === 'The task is saved.')) { taskCompleted = true; break; }
    await new Promise(resolve => setTimeout(resolve, 75));
  }
  assert.equal(taskCompleted, true, JSON.stringify(modelReports));
  let taskEvent = '';
  const taskStreamTimeout = setTimeout(() => taskStreamAbort.abort(), 5000);
  try { while (!taskEvent.includes('event: room-assignments-changed')) taskEvent += (await taskReader.read()).value || ''; }
  finally { clearTimeout(taskStreamTimeout); taskStreamAbort.abort(); }
  assert.doesNotMatch(taskEvent, /synthetic greenhouse/);
  const tasks = await request('/api/tasks');
  assert.ok(tasks.body.tasks.some(task => task.name === 'QA local task by Codex' && task.agentId === localAgent.id && task.status === 'paused'));

  const roomGrant = capabilities.filter(value => value !== 'memory-write').concat('workbench-rooms');
  assert.equal((await request(`/api/agents/${agent.id}/permissions`, 'PATCH', {
    capabilities:roomGrant, selfManagementEnabled:false, approved:true
  })).status, 200);
  assert.equal((await request('/api/settings', 'PATCH', { approvalPolicy:'ask' })).status, 200);
  const submit = body => request('/agent-link/v1/workbench', 'POST', body, token);
  const action = (name, roomId = mixedId) => ({ tool:'rooms.create', input:{ name }, roomId, requestId:crypto.randomUUID() });
  const decide = (approval, decision) => request(`/api/rooms/${mixedId}/approvals/${approval}`, 'POST', { decision });
  const waitForOutcome = async (requestId, outcome) => {
    for (let attempt = 0; attempt < 80; attempt++) {
      const { body } = await request('/agent-link/v1/events', 'GET', undefined, token);
      const event = body.events.find(event => event.type === 'workbench-approval' &&
        event.metadata.requestId === requestId && event.metadata.status === outcome);
      if (event) return event;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.fail(`HexiGrid did not publish the ${outcome} result after review`);
  };
  const once = action('QA signed approved room by Codex');
  const noChat = await submit({ tool:once.tool, input:once.input, approved:true });
  assert.equal(noChat.status, 400);
  assert.equal(noChat.body.code, 'CHAT_CONTEXT_REQUIRED');
  const standalone = await submit({ tool:once.tool, input:once.input, scope:'workspace' });
  assert.equal(standalone.status, 409);
  assert.equal(standalone.body.policy.workMode, null);
  assert.equal((await submit({ ...once, roomId:taskRoom.body.room.id })).status, 403, 'a non-member cannot post approval cards');
  const requested = await submit(once);
  assert.equal(requested.status, 202, JSON.stringify(requested.body));
  const approval = requested.body.request.id;
  assert.equal((await submit(once)).body.request.id, approval, 'a retry does not create another card');
  assert.equal((await submit({ ...once, input:{ name:'different action' } })).status, 409);
  const roomsBefore = (await request('/api/rooms')).body.rooms;
  assert.equal(roomsBefore.find(room => room.id === mixedId).messages.filter(message => message.chatApproval?.id === approval).length, 1);
  assert.equal(roomsBefore.some(room => room.name === once.input.name), false);
  assert.deepEqual((await request(`/api/rooms/${mixedId}/approvals/${approval}`)).body.input, once.input);
  assert.equal((await request(`/api/rooms/${taskRoom.body.room.id}/approvals/${approval}`)).status, 404);
  assert.equal((await decide(approval, 'once')).status, 200);
  const finished = await waitForOutcome(once.requestId, 'completed');
  assert.equal(Object.hasOwn(finished.metadata, 'input'), false);
  const created = (await request('/api/rooms')).body.rooms.filter(room => room.name === once.input.name);
  assert.equal(created.length, 1, 'the host creates the room before the agent retries');
  const deliveries = await Promise.all([submit(once), submit(once)]);
  assert.ok(deliveries.every(reply => reply.body.result?.id === created[0].id), JSON.stringify(deliveries));
  const replay = await submit(once);
  assert.equal(replay.status, 200);
  assert.equal(replay.body.request.status, 'completed');
  assert.equal(replay.body.result.name, once.input.name);
  assert.equal((await request('/api/rooms')).body.rooms.filter(room => room.name === once.input.name).length, 1);
  const trail = (await request('/api/agent-action-records')).body.receipts.filter(receipt => receipt.roomId === mixedId && receipt.agentId === agent.id);
  assert.ok(trail.some(receipt => receipt.action === 'workbench:chat-approval' && receipt.status === 'allowed-once'));
  assert.equal(trail.filter(receipt => receipt.action === 'workbench:rooms.create' && receipt.status === 'completed').length, 1);

  const failed = action('QA unavailable member by Codex');
  failed.input.agentIds = ['unavailable-profile-fixture'];
  const failedApproval = (await submit(failed)).body.request.id;
  assert.equal((await decide(failedApproval, 'once')).status, 200);
  await waitForOutcome(failed.requestId, 'failed');
  assert.equal((await submit(failed)).status, 409);
  assert.equal((await submit(failed)).body.request.status, 'failed');
  const afterFailure = (await request('/api/rooms')).body.rooms;
  assert.equal(afterFailure.some(room => room.name === failed.input.name), false);
  assert.equal(afterFailure.find(room => room.id === mixedId).messages.find(message =>
    message.chatApproval?.id === failedApproval).chatApproval.status, 'failed');
  const failureReceipts = (await request('/api/agent-action-records')).body.receipts.filter(receipt =>
    receipt.roomId === mixedId && receipt.agentId === agent.id && receipt.action === 'workbench:rooms.create' && receipt.status === 'failed');
  assert.equal(failureReceipts.length, 1);
  assert.doesNotMatch(JSON.stringify(failureReceipts), /unavailable-profile-fixture|QA unavailable member/);

  const reusable = { tool:'goal.read', input:{}, roomId:mixedId, requestId:crypto.randomUUID() };
  const standing = (await submit(reusable)).body.request.id;
  assert.equal((await decide(standing, 'chat')).status, 200);
  await waitForOutcome(reusable.requestId, 'completed');
  assert.equal((await submit(reusable)).status, 200);
  assert.equal((await submit({ ...reusable, requestId:crypto.randomUUID() })).status, 200);
  const otherRoom = (await request('/api/rooms', 'POST', { name:'QA second signed approval room by Codex', agentIds:[agent.id] })).body.room.id;
  assert.equal((await request(`/api/rooms/${otherRoom}/work-mode`, 'PATCH', { mode:'build', expectedMode:'converse' })).status, 200);
  assert.equal((await submit({ ...reusable, roomId:otherRoom })).status, 409, 'a request ID cannot be transferred even between joined rooms');
  const other = await submit({ ...reusable, roomId:otherRoom, requestId:crypto.randomUUID() });
  assert.equal(other.status, 202, 'a standing approval cannot cross rooms');
  assert.equal((await decide(standing, 'revoke')).status, 200);
  assert.equal((await submit({ ...reusable, requestId:crypto.randomUUID() })).status, 403);

  const denied = action('QA declined signed room by Codex');
  const decline = (await submit(denied)).body.request.id;
  assert.equal((await decide(decline, 'deny')).status, 200);
  assert.equal((await submit(denied)).status, 403);
  assert.equal((await submit({ ...denied, requestId:crypto.randomUUID() })).status, 403, 'the same declined action cannot create a second card');

  const revoked = action('QA revoked signed room by Codex');
  const revocation = (await submit(revoked)).body.request.id;
  const modeRoute = `/api/rooms/${mixedId}/work-mode`;
  assert.equal((await request(modeRoute, 'PATCH', { mode:'research', expectedMode:'build' })).status, 200);
  assert.equal((await decide(revocation, 'once')).status, 403);
  const deniedInChat = await submit(revoked);
  assert.equal(deniedInChat.status, 403, 'an approval cannot bypass the current work mode');
  assert.equal(deniedInChat.body.policy.workMode, 'research');
  assert.equal(deniedInChat.body.modeScope, 'chat');
  assert.equal((await request(modeRoute, 'PATCH', { mode:'build', expectedMode:'research' })).status, 200);
  assert.equal((await request(`/api/agents/${agent.id}/permissions`, 'PATCH', {
    capabilities:roomGrant.filter(grant => grant !== 'workbench-rooms'), selfManagementEnabled:false, approved:true
  })).status, 200);
  assert.equal((await submit(revoked)).status, 403, 'approval cannot substitute for a revoked profile grant');
  const finalRooms = (await request('/api/rooms')).body.rooms;
  assert.equal(finalRooms.some(room => room.name === revoked.input.name || room.name === denied.input.name), false);
  assert.equal(finalRooms.find(room => room.id === mixedId).messages.find(message => message.chatApproval?.id === revocation).chatApproval.status, 'revoked');
});
