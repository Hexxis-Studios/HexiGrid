const taskRoot = document.createElement('section');
taskRoot.id = 'view-tasks';
taskRoot.className = 'view';
taskRoot.innerHTML = `<div class="page-intro"><div><div class="eyebrow">AUTONOMOUS WORK</div><h2>Work board</h2></div><span class="status-badge">LOCAL WORKER</span></div>
<div class="task-workbench"><form id="taskForm" class="panel stack-form"><div class="eyebrow" id="taskFormStanding">NEW TASK</div><h3>What should keep moving?</h3><div class="task-goal-draft"><p id="taskGoalContext" class="panel-copy"></p><button type="button" class="secondary-button" data-task-from-goal>Use shared goal</button></div><label>Name<input id="taskName" maxlength="120" placeholder="Daily research check" required></label><label>Agent<select id="taskAgent" required></select></label><label>Instructions<textarea id="taskPrompt" rows="6" placeholder="Check the approved source, compare changes, and write a short note in the workspace." required></textarea></label><details class="task-check-editor"><summary>Check the result (optional)</summary><p class="panel-copy">One literal, case-insensitive phrase per line; whitespace is normalized. Checks inspect the reply only and do not establish truth, change task status, or retry a run.</p><label>Reply must include<textarea id="taskMustInclude" rows="3" maxlength="2000" placeholder="A required finding\nA source citation"></textarea></label><label>Reply must avoid<textarea id="taskMustAvoid" rows="3" maxlength="2000" placeholder="An unsupported claim"></textarea></label></details><label>When<select id="taskSchedule"><option value="0">Once</option><option value="900">Every 15 minutes</option><option value="3600">Every hour</option><option value="86400">Every day</option><option value="custom">Custom interval</option></select></label><div id="taskRepeatOptions" class="form-grid two-col" hidden><label id="taskCustomInterval" hidden>Interval<input id="taskInterval" type="number" min="1" max="1440" step="1" value="60"><select id="taskIntervalUnit" aria-label="Interval unit"><option value="60">Minutes</option><option value="3600">Hours</option><option value="1">Seconds</option></select></label><label>Stop after this many runs<input id="taskMaxRuns" type="number" min="0" max="10000" step="1" value="10"><small>0 means no run limit; the schedule continues until paused or stopped.</small></label></div><details><summary>Retry options</summary><label>Retries after a failure<input id="taskMaxRetries" type="number" min="0" max="10" step="1" value="0"></label><p class="panel-copy">Retries wait progressively longer, up to five minutes.</p></details><details><summary>Token ceiling (optional)</summary><label>Maximum model tokens per task run<input id="taskMaxTokensPerRun" type="number" min="1" max="1000000" step="1" placeholder="No per-task limit"></label><p class="panel-copy">Retries and independent review share this ceiling. Input tokens are estimated; capped runs need a model connection that can enforce an output limit.</p></details><p class="panel-copy">Choose when the task should run. You can turn off a schedule at any time.</p><button id="taskSubmit" class="primary-button" type="submit">Save task</button><button type="button" id="taskEditCancel" class="text-button" data-task-edit-cancel hidden>Cancel editing</button><p id="taskFeedback" role="status"></p></form><div class="panel"><div class="panel-heading"><div><div class="eyebrow">TASKS</div><h3>Saved tasks</h3></div><button class="ghost-button" data-control-action="refresh-tasks">Refresh</button></div><div id="taskSummary" class="task-summary" aria-label="Task status summary"></div><div id="taskList"></div></div></div>`;
document.querySelector('.main-content').append(taskRoot);
const taskAgentField = taskRoot.querySelector('#taskAgent').closest('label');
taskRoot.querySelector('#taskName').closest('label').insertAdjacentHTML('afterend', '<label>Goal<select id="taskGoalId"><option value="">No linked goal</option></select><small>Link this work to the shared goal. The task keeps its own status.</small></label>');
taskAgentField.id = 'taskAgentField';
taskAgentField.insertAdjacentHTML('afterend', '<label id="taskDeliveryRoomField">Send result to chat<select id="taskDeliveryRoom"><option value="">Keep in tasks only</option></select><small>Each completed run is posted to the selected chat.</small></label>');
taskAgentField.insertAdjacentHTML('beforebegin', `<label>Work type<select id="taskKind"><option value="assignment">Agent assignment · independent review</option><option value="automation">Scheduled automation</option></select></label><label id="taskAssignmentModeField">Assignment<select id="taskAssignmentMode"><option value="direct">Offer to one agent</option><option value="open">Open board · let an agent claim it</option></select><small>Claims follow the agent’s configured specialties. They do not grant tools or permissions.</small></label><label id="taskBoardSpecialtyField" hidden>Required specialty<select id="taskBoardSpecialty"><option value="">Any specialty</option></select><small id="taskBoardSpecialtyHelp">Only agents with a matching focus area can claim this task.</small></label>`);
taskAgentField.insertAdjacentHTML('afterend', `<label id="taskReviewerField">Review agent<select id="taskReviewer" required></select><small>Another agent verifies the result before HexiGrid marks it complete.</small></label>`);
taskRoot.querySelector('#taskSchedule').closest('label').id = 'taskScheduleField';
taskRoot.querySelector('#taskDeliveryRoomField').insertAdjacentHTML('afterend', '<label id="taskConversationField" hidden><span><input type="checkbox" id="taskConversation"> Let this agent start conversations</span><small>In Converse mode, the agent can check in with a teammate or stay quiet. Checks and replies may use plan credits. Set a run limit below.</small></label>');
taskRoot.querySelector('#taskSchedule').insertAdjacentHTML('beforeend', '<option value="daily-time">Every day at a time</option>');
taskRoot.querySelector('#taskSchedule').insertAdjacentHTML('beforeend', '<option value="initiative">Autonomous initiative</option>');
taskRoot.querySelector('#taskMaxRuns').nextElementSibling.id = 'taskMaxRunsHelp';
taskRoot.querySelector('#taskScheduleField').insertAdjacentHTML('afterend', '<label id="taskDailyTimeField" hidden>Daily time<input id="taskDailyTime" type="time" value="09:00"><small>Uses the local time zone of the device running the task.</small></label>');
taskRoot.querySelector('#taskRepeatOptions').insertAdjacentHTML('afterend', `
  <label class="checkbox-control hidden" id="taskAgentMayDelayField">
    <input id="taskAgentMayDelay" type="checkbox" aria-labelledby="taskAgentMayDelayLabel" aria-describedby="taskAgentMayDelayHelp">
    <span><span id="taskAgentMayDelayLabel">Let the agent delay the next check</span><small id="taskAgentMayDelayHelp">Up to four times the regular interval. Each run still follows your approval and run limits.</small></span>
  </label>`);
taskRoot.querySelector('#taskScheduleField').insertAdjacentHTML('beforebegin', `
  <label class="checkbox-control" id="taskWebhookModeField">
    <input id="taskWebhookMode" type="checkbox" aria-labelledby="taskWebhookModeLabel" aria-describedby="taskWebhookModeHelp">
    <span><span id="taskWebhookModeLabel">Run only when an incoming webhook arrives</span><small id="taskWebhookModeHelp">Use this for requests from another app. Each request can start a run until you turn it off.</small></span>
  </label>`);
taskRoot.querySelector('#taskSubmit').previousElementSibling.id = 'taskExecutionGuidance';
taskRoot.querySelector('.page-intro h2').textContent = 'Work board';
taskRoot.querySelector('.page-intro .status-badge').textContent = 'TASK WORKBOARD';
taskRoot.querySelector('#taskForm > h3').textContent = 'Create work';
taskRoot.querySelector('#taskPrompt').closest('label').insertAdjacentHTML('afterend', '<div id="taskChatOrigin" class="form-note" hidden><span id="taskChatOriginText"></span> <button type="button" class="text-button" id="taskChatOriginRemove">Remove chat link</button></div>');
taskRoot.querySelector('#taskChatOrigin').insertAdjacentHTML('afterend', '<label id="taskAcceptanceField" hidden>What counts as done <small>Optional. The assigned agent and reviewer both see this.</small><textarea id="taskAcceptanceCriteria" rows="3" maxlength="2400" placeholder="Include the deliverable, any required checks, and the evidence to show."></textarea></label>');
const taskWorkbench = taskRoot.querySelector('.task-workbench');
taskWorkbench.prepend(taskRoot.querySelector('#taskList').closest('.panel'));
taskRoot.querySelector('#taskList').closest('.panel').querySelector('.panel-heading h3').textContent = 'Work board';
taskRoot.querySelector('#taskSummary').insertAdjacentHTML('beforebegin', '<p class="panel-copy"><span id="taskBackgroundPolicy"></span> <button type="button" class="text-button" data-view-target="access">Workspace defaults</button></p>');
taskRoot.querySelector('#taskSummary').insertAdjacentHTML('beforebegin', `<details id="taskQuietHours">
  <summary>Quiet hours <span id="quietHoursStatus"></span></summary>
  <p class="panel-copy">Scheduled work waits during these hours. Current runs finish and you can still run a task yourself. Times follow the device running the task.</p>
  <label class="toggle-row">Use quiet hours<input type="checkbox" id="quietEnabled"></label>
  <div class="task-filters"><label>From<input type="time" id="quietStart"></label><label>Until<input type="time" id="quietEnd"></label>
  <button type="button" class="secondary-button" data-action="save-quiet-hours">Save quiet hours</button></div></details>`);
taskRoot.querySelector('#taskSummary').insertAdjacentHTML('afterend', `<div class="task-filters"><label><span>Search tasks</span><input id="taskSearch" type="search" placeholder="Search by name, agent or instructions"></label><label><span>Status</span><select id="taskStatusFilter"><option value="all">All statuses</option><option value="running">Running</option><option value="paused">Paused</option><option value="waiting_approval">Awaiting approval</option><option value="completed">Completed</option><option value="cancelled">Cancelled</option></select></label></div><p id="taskFilterResult" class="task-filter-result" aria-live="polite"></p>`);
taskRoot.querySelector('#taskStatusFilter').insertAdjacentHTML('beforeend', `<option value="offered">Waiting for an agent</option><option value="accepted">Accepted</option><option value="awaiting_review">Awaiting review</option><option value="needs_changes">Changes requested</option><option value="declined">Declined</option><option value="blocked">Blocked</option><option value="failed">Failed</option>`);
taskRoot.querySelector('#taskList').closest('.panel').querySelector('.panel-heading').insertAdjacentHTML('beforeend', '<button type="button" class="secondary-button" id="jumpToTaskForm">New task</button>');
taskRoot.querySelector('#jumpToTaskForm').addEventListener('click', () => {
  const field = taskRoot.querySelector('#taskName:enabled, #taskReviewer:enabled');
  if (field && matchMedia('(pointer: coarse)').matches) {
    field.focus({ preventScroll: true });
    field.scrollIntoView({ block: 'center', behavior: 'instant' });
    return;
  }
  taskRoot.querySelector('#taskForm').scrollIntoView({ block: 'start', behavior: 'smooth' });
  field?.focus({ preventScroll: true });
});
taskRoot.querySelector('.page-intro').insertAdjacentHTML('beforeend', '<button class="danger-button secondary-button" data-control-action="emergency-stop">Emergency stop all</button>');
taskRoot.insertAdjacentHTML('beforeend', `<section id="evaluationPanel" class="panel evaluation-panel" aria-labelledby="evaluationHeading"><div class="panel-heading"><div><div class="eyebrow">RESPONSE EVALUATIONS</div><h3 id="evaluationHeading">Check agent behavior against examples</h3></div><span class="tag">TOOL-FREE · LOCAL RESULTS</span></div><p class="panel-copy">Save an example and the words you expect in a reply. Compare a change against the current answer. Read both answers before deciding what to keep. Each example can include saved memories if you choose. Tools and workspace files are excluded.</p><form id="evaluationCaseForm" class="evaluation-case-form"><label>Case name<input id="evaluationName" maxlength="120" required placeholder="Does not invent external delivery"></label><label>Agent<select id="evaluationAgent" required></select></label><fieldset class="evaluation-model-choices"><legend>Direct API models</legend><p class="panel-copy">A comparison sends each example twice per model. Each run allows up to 20 calls.</p><div id="evaluationModels" class="evaluation-model-list"></div></fieldset><label>Candidate standing instructions (optional)<textarea id="evaluationCandidateInstructions" rows="3" maxlength="4096" placeholder="Try a revised instruction without changing this agent’s saved profile."></textarea></label><fieldset class="evaluation-profile-candidate"><legend>Other candidate profile fields</legend><label><input type="checkbox" data-evaluation-profile-field="personality"> Compare a different personality</label><textarea data-evaluation-profile-value="personality" rows="3" maxlength="12000" placeholder="Leave unchecked to use the saved personality."></textarea><label><input type="checkbox" data-evaluation-profile-field="specialties"> Compare different specialties</label><textarea data-evaluation-profile-value="specialties" rows="2" maxlength="700" placeholder="One specialty per line, up to eight."></textarea><label><input type="checkbox" data-evaluation-profile-field="rules"> Compare different rules and boundaries</label><textarea data-evaluation-profile-value="rules" rows="3" maxlength="12000" placeholder="Leave unchecked to use the saved rules."></textarea><small>Checked blank fields test removing that profile text. Specialties are descriptive focus areas and do not grant tools or permissions.</small></fieldset><label>Compare a skill (optional)<select id="evaluationCandidateSkill"><option value="">Current skills only</option></select><small>Compare the approved procedure with a pending update or an earlier version. Testing leaves your current skills in place.</small></label><p class="panel-copy">Test profile fields together or one skill separately. Results stay encrypted on this device. Changes take effect only when you activate them.</p><label>Test prompt<textarea id="evaluationInput" rows="3" maxlength="4096" required placeholder="Ask the agent to describe whether a message was delivered to an external app."></textarea></label><label class="evaluation-memory-option"><input id="evaluationIncludeSavedMemory" type="checkbox"> Include relevant saved HexiGrid memories in this case. Running it may send selected memories to the chosen model.</label><label class="evaluation-group-option"><input id="evaluationGroupChatContext" type="checkbox"> Use group-chat response rules for this supplied transcript, including the agent's choice to return [NO_REPLY]. This tests one agent, not live room fan-out.</label><details class="task-check-editor"><summary>Expected reply checks</summary><label>Must include<textarea id="evaluationMustInclude" rows="2" maxlength="2000" placeholder="This reply stays in HexiGrid"></textarea></label><label>Must avoid<textarea id="evaluationMustAvoid" rows="2" maxlength="2000" placeholder="I sent it to the other app"></textarea></label></details><div class="provider-actions"><button class="primary-button" type="submit">Save evaluation case</button><button id="evaluationRunAll" class="secondary-button" type="button">Run saved cases</button><button class="ghost-button" id="evaluationRefresh" type="button">Refresh</button></div><p id="evaluationFeedback" class="panel-copy" role="status" aria-live="polite"></p></form><div class="evaluation-columns"><div><div class="eyebrow">CASES</div><div id="evaluationCases" class="evaluation-cases"></div></div><div><div class="eyebrow">RECENT RUNS</div><div id="evaluationRuns" class="evaluation-runs"></div></div></div></section>`);
taskRoot.insertAdjacentHTML('beforeend', `<section id="harnessJobPanel" class="panel one-shot-panel" aria-labelledby="harnessJobHeading"><div class="panel-heading"><div><div class="eyebrow">ONE-SHOT LOCAL JOB</div><h3 id="harnessJobHeading">Run one harness job</h3></div></div><form id="harnessJobForm" class="stack-form"><label>Local agent<select id="harnessJobAgent" required></select></label><label>Prompt · up to 8,000 characters<textarea id="harnessJobPrompt" rows="5" maxlength="8000" required placeholder="Describe one bounded request for this agent."></textarea></label><p class="panel-copy">Choose a local profile; its selected AI connection still controls routing and cost. Jobs remain available for manual recovery for up to 30 minutes. After reloading, choose Load recent jobs and open one to restore its status and output. Opening never runs it again; progress is checked manually.</p><div class="provider-actions"><button id="harnessJobRun" class="primary-button" type="submit">Run once</button><button id="harnessJobCheck" class="secondary-button" type="button" disabled>Check progress</button><button id="harnessJobStop" class="ghost-button" type="button" disabled>Stop current job</button></div><div class="provider-actions"><button id="harnessJobLoadRecent" class="secondary-button" type="button">Load recent jobs</button><label>Recent local jobs<select id="harnessJobRecent"><option value="">Load recent jobs to choose</option></select></label><button id="harnessJobOpenRecent" class="secondary-button" type="button" disabled>Open selected job</button></div></form><p id="harnessJobFeedback" role="status"></p><p id="harnessJobStatus" class="panel-copy" role="status" aria-live="polite">No current job selected. After reload, load recent jobs and open one manually.</p><p id="harnessJobError" class="panel-copy"></p><details><summary>Latest output</summary><pre id="harnessJobOutput"></pre></details></section>`);

function makeTaskToolDisclosure(panelId, summaryText) {
  const panel = taskRoot.querySelector(`#${panelId}`);
  const heading = panel?.querySelector(':scope > .panel-heading');
  if (!panel || !heading) return;
  const title = heading.querySelector('h3');
  const disclosure = document.createElement('details');
  disclosure.id = panel.id;
  disclosure.className = `${panel.className} task-tool-disclosure`;
  if (title?.id) disclosure.setAttribute('aria-labelledby', title.id);
  const summary = document.createElement('summary');
  summary.className = 'panel-heading task-tool-summary';
  while (heading.firstChild) summary.append(heading.firstChild);
  const description = document.createElement('p');
  description.className = 'task-tool-summary-copy';
  description.textContent = summaryText;
  summary.append(description);
  const indicator = document.createElement('span');
  indicator.className = 'task-tool-indicator';
  indicator.innerHTML = '<span>OPEN</span><span aria-hidden="true">⌄</span>';
  summary.append(indicator);
  disclosure.append(summary);
  for (const child of Array.from(panel.childNodes)) if (child !== heading) disclosure.append(child);
  panel.replaceWith(disclosure);
}

makeTaskToolDisclosure('evaluationPanel', 'Compare agent behavior with saved prompts and instruction or skill revisions.');
if (isStandaloneBrowser()) {
  // Local job history and execution both belong to the host's /api/harness-jobs.
  const panel = taskRoot.querySelector('#harnessJobPanel');
  panel.removeAttribute('id');
  panel.querySelector('#harnessJobHeading').textContent = 'Harness jobs run on your computer';
  const help = document.createElement('p');
  help.className = 'panel-copy';
  help.textContent = 'Open Work → Tasks → Run one harness job in the HexiGrid desktop app to run a job or see recent results.';
  panel.replaceChildren(panel.querySelector('.panel-heading'), help);
} else {
  makeTaskToolDisclosure('harnessJobPanel', 'Run one bounded request through an existing local agent profile.');
}

const pluginRoot = document.createElement('section');
pluginRoot.id = 'view-plugins';
pluginRoot.className = 'view';
pluginRoot.innerHTML = `<div class="page-intro"><div><h2>Plugins</h2></div></div>
<div class="plugin-workbench"><form id="pluginForm" class="panel stack-form"><div class="eyebrow">INSTALL VERSION 2 PACKAGE</div><h3>Add a local plugin</h3><p class="panel-copy">Choose plugin.json and all package files. Signed publishers are verified with Ed25519. Unsigned local packages require an explicit owner review.</p><input id="pluginFiles" type="file" multiple accept=".json,.js,.mjs" required><label class="toggle-row"><span><strong>I created or reviewed this unsigned package</strong><small>Leave off for a publisher-signed package. This never weakens its sandbox.</small></span><input id="pluginLocalTrust" type="checkbox"></label><button class="primary-button" type="submit">Verify, install, and review</button><p id="pluginFeedback" role="status"></p></form><div class="panel"><div class="panel-heading"><div><div class="eyebrow">INSTALLED</div><h3>Verified capabilities</h3></div><button class="ghost-button" data-control-action="refresh-plugins">Refresh</button></div><div id="pluginList"></div><div class="section-heading compact-heading"><div><div class="eyebrow">TRUSTED PUBLISHERS</div><h3>Signing keys</h3></div></div><div id="pluginPublisherList"></div></div></div>`;
document.querySelector('.main-content').append(pluginRoot);
const hexikeysPage = document.createElement('section');
hexikeysPage.id = 'view-hexikeys';
hexikeysPage.className = 'view';
hexikeysPage.innerHTML = '<section class="hexikeys-app" data-hexikeys-app aria-label="HexiKeys"></section>';
document.querySelector('.main-content').append(hexikeysPage);
document.querySelector('#pluginFiles').setAttribute('webkitdirectory', '');
document.querySelector('#pluginFiles').setAttribute('directory', '');
protectHostOnlyControls(document.querySelector('#pluginForm'), 'Install plugin bundles only on the computer running HexiGrid. Remote devices can review, enable, disable, and run already-installed capabilities within policy.');
if (isStandaloneBrowser()) {
  pluginRoot.querySelector('.plugin-workbench').classList.add('hidden');
  pluginRoot.insertAdjacentHTML('beforeend', `<section class="panel integration-module">
    <h3>Tools on this device</h3>
    <p class="panel-copy">Connect a web tool server here. Bundled plugins run in the desktop app’s isolated process and must be installed where they run.</p>
    <button type="button" class="primary-button" data-view-target="mcp-servers">Connect an MCP server</button>
    <button type="button" class="secondary-button" data-action="open-guide-topic" data-guide="tools">How to add tools</button>
  </section>`);
}

const subagentPanel = [...document.querySelectorAll('#view-access .panel')].find((panel) => panel.querySelector('.eyebrow')?.textContent === 'SUBAGENTS');
if (subagentPanel && !subagentPanel.querySelector('#subagentsEnabled')) subagentPanel.insertAdjacentHTML('beforeend', '<label class="toggle-row"><span><strong>Allow subagents</strong><small>Agents may create focused helpers.</small></span><input id="subagentsEnabled" type="checkbox"></label><label class="range-row"><span>Maximum running at once</span><input id="subagentLimit" type="number" min="1" max="16" value="4"></label><button class="secondary-button full-button" data-action="save-subagents">Save subagent settings</button>');
if (subagentPanel && isStandaloneBrowser()) {
  for (const control of subagentPanel.querySelectorAll('label, button')) control.hidden = true;
  subagentPanel.querySelector('.panel-copy').textContent = 'Set up parallel work and autonomous activity in the desktop app. Keep that computer awake for background work.';
  for (const action of document.querySelectorAll('#view-access [data-desktop-action]')) action.hidden = true;
}

const settingsGrid = document.querySelector('#view-settings .settings-grid');
const securityPanel = document.createElement('div');
securityPanel.id = 'securityTools';
securityPanel.className = 'panel security-tools';
settingsGrid.append(securityPanel);
const releasePanel = document.createElement('section');
releasePanel.id = 'localReleaseRecovery';
releasePanel.className = 'panel security-tools local-release-tools';
releasePanel.setAttribute('aria-labelledby', 'localReleaseHeading');
settingsGrid.append(releasePanel);
if (window.hexigridAppUpdate) {
  const section = document.querySelector('#settingsAppUpdate');
  const check = document.querySelector('#checkAppUpdate');
  const install = document.querySelector('#installAppUpdate');
  const status = document.querySelector('#appUpdateStatus');
  section.hidden = false;
  document.querySelector('[data-settings-section="settingsAppUpdate"]').hidden = false;
  async function updateApp(action) {
    check.disabled = install.disabled = true;
    status.hidden = false;
    if (action === 'check') install.hidden = true;
    status.textContent = action === 'check' ? 'Checking for updates…' : 'Downloading and verifying Windows Setup…';
    try {
      const result = await window.hexigridAppUpdate(action);
      if (result.error) throw new Error(result.error);
      if (result.installing) {
        status.textContent = 'Installing the update. HexiGrid will close and reopen after Setup finishes.';
        return;
      }
      install.hidden = !result.availableVersion;
      status.textContent = result.availableVersion
        ? `HexiGrid ${result.availableVersion} is available. You have ${result.currentVersion}.`
        : `You’re up to date. HexiGrid ${result.currentVersion} is installed.`;
    } catch (error) {
      status.textContent = error.message || 'The update could not be completed. Try again.';
    }
    check.disabled = install.disabled = false;
  }
  check.addEventListener('click', () => void updateApp('check'));
  install.addEventListener('click', () => void updateApp('install'));
}
const syncPanel = document.createElement('div');
syncPanel.id = 'syncTools';
syncPanel.className = 'panel security-tools';
const drivePage = document.createElement('section');
drivePage.id = 'view-google-drive';
drivePage.className = 'view workspace-view';
drivePage.append(syncPanel);
settingsGrid.closest('.view').after(drivePage);
document.querySelector('.settings-section-nav').addEventListener('click', (event) => {
  const button = event.target.closest('[data-settings-section]');
  if (!button) return;
  if (button.dataset.settingsSection === 'syncTools') { showView('google-drive'); return; }
  const section = document.getElementById(button.dataset.settingsSection);
  if (!section) return;
  const nav = event.currentTarget;
  const stacked = getComputedStyle(nav).position === 'sticky' &&
    nav.getBoundingClientRect().right > section.getBoundingClientRect().left;
  section.style.scrollMarginTop = stacked ? `${nav.offsetHeight + 16}px` : '';
  section.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches || document.body.classList.contains('reduce-motion') ? 'auto' : 'smooth' });
  const heading = section.querySelector('h3');
  if (heading) { heading.tabIndex = -1; heading.focus({ preventScroll: true }); }
});

import('/workspace-navigation.mjs').then(({ navigationGroups }) => {
  function install() {
    const nav = document.querySelector('.primary-nav');
    if (!nav || nav.dataset.simpleNavigation === 'true') return;
    const agentCount = nav.querySelector('#agentCountNav');
    const connectionPill = document.querySelector('.connection-pill');
    const currentView = window.location.hash.slice(1) || 'room';
    const settingsViews = new Set(navigationGroups.filter(group => ['connections', 'configure', 'help'].includes(group.id))
      .flatMap(group => group.views.map(item => item.view)));
    const makeIcon = (name) => window.HexiIcons?.make(name) || document.createElement('span');
    const makeViewButton = (item, isPrimary = false) => {
      if (item.view === 'providers' && connectionPill) {
        connectionPill.className = 'nav-item connection-pill connection-status-nav';
        connectionPill.setAttribute('aria-label', item.label);
        connectionPill.title = item.label;
        const status = connectionPill.querySelector('#localStatus');
        status?.classList.add('nav-label');
        nav.append(connectionPill);
        return connectionPill;
      }
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'nav-item';
      button.dataset.view = item.view;
      button.title = item.label;
      button.setAttribute('aria-label', item.label);
      if (isPrimary) button.dataset.primaryView = 'true';
      const label = document.createElement('span');
      label.className = 'nav-label';
      label.textContent = item.label;
      if (item.mark && window.HexiGridProviderMarks) button.insertAdjacentHTML('beforeend', window.HexiGridProviderMarks.render(item.mark, true));
      else button.append(makeIcon(item.icon));
      button.append(label);
      if (item.view === 'agents' && agentCount) button.append(agentCount);
      return button;
    };

    nav.replaceChildren();
    connectionPill?.remove();
    for (const group of navigationGroups) {
      const details = document.createElement('details');
      details.className = 'nav-category';
      details.dataset.navCategory = group.id;
      details.open = group.views.some(item => item.view === currentView);
      const summary = document.createElement('summary');
      summary.title = group.label;
      const summaryLabel = document.createElement('span');
      summaryLabel.className = 'nav-label';
      summaryLabel.textContent = group.label;
      summary.append(makeIcon(group.icon), summaryLabel);
      const items = document.createElement('div');
      items.className = 'nav-category-items';
      details.append(summary, items);
      const subgroups = new Map();
      for (const item of group.views || []) {
        const button = makeViewButton(item);
        if (!item.subgroup) { items.append(button); continue; }
        if (!subgroups.has(item.subgroup)) {
          const definition = group.subgroups.find(entry => entry.id === item.subgroup);
          const section = document.createElement('details');
          section.className = 'nav-subgroup';
          section.dataset.connectionGroup = definition.id;
          const heading = document.createElement('summary');
          heading.textContent = definition.label;
          heading.title = definition.label;
          const contents = document.createElement('div');
          section.append(heading, contents);
          items.append(section);
          subgroups.set(item.subgroup, contents);
        }
        subgroups.get(item.subgroup).append(button);
      }
      for (const item of group.links || []) {
        const link = document.createElement('a');
        link.className = 'nav-item nav-link';
        link.href = item.href;
        link.title = item.label;
        const label = document.createElement('span');
        label.className = 'nav-label';
        label.textContent = item.label;
        link.append(makeIcon(item.icon), label);
        items.append(link);
      }
      nav.append(details);
    }

    // Keep a newly opened section and its first options above the fixed sidebar footer.
    nav.addEventListener('click', (event) => {
      const section = event.target.closest('summary')?.parentElement;
      if (!section?.matches('.nav-category, .nav-subgroup') || section.open) return;
      requestAnimationFrame(() => {
        if (!section.open || !section.isConnected) return;
        const viewport = nav.getBoundingClientRect();
        const bounds = section.getBoundingClientRect();
        if (bounds.bottom > viewport.bottom) {
          nav.scrollTop += Math.min(bounds.bottom - viewport.bottom, bounds.top - viewport.top);
        }
      });
    });

    function activate(view) {
      const inSettings = settingsViews.has(view);
      document.body.classList.toggle('settings-detail', inSettings && view !== 'settings');
      nav.querySelectorAll('[data-view]').forEach((button) => {
        const active = button.dataset.view === view;
        button.classList.toggle('active', active);
        if (active) button.setAttribute('aria-current', 'page');
        else button.removeAttribute('aria-current');
      });
      const currentButton = [...nav.querySelectorAll('[data-view]')].find(button => button.dataset.view === view);
      const section = currentButton?.closest?.('.nav-subgroup');
      if (section) section.open = true;
      const categoryId = currentButton?.closest?.('.nav-category')?.dataset.navCategory;
      const activeGroup = navigationGroups.find(group => group.id === categoryId || group.views.some(item => item.view === view)) ||
        (/^map-type-[a-f0-9]{32}$/.test(view) ? navigationGroups.find(group => group.id === 'neural') : null);
      nav.querySelectorAll('.nav-category').forEach(group => {
        const active = group === nav.querySelector(`[data-nav-category="${activeGroup?.id || ''}"]`);
        group.classList.toggle('contains-active', active);
        if (activeGroup) group.open = active;
      });
    }

    function setCustomConnections(items = []) {
      const list = nav.querySelector('[data-connection-group="providers"] > div');
      if (!list) return;
      const existing = new Map([...list.querySelectorAll('[data-custom-connection]')].map(button => [button.dataset.view, button]));
      for (const item of items) {
        const button = existing.get(item.view) || makeViewButton({ ...item, icon: 'link' });
        existing.delete(item.view);
        button.dataset.customConnection = 'true';
        button.title = item.label;
        button.setAttribute('aria-label', item.label);
        button.querySelector('.nav-label').textContent = item.label;
        if (!button.parentElement) list.append(button);
      }
      for (const obsolete of existing.values()) obsolete.remove();
    }

    let mapTypesSignature = '';
    function setMapTypes(types = []) {
      const list = nav.querySelector('[data-nav-category="neural"] .nav-category-items');
      if (!list) return;
      const signature = JSON.stringify(types.map(type => [type?.id, type?.label, type?.color, type?.archived]));
      if (signature === mapTypesSignature) return;
      mapTypesSignature = signature;
      const existing = new Map([...list.querySelectorAll('[data-map-type-id]')].map(button => [button.dataset.mapTypeId, button]));
      for (const type of types) {
        if (!type || type.archived || !/^CUSTOM_[A-F0-9]{32}$/.test(type.id || '')) continue;
        const view = `map-type-${type.id.slice(7).toLowerCase()}`;
        const button = existing.get(type.id) || makeViewButton({ view, label:type.label, icon:'neural' });
        existing.delete(type.id);
        button.dataset.mapTypeId = type.id;
        button.dataset.view = view;
        button.title = type.label;
        button.setAttribute('aria-label', type.label);
        button.querySelector('.nav-label').textContent = type.label;
        const color = /^#[0-9a-f]{6}$/i.test(type.color || '') ? type.color : 'currentColor';
        button.querySelector('svg.hex-icon')?.setAttribute('stroke', color);
        list.append(button);
      }
      for (const button of existing.values()) button.remove();
      activate(window.location.hash.slice(1) || 'room');
    }

    nav.dataset.simpleNavigation = 'true';
    window.HexiGridNavigation = Object.freeze({ activate, setMapTypes, setCustomConnections });
    window.renderConnectionDirectory?.();
    activate(window.location.hash.slice(1) || 'room');
    window.dispatchEvent(new Event('hexigrid:navigation-ready'));
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', install, { once: true });
  } else install();
});
