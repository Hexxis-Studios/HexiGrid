import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const context = vm.createContext({ window: {} });
for (const script of ['model-cost-policy', 'connection-diagnostics', 'view-renderers']) {
  vm.runInContext(readFileSync(new URL(`../public/${script}.js`, import.meta.url), 'utf8'), context);
}
const { provider, tool, recoveryButton } = context.window.HexiGridConnections;
test('workspace health prioritizes actionable problems and never treats an incomplete response as healthy', () => {
  const summary = (...states) => context.window.HexiGridConnections.healthSummary({
    checkedAt: '2026-12-16T01:00:00Z', checks: states.map(status => ({ status }))
  });
  assert.equal(summary(), null);
  assert.equal(summary('healthy', 'unrecognized'), null);
  assert.equal(summary('idle').status, 'idle');
  assert.equal(summary('healthy', 'idle').status, 'healthy');
  assert.equal(summary('healthy', 'recovering').status, 'recovering');
  assert.equal(summary('recovering', 'attention', 'attention').text, '2 issues');
});
const allowed = policy => model => context.HexiGridModelCostPolicy.modelAllowed(policy, model);
const plans = allowed('free-and-plans');
const free = allowed('free-only');
const model = { planAccess: true, harnessId: 'codex' };
const account = (item, models = [model], policy = plans) =>
  provider({ hasKey: true, ...item }, { account: true, models, allowed: policy });

test('blocked plans point to settings without prompting for a new login', () => {
  const blocked = account({}, [model], free);
  assert.equal(blocked.kind, 'restricted');
  assert.match(recoveryButton(blocked), /data-view-target="models"/);
  assert.equal(account({}).kind, 'ready');
  assert.equal(account({}, [model, { free: true }], free).kind, 'ready');
  assert.doesNotMatch(account({}, [{free:false}]).detail, /connected plans/);
});

test('cached models do not mask missing credentials, disabled accounts or a failed refresh', () => {
  for (const item of [{hasKey:false}, {requiresLocalApproval:true}, {lastError:'Authorization revoked'}])
    assert.equal(account(item).action, 'signin');
  assert.equal(account({lastError:'timeout'}).kind, 'error');
  const connected = {apiStyle:'chatgpt-plan', lastError:'ChatGPT sign-in succeeded. Models are temporarily unavailable.'};
  assert.equal(account(connected).label, 'Saved models');
  assert.equal(account(connected, []).label, 'Signed in');
  assert.equal(account(connected).action, 'refresh');
  assert.equal(account({...connected, hasKey:false}).action, 'signin');
  assert.equal(account({enabled:false}).label, 'Disabled');
  assert.equal(account({capabilities:['images']}).kind, 'other');
  assert.equal(account({}, []).action, 'refresh');
  assert.equal(provider({}, {needsKey:true}).action, 'key');
});

test('Codex and keyless OpenCode distinguish policy, installation, login and catalog problems', () => {
  const cli = { id:'codex', installed:true, authenticated:true, connected:true };
  assert.equal(tool(cli, [model], free).action, 'models');
  assert.equal(tool(cli, [model], plans).kind, 'ready');
  assert.equal(tool({...cli, authenticated:false}, [model], plans).kind, 'auth');
  assert.equal(tool({...cli, installed:false}, [model], plans).kind, 'error');
  const rejected = { ...cli, id: 'claude-code', signInRejected: true };
  const current = [{ harnessId: 'claude-code', planAccess: true }];
  assert.equal(tool(rejected, current, plans).label, 'Sign-in needed');
  assert.equal(tool({ ...rejected, signInRejected: false }, current, plans).kind, 'ready');
  const oc = {...cli, id:'opencode', authenticated:false};
  assert.equal(tool(oc, [model], plans).action, 'refresh');
  assert.equal(tool(oc, [{harnessId:'opencode',free:true}], free).kind, 'ready');
});

test('pairing persists when a heartbeat ages out', () => {
  const link = { authorizationStatus:'connected', heartbeat:{state:'online', offlineAt:Date.now()-1000} };
  assert.equal(context.window.HexiGridViewRenderers.linkPresence(link).label, 'Paired · heartbeat idle');
});
