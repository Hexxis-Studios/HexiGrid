import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { runInNewContext } from 'node:vm';
import { TailnetLink, isPrivateTailnetHost, isTailnetServeRequest, repairCandidate, privateServeMatches, probeFailure } from '../lib/tailnet-link.mjs';

test('private health check explains a real DNS failure without exposing the host or leaving a pending probe', async () => {
  const link = new TailnetLink({ port: 4318 });
  const error = await link.probeError('https://hexigrid-qa.invalid');
  assert.match(error, /MagicDNS/);
  assert.match(probeFailure({code:'ENOTFOUND'}, 'win32'), /Shift.*Use Tailscale DNS.*Check Tailscale.*MagicDNS/);
  assert.doesNotMatch(probeFailure({code:'EAI_AGAIN'}, 'linux'), /Windows|clock|Shift/);
  assert.doesNotMatch(error, /hexigrid-qa/);
  assert.equal(link.pending.size, 0);
});

test('agent-side verification only accepts a single private HTTPS listener targeting this engine', () => {
  const listener = 'penguin.example.ts.net:443';
  const target = 'http://127.0.0.1:4320';
  const root = { Proxy: target + '/' };
  const config = { TCP: {443:{ HTTPS:true }}, Web: {[listener]: { Handlers: {'/':root} }} };
  const check = value => privateServeMatches(value, listener, 443, target);
  assert.equal(check(config), true);
  assert.equal(check({...config,AllowFunnel:{[listener]:true}}), false);
  assert.equal(check({...config,TCP:{}}), false);
  assert.equal(check({...config,TCP:{443:{HTTPS:true,TCPForward:'localhost:4320'}}}), false);
  assert.equal(check({...config,Web:{...config.Web,'another.example.ts.net:443':config.Web[listener]}}), false);
  assert.equal(privateServeMatches(config, listener, 443, 'http://127.0.0.1:4318'), false);
  root.Text = 'different handler';
  assert.equal(check(config), false);
  delete root.Text;
  config.Web[listener].Handlers['/other'] = root;
  assert.equal(check(config), false);
});

test('desktop repair distinguishes a legacy port from a previously managed route', () => {
  const listener = 'pc.example.ts.net:443';
  const root = { Proxy: 'http://127.0.0.1:4318/' };
  const serve = { TCP: {443: { HTTPS: true }}, Web: { [listener]: { Handlers: { '/': root } } } };
  const check = saved => repairCandidate({ serve, listener, httpsPort: 443, target: 'http://127.0.0.1:4320', saved });
  assert.equal(check().owned, false);
  root.Proxy = 'http://127.0.0.1:49316';
  assert.equal(check(), null);
  const saved = { listener, target: root.Proxy };
  assert.equal(check({ ...saved, listener: 'other.example.ts.net:443' }), null);
  assert.equal(check(saved).owned, true);
  serve.AllowFunnel = { [listener]: true };
  assert.equal(check(saved), null);
  delete serve.AllowFunnel;
  serve.Web[listener].Handlers['/app'] = root;
  assert.equal(check(saved), null);
  delete serve.Web[listener].Handlers['/app'];
  serve.TCP[443] = { TCPForward: root.Proxy };
  assert.equal(check(saved), null);
});

test('private tailnet host detection accepts only ts.net names', () => {
  assert.equal(isPrivateTailnetHost('morgan.example.ts.net'), true);
  assert.equal(isPrivateTailnetHost('morgan.example.ts.net:443'), true);
  assert.equal(isPrivateTailnetHost('127.0.0.1:4318'), false);
  assert.equal(isPrivateTailnetHost('example.com'), false);
});

test('Tailnet Serve requests must be proxied locally and use a private tailnet host', () => {
  assert.equal(isTailnetServeRequest({ socket: { remoteAddress: '127.0.0.1' }, headers: { host: 'morgan.tail.test.ts.net:443' } }), true);
  assert.equal(isTailnetServeRequest({ socket: { remoteAddress: '::ffff:127.0.0.1' }, headers: { host: 'morgan.tail.test.ts.net' } }), true);
  assert.equal(isTailnetServeRequest({ socket: { remoteAddress: '192.168.1.20' }, headers: { host: 'morgan.tail.test.ts.net' } }), false);
  assert.equal(isTailnetServeRequest({ socket: { remoteAddress: '127.0.0.1' }, headers: { host: 'example.com' } }), false);
});

test('tailnet adapter starts and stops only its loopback Serve mapping', async () => {
  const target = 'http://127.0.0.1:44786';
  const defaultListener = 'morgan.tail.test.ts.net:443';
  const qaListener = 'morgan.tail.test.ts.net:8443';
  const original = { Handlers: { '/': { Proxy: 'http://127.0.0.1:4318' } } };
  const serve = { Web: { [defaultListener]: original }, TCP: { 443: { HTTPS: true } } };
  const calls = [];
  const runner = async (_command, args) => {
    calls.push(args);
    if (args[0] === 'version') return '1.90.0';
    if (args[0] === 'status') return JSON.stringify({ BackendState: 'Running', Self: { Online: true, DNSName: 'morgan.tail.test.ts.net.' } });
    if (args[0] === 'serve' && args[1] === 'status') return JSON.stringify(serve);
    if (args.join(' ') === `serve --bg --yes --https=8443 ${target}`) {
      serve.Web[qaListener] = { Handlers: { '/': { Proxy: target } } };
      return '';
    }
    if (args.join(' ') === 'serve --https=8443 off') {
      delete serve.Web[qaListener];
      return '';
    }
    throw new Error(`Unexpected call: ${args.join(' ')}`);
  };
  const link = new TailnetLink({ port: 44786, httpsPort: 8443, candidates: ['tailscale-test'], runner });
  const main = new TailnetLink({ port: 4318, candidates: ['tailscale-test'], runner });
  assert.equal((await link.inspect()).running, false);
  assert.equal((await link.start()).url, 'https://morgan.tail.test.ts.net:8443');
  assert.equal((await main.inspect()).conflict, false);
  assert.equal((await link.stop()).running, false);
  assert.equal((await main.inspect()).running, true);
  assert.deepEqual(serve.Web, { [defaultListener]: original });
  assert.ok(!calls.some(args => args.includes('reset')));
});

test('tailnet adapter refuses to overwrite another Serve target', async () => {
  const runner = async (_command, args) => {
    if (args[0] === 'version') return '1.90.0';
    if (args[0] === 'status') return JSON.stringify({ BackendState: 'Running', Self: { Online: true, DNSName: 'morgan.tail.test.ts.net.' } });
    if (args[0] === 'serve' && args[1] === 'status') return JSON.stringify({ Web: { 'morgan.tail.test.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:9999' } } } } });
    throw new Error('The conflicting configuration must not be changed.');
  };
  const link = new TailnetLink({ port: 4318, candidates: ['tailscale-test'], runner });
  await assert.rejects(() => link.start(), /different configuration/);
});

test('Linux rechecks a private Serve route after local verification and rejects stale routes or another engine',
  { skip: process.platform !== 'linux' }, async t => {
  const host = 'penguin.example.ts.net';
  let link, changeRoute = false, reads = 0;
  const other = new TailnetLink({ port: 4318 });
  let wrongEngine = false;
  const server = createServer((req, res) => {
    if (req.url !== '/agent-link/v1/health') return res.writeHead(404).end();
    res.end(JSON.stringify((wrongEngine ? other : link).health(req)));
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  t.diagnostic(`Linux nonce test PID ${process.pid} port ${port}`);
  const runner = async (_command, args) => {
    if (args[0] === 'version') return '1.106.4';
    if (args[0] === 'status') return JSON.stringify({ BackendState: 'Running', Self: { Online: true, DNSName: host } });
    assert.deepEqual(args, ['serve', 'status', '--json']);
    const target = ++reads === 2 && changeRoute ? other.target : link.target;
    return JSON.stringify({ TCP: {443:{HTTPS:true}}, Web: { [host + ':443']: { Handlers: { '/': { Proxy: target } } } } });
  };
  link = new TailnetLink({ port, verify: true, candidates: ['tailscale-test'], runner });
  // Exercise real DNS failure without contacting a tailnet. Leave the local HTTP probe intact.
  const probe = link.probeError.bind(link);
  link.probeError = (url, diagnostic) => probe(url === 'https://' + host ? 'https://hexigrid-qa.invalid' : url, diagnostic);
  const pending = await link.inspect();
  assert.equal(pending.agentCheckRequired, true, pending.error);
  assert.equal(pending.running, false);
  assert.equal(reads, 2);
  changeRoute = true;
  reads = 0;
  const changed = await link.inspect();
  assert.equal(changed.agentCheckRequired, undefined);
  assert.match(changed.error, /route changed/);
  wrongEngine = true;
  reads = 0;
  const wrong = await link.inspect();
  assert.equal(wrong.agentCheckRequired, undefined);
  assert.match(wrong.error, /local address/);
  assert.equal(link.pending.size, 0);
});

test('service access denied is reported separately from sign-in with platform-specific help', async () => {
  const link = new TailnetLink({ port: 4318, candidates: ['tailscale-test'], runner: async (_command, args) => {
    if (args[0] === 'version') return '1.106.4';
    throw new Error('Access is denied');
  } });
  const status = await link.inspect();
  assert.equal(status.statusUnavailable, true);
  assert.equal(status.accessDenied, true);
  assert.match(status.error, /denied HexiGrid access/);
  if (process.platform === 'linux') {
    assert.match(status.error, /Linux administrator/);
    assert.doesNotMatch(status.error, /Windows/);
  }
  await assert.rejects(() => link.start(), /denied HexiGrid access/);
});

test('Serve status failures preserve the online state and block route changes', async () => {
  let output = 'No serve config';
  const link = new TailnetLink({ port: 4318, candidates: ['tailscale-test'], runner: async (_command, args) => {
    if (args[0] === 'version') return '1.106.4';
    if (args[0] === 'status') return '{"BackendState":"Running","Self":{"Online":true,"DNSName":"test.example.ts.net."}}';
    assert.deepEqual(args, ['serve', 'status', '--json']);
    return output;
  } });
  assert.equal((await link.inspect()).error, '');
  output = 'Unexpected output';
  const status = await link.inspect();
  assert.equal(status.online, true);
  assert.equal(status.statusUnavailable, true);
  await assert.rejects(() => link.start(), /Serve\) status/);
});

test('download is offered only when the CLI cannot be found', async () => {
  for (const code of ['ENOENT', 'EACCES']) {
    const link = new TailnetLink({ port: 4320, candidates: ['tailscale-test'],
      runner: async () => { throw Object.assign(new Error('could not start'), { code }); } });
    const status = await link.inspect();
    assert.equal(status.available, code !== 'ENOENT');
    assert.equal(status.statusUnavailable, code === 'EACCES');
  }
});

test('an unrelated or public handler on the same listener blocks setup', async () => {
  const listener = 'test.example.ts.net:443';
  for (const config of [
    { Web: { [listener]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:4320' }, '/other': { Proxy: 'http://127.0.0.1:8000' } } } } },
    { AllowFunnel: { [listener]: true } }
  ]) {
    const link = new TailnetLink({ port: 4320, candidates: ['tailscale-test'], runner: async (_command, args) => {
      if (args[0] === 'version') return '1.106.4';
      if (args[0] === 'status') return '{"BackendState":"Running","Self":{"DNSName":"test.example.ts.net."}}';
      assert.deepEqual(args, ['serve', 'status', '--json']);
      return JSON.stringify(config);
    } });
    assert.equal((await link.inspect()).running, false);
    await assert.rejects(() => link.start(), /different configuration/);
  }
});

const integrationsSource = readFileSync(new URL('../public/integrations.js', import.meta.url), 'utf8');
const tailnetControls = integrationsSource.slice(integrationsSource.indexOf('const tailnetAutoPreference'),
  integrationsSource.indexOf('function renderDesktopSpeakerState'));

test('opening Tailscale starts the ready private route once and respects a manual close', async () => {
  const privateUrl = 'https://test.example.ts.net';
  let reported = { available: true, online: true, url: privateUrl, running: false };
  const controls = new Map();
  const requests = [];
  const preferences = new Map();
  const state = { activeView: 'tailscale', network: {} };
  const ui = runInNewContext(`${tailnetControls}\n({ checkTailnetLink, changeTailnetLink, renderTailnetLink })`, {
    document: { querySelector(id) {
      if (!controls.has(id)) controls.set(id, { classList: { toggle() {} } });
      return controls.get(id);
    } },
    window: new EventTarget(), Event, state, isHostBrowser: () => true, isStandaloneBrowser: () => false,
    localStorage: { getItem: key => preferences.get(key), setItem: (key, value) => preferences.set(key, value), removeItem: key => preferences.delete(key) },
    api: async () => ({ tailnet: reported }),
    approvedRequest: async (url, options) => {
      requests.push([url, options.method, options.body]);
      reported = { ...reported, running: options.method === 'POST' };
      return { tailnet: reported };
    }
  });
  await ui.checkTailnetLink();
  await new Promise(resolve => setImmediate(resolve));
  ui.renderTailnetLink();
  assert.deepEqual(requests, [['/api/network/tailnet', 'POST', '{}']]);
  assert.equal(controls.get('#tailnetLinkBadge').textContent, 'Private HTTPS');
  await ui.changeTailnetLink(true);
  await ui.checkTailnetLink({ retry: true });
  assert.deepEqual(requests.map(([, method]) => method), ['POST', 'DELETE']);
  assert.equal(controls.get('#tailnetLinkToggle').textContent, 'Open private link');

  reported = { available: false };
  await ui.checkTailnetLink();
  assert.equal(controls.get('#ilanderInstallTailscale').hidden, false);
  assert.equal(controls.get('#tailnetLinkToggle').hidden, true);
  reported = { available: true, statusUnavailable: true, error: 'Tailscale denied access.' };
  await ui.checkTailnetLink();
  assert.equal(controls.get('#ilanderInstallTailscale').hidden, true);
  assert.equal(controls.get('#tailnetLinkStatus').textContent, 'Tailscale denied access.');
  reported = { online: true, url: privateUrl, conflict: true, repair: { owned: false, oldTarget: 'http://127.0.0.1:4318' } };
  preferences.clear();
  await ui.checkTailnetLink({ retry: true });
  assert.equal(controls.get('#tailnetLinkToggle').textContent, 'Repair private link');
  assert.equal(controls.get('#tailnetLinkToggle').hidden, false);
  assert.equal(requests.length, 2);
  reported = { online: true, url: privateUrl, unverified: true };
  await ui.checkTailnetLink({ retry: true });
  assert.equal(controls.get('#tailnetLinkBadge').textContent, 'Check required');
  assert.equal(controls.get('#ilanderContinueSync').hidden, true);
  reported = { ...reported, agentCheckRequired: true, error: 'Check from agent' };
  await ui.checkTailnetLink({ retry: true });
  assert.equal(controls.get('#tailnetLinkBadge').textContent, 'Agent check pending');
  assert.equal(controls.get('#tailnetLinkStatus').textContent, 'Check from agent');
  assert.equal(controls.get('#ilanderContinueSync').hidden, false);
  assert.equal(controls.get('#tailnetLinkToggle').textContent, 'Close private link');
  assert.equal(requests.length, 2);
  state.activeView = 'dashboard';
  reported = { online: true, url: privateUrl, conflict: true, repair: { owned: true, oldTarget: 'http://127.0.0.1:49316' } };
  await ui.checkTailnetLink({ retry: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, 3);
  assert.deepEqual(JSON.parse(requests[2][2]), { repairTarget: 'http://127.0.0.1:49316', repairUrl: privateUrl });
});
