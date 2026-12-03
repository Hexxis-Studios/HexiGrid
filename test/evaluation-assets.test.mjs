import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { serveStaticAsset } from '../lib/static-assets.mjs';
import { createEvaluationFingerprints } from '../public/evaluation-fingerprints.mjs';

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
