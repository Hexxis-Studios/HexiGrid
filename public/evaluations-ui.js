(() => {
  const $ = selector => document.querySelector(selector);
  let cases = [];
  let runs = [];
  let pending = false;
  let selectedModelIds = [];
  let skillRevisionChoices = [];
  let skillChoicesForAgent = '';
  let loadGeneration = 0, openingFromRecord = false;
  // Keep focus, expanded examples and task selections during unrelated shell refreshes.
  const renderedMarkup = new WeakMap();
  function updateMarkup(node, html) {
    if (renderedMarkup.get(node) === html) return;
    node.innerHTML = html;
    renderedMarkup.set(node, html);
  }

  function directModels() {
    return (typeof availableModels === 'function' ? availableModels() : []).filter(item => item.providerId && !item.browser && !item.androidApp);
  }

  function candidateInstructions() {
    return String($('#evaluationCandidateInstructions')?.value || '').normalize('NFC').trim();
  }

  function candidateSkill() {
    if (skillChoicesForAgent !== $('#evaluationAgent')?.value) return null;
    const [skillId, revision, mode] = String($('#evaluationCandidateSkill')?.value || '').split('|');
    return skillId && Number.isSafeInteger(Number(revision)) ? { skillId, revision: Number(revision),
      ...(mode === 'draft' ? { previewDraft: true } : {}) } : null;
  }

  function candidateProfile() {
    const profile = {};
    for (const field of ['personality', 'specialties', 'rules']) {
      const enabled = document.querySelector(`[data-evaluation-profile-field="${field}"]`)?.checked === true;
      if (!enabled) continue;
      const value = String(document.querySelector(`[data-evaluation-profile-value="${field}"]`)?.value || '').normalize('NFC');
      profile[field] = field === 'specialties' ? value.split(/\r?\n/).map(item => item.trim()).filter(Boolean) : value;
    }
    return Object.keys(profile).length ? profile : null;
  }

  let skillListGeneration = 0;
  async function loadSkillRevisionChoices(agentId) {
    const generation = ++skillListGeneration;
    const selector = $('#evaluationCandidateSkill');
    const sameAgent = agentId === skillChoicesForAgent;
    skillChoicesForAgent = agentId;
    if (!selector) return;
    const defaultOption = '<option value="">Current skills only</option>';
    if (!sameAgent || !agentId) {
      skillRevisionChoices = [];
      updateMarkup(selector, defaultOption);
      selector.value = '';
    }
    if (!agentId) return;
    try {
      const result = await api(`/api/agents/${encodeURIComponent(agentId)}/skills?evaluation=1`);
      if (generation !== skillListGeneration || agentId !== $('#evaluationAgent')?.value) return;
      if (!Array.isArray(result.choices)) throw new Error('Missing skill choices');
      const lastSelection = selector.value;
      skillRevisionChoices = result.choices;
      updateMarkup(selector, defaultOption + skillRevisionChoices.map(item => {
        const revision = item.previewDraft ? `Draft ${item.revision} vs approved ${item.baselineRevision}` : `Revision ${item.revision}`;
        return `<option value="${escapeHtml(item.skillId)}|${item.revision}${item.previewDraft ? '|draft' : ''}">${escapeHtml(item.skillName)} · ${escapeHtml(revision)}</option>`;
      }).join(''));
      if (lastSelection && [...selector.options].some(item => item.value === lastSelection)) selector.value = lastSelection;
      else if (lastSelection) $('#evaluationFeedback').textContent = 'The skill changed. Choose a current version before comparing again.';
    } catch {
      if (generation !== skillListGeneration || agentId !== $('#evaluationAgent')?.value) return;
      skillRevisionChoices = [];
      updateMarkup(selector, defaultOption);
      selector.value = '';
      if ($('#evaluationFeedback')) $('#evaluationFeedback').textContent = 'Saved skill revisions are unavailable for this agent in the current owner session.';
    }
    render();
  }

  function caseCheckLines(selector) {
    return $(selector).value.split(/\r?\n/).map(value => value.trim()).filter(Boolean);
  }

  function compareCases(baseline, latest, labels) {
    const before = new Map(baseline.map(row => [row.caseId, row.verification]));
    if (!latest.length || before.size !== latest.length || latest.some(row => !before.has(row.caseId))) return '';
    let fixed = 0, regressed = 0, repairedChecks = 0, brokenChecks = 0;
    const checkChanges = (repaired, broken) => [
      repaired && `${repaired} check${repaired === 1 ? '' : 's'} fixed`,
      broken && `${broken} newly failed check${broken === 1 ? '' : 's'}`
    ].filter(Boolean).join(' · ');
    for (const row of latest) {
      const prior = before.get(row.caseId);
      if (row.verification.status === prior.status) {
        if (prior.status === 'failed' && Array.isArray(prior.failedChecks) && Array.isArray(row.verification.failedChecks)) {
          const repaired = prior.failedChecks.filter(key => !row.verification.failedChecks.includes(key)).length;
          const broken = row.verification.failedChecks.filter(key => !prior.failedChecks.includes(key)).length;
          repairedChecks += repaired;
          brokenChecks += broken;
          if (repaired || broken) labels.set(row, checkChanges(repaired, broken));
        }
        continue;
      }
      if (row.verification.status === 'passed') {
        fixed++;
        labels.set(row, 'Now passes');
      } else {
        regressed++;
        labels.set(row, 'New failure');
      }
    }
    return [fixed && `${fixed} fixed`, regressed && `${regressed} new failure${regressed === 1 ? '' : 's'}`,
      checkChanges(repairedChecks, brokenChecks)]
      .filter(Boolean).join(' · ') || 'Same cases passed';
  }

  function taskChecksMatch(left, right) {
    const normalize = value => ({
      mustInclude: Array.isArray(value?.mustInclude) ? value.mustInclude : [],
      mustAvoid: Array.isArray(value?.mustAvoid) ? value.mustAvoid : []
    });
    return JSON.stringify(normalize(left)) === JSON.stringify(normalize(right));
  }

  function matchingVerifiedTasks(item, agentId) {
    if (state.data?.bridge?.standaloneBrowser) return [];
    return (state.data?.tasks || []).filter(task => task.kind === 'assignment' && task.agentId === agentId
      && task.prompt === item.input && task.status === 'completed' && task.review?.verdict === 'verified'
      && task.review?.reviewerAgentId && task.lastRunId && task.review?.runId
      && taskChecksMatch(task.verificationChecks, item.verificationChecks));
  }

  function comparableRun(previousRuns, run, modelId) {
    // Only fully completed runs are valid baselines. A partial run may contain
    // a passing subset and would make its delta look better or worse by chance.
    if (run.candidateInstructions || run.candidateProfile || run.candidateSkill || !run.comparisonComplete || !run.profileFingerprint || !run.caseSetFingerprint || !run.modelRouteFingerprints?.[modelId]) return null;
    return previousRuns.find(previous => previous.agentId === run.agentId
      && !previous.candidateInstructions && !previous.candidateProfile && !previous.candidateSkill
      && previous.comparisonComplete
      && previous.profileFingerprint === run.profileFingerprint
      && previous.caseSetFingerprint === run.caseSetFingerprint
      && JSON.stringify(previous.memoryContextFingerprints || {}) === JSON.stringify(run.memoryContextFingerprints || {})
      && previous.modelRouteFingerprints?.[modelId] === run.modelRouteFingerprints[modelId]
      && (previous.results || []).some(result => (result.model || previous.model) === modelId && result.verification));
  }

  function comparisonCohort(run) {
    return JSON.stringify({ agentId: run.agentId, profile: run.profileFingerprint, cases: run.caseSetFingerprint,
      memory: run.memoryContextFingerprints || {}, routes: run.modelRouteFingerprints });
  }

  function renderTrend(agentId) {
    const completed = runs.filter(run => run.agentId === agentId && !run.candidateInstructions && !run.candidateProfile && !run.candidateSkill && run.comparisonComplete
      && run.profileFingerprint && run.caseSetFingerprint && run.modelRouteFingerprints
      && Object.keys(run.modelRouteFingerprints).length
      && (run.results || []).some(result => result.verification));
    const anchor = completed[0];
    if (!anchor) return '<p class="evaluation-trend-empty">Run a fully checked evaluation to establish a trend baseline.</p>';
    // Keep this view to one exact comparison cohort. It never combines changed
    // guidance, cases, or routes into a single misleading score.
    const cohort = completed.filter(run => comparisonCohort(run) === comparisonCohort(anchor)).slice(0, 8).reverse();
    if (cohort.length < 2) return `<p class="evaluation-trend-empty">One comparable run recorded. A trend appears after the next run with the same guidance, cases, and model routes.</p>`;
    const points = cohort.map((run, index) => {
      const checked = (run.results || []).filter(result => result.verification);
      const passed = checked.filter(result => result.verification.status === 'passed').length;
      const percent = checked.length ? Math.round(passed / checked.length * 100) : 0;
      return { run, index, passed, total: checked.length, percent };
    });
    const width = 560, height = 132, insetX = 18, insetY = 14;
    const coords = points.map(point => ({
      ...point,
      x: insetX + point.index * ((width - insetX * 2) / Math.max(1, points.length - 1)),
      y: height - insetY - point.percent * ((height - insetY * 2) / 100)
    }));
    const line = coords.map(point => `${point.x},${point.y}`).join(' ');
    const labels = coords.map(point => `<span><time>${escapeHtml(new Date(point.run.startedAt).toLocaleDateString())}</time><strong>${point.percent}%</strong><small>${point.passed}/${point.total} replies</small></span>`).join('');
    return `<div class="evaluation-trend-chart"><svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Comparable evaluation replies that passed over the last ${points.length} runs, from ${points[0].percent} percent to ${points.at(-1).percent} percent."><path class="evaluation-trend-gridline" d="M${insetX} ${height - insetY} H${width - insetX} M${insetX} ${height / 2} H${width - insetX} M${insetX} ${insetY} H${width - insetX}"/><polyline points="${line}"/><g>${coords.map(point => `<circle cx="${point.x}" cy="${point.y}" r="4"><title>${point.percent}% · ${point.passed}/${point.total} replies · ${escapeHtml(new Date(point.run.startedAt).toLocaleString())}</title></circle>`).join('')}</g></svg><div class="evaluation-trend-labels">${labels}</div><small class="evaluation-trend-caption">Share of replies that passed all checks under the same conditions</small></div>`;
  }

  function render() {
    const root = $('#evaluationPanel');
    if (!root?.open) return;
    const agents = state.data?.agents || [];
    const selector = $('#evaluationAgent');
    const selectedId = selector.value;
    selector.disabled = pending;
    updateMarkup(selector, agents.map(agent => `<option value="${escapeHtml(agent.id)}">${escapeHtml(agentListLabel(agent))} · ${escapeHtml(agent.model || 'default model')}</option>`).join('') || '<option value="">Add an agent first</option>');
    if (agents.some(agent => agent.id === selectedId)) selector.value = selectedId;
    const modelChoices = $('#evaluationModels');
    const models = directModels();
    selectedModelIds = selectedModelIds.filter(id => models.some(item => item.id === id));
    const selectedAgent = agents.find(agent => agent.id === selector.value) || agents[0];
    const defaultModelId = selectedAgent?.model || state.data?.settings?.model || '';
    if (!selectedModelIds.length && models.length) selectedModelIds = [models.some(item => item.id === defaultModelId) ? defaultModelId : models[0].id];
    if (modelChoices) updateMarkup(modelChoices, models.map(item => `<label class="evaluation-model-option"><input type="checkbox" data-evaluation-model value="${escapeHtml(item.id)}" ${selectedModelIds.includes(item.id) ? 'checked' : ''} ${pending ? 'disabled' : ''}><span>${escapeHtml(item.label || item.id)}</span></label>`).join('') || '<div class="evaluation-model-empty"><p>No direct API model is connected yet. This evaluation runner needs a provider with a direct model route.</p><button class="secondary-button" type="button" data-view-target="providers">Open AI providers</button></div>');
    const variants = candidateInstructions() || candidateProfile() || candidateSkill() ? 2 : 1;
    const totalCalls = cases.length * selectedModelIds.length * variants;
    $('#evaluationRunAll').textContent = `Run saved cases (${totalCalls} call${totalCalls === 1 ? '' : 's'})`;
    $('#evaluationRunAll').disabled = pending || cases.length === 0 || agents.length === 0 || selectedModelIds.length === 0 || totalCalls > 20;
    if ($('#evaluationCandidateInstructions')) $('#evaluationCandidateInstructions').disabled = pending;
    if ($('#evaluationCandidateSkill')) $('#evaluationCandidateSkill').disabled = pending;
    for (const field of ['personality', 'specialties', 'rules']) {
      const checkbox = document.querySelector(`[data-evaluation-profile-field="${field}"]`);
      const input = document.querySelector(`[data-evaluation-profile-value="${field}"]`);
      if (checkbox) checkbox.disabled = pending;
      if (input) input.disabled = pending || checkbox?.checked !== true;
    }
    updateMarkup($('#evaluationCases'), cases.map(item => {
      const checks = item.verificationChecks || { mustInclude: [], mustAvoid: [] };
      const taskOptions = matchingVerifiedTasks(item, selectedAgent?.id);
      const taskCheck = state.data?.bridge?.standaloneBrowser
        ? '<p class="evaluation-task-note">Task-result checks are available when connected to the desktop Tasks runner.</p>'
        : `<label class="evaluation-task-choice">Already verified Tasks result<select data-evaluation-task-choice="${escapeHtml(item.id)}"><option value="">Choose a matching verified assignment</option>${taskOptions.map(task => `<option value="${escapeHtml(task.id)}">${escapeHtml(task.name)} · ${escapeHtml((agents.find(agent => agent.id === task.review.reviewerAgentId)?.name) || 'reviewed')}</option>`).join('')}</select></label><button class="secondary-button" type="button" data-evaluation-task-run="${escapeHtml(item.id)}" ${pending || !taskOptions.length ? 'disabled' : ''}>Check verified task result</button><small>Uses a Tasks assignment with the same agent, prompt, and checks after independent VERIFIED review. It makes no model call.</small>`;
      return `<article class="evaluation-case"><div><strong>${escapeHtml(item.name)}</strong><small>${(checks.mustInclude?.length || 0) + (checks.mustAvoid?.length || 0)} literal checks${item.includeSavedMemory ? ' · saved memory included' : ''}${item.groupChatContext ? ' · group transcript' : ''}</small></div><details><summary>Prompt and checks</summary><p>${escapeHtml(item.input)}</p>${item.includeSavedMemory ? '<p>This case reads the selected agent’s current HexiGrid memories and sends relevant text to the chosen model.</p>' : ''}${item.groupChatContext ? '<p>This applies group-chat reply rules, including [NO_REPLY]. It evaluates this one agent only; it does not run a live room.</p>' : ''}${checks.mustInclude?.length ? `<p>Must include: ${checks.mustInclude.map(escapeHtml).join(' · ')}</p>` : ''}${checks.mustAvoid?.length ? `<p>Must avoid: ${checks.mustAvoid.map(escapeHtml).join(' · ')}</p>` : ''}</details><div class="provider-actions"><button class="secondary-button" type="button" data-evaluation-run-case="${escapeHtml(item.id)}" ${pending || !agents.length || !selectedModelIds.length ? 'disabled' : ''}>Run this case</button><button class="ghost-button" type="button" data-evaluation-delete="${escapeHtml(item.id)}" ${pending ? 'disabled' : ''}>Remove</button></div><div class="evaluation-task-check">${taskCheck}</div></article>`;
    }).join('') || '<p class="empty-state">No cases yet. Save a prompt and at least one reply check to start a small local evaluation set.</p>');
    const trend = renderTrend(selector.value || selectedAgent?.id || '');
    const labelsByModel = new Map(models.map(item => [item.id, item.label]));
    const runCards = runs.map((run, runIndex) => {
      const changes = new Map();
      const agent = agents.find(item => item.id === run.agentId);
      const previousRuns = runs.slice(runIndex + 1).filter(item => item.agentId === run.agentId);
      const modelsUsed = Array.isArray(run.models) && run.models.length ? run.models : (run.model ? [run.model] : []);
      const modelLabels = modelsUsed.map(id => labelsByModel.get(id) || id);
      const score = run.taskCompletion
        ? `Tasks runner · ${run.results?.[0]?.verification?.passed ?? 0}/${run.results?.[0]?.verification?.total ?? 0} checks · independently verified`
        : !run.comparisonComplete ? ''
        : modelsUsed.map((id, index) => {
        const checksFor = variant => (run.results || []).filter(result => (result.model || run.model) === id && (result.variant || 'current') === variant && result.verification);
        if (run.candidateInstructions || run.candidateProfile || run.candidateSkill) {
          const current = checksFor('current'), candidate = checksFor('candidate');
          if (!current.length && !candidate.length) return '';
          const currentPassed = current.filter(result => result.verification.status === 'passed').length;
          const candidatePassed = candidate.filter(result => result.verification.status === 'passed').length;
          const change = compareCases(current, candidate, changes);
          return `${modelLabels[index]} · current ${currentPassed}/${current.length} · candidate ${candidatePassed}/${candidate.length}${change ? ' · ' + change : ''}`;
        }
        const checks = checksFor('current');
        const passed = checks.filter(result => result.verification.status === 'passed').length;
        if (!checks.length) return '';
        const previous = comparableRun(previousRuns, run, id);
        const change = previous && compareCases(previous.results.filter(row => (row.model || previous.model) === id), checks, changes);
        return `${modelLabels[index]} · ${passed}/${checks.length} cases${change ? ' · ' + change + ' vs prior matching run' : ''}`;
      }).filter(Boolean).join(' · ');
      const hasFingerprint = Boolean(run.profileFingerprint && run.caseSetFingerprint);
      const hasCandidate = Boolean(run.candidateInstructions || run.candidateProfile || run.candidateSkill);
      const hasComparableRun = !hasCandidate && modelsUsed.some(id => comparableRun(previousRuns, run, id));
      const baselineRuns = previousRuns.filter(item => !item.candidateInstructions && !item.candidateProfile && !item.candidateSkill);
      const hasLegacyRun = baselineRuns.some(item => !item.profileFingerprint || !item.caseSetFingerprint);
      const comparisonBasis = run.taskCompletion ? 'This uses the existing Tasks result and its separate reviewer verdict. It makes no model call.'
        : !run.comparisonComplete ? 'Incomplete results. Only fully checked runs count toward comparisons.'
        : hasCandidate ? 'Compared the same cases on the same models. Candidate results stay separate from the trend.'
        : !hasFingerprint ? 'Comparison basis not recorded for this run.'
          : hasComparableRun ? 'Per-model deltas use the same agent guidance, cases, model route, and saved-memory snapshot.'
          : hasLegacyRun ? 'Earlier runs predate comparison fingerprints; this run establishes a baseline.'
            : previousRuns.length ? 'No prior run has the same agent guidance, cases, and model route.'
              : 'First run with a recorded comparison basis.';
      const details = (run.results || []).map(result => { const memoryFingerprint = run.memoryContextFingerprints?.[result.caseId]; return `<details class="evaluation-result"><summary>${result.variant === 'candidate' ? 'Candidate' : result.variant === 'task' ? 'Tasks runner' : 'Current'} · ${escapeHtml(labelsByModel.get(result.model || run.model) || result.model || run.model || '')} · ${escapeHtml(result.caseName || cases.find(item => item.id === result.caseId)?.name || 'Case')} · ${escapeHtml(result.status === 'interrupted' ? 'Interrupted' : result.verification ? `${result.verification.passed}/${result.verification.total} checks` : result.status)}${changes.has(result) ? ' · ' + changes.get(result) : ''}</summary>${result.taskId ? `<small>Task ${escapeHtml(result.taskId)} · run ${escapeHtml(result.taskRunId || '')} · review ${escapeHtml(result.reviewRunId || '')} by ${escapeHtml((state.data?.agents || []).find(item => item.id === result.reviewerAgentId)?.name || 'review agent')}</small>` : ''}${memoryFingerprint ? `<small>Saved-memory snapshot: ${escapeHtml(memoryFingerprint.slice(0, 12))}</small>` : ''}${result.error ? `<p>${escapeHtml(result.error)}</p>` : ''}${result.output ? `<pre>${escapeHtml(result.output)}</pre>` : ''}</details>`; }).join('');
      const runKind = run.taskCompletion ? 'Verified Tasks result' : run.candidateSkill?.previewDraft
        ? `Approved skill ${run.candidateSkill.baselineRevision} vs draft ${run.candidateSkill.revision}`
        : run.candidateSkill ? `Current vs skill revision ${run.candidateSkill.revision}` : run.candidateProfile ? 'Current vs candidate profile' : run.candidateInstructions ? 'Current vs candidate instructions' : '';
      const candidateProfileDetails = run.candidateProfile ? `<details class="evaluation-candidate-used"><summary>Candidate profile fields used</summary><pre>${escapeHtml(JSON.stringify(run.candidateProfile, null, 2))}</pre></details>` : '';
      const profileAction = run.profileChange?.status === 'active'
        ? run.profileChange.kind === 'skill'
          ? `<div class="provider-actions"><button class="secondary-button" type="button" data-evaluation-profile-action="rollback" data-evaluation-profile-run="${escapeHtml(run.id)}" ${pending ? 'disabled' : ''}>Roll back skill revision ${escapeHtml(run.profileChange.activatedRevision || run.profileChange.revision)}</button></div><small>Rollback appends the saved prior skill as a new version, only while this is still its current revision.</small>`
          : `<div class="provider-actions"><button class="secondary-button" type="button" data-evaluation-profile-action="rollback" data-evaluation-profile-run="${escapeHtml(run.id)}" ${pending ? 'disabled' : ''}>Roll back profile revision ${run.profileChange.revision}</button></div><small>Rollback restores only these fields, and only while they still match the activated revision.</small>`
        : run.profileChange?.status === 'rolled_back'
          ? run.profileChange.kind === 'skill'
            ? `<small>Skill revision ${escapeHtml(run.profileChange.activatedRevision || run.profileChange.revision)} was rolled back by appending revision ${escapeHtml(run.profileChange.rollbackRevision || '')}.</small>`
            : `<small>Profile revision ${escapeHtml(run.profileChange.revision)} was rolled back ${escapeHtml(run.profileChange.rolledBackAt ? new Date(run.profileChange.rolledBackAt).toLocaleString() : '')}.</small>`
          : run.candidateSkillReady
            ? `<div class="provider-actions"><button class="secondary-button" type="button" data-evaluation-profile-action="activate" data-evaluation-profile-run="${escapeHtml(run.id)}" ${pending ? 'disabled' : ''}>Activate tested skill revision</button></div><small>Every candidate literal check passed. Activation appends a new owner-approved version to the existing skill history; checks do not prove truth or quality.</small>`
            : run.candidateProfileReady
              ? `<div class="provider-actions"><button class="secondary-button" type="button" data-evaluation-profile-action="activate" data-evaluation-profile-run="${escapeHtml(run.id)}" ${pending ? 'disabled' : ''}>Activate tested candidate</button></div><small>All candidate literal checks passed. Activation makes these profile fields current; this is a regression signal, not a truth or quality guarantee.</small>` : '';
      return `<article class="evaluation-run" data-evaluation-run-id="${escapeHtml(run.id)}"><div><strong>${escapeHtml(run.status)}</strong><small>${escapeHtml(agent?.name || 'Agent')} · ${escapeHtml(modelLabels.join(' vs. ') || run.model || '')}${runKind ? ` · ${escapeHtml(runKind)}` : ''}</small></div><p>${escapeHtml(new Date(run.startedAt).toLocaleString())}${score ? ` · ${escapeHtml(score)}` : ''}</p>${run.candidateInstructions ? `<details class="evaluation-candidate-used"><summary>Candidate instructions used</summary><pre>${escapeHtml(run.candidateInstructions)}</pre></details>` : ''}${candidateProfileDetails}${profileAction}<small class="evaluation-comparison">${escapeHtml(comparisonBasis)}</small>${details}</article>`;
    }).join('') || '<p class="empty-state">No evaluation runs recorded.</p>';
    updateMarkup($('#evaluationRuns'), `<section class="evaluation-trend" aria-label="Evaluation trend"><div class="eyebrow">COMPARABLE HISTORY</div>${trend}</section>${runCards}`);
  }

  async function load() {
    const generation = ++loadGeneration;
    const feedback = $('#evaluationFeedback');
    try {
      const result = await api('/api/evaluations');
      if (generation !== loadGeneration) return false;
      if (feedback?.textContent.startsWith('Could not load evaluations:')) feedback.textContent = '';
      cases = Array.isArray(result.cases) ? result.cases : [];
      runs = Array.isArray(result.runs) ? result.runs : [];
      render();
      const agent = (state.data?.agents || []).find(item => item.id === $('#evaluationAgent')?.value);
      await loadSkillRevisionChoices(agent?.id || '');
      return generation === loadGeneration;
    } catch (error) {
      if (generation === loadGeneration && feedback) feedback.textContent = `Could not load evaluations: ${error.message}`;
      return false;
    }
  }

  async function open({ agentId, draft, runId }) {
    const panel = $('#evaluationPanel');
    if (!panel || !state.data?.agents?.some(agent => agent.id === agentId)) return;
    showView('tasks');
    if (!panel.open) {
      openingFromRecord = true;
      panel.open = true;
    }
    const feedback = $('#evaluationFeedback');
    if (pending) {
      feedback.textContent = 'An evaluation is running. Finish it before opening another comparison.';
      panel.scrollIntoView({ block: 'start' });
      return;
    }
    render();
    const picker = $('#evaluationAgent');
    if (picker.value !== agentId) {
      picker.value = agentId;
      selectedModelIds = [];
    }
    const selector = $('#evaluationCandidateSkill');
    selector.value = '';
    feedback.textContent = '';
    render();
    if (!await load() || !panel.open || state.activeView !== 'tasks' || picker.value !== agentId) return;
    let target;
    if (draft) {
      const matching = skillRevisionChoices.some(item => item.skillId === draft.id && item.previewDraft &&
        item.revision === draft.revision && item.baselineRevision === draft.baselineRevision);
      if (matching) {
        selector.value = draft.id + '|' + draft.revision + '|draft';
        feedback.textContent = cases.length
          ? 'Choose the examples to compare. Review the draft and model before running.'
          : 'Save an example that failed and one that already worked to compare the two versions.';
        render();
        target = cases.length ? selector : $('#evaluationName');
      } else if (!feedback.textContent) feedback.textContent = 'This draft has changed. Refresh Skills and review the current version.';
    } else if (runId) {
      target = [...document.querySelectorAll('#evaluationRuns [data-evaluation-run-id]')]
        .find(row => row.dataset.evaluationRunId === runId);
      if (!target) feedback.textContent = 'This evaluation is no longer in the saved history.';
    }
    const focus = target || feedback;
    if (!focus.matches('select,input')) focus.tabIndex = -1;
    focus.scrollIntoView({ block: 'center' });
    focus.focus({ preventScroll: true });
  }

  async function withPolicyApproval(request, title, message, approved = false) {
    try { return await request(approved); }
    catch (error) {
      if (!approved && error.body?.approvalRequired && window.hexigridModal && await window.hexigridModal({ title, message: `${message}\n\n${error.message}`, accept: 'Approve once' })) return withPolicyApproval(request, title, message, true);
      throw error;
    }
  }

  $('#evaluationCaseForm')?.addEventListener('submit', async event => {
    event.preventDefault();
    if (pending) return;
    pending = true; render();
    $('#evaluationFeedback').textContent = 'Saving this case in the encrypted local workspace…';
    try {
      const payload = { name: $('#evaluationName').value, input: $('#evaluationInput').value, verificationChecks: { mustInclude: caseCheckLines('#evaluationMustInclude'), mustAvoid: caseCheckLines('#evaluationMustAvoid') } };
      if ($('#evaluationIncludeSavedMemory')?.checked === true) payload.includeSavedMemory = true;
      if ($('#evaluationGroupChatContext')?.checked === true) payload.groupChatContext = true;
      await withPolicyApproval(approved => api('/api/evaluations/cases', { method: 'POST', body: JSON.stringify({ ...payload, ...(approved ? { approved: true } : {}) }) }), 'Approve local evaluation data?', 'Save this prompt, its expected-output checks, and its saved-memory setting in this encrypted workspace?');
      $('#evaluationName').value = ''; $('#evaluationInput').value = ''; $('#evaluationMustInclude').value = ''; $('#evaluationMustAvoid').value = ''; if ($('#evaluationIncludeSavedMemory')) $('#evaluationIncludeSavedMemory').checked = false; if ($('#evaluationGroupChatContext')) $('#evaluationGroupChatContext').checked = false;
      $('#evaluationFeedback').textContent = 'Case saved. It will not contact a model until you run it.';
      await load();
    } catch (error) { $('#evaluationFeedback').textContent = error.message; }
    finally { pending = false; render(); }
  });

  async function runCaseIds(caseIds) {
    if (pending || !caseIds.length) return;
    const agentId = $('#evaluationAgent').value;
    const agent = (state.data?.agents || []).find(item => item.id === agentId);
    const models = directModels().filter(item => selectedModelIds.includes(item.id));
    const modelIds = models.map(item => item.id);
    const candidate = candidateInstructions();
    const profileCandidate = candidateProfile();
    const skillCandidate = candidateSkill();
    if ((candidate || profileCandidate) && skillCandidate) { $('#evaluationFeedback').textContent = 'Choose a candidate profile change or a skill revision, not both.'; return; }
    if (!agent || !modelIds.length) { $('#evaluationFeedback').textContent = 'Choose an agent and at least one direct API model.'; return; }
    const hasCandidate = Boolean(candidate || profileCandidate || skillCandidate);
    const modelCalls = caseIds.length * modelIds.length * (hasCandidate ? 2 : 1);
    if (modelCalls > 20) { $('#evaluationFeedback').textContent = `This selection makes ${modelCalls} model calls${hasCandidate ? ' across current and candidate variants' : ''}. Each run is limited to 20; select fewer cases or models.`; return; }
    pending = true; render();
    const modelLabels = models.map(item => item.label || item.id);
    const skillName = skillCandidate ? skillRevisionChoices.find(item => item.skillId === skillCandidate.skillId && item.revision === skillCandidate.revision)?.skillName : '';
    const selectedCases = cases.filter(item => caseIds.includes(item.id));
    const includesSavedMemory = selectedCases.some(item => item.includeSavedMemory === true);
    const includesGroupContext = selectedCases.some(item => item.groupChatContext === true);
    const changedProfileFields = [...Object.keys(profileCandidate || {}), ...(candidate ? ['instructions'] : [])];
    const transmission = `This sends ${caseIds.length} saved test prompt${caseIds.length === 1 ? '' : 's'} in ${modelCalls} total model call${modelCalls === 1 ? '' : 's'} to ${modelLabels.join(', ')}. ${changedProfileFields.length ? `Each prompt runs once with the current profile and once with a candidate profile changing ${changedProfileFields.join(', ')}. ` : skillCandidate ? `Each prompt runs once with current skills and once with ${skillName || 'the selected skill'} revision ${skillCandidate.revision}, replacing only that skill when relevant. ` : ''}${agent.name}’s other profile context and the current shared goal are included. ${includesSavedMemory ? 'Cases marked for memory evaluation retrieve relevant saved HexiGrid memory and send it to the selected model; each exact memory prompt is fingerprinted for comparison.' : 'Stored memories are excluded.'} ${includesGroupContext ? 'Group cases apply the one-agent group response rules to the supplied transcript, including [NO_REPLY]; they do not run room fan-out.' : ''} Tools and Workspace files are excluded. Provider usage may be metered; results and candidate text stay in encrypted local state.`;
    try {
      let review = transmission;
      if (skillCandidate?.previewDraft) {
        const result = await api(`/api/agents/${encodeURIComponent(agentId)}/skills/${encodeURIComponent(skillCandidate.skillId)}?review=1`);
        const draft = result.skill;
        if (!/^[a-f0-9]{64}$/.test(result.reviewFingerprint) || draft?.id !== skillCandidate.skillId || draft.revision !== skillCandidate.revision ||
            draft.verification !== 'unverified' || draft.status !== 'active')
          throw new Error('The draft changed. Review the latest version before comparing.');
        skillCandidate.reviewFingerprint = result.reviewFingerprint;
        review = `Review this unverified draft before sending it to ${modelLabels.join(', ')}. It stays out of ordinary replies until you activate it.\n\n${draft.name}\n${draft.whenToUse}\n${draft.procedure}\n${draft.successCheck}\n\n${transmission}`;
      }
      const confirm = window.hexigridModal
        ? await window.hexigridModal({ title: `Run ${modelCalls} model call${modelCalls === 1 ? '' : 's'}?`, message: review, accept: 'Run evaluation' })
        : window.confirm(review);
      if (!confirm) { $('#evaluationFeedback').textContent = 'Run cancelled. No model was contacted.'; return; }
      $('#evaluationFeedback').textContent = `Running ${modelCalls} model calls sequentially…`;
      const result = await withPolicyApproval(approved => api('/api/evaluations/run', { method: 'POST', body: JSON.stringify({ agentId, modelIds, caseIds, ...(candidate ? { candidateInstructions: candidate } : {}), ...(profileCandidate ? { candidateProfile: profileCandidate } : {}), ...(skillCandidate ? { candidateSkill: skillCandidate } : {}), ...(approved ? { approved: true } : {}) }) }), 'Approve evaluation model calls?', transmission, true);
      if (result.run) runs = [result.run, ...runs.filter(item => item.id !== result.run.id)].slice(0, 20);
      $('#evaluationFeedback').textContent = `Run finished: ${result.run?.status || 'unknown'}. These checks only measure whether the expected phrases appear.`;
    } catch (error) { $('#evaluationFeedback').textContent = error.message; }
    finally { pending = false; await load(); render(); }
  }

  async function evaluateTaskResult(caseId) {
    if (pending) return;
    const item = cases.find(value => value.id === caseId);
    const taskChoice = [...document.querySelectorAll('[data-evaluation-task-choice]')]
      .find(element => element.dataset.evaluationTaskChoice === caseId);
    const taskId = taskChoice?.value || '';
    const agentId = $('#evaluationAgent').value;
    const task = (state.data?.tasks || []).find(value => value.id === taskId);
    if (!item || !taskId || !task) { $('#evaluationFeedback').textContent = 'Choose a verified assignment that matches this case.'; return; }
    const reviewerName = (state.data?.agents || []).find(value => value.id === task.review?.reviewerAgentId)?.name || 'the review agent';
    const message = `Read the saved result from “${task.name}” and the VERIFIED review by ${reviewerName}. Check the result against this case’s saved literal checks. No model will be contacted and the task will not be changed.`;
    const confirmed = window.hexigridModal
      ? await window.hexigridModal({ title: 'Check this verified task result?', message, accept: 'Check result' })
      : window.confirm(message);
    if (!confirmed) { $('#evaluationFeedback').textContent = 'Task check cancelled. No model was contacted.'; return; }
    pending = true; render();
    try {
      const result = await api('/api/evaluations/task-result', {
        method: 'POST', body: JSON.stringify({ agentId, caseId, taskId, approved: true })
      });
      if (result.run) runs = [result.run, ...runs.filter(value => value.id !== result.run.id)].slice(0, 20);
      $('#evaluationFeedback').textContent = `Task result checked: ${result.run?.status || 'unknown'}. The independent review and literal checks are both recorded.`;
    } catch (error) { $('#evaluationFeedback').textContent = error.message; }
    finally { pending = false; await load(); render(); }
  }

  async function changeProfileCandidate(runId, action) {
    if (pending) return;
    const run = runs.find(value => value.id === runId);
    const agent = run && (state.data?.agents || []).find(value => value.id === run.agentId);
    if (!run || !agent || !['activate', 'rollback'].includes(action)) return;
    const skillChange = Boolean(run.candidateSkill || run.profileChange?.kind === 'skill');
    const fields = skillChange
      ? [`${run.candidateSkill ? `${run.candidateSkill.name || 'skill'} revision ${run.candidateSkill.revision}` : `skill revision ${run.profileChange?.activatedRevision || run.profileChange?.revision}`}`]
      : action === 'activate' ? [...Object.keys(run.candidateProfile || {}), ...(run.candidateInstructions ? ['instructions'] : [])] : run.profileChange?.fields || [];
    if (!fields.length) { $('#evaluationFeedback').textContent = 'This run has no reversible profile candidate.'; return; }
    const message = action === 'activate'
      ? skillChange
        ? `Append ${fields.join(', ')} as the current version for ${agent.name}? Every candidate reply passed the saved literal checks. This makes no model call, preserves the full skill history, and requires owner approval under the high-risk skill-change policy. Rollback appends the prior version as a new revision if no newer edit has been made. Literal checks do not prove truth or overall answer quality.`
        : `Apply the tested candidate to ${agent.name}’s active profile fields: ${fields.join(', ')}? Every candidate reply passed the saved literal checks. This makes no model call and stores the prior values in encrypted local evaluation history. You can roll it back later while these fields remain unchanged. Literal checks do not prove truth or overall answer quality.`
      : skillChange
        ? `Append the saved pre-activation version of ${fields.join(', ')} as the current skill revision for ${agent.name}? This makes no model call and keeps every version in history. Rollback is blocked if the skill has a newer revision.`
        : `Restore ${agent.name}’s previous values for ${fields.join(', ')}? This makes no model call. Rollback stops if any of those fields have changed since activation.`;
    const confirmed = window.hexigridModal
      ? await window.hexigridModal({ title: skillChange
        ? action === 'activate' ? 'Use the tested skill?' : 'Restore the previous skill?'
        : action === 'activate' ? 'Activate tested profile?' : 'Roll back profile revision?', message, accept: action === 'activate' ? 'Activate candidate' : 'Roll back' })
      : window.confirm(message);
    if (!confirmed) { $('#evaluationFeedback').textContent = 'No profile fields were changed.'; return; }
    pending = true; render();
    try {
      const result = await api('/api/evaluations/candidate-activation', {
        method: 'POST', body: JSON.stringify({ runId, action, approved: true })
      });
      if (result.run) runs = [result.run, ...runs.filter(value => value.id !== result.run.id)].slice(0, 20);
      $('#evaluationFeedback').textContent = skillChange
        ? action === 'activate' ? 'The tested skill is active. You can restore the previous procedure here.' : 'The previous skill procedure is active again.'
        : action === 'activate' ? 'The tested profile is active. You can restore its prior fields here.' : 'The previous profile fields are active again.';
      await load();
      await window.refresh?.();
    } catch (error) { $('#evaluationFeedback').textContent = error.message; }
    finally { pending = false; render(); }
  }

  $('#evaluationRunAll')?.addEventListener('click', () => {
    if (cases.length > 10) { $('#evaluationFeedback').textContent = 'Run up to ten cases at once; use “Run this case” on selected examples to keep each batch bounded.'; return; }
    void runCaseIds(cases.map(item => item.id));
  });
  $('#evaluationRefresh')?.addEventListener('click', () => void load());
  $('#evaluationAgent')?.addEventListener('change', () => {
    const agent = (state.data?.agents || []).find(item => item.id === $('#evaluationAgent').value);
    const model = directModels().find(item => item.id === (agent?.model || state.data?.settings?.model));
    if (model) selectedModelIds = [model.id];
    void loadSkillRevisionChoices(agent?.id || '');
    render();
  });
  $('#evaluationCandidateInstructions')?.addEventListener('input', render);
  $('#evaluationCandidateSkill')?.addEventListener('change', render);
  for (const field of ['personality', 'specialties', 'rules']) {
    document.querySelector(`[data-evaluation-profile-field="${field}"]`)?.addEventListener('change', render);
    document.querySelector(`[data-evaluation-profile-value="${field}"]`)?.addEventListener('input', render);
  }
  $('#evaluationModels')?.addEventListener('change', () => {
    selectedModelIds = [...$('#evaluationModels').querySelectorAll('[data-evaluation-model]:checked')].map(input => input.value);
    render();
  });
  document.addEventListener('click', async event => {
    const profileActionButton = event.target.closest('[data-evaluation-profile-action]');
    if (profileActionButton) return void changeProfileCandidate(profileActionButton.dataset.evaluationProfileRun, profileActionButton.dataset.evaluationProfileAction);
    const runButton = event.target.closest('[data-evaluation-run-case]');
    if (runButton) return void runCaseIds([runButton.dataset.evaluationRunCase]);
    const taskRunButton = event.target.closest('[data-evaluation-task-run]');
    if (taskRunButton) return void evaluateTaskResult(taskRunButton.dataset.evaluationTaskRun);
    const deleteButton = event.target.closest('[data-evaluation-delete]');
    if (!deleteButton || pending) return;
    const item = cases.find(value => value.id === deleteButton.dataset.evaluationDelete);
    if (!item || !window.hexigridModal || !await window.hexigridModal({ title: 'Remove this evaluation case?', message: `Remove “${item.name}” from the local case set? Past evaluation results will be kept.`, accept: 'Remove case', danger: true })) return;
    pending = true; render();
    try {
      await withPolicyApproval(approved => api(`/api/evaluations/cases/${encodeURIComponent(item.id)}`, { method: 'DELETE', body: JSON.stringify({ ...(approved ? { approved: true } : {}) }) }), 'Approve local change?', `Remove “${item.name}” from the encrypted evaluation case set?`);
      $('#evaluationFeedback').textContent = 'Case removed. Earlier run results remain saved.';
      await load();
    } catch (error) { $('#evaluationFeedback').textContent = error.message; }
    finally { pending = false; render(); }
  });

  document.addEventListener('state-updated', render);
  $('#evaluationPanel')?.addEventListener('toggle', event => {
    if (openingFromRecord) { openingFromRecord = false; return; }
    if (event.currentTarget.open) void load();
  });
  document.addEventListener('DOMContentLoaded', render);
  if (document.readyState !== 'loading') render();
  window.HexiGridEvaluationsUi = { load, render, open };
})();
