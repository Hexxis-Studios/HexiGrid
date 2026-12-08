import test from 'node:test';
import assert from 'node:assert/strict';
import { TailnetLink, isPrivateTailnetHost, isTailnetServeRequest } from '../lib/tailnet-link.mjs';

test('private tailnet host detection accepts only ts.net names', () => {
  assert.equal(isPrivateTailnetHost('daymien.example.ts.net'), true);
  assert.equal(isPrivateTailnetHost('daymien.example.ts.net:443'), true);
  assert.equal(isPrivateTailnetHost('127.0.0.1:4318'), false);
  assert.equal(isPrivateTailnetHost('example.com'), false);
});

test('Tailnet Serve requests must be proxied locally and use a private tailnet host', () => {
  assert.equal(isTailnetServeRequest({ socket: { remoteAddress: '127.0.0.1' }, headers: { host: 'daymien.tail.test.ts.net:443' } }), true);
  assert.equal(isTailnetServeRequest({ socket: { remoteAddress: '::ffff:127.0.0.1' }, headers: { host: 'daymien.tail.test.ts.net' } }), true);
  assert.equal(isTailnetServeRequest({ socket: { remoteAddress: '192.168.1.20' }, headers: { host: 'daymien.tail.test.ts.net' } }), false);
  assert.equal(isTailnetServeRequest({ socket: { remoteAddress: '127.0.0.1' }, headers: { host: 'example.com' } }), false);
});

test('tailnet adapter starts and stops only its loopback Serve mapping', async () => {
  const target = 'http://127.0.0.1:44786';
  const defaultListener = 'daymien.tail.test.ts.net:443';
  const qaListener = 'daymien.tail.test.ts.net:8443';
  const original = { Handlers: { '/': { Proxy: 'http://127.0.0.1:4318' } } };
  const serve = { Web: { [defaultListener]: original }, TCP: { 443: { HTTPS: true } } };
  const calls = [];
  const runner = async (_command, args) => {
    calls.push(args);
    if (args[0] === 'version') return '1.90.0';
    if (args[0] === 'status') return JSON.stringify({ BackendState: 'Running', Self: { Online: true, DNSName: 'daymien.tail.test.ts.net.' } });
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
  assert.equal((await link.start()).url, 'https://daymien.tail.test.ts.net:8443');
  assert.equal((await main.inspect()).conflict, false);
  assert.equal((await link.stop()).running, false);
  assert.equal((await main.inspect()).running, true);
  assert.deepEqual(serve.Web, { [defaultListener]: original });
  assert.ok(!calls.some(args => args.includes('reset')));
});

test('tailnet adapter refuses to overwrite another Serve target', async () => {
  const runner = async (_command, args) => {
    if (args[0] === 'version') return '1.90.0';
    if (args[0] === 'status') return JSON.stringify({ BackendState: 'Running', Self: { Online: true, DNSName: 'daymien.tail.test.ts.net.' } });
    if (args[0] === 'serve' && args[1] === 'status') return JSON.stringify({ Web: { 'daymien.tail.test.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:9999' } } } } });
    throw new Error('The conflicting configuration must not be changed.');
  };
  const link = new TailnetLink({ port: 4318, candidates: ['tailscale-test'], runner });
  await assert.rejects(() => link.start(), /different configuration/);
});

test('Windows service access denied is reported separately from sign-in', async () => {
  const link = new TailnetLink({ port: 4318, candidates: ['tailscale-test'], runner: async (_command, args) => {
    if (args[0] === 'version') return '1.106.4';
    throw new Error('Access is denied');
  } });
  const status = await link.inspect();
  assert.equal(status.statusUnavailable, true);
  assert.match(status.error, /denied HexiGrid access/);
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
