// Describe the latest local evidence. Rendering must never trigger a provider request.
(() => {
  const issue = (kind, label, detail, action = '') => ({ kind, label, detail, action });
  const ready = issue('ready', 'Connected', '');

  function restriction(models, allowed) {
    if (!models.length || models.some(allowed)) return null;
    return issue('restricted', 'Restricted', models.some(model => model.planAccess)
      ? 'Free only is on. Choose Free + connected plans to use this account.'
      : 'Models to allow excludes these models. Review costs before allowing paid models.', 'models');
  }

  function provider(item, { account, needsKey, models, allowed }) {
    if (item.invalid) return issue('error', 'Needs setup', 'Connection details are unavailable. Set up this service again.');
    if (account && (!item.hasKey || item.requiresLocalApproval)) {
      return issue('auth', 'Sign-in needed', 'Sign in on this device to use the saved account.', 'signin');
    }
    if (needsKey) return issue('auth', 'Key needed', 'Add an API key on this device.', 'key');
    if (item.requiresLocalApproval) return issue('auth', 'Confirm on device', 'Refresh models to activate this connection on this device.', 'refresh');
    if (item.enabled === false) return issue('restricted', 'Disabled', 'This connection is turned off.');
    if (item.lastError) {
      if (account && item.apiStyle === 'chatgpt-plan' && /^ChatGPT sign-in succeeded\./.test(item.lastError)) {
        return issue('restricted', models.length ? 'Saved models' : 'Signed in', '', 'refresh');
      }
      if (account && /authorization expired|revoked|sign in again|reconnect (?:this|the) account/i.test(item.lastError)) {
        return issue('auth', 'Sign-in needed', 'Reconnect this account to renew access.', 'signin');
      }
      return issue('error', 'Check failed', 'The last connection check failed. Check again before reconnecting.', 'refresh');
    }
    if (item.capabilities && !item.capabilities.includes('chat')) return issue('other', 'Non-chat', 'This connection does not provide chat models.');
    if (!models.length) return issue('restricted', 'No chat models', 'Refresh this connection to check which models are available.', 'refresh');
    return restriction(models, allowed) || ready;
  }

  function tool(item, catalog, allowed) {
    if (!item?.connected) return issue('restricted', 'Not connected', 'Connect the tool on this computer.');
    if (!item.installed) return issue('error', 'Tool not found', 'Install the tool on this computer, then scan again.');
    if (item.id !== 'opencode' && (!item.authenticated || item.signInRejected)) return issue('auth', 'Sign-in needed',
      item.id === 'codex' ? 'Sign in to Codex CLI with ChatGPT, then scan again.' :
        item.signInRejected ? 'The provider rejected the saved sign-in. Sign in again, then resend your message.' : 'Sign in to the tool again.');
    const models = catalog.filter(model => model.harnessId === item.id);
    if (!models.length) return issue('restricted', 'No models', 'Refresh the model list to check availability.', 'refresh');
    return restriction(models, allowed) || ready;
  }

  function recoveryButton(issue) {
    if (issue.action === 'models') return '<button type="button" class="text-button" data-view-target="models">Review model settings</button>';
    if (issue.action === 'refresh') return '<button type="button" class="text-button" data-action="refresh-models">Refresh models</button>';
    return '';
  }

  const names = { healthy: 'Healthy', attention: 'Needs attention', recovering: 'Recovering', idle: 'Idle' };
  const destinations = new Set(['providers', 'device-sharing', 'memory', 'tasks', 'setup']);
  function healthSummary(report) {
    if (!report || !Array.isArray(report.checks) || !report.checks.length ||
        !report.checks.every(item => item && Object.hasOwn(names, item.status)) ||
        !Number.isFinite(Date.parse(report.checkedAt))) return null;
    const count = report.checks.filter(item => item.status === 'attention').length;
    const status = count ? 'attention' : report.checks.some(item => item.status === 'recovering') ? 'recovering' :
      report.checks.every(item => item.status === 'idle') ? 'idle' : 'healthy';
    return { status, text: count ? count + (count === 1 ? ' issue' : ' issues') : names[status] };
  }

  // Reuse the provider-check slot. Opening this report never calls an AI model.
  let generation = 0, pending = false, nextCheck = 0;
  function clearHealth() {
    generation++; pending = false; nextCheck = 0;
    const toggle = document.querySelector('#workspaceHealthToggle');
    if (!toggle) return;
    toggle.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    document.querySelector('#metricProviderChecks').closest('button').hidden = false;
    document.querySelector('#workspaceHealthDetails').hidden = true;
    document.querySelector('#workspaceHealthChecks').replaceChildren();
    document.querySelector('#workspaceHealthTime').textContent = '';
  }
  async function refreshHealth(request, active, force = false) {
    if (pending || (!force && Date.now() < nextCheck) || !active()) return;
    const get = id => document.getElementById(id);
    const toggle = get('workspaceHealthToggle');
    if (!toggle) return;
    const version = ++generation;
    const details = get('workspaceHealthDetails'), refresh = get('workspaceHealthRefresh');
    const summary = get('workspaceHealthSummary'), checks = get('workspaceHealthChecks'), time = get('workspaceHealthTime');
    pending = true;
    refresh.disabled = true;
    try {
      const report = await request('/api/diagnostics/health', { reportConnectivity: false, signal: AbortSignal.timeout(6000) });
      if (version !== generation || !active()) return;
      const current = healthSummary(report);
      if (!current) throw Error();
      const rows = report.checks.map(item => {
        const row = document.createElement('div');
        row.className = 'health-row';
        row.dataset.state = item.status;
        const title = document.createElement('strong'), status = document.createElement('small');
        title.textContent = item.label;
        status.textContent = names[item.status];
        title.append(status);
        const description = document.createElement('span');
        description.textContent = [item.detail, item.nextStep].filter(Boolean).join(' ');
        row.append(title, description);
        if (destinations.has(item.view)) {
          const action = document.createElement('button');
          action.type = 'button';
          action.className = 'text-button';
          action.dataset.viewTarget = item.view;
          action.textContent = 'Open ↗';
          action.setAttribute('aria-label', 'Open ' + item.label);
          row.append(action);
        }
        return row;
      });
      summary.textContent = current.text;
      summary.dataset.state = current.status;
      checks.replaceChildren(...rows);
      const recovery = report.recoveries?.find(item => item.id === 'host');
      time.textContent = 'Checked ' + new Date(report.checkedAt).toLocaleString() +
        (recovery ? ' · ' + recovery.detail + ' ' + new Date(recovery.at).toLocaleString() : '');
    } catch (error) {
      if (version !== generation || !active()) return;
      if (error.status === 401 || error.status === 403 || error.status === 404) { clearHealth(); return; }
      summary.textContent = 'Unavailable';
      summary.dataset.state = 'attention';
      checks.replaceChildren();
      time.textContent = 'The workspace did not answer. Check again when the host is available.';
    } finally {
      if (version === generation) { pending = false; refresh.disabled = false; }
    }
    nextCheck = Date.now() + 30000;
    get('metricProviderChecks').closest('button').hidden = true;
    toggle.hidden = false;
    refresh.onclick = () => void refreshHealth(request, active, true);
    toggle.onclick = () => {
      details.hidden = !details.hidden;
      toggle.setAttribute('aria-expanded', String(!details.hidden));
      if (!details.hidden) void refreshHealth(request, active);
    };
  }
  window.HexiGridConnections = Object.freeze({ provider, tool, recoveryButton, healthSummary, refreshHealth, clearHealth });
})();
