import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { acceptAgentLinkInvite, isLocalDotRequest, createAgentLinkInvite, hasActiveIlandsReturn, PROFILE_RETURN_PURPOSE } from '../lib/agent-link.mjs';
import { isGuestShellAsset } from '../lib/static-assets.mjs';
import { ilandsSignInHelp, ilandsInvitation } from '../public/ilands-private-link.mjs';
import { DOT_PAIRING_ENABLED } from '../public/workspace-navigation.mjs';
import { dotCloudInvitation } from '../lib/dot-cloud-invitation.mjs';

test('iLands sign-in help is available before pairing without a secret', () => {
  assert.ok(isGuestShellAsset('/ilands-private-link.mjs'));
  assert.match(ilandsSignInHelp, /existing socket.*setPaused.*TS_ASSUME_NETWORK_UP_FOR_TEST=1.*\/agent-link\/v1\/health/s);
  assert.doesNotMatch(ilandsSignInHelp, /#secret=|companion_client|https:\/\//);
});

const source = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
const start = source.indexOf("  if (method === 'POST' && pathname === '/api/agent-links/invites')");
const end = source.indexOf('\n  const linkMessageMatch', start);
assert.ok(start >= 0 && end > start);

function fixture({ dotEnabled = DOT_PAIRING_ENABLED, existingTarget = true, provider, links = [], body = {}, tailnet = { running: true, url: 'https://qa.example.ts.net' } } = {}) {
  const target = { id: 'agent-existing', name: 'Synthetic profile', grantedCapabilities: ['messages', 'camera-view'], selfManagementEnabled: true };
  const state = { agentLinkInvites: [], agentLinks: links, agents: existingTarget ? [target] : [] };
  const reached = Promise.withResolvers(), release = Promise.withResolvers();
  const receipts = [];
  let sessionId = 'owner-fixture', denial, saves = 0;
  const route = vm.runInNewContext(`async req => {${source.slice(start, end)}\n}`, {
    DOT_PAIRING_ENABLED: dotEnabled, ilandsInvitation, dotCloudInvitation, isLocalDotRequest, PORT: 4320, SERVER_SCHEME: 'http', method: 'POST', pathname: '/api/agent-links/invites', state, res: {},
    authStatus: () => ({ configured: true, sessionId }),
    readBody: async req => req.body, cleanString: String,
    findAgent: id => state.agents.find(item => item.id === id),
    ownerPolicy: () => denial, PROFILE_RETURN_PURPOSE, hasActiveIlandsReturn,
    tailnetLink: { async inspect() { reached.resolve(); await release.promise; return tailnet; } },
    createAgentLinkInvite, addReceipt: data => receipts.push(data), saveState: async () => { saves++; },
    json: (_response, status, body) => ({ status, body })
  });
  return { state, target, reached: reached.promise, release: release.resolve, receipts, saves: () => saves,
    revoke: () => { sessionId = null; }, changePolicy: value => { denial = value; },
    request: (request = {}) => route({ ...request, body: { agentId: target.id, capabilities: ['messages', 'owner-process'], selfManagementEnabled: false, approved: true, provider, ...body } }) };
}

test('Dot relay rejects remote callers, missing consent and unrelated providers', async () => {
  for (const body of [{provider:'dot'}, {provider:'dot', approved:false}, {provider:'muse'}]) {
    const f=fixture({dotEnabled:true,body:{...body,dotRelay:true}});
    assert.equal((await f.request()).status,403);
    assert.equal(f.state.agentLinkInvites.length,0);
  }
});

test('first pairing binds the chosen profile and cannot consume an invite after another pairing wins', async () => {
  const f = fixture({ provider: 'muse', body: { requireUnpairedProfile: true } });
  const pending = f.request();
  f.release();
  const { status, body } = await pending;
  assert.equal(status, 201);
  assert.equal(body.invite.agentId, f.target.id);
  f.state.agentLinks.push({ id: 'link-winner', agentId: f.target.id, status: 'connected', tokenHash: 'fixture-hash' });
  const invite = new URL(body.invitationUrl);
  assert.throws(() => acceptAgentLinkInvite(f.state, {
    inviteId: body.invite.id, secret: new URLSearchParams(invite.hash.slice(1)).get('secret'),
    identity: { name: 'Synthetic profile', framework: 'Muse' }
  }), /already has an active connection/);
  assert.equal(f.state.agentLinkInvites[0].usedAt, null);
});

test('an unavailable private route returns its actionable reason without issuing an invite', async () => {
  const error = 'Sign in to Tailscale, then choose Check Tailscale.';
  const f = fixture({ provider: 'muse', tailnet: { running: false, error } });
  const request = f.request();
  f.release();
  const response = await request;
  assert.equal(response.status, 409);
  assert.equal(response.body.code, 'AGENT_LINK_TAILNET_NOT_READY');
  assert.equal(response.body.error, error);
  assert.equal(f.state.agentLinkInvites.length, 0);
  assert.equal(f.saves(), 0);
});

test('Linux verified local route lets the Ilander check HTTPS before consuming the private invitation', async () => {
  const url = 'https://penguin.example.ts.net';
  const f = fixture({provider:'ilands', tailnet:{url, running:false, unverified:true, agentCheckRequired:true}});
  const request = f.request();
  f.release();
  const {status,body} = await request;
  assert.equal(status,201);
  assert.equal(new URL(body.invitationUrl).origin,url);
  assert.match(body.agentPrompt,/agent-link\/v1\/health.*ok:true.*hexigrid-link/s);
  assert.match(body.ownerInstructions,/agent will check HTTPS/);
  assert.doesNotMatch(body.agentPrompt,/127\.0\.0\.1:4320/);
  assert.equal(f.state.agentLinkInvites[0].usedAt,null);
  assert.equal(f.state.agentLinks.length,0);
});

test('unverified route alone cannot enable a Linux invitation', async () => {
  const f = fixture({provider:'ilands', tailnet:{url:'https://penguin.example.ts.net', running:false, unverified:true}});
  const request = f.request();
  f.release();
  assert.equal((await request).status,409);
  assert.equal(f.state.agentLinkInvites.length,0);
});

test('replacing a live Dot Link retains its cloud instructions and rejects a stale source', async () => {
  const link = { id: 'link-dot', agentId: 'agent-existing', status: 'connected', identity: { framework: 'Dot' } };
  const f = fixture({ dotEnabled: true, links: [link], body: { replaceFromLinkId: link.id } });
  const request = f.request();
  f.release();
  const { body } = await request;
  assert.match(body.agentPrompt, /own cloud computer/);
  assert.match(body.agentPrompt, /existing HexiGrid profile for Synthetic profile/);
  assert.match(body.agentPrompt, /Reconnect to the existing profile only/);
  assert.doesNotMatch(body.agentPrompt, /Fill in that same HexiGrid profile/);
  assert.equal(link.status, 'connected');

  const stale = fixture({ dotEnabled: true, links: [link], body: { replaceFromLinkId: link.id } });
  const pending = stale.request();
  await stale.reached;
  link.status = 'revoked';
  stale.release();
  assert.equal((await pending).status, 409);
  assert.equal(stale.state.agentLinkInvites.length, 0);
});

test('a new iLander gets two explicit unsigned URLs before the single-use pairing step', async () => {
  const origin = 'https://qa.example.ts.net:8443';
  const f = fixture({ existingTarget: false, provider: 'ilands', body: { agentId: '' }, tailnet: { running: true, url: origin } });
  const request = f.request();
  f.release();
  const { status, body } = await request;
  assert.equal(status, 201);
  const prompt = body.agentPrompt;
  assert.deepEqual(prompt.split('\n').filter(line => line.startsWith('GET ')), [
    'GET ' + origin + '/agent-link/v1/health', 'GET ' + origin + '/agent-link/skill'
  ]);
  assert.match(prompt, /No key.*files\[\].*sha256.*Read CONNECT\.md.*storage-check.*platform-vault.*pair --name.*private stdin.*saved:true.*profileSync.avatar.*--follow/s);
  assert.doesNotMatch(prompt, /reconnect|\/v1\/skill|fetch CONNECT\.md\.|Follow CONNECT\.md from/i);
  assert.equal(prompt.match(/#secret=/g)?.length, 1);
  assert.equal(prompt.split('\n').at(-1), body.invitationUrl);
  assert.ok(prompt.length < 4000, 'keep the complete private invitation compact enough to paste in one message');
  assert.match(prompt, /already.*verified.*step 4|Already Running.*verified.*at 4/s);
  assert.match(prompt, /timeout.*Check Tailscale.*Private invitation.*full Pair Link message from my PC/s);
  assert.match(body.ownerInstructions, /last line.*\?invite=.*#secret=.*single-use.*24 hours/);
  assert.ok(!body.ownerInstructions.includes(body.invitationUrl));
  assert.match(ilandsSignInHelp, /help text has no invitation.*Pair Link on my PC/);
  assert.match(ilandsSignInHelp, /GET \/agent-link\/v1\/health\n.*\nGET \/agent-link\/skill\n.*files\[\].*CONNECT\.md/);
  assert.match(ilandsSignInHelp, /original Pair Link message.*original final URL.*only if that URL is missing or incomplete/);
  const recordsOnly = ilandsInvitation({ invitationUrl: body.invitationUrl, profileReturn: true });
  assert.doesNotMatch(recordsOnly.agentPrompt, /room-reply|heartbeat --connection|wake list/);
  for (const invalid of [undefined, origin, body.invitationUrl.split('#')[0], body.invitationUrl + '\nignored',
    body.invitationUrl.replace('https:', 'http:'), body.invitationUrl.replace('?invite=', '?device=x&invite=')]) {
    assert.throws(() => ilandsInvitation({ invitationUrl: invalid }), /incomplete/);
  }
});

test('approval resumes the original private line and verifies both vault records before checking active grants', () => {
  const origin = 'https://long-desktop-hostname.tail-example.ts.net:44380';
  const { invitationUrl } = createAgentLinkInvite({}, { baseUrl: origin, framework: 'ilands' });
  for (const options of [{}, { reconnect: true }, { profileReturn: true }, { reconnect: true, profileReturn: true }]) {
    const { agentPrompt } = ilandsInvitation({ invitationUrl, ...options });
    const lines = agentPrompt.split('\n');
    assert.match(lines[0], /final URL.*\?invite and #secret.*Already paired with it.*health and files verified/);
    assert.ok(lines.at(-1) === invitationUrl);
    const steps = lines.slice(0, -1).join('\n');
    assert.doesNotMatch(steps, /\\n|\?invite=|#secret=|messages only/i);
    assert.ok(agentPrompt.length < 4000);
    assert.match(steps, /Before setup check the final line.*If cut off, stop.*Read CONNECT\.md locally inside that bundle.*raw line including its fragment/s);
    if (options.reconnect && options.profileReturn) {
      assert.match(steps, /profileSync\.recovery.*revisionLookup.*only missing records.*omitting expectedRevision.*active model/);
      assert.doesNotMatch(steps, /room-reply|wake list|heartbeat --connection/);
    }
    assert.match(steps, /After approval.*original message.*final URL.*without asking again/);
    assert.match(steps, /Only if missing or incomplete here, ask for the full Pair Link message/);
    assert.deepEqual(lines.filter(line => line.startsWith('GET ')), [
      'GET ' + origin + '/agent-link/v1/health', 'GET ' + origin + '/agent-link/skill'
    ]);
    assert.match(steps, /404.*retry.*exact unsigned GET.*port.*never the root/i);
    assert.match(steps, /Prefix commands with python scripts\/link_client\.py.*credentialAndRouting vault-backed.*Continue immediately with pair --name.*once via private stdin.*credential and routing in the vault.*saved:true.*without replay/s);
    assert.match(steps, /storage-status.*credentialReadable.*routingReadable.*orientation --connection.*result\.orientation\.capabilities.*profileSync\.availability\.canWrite/s);
    if (!options.profileReturn) assert.match(steps, /messages granted.*events.*room-reply.*idle.*same chat without a nudge/);
  }
});

test('native iLands pairing and repair check the saved session before sign-in and sync', async () => {
  for (const repair of [false, true]) {
    const link = { id: 'old', agentId: 'agent-existing', status: 'revoked', identity: { framework: 'iLands' } };
    const f = fixture(repair ? { links: [link], body: { repair, repairFromLinkId: link.id } } : { provider: 'ilands' });
    const request = f.request();
    f.release();
    const { status, body } = await request;
    assert.equal(status, 201);
    const prompt = body.agentPrompt;
    assert.match(prompt, /setPaused\(true\).*successful handshake.*env TS_ASSUME_NETWORK_UP_FOR_TEST=1.*wake\.sh.*\/agent-link\/v1\/health.*HEXIGRID_LINK_FRAMEWORK=ilands/s);
    assert.match(prompt, /storage-check --framework ilands --ephemeral.*pair --name .*--framework ilands --ephemeral/);
    assert.doesNotMatch(prompt, /companion_client|device parameter|outbound relay/i);
    assert.match(prompt, /No iLands Runner.*untouched/);
    assert.match(prompt, /Never reset.*same daemon socket.*tailscale status --json.*AuthURL.*skip to step 3/s);
    assert.match(prompt, /tailscale up --json once.*url=false.*private chat.*wait for my reply.*stop and report.*After approval.*CONNECT\.md.*storage-check.*--ephemeral.*#secret=/s);
    assert.match(body.ownerInstructions, /same account.*device name.*Approved, continue/);
    assert.match(body.ownerInstructions, /iLands chat delivery.*Gmail.*wake list.*idle.*same chat/);
    assert.match(prompt, /--external-id.*Native iLands after pairing.*SKILL.md.*storage-status --connection.*orientation --connection.*heartbeat --connection.*profile-sync.*wake list.*room-reply.*same chat/s);
    const skill = await readFile(new URL('../integrations/hexigrid-link/SKILL.md', import.meta.url), 'utf8');
    assert.match(skill, /## Native iLands after pairing.*identity.json.*profile-sync --connection.*--attachments paths.json.*media-list.*--follow.*wake list.*room-reply.*--room.*--event.*same chat/s);
    assert.equal(prompt.split(body.invitationUrl).length, 2);
    assert.ok(prompt.endsWith(body.invitationUrl));
    if (repair) assert.match(prompt, /Reconnect to the existing profile only.*Reuse source IDs.*missing profile details, memories.*missing or changed records only/s);
  }
});

test('private pairing supplies platform-specific steps for Muse, iLands, Hermes, Dots and Cursor', async () => {
  const prompts = {};
  for (const provider of ['muse', 'ilands', 'hermes', 'dot', 'cursor']) {
    const f = fixture({ provider, dotEnabled: true });
    const request = f.request();
    f.release();
    const { status, body } = await request;
    assert.equal(status, 201);
    assert.ok(body.agentPrompt.endsWith(body.invitationUrl));
    assert.ok(body.agentPrompt.includes('storage-check --framework ' + provider), provider);
    if (provider !== 'dot') assert.ok(body.agentPrompt.includes("pair --name '<your name>' --framework " + provider), provider);
    if (provider !== 'ilands') assert.doesNotMatch(body.agentPrompt, /ilands|ilander|gmail sender|wake\.sh/i);
    if (provider !== 'dot') assert.doesNotMatch(body.agentPrompt, /TS_DEBUG_DERP_WS_CLIENT|ts_debug_websockets/);
    if (!['ilands', 'dot'].includes(provider)) assert.doesNotMatch(body.agentPrompt, /TS_ASSUME_NETWORK_UP_FOR_TEST/);
    if (provider !== 'dot') assert.doesNotMatch(body.agentPrompt, /dots-tailscale|Dot cloud terminal/);
    prompts[provider] = body;
  }
  assert.match(prompts.muse.ownerInstructions, /private Muse chat/);
  assert.match(prompts.muse.agentPrompt, /signed status and heartbeat/);
  assert.doesNotMatch(prompts.muse.agentPrompt, /add to your wake list/);
  assert.match(prompts.ilands.ownerInstructions, /Gmail.*wake list/);
  assert.match(prompts.ilands.agentPrompt, /protected iLands storage/);
  assert.match(prompts.hermes.agentPrompt, /local Windows terminal backend.*--framework hermes.*signed heartbeat/);
  assert.doesNotMatch(prompts.hermes.agentPrompt, /iLands storage|wake list/);
  const names = new Set();
  for (let index = 0; index < 2; index++) {
    const f = fixture({ dotEnabled: true, provider: 'dot', body: { agentId: '' } });
    const request = f.request();
    f.release();
    const { status, body } = await request;
    assert.equal(status, 201);
    assert.equal(f.saves(), 1);
    assert.equal(body.pairingPrompt, undefined);
    assert.equal(body.agentPrompt.split('#secret=').length, 2);
    assert.ok(body.agentPrompt.endsWith(body.invitationUrl));
    assert.match(body.agentPrompt, /Only after Running.*pair once.*private stdin.*pair --framework dot.*saved:true.*Reopen the same device and HOME.*status --connection.*heartbeat --connection/s);
    assert.match(body.device, /^hexigrid-dot-[a-f0-9]{12}$/);
    names.add(body.device);
    assert.doesNotMatch(body.agentPrompt, /\/workspace\/|Reopen it if already built/);
    assert.ok(body.agentPrompt.includes(body.device));
    const [instructions, payload] = body.agentPrompt.split('\n\nSOURCE ZIP ');
    assert.ok(instructions.length < 2100);
    assert.match(instructions, /Build your own embedded Go tsnet launcher/);
    assert.ok(instructions.includes('bash link.sh connect ' + body.device + ' https://qa.example.ts.net'));
    assert.doesNotMatch(instructions, /separate invitation|ilands|muse|YOUR-HEXIGRID|UNIQUE-NAME/i);
    const [encoded, invitation] = payload.split('\n\n');
    assert.equal(invitation, body.invitationUrl);
    const bytes = Buffer.from(encoded, 'base64');
    assert.ok(instructions.includes(createHash('sha256').update(bytes).digest('hex')));
    const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
    const manifest = await zip.file('SOURCE-SHA256SUMS.txt').async('string');
    for (const line of manifest.trim().split('\n')) {
      const [hash, name] = line.split('  ');
      assert.match(name, /^[a-zA-Z0-9_.-]+$/);
      const data = await zip.file(name).async('string');
      assert.equal(createHash('sha256').update(data).digest('hex'), hash);
      assert.equal(data, (await readFile(new URL('../lib/dot-launcher/' + name, import.meta.url), 'utf8')).replaceAll('\r\n', '\n'));
      assert.ok(!data.includes(body.device) && !data.includes('qa.example.ts.net') && !data.includes('#secret='));
    }
    assert.equal(Object.keys(zip.files).length, 11);
    const main = await zip.file('main.go').async('string');
    assert.match(main, /observeInterface.*StartLoginInteractive.*s\.Dial.*s\.Loopback.*scripts\/link_client.py/s);
    assert.doesNotMatch(main, /unsupported Link action|switch o.args/);
    assert.match(main, /pass the invitation through private stdin/);
    const script = await zip.file('link.sh').async('string');
    assert.match(script, /sha256sum.*read -r device origin.*build.sh.*-first-login.*-stage-bundle.*run.sh/s);
    assert.doesNotMatch(script, /derp16d|derp27d/);
  }
  assert.equal(names.size, 2);
  const staleSetup = fixture({ provider: 'dot', body: { setupOnly: true } });
  const staleRequest = staleSetup.request();
  staleSetup.release();
  assert.equal((await staleRequest).status, 409);
  assert.equal(staleSetup.saves(), 0);
  assert.match(prompts.cursor.agentPrompt, /Cursor Agent terminal.*--framework cursor.*signed heartbeat/);
  const unsupported = fixture({ provider: 'gemini' });
  assert.equal((await unsupported.request()).status, 400);
  assert.equal(unsupported.state.agentLinkInvites.length, 0);
});

test('a replacement invite stays bound to the existing profile and its current grants', async () => {
  const f = fixture();
  const result = f.request();
  await f.reached;
  f.target.grantedCapabilities = ['messages'];
  f.release();
  const response = await result;
  assert.equal(response.status, 201);
  assert.equal(response.body.invite.agentId, f.target.id);
  assert.deepEqual(response.body.invite.requestedCapabilities, ['messages']);
  assert.equal(response.body.invite.selfManagementEnabled, true);
  assert.equal(new URL(response.body.invitationUrl).origin, 'https://qa.example.ts.net');
  const prompt = response.body.agentPrompt;
  assert.match(prompt, /Make one sign-in attempt.*daemon log \(AuthURL\).*joined, stop/);
  assert.match(prompt, /tell me who must message you to wake you up.*have your owner reply here/);
  assert.match(prompt, /Once reachable, use the same invitation below/);
  assert.match(prompt, /Follow CONNECT\.md from https:\/\/qa\.example\.ts\.net\/agent-link\/skill.*storage-check and pair.*#secret=/);
  assert.match(prompt, /python scripts\/link_client\.py storage-check, then python scripts\/link_client\.py pair --name/);
  assert.match(prompt, /#secret=, at the hidden prompt or provide it as one line through private standard input/);
  assert.equal(new URL(response.body.invitationUrl).searchParams.has('device'), false);
  assert.ok(prompt.endsWith(response.body.invitationUrl));
  assert.equal(f.receipts[0].agentId, f.target.id);
});

test('a missing profile cannot turn a replacement into an unbound invite', async () => {
  const f = fixture({ existingTarget: false });
  assert.equal((await f.request()).status, 404);
  assert.equal(f.state.agentLinkInvites.length, 0);
  assert.equal(f.saves(), 0);
});

test('a bound invitation cannot pair a new profile after the original profile is removed', async () => {
  const f = fixture();
  const result = f.request();
  f.release();
  const { body } = await result;
  f.state.agents = [];
  const invitation = new URL(body.invitationUrl);
  assert.throws(() => acceptAgentLinkInvite(f.state, { inviteId: body.invite.id, secret: new URLSearchParams(invitation.hash.slice(1)).get('secret') }),
    { code: 'invitation_target_unavailable' });
  assert.equal(f.state.agentLinks.length, 0);
  assert.equal(f.state.agentLinkInvites[0].usedAt, null);
});

for (const [changed, change, status] of [
  ['profile is removed', f => { f.state.agents = []; }, 409],
  ['session is revoked', f => f.revoke(), 403],
  ['mode disallows invitations', f => f.changePolicy({ denied: true }), 403],
  ['policy now requires approval', f => f.changePolicy({ approvalRequired: true }), 409]
]) test(`invitation creation stops when ${changed} during private route lookup`, async () => {
  const f = fixture();
  const result = f.request();
  await f.reached;
  change(f);
  f.release();
  assert.equal((await result).status, status);
  assert.equal(f.state.agentLinkInvites.length, 0);
  assert.equal(f.receipts.length, 0);
  assert.equal(f.saves(), 0);
});

test('closing the Dot gate rejects invitations, replacements and repairs before changing state', async () => {
  for (const body of [{provider:'dot'}, {provider:'dot', thisPC:true}, {replaceFromLinkId:'existing'},
    {replaceFromLinkId:'existing', provider:'generic'}, {repair:true, repairFromLinkId:'existing'}]) {
    const link = { id:'existing', agentId:'agent-existing', status:body.repair ? 'revoked' : 'connected', identity:{framework:'Dot'} };
    const f = fixture({dotEnabled:false, links:[link], body});
    f.release();
    const result = await f.request();
    assert.equal(result.status, 409);
    assert.equal(result.body.code, 'DOT_PAIRING_DISABLED');
    assert.equal(f.saves(), 0);
    assert.equal(f.state.agentLinkInvites.length, 0);
    assert.equal(f.receipts.length, 0);
    assert.equal(link.status, body.repair ? 'revoked' : 'connected');
  }
});

test('release rejects outstanding Dot invitations on HTTPS and this PC', () => {
  assert.equal(DOT_PAIRING_ENABLED, false);
  for (const thisPC of [false,true]) {
    const state = {};
    const {invite, invitationUrl} = createAgentLinkInvite(state, {framework:'dot', thisPC, baseUrl:thisPC ? 'http://127.0.0.1:4320' : 'https://qa.example.ts.net'});
    const input = {inviteId:invite.id, secret:new URL(invitationUrl).hash.slice(8), identity:{name:'Dot',framework:'dot'}};
    assert.throws(() => acceptAgentLinkInvite(state,input,true),{code:'DOT_PAIRING_DISABLED'});
    assert.equal(state.agentLinks.length,0);
    assert.equal(state.agentLinkInvites[0].usedAt,null);
  }
});

test('iLands repair checks active permissions before issuance and again at pairing', async () => {
  for (const recordsOnly of [false, true]) {
    const link = { id: 'previous', agentId: 'agent-existing', status: 'revoked', tokenHash: 'revoked', identity: { framework: 'iLands' } };
    const f = fixture({ links: [link], body: { repair: true, repairFromLinkId: link.id,
      ...(recordsOnly && { purpose: PROFILE_RETURN_PURPOSE }) } });
    Object.assign(f.target, { transport: 'local-opencode', grantedCapabilities: ['messages', 'own-profile-sync'], activeCapabilities: [] });
    f.release();
    assert.equal((await f.request()).status, 409);
    assert.equal(f.state.agentLinkInvites.length, 0);
    f.target.activeCapabilities = f.target.grantedCapabilities;
    const { status, body } = await f.request();
    assert.equal(status, 201);
    if (recordsOnly) {
      assert.deepEqual(body.invite.requestedCapabilities, ['own-profile-sync']);
      assert.doesNotMatch(body.agentPrompt, /room-reply|wake list|heartbeat --connection/);
    }
    f.target.activeCapabilities = [];
    assert.throws(() => acceptAgentLinkInvite(f.state, { inviteId: body.invite.id,
      secret: new URLSearchParams(new URL(body.invitationUrl).hash.slice(1)).get('secret'),
      identity: { name: 'QA', framework: 'ilands' }, capabilities: f.target.grantedCapabilities
    }), { code: recordsOnly ? 'profile_sync_not_granted' : 'messages_not_granted' });
    assert.equal(f.state.agentLinkInvites[0].usedAt, null);
    assert.equal(f.state.agentLinks.length, 1);
  }
});

test('reconnecting an independent profile switches chat back to iLands only for a chat Link', async () => {
  const { handleAgentLinkRequest } = await import('../lib/agent-link-routes.mjs');
  const { publicAgentLink, revokeAgentLink } = await import('../lib/agent-link.mjs');
  for (const recordsOnly of [false, true]) {
    const target = { id: 'same-profile', name: 'QA', model: 'saved-model', transport: 'local-opencode',
      personality: 'Keep this', grantedCapabilities: ['messages', 'own-profile-sync'] };
    const state = { agents: [target], rooms: [{ agentIds: [target.id], messages: [{ content: 'Keep this chat' }] }], settings: {} };
    const options = { agentId: target.id, framework: 'ilands', baseUrl: 'https://qa.example.ts.net',
      requestedCapabilities: target.grantedCapabilities };
    const pairing = ({ invite, invitationUrl }) => ({ inviteId: invite.id,
      secret: new URLSearchParams(new URL(invitationUrl).hash.slice(1)).get('secret'),
      identity: { name: 'QA', framework: 'ilands' }, capabilities: target.grantedCapabilities });
    acceptAgentLinkInvite(state, pairing(createAgentLinkInvite(state, options)));
    const previous = state.agentLinks[0];
    revokeAgentLink(previous);
    const body = pairing(createAgentLinkInvite(state, { ...options, repairFromLinkId: previous.id,
      reconnectExistingProfile: true, ...(recordsOnly && { purpose: PROFILE_RETURN_PURPOSE }) }));
    let status, error;
    await handleAgentLinkRequest({}, {}, {
      state, method: 'POST', pathname: '/agent-link/v1/pair', readBody: async () => body,
      findAgent: id => state.agents.find(item => item.id === id), publicAgent: agent => ({ ...agent }), publicAgentLink,
      connectorPolicy: () => null, now: () => new Date().toISOString(), addReceipt() {}, addActivity() {}, saveState: async () => {},
      json: (_, code, result) => { status = code; error = result.error; }
    });
    assert.equal(status, 201, error);
    assert.equal(state.agents.length, 1);
    assert.equal(target.transport, recordsOnly ? 'local-opencode' : 'agent-link');
    assert.equal(target.model, 'saved-model');
    assert.equal(target.personality, 'Keep this');
    assert.equal(state.rooms[0].messages[0].content, 'Keep this chat');
    assert.equal(previous.status, 'revoked');
    assert.equal(state.agentLinks[1].agentId, target.id);
    assert.equal(state.agentLinks[1].capabilities.includes('messages'), !recordsOnly);
  }
});

test('iLands full sync and profile-return invitations distinguish messaging from record access', async () => {
  for (const profileReturn of [false, true]) {
    const f = fixture({provider:'ilands',body:profileReturn?{purpose:PROFILE_RETURN_PURPOSE}:{}});
    f.target.grantedCapabilities = ['messages','own-profile-sync','identity'];
    const pending=f.request();
    f.release();
    const {status,body}=await pending;
    assert.equal(status,201,JSON.stringify(body.error));
    assert.ok(body.agentPrompt.endsWith(body.invitationUrl));
    assert.match(body.agentPrompt,/orientation --connection.*availability.canWrite.*profile-sync.*expectedRevision.*nextOffset/s);
    if (profileReturn) {
      assert.doesNotMatch(body.agentPrompt,/room-reply|wake list|heartbeat --connection/);
      assert.doesNotMatch(body.ownerInstructions,/Gmail/);
    } else {
      assert.match(body.agentPrompt,/personality.*memories.*project.*media.*room-reply/s);
    }
  }
});
test('existing Dot credentials are inactive while other platforms and saved history survive',async()=>{
  const {normalizeAgentLinks,authenticateAgentLink}=await import('../lib/agent-link.mjs');
  const {randomBytes}=await import('node:crypto');
  const token=randomBytes(32).toString('base64url');
  const state={agentLinks:['dot','muse','ilands'].map(framework=>({id:framework,
    tokenHash:createHash('sha256').update(framework==='dot'?token:randomBytes(32)).digest('base64url'),
    identity:{framework},status:'connected'})),rooms:[{messages:[{content:'history'}]}]};
  normalizeAgentLinks(state);
  assert.deepEqual(state.agentLinks.map(x=>x.status),['disabled','connected','connected']);
  assert.throws(()=>authenticateAgentLink(state,'Bearer '+token),{code:'DOT_PAIRING_DISABLED'});
  assert.equal(state.rooms[0].messages[0].content,'history');
});
