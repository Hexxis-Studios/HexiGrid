import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { parseClaudeOutput, parseCodexOutput, grokModelsFromStatus, harnessCanConnect, newOpenCodeConsoleAccount } from '../lib/harnesses.mjs';

test('a provider rejection reports the right sign-in action without flagging successful replies or leaking details', () => {
  const message = 'Failed to authenticate. API Error: 401 OAuth access token is invalid.';
  assert.throws(() => parseClaudeOutput(JSON.stringify({ is_error: true, result: message })), error =>
    error.code === 'HARNESS_AUTH_REQUIRED' && /Claude Code.*sign in again/.test(error.message) && !error.message.includes('401'));
  assert.equal(parseClaudeOutput(JSON.stringify({ result: message })).content, message);
  assert.throws(() => parseCodexOutput(JSON.stringify({ type: 'turn.failed', error: { message } })),
    { code: 'HARNESS_AUTH_REQUIRED' });
  assert.throws(() => parseClaudeOutput(JSON.stringify({ is_error: true, result: 'Network interrupted' })),
    error => error.code !== 'HARNESS_AUTH_REQUIRED');
});

test('OpenCode sign-in identifies the credential added by the approval', () => {
  const saved = { id: 'saved-account', label: 'Existing team' };
  const approved = { id: 'new-account', label: 'Approved team' };
  assert.equal(newOpenCodeConsoleAccount([saved], [saved]), null);
  assert.equal(newOpenCodeConsoleAccount([saved], [approved, saved]), approved);
  assert.equal(newOpenCodeConsoleAccount([saved], [approved, { id: 'other-account' }, saved]), null);
});

test('Grok model choices use valid models reported by an authenticated CLI', () => {
  const modelState = { availableModels: [
    { modelId: 'grok-4.6', name: 'Grok 4.6' },
    { modelId: 'grok-4.6', name: 'Grok 4.6' },
    { modelId: '../../invalid', name: 'Invalid' }
  ] };
  assert.deepEqual(grokModelsFromStatus({ defaultAuthMethodId: null, modelState }), []);
  assert.deepEqual(grokModelsFromStatus({ defaultAuthMethodId: 'grok.com', modelState }), [{ id: 'grok-4.6', label: 'Grok 4.6', isCurrent: false, defaultReasoningEffort: '', supportedReasoningEfforts: [] }]);
});

test('keyless OpenCode can connect without inventing authentication or accepting an absent CLI', () => {
  const local = { id: 'opencode', installed: true, authenticated: false };
  assert.equal(harnessCanConnect(local), true);
  assert.equal(local.authenticated, false);
  assert.equal(harnessCanConnect({ ...local, installed: false }), false);
  assert.equal(harnessCanConnect(null), false);
  for (const id of ['codex', 'claude-code', 'unknown']) {
    assert.equal(harnessCanConnect({ ...local, id }), false);
    assert.equal(harnessCanConnect({ ...local, id, authenticated: true }), true);
  }
});

test('owner UI exposes keyless connection truthfully and keeps remote-device controls disabled', async () => {
  const context = vm.createContext({ document: { addEventListener() {} }, isHostBrowser: () => true });
  vm.runInContext(await readFile(new URL('../public/harnesses.js', import.meta.url), 'utf8'), context);
  const local = { id: 'opencode', installed: true, authenticated: false };
  assert.equal(context.harnessConnectionDisabled(local), false);
  assert.match(context.harnessStateMessage(local), /local models need no sign-in/);
  assert.match(context.harnessStateMessage({ ...local, connected: true }), /^Connected/);
  assert.match(context.harnessStateMessage({ ...local, connected: true, authenticated: true }), /uses the sign-in saved in OpenCode/);
  assert.equal(context.harnessConnectionDisabled({ ...local, installed: false }), true);
  assert.equal(context.harnessConnectionDisabled({ ...local, id: 'codex' }), true);
  assert.equal(context.harnessConnectionDisabled({ ...local, id: 'codex', connected: true }), false);
  assert.equal(context.harnessConnectionDisabled({ ...local, installed: false, connected: true }), false);
  context.isHostBrowser = () => false;
  assert.equal(context.harnessConnectionDisabled(local), true);
});

test('each tool appears once and saved unavailable tools remain manageable', async () => {
  const elements = new Map();
  const querySelector = selector => {
    if (!elements.has(selector)) elements.set(selector, { innerHTML: '', hidden: false });
    return elements.get(selector);
  };
  const tools = [
    { id: 'opencode', label: 'OpenCode', installed: true, authenticated: false, connected: true },
    { id: 'codex', label: 'Codex', installed: false, authenticated: false, connected: true },
    { id: 'grok', label: 'Grok', installed: true, authenticated: false, connected: false }
  ];
  const context = vm.createContext({
    document: { addEventListener() {}, querySelector },
    state: { data: { harnesses: tools, providers: [{ id: 'opencode-zen' }] } },
    activeConnectionPage: undefined, activeProviderKind: 'harness',
    window: { HexiGridProviderMarks: { render: () => '', forHarness: id => id } },
    isHostBrowser: () => true,
    escapeHtml: value => String(value)
  });
  vm.runInContext(await readFile(new URL('../public/harnesses.js', import.meta.url), 'utf8'), context);
  context.renderHarnesses();
  const saved = querySelector('#harnessList');
  const setup = querySelector('#harnessSetupList');
  assert.match(saved.innerHTML, /data-harness-id="codex"[\s\S]+Saved connection · tool not found[\s\S]+aria-label="Disconnect Codex"/);
  assert.match(saved.innerHTML, /data-harness-id="opencode"/);
  assert.doesNotMatch(setup.innerHTML, /data-harness-id="(?:codex|opencode)"/);
  assert.match(setup.innerHTML, /data-harness-login="grok"/);

  tools[2].connected = true;
  tools[2].authenticated = true;
  context.renderHarnesses();
  assert.match(saved.innerHTML, /data-harness-id="grok"/);
  assert.doesNotMatch(setup.innerHTML, /data-harness-id=/);
  assert.equal(saved.hidden, false);

  context.activeConnectionPage = { harness: 'opencode' };
  context.activeProviderKind = 'api';
  context.renderHarnesses();
  assert.equal(saved.hidden, true);
  assert.equal(saved.innerHTML, '');
  context.activeProviderKind = 'harness';
  context.renderHarnesses();
  assert.equal(saved.hidden, false);
  assert.match(saved.innerHTML, /data-harness-id="opencode"/);
  assert.doesNotMatch(saved.innerHTML, /data-harness-id="(?:codex|grok)"/);
});

test('successful account sign-in connects the same tool and refreshes the interface', async () => {
  let clickHandler;
  const calls = [];
  const feedback = { textContent: '', classList: { add() {}, remove() {} }, replaceChildren() {} };
  const button = { dataset: { harnessLogin: 'grok' }, disabled: false, hasAttribute: () => false };
  const context = vm.createContext({
    document: { addEventListener: (_, handler) => { clickHandler = handler; }, querySelector: () => feedback, createElement: () => ({ append() {} }), createTextNode: text => text },
    AbortController, setTimeout: () => 1, clearTimeout() {},
    api: async (url, options) => { calls.push([url, options.method, options.body]); return { connectionVersion: 3 }; },
    refresh: async () => { calls.push(['refresh']); }
  });
  vm.runInContext(await readFile(new URL('../public/harnesses.js', import.meta.url), 'utf8'), context);
  await clickHandler({ target: { closest: () => button } });
  assert.deepEqual(calls, [['/api/harnesses/grok/login', 'POST', undefined], ['/api/harnesses/grok', 'POST', '{"connectionVersion":3}'], ['refresh']]);
  assert.equal(feedback.textContent, 'Signed in and connected.');
  assert.equal(button.disabled, false);
});

test('a failed sign-in does not connect an account', async () => {
  let clickHandler;
  const calls = [];
  const feedback = { textContent: '', classList: { add() {}, remove() {} }, replaceChildren() {} };
  const button = { dataset: { harnessLogin: 'grok' }, disabled: false, hasAttribute: () => false };
  const context = vm.createContext({
    document: { addEventListener: (_, handler) => { clickHandler = handler; }, querySelector: () => feedback, createElement: () => ({ append() {} }), createTextNode: text => text },
    AbortController, setTimeout: () => 1, clearTimeout() {},
    api: async url => { calls.push(url); throw new Error('Sign-in cancelled'); }
  });
  vm.runInContext(await readFile(new URL('../public/harnesses.js', import.meta.url), 'utf8'), context);
  await clickHandler({ target: { closest: () => button } });
  assert.deepEqual(calls, ['/api/harnesses/grok/login']);
  assert.equal(feedback.textContent, 'Sign-in cancelled');
  assert.equal(button.disabled, false);
});

test('OpenCode Connect starts provider sign-in only when the installed tool has no available models', async () => {
  let clickHandler;
  const calls = [];
  const feedback = { textContent: '', classList: { add() {}, remove() {} }, replaceChildren() {} };
  const button = { dataset: { harnessConnect: 'opencode' }, disabled: false, hasAttribute: attribute => attribute === 'data-harness-connect' };
  let models = [];
  const context = vm.createContext({
    document: { addEventListener: (_, handler) => { clickHandler = handler; }, querySelector: () => feedback, createElement: () => ({ append() {} }), createTextNode: text => text },
    AbortController, setTimeout: () => 1, clearTimeout() {},
    api: async url => { calls.push(url); return url.endsWith('/login') ? { connectionVersion: 1 } : { harness: { version: 'opencode v2.5.1' }, models }; },
    refresh: async () => { calls.push('refresh'); }
  });
  vm.runInContext(await readFile(new URL('../public/harnesses.js', import.meta.url), 'utf8'), context);
  await clickHandler({ target: { closest: () => button } });
  assert.deepEqual(calls.splice(0), ['/api/harnesses/opencode', '/api/harnesses/opencode/login', '/api/harnesses/opencode', 'refresh']);
  models = [{ harnessId: 'opencode' }];
  await clickHandler({ target: { closest: () => button } });
  assert.deepEqual(calls, ['/api/harnesses/opencode', 'refresh']);
});
