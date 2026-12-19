import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { serveStaticAsset } from '../lib/static-assets.mjs';
import { createEvaluationFingerprints } from '../public/evaluation-fingerprints.mjs';
import { evaluateTaskOutput } from '../public/task-output-checks.mjs';

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

async function fetchAsset(pathname, method = 'GET') {
  const response = { status: 0, headers: {}, body: '' };
  const handled = await serveStaticAsset({
    method, pathname, publicDir,
    res: { writeHead(status, headers) { response.status = status; response.headers = headers; }, end(body) { response.body = body.toString(); } },
    securityHeaders: contentType => ({ 'content-type': contentType, 'x-content-type-options': 'nosniff' }),
    serveHtml() { throw new Error('Unexpected HTML route.'); }
  });
  return { handled, ...response };
}

test('evaluation UI and fingerprint module are both served from the current static allowlist', async () => {
  const ui = await fetchAsset('/evaluations-ui.js');
  const fingerprints = await fetchAsset('/evaluation-fingerprints.mjs');
  const shell = await fetchAsset('/control-shell.js');
  assert.equal(ui.handled, true);
  assert.equal(ui.status, 200);
  assert.match(ui.headers['content-type'], /javascript/);
  assert.match(ui.body, /HexiGridEvaluationsUi/);
  assert.match(ui.body, /evaluationCandidateInstructions/);
  assert.match(ui.body, /cases\.length \* selectedModelIds\.length \* variants/);
  assert.match(ui.body, /!run\.candidateInstructions/);
  assert.match(ui.body, /!previous\.candidateInstructions/);
  assert.match(ui.body, /evaluationIncludeSavedMemory/);
  assert.match(ui.body, /if \(\$\('#evaluationIncludeSavedMemory'\)\?\.checked === true\) payload\.includeSavedMemory = true/);
  assert.match(ui.body, /if \(\$\('#evaluationGroupChatContext'\)\?\.checked === true\) payload\.groupChatContext = true/);
  assert.match(ui.body, /saved-memory snapshot/);
  assert.match(ui.body, /data-evaluation-task-run/);
  assert.match(ui.body, /api\/evaluations\/task-result/);
  assert.match(ui.body, /No model will be contacted/);
  assert.equal(shell.status, 200);
  assert.match(shell.body, /evaluationGroupChatContext/);
  assert.match(shell.body, /not live room fan-out/);
  assert.equal(fingerprints.handled, true);
  assert.equal(fingerprints.status, 200);
  assert.match(fingerprints.headers['content-type'], /javascript/);
  assert.match(fingerprints.body, /createEvaluationFingerprints/);
  assert.equal((await fetchAsset('/evaluations-ui.js', 'POST')).handled, false);
});

test('evaluation data waits until the panel opens and successful retry clears the load error', async () => {
  const { body } = await fetchAsset('/evaluations-ui.js');
  const fields = new Map();
  let requests = 0;
  let unlocked = false;
  const document = {
    readyState: 'loading',
    addEventListener() {},
    querySelector(key) {
      if (!fields.has(key)) fields.set(key, {
        open: false, value: '', textContent: '', events: {},
        addEventListener(name, handler) { this.events[name] = handler; }
      });
      return fields.get(key);
    }
  };
  const context = vm.createContext({
    window: {}, document, state: { data: { agents: [] } },
    api: async route => {
      assert.equal(route, '/api/evaluations');
      requests++;
      if (!unlocked) throw Error('Sign in to this local HexiGrid workspace.');
      return { cases: [], runs: [] };
    }
  });
  vm.runInContext(body, context);
  const panel = document.querySelector('#evaluationPanel');
  const feedback = document.querySelector('#evaluationFeedback');
  panel.events.toggle({ currentTarget: panel });
  assert.equal(requests, 0);
  panel.open = true;
  panel.events.toggle({ currentTarget: panel });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests, 1);
  assert.match(feedback.textContent, /Could not load evaluations: Sign in/);
  unlocked = true;
  await context.window.HexiGridEvaluationsUi.load();
  assert.equal(requests, 2);
  assert.equal(feedback.textContent, '');
  assert.equal(document.querySelector('#evaluationRunAll').disabled, true);
});

test('Skills and Neural Map open the exact comparison once without running a model or resetting a selection', async () => {
  const { body } = await fetchAsset('/evaluations-ui.js');
  const nodes = new Map(), requests = [];
  let focused = '', generation = 0;
  const state = { activeView: 'skills', data: { agents: [{ id: 'one', name: 'One' }, { id: 'two', name: 'Two', model: 'local' }] } };
  const node = id => {
    if (!nodes.has(id)) nodes.set(id, {
      open: false, value: '', textContent: '', dataset: {}, events: {}, writes: 0,
      addEventListener(name, fn) { this.events[name] = fn; },
      matches: () => id === '#evaluationCandidateSkill', focus() { focused = id; }, scrollIntoView() {},
      set innerHTML(text) { this.html = text; this.writes++; this.value = text.match(/<option value="([^"]*)"/)?.[1] || '';
        this.options = [...text.matchAll(/<option value="([^"]*)"/g)].map(match => ({ value: match[1] })); }
    });
    return nodes.get(id);
  };
  const panel = node('#evaluationPanel'), result = node('run');
  result.dataset.evaluationRunId = 'run-two';
  const draft = { id: 'skill', revision: 2, baselineRevision: 1 };
  const context = vm.createContext({ window: {}, state, document: { readyState: 'loading', addEventListener() {},
    querySelector: node, querySelectorAll: () => [result] }, escapeHtml: String, agentListLabel: agent => agent.name,
    availableModels: () => [{ id: 'local', providerId: 'local', label: 'Local' }], showView(view) { state.activeView = view; },
    api: async (route, options) => {
      assert.equal(options, undefined);
      requests.push(route);
      if (route === '/api/evaluations') return { cases: [{ id: 'case', name: 'Example', input: 'Compare' }],
        runs: [{ id: 'run-two', startedAt: '2026-12-15', agentId: 'two', status: 'interrupted',
          results: [{ status: 'interrupted', verification: { passed: 1, total: 1 } }] }] };
      assert.equal(route, '/api/agents/two/skills?evaluation=1');
      return { choices: [{ skillId: 'skill', skillName: 'Procedure', previewDraft: true, revision: 2 + generation, baselineRevision: 1 }] };
    } });
  vm.runInContext(body, context);
  const ui = context.window.HexiGridEvaluationsUi;
  const opening = ui.open({ agentId: 'two', draft });
  panel.events.toggle({ currentTarget: panel });
  await opening;
  assert.equal(panel.open, true);
  assert.equal(state.activeView, 'tasks');
  assert.equal(node('#evaluationAgent').value, 'two');
  assert.equal(node('#evaluationCandidateSkill').value, 'skill|2|draft', node('#evaluationFeedback').textContent);
  assert.equal(focused, '#evaluationCandidateSkill');
  assert.match(node('#evaluationRunAll').textContent, /2 calls/);
  assert.match(node('#evaluationRuns').html, /Interrupted/);
  assert.equal(requests.length, 2);
  const writes = node('#evaluationRuns').writes;
  ui.render();
  assert.equal(node('#evaluationRuns').writes, writes);
  generation++;
  await ui.open({ agentId: 'two', draft });
  assert.equal(node('#evaluationCandidateSkill').value, '');
  assert.match(node('#evaluationFeedback').textContent, /draft has changed/);
  await ui.open({ agentId: 'two', runId: 'run-two' });
  assert.equal(focused, 'run');
  assert.equal(requests.length, 6);
});

test('the same pass count still identifies each repaired and newly broken case by ID', async () => {
  const { body } = await fetchAsset('/evaluations-ui.js');
  const compare = vm.runInNewContext(body.slice(body.indexOf('function compareCases('), body.indexOf('function taskChecksMatch(')) + '\ncompareCases');
  const row = (caseId, status) => ({ caseId, verification: { status } });
  const latest = [row('memory', 'failed'), row('handoff', 'passed')];
  const baseline = [row('handoff', 'failed'), row('memory', 'passed')];
  const labels = new Map();
  assert.equal(compare(baseline, latest, labels), '1 fixed · 1 new failure');
  assert.equal(labels.get(latest[0]), 'New failure');
  assert.equal(labels.get(latest[1]), 'Now passes');
  assert.equal(compare(baseline, baseline, labels), 'Same cases passed');
  assert.equal(compare(baseline, latest.slice(1), labels), '');
  const score = output => ({ caseId: 'delivery', verification: evaluateTaskOutput(
    { mustInclude: ['receipt'], mustAvoid: ['unconfirmed'] }, output, 0, { includeFailedChecks: true }) });
  const first = score('waiting'), next = score('unconfirmed receipt');
  assert.equal(first.verification.passed, next.verification.passed);
  assert.equal(compare([first], [next], labels), '1 check fixed · 1 newly failed check');
  assert.equal(labels.get(next), '1 check fixed · 1 newly failed check');
  assert.equal(compare([next], [next], labels), 'Same cases passed');
});

test('saved-memory evaluation cases have a different repeatability fingerprint', async () => {
  const base = { profile: { agent: { id: 'agent-test' }, settings: {} }, modelRoutes: [{ modelId: 'model-a' }],
    cases: [{ id: 'evaluation-case-12345678-abcd', name: 'Recall', input: 'What color?', verificationChecks: { mustInclude: ['blue'], mustAvoid: [] } }] };
  const withoutMemory = await createEvaluationFingerprints(base);
  const withMemory = await createEvaluationFingerprints({ ...base, cases: [{ ...base.cases[0], includeSavedMemory: true }] });
  const withGroupContext = await createEvaluationFingerprints({ ...base, cases: [{ ...base.cases[0], groupChatContext: true }] });
  const standalone = await createEvaluationFingerprints({ ...base, executionContext: 'standalone-browser' });
  assert.notEqual(withMemory.caseSetFingerprint, withoutMemory.caseSetFingerprint);
  assert.notEqual(withGroupContext.caseSetFingerprint, withoutMemory.caseSetFingerprint);
  assert.equal(withMemory.profileFingerprint, withoutMemory.profileFingerprint);
  assert.notEqual(standalone.profileFingerprint, withoutMemory.profileFingerprint, 'different prompt-building paths must not share a comparison cohort');
});
