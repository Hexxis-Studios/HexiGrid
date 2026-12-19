import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { setWorkspaceGoal } from '../lib/workspace-preferences.mjs';

const source = file => readFile(new URL(`../public/${file}`, import.meta.url), 'utf8');
const [app, standalone] = await Promise.all([source('app.js'), source('standalone-runtime.js')]);
const form = app.slice(app.indexOf('$("#goalForm").addEventListener'), app.indexOf("$('#rulesAgent').addEventListener"));
const helper = standalone.slice(standalone.indexOf('  const now ='), standalone.indexOf('  const bodyOf ='));
const setStandaloneGoal = vm.runInNewContext(`${helper}\nsetStandaloneWorkspaceGoal`, { crypto });

function submitTitle(settings, title, save) {
  let submit;
  const input = { value: title };
  const goalForm = { addEventListener(type, handler) { assert.equal(type, 'submit'); submit = handler; } };
  vm.runInNewContext(form, {
    state: { data: { settings } },
    $: selector => selector === '#goalForm' ? goalForm : input,
    updateSettings: ({ activeGoal }) => save(settings, activeGoal, new Date().toISOString()),
    notify: message => message
  });
  return submit({ preventDefault() {} });
}

for (const [runtime, save] of [['desktop', setWorkspaceGoal], ['standalone', setStandaloneGoal]]) {
  for (const status of ['active', 'paused', 'complete']) {
    test(`${runtime} goal form preserves ${status} status on rename and rejects a blank title`, () => {
      const original = { id: 'goal-1', title: 'Draft', status, description: 'Keep these notes',
        createdAt: '2026-01-01T00:00:00Z', completedAt: status === 'complete' ? '2026-01-02T00:00:00Z' : null };
      const settings = { activeGoal: original, goalHistory: [] };
      const task = { goalId: original.id };
      const saved = submitTitle(settings, '  Final  ', save);
      assert.equal(saved.id, task.goalId);
      assert.equal(saved.title, 'Final');
      assert.equal(saved.status, status);
      assert.equal(saved.createdAt, original.createdAt);
      assert.equal(saved.completedAt, original.completedAt);
      assert.equal(saved.description, original.description);
      submitTitle(settings, '   ', save);
      assert.equal(settings.activeGoal, saved);
      assert.equal(settings.goalHistory.length, 0);
      save(settings, { title: '' }, new Date().toISOString());
      assert.equal(settings.activeGoal.status, 'idle');
      assert.equal(settings.goalHistory[0].id, task.goalId);
      assert.equal(settings.goalHistory[0].title, 'Final');
    });
  }
}
