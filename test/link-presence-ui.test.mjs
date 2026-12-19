import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const context = { window: {}, Intl, Date };
vm.runInNewContext(await readFile(new URL('../public/view-renderers.js', import.meta.url), 'utf8'), context);
const presence = context.window.HexiGridViewRenderers.linkPresence;

test('connection evidence separates liveness, received categories and an actual signed reply', () => {
  const live = {authorizationStatus:'connected',status:'online',capabilities:['status','messages','own-profile-sync']};
  assert.match(presence(live).checks, /No profile transfers.*No signed chat reply/);
  const linked = {...live,syncedKinds:['media','project'],lastSignedReplyAt:'2026-12-15T11:00:00Z'};
  const result = presence({...linked,heartbeat:{state:'online',offlineAt:100}});
  assert.equal(result.state,'offline');
  assert.match(result.checks,/Received on this connection: media, projects.*Last signed chat reply/);
  assert.doesNotMatch(result.checks,/complete|automatic|awake/i);
  const issue = presence({...linked,syncIssue:{kind:'media',reason:'size'}});
  assert.equal(issue.state,'online');
  assert.match(issue.checks,/media transfer failed.*smaller chunks.*Keep this connection/);
  assert.equal(presence({...linked,authorizationStatus:'revoked'}).checks,'');
  assert.equal(presence({...linked,capabilities:[]}).checks,'');
});

test('Link sync shows only the last confirmed transfer time and identifies record failures', () => {
  const received = '2026-12-15T01:02:03Z';
  const link = { authorizationStatus: 'connected', capabilities: ['own-profile-sync', 'status'],
    lastHeartbeatAt: '2026-12-16T12:13:14Z', syncedKinds: ['memory'] };
  assert.doesNotMatch(presence(link).checks, /Last received/);
  const exact = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'medium' }).format(Date.parse(received));
  for (const kind of ['profile', 'memory', 'rule', 'goal', 'skill', 'project', 'media', 'attachment-chunk']) {
    const { checks } = presence({ ...link, lastProfileSyncAt: received, syncIssue: { kind, reason: 'conflict' } });
    assert.ok(checks.includes('Last received: ' + exact));
    assert.ok(checks.includes((kind === 'attachment-chunk' ? 'file' : kind) + ' transfer failed'));
    assert.match(checks, /saved version/);
  }
});

test('a disabled heartbeat cannot keep a connection online, including with a stale cached success', () => {
  const link = {authorizationStatus:'connected', capabilities:['messages'], heartbeat:{state:'online'},lastHeartbeatAt:'2026-12-14T05:04:03Z'};
  assert.equal(presence(link).label, 'Paired · status off');
  assert.equal(presence({...link, capabilities:[]}).state,'status-off');
  assert.equal(presence({...link, authorizationStatus:'revoked'}).state, 'revoked');
  assert.equal(presence({...link, authorizationStatus:'disabled'}).label,'Disabled');
});

test('a signed decision to stay quiet is distinct from a chat reply, wake configuration and authorization', () => {
  const link = {authorizationStatus:'connected', capabilities:['status','messages','tasks'], heartbeat:{state:'offline'},
    lastCheckIn:{kind:'autonomous',outcome:'skipped',at:'2026-12-14T05:04:03Z'}};
  assert.match(presence(link).checks,/No signed chat reply.*Last autonomous check-in.*chose to stay quiet/);
  assert.match(presence({...link,lastCheckIn:{...link.lastCheckIn,kind:'scheduled',outcome:'replied'}}).checks,/Last scheduled check-in.*agent replied/);
  assert.match(presence({...link,lastCheckIn:{...link.lastCheckIn,at:'never'}}).checks,/No signed check-in/);
  for (const patch of [{authorizationStatus:'revoked'},{pairingSyncPending:true},{capabilities:['messages']},{capabilities:['tasks']}]) {
    assert.doesNotMatch(presence({...link,...patch}).checks,/check-in|stay quiet/);
  }
});

test('UI distinguishes authorized idle and delayed heartbeats from current liveness', () => {
  assert.equal(presence({ authorizationStatus: 'connected', status: 'offline' }).label, 'Paired · heartbeat idle');
  assert.equal(presence({ authorizationStatus: 'connected', status: 'degraded' }).label, 'Heartbeat delayed');
  assert.equal(presence({ authorizationStatus: 'connected', status: 'online' }).label, 'Online');
  assert.equal(presence({}).label, 'Status unknown');
});

test('event-driven HTTPS Dots can be paired and idle between wakes without masking a missing first heartbeat', () => {
  const link = {authorizationStatus:'connected',dotRelay:true,status:'offline'};
  assert.equal(presence(link).label,'Awaiting first heartbeat');
  link.lastHeartbeatAt = new Date().toISOString();
  assert.equal(presence(link).label,'Paired · idle');
  assert.equal(presence({...link,status:'degraded'}).label,'Paired · idle');
  assert.equal(presence({...link,authorizationStatus:'revoked'}).label,'Revoked');
  assert.equal(presence({...link,pairingSyncPending:true}).label,'Pairing needs sync');
});

test('revocation overrides even a stale online heartbeat snapshot', () => {
  assert.equal(presence({ authorizationStatus: 'revoked', status: 'online', heartbeat: { state: 'online' } }).label, 'Revoked');
  assert.equal(presence({ authorizationStatus: 'stale', status: 'online' }).label, 'Replaced');
});

test('missing contact times are explicit and invalid times cannot become verified contact', () => {
  assert.equal(presence({ lastSeenAt: 'bad', lastHeartbeatAt: 'bad' }).detail, 'Last heartbeat: not received. Last signed contact: not received.');
  assert.match(presence({ lastSeenAt: '2026-09-30T07:17:19Z' }).detail, /Last heartbeat: not received\. Last signed contact: (?!not received)/);
});
