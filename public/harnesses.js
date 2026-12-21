function harnessStateMessage(item) {
  if (!item.installed) return item.managedUpdates ? 'Installs when you connect' : item.connected ? 'Saved connection · tool not found' : 'Not found on this computer';
  if (item.id === 'opencode' && /^(?:opencode\s+)?v?1\./i.test(item.version || '')) {
    return 'OpenCode 1 detected · use OpenCode 2 for current Console sign-in';
  }
  if (item.id === 'opencode' && !item.authenticated) return item.connected ? 'Connected · local models need no sign-in' : 'Ready to connect · local models need no sign-in';
  if (item.id === 'opencode' && item.authenticated) return item.connected
    ? 'Connected · uses the sign-in saved in OpenCode'
    : 'Sign-in saved in OpenCode';
  if (item.signInRejected || !item.authenticated) return item.connected ? 'Saved connection · sign-in needed' : 'Installed, but not signed in';
  return item.connected ? 'Connected · saved sign-in detected' : 'Saved sign-in detected';
}

const harnessOfficialGuides = Object.freeze({
  opencode: 'https://opencode.ai/terminal',
  'claude-code': 'https://docs.anthropic.com/en/docs/claude-code/getting-started',
  codex: 'https://learn.chatgpt.com/docs/codex/cli',
  grok: 'https://docs.x.ai/build/overview'
});
const harnessSimpleGuides = Object.freeze({ opencode: 'opencode', 'claude-code': 'claudeCode', codex: 'codex', grok: 'grok' });

function harnessConnectionDisabled(item) {
  if (!isHostBrowser()) return true;
  if (item.id === 'opencode' && item.managedUpdates) return false;
  return !item.connected && (!item.installed || (item.id !== 'opencode' && !item.authenticated));
}

function renderHarnessOption(item) {
  const issue = item.connected && item.installed && Array.isArray(state.data?.modelCatalog)
    ? window.HexiGridConnections.tool(item, state.data.modelCatalog, modelAllowedByPreference) : null;
  const status = issue && issue.kind !== 'ready' ? `${issue.label} · ${issue.detail}` : harnessStateMessage(item);
  const id = escapeHtml(item.id);
  const simpleGuide = harnessSimpleGuides[item.id];
  const officialGuide = harnessOfficialGuides[item.id];
  const action = item.connected ? 'Disconnect' : 'Connect';
  const openCodeLogin = item.id === 'opencode' && /^(?:opencode\s+)?v?2\./i.test(item.version || '');
  const login = item.installed && (openCodeLogin || ['claude-code', 'grok'].includes(item.id))
    ? `<button class="secondary-button" type="button" data-harness-login="${id}" ${isHostBrowser() ? '' : 'disabled'}>${openCodeLogin ? item.consoleAuthenticated ? 'Reconnect OpenCode account' : 'Sign in to OpenCode' : item.authenticated ? 'Sign in again' : 'Sign in'}</button>`
    : '';
  return `<article class="harness-option ${item.connected ? 'connected' : ''}" data-harness-id="${id}" tabindex="-1">
    <div class="connection-title">
      ${window.HexiGridProviderMarks.render(window.HexiGridProviderMarks.forHarness(item.id))}
      <div><strong>${escapeHtml(item.label)}</strong>
        <small>${item.id === 'codex' ? 'Direct CLI · ' : ''}${escapeHtml(status)}${item.version ? ` · ${escapeHtml(item.version)}` : ''}</small>
        <div class="integration-help-links">
          ${simpleGuide ? `<button class="text-button" type="button" data-action="open-guide-topic" data-guide="${simpleGuide}">Simple steps</button>` : ''}
          ${officialGuide ? `<a class="external-link" href="${officialGuide}" target="_blank" rel="noopener noreferrer">${item.installed ? 'Official guide' : 'Install from official source'}</a>` : ''}
        </div>
      </div>
    </div>
    <div class="harness-actions">
      ${issue ? window.HexiGridConnections.recoveryButton(issue) : ''}
      ${login}
      <button type="button" class="${item.connected ? 'ghost-button' : 'primary-button'}" data-harness-${action.toLowerCase()}="${id}"
        aria-label="${action} ${escapeHtml(item.label)}" ${harnessConnectionDisabled(item) ? 'disabled' : ''}>${action}</button>
    </div>
  </article>`;
}

function renderHarnesses() {
  const savedList = document.querySelector('#harnessList');
  const setupList = document.querySelector('#harnessSetupList');
  if (!savedList || !setupList) return;
  const tools = (state.data?.harnesses || []).filter(item => !activeConnectionPage || item.id === activeConnectionPage.harness);
  const saved = tools.filter(item => item.connected);
  const setup = tools.filter(item => !item.connected);
  const showSaved = saved.length > 0 && !(activeConnectionPage?.harness === 'opencode' && activeProviderKind !== 'harness');
  savedList.hidden = !showSaved;
  savedList.innerHTML = showSaved ? saved.map(renderHarnessOption).join('') : '';
  setupList.innerHTML = setup.map(renderHarnessOption).join('') || (state.data
    ? `<p class="form-note">${saved.length ? 'All listed tools have a saved connection.' : 'No computer tools listed. Select Scan tools to check.'}</p>`
    : '<p class="microcopy">Loading computer tools…</p>');
}

let harnessScan = null;
function scanHarnesses() {
  if (harnessScan || !state.data) return harnessScan;
  const feedback = document.querySelector('#harnessScanFeedback');
  const button = document.querySelector('[data-harness-scan]');
  if (feedback) feedback.textContent = 'Scanning this computer…';
  if (button) button.disabled = true;
  harnessScan = (async () => {
    const result = await api('/api/harnesses', { reportConnectivity: false, signal: AbortSignal.timeout(30000) });
    if (!Array.isArray(result.harnesses)) throw new Error('Tool status is unavailable.');
    state.data.harnesses = result.harnesses;
    if (Array.isArray(result.models)) state.data.modelCatalog = result.models;
    renderProviders();
    renderAgents();
    if (feedback) feedback.textContent = 'Tool status updated.';
  })().catch(() => {
    if (feedback) feedback.textContent = 'Couldn’t scan tools. Showing the last known status.';
  }).finally(() => {
    harnessScan = null;
    if (button) button.disabled = false;
  });
  return harnessScan;
}

function watchHarnessLogin(harnessId, feedback, cancel) {
  let stopped = false;
  let timer;
  async function check() {
    try {
      const progress = await api(`/api/harnesses/${harnessId}/login`);
      if (stopped) return;
      if (progress.url && feedback) {
        const message = document.createElement('span');
        message.textContent = progress.code ? `Device code: ${progress.code}. Approve only if the browser shows the same code.` : 'Complete sign-in on the provider page.';
        const link = document.createElement('a');
        link.href = progress.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.className = 'secondary-button';
        link.textContent = 'Open sign-in';
        const copy = document.createElement('button');
        copy.type = 'button';
        copy.className = 'secondary-button';
        copy.textContent = 'Copy link';
        copy.onclick = async () => {
          const copied = await copyPlainText(progress.url);
          notify(copied ? 'Sign-in link copied.' : 'Could not copy the sign-in link.', !copied);
        };
        const actions = document.createElement('div');
        actions.className = 'provider-actions';
        actions.append(link, copy, cancel);
        feedback.replaceChildren(message, actions);
        return;
      }
    } catch { /* The sign-in request reports the final error. */ }
    if (!stopped) timer = setTimeout(check, 800);
  }
  timer = setTimeout(check, 250);
  return () => { stopped = true; clearTimeout(timer); };
}

document.addEventListener('click',async(event)=>{
  const button=event.target.closest('[data-harness-scan],[data-harness-connect],[data-harness-disconnect],[data-harness-login]');if(!button)return;
  button.disabled=true;const feedback=document.querySelector('#harnessFeedback');
  try {
    if(button.hasAttribute('data-harness-scan'))return await scanHarnesses();
    const finishLogin = async harnessId => {
      const abort = new AbortController();
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.className = 'ghost-button';
      cancel.textContent = 'Cancel';
      cancel.onclick = () => abort.abort();
      if (feedback) {
        feedback.classList.add('simple-callout');
        const actions = document.createElement('div');
        actions.className = 'provider-actions';
        actions.append(cancel);
        feedback.replaceChildren(document.createTextNode('Opening sign-in. A link will appear here if available…'), actions);
      }
      const stopWatching = watchHarnessLogin(harnessId, feedback, cancel);
      let login;
      try { login = await api(`/api/harnesses/${harnessId}/login`, { method: 'POST', signal: abort.signal }); }
      catch (error) { if (abort.signal.aborted) { if (feedback) { feedback.classList.remove('simple-callout'); feedback.textContent = 'Sign-in canceled.'; } return; } throw error; }
      finally { stopWatching(); }
      await api(`/api/harnesses/${harnessId}`, { method: 'POST', body: JSON.stringify({ connectionVersion: login.connectionVersion }) });
      await refresh();
      if (feedback) { feedback.classList.remove('simple-callout'); feedback.textContent = login.accountLabel ? `Connected as ${login.accountLabel}.` : 'Signed in and connected.'; }
    };
    if (button.dataset.harnessLogin) return await finishLogin(button.dataset.harnessLogin);
    const harnessId=button.dataset.harnessConnect||button.dataset.harnessDisconnect;
    const method=button.dataset.harnessConnect?'POST':'DELETE';
    if (method === 'POST' && harnessId === 'opencode' && feedback) feedback.textContent = 'Setting up OpenCode…';
    const result = await api(`/api/harnesses/${harnessId}`,{method});
    if (method === 'POST' && harnessId === 'opencode' && /^\s*(?:opencode\s+)?v?2\./i.test(result.harness?.version || '') &&
        !result.harness?.consoleAuthenticated && !result.models?.some(model => model.harnessId === 'opencode')) {
      return await finishLogin(harnessId);
    }
    await refresh();
    if (feedback) {
      const issue = method === 'POST' && result.harness && Array.isArray(result.models)
        ? globalThis.HexiGridConnections?.tool({ ...result.harness, connected: true }, result.models, modelAllowedByPreference) : null;
      feedback.textContent = method === 'DELETE' ? 'Disconnected.' : issue && issue.kind !== 'ready'
        ? issue.label + ' · ' + issue.detail : 'Connected. Its current models are now available.';
    }
  }catch(error){if(feedback){feedback.classList.remove('simple-callout');feedback.textContent=error.message;}}finally{button.disabled=false;}
});
